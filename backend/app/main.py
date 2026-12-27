import contextlib
import logging
import os
import sqlite3
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware

from app import backup as backup_mod
from app import correio, db, envio_reserva, instalacao, integridade, leitura_pdf, logs

# Issue #947: o servidor mandava tudo cru (o JS da tela com 1,3 MB, o CSS com 316 KB, o JSON do Fechamento com 657 KB).
# Texto sai em gzip para o navegador que o aceita; o nivel 4 custa 43 ms no JS inteiro, medido na producao, e ele so'
# e' pedido uma vez por versao (`CACHE_DO_ARQUIVO_COM_HASH`). O que ja' e' comprimido (PDF, planilha, docx, zip, imagem)
# passa como esta': comprimir de novo gasta processador sem diminuir o arquivo.
COMPRESSAO_MINIMO_BYTES = 1024
COMPRESSAO_NIVEL = 4
SEM_COMPRESSAO = DEFAULT_EXCLUDED_CONTENT_TYPES + (
    "application/pdf", "application/octet-stream", "application/x-zip-compressed",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document")

# O build do Vite poe o hash do conteudo no nome de tudo o que fica em `assets/`: o arquivo nunca muda com o mesmo
# nome, entao o navegador o guarda por um ano e nao pergunta de novo. A pagina (o index, que aponta para os arquivos da
# versao no ar) e' conferida a cada uso pelo ETag: responde 304 sem corpo quando nao mudou, e a versao nova aparece no
# primeiro carregamento depois do deploy. O que sobra (as fontes, o logo, o favicon) nao tem hash e quase nunca muda:
# fica um dia, para nao custar uma ida ao servidor por arquivo a cada carga da pagina.
CACHE_DO_ARQUIVO_COM_HASH = "public, max-age=31536000, immutable"
CACHE_DA_PAGINA = "no-cache"
CACHE_DO_RESTO = "public, max-age=86400"

# As respostas de `/api/auth/` levam o codigo de CSRF da sessao no corpo (login, `/api/auth/eu`). Elas saem sem
# compressao: o tamanho de uma resposta comprimida que junta um segredo e texto escolhido por outro denuncia o segredo
# aos poucos, mesmo por HTTPS (ataque BREACH). Sao respostas pequenas; nao ha' ganho a perder.
SEM_COMPRESSAO_NO_CAMINHO = "/api/auth/"


class Compressao(GZipMiddleware):
    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith(SEM_COMPRESSAO_NO_CAMINHO):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)


class SemMoldura:
    """Nenhuma pagina poe a dashboard numa moldura (um botao falso por cima do de envio): o cookie so' segura a de outro site,
    e a de outra porta da mesma maquina conta como o mesmo. E o navegador respeita o tipo que a resposta diz."""
    CABECALHOS = {"X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'",
                  "X-Content-Type-Options": "nosniff"}

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        async def enviar(mensagem):
            if mensagem["type"] == "http.response.start":
                cabecalhos = MutableHeaders(scope=mensagem)
                for nome, valor in self.CABECALHOS.items():
                    cabecalhos[nome] = valor
            await send(mensagem)
        await self.app(scope, receive, enviar)


class SemCopiaNoNavegador:
    """O navegador nao guarda o que vem da API. Sem ordem nenhuma ele guardava o arquivo por conta propria, um decimo da
    idade dele: a carta montada de novo no mesmo endereco vinha a velha, e depois de Sair o arquivo ainda abria. A rota
    que diz outra coisa fica com o que ela diz."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        async def enviar(mensagem):
            if mensagem["type"] == "http.response.start":
                MutableHeaders(scope=mensagem).setdefault("Cache-Control", "no-store")
            await send(mensagem)
        da_api = scope["type"] == "http" and scope["path"].startswith("/api/")
        await self.app(scope, receive, enviar if da_api else send)


class FrontendSpa(StaticFiles):
    """Build do React com fallback para o index em caminho de TELA (fase 3,5).

    O frontend passou a ter URL por tela ("/contratos/7/protocolo"). Esses caminhos
    nao existem em `dist/`: sem o fallback, F5 e link colado davam 404 do servidor de
    arquivos. A regra e' estreita de proposito -- so' caminho SEM extensao vira index:
    "/assets/app.js" que nao existe continua 404 (um index.html no lugar de um .js
    quebraria a pagina em silencio), e `/api/*` nunca chega aqui porque os routers
    entram antes do mount (mas fica a guarda, para um /api inexistente continuar 404
    em vez de virar HTML).
    """

    async def get_response(self, path: str, scope):
        # O Starlette entrega o caminho ja normalizado para o SO (barra invertida no
        # Windows) e com ou sem barra inicial conforme a versao: normalizar antes.
        normal = path.replace("\\", "/").lstrip("/")
        try:
            resposta = await super().get_response(path, scope)
        except StarletteHTTPException as e:
            ultimo = normal.rsplit("/", 1)[-1]
            if (e.status_code == 404 and "." not in ultimo
                    and normal != "api" and not normal.startswith("api/")):
                resposta = await super().get_response("index.html", scope)
                normal = "index.html"
            else:
                raise
        if resposta.status_code < 400:      # o que foi servido (200, 206) ou confirmado (304); o erro nao se guarda
            # pelo caminho, nao pelo tipo da resposta: o 304 nao leva `Content-Type`. A raiz e o fallback sao o index
            pagina = normal in ("", ".") or normal.endswith(".html")       # a raiz chega como "." (`os.path.normpath`)
            resposta.headers["Cache-Control"] = (CACHE_DA_PAGINA if pagina
                                                 else CACHE_DO_ARQUIVO_COM_HASH if normal.startswith("assets/")
                                                 else CACHE_DO_RESTO)
        return resposta


def _caracteres(n) -> str:
    return f"{n} caractere" if n == 1 else f"{n} caracteres"


# B-12 (10/10/2026): o validador falava ingles na tela ("Input should be less than or equal to 3650"). Os tipos
# mais comuns em portugues; o resto cai em "valor inválido" (nunca o texto cru do pydantic).
_VALIDACAO = {
    "missing": lambda c: "campo obrigatório",
    "less_than_equal": lambda c: f"no máximo {c['le']}",
    "less_than": lambda c: f"menor que {c['lt']}",
    "greater_than_equal": lambda c: f"no mínimo {c['ge']}",
    "greater_than": lambda c: f"maior que {c['gt']}",
    "string_too_long": lambda c: f"no máximo {_caracteres(c['max_length'])}",
    "string_too_short": lambda c: f"no mínimo {_caracteres(c['min_length'])}",
    "literal_error": lambda c: "valor fora das opções",
    "json_invalid": lambda c: "JSON inválido ou incompleto",    # gate Sol S3 (10/10/2026)
}


PAGINA_DE_ANTES = ("Esta página foi aberta antes da atualização do sistema. Nada foi enviado nem gravado: copie o que "
                   "escreveu, recarregue a página (F5) e repita.")


def _pagina_de_antes(request: Request, erros) -> bool:
    """A pagina aberta antes de uma atualizacao grava sem o campo que passou a ser obrigatorio. Ela nao manda `X-Dash-Tela`
    (frontend/src/api.ts); o robo de fora, que tambem nao manda, vem sem o `X-CSRF-Token` da sessao."""
    return (request.method not in ("GET", "HEAD") and "x-csrf-token" in request.headers and "x-dash-tela" not in request.headers
            and any(e.get("type") == "missing" for e in erros))


def _msg_validacao(erro: dict) -> str:
    traduzir = _VALIDACAO.get(erro.get("type"))
    try:
        return traduzir(erro.get("ctx") or {}) if traduzir else "valor inválido"
    except KeyError:
        return "valor inválido"


@contextlib.asynccontextmanager
async def _no_ar(app: FastAPI):
    """O que so' existe com o servidor no ar, e nunca na linha de comando: os dois leitores de PDF ja' abertos
    (`leitura_pdf.LEITORES_PRONTOS`), que nascem por tras depois da subida e saem com o servidor. `DASH_SEM_LEITOR_PRONTO=1`
    desliga (a suite roda assim): cada leitura volta a abrir o seu programa na hora."""
    from app import leitura_pdf
    ligados = os.environ.get("DASH_SEM_LEITOR_PRONTO") != "1"
    if ligados:
        leitura_pdf.ligar_leitores()
    try:
        yield
    finally:
        if ligados:
            leitura_pdf.desligar_leitores()


def create_app() -> FastAPI:
    logs.configurar()  # antes de qualquer coisa que possa logar (migracoes, backup)
    # Issue #417: a instalacao e' conferida uma vez, na subida (arquivo assinado para esta maquina); fora do servidor
    # oficial ela sobe em modo copia, sem envio de e-mail e sem RM.
    inst = instalacao.conferir()["instalacao"]
    copia = inst == instalacao.NAO_AUTORIZADA
    if inst != instalacao.DEV:      # antes de `get_conn`, que criaria o arquivo que falta
        try:
            backup_mod.exigir_banco(db.db_path(), backup_mod.pasta_local(), inst == instalacao.AUTORIZADA)
        except backup_mod.BancoSumiu as e:
            logging.getLogger("app.main").critical("%s", e)     # o uvicorn que nao sobe so' escreve no console
            raise
    conn = db.get_conn()
    db.migrate(conn)
    conn.close()

    integridade.commit_atual()  # lido na subida: o /api/health nao chama o git na requisicao
    # o mapa das rotas (/openapi.json, /docs, /redoc) abre sem login: so' em desenvolvimento
    app = FastAPI(title="Dashboard Lotufo", openapi_url="/openapi.json" if os.environ.get("DASH_DEV") == "1" else None,
                  lifespan=_no_ar)
    # A-04 (10/10/2026): corpo acima do teto da' 413 antes de qualquer rota (ver app/limites.py).
    from app.limites import LimiteDeCorpo
    app.add_middleware(LimiteDeCorpo)
    app.add_middleware(Compressao, minimum_size=COMPRESSAO_MINIMO_BYTES, compresslevel=COMPRESSAO_NIVEL,
                       exclude_content_types=SEM_COMPRESSAO)
    app.add_middleware(SemMoldura)
    app.add_middleware(SemCopiaNoNavegador)
    # o POST que o navegador repete sozinho quando a conexao cai leva a resposta do primeiro (app/pedido_repetido.py)
    from app.pedido_repetido import PedidoRepetido
    app.add_middleware(PedidoRepetido)
    # #1008: o tempo de cada rota da API no log, com aviso acima do limite (app/tempo_rotas.py). Por fora de tudo, para
    # contar tambem o limite de corpo e a compressao.
    from app.tempo_rotas import TempoDasRotas
    app.add_middleware(TempoDasRotas)
    # #3 (limite de login por origem): cota de tentativas erradas por IP, uma por app
    from app.auth import LimitePorOrigem
    app.state.limite_login = LimitePorOrigem()

    @app.get("/api/health")
    def health(request: Request):
        """Toca o banco de verdade e expoe a ultima rodada de backup.

        `status` continua "ok" quando o banco responde; a copia externa atrasada ou
        falha de snapshot aparece nos campos, nao derruba o health (quem monitora
        decide o que e' alarme). Banco inacessivel -> 503.
        """
        try:
            c = db.get_conn()
            try:
                c.execute("SELECT 1 FROM schema_migrations LIMIT 1").fetchone()
            finally:
                c.close()
        except sqlite3.Error:
            logging.getLogger("app.health").exception("banco nao respondeu ao health")
            return JSONResponse(status_code=503, content={"status": "erro", "banco": "indisponivel"})
        # Issue #417: o modo copia aparece aqui e continua 200 (o watchdog so' olha o status e reiniciaria em laco);
        # quem decide e' o deploy.ps1, que volta o commit se a instalacao nao vier autorizada. Sem caminho de arquivo.
        inst = instalacao.estado()
        return {"status": "ok", "banco": "ok", "backup": backup_mod.estado(),
                "instalacao": inst["instalacao"], "instalacao_motivo": inst["motivo"],
                # teste em producao (06/11/2026): com o redirecionamento ligado, toda tela mostra a faixa de aviso
                "email_redirecionado": correio.redirecionamento_ativo(),
                "commit": integridade.commit_atual(),
                # Issue #425: `tls` e' como o pedido chegou (o uvicorn com o certificado poe "https"), nao a variavel
                # DASH_SEM_TLS: producao que subiu sem o certificado aparece aqui, mesmo com a tarefa certa.
                "tls": request.url.scheme == "https"}

    @app.exception_handler(sqlite3.OperationalError)
    def banco_ocupado(request: Request, exc: sqlite3.OperationalError):
        """Lock de escrita alem do busy_timeout -> 503, nao 500.

        Com a mutacao inteira sob BEGIN IMMEDIATE, dois escritores simultaneos passam
        a se serializar de verdade; o perdedor que espera demais recebia
        `sqlite3.OperationalError: database is locked` crua (500, sem mensagem util).
        503 + Retry-After diz a verdade: nada foi gravado e a operacao pode ser
        repetida. Qualquer OUTRO OperationalError (tabela inexistente, SQL torto) e'
        bug nosso e continua subindo como 500.
        """
        if not db.eh_lock(exc):
            raise exc
        return JSONResponse(status_code=503, headers={"Retry-After": "1"},
                            content={"detail": "Banco de dados ocupado — tente novamente "
                                               "em instantes."})

    @app.exception_handler(OverflowError)
    @app.exception_handler(UnicodeEncodeError)
    def valor_impossivel(request: Request, exc: Exception):
        """A data ou o numero que passa do que o computador conta e o texto com meio emoji: quem pediu le a causa, em vez de
        "servidor indisponivel, tente de novo". Vai para o log inteiro: pode ser um dado ja' gravado. Depois que um e-mail
        saiu nao chega aqui (`correio.EnvioNaoRegistrado`)."""
        if isinstance(exc, UnicodeEncodeError) and exc.reason != "surrogates not allowed":
            raise exc
        logging.getLogger("app.main").warning("valor impossivel em %s %s", request.method, request.url.path, exc_info=exc)
        return JSONResponse(status_code=422, content={"detail": (
            "Um dos valores está fora do limite aceito: confira as datas e os números" if isinstance(exc, OverflowError)
            else "Um dos textos tem um caractere que o sistema não aceita: apague-o e digite de novo")})

    @app.exception_handler(leitura_pdf.LeituraOcupada)
    def leitura_ocupada(request: Request, exc: leitura_pdf.LeituraOcupada):
        """As vagas de leitura de PDF ocupadas: a frase ja' manda tentar de novo. Nada foi gravado."""
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(RequestValidationError)
    def validacao(request: Request, exc: RequestValidationError):
        """A lista `detail` com `loc` (a tela diz o campo) e `msg` em portugues; sem `input`, que ecoava o corpo."""
        # gate Sol S3 (10/10/2026): no JSON torto o pydantic poe a POSICAO do erro na `loc` ("body", 5); a tela
        # mostraria "5" como nome de campo
        if _pagina_de_antes(request, exc.errors()):
            return JSONResponse(status_code=422, content={"detail": PAGINA_DE_ANTES})
        return JSONResponse(status_code=422, content={"detail": [
            {"type": e.get("type"), "loc": ["body"] if e.get("type") == "json_invalid" else list(e.get("loc", ())),
             "msg": _msg_validacao(e)} for e in exc.errors()]})

    @app.exception_handler(instalacao.EnvioDesligado)
    def envio_desligado(request: Request, exc: instalacao.EnvioDesligado):
        """Envio recusado na instalacao nao autorizada (issue #417), na rota que nao captura ValueError (o teste de
        envio). As demais ja' respondem 422 com a mesma mensagem."""
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(correio.EnvioNaoRegistrado)
    def envio_nao_registrado(request: Request, exc: correio.EnvioNaoRegistrado):
        """O e-mail SAIU e o banco nao gravou (A-03, 10/10/2026). Nao e' o 503 acima: "tente novamente"
        mandaria o segundo e-mail ao orgao. A reserva do envio fica, e repetir da' 409 ate' alguem concluir o registro
        (`envio_reserva.liberar_manual`) ou, sem o e-mail em `envios`, fizer o que `exc.saida` diz."""
        depois = f" e, daqui a 15 minutos, {envio_reserva.se_saiu(exc.saida)}" if exc.saida else ""
        return JSONResponse(status_code=500, content={
            "detail": "O e-mail SAIU, mas o registro no sistema falhou. NÃO envie de novo: "
                      + ("daqui a 15 minutos, conclua o registro no aviso do envio retido. " if exc.envio_id is not None
                         else f"confira a caixa de Enviados do Outlook{depois}. ")
                      + f"Assunto: {exc.assunto}."})

    @app.exception_handler(correio.EnvioIncerto)
    def envio_incerto(request: Request, exc: correio.EnvioIncerto):
        """A conexao caiu no proprio /send (gate Sol S2): nao se sabe se saiu. A reserva fica; liberar (ou fazer o que
        `exc.saida` diz) so' depois de conferir os Enviados e de passados 15 minutos (envio_reserva.IDADE_MINIMA_LIBERACAO)."""
        depois = f"; se saiu, {envio_reserva.se_saiu(exc.saida)}" if exc.saida else ""
        return JSONResponse(status_code=500, content={
            "detail": "Não deu para confirmar se o e-mail saiu (a conexão com o Microsoft 365 caiu no envio). NÃO "
                      "envie de novo agora: confira a caixa de Enviados do Outlook. Daqui a 15 minutos, libere o "
                      f"envio se ele não saiu{depois}."})

    from app.api_aditivos import router as aditivos_router
    from app.api_admin import router as admin_router
    from app.api_auth import router as auth_router
    from app.api_certidoes import router as certidoes_router
    from app.api_contratos import router as contratos_router
    from app.api_correio import router as correio_router
    from app.api_cronograma import router as cronograma_router
    from app.api_medicoes import router as medicoes_router
    from app.api_paineis import router as paineis_router
    from app.api_rm import router as rm_router
    from app.api_usuarios import router as usuarios_router
    app.include_router(auth_router)
    from app.tempo_rotas import router as velocidade_router   # #1044: a abertura das telas medida no navegador
    app.include_router(velocidade_router)
    from app.api_inicio import router as inicio_router      # antes de medicoes (rota /andamento)
    app.include_router(inicio_router)
    app.include_router(admin_router)
    app.include_router(aditivos_router)
    app.include_router(certidoes_router)
    app.include_router(contratos_router)
    app.include_router(correio_router)
    app.include_router(cronograma_router)
    from app.api_espelhos import router as espelhos_router
    app.include_router(espelhos_router)
    app.include_router(medicoes_router)
    from app.api_notas import router as notas_router
    from app.api_documentos import router as documentos_router
    app.include_router(documentos_router)
    from app.api_protocolos import router as protocolos_router
    app.include_router(protocolos_router)
    from app.api_pleitos import router as pleitos_router
    app.include_router(pleitos_router)
    from app.api_ancoras_docusign import router as ancoras_docusign_router
    app.include_router(ancoras_docusign_router)
    from app.api_planilha_envio import router as planilha_envio_router
    app.include_router(planilha_envio_router)
    from app.api_cartas_medicao import router as cartas_medicao_router
    app.include_router(cartas_medicao_router)
    from app.api_assinados_envio import router as assinados_envio_router
    app.include_router(assinados_envio_router)
    from app.api_diretoria import router as diretoria_router
    app.include_router(diretoria_router)
    app.include_router(notas_router)
    from app.api_notas_envio import router as notas_envio_router
    app.include_router(notas_envio_router)
    from app.api_envios import router as envios_router
    app.include_router(envios_router)
    app.include_router(paineis_router)
    app.include_router(rm_router)
    from app.api_siga import router as siga_router
    app.include_router(siga_router)
    from app.api_licitacoes import router as licitacoes_router      # licitacoes (#908): as telas
    from app.api_radar import router as radar_router                # e o que o radar entrega, por chave
    app.include_router(licitacoes_router)
    app.include_router(radar_router)
    from app.api_busca import router as busca_router      # busca unica do topo (#819)
    app.include_router(busca_router)
    from app.api_sino import router as sino_router        # o sino do topo: falhas e respostas do orgao
    app.include_router(sino_router)
    from app.api_contratante import router as contratante_router      # abas da pagina do contratante (#818)
    app.include_router(contratante_router)
    app.include_router(usuarios_router)

    if os.environ.get("DASH_SEM_JOBS") != "1":
        # as pastas saem de backup.py, as mesmas que Administracao > Saude le (issue #31)
        # Issue #417: no modo copia o backup local continua (protege o dado e nao sai da maquina); a copia externa,
        # que vai para outro disco ou compartilhamento, nao.
        backup_mod.agendar_backup_horario(db.db_path(), backup_mod.pasta_local(),
                                          None if copia else backup_mod.pasta_externa())
        # Issue #422: protecao da tabela de usuarios e cadeia da auditoria, de hora em hora (local, vale na copia)
        from app import seguranca
        seguranca.agendar()
        # Issue #423: a sentinela do log de seguranca do Windows (so' roda no Windows e fora de dev)
        from app import sentinela
        sentinela.agendar()
        # Issue #421: codigo em producao conferido contra o ultimo deploy, na subida e de hora em hora (nao em dev)
        if os.environ.get("DASH_DEV") != "1":
            integridade.agendar()
        if not copia:
            # Sincronizacao horaria com o RM (fase 5): so' sobe se o RM estiver configurado.
            # Bloco 9: a observacao do Outlook e do SharePoint (fase 6) saiu; o RM e' a unica fonte automatica.
            from app import sincronizacao_rm
            sincronizacao_rm.agendar()
            # Cobranca de certidoes por e-mail (plano 2026-10-09): um e-mail por dia util, so' o "Renovar agora" (#665).
            from app import cobranca_certidoes
            cobranca_certidoes.agendar()
            # #957 (P26): o servidor le sozinho, a cada 10 minutos, as conversas que o sistema enviou, com a conta de
            # quem enviou. Fora da copia: a copia de teste nao le a caixa de ninguem.
            from app import respostas_orgao
            respostas_orgao.agendar()
            # Issue #424: alertas de seguranca por e-mail ao dono, na hora, e o resumo diario das 07:00
            from app import alertas_seguranca
            alertas_seguranca.agendar()

    # O build do React e montado por ultimo: a rota "/" so pega o que sobrou de /api/*.
    # Atencao: um mount em "/" engole qualquer rota registrada DEPOIS de create_app()
    # -- por isso os testes desligam o frontend com DASH_SEM_FRONTEND=1 (eles registram
    # rotas ad-hoc no app pronto) e o resultado nao depende de haver build local ou nao.
    # html=True serve o index em "/"; `FrontendSpa` estende isso aos caminhos de tela
    # do roteador do frontend (deep link, F5), e so' a eles.
    padrao_dist = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
    dist = Path(os.environ.get("DASH_DIST_PATH") or padrao_dist)
    if os.environ.get("DASH_SEM_FRONTEND") != "1" and dist.exists():
        app.mount("/", FrontendSpa(directory=dist, html=True), name="frontend")

    return app

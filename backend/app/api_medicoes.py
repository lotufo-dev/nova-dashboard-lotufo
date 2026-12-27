"""Rotas de medicoes (fase 2): criar, valores, protocolo e estados.

Toda escrita desta fase grava origem "manual" -- a deteccao automatica
(origem "detectado"/"aceito") entra nas fases 5-6.
"""
import datetime
import logging
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import (arquivos, assinados_envio, cartas_medicao, comparacao_planilhas, correio, db, espelhos, fechamento, feriados, leitor_planilha, leitura_pdf, medicao_grupos, medicao_planilhas,
                 medicoes, pdfs, permissoes,
                 planilha_envio, reajuste, respostas_orgao, siga, tempo)
from app.api_auth import conexao
from app.dinheiro import parse_brl, parse_brl_com_sinal
from app.permissoes import exigir

router = APIRouter()
log = logging.getLogger("app.medicoes")

# Competencia e' o mes de referencia "AAAA-MM": o mesmo formato que o CHECK
# (GLOB) da tabela medicoes exige. Validar aqui devolve 422 em vez de deixar
# o CHECK do SQLite estourar como 500.
# [0-9] em vez de \d de proposito: o \d do Python casa DIGITO UNICODE (arabe-indico,
# devanagari...). "٢٠٢٦-07" passaria por aqui e so morreria no GLOB '[0-9]...' do
# SQLite, como IntegrityError dentro do handler -> 500.
COMPETENCIA = r"^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$"      # a faixa de `tempo.conferir_data_digitada`

# Maior inteiro que o SQLite grava numa coluna INTEGER (int64). Acima disso o driver
# levanta OverflowError DENTRO do handler -> 500. Mesmo teto de api_contratos.py.
MAX_INT64 = 9223372036854775807
# A-07 (testes de quebra 10/10/2026): id de caminho acima de int64 dava 500 (OverflowError) em 31 rotas.
# Todo parametro inteiro de caminho dos api_*.py usa este tipo: fora da faixa e' 422 na entrada.
ID = Annotated[int, Path(ge=1, le=MAX_INT64)]


class MedicaoIn(BaseModel):
    numero: int = Field(ge=1, le=999)
    tipo: Literal["execucao", "projeto", "reajuste"]
    competencia: str = Field(pattern=COMPETENCIA)
    # issue #276: so' na de reajuste: o pedido (vazio = sem pedido) e a data-base escolhida (com duas no contrato)
    valor: str | None = Field(None, max_length=40)
    data_base_mes: str | None = Field(None, pattern=COMPETENCIA)


class ValorIn(BaseModel):
    campo: Literal["protocolado", "atestado"]
    # max_length: parse_brl aceita qualquer quantidade de digitos (int do Python nao
    # estoura), entao um texto de megabytes seria convertido antes de qualquer teto.
    # 40 caracteres cobrem qualquer contrato real com folga.
    valor: str = Field(max_length=40)  # BRL "50.000,00"
    # Dia do atesto (fase 3,5, spec §6). So' vale com campo=atestado; o servidor
    # recusa a combinacao com protocolado (422), que tem a data no protocolo.
    data: datetime.date | None = None


class ProtocoloIn(BaseModel):
    data: datetime.date
    # Tetos nos textos que vao para o audit_log: a cadeia e' append-only (nao da para
    # apagar um registro gigante depois) e estes campos sao numeros de oficio/processo.
    numero_oficio: str | None = Field(default=None, max_length=100)
    numero_processo: str | None = Field(default=None, max_length=100)
    # Fase 3,5: o checklist "pronto para protocolar" (fase 3) passa a TRAVAR o ato.
    # Com pendencia de certidao o protocolo e' recusado, salvo se o operador assumir
    # -- e ai a justificativa e' obrigatoria e vai para a auditoria.
    apesar_das_pendencias: bool = False
    justificativa: str | None = Field(default=None, max_length=500)
    # Issue #328: o link de acompanhamento do SIGA (ou so' o codigo); o servidor extrai o codigo e recusa o resto
    link_siga: str | None = Field(default=None, max_length=500)


class EstadoIn(BaseModel):
    # `protocolada` fica FORA: prevista -> protocolada e' exclusividade de
    # POST /protocolo, que cria a linha de protocolo e congela o valor (spec §5).
    # `nota_emitida` entra por api_notas (nota lida ou declarada); `nf_emitida` saiu no
    # bloco 3. Ver o comentario de TRANSICOES em medicoes.py.
    estado: Literal["recebida", "cancelada", "desistida"]
    motivo: str | None = Field(default=None, max_length=1000)  # tambem vai ao audit_log
    # Data do marco (a baixa), spec §6. No recebimento a' mao e' obrigatoria (a rota recusa sem ela, decisao de
    # 17/11/2026, docs/adr/0006); cancelada e desistida nao tem data de marco.
    data: datetime.date | None = None
    # o estado que a tela mostrava a quem cancela: a janela avisa pelo que a pagina sabia
    estado_visto: str | None = Field(default=None, max_length=40)


def _medicao_existe(conn: sqlite3.Connection, medicao_id: int) -> None:
    """404 antes de tocar no repositorio.

    definir_valor/registrar_protocolo/mudar_estado fazem `detalhe(...)[...]` e
    estouram TypeError (500) com id inexistente -- a rota tem que barrar antes.
    """
    if conn.execute("SELECT id FROM medicoes WHERE id=?", (medicao_id,)).fetchone() is None:
        raise HTTPException(404, "Medição não encontrada")


def _contrato_existe(conn: sqlite3.Connection, contrato_id: int) -> None:
    if conn.execute("SELECT id FROM contratos WHERE id=?", (contrato_id,)).fetchone() is None:
        raise HTTPException(404, "Contrato não encontrado")


def _erro_do_cliente(conn: sqlite3.Connection, e: ValueError) -> HTTPException:
    """ValueError do repositorio -> 422, com a transacao desfeita.

    Desde a fase 3 quem desfaz e' o proprio `db.mutacao` do repositorio, e este
    rollback e' no-op. Fica como defesa: garante que a conexao nunca volte ao pool
    de dependencias com transacao aberta, segurando o lock de escrita ate o fim da
    requisicao. Mesmo padrao de api_usuarios.py.
    """
    conn.rollback()
    if isinstance(e, medicao_planilhas.RevisaoMaisNova | medicao_planilhas.VersaoDescartada):
        return HTTPException(409, detail=e.detalhe())
    return HTTPException(409 if isinstance(e, medicoes.Mudou) else 422, str(e))


def _dia_do_envio(enviado_em: str | None) -> str | None:
    """"AAAA-MM-DD" do envio: o por fora ja' e' o dia; o do sistema e' instante UTC, que vira o dia em Cuiaba."""
    if not enviado_em:
        return None
    try:
        if len(enviado_em) == 10:
            return datetime.date.fromisoformat(enviado_em).isoformat()
        return tempo.para_local(datetime.datetime.fromisoformat(enviado_em.replace("Z", "+00:00"))).date().isoformat()
    except ValueError:
        return None


def _ultimo_envio_planilha(conn: sqlite3.Connection, m: dict) -> str | None:
    """Gate Sol (PR #553): o dia do envio mais recente da planilha/carta (pelo sistema ou por fora). A revisao enviada
    recomeca a conta do passo 2; sem envio listado (historico), vale o 1o envio gravado na medicao."""
    if not m.get("planilha_enviada_em"):
        return None
    dias = [d for d in (_dia_do_envio(e["enviado_em"]) for e in planilha_envio.envios(conn, m["id"])) if d]
    return max(dias) if dias else _dia_do_envio(m["planilha_enviada_em"][:10])


def _dias_uteis_no_orgao(m: dict, ultimo_envio: str | None) -> int | None:
    """Issue #508, passo 2 da pagina da obra: "com o orgao ha N dias uteis", do dia do envio mais recente da
    planilha/carta ate' hoje (Cuiaba), so' enquanto a medicao espera a resposta do orgao (planilha enviada)."""
    if m.get("estado") != "planilha_enviada" or not ultimo_envio:
        return None
    return feriados.dias_uteis_entre(datetime.date.fromisoformat(ultimo_envio), tempo.hoje_local())


def _envio_ao_orgao(conn: sqlite3.Connection, m: dict) -> dict:
    ultimo = _ultimo_envio_planilha(conn, m)
    return {"planilha_ultimo_envio_em": ultimo, "dias_uteis_no_orgao": _dias_uteis_no_orgao(m, ultimo)}


def _tamanho(relativo: str | None) -> int | None:
    if not relativo:
        return None
    try:
        return arquivos.caminho_seguro(relativo).stat().st_size
    except (OSError, ValueError):
        return None


def _pacote_planilha(conn: sqlite3.Connection, d: dict) -> dict | None:
    """Issue #508, passo 1: o medidor do pacote do envio -- carta e planilha da versao vigente e as pecas que vao no
    e-mail (sem as que vao no oficio assinado), contra o limite do e-mail. A conta exata (planilha zipada, oficio com
    o nº) continua na previa, que trava o envio acima do limite."""
    if not d["planilhas"]:
        return None
    v = dict(conn.execute("SELECT * FROM medicao_planilhas WHERE id=?", (d["planilhas"][-1]["id"],)).fetchone())
    s = d["envio_planilha"]
    no_oficio = {p["tipo"] for p in s["pecas_do_orgao"] if p["no_oficio"]}
    # #953: a carta (ou as duas, montadas no passo) e a planilha de reajuste da versao, como vao no e-mail
    m = planilha_envio._medicao(conn, d["id"])
    cartas = [_tamanho(k["arquivo"]) for k in cartas_medicao.do_envio(conn, m, v)["cartas"]]
    carta = sum(x or 0 for x in cartas) if any(x is not None for x in cartas) else None
    planilha = _tamanho(v["arquivo_planilha"])
    reajuste = planilha_envio._reajuste_da_versao(conn, m, v)
    if reajuste and planilha is not None:
        planilha += _tamanho(reajuste["arquivo"]) or 0
    pecas = sum(p["tamanho"] or 0 for p in s["pecas"] if p["tipo"] not in no_oficio)
    return {"carta": carta, "planilha": planilha, "pecas": pecas,
            "total": (carta or 0) + (planilha or 0) + pecas, "limite": correio.MAX_TOTAL}


@router.get("/api/contratos/{contrato_id}/medicoes")
def listar(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    # issue #559: lista e dados complementares (notas, envio ao orgao) de um retrato so' do banco, com a base do Fechamento
    # (a cota em consorcio e o Em aberto partem dela) lida uma vez
    with db.memo_de_leitura(conn):
        lista = medicoes.listar(conn, contrato_id)
        # issue #508: a barra de passos da pagina da obra so' tem "Planilha e carta" e "Análise do órgão" onde a
        # planilha/carta vai ao orgao (nunca na MT-PAR, planilha_envio.FAMILIAS_SEM_ENVIO)
        familia = conn.execute("SELECT o.familia FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                               (contrato_id,)).fetchone()["familia"]
        com_envio = familia not in planilha_envio.FAMILIAS_SEM_ENVIO
        # issue #660: os passos que a medicao tem (a familia do orgao e a chave `passos_medicao` do cadastro), que a
        # barra de passos da pagina desenha sem decidir nada
        passos_de = medicoes.passos_das_medicoes(conn)
        edicoes =medicoes.edicoes_valor(conn, [m["id"] for m in lista])   # B-02 (10/10/2026): a pagina da medicao le daqui
        sigas = siga.registrado_em(conn, "medicao", [m["id"] for m in lista])    # issue #328: link do SIGA do envio por fora
        # issue #841: o processo do SIGA da medicao nao recebida foi arquivado ou juntado: pede o protocolo novo
        protocolo_novo = siga.protocolo_novo_pendente(conn, [m["id"] for m in lista])
        paradas = respostas_orgao.sem_leitura(conn)     # quem enviou nao le mais a conversa: a resposta nao entra
        devolvidas = respostas_orgao.notas_devolvidas(conn, contrato_id)
        planilhas_devolvidas = respostas_orgao.planilhas_devolvidas(conn, contrato_id)
        respondidas, terceiros = respostas_orgao.por_classificar(conn), respostas_orgao.terceiros_por_classificar(conn)
        outros_links = respostas_orgao.outros_links(conn, contrato_id)
        # issue #290: os boletins do orgao, que a pagina da medicao le daqui (achado do gate Sol na PR #358)
        # issue #753: o modelo do boletim da obra (o da MT-PAR tem leitor e passo proprios) e a pendencia "boletim
        # não anexado" da medicao que seguiu sem ele
        modelo = medicoes.modelo_do_boletim(conn, contrato_id)
        # o Em aberto do passo Pagamento e' o do Financeiro (docs/adr/0023), das mesmas linhas
        abertos = fechamento.em_aberto_por_medicao(conn, contrato_id)
        return [{**m, "em_aberto": abertos.get(m["id"]), "edicoes_valor": edicoes[m["id"]], "siga_registrado_em": sigas.get(m["id"]),
                 "siga_protocolo_novo": m["id"] in protocolo_novo,
                 "respostas_sem_leitura": respostas_orgao.aviso_sem_leitura(paradas.get(m["id"])),
                 "nota_devolvida": devolvidas.get(m["id"]), "planilha_devolvida": planilhas_devolvidas.get(m["id"]), "orgao_respondeu_em": respondidas.get(m["id"]),
                 "terceiro_escreveu": terceiros.get(m["id"]),
                 "siga_outro_link": outros_links.get(m["id"]),
                 "boletins": medicoes.boletins(conn, m["id"]), **_envio_ao_orgao(conn, m),
                 "com_envio_planilha": com_envio, "passos": list(passos_de(m)),
                 "boletim_modelo": modelo, "boletim_pendente": medicoes.boletim_pendente(conn, m, passos_de(m)),
                 # issue #743: a nota emitida da obra sem o passo "Envio da nota" e' recebida sem protocolo
                 "recebe_sem_protocolo": medicoes.recebe_sem_protocolo(m["estado"], passos_de(m))} for m in lista]


@router.post("/api/contratos/{contrato_id}/medicoes", status_code=201)
def criar(contrato_id: ID, dados: MedicaoIn,
          usuario: dict = Depends(exigir("editar_cadastros")),
          conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    # Issue #12: obra com regra ativa gera a medicao pelo espelho (valor com a regra fiscal). A trava
    # fica na rota, nao em medicoes.criar, porque a carga do legado e o ledger criam medicao historica.
    # Vale para qualquer tipo, como a issue pede: a tela tambem nao oferece a manual nessas obras.
    regra = espelhos.regra_do_contrato(conn, contrato_id)
    if regra is not None and regra["situacao"] == "ativa":
        raise HTTPException(422, "Esta obra gera a medição pelo espelho: use “Gerar espelho” na página da obra")
    try:
        with db.mutacao(conn):
            novo = {"contrato_id": contrato_id, "numero": dados.numero, "tipo": dados.tipo,
                    "competencia": dados.competencia}
            if dados.tipo == "reajuste":
                # issue #276: data-base e ciclo gravados na criacao; o pedido, quando digitado
                com_valor = bool((dados.valor or "").strip())
                base, ciclo = reajuste.base_e_ciclo_da_medicao(conn, contrato_id, dados.competencia,
                                                               dados.data_base_mes, dados.numero)
                novo.update(data_base_mes=base, ciclo=ciclo)
                if com_valor:
                    novo["valor_centavos"] = _centavos(dados.valor, com_sinal=True)
            elif (dados.valor or "").strip() or dados.data_base_mes:
                raise ValueError("Valor e data-base só acompanham a medição de reajuste")
            mid = medicoes.criar(conn, usuario["id"], novo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"id": mid}


@router.get("/api/medicoes/{medicao_id}")
def detalhe(medicao_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
            conn: sqlite3.Connection = Depends(conexao)):
    with db.leitura(conn):      # issue #559: o detalhe inteiro de um retrato so'
        d = medicoes.detalhe(conn, medicao_id)
        if d is None:
            raise HTTPException(404, "Medição não encontrada")
        d["edicoes_valor"] = medicoes.edicoes_valor(conn, [medicao_id])[medicao_id]   # B-02 (10/10/2026): linha do tempo
        d["planilhas"] = medicao_planilhas.versoes(conn, medicao_id)   # issue #281: todas as versoes da planilha/carta
        # issue #282: se a tela oferece "Enviar para protocolo" (nunca na MT-PAR), as versoes enviadas e as pecas
        d["envio_planilha"] = planilha_envio.situacao(conn, medicao_id)
        d["envio_assinados"] = assinados_envio.situacao(conn, medicao_id)   # issue #627: SINFRA, depois do boletim
        d["siga_registrado_em"] = siga.registrado_em(conn, "medicao", [medicao_id]).get(medicao_id)
        d["siga_protocolo_novo"] = medicao_id in siga.protocolo_novo_pendente(conn, [medicao_id])   # issue #841
        d["boletins"] = medicoes.boletins(conn, medicao_id)     # issue #284: os boletins do orgao, do 1o ao vigente
        # issue #753: o modelo do boletim da obra e a pendencia "boletim não anexado" (como na lista da obra)
        d["boletim_modelo"] = medicoes.modelo_do_boletim(conn, d["contrato_id"])
        d["boletim_pendente"] = medicoes.boletim_pendente(conn, d, medicoes.passos_das_medicoes(conn)(d))
        # a revisao da planilha do reajuste se confere contra o pedido da medicao dele (`leitor_planilha.ler_reajuste`)
        principal = medicoes.outra_metade(conn, d) if d["tipo"] == "reajuste" else None
        d["pedido_da_principal_centavos"] = principal["valor_protocolado_centavos"] if principal else None
        d["tipo_da_principal"] = principal["tipo"] if principal else None       # a serie dos avisos de periodo da revisao
        d["leitura_planilha"] = medicao_grupos.situacao(conn, medicao_id)   # issue #490: "planilha não lida"
        d.update(_envio_ao_orgao(conn, d))                         # issue #508: passo 2 da pagina da obra
        d["pacote_planilha"] = _pacote_planilha(conn, d)          # issue #508: medidor do pacote no passo 1
        # #1078: a carta do reajuste que foi por fora com a planilha/carta (o "Conteúdo do envio" a mostra)
        carta_r = cartas_medicao.arquivos_da_planilha(conn, medicao_id).get("reajuste_carta")
        d["carta_reajuste"] = {k: carta_r[k] for k in ("id", "nome", "tamanho")} if carta_r else None
        return d


@router.get("/api/medicoes/{medicao_id}/grupos")
def grupos_da_medicao(medicao_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #490: o medido por grupo da planilha (leitura mais nova), com os itens de cada grupo."""
    _medicao_existe(conn, medicao_id)
    return medicao_grupos.grupos(conn, medicao_id)


@router.put("/api/medicoes/{medicao_id}/valor")
def definir_valor(medicao_id: ID, dados: ValorIn,
                  usuario: dict = Depends(exigir("editar_cadastros")),
                  conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        # issue #589: o sinal passa aqui e quem recusa e' o dominio (so' o pedido do reajuste aceita negativo)
        centavos = _centavos(dados.valor, com_sinal=True)
        medicoes.definir_valor(conn, usuario["id"], medicao_id, dados.campo, centavos, "manual",
                               dados.data.isoformat() if dados.data else None)
    except ValueError as e:  # BRL invalido, acima do int64, ou medicao congelada
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


@router.post("/api/medicoes/{medicao_id}/protocolo", status_code=201)
def protocolo(medicao_id: ID, dados: ProtocoloIn,
              usuario: dict = Depends(exigir("editar_cadastros")),
              conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    # O checklist e' conferido pelo repositorio, dentro da transacao do protocolo (gate
    # Sol da fase 3,5): a rota so' traduz a recusa em 422.
    try:
        codigo = siga.extrair_codigo(dados.link_siga)       # link invalido recusa antes de gravar qualquer coisa
        with db.mutacao(conn):
            pid, ressalva = medicoes.registrar_protocolo(
                conn, usuario["id"], medicao_id, dados.data.isoformat(), dados.numero_oficio,
                dados.numero_processo, "manual", dados.apesar_das_pendencias, dados.justificativa, exige_nota=True)
            if codigo:
                siga.registrar_link_medicao(conn, usuario["id"], medicao_id, codigo, dados.numero_processo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"id": pid, "ressalva": ressalva}


MOTIVO_RECEBIMENTO_MINIMO = medicoes.MOTIVO_RECEBIMENTO_MINIMO  # a tela acompanha (MIN_MOTIVO_RECEBIMENTO em MedicaoAtos.tsx)


@router.post("/api/medicoes/{medicao_id}/estado")
def estado(medicao_id: ID, dados: EstadoIn,
           usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    motivo = dados.motivo
    if dados.estado == "recebida":
        # Issue #53 (decisao do dono, 15/10/2026): o recebimento vem do RM (spec §7.1); a mao, so' o
        # admin, com motivo obrigatorio que vai para a auditoria -- saida para quando o RM falhar.
        # As baixas do RM e da conciliacao chamam medicoes.mudar_estado direto, sem passar por aqui.
        if not permissoes.tem(usuario["perfil"], "administrar"):
            raise HTTPException(403, "Só o administrador registra o recebimento à mão: o RM marca a baixa sozinho")
        motivo = (motivo or "").strip()
        if len(motivo) < MOTIVO_RECEBIMENTO_MINIMO:
            raise HTTPException(422, f"Informe o motivo do recebimento à mão (ao menos {MOTIVO_RECEBIMENTO_MINIMO} "
                                     "caracteres): fica registrado na auditoria")
        # Decisao de 17/11/2026 (docs/adr/0006): quem registra a' mao diz o dia em que o dinheiro entrou. Sem a data a
        # medicao ficava recebida com `recebida_em` nulo, fora do recebido de qualquer mes e do prazo do orgao.
        if dados.data is None:
            raise HTTPException(422, "Informe a data do recebimento: sem ela a medição fica fora do recebido do mês")
    try:
        if dados.estado == "recebida":
            # aqui, e nao so' em `mudar_estado`: a medicao da carga nao tem a data da nota, e o registro nao se desfaz
            m = medicoes.detalhe(conn, medicao_id)
            tempo.conferir_data_digitada(dados.data, "A data do recebimento", desde=medicoes.limite_do_recebimento(conn, m))
        medicoes.mudar_estado(conn, usuario["id"], medicao_id, dados.estado, motivo,
                              dados.data.isoformat() if dados.data else None,
                              origem="manual" if dados.estado == "recebida" else None, estado_visto=dados.estado_visto)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


class BaixaIn(BaseModel):
    motivo: str = Field(max_length=1000)     # vai ao audit_log, append-only: teto como o do motivo do estado


@router.post("/api/medicoes/{medicao_id}/baixa")
def dar_baixa(medicao_id: ID, dados: BaixaIn, usuario: dict = Depends(exigir("editar_cadastros")),
              conn: sqlite3.Connection = Depends(conexao)):
    """"Dar baixa" na medicao prevista (decisao do dono no prototipo de 03/12/2026): so' a administracao, com motivo.
    A prevista com baixa sai da Fila de Medicoes e da Inicio (`medicoes.dar_baixa`, migracao 105)."""
    _medicao_existe(conn, medicao_id)
    if not permissoes.tem(usuario["perfil"], "administrar"):
        raise HTTPException(403, "Só o administrador dá baixa na medição prevista")
    try:
        medicoes.dar_baixa(conn, usuario["id"], medicao_id, dados.motivo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


class AssinaturaIn(BaseModel):
    data: datetime.date
    envelope: str | None = Field(default=None, max_length=200)


@router.post("/api/medicoes/{medicao_id}/assinatura", status_code=201)
def registrar_assinatura(medicao_id: ID, dados: AssinaturaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                         conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        aid = medicoes.registrar_assinatura(conn, usuario["id"], medicao_id, dados.data.isoformat(), dados.envelope)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"id": aid}


# --- bloco 7: medicao final (poe o contrato em encerramento) ------------------------------------------

class FinalIn(BaseModel):
    data: datetime.date | None = None


class DesmarcarFinalIn(BaseModel):
    motivo: str = Field(min_length=1, max_length=500)


@router.post("/api/medicoes/{medicao_id}/final")
def marcar_final(medicao_id: ID, dados: FinalIn, usuario: dict = Depends(exigir("editar_cadastros")),
                 conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        medicoes.marcar_final(conn, usuario["id"], medicao_id, dados.data.isoformat() if dados.data else None)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return medicoes.detalhe(conn, medicao_id)


@router.post("/api/medicoes/{medicao_id}/final/desmarcar")
def desmarcar_final(medicao_id: ID, dados: DesmarcarFinalIn, usuario: dict = Depends(exigir("editar_cadastros")),
                    conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        medicoes.desmarcar_final(conn, usuario["id"], medicao_id, dados.motivo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return medicoes.detalhe(conn, medicao_id)


# --- issue #281: planilha/carta de medicao (spec 2026-10-20 §2.1, passo 1) -----------------------------

# mesmo teto da planilha editavel do protocolo (api_protocolos.TETO_PLANILHA; importar daria ciclo: ele importa
# este modulo)
TETO_PLANILHA = 25 * 1024 * 1024
# #1019: a planilha .xlsx da medicao (e a de reajuste) vai mais longe que o PDF: a de obra grande passa de 25 MB com as
# imagens e as abas de memoria. O que pesa no tempo e na memoria do leitor nao e' o tamanho do arquivo (as imagens nem
# se descompactam), e' o numero de celulas, que tem teto proprio (`leitor_planilha.MAX_CELULAS`); o arquivo inteiro vai
# ate' `leitura_planilha_medicao.MAX_BYTES_ARQUIVO` (60 MB). Os 40 MB cabem num registro (`limites.TETO_MULTIPART`)
# com a carta. Medida em 16/12/2026 (dados inventados): 45 MB com imagens, 0,01 s; 35 MB com 1,2 milhao de celulas,
# 25 s e 84 MB de pico.
TETO_PLANILHA_XLSX = 40 * 1024 * 1024
# os documentos complementares da abertura (#952), somados: o pacote vai no e-mail ao protocolo
TETO_DOCUMENTOS_NA_ABERTURA = pdfs.TETO_BYTES_PACOTE


def _pdf_validado(arquivo: UploadFile, teto_bytes: int = arquivos.TETO_BYTES) -> bytes:
    """#1021: a recusa diz qual arquivo; a por tempo manda tentar de novo, porque o arquivo e' obrigatorio e nao ha'
    o que preencher a mao."""
    nome = arquivo.filename or "PDF"
    try:
        dados = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=teto_bytes))   # tipo, %PDF- e teto (415/413)
        arquivos.conferir_bytes_parseaveis(dados, pacote=True)   # abre num leitor de verdade (415), tetos do pacote
    except HTTPException as e:
        if isinstance(e.__cause__, leitura_pdf.LeituraDemorou):
            raise HTTPException(e.status_code, f"{nome}: a conferência do PDF passou de "
                                f"{int(leitura_pdf.TEMPO_PACOTE_S)} s e foi interrompida. O servidor pode estar "
                                "ocupado: tente de novo em alguns minutos") from e
        if e.detail.endswith(nome):            # a recusa do tipo ja' diz qual arquivo
            raise
        raise HTTPException(e.status_code, f"{nome}: {e.detail}") from e
    return dados


def _anexos_validados(oficio: UploadFile | None, planilha: UploadFile) -> list[tuple[bytes, str] | None]:
    """Oficio assinado (PDF, com as guardas de app/arquivos.py) e planilha (.xlsx; .pdf onde a planilha/carta e'
    o proprio boletim da Lotufo, Prefeitura e SES). Os DOIS sao validados antes de gravar qualquer um: recusa da
    planilha nao deixa o oficio orfao na pasta (gate Sol, rodada 1). Sem o oficio (#953, Q8: so' onde a carta e' a da
    nota, `carta_opcional`), o primeiro item e' None."""
    if (planilha.filename or "").lower().endswith(".pdf"):
        da_planilha = (_pdf_validado(planilha, TETO_PLANILHA), "pdf")   # gate Sol S5: o teto da planilha, nao 10 MB
    else:
        da_planilha = (arquivos.anexo_que_abre(planilha, TETO_PLANILHA_XLSX, "xlsx", "planilha .xlsx ou PDF")[1], "xlsx")
    # a carta assinada tem o teto do "Anexar assinada" do passo: o pacote do DocuSign real passa de 10 MB
    return [(_pdf_validado(oficio, pdfs.TETO_BYTES_PACOTE), "pdf") if oficio is not None else None, da_planilha]


def peca_validada(arquivo: UploadFile) -> tuple[str, bytes, str]:
    """Um documento complementar (peca do orgao): (nome, bytes, ext). A planilha .xlsx vai ao teto da planilha; o
    resto e' PDF, ao teto do pacote. A mesma guarda no anexo da pagina da medicao e no da Nova medicao (#952)."""
    if (arquivo.filename or "").lower().endswith(".xlsx"):
        return *arquivos.anexo_que_abre(arquivo, TETO_PLANILHA, "xlsx"), "xlsx"
    return *arquivos.anexo_que_abre(arquivo, pdfs.TETO_BYTES_PACOTE, aceita="PDF ou .xlsx"), "pdf"


def _gravar_e_registrar(conn: sqlite3.Connection, validados: list[tuple[bytes, str]], registrar):
    """Grava os anexos (ja' validados) pelo hash e chama `registrar(anexos)`.

    Nada e' apagado se o registro falhar (gate Sol, rodada 2): a decisao de apagar ficaria fora do BEGIN
    IMMEDIATE, e no clique duplo com o mesmo PDF a requisicao que falha apagaria o arquivo de que a outra acabou
    de depender. O arquivo sem versao e' inofensivo: tem o nome do proprio hash e e' reaproveitado no proximo
    envio do mesmo conteudo."""
    (arq, sha), (arq_p, sha_p) = ((arquivos.gravar_bytes("planilhas", *x) if x else (None, None)) for x in validados)
    return registrar({"arquivo": arq, "sha256": sha, "arquivo_planilha": arq_p, "sha256_planilha": sha_p})


def _ler_grupos(conn: sqlite3.Connection, usuario_id: int, r: dict, validados: list[tuple[bytes, str]]) -> dict:
    """Issue #490: o xlsx da planilha, ja' gravado com a versao, e' lido por grupo. A leitura vem depois do registro
    e nunca o desfaz: a recusa da planilha (soma que nao bate, aba que falta) fica gravada e volta como aviso em
    `leitura_planilha`. Erro inesperado (banco ocupado, defeito) fica gravado como falha, que a carga
    `medicoes planilhas` le de novo; se nem a falha grava, o erro sobe."""
    dados, ext = validados[1]
    r["leitura_planilha"] = None
    if ext != "xlsx":
        return r
    r["leitura_planilha"] = medicao_grupos.ler_versao(conn, usuario_id, r["medicao_id"], r["versao"], dados)
    return r


def _centavos(valor: str, com_sinal: bool = False) -> int:
    """`com_sinal` (issue #589): o valor da medicao de reajuste aceita "-" (apostilamento ou previsao negativos)."""
    centavos = parse_brl_com_sinal(valor) if com_sinal else parse_brl(valor)
    if abs(centavos) > MAX_INT64:
        raise ValueError("Valor monetário fora do limite")
    return centavos


@router.get("/api/contratos/{contrato_id}/planilhas/sugestao")
def sugestao_planilha(contrato_id: ID, tipo: Literal["execucao", "projeto"] | None = Query(None),
                      competencia: str | None = Query(None, pattern=COMPETENCIA), nova: bool = Query(False),
                      usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                      conn: sqlite3.Connection = Depends(conexao)):
    """`competencia` (#925, "Iniciar medição" da fila): a competencia escolhida no lugar da sugerida; o periodo
    sugerido segue ela. `nova`: o lancamento a' mao, que nao continua a prevista."""
    _contrato_existe(conn, contrato_id)
    return medicao_planilhas.sugestao(conn, contrato_id, tipo, competencia, nova)


@router.get("/api/contratos/{contrato_id}/reajuste/sugestao")
def sugestao_reajuste(contrato_id: ID, competencia: str = Query(..., pattern=COMPETENCIA),
                      numero: int | None = Query(None, ge=1, le=999),
                      tipo: Literal["execucao", "projeto"] = Query("execucao"),
                      usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #276: o valor sugerido da medicao de reajuste da competencia, por data-base, com a origem e o ciclo.
    `numero` (o da planilha/carta): se a medicao de reajuste desse nº ja' existe e nao recebe o reajuste, nenhuma
    base (o campo nao aparece e nada vai sem a pessoa ver); a prevista desse nº traz a data-base que ja' tem. So' le.
    Issue #951: `tipo` e' o da planilha/carta (o projeto com execucao de mesmo nº e competencia nao recebe o
    reajuste); sem data-base no cadastro, `pedido_da_prevista` traz o pedido e a data-base que a prevista ja' tem."""
    _contrato_existe(conn, contrato_id)
    with db.leitura(conn):
        s = reajuste.sugestao_da_medicao(conn, contrato_id, competencia, numero)
        if numero is None:
            return s
        try:
            r = medicao_planilhas.reajuste_do_numero(conn, contrato_id, numero, competencia, tipo)
        except ValueError:
            return {**s, "bases": [], "data_base_mes": None, "data_base_digitavel": False}
        if r is not None and any(b["data_base_mes"] == r["data_base_mes"] for b in s["bases"]):
            s["data_base_mes"] = r["data_base_mes"]
        if r is not None and s["data_base_digitavel"] and r["valor_protocolado_centavos"] is not None:
            s["pedido_da_prevista"] = {"valor_centavos": r["valor_protocolado_centavos"],
                                       "data_base_mes": r["data_base_mes"]}
        return s


@router.get("/api/contratos/{contrato_id}/planilhas/avisos")
def avisos_planilha(contrato_id: ID, numero: int = Query(..., ge=1, le=999),
                    competencia: str = Query(..., pattern=COMPETENCIA),
                    periodo_inicio: datetime.date = Query(...),
                    periodo_fim: datetime.date | None = Query(None),
                    tipo: Literal["execucao", "projeto"] = Query("execucao"),
                    usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                    conn: sqlite3.Connection = Depends(conexao)):
    """Issue #289: os avisos de periodo (sobreposto, pulando dias, competencia anterior) enquanto a pessoa preenche a
    planilha/carta, pela mesma regra que o registro devolve, e o acumulado anterior e o saldo DESTE nº (a sugestao
    so' os da do nº que ela sugere). #925: tambem o periodo depois de hoje e depois do prazo de execucao, o nº que ja'
    existe, a prevista de outra competencia, a situacao da obra e a medicao anterior
    (`medicao_planilhas.avisos_da_tela`). So' le, de um retrato so'."""
    _contrato_existe(conn, contrato_id)
    with db.leitura(conn):
        acumulado = medicao_planilhas.acumulado_anterior(conn, contrato_id, tipo, numero, competencia)
        return {**medicao_planilhas.avisos_da_tela(conn, contrato_id, tipo, numero, competencia,
                                                   periodo_inicio.isoformat(),
                                                   periodo_fim.isoformat() if periodo_fim else None),
                **medicao_planilhas._saldo(conn, contrato_id, tipo, acumulado, None)}


MAX_ARQUIVOS_LEITURA = 2                # a medicao e, se vier separado, o reajuste


def _bytes_ate(arquivo: UploadFile, teto: int) -> bytes | None:
    """O conteudo do upload, ou None se passa do teto (lido em blocos: nao consome o resto)."""
    partes, total = [], 0
    while bloco := arquivo.file.read(64 * 1024):
        total += len(bloco)
        if total > teto:
            return None
        partes.append(bloco)
    return b"".join(partes)


@router.post("/api/contratos/{contrato_id}/planilhas/leitura")
def ler_planilha(contrato_id: ID, numero: int = Form(..., ge=1, le=999),
                 numero_orgao: int | None = Form(None, ge=1, le=9999),
                 competencia: str | None = Form(None, pattern=COMPETENCIA),
                 medicao_id: int | None = Form(None, ge=1, le=MAX_INT64),
                 medicao_valor: str | None = Form(None, max_length=40),
                 planilha: list[UploadFile] = File(...),
                 usuario: dict = Depends(exigir("editar_cadastros")),
                 conn: sqlite3.Connection = Depends(conexao)):
    """Issue #952: o valor da medicao N e o do reajuste lidos da(s) planilha(s) anexada(s) a abertura, com a celula
    de origem e a que confirmou, ou o motivo de ficarem vazios (`leitor_planilha`). So' le: nada se grava, e a tela
    so' preenche o campo que a pessoa nao digitou. `medicao_valor` (o valor ja' digitado ou lancado) so' confere o
    reajuste de um arquivo so' de reajuste. O nº no orgao, que o nome do arquivo e as abas podem trazer no lugar do nosso, e a
    competencia, que separa a planilha desta da de outra medicao, vem digitados (a Nova medicao, `numero_orgao`) ou da medicao
    que ja' existe (a revisao, `medicao_id`)."""
    _contrato_existe(conn, contrato_id)
    if medicao_id is not None:
        m = conn.execute("SELECT * FROM medicoes WHERE id=? AND contrato_id=?", (medicao_id, contrato_id)).fetchone()
        if m is None:
            raise HTTPException(404, "Medição não encontrada")
        numero_orgao, competencia = medicoes.no_orgao(conn, m)["numero"], m["competencia"]
    if len(planilha) > MAX_ARQUIVOS_LEITURA:
        raise HTTPException(422, f"Envie no máximo {MAX_ARQUIVOS_LEITURA} planilhas")
    medicao_centavos = None
    if medicao_valor:
        try:
            medicao_centavos = _centavos(medicao_valor)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
    lidos, grandes = [], []
    for a in planilha:
        nome = a.filename or "planilha.xlsx"
        dados = _bytes_ate(a, TETO_PLANILHA_XLSX)
        if dados is None:
            grandes.append(nome)
        else:
            lidos.append((nome, dados))
    r = leitor_planilha.ler_com_limite(lidos, numero, medicao_centavos,
                                       **medicao_planilhas.para_o_leitor(conn, contrato_id, numero, numero_orgao, competencia))
    for k in ("medicao", "reajuste"):
        for nome in grandes:
            aviso = (f"{nome} tem mais de {TETO_PLANILHA_XLSX // (1024 * 1024)} MB e não foi lido; digite o valor "
                     "conferindo na aba de resumo da planilha")
            if r[k]["valor_centavos"] is None and r[k]["motivo"] == "nenhuma planilha .xlsx anexada":
                r[k]["motivo"] = aviso
            else:
                r[k]["avisos"].append(aviso)
    return r


@router.post("/api/contratos/{contrato_id}/planilhas", status_code=201)
def registrar_planilha(contrato_id: ID,
                       numero: int = Form(..., ge=1, le=999),
                       tipo: Literal["execucao", "projeto"] = Form("execucao"),
                       competencia: str = Form(..., pattern=COMPETENCIA),
                       periodo_inicio: datetime.date = Form(...),
                       periodo_fim: datetime.date = Form(...),
                       valor: str = Form(..., max_length=40),
                       numero_orgao: int | None = Form(None, ge=1, le=9999),
                       reajuste_valor: str | None = Form(None, max_length=40),
                       reajuste_data_base: str | None = Form(None, pattern=COMPETENCIA),
                       oficio: UploadFile | None = File(None), planilha: UploadFile = File(...),
                       enviada: Literal["nao", "sim"] | None = Form(None),
                       enviado_em: str | None = Form(None, max_length=10),
                       meio: str | None = Form(None, max_length=medicao_planilhas.TETO_MEIO),
                       numero_protocolo: str | None = Form(None, max_length=500),
                       eml: UploadFile | None = File(None),
                       documentos: list[UploadFile] = File([]),
                       documentos_tipos: list[str] = Form([]),
                       planilha_pdf: UploadFile | None = File(None),
                       reajuste_xlsx: UploadFile | None = File(None),
                       reajuste_pdf: UploadFile | None = File(None),
                       reajuste_carta: UploadFile | None = File(None),
                       reajuste_justificativa: str | None = Form(None, max_length=500),
                       usuario: dict = Depends(exigir("editar_cadastros")),
                       conn: sqlite3.Connection = Depends(conexao)):
    """"Nova planilha/carta" na obra: a medicao entra em `planilha_gerada` com a versao 1; os avisos de periodo
    voltam junto com a gravacao (nao a impedem). Issue #276: com `reajuste_valor`, nasce tambem a medicao de reajuste
    de mesmo nº e competencia, em `prevista` (`medicao_planilhas._conferir_reajuste`).
    #925 (Nova medicao): com `enviada="sim"`, o envio por fora (data, meio, nº do protocolo ou link do SIGA, .eml)
    grava na MESMA transacao (`medicao_planilhas.registrar_com_envio`): tudo ou nada, porque o pedido congela no
    envio. #952: `documentos` (os arquivos) e `documentos_tipos` (o tipo de cada um, na mesma ordem) sao os documentos
    complementares anexados na abertura; entram na mesma transacao.
    #953 (parte B): a carta assinada so' e' pedida quando a planilha/carta ja' foi enviada por fora; a que o sistema
    envia e' montada e assinada no passo "Planilha e carta". `planilha_pdf`, `reajuste_xlsx` e `reajuste_pdf` (todos
    opcionais) sao os arquivos da planilha que entram nas cartas (Q5, Q9).
    #1078: o reajuste diferente do calculado pede `reajuste_justificativa`; o reajuste enviado por fora pede a carta
    dele (`reajuste_carta`), salvo onde o cadastro o junta na carta da medicao ou o manda sem carta."""
    from app import notas_envio
    from app.api_cartas_medicao import arquivo_validado     # import local: ele importa este modulo
    _contrato_existe(conn, contrato_id)
    envio = None
    if enviada == "sim":
        envio = {"enviado_em": enviado_em, "meio": meio, "numero_protocolo": numero_protocolo}
        try:
            medicao_planilhas.conferir_envio_da_nova(envio)     # recusa antes de gravar os anexos
        except ValueError as e:
            raise _erro_do_cliente(conn, e)
    arquivo_eml = (eml.filename, eml.file.read(notas_envio.TETO_EML + 1)) if envio and eml is not None and eml.filename \
        else None
    try:
        dados = {"numero": numero, "tipo": tipo, "competencia": competencia, "numero_orgao": numero_orgao,
                 "periodo_inicio": periodo_inicio.isoformat(), "periodo_fim": periodo_fim.isoformat(),
                 "valor_centavos": _centavos(valor),
                 "reajuste_centavos": (_centavos(reajuste_valor, com_sinal=True) if (reajuste_valor or "").strip()
                                       else None),
                 "reajuste_data_base": reajuste_data_base, "reajuste_justificativa": reajuste_justificativa}
        medicao_planilhas.conferir_registro(conn, contrato_id, dados)   # recusa antes de gravar os anexos
        if reajuste_carta is not None and not reajuste_carta.filename:
            reajuste_carta = None
        if reajuste_carta is not None and (envio is None or dados["reajuste_centavos"] is None):
            raise ValueError("A carta do reajuste vai com o reajuste enviado por fora")
        if envio is not None and dados["reajuste_centavos"] is not None and reajuste_carta is None and \
                cartas_medicao.carta_propria_do_reajuste(cartas_medicao.na_abertura_cadastro(conn, contrato_id)):
            raise ValueError("Anexe a carta do reajuste assinada: o reajuste enviado por fora vai com ela")
        if oficio is not None and not oficio.filename:
            oficio = None
        # #953 (Q8): onde a planilha/carta nao vai ao orgao (MT-PAR, SES, prefeituras) a carta e' a da nota e so'
        # existe depois: o registro dispensa. Nas outras, so' a planilha/carta ja' enviada por fora traz a carta; a
        # que vai pelo sistema e' montada e assinada no passo (parte B)
        if oficio is None and envio is not None and not planilha_envio.carta_opcional(conn, contrato_id):
            raise ValueError("Anexe a carta de ofício assinada")
        documentos = [d for d in documentos if d.filename]
        if len(documentos) != len(documentos_tipos):
            raise ValueError("Cada documento complementar precisa do tipo")
        planilha_envio.conferir_documentos_da_abertura(conn, contrato_id, tipo, documentos_tipos)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    validados = _anexos_validados(oficio, planilha)
    if envio is not None and validados[0] is not None:
        # #1079: o envio por fora da Nova medicao nao pede o nº do oficio: ele vem do cabecalho da carta assinada
        envio["numero_oficio"] = medicao_planilhas.oficio_da_carta(validados[0][0])
    da_planilha = [(t, *arquivo_validado(t, a)) for t, a in (("planilha_pdf", planilha_pdf),
                   ("reajuste_xlsx", reajuste_xlsx), ("reajuste_pdf", reajuste_pdf)) if a is not None and a.filename]
    carta_r = arquivo_validado("reajuste_carta", reajuste_carta) if reajuste_carta is not None else None
    complementares, soma = [], 0
    for t, d in zip(documentos_tipos, documentos, strict=True):
        nome, conteudo, ext = peca_validada(d)
        soma += len(conteudo)
        if soma > TETO_DOCUMENTOS_NA_ABERTURA:   # a soma, arquivo a arquivo: a requisicao nao segura 20 arquivos de 40 MB
            raise HTTPException(413, f"Os documentos complementares passam de {TETO_DOCUMENTOS_NA_ABERTURA // (1024 * 1024)} MB "
                                     "juntos: anexe o restante depois, na página da medição")
        complementares.append((t, nome, conteudo, ext))
    try:
        gravados = []
        for t, nome, conteudo, ext in complementares:    # depois de validar todos: a recusa nao deixa arquivo
            rel, sha = arquivos.gravar_bytes("planilhas", conteudo, ext)
            gravados.append({"tipo": t, "nome": nome, "arquivo": rel, "sha256": sha, "tamanho": len(conteudo),
                             "ext": ext})
        dos_arquivos = []
        for t, nome, conteudo in da_planilha:
            rel, sha = arquivos.gravar_bytes("planilhas", conteudo, cartas_medicao.ARQUIVOS[t][1])
            dos_arquivos.append({"tipo": t, "nome": nome, "arquivo": rel, "sha256": sha, "tamanho": len(conteudo)})
        carta_reajuste = None
        if carta_r is not None:
            rel, sha = arquivos.gravar_bytes("planilhas", carta_r[1], "pdf")
            carta_reajuste = {"nome": carta_r[0], "arquivo": rel, "sha256": sha, "tamanho": len(carta_r[1])}
        r = _gravar_e_registrar(conn, validados, lambda anexos: medicao_planilhas.registrar_com_envio(
            conn, usuario["id"], contrato_id, dados, anexos, envio, arquivo_eml, gravados, dos_arquivos,
            carta_reajuste))
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return _ler_grupos(conn, usuario["id"], r, validados)


@router.post("/api/medicoes/{medicao_id}/planilhas", status_code=201)
def revisar_planilha(medicao_id: ID,
                     motivo: str = Form("", max_length=1000),
                     periodo_inicio: datetime.date = Form(...),
                     periodo_fim: datetime.date = Form(...),
                     valor: str = Form(..., max_length=40),
                     oficio: UploadFile | None = File(None), planilha: UploadFile = File(...),
                     versao_vista: int | None = Form(None, ge=1),
                     usuario: dict = Depends(exigir("editar_cadastros")),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Revisao da planilha/carta (Rev01, Rev02...): versao nova, com motivo obrigatorio.
    #954 (parte D): na obra com o texto da carta cadastrado, a revisao nao traz a carta assinada: a carta dela e'
    montada no passo "Planilha e carta", como a da abertura, e sai com a revisao. Nas outras, a carta assinada segue
    obrigatoria (Q15 da #953)."""
    _medicao_existe(conn, medicao_id)
    if oficio is not None and not oficio.filename:
        oficio = None
    try:
        dados = {"motivo": motivo, "periodo_inicio": periodo_inicio.isoformat(),
                 "periodo_fim": periodo_fim.isoformat(), "valor_centavos": _centavos(valor), "versao_vista": versao_vista}
        m = medicao_planilhas.conferir_revisao(conn, medicao_id, dados)   # recusa antes de gravar os anexos
        montada = planilha_envio._tem_carta_montada(conn, dict(m))
        if montada and oficio is not None:
            raise ValueError("Esta obra tem o texto da carta cadastrado: a carta da revisão é montada no sistema")
        if not montada and oficio is None:
            raise ValueError("Anexe a carta de ofício assinada")
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    validados = _anexos_validados(oficio, planilha)
    try:
        r = _gravar_e_registrar(conn, validados, lambda anexos: medicao_planilhas.revisar(
            conn, usuario["id"], medicao_id, dados, anexos))
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return _ler_grupos(conn, usuario["id"], r, validados)


class VoltarIn(BaseModel):
    versao: int = Field(ge=1)
    motivo: str = Field(max_length=900)


@router.post("/api/medicoes/{medicao_id}/planilhas/voltar", status_code=201)
def voltar_a_versao_enviada(medicao_id: ID, dados: VoltarIn, usuario: dict = Depends(exigir("editar_cadastros")),
                            conn: sqlite3.Connection = Depends(conexao)):
    """A revisao registrada por engano, ainda nao enviada, sai da vez; a medicao volta a' versao que o orgao tem."""
    _medicao_existe(conn, medicao_id)
    try:
        r = medicao_planilhas.voltar_a_enviada(conn, usuario["id"], medicao_id, dados.versao, dados.motivo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    medicao_planilhas.ler_grupos_da_recebida(conn, usuario["id"], r)     # depois do registro, como a revisao
    return r


@router.post("/api/medicoes/{medicao_id}/reajuste-atrasado", status_code=201)
def registrar_reajuste_atrasado(medicao_id: ID,
                                valor: str = Form(..., max_length=40),
                                data_base_mes: str | None = Form(None, pattern=COMPETENCIA),
                                planilha: UploadFile | None = File(None),
                                usuario: dict = Depends(exigir("editar_cadastros")),
                                conn: sqlite3.Connection = Depends(conexao)):
    """Issue #966: o reajuste de uma medicao cuja planilha/carta ja' saiu sem ele ganha planilha/carta propria (a
    planilha de reajuste, .xlsx), e segue o passo "Planilha e carta" na pagina dele: a carta do reajuste e o envio num
    e-mail so' dele. `medicao_id` e' a principal (execucao, ou projeto sem execucao de mesmo nº). Issue #1073: na obra
    sem o passo "Planilha e carta" (MT-PAR), sem planilha: o reajuste entra como a medicao de reajuste prevista."""
    _medicao_existe(conn, medicao_id)
    try:
        dados = {"valor_centavos": _centavos(valor, com_sinal=True), "data_base_mes": data_base_mes or None}
        p, _, _, _ = medicao_planilhas.conferir_reajuste_atrasado(conn, medicao_id, dados)   # antes de gravar
        com_planilha = medicao_planilhas.com_passo_da_planilha(conn, p)
        if planilha is not None and not planilha.filename:
            planilha = None
        if com_planilha and planilha is None:
            raise ValueError("Anexe a planilha de reajuste")
        if not com_planilha and planilha is not None:
            raise ValueError("Esta obra não tem o passo Planilha e carta: o reajuste entra sem planilha")
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    if not com_planilha:
        try:
            return medicao_planilhas.registrar_reajuste_atrasado(conn, usuario["id"], medicao_id, dados, None)
        except ValueError as e:
            raise _erro_do_cliente(conn, e)
    validados = [None, (arquivos.anexo_que_abre(planilha, TETO_PLANILHA_XLSX, "xlsx")[1],
                        "xlsx")]
    try:
        return _gravar_e_registrar(conn, validados, lambda anexos: medicao_planilhas.registrar_reajuste_atrasado(
            conn, usuario["id"], medicao_id, dados, anexos))
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


@router.get("/api/medicoes/{medicao_id}/planilhas/comparacao")
def comparar_planilhas(medicao_id: ID, de: int | None = Query(None, ge=1, le=9999),
                       para: int | None = Query(None, ge=1, le=9999),
                       usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                       conn: sqlite3.Connection = Depends(conexao)):
    """Issue #610: o que mudou, item a item, entre duas versoes da planilha (sem parametros, a penultima e a
    ultima). So' le os xlsx guardados; nada se grava. Versao que o leitor nao reconhece: 200 com `comparavel` falso."""
    _medicao_existe(conn, medicao_id)
    try:
        return comparacao_planilhas.comparar(conn, medicao_id, de, para)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.get("/api/medicoes/{medicao_id}/planilhas/{planilha_id}/{peca}")
def baixar_anexo_planilha(medicao_id: ID, planilha_id: ID, peca: Literal["oficio", "planilha"],
                          usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                          conn: sqlite3.Connection = Depends(conexao)):
    """Gate Sol S3: o oficio e a planilha de cada versao, pela medicao dona da versao."""
    a = medicao_planilhas.anexo(conn, medicao_id, planilha_id, peca)
    if a is None or not a["arquivo"]:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    ext = "xlsx" if caminho.suffix == ".xlsx" else "pdf"
    tipo = arquivos.MIME_XLSX if ext == "xlsx" else arquivos.MIME
    nome = f"{'oficio' if peca == 'oficio' else 'planilha'}-medicao-{a['numero']}-versao-{a['versao']}.{ext}"
    return FileResponse(caminho, media_type=tipo, filename=nome, headers={"X-Content-Type-Options": "nosniff"})


# --- issue #284: boletim do orgao (spec 2026-10-20 §2.1, passo 3; D4) -----------------------------------------

@router.post("/api/medicoes/{medicao_id}/boletim", status_code=201)
def registrar_boletim(medicao_id: ID,
                      valor: str = Form(..., max_length=40),
                      data: datetime.date = Form(...),
                      numero_orgao: str | None = Form(None, max_length=100),
                      meio: Literal["smo", "oficio", "email", "carimbo", "ci", "outro"] | None = Form(None),
                      observacao: str | None = Form(None, max_length=500),
                      arquivo: UploadFile = File(...),
                      usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """"Registrar boletim": valor aprovado, data e nº digitados, com o PDF do orgao. Devolve pedido, aprovado e a
    diferenca. A origem (`aceito` ou `manual`) o servidor decide contra as leituras da capa que ele fez (#290)."""
    _medicao_existe(conn, medicao_id)
    try:
        tipo = conn.execute("SELECT tipo FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
        centavos = _centavos(valor, com_sinal=True)
        medicoes.conferir_sinal_do_aprovado(tipo, centavos)
        dados = {"valor_centavos": centavos, "data": data.isoformat(), "numero_orgao": numero_orgao,
                 "meio": meio, "observacao": observacao}
        medicoes.conferir_boletim(conn, medicao_id, dados)      # recusa antes de gravar o PDF
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    pdf = _pdf_validado(arquivo, TETO_PLANILHA)   # o pacote do SMO (capa, resumo, calculo, cronograma) passa de 10 MB
    m = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    capa = leituras = nao_conferido = contrato_da_capa = None
    por_ocr = False
    if medicoes.modelo_do_boletim(conn, m["contrato_id"]) == "mtpar":
        # issue #753: o servidor le o boletim de novo no registro: o de outra medicao, de outra obra ou do outro tipo
        # e' recusado aqui tambem, antes de o PDF ser guardado; as duas leituras do valor vao para a auditoria, com o
        # contrato que nao pode ser conferido
        lido, recusa, nao_conferido = _boletim_mtpar(conn, medicao_id, pdf)
        if recusa:
            raise HTTPException(422, recusa)
        if lido["documento"]:
            leituras = lido["leituras"]
    else:
        # issue #286: a capa do SMO lida do PDF (so' o texto), gravada com o boletim para a conferencia contra o
        # cadastro; so' a capa aprovada conta. O boletim de outra obra entra (a leitura ja' avisou), mas a capa dele nao vai ao
        # par nem se compara com este cadastro. Na capa so' imagem, o contrato e' o que a leitura por OCR deste PDF achou
        from app import capa_smo, leitura_smo
        lida = leitura_smo.ler_pdf_texto(pdf)["campos"]
        capa = lida if lida.get("situacao") == "APROVADA" else None
        contrato = lida.get("contrato")
        if contrato is None:
            contrato = capa_smo.contrato_lido_por_ocr(conn, medicao_id, arquivos.sha_de(pdf))
            por_ocr = contrato is not None
        nao_conferido = capa_smo.outra_obra(conn, m["contrato_id"], contrato, por_ocr=por_ocr)
        contrato_da_capa = contrato if nao_conferido else None
    caminho, sha = arquivos.gravar_bytes("boletins", pdf, "pdf")
    try:
        return medicoes.registrar_boletim(conn, usuario["id"], medicao_id, dados,
                                          {"arquivo": caminho, "sha256": sha, "capa": capa, "leituras": leituras,
                                           "contrato_nao_conferido": nao_conferido,
                                           "contrato_da_capa": contrato_da_capa, "contrato_por_ocr": por_ocr})
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


def _boletim_mtpar(conn: sqlite3.Connection, medicao_id: int, pdf: bytes) -> tuple[dict, str | None, str | None]:
    """Issue #753: o boletim da MT-PAR lido do PDF, a recusa dele para esta medicao (None: pode ser o dela) e, sem
    recusa, a frase do contrato que nao pode ser conferido com o do cadastro (None: conferiu, ou o PDF nao e' deste
    modelo)."""
    from app import leitura_boletim_mtpar
    m = conn.execute("SELECT m.numero, m.numero_orgao, m.tipo, c.numero_instrumento FROM medicoes m "
                     "JOIN contratos c ON c.id=m.contrato_id WHERE m.id=?", (medicao_id,)).fetchone()
    lido = leitura_boletim_mtpar.ler_pdf(pdf)
    recusa = leitura_boletim_mtpar.recusa(lido, m["tipo"], m["numero_orgao"] or m["numero"], m["numero_instrumento"])
    nao_conferido = None if recusa else leitura_boletim_mtpar.contrato_nao_conferido(lido, m["numero_instrumento"])
    return lido, recusa, nao_conferido


# as duas leituras do valor, pelo nome que a pessoa ve no documento
_LEITURA_DO_ROTULO = {"medicao": "Visto", "reajuste": "Total do reajuste"}
_SEM_VALOR_MTPAR = {
    "numero-nao-lido": "O nº da medição não foi lido no documento",
    "numero-divergente": "A capa e o Visto do boletim trazem medições diferentes",
    "valor-fora-do-rotulo": "O valor não saiu ao lado do rótulo no boletim",
    "controle-nao-lido": "A linha da medição não foi lida no controle financeiro",
    "leituras-divergentes": "As duas leituras do valor não batem",
}


def _ler_boletim_mtpar(conn: sqlite3.Connection, medicao_id: int, pdf: bytes, usuario_id: int) -> dict:
    """Issue #753: a leitura do boletim da MT-PAR para a tela. O valor so' e' proposto quando as duas leituras (a do
    rotulo e a do controle financeiro) sao a mesma quantia e o contrato pode ser conferido; senao a pessoa confere e
    digita, com as duas mostradas (`leituras`). A do controle financeiro vem com `pode_usar` quando a tela pode
    oferece-la num clique ("Usar este valor"): o valor nao foi proposto, o contrato foi conferido, a linha do quadro
    foi lida (fecha) e a leitura do rotulo nao existe ou e' a mesma quantia. Com o contrato por conferir nada e'
    oferecido (um clique registraria o valor do boletim de outra obra): a pessoa digita. O valor que entra pelo
    botao e' digitado pela pessoa (origem `manual`). O boletim de outra medicao, de outra obra ou do outro tipo volta em `recusa` e nada e' proposto."""
    from app import leitura_boletim_mtpar
    lido, recusa, nao_conferido = _boletim_mtpar(conn, medicao_id, pdf)
    base = {"modelo": "mtpar", "lido": False, "fonte": None, "campos": {}, "avisos": [], "leituras": [], "recusa": None}
    if recusa:
        return {**base, "recusa": recusa}
    if lido["motivo"] == "pdf-recusado":
        return {**base, "avisos": [lido.get("aviso") or "Não foi possível ler este PDF; digite os valores"]}
    if lido["documento"] is None:
        aviso = ("Este PDF não tem texto: confira no documento e digite o nº, a data e o valor aprovado"
                 if lido["motivo"] == "sem-texto"
                 else "Não foi possível reconhecer o boletim da MT-PAR neste PDF; digite os valores")
        return {**base, "avisos": [aviso]}
    c = lido["campos"]
    campos = {}
    if "numero" in c:
        campos["numero_orgao"] = str(c["numero"])
    if "data" in c:
        campos["data"] = c["data"]
    proposto = lido["ok"] and not nao_conferido
    if proposto:
        campos["valor_centavos"] = c["valor_centavos"]
    rotulo, controle = lido["leituras"]["rotulo_centavos"], lido["leituras"]["controle_centavos"]
    leituras = [{"fonte": _LEITURA_DO_ROTULO[lido["documento"]], "valor_centavos": rotulo, "pode_usar": False},
                {"fonte": "Controle financeiro", "valor_centavos": controle,
                 "pode_usar": (not proposto and not nao_conferido and controle is not None
                               and rotulo in (None, controle))}]
    avisos = []
    if lido["motivo"] == "numero-nao-lido" and lido["numero_do_rotulo"] is not None:
        # o numero so' saiu no rotulo do Visto: serviu para a recusa de "outra medicao", mas nao e' o numero lido
        avisos.append("O nº da medição só foi lido no rótulo do Visto, não na capa nem nos dados gerais do boletim: "
                      "confira no PDF e digite o nº e o valor aprovado")
    elif lido["motivo"] == "numero-nao-lido":
        avisos.append(f"{_SEM_VALOR_MTPAR['numero-nao-lido']}: confira no PDF se o boletim é desta medição e digite "
                      "o nº e o valor aprovado")
    elif lido["motivo"] == "numero-divergente" and lido["documento"] == "reajuste":
        avisos.append("A carta e a planilha do reajuste trazem medições diferentes: confira no PDF e digite o valor "
                      "aprovado")
    elif not lido["ok"]:
        avisos.append(f"{_SEM_VALOR_MTPAR[lido['motivo']]}: confira no PDF e digite o valor aprovado")
    competencia = conn.execute("SELECT competencia FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
    if mes := leitura_boletim_mtpar.outro_mes(lido, competencia, medicao_planilhas.periodos(conn, [medicao_id]).get(medicao_id)):
        avisos.append(mes)
    if nao_conferido:
        avisos.append(f"{nao_conferido}. Confira no PDF se o boletim é desta obra e digite o valor aprovado")
    if len(campos) == 3:
        _guardar_leitura(conn, medicao_id, pdf, campos, "texto", usuario_id)
    return {**base, "lido": bool(campos), "fonte": "texto" if campos else None, "campos": campos, "avisos": avisos,
            "leituras": leituras}


def _guardar_leitura(conn: sqlite3.Connection, medicao_id: int, pdf: bytes, campos: dict, fonte: str | None,
                     usuario_id: int) -> None:
    """Gate Sol, rodada 2 (#290): so' a leitura completa e do boletim desta medicao pode dar `aceito`; a mesma leitura
    repetida nao duplica, e ficam so' as LEITURAS_GUARDADAS mais recentes da medicao (tabela de apoio)."""
    with db.mutacao(conn):
        conn.execute("INSERT OR IGNORE INTO medicao_boletim_leituras (medicao_id, sha256, numero_orgao, data, "
                     "valor_centavos, fonte, usuario_id) VALUES (?,?,?,?,?,?,?)",
                     (medicao_id, arquivos.sha_de(pdf), campos["numero_orgao"], campos["data"],
                      campos["valor_centavos"], fonte, usuario_id))
        conn.execute("DELETE FROM medicao_boletim_leituras WHERE medicao_id=? AND id NOT IN (SELECT id FROM "
                     "medicao_boletim_leituras WHERE medicao_id=? ORDER BY id DESC LIMIT ?)",
                     (medicao_id, medicao_id, LEITURAS_GUARDADAS))


LEITURAS_GUARDADAS = 20     # issue #290: leituras da capa guardadas por medicao para a origem `aceito`


@router.post("/api/medicoes/{medicao_id}/boletim/leitura")
def ler_capa_do_boletim(medicao_id: ID, arquivo: UploadFile = File(...),
                        usuario: dict = Depends(exigir("editar_cadastros")),
                        conn: sqlite3.Connection = Depends(conexao)):
    """Issue #290: le a capa do SMO do PDF arrastado (leitor deterministico da #285) e devolve o nº, a data e o
    valor propostos para a pessoa conferir. O boletim so' se registra no "Registrar boletim"; aqui so' fica guardado o
    que foi lido de qual PDF, para o registro saber se os campos sao os lidos (origem `aceito`, gate Sol rodada 1).
    Na execucao o valor e' o dos precos iniciais (o da NF da medicao); no reajuste, o do reajustamento."""
    from app import capa_smo, leitura_smo
    m = conn.execute("SELECT numero, numero_orgao, tipo, estado, contrato_id, valor_protocolado_centavos FROM medicoes "
                     "WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise HTTPException(404, "Medição não encontrada")
    # code-review: a medicao que nao recebe boletim nao gasta leitura (nem OCR) no servidor; as mesmas recusas do
    # registro (`conferir_boletim`)
    if m["estado"] in ("cancelada", "desistida"):
        raise HTTPException(422, f"{medicoes.nome_medicao(m['numero'], m['tipo'])} está "
                                 f"{medicoes.rotulo_estado(m['estado'])}: não recebe boletim")
    if medicoes.desconta_na_nota(m):
        raise HTTPException(422, medicoes.REAJUSTE_NEGATIVO_SEM_BOLETIM)
    mtpar = medicoes.modelo_do_boletim(conn, m["contrato_id"]) == "mtpar"
    if m["estado"] == "planilha_gerada" and not mtpar:
        raise HTTPException(422, "Registre o envio da planilha/carta antes do boletim do órgão")
    pdf = _pdf_validado(arquivo, TETO_PLANILHA)
    if mtpar:
        return _ler_boletim_mtpar(conn, medicao_id, pdf, usuario["id"])     # issue #753: o modelo da MT-PAR
    r = leitura_smo.ler_pdf(pdf)
    avisos = list(r["avisos"])
    c = r["campos"]
    por_ocr = r["fonte"] == "ocr"
    outra_obra = capa_smo.outra_obra(conn, m["contrato_id"], c.get("contrato"), por_ocr=por_ocr)
    if outra_obra:
        # nada e' proposto e a leitura nao vale para `aceito`: um clique registraria os valores de outra obra
        frase = f"{outra_obra[0].lower()}{outra_obra[1:]}"
        if por_ocr:
            capa_smo.guardar_lido_por_ocr(conn, usuario["id"], medicao_id, arquivos.sha_de(pdf), c["contrato"])
            aviso = f"Confira se este boletim é desta obra: {frase}. Se o PDF for o certo, digite os valores"
        else:
            aviso = f"Este boletim é de outra obra: {frase}. Confira se o PDF é o certo; se for, digite os valores"
        return {"lido": False, "fonte": None, "campos": {}, "avisos": [aviso]}
    if r["motivo"] == "nao-aprovada":
        # capa lida, mas o orgao ainda nao aprovou: nada e' proposto (a pessoa digita, se o boletim for outro)
        return {"lido": False, "fonte": r["fonte"], "campos": {},
                "avisos": [f"A capa não está aprovada (situação: {c.get('situacao') or '—'}); digite os valores do boletim"]}
    campos = {}
    da_medicao = True
    if "numero" in c:
        campos["numero_orgao"] = str(c["numero"])
        # code-review: o PDF de outra medicao nao passa calado (o nº do orgao manda onde difere do da Lotufo, D6);
        # gate Sol, rodada 2: e a leitura dele nao vale para `aceito` nesta medicao
        esperado = m["numero_orgao"] or m["numero"]
        if c["numero"] != esperado:
            da_medicao = False
            avisos.insert(0, f"A capa é da {c['numero']}ª medição e esta é a {esperado}ª: confira se o PDF é o certo")
    if "data_realizacao" in c:
        campos["data"] = c["data_realizacao"]
    valor = c.get("reajuste_centavos" if m["tipo"] == "reajuste" else "valor_centavos")
    if valor is not None and valor < 0:
        # gate Sol, rodada 1: aprovado negativo nao e' boletim neste produto (o registro recusa): nada e' proposto
        return {"lido": False, "fonte": None, "campos": {},
                "avisos": ["A capa traz valor negativo, que não se registra como boletim: o reajuste negativo é "
                           "descontado na nota da medição. Confira se o PDF é o certo"]}
    if valor is not None:
        campos["valor_centavos"] = valor
    if not campos and not avisos:
        avisos.append("Não foi possível ler a capa do boletim neste PDF; digite os valores")
    if da_medicao and len(campos) == 3:
        _guardar_leitura(conn, medicao_id, pdf, campos, r["fonte"], usuario["id"])
    return {"lido": bool(campos), "fonte": r["fonte"] if campos else None, "campos": campos, "avisos": avisos}


@router.get("/api/medicoes/{medicao_id}/boletins/{atesto_id}")
def baixar_boletim(medicao_id: ID, atesto_id: ID,
                   usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    a = medicoes.arquivo_boletim(conn, medicao_id, atesto_id)
    if a is None or not a["arquivo"]:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type=arquivos.MIME, filename=f"boletim-medicao-{a['numero']}-{atesto_id}.pdf",
                        headers={"X-Content-Type-Options": "nosniff"})


class DiferencaVista(BaseModel):
    boletim_id: int
    aprovado_centavos: int
    pedido_centavos: int


class AceiteDiferencaIn(BaseModel):
    justificativa: str = Field(..., max_length=1000)
    visto: DiferencaVista | None = None     # o que a janela mostrava


@router.post("/api/medicoes/{medicao_id}/diferenca-aceita", status_code=201)
def aceitar_diferenca(medicao_id: ID, dados: AceiteDiferencaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #288: "Aceitar a diferença" do boletim vigente abaixo do pedido, com justificativa (operacao e
    engenharia; a diretoria so' le). Tira o aviso "aprovado abaixo do pedido" ate' o proximo boletim abaixo."""
    _medicao_existe(conn, medicao_id)
    try:
        return {"id": medicoes.aceitar_diferenca(conn, usuario["id"], medicao_id, dados.justificativa,
                                                 dados.visto.model_dump() if dados.visto else None)}
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


@router.post("/api/medicoes/{medicao_id}/periodo-confirmado", status_code=201)
def confirmar_periodo(medicao_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #925: "Está certo assim" no aviso de periodo fora de ordem (operacao e engenharia; a diretoria so' le).
    O aviso some enquanto o periodo for o confirmado (`avisos_medicao.confirmar_periodo`)."""
    from app import avisos_medicao
    _medicao_existe(conn, medicao_id)
    try:
        return {"id": avisos_medicao.confirmar_periodo(conn, usuario["id"], medicao_id)}
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


# --- issue #283: planilha/carta enviada por fora e nº do SIGA (spec 2026-10-20 §2.1, passo 2; E3) ---------------

@router.post("/api/medicoes/{medicao_id}/planilhas/envio-externo", status_code=201)
def envio_externo_planilha(medicao_id: ID,
                           enviado_em: str = Form(..., max_length=10),
                           meio: str = Form(..., max_length=medicao_planilhas.TETO_MEIO),
                           # pagina da medicao (04/12/2026): o campo unico "Processo ou link do SIGA" (o link vai ate'
                           # 300; o nº do processo continua ate' 100, conferido em `medicao_planilhas`) e o oficio
                           numero_protocolo: str | None = Form(None, max_length=medicao_planilhas.TETO_PROCESSO_OU_LINK),
                           numero_oficio: str | None = Form(None, max_length=40),
                           # a versao que a tela mostrava: e' dela o envio, mesmo com revisao registrada no meio
                           versao: int | None = Form(None, ge=1),
                           # a pessoa leu que a versao foi descartada e confirma que ela foi ao orgao
                           descartada_vista: bool = Form(False),
                           eml: UploadFile | None = File(None),
                           usuario: dict = Depends(exigir("editar_cadastros")),
                           conn: sqlite3.Connection = Depends(conexao)):
    """"Registrar envio por fora" da planilha/carta (ou de uma revisao dela): data, meio, oficio, nº do processo ou
    link do SIGA e .eml."""
    from app import notas_envio
    _medicao_existe(conn, medicao_id)
    dados = {"enviado_em": enviado_em, "meio": meio, "numero_protocolo": numero_protocolo,
             "numero_oficio": numero_oficio, "versao": versao, "descartada_vista": descartada_vista}
    try:
        medicao_planilhas.conferir_envio_externo(conn, medicao_id, dados)   # recusa antes de ler o .eml
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    arquivo = (eml.filename, eml.file.read(notas_envio.TETO_EML + 1)) if eml is not None and eml.filename else None
    if not (numero_oficio or "").strip():
        # #1079: sem o nº digitado, o da carta assinada da versao (lido fora da transacao: a leitura roda em subprocesso)
        dados["numero_oficio"] = medicao_planilhas.oficio_da_carta_vigente(conn, medicao_id, versao)
    try:
        r = medicao_planilhas.registrar_envio_externo(conn, usuario["id"], medicao_id, dados, arquivo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    if r["repetida"]:
        medicao_planilhas.ler_grupos_da_recebida(conn, usuario["id"], r["repetida"])     # depois do registro, como a revisao
    return {k: v for k, v in r.items() if k != "eml"}      # o caminho do .eml gravado fica no servidor


def desfazer_http(conn: sqlite3.Connection, acao) -> dict:
    """O desfazer do envio por fora (planilha/carta e espelho): 403 de outro usuario, 409 do que nao se desfaz mais
    (prazo, algo depois, ja' desfeito), 422 do resto. Comum a `api_espelhos`."""
    from app import desfazer
    try:
        acao()
    except desfazer.SemPermissao as e:
        conn.rollback()
        raise HTTPException(403, str(e)) from None
    except desfazer.NaoDesfaz as e:
        conn.rollback()
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        raise _erro_do_cliente(conn, e) from None
    return {"ok": True}


class DesfazerEnvioIn(BaseModel):
    # o `envio_auditoria_id` que o registro devolveu: desfaz esse envio, e nao o ultimo que outra pessoa registrou
    envio_auditoria_id: int | None = Field(None, ge=1)


@router.post("/api/medicoes/{medicao_id}/planilhas/envio-externo/desfazer")
def desfazer_envio_externo_planilha(medicao_id: ID, dados: DesfazerEnvioIn | None = None,
                                    usuario: dict = Depends(exigir("editar_cadastros")),
                                    conn: sqlite3.Connection = Depends(conexao)):
    """O "Desfazer" (15 s na tela) do envio por fora da planilha/carta: ate' 60 s, de quem registrou ou do
    administrador, sem nada depois (`medicao_planilhas.desfazer_envio_externo`)."""
    _medicao_existe(conn, medicao_id)
    envio_id = dados.envio_auditoria_id if dados else None
    return desfazer_http(conn, lambda: medicao_planilhas.desfazer_envio_externo(conn, usuario, medicao_id, envio_id))


class NumeroSigaIn(BaseModel):
    numero: str = Field(max_length=100)


@router.post("/api/medicoes/{medicao_id}/planilhas/numero-siga")
def numero_siga_planilha(medicao_id: ID, dados: NumeroSigaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                         conn: sqlite3.Connection = Depends(conexao)):
    """O nº do SIGA que o orgao devolve depois do envio da planilha/carta (pelo sistema ou por fora)."""
    _medicao_existe(conn, medicao_id)
    try:
        medicao_planilhas.registrar_numero_siga(conn, usuario["id"], medicao_id, dados.numero)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}

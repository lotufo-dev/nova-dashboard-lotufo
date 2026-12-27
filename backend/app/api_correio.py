"""Conta Microsoft de cada usuario: conectar, ver o estado e mandar um e-mail de teste."""
import logging
import sqlite3
import threading
import time
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app import auditoria, cobranca_certidoes, correio, db, falhas_envio, graph, instalacao, respostas_orgao
from app.api_auth import conexao
from app.api_medicoes import ID, MAX_INT64
from app.permissoes import exigir

router = APIRouter(prefix="/api/correio")
log = logging.getLogger("app.api_correio")

# Estado do login por codigo de dispositivo, POR USUARIO, em memoria do processo (reiniciar o
# servidor no meio cancela o login; a pessoa pede outro codigo).
_LOGINS: dict[int, dict] = {}
_CODIGO: dict[int, str] = {}       # device_code do login mais recente de cada pessoa (nao vai para a tela)
_LOCK = threading.Lock()
_NENHUM = {"estado": "nenhum", "user_code": None, "verification_uri": None}


def _status(usuario_id: int, conn=None) -> dict:
    """O estado da conta para Minha conta e a moldura. `recusa`: a Microsoft recusou a conexao salva (data da primeira
    recusa e os e-mails nao enviados desde entao); `remetente_cobranca`: a pessoa e' quem envia a cobranca automatica de
    certidoes (decisao 3 do dono); `envio_desligado`: a instalacao nao envia e-mail (a frase neutra);
    `redirecionado_para`: o redirecionamento de teste ligado (a faixa "Copia de teste"; "" se mal configurado)."""
    cfg = correio.configuracao()
    with _LOCK:
        login = dict(_LOGINS.get(usuario_id, _NENHUM))
    proprio = conn is None
    conn = conn or db.get_conn()
    try:
        sit = falhas_envio.situacao_da_conta(conn, usuario_id)
        remetente = cobranca_certidoes.remetente(conn)
    finally:
        if proprio:
            conn.close()
    try:
        redirecionado = correio.redirecionamento()
    except graph.ErroGraph:                      # ligado e mal configurado: nada sai, mas a faixa aparece
        redirecionado = ""
    return {"configurado": bool(cfg["client_id"] and cfg["tokens_dir"]) or bool(cfg["simulador"]),
            # com o simulador o envio sai sem conta (dev e prova): conta como conectada, como a conferencia diz
            "conectado": correio.conectado(usuario_id) or bool(cfg["simulador"]), "login": login,
            "assinatura": correio.assinatura(usuario_id) is not None,
            "recusa": sit if sit["recusada_em"] else None,
            "remetente_cobranca": bool(remetente and remetente["id"] == usuario_id),
            "envio_desligado": not instalacao.ligada(),
            "redirecionado_para": redirecionado}


@router.get("/status")
def status(usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    # B-09 (10/10/2026): a diretoria abre /conta (e-mail e senha); so' ler o estado, as acoes seguem editar_cadastros
    return _status(usuario["id"], conn)


@router.post("/conferir")
def conferir(usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """Minha conta, ao abrir (decisao 1 do dono, 03/12/2026): pergunta a' Microsoft se a conexao salva ainda vale, com
    teto de tempo (`correio.TETO_CONFERIR`). `conferencia`: ok | reconectar | sem_resposta | nao_conectada |
    indisponivel; `conta`: o endereco que envia (so' com ok). A recusa fica gravada para o avatar, o sino e a Inicio."""
    r = correio.conferir_conta(conn, {"id": usuario["id"], "email": usuario["email"]})
    return {**_status(usuario["id"], conn), "conferencia": r["resultado"], "conta": r["conta"]}


def _gravar(usuario_id: int, device_code: str, estado: dict) -> None:
    """So' o acompanhamento do codigo mais recente da pessoa muda o estado: com dois cliques seguidos em Conectar,
    o primeiro, ao expirar, nao apaga o "conectado" do segundo (14/10/2026)."""
    with _LOCK:
        if _CODIGO.get(usuario_id) == device_code:
            _LOGINS[usuario_id] = estado


def _auditar_conexao(usuario_id: int) -> None:
    """A ligacao da conta Microsoft fica na auditoria: quem ligou, o endereco que passa a enviar por ela e, se ele e' o
    login de outra pessoa, o nome dela (o codigo da tela vale para qualquer conta que o digite; aceitar e' decisao do
    dono, docs/adr/0029). Nenhum token nem codigo entra. Falha aqui nao derruba a conexao, que ja' esta' feita."""
    try:
        conn = db.get_conn()
        try:
            u = conn.execute("SELECT id, email FROM usuarios WHERE id=?", (usuario_id,)).fetchone()
            conta = (correio.conferir_conta(conn, dict(u))["conta"] or "").lower() or None      # None: sem resposta de quem e'
            dona = conn.execute("SELECT nome FROM usuarios WHERE lower(email)=? AND id<>?", (conta, usuario_id)).fetchone()
            with db.mutacao(conn):
                auditoria.registrar(conn, usuario_id, "correio.conta_conectada", "usuario", usuario_id, None,
                                    {"conta": conta, **({"login_de": dona["nome"]} if dona else {})})
        finally:
            conn.close()
    except Exception:
        log.exception("a ligacao da conta Microsoft do usuario %s nao ficou na auditoria", usuario_id)


def _acompanhar(usuario_id: int, cfg: dict, device_code: str, intervalo: int, expira: float) -> None:
    while time.time() < expira:
        time.sleep(intervalo)
        try:
            r = graph.concluir_device_code(cfg["tenant"], cfg["client_id"], device_code,
                                           correio.arquivo_token(usuario_id))
        except Exception as e:      # qualquer falha vira "erro" na tela; nao deixa o "aguardando" preso para sempre
            msg = str(e) if isinstance(e, graph.ErroGraph) else "Não foi possível concluir a conexão; tente de novo"
            _gravar(usuario_id, device_code, {"estado": "erro", "erro": msg, "user_code": None,
                                              "verification_uri": None})
            return
        if r != "pendente":
            if r == "ok":                # a conexao nova desfaz a recusa da antiga (docs/adr/0029)
                falhas_envio.limpar_recusa_sem_conexao(usuario_id)
            _gravar(usuario_id, device_code, {"estado": r, "user_code": None, "verification_uri": None})
            if r == "ok":                # depois de a tela saber: a Microsoft pode demorar a dizer de quem e' a conta
                _auditar_conexao(usuario_id)
            return
    _gravar(usuario_id, device_code, {"estado": "expirado", "user_code": None, "verification_uri": None})


@router.post("/conectar")
def conectar(usuario: dict = Depends(exigir("editar_cadastros"))):
    cfg = correio.configuracao()
    if not (cfg["client_id"] and cfg["tokens_dir"]):
        raise HTTPException(422, "Microsoft 365 não configurado neste servidor "
                                 "(DASH_GRAPH_CLIENT_ID / DASH_GRAPH_TOKENS_DIR) — ver docs/runbook.md")
    uid = usuario["id"]
    # Ver e reservar sob a mesma trava: dois cliques juntos (ou duas abas) pedem UM codigo a' Microsoft; o segundo
    # recebe o "aguardando" do primeiro. _status pega a mesma trava (nao reentrante): so' depois de solta-la.
    with _LOCK:
        antes = _LOGINS.get(uid)
        aguardando = (antes or {}).get("estado") == "aguardando"
        if not aguardando:
            _LOGINS[uid] = {"estado": "aguardando", "user_code": None, "verification_uri": None}
            _CODIGO.pop(uid, None)
    if aguardando:
        return _status(uid)
    # Da reserva ate' o acompanhamento rodando, qualquer falha (Microsoft, resposta incompleta, thread que nao sobe)
    # desfaz a reserva: o "aguardando" nunca fica preso sem ninguem para conclui-lo ou expira-lo.
    try:
        d = graph.iniciar_device_code(cfg["tenant"], cfg["client_id"], correio.ESCOPOS_LOGIN)
        login = {"estado": "aguardando", "user_code": d["user_code"], "verification_uri": d["verification_uri"]}
        acompanhamento = threading.Thread(target=_acompanhar, daemon=True, args=(
            uid, cfg, d["device_code"], int(d["interval"]), time.time() + int(d["expires_in"])))
        with _LOCK:
            _LOGINS[uid] = login
            _CODIGO[uid] = d["device_code"]
        acompanhamento.start()
    except Exception as e:
        with _LOCK:
            _CODIGO.pop(uid, None)
            if antes is None:
                _LOGINS.pop(uid, None)
            else:
                _LOGINS[uid] = antes
        if isinstance(e, graph.ErroGraph):
            raise HTTPException(502, str(e)) from None
        raise HTTPException(502, "Não foi possível pedir o código à Microsoft; tente de novo") from None
    return _status(uid)


@router.post("/teste")
def teste(usuario: dict = Depends(exigir("editar_cadastros")),
          conn: sqlite3.Connection = Depends(conexao)):
    c_usuario = {"id": usuario["id"], "email": usuario["email"]}
    # Minha conta diz a causa (decisao do dono, 03/12/2026): `codigo` envio_desligado (a instalacao, nao a conta),
    # reconectar (a Microsoft recusou a conexao salva; a recusa fica gravada) ou erro.
    try:
        instalacao.exigir_envio()          # issue #417: a copia recusa antes de falar com o Microsoft 365
    except instalacao.EnvioDesligado as e:
        raise HTTPException(422, {"mensagem": str(e), "codigo": "envio_desligado"}) from None
    try:
        try:
            destino = correio.cliente(usuario["id"], usuario["email"]).remetente()
        except graph.TokenRecusado:        # antes do envio: a recusa vale para a conta como no envio
            falhas_envio.marcar_recusa(conn, usuario["id"], correio.arquivo_token(usuario["id"]))
            raise
        eid = correio.enviar_e_registrar(
            conn, c_usuario, "teste", [destino], [], "Dashboard Lotufo — teste de envio",
            "<p>Este e-mail confirma que a Dashboard Lotufo consegue enviar pela sua conta.</p>",
            [("teste.txt", "Anexo de teste da Dashboard Lotufo.\n".encode("utf-8"))])
    except graph.ErroGraph as e:
        codigo = "reconectar" if isinstance(e, graph.TokenRecusado) else "erro"
        raise HTTPException(422, {"mensagem": str(e), "codigo": codigo}) from None
    try:
        redirecionado = correio.redirecionamento()
    except graph.ErroGraph:
        redirecionado = None
    return {"envio_id": eid, "remetente": destino, "redirecionado_para": redirecionado}


@router.post("/respostas/ler")
def ler_respostas(usuario: dict = Depends(exigir("editar_cadastros")),
                  conn: sqlite3.Connection = Depends(conexao)):
    """Issue #644: a tela de quem envia chama ao entrar e a cada 5 minutos. Le so' as conversas dos envios da propria
    pessoa, com a conta Microsoft dela (o servidor le as de todos a cada 10 minutos, #957: a chamada da tela so' traz
    antes a resposta que ja' chegou); quem so' consulta (diretoria) nao tem a permissao e nada e' lido para ela.
    Sem conta conectada ou com o Graph fora do ar: lista vazia, sem erro."""
    return {"novas": respostas_orgao.ler(conn, {"id": usuario["id"], "email": usuario["email"]})}


class VistasIn(BaseModel):
    ate: int = Field(ge=1, le=MAX_INT64)       # a ultima resposta que o aviso mostrou (`ate` de `nao-vistas`)
    grupo: Literal["resposta", "faturamento", "empresa", "terceiro", "devolucao", "devolucao_espelho"] | None = None      # o do aviso; sem ele, todos


@router.get("/respostas/nao-vistas")
def respostas_nao_vistas(usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
                         conn: sqlite3.Connection = Depends(conexao)):
    """Issue #654: o aviso flutuante. Vem do banco, nao do retorno da leitura: a resposta registrada em outra sessao
    (ou com a pessoa fora) aparece ao entrar. Desde a #957, de qualquer envio: a resposta avisa todos que operam
    medicoes, e o visto e' de cada pessoa."""
    return respostas_orgao.nao_vistas(conn, usuario["id"])


@router.post("/respostas/vistas/{mid}")
def marcar_respostas_vistas(mid: ID, dados: VistasIn, usuario: dict = Depends(exigir("editar_cadastros")),
                            conn: sqlite3.Connection = Depends(conexao)):
    """Fechar o aviso ou abrir a resposta: as respostas daquela medicao nao avisam mais ESTA pessoa (#957)."""
    return {"marcadas": respostas_orgao.marcar_vistas(conn, usuario["id"], mid, dados.ate, dados.grupo)}


@router.get("/remetente")
def remetente(usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False))):
    """A conta que aparece em "De:" no envio (a conta Microsoft conectada)."""
    try:
        return {"remetente": correio.cliente(usuario["id"], usuario["email"]).remetente(), "erro": None}
    except graph.ErroGraph as e:
        return {"remetente": None, "erro": str(e)}


@router.get("/contatos")
def contatos(q: str = Query(default="", max_length=100), todos: bool = False,
             usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
             conn: sqlite3.Connection = Depends(conexao)):
    return correio.contatos(conn, usuario["id"], q, todos)


@router.get("/assinatura")
def ver_assinatura(usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False))):
    a = correio.assinatura(usuario["id"])
    if a is None:
        raise HTTPException(404, "Sem assinatura cadastrada")
    return Response(a[0], media_type=a[1], headers={"Cache-Control": "no-store"})


@router.post("/assinatura")
def gravar_assinatura(arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    dados = arquivo.file.read(correio.ASSINATURA_MAX + 1)
    try:
        correio.gravar_assinatura(conn, usuario["id"], dados)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _status(usuario["id"])


@router.delete("/assinatura")
def remover_assinatura(usuario: dict = Depends(exigir("editar_cadastros")),
                       conn: sqlite3.Connection = Depends(conexao)):
    try:
        correio.remover_assinatura(conn, usuario["id"])
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _status(usuario["id"])


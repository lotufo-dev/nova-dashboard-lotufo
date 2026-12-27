"""O que a conta Microsoft recusou e o e-mail que nao saiu por isso (Minha conta, decisoes 1 e 4 do dono em 03/12/2026;
docs/adr/0029; migracao 108).

Duas fontes, so' de fatos que o proprio sistema viu:
- a RECUSA da conta (`conta_microsoft_recusas`): a Microsoft pediu a pessoa de novo (`graph.PEDE_A_PESSOA`) ao renovar o token da pessoa
  (`graph.TokenRecusado`), num envio ou na conferencia ao abrir Minha conta. Guarda a data da primeira recusa ate' a
  conta voltar a funcionar: um envio que sai, a conferencia boa ou a conexao nova tiram a linha;
- o ENVIO QUE NAO SAIU (`envios_falhos`): o Graph recusou antes de enviar (o e-mail com certeza nao saiu; o "envio
  incerto" nao entra aqui, ele segura a reserva e tem o proprio aviso). Um por objeto (`tipo` + `chave`); quem chama
  `correio.enviar_e_registrar` com `falha=` decide o objeto. O mesmo objeto que sai depois resolve a linha; na cobranca
  de certidoes, a rodada que sai resolve todas as que ficaram (ela cobra a lista do dia, que inclui a de antes), e a
  rodada do dia util sem nada a cobrar tambem.

`situacao(conn, usuario_id)` e' a leitura unica da conta para o avatar, o sino, Minha conta e a Inicio. Nada aqui le ou
grava token: a recusa vem da excecao, e o detalhe gravado e' a mensagem que a tela ja' mostra.
"""
from __future__ import annotations

import datetime
import logging
import os

from app import db, tempo

log = logging.getLogger("app.falhas_envio")

# O envio automatico que cobra a lista do dia: a rodada que sai substitui as que nao sairam antes.
SUBSTITUI_AS_ANTERIORES = {"cobranca_certidoes"}
COBRANCA = "cobranca_certidoes"
# o detalhe da falha do envio automatico cujo remetente do cadastro nao tem conta ativa (desativado, ou login trocado)
SEM_QUEM_ENVIE = "Ninguém com conta ativa envia este e-mail"
OFICIOS = ("pleito_reajuste", "pleito_reiteracao", "carta_prazo", "conclusao")          # `pleitos._tipo_envio`
_FIM = ("cancelada", "desistida")
ETAPAS_DA_NOTA = ("nota", "unico")       # as de `protocolo.ETAPAS_DA_NOTA`, que importa o correio
DETALHE_MAX = 300


def _carimbo(texto: str | None) -> datetime.datetime | None:
    if not texto:
        return None
    try:
        dt = datetime.datetime.fromisoformat(texto)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=datetime.timezone.utc)


# --- recusa da conta ---------------------------------------------------------------------------------------

def marcar_recusa(conn, usuario_id: int, arquivo_token=None) -> None:
    """A Microsoft recusou o token da pessoa agora. Fica a data da PRIMEIRA recusa (o "Interrompido em"). A linha que
    ficou para tras (o token foi regravado depois dela, e a limpeza falhou) ja' nao vale: a recusa nova poe a data de
    agora, senao `_recusada_em` a esconderia e o avatar, o sino e Minha conta nao acenderiam."""
    with db.mutacao(conn):
        velha = conn.execute("SELECT 1 FROM conta_microsoft_recusas WHERE usuario_id=?", (usuario_id,)).fetchone()
        if velha and arquivo_token is not None and _recusada_em(conn, usuario_id, arquivo_token) is None:
            conn.execute("UPDATE conta_microsoft_recusas SET recusada_em=datetime('now') WHERE usuario_id=?", (usuario_id,))
        else:
            conn.execute("INSERT OR IGNORE INTO conta_microsoft_recusas (usuario_id) VALUES (?)", (usuario_id,))


def limpar_recusa(conn, usuario_id: int) -> None:
    """A conta voltou a funcionar (envio que saiu, conferencia boa, conexao nova)."""
    with db.mutacao(conn):
        conn.execute("DELETE FROM conta_microsoft_recusas WHERE usuario_id=?", (usuario_id,))


def limpar_recusa_sem_conexao(usuario_id: int) -> None:
    """A conexao nova concluida no acompanhamento do codigo (thread sem conexao propria). Falha aqui so' vai ao log: a
    recusa velha deixa de valer de qualquer jeito, porque o arquivo do token novo e' mais novo que ela (`_recusada_em`)."""
    try:
        conn = db.get_conn()
        try:
            limpar_recusa(conn, usuario_id)
        finally:
            conn.close()
    except Exception:
        log.exception("recusa da conta Microsoft nao apagada depois da conexao nova (usuario %s)", usuario_id)


def _recusada_em(conn, usuario_id: int, arquivo_token=None) -> datetime.datetime | None:
    """A data da recusa que ainda vale. O token gravado DEPOIS dela (conexao nova ou renovacao boa, que regravam o
    arquivo) a desfaz, mesmo que a linha nao tenha saido."""
    r = conn.execute("SELECT recusada_em FROM conta_microsoft_recusas WHERE usuario_id=?", (usuario_id,)).fetchone()
    em = _carimbo(r["recusada_em"]) if r else None
    if em is None or arquivo_token is None:
        return em
    try:
        gravado = datetime.datetime.fromtimestamp(os.path.getmtime(arquivo_token), tz=datetime.timezone.utc)
    except (OSError, ValueError):
        return em
    # o carimbo do banco tem precisao de segundo: o token gravado no mesmo segundo da recusa nao a desfaz
    return None if gravado - em > datetime.timedelta(seconds=1) else em


# --- envio que nao saiu ------------------------------------------------------------------------------------

def registrar(conn, usuario_id: int | None, tipo: str, chave: str, assunto: str | None, motivo: str,
              detalhe: str | None = None, contrato_id: int | None = None, medicao_id: int | None = None,
              objeto_id: int | None = None) -> None:
    """O e-mail do objeto (`tipo`, `chave`) nao saiu. A segunda falha do mesmo objeto aberto soma na mesma linha."""
    detalhe = (detalhe or "")[:DETALHE_MAX] or None
    with db.mutacao(conn):
        mudou = conn.execute(
            "UPDATE envios_falhos SET tentativas=tentativas+1, ultima_em=datetime('now'), motivo=?, detalhe=?, "
            "usuario_id=COALESCE(?, usuario_id), assunto=COALESCE(?, assunto) WHERE tipo=? AND chave=? AND resolvido_em IS NULL",
            (motivo, detalhe, usuario_id, assunto, tipo, chave)).rowcount
        if not mudou:
            conn.execute(
                "INSERT INTO envios_falhos (usuario_id, tipo, chave, assunto, motivo, detalhe, contrato_id, medicao_id, "
                "objeto_id) VALUES (?,?,?,?,?,?,?,?,?)",
                (usuario_id, tipo, chave, assunto, motivo, detalhe, contrato_id, medicao_id, objeto_id))


def resolver(conn, tipo: str, chave: str) -> None:
    """O objeto saiu: a falha aberta dele fecha. Chamada DENTRO da transacao que registra o envio
    (`correio.registrar_envio`): o registro e a baixa da falha vao juntos ou nenhum vai."""
    if tipo in SUBSTITUI_AS_ANTERIORES:
        conn.execute("UPDATE envios_falhos SET resolvido_em=datetime('now') WHERE tipo=? AND resolvido_em IS NULL", (tipo,))
    else:
        conn.execute("UPDATE envios_falhos SET resolvido_em=datetime('now') WHERE tipo=? AND chave=? AND resolvido_em IS NULL",
                     (tipo, chave))


def abertas(conn, tipo: str | None = None) -> list[dict]:
    """As falhas sem resolucao, da mais nova para a mais antiga (`tipo` filtra)."""
    onde, params = ("AND f.tipo=?", (tipo,)) if tipo else ("", ())
    return [dict(r) for r in conn.execute(
        "SELECT f.*, u.nome AS conta FROM envios_falhos f LEFT JOIN usuarios u ON u.id=f.usuario_id "
        f"WHERE f.resolvido_em IS NULL {onde} ORDER BY f.ultima_em DESC, f.id DESC", params)]


def superada(conn, falha: dict) -> bool:
    """A falha segue aberta, mas nao ha' mais o que enviar: o protocolo que saiu por fora ou foi descartado, a nota de
    medicao que ja' passou da protocolacao (registrada a' mao), a resposta de um pedido do orgao que ja' foi atendido, o oficio
    enviado ou descartado, o espelho que outra versao substituiu ou que saiu por fora, e a planilha/carta, o complemento e os
    assinados que ja' foram por outro caminho.
    Conferido na leitura: reaberto o pedido ou desfeita a protocolacao, a falha volta a aparecer."""
    if falha["tipo"] == "resposta_pedido":
        from app import respostas_orgao      # import local: respostas_orgao importa este modulo
        return not respostas_orgao.pedido_aberto(conn, falha["medicao_id"], falha["objeto_id"])
    if falha["tipo"] in OFICIOS:
        r = conn.execute("SELECT situacao FROM pleitos WHERE id=?", (falha["objeto_id"],)).fetchone()
        return r is None or r["situacao"] in ("enviado", "descartado")
    if falha["tipo"] in ("espelho", "planilha", "planilha_complemento", "assinados"):
        return _medicao_ja_seguiu(conn, falha)
    if falha["tipo"] != "protocolo":
        return False
    p = conn.execute("SELECT situacao, etapa FROM protocolos WHERE id=?", (falha["objeto_id"],)).fetchone()
    if p is None:
        return False
    if p["situacao"] in ("enviado", "descartado"):
        return True
    m = conn.execute("SELECT estado FROM medicoes WHERE id=?", (falha["medicao_id"],)).fetchone()
    return (p["etapa"] in ETAPAS_DA_NOTA and m is not None
            and m["estado"] in ("protocolada", "recebida", "cancelada", "desistida"))


def _medicao_ja_seguiu(conn, falha: dict) -> bool:
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (falha["medicao_id"],)).fetchone()
    if m is None or m["estado"] in _FIM:
        return True
    if falha["tipo"] == "espelho":
        e = conn.execute("SELECT situacao, envio_externo_em FROM espelhos WHERE id=?", (falha["objeto_id"],)).fetchone()
        return (e is None or e["situacao"] != "vigente" or e["envio_externo_em"] is not None
                or m["estado"] in ("nota_emitida", "protocolada", "recebida"))
    if falha["tipo"] == "assinados":
        return conn.execute("SELECT 1 FROM medicao_assinados_envios WHERE ? IN (medicao_id, reajuste_id) AND criado_em>=? "
                            "AND (origem='externo' OR envio_id IS NOT NULL)", (m["id"], falha["ultima_em"])).fetchone() is not None
    from app import planilha_envio      # import local: planilha_envio importa o correio, que importa este modulo
    if falha["tipo"] == "planilha_complemento":
        return planilha_envio._recusa_complemento(conn, dict(m)) is not None
    if m["estado"] not in planilha_envio.ESTADOS_ENVIO:       # o boletim chegou: a planilha/carta nao se envia mais
        return True
    v = planilha_envio._vigente(conn, m["id"])
    return v is None or v["versao"] <= planilha_envio._ultima_enviada(conn, dict(m))


# --- a leitura unica --------------------------------------------------------------------------------------

def situacao(conn, usuario_id: int, arquivo_token=None) -> dict:
    """A situacao da conta Microsoft da pessoa que o sistema guardou (sem chamar a Microsoft): `recusada_em` (ISO no fuso
    de Cuiaba, ou None) e, desde a recusa, os e-mails da conta que nao sairam (`nao_enviados`) e quantos deles sao a
    cobranca automatica de certidoes (`cobrancas`). O avatar, o sino, Minha conta e a Inicio leem daqui."""
    em = _recusada_em(conn, usuario_id, arquivo_token)
    if em is None:
        return {"recusada_em": None, "nao_enviados": 0, "cobrancas": 0}
    desde = em.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    linhas = [f for f in abertas(conn) if f["usuario_id"] == usuario_id and f["ultima_em"] >= desde
              and not superada(conn, f)]                    # a mesma conta de Envios e do sino
    return {"recusada_em": tempo.para_local(em).isoformat(timespec="seconds"), "nao_enviados": len(linhas),
            "cobrancas": sum(1 for r in linhas if r["tipo"] == COBRANCA)}


def situacao_da_conta(conn, usuario_id: int) -> dict:
    """A FUNCAO UNICA da situacao da conta Microsoft guardada no servidor, sem chamar a Microsoft: o ponto do avatar e
    Minha conta (`/api/correio/status`), o sino (`sino._conta`) e a Inicio leem daqui. Com o simulador, sem Microsoft
    365 ou sem conta conectada nao ha' recusa (a conta desconectada e' outro estado, `correio.conectado`)."""
    from app import correio      # import local: correio importa este modulo
    cfg = correio.configuracao()
    if cfg["simulador"] or not (cfg["client_id"] and cfg["tokens_dir"]) or not correio.conectado(usuario_id):
        return {"recusada_em": None, "nao_enviados": 0, "cobrancas": 0}
    return situacao(conn, usuario_id, correio.arquivo_token(usuario_id))

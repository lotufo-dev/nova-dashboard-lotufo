"""O sino do topo: o que o servidor ja' sabe que deu errado ou chegou, junto numa lista so' (so' leitura).

Nada aqui grava nem decide regra nova: cada item le a mesma fonte da tela que ja' mostra o fato (a situacao dos
servicos de `monitoramento`; a reserva de envio de `envio_reserva`; a conta Microsoft de `correio`; as
respostas nao vistas de `respostas_orgao`). Os textos sao o vocabulario aprovado pelo dono.

Quem ve o que (o recorte e' daqui, a rota so' exige `editar_cadastros`; a diretoria nao tem sino):
- nivel 0, falhas do servidor: so' quem tem `administrar`, com destino ao cartao do servico em Administracao >
  Monitoramento; o item, o texto e o tempo de cada um sao os de `monitoramento.situacao`;
- nivel 1, envio da nota retido (reserva com mais de `envio_reserva.IDADE_MINIMA_LIBERACAO` minutos): quem envia;
- nivel 2, o envio que nao saiu (`falhas_envio`, docs/adr/0029): o e-mail recusado pela conta Microsoft (quem
  envia) e a cobranca de certidoes nao enviada (so' a administracao); e a conta Microsoft da propria pessoa,
  desconectada ou recusada pela Microsoft ("precisa reconectar"), so' para quem envia e-mail; e, para todos que operam
  medicoes, as que esperam resposta numa conversa que ninguem le mais, porque quem enviou foi desativado ou esta' sem a
  conta Microsoft (`respostas_orgao.sem_leitura`);
- nivel 3, resposta do orgao (ou do faturamento, na conversa do espelho) que a pessoa nao viu: de qualquer envio,
  para todos que operam medicoes (#957; a mesma lista do aviso flutuante). O e-mail que voltou entra aqui, em
  linha propria: ninguem respondeu.

`quando` e' o momento do fato: a ultima copia, sincronizacao ou leitura boa (o "desde" do titulo), o erro, a reserva,
a resposta. A conta desconectada nao tem registro de quando o token sumiu: vale a hora do pedido; a recusada vale a
data da primeira recusa.
A lista sai por nivel crescente e, no mesmo nivel, do mais novo ao mais antigo.
"""
import datetime

from app import cobranca_certidoes, correio, envio_reserva, falhas_envio, medicoes, monitoramento, nome_obra, respostas_orgao, tempo
from app.permissoes import tem

_UTC = datetime.timezone.utc
# RM sem rodada bem-sucedida por este tempo, contado corrido (noite e fim de semana contam): a regra mora no
# Monitoramento (`monitoramento.RM_ATRASO`)
RM_ATRASO = monitoramento.RM_ATRASO
OBJETO_MAX = 120
_MONITORAMENTO = {"tipo": "admin", "aba": "monitoramento"}


def _instante(texto: str | None) -> datetime.datetime | None:
    """Carimbo do banco (UTC ingenuo), ISO com fuso ou com "Z" -> instante aware; None quando nao se le."""
    if not texto:
        return None
    try:
        dt = datetime.datetime.fromisoformat(texto.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=_UTC)


def _hora(dt: datetime.datetime, agora: datetime.datetime) -> str:
    """"HH:MM" se for hoje (em Cuiaba), senao "DD/MM às HH:MM"."""
    local = tempo.para_local(dt)
    if local.date() == tempo.para_local(agora).date():
        return local.strftime("%H:%M")
    return local.strftime("%d/%m às %H:%M")


def _horas(dt: datetime.datetime, agora: datetime.datetime) -> int:
    return max(0, int((agora - dt).total_seconds() // 3600))


def _iso(dt: datetime.datetime) -> str:
    return tempo.para_local(dt).isoformat(timespec="seconds")


def _item(id_: str, tipo: str, nivel: int, titulo: str, objeto: str, quando: datetime.datetime, destino: dict,
          **extra) -> dict:
    return {"id": id_, "tipo": tipo, "nivel": nivel, "titulo": titulo, "objeto": objeto, "quando": _iso(quando),
            "destino": destino, **extra, "_quando": quando}


def _curto(texto: str) -> str:
    texto = " ".join((texto or "").split())
    texto = texto[:1].upper() + texto[1:]
    return texto if len(texto) <= OBJETO_MAX else texto[:OBJETO_MAX - 1].rstrip() + "…"


def _medicao_e_obra(m, obra: str | None) -> str:
    """"15ª Medição · MT-388"; o reajuste e a medicao de projeto dizem o tipo, como em toda tela (`medicoes.titulo`)."""
    titulo = medicoes.titulo({"numero": m["numero"], "tipo": m["tipo"]})
    return f"{titulo}{nome_obra.SEPARADOR}{obra}" if obra else titulo


# --- nivel 0: administracao --------------------------------------------------------------------------------

def _servicos(conn, agora: datetime.datetime) -> list[dict]:
    """Os servicos em falha do Monitoramento cujo item ja' entra no sino: a regra e o texto sao os de
    `monitoramento.situacao` (a mesma conta do cartao, da faixa e da aba). O destino e' o cartao do servico."""
    out = []
    for chave, s in monitoramento.itens_do_sino(conn, agora):
        quando = _instante(s["quando"]) or agora
        id_ = "auditoria" if s["titulo"] == "Registro da auditoria adulterado" else monitoramento.ANCORAS[chave]
        out.append(_item(f"{id_}:{_iso(quando)}", "falha", 0, s["titulo"], s["objeto"], quando,
                         {**_MONITORAMENTO, "secao": monitoramento.ANCORAS[chave]}))
    return out


# --- niveis 1 a 3: quem envia ------------------------------------------------------------------------------

def _envios_retidos(conn, agora: datetime.datetime) -> list[dict]:
    """O envio da nota (protocolo das etapas `nota` e `unico`) reservado ha' `IDADE_MINIMA_LIBERACAO` minutos ou mais:
    a partir dai a reserva ja' se libera (`envio_reserva.liberar_manual`), depois de conferir os Enviados."""
    limite = (agora - datetime.timedelta(minutes=envio_reserva.IDADE_MINIMA_LIBERACAO)).astimezone(_UTC)
    out = []
    for p in conn.execute(
            "SELECT p.id, p.contrato_id, p.envio_reservado_em, u.nome AS quem FROM protocolos p "
            "LEFT JOIN usuarios u ON u.id=p.envio_reservado_por WHERE p.envio_reservado_em IS NOT NULL AND p.envio_reservado_em <= ? AND p.etapa IN ('nota','unico') "
            "ORDER BY p.id", (limite.strftime("%Y-%m-%d %H:%M:%S"),)).fetchall():
        m = conn.execute("SELECT m.id, m.numero, m.tipo FROM protocolo_medicoes pm JOIN medicoes m ON m.id=pm.medicao_id "
                         "WHERE pm.protocolo_id=? ORDER BY m.tipo='reajuste', m.id LIMIT 1", (p["id"],)).fetchone()
        if m is None:
            continue
        em = _instante(p["envio_reservado_em"])
        quem = p["quem"] or "outro usuário"      # o mesmo nome da recusa de envio reservado (`envio_reserva`)
        out.append(_item(f"envio-retido:{p['id']}:{_iso(em)}", "falha", 1,
                         "Nota enviada: falta concluir o registro do envio"
                         if envio_reserva.ja_saiu(conn, "protocolos", p["id"])
                         else f"Envio da nota retido: confira os Enviados de {quem}",
                         _medicao_e_obra(m, nome_obra.do_contrato(conn, p["contrato_id"])), em,
                         {"tipo": "medicao", "contrato_id": p["contrato_id"], "medicao_id": m["id"],
                          "passo": "envio"}))
    return out


def _conta(conn, usuario: dict, agora: datetime.datetime) -> list[dict]:
    """A conta Microsoft da pessoa desconectada, com o correio configurado (com o simulador ninguem conecta), ou
    recusada pela Microsoft (a recusa guardada em `falhas_envio`, a mesma leitura do avatar e de Minha conta)."""
    cfg = correio.configuracao()
    if cfg["simulador"] or not (cfg["client_id"] and cfg["tokens_dir"]):
        return []
    if not correio.conectado(usuario["id"]):
        return [_item("conta", "falha", 2, "Conta Microsoft desconectada", "Envio de e-mails pelo sistema suspenso", agora,
                      {"tipo": "conta"})]
    sit = falhas_envio.situacao_da_conta(conn, usuario["id"])
    em = _instante(sit["recusada_em"])
    if em is None:
        return []
    return [_item(f"conta-recusada:{_iso(em)}", "falha", 2, "Conta Microsoft: precisa reconectar",
                  "A Microsoft não aceita mais a conexão salva.", em, {"tipo": "conta"})]


# o que nao saiu e o passo da medicao em que se manda de novo
_NAO_ENVIADO = {"protocolo": ("Protocolo não enviado: recusado", "envio"), "planilha": ("Planilha não enviada: recusada", "planilha"),
                "planilha_complemento": ("Complemento não enviado: recusado", "planilha"),
                "assinados": ("Documentos assinados não enviados: recusados", "analise"),
                "espelho": ("Espelho não enviado: recusado", "espelhos"), "resposta_pedido": ("Resposta não enviada: recusada", "analise")}


def _nao_enviados(conn) -> list[dict]:
    """O e-mail que nao saiu porque a Microsoft recusou a conta de quem enviou (`falhas_envio`), enquanto ele nao
    sai (o envio que sai fecha a falha) nem segue por outro caminho. Para quem envia, como o envio retido."""
    out = []
    for f in falhas_envio.abertas(conn):
        if f["motivo"] != "reconectar" or falhas_envio.superada(conn, f):
            continue
        if f["tipo"] in falhas_envio.OFICIOS:
            p = conn.execute("SELECT numero_oficio FROM pleitos WHERE id=?", (f["objeto_id"],)).fetchone()
            out.append(_item(f"oficio-nao-enviado:{f['id']}", "falha", 2, "Ofício não enviado: recusado pela conta Microsoft",
                             nome_obra.SEPARADOR.join(x for x in (p["numero_oficio"], nome_obra.do_contrato(conn, f["contrato_id"])) if x),
                             _instante(f["ultima_em"]) or tempo.agora_utc(), {"tipo": "prazos", "contrato_id": f["contrato_id"]}))
            continue
        if f["tipo"] not in _NAO_ENVIADO or f["medicao_id"] is None:
            continue
        titulo, passo = _NAO_ENVIADO[f["tipo"]]
        m = conn.execute("SELECT id, numero, tipo, contrato_id FROM medicoes WHERE id=?", (f["medicao_id"],)).fetchone()
        if m is None:
            continue
        em = _instante(f["ultima_em"]) or tempo.agora_utc()
        out.append(_item(f"protocolo-nao-enviado:{f['id']}", "falha", 2, f"{titulo} pela conta Microsoft",
                         _medicao_e_obra(m, nome_obra.do_contrato(conn, m["contrato_id"])), em,
                         {"tipo": "medicao", "contrato_id": m["contrato_id"], "medicao_id": m["id"], "passo": passo}))
    return out


def _cobrancas_nao_enviadas(conn, agora: datetime.datetime) -> list[dict]:
    """A cobranca automatica de certidoes que nao saiu (uma por dia), ate' uma rodada sair, e a que pode nao ter saido
    (`cobranca_certidoes.nao_confirmada`): so' a administracao, com o destino em Administracao > Envios."""
    incerta = cobranca_certidoes.nao_confirmada(conn, tempo.para_local(agora))
    out = [] if incerta is None else [_item(
        f"cobranca-nao-confirmada:{incerta['em']}", "falha", 2, "Cobrança de certidões: pode não ter saído",
        f"Confira os Enviados de {incerta['conta'] or 'quem envia'}", _instante(incerta["em"]) or agora,
        {"tipo": "admin", "aba": "envios"})]
    falhas = falhas_envio.abertas(conn, falhas_envio.COBRANCA)
    if not falhas:
        return out
    n = len(falhas)
    em = _instante(falhas[0]["ultima_em"]) or tempo.agora_utc()
    conta = falhas[0]["conta"]
    return [*out, _item(f"cobranca-nao-enviada:{falhas[-1]['id']}:{n}", "falha", 2,
                  f"Cobrança de certidões: {n} {'e-mail não enviado' if n == 1 else 'e-mails não enviados'}",
                  f"Cobrança automática pela conta de {conta}" if conta else "Cobrança automática de certidões", em,
                  {"tipo": "admin", "aba": "envios"})]


_POR_QUE_NAO_LE = {"desativada": "Conta de {} desativada", "desconectada": "Conta Microsoft de {} desconectada",
                   "recusada": "Conta Microsoft de {}: precisa reconectar"}


def _respostas_sem_leitura(conn, usuario: dict, agora: datetime.datetime) -> list[dict]:
    """As medicoes que esperam resposta numa conversa que ninguem le mais (`respostas_orgao.sem_leitura`), um item por
    quem enviou. A propria pessoa ja' tem o aviso da conta dela (`_conta`)."""
    por_pessoa: dict[int, list[tuple[int, dict]]] = {}
    for mid, conversas in respostas_orgao.sem_leitura(conn).items():
        # a medicao conta uma vez por pessoa, mesmo com a conversa do orgao e a do faturamento paradas
        for uid, p in {p["usuario_id"]: p for p in conversas}.items():
            if uid != usuario["id"]:
                por_pessoa.setdefault(uid, []).append((mid, p))
    out = []
    for uid, paradas in por_pessoa.items():
        mid, p = paradas[0]
        nomes = []
        for m_id, x in paradas:
            m = conn.execute("SELECT numero, tipo FROM medicoes WHERE id=?", (m_id,)).fetchone()
            nomes.append(_medicao_e_obra(m, nome_obra.do_contrato(conn, x["contrato_id"])))
        # desde quando: a desativacao ou a recusa; a conta desconectada nao tem registro (vale a hora do pedido)
        desde = (conn.execute("SELECT MAX(criado_em) FROM audit_log WHERE entidade='usuario' AND entidade_id=? AND "
                              "acao='usuario.atualizar' AND json_extract(depois, '$.ativo')=0", (str(uid),)).fetchone()[0]
                 if p["motivo"] == "desativada" else falhas_envio.situacao_da_conta(conn, uid)["recusada_em"])
        n = len(paradas)
        out.append(_item(f"respostas-sem-leitura:{uid}:{p['motivo']}:{n}", "falha", 2,
                         f"{n} {'medição' if n == 1 else 'medições'} com as respostas por e-mail sem leitura",
                         _curto(f"{_POR_QUE_NAO_LE[p['motivo']].format(p['nome'])}: {', '.join(nomes)}"),
                         _instante(desde) or agora,
                         {"tipo": "medicao", "contrato_id": p["contrato_id"], "medicao_id": mid}))
    return out


def _titulo_da_resposta(r: dict) -> str:
    """O aviso automatico do servidor de e-mail nao e' resposta de ninguem: o titulo diz o que ele avisou. A mensagem de um
    colega ou da consorciada na conversa nao e' do orgao: o titulo diz quem escreveu."""
    if r["grupo"] in ("resposta", "faturamento"):
        return f"{r['orgao']} respondeu"
    if r["grupo"] in ("empresa", "terceiro"):
        return f"{r['quem']} escreveu na conversa com o órgão"
    return ("E-mail não entregue: confira o endereço" if r["nao_entregue"]
            else "Aviso do servidor de e-mail: confira a entrega")


def _respostas(conn, usuario: dict, agora: datetime.datetime) -> list[dict]:
    out = []
    for r in respostas_orgao.nao_vistas(conn, usuario["id"]):
        em = _instante(r["recebida_em"]) or agora
        out.append(_item(f"{r['grupo']}:{r['medicao_id']}:{r['ate']}", "resposta", 3, _titulo_da_resposta(r),
                         _medicao_e_obra(r, r["obra"]), em,
                         {"tipo": "medicao", "contrato_id": r["contrato_id"], "medicao_id": r["medicao_id"],
                          "passo": "notas" if r.get("faturamento") else "analise"},       # #996
                         medicao_id=r["medicao_id"], ate=r["ate"], ids=r["ids"], grupo=r["grupo"]))
    return out


def itens(conn, usuario: dict, agora: datetime.datetime | None = None) -> list[dict]:
    """Os itens do sino da pessoa, por nivel e, no mesmo nivel, do mais novo ao mais antigo."""
    agora = agora or tempo.agora_utc()
    perfil = usuario["perfil"]
    out: list[dict] = []
    if tem(perfil, "administrar"):
        out += _servicos(conn, agora) + _cobrancas_nao_enviadas(conn, agora)
    if tem(perfil, "editar_cadastros"):
        out += (_envios_retidos(conn, agora) + _nao_enviados(conn) + _conta(conn, usuario, agora)
                + _respostas_sem_leitura(conn, usuario, agora)
                + _respostas(conn, usuario, agora))
    out.sort(key=lambda i: i["_quando"], reverse=True)
    out.sort(key=lambda i: i["nivel"])
    for i in out:
        del i["_quando"]
    return out


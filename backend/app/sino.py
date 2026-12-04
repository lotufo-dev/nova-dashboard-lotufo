"""O sino do topo: o que o servidor ja' sabe que deu errado ou chegou, junto numa lista so' (so' leitura).

Nada aqui grava nem decide regra nova: cada item le a mesma fonte da tela que ja' mostra o fato (Saude do backup, do
RM, do SIGA, do radar e da Seguranca; a reserva de envio de `envio_reserva`; a conta Microsoft de `correio`; as
respostas nao vistas de `respostas_orgao`). Os textos sao o vocabulario aprovado pelo dono.

Quem ve o que (o recorte e' daqui, a rota so' exige `editar_cadastros`; a diretoria nao tem sino):
- nivel 0, falhas do servidor: so' quem tem `administrar`, com destino a aba Saude da Administracao;
- nivel 1, envio da nota retido (reserva com mais de `envio_reserva.IDADE_MINIMA_LIBERACAO` minutos): quem envia;
- nivel 2, a conta Microsoft da propria pessoa desconectada (so' quem envia e-mail);
- nivel 3, resposta do orgao nao vista: a de quem enviou (a mesma lista do aviso flutuante).

`quando` e' o momento do fato: a ultima copia, sincronizacao ou leitura boa (o "desde" do titulo), o erro, a reserva,
a resposta. A conta desconectada nao tem registro de quando o token sumiu: vale a hora do pedido.
A lista sai por nivel crescente e, no mesmo nivel, do mais novo ao mais antigo.
"""
import datetime

from app import (backup, correio, envio_reserva, instalacao, licitacoes, medicoes, nome_obra, respostas_orgao, rm, seguranca,
                 siga, tempo)
from app.permissoes import tem

_UTC = datetime.timezone.utc
# RM sem rodada bem-sucedida por este tempo, contado corrido (noite e fim de semana contam)
RM_ATRASO = datetime.timedelta(hours=3)
OBJETO_MAX = 120
_SAUDE = {"tipo": "admin", "aba": "saude"}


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

def _backup(agora: datetime.datetime) -> list[dict]:
    """Snapshot atrasado pelo criterio do backup (`atrasado`, 2 h). Sem snapshot nenhum nao ha' "desde" para
    escrever: a Saude continua mostrando o caso."""
    externa = backup.pasta_externa() is not None and instalacao.ligada()
    s = backup.situacao(backup.pasta_local(), externa, agora)
    out = []
    ultimo = _instante(s["ultimo_backup"])
    if s["atrasado"] and ultimo is not None:
        local = tempo.para_local(ultimo)
        dia = "hoje" if local.date() == tempo.para_local(agora).date() else local.strftime("em %d/%m")
        out.append(_item(f"backup:{_iso(ultimo)}", "falha", 0, f"Backup sem cópia há {_horas(ultimo, agora)} h",
                         f"Última cópia válida {dia} às {local.strftime('%H:%M')}", ultimo, _SAUDE))
    if externa:
        erros = [(_instante(s[f"{chave}_erro_em"]), s[f"{chave}_erro"])
                 for chave in ("ultima_copia_externa", "ultima_copia_externa_arquivos") if s[f"{chave}_erro"]]
        if erros:
            em, erro = max(erros, key=lambda e: e[0] or agora)
            em = em or agora
            out.append(_item(f"copia-externa:{_iso(em)}", "falha", 0, "Cópia externa dos arquivos não feita",
                             _curto(erro), em, _SAUDE))
    return out


def _rm(conn, agora: datetime.datetime) -> list[dict]:
    """3 h corridas sem rodada bem-sucedida, so' com o RM configurado e ligado. Sem rodada boa nenhuma, conta da
    primeira tentativa; sem rodada nenhuma (o servidor acabou de ganhar o RM), nada."""
    if rm.de_ambiente() is None or not instalacao.ligada():
        return []
    boa = conn.execute("SELECT MAX(terminado_em) FROM rm_sincronizacoes WHERE estado='success'").fetchone()[0]
    desde = _instante(boa) or _instante(conn.execute("SELECT MIN(iniciado_em) FROM rm_sincronizacoes").fetchone()[0])
    if desde is None or agora - desde <= RM_ATRASO:
        return []
    ultima = conn.execute("SELECT estado FROM rm_sincronizacoes ORDER BY id DESC LIMIT 1").fetchone()
    objeto = ("A última sincronização terminou com erro" if ultima and ultima[0] == "failed"
              else f"Sem sincronização bem-sucedida há {_horas(desde, agora)} h")
    return [_item(f"rm:{_iso(desde)}", "falha", 0, f"RM sem sincronizar desde {_hora(desde, agora)}", objeto, desde,
                  _SAUDE)]


def _siga(conn, agora: datetime.datetime) -> list[dict]:
    s = siga.saude(conn)
    lido = _instante(s["ultima_leitura"])
    if not s["atrasado"] or lido is None:
        return []
    return [_item(f"siga:{_iso(lido)}", "falha", 0, f"SIGA sem leitura desde {_hora(lido, agora)}",
                  f"Sem leitura automática há {_horas(lido, agora)} h", lido, _SAUDE)]


def _radar(conn, agora: datetime.datetime) -> list[dict]:
    """O cartao critico do radar por leitura atrasada; o critico so' por fonte com problema, com a leitura em dia,
    nao e' "sem leitura" e fica na Saude."""
    s = licitacoes.saude(conn)
    lido = _instante(s["lido_em"])
    if s["situacao"] != "critico" or not s["atrasada"] or lido is None:
        return []
    return [_item(f"radar:{_iso(lido)}", "falha", 0, f"Radar de licitações sem leitura desde {_hora(lido, agora)}",
                  f"Sem leitura automática há {_horas(lido, agora)} h", lido, _SAUDE)]


def _seguranca(conn, agora: datetime.datetime) -> list[dict]:
    """A cadeia da auditoria quebrada (resultado guardado da conferencia horaria: nada se recalcula aqui) e o alerta
    critico mais recente do bloco Seguranca, fora o da cadeia."""
    out = []
    criticos = [i for i in seguranca.itens(conn, agora) if i["nivel"] == "critico"]
    cadeia = next((i for i in criticos if i["mensagem"] == seguranca.CADEIA_QUEBRADA), None)
    if cadeia is not None:
        em = _instante(cadeia["data"]) or agora
        out.append(_item(f"auditoria:{_iso(em)}", "falha", 0, "Registro da auditoria adulterado",
                         "Um registro foi alterado ou apagado fora do sistema", em, _SAUDE))
    outros = sorted((i for i in criticos if i["mensagem"] != seguranca.CADEIA_QUEBRADA),
                    key=lambda i: _instante(i["data"]) or agora, reverse=True)
    if outros:
        em = _instante(outros[0]["data"]) or agora
        out.append(_item(f"seguranca:{_iso(em)}", "falha", 0, "Alerta crítico de segurança",
                         _curto(outros[0]["mensagem"]), em, _SAUDE))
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
                         f"Envio da nota retido: confira os Enviados de {quem}",
                         _medicao_e_obra(m, nome_obra.do_contrato(conn, p["contrato_id"])), em,
                         {"tipo": "medicao", "contrato_id": p["contrato_id"], "medicao_id": m["id"],
                          "passo": "envio"}))
    return out


def _conta(usuario: dict, agora: datetime.datetime) -> list[dict]:
    """A conta Microsoft da pessoa desconectada, com o correio configurado (com o simulador ninguem conecta)."""
    cfg = correio.configuracao()
    if cfg["simulador"] or not (cfg["client_id"] and cfg["tokens_dir"]) or correio.conectado(usuario["id"]):
        return []
    return [_item("conta", "falha", 2, "Conta Microsoft desconectada", "Envio de e-mails pelo sistema suspenso", agora,
                  {"tipo": "conta"})]


def _respostas(conn, usuario: dict, agora: datetime.datetime) -> list[dict]:
    out = []
    for r in respostas_orgao.nao_vistas(conn, usuario["id"]):
        em = _instante(r["recebida_em"]) or agora
        out.append(_item(f"resposta:{r['medicao_id']}:{r['ate']}", "resposta", 3, f"{r['orgao']} respondeu",
                         _medicao_e_obra(r, r["obra"]), em,
                         {"tipo": "medicao", "contrato_id": r["contrato_id"], "medicao_id": r["medicao_id"],
                          "passo": "analise"}, medicao_id=r["medicao_id"], ate=r["ate"]))
    return out


def itens(conn, usuario: dict, agora: datetime.datetime | None = None) -> list[dict]:
    """Os itens do sino da pessoa, por nivel e, no mesmo nivel, do mais novo ao mais antigo."""
    agora = agora or tempo.agora_utc()
    perfil = usuario["perfil"]
    out: list[dict] = []
    if tem(perfil, "administrar"):
        out += _backup(agora) + _rm(conn, agora) + _siga(conn, agora) + _radar(conn, agora) + _seguranca(conn, agora)
    if tem(perfil, "editar_cadastros"):
        out += _envios_retidos(conn, agora) + _conta(usuario, agora) + _respostas(conn, usuario, agora)
    out.sort(key=lambda i: i["_quando"], reverse=True)
    out.sort(key=lambda i: i["nivel"])
    for i in out:
        del i["_quando"]
    return out


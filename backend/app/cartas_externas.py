"""As outras cartas da obra enviadas por fora do sistema (issue #1082, item 7; migracao 125).

Pedido de reequilibrio, oficio de aditivo, pedido de termo aditivo e reforco de garantia: a equipe protocola no orgao e
a dashboard so' registra (data, meio, nº do oficio, nº do protocolo e o PDF opcional), como o "Registrar envio externo"
do pleito (`pleitos.registrar_envio_externo`). Nada e' montado nem enviado daqui: nao ha' modelo dessas cartas no
cadastro. O registro errado sai com motivo (`remover`), auditado, sem apagar a linha.
"""
import datetime
import re

from app import arquivos, auditoria, db, oficios, tempo

TIPOS = {"reequilibrio": "Pedido de reequilíbrio", "aditivo": "Ofício de aditivo",
         "termo_aditivo": "Pedido de termo aditivo", "garantia": "Reforço de garantia", "outro": "Outra carta"}
MEIOS = ("email", "protocolo", "siga_sei")
MIN_MOTIVO = 10


def _contrato(conn, contrato_id: int) -> dict:
    c = conn.execute("SELECT id, entidade_id, vigencia_inicio FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None:
        raise ValueError("Contrato não encontrado")
    return dict(c)


def _dia(data: str, hoje: datetime.date) -> datetime.date:
    try:
        dia = datetime.date.fromisoformat(data) if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", data or "") else None
    except ValueError:
        dia = None
    if dia is None:
        raise ValueError("Data do envio inválida: use AAAA-MM-DD")
    tempo.conferir_data_digitada(dia, "A data do envio", hoje=hoje)
    return dia


def detalhe(conn, carta_id: int) -> dict:
    r = conn.execute("SELECT ce.*, u.nome AS registrado_por_nome FROM cartas_externas ce "
                     "LEFT JOIN usuarios u ON u.id=ce.registrado_por WHERE ce.id=?", (carta_id,)).fetchone()
    if r is None:
        raise LookupError("Carta não encontrada")
    d = dict(r)
    d["rotulo"] = TIPOS[d["tipo"]]
    return d


def listar(conn, contrato_id: int) -> list[dict]:
    """As cartas registradas da obra (sem as removidas), da mais recente para a mais antiga."""
    return [detalhe(conn, r[0]) for r in conn.execute(
        "SELECT id FROM cartas_externas WHERE contrato_id=? AND removida_em IS NULL ORDER BY enviado_em DESC, id DESC",
        (contrato_id,))]


def registrar(conn, usuario_id: int, contrato_id: int, tipo: str, data: str, meio: str,
              numero_oficio: str | None = None, assunto: str | None = None, protocolo: str | None = None,
              pdf: bytes | None = None, hoje: datetime.date | None = None) -> dict:
    """A carta que ja' saiu. O nº do oficio, quando vem, e' normalizado como o do pleito (`oficios.canonico`, no ano da
    data do envio quando nao e' digitado) e entra no aviso de numero repetido (`oficios.usos`). "Outra carta" pede o
    assunto, que diz o que ela e'."""
    hoje = hoje or tempo.hoje_local()
    if tipo not in TIPOS:
        raise ValueError("Tipo de carta inválido")
    if meio not in MEIOS:
        raise ValueError("Meio de envio inválido: e-mail, protocolo no órgão ou SIGA/SEI")
    dia = _dia(data, hoje)
    c = _contrato(conn, contrato_id)
    # "Outra carta" pode ser de antes do contrato; os pedidos e oficios da lista sao sobre ele
    if tipo != "outro" and c["vigencia_inicio"]:
        tempo.conferir_data_digitada(dia, "A data do envio", desde=(c["vigencia_inicio"], "ao início da vigência do contrato"), hoje=hoje)
    assunto = (assunto or "").strip() or None
    if assunto and len(assunto) > 200:
        raise ValueError("Assunto longo demais")
    if tipo == "outro" and not assunto:
        raise ValueError("Informe o assunto da carta")
    protocolo = (protocolo or "").strip() or None
    if protocolo and len(protocolo) > 80:
        raise ValueError("Nº do protocolo longo demais")
    canon = None
    if (numero_oficio or "").strip():
        sigla = (conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?", (c["entidade_id"],)).fetchone()
                 or {"sigla_oficio": None})["sigla_oficio"] if c["entidade_id"] else "LT"
        canon = oficios.canonico(numero_oficio, sigla, dia.year)
    if pdf is not None and not pdf.startswith(b"%PDF"):
        raise ValueError("O arquivo da carta não é um PDF")
    # a pasta do pleito: o backup (backup.py) ja' a leva
    rel, sha = arquivos.gravar_bytes("pleitos", pdf, "pdf") if pdf is not None else (None, None)
    with db.mutacao(conn):
        cid = conn.execute(
            "INSERT INTO cartas_externas (contrato_id, tipo, numero_oficio, assunto, enviado_em, meio, protocolo, "
            "arquivo, sha256, registrado_por) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (contrato_id, tipo, canon, assunto, dia.isoformat(), meio, protocolo, rel, sha, usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "carta_externa.registro", "carta_externa", cid, None,
                            {"contrato_id": contrato_id, "tipo": tipo, "numero_oficio": canon, "assunto": assunto,
                             "enviado_em": dia.isoformat(), "meio": meio, "protocolo": protocolo, "sha256": sha})
    # o numero ja' usado avisa e nao trava (oficios.py): a tela mostra junto da confirmacao
    return {**detalhe(conn, cid), "oficio_repetido": oficios.usos(conn, canon, ignorar=("carta_externa", cid)) if canon else []}


def remover(conn, usuario_id: int, carta_id: int, motivo: str) -> None:
    """Tira da lista o registro feito por engano: a linha fica, com quem, quando e por que."""
    motivo = (motivo or "").strip()
    if len(motivo) < MIN_MOTIVO:
        raise ValueError(f"Informe o motivo (ao menos {MIN_MOTIVO} caracteres)")
    if len(motivo) > 500:
        raise ValueError("Motivo longo demais")
    d = detalhe(conn, carta_id)
    with db.mutacao(conn):
        if not conn.execute("UPDATE cartas_externas SET removida_em=datetime('now'), removida_por=?, removida_motivo=? "
                            "WHERE id=? AND removida_em IS NULL", (usuario_id, motivo, carta_id)).rowcount:
            raise ValueError("Carta já removida")
        auditoria.registrar(conn, usuario_id, "carta_externa.remocao", "carta_externa", carta_id,
                            {"removida_em": None}, {"motivo": motivo, "contrato_id": d["contrato_id"]})

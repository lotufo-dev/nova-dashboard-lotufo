"""A janela do primeiro acesso do dia (issue #957, P18, decisao do dono de 05/12/2026).

No primeiro acesso de cada dia (fuso de Cuiaba), quem opera medicoes ve, numa janela, o que entrou em "Acoes
pendentes" desde o acesso anterior, sem lista nova: os mesmos fatos que levam a medicao para a vez da Lotufo.

- ORGAO RESPONDEU: a resposta por e-mail registrada (`medicao_respostas_orgao`) desde o acesso anterior, de medicao
  ainda aberta; na conversa do espelho, quem respondeu foi o faturamento. A mensagem de um colega ou da consorciada na
  conversa nao e' do orgao: a linha diz quem escreveu, como o sino (`respostas_orgao._GRUPO`). O aviso automatico do
  servidor de e-mail (nao entregue) e a resposta automatica de ausencia nao entram: ninguem respondeu;
- NOTA EMITIDA: a medicao que passou a `nota_emitida` (a vez de enviar a nota);
- PROTOCOLO RECEBIDO: o processo do SIGA ligado a' medicao desde entao, criado ja' ligado ou ligado depois (o
  numero que o orgao deu);
- MEDICAO APROVADA: a medicao que passou a `boletim_recebido` (o boletim do orgao, a vez do espelho).

As passagens de estado vem da auditoria (`medicao.estado` e o boletim, `medicao.valor_atestado`: os registros da linha
do tempo da medicao). Nada aqui
decide regra nova: so' junta os fatos com data. A medicao cancelada, desistida ou recebida depois do fato nao entra.
O acesso e' contado em `janela_do_dia` (migracao 119): a primeira vez da pessoa so' grava o instante.
"""
import datetime
import json

from app import db, medicoes, nome_obra, respostas_orgao, tempo

ESTADOS_FECHADOS = ("recebida", "cancelada", "desistida")
TIPOS = {"resposta": "Órgão respondeu", "nota_emitida": "Nota emitida", "protocolo": "Protocolo recebido",
         "aprovada": "Medição aprovada"}
_DO_ESTADO = {"nota_emitida": "nota_emitida", "boletim_recebido": "aprovada"}
MAX_ITENS = 50
_ACOES_DE_ESTADO = ("medicao.estado", "medicao.valor_atestado")
_ACOES_DO_SIGA = ("siga.vinculo", "protocolo.siga", "siga.vinculo_medicao")


def _estado(texto: str | None) -> str | None:
    try:
        dados = json.loads(texto or "{}")
    except ValueError:
        return None
    return dados.get("estado") if isinstance(dados, dict) else None


def _sql(dt: datetime.datetime) -> str:
    return dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _de_sql(texto: str) -> datetime.datetime:
    return datetime.datetime.strptime(texto, "%Y-%m-%d %H:%M:%S").replace(tzinfo=datetime.timezone.utc)


def _medicao(conn, medicao_id: int) -> dict | None:
    r = conn.execute(f"SELECT m.id, m.contrato_id, m.numero, m.tipo, m.estado, {nome_obra.COLUNAS} FROM medicoes m "
                     "JOIN contratos c ON c.id=m.contrato_id WHERE m.id=?", (medicao_id,)).fetchone()
    return dict(r) if r else None


def novidades(conn, desde: datetime.datetime) -> list[dict]:
    """O que entrou desde `desde`, do mais novo ao mais antigo; uma linha por medicao e titulo (o fato mais recente)."""
    d = _sql(desde)
    fatos: list[tuple[str, int, str, str | None]] = []       # (tipo, medicao_id, quando, titulo; sem ele, o do tipo)
    for r in respostas_orgao.com_grupo(conn).execute(
            f"SELECT r.medicao_id, r.criado_em, {respostas_orgao._GRUPO} AS grupo, "
            "COALESCE(NULLIF(r.remetente_nome, ''), r.remetente) AS quem FROM medicao_respostas_orgao r "
            "JOIN envios e ON e.id=r.envio_id WHERE r.criado_em > ? ORDER BY r.id", (d,)):
        if r["grupo"] in ("resposta", "faturamento", "empresa", "terceiro"):
            fatos.append(("resposta", r["medicao_id"], r["criado_em"], "Faturamento respondeu" if r["grupo"] == "faturamento"
                          else None if r["grupo"] == "resposta" else f"{r['quem']} escreveu na conversa com o órgão"))
    # a passagem de estado: a troca direta (`medicao.estado`) e o boletim registrado (`medicao.valor_atestado`, que leva
    # a boletim_recebido); so' conta quando o estado mudou (a glosa num estado posterior nao e' "aprovada")
    for r in conn.execute("SELECT entidade_id, antes, depois, criado_em FROM audit_log WHERE acao IN "
                          f"({','.join('?' * len(_ACOES_DE_ESTADO))}) AND entidade='medicao' AND criado_em > ?",
                          (*_ACOES_DE_ESTADO, d)):
        estado, anterior = _estado(r["depois"]), _estado(r["antes"])
        if estado in _DO_ESTADO and estado != anterior:
            fatos.append((_DO_ESTADO[estado], int(r["entidade_id"]), r["criado_em"], None))
    # o processo do SIGA: criado ja' ligado a' medicao, ou ligado depois (robo, link colado, ligacao manual)
    for r in conn.execute("SELECT medicao_id, criado_em FROM siga_processos WHERE medicao_id IS NOT NULL "
                          "AND criado_em > ?", (d,)):
        fatos.append(("protocolo", r["medicao_id"], r["criado_em"], None))
    for r in conn.execute("SELECT json_extract(depois, '$.medicao_id') AS medicao_id, criado_em FROM audit_log "
                          f"WHERE acao IN ({','.join('?' * len(_ACOES_DO_SIGA))}) AND criado_em > ? "
                          "AND json_valid(depois) AND json_extract(depois, '$.medicao_id') IS NOT NULL",
                          (*_ACOES_DO_SIGA, d)):
        fatos.append(("protocolo", int(r["medicao_id"]), r["criado_em"], None))

    ultimo: dict[tuple[str, int, str], str] = {}
    for tipo, mid, quando, titulo in fatos:
        chave = (tipo, mid, titulo or TIPOS[tipo])
        ultimo[chave] = max(quando, ultimo.get(chave, quando))
    out = []
    for (tipo, mid, titulo), quando in ultimo.items():
        m = _medicao(conn, mid)
        if m is None or m["estado"] in ESTADOS_FECHADOS:
            continue
        out.append({"tipo": tipo, "titulo": titulo, "medicao_id": mid, "contrato_id": m["contrato_id"],
                    "medicao": medicoes.titulo(m), **nome_obra.campos(m),
                    "quando": _de_sql(quando).isoformat()})
    # os do mesmo segundo (uma rodada do robo, uma leva de respostas) saem pela medicao, pelo tipo e pelo titulo, e nao na ordem em que
    # o banco os leu, que muda com os indices
    out.sort(key=lambda x: (x["medicao_id"], x["tipo"], x["titulo"]))
    out.sort(key=lambda x: x["quando"], reverse=True)
    return out[:MAX_ITENS]


def abrir(conn, usuario_id: int, agora: datetime.datetime | None = None) -> dict:
    """O acesso de agora: `{mostrar, desde, itens}`. Mostra so' no primeiro acesso do dia (o anterior foi em outro dia
    de Cuiaba) e so' quando ha' novidade; o acesso de agora passa a contar, mostrando ou nao. Na primeira vez da pessoa
    nao ha' "desde": nada se mostra."""
    agora = agora or tempo.agora_utc()
    with db.mutacao(conn):
        r = conn.execute("SELECT ultimo_acesso_em FROM janela_do_dia WHERE usuario_id=?", (usuario_id,)).fetchone()
        conn.execute("INSERT INTO janela_do_dia (usuario_id, ultimo_acesso_em) VALUES (?,?) ON CONFLICT(usuario_id) "
                     "DO UPDATE SET ultimo_acesso_em=excluded.ultimo_acesso_em", (usuario_id, _sql(agora)))
    if r is None:
        return {"mostrar": False, "desde": None, "itens": []}
    desde = _de_sql(r["ultimo_acesso_em"])
    if tempo.para_local(desde).date() >= tempo.para_local(agora).date():
        return {"mostrar": False, "desde": tempo.para_local(desde).isoformat(timespec="seconds"), "itens": []}
    itens = novidades(conn, desde)
    return {"mostrar": bool(itens), "desde": tempo.para_local(desde).isoformat(timespec="seconds"), "itens": itens}

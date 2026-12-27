"""Garantia contratual como documento do contrato (issue #65, decisao de 15/10/2026; a ART saiu do contrato na #239).

GARANTIA tem validade: o cadastro traz `garantia: {apolice, vigencia_fim, arquivo}` e cada instrumento
`endosso_garantia` com `vigencia_fim` e `apolice` (so' vale o da apolice do contrato) substitui a vigencia anterior (o mais recente por data vale; o historico
fica nos instrumentos).

Aviso de garantia, como o das certidoes: atencao a 30 dias do fim, acao a 15; operacao e diretoria. Vencida
(issue #649): o que se sabe e' que o ultimo documento registrado venceu, entao o aviso e' de natureza "ausencia" e
vira pendencia de cadastro do admin (`avisos.pendencias_cadastro`), fora da fila de avisos. Contrato em encerramento ou
suspenso (obra paralisada) continua avisando ate' o marco `baixa_garantia`; encerrado nao avisa.
Contrato sem data de garantia no cadastro nao avisa (nao ha' o que contar).

Segundo aviso (issue #294, D10 de 20/10/2026): `garantia_aquem_execucao`, "Endosso necessario ate' dd/mm", quando a
vigencia da garantia (apolice ou ultimo endosso) nao cobre o fim de execucao vigente + a folga (do contrato, senao
do orgao, senao 0). Acao; critico se a data ja' passou. Some quando o endosso com vigencia suficiente e' carregado.
Contrato em encerramento nao recebe este (a execucao ja' acabou).
"""
import datetime
import json

from app import tempo, texto

LIMIAR_ATENCAO, LIMIAR_ACAO = 30, 15


def _d(s: str | None) -> datetime.date | None:
    try:
        return datetime.date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


def _instrumentos(conn, contrato_id: int, tipo: str) -> list[dict]:
    return [{**dict(r), "dados": json.loads(r["dados"] or "{}")} for r in conn.execute(
        "SELECT * FROM instrumentos WHERE contrato_id=? AND tipo=? ORDER BY data, id", (contrato_id, tipo))]


def garantia(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict | None:
    """A garantia do contrato, ou None se o cadastro nao trouxe vigencia nenhuma."""
    hoje = hoje or tempo.hoje_local()
    c = conn.execute("SELECT garantia_apolice, garantia_vigencia_fim, garantia_arquivo FROM contratos WHERE id=?",
                     (contrato_id,)).fetchone()
    if c is None:
        return None
    fim, origem, chave = c["garantia_vigencia_fim"], "contrato", None
    todos = _instrumentos(conn, contrato_id, "endosso_garantia")
    corrigidos = {e["dados"].get("corrige") for e in todos}       # correcao e' instrumento novo: o corrigido sai
    apolice = (c["garantia_apolice"] or "").strip()
    for e in todos:       # so' vale endosso DA apolice do contrato; entre eles, o mais recente por data do instrumento
        if (apolice and str(e["dados"].get("apolice") or "").strip() == apolice
                and e["chave"] not in corrigidos and _d(e["dados"].get("vigencia_fim"))):
            fim, origem, chave = str(e["dados"]["vigencia_fim"])[:10], "endosso", e["chave"]
    if not _d(fim):
        return None
    baixada = any(m["dados"].get("marco") == "baixa_garantia"
                  for m in _instrumentos(conn, contrato_id, "marco_encerramento"))
    dias = (_d(fim) - hoje).days
    situacao = "vencida" if dias < 0 else "vencendo" if dias <= LIMIAR_ATENCAO else "ok"
    return {"apolice": c["garantia_apolice"], "vigencia_fim": fim, "dias": dias, "origem": origem,
            "endosso": chave, "arquivo": c["garantia_arquivo"], "baixada": baixada,
            "situacao": "baixada" if baixada else situacao}


def vencimentos(conn, hoje: datetime.date, ate_dias: int) -> list[dict]:
    """[{contrato_id, entidade_id (a contratada), data}] do fim da garantia dos contratos ativos e suspensos, os mesmos de
    `avisos`, de hoje ate' `ate_dias` a' frente, para os Vencimentos da Inicio: sai da data, e nao do aviso, que so' nasce a
    `LIMIAR_ATENCAO` dias. A vencida fica fora: e' pendencia de cadastro (issue #649), como nos avisos."""
    from app import contratos
    out = []
    for r in conn.execute("SELECT id, entidade_id FROM contratos WHERE estado IN ('ativo','suspenso') ORDER BY id").fetchall():
        g = garantia(conn, r["id"], hoje)
        if g and not g["baixada"] and 0 <= g["dias"] <= ate_dias:
            out.append({"contrato_id": r["id"], "entidade_id": contratos.entidade_de(r), "data": g["vigencia_fim"][:10]})
    return out


def avisos(conn, hoje: datetime.date | None = None) -> list[dict]:
    """[{tipo, nivel, natureza, publico, contrato_id, dias, data, mensagem}] dos contratos ativos (inclui em
    encerramento) e suspensos."""
    hoje = hoje or tempo.hoje_local()
    out = []
    for r in conn.execute("SELECT id, encerramento_iniciado_em FROM contratos WHERE estado IN ('ativo','suspenso') "
                          "ORDER BY id"):
        cid = r["id"]
        g = garantia(conn, cid, hoje)
        if g and not g["baixada"] and g["dias"] <= LIMIAR_ATENCAO:
            br = f"{g['vigencia_fim'][8:10]}/{g['vigencia_fim'][5:7]}/{g['vigencia_fim'][:4]}"
            dias = g["dias"]
            if dias < 0:
                nivel, msg = "critico", f"Último registro da garantia venceu em {br}"
            else:
                nivel = "acao" if dias <= LIMIAR_ACAO else "atencao"
                msg = f"garantia vence hoje ({br})" if dias == 0 else \
                    f"garantia vence em {texto.dias(dias)} ({br})"
            out.append({"tipo": "garantia_vencendo", "nivel": nivel, "natureza": "ausencia" if dias < 0 else "fato",
                        "publico": ["operacao", "diretoria"],
                        "contrato_id": cid, "dias": dias, "data": g["vigencia_fim"], "mensagem": msg})
    return out


def _folga_dias(conn, c: dict) -> int:
    """Folga entre execucao e vigencia: a do contrato, senao a do orgao, senao 0 (mesma regra de `prazos`)."""
    if c.get("folga_vigencia_dias") is not None:
        return int(c["folga_vigencia_dias"])
    if c.get("orgao_id"):
        r = conn.execute("SELECT regras FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
        folga = json.loads(r["regras"] or "{}").get("folga_vigencia_dias") if r else None
        if folga is not None:
            return int(folga)
    return 0


def cobertura_exigida(conn, contrato_id: int) -> str | None:
    """Ate' quando a garantia precisa valer: fim de execucao vigente + folga do orgao (issue #294, D10)."""
    from app import contratos
    v = contratos.vigente(conn, contrato_id)
    exe = _d(v.get("execucao_fim_vigente"))
    return (exe + datetime.timedelta(days=_folga_dias(conn, v))).isoformat() if exe else None


def avisos_cobertura(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Garantia que nao cobre o fim de execucao vigente + folga: "Endosso necessario ate' dd/mm".

    Soma-se ao `garantia_vencendo` (que olha so' a vigencia da apolice). Some quando o endosso com vigencia
    suficiente entra (a `garantia()` ja' o considera) ou o contrato e' baixado/encerrado.
    """
    hoje = hoje or tempo.hoje_local()
    out = []
    # contrato em encerramento ja' nao ganha prazo: pedir endosso para a execucao que acabou nao leva a nada
    for r in conn.execute("SELECT id FROM contratos WHERE estado IN ('ativo','suspenso') "
                          "AND encerramento_iniciado_em IS NULL ORDER BY id"):
        cid = r["id"]
        g = garantia(conn, cid, hoje)
        exigida = cobertura_exigida(conn, cid) if g and not g["baixada"] else None
        if exigida and g["vigencia_fim"][:10] < exigida:
            br = f"{exigida[8:10]}/{exigida[5:7]}/{exigida[:4]}"
            dias = (_d(exigida) - hoje).days
            out.append({"tipo": "garantia_aquem_execucao", "nivel": "critico" if dias < 0 else "acao",
                        "publico": ["operacao", "diretoria"], "contrato_id": cid, "dias": dias, "data": exigida,
                        "mensagem": f"Endosso necessário até {br}: a garantia não cobre o fim da execução"})
    return out

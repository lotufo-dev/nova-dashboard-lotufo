"""O nome do objeto de cada evento da auditoria, como as outras telas o escrevem: a pessoa, o numero da nota, o titulo da
medicao com a obra. O evento guarda so' o id do banco, que ninguem conhece ("Nota fiscal 41" era a nota 153)."""
import json

from app import medicoes, nome_obra

# entidade -> SELECT de (id, contrato_id, nome). O nome vai inteiro para a tela, com a obra do contrato depois.
_NOMES = {
    "usuario": "SELECT x.id, NULL AS contrato_id, x.nome FROM usuarios x",
    "contrato": "SELECT x.id, x.id AS contrato_id, NULL AS nome FROM contratos x",
    # a obra e' a da medicao a que a nota esta' ligada: o mesmo numero existe em mais de uma empresa
    "nota_fiscal": "SELECT x.id, (SELECT MIN(m.contrato_id) FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id "
                   "WHERE a.nota_id=x.id AND a.desfeita_em IS NULL) AS contrato_id, 'Nota ' || COALESCE(x.numero_int, x.numero) AS nome FROM notas_fiscais x",
    "baixa": "SELECT x.id, NULL AS contrato_id, 'Título ' || x.numero_documento AS nome FROM baixas x",
    "pleito": "SELECT x.id, x.contrato_id, CASE x.tipo WHEN 'reajuste' THEN 'Carta de reajuste' WHEN 'prazo' THEN "
              "'Carta de prazo' WHEN 'conclusao' THEN 'Carta de conclusão' ELSE 'Pleito' END AS nome FROM pleitos x",
    "carta_externa": "SELECT x.id, x.contrato_id, COALESCE('Ofício ' || x.numero_oficio, x.assunto, 'Carta') AS nome FROM cartas_externas x",
    "aditivo": "SELECT x.id, x.contrato_id, 'Aditivo' || COALESCE(' ' || x.numero, '') AS nome FROM aditivos x",
    "instrumento": "SELECT x.id, x.contrato_id, 'Instrumento' || COALESCE(' ' || x.numero, '') AS nome FROM instrumentos x",
    "entidade": "SELECT x.id, NULL AS contrato_id, COALESCE(x.nome_curto, x.nome) AS nome FROM entidades x",
    "orgao": "SELECT x.id, NULL AS contrato_id, x.nome FROM orgaos x",
    "certidao": "SELECT x.id, NULL AS contrato_id, t.nome || ' · ' || COALESCE(e.nome_curto, e.nome) AS nome FROM certidoes x "
                "JOIN certidao_tipos t ON t.id=x.tipo_id JOIN entidades e ON e.id=x.entidade_id",
    "certidao_tipo": "SELECT x.id, NULL AS contrato_id, x.nome FROM certidao_tipos x",
    "regularidade": "SELECT x.id, NULL AS contrato_id, 'Regularidade ' || substr(x.competencia, 6, 2) || '/' || "
                    "substr(x.competencia, 1, 4) || ' · ' || COALESCE(e.nome_curto, e.nome) AS nome FROM regularidades x "
                    "JOIN entidades e ON e.id=x.entidade_id",
    "siga_processo": "SELECT x.id, x.contrato_id, COALESCE('Processo ' || x.numero, x.nome) AS nome FROM siga_processos x",
    "envio": "SELECT x.id, NULL AS contrato_id, x.assunto AS nome FROM envios x",
}


def _das_medicoes(conn, ids: list[str]) -> dict[str, tuple]:
    return {str(m["id"]): (m["contrato_id"], medicoes.titulo(dict(m))) for m in conn.execute(
        f"SELECT id, contrato_id, numero, tipo FROM medicoes WHERE id IN ({_marcas(ids)})", ids)}


def _titulos(conn, consulta: str, ids: list[str]) -> dict[str, list[str]]:
    """dono -> os titulos das medicoes dele, com o reajuste no fim. `consulta`: SELECT dono, medicao_id da tabela de ligacao."""
    titulos: dict[str, list[str]] = {}
    for m in conn.execute(f"SELECT l.dono, m.numero, m.tipo FROM ({consulta}) l JOIN medicoes m ON m.id=l.medicao_id "
                          f"WHERE l.dono IN ({_marcas(ids)}) ORDER BY m.tipo='reajuste', m.id", ids):
        titulos.setdefault(str(m["dono"]), []).append(medicoes.titulo(dict(m)))
    return titulos


def _dos_espelhos(conn, ids: list[str]) -> dict[str, tuple]:
    """O numero do espelho nao basta: a 3a de execucao e a 3a de Projeto tem cada uma o seu."""
    titulos = _titulos(conn, "SELECT espelho_id AS dono, medicao_id FROM espelho_medicoes", ids)
    return {str(r["id"]): (r["contrato_id"], "Espelho " + " e ".join(
                ("do " if t.startswith("Reajuste") else "da ") + t for t in titulos.get(str(r["id"]), [f"{r['numero']}ª Medição"])))
            for r in conn.execute(f"SELECT id, contrato_id, numero FROM espelhos WHERE id IN ({_marcas(ids)})", ids)}


def _dos_protocolos(conn, ids: list[str]) -> dict[str, tuple]:
    contratos = {str(r["id"]): r["contrato_id"] for r in conn.execute(
        f"SELECT id, contrato_id FROM protocolos WHERE id IN ({_marcas(ids)})", ids)}
    titulos = _titulos(conn, "SELECT protocolo_id AS dono, medicao_id FROM protocolo_medicoes", ids)
    return {i: (cid, "Protocolo" + (": " + " e ".join(titulos[i]) if i in titulos else "")) for i, cid in contratos.items()}


def _das_licitacoes(conn, ids: list[str]) -> dict[str, tuple]:
    out = {}
    for r in conn.execute(f"SELECT id, dados FROM lic_certames WHERE id IN ({_marcas(ids)})", ids):
        d = json.loads(r["dados"])
        out[str(r["id"])] = (None, " · ".join(x for x in (d.get("sigla_orgao") or d.get("orgao"), d.get("edital") or d.get("modalidade")) if x))
    return out


def _marcas(ids) -> str:
    return ",".join("?" * len(ids))


def nomear(conn, eventos: list[dict], ve_licitacoes: bool) -> list[dict]:
    """Poe em cada evento `objeto` (o nome; nulo quando ele sumiu, nao tem nome ou e' de uma area que quem pede nao ve) e
    `contrato_id` (a obra dele, para a tela levar ate' la')."""
    ids: dict[str, set[str]] = {}
    for e in eventos:
        if (e["entidade_id"] or "").isdigit():
            ids.setdefault(e["entidade"], set()).add(e["entidade_id"])
    achados: dict[str, dict[str, tuple]] = {}
    for entidade, conjunto in ids.items():
        lista = sorted(conjunto)
        if entidade in ("medicao", "boletim"):
            achados[entidade] = _das_medicoes(conn, lista)
        elif entidade == "espelho":
            achados[entidade] = _dos_espelhos(conn, lista)
        elif entidade == "protocolo":
            achados[entidade] = _dos_protocolos(conn, lista)
        elif entidade == "licitacao" and ve_licitacoes:
            achados[entidade] = _das_licitacoes(conn, lista)
        elif entidade in _NOMES:
            achados[entidade] = {str(r["id"]): (r["contrato_id"], r["nome"]) for r in conn.execute(
                f"{_NOMES[entidade]} WHERE x.id IN ({_marcas(lista)})", lista)}
    contratos = sorted({cid for a in achados.values() for cid, _ in a.values() if cid is not None})
    obras = {r["id"]: nome_obra.exibicao(r) for r in conn.execute(
        f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c WHERE c.id IN ({_marcas(contratos)})", contratos)}
    for e in eventos:
        cid, nome = achados.get(e["entidade"], {}).get(e["entidade_id"], (None, None))
        e["contrato_id"] = cid
        e["objeto"] = " · ".join(x for x in (nome, obras.get(cid)) if x) or None
    return eventos

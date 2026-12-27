"""Numero do oficio (spec 2026-09-21 §5.4), bloco 5.

Digitado a mao, porque o contador e' da empresa inteira e vive fora do sistema. O sistema so' normaliza
("301" -> "CT-301-LT-2026") e AVISA quando o numero ja' foi usado, sem travar. Entidade sem sigla de
oficio (consorcio com carta propria, como o Integra BRT) numera "CARTA-048-2026".
"""
import datetime
import re

from app import nome_obra

_NUMERO = re.compile(r"(?<!\d)(\d{1,4})(?!\d)")
_ANO = re.compile(r"(?<!\d)(20\d{2})(?!\d)")


def canonico(digitado: str, sigla: str | None, ano: int) -> str:
    texto = str(digitado or "")
    anos = _ANO.findall(texto)
    m = _NUMERO.search(_ANO.sub(" ", texto))
    if m is None:
        raise ValueError("Informe o número do ofício (ex.: 301)")
    n, a = int(m.group(1)), int(anos[-1]) if anos else ano
    return f"CT-{n:03d}-{sigla}-{a}" if sigla else f"CARTA-{n:03d}-{a}"


def digitou_o_ano(digitado: str | None) -> bool:
    return bool(_ANO.search(str(digitado or "")))


def na_data(conn, entidade: str, doc_id: int, canon: str | None, data: datetime.date) -> str | None:
    """O numero do protocolo ou do pleito com o ano da data da carta, como na carta da medicao. So' troca o ano que a
    criacao pos sozinha, o do dia dela (`ano_digitado` na auditoria); o que a pessoa digitou, ao criar ou ao corrigir o
    numero, fica."""
    return re.sub(r"\d{4}$", str(data.year), canon) if canon and ano_digitado(conn, entidade, doc_id) is False else canon


def ano_digitado(conn, entidade: str, doc_id: int) -> bool | None:
    """Se a pessoa digitou o ano do numero deste protocolo ou pleito; None no de antes de a auditoria guardar isso."""
    r = conn.execute("SELECT json_extract(depois, '$.ano_digitado') FROM audit_log WHERE entidade=? AND entidade_id=? "
                     "AND acao IN (?,?) ORDER BY id DESC LIMIT 1",
                     (entidade, str(doc_id), f"{entidade}.criar", f"{entidade}.corrigir")).fetchone()
    return None if r is None or r[0] is None else bool(r[0])


def renumerar(texto: str | None, velho: str | None, novo: str | None) -> str | None:
    """O texto da carta com o numero novo no lugar do velho, escrito de um jeito ou do outro (CT-404-LT-2026, CT/404/LT/2026)."""
    if not texto or not velho or not novo or velho == novo:
        return texto
    return texto.replace(na_carta(velho), na_carta(novo)).replace(velho, novo)


def na_carta(canon: str) -> str:
    if canon.startswith("CARTA-"):
        _, n, a = canon.split("-")
        return f"CARTA Nº {n}/{a}"
    return canon.replace("-", "/")


def seguinte(canon: str) -> str:
    """O numero logo depois de `canon` ("CT-404-LT-2026" -> "CT-405-LT-2026"): a segunda carta do mesmo envio (a carta
    de reajuste da medicao, issue #953; a carta da segunda NF na MTPAR, issue #956). O contador e' da empresa: a pessoa
    confere."""
    partes = canon.split("-")
    partes[1] = f"{int(partes[1]) + 1:03d}"
    return "-".join(partes)


def em_sequencia(canon: str, quantas: int) -> list[str]:
    """`quantas` numeros seguidos a partir de `canon` (o primeiro e' ele)."""
    out = [canon]
    while len(out) < quantas:
        out.append(seguinte(out[-1]))
    return out


def usos(conn, canon: str, ignorar: tuple[str, int] | None = None) -> list[str]:
    """Outros documentos com o mesmo numero de oficio (aviso, nao trava). Issue #956: no protocolo conta tambem o numero
    das outras cartas do pacote montado (`montado_oficios`, a carta da segunda NF na MTPAR), so' enquanto o pacote
    vale (montado, assinado ou enviado): o que voltou a rascunho monta de novo, com as notas de entao."""
    out = []
    for r in conn.execute(
            f"SELECT p.id, {nome_obra.COLUNAS} FROM protocolos p JOIN contratos c ON c.id=p.contrato_id "
            "WHERE (p.numero_oficio=? OR (p.situacao IN ('montado','assinado','enviado') AND EXISTS (SELECT 1 "
            "FROM json_each(COALESCE(p.montado_oficios, '[]')) j WHERE json_extract(j.value, '$.numero_oficio')=?))) "
            "AND p.situacao<>'descartado' ORDER BY p.id",
            (canon, canon)):
        if ignorar == ("protocolo", r["id"]):
            continue
        out.append(f"protocolo {r['id']} ({nome_obra.exibicao(r)})")
    for r in conn.execute(          # bloco 7: pleitos de reajuste, prazo e conclusao usam a mesma numeracao
            f"SELECT p.id, p.tipo, {nome_obra.COLUNAS} FROM pleitos p JOIN contratos c ON c.id=p.contrato_id "
            "WHERE p.numero_oficio=? AND p.situacao<>'descartado' ORDER BY p.id", (canon,)):
        if ignorar == ("pleito", r["id"]):
            continue
        out.append(f"pleito de {r['tipo']} {r['id']} ({nome_obra.exibicao(r)})")
    for r in conn.execute(          # issue #1082: a outra carta registrada por fora (reequilibrio, aditivo...)
            f"SELECT ce.id, ce.tipo, {nome_obra.COLUNAS} FROM cartas_externas ce JOIN contratos c ON c.id=ce.contrato_id "
            "WHERE ce.numero_oficio=? AND ce.removida_em IS NULL ORDER BY ce.id", (canon,)):
        if ignorar == ("carta_externa", r["id"]):
            continue
        out.append(f"carta registrada por fora {r['id']} ({nome_obra.exibicao(r)})")
    for r in conn.execute(          # issue #953: a carta da planilha/carta enviada pelo sistema (a
            # enviada por fora guarda o nº so' no evento de auditoria e fica fora deste aviso)
            f"SELECT DISTINCT m.id, m.numero, m.tipo, {nome_obra.COLUNAS} FROM medicao_planilha_envios e "
            "JOIN medicoes m ON m.id=e.medicao_id JOIN contratos c ON c.id=m.contrato_id "
            "WHERE e.numero_oficio=? AND e.envio_id IS NOT NULL ORDER BY m.id", (canon,)):
        if ignorar == ("medicao", r["id"]):
            continue
        from app import medicoes     # import local: medicoes e' pesado e este modulo e' lido cedo
        out.append(f"carta da {medicoes.titulo(dict(r))} ({nome_obra.exibicao(r)})")
    por_fora = {}
    for r in conn.execute(          # a carta da nota enviada por fora: a que saiu pelo sistema ja' entrou pelo protocolo dela, e
            # a mesma medicao no protocolo que pergunta, ou na carta da planilha dela, nao acusa a si mesma
            f"SELECT m.id, m.numero, m.tipo, m.contrato_id, mp.data, {nome_obra.COLUNAS} FROM medicao_protocolos mp "
            "JOIN medicoes m ON m.id=mp.medicao_id JOIN contratos c ON c.id=m.contrato_id "
            "WHERE mp.numero_oficio=? AND mp.etapa='nota' AND mp.protocolo_id IS NULL AND mp.desfeita_em IS NULL "
            "AND NOT EXISTS (SELECT 1 FROM protocolo_medicoes pm JOIN protocolos p ON p.id=pm.protocolo_id "
            "WHERE pm.medicao_id=m.id AND p.situacao<>'descartado' AND (p.numero_oficio=mp.numero_oficio OR p.id=?)) "
            "ORDER BY m.id, mp.id", (canon, ignorar[1] if ignorar and ignorar[0] == "protocolo" else None)):
        por_fora.setdefault((r["contrato_id"], r["data"]), []).append(dict(r))
    for juntas in por_fora.values():          # um registro por fora leva a medicao e o reajuste: uma linha so'
        if ignorar and ignorar[0] == "medicao" and any(m["id"] == ignorar[1] for m in juntas):
            continue
        from app import medicoes
        principal = next((m for m in juntas if m["tipo"] != "reajuste"), juntas[0])
        out.append(f"nota da {medicoes.titulo(principal)}, enviada por fora ({nome_obra.exibicao(principal)})")
    vistas, descartadas = set(), {}
    for r in conn.execute(          # issue #953 (parte B): a carta montada e ainda nao enviada tambem reserva o numero, e a
            # que foi ao orgao (a do reajuste, que nao da' o numero do envio) segue com o dela depois da revisao
            f"SELECT m.id, m.numero, m.tipo, v.versao, {nome_obra.COLUNAS}, mc.id AS carta_id, mc.id = (SELECT MAX(x.id) "
            "FROM medicao_cartas x WHERE x.medicao_id=mc.medicao_id AND x.papel=mc.papel) AS atual FROM medicao_cartas mc "
            "JOIN medicoes m ON m.id=mc.medicao_id JOIN contratos c ON c.id=m.contrato_id LEFT JOIN medicao_planilhas v ON v.id=mc.planilha_id "
            "WHERE mc.numero_oficio=? AND mc.origem='montada' "
            "AND NOT EXISTS (SELECT 1 FROM medicao_planilha_envios e WHERE e.medicao_id=m.id AND e.numero_oficio=?) "
            "ORDER BY m.id, atual DESC", (canon, canon)):
        if ignorar == ("medicao", r["id"]) or r["id"] in vistas:
            continue
        from app import cartas_medicao, medicao_planilhas, medicoes
        if r["id"] not in descartadas:
            descartadas[r["id"]] = medicao_planilhas.descartadas(conn, r["id"])
        if r["versao"] in descartadas[r["id"]]:       # a revisao descartada soltou o numero
            continue
        if not r["atual"] and r["carta_id"] not in cartas_medicao.que_sairam(conn, r["id"]):
            continue
        vistas.add(r["id"])
        out.append(f"carta {'montada ' if r['atual'] else ''}da {medicoes.titulo(dict(r))} ({nome_obra.exibicao(r)})")
    return out

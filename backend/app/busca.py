"""Busca unica do topo (issue #819; decisao do dono de 18/11/2026, #805): obra, numero de medicao e numero de processo;
desde 03/12/2026, tambem numero de nota fiscal e entidade (nome ou CNPJ).

Uma consulta so', com o recorte do perfil aplicado AQUI: o perfil sem `ver_siga` (a mesma regra da tela SIGA, #829)
nao recebe o grupo de processos, nem a contagem dele.

Como a pergunta e' lida (sem acento e sem caixa: "Medição" = "medicao", "15ª" = "15a"):
- Obras: cada palavra da pergunta aparece no apelido, no instrumento, no nome da obra, no contratante, no sub-orgao
  ou no municipio. O hifen e a barra nao atrapalham: "mt388" acha "MT-388". A pergunta que e' so' um numero de
  medicao ("15") acha obra so' pelo nome, nao pelo instrumento.
- Medicoes: a pergunta tem um numero solto ("15", "15ª", "15a"); as outras palavras, se houver, filtram a obra
  ("MT-388 15"). "medicao", "reajuste" e "projeto" escolhem o tipo ou somem da conta.
- Processos: cada palavra aparece no numero do SIGA, no codigo, no nome que o robo leu, no complemento ou no nome
  montado (obra e assunto).
- Notas: a pergunta tem um numero solto ("2260", "nf 2260", "nº 2260") que e' o numero da nota fiscal (sem os zeros
  da frente); "nf", "nota" e "fiscal" somem da conta e as outras palavras filtram a obra ("MT-388 2260"). So' a nota
  ligada a uma medicao (alocacao viva) entra, uma linha por nota, com a medicao e a obra dela.
- Entidades (a Lotufo, consorcios e consorciadas ativos): cada palavra aparece no nome ou no nome curto; a pergunta
  que e' so' digitos e pontuacao de CNPJ, com ao menos `MIN_DIGITOS_CNPJ` digitos, acha pelo pedaco do CNPJ (o numero
  curto sem pontuacao, so' pelo comeco do CNPJ: `_entidades`).
Cada grupo devolve no maximo LIMITE itens e o total que casou. Nada de valor em reais sai daqui.

A medicao que nao anda (prevista, cancelada ou desistida) continua no resultado (a pagina dela abre, e quem procura
uma cancelada quer acha'-la), com o estado em `estado`; a viva vem com `estado` nulo (revisao da #819). A obra sai so'
com o que a linha do resultado desenha (o instrumento ficou de fora: a tela nao o usa).
"""
import re
import sqlite3
import unicodedata

from app import medicoes, nome_obra, siga
from app.permissoes import VER_SIGA, tem

LIMITE = 8
MAX_PERGUNTA = 100
MIN_DIGITOS_CNPJ = 4
DIGITOS_CNPJ_EM_QUALQUER_PONTO = 8     # a raiz inteira do CNPJ: daqui para cima o pedaco casa em qualquer ponto
# os estados em que a medicao nao anda: saem escritos na linha do resultado
ESTADOS_MARCADOS = ("prevista", "cancelada", "desistida")

# Quem abre o SIGA: a permissao unica `ver_siga` (issue #829), a mesma da rota da tela, da aba do contratante, do menu
# e do App. Desde a decisao do dono de 19/11/2026 a diretoria tambem a tem (so' para ler).
def ve_siga(perfil: str) -> bool:
    return tem(perfil, VER_SIGA)


def normalizar(texto: str | None) -> str:
    """Sem acento, sem caixa e com os ordinais abertos: "15ª Medição" -> "15a medicao"."""
    s = unicodedata.normalize("NFKD", texto or "")
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def _compacto(s: str) -> str:
    return re.sub(r"[^0-9a-z]", "", s)


def _casa(palavra: str, alvo: str, alvo_compacto: str) -> bool:
    if palavra in alvo:
        return True
    c = _compacto(palavra)
    return bool(c) and c in alvo_compacto


def _todas(palavras: list[str], alvo: str) -> bool:
    compacto = _compacto(alvo)
    return all(_casa(p, alvo, compacto) for p in palavras)


_NUMERO = re.compile(r"^(?:n[o.]?)?(\d{1,4})[ao]?\.?$")     # "15", "15a", "15o" (ordinal aberto), "n15", "no15"
_PALAVRAS_DE_MEDICAO = {"medicao", "medicoes", "med", "med.", "da", "de", "do", "e", "execucao"}
_TIPOS = {"reajuste": "reajuste", "projeto": "projeto"}


def _palavras(pergunta: str) -> list[str]:
    """Sem a que nao tem letra nem numero: o nome da obra copiado da tela traz o ponto do meio ("077/2025 · Urbanização")."""
    return [p.strip(",;:()") for p in normalizar(pergunta).split() if _compacto(p)]


def ler_pergunta(pergunta: str) -> dict:
    """As palavras e, quando ha', o numero da medicao (o ultimo numero solto) e o tipo pedido."""
    palavras = _palavras(pergunta)
    numero, i_numero = None, None
    for i, p in enumerate(palavras):
        m = _NUMERO.match(p)
        if m:
            numero, i_numero = int(m.group(1)), i
    tipo = next((_TIPOS[p] for p in palavras if p in _TIPOS), None)
    da_obra = [p for i, p in enumerate(palavras)
               if i != i_numero and p not in _PALAVRAS_DE_MEDICAO and p not in _TIPOS]
    return {"palavras": palavras, "numero": numero, "tipo": tipo, "da_obra": da_obra}


def _numero_do_contrato(numero_curto: str | None) -> int | None:
    """O numero do contrato sem o ano ("082/2025" -> 82), para o numero solto na busca achar a obra por ele: o
    primeiro grupo de digitos do numero curto, que o cadastro nao prende a um formato."""
    m = re.search(r"\d{1,4}", numero_curto or "")
    return int(m.group(0)) if m else None


def _obras(conn: sqlite3.Connection) -> list[dict]:
    saida = []
    for r in conn.execute(
            f"SELECT c.id, {nome_obra.COLUNAS}, c.orgao AS orgao_texto, c.municipio, "
            "ob.nome AS obra_nome, o.familia, o.chave, o.nome FROM contratos c "
            "LEFT JOIN orgaos o ON o.id=c.orgao_id LEFT JOIN obras ob ON ob.id=c.obra_id ORDER BY c.id"):
        contratante, sub = medicoes.contratante(r["familia"], r["chave"], r["nome"], r["orgao_texto"])
        nome = nome_obra.exibicao(r)
        # acha pela forma de antes (`nome_curto`) e pelo numero e o nome que a tela mostra (`nome_obra`)
        alvo = normalizar(" ".join(x for x in (r["nome_curto"], r["numero_curto"], r["nome_exibicao"],
                                               r["numero_instrumento"], r["obra_nome"], contratante,
                                               sub, r["municipio"]) if x))
        saida.append({"id": r["id"], "nome": nome, "contratante": contratante, "orgao_sub": sub, "_alvo": alvo,
                      # os nomes da obra sem o numero do contrato: o da tela e o de antes ("15" nao acha "155/2022")
                      "_nomes": list(dict.fromkeys(normalizar(x)
                                                   for x in (nome_obra.partes(r)[1], r["nome_curto"]) if x)),
                      "_numero": _numero_do_contrato(r["numero_curto"])})
    return saida


def _ordem_da_obra(o: dict, palavras: list[str]) -> tuple:
    """O apelido que comeca com a pergunta vem antes; depois o que a contem; depois o resto, por nome."""
    junta = " ".join(palavras)
    nomes = o["_nomes"]
    return (not any(n.startswith(junta) for n in nomes), not any(junta in n for n in nomes), nomes[0] if nomes else "")


def _publica(o: dict) -> dict:
    return {k: v for k, v in o.items() if not k.startswith("_")}


def buscar(conn: sqlite3.Connection, pergunta: str, perfil: str) -> dict:
    q = ler_pergunta(pergunta[:MAX_PERGUNTA])
    grupos: dict = {"obras": {"itens": [], "total": 0}, "medicoes": {"itens": [], "total": 0}}
    com_siga = ve_siga(perfil)
    if com_siga:
        grupos["processos"] = {"itens": [], "total": 0}
    grupos["notas"] = {"itens": [], "total": 0}
    grupos["entidades"] = {"itens": [], "total": 0}
    if not q["palavras"]:
        return grupos

    obras = _obras(conn)
    # so' o numero da medicao ("15", "15ª"): a obra casa pelo nome, nao por um pedaco do instrumento ("155/2022" nao
    # e' a 15ª). O numero digitado sozinho, so' digitos ("082", "82"), tambem acha a obra pelo numero do contrato
    # inteiro; com palavra de medicao, tipo ou ordinal ("2ª medição", "1 reajuste") e' so' medicao, como antes.
    so_numero = q["numero"] is not None and not q["da_obra"]
    numero_puro = q["numero"] if len(q["palavras"]) == 1 and q["palavras"][0].isdigit() else None
    casadas = sorted((o for o in obras if (_todas(q["palavras"], " ".join(o["_nomes"]))
                                           or (numero_puro is not None and o["_numero"] == numero_puro)
                                           if so_numero else _todas(q["palavras"], o["_alvo"]))),
                     key=lambda o: _ordem_da_obra(o, q["palavras"]))
    grupos["obras"] = {"itens": [_publica(o) for o in casadas[:LIMITE]], "total": len(casadas)}

    if q["numero"] is not None:
        da_obra = {o["id"]: o for o in obras if _todas(q["da_obra"], o["_alvo"])}
        if da_obra:
            sql = "SELECT id, contrato_id, numero, tipo, competencia, estado FROM medicoes WHERE numero=?"
            args: list = [q["numero"]]
            if q["tipo"]:
                sql += " AND tipo=?"
                args.append(q["tipo"])
            linhas = [r for r in conn.execute(sql + " ORDER BY competencia DESC, contrato_id, tipo='reajuste', id", args)
                      if r["contrato_id"] in da_obra]
            grupos["medicoes"] = {"total": len(linhas), "itens": [
                {"id": r["id"], "contrato_id": r["contrato_id"], "titulo": medicoes.titulo(dict(r)),
                 "competencia": r["competencia"], "obra": da_obra[r["contrato_id"]]["nome"],
                 "contratante": da_obra[r["contrato_id"]]["contratante"],
                 "estado": r["estado"] if r["estado"] in ESTADOS_MARCADOS else None}
                for r in linhas[:LIMITE]]}

    if com_siga:
        grupos["processos"] = _processos(conn, q["palavras"], {o["id"]: o for o in obras})
    grupos["notas"] = _notas(conn, q["palavras"], {o["id"]: o for o in obras})
    grupos["entidades"] = _entidades(conn, pergunta[:MAX_PERGUNTA], q["palavras"])
    return grupos


_NUMERO_DA_NOTA = re.compile(r"^(?:n[o.]?)?(\d{1,12})$")       # "2260", "000002260", "n2260", "no2260" (o "nº" aberto)
# As coligadas que tem nota, so' pelo indice (coligada, numero_int): a menor, depois a menor acima dela, e assim por
# diante, um passo por coligada, sem ler as notas
_COLIGADAS_COM_NOTA = (
    "WITH RECURSIVE c(coligada) AS (SELECT MIN(coligada) FROM notas_fiscais UNION ALL "
    "SELECT (SELECT MIN(coligada) FROM notas_fiscais WHERE coligada > c.coligada) FROM c WHERE c.coligada IS NOT NULL) "
    "SELECT coligada FROM c WHERE coligada IS NOT NULL")
_PALAVRAS_DE_NOTA = {"nf", "nfs", "nfse", "nfs-e", "nota", "notas", "fiscal", "fiscais", "n", "no", "n.", "numero"}


def _notas(conn: sqlite3.Connection, palavras: list[str], obras: dict[int, dict]) -> dict:
    """As notas pelo numero (o ultimo numero solto da pergunta), so' as ligadas a uma medicao por alocacao viva: uma
    linha por nota, com a medicao da primeira alocacao (a execucao antes do reajuste). Sem valor em reais."""
    numero, i_numero = None, None
    for i, p in enumerate(palavras):
        m = _NUMERO_DA_NOTA.match(p)
        if m:
            numero, i_numero = int(m.group(1)), i
    if numero is None:
        return {"itens": [], "total": 0}
    da_obra = [p for i, p in enumerate(palavras) if i != i_numero and p not in _PALAVRAS_DE_NOTA]
    # O numero da nota so' e' unico dentro da coligada do RM (a Lotufo e cada consorcio), e o indice e' (coligada,
    # numero_int): a busca procura o numero em cada coligada que tem nota, pelo indice, em vez de ler a tabela inteira.
    coligadas = [r[0] for r in conn.execute(_COLIGADAS_COM_NOTA)]
    if not coligadas:
        return {"itens": [], "total": 0}
    vistas: set[int] = set()
    casadas = []
    for r in conn.execute(
            "SELECT n.id, n.numero, n.numero_int, n.emissao, a.medicao_id, m.contrato_id, m.numero AS m_numero, "
            "m.tipo AS m_tipo FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL "
            f"JOIN medicoes m ON m.id=a.medicao_id WHERE n.coligada IN ({','.join('?' * len(coligadas))}) "
            "AND n.numero_int=? ORDER BY n.emissao IS NULL, n.emissao DESC, n.id DESC, m.tipo='reajuste', a.id",
            (*coligadas, numero)):
        obra = obras.get(r["contrato_id"])
        if r["id"] in vistas or obra is None or not _todas(da_obra, obra["_alvo"]):
            continue
        vistas.add(r["id"])
        casadas.append({"id": r["id"], "numero": str(r["numero_int"]) if r["numero_int"] is not None else r["numero"],
                        "medicao_id": r["medicao_id"], "contrato_id": r["contrato_id"],
                        "medicao": medicoes.titulo({"numero": r["m_numero"], "tipo": r["m_tipo"]}), "obra": obra["nome"],
                        "emissao": r["emissao"][:10] if r["emissao"] else None})
    return {"itens": casadas[:LIMITE], "total": len(casadas)}


def _cnpj(c: str) -> str:
    return f"{c[:2]}.{c[2:5]}.{c[5:8]}/{c[8:12]}-{c[12:]}" if len(c) == 14 else c


def _entidades(conn: sqlite3.Connection, pergunta: str, palavras: list[str]) -> dict:
    """As entidades ativas pelo nome (palavras soltas, como as obras) ou pelo pedaco do CNPJ (a pergunta so' de
    digitos e da pontuacao do CNPJ, com ao menos `MIN_DIGITOS_CNPJ` digitos).

    Sem ruido (acabamento da moldura, 04/12/2026): o numero curto e sem pontuacao ("2025", "2322") e' tambem ano, nota,
    medicao e contrato, e casava com qualquer CNPJ que o tivesse no meio. Ele casa so' com o comeco do CNPJ (a raiz,
    como se digita um CNPJ); em qualquer ponto do CNPJ so' com a pontuacao dele ("0001-61", "444.777") ou com
    `DIGITOS_CNPJ_EM_QUALQUER_PONTO` digitos ou mais, que ja' nao sao outro numero."""
    digitos = re.sub(r"[\s./-]", "", pergunta)
    pelo_cnpj = digitos.isdigit() and len(digitos) >= MIN_DIGITOS_CNPJ
    em_qualquer_ponto = bool(re.search(r"[./-]", pergunta)) or len(digitos) >= DIGITOS_CNPJ_EM_QUALQUER_PONTO

    def casa_cnpj(cnpj: str) -> bool:
        return digitos in cnpj if em_qualquer_ponto else cnpj.startswith(digitos)

    casadas = []
    for e in conn.execute("SELECT id, nome, nome_curto, cnpj, papel FROM entidades WHERE ativo=1 ORDER BY nome, id"):
        if casa_cnpj(e["cnpj"]) if pelo_cnpj else _todas(palavras, normalizar(f"{e['nome']} {e['nome_curto'] or ''}")):
            casadas.append({"id": e["id"], "nome": e["nome"], "cnpj": _cnpj(e["cnpj"]), "papel": e["papel"]})
    return {"itens": casadas[:LIMITE], "total": len(casadas)}


def _processos(conn: sqlite3.Connection, palavras: list[str], obras: dict[int, dict]) -> dict:
    casados = []
    for p in conn.execute(
            "SELECT sp.id, sp.codigo, sp.numero, sp.nome, sp.contrato_id, sp.medicao_id, sp.protocolo_id, "
            "sp.categoria, sp.complemento, m.numero AS m_numero, m.tipo AS m_tipo "
            "FROM siga_processos sp LEFT JOIN medicoes m ON m.id=sp.medicao_id ORDER BY sp.id DESC"):
        # o mesmo nome que a tela SIGA mostra (siga.painel e nomeDoProcesso em siga.ts): "<obra> · <o que e'>"
        categoria = siga._categoria(p)
        if categoria == "outros":
            categoria = siga.categoria_sugerida(p["nome"]) or categoria
        titulo_medicao = medicoes.titulo({"numero": p["m_numero"], "tipo": p["m_tipo"]}) if p["medicao_id"] \
            else siga._titulo_das_medicoes(conn, None, p["protocolo_id"])
        obra = obras.get(p["contrato_id"]) if p["contrato_id"] else None
        assunto = f"{obra['nome']} · {siga.o_que_e(categoria, p['complemento'], titulo_medicao)}" if obra \
            else p["complemento"] or p["nome"] or p["numero"] or p["codigo"] or "Processo sem nome"
        # a obra do processo tambem se acha pelo nome de antes (`nome_curto`), que o assunto nao mostra mais
        alvo = normalizar(" ".join(x for x in (p["numero"], p["codigo"], p["nome"], p["complemento"], assunto,
                                               *(obra["_nomes"] if obra else ())) if x))
        if _todas(palavras, alvo):
            casados.append({"id": p["id"], "numero": p["numero"], "assunto": assunto})
    return {"itens": casados[:LIMITE], "total": len(casados)}

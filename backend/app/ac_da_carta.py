"""O que o cadastro dizia do "A/C" quando uma carta foi montada, lido da auditoria.

A carta da medicao guarda o "A/C" que o cadastro sugeria (`cartas_medicao.montar`, `ac_sugerido`). A montada antes disso, a
da nota e a de pedido (que sempre saem com o fiscal do cadastro) nao guardam nada: para elas, o cadastro da epoca se refaz desfazendo, da mais nova para a mais antiga, as mudancas que o `cadastro aplicar` gravou depois da
montagem (`cadastro.contrato` e `cadastro.fiscal`). O marco e' o id da linha da auditoria, que da' a ordem exata mesmo
no mesmo segundo."""
import datetime
import json
import re
import unicodedata

from app import carta, tempo

_DESCRICAO = ("cargo", "tratamento", "portaria")


def marco(conn, acao: str, entidade: str, entidade_id: int, carta_id: int | None = None) -> tuple[int, datetime.date, dict] | None:
    """(id, dia, `depois`) da linha da auditoria da montagem: a da carta `carta_id` ou, sem ela, a ultima da entidade."""
    r = conn.execute("SELECT id, criado_em, depois FROM audit_log WHERE entidade=? AND entidade_id=? AND acao=? "
                     "AND (? IS NULL OR json_extract(depois, '$.carta_id')=?) ORDER BY id DESC LIMIT 1",
                     (entidade, str(entidade_id), acao, carta_id, carta_id)).fetchone()
    return (r["id"], tempo.para_local(datetime.datetime.fromisoformat(r["criado_em"])).date(),
            json.loads(r["depois"] or "{}")) if r else None


def _mudancas(conn, contrato_id: int, acao: str, depois_de: int, ordem: str) -> list[tuple[dict | None, dict]]:
    return [(json.loads(r["antes"]) if r["antes"] else None, json.loads(r["depois"] or "{}")) for r in conn.execute(
        "SELECT antes, depois FROM audit_log WHERE entidade='contrato' AND entidade_id=? AND acao=? AND id>? "
        f"ORDER BY id {ordem}", (str(contrato_id), acao, depois_de))]


def texto_do_contrato(conn, c: dict, depois_de: int) -> dict | None:
    """O `carta_medicao` do contrato na epoca: o "antes" da primeira mudanca dele depois do marco."""
    for antes, _ in _mudancas(conn, c["id"], "cadastro.contrato", depois_de, "ASC"):
        if antes and "carta_medicao" in antes:
            return json.loads(antes["carta_medicao"]) if antes["carta_medicao"] else None
    return json.loads(c["carta_medicao"]) if c.get("carta_medicao") else None


def fiscal(conn, contrato_id: int, depois_de: int, dia: datetime.date) -> dict | None:
    """O fiscal vigente em `dia` como o cadastro o tinha na epoca (`carta.fiscal_vigente` daquele momento)."""
    linhas = [{**dict(r), "vale": r["fora_do_cadastro_em"] is None} for r in conn.execute(
        "SELECT * FROM contrato_fiscais WHERE contrato_id=? ORDER BY desde DESC, id DESC", (contrato_id,))]

    def acha(quem: dict, campos: tuple) -> dict | None:
        return next((x for x in linhas if all(x[k] == quem.get(k) for k in campos)), None)
    for antes, depois in _mudancas(conn, contrato_id, "cadastro.fiscal", depois_de, "DESC"):
        if antes is None:                       # entrou depois
            if (x := acha(depois, ("nome", "email", "desde"))) is not None:
                linhas.remove(x)
        elif "no_cadastro" in antes:            # saiu do arquivo, ou voltou a ele
            if (x := acha(depois, ("nome", "email", "desde"))) is not None:
                x["vale"] = antes["no_cadastro"]
        elif "desde" in antes:                  # o e-mail entrou ou saiu
            if (x := acha(depois, ("nome", "email", "desde"))) is not None:
                x["email"] = antes["email"]
        # nome, cargo, tratamento ou portaria corrigidos (a auditoria de antes nao traz o nome, que nao mudava)
        elif (x := acha(depois, tuple(k for k in ("nome", "email", "desde", *_DESCRICAO) if k in depois))) is not None:
            x.update({k: antes.get(k) for k in _DESCRICAO}, nome=antes.get("nome", x["nome"]))
    return next((x for x in linhas if x["vale"] and x["desde"] <= dia.isoformat()), None)


_FORA_DO_NOME = {"eng", "enga", "engo", "engenheiro", "engenheira", "arq", "arquiteto", "arquiteta", "dr", "dra", "sr", "sra",
                 "senhor", "senhora", "prof", "profa", "fiscal", "de", "da", "do", "dos", "das", "e"}


def _nome(texto: str) -> list[str]:
    """As palavras de um nome, sem acento, maiuscula, pontuacao, titulo, "fiscal" nem "de"."""
    sem_acento = unicodedata.normalize("NFKD", re.sub(r"[ªº°]", "", texto)).encode("ascii", "ignore").decode().lower()
    return [x for x in re.findall(r"[a-z0-9]+", sem_acento) if x not in _FORA_DO_NOME]


def _cabe(a: list[str], b: list[str]) -> bool:
    """Se todas as palavras de `a` estao em `b`, na mesma ordem; a inicial ("M.") vale pelo nome."""
    resto = iter(b)
    return all(any(x == y or (1 in (len(x), len(y)) and x[0] == y[0]) for y in resto) for x in a)


def cita(ac: list[str] | None, nome: str | None) -> bool:
    """Se o "A/C" traz a pessoa. A lista costuma ter o nome inteiro da portaria, e o texto, o de uso: basta o mesmo primeiro
    nome e um dos dois ter todas as palavras do outro."""
    n = _nome(nome or "")
    for pedaco in re.split(r"\ba/c\b|[,;:()/–—\n]|\s-\s|\se\s", "\n".join(ac or []), flags=re.IGNORECASE) if n else ():
        p = _nome(pedaco)
        if n[0] not in p:
            continue
        i = p.index(n[0])
        no_texto = p[i:]
        if n[-1] in no_texto[1:]:                       # o que vem depois do ultimo sobrenome e' o cargo
            no_texto = no_texto[:no_texto.index(n[-1], 1) + 1]
        if (len(no_texto) > 1 or i == 0) and (_cabe(no_texto, n) or _cabe(n, no_texto)):
            return True
    return False


def fiscal_de_antes(conn, contrato_id: int, ac: list[str] | None, dia: datetime.date) -> tuple[str, str | None] | None:
    """O "A/C" escrito no texto da carta da obra (`carta_medicao.ac`) vence a lista de fiscais, e a troca feita so' na
    lista o deixa com o nome de antes: (o fiscal da obra que ele cita, o vigente). None quando ele cita o vigente ou nenhum
    fiscal que a obra teve (um setor, outra pessoa)."""
    vigente = carta.fiscal_vigente(conn, contrato_id, dia.isoformat())
    agora = (vigente["nome"] or vigente["email"]) if vigente else None
    if not ac or cita(ac, agora):
        return None
    nomes = {r[0] for r in conn.execute(        # os da lista e os que a correcao do nome trocou
        "SELECT nome FROM contrato_fiscais WHERE contrato_id=? AND (? OR fora_do_cadastro_em IS NOT NULL) UNION "
        "SELECT json_extract(antes, '$.nome') FROM audit_log WHERE entidade='contrato' AND entidade_id=? "
        "AND acao='cadastro.fiscal' AND antes IS NOT NULL", (contrato_id, vigente is not None, str(contrato_id)))}
    citados = [n for n in nomes if cita(ac, n)]
    no_ac = set(_nome(" ".join(ac)))                 # de dois jeitos de escrever, o que esta' inteiro no "A/C"
    return (max(sorted(citados), key=lambda n: (no_ac.issuperset(_nome(n)), len(n))).strip(), agora) if citados else None


def mudou(rotulo: str, na_carta: list[str], no_cadastro: list[str]) -> str | None:
    """O aviso da carta com o "A/C" de antes: so' as linhas que mudaram; None se so' mudou a ordem delas."""
    def dif(a: list[str], b: list[str]) -> str:
        return ", ".join(x for x in a if x not in b)
    antes, agora = dif(na_carta, no_cadastro), dif(no_cadastro, na_carta)
    if antes and agora:
        return f"{rotulo} diz {antes}, e o cadastro agora diz {agora}: confira e monte a carta de novo"
    if antes:
        return f"{rotulo} diz {antes}, que o cadastro não tem mais: confira e monte a carta de novo"
    return f"{rotulo} sem {agora}, que o cadastro agora tem: confira e monte a carta de novo" if agora else None

"""O nome com que a obra aparece: o ponto unico do servidor.

Decisao do dono de 30/11/2026: nas telas a obra e' "numero do contrato curto · tipo + nome" ("082/2025 · Rodovia
MT-388"), com o numero em cinza e o resto em destaque. As duas partes moram no cadastro (`numero_curto` e
`nome_exibicao` do contrato, migracao 101); o contrato sem elas aparece como antes (`nome_curto`, senao o numero do
instrumento).

Sao dois nomes, de proposito:

- `exibicao` (e `campos`, `partes`, `SQL`): o que a TELA mostra, em lista, aviso, busca e titulo de pagina.
- `curto`: o `nome_curto` de sempre. E' a chave do cadastro (`contratos/<slug>.yaml`, `medicoes/<slug>.csv`) e o
  nome que vai para FORA: carta, e-mail, espelho, QDOP e nome de arquivo. O que sai para o orgao nao muda por uma
  decisao de tela, e a barra do numero ("082/2025") nao cabe em nome de arquivo.

Quem le o contrato do banco traz `nome_curto`, `numero_instrumento`, `numero_curto` e `nome_exibicao`; a falta de uma
das colunas levanta `KeyError`/`IndexError` (melhor do que mostrar o nome antigo calado).
"""
from __future__ import annotations

SEPARADOR = " · "


def curto(c) -> str:
    """O `nome_curto` (senao o numero do instrumento): chave do cadastro e nome do que sai para fora."""
    return c["nome_curto"] or c["numero_instrumento"] or ""


def partes(c) -> tuple[str | None, str]:
    """(numero curto, nome) da obra na tela. Sem nome de exibicao no cadastro: (None, o nome de antes)."""
    if c["numero_curto"] and c["nome_exibicao"]:
        return c["numero_curto"], c["nome_exibicao"]
    return None, curto(c)


def exibicao(c) -> str:
    """O nome inteiro, para texto corrido (aviso, titulo, busca): "082/2025 · Rodovia MT-388"."""
    numero, nome = partes(c)
    return f"{numero}{SEPARADOR}{nome}" if numero else nome


def campos(c) -> dict:
    """O que a resposta da API leva para a tela desenhar a obra: `obra` e' o nome inteiro, e `obra_numero` a parte
    dele que vai em cinza (nulo no contrato sem nome de exibicao). A tela nao monta nem adivinha nenhum dos dois."""
    numero, _ = partes(c)
    return {"obra": exibicao(c), "obra_numero": numero}


def repassar(x) -> dict:
    """Os dois campos de `campos`, de uma linha que ja' os traz (do `SQL` abaixo ou de outra resposta), para a
    resposta seguinte: quem leva `obra` adiante leva `obra_numero` junto. Linha sem a obra (`{}`): os dois nulos."""
    if not x:
        return {"obra": None, "obra_numero": None}
    return {"obra": x["obra"], "obra_numero": x["obra_numero"]}


def do_contrato(conn, contrato_id: int | None) -> str | None:
    """O nome inteiro da obra pelo id do contrato; None sem id ou sem o contrato."""
    if not contrato_id:
        return None
    r = conn.execute(f"SELECT {COLUNAS} FROM contratos c WHERE c.id=?", (contrato_id,)).fetchone()
    return exibicao(r) if r else None


# Para o SELECT que ja' junta `contratos c`: as quatro colunas que as funcoes acima leem.
COLUNAS = "c.nome_curto, c.numero_instrumento, c.numero_curto, c.nome_exibicao"

# Para o SELECT que so' quer os dois campos prontos (`... {nome_obra.SQL} FROM ... contratos c`): o mesmo que
# `campos`, escrito em SQL. As duas formas sao conferidas uma contra a outra em `tests/test_nome_obra.py`.
_TEM = "c.numero_curto IS NOT NULL AND c.numero_curto <> '' AND c.nome_exibicao IS NOT NULL AND c.nome_exibicao <> ''"
_CURTO = "COALESCE(NULLIF(c.nome_curto, ''), c.numero_instrumento, '')"
SQL_OBRA = f"CASE WHEN {_TEM} THEN c.numero_curto || '{SEPARADOR}' || c.nome_exibicao ELSE {_CURTO} END"
SQL_NUMERO = f"CASE WHEN {_TEM} THEN c.numero_curto END"
SQL = f"{SQL_OBRA} AS obra, {SQL_NUMERO} AS obra_numero"

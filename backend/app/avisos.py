"""Registro unico dos avisos da operacao e da diretoria (spec 2026-09-21 §11), bloco 6.

Cada FONTE e' uma funcao (conn, hoje) -> [aviso]. O bloco 6 registra documentos, notas e o prazo do
contrato; o bloco 7 trocou o prazo simples pelos avisos de `prazos` e `reajuste`; o bloco 8 acrescentou
o pagamento atrasado. A tela nao sabe de onde o aviso vem: so' le o formato.

Formato: {tipo, nivel: critico|acao|atencao, publico: [operacao|diretoria], contrato_id, obra, dias,
valor_centavos, mensagem, destino, data, sentido}. Aviso some por ato real (documento gravado, carta
enviada, instrumento carregado), nunca por "dispensar".

Alem do formato, cada fonte pode dizer o objeto do aviso: `entidade_id` (documentos), `medicao_id` (nota, A2)
e `data_base_mes` (reajuste, A10), para o clique levar a empresa, a medicao ou o ciclo, e nao so' a aba.

`natureza` (issue #649, decisao do dono de 10/11/2026): "fato" (nasce de algo registrado) ou "ausencia" (nasce de
documento que falta no cadastro: so' quer dizer "nao achamos o documento"). A fila de avisos (`listar`, de todo
perfil) so' traz fato; a ausencia vira linha de `pendencias_cadastro`, a lista de conferencia do admin.

`data` e `sentido` (mapa de navegacao de 2026-09-28, mudanca A8): a data do fato e o que `dias` conta.
`sentido="prazo"`: `data` e' um prazo e `dias` conta ATE' ele (negativo = vencido). `sentido="desde"`:
`data` e' um acontecimento e `dias` conta DESDE ele. Nos dois casos, hoje − data e' o atraso, que a tela
usa para pôr o mais atrasado primeiro. Aviso sem data de fato (nota divergente, folga) leva os dois nulos.
"""
import datetime

from app import documentos, nome_obra, notas, tempo

NIVEIS = ("critico", "acao", "atencao")
NATUREZAS = ("fato", "ausencia")
_ORDEM = {n: i for i, n in enumerate(NIVEIS)}


def aviso(tipo, nivel, mensagem, contrato_id=None, obra=None, dias=None, valor_centavos=None,
          publico=("operacao",), destino=None, data=None, sentido=None, natureza="fato") -> dict:
    return {"tipo": tipo, "nivel": nivel, "natureza": natureza, "publico": list(publico), "contrato_id": contrato_id,
            "obra": obra,
            "dias": dias, "valor_centavos": valor_centavos, "mensagem": mensagem,
            "destino": destino or ({"tela": "contrato", "id": contrato_id, "aba": "medicoes"} if contrato_id else None),
            "data": data, "sentido": sentido}


def obra(conn, contrato_id: int | None) -> str | None:
    return nome_obra.do_contrato(conn, contrato_id)


def ativos(conn) -> list[dict]:
    """Contratos `ativo` sem encerramento iniciado (os que ainda medem)."""
    return [dict(r) for r in conn.execute(
        "SELECT c.* FROM contratos c WHERE c.estado='ativo' AND c.encerramento_iniciado_em IS NULL "
        f"ORDER BY {nome_obra.SQL_OBRA}, c.id")]


def _de_documentos(conn, hoje: datetime.date) -> list[dict]:
    return [{**aviso(a["tipo"], a["nivel"], a["mensagem"], a.get("contrato_id"), obra(conn, a.get("contrato_id")),
                     destino={"tela": "documentos"}, data=a.get("data"), sentido="prazo" if a.get("data") else None),
             "entidade_id": a["entidade_id"], "entidade": a.get("entidade"),
             # a certidao a certidao do aviso da empresa (`documentos.avisos`), para a tabela de vencimentos da Inicio
             **({"certidoes": a["certidoes"]} if "certidoes" in a else {})}
            for a in documentos.avisos(conn, hoje)]


# D10 (2026-09-26): nota divergente do espelho e' CRITICO, como a aba Notas ja' a mostra.
_NIVEL_NOTA = {"nota_divergente": "critico", "nota_acima_da_medicao": "critico", "notas_pagas_nao_cobrem": "critico",
               "pagamento_antes_da_nota": "critico", "nota_fora_da_medicao": "critico", "nota_ausente_rm": "atencao",
               "nota_cancelada_rm": "acao"}


def _de_notas(conn, hoje: datetime.date) -> list[dict]:
    out = []
    for a in notas.avisos(conn, hoje):
        cid = a.get("contrato_id")
        nome = obra(conn, cid)
        dias = a.get("dias")
        # A2 (mapa de 2026-09-28): a medicao da nota, para o aviso levar as notas DELA, e nao a obra toda.
        out.append({**aviso(a["tipo"], _NIVEL_NOTA.get(a["tipo"], "atencao"),
                            a["mensagem"], cid, nome, dias=dias,
                            destino={"tela": "contrato", "id": cid, "aba": "notas"} if cid else None,
                            data=(hoje - datetime.timedelta(days=dias)).isoformat() if dias is not None else None,
                            sentido="desde" if dias is not None else None),
                    "medicao_id": a.get("medicao_id")})
    return out


def _de_prazos(conn, hoje: datetime.date) -> list[dict]:
    from app import prazos           # import tardio: `prazos` importa este modulo (formato do aviso)
    return prazos.avisos(conn, hoje)


def _de_reajuste(conn, hoje: datetime.date) -> list[dict]:
    from app import reajuste
    return reajuste.avisos(conn, hoje)


def _de_garantias(conn, hoje: datetime.date) -> list[dict]:
    """Issue #65: garantia contratual (30/15/vencida), na tela Documentos."""
    from app import contratos, garantias
    out = []
    for a in garantias.avisos(conn, hoje) + garantias.avisos_cobertura(conn, hoje):
        c = conn.execute("SELECT entidade_id FROM contratos WHERE id=?", (a["contrato_id"],)).fetchone()
        # o aviso leva a empresa contratada: a pagina dela em Documentos abre na aba da garantia
        out.append({**aviso(a["tipo"], a["nivel"], a["mensagem"], a["contrato_id"], obra(conn, a["contrato_id"]),
                            dias=a["dias"], publico=a["publico"], destino={"tela": "documentos"}, data=a["data"],
                            sentido="prazo" if a["data"] else None, natureza=a.get("natureza", "fato")),
                    "entidade_id": contratos.entidade_de(c) if c else None})
    return out


def _de_siga(conn, hoje: datetime.date) -> list[dict]:
    """Issue #330: processo parado no SIGA e monitor sem leitura (so' a operacao)."""
    from app import siga             # import tardio: `siga` importa este modulo (formato do aviso)
    return siga.avisos(conn, hoje)


def _de_espelhos(conn, hoje: datetime.date) -> list[dict]:
    """Issue #359: o aprovado mudou depois do espelho (boletim novo com outro valor); some com a versao nova (ou no
    protocolo). O clique leva ao espelho da medicao (`medicao_id`), ou as notas dela na nota ja' emitida. O espelho
    antigo que nao se confere tem tipo proprio: nao diz que o aprovado mudou."""
    from app import espelhos, medicoes      # import tardio, como nas outras fontes
    out = []
    for m in espelhos.desatualizadas(conn):
        cid = m["contrato_id"]
        tipo = "espelho_nao_conferido" if m["situacao"] == espelhos.NAO_CONFERIDO else "espelho_desatualizado"
        aba = "notas" if m["situacao"] == espelhos.NOTA_EMITIDA else "espelho"
        out.append({**aviso(tipo, "acao", f"{medicoes.titulo(m)}: {espelhos.TEXTO_AVISO[m['situacao']]}",
                            cid, m["obra"], valor_centavos=m["aprovado_centavos"],
                            destino={"tela": "contrato", "id": cid, "aba": aba}),
                    "medicao_id": m["id"]})
    return out


def _de_motor_medicao(conn, hoje: datetime.date) -> list[dict]:
    """Issue #288: planilha do mes nao enviada, pedido sem boletim, aprovado abaixo do pedido e medicao fora de ordem."""
    from app import avisos_medicao   # import tardio: `avisos_medicao` importa este modulo (formato do aviso)
    return avisos_medicao.avisos(conn, hoje)


# A capa do SMO contra o cadastro (issue #286, `capa_smo.avisos`) saiu da fila em 04/12/2026 (decisao geral do dono de
# 03/12/2026, pedidos comuns): o aviso "capa do boletim diferente do cadastro" fica so' na pagina da medicao e em
# Administracao > Cadastro (`capa_diferente`), e nao entra mais nos avisos da obra nem nos da Inicio.
FONTES = [_de_documentos, _de_notas, _de_prazos, _de_reajuste, _de_garantias, _de_siga, _de_espelhos, _de_motor_medicao]

# Quem age em cada aviso (decisao do dono de 03/12/2026: "a regra 'quem age em cada aviso' entra junto com a nova
# Inicio"; a pagina da obra ja' separa "Acoes pendentes" de "Aguardando o orgao"). O que espera o orgao: o pleito de
# reajuste e o pedido de prorrogacao enviados sem resposta, o pedido da medicao sem boletim e o processo parado no SIGA.
# O resto pede um ato da Lotufo.
QUEM_AGE = ("lotufo", "orgao")
_ESPERA_O_ORGAO = frozenset({"reajuste_sem_resposta", "pedido_sem_boletim", "siga_parado"})


def quem_age(a: dict) -> str:
    """'orgao' quando o aviso espera o orgao; 'lotufo' quando pede um ato nosso. A regra unica: a pagina da obra e a
    Inicio leem o campo `quem_age` que `listar` acrescenta. A fonte que sabe mais que o tipo (o pedido de prorrogacao
    em curso: sem resposta espera o orgao, deferido espera o aditivo no cadastro) ja' traz o campo, e ele vale."""
    if a.get("quem_age") in QUEM_AGE:
        return a["quem_age"]
    return "orgao" if a.get("tipo") in _ESPERA_O_ORGAO else "lotufo"


def do_publico(fila: list[dict], publico: str) -> list[dict]:
    """O recorte do perfil sobre uma fila ja' lida (`listar`), na ordem dela: "todos" e' a fila inteira. O unico
    lugar que decide o que cada publico ve: `listar` passa por aqui, e a Inicio, que le a fila de todo publico uma vez
    para os vencimentos, recorta dela os avisos do perfil (`inicio.avisos_e_vencimentos`, #947)."""
    return fila if publico == "todos" else [a for a in fila if publico in a["publico"]]


def listar(conn, hoje: datetime.date | None = None, publico: str = "operacao", natureza: str = "fato",
           com_siga: bool = True) -> list[dict]:
    """A fila de avisos do perfil. So' os de `natureza` "fato" (issue #649): os de "ausencia" nao aparecem para
    ninguem na tela Avisos nem no Inicio; quem os le e' `pendencias_cadastro`. `com_siga` (#881): os avisos que leem
    o SIGA (`_de_siga`) so' para quem tem `ver_siga`, a regra unica de quem le o SIGA (#829)."""
    hoje = hoje or tempo.hoje_local()
    fontes = FONTES if com_siga else [f for f in FONTES if f is not _de_siga]
    todos = [_com_dias(a, hoje) for fonte in fontes for a in fonte(conn, hoje) if a.get("natureza", "fato") == natureza]
    todos = do_publico(todos, publico)
    # a parte do nome que a tela poe em cinza (`nome_obra`); so' quando o aviso leva o nome inteiro da obra dele
    nomes = {r["id"]: nome_obra.campos(r) for r in conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c")}
    for a in todos:
        da_obra = nomes.get(a["contrato_id"])
        a["obra_numero"] = da_obra["obra_numero"] if da_obra and da_obra["obra"] == a["obra"] else None
        a["quem_age"] = quem_age(a)
    # nivel; depois o mais atrasado primeiro (os piores no topo do nivel); sem data nem dias, no fim
    return sorted(todos, key=lambda a: (_ORDEM[a["nivel"]], _chave_atraso(a, hoje), a["obra"] or ""))


# O farol da lista de Obras (decisao do dono de 03/12/2026, tela Obras, decisao 7): conta os avisos da diretoria (os
# riscos do contrato) e tambem os avisos de operacao do proprio contrato: o prazo (execucao a 60 e a 30 dias do fim,
# vigencia, endosso, instrumento, folga, conclusao, cronograma) e o reajuste. Os da medicao, das notas, das certidoes e
# do SIGA ficam fora, salvo quando o publico deles inclui a diretoria.
TIPOS_DO_CONTRATO = frozenset({
    "execucao_vencendo", "vigencia_vencendo", "endosso_garantia", "instrumento_pendente", "folga_quebrada",
    "conclusao_nao_comunicada", "execucao_sem_prazo", "obra_paralisada", "garantia_vencendo", "garantia_aquem_execucao",
    "reajuste_pleito", "reajuste_apostilamento", "reajuste_reemitir", "reajuste_sem_resposta",
    "reajuste_nota_antes_do_apostilamento", "reajuste_sem_apostilamento"})


def no_farol(a: dict) -> bool:
    """Se o aviso conta no farol da obra (`TIPOS_DO_CONTRATO`, ou o publico da diretoria)."""
    return "diretoria" in a["publico"] or a["tipo"] in TIPOS_DO_CONTRATO


def da_obra(conn, contrato_id: int, publico: str, com_siga: bool = True) -> list[dict]:
    """Os avisos da pagina da obra: os do perfil e os que contam no farol dela na lista de Obras (`no_farol`), para quem
    ve o selo la' achar aqui o motivo dele."""
    return [a for a in listar(conn, publico="todos", com_siga=com_siga)
            if a["contrato_id"] == contrato_id and (publico in a["publico"] or no_farol(a))]


_ABA_DA_PENDENCIA = {"reajuste": "reajuste", "garantia": "prazos", "execucao": "prazos"}    # a aba da obra onde o documento se confere


def pendencias_cadastro(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Issue #649: a lista de conferencia do admin (Administracao > Pendencias de cadastro), com os avisos de natureza
    "ausencia" de todo publico: [{contrato_id, obra, falta, desde, aba}]. `falta` e' o que nao esta' no cadastro;
    `desde`, a data (AAAA-MM-DD) ou a competencia (AAAA-MM) do que falta; `aba`, a da obra onde o documento se confere.
    O aviso que junta varias faltas as traz em `pendencias` ([{falta, desde}]); o mesmo texto na mesma obra entra uma
    vez (a competencia sem termo tem dois avisos). Por obra e, nela, da mais antiga a mais nova."""
    out, vistos = [], set()
    for a in listar(conn, hoje, publico="todos", natureza="ausencia"):
        for p in a.get("pendencias") or [{"falta": a["mensagem"], "desde": a["data"]}]:
            if (a["contrato_id"], p["falta"]) in vistos:
                continue
            vistos.add((a["contrato_id"], p["falta"]))
            out.append({"contrato_id": a["contrato_id"], **nome_obra.repassar(a), "falta": p["falta"],
                        "desde": p["desde"], "aba": _ABA_DA_PENDENCIA.get(a["tipo"].split("_")[0])})
    return sorted(out, key=lambda p: (p["obra"] or "", p["desde"] or "", p["falta"]))


CAPA_PREFIXO = "capa_"       # os tipos dos avisos da capa do boletim (`capa_smo`)


def capa_diferente(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Administracao > Cadastro, "Capa do boletim diferente do cadastro": os avisos da capa (`capa_smo.avisos`) em
    lado a lado, uma linha por divergencia: [{contrato_id, obra, obra_numero, medicao_id, titulo, campo, formato,
    na_capa, no_cadastro, diferenca_centavos}]. Por obra e medicao."""
    from app import capa_smo   # import local: capa_smo importa este modulo
    from app.medicoes import titulo
    hoje = hoje or tempo.hoje_local()
    nomes = {r["id"]: nome_obra.campos(r) for r in conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c")}
    out = []
    for a in capa_smo.avisos(conn, hoje):
        m = conn.execute("SELECT numero, tipo FROM medicoes WHERE id=?", (a["medicao_id"],)).fetchone()
        out.append({"contrato_id": a["contrato_id"], **(nomes.get(a["contrato_id"]) or nome_obra.repassar({})),
                    "medicao_id": a["medicao_id"], "titulo": titulo(dict(m)) if m else None, "campo": a["campo"],
                    "formato": a["formato"], "na_capa": a["na_capa"], "no_cadastro": a["no_cadastro"],
                    "diferenca_centavos": a["valor_centavos"]})
    return sorted(out, key=lambda p: (p["obra"] or "", p["medicao_id"] or 0, p["campo"]))


def sem_data(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Issue #656: o aviso de fato SEM data nao entra na agenda da tela Avisos (que so' traz o que tem data); vira o
    grupo "Sem data" da lista de conferencia do admin: [{contrato_id, obra, aviso}], de todo publico. `aviso` e' a
    mensagem sem o nome da obra no comeco (a obra tem coluna propria). Por obra; os sem obra primeiro.
    Administracao > Cadastro (prototipo de 03/12/2026): o aviso de documento de empresa (a certidao da consorciada,
    com `entidade_id`) sai daqui, porque a tela Documentos ja' o mostra, e a capa do boletim diferente do cadastro tem
    tabela propria (`capa`)."""
    out = []
    for a in listar(conn, hoje, publico="todos"):
        if a["data"] or a.get("entidade_id") or a["tipo"].startswith(CAPA_PREFIXO):
            continue
        prefixo = f"{a['obra']}: " if a["obra"] else ""
        texto = a["mensagem"][len(prefixo):] if prefixo and a["mensagem"].startswith(prefixo) else a["mensagem"]
        out.append({"contrato_id": a["contrato_id"], **nome_obra.repassar(a), "aviso": texto})
    return sorted(out, key=lambda p: (p["obra"] or "", p["aviso"]))


def _com_dias(a: dict, hoje: datetime.date) -> dict:
    """Issue #656: o aviso que tem `data` e vem sem `dias` (certidao vencida, regularidade do mes) ganha os dias pela
    data, para a tela o posicionar no tempo: ate' o prazo (negativo = vencido), ou desde o fato no sentido "desde"."""
    if a["dias"] is not None or not a["data"]:
        return a
    ate = (datetime.date.fromisoformat(a["data"][:10]) - hoje).days
    return {**a, "dias": -ate if a["sentido"] == "desde" else ate}


def _chave_atraso(a: dict, hoje: datetime.date):
    """Atraso negado, para ordenar do pior ao menos grave. Com `data` (a do fato), o atraso e' hoje - data, o
    mesmo nos dois sentidos (docstring do modulo); sem ela, `dias` conta desde o fato ("desde") ou ate' o prazo (negativo = vencido)."""
    if a["data"]:
        return (0, -(hoje - datetime.date.fromisoformat(a["data"][:10])).days)
    if a["dias"] is not None:
        return (0, -a["dias"] if a["sentido"] == "desde" else a["dias"])
    return (1, 0)


def _mes(d: datetime.date) -> str:
    return d.strftime("%Y-%m")


def resumo_mes(conn, hoje: datetime.date | None = None) -> dict:
    """"X de N obras ativas protocoladas no mes" e o valor protocolado no mes e no anterior, pela PRIMEIRA
    data de protocolo de cada medicao (reprotocolo nao conta de novo)."""
    hoje = hoje or tempo.hoje_local()
    mes, ant = _mes(hoje), _mes(hoje.replace(day=1) - datetime.timedelta(days=1))
    ids_ativos = {c["id"] for c in ativos(conn)}
    linhas = conn.execute(
        "SELECT m.id, m.contrato_id, COALESCE(m.valor_protocolado_centavos, 0) AS valor, MIN(mp.data) AS data "
        "FROM medicoes m JOIN medicao_protocolos mp ON mp.medicao_id=m.id AND mp.etapa='nota' AND mp.desfeita_em IS NULL "     # #283: so' o da nota
        "WHERE m.estado NOT IN ('cancelada','desistida') GROUP BY m.id").fetchall()
    no_mes = [r for r in linhas if (r["data"] or "")[:7] == mes]
    protocolaram = {r["contrato_id"] for r in no_mes} & ids_ativos
    # A1 (mapa de 2026-09-28): QUAIS obras ativas protocolaram e quais faltam, para cobrar as que faltam.
    lista = [{"contrato_id": c["id"], **nome_obra.campos(c)} for c in ativos(conn)]
    return {"mes": mes, "obras_ativas": len(ids_ativos),
            "obras_protocoladas": len(protocolaram),
            "valor_mes_centavos": sum(r["valor"] for r in no_mes),
            "valor_mes_anterior_centavos": sum(r["valor"] for r in linhas if (r["data"] or "")[:7] == ant),
            "protocoladas": [o for o in lista if o["contrato_id"] in protocolaram],
            "faltam": [o for o in lista if o["contrato_id"] not in protocolaram]}

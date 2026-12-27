"""Lista de Medicoes, vistas Mes e 12 meses (issue #925; prototipo aprovado pelo dono em 03/12/2026; docs/adr/0024).
So' leitura. A vista Fila e' a de `fila_medicoes.lista`.

MES (`mes`): cada obra ativa na COMPETENCIA, etapa por etapa, no VALOR CHEIO da medicao (o do boletim; o Resumo das
medicoes, que esta tela substitui, era na cota e tinha a "atrasada" pelo prazo do orgao, que saiu do sistema). A
resposta e' o contrato entre o servidor e a tela:

    {"hoje", "em_trabalho", "competencia", "primeira": "AAAA-MM", "rm_lido_em": carimbo UTC | None,
     "limites": {"dias_alerta": 10, "dias_ruim": 20, "dias_anexar_nota": 7},
     "faixas": {"todos": faixa, "por_contratante": {nome: faixa}},
     "grupos": [{"contratante", "obras": n, "pedido_centavos", "aprovado_centavos", <comparaveis>, "linhas": [linha]}],
     "encerramento": [{"contrato_id", "obra", "obra_numero", "contratante"}]}

    faixa = {"etapas": [{"etapa", "linhas": n, "obras": n, "valor_centavos"}], "total_centavos", "obras": n,
             "obras_enviaram": n}
    linha = {"contrato_id", "obra", "obra_numero", "contratante", "encerrando": bool, "inicio": "AAAA-MM" | None,
             "ativa": bool,                                   # o contrato ativo: a janela "Nova medição" lista so' estas
             "medicao_id", "medicao_ids", "numero", "medicao": "12ª medição" | None, "nao_iniciada": bool,
             "ultima_competencia": "AAAA-MM" | None,          # so' na nao iniciada: a da ultima medicao da obra
             "etapa": uma de ETAPAS, "etapas": {coluna: {"situacao", "data"}},   # so' as colunas que a obra tem
             "passo": {"numero", "nome"} | None, "com_quem", "acao", "parada": {"dias_uteis", "desde", "hoje", "tom"} | None,
             "boletim_em", "protocolo": {"desde", "em_aberto_dias", "revisao": n | None} | None,   # revisao: o N do "Rev. N"
             "siga",                                          # nulo sem `ver_siga`
             "valor_centavos", "pedido_centavos", "aprovado_centavos", <comparaveis de fila_medicoes._comparar>}

- AS ETAPAS sao as do glossario, com "A enviar" antes do ciclo: a obra ativa sem medicao na competencia (a nao
  iniciada) e a planilha/carta gerada e ainda nao enviada. A etapa da medicao sai do ESTADO
  (`resumo_medicoes.etapa_da_vez`), e a situacao e a data de cada coluna sao as de `resumo_medicoes._medicao` (feito so'
  com o registro do evento; a data e' a do evento, nunca estimada).
- UMA LINHA POR MEDICAO; a execucao e o reajuste de mesmo numero na mesma etapa, com as mesmas situacoes, viram uma
  ("12ª medição e reajuste"), como no Resumo; esperando o pagamento, so' com o mesmo tempo parado (issue #914); com a
  revisao por enviar de so' uma delas, separadas como na Fila (`medicoes.revisao_de_uma_metade`).
- QUEM AGE, O ATO E O TEMPO PARADO sao os da Fila (`fila_medicoes.com_quem`, `acao_na_lista`, `paradas`, com o
  criterio 10/20 de `tom_na_lista`), pela medicao menos adiantada da linha. A linha do orgao leva o SIGA como na Fila.
  A obra sem o passo "Envio da nota" espera o pagamento na etapa Nota: a vez e' do orgao, sem ato e sem cor.
  No PROTOCOLADO nao ha' prazo do orgao: "em aberto ha' N dias" sao dias CORRIDOS desde o primeiro protocolo
  (`protocolo`), com a revisao da medicao reapresentada.
- VALOR: o da faixa e' o aprovado e, sem boletim, o solicitado, da medicao enviada ao orgao
  (`medicoes.ESTADOS_NO_MEDIDO`); A enviar nao tem valor, so' obras. O total da competencia soma de Em analise a
  Recebido. O subtotal do contratante e' o `_comparar` da Fila sobre as medicoes dele (o solicitado de todas; a
  diferenca so' das que tem os dois valores).
- QUEM ENTRA: as obras com medicao na competencia (ativas ou nao) e a obra ativa, com fluxo de medicao, sem medicao
  nela e ja' em contrato (o inicio da execucao, senao o da vigencia, ate' a competencia), que e' a nao iniciada (com o
  ato "iniciar_medicao"). A obra com o contrato em ENCERRAMENTO sem medicao na competencia nao entra: vai para
  `encerramento` (a nota da tela). A medicao com baixa (`fila_medicoes.com_baixa`) nao entra, mas conta como
  existente: a obra que so' tem ela na competencia nao vira nao iniciada (nem A enviar nos 12 meses).
- `primeira` e' a competencia mais antiga que as setas alcancam: a da primeira medicao, nunca antes de
  `diretoria.ANO_INICIAL` (o que as telas da diretoria mostram).

12 MESES (`doze_meses`): uma linha por obra ativa (a em encerramento com `encerrando`), agrupada pelo contratante, e
uma celula por competencia, as 12 ultimas terminando na competencia em trabalho. A celula e' nula antes do inicio do
contrato, `{"sem_medicao": True}` na competencia sem medicao, `{"baixada": True}` na que so' tem medicao com baixa
(ela nao aparece, mas existe: `fila_medicoes.com_baixa`), ou a etapa da linha menos adiantada daquela
competencia com a SITUACAO: recebida; em andamento (protocolada, a' espera do pagamento, ou parada ha' menos de 10
dias uteis); vence em breve (10 a 19); critica (20 ou mais) — o criterio da Fila, sem atraso. Na competencia em
trabalho, a obra que entraria como nao iniciada no Mes tem a celula A enviar, em andamento.
"""
import collections
import datetime
import unicodedata

from app import nome_obra
from app import contratos, db, diretoria, fila_medicoes, medicoes, planilha_envio, resumo_medicoes, siga, tempo

COLUNAS = ("em_analise", "boletim", "nota", "protocolado", "recebido")
ETAPAS = ("a_enviar", *COLUNAS, "sem_valor")
ROTULO = {"a_enviar": "A enviar", "em_analise": "Em análise", "boletim": "Boletim", "nota": "Nota",
          "protocolado": "Protocolado", "recebido": "Recebido", "sem_valor": "Encerrada sem valor"}
_DA_ETAPA_DO_RESUMO = {"antes": "a_enviar"}
_FORA = ("prevista", "cancelada", "desistida")
_PAGAMENTO = ("nota", "protocolado")


def _etapa(estado: str) -> str | None:
    e = resumo_medicoes.etapa_da_vez(estado)
    return _DA_ETAPA_DO_RESUMO.get(e, e)


def _inicio_dos_contratos(conn) -> dict[int, str | None]:
    return {r["id"]: contratos.mes_do_inicio(r)
            for r in conn.execute("SELECT id, execucao_inicio, vigencia_inicio FROM contratos")}


def por_comecar(conn, competencia: str) -> set[int]:
    """As obras cujo contrato so' comeca depois da competencia: sem medicao nela, nao entram no Mes, nem como nao
    iniciada na Fila e na pagina da obra (`fila_medicoes.a_iniciar`), nem no total de obras da Inicio (`inicio._obras`)."""
    return {cid for cid, inicio in _inicio_dos_contratos(conn).items() if inicio and inicio > competencia}


def _sem_acento(texto: str | None) -> str:
    return unicodedata.normalize("NFKD", texto or "").encode("ascii", "ignore").decode().casefold()


class _Contexto:
    """O que as duas vistas leem uma vez: as obras, os passos, o tempo parado, a baixa e o inicio dos contratos."""

    def __init__(self, conn, hoje: datetime.date, paradas: dict[int, dict] | None = None):
        self.conn, self.hoje = conn, hoje
        self.em_trabalho = diretoria._mes(hoje, -1)
        self.obras = medicoes._obras_com_contratante(conn)
        self.passos_de = medicoes.passos_das_medicoes(conn)
        self.paradas = fila_medicoes.paradas(conn, hoje, self.obras) if paradas is None else paradas
        self.baixadas = fila_medicoes.com_baixa(conn)
        self.baixas_na = fila_medicoes.baixas_na(conn)
        self.inicio = _inicio_dos_contratos(conn)
        self.sem_fluxo = medicoes.sem_fluxo(conn)
        self.pedidos = fila_medicoes.pedidos(conn)      # #957: pedido do orgao em aberto, com a Lotufo
        self.reenvios = planilha_envio.a_reenviar(conn)
        self.voltas = medicoes.voltas_de_passo(conn)

    def medicoes_de(self, competencias) -> tuple[list[dict], set[int]]:
        """As medicoes das competencias, sem as com baixa, e as obras que tem medicao com baixa nelas: a baixada nao
        aparece, mas conta como existente (a obra nao vira nao iniciada por causa dela; `fila_medicoes.com_baixa`)."""
        competencias = list(competencias)
        marcas = ",".join("?" * len(competencias))
        todas = [m for m in (medicoes.com_o_sinal(r) for r in self.conn.execute(
            resumo_medicoes._sql_das_partes() + f"AND m.competencia IN ({marcas})", (*_FORA, *competencias)))
                 if _etapa(m["estado"]) is not None]
        # a baixada e' prevista (fora do SQL acima): conta pela obra e competencia dela
        return ([m for m in todas if m["id"] not in self.baixadas],
                {cid for cid, comp in self.baixas_na if comp in competencias})

    def passo(self, m: dict) -> int:
        return medicoes.passo_da_vez(m, self.passos_de(m), self.voltas)

    def entra_como_nao_iniciada(self, o: dict, competencia: str) -> bool:
        inicio = self.inicio.get(o["id"])
        return (o["estado"] == "ativo" and not o["encerramento_iniciado_em"] and o["id"] not in self.sem_fluxo
                and (inicio is None or inicio <= competencia))

    def situacao(self, linha: dict) -> str:
        """A situacao da celula dos 12 meses (ver o cabecalho)."""
        if linha["etapa"] == "sem_valor":
            return "sem_valor"
        if linha["etapa"] == "recebido":
            return "recebida"
        if linha["etapa"] == "protocolado":
            return "andamento"
        tom = (linha["parada"] or {}).get("tom")
        return "critico" if tom == "ruim" else "breve" if tom == "alerta" else "andamento"


def _nome_da_linha(ms: list[dict]) -> str:
    """"12ª medição", "12ª medição e reajuste", "Reajuste da 12ª medição", "3ª medição de projeto"."""
    return fila_medicoes._nome_na_lista(ms)


def _juntar(ctx: _Contexto, ms: list[dict], partes: dict[int, dict]) -> list[list[dict]]:
    """As medicoes de uma obra na competencia em linhas (ver o cabecalho, "UMA LINHA POR MEDICAO")."""
    grupos: dict[tuple, list[dict]] = {}
    for m in sorted(ms, key=lambda m: (resumo_medicoes._ORDEM_TIPO.index(m["tipo"]), m["numero"], m["id"])):
        grupos.setdefault((m["numero"], m["tipo"] == "projeto", partes[m["id"]]["etapa"]), []).append(m)
    linhas = []
    for juntas in grupos.values():
        par = [m for m in juntas if m["tipo"] in ("execucao", "reajuste")]
        if len(par) == 2:
            a, b = ({x["etapa"]: x["situacao"] for x in partes[m["id"]]["etapas"]} for m in par)
            iguais = all(a[e] == b[e] for e in a.keys() & b.keys())
            if partes[par[0]["id"]]["etapa"] in _PAGAMENTO and ctx.paradas.get(par[0]["id"]) != ctx.paradas.get(par[1]["id"]):
                iguais = False
            if medicoes.revisao_de_uma_metade(par, ctx.passos_de, ctx.voltas):
                iguais = False
            if iguais:
                linhas.append(par)
                linhas.extend([m] for m in juntas if m not in par)
                continue
        linhas.extend([m] for m in juntas)
    return linhas


def _linha(ctx: _Contexto, ms: list[dict], partes: dict[int, dict], posicoes: dict[int, dict] | None) -> dict:
    """Uma linha do Mes; `posicoes` nulo (o perfil sem `ver_siga`) deixa o `siga` da linha do orgao nulo."""
    o = ctx.obras.get(ms[0]["contrato_id"], {})
    etapa = partes[ms[0]["id"]]["etapa"]
    # as colunas: as da obra, com a data mais recente das medicoes da linha (a ultima a chegar na etapa)
    etapas: dict[str, dict] = {}
    for m in ms:
        for x in partes[m["id"]]["etapas"]:
            atual = etapas.get(x["etapa"])
            data = max(filter(None, (x["data"], atual and atual["data"])), default=None)
            etapas[x["etapa"]] = {"situacao": x["situacao"] if atual is None else atual["situacao"], "data": data}
    # quem age, o ato e o tempo parado: os da Fila, pela medicao menos adiantada da linha
    m = min(ms, key=ctx.passo)
    n = ctx.passo(m)
    pedido = any(x["id"] in ctx.pedidos for x in ms)
    nota = fila_medicoes.nota_a_validar(ms, ctx.voltas)
    # #957: o pedido do orgao reabre a medicao ate' o Pagamento (a recebida nao tem passo da vez)
    aberta = (fila_medicoes.PASSO_PLANILHA <= n < fila_medicoes.PASSO_PAGAMENTO
              or (pedido and fila_medicoes.PASSO_PLANILHA <= n <= fila_medicoes.PASSO_PAGAMENTO))
    das_paradas = [ctx.paradas[x["id"]] for x in ms if x["id"] in ctx.paradas]
    parada = max(das_paradas, key=lambda p: p["dias_uteis"] if p["dias_uteis"] is not None else -1, default=None)
    revisao = (parada or {}).get("revisao")        # lida antes da parada do pedido, que nao a leva
    # com pedido aberto, o tempo parado conta do dia do pedido (a mesma leitura da Fila)
    parada = fila_medicoes.parada_do_pedido([x["id"] for x in ms], ctx.pedidos, ctx.hoje) or parada
    dias = parada["dias_uteis"] if parada else None
    # a obra sem o passo "Envio da nota" espera o pagamento ja' na etapa Nota (docs/adr/0006): a vez e' do orgao, sem ato
    espera_pagamento = etapa == "nota" and n == fila_medicoes.PASSO_PAGAMENTO
    com_quem = fila_medicoes.com_quem(n, m["estado"], pedido, nota) if aberta or espera_pagamento else None
    protocolo = None
    if etapa == "protocolado":
        desde = etapas.get("protocolado", {}).get("data") or (parada or {}).get("desde")
        protocolo = {"desde": desde,
                     "em_aberto_dias": (ctx.hoje - datetime.date.fromisoformat(desde)).days if desde else None,
                     "revisao": (revisao or {}).get("reapresentacoes")}
    valores = [x["valor_atestado_centavos"] if x["valor_atestado_centavos"] is not None else x["valor_protocolado_centavos"]
               for x in ms if x["estado"] in medicoes.ESTADOS_NO_MEDIDO]
    valores = [v for v in valores if v is not None]
    return {"contrato_id": ms[0]["contrato_id"], **nome_obra.repassar(o), "contratante": o.get("contratante"),
            "encerrando": bool(o.get("encerramento_iniciado_em")), "inicio": ctx.inicio.get(ms[0]["contrato_id"]),
            "ativa": o.get("estado") == "ativo",
            "medicao_id": ms[0]["id"], "medicao_ids": [x["id"] for x in ms], "numero": ms[0]["numero"],
            "medicao": _nome_da_linha(ms), "nao_iniciada": False, "ultima_competencia": None,
            "etapa": etapa, "etapas": etapas,
            "passo": {"numero": n, "nome": medicoes.PASSOS[n - 1]} if aberta or espera_pagamento else None,
            "com_quem": com_quem, "acao": ("corrigir_reenviar" if m["id"] in ctx.reenvios else
                                           fila_medicoes.acao_na_lista(n, m["estado"], dias, pedido, nota) if aberta else None),
            "parada": fila_medicoes.parada_na_lista(parada)
            if parada and (pedido and aberta or etapa not in ("protocolado", "recebido")) else None,
            "boletim_em": etapas.get("boletim", {}).get("data"), "protocolo": protocolo,
            "siga": fila_medicoes.siga_da_linha(posicoes, [x["id"] for x in ms])
            if com_quem == "orgao" and aberta and posicoes is not None else None,
            "valor_centavos": sum(valores) if valores else None, "_ms": ms, **fila_medicoes._comparar(ms)}


def _nao_iniciada(ctx: _Contexto, o: dict, competencia: str, ultima: str | None, prevista: dict | None) -> dict:
    tem = ctx.passos_de({"contrato_id": o["id"], "tipo": "execucao", "estado": "prevista", "planilha_enviada_em": None})
    etapas = {e: {"situacao": "futuro", "data": None} for e in resumo_medicoes.etapas_do_fluxo(tem)}
    return {"contrato_id": o["id"], **nome_obra.repassar(o), "contratante": o["contratante"], "encerrando": False,
            "inicio": ctx.inicio.get(o["id"]), "ativa": True, "medicao_id": None, "medicao_ids": [], "numero": None, "medicao": None,
            "nao_iniciada": True, "ultima_competencia": ultima, "prevista": prevista, "etapa": "a_enviar", "etapas": etapas,
            "passo": None, "com_quem": "lotufo", "acao": "iniciar_medicao", "parada": None, "boletim_em": None,
            "protocolo": None, "siga": None, "valor_centavos": None, "_ms": [], **fila_medicoes._comparar([])}


def _linhas_da_competencia(ctx: _Contexto, competencia: str, com_datas: bool = True,
                           com_siga: bool = True) -> tuple[list[dict], list[dict], set[int]]:
    """As linhas da competencia (com as nao iniciadas), as obras em encerramento que ficam fora dela e as obras com
    medicao com baixa nela (que nao aparece, mas conta como existente)."""
    ms, com_baixa = ctx.medicoes_de([competencia])
    partes = {}
    for m in ms:
        if com_datas:
            p = resumo_medicoes._medicao(ctx.conn, m, ctx.passos_de)
            p["etapa"] = _DA_ETAPA_DO_RESUMO.get(p["etapa"], p["etapa"])
        else:
            p = {"etapa": "sem_valor" if medicoes.encerrada_por_zero(ctx.conn, m) else _etapa(m["estado"]), "etapas": []}
        partes[m["id"]] = p
    por_obra: dict[int, list[dict]] = {}
    for m in ms:
        por_obra.setdefault(m["contrato_id"], []).append(m)
    # a linha do orgao leva o SIGA (uma leitura so', das medicoes no passo do orgao)
    do_orgao = [m["id"] for m in ms if fila_medicoes.PASSO_PLANILHA <= ctx.passo(m) < fila_medicoes.PASSO_PAGAMENTO
                and fila_medicoes.com_quem(ctx.passo(m), m["estado"], m["id"] in ctx.pedidos) == "orgao"]
    posicoes = siga.posicao_das_medicoes(ctx.conn, do_orgao, ctx.hoje) if do_orgao and com_datas and com_siga else {}
    linhas = [_linha(ctx, juntas, partes, posicoes if com_siga else None)
              for cid in por_obra for juntas in _juntar(ctx, por_obra[cid], partes)]
    ultima = fila_medicoes.ultimas_competencias(ctx.conn, competencia)
    previstas = fila_medicoes.previstas_na(ctx.conn, competencia)
    encerramento = []
    for o in sorted(ctx.obras.values(), key=lambda o: (medicoes._chave_nome(o["obra"]), o["id"])):
        if o["id"] in por_obra or o["id"] in com_baixa:
            continue
        if ctx.entra_como_nao_iniciada(o, competencia):
            linhas.append(_nao_iniciada(ctx, o, competencia, ultima.get(o["id"]), previstas.get(o["id"])))
        elif (o["estado"] == "ativo" and o["encerramento_iniciado_em"] and o["id"] not in ctx.sem_fluxo
              and (ctx.inicio.get(o["id"]) or "") <= competencia):
            encerramento.append({"contrato_id": o["id"], **nome_obra.repassar(o), "contratante": o["contratante"]})
    linhas.sort(key=lambda x: (medicoes._chave_nome(x["obra"]), x["contrato_id"], x["nao_iniciada"],
                               resumo_medicoes._ORDEM_TIPO.index(x["_ms"][0]["tipo"]) if x["_ms"] else 0,
                               x["numero"] or 0, x["medicao_id"] or 0))
    return linhas, encerramento, com_baixa


def _faixa(linhas: list[dict]) -> dict:
    etapas = []
    for e in ETAPAS:
        nela = [x for x in linhas if x["etapa"] == e]
        if e == "sem_valor" and not nela:
            continue
        etapas.append({"etapa": e, "linhas": len(nela), "obras": len({x["contrato_id"] for x in nela}),
                       "valor_centavos": sum(x["valor_centavos"] or 0 for x in nela) if e != "a_enviar" else None})
    return {"etapas": etapas,
            "total_centavos": sum(x["valor_centavos"] or 0 for x in linhas if x["etapa"] != "a_enviar"),
            "obras": len({x["contrato_id"] for x in linhas}),
            "obras_enviaram": len({x["contrato_id"] for x in linhas if x["etapa"] != "a_enviar"})}


def obras_que_enviaram(conn, hoje: datetime.date, paradas: dict[int, dict] | None = None) -> dict:
    """O "X de Y obras ja' enviaram" da competencia em trabalho, pelas mesmas linhas e pela mesma conta da faixa do Mes:
    vai na resposta da Fila (`fila_medicoes.lista`), de onde a Inicio o le. `esperam`: as obras com a medicao registrada
    que nao enviaram e nao tem planilha a enviar, contadas pelo passo da vez, o mesmo que a Fila mostra: o boletim na
    MT-PAR (#753), o espelho na SES e na prefeitura, e o que o `passos_medicao` do cadastro deixar. Sem elas, a conta e a
    lista das planilhas a enviar da Inicio nao fecham com o total. A obra com mais de uma linha conta uma vez, no passo
    menos adiantado; sem passo da vez (`passo` nulo), so' falta o Pagamento. `paradas` e' o de `fila_medicoes.paradas`,
    para quem ja' o leu."""
    ctx = _Contexto(conn, hoje, paradas)
    linhas, _, _ = _linhas_da_competencia(ctx, ctx.em_trabalho, com_datas=False)
    faixa = _faixa(linhas)
    passo = lambda x: x["passo"]["numero"] if x["passo"] else fila_medicoes.PASSO_PAGAMENTO
    enviaram_ou_a_enviar = {x["contrato_id"] for x in linhas if x["etapa"] != "a_enviar" or x["nao_iniciada"]
                            or passo(x) == fila_medicoes.PASSO_PLANILHA}
    da_obra: dict[int, int] = {}
    for x in linhas:
        if x["contrato_id"] not in enviaram_ou_a_enviar:
            da_obra[x["contrato_id"]] = min(passo(x), da_obra.get(x["contrato_id"], passo(x)))
    por_passo = collections.Counter(da_obra.values())
    return {"obras": faixa["obras"], "obras_enviaram": faixa["obras_enviaram"],
            "esperam": [{"passo": p, "obras": por_passo[p]} for p in sorted(por_passo)]}


def _primeira(conn) -> str:
    menor = conn.execute("SELECT MIN(competencia) FROM medicoes WHERE estado NOT IN ('prevista','cancelada','desistida') "
                         "AND competencia IS NOT NULL").fetchone()[0]
    piso = f"{diretoria.ANO_INICIAL}-01"
    return max(menor or piso, piso)


def mes(conn, hoje: datetime.date | None = None, competencia: str | None = None, com_siga: bool = True) -> dict:
    """A vista Mes da competencia (AAAA-MM; sem ela, a em trabalho: o mes anterior ao de hoje). A competencia depois da
    em trabalho e' recusada (ValueError). Tudo de um retrato so' do banco (`db.leitura`). Sem `com_siga` (o perfil
    sem `ver_siga`), a linha do orgao sai com `siga` nulo."""
    hoje = hoje or tempo.hoje_local()
    with db.leitura(conn):
        ctx = _Contexto(conn, hoje)
        competencia = competencia or ctx.em_trabalho
        if competencia > ctx.em_trabalho:
            raise ValueError("A competência ainda não começou a ser medida")
        linhas, encerramento, _ = _linhas_da_competencia(ctx, competencia, com_siga=com_siga)
        rm = conn.execute("SELECT MAX(terminado_em) FROM rm_sincronizacoes WHERE estado='success'").fetchone()[0]
        primeira = _primeira(conn)
    por: dict[str, list[dict]] = {}
    for x in linhas:
        por.setdefault(x["contratante"] or "sem contratante", []).append(x)
    grupos = []
    for nome, ls in sorted(por.items(), key=lambda g: (-len({x["contrato_id"] for x in g[1]}), medicoes._chave_nome(g[0]))):
        soma = fila_medicoes._comparar([m for x in ls for m in x["_ms"]])
        del soma["acima_do_pedido_centavos"]
        grupos.append({"contratante": nome, "obras": len({x["contrato_id"] for x in ls}), **soma,
                       "linhas": [{k: v for k, v in x.items() if k != "_ms"} for x in ls]})
    return {"hoje": hoje.isoformat(), "em_trabalho": ctx.em_trabalho, "competencia": competencia,
            "primeira": min(primeira, competencia), "rm_lido_em": rm,
            "limites": {"dias_alerta": fila_medicoes.DIAS_ALERTA_NA_LISTA, "dias_ruim": fila_medicoes.DIAS_RUIM_NA_LISTA,
                        "dias_anexar_nota": fila_medicoes.DIAS_ANEXAR_NOTA},
            "faixas": {"todos": _faixa(linhas), "por_contratante": {k: _faixa(v) for k, v in por.items()}},
            "grupos": grupos, "encerramento": encerramento}


def doze_meses(conn, hoje: datetime.date | None = None) -> dict:
    """A vista 12 meses (ver o cabecalho). Tudo de um retrato so' do banco."""
    hoje = hoje or tempo.hoje_local()
    with db.leitura(conn):
        ctx = _Contexto(conn, hoje)
        competencias = [diretoria._mes(hoje, -n) for n in range(12, 0, -1)]
        celulas: dict[tuple[int, str], dict] = {}
        for comp in competencias:
            linhas, _, com_baixa = _linhas_da_competencia(ctx, comp, com_datas=False)
            for x in linhas:
                if x["nao_iniciada"] and comp != ctx.em_trabalho:
                    continue
                celula = {"etapa": x["etapa"], "situacao": ctx.situacao(x), "medicao_id": x["medicao_id"],
                          "numero": x["numero"], "medicao": x["medicao"], "nao_iniciada": x["nao_iniciada"],
                          "passo": x["passo"]["nome"] if x["passo"] else None,
                          "desde": (x["parada"] or {}).get("desde") or (x["protocolo"] or {}).get("desde"),
                          "dias_uteis": (x["parada"] or {}).get("dias_uteis")}
                chave = (x["contrato_id"], comp)
                atual = celulas.get(chave)
                # com mais de uma linha na competencia, a menos adiantada
                if atual is None or ETAPAS.index(celula["etapa"]) < ETAPAS.index(atual["etapa"]):
                    celulas[chave] = celula
            for cid in com_baixa:                  # a obra que so' tem a baixada: existe, mas nao aparece
                celulas.setdefault((cid, comp), {"baixada": True})
        grupos: dict[str, list[dict]] = {}
        for o in ctx.obras.values():
            if o["estado"] != "ativo" or o["id"] in ctx.sem_fluxo:
                continue
            inicio = ctx.inicio.get(o["id"])
            linha = [None if inicio and comp < inicio else celulas.get((o["id"], comp), {"sem_medicao": True})
                     for comp in competencias]
            grupos.setdefault(o["contratante"] or "sem contratante", []).append({
                "contrato_id": o["id"], **nome_obra.repassar(o), "encerrando": bool(o["encerramento_iniciado_em"]),
                "inicio": inicio, "celulas": linha})
    return {"hoje": hoje.isoformat(), "em_trabalho": ctx.em_trabalho, "competencias": competencias,
            "limites": {"dias_alerta": fila_medicoes.DIAS_ALERTA_NA_LISTA, "dias_ruim": fila_medicoes.DIAS_RUIM_NA_LISTA},
            "grupos": [{"contratante": k, "obras": sorted(v, key=lambda o: (medicoes._chave_nome(o["obra"]), o["contrato_id"]))}
                       for k, v in sorted(grupos.items(), key=lambda g: (-len(g[1]), medicoes._chave_nome(g[0])))]}


# --- CSV da vista Mes, no valor cheio, com o recorte da tabela ----------------------------------------------------
CABECALHO_CSV = ["contratante", "obra", "medicao", "competencia", "etapa", *(f"data_{e}" for e in COLUNAS),
                 "solicitado", "aprovado"]


def _data_br(iso: str | None) -> str:
    return f"{iso[8:10]}/{iso[5:7]}/{iso[:4]}" if iso else ""


def recorte(r: dict, contratante: str | None = None, etapa: str | None = None, busca: str | None = None) -> list[dict]:
    """As linhas da vista Mes com o recorte da tabela: o contratante, a etapa e a busca pelo nome ou nº da obra."""
    b = _sem_acento(busca)
    return [x for g in r["grupos"] for x in g["linhas"]
            if (not contratante or x["contratante"] == contratante) and (not etapa or x["etapa"] == etapa)
            and (not b or b in _sem_acento(x["obra"]) or b in _sem_acento(x["obra_numero"]))]


def linhas_csv(linhas: list[dict], competencia: str, brl) -> list[list[str]]:
    """Uma linha por linha da tabela; `brl` formata os centavos (o de `app.dinheiro`)."""
    def comp(c: str) -> str:
        return f"{c[5:7]}/{c[:4]}"

    def valor(v: int | None) -> str:
        return brl(v) if v is not None else ""
    return [[x["contratante"] or "", x["obra"] or "", x["medicao"] or "não iniciada", comp(competencia),
             ROTULO[x["etapa"]], *(_data_br((x["etapas"].get(e) or {}).get("data")) for e in COLUNAS),
             valor(x["pedido_centavos"]), valor(x["aprovado_centavos"])] for x in linhas]

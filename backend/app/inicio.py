"""Pagina Inicio. So' leitura; tudo de uma vez.

Decisoes do dono de 30/11/2026 (o redesenho na identidade TailAdmin): seis blocos, nesta ordem, e nada que dependa da
baixa no RM (recebido, a receber) na primeira tela. Nada e' calculado de novo aqui: cada numero vem do modulo que ja'
o calcula para a tela de origem.

TUDO NO ALTO E' DA COMPETENCIA EM TRABALHO (o mes anterior a hoje; `GLOSSARY.md`), na cota. O medido de um mes so' e'
lancado no seguinte (decisao de 06/11/2026), entao os dois numeros, as barras, o arco e o ultimo ponto das linhas sao da
mesma competencia, com as mesmas medicoes, e fecham entre si:
- medido: a conta do Fechamento (`fechamento.medido_das_competencias`, a mesma do Resumo das medicoes), com a
  referencia na competencia anterior (`_referencia_do_medido`). Enquanto falta a medicao de uma obra que devia medir
  (`_falta_medir`, a regra da lista de Obras), sai `parcial` e sem a referencia: a soma pela metade contra o mes anterior inteiro acusava uma queda
  que nao houve (decisao 08 do dono, de 18/12/2026);
- protocolado: o PROTOCOLADO ACUMULADO da competencia ate' hoje (`resumo_medicoes._protocolado_ate`, o numero do
  Resumo das medicoes), com a referencia na mesma altura do mes anterior (`resumo_medicoes._mesma_altura`). Ate'
  30/11/2026 era o valor das notas protocoladas no mes corrente, pelo valor de face da nota: fora da cota (a fatura do
  consorcio entrava cheia), zero sem nota ligada e sem a obra sem o passo "Envio da nota";
- medido por contratante: `fechamento.medido_por_contratante`, as mesmas medicoes do medido, somando o total; com mais
  de `BARRAS_NA_TELA` contratantes, os maiores e "Outros" com o resto. A participacao e' `dinheiro.ratear_proporcional`;
- obras protocoladas: das obras ativas que medem (`avisos.ativos`, fora as sem fluxo de medicao), as que tem a medicao
  de execucao ou de projeto da competencia ja' protocolada (`resumo_medicoes.ja_protocolada`, a selecao do protocolado);
- etapas do rodape do arco: em analise e boletim pela contagem do Resumo (`resumo_medicoes._por_etapa`) e o
  protocolado acima;
- medido e protocolado em 12 meses: as 12 ultimas competencias fechadas, cada uma com as duas contas acima. O
  protocolado e' o da competencia (o medido das medicoes dela ja' protocoladas), nunca maior que o medido dela.

Proximos vencimentos: tudo o que tem data, do vencido ate' `VENCIMENTOS_ATE_DIAS` a' frente (docs/adr/0008). O fim da
execucao e o da vigencia, cada certidao e a garantia saem da propria data (`prazos.vencimentos`, `documentos.vencimentos`,
`garantias.vencimentos`), e nao do aviso, que so' nasce perto do fim e some da lista quando o prazo vence ou a prorrogacao
e' pedida. A data-base, o endosso e a cobertura da garantia saem da fila de avisos (`avisos.listar`, de todo publico), so'
os tipos de `PROVIDENCIA` com prazo e data. A mesma lista para todo perfil (decisao de 30/11/2026). O tom de cada linha
sai daqui (`VENCIMENTO_CRITICO_DIAS`, `VENCIMENTO_BREVE_DIAS`); a tela nao refaz o limite e filtra pelo `grupo` sem contar
(`grupos`).

Os vencimentos e os avisos do perfil saem da MESMA leitura da fila (`avisos_e_vencimentos`, issue #947): a fila e' a
parte cara da pagina, e a Inicio a lia duas vezes por abertura, uma em cada rota. O painel (`painel`) ficou so' com os
numeros, que nao dependem dela e pintam primeiro.

`_a_receber`, `CICLO` e `_ultimas_12_competencias` ficam aqui porque outras paginas os leem (lista de Obras, matriz
do Resumo das medicoes); a Inicio nao os mostra mais.
"""
import datetime

from app import avisos, db, dinheiro, diretoria, documentos, fechamento, garantias, medicoes, prazos, tempo

MAIS_DE_DIAS = 60       # a faixa "ha' mais de 60 dias" do a receber (as outras faixas sairam com a tela A receber, #748)

BARRAS_NA_TELA = 6                  # o medido por contratante: com mais, os cinco maiores e "Outros"
OUTROS = "Outros"
VENCIMENTO_CRITICO_DIAS = 15        # o prazo vencido ou ate' 15 dias e' critico (decisao do dono, prototipo de 30/11/2026)
VENCIMENTO_BREVE_DIAS = 45          # ate' 45 dias vence em breve; acima, neutro
VENCIMENTOS_ATE_DIAS = 90           # docs/adr/0008: do vencido ate' noventa dias a' frente, o fim da ultima aba da tela
VENCIMENTOS_NA_TELA = 6             # as linhas que a tela mostra antes de "Ver todos"

# os tipos que entram nos proximos vencimentos: o grupo do filtro, a providencia e o detalhe
PROVIDENCIA = {
    "reajuste_pleito": ("reajuste", "Pedir reajuste", None),                # o detalhe e' a data-base (`vencimentos`)
    "execucao_vencendo": ("prazo", "Pedir prorrogação", "Fim da execução"),
    "vigencia_vencendo": ("prazo", "Pedir prorrogação", "Fim da vigência"),
    "endosso_garantia": ("garantia", "Entregar endosso", "Endosso do seguro-garantia"),
    "garantia_vencendo": ("garantia", "Renovar garantia", "Garantia contratual"),
    "garantia_aquem_execucao": ("garantia", "Endossar garantia", "Cobertura até o fim da execução"),
    "documentos_empresa": ("certidao", "Renovar certidão", None),           # uma linha por certidao, com o nome dela
}
PELA_DATA = {"execucao_vencendo", "vigencia_vencendo", "garantia_vencendo", "documentos_empresa"}   # nao vem da fila de avisos
GRUPOS = (("reajuste", "Reajuste"), ("prazo", "Prazo"), ("certidao", "Certidão"), ("garantia", "Garantia"))


def _referencia_do_medido(medido: dict[str, int], mes: str) -> dict | None:
    """O medido de outra competencia, para a variacao do numero do alto (issue #805), com a MESMA conta dele. Nulo
    quando a competencia e' anterior a `diretoria.ANO_INICIAL` (o que as telas da diretoria nao contam) ou nao tem
    valor: sem lastro, nao se compara."""
    if mes[:4] < diretoria.ANO_INICIAL or medido[mes] <= 0:
        return None
    return {"competencia": mes, "valor_centavos": medido[mes]}


def _falta_medir(conn, hoje: datetime.date) -> bool:
    """Ha' obra que devia medir na competencia em trabalho e ainda nao mediu: a regra da lista de Obras, inteira
    (`fechamento.MedicaoDoMes`)."""
    regra = fechamento.MedicaoDoMes(conn, fechamento.medido_do_mes_fechado(conn, hoje))
    return any(regra.esperada(c) for c in conn.execute("SELECT * FROM contratos").fetchall() if not regra.medida(c["id"]))


# Issue #642: as etapas do ciclo, cada uma com os estados dela e a coluna da data do evento. A Inicio nao mostra mais
# a faixa do ciclo (30/11/2026); a matriz do Resumo das medicoes (`resumo_medicoes.matriz`) le as etapas daqui.
CICLO = (("em_analise", ("planilha_enviada",), "planilha_enviada_em"),
         ("boletim", ("boletim_recebido", "espelho_gerado", "espelho_enviado"), "atestado_em"),
         ("nota", ("nota_emitida",), "nota_emitida_em"),
         ("protocolado", diretoria.PROTOCOLADAS, "protocolo_em"))


def _ultimas_12_competencias(hoje: datetime.date) -> list[str]:
    """As 12 ultimas competencias FECHADAS, terminando no mes anterior a hoje (a competencia em trabalho): as das linhas
    da Inicio e as da matriz do Resumo das medicoes (#659, `resumo_medicoes.matriz`). A competencia de hoje fica fora:
    a medicao dela so' e' lancada no mes seguinte (decisao do dono de 06/11/2026)."""
    return [diretoria._mes(hoje, -n) for n in range(12, 0, -1)]


def _no_total_do_a_receber(todas: list[dict]) -> list[dict]:
    """Das linhas de `diretoria.a_receber_na_cota`, as que entram no total do a receber: fora a pendencia a' parte
    (docs/adr/0006). A UNICA escolha do total (`_a_receber`)."""
    return [x for x in todas if not x["a_parte"]]


def _a_receber(conn, hoje: datetime.date, todas: list[dict] | None = None) -> dict:
    """O a receber, na cota, com a faixa de mais de 60 dias: a lista unica de `diretoria.a_receber_na_cota` (as
    medicoes que esperam o pagamento, as cobrancas do RM em aberto e, em consorcio com a nota da propria empresa
    ligada, o em aberto dela, #756), a mesma da lista de Obras. A idade conta do protocolo; na medicao sem protocolo
    da obra sem o passo "Envio da nota" (#743) e na nota do RM, da emissao. Sem o total liberado (antes da
    conciliacao), nulo. A Inicio nao o mostra desde 30/11/2026; a lista de Obras le daqui (`diretoria`).
    Decisao do dono de 17/11/2026 (docs/adr/0006, "A receber antigo, a' parte"): o total e a faixa de mais de 60 dias
    somam so' a competencia de `diretoria.ANO_INICIAL` em diante que o RM ainda informa. O resto sai em `a_parte`,
    fora dos dois: `anterior_centavos` (competencia anterior ao ano inicial) e `sem_atualizacao_centavos` (nota que
    saiu da janela de 24 meses da sincronizacao com o RM e ficou em aberto: a dashboard nao sabe se foi paga), com o
    dia mais antigo em que o RM informou uma delas (`sem_atualizacao_desde`). A linha que e' as duas coisas conta em
    "sem atualizacao". As tres somas fecham com a lista inteira (`diretoria.a_receber_na_cota`).
    `todas`: essa lista ja' lida."""
    liberado = diretoria._liberado(conn)
    if not liberado:
        return {"liberado": False, "valor_centavos": None, "mais_60_centavos": None, "a_parte": None}
    todas = diretoria.a_receber_na_cota(conn) if todas is None else todas
    no_total = _no_total_do_a_receber(todas)
    sem = [x for x in todas if x["sem_atualizacao_desde"]]
    anteriores = [x for x in todas if x["a_parte"] and not x["sem_atualizacao_desde"]]
    soma = lambda xs: sum(diretoria._a_receber_cota(x) for x in xs)
    datas = [(x, diretoria._d(x["protocolo_em"])) for x in no_total]
    return {"liberado": True, "valor_centavos": soma(no_total),
            "mais_60_centavos": sum(diretoria._a_receber_cota(x) for x, d in datas if d and (hoje - d).days > MAIS_DE_DIAS),
            "a_parte": {"ano_inicial": diretoria.ANO_INICIAL,
                        "valor_centavos": soma(anteriores) + soma(sem), "anterior_centavos": soma(anteriores),
                        "sem_atualizacao_centavos": soma(sem),
                        "sem_atualizacao_desde": min((x["sem_atualizacao_desde"] for x in sem), default=None)}}


def _por_contratante(conn, competencia: str) -> list[dict]:
    """As barras "Medido por contratante": as linhas de `fechamento.medido_por_contratante` (que somam o medido da
    competencia), cortadas em `BARRAS_NA_TELA` para caber no celular: com mais, as cinco maiores e "Outros" com a soma
    das demais (sem chave: nao e' link). A participacao de cada barra, em milesimos, e' `dinheiro.ratear_proporcional`
    (somam 1000); nula em todas sem total positivo ou com parte negativa, como no Fechamento. A parte negativa conta
    antes do corte: dentro de "Outros" ela continua sendo parte negativa do total."""
    linhas = fechamento.medido_por_contratante(conn, competencia)
    com_participacao = all(x["valor_centavos"] >= 0 for x in linhas)
    if len(linhas) > BARRAS_NA_TELA:
        resto = linhas[BARRAS_NA_TELA - 1:]
        linhas = linhas[:BARRAS_NA_TELA - 1] + [{"contratante": OUTROS, "chave": None,
                                                  "valor_centavos": sum(x["valor_centavos"] for x in resto)}]
    pesos = [x["valor_centavos"] for x in linhas]
    partes = (dinheiro.ratear_proporcional(1000, pesos) if pesos and com_participacao and sum(pesos) > 0
              else [None] * len(linhas))
    return [{**x, "participacao_por_mil": parte} for x, parte in zip(linhas, partes)]


def _obras(conn, partes: list[dict], hoje: datetime.date, competencia: str | None = None) -> dict:
    """O arco: das obras ativas que podem protocolar (`avisos.ativos` cujo fluxo da medicao tem o passo "Envio da
    nota", a etapa protocolado do Resumo, `resumo_medicoes.etapas_do_fluxo`; fora tambem a sem passos de medicao),
    quantas ja' tem a medicao de execucao ou de projeto da competencia protocolada (`resumo_medicoes.ja_protocolada`, a
    mesma selecao do protocolado acumulado). A obra sem o passo nunca protocola por essa selecao e ficaria sempre no
    total sem poder entrar nas protocoladas (docs/backlog.md, 30/11/2026). O reajuste sozinho nao conta: nao e' a
    medicao da obra. O percentual, em milesimos, meio para cima; nulo sem obra que possa protocolar. A obra cuja
    medicao prevista da `competencia` recebeu baixa (migracao 105, `medicoes.baixadas_na_competencia`) nao mediu nela e
    sai do total, e a que so' comeca depois da competencia, sem medicao nela, tambem (`medicoes_mes.por_comecar`, a regra
    do Mes e da Fila)."""
    from app import medicoes_mes, resumo_medicoes      # import tardio: os dois importam este modulo (`CICLO`)
    # a obra sem passos no cadastro (`sem_fluxo`) cai nos passos da familia em `passos_da_obra`: sai pelo cadastro
    ativas = {c["id"] for c in avisos.ativos(conn)
              if "protocolado" in resumo_medicoes.etapas_do_fluxo(medicoes.passos_da_obra(conn, c["id"]))}         - medicoes.sem_fluxo(conn)
    if competencia:
        ativas -= medicoes.baixadas_na_competencia(conn, competencia)
        ativas -= medicoes_mes.por_comecar(conn, competencia) - {p["contrato_id"] for p in partes}
    protocoladas = {p["contrato_id"] for p in partes
                    if p["tipo"] in ("execucao", "projeto") and resumo_medicoes.ja_protocolada(p, hoje, hoje)} & ativas
    n, total = len(protocoladas), len(ativas)
    return {"protocoladas": n, "ativas": total, "percentual_por_mil": (2000 * n + total) // (2 * total) if total else None}


def _situacao_do_prazo(dias: int) -> str:
    return "critico" if dias <= VENCIMENTO_CRITICO_DIAS else "breve" if dias <= VENCIMENTO_BREVE_DIAS else "neutro"


def _providencia_do_prazo(pedido: dict | None) -> str:
    """O que falta no prazo da obra: a prorrogacao pedida continua com a data a' vista, e a linha diz em que pe' esta'
    (decisao 09 do dono, de 18/12/2026)."""
    if pedido is None:
        return PROVIDENCIA["execucao_vencendo"][1]
    br = lambda d: datetime.date.fromisoformat(d[:10]).strftime("%d/%m/%Y")
    if pedido["resposta"] and pedido["resposta"]["resultado"] == "deferido":
        return f"Prorrogação deferida em {br(pedido['resposta']['data'])}, falta o termo aditivo"
    return f"Prorrogação pedida em {br(pedido['enviado_em'])}, sem resposta"


def _pelas_datas(conn, hoje: datetime.date) -> list[dict]:
    """O prazo da obra, a certidao e a garantia que vencem, na forma das linhas de `vencimentos`."""
    itens = [{"tipo": p["tipo"], "contrato_id": p["contrato_id"], "obra": p["obra"], "data": p["data"],
              "destino": p["destino"], "providencia": _providencia_do_prazo(p["pedido"]),
              "pedido_em_curso": p["pedido"] is not None} for p in prazos.vencimentos(conn, hoje, VENCIMENTOS_ATE_DIAS)]
    itens += [{"tipo": "garantia_vencendo", "contrato_id": g["contrato_id"], "obra": avisos.obra(conn, g["contrato_id"]),
               "data": g["data"], "destino": {"tela": "documentos"}, "entidade_id": g["entidade_id"]}
              for g in garantias.vencimentos(conn, hoje, VENCIMENTOS_ATE_DIAS)]
    # a certidao e' da empresa, nao da obra: a linha leva a empresa e fica sem obra e sem contratante
    return itens + [{"tipo": "documentos_empresa", "contrato_id": c["contrato_id"], "empresa": c["entidade"],
                     "entidade_id": c["entidade_id"], "detalhe": c["rotulo"], "data": c["data"],
                     "destino": {"tela": "documentos"}} for c in documentos.vencimentos(conn, hoje, VENCIMENTOS_ATE_DIAS)]


def _da_fila(fila: list[dict]) -> list[dict]:
    """Os avisos com prazo e data dos tipos de `PROVIDENCIA` que nao tem data propria aqui (`PELA_DATA`)."""
    itens = []
    for a in fila:
        if a["tipo"] not in PROVIDENCIA or a["tipo"] in PELA_DATA or a["sentido"] != "prazo" or not a["data"]:
            continue
        mes = a.get("data_base_mes")
        itens.append({"tipo": a["tipo"], "contrato_id": a["contrato_id"], "obra": a["obra"], "data": a["data"][:10],
                      "destino": a["destino"], "entidade_id": a.get("entidade_id"), "data_base_mes": mes,
                      **({"detalhe": f"Data-base {mes[5:7]}/{mes[:4]}"} if a["tipo"] == "reajuste_pleito" and mes else {})})
    return itens


def vencimentos(conn, hoje: datetime.date, fila: list[dict] | None = None) -> dict:
    """Proximos vencimentos, do vencido (dias negativos) ate' `VENCIMENTOS_ATE_DIAS`: as datas do prazo, da certidao e da
    garantia (`_pelas_datas`) e os avisos com data dos outros tipos (`_da_fila`). Da data mais proxima (ou mais vencida)
    para a mais longe; empate pela obra. Vao todas, sem teto: a tela as separa em abas (Proximos 30 dias, Vencidos, 31 a
    90 dias) e conta as linhas de cada uma; com um teto, os vencidos acumulados tiravam da resposta o que ainda vai
    vencer. Toda linha cabe numa aba: a contagem do assunto e' a soma delas.
    `fila`: a fila de todo publico ja' lida (`avisos_e_vencimentos`); sem ela, le a sua, sem o SIGA. Com ou sem o
    SIGA na fila o resultado e' o mesmo: nenhum tipo de `PROVIDENCIA` nasce do SIGA."""
    obras = medicoes._obras_com_contratante(conn)
    fila = avisos.listar(conn, hoje, publico="todos", com_siga=False) if fila is None else fila
    linhas = []
    for x in _pelas_datas(conn, hoje) + _da_fila(fila):
        dias = (datetime.date.fromisoformat(x["data"]) - hoje).days
        if dias > VENCIMENTOS_ATE_DIAS:
            continue
        grupo, providencia, detalhe = PROVIDENCIA[x["tipo"]]
        obra = obras.get(x["contrato_id"]) if x.get("obra") else None
        linhas.append({"grupo": grupo, "providencia": providencia, "detalhe": detalhe, "obra": None,
                       "contratante": obra["contratante"] if obra else None, "entidade_id": None, "empresa": None,
                       "data_base_mes": None, "pedido_em_curso": False, **x, "dias": dias, "situacao": _situacao_do_prazo(dias)})
    linhas.sort(key=lambda x: (x["data"], x["obra"] or x["empresa"] or "", x["tipo"]))
    return {"itens": linhas, "total": len(linhas), "na_tela": VENCIMENTOS_NA_TELA,
            "grupos": [{"id": g, "rotulo": rotulo, "quantidade": sum(1 for x in linhas if x["grupo"] == g)}
                       for g, rotulo in GRUPOS],
            "limites": {"critico_ate_dias": VENCIMENTO_CRITICO_DIAS, "breve_ate_dias": VENCIMENTO_BREVE_DIAS}}


def _protocolado_sem_envio(conn, partes: list[dict], hoje: datetime.date) -> int:
    """O que o Fechamento soma no protocolado da competencia e o cartao da Inicio nao: as notas das medicoes da obra sem o
    passo "Envio da nota" (docs/adr/0006), que a selecao do protocolado acumulado (`resumo_medicoes.ja_protocolada`) deixa
    de fora. O cartao abre o Fechamento e diz a diferenca. Contar essas medicoes no proprio numero muda tambem o Resumo
    das medicoes e espera decisao do dono (docs/backlog.md, 30/11/2026)."""
    from app import resumo_medicoes      # import tardio: `resumo_medicoes` importa este modulo (`CICLO`)
    return fechamento.protocolado_das_medicoes(conn, {
        p["id"] for p in partes if p["etapa"] in ("nota", "recebido") and all(e["etapa"] != "protocolado" for e in p["etapas"])
        and not resumo_medicoes.ja_protocolada(p, hoje, hoje)})


def _numeros(conn, hoje: datetime.date) -> dict:
    """Os cinco blocos de dinheiro, de um retrato so' do banco (ver o texto do modulo)."""
    from app import resumo_medicoes      # import tardio: `resumo_medicoes` importa este modulo (`CICLO`)
    competencias = _ultimas_12_competencias(hoje)
    competencia, anterior = competencias[-1], competencias[-2]
    medido = fechamento.medido_das_competencias(conn, competencias)
    parcial = _falta_medir(conn, hoje)
    partes = resumo_medicoes.partes_das_competencias(conn, competencias)
    # ate' hoje o estado basta: o acumulado de hoje nunca e' nulo (`resumo_medicoes.ja_protocolada`)
    protocolado = {c: resumo_medicoes._protocolado_ate(partes[c], hoje, hoje) for c in competencias}
    altura = resumo_medicoes._mesma_altura(partes[anterior], anterior, resumo_medicoes._um_mes_antes(hoje), hoje)
    referencia = altura and altura["protocolado_acumulado_centavos"]
    etapas = {e["etapa"]: e["valor_centavos"] for e in resumo_medicoes._por_etapa(partes[competencia])}
    return {
        "competencia": competencia,
        "medido": {"valor_centavos": medido[competencia], "parcial": parcial,
                   "anterior": None if parcial else _referencia_do_medido(medido, anterior)},
        "protocolado": {"valor_centavos": protocolado[competencia],
                        "anterior": {"competencia": anterior, "ate": altura["ate"], "valor_centavos": referencia}
                        if referencia else None,
                        "sem_envio_centavos": _protocolado_sem_envio(conn, partes[competencia], hoje)},
        "por_contratante": _por_contratante(conn, competencia),
        "obras": _obras(conn, partes[competencia], hoje, competencia),
        "etapas": {"em_analise_centavos": etapas["em_analise"], "boletim_centavos": etapas["boletim"],
                   "protocolado_centavos": protocolado[competencia]},
        "meses": [{"competencia": c, "medido_centavos": medido[c], "protocolado_centavos": protocolado[c]}
                  for c in competencias],
    }


def painel(conn, hoje: datetime.date | None = None) -> dict:
    """O painel e' o mesmo para todo perfil. Os numeros saem de um retrato so' do banco (`db.leitura`, como o
    Fechamento e o Resumo das medicoes). Os vencimentos nao vem aqui desde a issue #947: saem com os avisos
    (`avisos_e_vencimentos`), da mesma leitura da fila."""
    hoje = hoje or tempo.hoje_local()
    with db.memo_de_leitura(conn):       # um retrato so'; as medicoes do Fechamento lidas uma vez (#1008)
        numeros = _numeros(conn, hoje)
    return {"hoje": hoje.isoformat(), **numeros}


def avisos_e_vencimentos(conn, publico: str, com_siga: bool, hoje: datetime.date | None = None) -> dict:
    """Os avisos do perfil e os proximos vencimentos da Inicio, de UMA leitura da fila (issue #947; antes eram duas
    por abertura da pagina, cerca de 450 ms cada na producao). A fila e' lida de todo publico, com o SIGA so' para quem
    o ve; os avisos sao o recorte do perfil (`avisos.do_publico`, o mesmo de `avisos.listar`) e os vencimentos, os de
    todo publico, iguais para todo perfil (decisao do dono de 30/11/2026). Fora de um retrato do banco, como a tela
    Avisos le a fila."""
    hoje = hoje or tempo.hoje_local()
    fila = avisos.listar(conn, hoje, publico="todos", com_siga=com_siga)
    return {"avisos": avisos.do_publico(fila, publico), "vencimentos": vencimentos(conn, hoje, fila)}

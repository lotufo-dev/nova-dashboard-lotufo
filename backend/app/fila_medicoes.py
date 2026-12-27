"""Tela Medicoes como fila de trabalho (issue #805, etapa 3a da reestrutura; decisao do dono de 18/11/2026). So' leitura.

A tela e' de quem OPERA e responde "o que eu preciso fazer agora?". Tres vistas saem daqui, de uma resposta so':
- `grupos`: a FILA DE TRABALHO da competencia, um grupo por quem tem de agir (`COM_QUEM`), cada um da medicao mais
  parada para a menos; `concluidas` (as recebidas da competencia) e `sem_medicao` (as obras ativas sem medicao nela);
- `quadro`: o quadro do mes (obra x passo, issue #643), agrupado por contratante, sem as obras sem medicao;
- `anteriores`: as medicoes de competencias anteriores que ainda pedem acao de quem opera; as que so' esperam o
  pagamento e as anteriores a `diretoria.ANO_INICIAL` viram contagem (o em aberto mora na pagina Em aberto, #816).

Nada daqui e' regra nova de estado nem de passo. As medicoes abertas, a linha unica de medicao + reajuste e o marco de
cada situacao sao os de `medicoes.linhas_em_andamento`; o quadro, as obras e o "Iniciar", os de `medicoes.resumo`; os
passos de cada medicao, os de `medicoes.passos_das_medicoes`. Este modulo so' acrescenta o que a tela nova mostra:

COM QUEM ESTA' (`com_quem`): sai do passo da vez. Planilha e carta (1), Espelhos (3) e Envio da nota (5) sao da
Lotufo; Notas (4), a emissao, e' do faturamento; Análise do órgão (2) e Pagamento (6) sao do orgao. Uma excecao, que
vem do estado: no passo 2 sem a planilha/carta enviada (a MT-PAR, issue #753, em que a empresa preenche o boletim e
colhe a assinatura do fiscal) nada foi ao orgao ainda, e a medicao esta' com a Lotufo. Outra, que vem da resposta
do orgao (#957, P13): a medicao com pedido em aberto (a resposta classificada "pediu documento" ou "pediu revisao",
sem envio do sistema naquela medicao depois dela; `respostas_orgao.pedidos_abertos`) esta' com a Lotufo em qualquer
passo, com o ato "atender_pedido"; no Pagamento ela volta a' lista enquanto o pedido estiver aberto. A revisao da
planilha/carta registrada e nao enviada devolve a medicao ao passo 1 (`medicoes.passo_da_vez`), e com ele a' Lotufo,
com o ato "enviar_revisao"; a parada conta do dia em que a revisao foi registrada. A nota que ja' chegou e espera o
"Validar" (`notas.a_validar`, #996) poe a medicao com a Lotufo no passo Notas, com o ato "validar_nota", contando do dia
em que o PDF chegou.

PARADA HA' (`_parada`): conta do dia do EVENTO que abriu a situacao da medicao (o `marco` de `linhas_em_andamento`:
a planilha gerada, o envio da planilha/carta, o boletim, o espelho vigente, o e-mail ao faturamento, a emissao da
nota, o PRIMEIRO protocolo), nunca da competencia nem do lancamento. Em DIAS UTEIS, pela conta que o sistema ja' tem
(`feriados.dias_uteis_entre`: o dia do evento conta, hoje nao). A situacao e' a da familia "tempo parado"
(docs/identidade-visual.md), com os limites do SIGA (`siga.DIAS_ATENCAO` e `siga.DIAS_ACAO`): o evento de hoje e'
feito; ate' 4 dias uteis, em andamento; de 5 a 9, vence em breve; 10 ou mais, critico. No Pagamento a espera e' do
orgao e nao vira alerta em dia nenhum (decisao do dono de 03/12/2026: sem atraso, sem prazo do orgao e sem data
esperada em tela nenhuma): o protocolo de hoje e' feito, o resto em andamento, so' com os dias uteis desde o PRIMEIRO
protocolo. Sem marco, nao ha' dias nem situacao.

MEDICAO REAPRESENTADA (issue #914, decisao do dono de 26/11/2026): a nota protocolada mais de uma vez conta os dias do
PRIMEIRO protocolo, como o Financeiro, o Inicio e o Fechamento. No Pagamento o
`parada` leva a `revisao` (`medicoes.revisoes_do_protocolo`: o primeiro protocolo, quantas vezes foi reapresentada e o
ultimo envio), nula na de protocolo unico; o ultimo envio e' informacao, nao conta. Toda tela que mostra o tempo
parado (esta fila, o Resumo das medicoes e o Em aberto do Financeiro) mostra a revisao com ele.

DIFERENCA aprovado x pedido: a conta e' a do Fechamento (`fechamento.aprovado_contra_o_pedido`: so' a medicao com os
dois valores gravados, a partir do boletim; o corte soma so' o aprovado abaixo do pedido; ate' R$ 0,05 e' igual) e o
limite e' o do aviso (`avisos_medicao.ABAIXO_DO_PEDIDO_POR_MIL`). A BASE e' outra: aqui Pedido e Aprovado sao o VALOR
CHEIO gravado na medicao (`valor_protocolado_centavos` e `valor_atestado_centavos`), como a tela Medicoes sempre
mostrou; o Fechamento mostra a cota. Em obra propria os dois sao iguais. Com `na_cota` (a aba Medicoes da pagina do
contratante, issue #844, que e' toda na cota), os mesmos numeros saem na cota da empresa: cada medicao pela
`contratos.cota` do contrato dela, arredondada uma vez por medicao, como o medido do Fechamento e o "Medido no mes"
da lista de Obras (`fechamento.medido_na_cota`), e a diferenca pela mesma conta com o `pct`.

LISTA DE MEDICOES, UMA FILA SEM MES (`lista`, issue #925; aprovada pelo dono em 01/12/2026; substitui a leitura em tres
situacoes da #923): a tela Medicoes na identidade TA mostra TODA medicao em aberto, de qualquer competencia, agrupada
por quem age, e a resposta e' o contrato entre o servidor e a tela:

    {"hoje": "AAAA-MM-DD", "em_trabalho": "AAAA-MM",
     "obras": [...],                  # as de `medicoes.resumo`, para a janela "Iniciar" (na competencia em trabalho)
     "planilhas": {"obras": n, "obras_enviaram": n, "esperam": [{"passo": n, "obras": n}]},   # para a Inicio: as da faixa
                                       # do Mes na competencia em trabalho e as registradas que nao tem planilha a
                                       # enviar, pelo passo da vez (`medicoes_mes.obras_que_enviaram`)
     "limites": {"dias_alerta": 10, "dias_ruim": 20, "dias_anexar_nota": 7},
     "numeros": {"abertas": n, "com": {"lotufo": n, "faturamento": n, "orgao": n}, "concluidas": n},
     "grupos": [{"com_quem": "lotufo" | "faturamento" | "orgao", "linhas": [linha, ...]}, ...],
     "concluidas": [linha, ...]}

    linha = {"contrato_id", "obra", "obra_numero", "contratante",
             "medicao_id": id | None, "medicao_ids": [id, ...], "medicao": "12ª medição" | None,
             "competencia": "AAAA-MM",
             "com_quem": "lotufo" | "faturamento" | "orgao" | None,
             "passo": {"numero": 0..6, "nome": str | None, "posicao": n | None, "total": n},
             "passos": [{"numero", "nome", "situacao": "feito" | "atual" | "futuro"}, ...],
             "parada": {"dias_uteis": n | None, "desde": "AAAA-MM-DD" | None, "hoje": bool,
                        "tom": "neutro" | "alerta" | "ruim" | None} | None,
             "acao": "iniciar_medicao" | "enviar_planilha" | "enviar_revisao" | "registrar_boletim" | "gerar_espelho"
                     | "enviar_espelho" | "validar_nota"
                     | "anexar_nota" | "enviar_nota" | None,
             "siga": None | {"sem_processo": True} | {"sem_processo": False, "processo_id", "setor", "link",
                     "dias_sem_movimentacao", "sobrestado", "lido_em", "situacao_tempo"},   # so' na linha do orgao,
                                                                            # e so' para quem tem `ver_siga`
             "orgao_respondeu_em": instante ISO | None,        # resposta do orgao que ninguem classificou
             "nota_enviada_em": "AAAA-MM-DD" | None,
             "ultima_competencia": "AAAA-MM" | None,   # so' na nao iniciada: a da ultima medicao da obra
             "prevista": None | {"id", "medicao", "a_mao"},   # so' na nao iniciada: a prevista que ja' existe nela
             "pedido_centavos", "aprovado_centavos", "aprovado_com_pedido_centavos", "pedido_do_aprovado_centavos",
             "abaixo_do_pedido_centavos", "acima_do_pedido_centavos"}

- EM ABERTO e' a medicao de `medicoes.linhas_em_andamento` (medicao e reajuste na mesma situacao sao uma linha so')
  ainda sem a nota enviada: passos 1 a 5. De `diretoria.ANO_INICIAL` em diante, como as outras telas que contam. A
  obra ativa sem medicao na COMPETENCIA EM TRABALHO (o mes anterior ao de hoje; o `iniciar` do quadro do mes) e' a
  linha "nao iniciada" (passo 0, sem `medicao_id`), com a Lotufo, com o ato "iniciar_medicao".
- COM QUEM ESTA' e o PROXIMO ATO sao os da fila (`com_quem`, `acao`); os grupos vem na ordem de `COM_QUEM`, sem o
  vazio. Dentro do grupo, a mais parada primeiro (`_mais_parada`); a sem dias (a nao iniciada, a sem marco) no fim.
- PARADA HA': os dias uteis sao os da fila (`_parada_da_linha`, a leitura unica do tempo parado). O `tom` e' o desta
  lista, decidido no prototipo aprovado: cinza (neutro) abaixo de `DIAS_ALERTA_NA_LISTA`, ambar ate'
  `DIAS_RUIM_NA_LISTA`, vermelho dali em diante. Sem dias, sem tom.
- A LISTA TERMINA NA NOTA ENVIADA: nada nela depende de baixa no RM. A barra (`passos`) nao tem o Pagamento. As
  CONCLUIDAS NO MES sao as medicoes com a nota enviada (`nota_enviada_em`: o primeiro protocolo, issue #914, ou, na
  obra sem o passo "Envio da nota", a emissao) no mes de hoje, esperando o pagamento ou recebidas; a medicao e o
  reajuste de mesmo numero numa linha so', da nota enviada mais recente para a mais antiga.
- Pedido, aprovado e a diferenca sao os de `_comparar`, no valor cheio, como na fila.
- A LINHA DO ORGAO leva o processo do SIGA ligado a ela (`siga.posicao_das_medicoes`, o mais parado entre as medicoes
  da linha): setor, link, dias uteis sem movimentacao (com o criterio do SIGA, nao o da lista), sobrestado e quando
  foi lido; sem processo vivo, `sem_processo`. A LINHA DO FATURAMENTO parada ha' `DIAS_ANEXAR_NOTA` dias uteis ou mais
  ganha o ato "anexar_nota" (antes disso, nenhum: a vez e' do faturamento).
- A MEDICAO COM BAIXA (`com_baixa`: so' a prevista, `medicoes.SQL_COM_BAIXA`, a regra da frente 1b) nao entra na lista nem
  nas concluidas (a prevista nunca esta' em andamento), e a obra dela nao vira "nao iniciada" na competencia
  (`baixas_na`). A que seguiu depois volta a contar.
"""
import datetime

from app import nome_obra
from app import avisos_medicao, contratos, diretoria, fechamento, feriados, medicoes, planilha_envio, siga, tempo

COM_QUEM = ("lotufo", "faturamento", "orgao")       # a ordem dos grupos na fila
_DO_PASSO = {1: "lotufo", 2: "orgao", 3: "lotufo", 4: "faturamento", 5: "lotufo", 6: "orgao"}
PASSO_ANALISE, PASSO_ESPELHOS, PASSO_PAGAMENTO = 2, 3, 6
# o ato de quem opera no passo da vez, para o botao que leva a' pagina da medicao; nos passos dos outros, nenhum
_ACAO_DO_PASSO = {1: "enviar_planilha", 2: "registrar_boletim", 5: "enviar_nota"}
_COMPARAVEIS = (*fechamento.COMPARAVEIS, "acima_do_pedido_centavos")


def com_quem(passo: int, estado: str, pedido: bool = False, nota: bool = False) -> str:
    """Quem tem de agir na medicao que esta' no `passo` (numero de `medicoes.PASSOS`) com o `estado`; ver o cabecalho.
    `pedido` (#957, P13): a medicao tem pedido do orgao em aberto (`pedidos`), e a vez e' da Lotufo em qualquer
    passo. `nota`: no passo Notas, a nota ja' chegou e espera o "Validar" (`nota_a_validar`)."""
    if pedido or (nota and passo == medicoes.PASSO_NOTAS):
        return "lotufo"
    if passo == PASSO_ANALISE and estado != "planilha_enviada":
        return "lotufo"
    return _DO_PASSO[passo]


def nota_a_validar(ms, voltas: dict[int, dict]) -> bool:
    """Alguma das medicoes da linha tem nota que espera o "Validar" (`medicoes.voltas_de_passo`)."""
    return any((voltas.get(m["id"]) or {}).get("passo") == medicoes.PASSO_NOTAS for m in ms)


def pedidos(conn) -> dict[int, datetime.date]:
    """As medicoes com pedido do orgao em aberto (`respostas_orgao.pedidos_abertos`), cada uma com o dia (Cuiaba) em que
    o pedido chegou: a leitura unica que toda tela usa para "com quem esta'" e para o tempo parado do pedido."""
    from app import respostas_orgao     # import local: respostas_orgao ja' importa modulos que importam este
    return {mid: _dia_do_pedido(p["recebida_em"]) for mid, p in respostas_orgao.pedidos_abertos(conn).items()}


def _dia_do_pedido(recebida_em: str) -> datetime.date:
    return tempo.para_local(datetime.datetime.fromisoformat(recebida_em.replace("Z", "+00:00"))).date()


def parada_do_pedido(ids, com_pedido: dict[int, datetime.date], hoje: datetime.date) -> dict | None:
    """#957 (segunda revisao): com pedido do orgao em aberto, o tempo parado conta do dia em que o pedido chegou (o
    evento que pos a medicao com a Lotufo), e nao do envio do passo; e, mesmo no Pagamento, pode ficar critico: a
    espera e' da Lotufo. None quando nenhuma medicao da linha tem pedido."""
    dias = [com_pedido[i] for i in ids if i in com_pedido]
    return _parada(min(dias), hoje, PASSO_PLANILHA) if dias else None


def acao(passo: int, estado: str, pedido: bool = False, nota: bool = False) -> str | None:
    """A chave do proximo ato de quem opera (a tela escreve o rotulo do botao); None quando a vez e' de outro. Com
    pedido do orgao em aberto, "atender_pedido" (#957); com a nota que espera o "Validar", "validar_nota"."""
    if pedido:
        return "atender_pedido"
    if nota and passo == medicoes.PASSO_NOTAS:
        return "validar_nota"
    if com_quem(passo, estado) != "lotufo":
        return None
    if passo == medicoes.PASSO_PLANILHA and estado == "planilha_enviada":
        return "enviar_revisao"
    if passo == PASSO_ESPELHOS:
        return "enviar_espelho" if estado == "espelho_gerado" else "gerar_espelho"
    return _ACAO_DO_PASSO[passo]


def _parada(desde: datetime.date | None, hoje: datetime.date, passo: int, revisao: dict | None = None) -> dict:
    """Ha' quanto tempo a medicao esta' na situacao atual e a leitura disso (ver o cabecalho, "PARADA HA'"). `revisao`
    (a de `medicoes.revisoes_do_protocolo`) so' sai no Pagamento ("MEDICAO REAPRESENTADA")."""
    dias = feriados.dias_uteis_entre(desde, hoje) if desde else None
    if desde is None:
        situacao = None
    elif passo == PASSO_PAGAMENTO:
        situacao = "feito" if desde >= hoje else "andamento"
    elif desde >= hoje:
        situacao = "feito"
    else:
        situacao = "critico" if dias >= siga.DIAS_ACAO else "breve" if dias >= siga.DIAS_ATENCAO else "andamento"
    no_pagamento = passo == PASSO_PAGAMENTO
    return {"desde": desde.isoformat() if desde else None, "dias_uteis": dias, "hoje": bool(desde and desde >= hoje),
            "situacao": situacao, "revisao": revisao if no_pagamento else None}


def _parada_da_linha(x: dict, hoje: datetime.date) -> dict:
    """O `parada` de uma linha de `medicoes.linhas_em_andamento` (`x`): o marco, o passo e a revisao sao os da linha."""
    marco = datetime.date.fromisoformat(x["marco"]) if x["marco"] else None
    return _parada(marco, hoje, x["passo"]["numero"], x.get("revisao"))


def paradas(conn, hoje: datetime.date, obras: dict[int, dict] | None = None, andamento: list[dict] | None = None) -> dict[int, dict]:
    """Medicao aberta -> o `parada` da linha dela na fila de trabalho, de qualquer competencia. E' a UNICA leitura do
    tempo parado de uma medicao: a da tela Medicoes (`fila`) e a do cartao do Resumo das medicoes
    (`resumo_medicoes.py`), para a mesma medicao nao sair critica numa tela e em andamento na outra. A medicao e o
    reajuste que a fila junta numa linha levam o mesmo `parada`. `obras` e' o de `medicoes._obras_com_contratante`, e
    `andamento`, as abertas de `medicoes.em_andamento` (todas, ou as de uma obra inteira), para quem ja' os leu."""
    return _paradas_das_linhas(medicoes.linhas_em_andamento(conn, hoje, obras=obras, andamento=andamento), hoje)


def _paradas_das_linhas(linhas: list[dict], hoje: datetime.date) -> dict[int, dict]:
    """O `paradas` tirado das linhas de `medicoes.linhas_em_andamento`, para quem ja' as montou."""
    out: dict[int, dict] = {}
    for x in linhas:
        out.update(dict.fromkeys(x["medicao_ids"], _parada_da_linha(x, hoje)))
    return out


def _comparar(ms: list[dict], na_cota: bool = False) -> dict:
    """Pedido, aprovado e a diferenca entre eles de um conjunto de medicoes (a linha, a obra, o contratante, o mes),
    no valor cheio; com `na_cota`, na cota da empresa (cada medicao pela cota do contrato dela, arredondada uma vez
    por medicao, e so' depois somada; ver o cabecalho). Pedido e aprovado somam as medicoes que tem cada valor (nulo
    sem nenhuma), como o quadro do mes sempre fez; os comparaveis, so' as que tem os dois
    (`fechamento.aprovado_contra_o_pedido`), e ficam nulos quando nenhuma tem: a tela nao desenha diferenca do que
    nao se compara."""
    def base(m: dict, centavos: int) -> int:
        return contratos.cota(centavos, m["pct"]) if na_cota else centavos

    pedidos = [base(m, m["valor_protocolado_centavos"]) for m in ms if m["valor_protocolado_centavos"] is not None]
    aprovados = [base(m, m["valor_atestado_centavos"]) for m in ms if m["valor_atestado_centavos"] is not None]
    comparadas = [c for c in (fechamento.aprovado_contra_o_pedido(
        m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"], m["pct"] if na_cota else None)
        for m in ms) if c]
    return {"pedido_centavos": sum(pedidos) if pedidos else None,
            "aprovado_centavos": sum(aprovados) if aprovados else None,
            **{k: sum(c[k] for c in comparadas) if comparadas else None for k in _COMPARAVEIS}}


def _mais_parada(linha: dict) -> tuple:
    """A ordem da fila: mais dias uteis parada, depois o evento mais antigo; a sem marco vai para o fim."""
    p = linha["parada"]
    return (-(p["dias_uteis"] if p["dias_uteis"] is not None else -1), p["desde"] or "9",
            medicoes._chave_nome(linha["obra"]), linha["contrato_id"], linha["medicao_id"])


def _contagem(linhas: list[dict]) -> dict:
    situacoes = [x["parada"]["situacao"] for x in linhas]
    return {"quantidade": len(linhas), "criticas": situacoes.count("critico"), "breves": situacoes.count("breve")}


def fila(conn, hoje: datetime.date | None = None, mes: str | None = None, com_siga: bool = True,
         na_cota: bool = False) -> dict:
    """A resposta da tela Medicoes na competencia `mes` (AAAA-MM; padrao, o mes de hoje, como `medicoes.resumo`).
    `com_siga` (#853): sem ele, o quadro sai sem a posicao do processo no SIGA (`medicoes.resumo`). `na_cota` (#844):
    pedido, aprovado e diferenca na cota da empresa, em vez do valor cheio (ver o cabecalho); a tela Medicoes nao o
    pede."""
    hoje = hoje or tempo.hoje_local()
    base = medicoes.resumo(conn, hoje, mes, com_siga=com_siga)
    mes = base["mes"]
    todas = diretoria._medicoes(conn)
    de = {m["id"]: m for m in todas}
    passos_de = medicoes.passos_das_medicoes(conn)
    com_pedido = pedidos(conn)
    reenvios = planilha_envio.a_reenviar(conn)

    def linha(x: dict) -> dict:
        ms = [de[i] for i in x["medicao_ids"]]
        # a medicao da vez na linha de medicao + reajuste: a menos adiantada, como o passo de `linhas_em_andamento`
        m = min(ms, key=lambda m: medicoes.passo_do_estado(m["estado"], passos_de(m)))
        tem, n = passos_de(m), x["passo"]["numero"]
        pedido = any(i in com_pedido for i in x["medicao_ids"])
        return {"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "contratante": x["contratante"],
                "orgao_sub": x["orgao_sub"], "medicao_id": x["medicao_id"], "medicao_ids": x["medicao_ids"],
                "titulo": x["titulo"], "competencia": x["competencia"], "com_quem": com_quem(n, m["estado"], pedido, x["nota_a_validar"]),
                "passo": {**x["passo"], "posicao": tem.index(n) + 1 if n in tem else None, "total": len(tem)},
                "passos": [{"numero": p, "nome": medicoes.PASSOS[p - 1],
                            "situacao": "feito" if p < n else "atual" if p == n else "futuro"} for p in tem],
                "parada": parada_do_pedido(x["medicao_ids"], com_pedido, hoje) or _parada_da_linha(x, hoje),
                **_comparar(ms, na_cota),
                "acao": "corrigir_reenviar" if m["id"] in reenvios else acao(n, m["estado"], pedido, x["nota_a_validar"])}

    abertas = [linha(x) for x in medicoes.linhas_em_andamento(conn, hoje) if x["competencia"]]
    do_mes = sorted((x for x in abertas if x["competencia"] == mes), key=_mais_parada)
    grupos = [{"com_quem": quem, "linhas": [x for x in do_mes if x["com_quem"] == quem]} for quem in COM_QUEM]
    grupos = [g for g in grupos if g["linhas"]]

    # as medicoes da competencia que o quadro conta (as mesmas de `medicoes._quadro_do_mes`)
    da_competencia = [m for m in todas if m["competencia"] == mes and m["estado"] not in ("prevista", "cancelada", "desistida")]
    concluidas = sorted(({"contrato_id": m["contrato_id"], **nome_obra.repassar(m), "medicao_id": m["id"],
                          "titulo": medicoes.titulo(m),
                          **({"encerrada_por_zero": True, "recebida_em": None} if medicoes.encerrada_por_zero(conn, m)
                             else {"recebida_em": (m["recebida_em"] or "")[:10] or None})}
                         for m in da_competencia if m["estado"] == "recebida"),
                        key=lambda c: (c["recebida_em"] or "9", medicoes._chave_nome(c["obra"]), c["medicao_id"]))
    sem_medicao = [{"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "contratante": x["contratante"]}
                   for x in base["quadro"] if x["iniciar"]]

    return {"hoje": hoje.isoformat(), "mes": mes, "obras": base["obras"],
            "limites": {"dias_atencao": siga.DIAS_ATENCAO, "dias_critico": siga.DIAS_ACAO,
                        "diferenca_critica_por_mil": avisos_medicao.ABAIXO_DO_PEDIDO_POR_MIL},
            "numeros": {"com": {quem: _contagem([x for x in do_mes if x["com_quem"] == quem]) for quem in COM_QUEM},
                        "concluidas": len(concluidas), "sem_medicao": len(sem_medicao), **_soma_do_mes(da_competencia, na_cota)},
            "grupos": grupos, "concluidas": concluidas, "sem_medicao": sem_medicao,
            "quadro": _quadro(base["quadro"], de, abertas, na_cota),
            "anteriores": _anteriores(mes, abertas)}


def _soma_do_mes(ms: list[dict], na_cota: bool = False) -> dict:
    """O pedido, o aprovado e o corte da competencia. O `acima` nao soma (so' aparece na linha da medicao)."""
    soma = _comparar(ms, na_cota)
    del soma["acima_do_pedido_centavos"]
    return soma


def _quadro(quadro: list[dict], de: dict[int, dict], abertas: list[dict], na_cota: bool = False) -> list[dict]:
    """O quadro do mes de `medicoes.resumo`, agrupado por contratante (o que tem mais obras primeiro; empate, pelo
    nome), sem as obras sem medicao (vao para `sem_medicao`). Cada obra ganha a diferenca aprovado x pedido das
    medicoes dela na competencia, e o passo da vez, o `parada` da medicao que esta' nele. O grupo leva o pedido, o
    aprovado e o corte somados (sem o `acima`)."""
    parada_de = {i: x["parada"] for x in abertas for i in x["medicao_ids"]}
    por: dict[str, list[dict]] = {}
    for x in quadro:
        if x["iniciar"]:
            continue
        ms = [de[m["id"]] for m in x["medicoes"]]
        passos = [{**p, "parada": parada_de.get(p["medicao_id"]) if p["situacao"] == "atual" else None} for p in x["passos"]]
        por.setdefault(x["contratante"], []).append({**x, "passos": passos, **_comparar(ms, na_cota), "_ms": ms})
    grupos = []
    for nome, linhas in sorted(por.items(), key=lambda g: (-len(g[1]), medicoes._chave_nome(g[0]))):
        grupos.append({"contratante": nome, **_soma_do_mes([m for x in linhas for m in x["_ms"]], na_cota),
                       "linhas": [{k: v for k, v in x.items() if k != "_ms"} for x in linhas]})
    return grupos


def _anteriores(mes: str, abertas: list[dict]) -> dict:
    """As medicoes abertas de competencias anteriores a' do quadro. Em `linhas`, so' as que pedem acao de quem opera:
    com a Lotufo, com o faturamento ou em analise no orgao, de `diretoria.ANO_INICIAL` em diante (o que as telas da
    diretoria contam), da mais parada para a menos. O resto vira contagem: `esperam_pagamento` (as que so' esperam o
    orgao pagar) e `antes_do_ano_inicial` (as de competencia anterior, em qualquer passo)."""
    passadas = [x for x in abertas if x["competencia"] < mes]
    antigas = [x for x in passadas if x["competencia"][:4] < diretoria.ANO_INICIAL]
    recentes = [x for x in passadas if x["competencia"][:4] >= diretoria.ANO_INICIAL]
    pagamento = [x for x in recentes if x["passo"]["numero"] == PASSO_PAGAMENTO]
    return {"linhas": sorted((x for x in recentes if x["passo"]["numero"] != PASSO_PAGAMENTO), key=_mais_parada),
            "esperam_pagamento": len(pagamento), "antes_do_ano_inicial": len(antigas),
            "ano_inicial": diretoria.ANO_INICIAL}


# --- a lista de Medicoes, uma fila sem mes (issue #925; o contrato esta' no cabecalho) --------------------------------
PASSO_NAO_INICIADA, PASSO_PLANILHA = 0, medicoes.PASSO_PLANILHA
DIAS_ALERTA_NA_LISTA, DIAS_RUIM_NA_LISTA = 10, 20
# a medicao com o faturamento (espelho enviado, nota por emitir) ha' este tanto de dias uteis ganha o ato "Anexar PDF
# da nota" (decisao do dono de 03/12/2026, pedido comum 11: era 10); antes disso a vez e' so' do faturamento
DIAS_ANEXAR_NOTA = 7


def _baixadas(conn) -> list[tuple[int, int, str | None]]:
    """(id, obra, competencia) das medicoes com baixa, pela definicao unica (`medicoes.SQL_COM_BAIXA`, migracao 105):
    so' a prevista; a que seguiu depois volta a contar."""
    return [(r[0], r[1], r[2]) for r in conn.execute(
        f"SELECT id, contrato_id, competencia FROM medicoes WHERE {medicoes.SQL_COM_BAIXA}")]


def com_baixa(conn) -> set[int]:
    """As medicoes com baixa (a "Dar baixa" da pagina da medicao, so' da administracao, na medicao PREVISTA:
    `SQL_COM_BAIXA`). REGRA UNICA das tres vistas (Fila, Mes e 12 meses): a medicao com baixa nao aparece, mas conta
    como existente na competencia dela, entao a obra nao ganha o "Iniciar medicao" por causa dela (`baixas_na`). A
    medicao com `baixa_em` que ja' seguiu (nao esta' mais prevista) volta a contar e aparece normalmente."""
    return medicoes.ids_com_baixa(conn)


def baixas_na(conn) -> set[tuple[int, str]]:
    """(obra, competencia) com medicao com baixa: a obra existe na competencia, sem linha e sem o "Iniciar medicao"."""
    return {(cid, comp) for _, cid, comp in _baixadas(conn) if comp}


def a_iniciar(conn, competencia: str) -> set[int]:
    """As obras "não iniciadas" na competencia (`medicoes.obras_a_iniciar`, sem as que so' tem medicao com baixa nela nem as
    que so' comecam depois: como no Mes, nao ha' o que medir antes do inicio).
    REGRA UNICA da linha "não iniciada" da Fila e do cartao da pagina da obra (`ficha_obra`)."""
    from app import medicoes_mes      # import tardio: `medicoes_mes` importa este modulo
    return (medicoes.obras_a_iniciar(conn, competencia) - {cid for cid, comp in baixas_na(conn) if comp == competencia}
            - medicoes_mes.por_comecar(conn, competencia))


def previstas_na(conn, competencia: str) -> dict[int, dict]:
    """{obra: a medicao prevista que ela ja' tem na competencia}, a de execucao antes da de projeto: {"id", "medicao": "1ª
    medição", "a_mao"}. A obra so' com prevista segue "não iniciada". `a_mao`: a obra sem regra de espelho ativa lanca a
    medicao a' mao, e a Nova medicao recusa a que ja' existe: a Fila, o Mes, a Inicio e a pagina da obra dizem qual e' e
    abrem a pagina dela. Nas outras, a Nova medicao continua a PRIMEIRA prevista (`medicao_planilhas._sugestao`), que pode
    ser a de outro mes: as telas nao dizem o nº."""
    ativas = {r[0] for r in conn.execute("SELECT contrato_id FROM espelho_regras WHERE situacao='ativa'")}
    out: dict[int, dict] = {}
    for r in conn.execute("SELECT id, contrato_id, numero, tipo FROM medicoes WHERE competencia=? AND estado='prevista' "
                          f"AND NOT ({medicoes.SQL_COM_BAIXA}) AND tipo IN ('execucao','projeto') "
                          "ORDER BY tipo='projeto', numero", (competencia,)):
        out.setdefault(r["contrato_id"], {"id": r["id"], "medicao": _nome_na_lista([r]), "a_mao": r["contrato_id"] not in ativas})
    return out


def ultimas_competencias(conn, antes: str) -> dict[int, str]:
    """{obra: a competencia da ultima medicao (execucao ou projeto, enviada) antes de `antes`}: o "última em" da obra
    nao iniciada na Fila e no Mes. A obra sem nenhuma fica de fora ("sem medições")."""
    return {r[0]: r[1] for r in conn.execute(
        "SELECT contrato_id, MAX(competencia) FROM medicoes WHERE tipo IN ('execucao','projeto') "
        "AND estado NOT IN ('prevista','cancelada','desistida') AND competencia<? GROUP BY contrato_id", (antes,))}


def acao_na_lista(passo: int, estado: str, dias: int | None, pedido: bool = False, nota: bool = False) -> str | None:
    """O ato da linha da lista: o de `acao`; com o faturamento parado ha' `DIAS_ANEXAR_NOTA` dias uteis ou mais,
    "anexar_nota" (quem opera anexa o PDF da nota que o faturamento ja' emitiu fora do sistema)."""
    if pedido or nota:
        return acao(passo, estado, pedido, nota)
    if com_quem(passo, estado) == "faturamento":
        return "anexar_nota" if dias is not None and dias >= DIAS_ANEXAR_NOTA else None
    return acao(passo, estado)


def siga_da_linha(posicoes: dict[int, dict], ids: list[int]) -> dict:
    """O SIGA da linha do orgao: o processo vivo mais parado entre as medicoes da linha, ou `sem_processo`."""
    p = siga.mais_parado([posicoes[i] for i in ids if i in posicoes])
    if p is None:
        return {"sem_processo": True}
    return {"sem_processo": False, "processo_id": p["processo_id"], "setor": p["setor"], "link": p["link"],
            "dias_sem_movimentacao": p["dias_sem_movimentacao"], "sobrestado": p["sobrestado"],
            "lido_em": p["lido_em"], "situacao_tempo": p["situacao_tempo"]}


def tom_na_lista(dias: int | None) -> str | None:
    """O tom do "Parada ha'" da lista: neutro, alerta ou ruim pelos dias uteis; sem dias, nenhum."""
    if dias is None:
        return None
    return "ruim" if dias >= DIAS_RUIM_NA_LISTA else "alerta" if dias >= DIAS_ALERTA_NA_LISTA else "neutro"


def parada_na_lista(parada: dict) -> dict:
    """O `parada` das vistas Fila, Mes e 12 meses, da leitura unica (`_parada`), com o tom do criterio 10/20. No Pagamento ela
    nunca acusa (a espera e' do orgao, docs/adr/0023), e o tom tambem nao: so' tem cor o que ela diz que vence ou venceu."""
    dias = parada["dias_uteis"]
    return {"dias_uteis": dias, "desde": parada["desde"], "hoje": parada["hoje"],
            "tom": "neutro" if parada["situacao"] in ("feito", "andamento") else tom_na_lista(dias)}


def _nome_na_lista(ms: list[dict]) -> str:
    """O nome da medicao na linha: "12ª medição", "12ª medição e reajuste", "Reajuste da 12ª medição",
    "3ª medição de projeto" (os mesmos casos de `medicoes.titulo`) e "3ª medição de projeto e reajuste" (09/12/2026)."""
    tipos, numero = {m["tipo"] for m in ms}, ms[0]["numero"]
    if tipos == {"reajuste"}:
        return f"Reajuste da {numero}ª medição"
    return f"{numero}ª medição" + (" de projeto" if "projeto" in tipos else "") + (" e reajuste" if "reajuste" in tipos else "")


def _barra_da_lista(tem: tuple[int, ...], passo: int) -> tuple[dict, list[dict]]:
    """O `passo` e os `passos` da linha: os passos que a medicao tem, sem o Pagamento (a lista termina na nota
    enviada). Na concluida (`passo` 6) todos estao feitos e o passo nao tem nome; na nao iniciada, todos por fazer."""
    da_lista = [p for p in tem if p < PASSO_PAGAMENTO]
    nome = medicoes.PASSOS[passo - 1] if PASSO_PLANILHA <= passo < PASSO_PAGAMENTO else None
    return ({"numero": passo, "nome": nome, "posicao": da_lista.index(passo) + 1 if passo in da_lista else None,
             "total": len(da_lista)},
            [{"numero": p, "nome": medicoes.PASSOS[p - 1],
              "situacao": "feito" if p < passo else "atual" if p == passo else "futuro"} for p in da_lista])


def _na_fila(linha: dict) -> tuple:
    """A ordem dentro do grupo: a de `_mais_parada` (mais dias primeiro; a sem dias, a nao iniciada e a medicao sem
    marco, no fim, pelo nome da obra). `medicao_id` nulo (a nao iniciada) vale 0 so' para a chave comparar."""
    p = linha["parada"] or {"dias_uteis": None, "desde": None}
    return (-(p["dias_uteis"] if p["dias_uteis"] is not None else -1), p["desde"] or "9",
            medicoes._chave_nome(linha["obra"]), linha["contrato_id"], linha["medicao_id"] or 0)


def lista(conn, hoje: datetime.date | None = None, com_siga: bool = True) -> dict:
    """A resposta da tela Medicoes na identidade TA (issue #925): toda medicao em aberto, agrupada por quem age, e as
    concluidas no mes. O contrato e as regras estao no cabecalho. Sem `com_siga` (o perfil sem `ver_siga`, a regra
    unica do SIGA, #829), a linha do orgao sai com `siga` nulo, sem ler o SIGA."""
    from app import medicoes_mes      # import tardio: `medicoes_mes` importa este modulo
    hoje = hoje or tempo.hoje_local()
    em_trabalho = diretoria._mes(hoje, -1)
    base = medicoes.resumo(conn, hoje, em_trabalho, com_siga=False)      # a lista nao mostra o SIGA
    todas = diretoria._medicoes(conn)
    de = {m["id"]: m for m in todas}
    passos_de = medicoes.passos_das_medicoes(conn)
    obras = medicoes._obras_com_contratante(conn)
    voltas = medicoes.voltas_de_passo(conn)

    def enviada_em(m: dict) -> datetime.date | None:
        if m["protocolo_em"]:
            return medicoes._dia(m["protocolo_em"])
        return medicoes._dia(m["nota_emitida_em"]) if medicoes.PASSO_ENVIO_NOTA not in passos_de(m) else None

    def passo_de(m: dict) -> int:
        return medicoes.passo_da_vez(m, passos_de(m), voltas)

    com_pedido = pedidos(conn)
    from app import respostas_orgao
    respondidas = respostas_orgao.por_classificar(conn)
    reenvios = planilha_envio.a_reenviar(conn)

    def linha(ms: list[dict], passo: int, parada: dict | None) -> dict:
        # a medicao da vez na linha de medicao + reajuste: a menos adiantada, como na fila. Com a nota enviada tanto faz
        # qual foi recebida (a baixa nao muda a linha): vale a primeira, a de execucao
        m = min(ms, key=lambda m: min(passo_de(m), PASSO_PAGAMENTO))
        pedido, nota = any(x["id"] in com_pedido for x in ms), nota_a_validar(ms, voltas)
        aberta = passo < PASSO_PAGAMENTO or pedido     # #957: o pedido do orgao no Pagamento volta a' fila
        parada = parada_do_pedido([x["id"] for x in ms], com_pedido, hoje) or parada
        dias = [] if aberta else [d for d in map(enviada_em, ms) if d]
        do_passo, barra = _barra_da_lista(passos_de(m), passo)
        return {"contrato_id": m["contrato_id"], **nome_obra.repassar(m),
                "contratante": obras.get(m["contrato_id"], {}).get("contratante"),
                "medicao_id": ms[0]["id"], "medicao_ids": [x["id"] for x in ms],
                "medicao": _nome_na_lista(ms), "competencia": m["competencia"],
                "com_quem": com_quem(passo, m["estado"], pedido, nota) if aberta else None,
                "passo": do_passo, "passos": barra,
                "parada": parada_na_lista(parada) if parada else None,
                "acao": ("corrigir_reenviar" if m["id"] in reenvios else
                         acao_na_lista(passo, m["estado"], parada["dias_uteis"] if parada else None, pedido, nota)
                         if aberta else None),
                # o orgao respondeu e ninguem classificou: o instante da resposta mais nova
                "orgao_respondeu_em": max((respondidas[x["id"]] for x in ms if x["id"] in respondidas), default=None),
                "nota_enviada_em": max(dias).isoformat() if dias else None, "ultima_competencia": None, **_comparar(ms)}

    abertas = []
    em_andamento = medicoes.linhas_em_andamento(conn, hoje, obras)
    for x in em_andamento:
        n = x["passo"]["numero"]
        if not x["competencia"] or x["competencia"][:4] < diretoria.ANO_INICIAL:
            continue
        if n >= PASSO_PAGAMENTO and not any(i in com_pedido for i in x["medicao_ids"]):
            continue
        ms = [de[i] for i in x["medicao_ids"]]
        abertas.append(linha(ms, n, _parada_da_linha(x, hoje)))
    # a linha do orgao leva o processo do SIGA (setor, dias sem movimentacao, sobrestado, lido em) ou `sem_processo`
    do_orgao = [x for x in abertas if x["com_quem"] == "orgao"]
    posicoes = (siga.posicao_das_medicoes(conn, [i for x in do_orgao for i in x["medicao_ids"]], hoje)
                if do_orgao and com_siga else {})
    for x in abertas:
        x["siga"] = siga_da_linha(posicoes, x["medicao_ids"]) if x["com_quem"] == "orgao" and com_siga else None
    # a obra ativa sem medicao na competencia em trabalho: com a Lotufo, para iniciar
    ultimas = ultimas_competencias(conn, em_trabalho)
    sem_medicao, previstas = a_iniciar(conn, em_trabalho), previstas_na(conn, em_trabalho)
    for x in base["quadro"]:
        if x["contrato_id"] not in sem_medicao:
            continue
        tem = passos_de({"contrato_id": x["contrato_id"], "tipo": "execucao", "estado": "prevista", "planilha_enviada_em": None})
        do_passo, barra = _barra_da_lista(tem, PASSO_NAO_INICIADA)
        abertas.append({"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "contratante": x["contratante"],
                        "medicao_id": None, "medicao_ids": [], "medicao": None, "competencia": em_trabalho,
                        "com_quem": "lotufo", "passo": do_passo, "passos": barra, "parada": None,
                        "acao": "iniciar_medicao", "orgao_respondeu_em": None, "nota_enviada_em": None, "siga": None,
                        "ultima_competencia": ultimas.get(x["contrato_id"]), "prevista": previstas.get(x["contrato_id"]),
                        **_comparar([])})
    grupos = [{"com_quem": quem, "linhas": sorted((x for x in abertas if x["com_quem"] == quem), key=_na_fila)}
              for quem in COM_QUEM]

    # as concluidas no mes: a nota enviada no mes de hoje; a medicao e o reajuste de mesmo numero numa linha so' (a de
    # projeto, de numeracao propria, fica na dela, com o reajuste que forma par com ele, `medicoes.outra_metade`)
    mes_de_hoje = hoje.isoformat()[:7]
    com_nota: dict[tuple, list[dict]] = {}
    for m in sorted((m for m in todas if passo_de(m) >= PASSO_PAGAMENTO),
                    key=lambda m: (medicoes._ORDEM_TIPO.index(m["tipo"]), m["id"])):
        do_projeto = m["tipo"] == "projeto" or m["tipo"] == "reajuste" and (
            (o := medicoes.outra_metade(conn, m)) is not None and o["tipo"] == "projeto")
        com_nota.setdefault((m["contrato_id"], m["numero"], do_projeto), []).append(m)
    concluidas = [x for x in (linha(ms, PASSO_PAGAMENTO, None) for ms in com_nota.values())
                  if (x["nota_enviada_em"] or "")[:7] == mes_de_hoje and x["com_quem"] is None]   # com pedido: na fila
    concluidas.sort(key=lambda x: (-datetime.date.fromisoformat(x["nota_enviada_em"]).toordinal(),
                                   medicoes._chave_nome(x["obra"]), x["contrato_id"], x["medicao_id"]))

    return {"hoje": hoje.isoformat(), "em_trabalho": em_trabalho, "obras": base["obras"],
            "planilhas": medicoes_mes.obras_que_enviaram(conn, hoje, _paradas_das_linhas(em_andamento, hoje)),
            "limites": {"dias_alerta": DIAS_ALERTA_NA_LISTA, "dias_ruim": DIAS_RUIM_NA_LISTA,
                        "dias_anexar_nota": DIAS_ANEXAR_NOTA},
            "numeros": {"abertas": len(abertas), "com": {g["com_quem"]: len(g["linhas"]) for g in grupos},
                        "concluidas": len(concluidas)},
            "grupos": [g for g in grupos if g["linhas"]], "concluidas": concluidas}

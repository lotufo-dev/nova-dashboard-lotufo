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
colhe a assinatura do fiscal) nada foi ao orgao ainda, e a medicao esta' com a Lotufo.

PARADA HA' (`_parada`): conta do dia do EVENTO que abriu a situacao da medicao (o `marco` de `linhas_em_andamento`:
a planilha gerada, o envio da planilha/carta, o boletim, o espelho vigente, o e-mail ao faturamento, a emissao da
nota, o PRIMEIRO protocolo), nunca da competencia nem do lancamento. Em DIAS UTEIS, pela conta que o sistema ja' tem
(`feriados.dias_uteis_entre`: o dia do evento conta, hoje nao). A situacao e' a da familia "tempo parado"
(docs/identidade-visual.md), com os limites do SIGA (`siga.DIAS_ATENCAO` e `siga.DIAS_ACAO`): o evento de hoje e'
feito; ate' 4 dias uteis, em andamento; de 5 a 9, vence em breve; 10 ou mais, critico. No Pagamento a regua e' outra,
porque esperar o orgao dentro do prazo dele nao e' alerta: critico so' depois da data esperada do recebimento
(`diretoria.esperada`: o primeiro protocolo + o prazo do orgao, docs/adr/0007, o mesmo "Atrasado" do Inicio); antes
dela, ou sem prazo do orgao, em andamento. Sem marco, nao ha' dias nem situacao.

MEDICAO REAPRESENTADA (issue #914, decisao do dono de 26/11/2026): a nota protocolada mais de uma vez conta os dias, o
atraso e a data esperada do PRIMEIRO protocolo, como a pagina Em aberto, o Inicio e o Fechamento. No Pagamento o
`parada` leva a `revisao` (`medicoes.revisoes_do_protocolo`: o primeiro protocolo, quantas vezes foi reapresentada e o
ultimo envio), nula na de protocolo unico; o ultimo envio e' informacao, nao conta. Toda tela que mostra o tempo
parado (esta fila, o Resumo das medicoes e a pagina Em aberto) mostra a revisao com ele.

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
             "parada": {"dias_uteis": n | None, "desde": "AAAA-MM-DD" | None, "tom": "neutro" | "alerta" | "ruim" | None} | None,
             "acao": "iniciar_medicao" | "enviar_planilha" | "registrar_boletim" | "gerar_espelho" | "enviar_espelho"
                     | "anexar_nota" | "enviar_nota" | None,
             "siga": None | {"sem_processo": True} | {"sem_processo": False, "processo_id", "setor", "link",
                     "dias_sem_movimentacao", "sobrestado", "lido_em", "situacao_tempo"},   # so' na linha do orgao,
                                                                            # e so' para quem tem `ver_siga`
             "nota_enviada_em": "AAAA-MM-DD" | None,
             "ultima_competencia": "AAAA-MM" | None,   # so' na nao iniciada: a da ultima medicao da obra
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
- A MEDICAO COM BAIXA (`com_baixa`: so' a prevista, `SQL_COM_BAIXA`, a regra da frente 1b) nao entra na lista nem
  nas concluidas, e a obra dela nao vira "nao iniciada" na competencia (`baixas_na`). A que seguiu depois volta a contar.
"""
import datetime

from app import nome_obra
from app import avisos_medicao, contratos, diretoria, fechamento, feriados, medicoes, siga, tempo

COM_QUEM = ("lotufo", "faturamento", "orgao")       # a ordem dos grupos na fila
_DO_PASSO = {1: "lotufo", 2: "orgao", 3: "lotufo", 4: "faturamento", 5: "lotufo", 6: "orgao"}
PASSO_ANALISE, PASSO_ESPELHOS, PASSO_PAGAMENTO = 2, 3, 6
# o ato de quem opera no passo da vez, para o botao que leva a' pagina da medicao; nos passos dos outros, nenhum
_ACAO_DO_PASSO = {1: "enviar_planilha", 2: "registrar_boletim", 5: "enviar_nota"}
_COMPARAVEIS = (*fechamento.COMPARAVEIS, "acima_do_pedido_centavos")


def com_quem(passo: int, estado: str) -> str:
    """Quem tem de agir na medicao que esta' no `passo` (numero de `medicoes.PASSOS`) com o `estado`; ver o cabecalho."""
    if passo == PASSO_ANALISE and estado != "planilha_enviada":
        return "lotufo"
    return _DO_PASSO[passo]


def acao(passo: int, estado: str) -> str | None:
    """A chave do proximo ato de quem opera (a tela escreve o rotulo do botao); None quando a vez e' de outro."""
    if com_quem(passo, estado) != "lotufo":
        return None
    if passo == PASSO_ESPELHOS:
        return "enviar_espelho" if estado == "espelho_gerado" else "gerar_espelho"
    return _ACAO_DO_PASSO[passo]


def _parada(desde: datetime.date | None, hoje: datetime.date, passo: int, esperada: datetime.date | None,
            prazo_dias: int | None, revisao: dict | None = None) -> dict:
    """Ha' quanto tempo a medicao esta' na situacao atual e a leitura disso (ver o cabecalho, "PARADA HA'"). `revisao`
    (a de `medicoes.revisoes_do_protocolo`) so' sai no Pagamento ("MEDICAO REAPRESENTADA")."""
    alem = passo == PASSO_PAGAMENTO and esperada is not None and esperada < hoje
    dias = feriados.dias_uteis_entre(desde, hoje) if desde else None
    if desde is None:
        situacao = "critico" if alem else None
    elif passo == PASSO_PAGAMENTO:
        situacao = "critico" if alem else "feito" if desde >= hoje else "andamento"
    elif desde >= hoje:
        situacao = "feito"
    else:
        situacao = "critico" if dias >= siga.DIAS_ACAO else "breve" if dias >= siga.DIAS_ATENCAO else "andamento"
    no_pagamento = passo == PASSO_PAGAMENTO
    return {"desde": desde.isoformat() if desde else None, "dias_uteis": dias, "hoje": bool(desde and desde >= hoje),
            "situacao": situacao, "prazo_orgao_dias": prazo_dias if no_pagamento else None,
            "esperada": esperada.isoformat() if no_pagamento and esperada else None, "alem_do_prazo": alem,
            "revisao": revisao if no_pagamento else None}


def _parada_da_linha(x: dict, ms: list[dict], hoje: datetime.date, prazos: dict) -> dict:
    """O `parada` de uma linha de `medicoes.linhas_em_andamento` (`x`), com as medicoes dela (`ms`, as de
    `diretoria._medicoes`) e os prazos de `diretoria.prazos_do_orgao`: o marco, o passo e a revisao sao os da linha; a
    data esperada do recebimento (docs/adr/0007) e' a mais proxima entre as medicoes dela (no Pagamento o par so' esta'
    junto com o mesmo primeiro protocolo, issue #914, entao e' a de cada uma)."""
    esperadas = [e for e in (diretoria.esperada(i, prazos) for i in ms) if e]
    marco = datetime.date.fromisoformat(x["marco"]) if x["marco"] else None
    return _parada(marco, hoje, x["passo"]["numero"], min(esperadas) if esperadas else None,
                   prazos.get(diretoria._contratante(ms[0])), x.get("revisao"))


def paradas(conn, hoje: datetime.date, obras: dict[int, dict] | None = None) -> dict[int, dict]:
    """Medicao aberta -> o `parada` da linha dela na fila de trabalho, de qualquer competencia. E' a UNICA leitura do
    tempo parado de uma medicao: a da tela Medicoes (`fila`) e a do cartao do Resumo das medicoes
    (`resumo_medicoes.py`), para a mesma medicao nao sair critica numa tela e em andamento na outra. A medicao e o
    reajuste que a fila junta numa linha levam o mesmo `parada`. `obras` e' o de `medicoes._obras_com_contratante`,
    para quem ja' o leu. A medicao com baixa fica de fora: no par, o marco e os dias sao so' os da que sobrou."""
    todas = diretoria._medicoes(conn)
    de = {m["id"]: m for m in todas}
    prazos = diretoria.prazos_do_orgao(todas, hoje)
    out: dict[int, dict] = {}
    for x in em_andamento_sem_baixa(conn, hoje, obras):
        parada = _parada_da_linha(x, [de[i] for i in x["medicao_ids"]], hoje, prazos)
        out.update(dict.fromkeys(x["medicao_ids"], parada))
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
    return {"quantidade": len(linhas), "criticas": situacoes.count("critico"), "breves": situacoes.count("breve"),
            "alem_do_prazo": sum(1 for x in linhas if x["parada"]["alem_do_prazo"])}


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
    prazos = diretoria.prazos_do_orgao(todas, hoje)

    def linha(x: dict) -> dict:
        ms = [de[i] for i in x["medicao_ids"]]
        # a medicao da vez na linha de medicao + reajuste: a menos adiantada, como o passo de `linhas_em_andamento`
        m = min(ms, key=lambda m: medicoes.passo_do_estado(m["estado"], passos_de(m)))
        tem, n = passos_de(m), x["passo"]["numero"]
        return {"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "contratante": x["contratante"],
                "orgao_sub": x["orgao_sub"], "medicao_id": x["medicao_id"], "medicao_ids": x["medicao_ids"],
                "titulo": x["titulo"], "competencia": x["competencia"], "com_quem": com_quem(n, m["estado"]),
                "passo": {**x["passo"], "posicao": tem.index(n) + 1 if n in tem else None, "total": len(tem)},
                "passos": [{"numero": p, "nome": medicoes.PASSOS[p - 1],
                            "situacao": "feito" if p < n else "atual" if p == n else "futuro"} for p in tem],
                "parada": _parada_da_linha(x, ms, hoje, prazos),
                **_comparar(ms, na_cota), "acao": acao(n, m["estado"])}

    abertas = [linha(x) for x in medicoes.linhas_em_andamento(conn, hoje) if x["competencia"]]
    do_mes = sorted((x for x in abertas if x["competencia"] == mes), key=_mais_parada)
    grupos = [{"com_quem": quem, "linhas": [x for x in do_mes if x["com_quem"] == quem]} for quem in COM_QUEM]
    grupos = [g for g in grupos if g["linhas"]]

    # as medicoes da competencia que o quadro conta (as mesmas de `medicoes._quadro_do_mes`)
    da_competencia = [m for m in todas if m["competencia"] == mes and m["estado"] not in ("prevista", "cancelada", "desistida")]
    concluidas = sorted(({"contrato_id": m["contrato_id"], **nome_obra.repassar(m), "medicao_id": m["id"],
                          "titulo": medicoes.titulo(m), "recebida_em": (m["recebida_em"] or "")[:10] or None}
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
PASSO_NAO_INICIADA, PASSO_PLANILHA = 0, 1
DIAS_ALERTA_NA_LISTA, DIAS_RUIM_NA_LISTA = 10, 20
# a medicao com o faturamento (espelho enviado, nota por emitir) ha' este tanto de dias uteis ganha o ato "Anexar PDF
# da nota" (decisao do dono de 03/12/2026, pedido comum 11: era 10); antes disso a vez e' so' do faturamento
DIAS_ANEXAR_NOTA = 7


COLUNA_BAIXA = "baixa_em"      # a coluna da baixa em `medicoes` (com `baixa_por` e `baixa_motivo`), da frente 1b
# A baixa so' vale enquanto a medicao esta' prevista: a que seguiu depois volta a contar. E' a definicao unica da
# frente 1b (`medicoes.SQL_COM_BAIXA`); repetida aqui ate' a migracao 105 entrar.
SQL_COM_BAIXA = f"estado='prevista' AND {COLUNA_BAIXA} IS NOT NULL"


def _baixadas(conn) -> list[tuple[int, int, str | None]]:
    """(id, obra, competencia) das medicoes com baixa. Enquanto a coluna nao existe (a migracao 105 da frente 1b),
    nenhuma: a checagem por PRAGMA sai quando ela entrar."""
    colunas = {r[1] for r in conn.execute("PRAGMA table_info(medicoes)")}
    if COLUNA_BAIXA not in colunas:
        return []
    return [(r[0], r[1], r[2]) for r in conn.execute(
        f"SELECT id, contrato_id, competencia FROM medicoes WHERE {SQL_COM_BAIXA}")]


def com_baixa(conn) -> set[int]:
    """As medicoes com baixa (a "Dar baixa" da pagina da medicao, so' da administracao, na medicao PREVISTA:
    `SQL_COM_BAIXA`). REGRA UNICA das tres vistas (Fila, Mes e 12 meses): a medicao com baixa nao aparece, mas conta
    como existente na competencia dela, entao a obra nao ganha o "Iniciar medicao" por causa dela (`baixas_na`). A
    medicao com `baixa_em` que ja' seguiu (nao esta' mais prevista) volta a contar e aparece normalmente.
    Quando a migracao 105 da frente 1b entrar, isto passa a chamar `medicoes.ids_com_baixa`."""
    return {i for i, _, _ in _baixadas(conn)}


def baixas_na(conn) -> set[tuple[int, str]]:
    """(obra, competencia) com medicao com baixa: a obra existe na competencia, sem linha e sem o "Iniciar medicao"."""
    return {(cid, comp) for _, cid, comp in _baixadas(conn) if comp}


def em_andamento_sem_baixa(conn, hoje: datetime.date, obras: dict[int, dict] | None = None) -> list[dict]:
    """As linhas de `medicoes.linhas_em_andamento` sem as medicoes com baixa: o par medicao + reajuste em que uma esta'
    baixada vira a linha da outra, com o marco, os dias e o passo so' dela."""
    baixadas = com_baixa(conn)
    andamento = [m for m in medicoes.em_andamento(conn) if m["id"] not in baixadas]
    return medicoes.linhas_em_andamento(conn, hoje, obras, andamento)


def ultimas_competencias(conn, antes: str) -> dict[int, str]:
    """{obra: a competencia da ultima medicao (execucao ou projeto, enviada) antes de `antes`}: o "última em" da obra
    nao iniciada na Fila e no Mes. A obra sem nenhuma fica de fora ("sem medições")."""
    return {r[0]: r[1] for r in conn.execute(
        "SELECT contrato_id, MAX(competencia) FROM medicoes WHERE tipo IN ('execucao','projeto') "
        "AND estado NOT IN ('prevista','cancelada','desistida') AND competencia<? GROUP BY contrato_id", (antes,))}


def acao_na_lista(passo: int, estado: str, dias: int | None) -> str | None:
    """O ato da linha da lista: o de `acao`; com o faturamento parado ha' `DIAS_ANEXAR_NOTA` dias uteis ou mais,
    "anexar_nota" (quem opera anexa o PDF da nota que o faturamento ja' emitiu fora do sistema)."""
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


def _nome_na_lista(ms: list[dict]) -> str:
    """O nome da medicao na linha: "12ª medição", "12ª medição e reajuste", "Reajuste da 12ª medição" e
    "3ª medição de projeto" (os mesmos casos de `medicoes.titulo`)."""
    tipos, numero = {m["tipo"] for m in ms}, ms[0]["numero"]
    if tipos == {"reajuste"}:
        return f"Reajuste da {numero}ª medição"
    return f"{numero}ª medição" + (" e reajuste" if "reajuste" in tipos else " de projeto" if "projeto" in tipos else "")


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
    hoje = hoje or tempo.hoje_local()
    em_trabalho = diretoria._mes(hoje, -1)
    base = medicoes.resumo(conn, hoje, em_trabalho, com_siga=False)      # a lista nao mostra o SIGA
    todas = diretoria._medicoes(conn)
    de = {m["id"]: m for m in todas}
    passos_de = medicoes.passos_das_medicoes(conn)
    prazos = diretoria.prazos_do_orgao(todas, hoje)
    obras = medicoes._obras_com_contratante(conn)
    baixadas = com_baixa(conn)

    def enviada_em(m: dict) -> datetime.date | None:
        if m["protocolo_em"]:
            return medicoes._dia(m["protocolo_em"])
        return medicoes._dia(m["nota_emitida_em"]) if medicoes.PASSO_ENVIO_NOTA not in passos_de(m) else None

    def passo_de(m: dict) -> int:
        return medicoes.passo_do_estado(m["estado"], passos_de(m))

    def linha(ms: list[dict], passo: int, parada: dict | None) -> dict:
        # a medicao da vez na linha de medicao + reajuste: a menos adiantada, como na fila. Com a nota enviada tanto faz
        # qual foi recebida (a baixa nao muda a linha): vale a primeira, a de execucao
        m = min(ms, key=lambda m: min(passo_de(m), PASSO_PAGAMENTO))
        aberta = passo < PASSO_PAGAMENTO
        dias = [] if aberta else [d for d in map(enviada_em, ms) if d]
        do_passo, barra = _barra_da_lista(passos_de(m), passo)
        return {"contrato_id": m["contrato_id"], **nome_obra.repassar(m),
                "contratante": obras.get(m["contrato_id"], {}).get("contratante"),
                "medicao_id": ms[0]["id"], "medicao_ids": [x["id"] for x in ms],
                "medicao": _nome_na_lista(ms), "competencia": m["competencia"],
                "com_quem": com_quem(passo, m["estado"]) if aberta else None,
                "passo": do_passo, "passos": barra,
                "parada": {"dias_uteis": parada["dias_uteis"], "desde": parada["desde"],
                           "tom": tom_na_lista(parada["dias_uteis"])} if parada else None,
                "acao": acao_na_lista(passo, m["estado"], parada["dias_uteis"] if parada else None) if aberta else None,
                "nota_enviada_em": max(dias).isoformat() if dias else None, "ultima_competencia": None, **_comparar(ms)}

    abertas = []
    for x in em_andamento_sem_baixa(conn, hoje, obras):
        n = x["passo"]["numero"]
        if not x["competencia"] or x["competencia"][:4] < diretoria.ANO_INICIAL or n >= PASSO_PAGAMENTO:
            continue
        ms = [de[i] for i in x["medicao_ids"] if i not in baixadas]     # sai so' a baixada; a linha, se nao sobrar nada
        if not ms:
            continue
        x = {**x, "medicao_ids": [m["id"] for m in ms]}
        abertas.append(linha(ms, n, _parada_da_linha(x, ms, hoje, prazos)))
    # a linha do orgao leva o processo do SIGA (setor, dias sem movimentacao, sobrestado, lido em) ou `sem_processo`
    do_orgao = [x for x in abertas if x["com_quem"] == "orgao"]
    posicoes = (siga.posicao_das_medicoes(conn, [i for x in do_orgao for i in x["medicao_ids"]], hoje)
                if do_orgao and com_siga else {})
    for x in abertas:
        x["siga"] = siga_da_linha(posicoes, x["medicao_ids"]) if x["com_quem"] == "orgao" and com_siga else None
    # a obra ativa sem medicao na competencia em trabalho: com a Lotufo, para iniciar (a medicao com baixa conta como
    # existente: o `iniciar` do quadro nao a descarta)
    ultimas = ultimas_competencias(conn, em_trabalho)
    com_baixa_na = baixas_na(conn)
    for x in base["quadro"]:
        if not x["iniciar"] or (x["contrato_id"], em_trabalho) in com_baixa_na:
            continue
        tem = passos_de({"contrato_id": x["contrato_id"], "tipo": "execucao", "estado": "prevista", "planilha_enviada_em": None})
        do_passo, barra = _barra_da_lista(tem, PASSO_NAO_INICIADA)
        abertas.append({"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "contratante": x["contratante"],
                        "medicao_id": None, "medicao_ids": [], "medicao": None, "competencia": em_trabalho,
                        "com_quem": "lotufo", "passo": do_passo, "passos": barra, "parada": None,
                        "acao": "iniciar_medicao", "nota_enviada_em": None, "siga": None,
                        "ultima_competencia": ultimas.get(x["contrato_id"]), **_comparar([])})
    grupos = [{"com_quem": quem, "linhas": sorted((x for x in abertas if x["com_quem"] == quem), key=_na_fila)}
              for quem in COM_QUEM]

    # as concluidas no mes: a nota enviada no mes de hoje; a medicao e o reajuste de mesmo numero numa linha so' (a de
    # projeto, de numeracao propria, fica na dela)
    mes_de_hoje = hoje.isoformat()[:7]
    com_nota: dict[tuple, list[dict]] = {}
    for m in sorted((m for m in todas if passo_de(m) >= PASSO_PAGAMENTO and m["id"] not in baixadas),
                    key=lambda m: (medicoes._ORDEM_TIPO.index(m["tipo"]), m["id"])):
        com_nota.setdefault((m["contrato_id"], m["numero"], m["tipo"] == "projeto"), []).append(m)
    concluidas = [x for x in (linha(ms, PASSO_PAGAMENTO, None) for ms in com_nota.values())
                  if (x["nota_enviada_em"] or "")[:7] == mes_de_hoje]
    concluidas.sort(key=lambda x: (-datetime.date.fromisoformat(x["nota_enviada_em"]).toordinal(),
                                   medicoes._chave_nome(x["obra"]), x["contrato_id"], x["medicao_id"]))

    return {"hoje": hoje.isoformat(), "em_trabalho": em_trabalho, "obras": base["obras"],
            "limites": {"dias_alerta": DIAS_ALERTA_NA_LISTA, "dias_ruim": DIAS_RUIM_NA_LISTA,
                        "dias_anexar_nota": DIAS_ANEXAR_NOTA},
            "numeros": {"abertas": len(abertas), "com": {g["com_quem"]: len(g["linhas"]) for g in grupos},
                        "concluidas": len(concluidas)},
            "grupos": [g for g in grupos if g["linhas"]], "concluidas": concluidas}

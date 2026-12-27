"""O Em aberto do Financeiro (docs/adr/0023): o em aberto nota a nota, por contratante e pela data do protocolo. O
total, o subtotal de cada contratante e cada linha sao os de `fechamento.em_aberto`, a mesma conta do Fechamento, ao
centavo; a' parte, fora do total, a nota sem medicao ligada, o anterior a 2025 nota a nota e o que o RM deixou de
informar. Dados ficticios (os cenarios de test_fechamento), centavos impares."""
import datetime
import json

import pytest

from app import a_receber, api_medicoes, fechamento, feriados, fila_medicoes, financeiro_csv, sincronizacao_rm
from tests.test_fechamento import (CONSORCIO, EMPRESA, PAGO, SEM_ENVIO_DA_NOTA, _confere_soma, _emitir, _lancar_dois_anos,  # noqa: F401
                                   _propria, cenario, contratantes, exemplo, medir, nota)

HOJE = datetime.date(2026, 11, 18)
AGORA = datetime.datetime(2026, 11, 18, 15, 0, tzinfo=datetime.timezone.utc)
SO_DESTA_PAGINA = ("parada", "orgao_pagou_em", "processo")   # o que a linha leva alem da linha de `fechamento.em_aberto`
SO_DA_NOTA_SOLTA = "ligada_a_medicao_nao_enviada"            # a marca que a nota sem medicao leva alem da do Fechamento
PARADA = {"desde", "dias_uteis", "hoje", "situacao", "revisao"}


def _ler(c, **kw):
    return a_receber.a_receber(c, HOJE, agora=AGORA, **kw)


def _linhas(r):
    return [linha for g in r["contratantes"] for linha in g["linhas"]]


def _grupo(r, nome):
    return next(g for g in r["contratantes"] if g["contratante"] == nome)


def _em_aberto_do_contratante(f, nome, chave, ano):
    """O em aberto da linha do Fechamento com o mesmo par (nome, chave) do grupo (issue #864)."""
    return next((g["em_aberto_centavos"] for g in f["por_contratante"][ano]
                 if (g["contratante"], g["contratante_chave"]) == (nome, chave)), 0)


def _chave_da_linha(e):
    return (e["medicao_id"], e["tipo_aberto"], e["nota_id"] or 0)


def _sem(e, chaves):
    return {k: v for k, v in e.items() if k not in chaves}


def _confere_com_o_fechamento(r, f):
    """O total, o de cada ano, o de cada contratante e cada linha fecham com o Fechamento, ao centavo, e o que fica a'
    parte e' o mesmo."""
    assert r["em_aberto_centavos"] == sum(f["por_ano"][a]["em_aberto_centavos"] for a in f["anos"])
    assert r["por_ano"] == {a: f["por_ano"][a]["em_aberto_centavos"] for a in f["anos"]}
    for g in r["contratantes"]:
        assert g["por_ano"] == {a: _em_aberto_do_contratante(f, g["contratante"], g["chave"], a) for a in f["anos"]}, g["contratante"]
        assert g["em_aberto_centavos"] == sum(g["por_ano"].values()) == sum(e["valor_centavos"] for e in g["linhas"])
        assert g["quantidade"] == len(g["linhas"])
        ap = g["a_parte"]
        assert ap["notas_sem_medicao_centavos"] == sum(e["valor_centavos"] for e in ap["notas_sem_medicao"])
        assert ap["anteriores_centavos"] == sum(e["valor_centavos"] for e in ap["anteriores"])
        # dentro do contratante, pela data do protocolo (sem ela, a da emissao da nota), a mais antiga primeiro
        datas = [e["protocolo_em"] or e["emitida_em"] or "9999" for e in g["linhas"]]
        assert datas == sorted(datas)
    # as linhas sao as do Fechamento, nenhuma a mais nem a menos, com os mesmos campos e valores
    linhas = sorted((_sem(e, SO_DESTA_PAGINA) for e in _linhas(r)), key=_chave_da_linha)
    assert linhas == sorted(f["em_aberto"], key=_chave_da_linha)
    assert r["quantidade"] == len(f["em_aberto"])
    # a' parte, fora do total: as mesmas do Fechamento, e o de cima e' a soma dos grupos
    ap = r["a_parte"]
    assert (len(ap["anteriores"]), ap["anteriores_centavos"]) == (f["em_aberto_anteriores"]["quantidade"],
                                                                   f["em_aberto_anteriores"]["valor_centavos"])
    assert ap["notas_sem_medicao_centavos"] == f["notas_sem_medicao"]["em_aberto_centavos"]
    assert [_sem(n, (SO_DA_NOTA_SOLTA,)) for n in ap["notas_sem_medicao"]] == f["notas_sem_medicao"]["em_aberto"]
    assert all(isinstance(n[SO_DA_NOTA_SOLTA], bool) for n in ap["notas_sem_medicao"])
    assert sorted(n["nota_id"] for g in r["contratantes"] for n in g["a_parte"]["notas_sem_medicao"]) == sorted(
        n["nota_id"] for n in ap["notas_sem_medicao"])
    assert ap["anteriores_centavos"] == sum(g["a_parte"]["anteriores_centavos"] for g in r["contratantes"])
    sem = sum(f["por_ano"][a]["sem_atualizacao_centavos"] for a in f["anos"])
    assert sem <= ((ap["sem_atualizacao"] or {}).get("valor_centavos") or 0)
    # o grupo com chave antes do sem chave; em cada parte, o maior em aberto primeiro
    chaves = [g["chave"] is None for g in r["contratantes"]]
    assert chaves == sorted(chaves)
    for sem_chave in (False, True):
        valores = [g["em_aberto_centavos"] for g in r["contratantes"] if (g["chave"] is None) == sem_chave]
        assert valores == sorted(valores, reverse=True)
    assert len({(g["contratante"], g["chave"]) for g in r["contratantes"]}) == len(r["contratantes"])
    for a in f["anos"]:
        for g in f["por_contratante"][a]:
            if g["em_aberto_centavos"]:
                par = (g["contratante"], g["contratante_chave"])
                assert next(x for x in r["contratantes"] if (x["contratante"], x["chave"]) == par)["por_ano"][a] == g["em_aberto_centavos"]


def test_total_subtotal_e_linhas_sao_os_do_fechamento_com_consorcio_e_nota_partilhada(contratantes):
    """A SINFRA de duas superintendencias e' um contratante so'; a fatura do consorcio em tres parcelas entra pela cota
    da soma; a fatura partilhada entre obras de dois contratantes entra em cada um pela parte dele, uma vez; a paga em
    parte, pelo que falta; a medicao sem nota, pelo valor dela; e o que e' de antes de 2025 fica a' parte, nota a nota,
    no contratante da obra."""
    c, ids = contratantes
    m = _lancar_dois_anos(c, ids)
    r = _ler(c)
    f = fechamento.fechamento(c, HOJE)
    _confere_com_o_fechamento(r, f)
    assert r["total_a_receber_liberado"] is True and r["anos"] == ["2025", "2026"] and r["obra"] is None
    assert [(g["contratante"], g["chave"], g["quantidade"], g["em_aberto_centavos"]) for g in r["contratantes"]] == [
        ("SINFRA", "sinfra", 3, 1_200_002), ("Secretaria X", "orgao-x", 3, 234_992), ("Companhia Y", "companhia-y", 0, 0)]
    assert r["em_aberto_centavos"] == 1_434_994 and r["por_ano"] == {"2025": 0, "2026": 1_434_994}
    partilhada = [(e["medicao_id"], e["valor_centavos"]) for e in _linhas(r) if e["nota_id"] == m["partilhada"]]
    assert sorted(partilhada) == sorted([(m["reajuste"], 200_001), (m["hospital"], 99_991)])
    secretaria = [(e["obra"], e["tipo_aberto"], e["valor_centavos"], e["paga_em_parte"]) for e in _grupo(r, "Secretaria X")["linhas"]]
    assert secretaria == [("Hospital", "nota", 99_991, False), ("Escola", "nota", 65_000, True), ("Escola", "sem_nota", 70_001, False)]
    # a paga em parte leva o valor da nota inteira, para a tela dizer "da nota de R$ ..."
    escola = next(e for e in _grupo(r, "Secretaria X")["linhas"] if e["paga_em_parte"])
    assert escola["nota_valor_centavos"] == 500_000
    # o anterior a 2025 (a Escola de 2024) fica a' parte no contratante dela, fora do total, nota a nota
    anteriores = _grupo(r, "Secretaria X")["a_parte"]["anteriores"]
    assert [(e["competencia"], e["valor_centavos"], e["tipo_aberto"]) for e in anteriores] == [("2024-11", 50_000, "nota")]
    assert _grupo(r, "SINFRA")["a_parte"]["anteriores"] == []


def test_nota_partilhada_paga_em_parte_reparte_a_falta_com_residuo_e_continua_fechando(contratantes):
    c, ids = contratantes
    m = _lancar_dois_anos(c, ids)
    c.execute("UPDATE baixas SET valor_baixado_centavos=valor_original_centavos-200001, status_lan=4, data_baixa='2026-07-01' "
              "WHERE nota_id=?", (m["partilhada"],))
    c.commit()
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    assert sorted((e["medicao_id"], e["valor_centavos"], e["paga_em_parte"]) for e in _linhas(r) if e["nota_id"] == m["partilhada"]) == sorted(
        [(m["reajuste"], 57_143, True), (m["hospital"], 28_569, True)])


def test_consorcio_com_a_nota_da_empresa_e_a_fatura_ligadas_conta_uma_vez(exemplo):
    c, k = exemplo
    m1 = medir(c, k, 1, "2026-03", "protocolada", 2_000_001, aprovado=2_000_001, protocolo="2026-04-10")
    nota(c, 2_400_003, [m1], coligada=CONSORCIO, titulos=PAGO(2_232_003))
    da_empresa = nota(c, 1_000_001, [m1], coligada=EMPRESA, centro="5.001.001")
    propria = medir(c, _propria(c), 1, "2026-03", "protocolada", 700_001, aprovado=700_001, protocolo="2026-04-12")
    nota(c, 700_001, [propria], titulos=PAGO(650_001))
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    assert [(e["medicao_id"], e["tipo_aberto"], e["numero"], e["valor_centavos"]) for e in _linhas(r)] == [
        (m1, "nota", da_empresa, 1_000_001)]


def test_repasse_sem_baixa_fica_no_contratante_com_a_data_em_que_o_orgao_pagou(exemplo):
    """Na medicao que o orgao ja' pagou (recebida), a nota da empresa ao consorcio sem baixa e' repasse sem baixa: entra
    no total, sem tempo parado com o orgao, e com a data do recebimento (nula na recebida sem data)."""
    c, k = exemplo
    paga = medir(c, k, 2, "2026-09", "recebida", 1_200_003, aprovado=1_200_003, protocolo="2026-10-03")
    c.execute("UPDATE medicoes SET recebida_em='2026-11-04' WHERE id=?", (paga,)); c.commit()
    n1 = nota(c, 600_002, [paga], coligada=EMPRESA, centro="5.001.001", titulos=[(558_001, 0, 0)])
    sem_data = medir(c, k, 3, "2026-09", "recebida", 400_001, aprovado=400_001, protocolo="2026-10-05")
    n2 = nota(c, 200_001, [sem_data], coligada=EMPRESA, centro="5.001.001")
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    assert [(e["numero"], e["tipo_aberto"], e["valor_centavos"], e["parada"], e["orgao_pagou_em"]) for e in _linhas(r)] == [
        (n1, "repasse", 600_002, None, "2026-11-04"), (n2, "repasse", 200_001, None, None)]


def _da_pagina(c):
    """O Em aberto que a pagina de cada medicao recebe (a rota da lista da obra), por medicao."""
    return {m["id"]: m["em_aberto"] for (cid,) in c.execute("SELECT id FROM contratos").fetchall()
            for m in api_medicoes.listar(cid, usuario={"id": 1, "perfil": "diretoria"}, conn=c)}


def _confere_com_a_pagina(c, r):
    """As duas rotas para as mesmas medicoes: na pagina, a soma das linhas do Financeiro da medicao e da metade do par."""
    por_medicao = {}
    for e in _linhas(r) + r["a_parte"]["anteriores"]:
        por_medicao[e["medicao_id"]] = por_medicao.get(e["medicao_id"], 0) + e["valor_centavos"]
    pagina = _da_pagina(c)
    for mid, d in pagina.items():
        par = [i for i in (mid, sincronizacao_rm._irma_valida(c, mid)) if i is not None]
        assert ((d or {}).get("valor_centavos") or 0) == sum(por_medicao.get(i, 0) for i in par), mid
    assert por_medicao.keys() <= {mid for mid, d in pagina.items() if d}
    return pagina


def test_pagina_da_medicao_mostra_o_mesmo_em_aberto_do_financeiro(contratantes):
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    pagina = _confere_com_a_pagina(c, _ler(c))
    assert [d["sem_nota_centavos"] for d in pagina.values() if d and d["sem_nota_centavos"]] == [70_001]


def test_pagina_da_medicao_recebida_mostra_o_repasse_que_falta(exemplo):
    """O orgao pagou o consorcio, e a nota da empresa segue sem baixa: falta o repasse, e a pagina dizia zero. A recebida a'
    mao em obra propria, com o titulo ainda aberto no RM, continua sem nada em aberto, como no Financeiro."""
    c, k = exemplo
    paga = medir(c, k, 2, "2026-09", "recebida", 1_200_003, aprovado=1_200_003, protocolo="2026-10-03")
    nota(c, 600_002, [paga], coligada=EMPRESA, centro="5.001.001", titulos=[(558_001, 0, 0)])
    a_mao = medir(c, _propria(c), 1, "2026-03", "recebida", 700_001, aprovado=700_001, protocolo="2026-04-12")
    nota(c, 700_001, [a_mao], titulos=[(650_001, 0, 0)])
    pagina = _confere_com_a_pagina(c, _ler(c))
    assert (pagina[paga]["valor_centavos"], pagina[paga]["repasse_centavos"]) == (600_002, 600_002)
    assert pagina[a_mao]["valor_centavos"] == 0


def test_abrir_a_medicao_nao_le_os_titulos_das_notas_das_outras_obras(contratantes, monkeypatch):
    """A lista de medicoes da obra leva o Em aberto de cada uma, e lia para isso os titulos do RM de todas as notas do sistema,
    com a base do Fechamento montada duas vezes: abrir uma medicao ficava mais lento a cada nota de outra obra."""
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    cid = ids["Escola"]
    da_obra = {r[0] for r in c.execute("SELECT a.nota_id FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id "
                                       "WHERE m.contrato_id=? AND a.desfeita_em IS NULL", (cid,))}
    todas = {r[0] for r in c.execute("SELECT nota_id FROM nf_alocacoes WHERE desfeita_em IS NULL")}
    lidas, bases, no_rm, ler = [], [], fechamento._no_rm, fechamento._ler_medicoes
    monkeypatch.setattr(fechamento, "_no_rm", lambda conn, n: lidas.append(n) or no_rm(conn, n))
    monkeypatch.setattr(fechamento, "_ler_medicoes", lambda conn: bases.append(1) or ler(conn))
    api_medicoes.listar(cid, None, c)
    assert da_obra < todas and set(lidas) <= da_obra
    assert len(bases) == 1


def _recebidas(c, cid, numero, dias):
    """Medicoes recebidas, cada uma `dias[i]` dias depois do protocolo: a amostra que antes dava o prazo do orgao."""
    for i, d in enumerate(dias):
        protocolo = datetime.date(2026, 6, 1) + datetime.timedelta(days=7 * i)
        mid = medir(c, cid, numero + i, "2026-05", "recebida", 100_001, aprovado=100_001, protocolo=protocolo.isoformat())
        c.execute("UPDATE medicoes SET recebida_em=? WHERE id=?", ((protocolo + datetime.timedelta(days=d)).isoformat(), mid))
    c.commit()


def test_tempo_parado_desde_o_protocolo_sem_atraso_nem_prazo_do_orgao(contratantes):
    """Decisao do dono de 03/12/2026: o Em aberto nao fala de atraso. O tempo parado e' so' os dias uteis desde o
    primeiro protocolo; o protocolo de hoje e' feito, o resto em andamento, mesmo com uma amostra de recebimentos que
    antes dava prazo ao orgao. Nem o grupo nem a linha levam prazo, data esperada ou contagem de atrasadas. A leitura e'
    a da fila de Medicoes para a mesma medicao."""
    c, ids = contratantes
    _recebidas(c, ids["Escola"], 50, [10, 20, 30, 40, 50])
    antiga = medir(c, ids["Escola"], 1, "2026-08", "protocolada", 300_001, aprovado=300_001, protocolo="2026-09-01")
    nota(c, 300_001, [antiga], emissao="2026-08-25")
    recente = medir(c, ids["Hospital"], 1, "2026-10", "protocolada", 300_003, aprovado=300_003, protocolo="2026-11-10")
    nota(c, 300_003, [recente], coligada=12, emissao="2026-11-05")
    hoje = medir(c, ids["Escola"], 2, "2026-10", "protocolada", 70_001, protocolo=HOJE.isoformat())
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    secretaria = _grupo(r, "Secretaria X")
    assert not {"prazo_orgao_dias", "alem_do_prazo"} & (set(secretaria) | set(r))
    p = {e["medicao_id"]: e["parada"] for e in _linhas(r)}
    assert p[antiga] == {"desde": "2026-09-01", "dias_uteis": feriados.dias_uteis_entre(datetime.date(2026, 9, 1), HOJE),
                         "hoje": False, "situacao": "andamento", "revisao": None}
    assert all(set(x) == PARADA for x in p.values())
    assert p[recente]["situacao"] == "andamento"
    assert (p[hoje]["situacao"], p[hoje]["hoje"], p[hoje]["dias_uteis"]) == ("feito", True, 0)
    da_fila = fila_medicoes.paradas(c, HOJE)
    assert all(p[mid] == da_fila[mid] for mid in (antiga, recente, hoje))
    assert [e["medicao_id"] for e in secretaria["linhas"]] == [antiga, recente, hoje]


def test_pagamento_nunca_e_critico_na_fila_nem_no_resumo(contratantes):
    """O passo Pagamento da fila de Medicoes e do Resumo das medicoes: nunca critico, por mais dias que passem; a
    contagem da fila nao tem mais "alem do prazo". Os outros passos continuam com os limites do SIGA."""
    from app import resumo_medicoes
    c, ids = contratantes
    _recebidas(c, ids["Escola"], 50, [10, 20, 30, 40, 50])
    velha = medir(c, ids["Escola"], 1, "2026-03", "protocolada", 300_001, aprovado=300_001, protocolo="2026-04-01")
    p = fila_medicoes.paradas(c, HOJE)[velha]
    assert p["dias_uteis"] > 100 and p["situacao"] == "andamento" and set(p) == PARADA
    contagem = fila_medicoes._contagem([{"parada": p}])
    assert contagem == {"quantidade": 1, "criticas": 0, "breves": 0}
    assert fila_medicoes._parada(datetime.date(2026, 10, 1), HOJE, fila_medicoes.PASSO_PAGAMENTO - 1)["situacao"] == "critico"
    rdm = [x for g in resumo_medicoes.resumo(c, HOJE, "2026-03")["grupos"] for x in g["linhas"]]
    assert next(x for x in rdm if velha in x["medicao_ids"])["parada"] == p


def _protocolar_de_novo(c, mid, dia, desfeito=False):
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, desfeita_em) VALUES (?, ?, 'manual', ?)",
              (mid, dia, "2026-11-01 10:00:00" if desfeito else None))
    c.commit()


def test_reapresentada_e_par_em_datas_diferentes_tem_os_mesmos_dias_em_todas_as_telas(contratantes):
    """Issue #914: a medicao com a nota protocolada mais de uma vez conta os dias do PRIMEIRO protocolo no Em aberto, na
    fila de Medicoes e no Resumo das medicoes, e leva a revisao. O par medicao + reajuste protocolado em dias
    diferentes vira duas linhas na fila e no Resumo, cada uma com os proprios dias, como no Em aberto."""
    from app import medicoes, resumo_medicoes
    c, ids = contratantes
    reapresentada = medir(c, ids["Escola"], 2, "2026-10", "protocolada", 300_001, aprovado=300_001, protocolo="2026-10-01")
    _protocolar_de_novo(c, reapresentada, "2026-10-20")
    _protocolar_de_novo(c, reapresentada, "2026-10-20")              # o mesmo envio registrado duas vezes: nao conta
    _protocolar_de_novo(c, reapresentada, "2026-11-05", desfeito=True)
    execucao = medir(c, ids["Escola"], 3, "2026-10", "protocolada", 200_003, aprovado=200_003, protocolo="2026-10-05")
    reajuste = medir(c, ids["Escola"], 3, "2026-10", "protocolada", 1_001, aprovado=1_001, tipo="reajuste",
                     protocolo="2026-10-15")
    unico = medir(c, ids["Escola"], 4, "2026-10", "protocolada", 70_001, protocolo="2026-10-20")
    _protocolar_de_novo(c, unico, "2026-10-20")

    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    em_aberto = {e["medicao_id"]: e["parada"] for e in _linhas(r)}
    p = em_aberto[reapresentada]
    assert (p["desde"], p["situacao"]) == ("2026-10-01", "andamento")
    assert p["dias_uteis"] == feriados.dias_uteis_entre(datetime.date(2026, 10, 1), HOJE)
    assert p["revisao"] == {"primeiro_protocolo_em": "2026-10-01", "reapresentacoes": 1, "ultimo_envio_em": "2026-10-20"}
    assert em_aberto[unico]["revisao"] is None and em_aberto[execucao]["revisao"] is None
    assert medicoes.detalhe(c, reapresentada)["revisao"] == p["revisao"] and medicoes.detalhe(c, unico)["revisao"] is None
    assert (em_aberto[execucao]["desde"], em_aberto[reajuste]["desde"]) == ("2026-10-05", "2026-10-15")
    assert all(fila_medicoes.paradas(c, HOJE)[mid] == em_aberto[mid] for mid in em_aberto)
    fila = [x for g in fila_medicoes.fila(c, HOJE, "2026-10")["grupos"] for x in g["linhas"]]
    assert {tuple(x["medicao_ids"]) for x in fila} >= {(reapresentada,), (execucao,), (reajuste,), (unico,)}
    assert all(x["parada"] == em_aberto[i] for x in fila for i in x["medicao_ids"] if i in em_aberto)
    rdm = [x for g in resumo_medicoes.resumo(c, HOJE, "2026-10")["grupos"] for x in g["linhas"]]
    da_reapresentada = next(x for x in rdm if x["medicao_ids"] == [reapresentada])
    assert da_reapresentada["parada"] == p
    assert next(e for e in da_reapresentada["etapas"] if e["etapa"] == "protocolado")["data"] == "2026-10-01"
    assert [x["medicao_ids"] for x in rdm if execucao in x["medicao_ids"] or reajuste in x["medicao_ids"]] == [[execucao], [reajuste]]


def test_obra_sem_o_passo_envio_da_nota_conta_da_emissao_da_nota(exemplo):
    c, _ = exemplo
    p = _propria(c)
    c.execute("UPDATE contratos SET passos_medicao=? WHERE id=?", (SEM_ENVIO_DA_NOTA, p))
    a = medir(c, p, 1, "2026-08", "nota_emitida", 500_001, aprovado=500_001)
    _emitir(c, a, "2026-09-01")
    n1 = nota(c, 500_001, [a], coligada=EMPRESA, emissao="2026-09-01")
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    [e] = _linhas(r)
    assert (e["numero"], e["protocolo_em"], e["emitida_em"], e["valor_centavos"]) == (n1, None, "2026-09-01", 500_001)
    assert (e["parada"]["desde"], e["parada"]["situacao"]) == ("2026-09-01", "andamento")


def test_nota_sem_medicao_e_anterior_a_2025_ficam_a_parte_no_contratante_da_obra(cenario):
    """A nota em aberto no RM sem medicao ligada e o em aberto de antes de 2025 nao entram no total: ficam a' parte, no
    contratante da obra (a nota, pela obra do centro de custo; no consorcio sem centro, pela coligada)."""
    c, ids = cenario
    a = nota(c, 400_001, centro="9.001.001", emissao="2026-02-01")
    k = nota(c, 600_001, coligada=12, emissao="2025-10-01")                     # consorcio: 50% = 300.001
    nota(c, 123_457, centro="9.001.001", emissao="2025-11-01", titulos=PAGO(111_111))     # paga: fora
    velha = medir(c, ids["propria"], 1, "2024-11", "protocolada", 50_000, protocolo="2025-01-10")
    nota(c, 50_000, [velha])
    mid = medir(c, ids["propria"], 4, "2026-05", "protocolada", 250_001, aprovado=250_001, protocolo="2026-06-01")
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    [g] = r["contratantes"]
    assert (g["contratante"], g["em_aberto_centavos"], [e["medicao_id"] for e in g["linhas"]]) == ("Secretaria X", 250_001, [mid])
    ap = g["a_parte"]
    assert [(n["numero"], n["valor_centavos"]) for n in ap["notas_sem_medicao"]] == [(k, 300_001), (a, 400_001)]
    assert ap["notas_sem_medicao_centavos"] == r["a_parte"]["notas_sem_medicao_centavos"] == 700_002
    assert [(e["medicao_id"], e["valor_centavos"]) for e in ap["anteriores"]] == [(velha, 50_000)]
    assert ap["anteriores_centavos"] == r["a_parte"]["anteriores_centavos"] == 50_000
    assert ap["sem_atualizacao"] is None
    assert r["em_aberto_centavos"] == 250_001


def test_nota_ligada_a_medicao_ainda_nao_enviada_ganha_a_marca_e_o_total_nao_muda(cenario):
    """Decisao do dono de 19/11/2026: a nota sem medicao ligada a medicao prevista (ou com a planilha/carta so' gerada)
    leva a marca. So' a marca: a lista, o subtotal a' parte, o total e o Fechamento sao os de antes do vinculo."""
    c, ids = cenario
    prevista = medir(c, ids["propria"], 5, "2026-09", "prevista", 0)
    gerada = medir(c, ids["propria"], 6, "2026-10", "planilha_gerada", 0)
    cancelada = medir(c, ids["propria"], 7, "2026-08", "cancelada", 0)
    p = nota(c, 210_001, centro="9.001.001", emissao="2026-09-15")
    g_ = nota(c, 320_003, centro="9.001.001", emissao="2026-10-15")
    x = nota(c, 130_005, centro="9.001.001", emissao="2026-08-15")
    solta = nota(c, 40_007, centro="9.001.001", emissao="2026-07-15")
    mid = medir(c, ids["propria"], 4, "2026-05", "protocolada", 250_001, aprovado=250_001, protocolo="2026-06-01")
    nota(c, 250_001, [mid])
    antes = _ler(c)
    f_antes = fechamento.fechamento(c, HOJE)
    assert all(not n[SO_DA_NOTA_SOLTA] for n in antes["a_parte"]["notas_sem_medicao"])
    for numero, m in ((p, prevista), (g_, gerada), (x, cancelada)):
        nid = c.execute("SELECT id FROM notas_fiscais WHERE idmov=?", (int(numero),)).fetchone()[0]
        c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) "
                  "VALUES (?, ?, 0, 'manual', 't')", (m, nid))
    c.commit()
    depois = _ler(c)
    _confere_com_o_fechamento(depois, fechamento.fechamento(c, HOJE))
    marcas = {p: True, g_: True, x: False, solta: False}
    assert {n["numero"]: n[SO_DA_NOTA_SOLTA] for n in depois["a_parte"]["notas_sem_medicao"]} == marcas
    [g] = depois["contratantes"]
    assert {n["numero"]: n[SO_DA_NOTA_SOLTA] for n in g["a_parte"]["notas_sem_medicao"]} == marcas
    assert depois["em_aberto_centavos"] == antes["em_aberto_centavos"] == 250_001
    assert depois["a_parte"]["notas_sem_medicao_centavos"] == antes["a_parte"]["notas_sem_medicao_centavos"] == 700_016
    assert [(n["nota_id"], n["valor_centavos"]) for n in depois["a_parte"]["notas_sem_medicao"]] == [
        (n["nota_id"], n["valor_centavos"]) for n in antes["a_parte"]["notas_sem_medicao"]]
    assert fechamento.fechamento(c, HOJE) == f_antes


def _ver_pelo_rm(c, numero, visto):
    c.execute("UPDATE notas_fiscais SET ultimo_visto_em=? WHERE idmov=?", (visto, int(numero)))
    c.commit()


def test_nota_que_o_rm_deixou_de_informar_sai_do_total_e_do_mes_do_fechamento(cenario):
    """docs/adr/0023: a nota que o RM deixou de informar (`diretoria.sem_atualizacao_do_rm`) sai do total do Em aberto e
    do em aberto do mes do Fechamento, nos dois ao mesmo tempo, e fica a' parte somada, com o dia mais antigo. No mes,
    protocolado - recebido continua fechando: em aberto + sem atualizacao. Vale para a nota sem medicao tambem."""
    c, ids = cenario
    presa = medir(c, ids["propria"], 2, "2025-04", "protocolada", 80_003, aprovado=80_003, protocolo="2025-05-02")
    n_presa = nota(c, 80_003, [presa], emissao="2025-04-28")
    viva = medir(c, ids["propria"], 3, "2026-06", "protocolada", 90_001, aprovado=90_001, protocolo="2026-07-01")
    n_viva = nota(c, 90_001, [viva], emissao="2026-06-25")
    solta = nota(c, 10_001, centro="9.001.001", emissao="2025-03-01")
    _ver_pelo_rm(c, n_viva, "2026-11-18 10:00:00")
    _ver_pelo_rm(c, n_presa, "2026-09-03 12:00:00")
    _ver_pelo_rm(c, solta, "2026-08-10 12:00:00")
    r = _ler(c)
    f = fechamento.fechamento(c, HOJE)
    _confere_com_o_fechamento(r, f)
    assert [e["medicao_id"] for e in _linhas(r)] == [viva]
    assert r["em_aberto_centavos"] == 90_001
    s = r["a_parte"]["sem_atualizacao"]
    assert (s["desde"], s["valor_centavos"], s["quantidade"]) == ("2026-08-10", 90_004, 2)
    assert {e["nota_id"] is not None for e in s["linhas"]} == {True}
    assert r["a_parte"]["notas_sem_medicao"] == []
    abril = next(m for m in f["meses"] if m["competencia"] == "2025-04")
    assert (abril["em_aberto_centavos"], abril["sem_atualizacao_centavos"]) == (0, 80_003)
    assert abril["protocolado_centavos"] - abril["recebido_centavos"] == abril["em_aberto_centavos"] + abril["sem_atualizacao_centavos"]
    [md] = abril["obras"][0]["medicoes"]
    assert md["notas"][0]["sem_atualizacao_desde"] == "2026-09-03"
    # revisao de dinheiro (04/12/2026): a medicao tem a situacao propria, e na nota o em aberto e o sem atualizacao
    # ficam separados; todas as somas fecham (protocolado - recebido = (a) + (a') + sem atualizacao)
    assert md["situacao"] == "sem_atualizacao"
    assert (md["em_aberto_centavos"], md["sem_atualizacao_centavos"]) == (0, 80_003)
    assert (md["notas"][0]["em_aberto_centavos"], md["notas"][0]["sem_atualizacao_centavos"]) == (0, 80_003)
    _confere_soma(f)
    # o CSV do Fechamento: a situacao com o dia e a coluna do sem atualizacao
    [linha] = [x for x in financeiro_csv.linhas_fechamento(f, "2025", financeiro_csv.contratantes_das_obras(c))
               if x[0] == "04/2025"]
    assert (linha[5], linha[10], linha[11]) == ("Sem atualização do RM desde 03/09/2026", 0, 80_003)
    # a funcao unica: o total e as partes, sem a trava
    partes = fechamento.em_aberto(c)
    assert sum(e["valor_centavos"] for e in partes["total"]) == 90_001
    assert sorted(e["valor_centavos"] for e in partes["sem_atualizacao"]) == [10_001, 80_003]
    assert fechamento.em_aberto_por_obra(c) == {ids["propria"]: 90_001}
    # a pagina da medicao separa do mesmo jeito
    pagina = _confere_com_a_pagina(c, r)
    assert (pagina[presa]["valor_centavos"], pagina[presa]["sem_atualizacao_centavos"], pagina[presa]["sem_atualizacao_desde"]) == (
        0, 80_003, "2026-09-03")


def test_competencia_de_2027_entra_no_total_com_o_relogio_em_2027(cenario):
    """Revisao de dinheiro (04/12/2026): os anos nao sao fixos. Com o relogio em 2027, a medicao protocolada de 2027-01
    entra no total do Em aberto, no ano 2027 do Fechamento e no CSV; e a competencia de um ano a' frente do relogio
    tambem conta (nunca some do total por causa do ano)."""
    c, ids = cenario
    jan = medir(c, ids["propria"], 4, "2027-01", "protocolada", 70_001, aprovado=70_001, protocolo="2027-02-01")
    nota(c, 70_001, [jan], emissao="2027-01-28")
    hoje = datetime.date(2027, 2, 10)
    f = fechamento.fechamento(c, hoje)
    assert f["anos"] == ["2025", "2026", "2027"]
    assert f["por_ano"]["2027"]["em_aberto_centavos"] == 70_001
    assert f["competencia_atual"] == "2027-01"
    _confere_soma(f)
    r = a_receber.a_receber(c, hoje, agora=AGORA)
    _confere_com_o_fechamento(r, f)
    assert r["anos"] == ["2025", "2026", "2027"] and r["por_ano"]["2027"] == 70_001
    assert jan in {e["medicao_id"] for e in _linhas(r)}
    assert sum(e["valor_centavos"] for e in fechamento.em_aberto(c)["total"]) == r["em_aberto_centavos"]
    assert [x[0] for x in financeiro_csv.linhas_fechamento(f, "2027", financeiro_csv.contratantes_das_obras(c))] == ["01/2027"]
    # com o relogio ainda em 2026, a competencia de 2027 nao some: o ano dela entra na pagina
    antes = a_receber.a_receber(c, datetime.date(2026, 12, 4), agora=AGORA)
    assert antes["anos"][-1] == "2027" and antes["por_ano"]["2027"] == 70_001
    assert fechamento.fechamento(c, datetime.date(2026, 12, 4))["anos"] == ["2025", "2026", "2027"]
    assert fechamento.anos(datetime.date(2026, 12, 4)) == ("2025", "2026")


def _nota_solta_na_escola(c, ids):
    c.execute("UPDATE contratos SET centro_custo_rm='7.001.001' WHERE id=?", (ids["Escola"],))
    c.commit()
    return nota(c, 40_001, centro="7.001.001", emissao="2026-02-01")


def test_filtro_por_obra_recorta_tudo_e_fecha_com_a_obra_no_fechamento(contratantes):
    """`?obra=`: o total, as linhas, o subtotal e o que fica a' parte so' daquela obra, calculados no servidor; o grupo
    e' o contratante dela, mesmo sem nada em aberto. A soma das obras e' o total de todas."""
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    _nota_solta_na_escola(c, ids)
    todas = _ler(c)
    por_obra = fechamento.em_aberto_por_obra(c)
    soma = 0
    for nome, cid in ids.items():
        r = _ler(c, contrato_id=cid)
        assert r["obra"]["contrato_id"] == cid and r["obra"]["obra"] == nome
        assert {e["contrato_id"] for e in _linhas(r)} <= {cid}
        assert r["em_aberto_centavos"] == por_obra.get(cid, 0) == sum(g["em_aberto_centavos"] for g in r["contratantes"])
        assert all(n["contrato_id"] == cid for n in r["a_parte"]["notas_sem_medicao"] + r["a_parte"]["anteriores"])
        assert len(r["contratantes"]) == 1
        soma += r["em_aberto_centavos"]
    assert soma == todas["em_aberto_centavos"]
    escola = _ler(c, contrato_id=ids["Escola"])
    assert escola["a_parte"]["notas_sem_medicao_centavos"] == 40_001
    assert escola["a_parte"]["anteriores_centavos"] == 50_000 and escola["contratantes"][0]["contratante"] == "Secretaria X"
    with pytest.raises(a_receber.ObraDesconhecida):
        _ler(c, contrato_id=999_999)


def test_numero_do_processo_na_linha(contratantes):
    """A linha leva o numero que identifica a cobranca no orgao: o processo do protocolo da nota (o mais novo com
    numero); senao o da planilha/carta; senao o do SIGA; senao o oficio. O protocolo desfeito nao conta."""
    c, ids = contratantes
    a = medir(c, ids["Escola"], 1, "2026-05", "protocolada", 10_001, protocolo="2026-06-01")
    b = medir(c, ids["Escola"], 2, "2026-05", "protocolada", 10_003, protocolo="2026-06-02")
    d = medir(c, ids["Escola"], 3, "2026-05", "protocolada", 10_005, protocolo="2026-06-03")
    e = medir(c, ids["Escola"], 4, "2026-05", "protocolada", 10_007, protocolo="2026-06-04")
    nada = medir(c, ids["Escola"], 5, "2026-05", "protocolada", 10_009, protocolo="2026-06-05")
    c.execute("UPDATE medicao_protocolos SET numero_processo='PROC-1/2026', numero_oficio='OF-1' WHERE medicao_id=?", (a,))
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, desfeita_em) "
              "VALUES (?, '2026-06-09', 'DESFEITO', 'manual', '2026-06-10')", (a,))
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, etapa) "
              "VALUES (?, '2026-05-02', 'SIGA-PLAN-7', 'manual', 'planilha')", (b,))
    c.execute("INSERT INTO siga_processos (numero, medicao_id) VALUES ('ORGAO-PRO-2026/00001', ?)", (d,))
    c.execute("UPDATE medicao_protocolos SET numero_oficio='OF-9/2026' WHERE medicao_id=?", (e,))
    c.commit()
    proc = {x["medicao_id"]: x["processo"] for x in _linhas(_ler(c))}
    assert proc == {a: {"tipo": "processo", "numero": "PROC-1/2026"}, b: {"tipo": "processo", "numero": "SIGA-PLAN-7"},
                    d: {"tipo": "processo", "numero": "ORGAO-PRO-2026/00001"}, e: {"tipo": "oficio", "numero": "OF-9/2026"},
                    nada: None}


def test_par_sugerido_so_com_uma_nota_e_uma_medicao_sem_nota_na_obra(cenario):
    """Docs/adr/0005: o par nota sem medicao x medicao sem nota e' so' sugestao, e so' quando a obra tem exatamente uma
    de cada; com duas notas soltas, nada. A nota ligada a medicao nao enviada nao entra. Nada se liga."""
    c, ids = cenario
    sem_nota = medir(c, ids["propria"], 4, "2026-05", "protocolada", 250_001, aprovado=250_001, protocolo="2026-06-01")
    solta = nota(c, 250_001, centro="9.001.001", emissao="2026-06-03")
    r = _ler(c)
    [par] = r["a_parte"]["pares"]
    assert (par["nota_numero"], par["medicao_id"], par["contrato_id"]) == (solta, sem_nota, ids["propria"])
    assert r["contratantes"][0]["a_parte"]["pares"] == [par]
    assert c.execute("SELECT COUNT(*) FROM nf_alocacoes").fetchone()[0] == 0
    prevista = medir(c, ids["propria"], 5, "2026-09", "prevista", 0)
    outra = nota(c, 99_001, centro="9.001.001", emissao="2026-09-15")
    nid = c.execute("SELECT id FROM notas_fiscais WHERE idmov=?", (int(outra),)).fetchone()[0]
    c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) VALUES (?, ?, 0, 'manual', 't')",
              (prevista, nid))
    c.commit()
    assert len(_ler(c)["a_parte"]["pares"]) == 1           # a ligada a medicao nao enviada nao conta
    nota(c, 30_001, centro="9.001.001", emissao="2026-07-01")
    assert _ler(c)["a_parte"]["pares"] == []               # duas notas soltas: nao se adivinha


def test_baixas_do_rm_com_a_hora_local_e_o_atraso_do_sino(cenario):
    c, _ = cenario
    assert _ler(c)["baixas_rm"] == {"lidas_em": None, "atrasadas": False}
    c.execute("INSERT INTO rm_sincronizacoes (disparo, iniciado_em, terminado_em, estado) VALUES "
              "('agendado', '2026-11-18 13:50:00', '2026-11-18 14:10:00', 'success')")
    c.commit()
    assert _ler(c)["baixas_rm"] == {"lidas_em": "2026-11-18T10:10", "atrasadas": False}
    tarde = a_receber.a_receber(c, HOJE, agora=datetime.datetime(2026, 11, 18, 17, 11, tzinfo=datetime.timezone.utc))
    assert tarde["baixas_rm"]["atrasadas"] is True


def test_contratante_sem_nada_em_aberto_fica_na_fileira_e_o_de_contrato_encerrado_sai(contratantes):
    c, ids = contratantes
    r = _ler(c)
    assert [(g["contratante"], g["quantidade"], g["em_aberto_centavos"], g["linhas"]) for g in r["contratantes"]] == [
        ("Companhia Y", 0, 0, []), ("Secretaria X", 0, 0, []), ("SINFRA", 0, 0, [])]
    assert (r["em_aberto_centavos"], r["quantidade"]) == (0, 0)
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (ids["Galpão"],)); c.commit()
    assert "Companhia Y" not in {g["contratante"] for g in _ler(c)["contratantes"]}
    m = medir(c, ids["Galpão"], 1, "2026-06", "protocolada", 90_001, aprovado=90_001, protocolo="2026-07-01")
    nota(c, 90_001, [m])
    g = _grupo(_ler(c), "Companhia Y")
    assert (g["quantidade"], g["em_aberto_centavos"]) == (1, 90_001)


def test_sem_o_total_a_receber_liberado_nada_do_em_aberto_sai(contratantes):
    """A trava do total a receber: nem valor, nem linha, nem contagem; so' o cabecalho da tela."""
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    c.execute("UPDATE cadastro_geral SET valor=? WHERE chave='diretoria'", (json.dumps({"total_a_receber_liberado": False}),))
    c.commit()
    assert _ler(c) == {"anos": ["2025", "2026"], "hoje": "2026-11-18", "obra": None, "total_a_receber_liberado": False,
                       "baixas_rm": {"lidas_em": None, "atrasadas": False}}
    assert set(_ler(c, contrato_id=ids["Escola"])) == {"anos", "hoje", "obra", "total_a_receber_liberado", "baixas_rm"}


def _por_par(r):
    return {(g["contratante"], g["chave"]): (g["quantidade"], g["em_aberto_centavos"]) for g in r["contratantes"]}


@pytest.mark.parametrize("sem_orgao_primeiro", [True, False])
def test_obra_sem_orgao_com_o_texto_de_uma_sigla_fica_no_grupo_dela_no_fim(contratantes, sem_orgao_primeiro):
    """Issue #864: o contrato sem orgao no cadastro cujo texto e' a sigla de um contratante ("SINFRA") fica num grupo
    dele, sem chave, no fim da lista (decisao de 03/12/2026), em qualquer ordem de chegada das medicoes."""
    c, ids = contratantes
    c.execute("UPDATE contratos SET orgao_id=NULL, orgao='SINFRA' WHERE id=?", (ids["Galpão"],))
    c.commit()
    primeira, segunda = ("Galpão", "Estrada") if sem_orgao_primeiro else ("Estrada", "Galpão")
    m1 = medir(c, ids[primeira], 1, "2026-03", "protocolada", 50_001, aprovado=50_001, protocolo="2026-04-01")
    nota(c, 50_001, [m1], emissao="2026-03-25")
    m2 = medir(c, ids[segunda], 1, "2026-04", "protocolada", 70_003, aprovado=70_003, protocolo="2026-05-04")
    nota(c, 70_003, [m2], emissao="2026-04-27")
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    sem_orgao, sinfra = (50_001, 70_003) if sem_orgao_primeiro else (70_003, 50_001)
    pares = _por_par(r)
    assert (pares[("SINFRA", "sinfra")], pares[("SINFRA", None)]) == ((1, sinfra), (1, sem_orgao))
    assert r["contratantes"][-1]["chave"] is None
    assert sum(q for _, q in pares.values()) == r["em_aberto_centavos"] == 120_004
    assert next(g for g in r["contratantes"] if g["chave"] == "sinfra")["em_aberto_centavos"] == sinfra


def test_dois_orgaos_de_mesmo_nome_ficam_em_dois_grupos(contratantes):
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    antes = _ler(c)
    galpao = medir(c, ids["Galpão"], 90, "2026-05", "protocolada", 90_001, aprovado=90_001, protocolo="2026-06-01")
    nota(c, 90_001, [galpao], emissao="2026-05-26")
    com_o_galpao = _ler(c)
    c.execute("UPDATE orgaos SET nome='Secretaria X' WHERE chave='companhia-y'")
    c.commit()
    r = _ler(c)
    _confere_com_o_fechamento(r, fechamento.fechamento(c, HOJE))
    pares = _por_par(r)
    assert pares[("Secretaria X", "orgao-x")] == _por_par(antes)[("Secretaria X", "orgao-x")] == (3, 234_992)
    assert pares[("Secretaria X", "companhia-y")] == (1, 90_001)
    assert (r["em_aberto_centavos"], r["por_ano"], r["quantidade"]) == (
        com_o_galpao["em_aberto_centavos"], com_o_galpao["por_ano"], com_o_galpao["quantidade"]) == (
        1_434_994 + 90_001, {"2025": 0, "2026": 1_434_994 + 90_001}, 7)


def test_csv_do_em_aberto_marca_o_que_fica_fora_do_total_e_fecha_com_a_tela(contratantes):
    """O CSV: uma linha por nota no total (a soma e' o numero do alto) e as de fora do total marcadas; o recorte pela
    chave do contratante e o nome do arquivo com ela ou com a obra."""
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    _nota_solta_na_escola(c, ids)
    r = _ler(c)
    linhas = financeiro_csv.linhas_em_aberto(r, None)
    no_total = [x for x in linhas if x[-1] == financeiro_csv.NO_TOTAL]
    assert sum(x[8] for x in no_total) == r["em_aberto_centavos"] and len(no_total) == r["quantidade"]
    fora = [x for x in linhas if x[-1] != financeiro_csv.NO_TOTAL]
    assert sorted(x[-1] for x in fora) == sorted([financeiro_csv.A_PARTE["anterior"], financeiro_csv.A_PARTE["nota_sem_medicao"]])
    assert all(len(x) == len(financeiro_csv.CABECALHO_EM_ABERTO) for x in linhas)
    so_x = financeiro_csv.linhas_em_aberto(r, "orgao-x")
    assert {x[0] for x in so_x} == {"Secretaria X"}
    # a chave sem diferenciar maiusculas, como na pagina do contratante: "ORGAO-X" recorta e nomeia como "orgao-x"
    assert financeiro_csv.linhas_em_aberto(r, "ORGAO-X") == so_x
    assert financeiro_csv.chave_da_resposta(r, "ORGAO-X") == "orgao-x"
    assert financeiro_csv.chave_da_resposta(r, "detran-mt") == "detran-mt"
    assert financeiro_csv.nome_em_aberto(r, "orgao-x", HOJE) == "em-aberto-orgao-x-2026-11-18.csv"
    assert financeiro_csv.nome_em_aberto(r, None, HOJE) == "em-aberto-2026-11-18.csv"
    assert financeiro_csv.nome_em_aberto(_ler(c, contrato_id=ids["Escola"]), None, HOJE) == f"em-aberto-obra-{ids['Escola']}-2026-11-18.csv"


def test_csv_do_fechamento_uma_linha_por_medicao_e_a_trava(contratantes):
    c, ids = contratantes
    _lancar_dois_anos(c, ids)
    f = fechamento.fechamento(c, HOJE)
    nomes = financeiro_csv.contratantes_das_obras(c)
    linhas = financeiro_csv.linhas_fechamento(f, "2026", nomes)
    medicoes = [md for m in f["meses"] if m["competencia"][:4] == "2026" for o in m["obras"] for md in o["medicoes"]]
    assert len(linhas) == len(medicoes)
    assert sum(x[8] for x in linhas) == f["por_ano"]["2026"]["protocolado_centavos"]
    assert sum(x[10] for x in linhas) == f["por_ano"]["2026"]["em_aberto_centavos"]
    # linha a linha, protocolado - recebido = em aberto + sem atualizacao do RM (a coluna do fim); a medicao sem nota
    # ligada entra no em aberto pelo valor dela, sem protocolado
    assert all(len(x) == len(financeiro_csv.CABECALHO_FECHAMENTO) for x in linhas)
    assert all(x[8] - x[9] == x[10] + x[11] for x in linhas if x[5] != "Sem nota vinculada")
    assert "Em análise no órgão" in {x[5] for x in linhas}
    c.execute("UPDATE cadastro_geral SET valor=? WHERE chave='diretoria'", (json.dumps({"total_a_receber_liberado": False}),))
    c.commit()
    travado = financeiro_csv.linhas_fechamento(fechamento.fechamento(c, HOJE), "2026", nomes)
    assert {x[9] for x in travado} == {None} and {x[10] for x in travado} == {None} and {x[11] for x in travado} == {None}
    assert {x[5] for x in travado} <= {"", "Em análise no órgão", "Aprovada, sem protocolo"}

"""Tela Medicoes como fila de trabalho (issue #805, etapa 3a): com quem esta' cada medicao, ha' quantos dias uteis
esta' parada e a leitura disso, a diferenca aprovado x pedido no valor cheio, o quadro por contratante e os meses
anteriores que pedem acao. Valores e obras ficticios."""
import datetime
import json

import pytest

from app import auth, db, fila_medicoes, medicoes

HOJE = datetime.date(2026, 11, 18)      # quarta-feira; 02/11 e 15/11 sao feriados nacionais
MES = "2026-10"


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn()
    db.migrate(c)
    yield c
    c.close()


def _orgao(c, chave, nome, familia):
    return c.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES (?,?,?,'{}')", (chave, nome, familia)).lastrowid


def _obra(c, nome, orgao_id, **cols):
    campos = {"orgao": "ÓRGÃO", "numero_instrumento": f"IC {nome}", "objeto": nome, "valor_original_centavos": 0,
              "estado": "ativo", "nome_curto": nome, "orgao_id": orgao_id, **cols}
    return c.execute(f"INSERT INTO contratos ({', '.join(campos)}) VALUES ({','.join('?' * len(campos))})",
                     list(campos.values())).lastrowid


def _medicao(c, cid, numero, estado, competencia=MES, tipo="execucao", pedido=None, aprovado=None, protocolo=None, **datas):
    campos = {"contrato_id": cid, "numero": numero, "tipo": tipo, "competencia": competencia, "estado": estado,
              "valor_protocolado_centavos": pedido, "valor_atestado_centavos": aprovado,
              "criado_em": "2026-01-01 10:00:00", **datas}
    mid = c.execute(f"INSERT INTO medicoes ({', '.join(campos)}) VALUES ({','.join('?' * len(campos))})",
                    list(campos.values())).lastrowid
    if protocolo:
        c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, ?, 'manual')", (mid, protocolo))
    return mid


def _espelho(c, uid, cid, numero, criado_em, *medicoes_):
    eid = c.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                    "regra_sha256, criado_por, criado_em) VALUES (?,?,?,1,'vigente','{}','[]','x',?,?)",
                    (cid, numero, MES, uid, criado_em)).lastrowid
    for mid in medicoes_:
        c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id) VALUES (?,?)", (eid, mid))


def _email_ao_faturamento(c, uid, mid, enviado_em):
    envio = c.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, enviado_em) "
                      "VALUES ('espelho', ?, 'eng@exemplo.com.br', '[]', '[]', 'Espelho', ?)", (uid, enviado_em)).lastrowid
    c.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (envio, mid))


@pytest.fixture
def cenario(conn):
    c = conn
    uid = auth.criar_usuario(c, "Engenharia", "eng@exemplo.com.br", "senha-forte-123", "admin")
    sinfra = _orgao(c, "sinfra-suef2", "SINFRA - SUEF II", "sinfra")
    mtpar = _orgao(c, "mtpar", "MT Participações e Projetos S.A. - MTPAR", "mtpar")
    ids = {k: _obra(c, f"Obra {k.upper()}", sinfra) for k in ("a", "c", "d", "f", "g", "h", "k", "x")}
    ids["b"] = _obra(c, "Obra B", sinfra, percentual_direito_bp=5000)                       # consorcio: cota de 50%
    ids["m"] = _obra(c, "Obra M", mtpar)
    ids["p"] = _obra(c, "Obra P", sinfra, passos_medicao=json.dumps(["espelhos", "notas", "pagamento"]))
    hist = _obra(c, "Obra Hist", sinfra, estado="encerrado")
    # o prazo da SINFRA (docs/adr/0007): cinco recebidas em doze meses, com 10, 20, 30, 30 e 40 dias -> 30 dias
    for n, (protocolo, recebida) in enumerate((("2026-05-01", "2026-05-11"), ("2026-05-01", "2026-05-21"),
                                               ("2026-05-01", "2026-05-31"), ("2026-06-01", "2026-07-01"),
                                               ("2026-06-01", "2026-07-11")), start=1):
        _medicao(c, hist, n, "recebida", "2026-04", pedido=1000, protocolo=protocolo, recebida_em=recebida)

    # --- a competencia do quadro (outubro)
    # A: execucao + reajuste com o espelho gerado em 04/11 (dia de Cuiaba) -> 10 dias uteis, critico, com a Lotufo
    ids["a5"] = _medicao(c, ids["a"], 5, "espelho_gerado", pedido=100001, aprovado=99997, planilha_enviada_em="2026-10-20",
                         atestado_em="2026-11-03")
    ids["a5r"] = _medicao(c, ids["a"], 5, "espelho_gerado", tipo="reajuste", pedido=3001, aprovado=3001)
    _espelho(c, uid, ids["a"], 5, "2026-11-04 15:00:00", ids["a5"], ids["a5r"])
    # B (consorcio): nota emitida ontem, aprovado 5% abaixo do pedido -> com a Lotufo, enviar a nota
    ids["b12"] = _medicao(c, ids["b"], 12, "nota_emitida", pedido=200003, aprovado=190000, planilha_enviada_em="2026-10-21",
                          nota_emitida_em="2026-11-17")
    # C: em analise no orgao desde 10/11 -> 6 dias uteis, vence em breve
    ids["c3"] = _medicao(c, ids["c"], 3, "planilha_enviada", pedido=70001, planilha_enviada_em="2026-11-10")
    # F: espelho enviado ao faturamento hoje (14:00 UTC = 10:00 em Cuiaba) -> com o faturamento, feito
    ids["f2"] = _medicao(c, ids["f"], 2, "espelho_enviado", pedido=40000, aprovado=40000, planilha_enviada_em="2026-10-22")
    _email_ao_faturamento(c, uid, ids["f2"], "2026-11-18 14:00:00")
    # G: protocolada em 01/10; aprovado acima do pedido
    ids["g9"] = _medicao(c, ids["g"], 9, "protocolada", pedido=50000, aprovado=50010, planilha_enviada_em="2026-09-20",
                         protocolo="2026-10-01")
    # H: protocolada em 10/11
    ids["h4"] = _medicao(c, ids["h"], 4, "protocolada", pedido=80000, aprovado=80000, planilha_enviada_em="2026-10-23",
                         protocolo="2026-11-10")
    # K: recebida
    ids["k7"] = _medicao(c, ids["k"], 7, "recebida", pedido=60000, aprovado=60000, planilha_enviada_em="2026-10-10",
                         recebida_em="2026-11-10")
    # M (MT-PAR): passo do boletim sem planilha enviada -> com a Lotufo, sem marco
    ids["m8"] = _medicao(c, ids["m"], 8, "planilha_gerada", pedido=90000)
    # P: obra sem o passo "Envio da nota": a nota emitida ja' espera o pagamento, sem protocolo e sem prazo
    ids["p1"] = _medicao(c, ids["p"], 1, "nota_emitida", pedido=30000, nota_emitida_em="2026-11-12")
    # --- competencias anteriores
    ids["a4"] = _medicao(c, ids["a"], 4, "nota_emitida", "2026-09", pedido=11111, aprovado=11111, planilha_enviada_em="2026-09-20",
                         nota_emitida_em="2026-11-03")
    ids["c2"] = _medicao(c, ids["c"], 2, "planilha_enviada", "2026-08", pedido=22222, planilha_enviada_em="2026-11-16")
    ids["g8"] = _medicao(c, ids["g"], 8, "protocolada", "2026-09", pedido=33333, protocolo="2026-11-05")
    ids["x1"] = _medicao(c, ids["x"], 1, "nota_emitida", "2024-12", pedido=44444, nota_emitida_em="2025-01-10")
    ids["x0"] = _medicao(c, ids["x"], 9, "protocolada", "2024-11", pedido=55555, protocolo="2024-12-10")
    c.commit()
    return ids


def _linhas(f):
    return {x["medicao_id"]: x for g in f["grupos"] for x in g["linhas"]}


def test_com_quem_sai_do_passo_e_a_mtpar_sem_envio_fica_com_a_lotufo():
    assert [fila_medicoes.com_quem(n, "nota_emitida") for n in range(1, 7)] == [
        "lotufo", "lotufo", "lotufo", "faturamento", "lotufo", "orgao"]
    assert fila_medicoes.com_quem(2, "planilha_enviada") == "orgao"
    assert fila_medicoes.com_quem(2, "planilha_gerada") == "lotufo"


def test_acao_so_existe_quando_a_vez_e_de_quem_opera():
    assert fila_medicoes.acao(1, "planilha_gerada") == "enviar_planilha"
    assert fila_medicoes.acao(2, "planilha_gerada") == "registrar_boletim"
    assert fila_medicoes.acao(3, "boletim_recebido") == "gerar_espelho"
    assert fila_medicoes.acao(3, "espelho_gerado") == "enviar_espelho"
    assert fila_medicoes.acao(5, "nota_emitida") == "enviar_nota"
    assert [fila_medicoes.acao(n, e) for n, e in ((2, "planilha_enviada"), (4, "espelho_enviado"), (6, "protocolada"))] == [None] * 3


@pytest.mark.parametrize("desde,dias,situacao", [
    ("2026-11-18", 0, "feito"),        # o evento foi hoje
    ("2026-11-12", 4, "andamento"),    # 12, 13, 16 e 17
    ("2026-11-11", 5, "breve"),
    ("2026-11-05", 9, "breve"),
    ("2026-11-04", 10, "critico"),
    ("2026-10-30", 12, "critico"),     # 02/11 (segunda) e' feriado e nao conta
])
def test_parada_conta_dias_uteis_com_os_limites_do_siga(desde, dias, situacao):
    p = fila_medicoes._parada(datetime.date.fromisoformat(desde), HOJE, 3)
    assert (p["dias_uteis"], p["situacao"], p["hoje"]) == (dias, situacao, desde == "2026-11-18")
    assert set(p) == {"desde", "dias_uteis", "hoje", "situacao", "revisao"}


def test_parada_no_pagamento_nunca_e_critica():
    """Decisao do dono de 03/12/2026: no Pagamento a espera e' do orgao; sem atraso, sem prazo e sem data esperada."""
    for protocolo in (datetime.date(2026, 10, 1), datetime.date(2025, 1, 10)):
        assert fila_medicoes._parada(protocolo, HOJE, 6)["situacao"] == "andamento"
    assert fila_medicoes._parada(HOJE, HOJE, 6)["situacao"] == "feito"
    assert fila_medicoes._parada(None, HOJE, 6)["situacao"] is None
    assert fila_medicoes._parada(None, HOJE, 3) == {
        "desde": None, "dias_uteis": None, "hoje": False, "situacao": None, "revisao": None}


def test_fila_agrupa_por_quem_age_da_mais_parada_para_a_menos(conn, cenario):
    ids = cenario
    f = fila_medicoes.fila(conn, HOJE, MES)
    assert [g["com_quem"] for g in f["grupos"]] == ["lotufo", "faturamento", "orgao"]
    por = {g["com_quem"]: [x["medicao_id"] for x in g["linhas"]] for g in f["grupos"]}
    # com a Lotufo: 10 dias uteis, 1 dia util e, por ultimo, a sem marco
    assert por["lotufo"] == [ids["a5"], ids["b12"], ids["m8"]]
    assert por["faturamento"] == [ids["f2"]]
    # com o orgao: 32 dias uteis (protocolo de 01/10), 6, 6 e 4; no empate, o evento mais antigo
    assert por["orgao"] == [ids["g9"], ids["c3"], ids["h4"], ids["p1"]]
    assert f["limites"] == {"dias_atencao": 5, "dias_critico": 10, "diferenca_critica_por_mil": 5}


def test_linha_traz_passos_da_obra_tempo_parado_e_o_proximo_ato(conn, cenario):
    ids = cenario
    linhas = _linhas(fila_medicoes.fila(conn, HOJE, MES))
    a = linhas[ids["a5"]]
    assert a["titulo"] == "5ª Medição + Reajuste" and a["medicao_ids"] == [ids["a5"], ids["a5r"]]
    assert (a["obra"], a["contratante"], a["orgao_sub"]) == ("Obra A", "SINFRA", "SUEF II")
    assert a["passo"] == {"numero": 3, "nome": "Espelhos", "posicao": 3, "total": 6}
    assert [p["situacao"] for p in a["passos"]] == ["feito", "feito", "atual", "futuro", "futuro", "futuro"]
    assert a["parada"]["desde"] == "2026-11-04" and a["parada"]["dias_uteis"] == 10 and a["parada"]["situacao"] == "critico"
    assert a["acao"] == "enviar_espelho"
    # a obra sem planilha, analise e envio da nota: tres passos, e a nota emitida ja' espera o pagamento
    p = linhas[ids["p1"]]
    assert [x["nome"] for x in p["passos"]] == ["Espelhos", "Notas", "Pagamento"]
    assert p["passo"] == {"numero": 6, "nome": "Pagamento", "posicao": 3, "total": 3}
    assert p["com_quem"] == "orgao" and p["acao"] is None
    assert p["parada"] == {"desde": "2026-11-12", "dias_uteis": 4, "hoje": False, "situacao": "andamento", "revisao": None}
    # a MT-PAR comeca no passo do boletim, que e' da Lotufo enquanto nada foi ao orgao; sem marco, sem dias
    m = linhas[ids["m8"]]
    assert m["passo"] == {"numero": 2, "nome": "Análise do órgão", "posicao": 1, "total": 5}
    assert (m["com_quem"], m["acao"], m["parada"]["dias_uteis"], m["parada"]["situacao"]) == ("lotufo", "registrar_boletim", None, None)
    # o e-mail ao faturamento saiu hoje
    assert linhas[ids["f2"]]["parada"]["hoje"] is True and linhas[ids["f2"]]["parada"]["situacao"] == "feito"
    assert linhas[ids["c3"]]["parada"]["situacao"] == "breve" and linhas[ids["c3"]]["acao"] is None


def test_pagamento_nao_usa_o_prazo_do_orgao(conn, cenario):
    """Com amostra de recebimentos que dava prazo ao orgao, o Pagamento continua sem critico (decisao de 03/12/2026)."""
    ids = cenario
    linhas = _linhas(fila_medicoes.fila(conn, HOJE, MES))
    g, h = linhas[ids["g9"]]["parada"], linhas[ids["h4"]]["parada"]
    assert (g["desde"], g["situacao"]) == ("2026-10-01", "andamento")
    assert (h["desde"], h["situacao"]) == ("2026-11-10", "andamento")


def test_diferenca_no_valor_cheio_com_a_regra_do_fechamento(conn, cenario):
    ids = cenario
    f = fila_medicoes.fila(conn, HOJE, MES)
    linhas = _linhas(f)
    # ate' R$ 0,05 e' arredondamento do orgao: igual (o reajuste, igual ao centavo, soma na mesma linha)
    a = linhas[ids["a5"]]
    assert (a["pedido_centavos"], a["aprovado_centavos"]) == (103002, 102998)
    assert (a["pedido_do_aprovado_centavos"], a["abaixo_do_pedido_centavos"], a["acima_do_pedido_centavos"]) == (103002, 0, 0)
    # consorcio com cota de 50%: a tela mostra o valor cheio da medicao, nao a cota
    b = linhas[ids["b12"]]
    assert (b["pedido_centavos"], b["aprovado_centavos"], b["abaixo_do_pedido_centavos"]) == (200003, 190000, 10003)
    assert (b["aprovado_com_pedido_centavos"], b["pedido_do_aprovado_centavos"]) == (190000, 200003)
    # acima do pedido: so' na linha da medicao
    assert (linhas[ids["g9"]]["abaixo_do_pedido_centavos"], linhas[ids["g9"]]["acima_do_pedido_centavos"]) == (0, 10)
    # em analise nao ha' o que comparar
    c = linhas[ids["c3"]]
    assert c["aprovado_centavos"] is None and c["abaixo_do_pedido_centavos"] is None and c["pedido_do_aprovado_centavos"] is None
    # o mes: o pedido e o aprovado de todas as medicoes da competencia; a diferenca, so' das que tem os dois, e so' o corte
    n = f["numeros"]
    assert n["pedido_centavos"] == 100001 + 3001 + 200003 + 70001 + 40000 + 50000 + 80000 + 60000 + 90000 + 30000
    assert n["aprovado_centavos"] == 99997 + 3001 + 190000 + 40000 + 50010 + 80000 + 60000
    assert n["aprovado_com_pedido_centavos"] == n["aprovado_centavos"]
    assert n["pedido_do_aprovado_centavos"] == 100001 + 3001 + 200003 + 40000 + 50000 + 80000 + 60000
    assert n["abaixo_do_pedido_centavos"] == 10003 and "acima_do_pedido_centavos" not in n


def test_a_conta_da_diferenca_e_uma_so_no_cheio_aqui_e_na_cota_no_fechamento():
    from app import fechamento
    # sem `pct`, o valor cheio (esta tela); com a cota de 33,33%, o Fechamento. Centavo impar: a cota arredonda uma vez
    assert fechamento.aprovado_contra_o_pedido("nota_emitida", 200003, 190000) == {
        "aprovado_com_pedido_centavos": 190000, "pedido_do_aprovado_centavos": 200003, "abaixo_do_pedido_centavos": 10003,
        "acima_do_pedido_centavos": 0}
    assert fechamento.aprovado_contra_o_pedido("nota_emitida", 200003, 190000, 3333) == {
        "aprovado_com_pedido_centavos": 63327, "pedido_do_aprovado_centavos": 66661, "abaixo_do_pedido_centavos": 3334,
        "acima_do_pedido_centavos": 0}
    # a tolerancia de R$ 0,05 e' do valor cheio; antes do boletim, ou sem um dos valores, nao ha' o que comparar
    assert fechamento.aprovado_contra_o_pedido("recebida", 100005, 100000)["abaixo_do_pedido_centavos"] == 0
    assert fechamento.aprovado_contra_o_pedido("recebida", 100006, 100000)["abaixo_do_pedido_centavos"] == 6
    assert fechamento.aprovado_contra_o_pedido("recebida", 100000, 100006)["acima_do_pedido_centavos"] == 6
    assert fechamento.aprovado_contra_o_pedido("planilha_enviada", 100000, 90000) is None
    assert fechamento.aprovado_contra_o_pedido("recebida", 100000, None) is None


def test_numeros_da_faixa(conn, cenario):
    n = fila_medicoes.fila(conn, HOJE, MES)["numeros"]
    assert n["com"] == {
        "lotufo": {"quantidade": 3, "criticas": 1, "breves": 0},
        "faturamento": {"quantidade": 1, "criticas": 0, "breves": 0},
        "orgao": {"quantidade": 4, "criticas": 0, "breves": 1}}
    assert (n["concluidas"], n["sem_medicao"]) == (1, 2)


def test_concluidas_e_obras_sem_medicao(conn, cenario):
    ids = cenario
    f = fila_medicoes.fila(conn, HOJE, MES)
    assert f["concluidas"] == [{"contrato_id": ids["k"], "obra": "Obra K", "obra_numero": None, "medicao_id": ids["k7"], "titulo": "7ª Medição",
                                "recebida_em": "2026-11-10"}]
    # a obra ativa sem medicao na competencia (a que so' tem medicao de 2024 tambem); a encerrada nao entra
    assert f["sem_medicao"] == [{"contrato_id": ids["d"], "obra": "Obra D", "obra_numero": None, "contratante": "SINFRA"},
                                {"contrato_id": ids["x"], "obra": "Obra X", "obra_numero": None, "contratante": "SINFRA"}]
    assert {o["obra"] for o in f["obras"]} >= {"Obra D", "Obra X"}


def test_prevista_com_baixa_sai_da_fila_e_a_sem_baixa_continua(conn, cenario):
    """Migracao 105: a obra so' com a prevista da competencia, com baixa, nao mediu no mes: sai do "sem medicao" da
    fila e do quadro, da linha "nao iniciada" da lista e o "Iniciar" nao a abre. A prevista sem baixa continua; e a
    baixa so' vale na prevista (a que seguiu volta a contar)."""
    from app import medicoes
    c, ids = conn, cenario
    sinfra = c.execute("SELECT orgao_id FROM contratos WHERE id=?", (ids["a"],)).fetchone()[0]
    com_baixa, sem_baixa = _obra(c, "Obra Baixa", sinfra), _obra(c, "Obra Prevista", sinfra)
    p_baixa = _medicao(c, com_baixa, 1, "prevista")
    p_sem = _medicao(c, sem_baixa, 1, "prevista")
    c.commit()
    uid = c.execute("SELECT id FROM usuarios").fetchone()[0]
    medicoes.dar_baixa(c, uid, p_baixa, "Obra parada no mês")
    f = fila_medicoes.fila(c, HOJE, MES)
    assert [x["obra"] for x in f["sem_medicao"]] == ["Obra D", "Obra Prevista", "Obra X"]
    assert "Obra Baixa" not in [x["obra"] for g in f["quadro"] for x in g["linhas"]]
    obra = {o["contrato_id"]: o for o in f["obras"]}
    assert (obra[com_baixa]["prevista_id"], obra[com_baixa]["execucao"]["prevista_id"], obra[com_baixa]["sem_no_mes"]) \
        == (None, None, False)
    assert (obra[sem_baixa]["prevista_id"], obra[sem_baixa]["sem_no_mes"]) == (p_sem, True)
    # a lista (competencia em trabalho = outubro, o mes anterior ao de HOJE)
    nao_iniciadas = [x["obra"] for g in fila_medicoes.lista(c, HOJE)["grupos"] for x in g["linhas"] if x["medicao_id"] is None]
    assert "Obra Prevista" in nao_iniciadas and "Obra Baixa" not in nao_iniciadas
    # a medicao que seguiu (planilha gerada) volta a contar como sempre: a baixa so' vale na prevista
    assert com_baixa in medicoes.baixadas_na_competencia(c, MES)
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (p_baixa,)); c.commit()
    assert com_baixa not in medicoes.baixadas_na_competencia(c, MES)
    assert "Obra Baixa" in [x["obra"] for x in fila_medicoes.fila(c, HOJE, MES)["sem_medicao"]]


def test_grupo_vazio_nao_aparece(conn, cenario):
    conn.execute("DELETE FROM envio_medicoes")
    conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-11-17' WHERE id=?", (cenario["f2"],))
    conn.commit()
    f = fila_medicoes.fila(conn, HOJE, MES)
    assert [g["com_quem"] for g in f["grupos"]] == ["lotufo", "orgao"]
    assert f["numeros"]["com"]["faturamento"]["quantidade"] == 0


def test_reapresentada_conta_do_primeiro_protocolo_e_leva_a_revisao(conn, cenario):
    """#914: a nota da H reapresentada em 16/11 (o primeiro protocolo foi em 10/11): a linha conta do primeiro, com a
    e leva a revisao; o quadro do mes mostra o dia do primeiro protocolo no passo "Envio da nota",
    o mesmo do Resumo das medicoes. A de protocolo unico nao ganha revisao."""
    ids = cenario
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-11-16', 'manual')", (ids["h4"],))
    conn.commit()
    f = fila_medicoes.fila(conn, HOJE, MES)
    h = _linhas(f)[ids["h4"]]["parada"]
    assert (h["desde"], h["dias_uteis"], h["situacao"]) == ("2026-11-10", 6, "andamento")
    assert h["revisao"] == {"primeiro_protocolo_em": "2026-11-10", "reapresentacoes": 1, "ultimo_envio_em": "2026-11-16"}
    assert _linhas(f)[ids["g9"]]["parada"]["revisao"] is None
    # fora do Pagamento nao ha' revisao
    assert _linhas(f)[ids["c3"]]["parada"]["revisao"] is None
    obra_h = next(x for g in f["quadro"] for x in g["linhas"] if x["obra"] == "Obra H")
    envio = next(p for p in obra_h["passos"] if p["numero"] == 5)
    assert (envio["situacao"], envio["data"]) == ("feito", "2026-11-10")
    assert next(p for p in obra_h["passos"] if p["situacao"] == "atual")["parada"] == h
    assert fila_medicoes.paradas(conn, HOJE)[ids["h4"]] == h


@pytest.mark.parametrize("protocolo_do_reajuste,linhas", [("2026-11-10", 1), ("2026-11-12", 2)])
def test_par_medicao_e_reajuste_no_pagamento_so_e_uma_linha_com_o_mesmo_protocolo(conn, cenario, protocolo_do_reajuste, linhas):
    """#914: o reajuste da H protocolado no mesmo dia da execucao fica na linha dela; em outro dia, cada um na sua
    linha, com os proprios dias (como no Em aberto do Financeiro, nota a nota)."""
    ids = cenario
    r = _medicao(conn, ids["h"], 4, "protocolada", tipo="reajuste", pedido=1001, aprovado=1001, protocolo=protocolo_do_reajuste)
    conn.commit()
    f = _linhas(fila_medicoes.fila(conn, HOJE, MES))
    if linhas == 1:
        assert f[ids["h4"]]["medicao_ids"] == [ids["h4"], r] and r not in f
        return
    assert f[ids["h4"]]["medicao_ids"] == [ids["h4"]] and f[r]["medicao_ids"] == [r]
    assert (f[ids["h4"]]["parada"]["desde"], f[r]["parada"]["desde"]) == ("2026-11-10", "2026-11-12")
    # o reajuste reapresentado e a execucao nao, mesmo com o primeiro protocolo no mesmo dia: duas linhas
    conn.execute("UPDATE medicao_protocolos SET data='2026-11-10' WHERE medicao_id=?", (r,))
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-11-17', 'manual')", (r,))
    conn.commit()
    f = _linhas(fila_medicoes.fila(conn, HOJE, MES))
    assert f[r]["medicao_ids"] == [r] and f[r]["parada"]["revisao"]["reapresentacoes"] == 1
    assert f[ids["h4"]]["parada"]["revisao"] is None


def test_quadro_por_contratante_com_os_dias_no_passo_da_vez_e_a_diferenca(conn, cenario):
    ids = cenario
    quadro = fila_medicoes.fila(conn, HOJE, MES)["quadro"]
    # o contratante com mais obras primeiro; as obras sem medicao sairam da matriz
    assert [(g["contratante"], [x["obra"] for x in g["linhas"]]) for g in quadro] == [
        ("SINFRA", ["Obra A", "Obra B", "Obra C", "Obra F", "Obra G", "Obra H", "Obra K", "Obra P"]), ("MTPAR", ["Obra M"])]
    sinfra = quadro[0]
    assert sinfra["abaixo_do_pedido_centavos"] == 10003 and "acima_do_pedido_centavos" not in sinfra
    assert sinfra["pedido_centavos"] == 100001 + 3001 + 200003 + 70001 + 40000 + 50000 + 80000 + 60000 + 30000
    a = sinfra["linhas"][0]
    atual = next(p for p in a["passos"] if p["situacao"] == "atual")
    assert atual["medicao_id"] == ids["a5"] and atual["parada"]["dias_uteis"] == 10 and atual["parada"]["situacao"] == "critico"
    assert all(p["parada"] is None for p in a["passos"] if p["situacao"] != "atual")
    assert (a["pedido_centavos"], a["aprovado_centavos"], a["abaixo_do_pedido_centavos"]) == (103002, 102998, 0)
    g = next(x for x in sinfra["linhas"] if x["obra"] == "Obra G")
    assert g["acima_do_pedido_centavos"] == 10
    assert next(p for p in g["passos"] if p["situacao"] == "atual")["parada"]["situacao"] == "andamento"
    assert quadro[1]["abaixo_do_pedido_centavos"] is None      # a MT-PAR nao tem medicao comparavel no mes
    assert all("_ms" not in x for grupo in quadro for x in grupo["linhas"])


def test_meses_anteriores_so_o_que_pede_acao_o_resto_vira_contagem(conn, cenario):
    ids = cenario
    ant = fila_medicoes.fila(conn, HOJE, MES)["anteriores"]
    # da mais parada para a menos: a nota a enviar (11 dias uteis) e a planilha em analise (2)
    assert [(x["medicao_id"], x["competencia"], x["com_quem"]) for x in ant["linhas"]] == [
        (ids["a4"], "2026-09", "lotufo"), (ids["c2"], "2026-08", "orgao")]
    assert ant["linhas"][0]["pedido_centavos"] == 11111 and ant["linhas"][0]["parada"]["dias_uteis"] == 11
    # a que so' espera o pagamento e as de antes de 2025 nao sao linha
    assert (ant["esperam_pagamento"], ant["antes_do_ano_inicial"], ant["ano_inicial"]) == (1, 2, "2025")
    # a competencia do quadro nao e' "anterior": em setembro so' sobra a de agosto
    assert [x["medicao_id"] for x in fila_medicoes.fila(conn, HOJE, "2026-09")["anteriores"]["linhas"]] == [ids["c2"]]


def test_rota_da_fila(client_admin):
    r = client_admin.get("/api/medicoes/fila?mes=2026-10")
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"hoje", "mes", "obras", "limites", "numeros", "grupos", "concluidas", "sem_medicao", "quadro",
                             "anteriores"}
    assert r.json()["mes"] == "2026-10" and r.json()["grupos"] == [] and r.json()["quadro"] == []
    assert r.json()["anteriores"] == {"linhas": [], "esperam_pagamento": 0, "antes_do_ano_inicial": 0, "ano_inicial": "2025"}
    assert r.json()["numeros"]["abaixo_do_pedido_centavos"] is None
    assert client_admin.get("/api/medicoes/fila?mes=2026-13").status_code == 422
    # a rota fixa nao cai em /api/medicoes/{medicao_id}
    assert client_admin.get("/api/medicoes/999").status_code == 404


def test_rota_da_fila_exige_login(client):
    assert client.get("/api/medicoes/fila").status_code == 401


# --- a lista da competencia em tres situacoes (issue #923) -------------------------------------------------------------

def _da_lista(r):
    """medicao_id (ou "obra:<id>" na nao iniciada) -> linha, de todos os grupos."""
    return {x["medicao_id"] or f"obra:{x['contrato_id']}": x for g in r["grupos"] for x in g["linhas"]}


def test_lista_e_uma_fila_sem_mes_agrupada_por_quem_age_da_mais_parada_para_a_menos(conn, cenario):
    ids = cenario
    r = fila_medicoes.lista(conn, HOJE)
    assert set(r) == {"hoje", "em_trabalho", "obras", "planilhas", "limites", "numeros", "grupos", "concluidas"}
    assert r["em_trabalho"] == "2026-10"
    por = {g["com_quem"]: [x["medicao_id"] or x["obra"] for x in g["linhas"]] for g in r["grupos"]}
    # de qualquer competencia (a4 e' de setembro, c2 de agosto); a de 2024 fica fora (antes de diretoria.ANO_INICIAL);
    # a sem dias (a nao iniciada, a sem marco) no fim do grupo
    assert por == {"lotufo": [ids["a4"], ids["a5"], ids["b12"], "Obra D", ids["m8"], "Obra X"],
                   "faturamento": [ids["f2"]], "orgao": [ids["c3"], ids["c2"]]}
    assert [g["com_quem"] for g in r["grupos"]] == ["lotufo", "faturamento", "orgao"]
    assert r["numeros"] == {"abertas": 9, "com": {"lotufo": 6, "faturamento": 1, "orgao": 2}, "concluidas": 3}
    # a lista termina na nota enviada: nada no Pagamento (g9, h4, g8, p1) nem recebida (k7) entre as abertas
    assert not {ids[k] for k in ("g9", "h4", "g8", "p1", "k7", "x1", "x0")} & set(_da_lista(r))


def test_linha_da_fila_traz_a_competencia_o_passo_os_dias_e_o_ato(conn, cenario):
    ids = cenario
    linhas = _da_lista(fila_medicoes.lista(conn, HOJE))
    a = linhas[ids["a5"]]
    assert (a["medicao"], a["medicao_ids"], a["competencia"], a["com_quem"], a["acao"]) == (
        "5ª medição e reajuste", [ids["a5"], ids["a5r"]], MES, "lotufo", "enviar_espelho")
    assert a["passo"] == {"numero": 3, "nome": "Espelhos", "posicao": 3, "total": 5}
    assert [(p["numero"], p["situacao"]) for p in a["passos"]] == [(1, "feito"), (2, "feito"), (3, "atual"), (4, "futuro"), (5, "futuro")]
    assert a["parada"] == {"dias_uteis": 10, "desde": "2026-11-04", "hoje": False, "tom": "alerta"}
    assert (a["obra"], a["contratante"]) == ("Obra A", "SINFRA")
    assert linhas[ids["a4"]]["competencia"] == "2026-09"
    # a MT-PAR no passo do boletim antes de enviar: com a Lotufo, registrar o boletim, sem dias
    m = linhas[ids["m8"]]
    assert (m["com_quem"], m["acao"], m["parada"]) == ("lotufo", "registrar_boletim", {"dias_uteis": None, "desde": None, "hoje": False, "tom": None})
    assert (linhas[ids["c3"]]["acao"], linhas[ids["f2"]]["acao"], linhas[ids["b12"]]["acao"]) == (None, None, "enviar_nota")
    # a obra sem medicao na competencia em trabalho: nao iniciada, com a Lotufo, para iniciar
    x = linhas[f"obra:{ids['x']}"]
    assert (x["medicao"], x["medicao_ids"], x["competencia"], x["passo"]["numero"], x["acao"], x["parada"]) == (
        None, [], MES, 0, "iniciar_medicao", None)
    assert {s["situacao"] for s in x["passos"]} == {"futuro"}


@pytest.mark.parametrize("dias, tom", [(None, None), (0, "neutro"), (9, "neutro"), (10, "alerta"), (19, "alerta"),
                                       (20, "ruim"), (48, "ruim")])
def test_tom_do_parada_ha_na_lista(dias, tom):
    assert fila_medicoes.tom_na_lista(dias) == tom


def test_lista_e_fila_leem_a_mesma_medicao_do_mesmo_jeito(conn, cenario):
    """Com quem esta', os dias parados, o ato e o aprovado contra o pedido saem das mesmas funcoes nas duas respostas."""
    f = fila_medicoes.fila(conn, HOJE, MES)
    fila = {**_linhas(f), **{x["medicao_id"]: x for x in f["anteriores"]["linhas"]}}
    lista = _da_lista(fila_medicoes.lista(conn, HOJE))
    abertas = {i: x for i, x in fila.items() if x["passo"]["numero"] < 6}
    assert set(abertas) == {i for i in lista if isinstance(i, int)}
    for mid, x in abertas.items():
        linha = lista[mid]
        assert (linha["medicao_ids"], linha["passo"]["numero"], linha["com_quem"], linha["acao"]) == (
            x["medicao_ids"], x["passo"]["numero"], x["com_quem"], x["acao"])
        assert (linha["parada"]["dias_uteis"], linha["parada"]["desde"]) == (x["parada"]["dias_uteis"], x["parada"]["desde"])
        for k in ("pedido_centavos", "aprovado_centavos", *fila_medicoes._COMPARAVEIS):
            assert linha[k] == x[k], (mid, k)
    b = lista[cenario["b12"]]       # consorcio: aqui o valor cheio, nao a cota
    assert (b["pedido_centavos"], b["aprovado_centavos"], b["abaixo_do_pedido_centavos"]) == (200003, 190000, 10003)


def test_concluidas_no_mes_sao_as_de_nota_enviada_no_mes_de_hoje(conn, cenario):
    ids = cenario
    r = fila_medicoes.lista(conn, HOJE)
    # p1 (nota emitida em 12/11, obra sem o passo "Envio da nota"), h4 (protocolo em 10/11) e g8 (05/11, de setembro);
    # g9 (protocolada em 01/10) e a recebida sem protocolo (k7) ficam fora
    assert [(x["medicao_id"], x["nota_enviada_em"]) for x in r["concluidas"]] == [
        (ids["p1"], "2026-11-12"), (ids["h4"], "2026-11-10"), (ids["g8"], "2026-11-05")]
    assert {(x["com_quem"], x["acao"], x["parada"], x["passo"]["numero"]) for x in r["concluidas"]} == {(None, None, None, 6)}
    assert [(p["numero"], p["situacao"]) for p in r["concluidas"][1]["passos"]] == [(n, "feito") for n in range(1, 6)]


def test_concluida_junta_a_medicao_e_o_reajuste_e_nao_muda_com_a_baixa(conn, cenario):
    ids = cenario
    h4r = _medicao(conn, ids["h"], 4, "protocolada", tipo="reajuste", pedido=2001, aprovado=2001, protocolo="2026-11-12")
    conn.commit()
    antes = fila_medicoes.lista(conn, HOJE)["concluidas"]
    h = next(x for x in antes if x["medicao_id"] == ids["h4"])
    assert (h["medicao"], h["medicao_ids"], h["nota_enviada_em"], h["pedido_centavos"]) == (
        "4ª medição e reajuste", [ids["h4"], h4r], "2026-11-12", 82001)
    conn.execute("UPDATE medicoes SET estado='recebida', recebida_em='2026-11-17' WHERE id IN (?, ?)", (ids["h4"], h4r))
    conn.commit()
    assert fila_medicoes.lista(conn, HOJE)["concluidas"] == antes


def test_projeto_sem_execucao_e_o_reajuste_sao_uma_linha_e_com_execucao_o_projeto_fica_na_dele(conn, cenario):
    """Decisao do dono de 09/12/2026: sem execucao de mesmo nº e competencia, o projeto e' o par do reajuste, na fila
    aberta e nas concluidas; com execucao, o reajuste e' dela e o projeto anda sozinho."""
    ids = cenario
    conn.execute("UPDATE medicoes SET tipo='projeto' WHERE id IN (?, ?)", (ids["a5"], ids["h4"]))
    h4r = _medicao(conn, ids["h"], 4, "protocolada", tipo="reajuste", pedido=2001, aprovado=2001, protocolo="2026-11-12")
    conn.commit()
    r = fila_medicoes.lista(conn, HOJE)
    a = _da_lista(r)[ids["a5"]]
    assert (a["medicao"], a["medicao_ids"]) == ("5ª medição de projeto e reajuste", [ids["a5"], ids["a5r"]])
    h = next(x for x in r["concluidas"] if x["medicao_id"] == ids["h4"])
    assert (h["medicao"], h["medicao_ids"]) == ("4ª medição de projeto e reajuste", [ids["h4"], h4r])
    a6 = _medicao(conn, ids["a"], 5, "espelho_gerado", tipo="execucao", pedido=100)       # a execucao de mesmo nº
    conn.commit()
    linhas = _da_lista(fila_medicoes.lista(conn, HOJE))
    assert linhas[a6]["medicao_ids"] == [a6, ids["a5r"]] and linhas[ids["a5"]]["medicao_ids"] == [ids["a5"]]
    assert linhas[ids["a5"]]["medicao"] == "5ª medição de projeto"


def test_reajuste_previsto_sem_pedido_fica_na_linha_dele_ao_lado_do_projeto(conn, cenario):
    """Correcao de 09/12/2026: no par com o projeto, o reajuste previsto sem pedido nao e' metade (uma linha cada)."""
    ids = cenario
    conn.execute("UPDATE medicoes SET tipo='projeto' WHERE id=?", (ids["a5"],))
    conn.execute("UPDATE medicoes SET estado='prevista', valor_protocolado_centavos=NULL WHERE id=?", (ids["a5r"],))
    conn.commit()
    linhas = medicoes.linhas_em_andamento(conn, HOJE)
    assert [x["medicao_ids"] for x in linhas if x["contrato_id"] == ids["a"] and x["numero"] == 5] == [[ids["a5"]]]
    assert _da_lista(fila_medicoes.lista(conn, HOJE))[ids["a5"]]["medicao_ids"] == [ids["a5"]]


def test_lista_o_reajuste_sem_a_nota_enviada_fica_aberto_na_linha_dele(conn, cenario):
    ids = cenario
    h4r = _medicao(conn, ids["h"], 4, "nota_emitida", tipo="reajuste", pedido=2001, aprovado=2001, nota_emitida_em="2026-11-12")
    conn.commit()
    r = fila_medicoes.lista(conn, HOJE)
    reajuste = _da_lista(r)[h4r]
    assert (reajuste["medicao"], reajuste["com_quem"], reajuste["acao"]) == ("Reajuste da 4ª medição", "lotufo", "enviar_nota")
    assert [x["medicao"] for x in r["concluidas"] if x["medicao_id"] == ids["h4"]] == ["4ª medição"]


def test_lista_nao_iniciada_so_a_obra_ativa_com_fluxo_e_sem_medicao_que_conte(conn, cenario):
    c, ids = conn, cenario
    sinfra = c.execute("SELECT orgao_id FROM contratos WHERE id=?", (ids["a"],)).fetchone()[0]
    sem_fluxo = _obra(c, "Obra Sem Fluxo", sinfra, passos_medicao="[]")
    _obra(c, "Obra Encerrando", sinfra, encerramento_iniciado_em="2026-10-01")
    so_prevista = _obra(c, "Obra Prevista", sinfra)
    _medicao(c, so_prevista, 1, "prevista")
    so_cancelada = _obra(c, "Obra Cancelada", sinfra)
    _medicao(c, so_cancelada, 1, "cancelada")
    aberta = _medicao(c, sem_fluxo, 3, "planilha_enviada", pedido=5000, planilha_enviada_em="2026-11-16")
    c.commit()
    r = fila_medicoes.lista(c, HOJE)
    # a encerrada (Obra Hist), a em encerramento e a sem fluxo nao viram "nao iniciada"; a so' com prevista ou cancelada, sim
    assert sorted(x["obra"] for g in r["grupos"] for x in g["linhas"] if x["medicao_id"] is None) == [
        "Obra Cancelada", "Obra D", "Obra Prevista", "Obra X"]
    assert _da_lista(r)[aberta]["com_quem"] == "orgao"
    assert r["numeros"]["abertas"] == sum(len(g["linhas"]) for g in r["grupos"]) == sum(r["numeros"]["com"].values())


def test_pagina_da_obra_diz_nao_iniciada_pela_mesma_conta_da_fila(conn, cenario):
    """A obra que ja' mediu Projeto na competencia em trabalho esta' iniciada nela; a so' com prevista, nao. A que so' comeca
    depois dela nao tem o que iniciar, nem na Fila nem na pagina."""
    from app import ficha_obra
    c = conn
    sinfra = c.execute("SELECT orgao_id FROM contratos WHERE id=?", (cenario["a"],)).fetchone()[0]
    so_projeto, so_prevista = _obra(c, "Obra Projeto", sinfra), _obra(c, "Obra Prevista", sinfra)
    _medicao(c, so_projeto, 1, "planilha_enviada", tipo="projeto", pedido=5001, planilha_enviada_em="2026-11-16")
    _medicao(c, so_prevista, 1, "prevista")
    baixada = _obra(c, "Obra Baixa", sinfra)
    c.execute("UPDATE medicoes SET baixa_em='2026-11-16', baixa_motivo='não mediu no mês' WHERE id=?",
              (_medicao(c, baixada, 1, "prevista", tipo="reajuste"),))
    _obra(c, "Obra Encerrando", sinfra, encerramento_iniciado_em="2026-10-01")
    por_comecar, comecou = (_obra(c, f"Obra de {dia}", sinfra, execucao_inicio=dia) for dia in ("2026-11-03", "2026-10-31"))
    c.commit()
    na_fila = {x["contrato_id"] for g in fila_medicoes.lista(c, HOJE)["grupos"] for x in g["linhas"] if x["medicao_id"] is None}
    na_obra = {r[0]: ficha_obra.da_obra(c, r[0], HOJE)["a_iniciar"] for r in c.execute("SELECT id FROM contratos").fetchall()}
    assert {cid for cid, comp in na_obra.items() if comp} == na_fila
    assert (na_obra[so_projeto], na_obra[so_prevista]) == (None, MES)
    assert (na_obra[por_comecar], na_obra[comecou]) == (None, MES)


def test_prevista_que_ja_existe_no_mes_aparece_na_obra_nao_iniciada(conn, cenario):
    """Na obra sem regra de espelho ativa a medicao se lanca a' mao, nasce prevista e segue pela pagina dela: a Nova medicao
    recusa a que ja' existe. A Fila, o Mes e a pagina da obra a recebem, com `a_mao`, em vez de dizer que nao ha' medicao. Com
    a regra ativa, a Nova medicao continua a prevista."""
    from app import ficha_obra, medicoes_mes
    c = conn
    sinfra = c.execute("SELECT orgao_id FROM contratos WHERE id=?", (cenario["a"],)).fetchone()[0]
    a_mao, com_regra = _obra(c, "Obra Lancada", sinfra), _obra(c, "Obra Com Regra", sinfra)
    c.execute("INSERT INTO espelho_regras (contrato_id, situacao, regra, modelos, sha256) VALUES (?,'ativa','{}','{}','x')", (com_regra,))
    baixada = _obra(c, "Obra Baixa", sinfra)
    do_projeto = _medicao(c, a_mao, 3, "prevista", tipo="projeto")
    lancada, prevista = _medicao(c, a_mao, 1, "prevista"), _medicao(c, com_regra, 2, "prevista")
    _medicao(c, a_mao, 2, "prevista", "2026-11")                                                # de outro mes
    c.execute("UPDATE medicoes SET baixa_em='2026-11-16' WHERE id=?", (_medicao(c, baixada, 1, "prevista", tipo="reajuste"),))
    c.commit()
    esperado = {a_mao: {"id": lancada, "medicao": "1ª medição", "a_mao": True},
                com_regra: {"id": prevista, "medicao": "2ª medição", "a_mao": False}, cenario["d"]: None}
    fila = {x["contrato_id"]: x for g in fila_medicoes.lista(c, HOJE)["grupos"] for x in g["linhas"] if x["medicao_id"] is None}
    mes = {x["contrato_id"]: x for g in medicoes_mes.mes(c, HOJE)["grupos"] for x in g["linhas"] if x["nao_iniciada"]}
    for cid, p in esperado.items():
        assert (fila[cid]["prevista"], mes[cid]["prevista"], ficha_obra.da_obra(c, cid, HOJE)["a_iniciar_prevista"]) == (p, p, p)
    assert baixada not in fila and ficha_obra.da_obra(c, baixada, HOJE)["a_iniciar_prevista"] is None
    # sem a de execucao, a de projeto; a obra que ja' mediu no mes nao tem o que iniciar
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (lancada,)); c.commit()
    assert ficha_obra.da_obra(c, a_mao, HOJE)["a_iniciar_prevista"] == {"id": do_projeto, "medicao": "3ª medição de projeto", "a_mao": True}
    _medicao(c, a_mao, 4, "planilha_enviada", pedido=5001, planilha_enviada_em="2026-11-16"); c.commit()
    assert ficha_obra.da_obra(c, a_mao, HOJE)["a_iniciar_prevista"] is None


def test_rota_da_lista(client_admin):
    r = client_admin.get("/api/medicoes/lista")
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"hoje", "em_trabalho", "obras", "planilhas", "limites", "numeros", "grupos", "concluidas"}
    assert r.json()["limites"] == {"dias_alerta": 10, "dias_ruim": 20, "dias_anexar_nota": 7}
    assert r.json()["concluidas"] == []


def test_rota_da_lista_exige_login(client):
    assert client.get("/api/medicoes/lista").status_code == 401


def test_rota_da_lista_e_a_mesma_para_quem_so_consulta(client_admin):
    do_admin = client_admin.get("/api/medicoes/lista").json()
    c = db.get_conn()
    auth.criar_usuario(c, "Diretoria", "diretoria@exemplo.com.br", "senha-forte-123", "diretoria")
    c.close()
    r = client_admin.post("/api/auth/login", json={"email": "diretoria@exemplo.com.br", "senha": "senha-forte-123"})
    client_admin.cookies.set("sessao", r.cookies.get("sessao") or client_admin.cookies.get("sessao"))
    assert client_admin.get("/api/auth/eu").json()["perfil"] == "diretoria"
    assert client_admin.get("/api/medicoes/lista").json() == do_admin


def test_andamento_da_obra_traz_com_quem_e_os_dias_da_mesma_leitura_da_lista(client_admin):
    """Issue #925: a faixa do alto da pagina da medicao (GET /api/medicoes/andamento?contrato_id=) e a lista de Medicoes
    leem com quem esta' e os dias parados da mesma funcao (`fila_medicoes.paradas`)."""
    c = db.get_conn()
    orgao = _orgao(c, "sinfra-suef2", "SINFRA - SUEF II", "sinfra")
    cid = _obra(c, "Obra Faixa", orgao)
    mid = _medicao(c, cid, 3, "planilha_enviada", competencia="2026-11", pedido=1000, planilha_enviada_em="2026-11-20")
    c.commit()
    c.close()
    linha = next(x for x in client_admin.get(f"/api/medicoes/andamento?contrato_id={cid}").json() if x["id"] == mid)
    da_lista = next(x for g in client_admin.get("/api/medicoes/lista").json()["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
    assert linha["com_quem"] == da_lista["com_quem"] == "orgao"
    assert linha["parada"]["dias_uteis"] == da_lista["parada"]["dias_uteis"] is not None
    assert linha["parada"]["desde"] == da_lista["parada"]["desde"] == "2026-11-20"
    # sem a obra, a resposta fica como era (a lista de todas as obras nao paga a conta)
    assert all("parada" not in x for x in client_admin.get("/api/medicoes/andamento").json())


def test_andamento_da_obra_traz_o_ato_da_vez_da_fila(client_admin):
    """Pagina da obra (04/12/2026): o cartao Medicoes em andamento poe o botao do ato de quem opera ("Gerar espelho"),
    o mesmo `acao` da fila; com o orgao ou com o faturamento, nenhum."""
    c = db.get_conn()
    orgao = _orgao(c, "sinfra-suef2", "SINFRA - SUEF II", "sinfra")
    cid = _obra(c, "Obra Ato", orgao)
    m_lotufo = _medicao(c, cid, 3, "boletim_recebido", competencia="2026-10", pedido=1000)
    m_orgao = _medicao(c, cid, 4, "planilha_enviada", competencia="2026-11", pedido=1000, planilha_enviada_em="2026-11-20")
    c.commit()
    c.close()
    por = {x["id"]: x for x in client_admin.get(f"/api/medicoes/andamento?contrato_id={cid}").json()}
    assert por[m_lotufo]["acao"] == fila_medicoes.acao(por[m_lotufo]["passo"]["numero"], "boletim_recebido") == "gerar_espelho"
    assert por[m_orgao]["acao"] is None


def test_rota_do_periodo_confirmado(client_admin):
    c = db.get_conn()
    orgao = _orgao(c, "sinfra-suef2", "SINFRA - SUEF II", "sinfra")
    cid = _obra(c, "Obra Periodo", orgao)
    _medicao(c, cid, 1, "protocolada", competencia="2026-09", periodo_inicio="2026-09-01", periodo_fim="2026-09-30")
    m2 = _medicao(c, cid, 2, "planilha_gerada", competencia="2026-10", pedido=100, periodo_inicio="2026-10-03", periodo_fim="2026-10-31")
    c.commit()
    c.close()
    r = client_admin.post(f"/api/medicoes/{m2}/periodo-confirmado")
    assert r.status_code == 201, r.text
    r = client_admin.post(f"/api/medicoes/{m2}/periodo-confirmado")
    assert r.status_code in (400, 409, 422) and "já foi confirmado" in r.text


def test_revisao_enviada_recomeca_a_conta_na_lista_e_na_pagina(conn, cenario, monkeypatch):
    """Gate Sol (PR #553) e #925: a medicao com a revisao da planilha/carta reenviada conta "com o orgao ha" do envio
    MAIS RECENTE, na lista (e na faixa da pagina, que le a mesma `parada`) e no painel do passo (`dias_uteis_no_orgao`)."""
    from app import api_medicoes, medicoes, tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c, ids = conn, cenario
    uid = c.execute("SELECT id FROM usuarios LIMIT 1").fetchone()[0]
    mid = ids["c3"]                                   # planilha enviada em 10/11
    for versao, enviado in ((1, "2026-11-10 14:00:00"), (2, "2026-11-16 14:00:00")):
        pid = c.execute("INSERT INTO medicao_planilhas (medicao_id, versao, periodo_inicio, periodo_fim, valor_pedido_centavos, "
                        "acumulado_anterior_centavos, origem, motivo) VALUES (?,?, '2026-10-01', '2026-10-31', 70001, 0, 'manual', ?)",
                        (mid, versao, None if versao == 1 else "Rev01")).lastrowid
        envio = c.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, enviado_em) "
                          "VALUES ('planilha', ?, 'eng@exemplo.com.br', '[]', '[]', 'Planilha', ?)", (uid, enviado)).lastrowid
        c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_id) VALUES (?,?,?)", (mid, pid, envio))
    c.commit()
    linha = next(x for g in fila_medicoes.lista(c, HOJE)["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
    m = medicoes.detalhe(c, mid)
    painel = api_medicoes._dias_uteis_no_orgao(m, api_medicoes._ultimo_envio_planilha(c, m))
    assert linha["parada"]["desde"] == "2026-11-16"
    assert linha["parada"]["dias_uteis"] == painel == 2


# --- a linha do orgao com o SIGA, o "Anexar PDF da nota" e a baixa (#925, prototipo aprovado de 03/12/2026) -------------

def test_linha_do_orgao_leva_o_processo_do_siga_ou_sem_processo(conn, cenario, monkeypatch):
    ids = cenario
    posicao = {"processo_id": 7, "setor": "GSPO", "link": None, "dias_uteis": 4, "dias_sem_movimentacao": 12, "ultima_em": None,
               "sobrestado": True, "lido_em": "2026-11-18T12:00:00+00:00", "situacao_tempo": "sobrestado"}
    pedidas = []

    def posicao_das_medicoes(c, mids, hoje):
        pedidas.append(sorted(mids))
        return {ids["c3"]: posicao}
    monkeypatch.setattr(fila_medicoes.siga, "posicao_das_medicoes", posicao_das_medicoes)
    linhas = _da_lista(fila_medicoes.lista(conn, HOJE))
    assert pedidas == [sorted([ids["c3"], ids["c2"]])]          # uma leitura so', das linhas do orgao
    assert linhas[ids["c3"]]["siga"] == {"sem_processo": False, "processo_id": 7, "setor": "GSPO", "link": None,
                                         "dias_sem_movimentacao": 12, "sobrestado": True,
                                         "lido_em": "2026-11-18T12:00:00+00:00", "situacao_tempo": "sobrestado"}
    assert linhas[ids["c2"]]["siga"] == {"sem_processo": True}
    assert linhas[ids["a5"]]["siga"] is None and linhas[ids["f2"]]["siga"] is None


@pytest.mark.parametrize("dias, ato", [(None, None), (0, None), (6, None), (7, "anexar_nota"), (30, "anexar_nota")])
def test_faturamento_parado_ha_7_dias_uteis_ganha_anexar_a_nota(dias, ato):
    assert fila_medicoes.acao_na_lista(4, "espelho_enviado", dias) == ato
    # nos outros passos o ato e' o da fila, com ou sem dias
    assert fila_medicoes.acao_na_lista(5, "nota_emitida", dias) == "enviar_nota"
    assert fila_medicoes.acao_na_lista(2, "planilha_enviada", dias) is None


def test_linha_do_faturamento_parada_traz_o_ato_e_o_limite_vem_do_servidor(conn, cenario):
    ids = cenario
    f9 = _medicao(conn, ids["d"], 3, "espelho_enviado", "2026-09", pedido=1000, aprovado=1000, planilha_enviada_em="2026-09-20")
    _email_ao_faturamento(conn, 1, f9, "2026-11-05 14:00:00")        # 9 dias uteis ate' 18/11
    conn.commit()
    r = fila_medicoes.lista(conn, HOJE)
    assert r["limites"] == {"dias_alerta": 10, "dias_ruim": 20, "dias_anexar_nota": 7}
    linhas = _da_lista(r)
    assert (linhas[f9]["com_quem"], linhas[f9]["parada"]["dias_uteis"], linhas[f9]["acao"]) == ("faturamento", 9, "anexar_nota")
    assert linhas[ids["f2"]]["acao"] is None                          # enviado hoje: a vez e' so' do faturamento


def test_baixa_so_vale_na_medicao_prevista(conn, cenario):
    """A regra da frente 1b (`medicoes.SQL_COM_BAIXA`): a baixa so' vale enquanto a medicao esta' prevista."""
    ids = cenario
    assert fila_medicoes.com_baixa(conn) == set()                     # sem baixa, nenhuma
    prevista = _medicao(conn, ids["c"], 4, "prevista", "2026-11")
    conn.execute("UPDATE medicoes SET baixa_em='2026-11-17 10:00:00' WHERE id IN (?, ?, ?)", (ids["c2"], ids["h4"], prevista))
    conn.commit()
    assert fila_medicoes.com_baixa(conn) == {prevista}
    assert fila_medicoes.baixas_na(conn) == {(ids["c"], "2026-11")}
    r = fila_medicoes.lista(conn, HOJE)
    assert ids["c2"] in _da_lista(r) and ids["c3"] in _da_lista(r)
    assert ids["h4"] in [x["medicao_id"] for x in r["concluidas"]]


# --- a revisao da planilha/carta registrada e ainda nao enviada -----------------------------------------------------

def _versao(c, mid, versao, criado_em):
    c.execute("INSERT INTO medicao_planilhas (medicao_id, versao, valor_pedido_centavos, acumulado_anterior_centavos, "
              "origem, criado_em, motivo) VALUES (?,?,70001,0,'manual',?,?)",
              (mid, versao, criado_em, "Ajuste do período" if versao > 1 else None))


def test_revisao_nao_enviada_fica_com_a_lotufo_em_todas_as_vistas_ate_sair(conn, cenario):
    """A planilha/carta foi ao orgao, mas ha' uma versao mais nova registrada e nao enviada: a vez volta ao passo 1,
    como na pagina da medicao, com a Lotufo, contando do dia da revisao. O dinheiro segue em analise (a 1a versao esta'
    com o orgao). Enviada a revisao, volta ao orgao."""
    from app import auditoria, avisos_medicao, medicao_planilhas, medicoes_mes, siga
    c, mid = conn, cenario["c3"]
    c.execute("UPDATE orgaos SET regras='{\"prazo_boletim_dias\": 3}'")
    _versao(c, mid, 1, "2026-11-09 15:00:00")
    processo = c.execute("INSERT INTO siga_processos (codigo, numero, medicao_id) VALUES ('P1', 'PRO-1', ?)", (mid,)).lastrowid
    c.commit()

    def leituras():
        fila = _linhas(fila_medicoes.fila(c, HOJE, MES))[mid]
        mes = next(x for g in medicoes_mes.mes(c, HOJE)["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
        lidas = [(x["passo"]["nome"], x["com_quem"], x["acao"], x["parada"]["desde"])
                 for x in (fila, _da_lista(fila_medicoes.lista(c, HOJE))[mid], mes)]
        (x,) = siga._medicoes_do_processo(c, {"id": processo}, {})      # a pagina do processo do SIGA
        assert (x["passo_nome"], x["com_quem"], x["acao"]) == lidas[0][:3]
        return lidas

    def cobrancas():
        return [a["medicao_id"] for a in avisos_medicao.avisos(c, HOJE) if a["tipo"] == "pedido_sem_boletim"]

    com_o_orgao = [("Análise do órgão", "orgao", None, "2026-11-10")] * 3
    assert leituras() == com_o_orgao and mid in cobrancas()

    # duas revisoes por enviar: a vez e' da Lotufo desde a primeira. 01:00 UTC do dia 14 e' dia 13 em Cuiaba
    _versao(c, mid, 2, "2026-11-14 01:00:00")
    _versao(c, mid, 3, "2026-11-17 15:00:00")
    c.commit()
    assert leituras() == [("Planilha e carta", "lotufo", "enviar_revisao", "2026-11-13")] * 3
    assert mid not in cobrancas()               # nao se cobra do orgao o que falta a Lotufo mandar
    f = fila_medicoes.fila(c, HOJE, MES)
    assert f["numeros"]["com"]["orgao"]["quantidade"] == 3 and f["numeros"]["com"]["lotufo"]["quantidade"] == 4
    quadro = next(x for g in f["quadro"] for x in g["linhas"] if x["obra"] == "Obra C")
    assert [(p["numero"], p["situacao"]) for p in quadro["passos"]][:3] == [(1, "atual"), (2, "futuro"), (3, "futuro")]
    assert quadro["passos"][0]["parada"]["desde"] == "2026-11-13"
    mes = medicoes_mes.mes(c, HOJE)
    linha = next(x for g in mes["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
    assert (linha["etapa"], linha["valor_centavos"], linha["siga"]) == ("em_analise", 70001, None)
    assert next(e for e in mes["faixas"]["todos"]["etapas"] if e["etapa"] == "em_analise")["valor_centavos"] == 70001

    with db.mutacao(c):
        auditoria.registrar(c, None, medicao_planilhas.ENVIO, "medicao", mid, None, {"versao": 3})
    assert leituras() == com_o_orgao and mid in cobrancas()


def test_revisao_nao_enviada_com_pedido_do_orgao_segue_como_atender_pedido():
    """O pedido do orgao em aberto continua mandando no ato, antes e depois de registrar a revisao (#957)."""
    assert fila_medicoes.acao(1, "planilha_enviada") == "enviar_revisao"
    assert fila_medicoes.acao(1, "planilha_enviada", pedido=True) == "atender_pedido"
    assert fila_medicoes.acao(1, "planilha_gerada") == "enviar_planilha"


def test_revisao_do_reajuste_com_planilha_propria_fica_na_linha_dele(conn, cenario):
    """O reajuste que foi ao orgao com planilha/carta propria (#966) tem o envio so' dele. Com a revisao de uma das duas
    por enviar, cada uma fica na propria linha: o "Enviar revisão" abre a medicao que tem a revisao, e a outra segue com o
    orgao, com a data dela. Sem revisao por enviar, ou com a das duas, voltam a uma linha so'."""
    from app import api_inicio, auditoria, medicao_planilhas, medicoes_mes
    c, exe = conn, cenario["c3"]
    reaj = _medicao(c, cenario["c"], 3, "planilha_enviada", tipo="reajuste", pedido=5000, planilha_enviada_em="2026-11-12")
    _versao(c, exe, 1, "2026-11-09 15:00:00")
    _versao(c, reaj, 1, "2026-11-11 15:00:00")
    c.commit()

    def linhas():
        def ler(grupos):
            return sorted((tuple(x["medicao_ids"]), x["medicao_id"], x["passo"]["nome"], x["com_quem"], x["acao"],
                           x["parada"]["desde"]) for g in grupos for x in g["linhas"] if {exe, reaj} & set(x["medicao_ids"]))
        fila, quadro, mes = (ler(r["grupos"]) for r in (fila_medicoes.lista(c, HOJE), fila_medicoes.fila(c, HOJE, MES),
                                                       medicoes_mes.mes(c, HOJE)))
        assert fila == quadro == mes
        # cada metade, na pagina da obra e na da medicao, diz o mesmo que a linha dela
        pagina = {x["id"]: (x["com_quem"], x["acao"], x["parada"]["desde"])
                  for x in api_inicio.andamento(cenario["c"], None, None, c)}
        assert all(pagina[i] == x[3:] for x in fila for i in x[0])
        return fila

    com_o_orgao = ("Análise do órgão", "orgao", None)
    juntas = [((exe, reaj), exe, *com_o_orgao, "2026-11-10")]
    assert linhas() == juntas
    _versao(c, reaj, 2, "2026-11-16 15:00:00")
    c.commit()
    assert linhas() == [((exe,), exe, *com_o_orgao, "2026-11-10"),
                        ((reaj,), reaj, "Planilha e carta", "lotufo", "enviar_revisao", "2026-11-16")]
    _versao(c, exe, 2, "2026-11-17 15:00:00")
    c.commit()
    assert linhas() == [((exe, reaj), exe, "Planilha e carta", "lotufo", "enviar_revisao", "2026-11-16")]
    with db.mutacao(c):
        for i in (exe, reaj):
            auditoria.registrar(c, None, medicao_planilhas.ENVIO, "medicao", i, None, {"versao": 2})
    assert linhas() == juntas


def test_revisao_da_medicao_leva_o_reajuste_que_foi_na_carta_dela(conn, cenario):
    """O reajuste sem planilha/carta propria vai na da medicao: a revisao dela por enviar e' das duas, numa linha so'."""
    c, exe = conn, cenario["c3"]
    reaj = _medicao(c, cenario["c"], 3, "planilha_enviada", tipo="reajuste", pedido=5000, planilha_enviada_em="2026-11-10")
    _versao(c, exe, 1, "2026-11-09 15:00:00")
    _versao(c, exe, 2, "2026-11-16 15:00:00")
    c.commit()
    x = _da_lista(fila_medicoes.lista(c, HOJE))[exe]
    assert (x["medicao_ids"], x["acao"]) == ([exe, reaj], "enviar_revisao")

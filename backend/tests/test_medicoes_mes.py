"""Lista de Medicoes, vistas Mes e 12 meses (issue #925, prototipo aprovado de 03/12/2026): cada obra na competencia
etapa por etapa no valor cheio, a faixa e o subtotal do contratante, a nao iniciada e o encerramento, o "em aberto ha'"
do protocolado sem prazo do orgao, a matriz sem atraso com o inicio do contrato, o CSV e as rotas. Obras e valores
ficticios (o cenario e' o de `test_fila_medicoes`)."""
import datetime

import pytest

from app import db, fila_medicoes, medicoes_mes
from tests.test_fila_medicoes import HOJE, MES, _da_lista, _medicao, _obra, _orgao, cenario, conn  # noqa: F401  (fixtures)


def _linhas(r):
    return {x["medicao_id"] or f"obra:{x['contrato_id']}": x for g in r["grupos"] for x in g["linhas"]}


def test_mes_traz_cada_obra_etapa_por_etapa_no_valor_cheio(conn, cenario):
    ids = cenario
    r = medicoes_mes.mes(conn, HOJE)
    assert (r["competencia"], r["em_trabalho"], r["primeira"]) == (MES, MES, "2025-01")
    linhas = _linhas(r)
    etapas = {k: x["etapa"] for k, x in linhas.items()}
    assert etapas == {ids["a5"]: "boletim", ids["b12"]: "nota", ids["c3"]: "em_analise", ids["f2"]: "boletim",
                      ids["g9"]: "protocolado", ids["h4"]: "protocolado", ids["k7"]: "recebido", ids["m8"]: "a_enviar",
                      ids["p1"]: "nota", f"obra:{ids['d']}": "a_enviar", f"obra:{ids['x']}": "a_enviar"}
    a = linhas[ids["a5"]]
    assert (a["medicao"], a["medicao_ids"], a["passo"], a["com_quem"], a["acao"]) == (
        "5ª medição e reajuste", [ids["a5"], ids["a5r"]], {"numero": 3, "nome": "Espelhos"}, "lotufo", "enviar_espelho")
    assert a["parada"] == {"dias_uteis": 10, "desde": "2026-11-04", "hoje": False, "tom": "alerta"}
    assert a["etapas"]["em_analise"] == {"situacao": "feito", "data": "2026-10-20"}
    assert a["etapas"]["boletim"]["situacao"] == "atual" and a["boletim_em"] == "2026-11-03"
    assert (a["pedido_centavos"], a["aprovado_centavos"], a["valor_centavos"]) == (103002, 102998, 102998)
    # consorcio: o valor cheio, nao a cota de 50%
    b = linhas[ids["b12"]]
    assert (b["pedido_centavos"], b["aprovado_centavos"], b["valor_centavos"], b["abaixo_do_pedido_centavos"]) == (
        200003, 190000, 190000, 10003)
    # a obra sem o passo "Envio da nota" nao tem a coluna Protocolado
    assert "protocolado" not in linhas[ids["p1"]]["etapas"]
    # a planilha gerada e nao enviada: A enviar, sem valor
    assert linhas[ids["m8"]]["valor_centavos"] is None


def test_protocolado_conta_dias_corridos_do_primeiro_protocolo_sem_prazo_do_orgao(conn, cenario):
    ids = cenario
    linhas = _linhas(medicoes_mes.mes(conn, HOJE))
    g, h = linhas[ids["g9"]], linhas[ids["h4"]]
    assert g["protocolo"] == {"desde": "2026-10-01", "em_aberto_dias": 48, "revisao": None}
    assert h["protocolo"]["em_aberto_dias"] == 8
    assert (g["parada"], g["com_quem"], g["acao"]) == (None, None, None)
    assert "atrasado" not in str(g) and "alem_do_prazo" not in str(g)


def test_obra_que_nao_envia_a_nota_espera_o_pagamento_sem_tom_de_critico(conn, cenario):
    """docs/adr/0023: no Pagamento, nunca critico. A obra sem o passo "Envio da nota" continua na etapa Nota, mas a vez e' do
    orgao, como na pagina da medicao. Onde a nota ainda depende do nosso envio, o vermelho continua."""
    ids = cenario
    conn.execute("UPDATE medicoes SET nota_emitida_em='2026-10-13' WHERE id IN (?, ?)", (ids["p1"], ids["b12"]))
    conn.commit()
    linhas = _linhas(medicoes_mes.mes(conn, HOJE))
    p, b = linhas[ids["p1"]], linhas[ids["b12"]]
    unica = fila_medicoes.paradas(conn, HOJE)[ids["p1"]]
    assert (unica["situacao"], unica["dias_uteis"] >= fila_medicoes.DIAS_RUIM_NA_LISTA) == ("andamento", True)
    assert (p["etapa"], p["passo"], p["com_quem"], p["acao"]) == ("nota", {"numero": 6, "nome": "Pagamento"}, "orgao", None)
    assert (p["parada"]["dias_uteis"], p["parada"]["desde"], p["parada"]["tom"]) == (unica["dias_uteis"], "2026-10-13", "neutro")
    assert (b["etapa"], b["com_quem"], b["parada"]["tom"]) == ("nota", "lotufo", "ruim")
    celula = {o["contrato_id"]: o["celulas"][-1] for g in medicoes_mes.doze_meses(conn, HOJE)["grupos"] for o in g["obras"]}
    assert (celula[ids["p"]]["etapa"], celula[ids["p"]]["passo"], celula[ids["p"]]["situacao"]) == ("nota", "Pagamento", "andamento")
    assert celula[ids["b"]]["situacao"] == "critico"


def test_protocolado_de_novo_em_outro_dia_leva_so_o_numero_da_revisao(conn, cenario):
    """A tela escreve "Rev. N": o Mes manda o numero das reapresentacoes, e nao o conjunto com as datas (que a tela
    nao desenha e derrubava a pagina inteira). O "desde" segue o do primeiro protocolo (#914)."""
    ids = cenario
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-11-12', 'manual')", (ids["h4"],))
    conn.commit()
    assert _linhas(medicoes_mes.mes(conn, HOJE))[ids["h4"]]["protocolo"] == {
        "desde": "2026-11-10", "em_aberto_dias": 8, "revisao": 1}
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-11-16', 'manual')", (ids["h4"],))
    conn.commit()
    assert _linhas(medicoes_mes.mes(conn, HOJE))[ids["h4"]]["protocolo"]["revisao"] == 2


def test_protocolado_de_novo_com_o_pedido_do_orgao_aberto_continua_com_a_revisao(conn, cenario, monkeypatch):
    """O orgao devolveu a nota e o pedido segue aberto: o tempo parado conta do pedido, e a linha nao perde o "Rev. N"."""
    ids = cenario
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-11-12', 'manual')", (ids["h4"],))
    conn.commit()
    monkeypatch.setattr(medicoes_mes.fila_medicoes, "pedidos", lambda conn: {ids["h4"]: datetime.date(2026, 11, 11)})
    x = _linhas(medicoes_mes.mes(conn, HOJE))[ids["h4"]]
    assert (x["acao"], x["parada"]["desde"]) == ("atender_pedido", "2026-11-11")
    assert x["protocolo"] == {"desde": "2026-11-10", "em_aberto_dias": 8, "revisao": 1}


def test_nao_iniciada_e_obra_em_encerramento(conn, cenario):
    ids = cenario
    d = _linhas(medicoes_mes.mes(conn, HOJE))[f"obra:{ids['d']}"]
    assert (d["nao_iniciada"], d["medicao"], d["com_quem"], d["acao"], d["ultima_competencia"]) == (
        True, None, "lotufo", "iniciar_medicao", None)
    assert _linhas(medicoes_mes.mes(conn, HOJE))[f"obra:{ids['x']}"]["ultima_competencia"] == "2024-12"
    conn.execute("UPDATE contratos SET encerramento_iniciado_em='2026-11-01' WHERE id=?", (ids["x"],))
    conn.execute("UPDATE contratos SET execucao_inicio='2026-11-03' WHERE id=?", (ids["d"],))   # comeca depois
    conn.commit()
    r = medicoes_mes.mes(conn, HOJE)
    assert f"obra:{ids['x']}" not in _linhas(r) and f"obra:{ids['d']}" not in _linhas(r)
    assert [o["obra"] for o in r["encerramento"]] == ["Obra X"]
    # a obra em encerramento COM medicao na competencia continua, com o selo
    conn.execute("UPDATE contratos SET encerramento_iniciado_em='2026-11-01' WHERE id=?", (ids["c"],))
    conn.commit()
    assert _linhas(medicoes_mes.mes(conn, HOJE))[ids["c3"]]["encerrando"] is True


def test_faixa_e_subtotal_do_contratante(conn, cenario):
    r = medicoes_mes.mes(conn, HOJE)
    todos = r["faixas"]["todos"]
    por = {e["etapa"]: e for e in todos["etapas"]}
    assert (por["a_enviar"]["obras"], por["a_enviar"]["valor_centavos"]) == (3, None)       # D, X e a planilha de M
    assert (por["boletim"]["linhas"], por["boletim"]["valor_centavos"]) == (2, 102998 + 40000)
    assert (por["recebido"]["linhas"], por["recebido"]["valor_centavos"]) == (1, 60000)
    soma = sum(e["valor_centavos"] for e in todos["etapas"] if e["etapa"] != "a_enviar")
    assert todos["total_centavos"] == soma
    assert (todos["obras"], todos["obras_enviaram"]) == (11, 8)
    assert set(r["faixas"]["por_contratante"]) == {"SINFRA", "MTPAR"}
    assert r["faixas"]["por_contratante"]["MTPAR"]["obras_enviaram"] == 0
    sinfra = next(g for g in r["grupos"] if g["contratante"] == "SINFRA")
    assert [g["contratante"] for g in r["grupos"]] == ["SINFRA", "MTPAR"]
    assert sinfra["obras"] == 10
    assert sinfra["pedido_centavos"] == sum(x["pedido_centavos"] or 0 for x in sinfra["linhas"])


def test_obras_que_enviaram_na_lista_e_no_mes_sao_o_mesmo_numero(conn, cenario):
    """A Inicio (que le a lista) e o Mes dizem "X de Y obras enviaram" pela mesma conta: a obra em encerramento sem
    medicao no mes nao conta, e a nao iniciada e a que so' tem a planilha gerada nao contam como enviadas."""
    ids = cenario

    def iguais(esperado):
        faixa = medicoes_mes.mes(conn, HOJE)["faixas"]["todos"]
        planilhas = fila_medicoes.lista(conn, HOJE)["planilhas"]
        assert planilhas == {"obras": faixa["obras"], "obras_enviaram": faixa["obras_enviaram"],
                             "esperam": [{"passo": 2, "obras": 1}]}
        assert (planilhas["obras_enviaram"], planilhas["obras"]) == esperado
    iguais((8, 11))
    # entrou em encerramento sem ter enviado nada: sai da conta, e ninguem passou a ter enviado
    conn.execute("UPDATE contratos SET encerramento_iniciado_em='2026-11-01' WHERE id=?", (ids["x"],))
    conn.commit()
    iguais((8, 10))
    # na virada do mes nenhuma medicao da competencia nova existe ainda: zero enviaram
    dezembro = datetime.date(2026, 12, 4)
    r = fila_medicoes.lista(conn, dezembro)
    faixa = medicoes_mes.mes(conn, dezembro)["faixas"]["todos"]
    assert r["planilhas"] == {"obras": faixa["obras"], "obras_enviaram": 0, "esperam": []} and faixa["obras_enviaram"] == 0


def test_enviaram_mais_as_linhas_a_enviar_mais_as_que_esperam_da_o_total(conn, cenario):
    """Inicio: "X de Y obras enviaram", as linhas a enviar embaixo e as registradas sem o passo da planilha fecham com o
    total, e cada uma destas conta no passo que a Fila mostra: so' a MT-PAR espera o boletim; na Saude e na prefeitura falta
    o espelho. A obra que so' comeca depois da competencia nao entra em nenhum dos tres, nem no total do alto da pagina."""
    from app import inicio
    ids = cenario

    def confere():
        r = fila_medicoes.lista(conn, HOJE)
        n = r["planilhas"]
        a_enviar = {x["contrato_id"] for g in r["grupos"] for x in g["linhas"]
                    if x["competencia"] == MES and x["acao"] in ("iniciar_medicao", "enviar_planilha")}
        esperam = {e["passo"]: e["obras"] for e in n["esperam"]}
        assert n["obras_enviaram"] + len(a_enviar) + sum(esperam.values()) == n["obras"]
        na_fila = [x["passo"]["numero"] for g in r["grupos"] for x in g["linhas"]
                   if x["competencia"] == MES and x["acao"] in ("registrar_boletim", "gerar_espelho")]
        assert esperam == {p: na_fila.count(p) for p in set(na_fila)}
        return n, a_enviar, inicio.painel(conn, HOJE)["obras"]["ativas"]
    n, a_enviar, no_alto = confere()
    assert (n["esperam"], a_enviar) == ([{"passo": 2, "obras": 1}], {ids["d"], ids["x"]})
    conn.execute("UPDATE contratos SET execucao_inicio='2026-11-03' WHERE id=?", (ids["d"],))   # comeca no mes seguinte
    conn.commit()
    depois, a_enviar, alto_depois = confere()
    assert a_enviar == {ids["x"]}
    assert (depois["obras"], alto_depois) == (n["obras"] - 1, no_alto - 1)
    # com a planilha registrada, a obra volta a' lista e ao total
    _medicao(conn, ids["d"], 1, "planilha_gerada")
    assert confere()[1] == {ids["x"], ids["d"]}
    # a Saude e a prefeitura nao tem o passo do boletim: registrada a planilha, falta o espelho
    for chave, familia in (("saude", "ses"), ("municipio", "prefeitura")):
        o = _obra(conn, f"Obra {chave}", _orgao(conn, chave, f"Órgão {chave}", familia))
        assert o in confere()[1]                    # nao iniciada: entre as linhas a enviar
        _medicao(conn, o, 1, "planilha_gerada", pedido=70001)
        assert o not in confere()[1]
    assert confere()[0]["esperam"] == [{"passo": 2, "obras": 1}, {"passo": 3, "obras": 2}]


def test_obra_so_com_o_passo_do_pagamento_e_planilha_registrada_nao_derruba_a_fila(conn, cenario):
    """O cadastro aceita `passos_medicao: [pagamento]`. Com a planilha registrada, a medicao dessa obra nao tem passo da vez no
    Mes (o Pagamento encerra a fila); a leitura da Fila e a da Inicio continuam, e a obra segue no total."""
    from app import inicio
    ids = cenario
    antes = fila_medicoes.lista(conn, HOJE)["planilhas"]
    conn.execute("UPDATE contratos SET passos_medicao='[\"pagamento\"]' WHERE id=?", (ids["d"],))
    m = _medicao(conn, ids["d"], 1, "planilha_gerada", pedido=70001)
    linha = _linhas(medicoes_mes.mes(conn, HOJE))[m]
    assert (linha["etapa"], linha["passo"]) == ("a_enviar", None)
    depois = fila_medicoes.lista(conn, HOJE)["planilhas"]
    assert (depois["obras"], depois["obras_enviaram"]) == (antes["obras"], antes["obras_enviaram"])
    assert depois["esperam"] == [*antes["esperam"], {"passo": 6, "obras": 1}]       # so' falta o pagamento
    assert inicio.painel(conn, HOJE)["competencia"] == MES


def test_competencia_anterior_e_futura(conn, cenario):
    ids = cenario
    r = medicoes_mes.mes(conn, HOJE, "2026-09")
    linhas = _linhas(r)
    assert linhas[ids["a4"]]["etapa"] == "nota" and linhas[ids["g8"]]["etapa"] == "protocolado"
    with pytest.raises(ValueError):
        medicoes_mes.mes(conn, HOJE, "2026-11")


def test_baixa_tem_a_mesma_regra_nas_tres_vistas(conn, cenario):
    """A baixa (so' na medicao prevista, `medicoes.SQL_COM_BAIXA`, a regra da frente 1b) nao aparece na Fila, no
    Mes nem nos 12 meses, mas conta como existente na competencia: a obra que so' tinha ela nao ganha o "Iniciar
    medição" e, nos 12 meses, a celula diz "baixada" (nao "A enviar")."""
    ids = cenario
    d1 = _medicao(conn, ids["d"], 1, "prevista")
    conn.execute("UPDATE medicoes SET baixa_em='2026-11-17 10:00:00' WHERE id=?", (d1,))
    conn.commit()
    assert fila_medicoes.com_baixa(conn) == {d1} and fila_medicoes.baixas_na(conn) == {(ids["d"], MES)}
    fila, mes = _da_lista(fila_medicoes.lista(conn, HOJE)), _linhas(medicoes_mes.mes(conn, HOJE))
    for vista in (fila, mes):
        assert d1 not in vista and f"obra:{ids['d']}" not in vista              # nem a medicao, nem o "Iniciar"
        assert f"obra:{ids['x']}" in vista                                      # a outra nao iniciada continua
    m = medicoes_mes.doze_meses(conn, HOJE)
    d = next(o for g in m["grupos"] for o in g["obras"] if o["contrato_id"] == ids["d"])
    assert d["celulas"][-1] == {"baixada": True}


def test_baixa_em_medicao_que_ja_seguiu_nao_vale(conn, cenario):
    """A baixa so' vale enquanto a medicao esta' prevista: a que seguiu depois (com `baixa_em` preenchido e outro
    estado) volta a contar e continua na Fila, no Mes e nas concluidas."""
    ids = cenario
    conn.execute("UPDATE medicoes SET baixa_em='2026-11-17 10:00:00' WHERE id IN (?, ?, ?)",
                 (ids["c3"], ids["a5"], ids["h4"]))
    conn.commit()
    assert fila_medicoes.com_baixa(conn) == set() and fila_medicoes.baixas_na(conn) == set()
    r = fila_medicoes.lista(conn, HOJE)
    fila, mes = _da_lista(r), _linhas(medicoes_mes.mes(conn, HOJE))
    for vista in (fila, mes):
        assert ids["c3"] in vista and ids["a5"] in vista
        assert vista[ids["a5"]]["medicao_ids"] == [ids["a5"], ids["a5r"]]      # o par continua junto
    assert ids["h4"] in [x["medicao_id"] for x in r["concluidas"]]


def test_obra_nao_iniciada_traz_a_ultima_competencia_na_fila_e_no_mes(conn, cenario):
    ids = cenario
    fila, mes = _da_lista(fila_medicoes.lista(conn, HOJE)), _linhas(medicoes_mes.mes(conn, HOJE))
    for vista in (fila, mes):
        assert vista[f"obra:{ids['x']}"]["ultima_competencia"] == "2024-12"
        assert vista[f"obra:{ids['d']}"]["ultima_competencia"] is None          # "sem medições"
    assert fila[ids["c3"]]["ultima_competencia"] is None                        # so' na nao iniciada


def test_linha_do_mes_diz_se_o_contrato_esta_ativo(conn, cenario):
    """A janela "Nova medição" lista as obras do Mes so' com o contrato ativo; a encerrada com medicao na competencia
    (a Obra Hist, em abril) aparece no Mes com `ativa` falso."""
    assert all(x["ativa"] for x in _linhas(medicoes_mes.mes(conn, HOJE)).values())
    abril = {x["obra"]: x["ativa"] for g in medicoes_mes.mes(conn, HOJE, "2026-04")["grupos"] for x in g["linhas"]}
    assert abril["Obra Hist"] is False and abril["Obra D"] is True       # a D, nao iniciada em abril


def test_sem_ver_siga_a_fila_e_o_mes_saem_sem_o_siga(conn, cenario, monkeypatch):
    """O SIGA da linha do orgao segue a regra unica de quem le o SIGA (#829): sem `com_siga`, nulo e sem ler o SIGA."""
    ids = cenario
    pedidas = []
    monkeypatch.setattr(fila_medicoes.siga, "posicao_das_medicoes", lambda c, mids, hoje: pedidas.append(mids) or {})
    fila = _da_lista(fila_medicoes.lista(conn, HOJE, com_siga=False))
    mes = _linhas(medicoes_mes.mes(conn, HOJE, com_siga=False))
    assert fila[ids["c3"]]["com_quem"] == mes[ids["c3"]]["com_quem"] == "orgao"
    assert fila[ids["c3"]]["siga"] is None and mes[ids["c3"]]["siga"] is None and pedidas == []
    assert _da_lista(fila_medicoes.lista(conn, HOJE))[ids["c3"]]["siga"] == {"sem_processo": True}
    assert _linhas(medicoes_mes.mes(conn, HOJE))[ids["c3"]]["siga"] == {"sem_processo": True}


def test_rotas_da_fila_e_do_mes_cortam_o_siga_de_quem_nao_tem_ver_siga(client_admin, monkeypatch):
    from app import api_inicio, permissoes
    pedidos = []
    monkeypatch.setattr(api_inicio.fila_medicoes, "lista", lambda conn, com_siga: pedidos.append(("lista", com_siga)) or {})
    monkeypatch.setattr(api_inicio.medicoes_mes, "mes",
                        lambda conn, competencia, com_siga: pedidos.append(("mes", com_siga)) or {})
    assert client_admin.get("/api/medicoes/lista").status_code == 200
    assert client_admin.get("/api/medicoes/mes").status_code == 200
    monkeypatch.setitem(permissoes.PERFIS, "admin", permissoes.PERFIS["admin"] - {permissoes.VER_SIGA})
    assert client_admin.get("/api/medicoes/lista").status_code == 200
    assert client_admin.get("/api/medicoes/mes").status_code == 200
    assert pedidos == [("lista", True), ("mes", True), ("lista", False), ("mes", False)]


def test_doze_meses_sem_atraso_com_o_inicio_do_contrato(conn, cenario):
    ids = cenario
    conn.execute("UPDATE contratos SET execucao_inicio='2026-08-10' WHERE id=?", (ids["a"],))
    conn.execute("UPDATE contratos SET encerramento_iniciado_em='2026-11-01' WHERE id=?", (ids["k"],))
    _medicao(conn, ids["h"], 3, "recebida", "2026-09", pedido=1000, recebida_em="2026-10-30")
    conn.commit()
    r = medicoes_mes.doze_meses(conn, HOJE)
    assert r["competencias"][0] == "2025-11" and r["competencias"][-1] == MES
    obras = {o["contrato_id"]: o for g in r["grupos"] for o in g["obras"]}
    a = obras[ids["a"]]["celulas"]
    assert a[:9] == [None] * 9                                 # antes de ago/2026: vazio
    assert a[9] == {"sem_medicao": True}                        # ago/2026, sem medicao
    assert (a[10]["etapa"], a[10]["situacao"]) == ("nota", "breve")       # a4, nota emitida em 03/11: 11 dias uteis
    assert (a[11]["etapa"], a[11]["situacao"], a[11]["medicao"]) == ("boletim", "breve", "5ª medição e reajuste")
    g = obras[ids["g"]]["celulas"]
    assert (g[11]["etapa"], g[11]["situacao"]) == ("protocolado", "andamento")     # alem do prazo, sem atraso
    h = obras[ids["h"]]["celulas"]
    assert (h[10]["etapa"], h[10]["situacao"]) == ("recebido", "recebida")
    assert obras[ids["k"]]["encerrando"] is True
    # a obra sem medicao na competencia em trabalho: A enviar; nos meses anteriores, sem medicao
    x = obras[ids["x"]]["celulas"]
    assert (x[11]["etapa"], x[11]["nao_iniciada"], x[11]["situacao"]) == ("a_enviar", True, "andamento")
    assert x[10] == {"sem_medicao": True}
    assert "atrasado" not in str(r)


def test_situacao_da_celula_segue_o_criterio_10_20():
    ctx = object.__new__(medicoes_mes._Contexto)
    def celula(etapa, dias):
        return ctx.situacao({"etapa": etapa, "parada": {"dias_uteis": dias, "tom": fila_medicoes.tom_na_lista(dias)}})
    assert [celula("boletim", d) for d in (None, 0, 9, 10, 19, 20)] == [
        "andamento", "andamento", "andamento", "breve", "breve", "critico"]
    assert celula("protocolado", 80) == "andamento" and celula("recebido", 80) == "recebida"


def test_recorte_e_csv_no_valor_cheio(conn, cenario):
    r = medicoes_mes.mes(conn, HOJE)
    so_boletim = medicoes_mes.recorte(r, etapa="boletim")
    assert {x["obra"] for x in so_boletim} == {"Obra A", "Obra F"}
    assert [x["obra"] for x in medicoes_mes.recorte(r, busca="obra b")] == ["Obra B"]
    assert medicoes_mes.recorte(r, contratante="MTPAR")[0]["obra"] == "Obra M"
    linhas = medicoes_mes.linhas_csv(medicoes_mes.recorte(r, busca="obra b"), r["competencia"], lambda c: f"{c / 100:.2f}")
    assert linhas == [["SINFRA", "Obra B", "12ª medição", "10/2026", "Nota", "21/10/2026", "", "17/11/2026", "", "",
                       "2000.03", "1900.00"]]


# --- rotas ------------------------------------------------------------------------------------------------------

def test_encerrada_sem_valor_nao_aparece_como_pagamento(client_admin, monkeypatch):
    from app import fechamento, financeiro_csv, tempo
    from tests.test_fila_medicoes import _orgao
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn()
    cid = _obra(c, "Alfa", _orgao(c, "alfa", "Alfa", "sinfra"))
    mid = _medicao(c, cid, 1, "recebida", pedido=1001, aprovado=0, atestado_em="2026-11-01", recebida_em="2026-11-01")
    c.commit()
    mes = fechamento._fechamento(c, HOJE)["meses"][0]
    concluida, = fila_medicoes.fila(c, HOJE, MES)["concluidas"]
    assert concluida["encerrada_por_zero"] and concluida["recebida_em"] is None
    c.close()
    linha = mes["obras"][0]["medicoes"][0]
    assert financeiro_csv._situacao_da_medicao(linha) == "Encerrada sem valor"
    assert mes["sem_protocolo"] == 0
    r = client_admin.get("/api/medicoes/mes").json()
    x = _linhas(r)[mid]
    assert (x["etapa"], x["valor_centavos"], x["acao"], x["parada"]) == ("sem_valor", 0, None, None)
    assert not {"nota", "protocolado", "recebido"} & x["etapas"].keys()
    matriz = client_admin.get("/api/medicoes/12-meses").json()
    celula = next(o for g in matriz["grupos"] for o in g["obras"] if o["contrato_id"] == cid)["celulas"][-1]
    assert (celula["etapa"], celula["situacao"]) == ("sem_valor", "sem_valor")
    csv = client_admin.get("/api/medicoes/mes.csv?etapa=sem_valor").content.decode("utf-8-sig").splitlines()
    assert len(csv) == 2 and "Encerrada sem valor" in csv[1]
    assert csv[1].split(";")[medicoes_mes.CABECALHO_CSV.index("data_recebido")] == ""


def test_rotas_do_mes_e_dos_12_meses(client_admin):
    hoje = datetime.date.today()
    r = client_admin.get("/api/medicoes/mes")
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"hoje", "em_trabalho", "competencia", "primeira", "rm_lido_em", "limites", "faixas",
                             "grupos", "encerramento"}
    assert client_admin.get("/api/medicoes/mes?competencia=2025-03").json()["competencia"] == "2025-03"
    futura = f"{hoje.year + 1}-01"
    assert client_admin.get(f"/api/medicoes/mes?competencia={futura}").status_code == 400
    assert client_admin.get("/api/medicoes/mes?competencia=2025-13").status_code == 422
    m = client_admin.get("/api/medicoes/12-meses")
    assert m.status_code == 200 and len(m.json()["competencias"]) == 12
    csv = client_admin.get("/api/medicoes/mes.csv?competencia=2025-03&contratante=SINFRA&etapa=boletim&busca=Ponte Ô")
    assert csv.status_code == 200
    assert csv.headers["content-disposition"] == 'attachment; filename="medicoes-2025-03-sinfra-boletim-ponte-o.csv"'
    assert csv.content.decode("utf-8-sig").splitlines()[0] == ";".join(medicoes_mes.CABECALHO_CSV)
    assert client_admin.get("/api/medicoes/mes.csv?etapa=atrasado").status_code == 422


def test_rotas_exigem_login(client):
    for caminho in ("/api/medicoes/mes", "/api/medicoes/mes.csv", "/api/medicoes/12-meses"):
        assert client.get(caminho).status_code == 401, caminho


def test_mes_le_de_um_retrato_so(conn, cenario, monkeypatch):
    usou = []
    real = db.leitura

    def leitura(c):
        usou.append(c)
        return real(c)
    monkeypatch.setattr(db, "leitura", leitura)
    medicoes_mes.mes(conn, HOJE)
    medicoes_mes.doze_meses(conn, HOJE)
    assert usou == [conn, conn]


def test_obra_nova_no_contrato_da_obra(conn):
    """A obra com inicio no mes da competencia ja' entra como nao iniciada; a com inicio depois, nao."""
    from app import auth
    auth.criar_usuario(conn, "Engenharia", "eng@exemplo.com.br", "senha-forte-123", "admin")
    o = conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('sinfra-x','SINFRA','sinfra','{}')").lastrowid
    a = _obra(conn, "Obra Nova", o, execucao_inicio="2026-10-20")
    b = _obra(conn, "Obra Futura", o, execucao_inicio="2026-11-02")
    conn.commit()
    linhas = _linhas(medicoes_mes.mes(conn, HOJE))
    assert f"obra:{a}" in linhas and f"obra:{b}" not in linhas

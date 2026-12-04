"""Lista de Medicoes, vistas Mes e 12 meses (issue #925, prototipo aprovado de 03/12/2026): cada obra na competencia
etapa por etapa no valor cheio, a faixa e o subtotal do contratante, a nao iniciada e o encerramento, o "em aberto ha'"
do protocolado sem prazo do orgao, a matriz sem atraso com o inicio do contrato, o CSV e as rotas. Obras e valores
ficticios (o cenario e' o de `test_fila_medicoes`)."""
import datetime

import pytest

from app import db, fila_medicoes, medicoes_mes
from tests.test_fila_medicoes import HOJE, MES, _da_lista, _medicao, _obra, cenario, conn  # noqa: F401  (fixtures)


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
    assert a["parada"] == {"dias_uteis": 10, "desde": "2026-11-04", "tom": "alerta"}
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


def test_competencia_anterior_e_futura(conn, cenario):
    ids = cenario
    r = medicoes_mes.mes(conn, HOJE, "2026-09")
    linhas = _linhas(r)
    assert linhas[ids["a4"]]["etapa"] == "nota" and linhas[ids["g8"]]["etapa"] == "protocolado"
    with pytest.raises(ValueError):
        medicoes_mes.mes(conn, HOJE, "2026-11")


def test_baixa_tem_a_mesma_regra_nas_tres_vistas(conn, cenario):
    """A medicao com baixa nao aparece na Fila, no Mes nem nos 12 meses, mas conta como existente na competencia: a obra
    que so' tinha ela nao ganha o "Iniciar medição" (antes, o Mes oferecia e a Fila nao). Na linha de medicao e
    reajuste, sai so' a baixada; o reajuste sem baixa fica, com o nome e os valores dele."""
    ids = cenario
    conn.execute(f"ALTER TABLE medicoes ADD COLUMN {fila_medicoes.COLUNA_BAIXA} TEXT")
    conn.execute(f"UPDATE medicoes SET {fila_medicoes.COLUNA_BAIXA}='2026-11-17 10:00:00' WHERE id IN (?, ?)",
                 (ids["c3"], ids["a5"]))
    conn.commit()
    fila, mes = _da_lista(fila_medicoes.lista(conn, HOJE)), _linhas(medicoes_mes.mes(conn, HOJE))
    for vista in (fila, mes):
        assert ids["c3"] not in vista and f"obra:{ids['c']}" not in vista      # nem a medicao, nem o "Iniciar"
        assert ids["a5"] not in vista
        r = vista[ids["a5r"]]                                                   # o reajuste sem baixa fica
        assert (r["medicao"], r["medicao_ids"], r["pedido_centavos"], r["aprovado_centavos"]) == (
            "Reajuste da 5ª medição", [ids["a5r"]], 3001, 3001)
    m = medicoes_mes.doze_meses(conn, HOJE)
    c = next(o for g in m["grupos"] for o in g["obras"] if o["contrato_id"] == ids["c"])
    assert c["celulas"][-1] == {"baixada": True}                                # existe, mas nao aparece; nem "A enviar"
    a = next(o for g in m["grupos"] for o in g["obras"] if o["contrato_id"] == ids["a"])
    assert a["celulas"][-1]["medicao_id"] == ids["a5r"]


def test_par_com_uma_baixada_conta_o_tempo_parado_so_da_que_sobrou(conn, cenario):
    """Medicao e reajuste na mesma situacao viram uma linha com o marco mais antigo; com a execucao baixada, o marco e
    os dias parados sao so' os do reajuste, na Fila e no Mes."""
    ids = cenario
    exe = _medicao(conn, ids["d"], 2, "planilha_enviada", pedido=1000, planilha_enviada_em="2026-10-01")
    rea = _medicao(conn, ids["d"], 2, "planilha_enviada", tipo="reajuste", pedido=100, planilha_enviada_em="2026-11-16")
    conn.commit()
    assert _da_lista(fila_medicoes.lista(conn, HOJE))[exe]["parada"]["desde"] == "2026-10-01"
    conn.execute(f"ALTER TABLE medicoes ADD COLUMN {fila_medicoes.COLUNA_BAIXA} TEXT")
    conn.execute(f"UPDATE medicoes SET {fila_medicoes.COLUNA_BAIXA}='2026-11-17 10:00:00' WHERE id=?", (exe,))
    conn.commit()
    fila, mes = _da_lista(fila_medicoes.lista(conn, HOJE)), _linhas(medicoes_mes.mes(conn, HOJE))
    for vista in (fila, mes):
        assert exe not in vista
        assert (vista[rea]["parada"]["desde"], vista[rea]["parada"]["dias_uteis"]) == ("2026-11-16", 2)
    assert fila_medicoes.paradas(conn, HOJE)[rea]["desde"] == "2026-11-16" and exe not in fila_medicoes.paradas(conn, HOJE)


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
        return ctx.situacao({"etapa": etapa, "parada": {"dias_uteis": dias}})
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

"""Pagina Inicio (decisoes do dono de 30/11/2026): de onde vem cada numero."""
import datetime
import json

import pytest

from app import db, inicio, resumo_medicoes, tempo

D = datetime.date
HOJE = D(2026, 10, 9)


@pytest.fixture
def cenario(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn(); db.migrate(c)
    c.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0")
    c.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('mtpar', 'MT Participações', 'mtpar', ?)",
              (json.dumps({"vigencia_automatica": False, "documentos_medicao": [], "documentos_reajuste": []}),))
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos, "
              "orgao_id, execucao_fim, vigencia_fim) VALUES ('MTPAR', 'CT 1/2025', 'Obra A', 'obra', 100, "
              "(SELECT id FROM orgaos WHERE chave='mtpar'), '2026-10-20', '2026-12-30')")
    cid = c.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    c.execute("INSERT INTO contrato_datas_base (contrato_id, mes) VALUES (?, '2025-11')", (cid,))
    c.commit()
    yield c, cid
    c.close()


def _medicao(c, cid, numero, criado_em, valor, estado="espelho_gerado", competencia="2026-09", recebida_em=None):
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "criado_em, recebida_em) VALUES (?, ?, 'execucao', ?, ?, ?, ?, ?)",
              (cid, numero, competencia, estado, valor, criado_em, recebida_em))
    c.commit()
    return c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]


def test_painel_tem_so_os_seis_blocos_da_tela(cenario, monkeypatch):
    # decisao do dono de 30/11/2026: os seis blocos da Inicio nova. Sairam o ciclo, o ciclo por contratante, o recebido
    # em 12 meses, a previsao, o a receber e as notas do mes, que nenhuma tela le mais (o a receber segue na lista de
    # Obras, por `_a_receber`). Issue #947: os vencimentos, o sexto bloco, saem com os avisos (`avisos_e_vencimentos`),
    # e o painel fica com os numeros, sem ler a fila
    from app import avisos
    c, _ = cenario
    lidas = []
    fontes = [(lambda conn, hoje, f=f: lidas.append(f.__name__) or f(conn, hoje)) for f in avisos.FONTES]
    monkeypatch.setattr(avisos, "FONTES", fontes)
    p = inicio.painel(c, HOJE)
    assert set(p) == {"hoje", "competencia", "medido", "protocolado", "por_contratante", "obras", "etapas", "meses"}
    assert p["competencia"] == "2026-09" and p["hoje"] == "2026-10-09"
    assert lidas == []
    # as fontes de verdade: a obra do cenario termina a execucao em 20/10 e a vigencia em 30/12, e a data-base 11/2025 faz
    # aniversario em 01/11
    assert [(x["tipo"], x["data"], x["situacao"]) for x in inicio.vencimentos(c, HOJE)["itens"]] == [
        ("execucao_vencendo", "2026-10-20", "critico"), ("reajuste_pleito", "2026-11-01", "breve"),
        ("vigencia_vencendo", "2026-12-30", "neutro")]
    monkeypatch.setattr(avisos, "FONTES", [])
    _sem_prazo(c)
    assert inicio.vencimentos(c, HOJE) == {"itens": [], "total": 0, "na_tela": 6,
                                "grupos": [{"id": "reajuste", "rotulo": "Reajuste", "quantidade": 0},
                                           {"id": "prazo", "rotulo": "Prazo", "quantidade": 0},
                                           {"id": "certidao", "rotulo": "Certidão", "quantidade": 0},
                                           {"id": "garantia", "rotulo": "Garantia", "quantidade": 0}],
                                "limites": {"critico_ate_dias": 15, "breve_ate_dias": 45}}
    for removida in ("_ciclo", "_ciclo_por_contratante", "_recebido_12m", "_previsao", "_notas_mes", "_protocoladas_dia"):
        assert not hasattr(inicio, removida), removida


# --- medido (cartao 1): a conta do Fechamento, na competencia em trabalho ---

def test_medido_da_competencia_em_trabalho(cenario):
    # 06/11/2026: o mes do numero e' a competencia em trabalho (em outubro, setembro), porque a medicao de um mes so'
    # e' lancada no seguinte. A conta e' a do Fechamento, na cota, pela competencia da medicao, qualquer que seja o dia
    # do lancamento. A referencia e' a competencia anterior (o selo de variacao)
    c, cid = cenario
    _medicao(c, cid, 1, "2026-10-05 12:00:00", 1_000_000, competencia="2026-09")
    _medicao(c, cid, 2, "2026-10-08 12:00:00", 5, competencia="2026-09")
    _medicao(c, cid, 3, "2026-09-03 12:00:00", 400_000, competencia="2026-08")
    _medicao(c, cid, 4, "2026-09-28 12:00:00", 999, competencia="2026-08")
    _medicao(c, cid, 5, "2026-10-02 12:00:00", 777, estado="cancelada", competencia="2026-09")
    _medicao(c, cid, 6, "2026-10-09 12:00:00", 50_000, competencia="2026-08")  # lancada hoje, competencia passada
    _medicao(c, cid, 8, "2026-10-09 14:00:00", 9, competencia="2026-10")       # o mes corrente nao entra no numero
    p = inicio.painel(c, HOJE)
    assert p["medido"] == {"valor_centavos": 1_000_005, "anterior": {"competencia": "2026-08", "valor_centavos": 450_999},
                           "parcial": False}


def test_medido_do_alto_e_o_ultimo_mes_e_o_mes_do_fechamento(cenario):
    """Uma definicao so': o numero do alto, o ultimo ponto das linhas e o medido do mes na pagina Fechamento sao o mesmo
    valor. Consorcio com centavo impar (a cota arredonda medicao a medicao), o aprovado no lugar do pedido, e as que
    nao medem (cancelada, prevista, planilha so' gerada) fora dos tres."""
    from app import fechamento
    c, cid = cenario
    c.execute("UPDATE contratos SET percentual_direito_bp=3333 WHERE id=?", (cid,))
    outra = _obra_de(c, "sinfra_a", "SINFRA - SUEF II", "sinfra", "CT 3/2025")
    _medicao(c, cid, 1, "2026-10-05 12:00:00", 100_001, competencia="2026-09")                     # 33.330,33 -> 33.330
    _medicao(c, cid, 2, "2026-10-05 12:00:00", 200_003, estado="recebida", competencia="2026-09")  # 66.661,0 -> 66.661
    m3 = _medicao(c, cid, 3, "2026-10-05 12:00:00", 999_999, competencia="2026-09")
    c.execute("UPDATE medicoes SET valor_atestado_centavos=300_007 WHERE id=?", (m3,))             # aprovado: 99.992
    _medicao(c, outra, 4, "2026-10-06 12:00:00", 70_007, estado="protocolada", competencia="2026-09")
    for n, estado in ((5, "cancelada"), (6, "prevista"), (7, "planilha_gerada")):
        _medicao(c, outra, n, "2026-10-06 12:00:00", 5_000_000, estado=estado, competencia="2026-09")
    c.commit()
    esperado = 33_330 + 66_661 + 99_992 + 70_007
    p = inicio.painel(c, HOJE)
    do_fechamento = {x["competencia"]: x["medido_centavos"] for x in fechamento.fechamento(c, HOJE)["meses"]}
    assert p["meses"][-1]["competencia"] == "2026-09"
    assert p["medido"]["valor_centavos"] == p["meses"][-1]["medido_centavos"] == do_fechamento["2026-09"] == esperado


def test_referencia_do_medido_so_com_lastro(cenario):
    # sem medicao na competencia de referencia nao ha' com o que comparar; a cancelada nao conta na referencia, como
    # nao conta no numero
    c, cid = cenario
    _medicao(c, cid, 1, "2026-10-05 12:00:00", 300_001, competencia="2026-09")
    _medicao(c, cid, 2, "2026-09-05 12:00:00", 999, estado="cancelada", competencia="2026-08")
    assert inicio.painel(c, HOJE)["medido"] == {"valor_centavos": 300_001, "anterior": None, "parcial": False}


def test_referencia_do_medido_anterior_ao_ano_inicial_fica_nula(cenario):
    # as telas da diretoria contam de `diretoria.ANO_INICIAL` em diante: em fevereiro de 2025 o numero e' de janeiro
    # de 2025 e a referencia (12/2024) fica fora, mesmo com medicao lancada
    c, cid = cenario
    _medicao(c, cid, 1, "2025-01-10 12:00:00", 70_001, competencia="2024-12")
    _medicao(c, cid, 2, "2025-02-05 12:00:00", 80_001, competencia="2025-01")
    _medicao(c, cid, 4, "2026-01-05 12:00:00", 90_001, competencia="2025-12")
    _medicao(c, cid, 5, "2026-02-05 12:00:00", 100_001, competencia="2026-01")
    p = inicio.painel(c, D(2025, 2, 10))
    assert (p["competencia"], p["medido"]) == ("2025-01", {"valor_centavos": 80_001, "anterior": None, "parcial": False})
    assert inicio.painel(c, D(2026, 2, 10))["medido"]["anterior"] == {"competencia": "2025-12", "valor_centavos": 90_001}


def test_medido_do_mes_que_ainda_se_mede_e_parcial_e_nao_se_compara(cenario):
    """Decisao 08 do dono: enquanto falta a medicao de uma obra que devia medir na competencia, o medido e' a soma
    conhecida, "parcial", sem a variacao (que acusava queda de 100% todo comeco de mes). Quem devia medir e' a mesma
    regra da lista de Obras (`fechamento.MedicaoDoMes`), com a obra sem fluxo de medicao e a que teve baixa no mes, que
    nunca vao medir nele, de fora."""
    from app import auth, medicoes
    c, a = cenario
    agosto = {"competencia": "2026-08", "valor_centavos": 700_001}

    def medido():
        return inicio.painel(c, HOJE)["medido"]
    _medicao(c, a, 1, "2026-09-05 12:00:00", 700_001, competencia="2026-08")
    assert medido() == {"valor_centavos": 0, "anterior": None, "parcial": True}
    _medicao(c, a, 2, "2026-10-05 12:00:00", 500_001, competencia="2026-09")
    assert medido() == {"valor_centavos": 500_001, "anterior": agosto, "parcial": False}
    # mais uma obra que devia medir, e a planilha dela so' gerada: continua parcial ate' o envio
    b = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    m = _medicao(c, b, 1, "2026-10-06 12:00:00", 3, estado="planilha_gerada")
    assert medido() == {"valor_centavos": 500_001, "anterior": None, "parcial": True}
    c.execute("UPDATE medicoes SET estado='planilha_enviada' WHERE id=?", (m,)); c.commit()
    assert medido() == {"valor_centavos": 500_004, "anterior": agosto, "parcial": False}
    # quem nao vai medir em setembro nao segura a comparacao: sem fluxo de medicao, em encerramento, a comecar em
    # outubro, encerrada, paralisada e com baixa na prevista do mes
    fora = {nome: _obra_de(c, f"orgao_{n}", f"Órgão {n}", "prefeitura", f"CT {n}/2025")
            for n, nome in enumerate(("sem fluxo", "encerramento", "depois", "encerrada", "paralisada", "baixa"), 20)}
    assert medido()["parcial"] is True
    c.execute("UPDATE contratos SET passos_medicao='[]' WHERE id=?", (fora["sem fluxo"],))
    c.execute("UPDATE contratos SET encerramento_iniciado_em='2026-09-10' WHERE id=?", (fora["encerramento"],))
    c.execute("UPDATE contratos SET execucao_inicio='2026-10-01' WHERE id=?", (fora["depois"],))
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (fora["encerrada"],))
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, data, dados) VALUES (?, 'paralisacao-1', 'paralisacao', "
              "'2026-08-20', '{}')", (fora["paralisada"],))
    prevista = _medicao(c, fora["baixa"], 1, "2026-10-06 12:00:00", None, estado="prevista")
    assert medido()["parcial"] is True
    medicoes.dar_baixa(c, auth.criar_usuario(c, "Administração", "adm@exemplo.com.br", "senha-forte-123", "admin"), prevista,
                       "Obra sem serviço no mês")
    assert medido() == {"valor_centavos": 500_004, "anterior": agosto, "parcial": False}
    # a paralisacao conta pelo mes que se mede, e nao pela situacao de hoje: so' a obra parada setembro inteiro fica de fora
    for eventos, parcial in (
            ([("paralisacao", "2026-09-10")], True), ([("paralisacao", "2026-10-05")], True), ([("paralisacao", "2026-09-01")], False),
            ([("paralisacao", "2026-08-20"), ("reinicio", "2026-09-15")], True),
            ([("paralisacao", "2026-08-20"), ("reinicio", "2026-09-15"), ("paralisacao", "2026-09-20")], True),
            ([("paralisacao", "2026-08-20"), ("reinicio", "2026-10-02")], False)):
        c.execute("DELETE FROM instrumentos WHERE contrato_id=?", (fora["paralisada"],))
        c.executemany("INSERT INTO instrumentos (contrato_id, chave, tipo, data, dados) VALUES (?, ?, ?, ?, '{}')",
                      [(fora["paralisada"], f"evento-{n}", tipo, data) for n, (tipo, data) in enumerate(eventos)])
        c.commit()
        assert medido()["parcial"] is parcial, eventos


def test_medicao_registrada_e_por_enviar_deixa_o_medido_parcial_em_qualquer_situacao_da_obra(cenario):
    """Decisao 08 do dono: enquanto falta o valor de alguma medicao prevista, sem variacao. A ultima medicao marcada como
    final poe a obra em encerramento e continua por enviar; e o reajuste enviado nao mede a execucao que falta."""
    from app import auth, medicoes
    c, a = cenario
    b = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    agosto = {"competencia": "2026-08", "valor_centavos": 800_001}
    _medicao(c, a, 1, "2026-09-05 12:00:00", 100_000, competencia="2026-08")
    _medicao(c, b, 1, "2026-09-05 12:00:00", 700_001, competencia="2026-08")
    _medicao(c, a, 2, "2026-10-05 12:00:00", 100_000)
    m = _medicao(c, b, 2, "2026-10-06 12:00:00", 700_003, estado="planilha_gerada")

    def medido():
        return inicio.painel(c, HOJE)["medido"]
    falta = {"valor_centavos": 100_000, "anterior": None, "parcial": True}
    assert medido() == falta
    uid = auth.criar_usuario(c, "Engenharia", "eng@exemplo.com.br", "senha-forte-123", "engenharia")
    medicoes.marcar_final(c, uid, m, "2026-10-08")
    assert c.execute("SELECT encerramento_iniciado_em FROM contratos WHERE id=?", (b,)).fetchone()[0]
    assert medido() == falta
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 2, 'reajuste', '2026-09', 'espelho_gerado', 1001)", (b,)); c.commit()
    assert medido() == {**falta, "valor_centavos": 101_001}
    # rescindido o contrato, a medicao registrada continua por enviar; a so' prevista ja' nao segura o mes
    c.execute("UPDATE contratos SET estado='rescindido' WHERE id=?", (b,)); c.commit()
    assert medido() == {**falta, "valor_centavos": 101_001}
    c.execute("UPDATE medicoes SET estado='prevista' WHERE id=?", (m,)); c.commit()
    assert medido() == {"valor_centavos": 101_001, "anterior": agosto, "parcial": False}
    c.execute("UPDATE medicoes SET estado='planilha_enviada' WHERE id=?", (m,)); c.commit()
    assert medido() == {"valor_centavos": 801_004, "anterior": agosto, "parcial": False}


def test_nota_do_rm_sem_medicao_lancada_nao_entra_no_medido(cenario):
    # o medido e' a conta do Fechamento, que nao tem a nota do RM sem medicao lancada: nem no numero, nem na referencia
    c, cid = cenario
    _medicao(c, cid, 1, "2026-11-03 12:00:00", 500_001, competencia="2026-10")
    col = c.execute("SELECT e.coligada_rm FROM contratos k JOIN entidades e ON e.id=COALESCE(k.entidade_id, 1) WHERE k.id=?",
                    (cid,)).fetchone()[0]
    c.execute("UPDATE contratos SET centro_custo_rm='9.001.002' WHERE id=?", (cid,))
    c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, emissao, valor_centavos, situacao, centro_custo, codtmv) "
              "VALUES (?, 501, '501', '2026-10-06', 700001, 'ativa', '9.001.002', '2.2.01')", (col,))
    c.commit()
    assert inicio.painel(c, D(2026, 11, 18))["medido"] == {"valor_centavos": 500_001, "anterior": None, "parcial": False}


def test_a_receber_so_com_total_liberado_e_na_cota(cenario):
    # a Inicio nao mostra mais o a receber (30/11/2026), mas `_a_receber` segue: a lista de Obras le dele
    c, cid = cenario
    c.execute("UPDATE contratos SET percentual_direito_bp=5000")
    mid = _medicao(c, cid, 1, "2026-07-01 12:00:00", 200_000, estado="protocolada", competencia="2026-06")
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-07-02', 'manual')", (mid,))
    c.commit()
    assert inicio._a_receber(c, HOJE) == {"liberado": False, "valor_centavos": None, "mais_60_centavos": None,
                                          "a_parte": None}
    c.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('diretoria', ?)",
              (json.dumps({"total_a_receber_liberado": True}),))
    c.commit()
    r = inicio._a_receber(c, HOJE)
    assert (r["liberado"], r["valor_centavos"], r["mais_60_centavos"], r["a_parte"]["valor_centavos"]) == (True, 100_000, 100_000, 0)


# --- protocolado (cartao 2), etapas do rodape do arco e as linhas de 12 meses: a conta do Resumo das medicoes ---

def _no_mes(c, cid, numero, estado, pedido, competencia, aprovado=None, protocolo=None, **datas):
    mid = _medicao(c, cid, numero, "2026-09-01 10:00:00", pedido, estado=estado, competencia=competencia)
    campos = {"valor_atestado_centavos": aprovado, **datas}
    c.execute(f"UPDATE medicoes SET {', '.join(k + '=?' for k in campos)} WHERE id=?", (*campos.values(), mid))
    c.commit()
    if protocolo:
        _protocolar(c, mid, protocolo)
    return mid


def test_protocolado_e_o_acumulado_do_resumo_com_a_mesma_altura(cenario):
    """Decisao do dono de 30/11/2026: o cartao "Protocolado" e' o protocolado acumulado da competencia em trabalho (o
    medido, na cota, das medicoes dela ja' protocoladas, recebidas ou nao depois), o numero do Resumo das medicoes; a
    referencia e' a competencia anterior na mesma altura (o mesmo dia, um mes antes). O rodape do arco: em analise e
    boletim da competencia, e o protocolado, que e' o mesmo campo do cartao. Consorcio a 50% com centavo impar."""
    c, _ = cenario
    alfa = _obra_de(c, "prefeitura_alfa", "Prefeitura Alfa", "prefeitura", "CT 2/2025")
    c.execute("UPDATE contratos SET percentual_direito_bp=5000 WHERE id=?", (alfa,)); c.commit()
    _no_mes(c, alfa, 1, "protocolada", 100_001, "2026-09", protocolo="2026-10-02")         # 50.001
    _no_mes(c, alfa, 2, "recebida", 30_003, "2026-09", protocolo="2026-09-20")             # recebida depois: 15.002
    _no_mes(c, alfa, 3, "planilha_enviada", 7_000, "2026-09", planilha_enviada_em="2026-10-01")   # em analise 3.500
    _no_mes(c, alfa, 4, "boletim_recebido", 99_999, "2026-09", aprovado=9_001)              # boletim 4.501
    _no_mes(c, alfa, 5, "nota_emitida", 2_000, "2026-09", nota_emitida_em="2026-10-05")    # na nota: fora dos tres
    _no_mes(c, alfa, 6, "protocolada", 40_000, "2026-08", protocolo="2026-09-05")          # ate' 09/09: 20.000
    _no_mes(c, alfa, 7, "protocolada", 10_000, "2026-08", protocolo="2026-09-15")          # depois da altura: fora
    p = inicio.painel(c, HOJE)
    assert p["protocolado"] == {"valor_centavos": 65_003,
                                "anterior": {"competencia": "2026-08", "ate": "2026-09-09", "valor_centavos": 20_000},
                                "sem_envio_centavos": 0}
    assert p["etapas"] == {"em_analise_centavos": 3_500, "boletim_centavos": 4_501, "protocolado_centavos": 65_003}
    # a mesma conta da pagina Resumo das medicoes, na mesma competencia
    r = resumo_medicoes.resumo(c, HOJE)
    etapas = {e["etapa"]: e["valor_centavos"] for e in r["etapas"]}
    assert r["protocolado_acumulado_centavos"] == p["protocolado"]["valor_centavos"]
    assert r["mesma_altura"]["protocolado_acumulado_centavos"] == p["protocolado"]["anterior"]["valor_centavos"]
    assert (etapas["em_analise"], etapas["boletim"]) == (3_500, 4_501)
    assert r["medido"]["valor_centavos"] == p["medido"]["valor_centavos"] == 74_004


def test_protocolado_diz_o_que_o_fechamento_soma_da_obra_sem_o_envio_da_nota(cenario):
    """O cartao abre o Fechamento do mes: o numero da Inicio mais `sem_envio_centavos` e' o protocolado que ele mostra.
    Na obra sem o passo "Envio da nota", a nota emitida conta la' (docs/adr/0006), recebida ou nao. Cota de 50% e centavo
    impar; a nota emitida da obra COM o passo ainda nao conta em nenhum dos dois."""
    from app import fechamento
    c, a = cenario
    sem_envio = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    c.execute("UPDATE contratos SET passos_medicao=?, percentual_direito_bp=5000 WHERE id=?",
              ('["planilha","analise","espelhos","notas","pagamento"]', sem_envio))

    def com_nota(cid, numero, estado, valor, **extra):
        mid = _no_mes(c, cid, numero, estado, valor, "2026-09", nota_emitida_em="2026-10-05", **extra)
        nota = c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, emissao, valor_centavos, situacao, codtmv) "
                         "VALUES (1, ?, ?, '2026-10-05', ?, 'ativa', '2.2.01')", (mid, str(mid), valor)).lastrowid
        c.execute("INSERT INTO nf_alocacoes (nota_id, medicao_id, valor_alocado_centavos, origem) VALUES (?, ?, ?, 'manual')",
                  (nota, mid, valor))
        c.commit()

    def confere():
        p = inicio.painel(c, HOJE)["protocolado"]
        [mes] = [m for m in fechamento.fechamento(c, HOJE)["meses"] if m["competencia"] == "2026-09"]
        assert p["valor_centavos"] + p["sem_envio_centavos"] == mes["protocolado_centavos"]
        return p["valor_centavos"], p["sem_envio_centavos"]
    com_nota(a, 1, "protocolada", 70_001, protocolo="2026-10-06")
    com_nota(a, 2, "nota_emitida", 9_999)
    assert confere() == (70_001, 0)
    com_nota(sem_envio, 1, "nota_emitida", 100_001)
    assert confere() == (70_001, 50_001)
    com_nota(sem_envio, 2, "recebida", 30_003)
    assert confere() == (70_001, 65_003)


def test_protocolado_sem_lastro_na_referencia_fica_sem_variacao(cenario):
    # na referencia, a medicao protocolada sem a data do protocolo nao da' para situar no dia de corte: sem lastro, sem
    # variacao. Ate' hoje, o estado basta: a protocolada sem data conta no numero
    c, cid = cenario
    _no_mes(c, cid, 1, "protocolada", 8_000, "2026-08")
    _no_mes(c, cid, 2, "protocolada", 5_000, "2026-09")
    p = inicio.painel(c, HOJE)
    assert p["protocolado"] == {"valor_centavos": 5_000, "anterior": None, "sem_envio_centavos": 0}
    assert p["meses"][-2] == {"competencia": "2026-08", "medido_centavos": 8_000, "protocolado_centavos": 8_000}


def test_meses_sao_as_12_competencias_com_medido_e_protocolado_do_resumo(cenario):
    """As linhas: as 12 ultimas competencias fechadas (as da matriz do Resumo), cada uma com o medido do Fechamento e o
    protocolado acumulado do Resumo das medicoes daquela competencia. O protocolado nunca passa o medido da mesma
    competencia; o ultimo ponto e' o dos cartoes."""
    c, cid = cenario
    c.execute("UPDATE contratos SET percentual_direito_bp=5000 WHERE id=?", (cid,)); c.commit()
    _no_mes(c, cid, 1, "protocolada", 100_001, "2026-09", protocolo="2026-10-02")
    _no_mes(c, cid, 2, "planilha_enviada", 20_003, "2026-09", planilha_enviada_em="2026-10-01")
    _no_mes(c, cid, 3, "recebida", 60_001, "2026-03", protocolo="2026-04-10")
    _no_mes(c, cid, 4, "boletim_recebido", 9_999, "2025-10", aprovado=4_001)
    _no_mes(c, cid, 5, "protocolada", 7_000, "2025-09", protocolo="2025-10-10")        # a 13a para tras: fora
    p = inicio.painel(c, HOJE)
    meses = p["meses"]
    assert [m["competencia"] for m in meses] == resumo_medicoes.matriz(c, HOJE)["competencias"]
    assert (meses[0]["competencia"], len(meses)) == ("2025-10", 12)
    assert all(m["protocolado_centavos"] <= m["medido_centavos"] for m in meses)
    por_mes = {m["competencia"]: (m["medido_centavos"], m["protocolado_centavos"]) for m in meses}
    assert por_mes["2026-09"] == (50_001 + 10_002, 50_001)
    assert por_mes["2026-03"] == (30_001, 30_001) and por_mes["2025-10"] == (2_001, 0) and por_mes["2026-08"] == (0, 0)
    assert (meses[-1]["medido_centavos"], meses[-1]["protocolado_centavos"]) == (
        p["medido"]["valor_centavos"], p["protocolado"]["valor_centavos"])
    for comp in ("2026-03", "2026-09", "2025-10"):
        r = resumo_medicoes.resumo(c, HOJE, mes=comp)
        assert por_mes[comp] == (r["medido"]["valor_centavos"], r["protocolado_acumulado_centavos"]), comp


# --- medido por contratante (barras): as mesmas medicoes do medido, somando o total ---

def test_por_contratante_soma_o_medido_com_a_sinfra_numa_barra_e_participacao_com_residuo(cenario):
    from app import fechamento
    c, mtpar = cenario
    c.execute("UPDATE contratos SET percentual_direito_bp=3333 WHERE id=?", (mtpar,))
    suef = _obra_de(c, "sinfra_a", "SINFRA - SUEF II", "sinfra", "CT 3/2025")
    supu = _obra_de(c, "sinfra_b", "SINFRA - SUPU (Pavimentação Urbana)", "sinfra", "CT 4/2025")
    alfa = _obra_de(c, "prefeitura_alfa", "Prefeitura Alfa", "prefeitura", "CT 2/2025")
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos) "
              "VALUES ('texto livre', 'CT 9/2025', 'Obra sem órgão', 'obra', 100)")
    solta = c.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    _medicao(c, mtpar, 1, "2026-10-01 10:00:00", 100_001)          # 33.330,33 -> 33.330
    _medicao(c, suef, 2, "2026-10-01 10:00:00", 70_007)
    _medicao(c, supu, 3, "2026-10-01 10:00:00", 30_002)            # a SINFRA inteira: 100.009
    _medicao(c, alfa, 4, "2026-10-01 10:00:00", 10_000)
    _medicao(c, alfa, 5, "2026-10-01 10:00:00", 999, estado="cancelada")
    _medicao(c, alfa, 6, "2026-09-01 10:00:00", 88_888, competencia="2026-08")
    _medicao(c, solta, 7, "2026-10-01 10:00:00", 5_005)
    p = inicio.painel(c, HOJE)
    barras = p["por_contratante"]
    assert [(x["contratante"], x["chave"], x["valor_centavos"]) for x in barras][:3] == [
        ("SINFRA", "sinfra", 100_009), ("MTPAR", "mtpar", 33_330), ("Prefeitura Alfa", "prefeitura_alfa", 10_000)]
    assert (barras[3]["chave"], barras[3]["valor_centavos"]) == (None, 5_005)
    # a soma das barras e' o medido da competencia, o do Fechamento
    do_fechamento = {x["competencia"]: x["medido_centavos"] for x in fechamento.fechamento(c, HOJE)["meses"]}
    assert sum(x["valor_centavos"] for x in barras) == p["medido"]["valor_centavos"] == do_fechamento["2026-09"] == 148_344
    # participacao em milesimos pelo rateio: 674,17 / 224,68 / 67,41 / 33,74 -> o residuo vai aos maiores restos
    assert [x["participacao_por_mil"] for x in barras] == [674, 225, 67, 34]


def test_por_contratante_com_mais_de_seis_vira_outros(cenario):
    c, _ = cenario
    for i in range(7):
        cid = _obra_de(c, f"orgao_{i}", f"Órgão {i}", "prefeitura", f"CT {10 + i}/2025")
        _medicao(c, cid, 1, "2026-10-01 10:00:00", (7 - i) * 1_000)
    barras = inicio.painel(c, HOJE)["por_contratante"]
    assert [(x["contratante"], x["valor_centavos"]) for x in barras] == [
        ("Órgão 0", 7_000), ("Órgão 1", 6_000), ("Órgão 2", 5_000), ("Órgão 3", 4_000), ("Órgão 4", 3_000),
        ("Outros", 3_000)]
    assert barras[-1]["chave"] is None and sum(x["participacao_por_mil"] for x in barras) == 1000


def test_por_contratante_com_parte_negativa_alem_das_barras_fica_sem_participacao(cenario):
    # a parte negativa (um reajuste negativo, por exemplo) dobrada em "Outros" continua sendo parte negativa do total:
    # sem participacao em barra nenhuma, e a soma das barras segue sendo o medido
    c, _ = cenario
    for i in range(7):
        cid = _obra_de(c, f"orgao_{i}", f"Órgão {i}", "prefeitura", f"CT {10 + i}/2025")
        if i == 6:          # o medido negativo so' existe no reajuste
            c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                      "VALUES (?, 1, 'reajuste', '2026-09', 'planilha_enviada', -500)", (cid,)); c.commit()
        else:
            _medicao(c, cid, 1, "2026-10-01 10:00:00", (7 - i) * 1_000)
    p = inicio.painel(c, HOJE)
    barras = p["por_contratante"]
    assert [(x["contratante"], x["valor_centavos"]) for x in barras][-1] == ("Outros", 2_000 - 500)
    assert [x["participacao_por_mil"] for x in barras] == [None] * 6
    assert sum(x["valor_centavos"] for x in barras) == p["medido"]["valor_centavos"] == 26_500


def test_por_contratante_vazio_sem_medido(cenario):
    c, cid = cenario
    _medicao(c, cid, 1, "2026-09-01 10:00:00", 9_000, competencia="2026-08")
    assert inicio.painel(c, HOJE)["por_contratante"] == []


@pytest.mark.parametrize("o_segundo_primeiro", [False, True])
def test_por_contratante_dois_orgaos_de_mesmo_nome_ficam_em_duas_barras(cenario, o_segundo_primeiro):
    """Issue #864: a linha e' o par (nome, chave), como no Fechamento e na pagina Em aberto, em qualquer ordem de chegada
    das medicoes; o contrato sem orgao cujo texto e' a sigla de um contratante ("MTPAR") fica fora da barra dele.
    Consorcio a um terco com centavo impar."""
    c, mtpar = cenario
    alfa = _obra_de(c, "prefeitura_alfa", "Prefeitura Alfa", "prefeitura", "CT 2/2025")
    outra = _obra_de(c, "prefeitura_alfa_2", "Prefeitura Alfa", "prefeitura", "CT 3/2025")
    c.execute("UPDATE contratos SET percentual_direito_bp=3333 WHERE id=?", (outra,))
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos) "
              "VALUES ('MTPAR', 'CT 9/2025', 'Obra sem órgão', 'obra', 100)")
    solta = c.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    ordem = [(outra, 20_003), (alfa, 10_001)] if o_segundo_primeiro else [(alfa, 10_001), (outra, 20_003)]
    for n, (cid, valor) in enumerate(ordem + [(solta, 4_007), (mtpar, 5_009)], start=1):
        _medicao(c, cid, n, "2026-10-01 10:00:00", valor)
    p = inicio.painel(c, HOJE)
    assert [(x["contratante"], x["chave"], x["valor_centavos"]) for x in p["por_contratante"]] == [
        ("Prefeitura Alfa", "prefeitura_alfa", 10_001), ("Prefeitura Alfa", "prefeitura_alfa_2", 6_667),
        ("MTPAR", "mtpar", 5_009), ("MTPAR", None, 4_007)]
    assert sum(x["valor_centavos"] for x in p["por_contratante"]) == p["medido"]["valor_centavos"]


# --- obras protocoladas (o arco) ---

def test_obras_protocoladas_pela_selecao_do_protocolado(cenario):
    """Das obras ativas que medem, as que tem a medicao de execucao ou de projeto da competencia ja' protocolada (a
    mesma selecao do protocolado acumulado). O reajuste sozinho nao conta; a obra encerrada, a em encerramento e a sem
    fluxo de medicao ficam fora do total."""
    c, a = cenario
    b = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    so_reajuste = _obra_de(c, "orgao_c", "Órgão C", "prefeitura", "CT 12/2025")
    d = _obra_de(c, "orgao_d", "Órgão D", "prefeitura", "CT 13/2025")
    encerrada = _obra_de(c, "orgao_e", "Órgão E", "prefeitura", "CT 14/2025")
    sem_fluxo = _obra_de(c, "orgao_f", "Órgão F", "prefeitura", "CT 15/2025")
    em_encerramento = _obra_de(c, "orgao_g", "Órgão G", "prefeitura", "CT 16/2025")
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (encerrada,))
    c.execute("UPDATE contratos SET passos_medicao='[]' WHERE id=?", (sem_fluxo,))
    c.execute("UPDATE contratos SET encerramento_iniciado_em='2026-09-01' WHERE id=?", (em_encerramento,))
    _no_mes(c, a, 1, "protocolada", 1_000, "2026-08", protocolo="2026-09-02")      # outra competencia: nao conta
    _no_mes(c, b, 1, "protocolada", 1_000, "2026-09", protocolo="2026-10-02")
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 1, 'reajuste', '2026-09', 'protocolada', 500)", (so_reajuste,))
    _no_mes(c, so_reajuste, 1, "planilha_enviada", 1_000, "2026-09")
    _no_mes(c, d, 1, "recebida", 1_000, "2026-09", protocolo="2026-09-25")
    for cid in (encerrada, sem_fluxo, em_encerramento):
        _no_mes(c, cid, 1, "protocolada", 1_000, "2026-09", protocolo="2026-10-02")
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 2, "ativas": 4, "percentual_por_mil": 500}
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (so_reajuste,)); c.commit()
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 2, "ativas": 3, "percentual_por_mil": 667}   # meio para cima


def test_obras_sem_o_passo_envio_da_nota_ficam_fora_do_total_do_arco(cenario):
    """A obra cujo fluxo nao tem o passo "Envio da nota" nunca entra nas protocoladas pela selecao do protocolado
    acumulado (docs/backlog.md, 30/11/2026); fica fora do total, para o arco poder chegar a N de N."""
    c, a = cenario
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (a,))
    b = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    sem_envio = _obra_de(c, "orgao_c", "Órgão C", "prefeitura", "CT 12/2025")
    c.execute("UPDATE contratos SET passos_medicao=? WHERE id=?",
              ('["planilha","analise","espelhos","notas","pagamento"]', sem_envio))
    _no_mes(c, b, 1, "protocolada", 1_000, "2026-09", protocolo="2026-10-02")
    _no_mes(c, sem_envio, 1, "nota_emitida", 1_000, "2026-09", nota_emitida_em="2026-10-03")
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 1, "ativas": 1, "percentual_por_mil": 1000}


def test_obra_com_a_prevista_da_competencia_com_baixa_sai_do_total_do_arco(cenario):
    """Migracao 103: a obra cuja medicao prevista da competencia em trabalho recebeu baixa nao mediu nela e sai das
    obras ativas do arco. A prevista sem baixa continua contando como obra que ainda nao protocolou."""
    from app import auth, medicoes
    c, a = cenario
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (a,))
    b = _obra_de(c, "orgao_b", "Órgão B", "prefeitura", "CT 11/2025")
    com_baixa = _obra_de(c, "orgao_c", "Órgão C", "prefeitura", "CT 12/2025")
    sem_baixa = _obra_de(c, "orgao_d", "Órgão D", "prefeitura", "CT 13/2025")
    _no_mes(c, b, 1, "protocolada", 1_000, "2026-09", protocolo="2026-10-02")
    p_baixa = _no_mes(c, com_baixa, 1, "prevista", None, "2026-09")
    _no_mes(c, sem_baixa, 1, "prevista", None, "2026-09")
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 1, "ativas": 3, "percentual_por_mil": 333}
    uid = auth.criar_usuario(c, "Administração", "adm@exemplo.com.br", "senha-forte-123", "admin")
    medicoes.dar_baixa(c, uid, p_baixa, "Obra parada no mês")
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 1, "ativas": 2, "percentual_por_mil": 500}


def test_obras_sem_obra_ativa_fica_sem_percentual(cenario):
    c, cid = cenario
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (cid,)); c.commit()
    assert inicio.painel(c, HOJE)["obras"] == {"protocoladas": 0, "ativas": 0, "percentual_por_mil": None}


# --- proximos vencimentos: o que tem data, do vencido a noventa dias ---

def _fila_fixa(monkeypatch, lista):
    from app import avisos
    monkeypatch.setattr(avisos, "FONTES", [lambda conn, hoje: lista])


def _sem_prazo(c):
    """A obra do cenario sem data de prazo: so' a fila traz vencimento."""
    c.execute("UPDATE contratos SET execucao_fim=NULL, vigencia_fim=NULL")
    c.commit()


def _certidoes(c, *certidoes) -> int:
    """A empresa da obra com as certidoes (chave, emissao, validade), todas exigidas."""
    c.execute("UPDATE contratos SET orgao_id=NULL")
    eid = c.execute("SELECT id FROM entidades WHERE papel='lotufo'").fetchone()[0]
    for chave, emissao, validade in certidoes:
        c.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=1 WHERE chave=?", (chave,))
        c.execute("INSERT INTO certidoes (entidade_id, tipo_id, emissao, validade, arquivo, sha256, origem) VALUES (?, "
                  "(SELECT id FROM certidao_tipos WHERE chave=?), ?, ?, 'certidoes/x.pdf', 'x', 'upload')",
                  (eid, chave, emissao, validade))
    c.commit()
    return eid


def test_vencimentos_tipos_ordem_tom_e_grupos(cenario, monkeypatch):
    from app import avisos
    c, cid = cenario
    prazos = {"tela": "contrato", "id": cid, "aba": "prazos"}

    def av(tipo, data, sentido="prazo", destino=prazos, natureza="fato", **extra):
        return {**avisos.aviso(tipo, "atencao", f"Obra A: {tipo}", cid, "Obra A", destino=destino, data=data,
                               sentido=sentido, natureza=natureza), **extra}
    c.execute("UPDATE contratos SET execucao_fim='2026-10-25', vigencia_fim='2026-11-23'")     # 16 e 45 dias: vence em breve
    eid = _certidoes(c, ("fgts", "2026-09-13", "2026-10-12"), ("federal", "2026-06-03", "2026-11-30"))
    _fila_fixa(monkeypatch, [
        av("reajuste_pleito", "2026-10-24", destino={"tela": "contrato", "id": cid, "aba": "reajuste"},
           data_base_mes="2025-11"),                                          # 15 dias: critico
        av("endosso_garantia", "2026-11-24"),                                 # 46: neutro
        av("garantia_aquem_execucao", "2026-10-05", destino={"tela": "documentos"}, entidade_id=1),    # ha' 4 dias
        av("garantia_aquem_execucao", "2026-09-05", natureza="ausencia"),     # pendencia de cadastro: fora
        # a certidao, o prazo da obra e a garantia saem da propria data: o aviso deles nao repete a linha
        av("documentos_empresa", "2026-10-12", destino={"tela": "documentos"}, entidade_id=1),
        av("execucao_vencendo", "2026-10-25"), av("vigencia_vencendo", "2026-11-23"), av("garantia_vencendo", "2026-10-30"),
        av("instrumento_pendente", "2026-10-25"),
        av("regularidade_mes", "2026-10-10", destino={"tela": "documentos"}), # rotina do mes: fora
        av("reajuste_apostilamento", "2026-08-01", sentido="desde"),          # nao e' prazo: fora
        av("endosso_garantia", None, sentido=None),                           # sem data: fora
        av("siga_processo_parado", "2026-10-20"),                             # o SIGA nao entra
    ])
    v = inicio.vencimentos(c, HOJE)
    assert [(x["tipo"], x["data"], x["dias"], x["situacao"]) for x in v["itens"]] == [
        ("garantia_aquem_execucao", "2026-10-05", -4, "critico"),
        ("documentos_empresa", "2026-10-12", 3, "critico"),
        ("reajuste_pleito", "2026-10-24", 15, "critico"),
        ("execucao_vencendo", "2026-10-25", 16, "breve"),
        ("vigencia_vencendo", "2026-11-23", 45, "breve"),
        ("endosso_garantia", "2026-11-24", 46, "neutro"),
        ("documentos_empresa", "2026-11-30", 52, "neutro")]
    assert (v["total"], v["na_tela"]) == (7, 6)
    assert [(g["id"], g["quantidade"]) for g in v["grupos"]] == [("reajuste", 1), ("prazo", 2), ("certidao", 2), ("garantia", 2)]
    assert v["itens"][2] == {
        "tipo": "reajuste_pleito", "grupo": "reajuste", "providencia": "Pedir reajuste", "detalhe": "Data-base 11/2025",
        "contrato_id": cid, "obra": "Obra A", "contratante": "MTPAR", "entidade_id": None, "empresa": None,
        "data": "2026-10-24", "dias": 15, "situacao": "critico",
        "destino": {"tela": "contrato", "id": cid, "aba": "reajuste"}, "data_base_mes": "2025-11",
        "pedido_em_curso": False}
    certidao = v["itens"][1]
    assert (certidao["grupo"], certidao["providencia"], certidao["detalhe"]) == ("certidao", "Renovar certidão", "FGTS")
    assert (certidao["obra"], certidao["contratante"], certidao["empresa"], certidao["entidade_id"]) == (
        None, None, c.execute("SELECT COALESCE(nome_curto, nome) FROM entidades WHERE id=?", (eid,)).fetchone()[0], eid)
    assert [(x["providencia"], x["detalhe"]) for x in v["itens"][3:6]] == [
        ("Pedir prorrogação", "Fim da execução"), ("Pedir prorrogação", "Fim da vigência"),
        ("Entregar endosso", "Endosso do seguro-garantia")]
    assert v["itens"][0]["providencia"] == "Endossar garantia" and v["itens"][0]["entidade_id"] == 1


def test_vencimentos_trazem_todos_com_qualquer_quantidade_de_vencidos(cenario, monkeypatch):
    """As abas da tela (Proximos 30 dias, Vencidos, 31 a 90 dias) contam as linhas que chegam: 65 vencidos acumulados nao
    tiram da resposta o que ainda vai vencer, e as linhas batem com o total e com a contagem do assunto."""
    from app import avisos
    c, cid = cenario
    _sem_prazo(c)
    dias = [*range(-65, 0), 0, 5, 30, 31, 90]
    _fila_fixa(monkeypatch, [
        avisos.aviso("endosso_garantia", "atencao", "x", cid, "Obra A",
                     data=(HOJE + datetime.timedelta(days=n)).isoformat(), sentido="prazo") for n in dias])
    v = inicio.vencimentos(c, HOJE)
    assert [x["dias"] for x in v["itens"]] == dias
    assert len(v["itens"]) == v["total"] == v["grupos"][3]["quantidade"] == 70


def _pedido_de_prazo(c, cid, enviado_em):
    c.execute("INSERT INTO pleitos (contrato_id, tipo, situacao, numero_oficio, enviado_em) "
              "VALUES (?, 'prazo', 'enviado', 'OF 1/2026', ?)", (cid, enviado_em))
    c.commit()
    return c.execute("SELECT MAX(id) FROM pleitos").fetchone()[0]


def _do_prazo(c, hoje):
    return [(x["detalhe"], x["data"], x["dias"], x["providencia"], x["pedido_em_curso"])
            for x in inicio.vencimentos(c, hoje)["itens"] if x["grupo"] == "prazo"]


def test_vencimentos_trazem_o_fim_do_prazo_do_vencido_a_noventa_dias(cenario):
    """docs/adr/0008: a data do prazo aparece ate' noventa dias antes, continua depois de vencida e com a prorrogacao
    pedida (decisao 09 do dono, de 18/12/2026), que a linha diz. Nao depende da regua dos avisos (60 dias)."""
    c, cid = cenario                                       # execucao ate' 20/10/2026, vigencia ate' 30/12/2026
    pedir = ("Pedir prorrogação", False)
    execucao, vigencia = ("Fim da execução", "2026-10-20"), ("Fim da vigência", "2026-12-30")
    assert _do_prazo(c, D(2026, 7, 21)) == []
    assert _do_prazo(c, D(2026, 7, 22)) == [(*execucao, 90, *pedir)]
    assert _do_prazo(c, HOJE) == [(*execucao, 11, *pedir), (*vigencia, 82, *pedir)]
    assert _do_prazo(c, D(2027, 1, 10)) == [(*execucao, -82, *pedir), (*vigencia, -11, *pedir)]
    pid = _pedido_de_prazo(c, cid, "2026-10-01 10:00:00")
    c.execute("INSERT INTO usuarios (id, nome, email, senha_hash, perfil) VALUES (1, 'Engenharia', 'u@lotufo.com', 'x', 'admin')")
    pedido = ("Prorrogação pedida em 01/10/2026, sem resposta", True)
    assert _do_prazo(c, HOJE) == [(*execucao, 11, *pedido), (*vigencia, 82, *pedido)]
    assert _do_prazo(c, D(2026, 10, 21))[0] == (*execucao, -1, *pedido)
    c.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, usuario_id) VALUES (?, 'deferido', '2026-10-05', 1)", (pid,))
    c.commit()
    assert _do_prazo(c, HOJE)[0] == (*execucao, 11, "Prorrogação deferida em 05/10/2026, falta o termo aditivo", True)
    c.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, usuario_id) VALUES (?, 'indeferido', '2026-10-06', 1)", (pid,))
    c.commit()
    assert _do_prazo(c, HOJE)[0] == (*execucao, 11, *pedir)


def test_vencimentos_so_da_obra_com_prazo_a_cobrar(cenario):
    """A mesma obra que os avisos cobram: a paralisada nao tem execucao a contar, o orgao que prorroga a vigencia sozinho nao
    a tem a vencer, e a obra em encerramento, suspensa ou encerrada fica fora."""
    c, cid = cenario
    detalhes = lambda: [x[0] for x in _do_prazo(c, HOJE)]
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, data, dados) VALUES (?, 'P1', 'paralisacao', '2026-10-01', '{}')", (cid,))
    assert detalhes() == ["Fim da vigência"]
    c.execute("DELETE FROM instrumentos")
    c.execute("UPDATE orgaos SET regras=json_set(regras, '$.vigencia_automatica', json('true'))")
    assert detalhes() == ["Fim da execução"]
    c.execute("UPDATE contratos SET encerramento_iniciado_em='2026-10-01'")
    assert detalhes() == []
    for estado in ("suspenso", "encerrado"):
        c.execute("UPDATE contratos SET encerramento_iniciado_em=NULL, estado=?", (estado,))
        assert detalhes() == []


def test_vencimentos_trazem_cada_certidao_ate_noventa_dias(cenario):
    """Cada certidao exigida com a data dela, da vencida a noventa dias, e nao so' na regua dos avisos (7 ou 15 dias): a
    aba "Próximos 30 dias" mostra tudo o que vence em 30 dias, como Documentos. A que falta nao tem data."""
    c, cid = cenario
    c.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=1 WHERE chave='estadual'")       # exigida e sem registro
    eid = _certidoes(c, ("federal", "2026-07-12", "2027-01-08"), ("fgts", "2026-10-08", "2026-11-06"),
                     ("trabalhista", "2026-04-02", "2026-09-29"), ("municipal", "2026-07-12", "2026-10-10"))
    do_grupo = lambda hoje: [(x["detalhe"], x["data"], x["dias"]) for x in inicio.vencimentos(c, hoje)["itens"]
                             if x["grupo"] == "certidao"]
    assert do_grupo(HOJE) == [("trabalhista", "2026-09-29", -10), ("municipal", "2026-10-10", 1), ("FGTS", "2026-11-06", 28)]
    assert do_grupo(D(2026, 10, 10))[-1] == ("federal", "2027-01-08", 90)
    linha = next(x for x in inicio.vencimentos(c, HOJE)["itens"] if x["detalhe"] == "FGTS")
    assert (linha["tipo"], linha["providencia"], linha["obra"], linha["contratante"], linha["entidade_id"]) == (
        "documentos_empresa", "Renovar certidão", None, None, eid)
    assert linha["empresa"] and linha["destino"] == {"tela": "documentos"}


def test_vencimentos_trazem_a_garantia_ate_noventa_dias_e_a_vencida_fica_no_cadastro(cenario):
    c, cid = cenario
    _sem_prazo(c)
    c.execute("UPDATE contratos SET garantia_apolice='AP-1', garantia_vigencia_fim='2026-12-30'")
    c.commit()
    da_garantia = lambda hoje: [(x["detalhe"], x["obra"], x["contratante"], x["dias"], x["destino"])
                                for x in inicio.vencimentos(c, hoje)["itens"] if x["grupo"] == "garantia"]
    assert da_garantia(D(2026, 9, 30)) == []
    assert da_garantia(HOJE) == [("Garantia contratual", "Obra A", "MTPAR", 82, {"tela": "documentos"})]
    assert [x[3] for x in da_garantia(D(2026, 12, 20))] == [10]             # uma linha, tambem na regua do aviso
    assert da_garantia(D(2026, 12, 31)) == []


def test_vencimentos_trazem_a_garantia_da_obra_suspensa_ate_a_baixa(cenario):
    """A suspensao (obra paralisada) nao da' baixa na garantia: ela vence do mesmo jeito, e a data segue nos Vencimentos, como
    nos avisos. O prazo da obra suspensa, que nao corre, continua fora."""
    c, cid = cenario
    c.execute("UPDATE contratos SET garantia_apolice='AP-1', garantia_vigencia_fim='2026-12-30'")
    c.commit()
    linhas = lambda: [(x["grupo"], x["obra"], x["contratante"], x["dias"]) for x in inicio.vencimentos(c, HOJE)["itens"]
                      if x["grupo"] in ("garantia", "prazo")]
    assert linhas() == [("prazo", "Obra A", "MTPAR", 11), ("garantia", "Obra A", "MTPAR", 82), ("prazo", "Obra A", "MTPAR", 82)]
    c.execute("UPDATE contratos SET estado='suspenso'")
    assert linhas() == [("garantia", "Obra A", "MTPAR", 82)]
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, data, dados) VALUES (?, 'B1', 'marco_encerramento', "
              "'2026-10-01', '{\"marco\": \"baixa_garantia\"}')", (cid,))
    assert linhas() == []
    c.execute("DELETE FROM instrumentos")
    c.execute("UPDATE contratos SET estado='encerrado'")
    assert linhas() == []


def test_contagem_do_assunto_so_conta_o_que_cabe_nas_abas(cenario, monkeypatch):
    from app import avisos
    c, cid = cenario
    _sem_prazo(c)
    _fila_fixa(monkeypatch, [
        avisos.aviso("garantia_aquem_execucao", "acao", "x", cid, "Obra A", sentido="prazo",
                     data=(HOJE + datetime.timedelta(days=n)).isoformat()) for n in (-5, 10, 90, 91, 338)])
    v = inicio.vencimentos(c, HOJE)
    assert [x["dias"] for x in v["itens"]] == [-5, 10, 90]
    assert (v["total"], v["grupos"][3]["quantidade"]) == (3, 3)


def test_avisos_e_vencimentos_saem_de_uma_leitura_so_da_fila(cenario, monkeypatch):
    """Issue #947: a Inicio lia a fila de avisos duas vezes por abertura (os avisos do perfil numa rota, os vencimentos
    na outra). `avisos_e_vencimentos` le cada fonte UMA vez e devolve as duas coisas iguais as leituras separadas: os
    avisos, o recorte do perfil na mesma ordem (`avisos.listar`); os vencimentos, os de todo publico, iguais para todo
    perfil e com ou sem o SIGA na fila."""
    from app import avisos
    c, cid = cenario
    _sem_prazo(c)

    def av(tipo, data, publico, nivel="atencao", sentido="prazo"):
        return avisos.aviso(tipo, nivel, f"Obra A: {tipo}", cid, "Obra A", data=data, sentido=sentido, publico=publico)
    da_operacao = [av("endosso_garantia", "2026-11-23", ("operacao",)),
                   av("regularidade_mes", "2026-10-10", ("operacao",), nivel="acao"),
                   av("garantia_aquem_execucao", "2026-10-25", ("operacao", "diretoria"), nivel="critico")]
    da_diretoria = [av("reajuste_pleito", "2026-10-05", ("diretoria",)),
                    av("obra_paralisada", "2026-09-01", ("diretoria",), nivel="acao", sentido="desde")]
    do_siga = [av("siga_parado", "2026-10-01", ("operacao",), sentido="desde")]
    lidas = []

    def fonte(nome, lista):
        return lambda conn, hoje: lidas.append(nome) or [dict(a) for a in lista]
    monkeypatch.setattr(avisos, "_de_siga", fonte("siga", do_siga))
    monkeypatch.setattr(avisos, "FONTES", [fonte("operacao", da_operacao), fonte("diretoria", da_diretoria), avisos._de_siga])

    sem_siga = inicio.vencimentos(c, HOJE)
    assert [x["tipo"] for x in sem_siga["itens"]] == ["reajuste_pleito", "garantia_aquem_execucao", "endosso_garantia"]
    for publico in ("operacao", "diretoria"):
        for com_siga in (True, False):
            separado = avisos.listar(c, HOJE, publico=publico, com_siga=com_siga)
            lidas.clear()
            r = inicio.avisos_e_vencimentos(c, publico, com_siga, HOJE)
            assert lidas == ["operacao", "diretoria"] + (["siga"] if com_siga else [])       # cada fonte, uma vez
            assert set(r) == {"avisos", "vencimentos"}
            assert r["avisos"] == separado and r["vencimentos"] == sem_siga
    # o recorte e' de verdade: a diretoria nao le o aviso so' da operacao, e o SIGA so' entra para quem o ve
    tipos = lambda publico, com_siga: [a["tipo"] for a in inicio.avisos_e_vencimentos(c, publico, com_siga, HOJE)["avisos"]]
    assert tipos("diretoria", True) == ["garantia_aquem_execucao", "obra_paralisada", "reajuste_pleito"]
    assert "siga_parado" in tipos("operacao", True) and "siga_parado" not in tipos("operacao", False)


def _protocolar(c, mid, data, etapa="nota"):
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, etapa) VALUES (?, ?, 'manual', ?)",
              (mid, data, etapa))
    c.commit()


def test_fila_que_a_caixa_le_ignora_pendencia_de_cadastro_e_marca_o_aviso_sem_data(cenario, monkeypatch):
    # issue #666: a fila da caixa e' `avisos.listar` (a mesma da tela Avisos). A pendencia de cadastro (natureza
    # "ausencia") nao chega a nenhum perfil; o aviso de fato sem data chega com `data` e `dias` nulos, que e' o que
    # a tela usa para deixa-lo fora da agenda (`secaoDoAviso` em frontend/src/avisos.ts)
    from app import avisos
    c, cid = cenario
    base = {"nivel": "acao", "publico": ["operacao", "diretoria"], "contrato_id": cid, "obra": "Obra A",
            "valor_centavos": None, "destino": {"tela": "contrato", "id": cid, "aba": "prazos"}}

    def fonte(conn, hoje):
        return [
            {**base, "tipo": "com_data", "mensagem": "Obra A: com data", "data": "2026-10-01", "dias": None, "sentido": "prazo"},
            {**base, "tipo": "sem_data", "mensagem": "Obra A: sem data", "data": None, "dias": None, "sentido": None},
            {**base, "tipo": "pendencia", "mensagem": "Obra A: documento fora do cadastro", "data": "2026-09-01",
             "dias": None, "sentido": "desde", "natureza": "ausencia"}]
    monkeypatch.setattr(avisos, "FONTES", [fonte])
    for publico in ("operacao", "diretoria"):
        fila = {a["tipo"]: a for a in avisos.listar(c, HOJE, publico=publico)}
        assert set(fila) == {"com_data", "sem_data"}
        assert fila["com_data"]["dias"] == -8                    # vencido ha' 8 dias: entra na caixa
        assert fila["sem_data"]["data"] is None and fila["sem_data"]["dias"] is None      # fora da agenda


def _no_ciclo(c, cid, numero, estado, pedido, aprovado=None, **datas):
    """Medicao num estado do ciclo, com as datas de evento dadas (`planilha_enviada_em`, `atestado_em`,
    `nota_emitida_em`); o protocolo entra por `_protocolar`."""
    mid = _medicao(c, cid, numero, "2026-09-01 10:00:00", pedido, estado=estado)
    campos = {"valor_atestado_centavos": aprovado, **datas}
    c.execute(f"UPDATE medicoes SET {', '.join(k + '=?' for k in campos)} WHERE id=?", (*campos.values(), mid))
    c.commit()
    return mid


# --- o prazo do orgao (docs/adr/0007), que a matriz do Resumo das medicoes usa para a celula atrasada ---

def _obra_de(c, chave, nome, familia, numero):
    """Mais um orgao e um contrato dele."""
    c.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES (?, ?, ?, '{}')", (chave, nome, familia))
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos, orgao_id) "
              "VALUES (?, ?, ?, 'obra', 100, (SELECT id FROM orgaos WHERE chave=?))", (nome, numero, f"Obra {numero}", chave))
    c.commit()
    return c.execute("SELECT MAX(id) FROM contratos").fetchone()[0]


def _recebidas(c, cid, dias, recebida_em="2026-09-30", primeiro_numero=100):
    """Uma medicao recebida em `recebida_em` para cada prazo de `dias` (protocolo = recebimento - dias)."""
    fim = D.fromisoformat(recebida_em)
    for i, n in enumerate(dias):
        mid = _medicao(c, cid, primeiro_numero + i, "2026-01-01 10:00:00", 1_000, estado="recebida", recebida_em=recebida_em)
        _protocolar(c, mid, (fim - datetime.timedelta(days=n)).isoformat())


def _protocolada(c, cid, numero, protocolo, pedido, aprovado=None):
    mid = _no_ciclo(c, cid, numero, "protocolada", pedido, aprovado=aprovado)
    if protocolo:
        _protocolar(c, mid, protocolo)
    return mid



def test_prazo_do_orgao_e_o_terceiro_quartil_dos_recebimentos(cenario):
    """Issue #711 (docs/adr/0007): o prazo e' o terceiro quartil, o prazo de posicao ceil(0,75 * n) entre os dias em
    ordem: sempre um prazo que aconteceu (inteiro), nunca interpolado."""
    from app import diretoria
    c, cid = cenario
    seis = _obra_de(c, "prefeitura_alfa", "Prefeitura Alfa", "prefeitura", "CT 2/2025")
    oito = _obra_de(c, "autarquia_beta", "Autarquia Beta", "ses", "CT 5/2025")
    _recebidas(c, cid, [100, 10, 30, 40, 20])                               # cinco casos: o 4o (a mediana seria 30)
    _recebidas(c, seis, [60, 10, 41, 30, 20, 50], primeiro_numero=200)      # seis: o 5o (a mediana seria 35,5)
    _recebidas(c, oito, [80, 10, 70, 20, 60, 30, 50, 40], primeiro_numero=300)   # oito: 0,75 * 8 = 6, o 6o
    prazos = diretoria.prazos_do_orgao(diretoria._medicoes(c), HOJE)
    assert prazos == {"MTPAR": 40, "Prefeitura Alfa": 50, "Autarquia Beta": 60}
    assert all(type(v) is int for v in prazos.values())


def test_prazo_do_orgao_agrupa_pelo_contratante_e_nao_pela_superintendencia(cenario):
    from app import diretoria
    c, _ = cenario
    a = _obra_de(c, "sinfra_a", "SINFRA - SUEF II", "sinfra", "CT 3/2025")
    b = _obra_de(c, "sinfra_b", "SINFRA - SUPU (Pavimentação Urbana)", "sinfra", "CT 4/2025")
    _recebidas(c, a, [10, 20, 30])
    _recebidas(c, b, [40, 50], primeiro_numero=200)
    assert diretoria.prazos_do_orgao(diretoria._medicoes(c), HOJE) == {"SINFRA": 40}


def test_prazo_do_orgao_exige_cinco_recebimentos_em_365_dias(cenario):
    from app import diretoria
    c, cid = cenario
    _recebidas(c, cid, [10, 20, 30, 40])
    assert diretoria.prazos_do_orgao(diretoria._medicoes(c), HOJE) == {}
    _recebidas(c, cid, [50], recebida_em="2025-10-08", primeiro_numero=200)     # ha' 366 dias: nao conta
    _medicao(c, cid, 300, "2026-01-01 10:00:00", 1_000, estado="recebida", recebida_em="2026-09-30")   # sem protocolo
    _recebidas(c, cid, [50], recebida_em="2026-10-10", primeiro_numero=600)     # recebida amanha: nao conta
    futuro = _medicao(c, cid, 700, "2026-01-01 10:00:00", 1_000, estado="recebida", recebida_em="2026-09-30")
    _protocolar(c, futuro, "2026-10-01")                                         # protocolo depois do recebimento: nao conta
    assert diretoria.prazos_do_orgao(diretoria._medicoes(c), HOJE) == {}
    _recebidas(c, cid, [50], recebida_em="2025-10-09", primeiro_numero=500)     # ha' 365 dias: o quinto caso
    assert diretoria.prazos_do_orgao(diretoria._medicoes(c), HOJE) == {"MTPAR": 40}


# --- matriz obra por competencia (#659): a etapa da medicao de cada mes, obra a obra. Desde 19/11/2026 (decisao do
# dono, #805) mora no Resumo das medicoes (`resumo_medicoes.matriz`), com a mesma conta; os casos ficam aqui, ao lado
# do prazo do orgao, cuja regra do atrasado ela segue ---

def _na_matriz(c, cid, numero, estado, competencia, tipo="execucao", protocolo=None):
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, criado_em) "
              "VALUES (?, ?, ?, ?, ?, 1000, '2026-01-01 10:00:00')", (cid, numero, tipo, competencia, estado))
    c.commit()
    mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    if protocolo:
        _protocolar(c, mid, protocolo)
    return mid


def _matriz(c, hoje=HOJE):
    return resumo_medicoes.matriz(c, hoje)


def _celulas(c, cid, hoje=HOJE):
    """As celulas pintadas da obra: competencia -> (etapa, medicao)."""
    m = _matriz(c, hoje)
    obra = next(o for g in m["grupos"] for o in g["obras"] if o["contrato_id"] == cid)
    assert len(obra["celulas"]) == len(m["competencias"]) == 12
    return {comp: (cel["etapa"], cel["medicao_id"]) for comp, cel in zip(m["competencias"], obra["celulas"]) if cel}


def test_matriz_tem_12_competencias_ate_o_mes_anterior_e_as_obras_ativas_por_contratante(cenario):
    c, cid = cenario
    b = _obra_de(c, "sinfra_b", "SINFRA - SUPU (Pavimentação Urbana)", "sinfra", "CT 4/2025")
    a = _obra_de(c, "sinfra_a", "SINFRA - SUEF II", "sinfra", "CT 3/2025")
    encerrada = _obra_de(c, "prefeitura_alfa", "Prefeitura Alfa", "prefeitura", "CT 2/2025")
    c.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (encerrada,)); c.commit()
    m = _matriz(c)
    assert m["competencias"] == ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05",
                                 "2026-06", "2026-07", "2026-08", "2026-09"]
    # agrupadas pelo contratante (a SINFRA inteira, como na previsao); obra ativa sem medicao tem a linha vazia
    assert [(g["contratante"], [(o["contrato_id"], o["obra"]) for o in g["obras"]]) for g in m["grupos"]] == [
        ("MTPAR", [(cid, "Obra A")]), ("SINFRA", [(a, "Obra CT 3/2025"), (b, "Obra CT 4/2025")])]
    assert all(o["celulas"] == [None] * 12 for g in m["grupos"] for o in g["obras"])
    assert _matriz(c, D(2027, 1, 5))["competencias"][-2:] == ["2026-11", "2026-12"]      # vira o ano


def test_matriz_etapa_de_cada_medicao_pelo_estado(cenario):
    c, cid = cenario
    ids = {estado: _na_matriz(c, cid, n, estado, f"2026-{n:02d}") for n, estado in enumerate(
        ["planilha_enviada", "boletim_recebido", "espelho_gerado", "espelho_enviado", "nota_emitida", "protocolada",
         "nf_emitida", "recebida"], start=1)}
    # nao pintam: cancelada e desistida (a issue), e as que ainda nao entraram no ciclo (prevista, planilha gerada)
    for n, estado in enumerate(["cancelada", "desistida", "prevista", "planilha_gerada"], start=20):
        _na_matriz(c, cid, n, estado, "2026-09")
    _na_matriz(c, cid, 30, "recebida", "2025-09")          # competencia fora das 12
    _na_matriz(c, cid, 31, "recebida", "2026-10")          # o mes corrente nao entra
    assert _celulas(c, cid) == {
        "2026-01": ("em_analise", ids["planilha_enviada"]), "2026-02": ("boletim", ids["boletim_recebido"]),
        "2026-03": ("boletim", ids["espelho_gerado"]), "2026-04": ("boletim", ids["espelho_enviado"]),
        "2026-05": ("nota", ids["nota_emitida"]), "2026-06": ("protocolado", ids["protocolada"]),
        "2026-07": ("protocolado", ids["nf_emitida"]), "2026-08": ("recebida", ids["recebida"])}


def test_matriz_competencia_com_execucao_e_reajuste_mostra_a_menos_adiantada(cenario):
    c, cid = cenario
    _na_matriz(c, cid, 1, "recebida", "2026-08")
    reajuste_ = _na_matriz(c, cid, 1, "nota_emitida", "2026-08", tipo="reajuste")
    execucao = _na_matriz(c, cid, 2, "planilha_enviada", "2026-07")
    _na_matriz(c, cid, 2, "protocolada", "2026-07", tipo="reajuste")
    so_ela = _na_matriz(c, cid, 3, "recebida", "2026-06")
    _na_matriz(c, cid, 3, "cancelada", "2026-06", tipo="reajuste")       # a cancelada nao segura a celula
    assert _celulas(c, cid) == {"2026-08": ("nota", reajuste_), "2026-07": ("em_analise", execucao),
                                "2026-06": ("recebida", so_ela)}


def test_matriz_protocolada_alem_do_prazo_do_contratante_e_atrasada_como_na_previsao(cenario):
    c, cid = cenario
    _recebidas(c, cid, [30] * 5)                                         # prazo do contratante: 30 dias
    sem = _obra_de(c, "autarquia_beta", "Autarquia Beta", "ses", "CT 5/2025")
    atrasada = _na_matriz(c, cid, 1, "protocolada", "2026-07", protocolo="2026-09-08")    # esperada 08/10: ja' passou
    no_prazo = _na_matriz(c, cid, 2, "protocolada", "2026-06", protocolo="2026-09-09")    # esperada hoje
    sem_data = _na_matriz(c, cid, 3, "protocolada", "2026-05")                            # sem data de protocolo
    sem_prazo = _na_matriz(c, sem, 4, "protocolada", "2026-07", protocolo="2026-01-05")   # contratante sem prazo
    # duas protocoladas na competencia, uma atrasada: a celula e' a atrasada
    _na_matriz(c, cid, 5, "protocolada", "2026-04", protocolo="2026-10-01")
    par = _na_matriz(c, cid, 5, "protocolada", "2026-04", tipo="reajuste", protocolo="2026-08-01")
    cel = _celulas(c, cid)
    assert {k: cel[k] for k in ("2026-07", "2026-06", "2026-05", "2026-04")} == {
        "2026-07": ("atrasado", atrasada), "2026-06": ("protocolado", no_prazo), "2026-05": ("protocolado", sem_data),
        "2026-04": ("atrasado", par)}
    assert _celulas(c, sem) == {"2026-07": ("protocolado", sem_prazo)}

"""A data que a pessoa digita: o campo do navegador le "20/12/26" como o ano 26, e o ano velho de janeiro passava em tudo o
que so' recusava a data futura. A impossivel e' recusada com a frase que diz o que conferir; a verdadeira continua entrando."""
import datetime

import pytest

from app import carga_medicoes, tempo
from tests.test_api_medicoes import _registrar_boletim
from tests.test_carga_estado_provado import _csv
from tests.test_cartas_medicao import _carta
from tests.test_cartas_montadas import _abrir, _medicao, _montar, _texto, _estado
from tests.test_cartas_montadas import api as api_cartas  # noqa: F401
from tests.test_cli_cadastro import _com_exemplo_aplicado
from tests.test_correcao_medicoes import _estado as _estado_no_banco, _ligar, _medicao as _medicao_da_carga, _nota as _nota_do_rm
from tests.test_correcao_medicoes import _rodar, cenario  # noqa: F401
from tests.test_notas_envio import api as api_notas  # noqa: F401

ANO = "confira o ano, com quatro números"


# --- a conferencia unica ------------------------------------------------------------------------------------------------

def test_faixa_da_data_digitada(monkeypatch):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 16))

    def frase(iso, **k):
        try:
            tempo.conferir_data_digitada(datetime.date.fromisoformat(iso), "A data", **k)
        except ValueError as e:
            return str(e)
        return None
    assert frase("2026-09-16") is None and frase("2000-01-01") is None
    assert frase("2026-09-17") == "A data não pode ser futura"
    assert frase("0026-09-15") == f"A data está com o ano 26: {ANO}"
    assert frase("2027-03-01", futura=True) is None
    assert frase("9999-12-31", futura=True) == f"A data está com o ano 9999: {ANO}"
    desde = ("2026-07-01", "ao início do período da medição")
    assert frase("2026-07-01", desde=desde) is None
    assert frase("2026-06-30", desde=desde) == (
        "A data (30/06/2026) é anterior ao início do período da medição (01/07/2026): confira a data")


# --- a nota: envio registrado por fora e protocolo a' mao ----------------------------------------------------------------

def _nota(c, mid, numero, emissao, situacao="ativa", desfeita=None):
    nid = c.execute(
        "INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, primeiro_visto_em, "
        "ultimo_visto_em, origem, confirmacao) VALUES (1, ?, ?, ?, ?, 1000001, ?, ?, ?, 'rm', 'confirmada')",
        (990000 + numero, f"{numero:09d}", numero, emissao, situacao, emissao, emissao)).lastrowid
    c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, desfeita_em) VALUES (?,?,1000001,'manual',?)",
              (mid, nid, desfeita))
    c.commit()


def _por_fora(cl, mid, dia):
    """O registro como a tela o faz: a lista do que falta volta e a pessoa a confirma."""
    dados = {"medicao_ids": [str(mid)], "enviado_em": dia, "observacao": "Entregue no balcão do órgão"}
    r = cl.post("/api/notas/envio-externo", data=dados)
    if r.status_code == 422 and isinstance(r.json()["detail"], dict):
        r = cl.post("/api/notas/envio-externo", data={**dados, "confirmadas": r.json()["detail"]["pendencias"]})
    return r


@pytest.mark.parametrize("dia, frase", [("0026-09-15", "ano 26"), ("2025-09-15", "anterior ao início do período da medição (01/09/2026)")])
def test_nota_enviada_por_fora_recusa_a_data_impossivel(api_notas, dia, frase):  # noqa: F811
    cl, c, ids = api_notas
    r = _por_fora(cl, ids["mtpar_exec"], dia)
    assert r.status_code == 422 and frase in r.json()["detail"], r.text
    assert c.execute("SELECT envio_externo_em FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] is None


def test_nota_enviada_por_fora_nao_sai_antes_de_ser_emitida(api_notas):  # noqa: F811
    cl, c, ids = api_notas
    _nota(c, ids["mtpar_exec"], 987, "2026-09-10")
    r = _por_fora(cl, ids["mtpar_exec"], "2026-09-09")
    assert r.status_code == 422 and "anterior à emissão da nota (10/09/2026)" in r.json()["detail"], r.text
    assert _por_fora(cl, ids["mtpar_exec"], "2026-09-10").status_code == 200       # no dia da emissao, pode


def test_envio_verdadeiro_da_nota_depois_cancelada_e_refeita_continua_entrando(api_notas):  # noqa: F811
    """O envio foi o da primeira nota; o orgao pediu a troca, e a ativa e' a refeita, emitida depois do envio."""
    cl, c, ids = api_notas
    _nota(c, ids["mtpar_exec"], 987, "2026-08-05", situacao="cancelada", desfeita="2026-09-12 10:00:00")
    _nota(c, ids["mtpar_exec"], 990, "2026-09-12")
    assert _por_fora(cl, ids["mtpar_exec"], "2026-08-06").status_code == 200


@pytest.mark.parametrize("dia", ["0026-09-15", "2025-09-15", "2026-09-17", "9999-12-31"])
def test_protocolo_registrado_a_mao_recusa_a_data_impossivel(api_notas, dia):  # noqa: F811
    cl, c, ids = api_notas
    corpo = {"apesar_das_pendencias": True, "justificativa": "Combinado com o órgão"}
    r = cl.post(f"/api/medicoes/{ids['vg_exec']}/protocolo", json={"data": dia, **corpo})
    assert r.status_code == 422 and "A data do envio" in r.json()["detail"], r.text
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=?", (ids["vg_exec"],)).fetchone()[0] == 0


def test_envio_do_periodo_quebrado_conta_do_inicio_dele(api_notas):  # noqa: F811
    """O periodo que comeca antes do mes da competencia: o que vale e' o primeiro dia medido."""
    cl, c, ids = api_notas
    c.execute("UPDATE medicoes SET periodo_inicio='2026-06-26', periodo_fim='2026-07-25' WHERE id=?", (ids["mtpar_exec"],)); c.commit()
    assert "(26/06/2026)" in _por_fora(cl, ids["mtpar_exec"], "2026-06-25").json()["detail"]
    assert _por_fora(cl, ids["mtpar_exec"], "2026-06-30").status_code == 200


def test_nota_digitada_recusa_o_ano_curto(api_notas):  # noqa: F811
    from app import notas
    _, c, ids = api_notas
    with pytest.raises(ValueError, match="A data de emissão está com o ano 26"):
        notas.registrar_manual(c, {"id": 1, "perfil": "engenharia"}, ids["vg_exec"], 1, 987, "0026-09-10", 1_000_001)


@pytest.mark.parametrize("inicio, dia, frase", [
    (None, "2025-09-10", "A data de emissão (10/09/2025) é anterior ao início do período da medição (01/09/2026): confira a data"),
    ("2026-08-26", "2026-08-25", "ao início do período da medição (26/08/2026)"), ("2026-08-26", "2026-08-26", None)])
def test_nota_digitada_nao_e_de_antes_do_periodo(api_notas, inicio, dia, frase):  # noqa: F811
    """A nota nao sai antes do que se mediu."""
    cl, c, ids = api_notas
    mid = ids["vg_exec"]
    c.execute("UPDATE medicoes SET estado='espelho_enviado', nota_emitida_em=NULL, periodo_inicio=? WHERE id=?", (inicio, mid))
    did = c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id) VALUES (?, 'upload', 'nfs', 'nota.pdf', 'x')",
                    (mid,)).lastrowid
    c.commit()
    r = cl.post(f"/api/medicoes/{mid}/notas/manual", json={"documento_id": did, "numero": 987, "emissao": dia, "valor": "10.000,01"})
    gravadas = c.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=987").fetchone()[0]
    if frase is None:
        assert r.status_code == 200 and gravadas == 1, r.text
    else:
        assert r.status_code == 422 and frase in r.json()["detail"] and gravadas == 0, r.text


# --- a planilha, o boletim, o aprovado, a medicao final e a carta da medicao ----------------------------------------------

@pytest.mark.parametrize("campos, frase", [
    ({"periodo_inicio": "0026-07-01"}, "O início do período está com o ano 26"),
    ({"periodo_fim": "9999-12-31"}, "O fim do período está com o ano 9999"),
    ({"enviada": "sim", "enviado_em": "0026-08-03", "meio": "E-mail"}, "A data do envio está com o ano 26")])
def test_nova_medicao_recusa_a_data_impossivel_e_nao_deixa_a_medicao(api_cartas, campos, frase):  # noqa: F811
    from app import db
    cl, aplicar = api_cartas
    r = _abrir(cl, aplicar(carta_medicao=_carta()), **campos)
    assert r.status_code == 422 and frase in r.json()["detail"], r.text
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM medicoes").fetchone()[0] == 0
    c.close()


def test_periodo_adiante_do_contrato_continua_so_com_aviso(api_cartas):  # noqa: F811
    cl, aplicar = api_cartas
    assert _abrir(cl, aplicar(carta_medicao=_carta()), periodo_fim="2031-12-31").status_code == 201


def test_planilha_enviada_por_fora_recusa_o_ano_curto_e_so_avisa_a_de_antes_do_periodo(api_cartas):  # noqa: F811
    cl, aplicar = api_cartas
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "0026-08-03", "meio": "E-mail"})
    assert r.status_code == 422 and "A data do envio está com o ano 26" in r.json()["detail"], r.text
    # a de antes do periodo e' aviso da tela (docs/adr/0002): o servidor nao a recusa
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-06-30", "meio": "E-mail"})
    assert r.status_code == 201, r.text


@pytest.mark.parametrize("dia, frase", [("0026-07-20", "ano 26"), ("2025-07-20", "anterior ao início do período"),
                                        ("2062-07-20", "não pode ser futura")])
def test_carta_da_medicao_tem_o_limite_da_carta_da_nota_na_previa_e_na_montagem(api_cartas, dia, frase):  # noqa: F811
    cl, aplicar = api_cartas
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = _montar(cl, mid, data=dia)
    assert r.status_code == 422 and frase in r.json()["detail"], r.text
    carta = next(x for x in _estado(cl, mid)["cartas"] if x["papel"] == "medicao")
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_texto(carta, data=dia))
    assert r.status_code == 422 and frase in r.json()["detail"], r.text
    assert _montar(cl, mid).status_code == 200                                      # com a data certa, continua saindo


def test_carta_do_mes_que_nao_comecou_diz_que_o_adiantado_e_o_periodo(api_cartas):  # noqa: F811
    """A janela abre com a data de hoje e nenhuma serve ate' o periodo comecar: "confira a data" mandava mexer no campo errado."""
    from app import db
    cl, aplicar = api_cartas
    mid, c = _medicao(cl, aplicar(carta_medicao=_carta())), db.get_conn()
    c.execute("UPDATE medicoes SET competencia='2099-01', periodo_inicio='2099-01-01', periodo_fim='2099-01-31' WHERE id=?", (mid,))
    c.commit(); c.close()
    carta = next(x for x in _estado(cl, mid)["cartas"] if x["papel"] == "medicao")
    for r in (_montar(cl, mid), cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_texto(carta))):
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == "O período da medição começa em 01/01/2099, depois de hoje: confira o período"


def test_boletim_aprovado_e_medicao_final_recusam_o_ano_curto(api_cartas):  # noqa: F811
    cl, aplicar = api_cartas
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert "A data do boletim está com o ano 26" in _registrar_boletim(cl, mid, data="0026-08-10").json()["detail"]
    r = cl.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "10,01", "data": "0026-08-10"})
    assert r.status_code == 422 and "A data do aprovado está com o ano 26" in r.json()["detail"], r.text
    for dia in ("0026-08-10", "2025-08-10", "2999-01-01"):
        r = cl.post(f"/api/medicoes/{mid}/final", json={"data": dia})
        assert r.status_code == 422 and "A data da medição final" in r.json()["detail"], r.text
    assert cl.post(f"/api/medicoes/{mid}/final", json={}).status_code == 200


# --- o recebimento registrado a' mao ---------------------------------------------------------------------------------------

def _estado_e_data(c, mid):
    return tuple(c.execute("SELECT estado, recebida_em FROM medicoes WHERE id=?", (mid,)).fetchone())


def _protocolada_sem_a_data_da_nota(client_admin):
    """Como a carga do historico a deixa: protocolada, com `nota_emitida_em` vazio (a trava da nota nao a alcanca)."""
    from tests.test_api_medicoes import _protocolada
    from app import db
    mid, c = _protocolada(client_admin), db.get_conn()
    c.execute("UPDATE medicoes SET competencia='2026-07', periodo_inicio='2026-06-26', nota_emitida_em=NULL WHERE id=?", (mid,)); c.commit()
    return mid, c


def _receber(cl, mid, dia):
    return cl.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "data": dia,
                                                       "motivo": "Crédito no extrato, sem a baixa no RM"})


def test_recebimento_a_mao_recusa_a_data_impossivel_na_medicao_sem_a_data_da_nota(client_admin):
    mid, c = _protocolada_sem_a_data_da_nota(client_admin)
    for dia, frase in (("0026-09-10", f"A data do recebimento está com o ano 26: {ANO}"),
                       ("2025-09-10", "A data do recebimento (10/09/2025) é anterior ao início do período da medição (26/06/2026)"),
                       ("2026-06-25", "anterior ao início do período"), ("2999-01-01", "não pode ser futura")):
        r = _receber(client_admin, mid, dia)
        assert r.status_code == 422 and frase in r.json()["detail"], r.text
        assert _estado_e_data(c, mid) == ("protocolada", None)
    assert _receber(client_admin, mid, "2026-09-10").status_code == 200
    assert _estado_e_data(c, mid) == ("recebida", "2026-09-10")
    c.close()


def test_recebimento_a_mao_nao_vem_antes_da_nota_que_esta_ligada(client_admin):
    """docs/adr/0006: na nota cancelada e refeita vale a emissao da que esta' ligada, tambem na medicao da carga, sem a data da
    nota guardada: o registro nao se desfaz, e o dia entre as duas notas seria o de um pagamento que ainda nao era devido."""
    mid, c = _protocolada_sem_a_data_da_nota(client_admin)
    _nota(c, mid, 987, "2026-08-05", situacao="cancelada", desfeita="2026-09-12 10:00:00")
    _nota(c, mid, 990, "2026-09-12")
    for dia in ("2026-08-04", "2026-08-05", "2026-09-11"):
        r = _receber(client_admin, mid, dia)
        assert r.status_code == 422 and "é anterior à emissão da nota (12/09/2026): confira a data" in r.json()["detail"], r.text
        assert _estado_e_data(c, mid) == ("protocolada", None)
    assert _receber(client_admin, mid, "2026-09-12").status_code == 200
    c.close()


def test_recebimento_a_mao_sem_nota_ligada_conta_da_que_ja_teve(client_admin):
    """A nota cancelada e a nova ainda nao ligada: do pagamento so' se sabe que nao veio antes da primeira."""
    mid, c = _protocolada_sem_a_data_da_nota(client_admin)
    _nota(c, mid, 987, "2026-08-05", situacao="cancelada", desfeita="2026-09-12 10:00:00")
    r = _receber(client_admin, mid, "2026-08-04")
    assert r.status_code == 422 and "anterior à emissão da nota (05/08/2026)" in r.json()["detail"], r.text
    assert _receber(client_admin, mid, "2026-08-05").status_code == 200
    c.close()


# --- obra de consorcio: o orgao paga a fatura do consorcio, e a nota da empresa e' contra ele ---------------------------------

def _do_consorcio(c, com_fatura):
    """A 3a medicao (06/2025) como a carga do historico a deixa, sem a data da nota, com a nota que a empresa emitiu ao consorcio em
    20/09 ligada e a fatura do consorcio, de 15/08, ligada ou nao."""
    contrato = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    mid = _medicao_da_carga(c, contrato, 3, valor=1_000_001)
    for numero, coligada, emissao, valor in [(501, 1, "2025-09-20", 500_001), (701, 90, "2025-08-15", 1_000_001)][:2 if com_fatura else 1]:
        nid = _nota_do_rm(c, numero, valor=valor)
        c.execute("UPDATE notas_fiscais SET coligada=?, emissao=? WHERE id=?", (coligada, emissao, nid))
        _ligar(c, mid, nid, valor)
    return mid


@pytest.fixture
def tela(cenario, monkeypatch):  # noqa: F811
    """A rota da tela, com a administracao, sobre o cadastro de exemplo."""
    from fastapi.testclient import TestClient
    from app.main import create_app
    monkeypatch.setenv("DASH_SEM_JOBS", "1")
    monkeypatch.setenv("DASH_SEM_FRONTEND", "1")
    with TestClient(create_app(), base_url="https://testserver") as cl:         # o cookie da sessao so' volta em https
        cl.headers["X-CSRF-Token"] = cl.post("/api/auth/login", json={"email": "leo@l.com", "senha": "senha-forte-123"}).json()["csrf"]
        yield cl


@pytest.mark.parametrize("com_fatura", [False, True], ids=["sem-a-fatura", "com-a-fatura"])
def test_consorcio_o_dia_em_que_o_orgao_pagou_entra_antes_da_nota_da_empresa(cenario, tela, com_fatura):  # noqa: F811
    """docs/adr/0006: a nota que a empresa emite ao consorcio pode sair depois de o orgao pagar. O registro nao se desfaz: a data
    certa recusada so' deixava passar uma falsa. O ano velho continua recusado."""
    c, _, uid = cenario
    mid = _do_consorcio(c, com_fatura)
    for dia in ("2024-09-10", "2025-05-31"):
        r = _receber(tela, mid, dia)
        assert r.status_code == 422 and "é anterior" in r.json()["detail"], r.text
    r = _receber(tela, mid, "2025-09-10")
    assert r.status_code == 200, r.text
    assert _estado_e_data(c, mid) == ("recebida", "2025-09-10")


@pytest.mark.parametrize("op", [{"operacao": "estado", "novo": "recebida", "motivo": "lote do histórico"},
                                {"operacao": "registrar_recebimento", "motivo": "ordem bancária do órgão ao consórcio"}],
                         ids=lambda op: op["operacao"])
def test_consorcio_a_correcao_aceita_o_dia_em_que_o_orgao_pagou(cenario, op):  # noqa: F811
    c, _, uid = cenario
    mid = _do_consorcio(c, com_fatura=False)
    assert "é anterior" in _erro_da_correcao(c, uid, mid, data="2024-09-10", **op)
    assert _erro_da_correcao(c, uid, mid, data="2025-09-10", **op) == ""
    assert _estado_e_data(c, mid) == ("recebida", "2025-09-10")


def test_consorcio_o_novo_envio_ao_orgao_nao_espera_a_nota_da_empresa(cenario, tela):  # noqa: F811
    c, _, uid = cenario
    mid = _do_consorcio(c, com_fatura=False)
    corpo = {"apesar_das_pendencias": True, "justificativa": "Entregue no balcão do órgão"}
    r = tela.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2024-08-20", **corpo})
    assert r.status_code == 422 and "é anterior" in r.json()["detail"], r.text
    r = tela.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2025-08-20", **corpo})
    assert r.status_code == 201, r.text


def test_emissao_digitada_com_o_dia_errado_nao_barra_o_envio_verdadeiro(api_notas):  # noqa: F811
    """Digitaram 15 no lugar de 10, e a nota foi entregue no dia 11: o limite do envio volta ao comeco do periodo, e o ano velho
    continua recusado."""
    cl, c, ids = api_notas
    _nota(c, ids["mtpar_exec"], 987, "2026-09-15")
    c.execute("UPDATE notas_fiscais SET leitura='manual', origem='pdf', idmov=NULL WHERE numero_int=987")
    c.commit()
    assert "é anterior" in _por_fora(cl, ids["mtpar_exec"], "2025-09-11").json()["detail"]
    r = _por_fora(cl, ids["mtpar_exec"], "2026-09-11")
    assert r.status_code == 200, r.text


# --- a medicao final sem data digitada -------------------------------------------------------------------------------------

def test_medicao_final_sem_data_digitada_vale_no_mes_que_ainda_nao_comecou(client_admin):
    """A janela nao tem campo de data: sem ela vale hoje, e nao ha' o que conferir contra o periodo."""
    from tests.test_api_medicoes import _protocolada
    from app import db
    mid, c = _protocolada(client_admin), db.get_conn()
    c.execute("UPDATE medicoes SET competencia='2099-01', periodo_inicio='2099-01-01', periodo_fim='2099-01-31' WHERE id=?", (mid,)); c.commit()
    hoje = tempo.hoje_local().isoformat()
    r = client_admin.post(f"/api/medicoes/{mid}/final", json={"data": hoje})      # a digitada continua conferida
    assert r.status_code == 422 and "anterior ao início do período" in r.json()["detail"], r.text
    r = client_admin.post(f"/api/medicoes/{mid}/final", json={})
    assert r.status_code == 200, r.text
    assert tuple(c.execute("SELECT m.final, m.final_em, c.encerramento_iniciado_em FROM medicoes m JOIN contratos c "
                           "ON c.id=m.contrato_id WHERE m.id=?", (mid,)).fetchone()) == (1, hoje, hoje)
    c.close()


# --- a carga e a correcao do historico ---------------------------------------------------------------------------------------

def test_carga_recusa_boletim_e_protocolo_no_futuro_ou_no_ano_curto(tmp_path, monkeypatch):
    conn, _ = _com_exemplo_aplicado(tmp_path, monkeypatch)
    rel = carga_medicoes.ensaiar(conn, _csv(
        tmp_path,
        "5;execucao;2025-08;10.000,01;10.000,01;05/12/2062;SMO;PROC-5;;10/12/2025;;;exemplo 5",
        "6;execucao;2025-09;10.000,01;10.000,01;05/12/2025;SMO;PROC-6;;10/12/2062;;;exemplo 6",
        "7;execucao;2025-10;10.000,01;;;;PROC-7;02/11/0025;;;;exemplo 7"))
    assert [(li["categoria"], li["detalhe"]) for li in rel["linhas"]] == [
        ("erro", "data da aprovação não pode ser futura"), ("erro", "data do protocolo da nota não pode ser futura"),
        ("erro", f"data do envio está com o ano 25: {ANO}")]


def test_carga_recusa_a_nota_e_o_pagamento_de_antes_do_periodo_e_avisa_o_resto(tmp_path, monkeypatch):
    """O protocolo da nota e o recebimento contam prazo; o envio e a aprovacao so' avisam, como na tela."""
    conn, _ = _com_exemplo_aplicado(tmp_path, monkeypatch)
    arq = _csv(tmp_path,
               "5;execucao;2025-08;10.000,01;10.000,01;05/09/2025;SMO;PROC-5;;10/09/2024;;;exemplo 5",
               "6;execucao;2025-09;10.000,01;10.000,01;05/10/2025;SMO;PROC-6;;10/10/2025;15/01/2025;;exemplo 6",
               "7;execucao;2025-10;10.000,01;10.000,01;18/11/2024;SMO;PROC-7;02/11/2024;;;;exemplo 7",
               "8;execucao;2025-11;10.000,01;10.000,01;05/12/2025;SMO;PROC-8;02/12/2025;10/12/2025;15/01/2026;;exemplo 8")
    linhas = carga_medicoes.ensaiar(conn, arq)["linhas"]
    assert [(li["categoria"], li["detalhe"]) for li in linhas] == [
        ("erro", "data do protocolo da nota (10/09/2024) é anterior ao início do período da medição (01/08/2025): confira a data"),
        ("erro", "data do recebimento (15/01/2025) é anterior ao início do período da medição (01/09/2025): confira a data"),
        ("nova", ""), ("nova", "")]
    assert linhas[2]["avisos"] == [
        "data do envio (02/11/2024) é anterior ao início do período da medição (01/10/2025): confira a data",
        "data da aprovação (18/11/2024) é anterior ao início do período da medição (01/10/2025): confira a data"]
    assert "avisos" not in linhas[3]


def test_carga_conta_do_periodo_da_linha_e_nao_reclama_da_medicao_que_ja_existe(tmp_path, monkeypatch):
    """O periodo quebrado comeca antes do mes. A medicao ja' gravada nao recebe estas datas: a linha nao vira erro."""
    conn, cid = _com_exemplo_aplicado(tmp_path, monkeypatch)
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                 "valor_protocolado_origem) VALUES (?, 6, 'execucao', '2025-09', 'protocolada', 1000001, 'manual')", (cid,))
    conn.execute("UPDATE medicoes SET valor_atestado_centavos=1000001 WHERE numero=6")
    conn.commit()
    arq = tmp_path / "obra-propria.csv"
    arq.write_text("nº;tipo;competência;período;valor pedido;valor aprovado;data do protocolo da nota;fonte\n"
                   "5;execucao;2025-08;26/07/2025 a 25/08/2025;10.000,01;;26/07/2025;exemplo 5\n"
                   "6;execucao;2025-09;;10.000,01;;10/10/2024;exemplo 6\n", "utf-8")
    assert [li["categoria"] for li in carga_medicoes.ensaiar(conn, arq)["linhas"]] == ["nova", "incompleta"]
    # o aprovado novo da que ja' existe entra com a data da linha: a de antes do periodo dela avisa
    conn.execute("UPDATE medicoes SET periodo_inicio='2025-08-26' WHERE numero=6")
    conn.commit()
    for dia, avisos in (("05/10/2024", ["data da aprovação (05/10/2024) é anterior ao início do período da medição (26/08/2025): "
                                        "confira a data"]), ("28/08/2025", [])):
        linha, = carga_medicoes.ensaiar(conn, _csv(tmp_path, f"6;execucao;2025-09;10.000,01;9.000,01;{dia};SMO;;;;;;exemplo 6"))["linhas"]
        assert linha["categoria"] == "valor diferente" and linha.get("avisos", []) == avisos


def _erro_da_correcao(c, uid, mid, **op):
    return _rodar(c, uid, [{"medicao_id": mid, "fonte": "documento de exemplo", **op}])["itens"][0].get("erro") or ""


def test_correcao_recusa_o_protocolo_de_antes_do_periodo(cenario):  # noqa: F811
    c, cid, uid = cenario                                                           # a medicao e' de 06/2025
    mid = _medicao_da_carga(c, cid, 1, estado="nota_emitida")
    _ligar(c, mid, _nota_do_rm(c, 501))                                             # emitida em 01/07/2025
    frase = "a data do protocolo (10/07/2024) é anterior ao início do período da medição (01/06/2025): confira a data"
    for op in ({"operacao": "protocolar"}, {"operacao": "estado", "novo": "protocolada"}):
        assert frase in _erro_da_correcao(c, uid, mid, data="2024-07-10", **op)
    assert _estado_no_banco(c, mid) == "nota_emitida"
    # o protocolo verdadeiro da nota depois refeita, de antes da emissao da que esta' ligada, continua entrando
    assert _erro_da_correcao(c, uid, mid, operacao="protocolar", data="2025-06-28") == ""
    assert _estado_no_banco(c, mid) == "protocolada"


def test_correcao_recusa_o_recebimento_em_lote_com_o_ano_velho(cenario):  # noqa: F811
    c, cid, uid = cenario
    sem_nota, com_nota = _medicao_da_carga(c, cid, 1), _medicao_da_carga(c, cid, 2)
    _ligar(c, com_nota, _nota_do_rm(c, 502))
    recebida = {"operacao": "estado", "novo": "recebida", "motivo": "lote do histórico"}
    assert "é anterior ao início do período da medição (01/06/2025)" in _erro_da_correcao(c, uid, sem_nota, data="2024-09-01", **recebida)
    assert "é anterior à emissão da nota (01/07/2025)" in _erro_da_correcao(c, uid, com_nota, data="2025-06-30", **recebida)
    assert _estado_no_banco(c, sem_nota) == _estado_no_banco(c, com_nota) == "protocolada"
    # refeita a nota, o limite e' o da que esta' ligada, como na tela
    c.execute("UPDATE nf_alocacoes SET desfeita_em='2025-07-20 10:00:00' WHERE medicao_id=?", (com_nota,))
    refeita = _nota_do_rm(c, 503)
    c.execute("UPDATE notas_fiscais SET emissao='2025-07-20' WHERE id=?", (refeita,))
    _ligar(c, com_nota, refeita)
    assert "é anterior à emissão da nota (20/07/2025)" in _erro_da_correcao(c, uid, com_nota, data="2025-07-19", **recebida)
    assert _erro_da_correcao(c, uid, sem_nota, data="2025-09-01", **recebida) == ""


def test_devolver_com_o_ano_velho_avisa_no_relatorio(cenario):  # noqa: F811
    c, cid, uid = cenario
    op = {"operacao": "devolver", "novo": "boletim_recebido", "aprovado": "1.000,01", "motivo": "aprovada e sem nota",
          "fonte": "ofício de exemplo"}
    velho, certo = _medicao_da_carga(c, cid, 1), _medicao_da_carga(c, cid, 2)
    itens = _rodar(c, uid, [{**op, "medicao_id": velho, "data": "2024-07-02", "data_aprovacao": "2024-07-20"},
                            {**op, "medicao_id": certo, "data": "2025-07-02", "data_aprovacao": "2025-07-20"}])["itens"]
    avisos = [[d for d in i["detalhes"] if d.startswith("AVISO: data")] for i in itens]
    assert avisos == [["AVISO: data (02/07/2024) é anterior ao início do período da medição (01/06/2025): confira a data",
                       "AVISO: data_aprovacao (20/07/2024) é anterior ao início do período da medição (01/06/2025): confira a data"], []]


def test_correcao_recusa_protocolo_e_recebimento_no_futuro(tmp_path, monkeypatch):
    from app import correcao_medicoes
    conn, cid = _com_exemplo_aplicado(tmp_path, monkeypatch)
    m = {"id": 1, "estado": "nota_emitida", "contrato_id": cid, "competencia": "2025-06", "periodo_inicio": None}
    for ato, op in ((correcao_medicoes._protocolar, {}), (correcao_medicoes._estado, {"novo": "recebida"}),
                    (correcao_medicoes._estado, {"novo": "protocolada"})):
        for dia, frase in (("2062-01-10", "não pode ser futura"), ("0026-01-10", "ano 26")):
            with pytest.raises(ValueError, match=frase):
                ato(conn, 1, m, {**op, "data": dia}, "documento de exemplo")
    conn.close()


# --- pedidos e cartas da obra --------------------------------------------------------------------------------------------------

def test_pedido_e_carta_da_obra_recusam_o_ano_curto_e_a_data_de_antes_do_contrato(client_admin):
    from app import db
    from tests.conftest import novo_contrato
    from tests.test_obra_pleitos import _linha, _pleito
    cl, cid = client_admin, novo_contrato({"orgao": "Prefeitura de Exemplo", "numero_instrumento": "001/2026",
                                           "objeto": "Obra de teste", "valor_original": "1.000.000,00"})
    c = db.get_conn(); c.execute("UPDATE contratos SET vigencia_inicio='2025-06-02' WHERE id=?", (cid,)); c.commit(); c.close()
    pid = _pleito(cid)
    carta = f"/api/contratos/{cid}/cartas-externas"
    for dia, frase in (("0026-12-23", "ano 26"), ("2025-06-01", "ao início da vigência do contrato (02/06/2025)")):
        r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": dia, "meio": "email",
                                                              "justificativa": "Protocolada antes de existir no sistema"})
        assert r.status_code == 422 and frase in r.json()["detail"], r.text
        r = cl.post(carta, data={"tipo": "aditivo", "data": dia, "meio": "email"})
        assert r.status_code == 422 and frase in r.json()["detail"], r.text
    assert _linha(pid)["situacao"] == "montado"
    # "Outra carta" pode ter saido antes do contrato; o ano impossivel, nao
    outra = {"tipo": "outro", "assunto": "Entrega da garantia", "meio": "email"}
    assert cl.post(carta, data={**outra, "data": "2025-05-20"}).status_code in (200, 201)
    assert cl.post(carta, data={**outra, "data": "0025-05-20"}).status_code == 422

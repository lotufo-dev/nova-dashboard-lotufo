from tests.conftest import novo_contrato


def _contrato():
    return novo_contrato({
        "orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra",
        "valor_original": "1.000.000,00", "vigencia_fim": "2026-12-31"})


def _aditivo(cid):
    from app import aditivos, db
    conn = db.get_conn()
    try:
        return aditivos.criar(conn, None, cid, {"tipo": "misto", "numero": "1º TA", "objeto": "Drenagem",
                                                "delta_valor_centavos": 250_000_00,
                                                "nova_vigencia_fim": "2027-06-30"})
    finally:
        conn.close()


def test_lista_de_aditivos(client_admin):
    cid = _contrato()
    aid = _aditivo(cid)
    assert client_admin.get(f"/api/contratos/{cid}/aditivos").json()[0]["status"] == "em_andamento"
    assert client_admin.get(f"/api/aditivos/{aid}/conferencia").status_code == 404


def test_escrita_de_aditivo_pela_api_saiu(client_admin):
    """Bloco 9: aditivo entra pelo cadastro versionado; rascunho, assinatura, cancelamento e leitura do
    termo em PDF sairam da API."""
    cid = _contrato()
    aid = _aditivo(cid)
    assert client_admin.post(f"/api/contratos/{cid}/aditivos", json={"tipo": "valor"}).status_code == 405
    assert client_admin.put(f"/api/aditivos/{aid}", json={"tipo": "valor"}).status_code == 404
    for acao in ("assinar", "cancelar"):
        assert client_admin.post(f"/api/aditivos/{aid}/{acao}", json={}).status_code == 404
    assert client_admin.post(f"/api/contratos/{cid}/aditivos/ler-pdf").status_code == 404


def test_lista_diz_o_que_foi_corrigido_e_fecha_com_o_valor_vigente(client_admin):
    from app import contratos, db
    cid = _contrato()
    conn = db.get_conn()
    for chave, tipo, delta, exe, vig, corrige in (
            ("ta-1", "misto", 500_000_01, "2028-06-30", "2028-09-30", None),
            ("ta-1-valor", "valor", 50_000_01, None, None, "ta-1"),
            ("ta-1-prazo", "prazo", 0, "2027-06-30", None, "ta-1"),
            ("ta-2", "valor", 10_000_01, None, None, None), ("ta-2-zero", "valor", 0, None, None, "ta-2"),
            ("ta-3", "misto", 7_03, "2027-08-30", None, None), ("ta-3-valor", "valor", 5_01, None, None, "ta-3"),
            ("ta-4", "prazo", 0, "2027-09-30", "2027-12-30", None), ("ta-4-prazo", "prazo", 0, "2027-10-30", None, "ta-4")):
        conn.execute("INSERT INTO aditivos (contrato_id, tipo, delta_valor_centavos, nova_execucao_fim, nova_vigencia_fim, status, "
                     "data_assinatura, natureza, chave_cadastro, corrige_chave) VALUES (?,?,?,?,?,'assinado','2026-03-01',?,?,?)",
                     (cid, tipo, delta, exe, vig, None if tipo == "prazo" else "execucao", chave, corrige))
    conn.commit()
    lista = {a["chave_cadastro"]: a for a in client_admin.get(f"/api/contratos/{cid}/aditivos").json()}
    assert {k: a["corrigido"] for k, a in lista.items() if a["corrigido"]} == {
        "ta-1": "valor_e_prazo", "ta-2": "inteiro", "ta-3": "valor", "ta-4": "prazo"}
    assert lista["ta-1"]["delta_valor_centavos"] == 500_000_01        # o gravado continua a' vista
    soma = sum(a["delta_valor_centavos"] for a in lista.values() if "valor" not in (a["corrigido"] or "")
               and a["corrigido"] != "inteiro")
    v = contratos.vigente(conn, cid)
    conn.close()
    assert soma == v["valor_vigente_centavos"] - v["valor_original_centavos"] == 50_005_02

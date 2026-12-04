from tests.conftest import novo_contrato
def _contrato(client_admin):
    return novo_contrato({
        "orgao": "S", "numero_instrumento": "IC 1", "objeto": "X",
        "valor_original": "1.000,00"})


def _versao(cid, itens, **kw):
    from app import cronograma, db
    conn = db.get_conn()
    try:
        return cronograma.nova_versao(conn, 1, cid, itens, "manual", **kw)
    finally:
        conn.close()


def test_cronograma_api(client_admin):
    cid = _contrato(client_admin)
    assert client_admin.get(f"/api/contratos/{cid}/cronograma").json() is None
    _versao(cid, [("2026-09", 100_00), ("2026-10", 200_00)])
    vig = client_admin.get(f"/api/contratos/{cid}/cronograma").json()
    assert vig["numero"] == 1 and vig["itens"][0]["valor_previsto_centavos"] == 100_00
    assert client_admin.get("/api/contratos/9999/cronograma").status_code == 404


def test_publicar_versao_pela_tela_saiu(client_admin):
    """Decisao 1 do dono na tela Obra (03/12/2026): o cronograma vem so' do cadastro. A rota que publicava uma versao
    a mao pela pagina da obra nao existe mais (405), e nada e' gravado."""
    cid = _contrato(client_admin)
    r = client_admin.post(f"/api/contratos/{cid}/cronograma", json={
        "itens": [{"competencia": "2026-09", "valor": "100,00"}]})
    assert r.status_code == 405
    assert client_admin.get(f"/api/contratos/{cid}/cronograma").json() is None


def test_leitura_exige_login(client):
    assert client.get("/api/contratos/1/cronograma").status_code in (401, 403)


def test_lista_de_versoes(client_admin):
    """Issue #256: a aba Cronograma lista uma linha por versao, com a data do documento quando veio do cadastro."""
    from app import cronograma, db
    cid = _contrato(client_admin)
    assert client_admin.get(f"/api/contratos/{cid}/cronograma/versoes").json() == []
    conn = db.get_conn()
    try:
        cronograma.nova_versao(conn, 1, cid, [("2024-05", 5_00)], "manual", data_documento="2024-04-10")
        conn.execute("INSERT INTO cronograma_versoes_cadastro (versao_id, contrato_id, chave, origem, "
                     "data_documento, instrumento) VALUES (1,?,?,?,?,?)", (cid, "ta-01", "aditivo", "2024-04-10", "ta-01"))
        conn.commit()
    finally:
        conn.close()
    vs = client_admin.get(f"/api/contratos/{cid}/cronograma/versoes").json()
    assert len(vs) == 1
    assert {k: vs[0][k] for k in ("numero", "chave", "origem_documento", "data_documento", "instrumento",
                                  "competencias", "total_centavos", "vigente")} == {
        "numero": 1, "chave": "ta-01", "origem_documento": "aditivo", "data_documento": "2024-04-10",
        "instrumento": "ta-01", "competencias": 1, "total_centavos": 5_00, "vigente": True}
    assert vs[0]["superada_em"] is None
    assert client_admin.get("/api/contratos/9999/cronograma/versoes").status_code == 404


def test_lista_de_versoes_traz_superada_em(client_admin):
    """Issue #395: a versao superada pelo cadastro continua listada, com a data em que foi superada."""
    from app import cronograma, db
    cid = _contrato(client_admin)
    conn = db.get_conn()
    try:
        cronograma.nova_versao(conn, 1, cid, [("2024-05", 5_00)], "manual", data_documento="2024-04-10")
        cronograma.nova_versao(conn, 1, cid, [("2024-05", 7_00)], "manual")
        conn.execute("UPDATE cronograma_versoes SET superada_em='2026-11-05 15:00:00' WHERE numero=2")
        conn.commit()
    finally:
        conn.close()
    vs = client_admin.get(f"/api/contratos/{cid}/cronograma/versoes").json()
    assert [(v["numero"], v["superada_em"], v["vigente"]) for v in vs] == [
        (1, None, True), (2, "2026-11-05 15:00:00", False)]
    assert client_admin.get(f"/api/contratos/{cid}/cronograma").json()["numero"] == 1

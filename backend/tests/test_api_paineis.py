import pytest
from tests.conftest import novo_contrato


@pytest.fixture(autouse=True)
def _sem_certidoes(sem_certidoes_exigidas):
    """Fase 3,5: estes testes nao sao sobre certidoes (ver conftest)."""


def _versao(cid, itens):
    """O cronograma vem so' do cadastro (a rota de publicar pela tela saiu): a versao entra direto no repositorio."""
    from app import cronograma, db
    conn = db.get_conn()
    try:
        cronograma.nova_versao(conn, 1, cid, itens, "manual")
    finally:
        conn.close()


def _cenario(client_admin):
    cid = novo_contrato({
        "orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra X",
        "valor_original": "1.000,00"})
    _versao(cid, [("2026-07", 300_00)])
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "250,00"})
    client_admin.post(f"/api/medicoes/{mid}/protocolo", json={  # A-09: sem nota, so' assumido
        "data": "2026-07-28", "apesar_das_pendencias": True, "justificativa": "cenário de teste sem nota"})
    return cid

def test_curva(client_admin):
    cid = _cenario(client_admin)
    r = client_admin.get(f"/api/contratos/{cid}/curva").json()
    assert r["curva"][0]["previsto_centavos"] == 300_00
    assert r["saldo"]["saldo_centavos"] == 750_00 and r["saldo"]["formula"].startswith("saldo")
    # issue #647: pedido e aprovado em separado; pedida e ainda sem aprovado
    assert r["curva"][0]["pedido_execucao_centavos"] == 250_00
    assert r["curva"][0]["aprovado_execucao_centavos"] is None

def test_alertas_endpoint(client_admin):
    _cenario(client_admin)
    r = client_admin.get("/api/paineis/alertas")
    assert r.status_code == 200 and isinstance(r.json(), list)

def test_csv_medicoes(client_admin):
    cid = _cenario(client_admin)
    r = client_admin.get(f"/api/contratos/{cid}/medicoes.csv")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    corpo = r.content.decode("utf-8-sig")
    # os nomes da tela e do glossario: o pedido nao se chama "protocolado", que e' a nota enviada ao orgao
    assert corpo.splitlines() == ["Nº;Tipo;Competência;Situação;Solicitado (R$);Aprovado (R$);Base do valor",
                                  "1;Execução;07/2026;Protocolada;R$ 250,00;;valor integral"]


def test_csv_medicoes_do_consorcio_diz_que_o_valor_e_o_inteiro(client_admin):
    from app import db
    cid = _cenario(client_admin)
    client_admin.post(f"/api/contratos/{cid}/medicoes", json={"numero": 2, "tipo": "execucao", "competencia": "2026-08"})
    c = db.get_conn()
    c.execute("UPDATE contratos SET percentual_direito_bp=4950 WHERE id=?", (cid,))
    c.execute("UPDATE medicoes SET estado='planilha_gerada' WHERE numero=2")
    c.commit()
    c.close()
    linhas = client_admin.get(f"/api/contratos/{cid}/medicoes.csv").content.decode("utf-8-sig").splitlines()[1:]
    assert sorted(x.split(";", 3)[3] for x in linhas) == [
        "Planilha/carta gerada;;;valor integral (parte da Lotufo: 49,5%)",
        "Protocolada;R$ 250,00;;valor integral (parte da Lotufo: 49,5%)"]

def test_csv_contrato_inexistente_404(client_admin):
    assert client_admin.get("/api/contratos/9999/medicoes.csv").status_code == 404
    assert client_admin.get("/api/contratos/9999/curva").status_code == 404

def test_paineis_exigem_sessao(client):
    for rota in ("/api/paineis/alertas", "/api/contratos/1/curva", "/api/contratos/1/medicoes.csv"):
        assert client.get(rota).status_code == 401, rota


def test_rotas_da_deteccao_sairam(client_admin):
    """Bloco 9: fila de sugestoes, leitura do Graph e paineis antigos fora da API."""
    for rota in ("/api/sugestoes", "/api/graph/status", "/api/paineis/engenharia",
                 "/api/paineis/consolidado", "/api/paineis/consolidado.csv"):
        assert client_admin.get(rota).status_code == 404, rota


def test_curva_traz_a_linha_anterior_e_as_marcas_dos_aditivos(client_admin):
    from app import db
    cid = _cenario(client_admin)
    r0 = client_admin.get(f"/api/contratos/{cid}/curva").json()
    assert r0["anterior"] is None and r0["aditivos"] == []
    # versao manual nao e' repactuacao: continua sem linha anterior
    _versao(cid, [("2026-07", 100_00), ("2026-08", 100_00)])
    assert client_admin.get(f"/api/contratos/{cid}/curva").json()["anterior"] is None
    conn = db.get_conn()
    conn.execute("INSERT INTO aditivos (contrato_id, tipo, status, data_assinatura, ordinal) "
                 "VALUES (?,?,?,?,?)", (cid, "prazo", "assinado", "2026-07-15", 1))
    vid = conn.execute("SELECT id FROM cronograma_versoes WHERE numero=1").fetchone()[0]
    conn.execute("INSERT INTO cronograma_versoes_cadastro (versao_id, contrato_id, chave, origem, data_documento)"
                 " VALUES (?,?,?,?,?)", (vid, cid, "ta1", "aditivo", "2026-07-15"))
    conn.commit()
    conn.close()
    r = client_admin.get(f"/api/contratos/{cid}/curva").json()
    assert r["aditivos"] == [{"competencia": "2026-07", "data": "2026-07-15", "nome": "1º TA"}]
    # a versao 1 e' a unica repactuacao e nao ha nada antes dela
    assert r["anterior"] is None


def test_curva_e_saldo_de_um_retrato_so(client_admin, monkeypatch):
    """#561 (gate Sol): outra conexao envia a planilha/carta entre a curva e o saldo; a resposta inteira le um retrato
    so', entao a medicao fica fora dos dois (e nao dentro do saldo e fora da curva)."""
    from app import db, paineis
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 9/2026", "objeto": "Obra Y",
                         "valor_original": "1.000,00"})
    conn = db.get_conn()
    try:
        mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, "
                           "valor_protocolado_centavos) VALUES (?, 1, 'execucao', '2026-07', 'planilha_gerada', 10001)",
                           (cid,)).lastrowid
        conn.commit()
    finally:
        conn.close()
    original = paineis.saldo

    def envia_no_meio(c, contrato_id):
        outra = db.get_conn()
        try:
            outra.execute("UPDATE medicoes SET estado='planilha_enviada' WHERE id=?", (mid,))
            outra.commit()
        finally:
            outra.close()
        return original(c, contrato_id)
    monkeypatch.setattr(paineis, "saldo", envia_no_meio)
    r = client_admin.get(f"/api/contratos/{cid}/curva").json()
    medido_curva = sum(p["medido_execucao_centavos"] for p in r["curva"])
    assert medido_curva == r["saldo"]["medido_centavos"] == 0

import re

import pytest
from tests.conftest import novo_contrato
from tests.test_envio_reserva import CEDO_PARA_REGISTRAR


@pytest.fixture(autouse=True)
def _sem_certidoes(sem_certidoes_exigidas):
    """Fase 3,5: estes testes nao sao sobre certidoes (ver conftest)."""

# issue #53: recebimento a mao so' para admin, com motivo (saida para quando o RM falhar)
MOTIVO_RM = "baixa do RM não entrou: conferido no extrato"

def _contrato(client_admin):
    return novo_contrato({
        "orgao": "SINFRA", "numero_instrumento": "IC 1/2026",
        "objeto": "Obra", "valor_original": "100.000,00"})

def test_fluxo_completo(client_admin):
    cid = _contrato(client_admin)
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"})
    assert r.status_code == 201
    mid = r.json()["id"]
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "protocolado", "valor": "50.000,00"}).status_code == 200
    _no_estado(mid, "nota_emitida")  # A-09: o protocolo feito fora vem depois da nota
    assert client_admin.post(f"/api/medicoes/{mid}/protocolo",
                             json={"data": "2026-08-05", "numero_oficio": "CT-279-LT-2026"}).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "protocolada" and d["valor_protocolado_centavos"] == 5_000_000
    assert d["valor_protocolado_origem"] == "manual" and len(d["protocolos"]) == 1
    # congelada: mudar protocolado agora e 422
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "60.000,00"})
    assert r.status_code == 422

def test_validacoes(client_admin):
    cid = _contrato(client_admin)
    assert client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "outro", "competencia": "2026-07"}).status_code == 422
    assert client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "07/2026"}).status_code == 422
    assert client_admin.post("/api/contratos/99999/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).status_code == 404
    assert client_admin.get("/api/medicoes/99999").status_code == 404

def test_leitura_exige_login(client):
    assert client.get("/api/medicoes/1").status_code in (401, 403)


# --- guardas adicionais (revisao da Task 1) ---

def test_mutacoes_em_medicao_inexistente_dao_404(client_admin):
    """As funcoes do repositorio estouram TypeError com id inexistente (detalhe()
    devolve None): a rota tem que barrar com 404 ANTES de chama-las."""
    assert client_admin.put("/api/medicoes/99999/valor",
        json={"campo": "protocolado", "valor": "10,00"}).status_code == 404
    assert client_admin.post("/api/medicoes/99999/protocolo",
        json={"data": "2026-08-05"}).status_code == 404
    assert client_admin.post("/api/medicoes/99999/estado",
        json={"estado": "cancelada"}).status_code == 404
    assert client_admin.get("/api/contratos/99999/medicoes").status_code == 404

def test_listar_e_estado(client_admin):
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    _no_estado(mid, "nota_emitida")
    assert client_admin.post(f"/api/medicoes/{mid}/protocolo",
        json={"data": "2026-08-05"}).status_code == 201
    # bloco 3: `nf_emitida` saiu da rota (a NF entra pela nota); recebida vem direto de protocolada
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "nf_emitida"}).status_code == 422
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-30"}).status_code == 200
    # repetir o estado atual e transicao invalida -> 422 (nao 500)
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-30"}).status_code == 422
    itens = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert [i["estado"] for i in itens] == ["recebida"]

def test_valor_brl_invalido_da_422(client_admin):
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "protocolado", "valor": "cinquenta mil"}).status_code == 422
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "congelada", "valor": "1,00"}).status_code == 422

def test_422_nao_deixa_transacao_aberta(client_admin):
    """Depois de um 422 vindo das guardas de rowcount, a escrita seguinte tem que
    funcionar normalmente (o handler faz rollback antes de levantar o HTTPException)."""
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    # o valor entra ANTES do protocolo: e' a ALTERACAO depois do congelamento que da'
    # 422 (congelada ainda sem valor aceita o primeiro preenchimento, fase 6)
    client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "50.000,00"})
    _no_estado(mid, "nota_emitida")
    client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-08-05"})
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "protocolado", "valor": "60.000,00"}).status_code == 422
    # atestado continua editavel (glosa) e a gravacao seguinte persiste
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "atestado", "valor": "48.000,00"}).status_code == 200
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_centavos"] == 4_800_000

# --- gate adversarial 1 ---

def _medicao(client_admin, cid, numero=1):
    return client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": numero, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]

def test_estado_protocolada_nao_e_aceito_pela_rota(client_admin):
    """POST /estado nunca produz `protocolada` -- isso e' exclusividade de POST /protocolo.

    Sem isso a medicao virava "protocolada" sem NENHUMA linha de protocolo e sem
    congelar, e ainda podia seguir ate `recebida` com zero protocolos (spec §5).
    """
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "protocolada"}).status_code == 422
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "prevista" and d["congelada"] == 0 and d["protocolos"] == []
    # e sem protocolo nao ha como avancar
    for alvo in ("nf_emitida", "recebida"):
        assert client_admin.post(f"/api/medicoes/{mid}/estado",
            json={"estado": alvo}).status_code == 422
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "prevista" and d["protocolos"] == []

def test_competencia_com_digitos_unicode_da_422(client_admin):
    """`\\d` do Python casa digito UNICODE; o GLOB do SQLite so casa [0-9].

    "٢٠٢٦-07" passava no pydantic e estourava o CHECK como IntegrityError (500).
    """
    cid = _contrato(client_admin)
    assert client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "٢٠٢٦-07"}).status_code == 422

def test_valor_gigante_da_422(client_admin):
    """Acima de int64 o sqlite3 levanta OverflowError dentro do handler (500)."""
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "protocolado", "valor": "9" * 30 + ",00"}).status_code == 422
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
        json={"campo": "protocolado", "valor": "9" * 300 + ",00"}).status_code == 422
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] is None

def test_textos_longos_dao_422(client_admin):
    """Teto nos textos que vao para a auditoria append-only (nao da para apagar depois)."""
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "cancelada", "motivo": "x" * 1001}).status_code == 422
    assert client_admin.post(f"/api/medicoes/{mid}/protocolo",
        json={"data": "2026-08-05", "numero_oficio": "O" * 101}).status_code == 422
    assert client_admin.post(f"/api/medicoes/{mid}/protocolo",
        json={"data": "2026-08-05", "numero_processo": "P" * 101}).status_code == 422
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "prevista" and d["protocolos"] == []
    # no limite ainda passa
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "cancelada", "motivo": "x" * 1000}).status_code == 200


def test_escrita_exige_permissao(client):
    from app import auth, db
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    r = client.post("/api/auth/login", json={"email": "dir@lotufo.com", "senha": "senha-forte-123"})
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert client.post("/api/contratos/1/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).status_code == 403


def test_valor_em_estado_final_da_422(client_admin):
    """A guarda de estado final chega na rota como 422 (nao 500) e com rollback:
    a escrita seguinte, numa medicao viva, continua funcionando."""
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid, 1)
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "cancelada", "motivo": "obra paralisada"}).status_code == 200
    for campo in ("protocolado", "atestado"):
        assert client_admin.put(f"/api/medicoes/{mid}/valor",
            json={"campo": campo, "valor": "50.000,00"}).status_code == 422
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] is None and d["valor_atestado_centavos"] is None
    outra = _medicao(client_admin, cid, 2)
    assert client_admin.put(f"/api/medicoes/{outra}/valor",
        json={"campo": "protocolado", "valor": "50.000,00"}).status_code == 200


# --- fase 3,5: checklist acoplado ao protocolar ---

def _com_tipo_exigido(client_admin):
    """Contrato + medicao, com UM tipo de certidao aplicavel por padrao e nenhuma
    certidao anexada: o checklist fica pendente."""
    cid = novo_contrato({
        "orgao": "SINFRA", "numero_instrumento": "IC 9/2026", "objeto": "Obra",
        "valor_original": "1.000,00"})
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    from app import certidoes, db          # a rota de criar tipo saiu no bloco 9
    conn = db.get_conn()
    try:
        certidoes.criar_tipo(conn, None, "CND Federal", "federal", "RFB/PGFN", True)
    finally:
        conn.close()
    return cid, mid


def test_protocolo_travado_por_certidao_pendente(client_admin):
    _, mid = _com_tipo_exigido(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-08-01"})
    assert r.status_code == 422
    assert "Protocolo travado" in r.json()["detail"] and "CND Federal" in r.json()["detail"]
    # assumir sem justificar tambem nao passa
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo",
                          json={"data": "2026-08-01", "apesar_das_pendencias": True})
    assert r.status_code == 422 and "justificativa" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "prevista"


def test_protocolo_apesar_das_pendencias_vai_para_a_auditoria(client_admin):
    from app import db
    _, mid = _com_tipo_exigido(client_admin)
    _no_estado(mid, "nota_emitida")
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={
        "data": "2026-08-01", "apesar_das_pendencias": True,
        "justificativa": "órgão aceita a CND em 5 dias"})
    assert r.status_code == 201, r.text
    assert r.json()["ressalva"]["certidoes_pendentes"] == ["CND Federal"]
    assert r.json()["ressalva"]["pendencias"] == ["CND Federal"]
    conn = db.get_conn()
    try:
        depois = conn.execute("SELECT depois FROM audit_log WHERE acao='medicao.protocolo' "
                              "ORDER BY id DESC LIMIT 1").fetchone()[0]
    finally:
        conn.close()
    assert "órgão aceita a CND em 5 dias" in depois and "CND Federal" in depois


def test_protocolo_sem_tipo_exigido_nao_trava(client_admin):
    cid = novo_contrato({
        "orgao": "SINFRA", "numero_instrumento": "IC 8/2026", "objeto": "Obra",
        "valor_original": "1.000,00"})
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
        json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    _no_estado(mid, "nota_emitida")
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-08-01"})
    assert r.status_code == 201 and r.json()["ressalva"] is None


# --- testes de quebra 10/10/2026, A-16: valor do espelho nao se edita a mao ---

def _medicao_do_espelho(client_admin, origem="espelho"):
    """Medicao em `nota_emitida` com o valor vindo do espelho (como a 631 do banco de teste)."""
    from app import db
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    conn = db.get_conn()
    try:
        conn.execute("UPDATE medicoes SET estado='nota_emitida', valor_protocolado_centavos=938483418, "
                     "valor_protocolado_origem=? WHERE id=?", (origem, mid))
        conn.commit()
    finally:
        conn.close()
    return mid


def test_valor_do_espelho_nao_se_edita_a_mao_depois_da_nota(client_admin):
    mid = _medicao_do_espelho(client_admin)
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1,00"})
    assert r.status_code == 422 and "gere o espelho de novo" in r.json()["detail"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] == 938483418 and d["valor_protocolado_origem"] == "espelho"


def test_atestado_da_medicao_do_espelho_continua_editavel(client_admin):
    mid = _medicao_do_espelho(client_admin)
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "atestado", "valor": "9.000.000,00"}).status_code == 200


def test_valor_aceito_continua_editavel_depois_da_nota(client_admin):
    mid = _medicao_do_espelho(client_admin, origem="aceito")
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "protocolado", "valor": "1,00"}).status_code == 200


# --- testes de quebra 10/10/2026, A-09: protocolo manual nao pula a nota sem justificativa ---

def _no_estado(mid, estado):
    from app import db
    conn = db.get_conn()
    try:
        conn.execute("UPDATE medicoes SET estado=? WHERE id=?", (estado, mid))
        conn.commit()
    finally:
        conn.close()


@pytest.mark.parametrize("estado", ["prevista", "planilha_gerada", "espelho_gerado", "espelho_enviado"])
def test_protocolo_manual_antes_da_nota_exige_justificativa(client_admin, estado):
    from app import db
    mid = _medicao(client_admin, _contrato(client_admin))
    _no_estado(mid, estado)
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-10-10", "numero_oficio": "OF-A09"})
    assert r.status_code == 422 and "Nota fiscal ainda não emitida" in r.json()["detail"]
    # assumir com justificativa curta tambem nao passa
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={
        "data": "2026-10-10", "apesar_das_pendencias": True, "justificativa": "ok"})
    assert r.status_code == 422 and "justificativa" in r.json()["detail"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == estado and d["protocolos"] == []
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={
        "data": "2026-10-10", "apesar_das_pendencias": True,
        "justificativa": "órgão pediu o protocolo antes da nota"})
    assert r.status_code == 201, r.text
    # gate Sol S3: a falta da nota vai em `pendencias`; `certidoes_pendentes` so' com certidoes
    assert r.json()["ressalva"]["pendencias"] == [
        "Nota fiscal ainda não emitida: protocolar agora pula o faturamento e a nota"]
    assert r.json()["ressalva"]["certidoes_pendentes"] == []
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"
    conn = db.get_conn()
    try:
        depois = conn.execute("SELECT depois FROM audit_log WHERE acao='medicao.protocolo' "
                              "ORDER BY id DESC LIMIT 1").fetchone()[0]
    finally:
        conn.close()
    assert "Nota fiscal ainda não emitida" in depois and "órgão pediu o protocolo antes da nota" in depois


def test_protocolo_manual_com_nota_emitida_segue_como_antes(client_admin):
    mid = _medicao(client_admin, _contrato(client_admin))
    _no_estado(mid, "nota_emitida")
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-10-10"})
    assert r.status_code == 201 and r.json()["ressalva"] is None


def test_valor_acima_do_teto_brl_da_422(client_admin):
    """A-08: o teto e' o do espelho (R$ 99.999.999.999,99), nao mais so' o int64."""
    mid = _medicao(client_admin, _contrato(client_admin))
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "99999999999999999999,00"})
    assert r.status_code == 422 and "máximo aceito" in r.json()["detail"]
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "100.000.000.000,00"})
    assert r.status_code == 422
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "atestado", "valor": "99.999.999.999,99"}).status_code == 200
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_centavos"] == 9_999_999_999_999


def test_atestado_com_digito_arabe_indico_da_422(client_admin):
    """A-14 (testes de quebra 10/10/2026): "١٢٣,٤٥" era gravado como 12345."""
    mid = _medicao(client_admin, _contrato(client_admin))
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "atestado", "valor": "١٢٣,٤٥"}).status_code == 422
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_centavos"] is None
    assert client_admin.put(f"/api/medicoes/{mid}/valor",
                            json={"campo": "atestado", "valor": "123,45"}).status_code == 200


def test_certidao_pendente_exige_justificativa_de_10_caracteres(client_admin):
    """Gate Sol S6 (10/10/2026): qualquer pendencia assumida exige MIN_JUSTIFICATIVA, certidao ou nota."""
    _, mid = _com_tipo_exigido(client_admin)
    _no_estado(mid, "nota_emitida")
    for curta in ("x", "  curta   "):
        r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={
            "data": "2026-08-01", "apesar_das_pendencias": True, "justificativa": curta})
        assert r.status_code == 422
        assert r.json()["detail"] == "Protocolar com pendência exige justificativa (ao menos 10 caracteres)"
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "nota_emitida"


def test_linha_do_tempo_traz_a_edicao_de_valor(client_admin):
    """B-02 (10/10/2026): editar o valor nao aparecia na linha do tempo da medicao."""
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    for valor in ("1.000,00", "1.234,56", "1.234,56"):       # o terceiro nao muda nada: nao vira evento
        client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": valor})
    client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "1.200,00", "data": "2026-08-10"})
    eventos = client_admin.get(f"/api/medicoes/{mid}").json()["edicoes_valor"]
    assert [e["texto"] for e in eventos] == [
        "Valor protocolado definido em R$ 1.000,00 por Admin",
        "Valor protocolado alterado de R$ 1.000,00 para R$ 1.234,56 por Admin",
        "Atestado definido em R$ 1.200,00 por Admin",
    ]
    assert all(e["data"] for e in eventos)
    # a pagina da medicao le a lista da obra
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json()[0]["edicoes_valor"] == eventos


def test_auditoria_torta_nao_derruba_a_medicao(client_admin):
    """Gate Sol S1 (10/10/2026): linha antiga de auditoria com JSON invalido ou nao-dicionario dava 500."""
    from app import db
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1.000,00"})
    conn = db.get_conn()
    for antes, depois in (("[]", '{"valor_protocolado_centavos": 5}'), ("", "{torto"), (None, "[1, 2]")):
        conn.execute("INSERT INTO audit_log (usuario_id, acao, entidade, entidade_id, antes, depois, hash_prev, hash) "
                     "VALUES (1, 'medicao.valor_protocolado', 'medicao', ?, ?, ?, 'x', 'y')", (str(mid), antes, depois))
    conn.commit(); conn.close()
    r = client_admin.get(f"/api/medicoes/{mid}")
    assert r.status_code == 200
    assert [e["texto"] for e in r.json()["edicoes_valor"]] == ["Valor protocolado definido em R$ 1.000,00 por Admin"]
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").status_code == 200


# --- issue #12: medicao manual nao nasce fora do espelho numa obra com regra ativa ---

def _com_regra_de_espelho(cid, situacao):
    """Regra com saidas de execucao e reajuste (como a da 5 Bairros): nenhuma de projeto."""
    import json
    from app import db
    regra = {"saidas": [{"chave": "medicao", "natureza": "medicao"}, {"chave": "reajuste", "natureza": "reajuste"}]}
    conn = db.get_conn()
    try:
        conn.execute("INSERT INTO espelho_regras (contrato_id, situacao, regra, modelos, sha256) "
                     "VALUES (?,?,?,'{}','x')", (cid, situacao, json.dumps(regra)))
        conn.commit()
    finally:
        conn.close()


@pytest.mark.parametrize("tipo", ["execucao", "reajuste", "projeto"])
def test_medicao_manual_recusada_em_obra_com_regra_ativa(client_admin, tipo):
    """Qualquer tipo, inclusive o que a regra nao gera (aqui, projeto): a issue nao abre excecao."""
    cid = _contrato(client_admin)
    _com_regra_de_espelho(cid, "ativa")
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 1, "tipo": tipo, "competencia": "2026-07"})
    assert r.status_code == 422 and "Gerar espelho" in r.json()["detail"]
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json() == []


@pytest.mark.parametrize("situacao", [None, "prova"])
def test_medicao_manual_segue_em_obra_sem_regra_ativa(client_admin, situacao):
    cid = _contrato(client_admin)
    if situacao:
        _com_regra_de_espelho(cid, situacao)
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"})
    assert r.status_code == 201


# --- issue #53: recebimento manual so' para admin, com motivo obrigatorio e auditado ---

def _protocolada(client_admin):
    mid = _medicao(client_admin, _contrato(client_admin))
    _no_estado(mid, "protocolada")
    return mid


def _entrar(cl, email):
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": email, "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_recebimento_manual_e_so_do_admin(client_admin):
    from app import auth, db
    mid = _protocolada(client_admin)
    outra = _protocolada(client_admin)
    conn = db.get_conn()
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "eng@lotufo.com")
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-30"})
    assert r.status_code == 403 and "administrador" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"
    # os outros atos da rota seguem com a engenharia
    assert client_admin.post(f"/api/medicoes/{outra}/estado", json={"estado": "cancelada"}).status_code == 200


@pytest.mark.parametrize("motivo", [None, "", "   ", "curto", "  nove car "])
def test_recebimento_manual_exige_motivo(client_admin, motivo):
    mid = _protocolada(client_admin)
    corpo = {"estado": "recebida"} if motivo is None else {"estado": "recebida", "motivo": motivo}
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json=corpo)
    assert r.status_code == 422 and "motivo" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"


def test_recebimento_manual_exige_a_data(client_admin):
    """Decisao de 17/11/2026 (docs/adr/0006): sem a data a medicao ficava recebida com `recebida_em` nulo, fora do
    recebido do mes. A rota recusa em portugues e nao muda o estado; data depois de hoje tambem nao entra."""
    import datetime
    mid = _protocolada(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "motivo": MOTIVO_RM})
    assert r.status_code == 422 and "Informe a data do recebimento" in r.json()["detail"]
    amanha = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "motivo": MOTIVO_RM, "data": amanha})
    assert r.status_code == 422 and "depois de hoje" in r.json()["detail"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["recebida_em"]) == ("protocolada", None)
    # cancelar e desistir continuam sem data
    assert client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"}).status_code == 200


def test_recebimento_manual_audita_o_motivo(client_admin):
    import json
    from app import db
    mid = _protocolada(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/estado",
                          json={"estado": "recebida", "motivo": f"  {MOTIVO_RM}  ", "data": "2026-09-30"})
    assert r.status_code == 200
    conn = db.get_conn()
    try:
        ultimo = conn.execute("SELECT usuario_id, depois FROM audit_log WHERE acao='medicao.estado' "
                              "AND entidade_id=? ORDER BY id DESC LIMIT 1", (str(mid),)).fetchone()
    finally:
        conn.close()
    assert ultimo["usuario_id"] is not None
    # #203: a rota grava tambem a origem "manual", que o servidor controla (o motivo nao decide)
    assert json.loads(ultimo["depois"]) == {"estado": "recebida", "motivo": MOTIVO_RM, "recebida_em": "2026-09-30",
                                            "origem": "manual"}


def test_recebimento_pela_rota_e_manual_mesmo_com_motivo_que_imita_o_corte(client_admin):
    """Issue #203 (gate Sol S2): a rota grava a origem "manual" na auditoria; o motivo digitado nao decide."""
    from app import conciliacao, db
    mid = _protocolada(client_admin)
    assert client_admin.post(f"/api/medicoes/{mid}/estado",
        json={"estado": "recebida", "motivo": "corte de 22/09/2026: baixa conferida no extrato", "data": "2026-09-30"}).status_code == 200
    conn = db.get_conn()
    try:
        assert mid in conciliacao.recebidas_a_mao(conn)
    finally:
        conn.close()


# --- issue #281: planilha/carta de medicao ---------------------------------------------------------------

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _arquivos_planilha(texto="Oficio CT assinado"):
    from tests.conftest import _pdf_com_texto
    return {"oficio": ("oficio.pdf", _pdf_com_texto(texto), "application/pdf"),
            "planilha": ("planilha.xlsx", b"PK\x03\x04" + texto.encode() + b"\x00" * 64, XLSX)}


def _nova_planilha(cl, cid, numero=1, competencia="2026-07", inicio="2026-07-01", fim="2026-07-31",
                   valor="12.345,67", **extra):
    return cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha(f"oficio {numero} {inicio}"),
                   data={"numero": numero, "competencia": competencia, "periodo_inicio": inicio,
                         "periodo_fim": fim, "valor": valor, **extra})


def test_planilha_cria_versao_1_e_poe_em_planilha_gerada(client_admin):
    cid = _contrato(client_admin)
    r = _nova_planilha(client_admin, cid, numero_orgao=7)
    assert r.status_code == 201, r.text
    corpo = r.json()
    assert corpo["versao"] == 1 and corpo["estado"] == "planilha_gerada" and corpo["avisos"] == []
    assert corpo["acumulado_anterior_centavos"] == 0 and corpo["saldo_apos_pedido_centavos"] == 100_000_00 - 12_345_67
    d = client_admin.get(f"/api/medicoes/{corpo['medicao_id']}").json()
    assert d["estado"] == "planilha_gerada" and d["valor_protocolado_centavos"] == 12_345_67
    assert (d["periodo_inicio"], d["periodo_fim"], d["numero_orgao"]) == ("2026-07-01", "2026-07-31", 7)
    assert [(p["versao"], p["valor_pedido_centavos"]) for p in d["planilhas"]] == [(1, 12_345_67)]


def test_planilha_exige_os_dois_anexos_e_pdf_de_verdade(client_admin):
    cid = _contrato(client_admin)
    dados = {"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
             "valor": "1,00"}
    so_oficio = {"oficio": _arquivos_planilha()["oficio"]}
    assert client_admin.post(f"/api/contratos/{cid}/planilhas", files=so_oficio, data=dados).status_code == 422
    falso = {**_arquivos_planilha(), "oficio": ("oficio.pdf", b"nao sou pdf", "application/pdf")}
    assert client_admin.post(f"/api/contratos/{cid}/planilhas", files=falso, data=dados).status_code == 415
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json() == []


def test_planilha_periodo_invertido_da_422(client_admin):
    cid = _contrato(client_admin)
    assert _nova_planilha(client_admin, cid, inicio="2026-07-31", fim="2026-07-01").status_code == 422


def test_planilha_recusada_nao_deixa_arquivo_na_pasta(client_admin):
    from app import db
    cid = _contrato(client_admin)
    assert _nova_planilha(client_admin, cid).status_code == 201
    pasta = db.db_path().parent / "planilhas"
    antes = sorted(p.name for p in pasta.iterdir())
    r = _nova_planilha(client_admin, cid, inicio="2026-07-02")     # mesmo nº: recusa, com anexos novos
    assert r.status_code == 422 and "registre uma revisão" in r.json()["detail"]
    r = client_admin.post(f"/api/medicoes/{_mid_unica(client_admin, cid)}/planilhas",
                          files=_arquivos_planilha("sem motivo"),
                          data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "1,00"})
    assert r.status_code == 422
    assert sorted(p.name for p in pasta.iterdir()) == antes


def _mid_unica(cl, cid):
    return cl.get(f"/api/contratos/{cid}/medicoes").json()[0]["id"]


def _pasta_planilhas():
    from app import db
    pasta = db.db_path().parent / "planilhas"
    return sorted(p.name for p in pasta.iterdir()) if pasta.exists() else []


def test_planilha_invalida_nao_deixa_o_oficio_gravado(client_admin):
    """Gate Sol rodada 1: os dois anexos sao validados antes de gravar qualquer um."""
    cid = _contrato(client_admin)
    arquivos_ = {**_arquivos_planilha(), "planilha": ("planilha.xlsx", b"nao sou zip", XLSX)}
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
        "valor": "1,00"})
    assert r.status_code == 415
    assert _pasta_planilhas() == []


def test_planilha_em_pdf_vai_a_25_mb_e_o_oficio_fica_em_10(client_admin):
    """Gate Sol S5: a planilha/carta em PDF (Prefeitura e SES) tem o teto da planilha (25 MB), nao o do oficio."""
    from tests.conftest import _pdf_com_texto
    cid = _contrato(client_admin)
    grande = _pdf_com_texto("boletim da Lotufo") + b"\n%" + b"0" * (11 * 1024 * 1024) + b"\n"
    dados = {"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
             "valor": "1,00"}
    oficio_grande = {**_arquivos_planilha(), "oficio": ("oficio.pdf", grande, "application/pdf")}
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=oficio_grande, data=dados)
    assert r.status_code == 413 and r.json()["detail"] == "oficio.pdf: Arquivo acima do limite de 10 MB"
    planilha_grande = {**_arquivos_planilha(), "planilha": ("boletim.pdf", grande, "application/pdf")}
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=planilha_grande, data=dados)
    assert r.status_code == 201, r.text


def test_baixa_o_oficio_e_a_planilha_de_cada_versao(client_admin):
    """Gate Sol S3: os anexos de cada versao se baixam pela medicao dona da versao; o caminho gravado nao sai."""
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    versao = client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"][0]
    assert "arquivo" not in versao and "arquivo_planilha" not in versao
    r = client_admin.get(f"/api/medicoes/{mid}/planilhas/{versao['id']}/oficio")
    assert r.status_code == 200 and r.content.startswith(b"%PDF-")
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["x-content-type-options"] == "nosniff"
    r = client_admin.get(f"/api/medicoes/{mid}/planilhas/{versao['id']}/planilha")
    assert r.status_code == 200 and r.content.startswith(b"PK\x03\x04") and r.headers["content-type"] == XLSX
    outra = _nova_planilha(client_admin, cid, 2, "2026-08", "2026-08-01", "2026-08-31").json()["medicao_id"]
    assert client_admin.get(f"/api/medicoes/{outra}/planilhas/{versao['id']}/oficio").status_code == 404
    assert client_admin.get(f"/api/medicoes/{mid}/planilhas/{versao['id']}/outro").status_code == 422
    from app import auth, db
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")      # diretoria le
    assert client_admin.get(f"/api/medicoes/{mid}/planilhas/{versao['id']}/oficio").status_code == 200


def test_registro_que_falha_com_o_mesmo_pdf_nao_apaga_o_arquivo_da_versao(client_admin, monkeypatch):
    """Gate Sol rodada 2: a requisicao que falha (corrida, clique duplo) nao apaga nada; o arquivo de que a versao
    ja' registrada depende continua na pasta."""
    from app import db, medicao_planilhas
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    antes = _pasta_planilhas()

    def recusa(*_a, **_k):
        raise ValueError("Estado da medição mudou concorrentemente; tente novamente")
    monkeypatch.setattr(medicao_planilhas, "registrar", recusa)
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio 1 2026-07-01"),
                          data={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                                "periodo_fim": "2026-08-31", "valor": "1,00"})
    assert r.status_code == 422
    assert _pasta_planilhas() == antes and len(antes) == 2
    v = client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"][0]
    pasta = db.db_path().parent / "planilhas"
    assert (pasta / f"{v['sha256']}.pdf").exists() and (pasta / f"{v['sha256_planilha']}.xlsx").exists()
    # conteudo NOVO (revisor, rodada 2): a limpeza antiga apagaria estes dois; agora ficam (o outro clique pode
    # ja' depender deles)
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio novo da 2a"),
                          data={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                                "periodo_fim": "2026-08-31", "valor": "1,00"})
    assert r.status_code == 422
    assert len(_pasta_planilhas()) == 4 and set(antes) < set(_pasta_planilhas())


def test_revisao_sem_motivo_recusada_com_motivo_vira_versao_2(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    rev = {"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "11.000,01"}
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev"), data=rev)
    assert r.status_code == 422 and "motivo" in r.json()["detail"]
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={**rev, "motivo": "Rev01: supervisora pediu ajuste no item 3"})
    assert r.status_code == 201, r.text
    assert r.json()["versao"] == 2
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert [(p["versao"], p["valor_pedido_centavos"], p["motivo"]) for p in d["planilhas"]] == [
        (1, 12_345_67, None), (2, 11_000_01, "Rev01: supervisora pediu ajuste no item 3")]
    assert d["valor_protocolado_centavos"] == 11_000_01


def test_revisao_de_pagina_antiga_avisa_da_versao_mais_nova_e_so_grava_confirmada(client_admin):
    """A pessoa revisa com a pagina aberta de antes: o servidor diz de quem e' a versao que entrou no meio e nao a cobre
    calado; confirmada (a versao vista passa a ser a nova), entra no lugar dela."""
    import threading
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]

    def revisar(texto, valor, vista):
        return client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha(texto), data={
            "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": valor, "motivo": f"revisao {texto}",
            **({} if vista is None else {"versao_vista": vista})})
    assert revisar("da administracao", "30.000,01", 1).json()["versao"] == 2
    r = revisar("da engenharia", "50.000,01", 1)
    assert r.status_code == 409, r.text
    d = r.json()["detail"]
    assert (d["codigo"], d["versao"]) == ("REVISAO_MAIS_NOVA", 2)
    assert re.match(r"A versão 2 foi registrada por .+ em \d\d/\d\d/\d{4}, às \d\d:\d\d, com R\$ 30\.000,01, depois", d["mensagem"])
    assert len(client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"]) == 2
    assert revisar("da engenharia", "50.000,01", 2).json()["versao"] == 3
    # duas pessoas ao mesmo tempo, com a mesma versao na tela: uma grava, a outra fica sabendo
    largada, respostas = threading.Barrier(2), []

    def junto(texto, valor):
        largada.wait(timeout=30)
        respostas.append(revisar(texto, valor, 3).status_code)
    ts = [threading.Thread(target=junto, args=a) for a in (("uma", "61.000,00"), ("outra", "62.000,00"))]
    [t.start() for t in ts]
    [t.join(timeout=60) for t in ts]
    assert sorted(respostas) == [201, 409]


def test_periodo_sobreposto_ou_pulando_devolve_aviso_e_grava(client_admin):
    cid = _contrato(client_admin)
    assert _nova_planilha(client_admin, cid, 1, "2026-07", "2026-06-26", "2026-07-25").json()["avisos"] == []
    r = _nova_planilha(client_admin, cid, 2, "2026-08", "2026-07-20", "2026-08-25")
    assert r.status_code == 201 and len(r.json()["avisos"]) == 1 and "sobrepõe" in r.json()["avisos"][0]
    r = _nova_planilha(client_admin, cid, 3, "2026-10", "2026-09-26", "2026-10-25")
    assert r.status_code == 201 and len(r.json()["avisos"]) == 1 and "pula" in r.json()["avisos"][0]
    assert [m["estado"] for m in client_admin.get(f"/api/contratos/{cid}/medicoes").json()] == ["planilha_gerada"] * 3


# issue #289: a tela avisa o periodo sobreposto enquanto a pessoa digita, antes de gravar (mesma regra do registro)
def test_avisos_do_periodo_na_hora_sem_gravar(client_admin):
    cid = _contrato(client_admin)
    assert _nova_planilha(client_admin, cid, 1, "2026-07", "2026-06-26", "2026-07-25").status_code == 201
    url = f"/api/contratos/{cid}/planilhas/avisos"
    r = client_admin.get(url, params={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-07-20"})
    assert r.status_code == 200 and len(r.json()["avisos"]) == 1 and "sobrepõe" in r.json()["avisos"][0]
    r = client_admin.get(url, params={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-07-26"})
    assert r.json()["avisos"] == []
    r = client_admin.get(url, params={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-08-03"})
    assert len(r.json()["avisos"]) == 1 and "pula" in r.json()["avisos"][0]
    # o acumulado e o saldo sao os do nº consultado, nao os do nº sugerido
    assert r.json()["acumulado_anterior_centavos"] == 12_345_67
    r1 = client_admin.get(url, params={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-06-26"})
    assert r1.json()["acumulado_anterior_centavos"] == 0
    assert r1.json()["saldo_centavos"] - r.json()["saldo_centavos"] == 12_345_67
    # so' le: nada foi gravado
    assert len(client_admin.get(f"/api/contratos/{cid}/medicoes").json()) == 1
    assert client_admin.get(url, params={"numero": 2, "competencia": "2026-8",
                                         "periodo_inicio": "2026-07-26"}).status_code == 422
    assert client_admin.get("/api/contratos/999999/planilhas/avisos", params={
        "numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-07-26"}).status_code == 404


def test_avisos_da_execucao_descontam_o_projeto_anterior(client_admin):
    """#995: na obra com projeto, o acumulado e o saldo da execucao consultada somam o projeto de competencia menor;
    o da mesma competencia e o reajuste ficam fora. O projeto continua sem saldo. Valores ficticios."""
    from app import db
    cid = _contrato(client_admin)
    conn = db.get_conn()
    for numero, tipo, competencia, valor in ((1, "execucao", "2026-07", 10_000_01), (1, "projeto", "2026-06", 2_000_03),
                                             (2, "projeto", "2026-08", 3_000_05), (1, "reajuste", "2026-07", 4_44)):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                     "VALUES (?,?,?,?,'protocolada',?)", (cid, numero, tipo, competencia, valor))
    conn.commit()
    conn.close()
    url = f"/api/contratos/{cid}/planilhas/avisos"
    r = client_admin.get(url, params={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                                      "tipo": "execucao"})
    assert r.status_code == 200
    assert r.json()["acumulado_anterior_centavos"] == 10_000_01 + 2_000_03
    assert r.json()["saldo_centavos"] == 100_000_00 - 10_000_01 - 2_000_03
    p = client_admin.get(url, params={"numero": 3, "competencia": "2026-09", "periodo_inicio": "2026-09-01",
                                      "tipo": "projeto"}).json()
    assert p["acumulado_anterior_centavos"] == 2_000_03 + 3_000_05 and p["saldo_centavos"] is None


def test_planilha_diretoria_recebe_403(client_admin):
    from app import auth, db
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert _nova_planilha(client_admin, cid, 2, "2026-08", "2026-08-01", "2026-08-31").status_code == 403
    assert client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha(),
                             data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "1,00",
                                   "motivo": "Rev01"}).status_code == 403
    # diretoria so' le: a sugestao (com acumulado e saldo) e a medicao com as versoes
    assert client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao").json()["numero"] == 2
    assert len(client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"]) == 1


def test_sugestao_sem_tipo_segue_a_ultima_medicao_e_recusa_reajuste(client_admin):
    """Issue #567: sem `tipo`, a sugestao vem no tipo da ultima medicao (a obra so' de projeto sugere a de projeto).
    Reajuste nao e' tipo da planilha/carta (#276: nasce pelo formulario da execucao): 422 em portugues."""
    cid = _contrato(client_admin)
    assert _nova_planilha(client_admin, cid, tipo="projeto").status_code == 201
    s = client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao").json()
    assert (s["tipo"], s["numero"], s["competencia"]) == ("projeto", 2, "2026-08")
    assert s["acumulado_anterior_centavos"] == 12_345_67
    assert client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao?tipo=execucao").json()["numero"] == 1
    assert client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao?tipo=reajuste").status_code == 422
    assert client_admin.get(f"/api/contratos/{cid}/planilhas/avisos?tipo=reajuste&numero=1&competencia=2026-07"
                            "&periodo_inicio=2026-07-01").status_code == 422
    r = _nova_planilha(client_admin, cid, tipo="reajuste")
    assert r.status_code == 422
    assert [(e["loc"][-1], e["msg"]) for e in r.json()["detail"]] == [("tipo", "valor fora das opções")]
    assert len(client_admin.get(f"/api/contratos/{cid}/medicoes").json()) == 1   # so' a de projeto


# issue #287: assinatura no DocuSign (evento informativo)
def _com_boletim(cl):
    """Medicao do fluxo antigo com boletim de 10/08/2026 (#290: a assinatura e' a do boletim)."""
    mid = _medicao(cl, _contrato(cl))
    assert _registrar_boletim(cl, mid).status_code == 201
    return mid


def _assinaturas(cl, mid):
    return [e for e in cl.get(f"/api/medicoes/{mid}").json()["edicoes_valor"] if "assinado" in e["texto"]]


def test_registrar_assinatura_aparece_na_linha_do_tempo(client_admin):
    mid = _com_boletim(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-10-01", "envelope": "Boletim 1 - Obra Alfa"})
    assert r.status_code == 201
    eventos = _assinaturas(client_admin, mid)
    assert [e["texto"] for e in eventos] == [
        "Boletim assinado no DocuSign em 01/10/2026 (envelope Boletim 1 - Obra Alfa) por Admin"]


def test_assinatura_com_data_futura_da_422(client_admin):
    import datetime
    mid = _com_boletim(client_admin)
    futura = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()
    r = client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": futura, "envelope": "x"})
    assert r.status_code == 422
    assert _assinaturas(client_admin, mid) == []


def test_assinatura_em_medicao_inexistente_da_404(client_admin):
    assert client_admin.post("/api/medicoes/999999/assinatura", json={"data": "2026-10-01"}).status_code == 404


def test_assinatura_nao_gera_nem_exige_aviso(client_admin):
    from app import avisos, db
    mid = _com_boletim(client_admin)
    conn = db.get_conn()
    antes = avisos.listar(conn, publico="todos")
    client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-10-01"})
    assert avisos.listar(conn, publico="todos") == antes      # nem com assinatura, nem sem: nada de aviso
    assert not any("assin" in a["mensagem"].lower() for a in antes)


def test_assinatura_identica_repetida_da_422_e_nao_duplica(client_admin):
    mid = _com_boletim(client_admin)
    corpo = {"data": "2026-10-01", "envelope": "Boletim 1"}
    assert client_admin.post(f"/api/medicoes/{mid}/assinatura", json=corpo).status_code == 201
    assert client_admin.post(f"/api/medicoes/{mid}/assinatura", json=corpo).status_code == 422
    assert client_admin.post(f"/api/medicoes/{mid}/assinatura", json={**corpo, "data": "2026-10-02"}).status_code == 201
    assert len(_assinaturas(client_admin, mid)) == 2


def test_assinatura_na_linha_do_tempo_usa_a_data_da_assinatura_e_nao_a_do_registro(client_admin):
    mid = _com_boletim(client_admin)
    client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-09-15", "envelope": "Boletim 1"})
    client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1.000,00"})   # registrado antes (hoje)
    eventos = [e for e in client_admin.get(f"/api/medicoes/{mid}").json()["edicoes_valor"]
               if not e["texto"].startswith("Boletim nº")]
    assert [e["data"] for e in eventos][0] == "2026-09-15"
    assert "Boletim assinado no DocuSign" in eventos[0]["texto"]    # vem antes do valor, que e' de hoje


def test_medicao_da_carga_do_historico_aparece_com_pedido_e_aprovado(client_admin, tmp_path):
    # issue #259: o que a carga grava e' o que a aba Medicoes le
    from app import carga_medicoes, db
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 9/2025",
                         "objeto": "Obra", "valor_original": "100.000,00"})
    arq = tmp_path / "obra-carga.csv"
    arq.write_text("nº;tipo;competência;valor pedido;valor aprovado;data da aprovação;meio\n"
                   "1;execucao;2025-04;1.000,01;999,99;20/05/2025;SMO\n", "utf-8")
    conn = db.get_conn()
    try:
        conn.execute("UPDATE contratos SET nome_curto='Obra Carga' WHERE id=?", (cid,))   # o cadastro YAML da' o nome
        conn.commit()
        uid = conn.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
        assert carga_medicoes.gravar(conn, uid, arq)["criadas"] == 1
    finally:
        conn.close()
    lista = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    m = next(x for x in lista if x["numero"] == 1)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == ("boletim_recebido", 100001, 99999)
    d = client_admin.get(f"/api/medicoes/{m['id']}").json()
    assert d["atestado_em"] == "2025-05-20"


# --- issue #284: boletim do orgao (evento de atesto com o PDF) ----------------------------------------------

def _boletim(texto="Boletim SMO 14"):
    from tests.conftest import _pdf_com_texto
    return {"arquivo": ("boletim.pdf", _pdf_com_texto(texto), "application/pdf")}


def _registrar_boletim(cl, mid, valor="12.000,01", data="2026-08-10", numero="SMO 14/2026", texto="Boletim SMO 14",
                       **extra):
    return cl.post(f"/api/medicoes/{mid}/boletim", files=_boletim(texto),
                   data={"valor": valor, "data": data, "numero_orgao": numero, **extra})


def _planilha_enviada(cl):
    """Medicao com o pedido de R$ 12.345,67 (planilha/carta) e a planilha ja' enviada ao orgao."""
    mid = _nova_planilha(cl, _contrato(cl)).json()["medicao_id"]
    _no_estado(mid, "planilha_enviada")
    return mid


def _atestos(mid):
    from app import db
    conn = db.get_conn()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM medicao_atestos WHERE medicao_id=? ORDER BY id", (mid,))]
    finally:
        conn.close()


# --- issue #283: planilha/carta enviada por fora e numero do SIGA ------------------------------------------

EML_PLANILHA = (b"From: Engenharia <engenharia@exemplo.com.br>\r\nTo: protocolo@orgao-a.exemplo.com.br\r\n"
                b"Date: Mon, 03 Aug 2026 10:00:00 -0400\r\nSubject: CT-001-LT-2026 - 1a Medicao\r\n\r\nSegue.")


def _enviar_por_fora(cl, mid, enviado_em="2026-08-03", meio="E-mail ao protocolo", eml=None, **extra):
    files = {"eml": ("envio.eml", eml, "message/rfc822")} if eml is not None else None
    return cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", files=files,
                   data={"enviado_em": enviado_em, "meio": meio, **extra})


def _numero_siga(cl, mid, numero):
    return cl.post(f"/api/medicoes/{mid}/planilhas/numero-siga", json={"numero": numero})


def _evidencias():
    from app import db
    pasta = db.db_path().parent / "evidencias"
    return sorted(p.name for p in pasta.iterdir()) if pasta.exists() else []


def _eventos(cl, mid):
    """A linha do tempo sem os eventos de geracao da planilha/carta (#568), que os testes de envio nao miram."""
    return [e["texto"] for e in cl.get(f"/api/medicoes/{mid}").json()["edicoes_valor"]
            if "planilha/carta gerada" not in e["texto"].lower() and "planilha/carta registrada" not in e["texto"].lower()]


def _auditoria(acao):
    from app import db
    conn = db.get_conn()
    try:
        return [(r["antes"], r["depois"]) for r in conn.execute(
            "SELECT antes, depois FROM audit_log WHERE acao=? ORDER BY id", (acao,))]
    finally:
        conn.close()


def test_registrar_boletim_grava_o_evento_e_mostra_pedido_aprovado_e_diferenca(client_admin):
    mid = _planilha_enviada(client_admin)
    r = _registrar_boletim(client_admin, mid, meio="smo")
    assert r.status_code == 201, r.text
    corpo = r.json()
    # pedido 12.345,67, aprovado 12.000,01 (centavo impar): diferenca de -345,66
    assert (corpo["estado"], corpo["pedido_centavos"], corpo["aprovado_centavos"], corpo["diferenca_centavos"]) == (
        "boletim_recebido", 12_345_67, 12_000_01, -345_66)
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"], d["valor_atestado_centavos"], d["atestado_em"]) == (
        "boletim_recebido", 12_345_67, 12_000_01, "2026-08-10")
    assert d["diferenca_centavos"] == -345_66
    [b] = d["boletins"]
    assert (b["id"], b["valor_centavos"], b["atestado_em"], b["meio"], b["numero_orgao"], b["usuario"]) == (
        corpo["id"], 12_000_01, "2026-08-10", "smo", "SMO 14/2026", "Admin")
    [ev] = _atestos(mid)
    assert ev["arquivo"].startswith("boletins/") and ev["sha256"] == b["sha256"] and len(ev["sha256"]) == 64
    a = client_admin.get(f"/api/medicoes/{mid}/boletins/{b['id']}")
    assert a.status_code == 200 and a.content.startswith(b"%PDF-")
    assert client_admin.get(f"/api/medicoes/{mid}/boletins/999999").status_code == 404


def test_segundo_boletim_glosa_e_evento_novo_e_o_vigente_e_o_ultimo(client_admin):
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    r = _registrar_boletim(client_admin, mid, valor="11.999,99", data="2026-08-20", texto="Boletim com glosa")
    assert r.status_code == 201, r.text
    assert (r.json()["aprovado_centavos"], r.json()["diferenca_centavos"]) == (11_999_99, -345_68)
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_atestado_centavos"], d["atestado_em"]) == ("boletim_recebido", 11_999_99, "2026-08-20")
    assert d["valor_protocolado_centavos"] == 12_345_67               # o pedido nao muda com o boletim
    assert [b["valor_centavos"] for b in d["boletins"]] == [12_000_01, 11_999_99]
    assert [e["valor_centavos"] for e in _atestos(mid)] == [12_000_01, 11_999_99]


def test_boletim_identico_repetido_da_422_e_nao_duplica(client_admin):
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    r = _registrar_boletim(client_admin, mid)
    assert r.status_code == 422 and "já está registrado" in r.json()["detail"]
    assert len(_atestos(mid)) == 1


def test_repeticao_atrasada_do_primeiro_boletim_nao_volta_o_valor(client_admin):
    # gate Sol: A gravado, B gravado como correcao, A repetido depois: recusa (o vigente fica o B)
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    assert _registrar_boletim(client_admin, mid, valor="11.999,99", texto="Boletim corrigido").status_code == 201
    assert _registrar_boletim(client_admin, mid).status_code == 422
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_centavos"] == 11_999_99
    # corrigir so' o nº (mesmo PDF, valor e dia) e' evento novo
    r = _registrar_boletim(client_admin, mid, valor="11.999,99", texto="Boletim corrigido", numero="SMO 15/2026")
    assert r.status_code == 201, r.text
    assert [e["numero_orgao"] for e in _atestos(mid)] == ["SMO 14/2026", "SMO 14/2026", "SMO 15/2026"]


def test_boletim_sem_numero_no_orgao_da_422(client_admin):
    mid = _planilha_enviada(client_admin)
    for numero in ("", "   "):
        r = _registrar_boletim(client_admin, mid, numero=numero)
        assert r.status_code == 422 and "nº do boletim" in r.json()["detail"]
    assert _atestos(mid) == []


def test_atestado_a_mao_recusado_depois_do_boletim(client_admin):
    # gate Sol: com boletim, o aprovado so' muda por boletim novo (com o documento)
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "11.000,00"})
    assert r.status_code == 422 and "registre um boletim novo" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_centavos"] == 12_000_01
    assert len(_atestos(mid)) == 1


def test_boletim_na_prevista_da_obra_com_espelho_vai_a_boletim_recebido(client_admin):
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)          # criada antes da regra: depois dela a obra so' cria pelo espelho
    _com_regra_de_espelho(cid, "ativa")
    assert _registrar_boletim(client_admin, mid).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_atestado_centavos"], d["valor_protocolado_centavos"]) == (
        "boletim_recebido", 12_000_01, None)


def test_boletim_na_planilha_ainda_nao_enviada_da_422(client_admin):
    # spec §2.1: o boletim vem depois do envio da planilha/carta (pelo sistema ou registrado por fora)
    mid = _nova_planilha(client_admin, _contrato(client_admin)).json()["medicao_id"]
    r = _registrar_boletim(client_admin, mid)
    assert r.status_code == 422 and "envio da planilha/carta" in r.json()["detail"]
    assert _atestos(mid) == [] and client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_gerada"


def test_boletim_na_prevista_grava_o_evento_e_a_prevista_fica(client_admin):
    # obra do fluxo antigo (sem regra de espelho): o protocolo nao recebe `boletim_recebido`, entao a prevista fica
    mid = _medicao(client_admin, _contrato(client_admin))
    assert _registrar_boletim(client_admin, mid).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_atestado_centavos"], len(d["boletins"])) == ("prevista", 12_000_01, 1)
    assert d["diferenca_centavos"] is None                      # sem pedido, sem diferenca


@pytest.mark.parametrize("estado", ["espelho_gerado", "nota_emitida", "protocolada"])
def test_boletim_depois_do_espelho_e_glosa_e_nao_muda_o_estado(client_admin, estado):
    mid = _planilha_enviada(client_admin)
    _no_estado(mid, estado)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_atestado_centavos"]) == (estado, 12_000_01)


def test_pedido_da_planilha_nao_muda_a_mao_depois_do_espelho(client_admin):
    # o espelho leva a medicao adiante sem trocar o pedido; editar o valor nao pode reabri-lo
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    _no_estado(mid, "espelho_gerado")
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1,00"})
    assert r.status_code == 422 and "planilha/carta" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] == 12_345_67


def test_boletim_recusas(client_admin):
    mid = _planilha_enviada(client_admin)
    import datetime
    futura = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()
    assert _registrar_boletim(client_admin, mid, data=futura).status_code == 422
    assert _registrar_boletim(client_admin, mid, valor="abc").status_code == 422
    assert _registrar_boletim(client_admin, mid, meio="pombo").status_code == 422
    sem_pdf = client_admin.post(f"/api/medicoes/{mid}/boletim", data={"valor": "1,00", "data": "2026-08-10"})
    assert sem_pdf.status_code == 422
    falso = client_admin.post(f"/api/medicoes/{mid}/boletim",
                              data={"valor": "1,00", "data": "2026-08-10", "numero_orgao": "SMO 1"},
                              files={"arquivo": ("b.pdf", b"nao e pdf", "application/pdf")})
    assert falso.status_code == 415
    assert client_admin.post("/api/medicoes/999999/boletim", files=_boletim(),
                             data={"valor": "1,00", "data": "2026-08-10"}).status_code == 404
    cancelada = _medicao(client_admin, _contrato(client_admin), 3)
    _no_estado(cancelada, "cancelada")
    r = _registrar_boletim(client_admin, cancelada)
    assert r.status_code == 422 and "cancelada" in r.json()["detail"]
    assert _atestos(mid) == [] and _atestos(cancelada) == []
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"


def test_boletim_diretoria_recebe_403_e_engenharia_registra(client_admin):
    from app import auth, db
    mid = _planilha_enviada(client_admin)
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert _registrar_boletim(client_admin, mid).status_code == 403
    assert client_admin.get(f"/api/medicoes/{mid}").json()["boletins"] == []      # diretoria le
    _entrar(client_admin, "eng@lotufo.com")
    assert _registrar_boletim(client_admin, mid).status_code == 201


# --- issue #290: leitura da capa do SMO na tela do boletim ----------------------------------------------------

def _capa_lida(monkeypatch, paginas=None, contrato="001/2026"):
    """O PDF arrastado tem a capa de exemplo do SMO (7a medicao, PI R$ 1.234.567,89, reajuste R$ 98.765,43), do
    `contrato` (o de `_contrato`, salvo quando o teste e' o do boletim de outra obra)."""
    import pathlib
    from app import leitura_pdf
    if paginas is None:
        texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
        assert ": 000/2025 -" in texto
        texto = texto.replace(": 000/2025 -", f": {contrato} -")
        paginas = texto.split("SINFRA - Secretaria de Estado de Infraestrutura e Logística\n")
    monkeypatch.setattr(leitura_pdf, "primeiras_paginas_com_limite", lambda pdf: paginas)


def _ler_capa(cl, mid):
    return cl.post(f"/api/medicoes/{mid}/boletim/leitura", files=_boletim())


def test_leitura_da_capa_devolve_numero_data_e_valor_lidos(client_admin, monkeypatch):
    _capa_lida(monkeypatch)
    mid = _nova_planilha(client_admin, _contrato(client_admin), numero=7).json()["medicao_id"]   # a capa e' da 7a
    _no_estado(mid, "planilha_enviada")
    r = _ler_capa(client_admin, mid)
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert (corpo["lido"], corpo["fonte"]) == (True, "texto")
    # a execucao recebe os precos iniciais (o valor da NF da medicao), em centavos inteiros
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-04-14", "valor_centavos": 123456789}
    assert corpo["avisos"] == []
    assert _atestos(mid) == []                                  # ler nao grava nada
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"


def test_leitura_da_capa_no_reajuste_propoe_o_reajustamento(client_admin, monkeypatch):
    _capa_lida(monkeypatch)
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 7, "tipo": "reajuste", "competencia": "2026-07"}).json()["id"]
    corpo = _ler_capa(client_admin, mid).json()
    assert corpo["lido"] and corpo["campos"]["valor_centavos"] == 9876543


def test_pdf_sem_leitura_devolve_campos_vazios(client_admin, monkeypatch):
    _capa_lida(monkeypatch, paginas=["Oficio qualquer sem capa", ""])
    mid = _planilha_enviada(client_admin)
    corpo = _ler_capa(client_admin, mid).json()
    assert (corpo["lido"], corpo["campos"], corpo["fonte"]) == (False, {}, None)
    assert corpo["avisos"] == ["Não foi possível ler a capa do boletim neste PDF; digite os valores"]


def test_capa_de_outra_medicao_avisa(client_admin, monkeypatch):
    _capa_lida(monkeypatch)                                       # a capa e' da 7a medicao
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 6, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    corpo = _ler_capa(client_admin, mid).json()
    assert corpo["lido"] and corpo["campos"]["numero_orgao"] == "7"
    assert corpo["avisos"] == ["A capa é da 7ª medição e esta é a 6ª: confira se o PDF é o certo"]


FRASE_OUTRA_OBRA = "a capa é do contrato 82/2025, e o desta obra é o 1/2026"


def test_capa_de_outra_obra_avisa_e_nao_propoe_nada(client_admin, monkeypatch):
    """Mesmo nº de medicao, contrato diferente impresso na capa: a pessoa e' avisada, digita se o PDF for o certo, e a
    leitura nao vale para `aceito`."""
    _capa_lida(monkeypatch, contrato="082/2025")
    mid = _inserir_medicao(_contrato(client_admin), 7, "execucao", "planilha_enviada", 1_234_567_89)
    corpo = _ler_capa(client_admin, mid).json()
    assert (corpo["lido"], corpo["fonte"], corpo["campos"]) == (False, None, {})
    assert corpo["avisos"] == [f"Este boletim é de outra obra: {FRASE_OUTRA_OBRA}. Confira se o PDF é o certo; se for, "
                               "digite os valores"]
    r = _boletim_da_7a(client_admin, mid)                       # avisa, nao trava (docs/adr/0002)
    assert r.status_code == 201, r.text
    assert [a["origem"] for a in _atestos(mid)] == ["manual"]


def test_boletim_de_outra_obra_nao_vai_ao_reajuste_e_o_certo_vai_depois(client_admin, monkeypatch):
    import json
    _capa_lida(monkeypatch, contrato="082/2025")
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_200_000_01)
    rea = _inserir_medicao(cid, 7, "reajuste", "planilha_enviada", 12_034_57)
    r = _boletim_da_7a(client_admin, exe, valor="1.200.000,01")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim"}      # o porque vai uma vez, em `outra_obra`
    assert r.json()["outra_obra"] == f"A capa deste boletim{FRASE_OUTRA_OBRA[6:]}"
    assert _atestos(rea) == [] and client_admin.get(f"/api/medicoes/{rea}").json()["estado"] == "planilha_enviada"
    gravado = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert gravado["contrato_nao_conferido"] == FRASE_OUTRA_OBRA[0].upper() + FRASE_OUTRA_OBRA[1:]
    _capa_lida(monkeypatch)                                     # o PDF certo, registrado depois, leva o reajuste
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"]["aprovado_centavos"] == 98_765_43 and len(_atestos(rea)) == 1


def test_boletim_de_outra_obra_registrado_diz_de_quem_e_e_nao_e_comparado_com_o_cadastro(client_admin, monkeypatch):
    """Registrado o boletim de outra obra, a pagina diz isso numa linha so'; a capa dele nao vira divergencia do cadastro
    nem esconde a divergencia de verdade da ultima capa certa. O boletim certo, ou o cadastro corrigido, tira a linha."""
    from app import avisos, db

    def do_cadastro():
        conn = db.get_conn()
        try:
            return [(x["campo"], x["na_capa"], x["no_cadastro"]) for x in avisos.capa_diferente(conn)]
        finally:
            conn.close()

    def na_pagina(mid):
        d = client_admin.get(f"/api/medicoes/{mid}").json()
        return d["capa_outra_obra"], d["capa_divergencias"]

    cid = _contrato(client_admin)
    certa = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)
    outra = _inserir_medicao(cid, 8, "execucao", "planilha_enviada", 1_200_000_01)
    _capa_lida(monkeypatch)
    r = _boletim_da_7a(client_admin, certa)
    assert r.status_code == 201 and r.json()["outra_obra"] is None, r.text
    antes, pagina_certa = do_cadastro(), na_pagina(certa)
    assert antes and pagina_certa[0] is None and pagina_certa[1]
    _capa_lida(monkeypatch, contrato="082/2025")
    frase = f"A capa deste boletim{FRASE_OUTRA_OBRA[6:]}"
    r = _boletim_da_7a(client_admin, outra, valor="1.200.000,01")
    assert r.status_code == 201 and r.json()["outra_obra"] == frase, r.text
    assert na_pagina(outra) == (frase, [])
    assert do_cadastro() == antes and na_pagina(certa) == pagina_certa
    conn = db.get_conn()                                        # o numero do cadastro e' que estava errado
    conn.execute("UPDATE contratos SET numero_curto='082/2025' WHERE id=?", (cid,)); conn.commit(); conn.close()
    assert na_pagina(outra) == (None, [])
    conn = db.get_conn()
    conn.execute("UPDATE contratos SET numero_curto=NULL WHERE id=?", (cid,)); conn.commit(); conn.close()
    assert na_pagina(outra)[0] == frase
    _capa_lida(monkeypatch)                                     # o PDF certo entra: a linha some
    assert _boletim_da_7a(client_admin, outra).status_code == 201
    assert na_pagina(outra)[0] is None


@pytest.mark.parametrize("contrato", ["082/2025", "001/2026"], ids=["outra_obra", "desta_obra"])
def test_boletim_so_imagem_registrado_guarda_o_contrato_que_o_ocr_leu(client_admin, monkeypatch, contrato):
    """A capa e' so' imagem: o contrato de outra obra lido por OCR vai para a confirmacao, a pagina e a auditoria do
    registro, dito como leitura por OCR (um digito mal lido nao vira certeza). O registro nao roda o OCR de novo."""
    import json
    import pathlib
    from app import db, leitura_pdf
    texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
    _capa_lida(monkeypatch, paginas=["", ""])
    ocr = texto.replace(": 000/2025 -", f": {contrato} -").split("SINFRA - Secretaria de Estado de Infraestrutura e Logística\n")
    monkeypatch.setattr(leitura_pdf, "paginas_por_ocr_com_limite", lambda pdf: ocr)
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_200_000_01)
    corpo = [_ler_capa(client_admin, exe).json() for _ in range(2)][-1]
    conn = db.get_conn()                # ler nao e' lancamento da medicao (Resumo) nem impede desfazer o envio por fora
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE entidade='medicao'").fetchone()[0] == 0
    conn.close()
    lido = "traz o contrato 82/2025, e o desta obra é o 1/2026"
    outra = contrato == "082/2025"
    if outra:
        assert (corpo["lido"], corpo["campos"]) == (False, {})
        assert corpo["avisos"] == [f"Confira se este boletim é desta obra: a capa, lida por OCR, {lido}. Se o PDF for o "
                                   "certo, digite os valores"]
    assert len(_auditoria("medicao.boletim_contrato_por_ocr")) == int(outra)       # a mesma leitura repetida nao duplica
    monkeypatch.setattr(leitura_pdf, "paginas_por_ocr_com_limite", lambda pdf: pytest.fail("o registro nao roda OCR"))
    r = _boletim_da_7a(client_admin, exe, valor="1.200.000,01")
    assert r.status_code == 201, r.text
    frase = f"A capa deste boletim, lida por OCR, {lido}" if outra else None
    assert r.json()["outra_obra"] == frase
    assert client_admin.get(f"/api/medicoes/{exe}").json()["capa_outra_obra"] == frase
    gravado = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert gravado.get("contrato_nao_conferido") == (f"A capa, lida por OCR, {lido}" if outra else None)
    assert (gravado.get("contrato_da_capa"), gravado.get("contrato_por_ocr")) == (("82/2025", True) if outra else (None, None))


def test_capa_de_outra_obra_nao_aprovada_tambem_diz_que_e_de_outra_obra(client_admin, monkeypatch):
    import pathlib
    texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
    texto = texto.replace("Provisória - APROVADA", "Provisória - EM ANÁLISE").replace(": 000/2025 -", ": 082/2025 -")
    _capa_lida(monkeypatch, paginas=texto.split("SINFRA - Secretaria de Estado de Infraestrutura e Logística\n"))
    mid = _inserir_medicao(_contrato(client_admin), 7, "execucao", "planilha_enviada", 1_234_567_89)
    corpo = _ler_capa(client_admin, mid).json()
    assert corpo["lido"] is False and corpo["avisos"][0].startswith(f"Este boletim é de outra obra: {FRASE_OUTRA_OBRA}")
    r = _boletim_da_7a(client_admin, mid)
    assert r.status_code == 201 and r.json()["outra_obra"] == f"A capa deste boletim{FRASE_OUTRA_OBRA[6:]}", r.text


def test_capa_sem_contrato_lido_ou_cadastro_sem_numero_segue_como_antes(client_admin, monkeypatch):
    """O que nao da' para comparar nao vira "outra obra"; o nº curto do cadastro tambem identifica a obra."""
    from app import db
    cid = _contrato(client_admin)
    mid = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)

    def le(capa, instrumento, curto=None):
        conn = db.get_conn()
        conn.execute("UPDATE contratos SET numero_instrumento=?, numero_curto=? WHERE id=?", (instrumento, curto, cid))
        conn.commit(); conn.close()
        _capa_lida(monkeypatch, contrato=capa)
        return _ler_capa(client_admin, mid).json()["lido"]

    assert le("ilegível", "IC 1/2026") and le("082/2025", "Contrato sem número")
    assert le("082/2025", "082/2025/00/00-SINFRA") and le("082/2025", "PROC 9/2024", "082/2025")
    assert not le("082/2025", "082/2024/00/00-SINFRA")


def test_leitura_recusada_na_medicao_que_nao_recebe_boletim(client_admin, monkeypatch):
    _capa_lida(monkeypatch)
    cid = _contrato(client_admin)
    gerada = _nova_planilha(client_admin, cid).json()["medicao_id"]
    r = _ler_capa(client_admin, gerada)
    assert r.status_code == 422 and "envio da planilha/carta" in r.json()["detail"]
    cancelada = _medicao(client_admin, cid, 3)
    _no_estado(cancelada, "cancelada")
    r = _ler_capa(client_admin, cancelada)
    assert r.status_code == 422 and "cancelada" in r.json()["detail"]


def test_capa_nao_aprovada_nao_propoe_valores(client_admin, monkeypatch):
    import pathlib
    texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
    texto = texto.replace("Provisória - APROVADA", "Provisória - EM ANÁLISE").replace(": 000/2025 -", ": 001/2026 -")
    _capa_lida(monkeypatch, paginas=texto.split("SINFRA - Secretaria de Estado de Infraestrutura e Logística\n"))
    mid = _planilha_enviada(client_admin)
    corpo = _ler_capa(client_admin, mid).json()
    assert (corpo["lido"], corpo["campos"]) == (False, {})
    assert corpo["avisos"] == ["A capa não está aprovada (situação: EM ANÁLISE); digite os valores do boletim"]


def test_leitura_da_capa_recusas(client_admin, monkeypatch):
    from app import auth, db
    _capa_lida(monkeypatch)
    mid = _planilha_enviada(client_admin)
    falso = client_admin.post(f"/api/medicoes/{mid}/boletim/leitura",
                              files={"arquivo": ("b.pdf", b"nao e pdf", "application/pdf")})
    assert falso.status_code == 415
    assert _ler_capa(client_admin, 999999).status_code == 404
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert _ler_capa(client_admin, mid).status_code == 403


def _lida_e_enviada(cl, monkeypatch):
    """Planilha enviada da 7a medicao com a capa de exemplo ja' lida pelo servidor."""
    _capa_lida(monkeypatch)
    mid = _nova_planilha(cl, _contrato(cl), numero=7).json()["medicao_id"]
    _no_estado(mid, "planilha_enviada")
    assert _ler_capa(cl, mid).json()["lido"]
    return mid


def test_boletim_com_os_campos_lidos_do_mesmo_pdf_grava_origem_aceito(client_admin, monkeypatch):
    mid = _lida_e_enviada(client_admin, monkeypatch)
    r = _registrar_boletim(client_admin, mid, valor="1.234.567,89", data="2026-04-14", numero="7")
    assert r.status_code == 201, r.text
    [ev] = _atestos(mid)
    assert ev["origem"] == "aceito"
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_origem"] == "aceito"
    # digitado (sem leitura) continua manual
    mid2 = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid2).status_code == 201
    assert _atestos(mid2)[0]["origem"] == "manual"


def test_campo_diferente_do_lido_ou_outro_pdf_grava_manual(client_admin, monkeypatch):
    # gate Sol, rodada 1: o servidor nao confia no cliente; `lido=true` de uma chamada direta nao vira `aceito`
    mid = _lida_e_enviada(client_admin, monkeypatch)
    r = _registrar_boletim(client_admin, mid, valor="1.234.567,88", data="2026-04-14", numero="7", lido="true")
    assert r.status_code == 201, r.text
    assert _atestos(mid)[-1]["origem"] == "manual"
    # os mesmos tres campos com outro PDF (outro sha256) tambem
    r = _registrar_boletim(client_admin, mid, valor="1.234.567,89", data="2026-04-14", numero="7",
                           texto="Outro boletim", lido="true")
    assert r.status_code == 201, r.text
    assert _atestos(mid)[-1]["origem"] == "manual"
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_atestado_origem"] == "manual"


def test_capa_de_outro_numero_lida_nesta_medicao_nao_da_aceito(client_admin, monkeypatch):
    # gate Sol, rodada 2: a capa da 7a lida na 6a so' avisa, e o registro com os campos lidos fica `manual`
    _capa_lida(monkeypatch)
    mid = _nova_planilha(client_admin, _contrato(client_admin), numero=6).json()["medicao_id"]
    _no_estado(mid, "planilha_enviada")
    corpo = _ler_capa(client_admin, mid).json()
    assert corpo["lido"] and corpo["avisos"][0].startswith("A capa é da 7ª medição")
    r = _registrar_boletim(client_admin, mid, valor="1.234.567,89", data="2026-04-14", numero="7")
    assert r.status_code == 201, r.text
    assert _atestos(mid)[0]["origem"] == "manual"


def test_mesma_leitura_repetida_guarda_uma_linha_e_so_as_mais_recentes(client_admin, monkeypatch):
    # gate Sol, rodada 2: a tabela de apoio nao cresce sem limite
    from app import api_medicoes, db
    mid = _lida_e_enviada(client_admin, monkeypatch)
    _ler_capa(client_admin, mid)
    conn = db.get_conn()
    try:
        contar = lambda: conn.execute("SELECT COUNT(*) FROM medicao_boletim_leituras WHERE medicao_id=?",
                                      (mid,)).fetchone()[0]
        assert contar() == 1
        monkeypatch.setattr(api_medicoes, "LEITURAS_GUARDADAS", 2)
        for texto in ("PDF A", "PDF B", "PDF C"):
            client_admin.post(f"/api/medicoes/{mid}/boletim/leitura", files=_boletim(texto))
        assert contar() == 2
    finally:
        conn.close()


def test_leitura_parcial_nao_e_guardada(client_admin, monkeypatch):
    from app import db, leitura_smo
    monkeypatch.setattr(leitura_smo, "ler_pdf", lambda pdf: {
        "ok": False, "motivo": "campos-ausentes:valor_centavos", "faltando": [], "avisos": [], "fonte": "texto",
        "campos": {"numero": 1, "situacao": "APROVADA", "data_realizacao": "2026-04-14"}})
    mid = _planilha_enviada(client_admin)
    assert _ler_capa(client_admin, mid).json()["campos"] == {"numero_orgao": "1", "data": "2026-04-14"}
    conn = db.get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM medicao_boletim_leituras").fetchone()[0] == 0
    finally:
        conn.close()


def test_leitura_de_outra_medicao_nao_da_aceito(client_admin, monkeypatch):
    lida = _lida_e_enviada(client_admin, monkeypatch)
    outra = _nova_planilha(client_admin, _contrato(client_admin), numero=7).json()["medicao_id"]
    _no_estado(outra, "planilha_enviada")
    assert lida != outra
    assert _registrar_boletim(client_admin, outra, valor="1.234.567,89", data="2026-04-14", numero="7").status_code == 201
    assert _atestos(outra)[0]["origem"] == "manual"


def test_capa_com_valor_negativo_nao_propoe_nada(client_admin, monkeypatch):
    # gate Sol, rodada 1: aprovado negativo nao e' boletim (o registro recusa); a leitura nao o propoe
    from app import leitura_smo
    monkeypatch.setattr(leitura_smo, "ler_pdf", lambda pdf: {
        "ok": True, "motivo": None, "faltando": [], "avisos": [], "fonte": "texto",
        "campos": {"numero": 7, "situacao": "APROVADA", "data_realizacao": "2026-04-14", "valor_centavos": 100_01,
                   "reajuste_centavos": -12_34}})
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 7, "tipo": "reajuste", "competencia": "2026-07"}).json()["id"]
    corpo = _ler_capa(client_admin, mid).json()
    assert (corpo["lido"], corpo["campos"]) == (False, {})
    [aviso] = corpo["avisos"]
    assert "descontado na nota da medição" in aviso and "digite" not in aviso


# --- issue #625: o boletim do SMO registra tambem o par (execucao <-> reajuste de mesmo nº e competencia) ----------

def _inserir_medicao(cid, numero, tipo, estado, pedido, competencia="2026-07"):
    from app import db
    conn = db.get_conn()
    try:
        mid = conn.execute(
            "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
            "valor_protocolado_origem) VALUES (?,?,?,?,?,?,'manual')",
            (cid, numero, tipo, competencia, estado, pedido)).lastrowid
        conn.commit()
    finally:
        conn.close()
    return mid


def _par_da_7a(cl, monkeypatch, estado_par="planilha_enviada", tipo_par="reajuste", competencia_par="2026-07"):
    """Execucao 7 (planilha enviada) e o par dela; a capa de exemplo (7a, PI R$ 1.234.567,89, reajuste R$ 98.765,43)."""
    _capa_lida(monkeypatch)
    cid = _contrato(cl)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)
    par = _inserir_medicao(cid, 7, tipo_par, estado_par, 90_000_00, competencia_par)
    return exe, par


def _boletim_da_7a(cl, mid, valor="1.234.567,89", meio="smo", **extra):
    return _registrar_boletim(cl, mid, valor=valor, data="2026-04-14", numero="7", meio=meio, **extra)


def _capas(mid):
    from app import db
    conn = db.get_conn()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM medicao_boletim_capas WHERE medicao_id=? ORDER BY id", (mid,))]
    finally:
        conn.close()


def test_boletim_na_execucao_registra_tambem_no_reajuste_com_o_valor_da_capa(client_admin, monkeypatch):
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    r = _boletim_da_7a(client_admin, exe, observacao="via SMO")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"medicao_id": rea, "tipo": "reajuste", "numero": 7, "aprovado_centavos": 98_765_43}
    [a] = _atestos(exe)
    [b] = _atestos(rea)
    # mesmo PDF (nao gravado duas vezes), data, nº, meio e observacao; valor = reajustamento da capa (centavo impar)
    assert (b["arquivo"], b["sha256"], b["atestado_em"], b["numero_orgao"], b["meio"], b["observacao"]) == (
        a["arquivo"], a["sha256"], "2026-04-14", "7", "smo", "via SMO")
    assert (b["valor_centavos"], b["origem"], b["pedido_centavos"]) == (98_765_43, "aceito", 90_000_00)
    d = client_admin.get(f"/api/medicoes/{rea}").json()
    assert (d["estado"], d["valor_atestado_centavos"], d["valor_protocolado_centavos"], d["atestado_em"]) == (
        "boletim_recebido", 98_765_43, 90_000_00, "2026-04-14")         # o pedido do reajuste nao muda
    [bol] = d["boletins"]
    pdf = client_admin.get(f"/api/medicoes/{rea}/boletins/{bol['id']}")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF-")
    assert [c["numero"] for c in _capas(rea)] == [7] and _capas(rea)[0]["atesto_id"] == b["id"]
    [(antes, depois)] = [x for x in _auditoria("medicao.valor_atestado") if f'"atesto_id": {b["id"]}' in x[1]]
    assert '"valor_atestado_centavos": 9876543' in depois and f'"par_de_medicao_id": {exe}' in depois
    assert '"estado": "planilha_enviada"' in antes


def test_boletim_no_reajuste_registra_tambem_na_execucao_com_os_precos_iniciais(client_admin, monkeypatch):
    _capa_lida(monkeypatch)
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)
    rea = _inserir_medicao(cid, 7, "reajuste", "planilha_enviada", 90_000_00)
    r = _boletim_da_7a(client_admin, rea, valor="98.765,43")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"medicao_id": exe, "tipo": "execucao", "numero": 7, "aprovado_centavos": 1_234_567_89}
    [b] = _atestos(exe)
    assert (b["valor_centavos"], b["origem"]) == (1_234_567_89, "aceito")
    assert client_admin.get(f"/api/medicoes/{exe}").json()["estado"] == "boletim_recebido"


def test_acumulado_do_reajustamento_e_espelho_sem_boletim_somem_com_o_par(client_admin, monkeypatch):
    # o caso da 15a do MT-388: a capa traz o reajustamento da presente medicao; com o par registrado, a soma bate
    from app import db, espelhos, leitura_smo
    capa = {"numero": 15, "situacao": "APROVADA", "data_realizacao": "2026-11-05", "valor_centavos": 1_511_404_95,
            "reajuste_centavos": 95_864_01, "acumulado_pi_centavos": 1_511_404_95,
            "acumulado_reajuste_centavos": 95_864_01}
    monkeypatch.setattr(leitura_smo, "ler_pdf_texto", lambda pdf: {"ok": True, "motivo": None, "campos": capa,
                                                                   "faltando": [], "avisos": []})
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 15, "execucao", "planilha_enviada", 1_511_404_95)
    rea = _inserir_medicao(cid, 15, "reajuste", "planilha_enviada", 90_000_00)
    r = _registrar_boletim(client_admin, exe, valor="1.511.404,95", data="2026-11-05", numero="15")
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{exe}").json()
    assert not any("reajustamento" in f for f in d["capa_divergencias"]), d["capa_divergencias"]
    conn = db.get_conn()
    try:
        m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (rea,)).fetchone())
        assert espelhos._sem_boletim(conn, {"reajuste": m}, ["reajuste"]) == []
    finally:
        conn.close()


@pytest.mark.parametrize("caso", ["sem_par", "projeto", "outra_competencia", "cancelada"])
def test_sem_par_so_a_medicao_aberta_recebe(client_admin, monkeypatch, caso):
    tipo, competencia, estado = {"sem_par": ("reajuste", "2026-08", "planilha_enviada"),
                                 "projeto": ("projeto", "2026-07", "planilha_enviada"),
                                 "outra_competencia": ("reajuste", "2026-08", "planilha_enviada"),
                                 "cancelada": ("reajuste", "2026-07", "cancelada")}[caso]
    if caso == "sem_par":
        _capa_lida(monkeypatch)
        exe, outra = _inserir_medicao(_contrato(client_admin), 7, "execucao", "planilha_enviada", 1_00), None
    else:
        exe, outra = _par_da_7a(client_admin, monkeypatch, estado_par=estado, tipo_par=tipo, competencia_par=competencia)
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] is None
    assert len(_atestos(exe)) == 1
    if outra is not None:
        assert _atestos(outra) == []


def test_capa_nao_aprovada_nao_registra_o_par(client_admin, monkeypatch):
    import pathlib
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
    texto = texto.replace("Provisória - APROVADA", "Provisória - EM ANÁLISE")
    _capa_lida(monkeypatch, paginas=texto.split("SINFRA - Secretaria de Estado de Infraestrutura e Logística\n"))
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] is None and len(_atestos(exe)) == 1 and _atestos(rea) == []


def test_par_em_planilha_gerada_fica_sem_boletim_com_o_motivo(client_admin, monkeypatch):
    exe, rea = _par_da_7a(client_admin, monkeypatch, estado_par="planilha_gerada")
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: registre o envio da planilha/carta antes do "
                                         "boletim do órgão"}
    assert len(_atestos(exe)) == 1 and _atestos(rea) == []
    assert client_admin.get(f"/api/medicoes/{rea}").json()["estado"] == "planilha_gerada"


def test_valor_negativo_do_par_fica_sem_boletim_com_o_motivo(client_admin, monkeypatch):
    from app import leitura_smo
    monkeypatch.setattr(leitura_smo, "ler_pdf_texto", lambda pdf: {"ok": True, "motivo": None, "faltando": [],
        "avisos": [], "campos": {"numero": 7, "situacao": "APROVADA", "data_realizacao": "2026-04-14",
                                 "valor_centavos": 1_234_567_89, "reajuste_centavos": -12_35}})
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)
    rea = _inserir_medicao(cid, 7, "reajuste", "planilha_enviada", -12_35)
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: a capa traz valor negativo"}
    assert _atestos(rea) == []


def test_reajuste_negativo_recusa_o_boletim_e_diz_que_desconta_na_nota(client_admin):
    """O valor do boletim nao tem sinal: registrado, o desconto de R$ 1.000,01 viraria cobranca de R$ 1.000,01."""
    cid = _contrato(client_admin)
    _inserir_medicao(cid, 7, "execucao", "boletim_recebido", 300_000_00)
    for numero, estado in ((7, "planilha_enviada"), (8, "prevista"), (9, "espelho_gerado")):
        rea = _inserir_medicao(cid, numero, "reajuste", estado, -1_000_01)
        for r in (_registrar_boletim(client_admin, rea, valor="1.000,01"), _ler_capa(client_admin, rea)):
            assert r.status_code == 422, r.text
            assert "descontado na nota da medição" in r.json()["detail"] and "sem o boletim" in r.json()["detail"]
        d = client_admin.get(f"/api/medicoes/{rea}").json()
        assert (d["estado"], d["valor_atestado_centavos"], _atestos(rea)) == (estado, None, [])
    positivo = _inserir_medicao(cid, 10, "reajuste", "planilha_enviada", 1_000_01)
    assert _registrar_boletim(client_admin, positivo, valor="1.000,01").status_code == 201


def test_boletim_com_menos_diz_que_o_reajuste_desconta_na_nota_e_nao_culpa_a_virgula(client_admin):
    """O pedido foi positivo (indice provisorio) e o orgao aprovou negativo."""
    cid = _contrato(client_admin)
    rea = _inserir_medicao(cid, 7, "reajuste", "planilha_enviada", 1_000_01)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 300_000_00)
    for mid, frase in ((rea, "Reajuste aprovado com valor negativo não vira boletim"), (exe, "O aprovado não aceita valor negativo")):
        for valor in ("-1.000,01", "−1.000,01"):
            r = _registrar_boletim(client_admin, mid, valor=valor)
            assert r.status_code == 422 and r.json()["detail"].startswith(frase), r.text
        r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "-1.000,01"})
        assert r.status_code == 422 and r.json()["detail"].startswith(frase), r.text
        assert _atestos(mid) == []


# --- a pagina aberta desde antes: o clique vale para o que a pessoa lia -----------------------------------------------

def test_envio_por_fora_e_da_versao_que_a_tela_mostrava_e_a_revisao_do_meio_segue_por_enviar(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]                         # versao 1: R$ 12.345,67
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("oficio corrigido"),
                          data={"motivo": "corrigido por outra pessoa", "periodo_inicio": "2026-07-02",
                                "periodo_fim": "2026-07-31", "valor": "11.000,01"})
    assert r.status_code == 201, r.text
    antes = client_admin.get(f"/api/medicoes/{mid}").json()
    r = _enviar_por_fora(client_admin, mid, versao=1)
    assert r.status_code == 201 and (r.json()["versao"], r.json()["versao_por_enviar"]) == (1, 2), r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"]) == ("planilha_enviada", 12_345_67)    # o que o orgao recebeu
    assert [e["versao"] for e in d["envio_planilha"]["envios"]] == [1]
    # o Desfazer volta o pedido da revisao, que era o de antes
    desfaz = client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer", json={
        "envio_auditoria_id": r.json()["envio_auditoria_id"]})
    assert desfaz.status_code == 200, desfaz.text
    volta = client_admin.get(f"/api/medicoes/{mid}").json()
    assert [volta[k] for k in ("estado", "valor_protocolado_centavos", "periodo_inicio", "periodo_fim")] == [
        antes[k] for k in ("estado", "valor_protocolado_centavos", "periodo_inicio", "periodo_fim")]
    # de novo, e a revisao ainda se registra; a versao 1, com a 2 ja' no orgao, nao
    assert _enviar_por_fora(client_admin, mid, versao=1).status_code == 201
    assert _enviar_por_fora(client_admin, mid, versao=2, enviado_em="2026-08-04").json()["versao_por_enviar"] is None
    velha = _enviar_por_fora(client_admin, mid, versao=1, enviado_em="2026-08-04")
    assert velha.status_code == 422 and "A versão 2 da planilha/carta já foi enviada" in velha.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] == 12_345_67


def test_aceite_da_diferenca_vale_so_para_a_que_a_janela_mostrava(client_admin):
    mid = _planilha_enviada(client_admin)                                                # pedido 12.345,67
    b1 = _registrar_boletim(client_admin, mid, valor="12.000,01").json()
    lido = {"boletim_id": b1["id"], "aprovado_centavos": 12_000_01, "pedido_centavos": 12_345_67}
    b2 = _registrar_boletim(client_admin, mid, valor="9.000,01", numero="SMO 15/2026", texto="outro").json()

    def aceitar(**visto):
        return client_admin.post(f"/api/medicoes/{mid}/diferenca-aceita",
                                 json={"justificativa": "glosa pequena do item 3.1", "visto": visto})
    r = aceitar(**lido)
    assert r.status_code == 409 and "aprovado agora é R$ 9.000,01" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["diferenca_aceita"] is None
    assert aceitar(**{**lido, "boletim_id": b2["id"], "aprovado_centavos": 9_000_01}).status_code == 201


def test_cancelar_com_a_pagina_de_antes_recusa_e_diz_onde_a_medicao_esta(client_admin):
    """A janela de quem nao recarregou nao diz que a nota ja' foi ao orgao: o cancelamento volta para a pessoa conferir."""
    mid = _inserir_medicao(_contrato(client_admin), 7, "execucao", "protocolada", 1_234_567_89)

    def cancelar(visto):
        return client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada", "estado_visto": visto})
    r = cancelar("nota_emitida")
    assert r.status_code == 409 and "agora está protocolada, com a nota já enviada ao órgão" in r.json()["detail"], r.text
    assert cancelar("protocolada").status_code == 200


def test_quem_cancela_depois_do_colega_le_quem_ja_cancelou(client_admin):
    """No lugar de "Transição inválida: cancelada → cancelada"."""
    cid = _contrato(client_admin)
    mid = _inserir_medicao(cid, 7, "execucao", "prevista", None)
    cancelar = {"estado": "cancelada", "estado_visto": "prevista"}
    assert client_admin.post(f"/api/medicoes/{mid}/estado", json=cancelar).status_code == 200
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json=cancelar)
    assert r.status_code == 422 and r.json()["detail"].startswith("Esta medição já está cancelada, por Admin, em "), r.text
    # o pagamento que entrou pelo RM com a janela aberta
    paga = _inserir_medicao(cid, 8, "execucao", "protocolada", 1_000_01)
    from app import db, medicoes
    conn = db.get_conn()
    medicoes.mudar_estado(conn, None, paga, "recebida", None, "2026-09-10")
    conn.close()
    r = client_admin.post(f"/api/medicoes/{paga}/estado", json={"estado": "cancelada", "estado_visto": "protocolada"})
    assert r.status_code == 422 and "recebida, pela baixa no RM, em " in r.json()["detail"], r.text
    assert r.json()["detail"].endswith("não pode mais ser cancelada")


def test_capa_de_outro_numero_nao_vai_ao_par(client_admin, monkeypatch):
    _capa_lida(monkeypatch)                                       # a capa e' da 7a
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 6, "execucao", "planilha_enviada", 1_00)
    rea = _inserir_medicao(cid, 6, "reajuste", "planilha_enviada", 1_00)
    r = _registrar_boletim(client_admin, exe, valor="1.234.567,89", data="2026-04-14", numero="7")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 6 sem boletim: a capa é da 7ª medição"}
    assert _atestos(rea) == []


def test_repeticao_na_execucao_da_422_e_o_reajuste_fica_com_um_evento(client_admin, monkeypatch):
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 422 and r.json()["detail"] == "Este boletim já está registrado"
    assert len(_atestos(exe)) == 1 and len(_atestos(rea)) == 1
    # o mesmo boletim depois no reajuste tambem e' repeticao
    assert _boletim_da_7a(client_admin, rea, valor="98.765,43").status_code == 422
    assert len(_atestos(rea)) == 1 and len(_atestos(exe)) == 1


def test_glosa_na_execucao_com_o_par_ja_registrado_avisa_o_motivo(client_admin, monkeypatch):
    # o mesmo PDF com outro valor na execucao (glosa digitada): o reajuste ja' tem este boletim e nao duplica
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    r = _boletim_da_7a(client_admin, exe, valor="1.234.567,87")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert len(_atestos(exe)) == 2 and len(_atestos(rea)) == 1


def test_correcao_na_execucao_nao_reescreve_a_glosa_do_reajuste(client_admin, monkeypatch):
    # code-review: o reajuste com glosa digitada (mesmo PDF) nao volta ao valor da capa quando a execucao e' corrigida
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    assert _boletim_da_7a(client_admin, rea, valor="95.000,01").status_code == 201          # glosa no reajuste
    r = _boletim_da_7a(client_admin, exe, observacao="corrigida")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert [e["valor_centavos"] for e in _atestos(rea)] == [98_765_43, 95_000_01]
    assert client_admin.get(f"/api/medicoes/{rea}").json()["valor_atestado_centavos"] == 95_000_01


def _capa_campos(monkeypatch, **extra):
    """A capa lida no registro (so' o texto), com os campos da 7a e o que o teste mudar."""
    from app import leitura_smo
    campos = {"numero": 7, "situacao": "APROVADA", "data_realizacao": "2026-04-14", "valor_centavos": 1_234_567_89,
              "reajuste_centavos": 98_765_43, "total_centavos": 1_333_333_32, **extra}
    campos = {k: v for k, v in campos.items() if v is not None}
    monkeypatch.setattr(leitura_smo, "ler_pdf_texto", lambda pdf: {"ok": True, "motivo": None, "faltando": [],
                                                                   "avisos": [], "campos": dict(campos)})


def _exe_e_rea(cl, numero=7, pedido_rea=90_000_00):
    cid = _contrato(cl)
    return (_inserir_medicao(cid, numero, "execucao", "planilha_enviada", 1_234_567_89),
            _inserir_medicao(cid, numero, "reajuste", "planilha_enviada", pedido_rea))


def test_prazo_divergente_da_capa_fica_na_medicao_onde_o_boletim_foi_registrado(client_admin, monkeypatch):
    # revisor, R1: a capa copiada ao par (gravada depois) nao vira a "mais recente do contrato"
    import datetime
    from app import capa_smo, db
    _capa_campos(monkeypatch, execucao_fim="2031-01-31")
    exe, rea = _exe_e_rea(client_admin)
    assert _boletim_da_7a(client_admin, exe).json()["par"]["medicao_id"] == rea
    assert any(f.startswith("Fim da execução") for f in client_admin.get(f"/api/medicoes/{exe}").json()["capa_divergencias"])

    def prazos():
        conn = db.get_conn()
        try:
            return [a for a in capa_smo.avisos(conn, datetime.date.today()) if a["tipo"] == "capa_prazo_divergente"]
        finally:
            conn.close()
    assert [a["medicao_id"] for a in prazos()] == [exe]
    r = client_admin.post(f"/api/medicoes/{exe}/diferenca-aceita", json={"justificativa": "prazo do SMO desatualizado"})
    assert r.status_code in (200, 201), r.text
    assert prazos() == []                                   # o aceite da medicao aberta cala o aviso


def test_numero_do_orgao_da_execucao_vale_para_o_reajuste_nos_dois_sentidos(client_admin, monkeypatch):
    # revisor, R2: execucao Lotufo 15 e' a 16a no orgao; o reajuste 15 nao tem nº do orgao proprio
    from app import db
    for primeiro in ("reajuste", "execucao"):
        _capa_campos(monkeypatch, numero=16)
        exe, rea = _exe_e_rea(client_admin, numero=15)
        conn = db.get_conn()
        conn.execute("UPDATE medicoes SET numero_orgao=16 WHERE id=?", (exe,)); conn.commit(); conn.close()
        aberta, par = (rea, exe) if primeiro == "reajuste" else (exe, rea)
        valor = "98.765,43" if primeiro == "reajuste" else "1.234.567,89"
        r = _registrar_boletim(client_admin, aberta, valor=valor, data="2026-04-14", numero="16")
        assert r.status_code == 201, r.text
        assert r.json()["par"]["medicao_id"] == par, (primeiro, r.json())
        assert len(_atestos(par)) == 1


def test_mesmo_boletim_baixado_de_novo_nao_cria_evento_no_par_e_a_diferenca_aceita_fica(client_admin, monkeypatch):
    # revisor R3 + Sol S1: o mesmo SMO com outro sha256 (baixado de novo), mesmos valor, data e nº
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin, pedido_rea=100_000_01)       # aprovado do par abaixo do pedido
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    r = client_admin.post(f"/api/medicoes/{rea}/diferenca-aceita", json={"justificativa": "glosa aceita pelo órgão"})
    assert r.status_code in (200, 201), r.text
    r = _boletim_da_7a(client_admin, exe, texto="mesmo SMO baixado de novo", meio="email", observacao="outra")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert len(_atestos(rea)) == 1
    assert client_admin.get(f"/api/medicoes/{rea}").json()["diferenca_aceita"] is not None


def _vigente(cl, mid):
    d = cl.get(f"/api/medicoes/{mid}").json()
    return d["valor_atestado_centavos"], d["atestado_em"]


@pytest.mark.parametrize("retificado", ["outro_valor", "mesmo_valor_outra_data"])
def test_pdf_antigo_reenviado_na_execucao_nao_passa_por_cima_do_boletim_novo_do_par(client_admin, monkeypatch,
                                                                                  retificado):
    # revisor, rodada 2: P na execucao (vai ao reajuste); SMO retificado Q registrado no reajuste; P reenviado na
    # execucao so' para corrigir a observacao nao volta o reajuste ao boletim antigo
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    assert _boletim_da_7a(client_admin, exe).json()["par"]["medicao_id"] == rea
    if retificado == "outro_valor":
        _capa_campos(monkeypatch, reajuste_centavos=95_000_01, total_centavos=1_329_567_90)
        r = _boletim_da_7a(client_admin, rea, valor="95.000,01", texto="SMO retificado")
        esperado = (95_000_01, "2026-04-14")
    else:
        r = _registrar_boletim(client_admin, rea, valor="98.765,43", data="2026-04-20", numero="7", meio="smo",
                               texto="SMO retificado")
        esperado = (98_765_43, "2026-04-20")
    assert r.status_code == 201, r.text
    _capa_campos(monkeypatch)
    r = _boletim_da_7a(client_admin, exe, observacao="corrigida")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert _atestos(exe)[-1]["observacao"] == "corrigida"   # a execucao continua gravada
    assert _vigente(client_admin, rea) == esperado and len(_atestos(rea)) == 2


def test_pdf_antigo_com_outro_sha_nao_passa_por_cima_da_capa_mais_nova_do_par(client_admin, monkeypatch):
    # revisor, rodada 2 (regra f): o mesmo PDF antigo baixado de novo (outro sha256), capa de data anterior
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    assert _boletim_da_7a(client_admin, exe).json()["par"]["medicao_id"] == rea
    _capa_campos(monkeypatch, data_realizacao="2026-05-10", reajuste_centavos=95_000_01, total_centavos=1_329_567_90)
    assert _boletim_da_7a(client_admin, rea, valor="95.000,01", texto="SMO de maio").status_code == 201
    _capa_campos(monkeypatch)
    r = _boletim_da_7a(client_admin, exe, texto="SMO de abril baixado de novo", observacao="outra")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert len(_atestos(exe)) == 2
    assert _vigente(client_admin, rea) == (95_000_01, "2026-04-14") and len(_atestos(rea)) == 2


def test_correcao_so_da_data_na_execucao_nao_chega_ao_par(client_admin, monkeypatch):
    # decisao do dono de 09/11/2026 (#636): com boletim, o par fica como esta' (a correcao se faz nele)
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    r = _registrar_boletim(client_admin, exe, valor="1.234.567,89", data="2026-04-15", numero="7", meio="smo")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert _atestos(exe)[-1]["atestado_em"] == "2026-04-15"
    assert [(e["atestado_em"], e["valor_centavos"]) for e in _atestos(rea)] == [("2026-04-14", 98_765_43)]


def test_pdf_antigo_baixado_de_novo_com_retificado_de_mesma_data_no_par(client_admin, monkeypatch):
    # revisor, rodada extra (#636): o SMO original com outro sha256, depois do retificado de mesma data no reajuste
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    assert _boletim_da_7a(client_admin, exe).json()["par"]["medicao_id"] == rea
    _capa_campos(monkeypatch, reajuste_centavos=95_000_01, total_centavos=1_329_567_90)
    assert _boletim_da_7a(client_admin, rea, valor="95.000,01", texto="SMO retificado").status_code == 201
    _capa_campos(monkeypatch)
    r = _boletim_da_7a(client_admin, exe, texto="SMO de abril baixado de novo", observacao="outra")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert _vigente(client_admin, rea) == (95_000_01, "2026-04-14")


def test_par_com_boletim_sem_capa_mais_novo_nao_recebe(client_admin, monkeypatch):
    # revisor, rodada extra (#636): o reajuste tem boletim por oficio (sem capa) de maio; o SMO de abril na execucao
    from app import leitura_smo
    exe, rea = _exe_e_rea(client_admin)
    monkeypatch.setattr(leitura_smo, "ler_pdf_texto", lambda pdf: {"ok": False, "motivo": "x", "faltando": [],
                                                                   "avisos": [], "campos": {}})
    r = _registrar_boletim(client_admin, rea, valor="95.000,01", data="2026-05-10", numero="7", meio="oficio",
                           texto="oficio de maio")
    assert r.status_code == 201, r.text
    assert r.json()["par"] is None
    _capa_campos(monkeypatch)
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 já tem boletim"}
    assert len(_atestos(exe)) == 1
    assert _vigente(client_admin, rea) == (95_000_01, "2026-05-10")


def test_execucao_com_boletim_nao_recebe_do_reajuste(client_admin, monkeypatch):
    # o nome do par no motivo, no sentido inverso
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    assert _registrar_boletim(client_admin, exe, valor="1.200.000,01", data="2026-04-10", numero="7").json()["par"][
        "medicao_id"] == rea
    _capa_campos(monkeypatch, reajuste_centavos=95_000_01, total_centavos=1_329_567_90)
    r = _boletim_da_7a(client_admin, rea, valor="95.000,01", texto="SMO retificado")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "7ª medição já tem boletim"}
    assert _vigente(client_admin, exe) == (1_200_000_01, "2026-04-10")


def test_total_da_capa_digitado_na_execucao_nao_vai_ao_par(client_admin, monkeypatch):
    # Sol, S2: o total ja' leva o reajustamento; o par contaria em dobro
    _capa_campos(monkeypatch)
    exe, rea = _exe_e_rea(client_admin)
    r = _boletim_da_7a(client_admin, exe, valor="1.333.333,32")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: o aprovado digitado é o total da capa"}
    assert _atestos(rea) == []


@pytest.mark.parametrize("campo", ["acrescimos_centavos", "descontos_centavos"])
def test_capa_com_acrescimos_ou_descontos_nao_vai_ao_par(client_admin, monkeypatch, campo):
    # Sol, S3: o valor bruto do par nao seria conferido por ninguem
    _capa_campos(monkeypatch, **{campo: 1_500_01})
    exe, rea = _exe_e_rea(client_admin)
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: a capa traz acréscimos ou descontos"}
    assert _atestos(rea) == []


def test_reajustamento_zero_na_capa_nao_vira_glosa_total_no_par(client_admin, monkeypatch):
    # revisor, R4
    _capa_campos(monkeypatch, reajuste_centavos=0, total_centavos=1_234_567_89)
    exe, rea = _exe_e_rea(client_admin)
    r = _boletim_da_7a(client_admin, exe)
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: a capa não traz o valor dele"}
    assert _atestos(rea) == []


def test_par_com_numero_e_data_diferentes_da_capa_fica_manual(client_admin, monkeypatch):
    # code-review: `aceito` so' com o nº e a data digitados iguais aos da capa (regra da #290)
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    r = _registrar_boletim(client_admin, exe, valor="1.234.567,89", data="2026-04-10", numero="SMO 7/2026")
    assert r.status_code == 201, r.text
    assert r.json()["par"]["aprovado_centavos"] == 98_765_43
    assert _atestos(rea)[0]["origem"] == "manual"


def test_capa_sem_numero_ou_par_com_outro_numero_no_orgao_nao_vai_ao_par(client_admin, monkeypatch):
    from app import db, leitura_smo
    campos = {"numero": 7, "situacao": "APROVADA", "data_realizacao": "2026-04-14", "valor_centavos": 1_234_567_89,
              "reajuste_centavos": 98_765_43}
    monkeypatch.setattr(leitura_smo, "ler_pdf_texto", lambda pdf: {"ok": True, "motivo": None, "faltando": [],
                                                                   "avisos": [], "campos": dict(campos)})
    cid = _contrato(client_admin)
    exe = _inserir_medicao(cid, 7, "execucao", "planilha_enviada", 1_234_567_89)
    rea = _inserir_medicao(cid, 7, "reajuste", "planilha_enviada", 90_000_00)
    conn = db.get_conn()
    conn.execute("UPDATE medicoes SET numero_orgao=8 WHERE id=?", (rea,)); conn.commit(); conn.close()
    r = _boletim_da_7a(client_admin, exe)
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: a capa é da 7ª medição"}
    del campos["numero"]
    r = _boletim_da_7a(client_admin, exe, observacao="outra")
    assert r.status_code == 201, r.text
    assert r.json()["par"] == {"motivo": "Reajuste nº 7 sem boletim: a capa não traz o nº da medição"}
    assert _atestos(rea) == []


def test_boletim_com_par_diretoria_403_e_engenharia_registra_nos_dois(client_admin, monkeypatch):
    from app import auth, db
    exe, rea = _par_da_7a(client_admin, monkeypatch)
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert _boletim_da_7a(client_admin, exe).status_code == 403
    assert _atestos(exe) == [] and _atestos(rea) == []
    _entrar(client_admin, "eng@lotufo.com")
    assert _boletim_da_7a(client_admin, exe).status_code == 201
    assert len(_atestos(exe)) == 1 and len(_atestos(rea)) == 1


def test_linha_do_tempo_mostra_o_boletim_com_pedido_aprovado_e_diferenca(client_admin):
    mid = _planilha_enviada(client_admin)
    r = _registrar_boletim(client_admin, mid, meio="smo")
    aid = r.json()["id"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    [ev] = [e for e in d["edicoes_valor"] if e["texto"].startswith("Boletim")]
    assert ev["texto"] == ("Boletim nº SMO 14/2026 (SMO) de 10/08/2026: aprovado R$ 12.000,01, pedido R$ 12.345,67, "
                           "diferença -R$ 345,66 por Admin")
    assert ev["boletim_id"] == aid
    assert not any(e["texto"].startswith("Atestado definido") for e in d["edicoes_valor"])
    # a lista da obra (que a pagina da medicao le) traz os boletins
    [m] = [x for x in client_admin.get(f"/api/contratos/{d['contrato_id']}/medicoes").json() if x["id"] == mid]
    assert [b["id"] for b in m["boletins"]] == [aid]


def test_pedido_da_linha_do_boletim_e_o_do_dia_do_registro(client_admin):
    # gate Sol, rodada 1: a prevista sem pedido recebe o boletim; o pedido posto depois nao reescreve a linha antiga
    mid = _medicao(client_admin, _contrato(client_admin))
    assert _registrar_boletim(client_admin, mid).status_code == 201
    assert client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "12.000,01"}).status_code == 200
    [ev] = [e for e in _eventos(client_admin, mid) if e.startswith("Boletim")]
    assert ev == "Boletim nº SMO 14/2026 de 10/08/2026: aprovado R$ 12.000,01 por Admin"
    # com pedido no registro, ele fica congelado no evento (centavo impar)
    mid2 = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid2).status_code == 201
    assert _atestos(mid2)[0]["pedido_centavos"] == 12_345_67


def test_boletim_registrado_depois_da_assinatura_aparece_antes_dela(client_admin):
    # revisor, rodada 1: boletim de 10/08 assinado em 12/08 e registrado hoje vem antes da assinatura
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    assert client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-08-12"}).status_code == 201
    textos = _eventos(client_admin, mid)
    i_bol = next(i for i, t in enumerate(textos) if t.startswith("Boletim nº"))
    i_ass = next(i for i, t in enumerate(textos) if t.startswith("Boletim assinado"))
    assert i_bol < i_ass


def test_assinatura_exige_boletim_e_nao_vem_antes_dele(client_admin):
    # gate Sol, rodada 1: a trava nao e' so' da tela
    mid = _medicao(client_admin, _contrato(client_admin))
    r = client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-10-01"})
    assert r.status_code == 422 and r.json()["detail"] == "Registre o boletim do órgão antes da assinatura"
    assert _registrar_boletim(client_admin, mid).status_code == 201          # boletim de 10/08/2026
    r = client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-08-09"})
    assert r.status_code == 422 and r.json()["detail"] == (
        "A data da assinatura não pode ser anterior à do boletim (10/08/2026)")
    assert client_admin.post(f"/api/medicoes/{mid}/assinatura", json={"data": "2026-08-10"}).status_code == 201


def test_envio_por_fora_poe_em_planilha_enviada_com_origem_externo_e_data(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    r = _enviar_por_fora(client_admin, mid, enviado_em="20260803", numero_protocolo="")
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["planilha_enviada_em"], d["planilha_envio_origem"]) == (
        "planilha_enviada", "2026-08-03", "externo")
    # o pedido congela no envio (centavo impar: 12.345,67) pelo estado, como no envio pelo sistema; `congelada` fica 0
    # porque ele tambem congela o valor original do contrato, e isso e' do protocolo da nota (gate Sol, PR #382)
    assert d["congelada"] == 0 and d["valor_protocolado_centavos"] == 12_345_67
    assert d["protocolos"] == []      # sem nº do protocolo, nada em medicao_protocolos ainda
    assert _eventos(client_admin, mid) == ["Planilha/carta enviada por fora em 03/08/2026 (E-mail ao protocolo) por Admin"]
    # #568: a planilha/carta tambem conta na linha do tempo. #1079: registrada (hoje) depois do envio por fora (03/08),
    # ela nao foi gerada aqui: "registrada (envio feito por fora)", no dia do envio e antes dele
    tempo_ = client_admin.get(f"/api/medicoes/{mid}").json()["edicoes_valor"]
    textos = [e["texto"] for e in tempo_]
    assert "Planilha/carta registrada por Admin (envio feito por fora)" in textos
    assert not any("gerada" in t for t in textos)
    assert [e["data"] for e in tempo_ if "registrada" in e["texto"]] == ["2026-08-03"]
    assert textos.index("Planilha/carta registrada por Admin (envio feito por fora)") < textos.index(
        "Planilha/carta enviada por fora em 03/08/2026 (E-mail ao protocolo) por Admin")
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1,01"})
    assert r.status_code == 422
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] == 12_345_67


def test_envio_por_fora_nao_congela_o_valor_original_do_contrato(client_admin):
    """Gate Sol (PR #382): depois do envio por fora o contrato ainda aceita a correcao do valor original."""
    from app import contratos, db
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    conn = db.get_conn()
    try:
        assert conn.execute("SELECT 1 FROM medicoes WHERE contrato_id=? AND congelada=1", (cid,)).fetchone() is None
        contratos.atualizar(conn, 1, cid, {"valor_original_centavos": 100_000_01})
        assert contratos.vigente(conn, cid)["valor_original_centavos"] == 100_000_01
    finally:
        conn.close()


def test_envio_por_fora_recusa_a_versao_reservada_pelo_sistema(client_admin):
    """Gate Sol (PR #382): com o e-mail da versao saindo pelo sistema (reserva ativa), o registro por fora recusa."""
    from app import db
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    pid = client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"][0]["id"]
    conn = db.get_conn()
    conn.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, envio_reservado_por) "
                 "VALUES (?,?,datetime('now'),1)", (mid, pid))
    conn.commit()
    conn.close()
    r = _enviar_por_fora(client_admin, mid)
    assert r.status_code == 422 and re.match(CEDO_PARA_REGISTRAR, r.json()["detail"]), r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["planilha_enviada_em"]) == ("planilha_gerada", None)


def test_saldo_da_planilha_fica_fora_do_aditivo_de_reajuste(client_admin):
    """Revisor (PR #382): o saldo da planilha/carta e' o da execucao, como o do painel (#262)."""
    from app import db, paineis
    cid = _contrato(client_admin)
    conn = db.get_conn()
    conn.execute("INSERT INTO aditivos (contrato_id, tipo, delta_valor_centavos, status, data_assinatura, natureza) "
                 "VALUES (?, 'valor', 10_000_01, 'assinado', '2026-03-01', 'reajuste')", (cid,))
    conn.commit()
    painel = paineis.saldo(conn, cid)
    conn.close()
    s = client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao").json()
    assert s["vigente_centavos"] == 110_000_01 == painel["vigente_centavos"]
    assert s["saldo_centavos"] == 100_000_00 == painel["saldo_centavos"]


def test_envio_por_fora_com_eml_guarda_a_evidencia(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    r = _enviar_por_fora(client_admin, mid, eml=EML_PLANILHA)
    assert r.status_code == 201, r.text
    docs = client_admin.get(f"/api/medicoes/{mid}").json()["documentos"]
    assert [(x["tipo_doc"], x["nome"]) for x in docs] == [("evidencia_orgao", "envio.eml")]
    assert len(_evidencias()) == 1


@pytest.mark.parametrize("eml", [
    EML_PLANILHA.replace(b"From: Engenharia <engenharia@exemplo.com.br>\r\n", b""),   # sem From
    EML_PLANILHA.replace(b"Date: Mon, 03 Aug 2026 10:00:00 -0400\r\n", b""),         # sem Date
    EML_PLANILHA.replace(b"Date: Mon, 03 Aug 2026 10:00:00 -0400", b"Date: ontem"),   # Date invalida
    b"From: x\nDate: y\n\nqualquer coisa",
])
def test_eml_sem_from_ou_date_e_recusado_em_portugues(client_admin, eml):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    r = _enviar_por_fora(client_admin, mid, eml=eml)
    assert r.status_code == 422
    assert r.json()["detail"].startswith("O arquivo não é um e-mail salvo (.eml)")
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["planilha_enviada_em"], d["congelada"]) == ("planilha_gerada", None, 0)
    assert _evidencias() == [] and _eventos(client_admin, mid) == []


def test_envio_por_fora_repetido_e_recusado_e_nao_duplica(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    r = _enviar_por_fora(client_admin, mid, enviado_em="2026-08-04")
    assert r.status_code == 422 and "já foi enviada" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["planilha_enviada_em"] == "2026-08-03"
    assert len(_auditoria("medicao.planilha_envio")) == 1


def test_dois_envios_por_fora_simultaneos_um_passa(client_admin, monkeypatch):
    """Regra da casa para envio: dois POST simultaneos = um registro so'. Os dois passam da 1a conferencia (a
    barreira os segura na conferencia do .eml, antes da transacao); a 2a conferencia, sob o lock, recusa o outro."""
    import threading
    from app import notas_envio
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    conferir, largada = notas_envio._e_email, threading.Barrier(2)

    def conferir_junto(dados):
        largada.wait(timeout=10)
        return conferir(dados)
    monkeypatch.setattr(notas_envio, "_e_email", conferir_junto)
    respostas = []
    ts = [threading.Thread(target=lambda: respostas.append(_enviar_por_fora(client_admin, mid, eml=EML_PLANILHA)))
          for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [201, 422], [r.text for r in respostas]
    assert len(_auditoria("medicao.planilha_envio")) == 1
    assert len(client_admin.get(f"/api/medicoes/{mid}").json()["documentos"]) == 1


def test_revisao_tambem_e_enviada_por_fora_e_o_pedido_fica_o_da_primeira(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "11.111,11",
                                "motivo": "Rev01 pedida pela supervisora"})
    assert r.status_code == 201, r.text
    r = _enviar_por_fora(client_admin, mid, enviado_em="2026-08-10", meio="Entregue no protocolo do órgão")
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["planilha_enviada_em"], d["valor_protocolado_centavos"]) == (
        "planilha_enviada", "2026-08-03", 12_345_67)
    assert _eventos(client_admin, mid)[-1] == (
        "Versão 2 da planilha/carta enviada por fora em 10/08/2026 (Entregue no protocolo do órgão) por Admin")
    # a mesma versao de novo, nao
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-08-11").status_code == 422


def test_revisao_registrada_por_engano_sai_da_vez_e_o_boletim_do_orgao_entra(client_admin):
    """A revisao que nao foi ao orgao se descarta com motivo: entra uma versao igual a' que ele tem, ja' contada como enviada,
    e nada se apaga. Dois cliques ao mesmo tempo descartam uma vez."""
    import threading
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    voltar = lambda versao, motivo="a planilha era de outra obra": client_admin.post(f"/api/medicoes/{mid}/planilhas/voltar",
                                                                                      json={"versao": versao, "motivo": motivo})
    assert voltar(1).status_code == 422                                    # nada foi ao orgao: revisa-se
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    assert "Não há revisão por enviar" in voltar(1).json()["detail"]
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("engano"), data={
        "motivo": "revisao errada", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "99.000,01"})
    assert r.json()["versao"] == 2
    assert _registrar_boletim(client_admin, mid).status_code == 422
    assert "motivo" in voltar(2, "curto").json()["detail"]
    assert voltar(3).status_code == 409                                    # a tela mostrava outra versao
    largada, respostas = threading.Barrier(2), []

    def junto():
        largada.wait(timeout=30)
        respostas.append(voltar(2).status_code)
    ts = [threading.Thread(target=junto) for _ in range(2)]
    [t.start() for t in ts]
    [t.join(timeout=60) for t in ts]
    assert sorted(respostas) == [201, 422]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert [(p["versao"], p["valor_pedido_centavos"], p["volta_a"]) for p in d["planilhas"]] == [
        (1, 12_345_67, None), (2, 99_000_01, None), (3, 12_345_67, 1)]
    assert d["planilhas"][2]["sha256_planilha"] == d["planilhas"][0]["sha256_planilha"]
    assert not d["envio_planilha"]["disponivel"] and [e["versao"] for e in d["envio_planilha"]["envios"]] == [1]
    assert _enviar_por_fora(client_admin, mid).status_code == 422           # a que o orgao ja' tem nao vai de novo
    lista = client_admin.get(f"/api/contratos/{cid}/medicoes").json()[0]
    assert any(e["texto"].startswith("Revisão 2 da planilha/carta descartada, sem ter ido ao órgão") for e in lista["edicoes_valor"])
    assert _registrar_boletim(client_admin, mid).status_code == 201


def test_registro_do_envio_da_revisao_que_um_colega_descartou(client_admin):
    """Uma pessoa mandou a revisao por fora e, antes de registrar, outra a descartou. O registro diz quem descartou, quando e
    por que; confirmado, a revisao que foi ao orgao volta a ser a da medicao. Dois cliques ao mesmo tempo registram um."""
    import threading
    cl = client_admin
    cid = _contrato(cl)
    mid = _nova_planilha(cl, cid).json()["medicao_id"]
    assert _enviar_por_fora(cl, mid).status_code == 201
    assert cl.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("revisao"), data={
        "motivo": "fiscal pediu", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "20.000,01"}).status_code == 201
    assert cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": 2, "motivo": "achei que era engano"}).status_code == 201

    r = _enviar_por_fora(cl, mid, enviado_em="2026-08-06", versao=2)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "VERSAO_DESCARTADA"
    assert "A versão 2 foi descartada por Admin em " in r.json()["detail"]["mensagem"] and "(achei que era engano)" in r.json()["detail"]["mensagem"]
    assert [e["versao"] for e in cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["envios"]] == [1]

    largada, respostas = threading.Barrier(2), []

    def junto():
        largada.wait(timeout=30)
        respostas.append(_enviar_por_fora(cl, mid, enviado_em="2026-08-06", versao=2, descartada_vista="true"))
    ts = [threading.Thread(target=junto) for _ in range(2)]
    [t.start() for t in ts]
    [t.join(timeout=60) for t in ts]
    assert sorted(x.status_code for x in respostas) == [201, 422]
    [r] = [x.json() for x in respostas if x.status_code == 201]
    assert (r["versao"], r["versao_por_enviar"], r["desfaz"], r["repetida"]["versao"]) == (2, None, False, 4)
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert [(p["versao"], p["valor_pedido_centavos"], p["volta_a"]) for p in d["planilhas"]] == [
        (1, 12_345_67, None), (2, 20_000_01, None), (3, 12_345_67, 1), (4, 20_000_01, 2)]
    assert [e["versao"] for e in d["envio_planilha"]["envios"]] == [1, 2]
    textos = [e["texto"] for e in cl.get(f"/api/contratos/{cid}/medicoes").json()[0]["edicoes_valor"]]
    assert any("enviada por fora em 06/08/2026" in t for t in textos)
    assert any(t.startswith("Revisão 2 da planilha/carta descartada (") for t in textos) and not any("sem ter ido ao órgão" in t for t in textos)
    assert cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer", json={"envio_auditoria_id": r["envio_auditoria_id"]}).status_code == 409
    assert _registrar_boletim(cl, mid).status_code == 201


def test_registro_da_revisao_descartada_com_outra_ja_por_enviar(client_admin):
    """Com uma revisao nova registrada depois do descarte, a que falta enviar continua sendo ela."""
    cl = client_admin
    mid = _nova_planilha(cl, _contrato(cl)).json()["medicao_id"]
    assert _enviar_por_fora(cl, mid).status_code == 201
    revisar = lambda nome, valor: cl.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha(nome), data={
        "motivo": "fiscal pediu", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": valor}).status_code
    assert revisar("uma", "20.000,01") == 201
    assert cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": 2, "motivo": "achei que era engano"}).status_code == 201
    assert revisar("outra", "30.000,01") == 201
    r = _enviar_por_fora(cl, mid, enviado_em="2026-08-06", versao=2, descartada_vista="true")
    assert (r.status_code, r.json()["versao_por_enviar"], r.json()["repetida"], r.json()["desfaz"]) == (201, 4, None, True)


def test_revisao_enviada_antes_do_primeiro_envio_e_recusada(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-08-10").status_code == 201
    client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                      data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "11.111,11",
                            "motivo": "Rev01"})
    r = _enviar_por_fora(client_admin, mid, enviado_em="2026-08-09")
    assert r.status_code == 422 and "anterior ao primeiro envio (10/08/2026)" in r.json()["detail"]


@pytest.mark.parametrize("estado", ["cancelada", "desistida"])
def test_planilha_enviada_ainda_se_cancela_ou_desiste(client_admin, estado):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": estado, "motivo": "enviada na obra errada"})
    assert r.status_code == 200, r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == estado


def test_envio_por_fora_recusas(client_admin):
    import datetime
    cid = _contrato(client_admin)
    sem_planilha = _medicao(client_admin, cid, numero=5)
    r = _enviar_por_fora(client_admin, sem_planilha)
    assert r.status_code == 422 and "planilha/carta" in r.json()["detail"]
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    futura = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
    assert _enviar_por_fora(client_admin, mid, enviado_em=futura).status_code == 422
    assert _enviar_por_fora(client_admin, mid, meio="   ").status_code == 422
    assert _enviar_por_fora(client_admin, mid, enviado_em="03/08/2026").status_code == 422
    assert client_admin.post("/api/medicoes/999999/planilhas/envio-externo",
                             data={"enviado_em": "2026-08-03", "meio": "x"}).status_code == 404
    _no_estado(mid, "boletim_recebido")
    assert _enviar_por_fora(client_admin, mid).status_code == 422
    assert client_admin.get(f"/api/medicoes/{mid}").json()["planilha_enviada_em"] is None


def _linhas_protocolo(mid):
    from app import db
    conn = db.get_conn()
    try:
        return [tuple(r) for r in conn.execute("SELECT etapa, data, numero_processo, origem FROM medicao_protocolos "
                                               "WHERE medicao_id=? ORDER BY id", (mid,))]
    finally:
        conn.close()


def test_numero_do_siga_vai_para_medicao_protocolos_como_da_planilha(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _numero_siga(client_admin, mid, "123.456/2026").status_code == 422      # antes do envio, nao
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    assert _numero_siga(client_admin, mid, "  ").status_code == 422
    r = _numero_siga(client_admin, mid, " 123.456/2026 ")
    assert r.status_code == 200, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "planilha_enviada"       # o nº do SIGA nao protocola a nota
    assert _linhas_protocolo(mid) == [("planilha", "2026-08-03", "123.456/2026", "manual")]
    # a linha do tempo da tela (medicao.ts) le `planilha_siga`; `protocolos` e' so' o da nota
    assert d["planilha_siga"] == {"data": "2026-08-03", "numero": "123.456/2026"} and d["protocolos"] == []
    # correcao: a mesma linha, com o antes e o depois na auditoria
    assert _numero_siga(client_admin, mid, "123.457/2026").status_code == 200
    assert client_admin.get(f"/api/medicoes/{mid}").json()["planilha_siga"]["numero"] == "123.457/2026"
    assert len(_linhas_protocolo(mid)) == 1
    import json
    assert [(json.loads(a or "null"), json.loads(b)) for a, b in _auditoria("medicao.numero_siga")] == [
        (None, {"numero_processo": "123.456/2026", "data": "2026-08-03"}),
        ({"numero_processo": "123.456/2026"}, {"numero_processo": "123.457/2026"})]
    assert _numero_siga(client_admin, mid, "123.457/2026").status_code == 422      # o mesmo de novo


def test_numero_do_siga_da_planilha_nao_conta_como_protocolo_nos_paineis(client_admin):
    """Revisor e gate Sol (rodada 1, C1): o nº do SIGA da planilha nao vira a data do protocolo da nota no Inicio,
    na diretoria nem na lista em andamento; depois do protocolo da nota, a data usada e' a da nota."""
    import datetime
    from app import avisos, db, diretoria, medicoes, resumo_medicoes
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]

    def protocolo_da_inicio(conn):
        # a data do protocolo que o protocolado da Inicio e o Resumo das medicoes leem (`resumo_medicoes`)
        comp = conn.execute("SELECT competencia FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
        return next(p for p in resumo_medicoes.partes_das_competencias(conn, [comp])[comp] if p["id"] == mid)["protocolado_em"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    conn = db.get_conn()
    try:
        agosto = datetime.date(2026, 8, 20)
        antes = avisos.resumo_mes(conn, agosto)
        assert _numero_siga(client_admin, mid, "123.456/2026").status_code == 200
        assert avisos.resumo_mes(conn, agosto) == antes and antes["valor_mes_centavos"] == 0
        assert protocolo_da_inicio(conn) is None
        assert next(m for m in diretoria._medicoes(conn) if m["id"] == mid)["protocolo_em"] is None
        assert next(m for m in medicoes.em_andamento(conn, contrato_id=cid) if m["id"] == mid)["protocolado_em"] is None
    finally:
        conn.close()
    _no_estado(mid, "nota_emitida")
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-09-15", "numero_processo": "777/2026"})
    assert r.status_code == 201, r.text
    conn = db.get_conn()
    try:
        setembro = avisos.resumo_mes(conn, datetime.date(2026, 9, 20))
        assert setembro["valor_mes_centavos"] == 12_345_67 and setembro["valor_mes_anterior_centavos"] == 0
        assert protocolo_da_inicio(conn) == "2026-09-15"
        assert next(m for m in diretoria._medicoes(conn) if m["id"] == mid)["protocolo_em"] == "2026-09-15"
    finally:
        conn.close()
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert [(p["data"], p["numero_processo"]) for p in d["protocolos"]] == [("2026-09-15", "777/2026")]
    assert d["planilha_siga"] == {"data": "2026-08-03", "numero": "123.456/2026"}


def test_numero_do_siga_vale_tambem_no_boletim_e_no_envio_pelo_sistema(client_admin):
    from app import db
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    # o envio pelo sistema (issue #282) grava as mesmas colunas com origem `sistema`
    conn = db.get_conn()
    try:
        conn.execute("UPDATE medicoes SET estado='boletim_recebido', planilha_enviada_em='2026-08-05', "
                     "planilha_envio_origem='sistema' WHERE id=?", (mid,))
        conn.commit()
    finally:
        conn.close()
    r = _numero_siga(client_admin, mid, "999/2026")
    assert r.status_code == 200, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "boletim_recebido"
    assert d["planilha_siga"] == {"data": "2026-08-05", "numero": "999/2026"}


def test_numero_do_siga_recusado_depois_do_protocolo_da_nota(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    _no_estado(mid, "protocolada")
    assert _numero_siga(client_admin, mid, "999/2026").status_code == 422
    assert _linhas_protocolo(mid) == []


def test_numero_do_protocolo_no_envio_por_fora_e_o_numero_do_siga(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, numero_protocolo="555/2026").status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["planilha_siga"] == {"data": "2026-08-03", "numero": "555/2026"}
    assert _eventos(client_admin, mid) == [
        "Planilha/carta enviada por fora em 03/08/2026 (E-mail ao protocolo, protocolo 555/2026) por Admin"]


def test_protocolo_da_revisao_nao_troca_o_numero_do_siga_ja_gravado(client_admin):
    """Revisor (rodada 1, A2): o nº do protocolo da Rev01 fica no evento do envio; o nº do SIGA gravado so' muda pela
    rota do nº do SIGA."""
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, numero_protocolo="555/2026").status_code == 201
    client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                      data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "11.111,11",
                            "motivo": "Rev01"})
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-08-10", numero_protocolo="777/2026").status_code == 201
    assert _linhas_protocolo(mid) == [("planilha", "2026-08-03", "555/2026", "manual")]
    assert _eventos(client_admin, mid)[-1] == (
        "Versão 2 da planilha/carta enviada por fora em 10/08/2026 (E-mail ao protocolo, protocolo 777/2026) por Admin")
    assert len(_auditoria("medicao.numero_siga")) == 1


def test_envio_por_fora_e_numero_do_siga_diretoria_recebe_403(client_admin):
    from app import auth, db
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert _enviar_por_fora(client_admin, mid).status_code == 403
    assert _numero_siga(client_admin, mid, "1").status_code == 403


# --- issue #490: medido por grupo da planilha de medicao -----------------------------------------------------

def _planilha_xlsx(cl, cid, valor, numero=1, competencia="2026-07"):
    from tests.test_leitura_planilha_medicao import planilha
    arquivos_ = {**_arquivos_planilha(f"oficio {numero}"), "planilha": ("planilha.xlsx", planilha(), XLSX)}
    return cl.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": numero, "competencia": competencia, "periodo_inicio": f"{competencia}-01",
        "periodo_fim": f"{competencia}-28", "valor": valor})


def test_grupos_sem_leitura(client_admin):
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    r = client_admin.get(f"/api/medicoes/{mid}/grupos")
    assert r.status_code == 200
    assert r.json() == {"situacao": "sem_leitura", "aviso": None, "leitura": None, "grupos": []}
    assert client_admin.get("/api/medicoes/999999/grupos").status_code == 404


def test_anexar_xlsx_registra_a_leitura_por_grupo(client_admin):
    from tests.test_leitura_planilha_medicao import TOTAL
    cid = _contrato(client_admin)
    r = _planilha_xlsx(client_admin, cid, "20.693,60")          # 50 centavos de diferenca: dentro de um real
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] == {"situacao": "lida", "aviso": None}
    mid = r.json()["medicao_id"]
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["situacao"] == "lida" and g["aviso"] is None
    assert g["leitura"]["total_centavos"] == TOTAL and g["leitura"]["versao"] == 1
    assert g["leitura"]["origem"] == "anexo" and g["leitura"]["grupo_por"] == "planilha"
    assert [x["nome"] for x in g["grupos"]] == ["ADMINISTRAÇÃO LOCAL", "TERRAPLENAGEM", "DRENAGEM"]
    terra = g["grupos"][1]
    assert (terra["valor_medido_centavos"], terra["valor_acumulado_centavos"]) == (2188_09, 4414_18)
    assert (terra["unidade"], terra["quantidade_medida"], terra["quantidade_acumulada"]) == ("m³", "220.25", "400.5")
    item = terra["itens"][0]
    assert {k: item[k] for k in ("item", "codigo", "unidade", "quantidade_contratada", "quantidade_medida",
                                 "preco_unitario_centavos")} == {
        "item": "2.1", "codigo": "4011", "unidade": "m³", "quantidade_contratada": "1000.5",
        "quantidade_medida": "120.25", "preco_unitario_centavos": 12_35}
    assert client_admin.get(f"/api/medicoes/{mid}").json()["leitura_planilha"]["situacao"] == "lida"


def test_soma_que_nao_bate_registra_a_medicao_e_avisa(client_admin):
    cid = _contrato(client_admin)
    r = _planilha_xlsx(client_admin, cid, "20.700,00")          # 6,90 acima da soma dos grupos
    assert r.status_code == 201, r.text
    aviso = r.json()["leitura_planilha"]["aviso"]
    assert aviso.startswith("Planilha não lida: diferença de R$ 6,90")
    mid = r.json()["medicao_id"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "planilha_gerada" and d["valor_protocolado_centavos"] == 20_700_00
    assert d["leitura_planilha"] == {"situacao": "recusada", "aviso": aviso}
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["situacao"] == "recusada" and g["aviso"] == aviso and g["grupos"] == []


def test_revisao_le_a_planilha_nova_e_a_mais_nova_vale(client_admin):
    from tests.test_leitura_planilha_medicao import planilha
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.700,00").json()["medicao_id"]        # recusada
    arquivos_ = {**_arquivos_planilha("oficio rev"), "planilha": ("planilha.xlsx", planilha(), XLSX)}
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=arquivos_, data={
        "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-28", "valor": "20.693,10", "motivo": "Rev01"})
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] == {"situacao": "lida", "aviso": None}
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["situacao"] == "lida" and g["leitura"]["versao"] == 2


def test_anexar_xlsx_sem_coluna_item_fica_lida_pelos_titulos(client_admin):
    """Issue #612: a aba de resumo so' com o codigo do servico (sem ITEM) e' lida, com os grupos pelos titulos."""
    from tests.test_leitura_planilha_medicao import TOTAL_SEM_ITEM, planilha_sem_item
    cid = _contrato(client_admin)
    arquivos_ = {**_arquivos_planilha("oficio sem item"), "planilha": ("planilha.xlsx", planilha_sem_item(), XLSX)}
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-28",
        "valor": "3.797,06"})
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] == {"situacao": "lida", "aviso": None}
    g = client_admin.get(f"/api/medicoes/{r.json()['medicao_id']}/grupos").json()
    assert g["situacao"] == "lida" and g["leitura"]["grupo_por"] == "planilha"
    assert g["leitura"]["total_centavos"] == TOTAL_SEM_ITEM
    assert [(x["nome"], x["valor_medido_centavos"]) for x in g["grupos"]] == [
        ("SERVIÇOS PRELIMINARES", 1700_56), ("PAVIMENTAÇÃO", 1296_23), ("Revestimento", 800_27)]
    prelim = g["grupos"][0]["itens"]
    assert [(i["item"], i["codigo"], i["valor_medido_centavos"]) for i in prelim] == [
        (None, "s/c", 500_55), (None, "s/c", 1200_01)]


def test_planilha_de_projeto_nao_e_lida(client_admin):
    from tests.test_leitura_planilha_medicao import planilha
    cid = _contrato(client_admin)
    arquivos_ = {**_arquivos_planilha("oficio projeto"), "planilha": ("planilha.xlsx", planilha(), XLSX)}
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": 1, "tipo": "projeto", "competencia": "2026-07", "periodo_inicio": "2026-07-01",
        "periodo_fim": "2026-07-28", "valor": "20.693,10"})
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] is None
    g = client_admin.get(f"/api/medicoes/{r.json()['medicao_id']}/grupos").json()
    assert g["situacao"] == "sem_leitura"


def test_grupos_exige_permissao_de_ver(client_admin, monkeypatch):
    from app import permissoes
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.693,10").json()["medicao_id"]
    monkeypatch.setitem(permissoes.PERFIS, "admin", frozenset({"editar_cadastros"}))
    r = client_admin.get(f"/api/medicoes/{mid}/grupos")
    assert r.status_code == 403 and "ver_paineis" in r.json()["detail"]
    client_admin.cookies.clear()
    assert client_admin.get(f"/api/medicoes/{mid}/grupos").status_code in (401, 403)


def test_revisao_em_pdf_deixa_a_medicao_sem_leitura(client_admin):
    """A leitura vale para a versao vigente: a revisao com a planilha em PDF tira o aviso e os grupos da anterior."""
    from tests.conftest import _pdf_com_texto
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.700,00").json()["medicao_id"]        # recusada na versao 1
    arquivos_ = {**_arquivos_planilha("oficio rev pdf"),
                 "planilha": ("planilha.pdf", _pdf_com_texto("planilha rev"), "application/pdf")}
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=arquivos_, data={
        "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-28", "valor": "20.693,10", "motivo": "Rev01"})
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] is None
    assert client_admin.get(f"/api/medicoes/{mid}").json()["leitura_planilha"] == {"situacao": "sem_leitura",
                                                                                   "aviso": None}
    assert client_admin.get(f"/api/medicoes/{mid}/grupos").json()["grupos"] == []


def test_revisao_depois_do_envio_confere_com_o_pedido_da_revisao(client_admin):
    """Revisor R1: depois do envio o pedido da medicao fica congelado; a planilha da revisao confere com o pedido
    da propria versao, nao com o congelado (senao seria recusada para sempre)."""
    from tests.test_leitura_planilha_medicao import planilha
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.700,00").json()["medicao_id"]        # recusada na versao 1
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    arquivos_ = {**_arquivos_planilha("oficio rev envio"), "planilha": ("planilha.xlsx", planilha(), XLSX)}
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=arquivos_, data={
        "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-28", "valor": "20.693,10", "motivo": "Rev01"})
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] == 20_700_00                   # o pedido congelado no envio fica
    assert r.json()["leitura_planilha"] == {"situacao": "lida", "aviso": None}
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["leitura"]["versao"] == 2 and g["leitura"]["pedido_centavos"] == 20_693_10


def test_anexo_agrupa_pelo_cadastro_de_custo(client_admin):
    """Sol S2: o anexo grava a leitura pelos grupos do cadastro de custo da obra (#489)."""
    import json

    from app import db
    cid = _contrato(client_admin)
    conn = db.get_conn()
    conn.execute("INSERT INTO custo_grupos (contrato_id, ordem, nome, tarefas, itens_planilha) VALUES (?,1,?,?,?)",
                 (cid, "Drenagem", json.dumps(["001"]), json.dumps(["3."])))
    conn.commit()
    conn.close()
    mid = _planilha_xlsx(client_admin, cid, "20.693,10").json()["medicao_id"]
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["leitura"]["grupo_por"] == "cadastro"
    assert [x["nome"] for x in g["grupos"]] == ["Drenagem", "outros"]


def test_falha_inesperada_na_leitura_fica_gravada_e_avisa(client_admin, monkeypatch):
    """Sol S5: erro que nao e' recusa da planilha nao some: fica gravado como falha e a tela avisa."""
    from app import medicao_grupos

    def explode(*a, **k):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(medicao_grupos, "ler_e_registrar", explode)
    cid = _contrato(client_admin)
    r = _planilha_xlsx(client_admin, cid, "20.693,10")
    assert r.status_code == 201, r.text
    assert r.json()["leitura_planilha"] == {"situacao": "falhou", "aviso": "Planilha não lida: falha inesperada na leitura"}
    mid = r.json()["medicao_id"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["leitura_planilha"]["situacao"] == "falhou"


def test_falha_que_nem_grava_sobe(client_admin, monkeypatch):
    """Sol S5: se nem a falha grava, o erro sobe (nao vira um aviso que a consulta seguinte desmente)."""
    from app import medicao_grupos

    def explode(*a, **k):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(medicao_grupos, "ler_e_registrar", explode)
    monkeypatch.setattr(medicao_grupos, "registrar_falha", explode)
    cid = _contrato(client_admin)
    with pytest.raises(RuntimeError, match="locked"):
        _planilha_xlsx(client_admin, cid, "20.693,10")


def test_falha_depois_de_leitura_valida_nao_a_desfaz(client_admin):
    """Sol S4 (rodada 2): uma falha operacional posterior, no mesmo contexto, nao troca a leitura valida por
    "planilha não lida"; a falha fica gravada com o pedido e o cadastro tentados."""
    from app import db, medicao_grupos
    from tests.test_leitura_planilha_medicao import planilha
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.693,10").json()["medicao_id"]
    conn = db.get_conn()
    try:
        medicao_grupos.registrar_falha(conn, None, mid, 1, planilha())
        falha = conn.execute("SELECT pedido_centavos FROM medicao_grupos WHERE situacao='falhou'").fetchone()
        assert falha["pedido_centavos"] == 20_693_10
    finally:
        conn.close()
    assert client_admin.get(f"/api/medicoes/{mid}").json()["leitura_planilha"] == {"situacao": "lida", "aviso": None}
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert g["situacao"] == "lida" and len(g["grupos"]) == 3


def test_grupos_sai_de_um_retrato_so(client_admin, monkeypatch):
    """Issue #501: a revisao V2 gravada no meio da consulta nao mistura a situacao de V2 com os grupos de V1. A
    resposta sai inteira de um retrato: o de antes da V2 (a lida de V1) ou o de depois (sem leitura, sem grupos)."""
    from app import db, medicao_grupos
    cid = _contrato(client_admin)
    mid = _planilha_xlsx(client_admin, cid, "20.693,10").json()["medicao_id"]
    antes = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert antes["situacao"] == "lida" and len(antes["grupos"]) == 3
    sem_leitura = {"situacao": "sem_leitura", "aviso": None, "leitura": None, "grupos": []}

    original = medicao_grupos._filtro_vigente
    gravou = []

    def filtro_e_revisao_no_meio(conn, medicao_id):
        filtro = original(conn, medicao_id)
        if not gravou:                      # outra requisicao grava a revisao V2 (PDF, sem leitura) logo depois
            outra = db.get_conn()
            try:
                outra.execute(
                    "INSERT INTO medicao_planilhas (medicao_id, versao, valor_pedido_centavos, "
                    "acumulado_anterior_centavos, origem, motivo) VALUES (?, 2, 2069310, 0, 'manual', 'Rev01')",
                    (medicao_id,))
                outra.commit()
            finally:
                outra.close()
            gravou.append(True)
        return filtro

    monkeypatch.setattr(medicao_grupos, "_filtro_vigente", filtro_e_revisao_no_meio)
    g = client_admin.get(f"/api/medicoes/{mid}/grupos").json()
    assert gravou
    assert g == antes                       # o retrato e' o da primeira consulta: a V2 entrou depois dele
    assert client_admin.get(f"/api/medicoes/{mid}/grupos").json() == sem_leitura     # a seguinte ja' ve a V2
    assert client_admin.get(f"/api/medicoes/{mid}").json()["leitura_planilha"] == {"situacao": "sem_leitura",
                                                                                   "aviso": None}


def test_retrato_de_leitura_nao_deixa_transacao_aberta():
    """Issue #501: `db.leitura` fecha a transacao que abriu (a mutacao seguinte na mesma conexao entra) e, dentro de
    uma transacao ja' aberta, nao abre nem fecha outra."""
    import sqlite3

    from app import db
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE t (x INTEGER)")
    conn.commit()
    with db.leitura(conn):
        assert conn.in_transaction
        conn.execute("SELECT * FROM t").fetchall()
    assert not conn.in_transaction
    with db.mutacao(conn):
        conn.execute("INSERT INTO t VALUES (1)")
        with db.leitura(conn):
            assert conn.execute("SELECT count(*) FROM t").fetchone()[0] == 1
        assert conn.in_transaction
    assert conn.execute("SELECT count(*) FROM t").fetchone()[0] == 1
    with pytest.raises(sqlite3.OperationalError, match="no such table"):
        with db.leitura(conn):
            conn.execute("SELECT * FROM nao_existe")
    assert not conn.in_transaction


# --- issue #508: pagina da obra em medicao (passo 2, "com o orgao ha N dias uteis", e o medidor do pacote) ----------

def test_dias_uteis_no_orgao_so_com_a_planilha_enviada(client_admin, monkeypatch):
    import datetime
    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 11, 9))
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["dias_uteis_no_orgao"] is None   # so' gerada
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-11-05").status_code == 201
    # quinta 05/11 ate' segunda 09/11: quinta e sexta (sabado e domingo nao contam)
    assert client_admin.get(f"/api/medicoes/{mid}").json()["dias_uteis_no_orgao"] == 2
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json()[0]["dias_uteis_no_orgao"] == 2
    _no_estado(mid, "boletim_recebido")     # o orgao respondeu: a contagem para
    assert client_admin.get(f"/api/medicoes/{mid}").json()["dias_uteis_no_orgao"] is None


def test_dias_e_data_no_orgao_partem_do_envio_mais_recente(client_admin, monkeypatch):
    """Gate Sol (PR #553): revisao enviada (por fora, aqui) recomeca a data do envio e a contagem; o 1o envio continua
    em `planilha_enviada_em`."""
    import datetime
    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 11, 9))
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-10-01").status_code == 201
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("revisao 1"),
                          data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.000,00",
                                "motivo": "orgao pediu ajuste"})
    assert r.status_code == 201, r.text
    # revisao registrada e ainda nao enviada: a medicao continua com o orgao desde o 1o envio
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["planilha_ultimo_envio_em"] == "2026-10-01" and d["dias_uteis_no_orgao"] > 20
    assert _enviar_por_fora(client_admin, mid, enviado_em="2026-11-05").status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["planilha_enviada_em"] == "2026-10-01"
    assert d["planilha_ultimo_envio_em"] == "2026-11-05" and d["dias_uteis_no_orgao"] == 2
    lista = client_admin.get(f"/api/contratos/{cid}/medicoes").json()[0]
    assert lista["planilha_ultimo_envio_em"] == "2026-11-05" and lista["dias_uteis_no_orgao"] == 2


def test_pacote_da_planilha_tem_o_tamanho_da_carta_da_planilha_e_o_limite(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    p = client_admin.get(f"/api/medicoes/{mid}").json()["pacote_planilha"]
    enviados = _arquivos_planilha("oficio 1 2026-07-01")
    assert p["carta"] == len(enviados["oficio"][1]) and p["planilha"] == len(enviados["planilha"][1])
    assert p["total"] == p["carta"] + p["planilha"] and p["limite"] == 25 * 1024 * 1024


def test_pacote_da_planilha_vazio_sem_planilha(client_admin):
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    assert client_admin.get(f"/api/medicoes/{mid}").json()["pacote_planilha"] is None


def test_lista_e_detalhe_lidos_de_um_retrato_so(client_admin, monkeypatch):
    """Issue #559: a lista (com os dados complementares) e o detalhe montam-se dentro de `db.leitura`."""
    from app import api_medicoes
    cid = _contrato(client_admin)
    mid = _medicao(client_admin, cid)
    visto = []
    envio = api_medicoes._envio_ao_orgao
    monkeypatch.setattr(api_medicoes, "_envio_ao_orgao", lambda c, m: (visto.append(c.in_transaction), envio(c, m))[1])
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").status_code == 200
    assert visto == [True]
    visto.clear()
    assert client_admin.get(f"/api/medicoes/{mid}").status_code == 200
    assert visto == [True]


# --- issue #288: "Aceitar a diferença" do boletim abaixo do pedido ------------------------------------------------

def test_aceitar_a_diferenca_engenharia_aceita_diretoria_so_le(client_admin):
    from app import auth, db
    mid = _planilha_enviada(client_admin)                          # pedido R$ 12.345,67
    assert _registrar_boletim(client_admin, mid, valor="12.000,01").status_code == 201
    corpo = {"justificativa": "glosa de itens não executados"}
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")
    assert client_admin.post(f"/api/medicoes/{mid}/diferenca-aceita", json=corpo).status_code == 403
    assert client_admin.get(f"/api/medicoes/{mid}").json()["diferenca_aceita"] is None
    _entrar(client_admin, "eng@lotufo.com")
    assert client_admin.post(f"/api/medicoes/{mid}/diferenca-aceita", json={"justificativa": " "}).status_code == 422
    assert client_admin.post(f"/api/medicoes/{mid}/diferenca-aceita", json=corpo).status_code == 201
    r = client_admin.post(f"/api/medicoes/{mid}/diferenca-aceita", json=corpo)
    assert (r.status_code, r.json()["detail"]) == (422, "A diferença deste boletim já foi aceita")
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["diferenca_aceita"]["justificativa"], d["diferenca_aceita"]["usuario"],
            d["diferenca_aceita"]["diferenca_centavos"]) == ("glosa de itens não executados", "Eng", -345_66)
    lista = client_admin.get(f"/api/contratos/{d['contrato_id']}/medicoes").json()
    assert lista[0]["diferenca_aceita"]["atesto_id"] == d["diferenca_aceita"]["atesto_id"]
    assert client_admin.post("/api/medicoes/999999/diferenca-aceita", json=corpo).status_code == 404


# --- issue #276: medicao de reajuste sugere o valor e grava data-base e ciclo ----------------------------------------

def _datas_base(cid, *bases):
    from app import db
    conn = db.get_conn()
    try:
        for mes, aplica_a in bases:
            conn.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice, aplica_a) VALUES (?,?,'INCC',?)",
                         (cid, mes, aplica_a))
        conn.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, "
                     "valor_previsto_centavos, origem) VALUES (?, ?, 2026, '2026-07', 4_321_09, 'manual')",
                     (cid, bases[0][0]))
        conn.commit()
    finally:
        conn.close()


def test_sugestao_do_reajuste_pela_rota(client_admin):
    cid = _contrato(client_admin)
    _datas_base(cid, ("2024-06", ""))
    r = client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params={"competencia": "2026-07"})
    assert r.status_code == 200, r.text
    assert r.json() == {"competencia": "2026-07", "data_base_mes": "2024-06", "data_base_digitavel": False, "bases": [
        {"data_base_mes": "2024-06", "aplica_a": "", "ciclo": 2026, "valor_centavos": 4_321_09, "origem": "manual",
         "origem_texto": "previsto", "aviso": None, "tem_previsao": True, "ciclos_em_conflito": [],
         "ja_pedido_em": []}]}
    assert client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao",
                            params={"competencia": "2026-13"}).status_code == 422


def test_sugestao_com_o_numero_esconde_o_reajuste_que_ja_nao_recebe(client_admin):
    """Code-review da #276: o campo vem preenchido sozinho; se a de reajuste do nº da planilha/carta ja' passou de
    prevista, a sugestao volta sem base (o campo some) para a planilha de execucao nao ser recusada sem a pessoa ver."""
    from app import db
    cid = _contrato(client_admin)
    _datas_base(cid, ("2024-06", ""))
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 3, "tipo": "reajuste", "competencia": "2026-07"}).json()["id"]
    q = {"competencia": "2026-07", "numero": 3}
    assert len(client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params=q).json()["bases"]) == 1
    conn = db.get_conn()
    try:
        conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (mid,)); conn.commit()
    finally:
        conn.close()
    s = client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params=q).json()
    assert (s["bases"], s["data_base_mes"]) == ([], None)
    assert len(client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao",
                                params={**q, "numero": 4}).json()["bases"]) == 1


def test_medicao_manual_de_reajuste_grava_pedido_data_base_e_ciclo(client_admin):
    cid = _contrato(client_admin)
    _datas_base(cid, ("2024-06", ""))
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 5, "tipo": "reajuste", "competencia": "2026-07", "valor": "4.321,09"})
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{r.json()['id']}").json()
    assert (d["estado"], d["valor_protocolado_centavos"], d["data_base_mes"], d["ciclo"]) == (
        "prevista", 4_321_09, "2024-06", 2026)
    # sem valor: a medicao nasce sem pedido, mas com a data-base e o ciclo
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 6, "tipo": "reajuste", "competencia": "2026-08", "valor": ""})
    d = client_admin.get(f"/api/medicoes/{r.json()['id']}").json()
    assert (d["valor_protocolado_centavos"], d["data_base_mes"], d["ciclo"]) == (None, "2024-06", 2026)


def test_medicao_manual_de_reajuste_com_duas_bases_exige_a_escolha(client_admin):
    cid = _contrato(client_admin)
    _datas_base(cid, ("2024-04", "itens SICRO"), ("2024-06", ""))
    corpo = {"numero": 1, "tipo": "reajuste", "competencia": "2026-05"}
    r = client_admin.post(f"/api/contratos/{cid}/medicoes", json=corpo)
    assert r.status_code == 422 and r.json()["detail"] == "Escolha a data-base do reajuste"
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json() == []
    r = client_admin.post(f"/api/contratos/{cid}/medicoes", json={**corpo, "data_base_mes": "2024-06"})
    d = client_admin.get(f"/api/medicoes/{r.json()['id']}").json()
    assert (d["data_base_mes"], d["ciclo"]) == ("2024-06", 2025)


def test_valor_na_criacao_so_na_medicao_de_reajuste(client_admin):
    cid = _contrato(client_admin)
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 1, "tipo": "execucao", "competencia": "2026-07", "valor": "1,00"})
    assert r.status_code == 422 and "só acompanham a medição de reajuste" in r.json()["detail"]


def test_planilha_com_reajuste_pela_rota(client_admin):
    cid = _contrato(client_admin)
    _datas_base(cid, ("2024-04", "itens SICRO"), ("2024-06", ""))
    r = _nova_planilha(client_admin, cid, reajuste_valor="4.321,09")
    assert r.status_code == 422 and r.json()["detail"] == "Escolha a data-base do reajuste"
    assert client_admin.get(f"/api/contratos/{cid}/medicoes").json() == []
    r = _nova_planilha(client_admin, cid, reajuste_valor="4.321,09", reajuste_data_base="2024-04")
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{r.json()['reajuste_medicao_id']}").json()
    assert (d["tipo"], d["numero"], d["estado"], d["valor_protocolado_centavos"], d["data_base_mes"], d["ciclo"]) == (
        "reajuste", 1, "prevista", 4_321_09, "2024-04", 2026)


def test_planilha_de_projeto_com_reajuste_pela_rota(client_admin):
    """Issue #951 (P01): a Nova medicao de projeto grava o reajuste e a data-base; sem data-base no cadastro, a
    sugestao diz que ela e' digitada, e a digitada vale."""
    cid = _contrato(client_admin)
    q = {"competencia": "2026-11", "numero": 4}
    s = client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params=q).json()
    assert (s["bases"], s["data_base_digitavel"]) == ([], True)
    r = _nova_planilha(client_admin, cid, numero=4, competencia="2026-11", inicio="2026-11-01", fim="2026-11-30",
                       tipo="projeto", reajuste_valor="321,47", reajuste_data_base="2025-02")
    assert r.status_code == 201, r.text
    assert client_admin.get(f"/api/medicoes/{r.json()['medicao_id']}").json()["tipo"] == "projeto"
    d = client_admin.get(f"/api/medicoes/{r.json()['reajuste_medicao_id']}").json()
    assert (d["tipo"], d["numero"], d["valor_protocolado_centavos"], d["data_base_mes"], d["ciclo"]) == (
        "reajuste", 4, 321_47, "2025-02", 2026)
    # a prevista desse nº ainda recebe o reajuste, e a sugestao mostra o pedido que ela ja' tem; congelado no envio
    # da planilha/carta, nada se digita
    s = client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params={**q, "tipo": "projeto"}).json()
    assert (s["bases"], s["data_base_digitavel"], s["pedido_da_prevista"]) == (
        [], True, {"valor_centavos": 321_47, "data_base_mes": "2025-02"})
    r = client_admin.post(f"/api/medicoes/{r.json()['medicao_id']}/planilhas/envio-externo",
                          data={"enviado_em": "2026-12-03", "meio": "SIGA"})
    assert r.status_code in (200, 201), r.text
    s = client_admin.get(f"/api/contratos/{cid}/reajuste/sugestao", params={**q, "tipo": "projeto"}).json()
    assert (s["bases"], s["data_base_digitavel"]) == ([], False)


# --- issue #286: a capa do SMO lida no registro do boletim, para a conferencia contra o cadastro ------------------

def _capas(mid):
    from app import db
    conn = db.get_conn()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM medicao_boletim_capas WHERE medicao_id=? ORDER BY id",
                                              (mid,))]
    finally:
        conn.close()


def test_registro_do_boletim_grava_a_capa_lida_do_pdf_e_a_tela_ve_a_divergencia(client_admin, monkeypatch):
    from app import leitura_pdf
    _capa_lida(monkeypatch)
    monkeypatch.setattr(leitura_pdf, "paginas_por_ocr_com_limite", lambda pdf: pytest.fail("nao devia ir ao OCR"))
    mid = _nova_planilha(client_admin, _contrato(client_admin), numero=7).json()["medicao_id"]
    _no_estado(mid, "planilha_enviada")
    r = _registrar_boletim(client_admin, mid, valor="1.234.567,89", data="2026-04-14", numero="7")
    assert r.status_code == 201, r.text
    [capa] = _capas(mid)
    assert capa["atesto_id"] == r.json()["id"]
    assert (capa["numero"], capa["data_realizacao"], capa["execucao_fim"], capa["vigencia_fim"]) == (
        7, "2026-04-14", "2026-11-06", "2027-02-24")
    assert (capa["valor_contrato_centavos"], capa["valor_aditivo_centavos"]) == (2000000000, 150000000)
    assert (capa["acumulado_pi_centavos"], capa["acumulado_reajuste_centavos"]) == (876543210, 45678901)
    # a soma das medicoes ate' a 7a (so' esta, R$ 1.234.567,89) nao bate com o acumulado da capa
    divergencias = client_admin.get(f"/api/medicoes/{mid}").json()["capa_divergencias"]
    assert ("Acumulado a preços iniciais até a 7ª medição: capa do SMO diz R$ 8.765.432,10, soma das medições diz "
            "R$ 1.234.567,89") in divergencias


def test_capa_nao_aprovada_ou_pdf_sem_capa_nao_grava_capa(client_admin, monkeypatch):
    import pathlib
    texto = (pathlib.Path(__file__).parent / "fixtures" / "smo" / "capa-texto-aprovada.txt").read_text(encoding="utf-8")
    _capa_lida(monkeypatch, paginas=[texto.replace("Provisória - APROVADA", "Provisória - EM ANÁLISE")])
    mid = _planilha_enviada(client_admin)
    assert _registrar_boletim(client_admin, mid).status_code == 201
    _capa_lida(monkeypatch, paginas=["Ofício qualquer sem capa", ""])
    assert _registrar_boletim(client_admin, mid, valor="12.000,02").status_code == 201
    assert _capas(mid) == []


def test_reajuste_aceita_valor_negativo_e_execucao_recusa(client_admin):
    """Issue #589: o pedido da medicao de reajuste aceita o sinal ("-10,01", centavo impar), na criacao e na edicao
    do valor; execucao e projeto recusam com 422 e mensagem em portugues; o aprovado digitado tambem recusa."""
    cid = _contrato(client_admin)
    r = client_admin.post(f"/api/contratos/{cid}/medicoes",
                          json={"numero": 5, "tipo": "reajuste", "competencia": "2026-07", "valor": "-10,01"})
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    assert client_admin.get(f"/api/medicoes/{rid}").json()["valor_protocolado_centavos"] == -10_01
    r = client_admin.put(f"/api/medicoes/{rid}/valor", json={"campo": "protocolado", "valor": "−1.234,57"})
    assert r.status_code == 200, r.text
    assert client_admin.get(f"/api/medicoes/{rid}").json()["valor_protocolado_centavos"] == -1_234_57
    r = client_admin.put(f"/api/medicoes/{rid}/valor", json={"campo": "atestado", "valor": "-1,00"})
    assert r.status_code == 422 and r.json()["detail"].startswith("Reajuste negativo não recebe boletim")
    r = client_admin.put(f"/api/medicoes/{rid}/valor", json={"campo": "atestado", "valor": "1.234,57"})
    assert r.status_code == 422 and "descontado na nota da medição" in r.json()["detail"]
    for tipo, n in (("execucao", 1), ("projeto", 2)):
        mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                                json={"numero": n, "tipo": tipo, "competencia": "2026-07"}).json()["id"]
        r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "-1,00"})
        assert r.status_code == 422
        assert r.json()["detail"] == f"Medição de {'execução' if tipo == 'execucao' else 'projeto'} não aceita valor negativo"
        assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] is None


# --- issue #610: comparar duas versoes da planilha item a item -------------------------------------------------

def _versoes(cl, *planilhas, nome="planilha.xlsx"):
    """Medicao com uma versao por planilha (registro e revisoes); devolve (contrato, medicao)."""
    cid = _contrato(cl)
    mid = None
    for n, dados in enumerate(planilhas):
        tipo = XLSX if nome.endswith(".xlsx") else "application/pdf"
        files = {**_arquivos_planilha(f"oficio versao {n}"), "planilha": (nome, dados, tipo)}
        base = {"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "26.800,56"}
        if mid is None:
            r = cl.post(f"/api/contratos/{cid}/planilhas", files=files,
                        data={**base, "numero": 1, "competencia": "2026-07"})
            mid = r.json()["medicao_id"]
        else:
            r = cl.post(f"/api/medicoes/{mid}/planilhas", files=files, data={**base, "motivo": f"Rev0{n}"})
        assert r.status_code == 201, r.text
    return cid, mid


def _comparar(cl, mid, **params):
    return cl.get(f"/api/medicoes/{mid}/planilhas/comparacao", params=params)


def _estado_do_banco(mid):
    from app import db
    conn = db.get_conn()
    try:
        return ([dict(r) for r in conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,))],
                [dict(r) for r in conn.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=?", (mid,))],
                [dict(r) for r in conn.execute("SELECT * FROM medicao_grupos WHERE medicao_id=?", (mid,))],
                [dict(r) for r in conn.execute("SELECT * FROM audit_log")])
    finally:
        conn.close()


def test_comparacao_devolve_so_os_itens_que_mudaram_e_nao_grava_nada(client_admin):
    from tests.test_comparacao_planilhas import BASE, TOTAL_BASE, _trocar, xlsx
    revisada = _trocar(_trocar(BASE, 0, qm=0, vm=0), 2, qm=7.5, vm=1125.41)
    _, mid = _versoes(client_admin, xlsx(BASE), xlsx(revisada))
    antes = _estado_do_banco(mid)
    r = _comparar(client_admin, mid)
    assert r.status_code == 200, r.text
    corpo = r.json()
    v1, v2 = client_admin.get(f"/api/medicoes/{mid}").json()["planilhas"]
    assert corpo["comparavel"] is True and corpo["estrutura_mudou"] is False
    # #954: os totais do leitor da abertura vem sempre; a planilha so' com a aba Resumo nao tem a 2a aba que confere
    nao_lido = {"valor_centavos": None, "motivo": "só a aba Resumo diz o valor (Resumo!I12 = R$ 26.800,56); falta "
                                                 "outra aba para conferir"}
    assert {k: corpo["de"][k] for k in ("versao", "planilha_id", "total_centavos")} == \
        {"versao": 1, "planilha_id": v1["id"], "total_centavos": TOTAL_BASE}
    assert {k: corpo["para"][k] for k in ("versao", "planilha_id", "total_centavos")} == \
        {"versao": 2, "planilha_id": v2["id"], "total_centavos": TOTAL_BASE - 20000_01 - 375_14}
    assert corpo["de"]["medicao"] == nao_lido and corpo["de"]["reajuste"]["valor_centavos"] is None
    assert corpo["diferenca_centavos"] == -20000_01 - 375_14
    assert corpo["itens"] == [
        {"codigo": "1234567", "discriminacao": "Serviço fictício A", "unidade": "m³", "situacao": "alterado",
         "quantidade_de": "1250.500", "quantidade_para": "0.000", "valor_de_centavos": 20000_01,
         "valor_para_centavos": 0, "diferenca_centavos": -20000_01},
        {"codigo": "7654321", "discriminacao": "Serviço fictício C", "unidade": "m", "situacao": "alterado",
         "quantidade_de": "10.000", "quantidade_para": "7.500", "valor_de_centavos": 1500_55,
         "valor_para_centavos": 1125_41, "diferenca_centavos": -375_14}]
    assert _estado_do_banco(mid) == antes


def test_comparacao_incluido_retirado_iguais_e_versoes_escolhidas(client_admin):
    from tests.test_comparacao_planilhas import BASE, xlsx
    nova = [BASE[0], BASE[2], BASE[3], ("1.5", "1111111", "Serviço fictício D", "kg", 3, 33.33)]
    _, mid = _versoes(client_admin, xlsx(BASE), xlsx(nova), xlsx(BASE))
    corpo = _comparar(client_admin, mid, de=1, para=2).json()
    assert [(i["situacao"], i["codigo"]) for i in corpo["itens"]] == [("retirado", "s/c"), ("incluido", "1111111")]
    assert corpo["diferenca_centavos"] == 33_33 - 5000_00 == corpo["para"]["total_centavos"] - corpo["de"]["total_centavos"]
    iguais = _comparar(client_admin, mid, de=1, para=3).json()
    assert iguais["comparavel"] is True and iguais["itens"] == [] and iguais["diferenca_centavos"] == 0
    padrao = _comparar(client_admin, mid).json()                 # sem parametros: a penultima com a ultima
    assert (padrao["de"]["versao"], padrao["para"]["versao"]) == (2, 3)
    assert _comparar(client_admin, mid, de=2, para=2).status_code == 422


def test_comparacao_nao_reconhecida_devolve_comparavel_falso(client_admin):
    from tests.test_comparacao_planilhas import BASE, TOTAL_BASE, CAB_ITEM, xlsx
    import tests.test_comparacao_planilhas as tc
    boa = xlsx(BASE)
    msg = "Não reconheci a planilha desta versão para comparar; abra os dois arquivos"
    ruins = [xlsx(BASE, total=TOTAL_BASE / 100 + 0.01)]                   # soma que nao fecha
    tc.CAB_ITEM = [c if c != "UNID." else "OUTRA" for c in CAB_ITEM]     # cabecalho diferente
    try:
        ruins.append(xlsx(BASE))
    finally:
        tc.CAB_ITEM = CAB_ITEM
    for ruim in ruins:
        _, mid = _versoes(client_admin, boa, ruim)
        r = _comparar(client_admin, mid)
        assert r.status_code == 200, r.text
        corpo = r.json()
        assert corpo["comparavel"] is False and corpo["mensagem"] == msg and corpo["estrutura_mudou"] is False
        assert set(corpo) == {"comparavel", "estrutura_mudou", "mensagem", "de", "para"}
        assert set(corpo["de"]) == {"versao", "planilha_id", "medicao", "reajuste"} and corpo["para"]["versao"] == 2
    # #954: sem a aba Resumo (o modelo nao e' o conhecido) e com as abas de outro nome ou tamanho: compare no Excel
    _, mid = _versoes(client_admin, boa, xlsx(BASE, aba="Boletim"))
    corpo = _comparar(client_admin, mid).json()
    assert (corpo["comparavel"], corpo["estrutura_mudou"], corpo["mensagem"]) == \
        (False, True, "A estrutura mudou; compare no Excel")


def test_comparacao_planilha_em_pdf_nao_e_comparavel(client_admin):
    from tests.conftest import _pdf_com_texto
    _, mid = _versoes(client_admin, _pdf_com_texto("carta 1"), _pdf_com_texto("carta 2"), nome="carta.pdf")
    r = _comparar(client_admin, mid)
    assert r.status_code == 200 and r.json()["comparavel"] is False


def test_comparacao_quantidade_gigante_nao_da_500(client_admin):
    """Revisor/gate A1: quantidade 1e30 na versao nova responde 200 com comparavel falso, nao 500."""
    from tests.test_comparacao_planilhas import BASE, _trocar, xlsx
    _, mid = _versoes(client_admin, xlsx(BASE), xlsx(_trocar(BASE, 0, qm=1e30)))
    r = _comparar(client_admin, mid)
    assert r.status_code == 200, r.text
    assert r.json()["comparavel"] is False


def _zip(partes: dict[str, bytes]) -> bytes:
    import io
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for nome, dados in partes.items():
            z.writestr(nome, dados)
    return buf.getvalue()


def test_comparacao_xlsx_para_estourar_memoria_e_nao_reconhecida(client_admin, monkeypatch):
    from app import leitura_planilha_medicao as leitura
    from tests.test_comparacao_planilhas import BASE, xlsx
    import io
    import zipfile
    with zipfile.ZipFile(io.BytesIO(xlsx(BASE))) as z:
        partes = {n: z.read(n) for n in z.namelist()}
    aba = next(n for n in partes if n.startswith("xl/worksheets/"))
    inchada = partes[aba].replace(b"<sheetData>", b"<sheetData>" + b" " * (leitura.MAX_BYTES_ABA + 1), 1)
    assert inchada != partes[aba]
    bomba = _zip({**partes, aba: inchada})                     # descompacta acima do teto; comprime a poucos KB
    assert len(bomba) < 1_000_000
    _, mid = _versoes(client_admin, xlsx(BASE), bomba)
    assert _comparar(client_admin, mid).json()["comparavel"] is False
    abas_demais = _zip({**partes, **{f"xl/worksheets/extra{i}.xml": b"<x/>" for i in range(20)}})
    _, mid = _versoes(client_admin, xlsx(BASE), abas_demais)
    monkeypatch.setattr(leitura, "MAX_ENTRADAS", 15)
    assert _comparar(client_admin, mid).json()["comparavel"] is False


def test_comparacao_uma_versao_so_outra_medicao_e_permissao(client_admin):
    from app import auth, db
    from tests.test_comparacao_planilhas import BASE, xlsx
    _, mid = _versoes(client_admin, xlsx(BASE))
    r = _comparar(client_admin, mid)
    assert r.status_code == 422 and r.json()["detail"] == "Esta medição tem uma versão só da planilha/carta"
    _, outra = _versoes(client_admin, xlsx(BASE), xlsx(BASE), xlsx(BASE))
    _, duas = _versoes(client_admin, xlsx(BASE), xlsx(BASE))
    r = _comparar(client_admin, duas, de=1, para=3)                            # a versao 3 e' so' da outra medicao
    assert r.status_code == 404 and r.json()["detail"] == "Versão da planilha/carta não encontrada nesta medição"
    assert _comparar(client_admin, 999999).status_code == 404
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    _entrar(client_admin, "dir@lotufo.com")                                    # quem baixa o anexo compara
    assert _comparar(client_admin, outra).status_code == 200
    client_admin.cookies.clear()
    assert _comparar(client_admin, outra).status_code in (401, 403)


# --- issue #743: obra sem o passo "Envio da nota" recebe a nota emitida sem protocolo ---------------------------

def _nota_emitida_com_passos(client_admin, passos):
    """Medicao de R$ 1.000,01 com nota emitida em 2026-09-14, na obra com a lista `passos` no cadastro (None: sem a
    chave, vale a familia do orgao)."""
    import json
    from app import db
    cid = _contrato(client_admin)
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-08"}).json()["id"]
    conn = db.get_conn()
    try:
        conn.execute("UPDATE contratos SET passos_medicao=? WHERE id=?",
                     (None if passos is None else json.dumps(passos), cid))
        conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-09-14', "
                     "valor_protocolado_centavos=100001, valor_protocolado_origem='manual' WHERE id=?", (mid,))
        conn.commit()
    finally:
        conn.close()
    return cid, mid


def test_recebimento_manual_da_nota_emitida_na_obra_sem_envio_da_nota(client_admin):
    cid, mid = _nota_emitida_com_passos(client_admin, ["espelhos", "notas", "pagamento"])
    [item] = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert item["recebe_sem_protocolo"] is True and item["passos"] == [3, 4, 6]
    # a baixa nao vem antes da emissao da nota, como na protocolada
    r = client_admin.post(f"/api/medicoes/{mid}/estado",
                          json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-13"})
    assert r.status_code == 422 and "anterior à emissão da nota" in r.json()["detail"]
    # o motivo continua obrigatorio
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida"})
    assert r.status_code == 422 and "motivo" in r.json()["detail"]
    r = client_admin.post(f"/api/medicoes/{mid}/estado",
                          json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-10-20"})
    assert r.status_code == 200, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["recebida_em"], d["protocolos"], d["congelada"]) == ("recebida", "2026-10-20", [], 1)
    # congelada como a protocolada: o pedido digitado a' mao nao muda mais
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "5.000,00"})
    assert r.status_code == 422 and "Medição congelada" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] == 100001


@pytest.mark.parametrize("passos", [None, ["espelhos", "notas", "envio_nota", "pagamento"], []])
def test_recebimento_manual_da_nota_emitida_continua_recusado_com_envio_da_nota(client_admin, passos):
    """Obra sem a chave, com o passo "Envio da nota" ou sem fluxo (lista vazia: vale a familia): nada muda."""
    cid, mid = _nota_emitida_com_passos(client_admin, passos)
    [item] = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert item["recebe_sem_protocolo"] is False
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-30"})
    assert r.status_code == 422 and "Transição inválida" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "nota_emitida"


def test_recebimento_manual_sem_envio_da_nota_continua_so_do_admin(client_admin):
    from app import auth, db
    _, mid = _nota_emitida_com_passos(client_admin, ["espelhos", "notas", "pagamento"])
    conn = db.get_conn()
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "eng@lotufo.com")
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "recebida", "motivo": MOTIVO_RM, "data": "2026-09-30"})
    assert r.status_code == 403
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "nota_emitida"


# --- issue #753: passo do boletim na MT-PAR, com leitura do valor aprovado ------------------------------------
# Boletins sinteticos no modelo do orgao (tests/boletim_mtpar.py). A 7a medicao, R$ 123.456,79 (centavo impar).

VALOR_MTPAR = 12_345_679
REAJUSTE_MTPAR = 1_234_567


def _contrato_da_familia(familia, numero_instrumento="045/2025/MTPAR", regra=None):
    """Obra de um orgao da `familia`; `regra`: a situacao da regra de espelho (None: sem regra)."""
    from app import db
    cid = novo_contrato({"orgao": familia.upper(), "numero_instrumento": numero_instrumento, "objeto": "Obra de Exemplo",
                         "valor_original": "9.000.000,00"})
    conn = db.get_conn()
    try:
        conn.execute("INSERT OR IGNORE INTO orgaos (chave, nome, familia, regras) VALUES (?,?,?,'{}')",
                     (f"orgao-{familia}", f"Órgão {familia}", familia))
        conn.execute("UPDATE contratos SET orgao_id=(SELECT id FROM orgaos WHERE chave=?) WHERE id=?",
                     (f"orgao-{familia}", cid))
        conn.commit()
    finally:
        conn.close()
    if regra:
        _com_regra_de_espelho(cid, regra)
    return cid


def _prevista_mtpar(cl, numero=7, tipo="execucao", **contrato):
    """Medicao prevista numa obra da MT-PAR com regra de espelho ativa (a medicao nasce antes da regra: com ela
    ativa a rota recusa a medicao a' mao)."""
    cid = _contrato_da_familia("mtpar", **contrato)
    mid = cl.post(f"/api/contratos/{cid}/medicoes", json={"numero": numero, "tipo": tipo, "competencia": "2026-07"}).json()["id"]
    _com_regra_de_espelho(cid, "ativa")
    return cid, mid


def _pdf_mtpar(paginas):
    from tests import boletim_mtpar
    return {"arquivo": ("MED_06_-_OBRA.pdf", boletim_mtpar.pdf(paginas), "application/pdf")}     # o nome diz "06": nao conta


def _ler_mtpar(cl, mid, paginas):
    r = cl.post(f"/api/medicoes/{mid}/boletim/leitura", files=_pdf_mtpar(paginas))
    assert r.status_code == 200, r.text
    return r.json()


def _registrar_mtpar(cl, mid, paginas, valor="123.456,79", data="2026-08-01", numero="7"):
    return cl.post(f"/api/medicoes/{mid}/boletim", files=_pdf_mtpar(paginas),
                   data={"valor": valor, "data": data, "numero_orgao": numero})


def _passos_de(cl, cid):
    return {m["tipo"]: m["passos"] for m in cl.get(f"/api/contratos/{cid}/medicoes").json()}


def test_passo_do_boletim_aparece_na_mtpar_antes_do_espelho(client_admin):
    cid, _ = _prevista_mtpar(client_admin)
    assert _passos_de(client_admin, cid)["execucao"] == [2, 3, 4, 5, 6]
    assert client_admin.get(f"/api/contratos/{cid}/cabecalho").json()["passos_medicao"] == [2, 3, 4, 5, 6]


def test_mtpar_tem_o_passo_do_boletim_em_todo_tipo_de_medicao(client_admin):
    from app import db, medicoes
    cid = _contrato_da_familia("mtpar")
    for tipo in ("execucao", "reajuste", "projeto"):
        client_admin.post(f"/api/contratos/{cid}/medicoes", json={"numero": 7, "tipo": tipo, "competencia": "2026-07"})
    assert _passos_de(client_admin, cid) == {t: [2, 3, 4, 5, 6] for t in ("execucao", "reajuste", "projeto")}
    # a prevista e a planilha/carta so' gerada estao no passo do boletim; com o boletim, a vez e' do espelho
    assert [medicoes.passo_do_estado(e, (2, 3, 4, 5, 6)) for e in
            ("prevista", "planilha_gerada", "boletim_recebido", "espelho_gerado", "nota_emitida")] == [2, 2, 3, 3, 5]
    # a chave `passos_medicao` do cadastro continua tirando o passo que a obra nao tem
    conn = db.get_conn()
    conn.execute("UPDATE contratos SET passos_medicao=? WHERE id=?", ('["espelhos", "notas", "pagamento"]', cid))
    conn.commit()
    conn.close()
    assert _passos_de(client_admin, cid)["execucao"] == [3, 4, 6]


@pytest.mark.parametrize("familia,regra,esperado", [
    ("sinfra", "ativa", {"execucao": [1, 2, 3, 4, 5, 6], "reajuste": [3, 4, 5, 6], "projeto": [1, 2, 3, 4, 5, 6]}),
    ("sinfra", None, {"execucao": [3, 4, 5, 6], "reajuste": [3, 4, 5, 6], "projeto": [3, 4, 5, 6]}),
    ("ses", "ativa", {"execucao": [3, 4, 5, 6], "reajuste": [3, 4, 5, 6], "projeto": [3, 4, 5, 6]}),
    ("prefeitura", "ativa", {"execucao": [3, 4, 5, 6], "reajuste": [3, 4, 5, 6], "projeto": [3, 4, 5, 6]})])
def test_nos_outros_orgaos_os_passos_nao_mudam(client_admin, familia, regra, esperado):
    cid = _contrato_da_familia(familia, "IC 9/2026")
    for tipo in esperado:
        client_admin.post(f"/api/contratos/{cid}/medicoes", json={"numero": 7, "tipo": tipo, "competencia": "2026-07"})
    if regra:
        _com_regra_de_espelho(cid, regra)
    lista = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert {m["tipo"]: m["passos"] for m in lista} == esperado
    assert {(m["boletim_modelo"], m["boletim_pendente"]) for m in lista} == {(None, False)}


def test_leitura_do_boletim_da_mtpar_propoe_numero_data_e_valor_e_o_registro_e_aceito(client_admin):
    from tests import boletim_mtpar as bm
    cid, mid = _prevista_mtpar(client_admin)
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR, reajuste=REAJUSTE_MTPAR)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert (corpo["modelo"], corpo["lido"], corpo["fonte"], corpo["recusa"]) == ("mtpar", True, "texto", None)
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01", "valor_centavos": VALOR_MTPAR}
    # com o valor proposto, nenhuma leitura e' oferecida para "Usar este valor"
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": VALOR_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": VALOR_MTPAR, "pode_usar": False}]
    assert corpo["avisos"] == [] and _atestos(mid) == []                 # ler nao grava boletim
    r = _registrar_mtpar(client_admin, mid, paginas)
    assert r.status_code == 201, r.text
    assert (r.json()["estado"], r.json()["aprovado_centavos"], r.json()["par"]) == ("boletim_recebido", VALOR_MTPAR, None)
    [evento] = _atestos(mid)
    assert (evento["origem"], evento["valor_centavos"], evento["numero_orgao"], evento["meio"]) == (
        "aceito", VALOR_MTPAR, "7", None)
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_atestado_centavos"], d["atestado_em"]) == ("boletim_recebido", VALOR_MTPAR, "2026-08-01")
    assert (d["boletim_modelo"], d["boletim_pendente"]) == ("mtpar", False)
    # as duas leituras que o servidor fez no registro ficam na auditoria
    import json
    _, depois = _auditoria("medicao.valor_atestado")[-1]
    boletim = json.loads(depois)["boletim"]
    assert boletim["leituras"] == {"rotulo_centavos": VALOR_MTPAR, "controle_centavos": VALOR_MTPAR}
    # o valor registrado e' o das duas leituras e o contrato conferiu: nada mais na auditoria
    assert "diferenca_das_leituras" not in boletim and "contrato_nao_conferido" not in boletim


def test_boletim_da_mtpar_de_outro_mes_avisa_e_nao_impede(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin)                         # competencia 07/2026
    paginas = [bm.capa(7, "Agosto/2026", periodo="01/07/26 a 31/08/26"), *bm.boletim(numero=7, valor=VALOR_MTPAR)[1:]]
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["avisos"] == [
        "Este boletim é de 08/2026, e esta medição é de 07/2026: confira o mês da medição antes de registrar"]
    assert corpo["campos"]["valor_centavos"] == VALOR_MTPAR
    assert _registrar_mtpar(client_admin, mid, paginas).status_code == 201


def test_valor_fora_do_rotulo_vai_para_a_conferencia_com_as_duas_leituras(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin)
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR, colado=False)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01"}          # o valor nao e' proposto
    # a leitura do quadro existe (a linha fecha) e a do rotulo nao: a tela a oferece num clique ("Usar este valor")
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": None, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": VALOR_MTPAR, "pode_usar": True}]
    assert corpo["avisos"] == ["O valor não saiu ao lado do rótulo no boletim: confira no PDF e digite o valor aprovado"]
    # a pessoa confere e digita (ou usa a leitura do quadro): o registro vale, com origem manual, porque nenhuma
    # leitura completa foi guardada; a leitura usada num clique nao vira leitura aceita
    assert _registrar_mtpar(client_admin, mid, paginas).status_code == 201
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", VALOR_MTPAR)]
    import json
    boletim = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert boletim["leituras"] == {"rotulo_centavos": None, "controle_centavos": VALOR_MTPAR}
    assert "diferenca_das_leituras" not in boletim


def test_leituras_que_nao_batem_vao_para_a_conferencia(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin)
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR, valor_no_quadro=VALOR_MTPAR - 1)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert "valor_centavos" not in corpo["campos"]
    assert [x["valor_centavos"] for x in corpo["leituras"]] == [VALOR_MTPAR, VALOR_MTPAR - 1]
    assert [x["pode_usar"] for x in corpo["leituras"]] == [False, False]      # divergem: a pessoa decide olhando as duas
    assert corpo["avisos"] == ["As duas leituras do valor não batem: confira no PDF e digite o valor aprovado"]
    assert _registrar_mtpar(client_admin, mid, paginas).status_code == 201
    assert [e["origem"] for e in _atestos(mid)] == ["manual"]
    # o valor registrado e' o do Visto: a diferenca para a leitura do quadro (um centavo) fica na auditoria
    import json
    boletim = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert boletim["leituras"] == {"rotulo_centavos": VALOR_MTPAR, "controle_centavos": VALOR_MTPAR - 1}
    assert boletim["diferenca_das_leituras"] == {"controle_centavos": 1}


def test_valor_registrado_diferente_das_leituras_nao_trava_e_fica_na_auditoria(client_admin):
    """Revisao da PR #760: o valor digitado diferente das duas leituras entrava sem rastro. O registro segue (a tela
    avisa antes); a auditoria guarda as leituras e a diferenca de cada uma (registrado menos lido, em centavos)."""
    import json
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin)
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR)
    assert _ler_mtpar(client_admin, mid, paginas)["campos"]["valor_centavos"] == VALOR_MTPAR
    r = _registrar_mtpar(client_admin, mid, paginas, valor="123.456,80")           # um centavo acima do lido
    assert r.status_code == 201, r.text
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", VALOR_MTPAR + 1)]
    boletim = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert boletim["leituras"] == {"rotulo_centavos": VALOR_MTPAR, "controle_centavos": VALOR_MTPAR}
    assert boletim["diferenca_das_leituras"] == {"rotulo_centavos": 1, "controle_centavos": 1}


def test_linha_do_quadro_que_nao_fecha_nao_e_oferecida(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin)
    torta = f"7ª medição 01/07/2026 a 31/07/2026 31 120 R$ {bm.brl(VALOR_MTPAR)} R$ 900.000,00 R$ 1,00 R$ 2,00 R$ 3,00 R$ 4,00 R$ 5,00"
    corpo = _ler_mtpar(client_admin, mid, [bm.capa(7), bm.visto(7, VALOR_MTPAR), bm.controle([torta])])
    assert corpo["recusa"] is None and "valor_centavos" not in corpo["campos"]
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": VALOR_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": None, "pode_usar": False}]


def test_boletim_de_outra_medicao_com_a_capa_nao_reconhecida_e_recusado(client_admin):
    """Revisao da PR #760: com a capa nao reconhecida e sem o campo dos dados gerais, o boletim da 6a medicao foi
    registrado na 7a. O numero do rotulo do Visto e' a reserva da recusa, na leitura e no registro."""
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero=7)
    paginas = bm.sem_capa_reconhecida(bm.boletim(numero=6, valor=7_000_003), sem_campo=True)
    frase = "Este boletim é da 6ª medição, e esta é a 7ª: escolha o PDF da 7ª medição"
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert (corpo["recusa"], corpo["lido"], corpo["campos"], corpo["leituras"]) == (frase, False, {}, [])
    r = _registrar_mtpar(client_admin, mid, paginas, valor="70.000,03")
    assert r.status_code == 422 and r.json()["detail"] == frase
    assert _atestos(mid) == [] and client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "prevista"


def test_numero_so_no_rotulo_do_visto_nao_recusa_o_boletim_certo_e_nao_propoe_valor(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero=7)
    paginas = bm.sem_capa_reconhecida(bm.boletim(numero=7, valor=VALOR_MTPAR), sem_campo=True)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["recusa"] is None and corpo["campos"] == {"data": "2026-08-01"}       # nem o nº nem o valor
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": VALOR_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": None, "pode_usar": False}]
    assert corpo["avisos"] == ["O nº da medição só foi lido no rótulo do Visto, não na capa nem nos dados gerais do "
                               "boletim: confira no PDF e digite o nº e o valor aprovado"]
    assert _registrar_mtpar(client_admin, mid, paginas).status_code == 201
    assert [e["origem"] for e in _atestos(mid)] == ["manual"]


def test_sem_fonte_do_numero_da_medicao_o_boletim_vai_para_a_conferencia_humana(client_admin):
    """Nenhuma fonte diz o numero (sem capa, sem o campo, e o Visto com rotulos de duas medicoes): o boletim nao e'
    recusado, nada e' proposto e a tela diz que o numero nao foi lido no documento."""
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero=7)
    visto = bm.visto(7, VALOR_MTPAR) + " Valor Total da 6ª Medição ........ 70.000,03 R$"
    paginas = [visto, bm.controle([bm.linha(6, 7_000_003, 0), bm.linha(7, VALOR_MTPAR, 0)])]
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["recusa"] is None and corpo["campos"] == {"data": "2026-08-01"}
    assert [x["pode_usar"] for x in corpo["leituras"]] == [False, False]
    assert corpo["avisos"] == ["O nº da medição não foi lido no documento: confira no PDF se o boletim é desta "
                               "medição e digite o nº e o valor aprovado"]
    assert _registrar_mtpar(client_admin, mid, paginas).status_code == 201
    assert [e["origem"] for e in _atestos(mid)] == ["manual"]


def test_quadro_com_o_ano_do_contrato_trocado_nao_recusa_e_o_contrato_fica_por_conferir(client_admin):
    """Revisao da PR #760: com a capa nao reconhecida, o boletim CERTO da obra cujo quadro imprime o contrato com o
    ano trocado era recusado como "outra obra". O quadro sozinho nao recusa: o valor nao e' proposto, a tela diz que
    o contrato nao pode ser conferido, o registro segue como digitado e a auditoria guarda a ressalva. Com o contrato
    por conferir nenhuma leitura e' oferecida num clique (segunda revisao)."""
    import json
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero_instrumento="045/2025/MTPAR")
    paginas = bm.sem_capa_reconhecida(bm.boletim(numero=7, valor=VALOR_MTPAR, contrato_no_quadro="045/2024"))
    frase = "O contrato não pôde ser conferido: só o controle financeiro traz o número (45/2024), e o desta obra é o 45/2025"
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["recusa"] is None
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01"}          # o valor nao e' proposto
    assert corpo["avisos"] == [f"{frase}. Confira no PDF se o boletim é desta obra e digite o valor aprovado"]
    # as duas leituras existem e sao a mesma quantia, mas o contrato esta' por conferir: sem "Usar este valor"
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": VALOR_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": VALOR_MTPAR, "pode_usar": False}]
    r = _registrar_mtpar(client_admin, mid, paginas)
    assert r.status_code == 201, r.text
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", VALOR_MTPAR)]
    boletim = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert boletim["contrato_nao_conferido"] == frase and "diferenca_das_leituras" not in boletim
    # com a capa lida e certa, o quadro com o ano trocado nao muda nada: valor proposto e registro aceito
    _, outra = _prevista_mtpar(client_admin, numero_instrumento="045/2025/MTPAR")
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR, contrato_no_quadro="045/2024")
    corpo = _ler_mtpar(client_admin, outra, paginas)
    assert (corpo["recusa"], corpo["avisos"], corpo["campos"]["valor_centavos"]) == (None, [], VALOR_MTPAR)
    assert _registrar_mtpar(client_admin, outra, paginas).status_code == 201
    assert [e["origem"] for e in _atestos(outra)] == ["aceito"]


def test_boletim_de_outra_medicao_e_recusado_na_leitura_e_no_registro(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero=7)
    paginas = bm.boletim(numero=6, valor=VALOR_MTPAR)
    frase = "Este boletim é da 6ª medição, e esta é a 7ª: escolha o PDF da 7ª medição"
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert (corpo["recusa"], corpo["lido"], corpo["campos"], corpo["leituras"]) == (frase, False, {}, [])
    r = _registrar_mtpar(client_admin, mid, paginas, numero="6")
    assert r.status_code == 422 and r.json()["detail"] == frase
    assert _atestos(mid) == [] and client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "prevista"


def test_boletim_de_outra_obra_e_recusado_na_leitura_e_no_registro(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero_instrumento="045/2025/MTPAR")
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR, contrato="012/2023")
    frase = "Este boletim é de outra obra: traz o contrato 12/2023, e o desta obra é o 45/2025"
    assert _ler_mtpar(client_admin, mid, paginas)["recusa"] == frase
    r = _registrar_mtpar(client_admin, mid, paginas)
    assert r.status_code == 422 and r.json()["detail"] == frase
    assert _atestos(mid) == []


def test_boletim_de_outra_obra_com_o_mesmo_numero_e_a_capa_nao_reconhecida_nao_ganha_o_botao(client_admin):
    """Segunda revisao da PR #760: o boletim de OUTRA obra, de mesmo numero de medicao, com a capa nao reconhecida e
    o campo dos dados gerais lido, entrava com o aviso e com "Usar este valor": um clique registrava o valor de
    outra obra. Com o contrato por conferir nada e' proposto nem oferecido; a pessoa le o aviso e digita."""
    import json
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero=7, numero_instrumento="045/2025/MTPAR")
    de_outra = 7_654_321
    for colado in (True, False):                # as duas leituras iguais, e so' a do quadro
        paginas = bm.sem_capa_reconhecida(bm.boletim(numero=7, valor=de_outra, contrato="012/2023", colado=colado))
        corpo = _ler_mtpar(client_admin, mid, paginas)
        assert corpo["recusa"] is None
        assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01"}, colado       # sem valor proposto
        assert [x["pode_usar"] for x in corpo["leituras"]] == [False, False], colado
        assert corpo["leituras"][1]["valor_centavos"] == de_outra                       # a leitura aparece, sem botao
        assert corpo["avisos"][-1] == (
            "O contrato não pôde ser conferido: só o controle financeiro traz o número (12/2023), e o desta obra é o "
            "45/2025. Confira no PDF se o boletim é desta obra e digite o valor aprovado")
    # quem digita o valor vendo o aviso registra como digitado, e a auditoria guarda a ressalva
    r = _registrar_mtpar(client_admin, mid, paginas, valor="76.543,21")
    assert r.status_code == 201, r.text
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", de_outra)]
    assert json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]["contrato_nao_conferido"].startswith(
        "O contrato não pôde ser conferido: só o controle financeiro traz o número (12/2023)")


def test_sem_numero_de_contrato_lido_o_valor_nao_e_proposto_e_o_registro_nao_sai_aceito(client_admin):
    """Segunda revisao da PR #760: sem numero de contrato lido em lugar nenhum (nem capa, nem quadro) o valor era
    proposto e o registro saia `aceito`, sem aviso. Agora e' contrato nao conferido: sem valor proposto, sem botao,
    com aviso, e o registro do mesmo PDF com o valor lido sai `manual`."""
    import json
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero_instrumento="045/2025/MTPAR")
    paginas = bm.sem_contrato_impresso(bm.boletim(numero=7, valor=VALOR_MTPAR))
    frase = "O contrato não pôde ser conferido: o número do contrato não foi lido no boletim"
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["recusa"] is None
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01"}
    assert corpo["leituras"] == [{"fonte": "Visto", "valor_centavos": VALOR_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": VALOR_MTPAR, "pode_usar": False}]
    assert corpo["avisos"] == [f"{frase}. Confira no PDF se o boletim é desta obra e digite o valor aprovado"]
    r = _registrar_mtpar(client_admin, mid, paginas)                    # o valor das duas leituras, o nº e a data lidos
    assert r.status_code == 201, r.text
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", VALOR_MTPAR)]
    boletim = json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]
    assert boletim["contrato_nao_conferido"] == frase and "diferenca_das_leituras" not in boletim


def test_obra_sem_numero_de_contrato_no_cadastro_nao_propoe_valor(client_admin):
    """O cadastro da obra sem numero de instrumento reconhecivel: nao ha' como conferir a obra, entao nada e'
    proposto nem oferecido, mesmo com o boletim completo; o registro sai `manual`."""
    import json
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, numero_instrumento="CT S/N MTPAR")
    frase = "O contrato não pôde ser conferido: o cadastro desta obra não traz o número do contrato"
    for paginas in (bm.boletim(numero=7, valor=VALOR_MTPAR), bm.boletim(numero=7, valor=VALOR_MTPAR, colado=False)):
        corpo = _ler_mtpar(client_admin, mid, paginas)
        assert corpo["recusa"] is None and "valor_centavos" not in corpo["campos"]
        assert [x["pode_usar"] for x in corpo["leituras"]] == [False, False]
        assert corpo["avisos"][-1] == f"{frase}. Confira no PDF se o boletim é desta obra e digite o valor aprovado"
    r = _registrar_mtpar(client_admin, mid, bm.boletim(numero=7, valor=VALOR_MTPAR))
    assert r.status_code == 201, r.text
    assert [e["origem"] for e in _atestos(mid)] == ["manual"]
    assert json.loads(_auditoria("medicao.valor_atestado")[-1][1])["boletim"]["contrato_nao_conferido"] == frase


def test_reajuste_da_mtpar_le_o_pdf_proprio(client_admin):
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, tipo="reajuste")
    paginas = bm.reajuste(numero=7, valor=REAJUSTE_MTPAR, pi=VALOR_MTPAR)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert corpo["campos"] == {"numero_orgao": "7", "data": "2026-08-01", "valor_centavos": REAJUSTE_MTPAR}
    assert corpo["leituras"] == [{"fonte": "Total do reajuste", "valor_centavos": REAJUSTE_MTPAR, "pode_usar": False},
                                 {"fonte": "Controle financeiro", "valor_centavos": REAJUSTE_MTPAR, "pode_usar": False}]
    r = _registrar_mtpar(client_admin, mid, paginas, valor="12.345,67")
    assert r.status_code == 201 and [e["origem"] for e in _atestos(mid)] == ["aceito"]
    # o boletim da medicao nao serve de boletim do reajuste (e o do reajuste nao serve na medicao)
    frase = "Este PDF é o boletim da medição, e esta é a medição de reajuste: escolha o PDF do reajuste"
    assert _ler_mtpar(client_admin, mid, bm.boletim(numero=7))["recusa"] == frase
    r = _registrar_mtpar(client_admin, mid, bm.boletim(numero=7), valor="1,00")
    assert r.status_code == 422 and r.json()["detail"] == frase


def test_reajuste_da_mtpar_sem_a_carta_propoe_o_valor_e_recusa_o_de_outra_medicao(client_admin):
    """Calibracao com os PDFs reais (PR #760): o PDF de reajuste sem a carta do fiscal. O numero vem da planilha, o
    valor e' proposto (a data a pessoa digita, e por isso a origem e' `manual`), e o de outra medicao e' recusado."""
    from tests import boletim_mtpar as bm
    _, mid = _prevista_mtpar(client_admin, tipo="reajuste")
    paginas = bm.reajuste(numero=7, valor=REAJUSTE_MTPAR, pi=VALOR_MTPAR, carta=False, anteriores=3)
    corpo = _ler_mtpar(client_admin, mid, paginas)
    assert (corpo["campos"], corpo["avisos"]) == ({"numero_orgao": "7", "valor_centavos": REAJUSTE_MTPAR}, [])
    r = _registrar_mtpar(client_admin, mid, paginas, valor="12.345,67")
    assert r.status_code == 201 and [e["origem"] for e in _atestos(mid)] == ["manual"]
    de_outra = bm.reajuste(numero=6, valor=REAJUSTE_MTPAR, carta=False, anteriores=3)
    frase = "Este boletim é da 6ª medição, e esta é a 7ª: escolha o PDF da 7ª medição"
    assert _ler_mtpar(client_admin, mid, de_outra)["recusa"] == frase
    r = _registrar_mtpar(client_admin, mid, de_outra, valor="1,00")
    assert r.status_code == 422 and r.json()["detail"] == frase
    # a carta e a planilha de medicoes diferentes: nada proposto, com a frase do reajuste
    misto = bm.reajuste(numero=7, valor=REAJUSTE_MTPAR)
    misto[1] = bm.planilha_reajuste(8, REAJUSTE_MTPAR)
    corpo = _ler_mtpar(client_admin, mid, misto)
    assert "valor_centavos" not in corpo["campos"]
    assert corpo["avisos"] == ["A carta e a planilha do reajuste trazem medições diferentes: confira no PDF e digite o "
                               "valor aprovado"]


def test_pdf_sem_texto_na_mtpar_vai_para_a_fila_humana(client_admin):
    _, mid = _prevista_mtpar(client_admin)
    corpo = _ler_mtpar(client_admin, mid, ["", ""])
    assert (corpo["lido"], corpo["campos"], corpo["leituras"], corpo["recusa"]) == (False, {}, [], None)
    assert corpo["avisos"] == ["Este PDF não tem texto: confira no documento e digite o nº, a data e o valor aprovado"]
    # a pessoa digita os tres campos e o boletim fica guardado, com origem manual
    assert _registrar_mtpar(client_admin, mid, ["", ""]).status_code == 201
    assert [(e["origem"], e["valor_centavos"]) for e in _atestos(mid)] == [("manual", VALOR_MTPAR)]
    # o PDF de outro modelo tambem nao trava: a pessoa digita
    outro = _ler_mtpar(client_admin, mid, ["Ofício qualquer"])
    assert outro["avisos"] == ["Não foi possível reconhecer o boletim da MT-PAR neste PDF; digite os valores"]


def test_boletim_na_planilha_so_gerada_da_mtpar_vai_a_boletim_recebido(client_admin):
    """Na MT-PAR a planilha/carta nao vai ao orgao: o boletim entra na so' gerada (nos outros orgaos continua 422,
    `test_boletim_na_planilha_ainda_nao_enviada_da_422`), e a revisao registrada antes dele nao prende o espelho."""
    from app import db, medicoes
    from tests import boletim_mtpar as bm
    cid = _contrato_da_familia("mtpar", regra="ativa")
    mid = _nova_planilha(client_admin, cid, numero=7).json()["medicao_id"]
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("revisao"),
                          data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "123.456,80",
                                "motivo": "quantidade corrigida"})
    assert r.status_code == 201, r.text
    paginas = bm.boletim(numero=7, valor=VALOR_MTPAR)
    assert _ler_mtpar(client_admin, mid, paginas)["campos"]["valor_centavos"] == VALOR_MTPAR
    r = _registrar_mtpar(client_admin, mid, paginas)
    assert r.status_code == 201, r.text
    assert (r.json()["estado"], r.json()["pedido_centavos"], r.json()["diferenca_centavos"]) == (
        "boletim_recebido", 12_345_680, -1)                                     # um centavo abaixo do pedido
    conn = db.get_conn()
    try:
        ja = dict(conn.execute("SELECT id, estado, competencia, planilha_enviada_em FROM medicoes WHERE id=?", (mid,)).fetchone())
        medicoes.conferir_espelho_da_planilha(conn, ja, 7, "execucao", "2026-07")       # nao levanta
        # a mesma medicao num orgao que recebe a planilha/carta continua presa a' revisao nao enviada
        conn.execute("UPDATE orgaos SET familia='sinfra' WHERE chave='orgao-mtpar'")
        with pytest.raises(ValueError, match="revisão da planilha/carta registrada e não enviada"):
            medicoes.conferir_espelho_da_planilha(conn, ja, 7, "execucao", "2026-07")
    finally:
        conn.rollback(); conn.close()


def test_medicao_da_mtpar_segue_sem_boletim_com_a_pendencia(client_admin):
    """O passo nao trava: a medicao sem boletim chega ao espelho, a' nota e ao envio; a pendencia "boletim não
    anexado" acompanha ate' o boletim entrar ou a medicao ser recebida."""
    from tests import boletim_mtpar as bm
    cid, mid = _prevista_mtpar(client_admin)

    def pendente():
        [m] = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
        assert client_admin.get(f"/api/medicoes/{mid}").json()["boletim_pendente"] is m["boletim_pendente"]
        return m["boletim_pendente"]
    assert pendente() is False                                  # prevista: o proprio passo pede o boletim
    for estado in ("espelho_gerado", "espelho_enviado", "nota_emitida", "protocolada"):
        _no_estado(mid, estado)
        assert pendente() is True, estado
    assert _registrar_mtpar(client_admin, mid, bm.boletim(numero=7, valor=VALOR_MTPAR)).status_code == 201
    assert pendente() is False                                  # o boletim entrou (e o estado nao mudou)
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"
    # recebida, cancelada e desistida sem boletim nao trazem a pendencia
    _, outra = _prevista_mtpar(client_admin, numero_instrumento="046/2025/MTPAR")
    for estado in ("recebida", "cancelada", "desistida"):
        _no_estado(outra, estado)
        assert client_admin.get(f"/api/medicoes/{outra}").json()["boletim_pendente"] is False, estado


def test_reajuste_negativo_da_mtpar_nao_fica_com_a_pendencia_do_boletim(client_admin):
    cid, _ = _prevista_mtpar(client_admin)
    for pedido, pendente in ((-1_000_01, False), (1_000_01, True)):
        rea = _inserir_medicao(cid, 7 if pendente else 8, "reajuste", "nota_emitida", pedido)
        assert client_admin.get(f"/api/medicoes/{rea}").json()["boletim_pendente"] is pendente


def test_mtpar_sem_boletim_nao_gera_aviso_de_prazo_do_boletim(client_admin):
    """`prazo_boletim_dias` continua sem valer para a MT-PAR: o boletim nao e' esperado do orgao por e-mail."""
    import datetime
    from app import avisos, db
    cid, mid = _prevista_mtpar(client_admin)
    conn = db.get_conn()
    try:
        tipos = {a["tipo"] for a in avisos.listar(conn, datetime.date(2027, 6, 1), publico="todos") if a["contrato_id"] == cid}
    finally:
        conn.close()
    assert "pedido_sem_boletim" not in tipos and "planilha_nao_enviada" not in tipos


# --- issue #1079: medicao registrada por fora (oficio da carta, processo do SIGA ja' acompanhado) -------------------

def _processo_siga(numero, contrato_id=None, medicao_id=None):
    from app import db
    conn = db.get_conn()
    try:
        pid = conn.execute("INSERT INTO siga_processos (codigo, numero, nome, contrato_id, medicao_id) VALUES "
                           "(NULL,?,?,?,?)", (numero, "16ª Med e Reaj.", contrato_id, medicao_id)).lastrowid
        conn.commit()
        return pid
    finally:
        conn.close()


def _medicao_do_processo(pid):
    from app import db
    conn = db.get_conn()
    try:
        return conn.execute("SELECT medicao_id FROM siga_processos WHERE id=?", (pid,)).fetchone()[0]
    finally:
        conn.close()


def _oficios_dos_envios():
    import json as _json
    return [(_json.loads(d) or {}).get("numero_oficio") for _, d in _auditoria("medicao.planilha_envio")]


def test_envio_por_fora_sem_oficio_le_o_numero_da_carta_assinada(client_admin):
    from tests.conftest import _pdf_com_texto
    cid = _contrato(client_admin)
    arquivos_ = {"oficio": ("carta.pdf", _pdf_com_texto("Cuiaba, 9 de dezembro de 2026 CT/452/LT/2026 A SINFRA"),
                            "application/pdf"),
                 "planilha": ("planilha.xlsx", b"PK\x03\x04carta" + b"\x00" * 64, XLSX)}
    mid = client_admin.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
        "valor": "12.345,67"}).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    # o nº lido segue a normalizacao do oficio digitado (`oficios.canonico`; a obra do teste nao tem sigla de oficio)
    assert _oficios_dos_envios() == ["CARTA-452-2026"]


def test_envio_por_fora_com_oficio_digitado_nao_le_a_carta(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]      # carta sem nº ("oficio 1 2026-07-01")
    assert _enviar_por_fora(client_admin, mid).status_code == 201
    assert _oficios_dos_envios() == [None]


def test_oficio_da_carta_le_os_formatos_do_cabecalho(monkeypatch):
    from app import leitura_pdf, medicao_planilhas
    for texto, esperado in (("CT/452/LT/2026", "452/2026"), ("CT - 306 - LT - 2026", "306/2026"),
                            ("CARTA Nº 048/2026", "048/2026"), ("Ofício sem número", None), ("", None)):
        monkeypatch.setattr(leitura_pdf, "paginas_iniciais_com_limite", lambda _pdf, _n, t=texto: [t])
        assert medicao_planilhas.oficio_da_carta(b"%PDF-") == esperado
    monkeypatch.setattr(leitura_pdf, "paginas_iniciais_com_limite",
                        lambda _pdf, _n: (_ for _ in ()).throw(leitura_pdf.TextoInadequado("x")))
    assert medicao_planilhas.oficio_da_carta(b"%PDF-") is None and medicao_planilhas.oficio_da_carta(None) is None


def test_envio_por_fora_liga_o_processo_da_obra_com_o_mesmo_numero_do_siga(client_admin):
    cid = _contrato(client_admin)
    pid = _processo_siga("SINFRAPRO 202626303", contrato_id=cid)       # acompanhado pela tela SIGA, solto
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, numero_protocolo="sinfrapro202626303").status_code == 201
    assert _medicao_do_processo(pid) == mid
    [(_, depois)] = _auditoria("siga.vinculo_medicao")
    assert '"pelo_numero": "SINFRAPRO 202626303"' in depois
    # o desfazer do envio solta o processo de novo
    assert client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer").status_code == 200
    assert _medicao_do_processo(pid) is None


def test_salvar_o_mesmo_numero_do_siga_liga_o_processo_em_vez_de_recusar(client_admin):
    cid = _contrato(client_admin)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, numero_protocolo="SINFRAPRO202626303").status_code == 201
    # sem processo a ligar, o mesmo nº continua recusado
    r = _numero_siga(client_admin, mid, "SINFRAPRO202626303")
    assert r.status_code == 422 and "já está registrado" in r.json()["detail"]
    # o processo entrou depois na tela SIGA (outra obra nao conta; o ja' ligado a outra medicao tambem nao)
    outra = _contrato(client_admin)
    _processo_siga("SINFRAPRO202626303", contrato_id=outra)
    assert _numero_siga(client_admin, mid, "SINFRAPRO202626303").status_code == 422
    pid = _processo_siga("SINFRAPRO202626303", contrato_id=cid)
    # dois processos com o nº (um de outra obra): so' o da obra conta
    assert _numero_siga(client_admin, mid, "SINFRAPRO202626303").status_code == 200
    assert _medicao_do_processo(pid) == mid
    assert _numero_siga(client_admin, mid, "SINFRAPRO202626303").status_code == 422   # ja' ligado: nada a fazer
    # desfeito pela tela SIGA (#841), o mesmo nº de novo nao religa o par
    assert client_admin.post(f"/api/siga/processos/{pid}/vinculo/desfazer").status_code in (200, 204)
    assert _medicao_do_processo(pid) is None
    assert _numero_siga(client_admin, mid, "SINFRAPRO202626303").status_code == 422
    assert _medicao_do_processo(pid) is None


def test_desfazer_o_envio_nao_solta_o_processo_religado_a_outra_medicao(client_admin):
    """Revisao da #1079: no meio tempo o processo foi religado pela tela SIGA a outra medicao; o desfazer do envio por
    fora nao o tira de la'."""
    from app import db
    cid = _contrato(client_admin)
    pid = _processo_siga("SINFRAPRO202626303", contrato_id=cid)
    mid = _nova_planilha(client_admin, cid).json()["medicao_id"]
    outra = _nova_planilha(client_admin, cid, numero=2, competencia="2026-08", inicio="2026-08-01",
                           fim="2026-08-31").json()["medicao_id"]
    assert _enviar_por_fora(client_admin, mid, numero_protocolo="SINFRAPRO202626303").status_code == 201
    conn = db.get_conn()
    try:
        conn.execute("UPDATE siga_processos SET medicao_id=? WHERE id=?", (outra, pid))
        conn.commit()
    finally:
        conn.close()
    assert client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer").status_code == 200
    assert _medicao_do_processo(pid) == outra

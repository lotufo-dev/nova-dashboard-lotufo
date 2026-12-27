import hashlib
import json
import re
import threading

import pytest
from app import auth, cadastro_aplicar, correio, db, dinheiro, espelhos, graph, medicoes
from tests.test_envio_reserva import (CEDO_PARA_REGISTRAR, CorreioFalso, concluir_o_registro, encerrar_o_envio,
                                      marca_final_falha, sempre_travado)
from tests.test_cadastro_aplicar import _cad_com_espelho
from tests.test_cadastro_arquivos import _modelo_completo
from tests.conftest import _pdf_com_texto


@pytest.fixture
def ambiente_api(client, tmp_path, monkeypatch):
    """Banco do `client` com a regra do MT-402 ativa e o simulador de e-mail ligado."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, "Leo", "leo@l.com", "senha-forte-123", "admin")
    conn.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0"); conn.commit()
    cad = _cad_com_espelho(tmp_path)
    m = tmp_path / "m.docx"; m.write_bytes(_modelo_completo())
    cad["espelho"][0]["modelos"]["medicao"] = {"caminho": m, "sha256": hashlib.sha256(m.read_bytes()).hexdigest()}
    cad["espelho"][0]["situacao"] = cad["espelho"][0]["regra"]["situacao"] = "ativa"
    cadastro_aplicar.aplicar(conn, uid, cad)
    cid = conn.execute("SELECT id FROM contratos").fetchone()[0]
    conn.close()
    return cid


def _login(client, email, senha="senha-forte-123"):
    r = client.post("/api/auth/login", json={"email": email, "senha": senha})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_fluxo_previa_gerar_baixar_enviar(client_admin, ambiente_api):
    cid = ambiente_api
    r = client_admin.get(f"/api/contratos/{cid}/espelho")
    assert r.status_code == 200 and r.json()["regra"]["situacao"] == "ativa" and r.json()["espelhos"] == []
    corpo = {"numero": 23, "competencia": "2026-01", "entradas": {"medicao": "278.509,92"}}
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.status_code == 200, p.text
    assert p.json()["saidas"][0]["valor"] == 27850992
    g = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert g.status_code == 201, g.text
    eid = g.json()["espelho_id"]
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    a = client_admin.get(f"/api/espelhos/{eid}/arquivos/{d['arquivos'][0]['documento_id']}")
    assert a.status_code == 200 and a.headers["content-type"].startswith("application/vnd.openxmlformats")
    assert "ESPELHO%20-%20MT-402" in a.headers["content-disposition"] or "ESPELHO - MT-402" in a.headers["content-disposition"]
    pe = client_admin.get(f"/api/espelhos/{eid}/envio").json()
    e = client_admin.post(f"/api/espelhos/{eid}/enviar", json={k: pe[k] for k in ("para", "copia", "assunto", "corpo")})
    assert e.status_code == 200, e.text
    assert e.json()["envio_id"] == 1
    assert client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["estado"] == "espelho_enviado"
    assert client_admin.get(f"/api/contratos/{cid}/espelho").json()["espelhos"][0]["envio"]["para"] == pe["para"]


def test_a_leitura_do_espelho_traz_o_periodo_de_cada_medicao(client_admin, ambiente_api):
    """O formulario abre com o periodo da medicao: o da planilha vigente, senao o gravado nela; sem ele, nada."""
    cid = ambiente_api
    conn = db.get_conn()
    ids = [conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, periodo_inicio, periodo_fim) "
                        "VALUES (?,?,'execucao',?,'prevista',?,?)", (cid, n, comp, ini, fim)).lastrowid
           for n, comp, ini, fim in ((1, "2026-08", None, None), (2, "2026-10", "2026-09-01", "2026-10-31"),
                                     (3, "2026-12", "2026-12-01", "2026-12-31"))]
    conn.execute("INSERT INTO medicao_planilhas (medicao_id, versao, periodo_inicio, periodo_fim, valor_pedido_centavos, "
                 "acumulado_anterior_centavos, origem, motivo) VALUES (?,1,'2026-12-01','2026-12-31',100,0,'manual','revisado'), "
                 "(?,2,'2026-11-01','2026-12-31',100,0,'manual','revisado')", (ids[2], ids[2]))
    conn.commit(); conn.close()
    assert client_admin.get(f"/api/contratos/{cid}/espelho").json()["periodos"] == {
        str(ids[1]): ["2026-09-01", "2026-10-31"], str(ids[2]): ["2026-11-01", "2026-12-31"]}


def test_a_leitura_do_espelho_diz_o_aprovado_de_agora_das_medicoes_desatualizadas(client_admin, ambiente_api):
    cid = ambiente_api
    g = client_admin.post(f"/api/contratos/{cid}/espelho", json={"numero": 23, "competencia": "2026-01", "entradas": {"medicao": "6.000,01"}})
    mid = client_admin.get(f"/api/espelhos/{g.json()['espelho_id']}").json()["medicoes"][0]["id"]
    ler = lambda: client_admin.get(f"/api/contratos/{cid}/espelho").json()["aprovado_mudou"]
    assert ler() == {}
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "atestado", "valor": "5.500,03"})
    assert r.status_code == 200, r.text
    assert ler() == {str(mid): {"aprovado_centavos": 550003, "espelho_centavos": 600001}}


def _aprovar(client, medicao_id, valor):
    r = client.put(f"/api/medicoes/{medicao_id}/valor", json={"campo": "atestado", "valor": valor})
    assert r.status_code == 200, r.text


def _so_o_email(previa):
    return {k: previa[k] for k in ("para", "copia", "assunto", "corpo")}


def test_aprovado_que_mudou_segura_o_envio_ate_a_confirmacao(client_admin, ambiente_api, monkeypatch):
    """O boletim novo chegou com a janela aberta (ou antes de ela abrir): o e-mail nao sai com o valor de antes sem a
    pessoa dizer que e' isso; e a confirmacao vale para o aprovado que ela viu."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    mid, valor = d["medicoes"][0]["id"], d["entradas"]["medicao"]
    assert client_admin.get(f"/api/espelhos/{eid}/envio").json()["aprovado_mudou"] == []
    _aprovar(client_admin, mid, "1.900,01")
    mudou = [{"medicao_id": mid, "medicao": "Medição 40 de execução", "aprovado_centavos": 190001, "espelho_centavos": valor}]
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["codigo"] == "APROVADO_MUDOU" and r.json()["detail"]["aprovado_mudou"] == mudou
    assert "o aprovado agora é R$ 1.900,01" in r.json()["detail"]["mensagem"]
    assert falso.enviados == [] and _estado(eid) == ({"envio_id": None, "envio_reservado_em": None}, 0)
    assert client_admin.get(f"/api/espelhos/{eid}/envio").json()["aprovado_mudou"] == mudou
    _aprovar(client_admin, mid, "1.800,03")                        # mudou de novo depois de confirmar
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "aprovado_visto": {str(mid): 190001}})
    assert r.status_code == 409 and falso.enviados == []
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "aprovado_visto": {str(mid): 180003}})
    assert r.status_code == 200, r.text
    assert len(falso.enviados) == 1


@pytest.mark.parametrize("sem_a_marca_final", [False, True])
def test_o_envio_confirmado_com_o_valor_de_antes_fica_na_auditoria(client_admin, ambiente_api, monkeypatch, sem_a_marca_final):
    """Com que valor o espelho saiu e qual aprovado a pessoa viu ao confirmar; tambem no envio cujo registro se conclui
    depois. O envio sem diferenca nao diz nada disso."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    mid, valor = d["medicoes"][0]["id"], d["entradas"]["medicao"]
    _aprovar(client_admin, mid, "1.900,01")
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    if sem_a_marca_final:
        marca_final_falha(monkeypatch)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "aprovado_visto": {str(mid): 190001}})
    assert r.status_code == (500 if sem_a_marca_final else 200), r.text
    if sem_a_marca_final:
        concluir_o_registro(client_admin, "espelhos", eid)
    else:
        _aprovar(client_admin, mid, dinheiro.format_brl(valor).removeprefix("R$ "))      # o aprovado volta ao do espelho
        c = db.get_conn()
        c.execute("UPDATE envios SET enviado_em=datetime(enviado_em,'-1 day')"); c.commit(); c.close()
        assert client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True}).status_code == 200
    c = db.get_conn()
    primeiro, *resto = [json.loads(r[0]) for r in c.execute("SELECT depois FROM audit_log WHERE acao='espelho.enviar' ORDER BY id")]
    c.close()
    assert primeiro["aprovado_mudou"] == [{"medicao_id": mid, "espelho_centavos": valor, "aprovado_centavos": 190001}]
    assert ["aprovado_mudou" in x for x in resto] == ([] if sem_a_marca_final else [False])


def test_dois_envios_com_o_aprovado_mudado_confirmado_so_um_sai(client_admin, ambiente_api, monkeypatch):
    eid, corpo = _pronto(client_admin, ambiente_api)
    mid = client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"]
    _aprovar(client_admin, mid, "1.900,01")
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "aprovado_visto": {str(mid): 190001}}))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert len(falso.enviados) == 1


def test_gerar_com_a_conferencia_de_antes_e_recusado_com_quem_e_o_que_mudou(client_admin, ambiente_api, monkeypatch):
    """A conferencia aberta desde antes: o colega gerou e enviou o espelho, ou o orgao mandou outro aprovado."""
    cid = ambiente_api
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    url = f"/api/contratos/{cid}/espelho"
    corpo = {"numero": 23, "competencia": "2026-01", "entradas": {"medicao": "12.000,01"}}
    visto = client_admin.post(f"{url}/previa", json=corpo).json()["conferido"]
    colega = client_admin.post(url, json={**corpo, "entradas": {"medicao": "10.000,01"}, "conferido": visto})
    assert colega.status_code == 201, colega.text
    eid = colega.json()["espelho_id"]
    mid = client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"]
    r = client_admin.post(url, json={**corpo, "conferido": visto})
    assert r.status_code == 409, r.text
    d = r.json()["detail"]
    assert (d["codigo"], d["medicao_id"]) == ("CONFERENCIA_MUDOU", mid)
    assert "Admin gerou a versão 1 deste espelho às " in d["mensagem"] and "enviou" not in d["mensagem"]

    visto = client_admin.post(f"{url}/previa", json=corpo).json()["conferido"]
    p = client_admin.get(f"/api/espelhos/{eid}/envio").json()
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=_so_o_email(p)).status_code == 200
    d = client_admin.post(url, json={**corpo, "conferido": visto}).json()["detail"]
    assert "Admin enviou a versão 1 deste espelho ao faturamento às " in d["mensagem"]

    visto = client_admin.post(f"{url}/previa", json=corpo).json()["conferido"]
    _aprovar(client_admin, mid, "11.000,03")
    d = client_admin.post(url, json={**corpo, "conferido": visto}).json()["detail"]
    assert "o valor da Medição 23 de execução agora é R$ 11.000,03" in d["mensagem"]
    assert len(client_admin.get(url).json()["espelhos"]) == 1                    # nada foi gerado por cima
    visto = client_admin.post(f"{url}/previa", json=corpo).json()["conferido"]
    assert client_admin.post(url, json={**corpo, "conferido": visto}).status_code == 201


def test_valor_invalido_e_obra_inexistente(client_admin, ambiente_api):
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa",
                          json={"numero": 1, "competencia": "2026-01", "entradas": {"medicao": "12.34"}})
    assert r.status_code == 422 and "medicao" in r.json()["detail"]
    r = client_admin.post("/api/contratos/999/espelho/previa",
                          json={"numero": 1, "competencia": "2026-01", "entradas": {}})
    assert r.status_code == 404


def test_arquivo_de_outro_espelho_da_404(client_admin, ambiente_api):
    cid = ambiente_api
    corpo = {"numero": 1, "competencia": "2026-01", "entradas": {"medicao": "1,00"}}
    e1 = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).json()["espelho_id"]
    e2 = client_admin.post(f"/api/contratos/{cid}/espelho", json={**corpo, "numero": 2}).json()["espelho_id"]
    doc2 = client_admin.get(f"/api/espelhos/{e2}").json()["arquivos"][0]["documento_id"]
    assert client_admin.get(f"/api/espelhos/{e1}/arquivos/{doc2}").status_code == 404
    assert client_admin.get("/api/espelhos/999").status_code == 404


def test_diretoria_le_mas_nao_gera(client, ambiente_api):
    cid = ambiente_api
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@l.com", "senha-forte-123", "diretoria"); conn.close()
    _login(client, "dir@l.com")
    assert client.get(f"/api/contratos/{cid}/espelho").status_code == 200
    r = client.post(f"/api/contratos/{cid}/espelho",
                    json={"numero": 1, "competencia": "2026-01", "entradas": {"medicao": "1,00"}})
    assert r.status_code == 403


def test_evidencia_do_orgao_anexada_e_baixada(client_admin, ambiente_api):
    cid = ambiente_api
    eid = client_admin.post(f"/api/contratos/{cid}/espelho",
                            json={"numero": 3, "competencia": "2026-02", "entradas": {"medicao": "1,00"}}).json()["espelho_id"]
    mid = client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"]
    pdf = _pdf_com_texto("medição 3 informada pelo órgão")
    r = client_admin.post(f"/api/medicoes/{mid}/documentos", files={"arquivo": ("orgao.pdf", pdf, "application/pdf")})
    assert r.status_code == 201, r.text
    did = r.json()["documento_id"]
    docs = client_admin.get(f"/api/medicoes/{mid}").json()["documentos"]
    ev = next(d for d in docs if d["tipo_doc"] == "evidencia_orgao")
    assert ev["nome"] == "orgao.pdf" and ev["arquivo"].startswith("evidencias/") and ev["tamanho"] == len(pdf)
    b = client_admin.get(f"/api/medicoes/{mid}/documentos/{did}")
    assert b.status_code == 200 and b.headers["content-type"].startswith("application/pdf") and b.content == pdf
    # o mesmo PDF de novo nao duplica
    assert client_admin.post(f"/api/medicoes/{mid}/documentos",
                             files={"arquivo": ("orgao2.pdf", pdf, "application/pdf")}).json()["repetido"] is True


def test_evidencia_que_nao_e_pdf_da_415(client_admin, ambiente_api):
    cid = ambiente_api
    eid = client_admin.post(f"/api/contratos/{cid}/espelho",
                            json={"numero": 4, "competencia": "2026-02", "entradas": {"medicao": "1,00"}}).json()["espelho_id"]
    mid = client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"]
    r = client_admin.post(f"/api/medicoes/{mid}/documentos", files={"arquivo": ("x.pdf", b"nao e pdf", "application/pdf")})
    assert r.status_code == 415
    assert client_admin.post("/api/medicoes/999/documentos",
                             files={"arquivo": ("x.pdf", b"%PDF-1.4", "application/pdf")}).status_code == 404


# --- envio unico e registrado (pacote 1 da fase 4, 10/10/2026) ---------------------------------------------
# Reenviar a versao vigente continua permitido ("este envio substitui"); o que nao pode e' o SIMULTANEO.

def _pronto(cl, cid, numero=40):
    eid = cl.post(f"/api/contratos/{cid}/espelho",
                  json={"numero": numero, "competencia": "2026-10", "entradas": {"medicao": "100,00"}}).json()["espelho_id"]
    pe = cl.get(f"/api/espelhos/{eid}/envio").json()
    return eid, {k: pe[k] for k in ("para", "copia", "assunto", "corpo")}


def _estado(eid):
    c = db.get_conn()
    try:
        e = c.execute("SELECT envio_id, envio_reservado_em FROM espelhos WHERE id=?", (eid,)).fetchone()
        return dict(e), c.execute("SELECT COUNT(*) FROM envios").fetchone()[0]
    finally:
        c.close()


def test_segundo_envio_do_espelho_durante_o_primeiro_e_recusado(client_admin, ambiente_api, monkeypatch):
    """A-01 deterministico."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    args = [corpo[k] for k in ("para", "copia", "assunto", "corpo")]
    c = db.get_conn()
    u = {"id": c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0],
         "email": "admin@lotufo.com"}
    erros = []

    def segundo():
        outra = db.get_conn()
        try:
            espelhos.enviar(outra, u, eid, *args)
        except Exception as e:
            erros.append(e)
        finally:
            outra.close()

    falso = CorreioFalso(no_meio=segundo)
    monkeypatch.setattr(correio, "cliente", falso)
    envio_id = espelhos.enviar(c, u, eid, *args)
    c.close()
    assert [type(e).__name__ for e in erros] == ["EnvioEmAndamento"]
    assert len(falso.enviados) == 1
    assert _estado(eid) == ({"envio_id": envio_id, "envio_reservado_em": None}, 1)


@pytest.mark.parametrize("espera", [0.3, 0.0], ids=["graph-lento", "instantaneo"])
def test_tres_envios_simultaneos_do_espelho_saem_uma_vez(client_admin, ambiente_api, monkeypatch, espera):
    """A-01 com threads. `instantaneo` e' o S8 (10/10/2026): com o envio acabando antes de os outros lerem o
    espelho, eles viam o envio_id novo e reenviavam sem ninguem confirmar."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso(espera=espera)
    monkeypatch.setattr(correio, "cliente", falso)
    largada, respostas = threading.Barrier(3), []

    def dispara():
        largada.wait()
        respostas.append(client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo))

    ts = [threading.Thread(target=dispara) for _ in range(3)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409, 409], [r.text for r in respostas]
    assert len(falso.enviados) == 1 and _estado(eid)[1] == 1
    # reenvio depois, de proposito e confirmado, continua valendo
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True}).status_code == 200


def test_reenvio_da_mesma_versao_exige_confirmacao(client_admin, ambiente_api, monkeypatch):
    """S8: segundo envio da versao ja' enviada sem `reenviar` -> 409 ESPELHO_JA_ENVIADO, nenhum e-mail novo."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 200
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 409, r.text
    d = r.json()["detail"]
    assert d["codigo"] == "ESPELHO_JA_ENVIADO" and d["reservado_por_nome"] == "Admin" and d["reservado_em"]
    assert d["mensagem"].startswith("Esta versão do espelho já foi enviada ao faturamento (às ")
    assert d["mensagem"].endswith("por Admin). Para mandar de novo, confirme o reenvio.")
    assert len(falso.enviados) == 1 and _estado(eid) == ({"envio_id": 1, "envio_reservado_em": None}, 1)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True})
    assert r.status_code == 200 and len(falso.enviados) == 2 and _estado(eid)[1] == 2


def test_falha_antes_do_email_destrava_o_espelho(client_admin, ambiente_api, monkeypatch):
    eid, corpo = _pronto(client_admin, ambiente_api)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.ErroGraph("Graph fora do ar")))
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 422
    assert _estado(eid) == ({"envio_id": None, "envio_reservado_em": None}, 0)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 200


def test_espelho_registrado_pela_metade_diz_que_saiu_e_trava_a_repeticao(client_admin, ambiente_api, monkeypatch):
    """A-03 no espelho: a marcacao final pega o banco travado depois do e-mail."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    monkeypatch.setattr(medicoes, "marcar_espelho_enviado", sempre_travado)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 500 and "O e-mail SAIU" in r.json()["detail"], r.text
    e, envios = _estado(eid)
    assert e["envio_id"] is None and e["envio_reservado_em"] is not None and envios == 1
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 409 and len(falso.enviados) == 1


# --- testes de quebra 10/10/2026, A-20: competencia fora da vida do contrato ---

def _datas_do_contrato(cid, execucao_inicio, vigencia_inicio):
    conn = db.get_conn()
    try:
        conn.execute("UPDATE contratos SET execucao_inicio=?, vigencia_inicio=? WHERE id=?",
                     (execucao_inicio, vigencia_inicio, cid))
        conn.commit()
    finally:
        conn.close()


def test_competencia_anterior_ao_inicio_do_contrato_da_422(client_admin, ambiente_api):
    cid = ambiente_api
    _datas_do_contrato(cid, "2023-03-01", "2023-03-01")
    corpo = {"numero": 33, "competencia": "2020-01", "entradas": {"medicao": "100,00"}}
    for rota in ("espelho/previa", "espelho"):
        r = client_admin.post(f"/api/contratos/{cid}/{rota}", json=corpo)
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == "Competência 01/2020 é anterior ao início do contrato (03/2023)"
    assert client_admin.get(f"/api/contratos/{cid}/espelho").json()["espelhos"] == []
    # sem data de execucao vale a de vigencia
    _datas_do_contrato(cid, None, "2024-05-10")
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "competencia": "2024-04"})
    assert r.status_code == 422 and "(05/2024)" in r.json()["detail"]
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "competencia": "2024-05"})
    assert r.status_code == 200 and r.json()["avisos"] == []


def test_competencia_anterior_a_da_ultima_medicao_so_avisa(client_admin, ambiente_api):
    cid = ambiente_api
    corpo = {"numero": 5, "competencia": "2026-08", "entradas": {"medicao": "100,00"}}
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).status_code == 201
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "numero": 6, "competencia": "2026-07"})
    assert r.status_code == 200
    assert r.json()["avisos"] == ["Competência 07/2026 é anterior à da última medição (nº 5, 08/2026): confira"]
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "numero": 6, "competencia": "2026-09"})
    assert r.status_code == 200 and r.json()["avisos"] == []
    # a medicao de numero menor, com a seguinte ja' registrada, esta' em ordem
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "numero": 4, "competencia": "2026-07"})
    assert r.status_code == 200 and r.json()["avisos"] == []
    # gerar de novo a propria medicao com outra competencia nao se compara consigo mesma
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "competencia": "2026-07"})
    assert r.status_code == 200 and r.json()["avisos"] == ["Medição 5 de execução já tem espelho: será gerada uma versão nova"]


def test_contrato_sem_data_de_inicio_nao_gera_espelho(client_admin, ambiente_api):
    """Gate Sol S2 (10/10/2026): sem execucao_inicio nem vigencia_inicio a conferencia do A-20 nao valia nada."""
    cid = ambiente_api
    _datas_do_contrato(cid, None, None)
    corpo = {"numero": 1, "competencia": "2026-08", "entradas": {"medicao": "100,00"}}
    for rota in ("espelho/previa", "espelho"):
        r = client_admin.post(f"/api/contratos/{cid}/{rota}", json=corpo)
        assert r.status_code == 422
        assert r.json()["detail"] == "Contrato sem data de início cadastrada: complete o cadastro antes de gerar espelho"


def test_medicao_recebida_nao_gera_espelho_e_diz_o_tipo_por_extenso(client_admin, ambiente_api):
    """B-12 (10/10/2026): "Medição 32 (execucao) já está recebida" trazia o codigo interno do tipo."""
    from app import db
    cid = ambiente_api
    corpo = {"numero": 5, "competencia": "2026-08", "entradas": {"medicao": "100,00"}}
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).status_code == 201
    conn = db.get_conn()
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE contrato_id=? AND numero=5", (cid,))
    conn.commit(); conn.close()
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert r.status_code == 422
    assert r.json()["detail"] == "Medição 5 de execução já está recebida: não pode gerar espelho de novo"


def test_corpo_formatado_sai_sanitizado_e_com_a_assinatura_no_fim(client_admin, ambiente_api, tmp_path):
    """Issue #191: o HTML do editor passa pela lista fechada; a assinatura continua no fim."""
    from tests.test_correio import PNG
    from tests.test_html_email import LIMPO, PERIGOSO, corpo_enviado
    eid, corpo = _pronto(client_admin, ambiente_api)
    c = db.get_conn()
    correio.gravar_assinatura(c, c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0], PNG)
    c.close()
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "corpo": PERIGOSO})
    assert r.status_code == 200, r.text
    enviado = corpo_enviado(tmp_path / "sim")
    assert enviado.startswith(LIMPO) and f"cid:{correio.ASSINATURA_CID}-" in enviado.removeprefix(LIMPO)
    assert "script" not in enviado and "onclick" not in enviado and "position" not in enviado


def test_corpo_em_texto_puro_continua_como_antes(client_admin, ambiente_api, tmp_path):
    from tests.test_html_email import corpo_enviado
    eid, corpo = _pronto(client_admin, ambiente_api)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "corpo": "Bom dia,\n\nSegue a <nota>."})
    assert r.status_code == 200, r.text
    assert corpo_enviado(tmp_path / "sim") == "<p>Bom dia,</p><p>&nbsp;</p><p>Segue a &lt;nota&gt;.</p>"


# --- issue #284: seguir sem boletim, com justificativa, e o valor do aprovado ---------------------------------

def _planilha_enviada(cid, numero=23, pedido=12_345_67):
    c = db.get_conn()
    try:
        mid = c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                        "valor_protocolado_origem) VALUES (?,?,'execucao','2026-01','planilha_enviada',?,'manual')",
                        (cid, numero, pedido)).lastrowid
        c.commit()
    finally:
        c.close()
    return mid


def test_api_seguir_sem_boletim_exige_justificativa(client_admin, ambiente_api):
    cid = ambiente_api
    mid = _planilha_enviada(cid)
    corpo = {"numero": 23, "competencia": "2026-01", "entradas": {"medicao": "12.345,67"}}
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.status_code == 200, p.text
    assert p.json()["medicoes"][0]["sem_boletim"] is True and p.json()["entradas"] == {"medicao": 12_345_67}
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert r.status_code == 422 and "seguir sem boletim" in r.json()["detail"]
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={**corpo, "justificativa_sem_boletim": "NF vai junto com o ofício ao órgão"})
    assert r.status_code == 201, r.text
    m = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (m["estado"], m["valor_protocolado_centavos"]) == ("espelho_gerado", 12_345_67)
    assert any(e["texto"].startswith("Espelho gerado sem boletim: NF vai junto") for e in m["edicoes_valor"])


# --- issue #460: a planilha/carta gerada (sem envio registrado) segue ao espelho sem boletim, em toda obra ---------

@pytest.mark.parametrize("familia", ["sinfra", "mtpar", "ses", "prefeitura"])
def test_api_planilha_gerada_segue_sem_boletim_com_o_pedido_da_ultima_versao(client_admin, ambiente_api, familia):
    from tests.test_api_medicoes import _arquivos_planilha
    cid = ambiente_api
    c = db.get_conn()
    c.execute("UPDATE orgaos SET familia=? WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (familia, cid))
    c.commit(); c.close()
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio 27"),
                          data={"numero": 27, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                                "periodo_fim": "2026-08-31", "valor": "719.190,72"})
    assert r.status_code == 201, r.text
    mid = r.json()["medicao_id"]
    # a Rev01, ainda gerada (nunca enviada): o pedido do espelho e' o dela, a ultima
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={"periodo_inicio": "2026-08-01", "periodo_fim": "2026-08-31", "valor": "700.000,01",
                                "motivo": "Rev01: fiscal pediu ajuste"})
    assert r.status_code == 201, r.text
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "700.000,01"}}
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.status_code == 200, p.text
    assert p.json()["medicoes"][0]["sem_boletim"] is True
    assert p.json()["travados"] == [{"tipo": "execucao", "valor_centavos": 700_000_01, "fonte": "pedido",
                                     "opcional": True, "sem_boletim": True, "diferenca_centavos": None}]
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert r.status_code == 422 and "seguir sem boletim" in r.json()["detail"], r.text
    # o pedido da v1 nao vale mais (#955: o digitado diferente so' mostra a diferenca contra o da ultima)
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "entradas": {"medicao": "719.190,72"}})
    assert p.json()["travados"][0]["diferenca_centavos"] == 19_190_71, p.text
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={**corpo, "justificativa_sem_boletim": "enviada ao órgão por fora"})
    assert r.status_code == 201, r.text
    m = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (m["estado"], m["valor_protocolado_centavos"]) == ("espelho_gerado", 700_000_01)
    assert any(e["texto"] == "Espelho gerado sem boletim e sem o envio da planilha/carta registrado: enviada ao órgão "
               "por fora por Admin" for e in m["edicoes_valor"]), m["edicoes_valor"]


def test_api_espelho_usa_o_aprovado_do_boletim(client_admin, ambiente_api):
    cid = ambiente_api
    mid = _planilha_enviada(cid)
    b = client_admin.post(f"/api/medicoes/{mid}/boletim", files={"arquivo": ("b.pdf", _pdf_com_texto("SMO 23"),
                                                                             "application/pdf")},
                          data={"valor": "12.000,01", "data": "2026-02-10", "numero_orgao": "SMO 23"})
    assert b.status_code == 201, b.text
    corpo = {"numero": 23, "competencia": "2026-01", "entradas": {"medicao": "12.345,67"}}   # o pedido: so' a diferenca
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.json()["travados"][0]["diferenca_centavos"] == 345_66, p.text
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={**corpo, "entradas": {}})
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    assert d["entradas"] == {"medicao": 12_000_01} and d["saidas"][0]["valor"] == 12_000_01
    m = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (m["valor_protocolado_centavos"], m["valor_atestado_centavos"], m["diferenca_centavos"]) == (
        12_345_67, 12_000_01, -345_66)


# --- issue #798: "Já enviei por fora" -------------------------------------------------------------------------

def _externo(eid):
    c = db.get_conn()
    try:
        e = c.execute("SELECT envio_externo_em, envio_id, envio_reservado_em FROM espelhos WHERE id=?", (eid,)).fetchone()
        return tuple(e), c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='espelho.envio_externo'").fetchone()[0]
    finally:
        c.close()


def test_api_registro_por_fora_abre_as_notas_sem_mandar_email(client_admin, ambiente_api, monkeypatch):
    from app import notas
    from tests.test_notas import _nota_como
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    eid, _ = _pronto(client_admin, ambiente_api)
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo",
                          json={"enviado_em": "2026-10-20", "observacao": "pelo Outlook"})
    assert r.status_code == 200, r.text
    assert r.json() == {"espelho_id": eid, "enviado_em": "2026-10-20", "envio_auditoria_id": r.json()["envio_auditoria_id"],
                        "desfaz": True}
    assert falso.enviados == [] and _estado(eid) == ({"envio_id": None, "envio_reservado_em": None}, 0)
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    assert d["envio"] is None and d["medicoes"][0]["estado"] == "espelho_enviado"
    assert d["envio_externo"] == {"enviado_em": "2026-10-20", "observacao": "pelo Outlook",
                                  "registrado_em": d["envio_externo"]["registrado_em"], "registrado_por_nome": "Admin"}
    mid = d["medicoes"][0]["id"]
    m = client_admin.get(f"/api/medicoes/{mid}").json()
    # #1079: a observacao vai na linha de baixo do evento (detalhe), e nao repetida entre parenteses no texto
    assert {"data": "2026-10-20", "texto": "Espelho enviado ao faturamento por fora em 20/10/2026, registrado por Admin",
            "detalhe": "pelo Outlook"} in m["edicoes_valor"]
    # o passo Notas: a nota entra e a medicao fecha `nota_emitida`
    saida = next(s for s in d["saidas"] if s["natureza"] == "medicao")
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite",
                        lambda pdf: _nota_como({**saida, "municipio": "Cuiabá"}, 901))
    n = client_admin.post(f"/api/medicoes/{mid}/notas",
                          files={"arquivo": ("901.pdf", _pdf_com_texto("nota"), "application/pdf")})
    assert n.status_code == 201, n.text
    assert (n.json()["faltam"], n.json()["estado"]) == (0, "nota_emitida")


def test_api_registro_por_fora_valida_e_respeita_o_perfil(client, client_admin, ambiente_api):
    cid = ambiente_api
    eid, _ = _pronto(client_admin, cid)
    for corpo, trecho in (({"enviado_em": "20/10/2026"}, "Data do envio inválida"),
                          ({"enviado_em": "2999-01-01"}, "não pode ser futura"),
                          ({"enviado_em": "2026-09-30"}, "anterior ao período do espelho")):
        r = client_admin.post(f"/api/espelhos/{eid}/envio-externo", json=corpo)
        assert r.status_code == 422 and trecho in r.json()["detail"], r.text
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={}).status_code == 422
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo",
                             json={"enviado_em": "2026-10-20", "observacao": "x" * 501}).status_code == 422
    assert client_admin.post("/api/espelhos/999/envio-externo", json={"enviado_em": "2026-10-20"}).status_code == 404
    assert _externo(eid) == ((None, None, None), 0)
    # quem so' consulta nao registra
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@l.com", "senha-forte-123", "diretoria"); conn.close()
    _login(client, "dir@l.com")
    assert client.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"}).status_code == 403
    assert _externo(eid) == ((None, None, None), 0)


def test_dois_registros_por_fora_simultaneos_dao_um_200_e_um_409(client_admin, ambiente_api):
    eid, _ = _pronto(client_admin, ambiente_api)
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"}))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    perdeu = next(r for r in respostas if r.status_code == 409).json()["detail"]
    assert perdeu["codigo"] == "ESPELHO_ENVIO_EXTERNO_JA_REGISTRADO" and perdeu["reservado_por_nome"] == "Admin"
    assert _externo(eid) == (("2026-10-20", None, None), 1)
    # o repetido, depois, tambem e' 409 e nao duplica
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"}).status_code == 409
    assert _externo(eid)[1] == 1
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='medicao.estado'").fetchone()[0] == 1
    finally:
        c.close()


def test_medicao_com_o_espelho_saindo_nao_se_cancela(client_admin, ambiente_api, monkeypatch):
    """O cancelamento pedido com o e-mail ao faturamento saindo e' recusado; so' o envio vale."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    c = db.get_conn()
    mid = c.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    c.close()
    respostas = []

    def outra_pessoa():
        t = threading.Thread(target=lambda: respostas.append(
            client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"})))
        t.start(); t.join()
    falso = CorreioFalso(no_meio=outra_pessoa)
    monkeypatch.setattr(correio, "cliente", falso)
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 200
    assert respostas[0].status_code == 422 and "O e-mail com o espelho desta medição está saindo" in respostas[0].json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "espelho_enviado"


def test_medicao_cancelada_entre_a_leitura_e_a_reserva_nao_leva_o_espelho(client_admin, ambiente_api, monkeypatch):
    eid, corpo = _pronto(client_admin, ambiente_api)
    reservar = espelhos.envio_reserva.reservar

    def cancela_antes(conn, *a):
        conn.execute("UPDATE medicoes SET estado='cancelada' WHERE id IN "
                     "(SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?)", (eid,))
        conn.commit()
        return reservar(conn, *a)
    monkeypatch.setattr(espelhos.envio_reserva, "reservar", cancela_antes)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 422 and "está cancelada" in r.json()["detail"], r.text
    assert falso.enviados == [] and _estado(eid) == ({"envio_id": None, "envio_reservado_em": None}, 0)


@pytest.mark.parametrize("espera", [0.3, 0.0], ids=["graph-lento", "instantaneo"])
def test_registro_por_fora_e_envio_pelo_sistema_simultaneos_so_um_vence(client_admin, ambiente_api, monkeypatch, espera):
    """Os dois atos na mesma largada: ou o e-mail sai e o registro por fora e' recusado, ou o registro entra e o
    e-mail nao sai. Nunca os dois."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso(espera=espera)
    monkeypatch.setattr(correio, "cliente", falso)
    largada, respostas = threading.Barrier(2), {}

    def dispara(nome, rota, json):
        largada.wait()
        respostas[nome] = client_admin.post(f"/api/espelhos/{eid}/{rota}", json=json)

    ts = [threading.Thread(target=dispara, args=("envio", "enviar", corpo)),
          threading.Thread(target=dispara, args=("fora", "envio-externo", {"enviado_em": "2026-10-20"}))]
    [t.start() for t in ts]; [t.join() for t in ts]
    codigos = {k: r.status_code for k, r in respostas.items()}
    assert sorted(codigos.values())[0] == 200 and sorted(codigos.values())[1] in (409, 422), [r.text for r in respostas.values()]
    (externo_em, envio_id, reservado), auditados = _externo(eid)
    assert reservado is None
    if codigos["envio"] == 200:
        assert len(falso.enviados) == 1 and envio_id is not None and (externo_em, auditados) == (None, 0)
    else:
        assert falso.enviados == [] and envio_id is None and (externo_em, auditados) == ("2026-10-20", 1)
        assert respostas["envio"].json()["detail"]["codigo"] == "ESPELHO_JA_ENVIADO"


def test_api_envio_pelo_sistema_depois_do_registro_por_fora_pede_a_confirmacao_do_reenvio(client_admin, ambiente_api,
                                                                                         monkeypatch):
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"}).status_code == 200
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ESPELHO_JA_ENVIADO", r.text
    assert falso.enviados == []
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True}).status_code == 200
    assert len(falso.enviados) == 1
    # e o enviado pelo sistema nao recebe registro por fora
    e2, corpo2 = _pronto(client_admin, ambiente_api, numero=41)
    assert client_admin.post(f"/api/espelhos/{e2}/enviar", json=corpo2).status_code == 200
    r = client_admin.post(f"/api/espelhos/{e2}/envio-externo", json={"enviado_em": "2026-10-20"})
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ESPELHO_JA_ENVIADO", r.text


# --- pagina da medicao (04/12/2026): o desfazer (15 s na tela) do "Já enviei por fora" -------------------------------

def _fora_e_medicao(cl, cid, numero=40):
    eid, corpo = _pronto(cl, cid, numero)
    r = cl.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20", "observacao": "pelo Outlook"})
    assert r.status_code == 200 and r.json()["desfaz"] is True, r.text
    return eid, cl.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"], corpo


def test_desfazer_o_envio_por_fora_do_espelho_volta_ao_espelho_gerado(client_admin, ambiente_api):
    import json
    eid, mid, _ = _fora_e_medicao(client_admin, ambiente_api)
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 200 and r.json() == {"ok": True}, r.text
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    assert d["envio_externo"] is None and d["medicoes"][0]["estado"] == "espelho_gerado"
    assert _externo(eid) == ((None, None, None), 1)          # o registro fica na auditoria
    m = client_admin.get(f"/api/medicoes/{mid}").json()
    assert not any("por fora" in e["texto"] for e in m["edicoes_valor"])
    c = db.get_conn()
    try:
        antes, depois = c.execute("SELECT antes, depois FROM audit_log WHERE acao=?",
                                  (espelhos.ENVIO_EXTERNO_DESFEITO,)).fetchone()
    finally:
        c.close()
    assert json.loads(antes)["envio_externo_em"] == "2026-10-20" and json.loads(antes)["envio_externo_observacao"] == \
        "pelo Outlook"
    assert json.loads(depois)["medicoes_voltaram"] == [mid]
    # o envio volta a poder ser registrado (ou mandado pelo sistema)
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-21"}).status_code == 200


def test_desfazer_do_espelho_recebe_o_id_do_registro_e_nao_desfaz_o_que_outra_pessoa_fez_no_meio(client_admin, ambiente_api):
    # o Desfazer chegou ao servidor e a resposta se perdeu; outra pessoa registra o envio certo; a tela tenta de novo
    eid, _ = _pronto(client_admin, ambiente_api)
    registrar = lambda dia: client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": dia}).json()["envio_auditoria_id"]
    desfazer = lambda ev: client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer", json={"envio_auditoria_id": ev})
    errado = registrar("2026-10-20")
    assert desfazer(errado).status_code == 200
    r = desfazer(errado)
    assert r.status_code == 409 and "já foi desfeito" in r.json()["detail"]
    certo = registrar("2026-10-21")
    assert certo > errado
    r = desfazer(errado)
    assert r.status_code == 409 and "Outro envio por fora deste espelho" in r.json()["detail"]
    assert _externo(eid)[0][0] == "2026-10-21"
    assert desfazer(certo).status_code == 200 and _externo(eid)[0][0] is None


def test_dois_desfazer_do_envio_do_espelho_simultaneos_dao_um_200_e_um_409(client_admin, ambiente_api):
    eid, _, _ = _fora_e_medicao(client_admin, ambiente_api)
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer"))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (espelhos.ENVIO_EXTERNO_DESFEITO,)).fetchone()[0] == 1
    finally:
        c.close()


def test_desfazer_o_envio_do_espelho_duas_vezes_ou_sem_registro_recusa(client_admin, ambiente_api):
    eid, _, _ = _fora_e_medicao(client_admin, ambiente_api)
    assert client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer").status_code == 200
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 409 and "já foi desfeito" in r.json()["detail"]
    e2, _ = _pronto(client_admin, ambiente_api, numero=41)
    r = client_admin.post(f"/api/espelhos/{e2}/envio-externo/desfazer")
    assert r.status_code == 422 and "não tem envio por fora" in r.json()["detail"]
    assert client_admin.post("/api/espelhos/999/envio-externo/desfazer").status_code == 404


def test_desfazer_o_envio_do_espelho_depois_de_60_segundos_recusa(client_admin, ambiente_api, monkeypatch):
    import datetime
    from app import tempo
    eid, _, _ = _fora_e_medicao(client_admin, ambiente_api)
    agora = tempo.agora_utc()
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora + datetime.timedelta(seconds=62))
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 409 and "prazo para desfazer passou" in r.json()["detail"]
    assert _externo(eid)[0][0] == "2026-10-20"


def test_desfazer_o_envio_do_espelho_so_quem_registrou_ou_o_administrador(client, client_admin, ambiente_api):
    conn = db.get_conn()
    auth.criar_usuario(conn, "Eng", "eng@l.com", "senha-forte-123", "engenharia")
    auth.criar_usuario(conn, "Eng 2", "eng2@l.com", "senha-forte-123", "engenharia")
    conn.close()
    eid, _ = _pronto(client_admin, ambiente_api)
    _login(client, "eng@l.com")
    assert client.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"}).status_code == 200
    _login(client, "eng2@l.com")
    r = client.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 403 and "Só quem registrou" in r.json()["detail"]
    assert _externo(eid)[0][0] == "2026-10-20"
    _login(client, "eng@l.com")
    assert client.post(f"/api/espelhos/{eid}/envio-externo/desfazer").status_code == 200


def test_desfazer_o_envio_do_espelho_recusa_depois_do_envio_pelo_sistema(client_admin, ambiente_api, monkeypatch):
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    eid, _, corpo = _fora_e_medicao(client_admin, ambiente_api)
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True}).status_code == 200
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 409 and "Algo aconteceu" in r.json()["detail"]


def test_api_anexo_fora_na_medicao_do_escape(client_admin, ambiente_api):
    """#955 (P32): a carta anexada depois na medicao criada pelo espelho direto; baixa pelo mesmo endereco."""
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={"numero": 40, "competencia": "2026-01", "entradas": {"medicao": "1.000,01"}})
    assert r.status_code == 201, r.text
    mid = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()["medicoes"][0]["id"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["pode_anexar_fora"] is True
    pdf = _pdf_com_texto("Carta")
    r = client_admin.post(f"/api/medicoes/{mid}/anexos-fora", data={"tipo": "carta"},
                          files={"arquivo": ("carta.pdf", pdf, "application/pdf")})
    assert r.status_code == 201, r.text
    [a] = r.json()["anexos_fora"]
    assert (a["tipo"], a["nome"]) == ("carta", "carta.pdf")
    assert client_admin.get(f"/api/medicoes/{mid}/anexos-fora/{a['id']}").content == pdf
    r = client_admin.post(f"/api/medicoes/{mid}/anexos-fora", data={"tipo": "oficio"},
                          files={"arquivo": ("x.pdf", pdf, "application/pdf")})
    assert r.status_code == 422 and "carta ou a planilha" in r.json()["detail"]


# --- o e-mail que saiu com a marca final por gravar, e o que ficou sem confirmacao --------------------------------

@pytest.mark.parametrize("reenvio", [False, True])
def test_espelho_que_saiu_sem_a_marca_final_conclui_o_registro(client_admin, ambiente_api, monkeypatch, reenvio):
    """Tambem no reenvio confirmado, em que o registro por fora nao cabe (a versao ja' tem um envio)."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    if reenvio:
        assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 200
        c = db.get_conn()
        c.execute("UPDATE envios SET enviado_em=datetime(enviado_em,'-1 day')"); c.commit(); c.close()
        corpo = {**corpo, "reenviar": True}
    marca_final_falha(monkeypatch)
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 500
    reserva = client_admin.get(f"/api/espelhos/{eid}").json()["reserva"]      # o que o aviso do passo mostra
    assert (reserva["tabela"], reserva["id"]) == ("espelhos", eid) and reserva["ja_saiu"].startswith("Este e-mail já saiu")
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True})
    assert r.status_code == 409 and r.json()["detail"]["ja_saiu"] is True
    if not reenvio:
        r = client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"})
        assert r.status_code == 422 and "conclua o registro do envio" in r.json()["detail"]
    concluir_o_registro(client_admin, "espelhos", eid)
    assert client_admin.get(f"/api/espelhos/{eid}").json()["reserva"] is None
    assert client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["estado"] == "espelho_enviado"
    assert len(falso.enviados) == (2 if reenvio else 1)


def test_cancelar_com_o_envio_do_espelho_retido_diz_a_saida_certa(client_admin, ambiente_api, monkeypatch):
    """O e-mail que o sistema sabe que saiu se conclui: liberado, sairia de novo. O que ele nao sabe se saiu, a pessoa
    confere nos Enviados de quem o iniciou."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    mid = client_admin.get(f"/api/espelhos/{eid}").json()["medicoes"][0]["id"]
    c = db.get_conn()
    c.execute("UPDATE espelhos SET envio_reservado_em=datetime('now','-20 minutes'), envio_reservado_por=1 WHERE id=?", (eid,)); c.commit()
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"})
    assert r.status_code == 422 and r.json()["detail"].endswith(
        "confira a caixa de Enviados de Admin no Outlook: se o e-mail NÃO saiu, libere o envio; se saiu, registre o envio externo."), r.text
    c.execute("UPDATE espelhos SET envio_reservado_em=NULL WHERE id=?", (eid,)); c.commit(); c.close()
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    marca_final_falha(monkeypatch)
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 500
    r = client_admin.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"})
    assert r.status_code == 422 and "o espelho desta medição não foi concluído. Este e-mail já saiu em" in r.json()["detail"], r.text
    assert r.json()["detail"].endswith("conclua o registro do envio.") and "libere" not in r.json()["detail"]


def test_registro_por_fora_encerra_o_espelho_sem_confirmacao_e_nao_se_desfaz(client_admin, ambiente_api):
    eid, _ = _pronto(client_admin, ambiente_api)
    c = db.get_conn()
    c.execute("UPDATE espelhos SET envio_reservado_em=datetime('now','-20 minutes'), envio_reservado_por=1 WHERE id=?", (eid,))
    c.commit(); c.close()
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"})
    assert r.status_code == 200 and r.json()["desfaz"] is False         # a tela nao oferece o Desfazer
    assert _estado(eid) == ({"envio_id": None, "envio_reservado_em": None}, 0)
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo/desfazer")
    assert r.status_code == 409 and "encerrou o envio retido" in r.json()["detail"]


def test_reenvio_sem_confirmacao_se_encerra_e_o_primeiro_envio_pede_o_registro_externo(client_admin, ambiente_api, monkeypatch):
    """A versao que ja' tem um envio nao aceita o registro por fora: a mensagem manda encerrar."""
    eid, corpo = _pronto(client_admin, ambiente_api)
    falso = CorreioFalso(falha=correio.EnvioIncerto(None, "x", []))
    monkeypatch.setattr(correio, "cliente", falso)
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo)
    assert r.status_code == 500 and "se saiu, registre o envio externo" in r.json()["detail"]
    assert client_admin.get(f"/api/espelhos/{eid}").json()["reserva"]["saida"] == "por_fora"
    r = client_admin.post(f"/api/espelhos/{eid}/envio-externo", json={"enviado_em": "2026-10-20"})
    assert r.status_code == 422 and re.match(CEDO_PARA_REGISTRAR, r.json()["detail"]), r.text
    c = db.get_conn()
    c.execute("UPDATE espelhos SET envio_reservado_em=NULL, envio_reservado_por=NULL"); c.commit(); c.close()
    falso.falha = None
    assert client_admin.post(f"/api/espelhos/{eid}/enviar", json=corpo).status_code == 200
    falso.falha = correio.EnvioIncerto(None, "x", [])
    r = client_admin.post(f"/api/espelhos/{eid}/enviar", json={**corpo, "reenviar": True})
    assert r.status_code == 500 and "se saiu, encerre o envio" in r.json()["detail"]
    assert client_admin.get(f"/api/espelhos/{eid}").json()["reserva"]["saida"] == "encerrar"
    encerrar_o_envio(client_admin, "espelhos", eid)
    d = client_admin.get(f"/api/espelhos/{eid}").json()
    assert d["reserva"] is None and d["envio"] is not None and d["medicoes"][0]["estado"] == "espelho_enviado"

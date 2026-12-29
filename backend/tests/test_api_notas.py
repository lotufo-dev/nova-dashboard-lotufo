"""Rotas da nota (bloco 3). O texto lido do PDF e' injetado por monkeypatch em
`notas.leitura_pdf.texto_de_pdf_com_limite` (mesma razao de test_notas.py: o PDF de mentira do conftest
nao devolve acentos); o PDF enviado e' valido para as guardas de upload."""
import json

import pytest

from app import auth, db, entidades, notas, protocolo
from tests import ficticios
from tests.conftest import _pdf_com_texto, novo_contrato
from tests.test_api_espelhos import ambiente_api  # noqa: F401  (fixture: MT-402 ativa no banco do client)
from tests.test_notas import _nota_como

PDF = _pdf_com_texto("nota")


def _fixar_texto(monkeypatch, texto):
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: texto)


@pytest.fixture
def medicao_qualquer(client_admin):
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026",
                                                    "objeto": "Obra", "valor_original": "100.000,00"})
    return client_admin.post(f"/api/contratos/{cid}/medicoes",
                             json={"numero": 1, "tipo": "execucao", "competencia": "2026-08"}).json()["id"]


@pytest.fixture
def client_diretoria(client):
    """So' `ver_paineis`: le, nao anexa."""
    conn = db.get_conn()
    auth.criar_usuario(conn, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    r = client.post("/api/auth/login", json={"email": "dir@lotufo.com", "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]
    return client


def test_anexar_nota_e_listar(client_admin, ambiente_api, monkeypatch):
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={"numero": 27, "competencia": "2026-08",
                                                                  "entradas": {"medicao": "719.190,72"}})
    assert r.status_code == 201, r.text
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    saida = next(s for s in esp["saidas"] if s["natureza"] == "medicao")
    mid = next(m["id"] for m in esp["medicoes"] if m["tipo"] == "execucao")
    antes = client_admin.get(f"/api/medicoes/{mid}/notas").json()
    assert antes["faltam"] == 1 and antes["esperadas"][0]["nota_id"] is None and antes["pode_declarar"] and antes["anexar_de_novo"] is False
    _fixar_texto(monkeypatch, _nota_como({**saida, "municipio": "Cuiabá"}, 3106))
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("3106.pdf", PDF, "application/pdf")})
    assert r.status_code == 201, r.text
    assert r.json()["leitura"]["ok"] and r.json()["faltam"] == 0 and r.json()["estado"] == "nota_emitida"
    r = client_admin.get(f"/api/medicoes/{mid}/notas")
    assert r.json()["esperadas"][0]["nota_id"] == r.json()["notas"][0]["nota_id"]
    assert r.json()["notas"][0]["confirmacao"] == "aguardando_rm" and r.json()["notas"][0]["conferencia"] == []
    assert r.json()["pode_declarar"] is False
    # o documento local baixa pela rota da medicao
    doc = next(d for d in client_admin.get(f"/api/medicoes/{mid}").json()["documentos"] if d["tipo_doc"] == "nfs")
    assert doc["numero_nf"] == "3106" and doc["fonte"] == "operacao"
    assert client_admin.get(f"/api/medicoes/{mid}/documentos/{doc['id']}").status_code == 200


def _anexar_como_do_orgao(cl, mid, nome="3106.pdf"):
    r = cl.post(f"/api/medicoes/{mid}/documentos", files={"arquivo": (nome, PDF, "application/pdf")})
    assert r.status_code == 201, r.text
    return r.json()["documento_id"]


def test_nota_solta_primeiro_como_documento_do_orgao_passa_a_valer_como_nota(client_admin, ambiente_api, monkeypatch):
    """O mesmo PDF solto antes em "Anexar o que o órgão mandou" e depois no passo Notas vira a nota: vai no envio. A troca
    fica no historico, e soltar de novo e' so' arquivo repetido."""
    r = client_admin.post(f"/api/contratos/{ambiente_api}/espelho", json={"numero": 27, "competencia": "2026-08",
                                                                         "entradas": {"medicao": "719.190,72"}})
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    mid = esp["medicoes"][0]["id"]
    documento_id = _anexar_como_do_orgao(client_admin, mid, "recebido.pdf")
    _fixar_texto(monkeypatch, _nota_como({**esp["saidas"][0], "municipio": "Cuiabá"}, 3106))
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("3106.pdf", PDF, "application/pdf")}).json()
    conn = db.get_conn()
    assert [(d["id"], d["nome"], d["numero_nf"]) for d in protocolo._docs_nota(conn, [mid])] == [(documento_id, "3106.pdf", "3106")]
    assert (r["documento_id"], r["repetido"], r["estado"]) == (documento_id, False, "nota_emitida")
    antes, depois = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='medicao.documento' ORDER BY id DESC LIMIT 1").fetchone()
    assert json.loads(antes) == {"documento_id": documento_id, "tipo_doc": "evidencia_orgao", "nome": "recebido.pdf"}
    assert json.loads(depois) == {"documento_id": documento_id, "tipo_doc": "nfs", "nome": "3106.pdf"}
    conn.close()
    assert client_admin.get(f"/api/medicoes/{mid}/documentos/{documento_id}").status_code == 200
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("3106.pdf", PDF, "application/pdf")}).json()
    assert (r["documento_id"], r["repetido"]) == (documento_id, True)


def test_nota_sem_leitura_solta_antes_como_documento_do_orgao_aceita_os_dados_digitados(client_admin, medicao_qualquer, monkeypatch):
    mid = medicao_qualquer
    _anexar_como_do_orgao(client_admin, mid)
    _fixar_texto(monkeypatch, "leiaute desconhecido")
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("nota.pdf", PDF, "application/pdf")}).json()
    assert [d["nome"] for d in client_admin.get(f"/api/medicoes/{mid}/notas").json()["documentos_sem_nota"]] == ["nota.pdf"]
    r = client_admin.post(f"/api/medicoes/{mid}/notas/manual", json={"documento_id": r["documento_id"], "numero": 9024,
                                                                     "emissao": "2026-09-15", "valor": "1.000,01"})
    assert r.status_code == 200, r.text


def test_documento_do_orgao_solto_por_engano_em_notas_tem_volta(client_admin, medicao_qualquer, monkeypatch):
    """Solto de novo em "Anexar o que o órgão mandou", o PDF sem leitura volta a ser documento do orgao, com a troca no
    historico. A nota lida ou digitada nao muda de tipo por ali."""
    mid = medicao_qualquer
    documento_id = _anexar_como_do_orgao(client_admin, mid, "boletim.pdf")
    _fixar_texto(monkeypatch, "BOLETIM DE MEDIÇÃO")
    client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("solto.pdf", PDF, "application/pdf")})

    def no_orgao():
        return client_admin.post(f"/api/medicoes/{mid}/documentos", files={"arquivo": ("boletim.pdf", PDF, "application/pdf")}).json()
    pendentes = lambda: client_admin.get(f"/api/medicoes/{mid}/notas").json()["documentos_sem_nota"]        # noqa: E731
    assert len(pendentes()) == 1
    assert no_orgao() == {"documento_id": documento_id, "repetido": False} and pendentes() == []
    conn = db.get_conn()
    assert tuple(conn.execute("SELECT tipo_doc, nome FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()) == (
        "evidencia_orgao", "boletim.pdf")
    antes, depois = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='medicao.documento' ORDER BY id DESC LIMIT 1").fetchone()
    assert (json.loads(antes)["tipo_doc"], json.loads(depois)["tipo_doc"]) == ("nfs", "evidencia_orgao")
    assert client_admin.get(f"/api/medicoes/{mid}/documentos/{documento_id}").status_code == 200
    assert no_orgao() == {"documento_id": documento_id, "repetido": True}
    client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("nota.pdf", PDF, "application/pdf")})
    r = client_admin.post(f"/api/medicoes/{mid}/notas/manual", json={"documento_id": documento_id, "numero": 9024,
                                                                     "emissao": "2026-09-15", "valor": "1.000,01"})
    assert r.status_code == 200, r.text
    assert no_orgao()["repetido"]
    assert conn.execute("SELECT tipo_doc FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()[0] == "nfs"
    conn.close()


def test_upload_que_nao_e_pdf_e_415(client_admin, medicao_qualquer):
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas", files={"arquivo": ("x.pdf", b"nao e pdf", "application/pdf")})
    assert r.status_code == 415
    assert client_admin.post("/api/medicoes/99999/notas", files={"arquivo": ("x.pdf", PDF, "application/pdf")}).status_code == 404


def test_pdf_ilegivel_vira_documento_e_manual_valida_numero_e_valor(client_admin, medicao_qualquer, monkeypatch):
    _fixar_texto(monkeypatch, "")
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas", files={"arquivo": ("scan.pdf", PDF, "application/pdf")})
    assert r.status_code == 201 and r.json()["nota_id"] is None and r.json()["leitura"]["motivo"] == "sem-texto"
    doc = r.json()["documento_id"]
    # o PDF sem nota continua listado para a pessoa informar os dados depois
    assert [d["documento_id"] for d in client_admin.get(f"/api/medicoes/{medicao_qualquer}/notas").json()["documentos_sem_nota"]] == [doc]
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas/manual",
                          json={"documento_id": doc, "numero": 0, "emissao": "2026-09-14", "valor": "1,00"})
    assert r.status_code == 422
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas/manual",
                          json={"documento_id": doc, "numero": 3106, "emissao": "2026-09-14", "valor": "719.190,72"})
    assert r.status_code == 200 and r.json()["nota_id"], r.text
    assert r.json()["conferencia"] == []       # medicao sem valor: nada a conferir
    assert client_admin.get(f"/api/medicoes/{medicao_qualquer}/notas").json()["documentos_sem_nota"] == []


def test_nota_digitada_em_obra_de_consorcio_so_entra_com_a_empresa_dita(client_admin, medicao_qualquer, monkeypatch):
    """A nota da parceira digitada virava nota da empresa: travava o passo e somava no em aberto. Em consorcio a rota so'
    aceita a nota dita da propria empresa; a de outra fica como arquivo, e nada e' gravado."""
    _fixar_texto(monkeypatch, "")
    base = f"/api/medicoes/{medicao_qualquer}/notas"
    assert client_admin.get(base).json()["consorcio"] is False
    c = db.get_conn()
    try:
        eid = entidades.criar(c, 1, {"nome": "Consórcio Gama", "cnpj": ficticios.INTEGRA, "papel": "consorcio", "coligada_rm": 90})
        c.execute("UPDATE contratos SET entidade_id=? WHERE id=(SELECT contrato_id FROM medicoes WHERE id=?)", (eid, medicao_qualquer))
        c.commit()
    finally:
        c.close()
    doc = client_admin.post(base, files={"arquivo": ("scan.pdf", PDF, "application/pdf")}).json()["documento_id"]
    corpo = {"documento_id": doc, "numero": 555, "emissao": "2026-09-14", "valor": "1.000,01"}
    for emissor in ({}, {"emissor": "outra"}):
        r = client_admin.post(f"{base}/manual", json={**corpo, **emissor})
        assert r.status_code == 422 and "a de outra empresa do consórcio fica só como arquivo" in r.json()["detail"], r.text
    d = client_admin.get(base).json()
    assert d["consorcio"] is True and d["notas"] == [] and [x["documento_id"] for x in d["documentos_sem_nota"]] == [doc]
    r = client_admin.post(f"{base}/manual", json={**corpo, "emissor": "lotufo"})
    assert r.status_code == 200 and r.json()["nota_id"], r.text


def test_pdf_de_outra_empresa_do_consorcio_guarda_a_resposta_e_tem_volta(client_admin, medicao_qualquer, monkeypatch):
    """Dita de outra empresa, a nota sem leitura para de pedir numero, data e valor, tambem depois de recarregar. A resposta
    errada tem volta: registrar a nota como da Lotufo a troca."""
    _fixar_texto(monkeypatch, "")
    base = f"/api/medicoes/{medicao_qualquer}/notas"

    def anexar(conteudo):
        return client_admin.post(base, files={"arquivo": ("scan.pdf", conteudo, "application/pdf")}).json()["documento_id"]

    def lista():
        return [(x["documento_id"], x["outra_empresa"]) for x in client_admin.get(base).json()["documentos_sem_nota"]]

    doc, outro = anexar(PDF), anexar(PDF + b"%outro")
    assert client_admin.post(f"{base}/de-outra-empresa", json={"documento_id": doc}).status_code == 422      # obra propria
    c = db.get_conn()
    try:
        eid = entidades.criar(c, 1, {"nome": "Consórcio Gama", "cnpj": ficticios.INTEGRA, "papel": "consorcio", "coligada_rm": 90})
        c.execute("UPDATE contratos SET entidade_id=? WHERE id=(SELECT contrato_id FROM medicoes WHERE id=?)", (eid, medicao_qualquer))
        c.commit()
    finally:
        c.close()
    assert lista() == [(doc, False), (outro, False)]
    for _ in range(2):                  # a segunda vez nao muda nada
        assert client_admin.post(f"{base}/de-outra-empresa", json={"documento_id": doc}).status_code == 200
    assert lista() == [(doc, True), (outro, False)]
    assert client_admin.post(f"{base}/de-outra-empresa", json={"documento_id": 99999}).status_code == 422
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='medicao.documento' AND depois LIKE '%\"emissor\"%'").fetchone()[0] == 1
        assert c.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 0
    finally:
        c.close()
    r = client_admin.post(f"{base}/manual", json={"documento_id": doc, "numero": 555, "emissao": "2026-09-14",
                                                  "valor": "1.000,01", "emissor": "lotufo"})
    assert r.status_code == 200 and r.json()["nota_id"], r.text
    assert lista() == [(outro, False)]
    r = client_admin.post(f"{base}/de-outra-empresa", json={"documento_id": doc})           # ja' e' a nota 555
    assert r.status_code == 422 and "já tem nota registrada" in r.json()["detail"]


def test_declarar_vincular_e_justificar(client_admin, ambiente_api, monkeypatch):
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={"numero": 28, "competencia": "2026-09",
                                                                  "entradas": {"medicao": "1.000,00"}})
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    mid = next(m["id"] for m in esp["medicoes"] if m["tipo"] == "execucao")
    # sem nota: declarar e' recusado
    assert client_admin.post(f"/api/medicoes/{mid}/notas/completa", json={"justificativa": "x"}).status_code == 422
    # o vinculo manual com NF do RM saiu: a rota nao existe mais e a lista nao vem na resposta
    assert "candidatas_rm" not in client_admin.get(f"/api/medicoes/{mid}/notas").json()
    assert client_admin.post(f"/api/medicoes/{mid}/notas/vincular", json={"nota_id": 1}).status_code in (404, 405)
    # issue #996: a justificativa escrita da nota divergente saiu (a janela do "Validar" a substitui)
    assert client_admin.post("/api/notas/99999/justificar", json={"justificativa": "ok"}).status_code in (404, 405)


def test_sem_permissao_nao_anexa(medicao_qualquer, client_diretoria):
    # ordem dos parametros = ordem de login: a medicao nasce com o admin, depois entra a diretoria
    r = client_diretoria.post(f"/api/medicoes/{medicao_qualquer}/notas", files={"arquivo": ("a.pdf", PDF, "application/pdf")})
    assert r.status_code == 403
    assert client_diretoria.get(f"/api/medicoes/{medicao_qualquer}/notas").status_code == 200


def test_previa_por_fora_so_para_quem_pode_registrar(medicao_qualquer, client_diretoria):
    r = client_diretoria.get("/api/notas/envio-externo/pendencias",
                             params={"medicao_ids": [medicao_qualquer], "enviado_em": "2026-09-15"})
    assert r.status_code == 403


def test_sem_permissao_nao_libera_o_envio_sem_a_outra_metade(medicao_qualquer, client_diretoria):
    """Issue #188: a saida de emergencia e' de quem edita; quem so' consulta le as metades."""
    r = client_diretoria.post(f"/api/medicoes/{medicao_qualquer}/envio-sem-a-outra",
                              json={"justificativa": "notas do reajuste presas no faturamento"})
    assert r.status_code == 403
    assert client_diretoria.get(f"/api/medicoes/{medicao_qualquer}/par").json()["metades"] == []


def test_valor_acima_do_teto_da_422_na_nota_manual(client_admin, medicao_qualquer, monkeypatch):
    """A-08 (testes de quebra 10/10/2026): valor acima de int64 estourava o INSERT (500)."""
    _fixar_texto(monkeypatch, "")
    doc = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas",
                            files={"arquivo": ("scan.pdf", PDF, "application/pdf")}).json()["documento_id"]
    corpo = {"documento_id": doc, "numero": 3106, "emissao": "2026-09-14"}
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas/manual", json={**corpo, "valor": "99999999999999999999,00"})
    assert r.status_code == 422 and "máximo aceito (R$ 99.999.999.999,99)" in r.json()["detail"]
    r = client_admin.post(f"/api/medicoes/{medicao_qualquer}/notas/manual", json={**corpo, "valor": "99.999.999.999,99"})
    assert r.status_code == 200, r.text


def test_protocolo_feito_fora_depois_da_nota_pelo_caminho_real(client_admin, ambiente_api, monkeypatch):
    """Gate Sol S4 (10/10/2026): sem fabricar estado por SQL -- espelho, nota anexada pela API, protocolo."""
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={"numero": 29, "competencia": "2026-08",
                                                                  "entradas": {"medicao": "719.190,72"}})
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    saida = next(s for s in esp["saidas"] if s["natureza"] == "medicao")
    mid = next(m["id"] for m in esp["medicoes"] if m["tipo"] == "execucao")
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "espelho_gerado"
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-09-20"})
    assert r.status_code == 422 and "Nota fiscal ainda não emitida" in r.json()["detail"]
    _fixar_texto(monkeypatch, _nota_como({**saida, "municipio": "Cuiabá"}, 2290))
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("2290.pdf", PDF, "application/pdf")})
    assert r.status_code == 201 and r.json()["estado"] == "nota_emitida", r.text
    r = client_admin.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-09-20"})
    assert r.status_code == 201 and r.json()["ressalva"] is None, r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"


# --- issue #289 (PR #382) e #284: da planilha/carta enviada ao espelho, pelo boletim do orgao ------------------

def _planilha_enviada(cl, cid, numero=27, competencia="2026-08", valor="719.190,72"):
    from tests.test_api_medicoes import _arquivos_planilha
    r = cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha(f"oficio {numero}"),
                data={"numero": numero, "competencia": competencia, "periodo_inicio": f"{competencia}-01",
                      "periodo_fim": f"{competencia}-28", "valor": valor})
    assert r.status_code == 201, r.text
    mid = r.json()["medicao_id"]
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-09-02", "meio": "Balcão"})
    assert r.status_code == 201, r.text
    return mid


def _boletim_do_orgao(cl, mid, valor="719.190,72"):
    from tests.test_api_medicoes import _registrar_boletim
    r = _registrar_boletim(cl, mid, valor=valor, data="2026-09-10", numero="SMO 27/2026")
    assert r.status_code == 201, r.text


def test_prevista_planilha_enviada_espelho_e_nota_de_ponta_a_ponta(client_admin, ambiente_api, monkeypatch):
    """prevista -> planilha registrada -> enviada -> boletim -> espelho gerado -> enviado ao faturamento -> nota."""
    cid = ambiente_api
    conn = db.get_conn()
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (?, 27, 'execucao', '2026-08', 'prevista')", (cid,))
    conn.commit(); conn.close()
    mid = _planilha_enviada(client_admin, cid)
    _boletim_do_orgao(client_admin, mid)
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}}
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.status_code == 200, p.text
    assert p.json()["medicoes"][0]["existente"] not in ("espelho_gerado", "espelho_enviado")   # 1o espelho
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    # o pedido congelado no envio nao muda; so' o estado anda
    assert (d["estado"], d["valor_protocolado_centavos"], d["planilha_enviada_em"]) == (
        "espelho_gerado", 719_190_72, "2026-09-02")
    eid = r.json()["espelho_id"]
    pe = client_admin.get(f"/api/espelhos/{eid}/envio").json()
    e = client_admin.post(f"/api/espelhos/{eid}/enviar", json={k: pe[k] for k in ("para", "copia", "assunto", "corpo")})
    assert e.status_code == 200, e.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "espelho_enviado"
    esp = client_admin.get(f"/api/espelhos/{eid}").json()
    saida = next(s for s in esp["saidas"] if s["natureza"] == "medicao")
    _fixar_texto(monkeypatch, _nota_como({**saida, "municipio": "Cuiabá"}, 3107))
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("3107.pdf", PDF, "application/pdf")})
    assert r.status_code == 201, r.text
    assert r.json()["estado"] == "nota_emitida"


def test_orgao_aprova_valor_diferente_do_pedido_e_o_espelho_sai_pelo_aprovado(client_admin, ambiente_api):
    """Caso de 05/11/2026: pedido enviado X, Rev01 com outro valor tambem enviada por fora, o orgao aprova Y. Antes da
    #284 o espelho so' aceitava X e a medicao travava. Com o boletim, a previa vem com Y, o espelho sai com Y e o
    pedido continua o da 1a versao enviada."""
    from tests.test_api_medicoes import _arquivos_planilha
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid, valor="719.190,72")
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={"periodo_inicio": "2026-08-01", "periodo_fim": "2026-08-28", "valor": "721.002,15",
                                "motivo": "Rev01: valor da supervisora"})
    assert r.status_code == 201, r.text
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-09-03", "meio": "Outlook"})
    assert r.status_code == 201, r.text
    # sem o boletim: o valor travado e' o pedido; o aprovado digitado nao e' recusado, a diferenca aparece (#955)
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "722.517,33"}}
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert r.status_code == 200 and r.json()["travados"][0]["diferenca_centavos"] == 3_326_61, r.text
    _boletim_do_orgao(client_admin, mid, valor="722.517,33")
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json={**corpo, "entradas": {}})
    assert p.status_code == 200, p.text
    assert p.json()["medicoes"][0]["valor_centavos"] == 722_517_33
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert r.status_code == 201, r.text
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    assert sum(s["valor"] for s in esp["saidas"] if s["natureza"] == "medicao") == 722_517_33
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"], d["valor_atestado_centavos"]) == (
        "espelho_gerado", 719_190_72, 722_517_33)


def test_espelho_da_planilha_com_outro_valor_mostra_a_diferenca_e_outra_competencia_e_recusada(client_admin, ambiente_api):
    """O espelho parte do valor travado (aprovado, senao pedido) e da competencia da planilha/carta. #955 (P16): o valor
    digitado diferente so' mostra a diferenca; a competencia diferente continua recusada."""
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    outro = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,73"}}
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=outro)
    assert r.status_code == 200 and r.json()["travados"][0]["diferenca_centavos"] == 1, r.text
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={**outro, "competencia": "2026-09",
                                                                  "entradas": {"medicao": "719.190,72"}})
    assert r.status_code == 422 and "competência 08/2026" in r.json()["detail"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"]) == ("planilha_enviada", 719_190_72)


def test_espelho_da_prevista_promove_a_medicao(client_admin, ambiente_api):
    """Nota do revisor (PR #382): a prevista recebia 422 "depois de protocolada" ao gerar o espelho. Desde a #284 a
    prevista sem boletim segue com a justificativa."""
    cid = ambiente_api
    conn = db.get_conn()
    mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                       "VALUES (?, 31, 'execucao', '2026-08', 'prevista')", (cid,)).lastrowid
    conn.commit(); conn.close()
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={"numero": 31, "competencia": "2026-09", "entradas": {"medicao": "1.000,01"},
                                "justificativa_sem_boletim": "Órgão não emite boletim nesta obra"})
    assert r.status_code == 201, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"], d["competencia"]) == ("espelho_gerado", 1_000_01, "2026-09")


def test_espelho_gerado_de_novo_nao_reescreve_o_pedido_enviado(client_admin, ambiente_api):
    """Rodada 2 (PR #382): gerar o espelho de novo com outro valor nao muda o pedido enviado (#955: o outro valor nao
    e' mais recusado; a diferenca aparece na previa); com o mesmo valor, a versao nova sai e a medicao nao muda."""
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    _boletim_do_orgao(client_admin, mid)
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}}
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).status_code == 201
    divergente = {**corpo, "entradas": {"medicao": "1,00"}}
    r = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=divergente)
    assert r.status_code == 200 and r.json()["travados"][0]["diferenca_centavos"] == 100 - 719_190_72, r.text
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=divergente).status_code == 201
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={**corpo, "competencia": "2026-09"})
    assert r.status_code == 422 and "competência 08/2026" in r.json()["detail"]
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"], d["valor_protocolado_origem"], d["competencia"]) == (
        "espelho_gerado", 719_190_72, "manual", "2026-08")
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["valor_protocolado_centavos"], d["valor_protocolado_origem"]) == (719_190_72, "manual")


def test_pedido_enviado_nao_se_edita_a_mao_depois_do_espelho(client_admin, ambiente_api):
    """Rodada 2 (PR #382): em espelho_gerado (fora dos estados da planilha/carta), o PUT do protocolado continua 422."""
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    _boletim_do_orgao(client_admin, mid)
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json={
        "numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}}).status_code == 201
    r = client_admin.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "1,00"})
    assert r.status_code == 422 and "congelou no envio da planilha/carta" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["valor_protocolado_centavos"] == 719_190_72


def test_boletim_recusado_com_revisao_registrada_e_nao_enviada(client_admin, ambiente_api):
    """Revisor (rodada 4): com a Rev01 registrada e nao enviada, o boletim e' recusado; senao a medicao iria a
    boletim_recebido, onde a revisao nao se envia mais e o espelho a espera. Enviada a Rev01, o boletim entra e o
    espelho sai pelo aprovado."""
    from tests.test_api_medicoes import _arquivos_planilha, _registrar_boletim
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={"periodo_inicio": "2026-08-01", "periodo_fim": "2026-08-28", "valor": "700.000,01",
                                "motivo": "Rev01: supervisora devolveu"})
    assert r.status_code == 201, r.text
    r = _registrar_boletim(client_admin, mid, valor="700.000,01", data="2026-09-10", numero="SMO 27/2026")
    assert r.status_code == 422 and "revisão registrada e não enviada" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-09-03", "meio": "Balcão"})
    assert r.status_code == 201, r.text
    _boletim_do_orgao(client_admin, mid, valor="700.000,01")
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "700.000,01"}})
    assert r.status_code == 201, r.text


def test_planilha_gerada_vai_ao_espelho_sem_o_envio_so_com_justificativa(client_admin, ambiente_api):
    """Issue #460 (decisao do dono de 07/11/2026): a planilha/carta gerada, sem envio registrado, segue ao espelho por
    "seguir sem boletim" com justificativa, em todas as obras; a recusa de antes (PR #382, rodada 2) saiu."""
    from tests.test_api_medicoes import _arquivos_planilha
    cid = ambiente_api
    r = client_admin.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio 27"),
                          data={"numero": 27, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                                "periodo_fim": "2026-08-31", "valor": "719.190,72"})
    mid = r.json()["medicao_id"]
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}}
    p = client_admin.post(f"/api/contratos/{cid}/espelho/previa", json=corpo)
    assert p.status_code == 200 and p.json()["medicoes"][0]["sem_boletim"] is True, p.text
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo)
    assert r.status_code == 422 and "seguir sem boletim" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_gerada"
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={**corpo, "justificativa_sem_boletim": "medição enviada ao órgão por fora"})
    assert r.status_code == 201, r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "espelho_gerado"


def test_espelho_recusa_com_a_revisao_saindo_pelo_sistema(client_admin, ambiente_api):
    """Rodada 2 (PR #382): com uma versao reservada para o envio ao protocolo, o espelho espera o e-mail terminar."""
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    conn = db.get_conn()
    pid = conn.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=?", (mid,)).fetchone()[0]
    conn.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, envio_reservado_por) "
                 "VALUES (?,?,datetime('now'),1)", (mid, pid))
    conn.commit(); conn.close()
    r = client_admin.post(f"/api/contratos/{cid}/espelho",
                          json={"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}})
    assert r.status_code == 422 and "está sendo enviada ao órgão" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"


def test_espelho_espera_a_revisao_registrada_ser_enviada(client_admin, ambiente_api):
    """Rodada extra (PR #382): Original enviada, Rev01 registrada e nao enviada: o espelho e' recusado (previa e
    geracao), a medicao fica em planilha_enviada; enviada a Rev01 por fora, o espelho passa com o pedido congelado."""
    from tests.test_api_medicoes import _arquivos_planilha
    cid = ambiente_api
    mid = _planilha_enviada(client_admin, cid)
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("rev01"),
                          data={"periodo_inicio": "2026-08-01", "periodo_fim": "2026-08-28", "valor": "700.000,01",
                                "motivo": "Rev01: supervisora devolveu"})
    assert r.status_code == 201, r.text
    corpo = {"numero": 27, "competencia": "2026-08", "entradas": {"medicao": "719.190,72"}}
    for rota in ("espelho/previa", "espelho"):
        r = client_admin.post(f"/api/contratos/{cid}/{rota}", json=corpo)
        assert r.status_code == 422 and "revisão da planilha/carta registrada e não enviada" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"
    r = client_admin.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-09-03", "meio": "Balcão"})
    assert r.status_code == 201, r.text
    _boletim_do_orgao(client_admin, mid)
    assert client_admin.post(f"/api/contratos/{cid}/espelho", json=corpo).status_code == 201
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["valor_protocolado_centavos"]) == ("espelho_gerado", 719_190_72)


# --- issue #996: o "Validar" do passo Notas ---------------------------------------------------------------------------

def _nota_anexada(client_admin, cid, monkeypatch, iss_mais=0, valor_mais=0):
    """Espelho gerado e a nota anexada com o ISS ou o valor bruto acima dos da saida (em centavos)."""
    from app import espelho
    r = client_admin.post(f"/api/contratos/{cid}/espelho", json={"numero": 27, "competencia": "2026-08",
                                                                  "entradas": {"medicao": "719.190,73"}})
    assert r.status_code == 201, r.text
    esp = client_admin.get(f"/api/espelhos/{r.json()['espelho_id']}").json()
    saida = {**next(s for s in esp["saidas"] if s["natureza"] == "medicao"), "municipio": "Cuiabá"}
    mid = next(m["id"] for m in esp["medicoes"] if m["tipo"] == "execucao")
    texto = _nota_como({**saida, "valor": saida["valor"] + valor_mais}, 3107)
    texto = texto.replace("Vl. ISSQN: R$" + espelho._fmt(saida["iss"]), "Vl. ISSQN: R$" + espelho._fmt(saida["iss"] + iss_mais))
    _fixar_texto(monkeypatch, texto)
    r = client_admin.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("3107.pdf", PDF, "application/pdf")})
    assert r.status_code == 201, r.text
    return mid, r.json()


def test_validar_grupo_2_pede_a_confirmacao_e_dois_cliques_dao_um_200_e_um_409(client_admin, ambiente_api, monkeypatch):
    import threading
    mid, anexada = _nota_anexada(client_admin, ambiente_api, monkeypatch, iss_mais=301)
    assert anexada["estado"] != "nota_emitida"               # a nota arrastada de grupo 2 espera o "Validar"
    (x,) = client_admin.get(f"/api/medicoes/{mid}/notas").json()["a_validar"]
    assert x["grupo"] == 2 and [d["campo"] for d in x["diferencas"] if d["grau"] == "divergente"] == ["iss"]
    r = client_admin.post(f"/api/medicoes/{mid}/notas/validar", json={})
    assert r.status_code == 409 and r.json()["detail"] == notas.CONFIRMAR_DIFERENCAS
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(client_admin.post(f"/api/medicoes/{mid}/notas/validar", json={"confirmar": True}))
    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert client_admin.get(f"/api/medicoes/{mid}/notas").json()["a_validar"] == []
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='nota.validacao'").fetchone()[0] == 1
        assert c.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0] == "nota_emitida"
    finally:
        c.close()


def test_validar_grupo_3_e_409_e_nao_muda_nada(client_admin, ambiente_api, monkeypatch):
    mid, anexada = _nota_anexada(client_admin, ambiente_api, monkeypatch, valor_mais=1)     # um centavo no bruto
    assert anexada["estado"] != "nota_emitida"
    (x,) = client_admin.get(f"/api/medicoes/{mid}/notas").json()["a_validar"]
    assert x["grupo"] == 3
    r = client_admin.post(f"/api/medicoes/{mid}/notas/validar", json={"confirmar": True})
    assert r.status_code == 409 and "A NF 3107 diverge do espelho em valor" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}/notas").json()["a_validar"][0]["grupo"] == 3

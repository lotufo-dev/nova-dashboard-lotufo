"""Envio dos documentos assinados ao orgao (issue #627; SINFRA): previa, envio unico e registrado, reenvio com motivo,
envio por fora e o evento de assinatura com o PDF."""
import json
import re
import threading
import unicodedata

import pytest

from app import auth, cadastro_aplicar, correio, db, graph, sino, tempo
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import _entrar, _registrar_boletim
from tests.test_api_planilha_envio import _cadastro, _corpo, _linha, _por_fora, _pronta
from tests.test_envio_reserva import CEDO_PARA_REGISTRAR, CorreioFalso, concluir_o_registro, marca_final_falha

ENVELOPE = "1A2B3C4D-1111-2222-3333-444455556666"
MB = 1024 * 1024


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    """A SINFRA com o limite de 25 MB por documento, como no cadastro de exemplo."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = _cadastro()
    cad["orgaos"][0]["regras"]["limite_mb_por_documento"] = 25
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    ids = {r["nome_curto"]: r["id"] for r in c.execute("SELECT id, nome_curto FROM contratos")}
    c.commit(); c.close()
    return client_admin, ids["Obra SINFRA"], ids["Obra MTPAR"]


def _pdf(texto: str, nome="assinado.pdf"):
    return (nome, _pdf_com_texto(texto), "application/pdf")


def _arquivos(reajuste=False, justificativa=False, medicao=None):
    out = {"arquivo": medicao or _pdf(f"Docusign Envelope ID: {ENVELOPE} 1a medicao", "Medicao assinada.pdf")}
    if reajuste:
        out["arquivo_reajuste"] = _pdf("Docusign Envelope ID: 9F8E7D6C-AAAA-BBBB-CCCC-DDDDEEEEFFFF reajuste",
                                       "Reajuste assinado.pdf")
    if justificativa:
        out["justificativa"] = _pdf("Justificativa de atraso do cronograma", "Justificativa.pdf")
    return out


def _com_boletim(cl, cid, reajuste=False):
    """Execucao (e o reajuste do par) com a planilha/carta enviada pelo sistema e o boletim do orgao registrado."""
    extra = {"reajuste_valor": "500,00"} if reajuste else {}
    mid, pv = _pronta(cl, cid, **extra)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    hoje = tempo.hoje_local().isoformat()
    assert _registrar_boletim(cl, mid, data=hoje).status_code == 201
    rid = None
    if reajuste:
        rid = _linha("SELECT id FROM medicoes WHERE contrato_id=? AND numero=1 AND tipo='reajuste'", cid)["id"]
        assert _registrar_boletim(cl, rid, valor="500,00", data=hoje).status_code == 201
    return mid, rid, pv


def _previa(cl, mid, **kw):
    return cl.post(f"/api/medicoes/{mid}/assinados/previa", files=_arquivos(**kw))


def _enviar(cl, mid, pv, files=None, **extra):
    corpo = {**{k: pv[k] for k in ("para", "copia", "assunto", "corpo")}, "anteriores": pv.get("anteriores"),
             "anexos_previa": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]], **extra}
    return cl.post(f"/api/medicoes/{mid}/assinados/enviar", data={"dados": json.dumps(corpo)},
                   files=files or _arquivos())


def _assinaturas(mid):
    c = db.get_conn()
    try:
        return [dict(r) for r in c.execute("SELECT * FROM medicao_assinaturas WHERE medicao_id=? ORDER BY id", (mid,))]
    finally:
        c.close()


def _textos(cl, mid):
    return [e for e in cl.get(f"/api/medicoes/{mid}").json()["edicoes_valor"] if "Documentos assinados" in e["texto"]]


# --- disponibilidade -------------------------------------------------------------------------------

def test_so_aparece_na_sinfra_depois_do_boletim(api):
    cl, cid, cid_mtpar = api
    mid, pv = _pronta(cl, cid)
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]
    assert s["disponivel"] is False and s["motivo"] == "Registre o boletim do órgão antes da assinatura"
    r = _previa(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == "Registre o boletim do órgão antes da assinatura"
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    assert _registrar_boletim(cl, mid, data=tempo.hoje_local().isoformat()).status_code == 201
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]
    assert s["disponivel"] is True and s["limite"] == 25 * MB and s["reajuste"] is None
    assert s["limite_recusa"] == "PDF acima de 25 MB, o limite por documento do órgão: divida o arquivo"
    # MT-PAR nao tem esse passo
    from tests.test_api_planilha_envio import _planilha
    outra = _planilha(cl, cid_mtpar)
    s = cl.get(f"/api/medicoes/{outra}").json()["envio_assinados"]
    assert s["disponivel"] is False and "SINFRA" in s["motivo"]
    assert _previa(cl, outra).status_code == 422


@pytest.mark.parametrize("familia", ["ses", "prefeitura"])
def test_ses_e_prefeitura_nao_tem_o_ato(api, familia):
    from tests.test_api_planilha_envio import _api_familia, _planilha
    cl, _, _ = api
    mid = _planilha(cl, _api_familia(familia))
    _por_fora(cl, mid, "2026-08-03")
    assert _registrar_boletim(cl, mid).status_code == 201
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]
    assert s["disponivel"] is False
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": "2026-08-12"}, files=_arquivos())
    assert r.status_code == 422 and _assinaturas(mid) == []


def test_cancelada_nao_envia(api):
    cl, cid, _ = api
    mid, _, pv = _com_boletim(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"}).status_code == 200
    r = _previa(cl, mid)
    assert r.status_code == 422 and "cancelada" in r.json()["detail"]
    assert cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]["disponivel"] is False


# --- previa ----------------------------------------------------------------------------------------

def test_previa_usa_os_destinatarios_e_o_assunto_da_planilha(api):
    cl, cid, _ = api
    mid, rid, pv_planilha = _com_boletim(cl, cid, reajuste=True)
    r = _previa(cl, mid, reajuste=True, justificativa=True)
    assert r.status_code == 200, r.text
    pv = r.json()
    assert pv["para"] == pv_planilha["para"] and pv["copia"] == pv_planilha["copia"]
    assert pv["assunto"] == f"RE: {pv_planilha['assunto']}"
    assert pv["corpo"] == "Encaminho, em anexo, os documentos assinados e a justificativa de atraso do cronograma."
    assert [(a["nome"], a["origem"]) for a in pv["anexos"]] == [
        ("Medicao assinada.pdf", "medicao"), ("Reajuste assinado.pdf", "reajuste"), ("Justificativa.pdf", "justificativa")]
    assert pv["reajuste"] == {"id": rid, "numero": 1} and pv["reenvio"] is False
    # sem a justificativa, o corpo nao fala dela
    assert _previa(cl, mid).json()["corpo"] == "Encaminho, em anexo, os documentos assinados."


def test_planilha_por_fora_usa_o_assunto_do_modelo_do_orgao(api):
    from tests.test_api_planilha_envio import _planilha
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _por_fora(cl, mid, "2026-08-03")
    assert _registrar_boletim(cl, mid).status_code == 201
    pv = _previa(cl, mid).json()
    assert pv["assunto"] == "RE: 1ª Medição (07_2026) - IC 082/2025 - Obra SINFRA"


def test_pdf_acima_do_limite_do_orgao_e_recusado(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    base = _pdf_com_texto("grande")
    grande = ("grande.pdf", base + b"\0" * (25 * MB + 1 - len(base)), "application/pdf")
    r = cl.post(f"/api/medicoes/{mid}/assinados/previa", files={"arquivo": grande})
    assert r.status_code == 422
    assert r.json()["detail"] == "PDF acima de 25 MB, o limite por documento do órgão: divida o arquivo"


def test_orgao_sem_limite_por_documento_vale_o_teto_do_email(api):
    from app import assinados_envio
    assert assinados_envio.limite({}) == (correio.MAX_TOTAL, "PDF acima de 25 MB, o limite do e-mail: divida o arquivo")
    assert assinados_envio.limite({"limite_mb_por_documento": 10})[0] == 10 * MB


def test_pdf_do_reajuste_sem_par_com_boletim_e_recusado(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    r = _previa(cl, mid, reajuste=True)
    assert r.status_code == 422 and "reajuste" in r.json()["detail"]


# --- envio -----------------------------------------------------------------------------------------

def test_envio_manda_um_email_e_grava_as_assinaturas_com_o_pdf(api, monkeypatch):
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    pv = _previa(cl, mid, reajuste=True, justificativa=True).json()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = _enviar(cl, mid, pv, files=_arquivos(reajuste=True, justificativa=True))
    assert r.status_code == 200, r.text
    eid = r.json()["envio_id"]
    assert falso.enviados == [pv["assunto"]]
    assert _linha("SELECT tipo FROM envios WHERE id=?", eid) == {"tipo": "assinados"}
    c = db.get_conn()
    ligadas = sorted(x[0] for x in c.execute("SELECT medicao_id FROM envio_medicoes WHERE envio_id=?", (eid,)))
    nomes = [x[0] for x in c.execute("SELECT nome FROM envio_anexos WHERE envio_id=? ORDER BY id", (eid,))]
    c.close()
    assert ligadas == sorted([mid, rid]) and nomes == [a["nome"] for a in pv["anexos"]]
    hoje = tempo.hoje_local().isoformat()
    (a,) = _assinaturas(mid)
    assert (a["assinado_em"], a["envelope"], a["envio_id"], a["envio_origem"]) == (hoje, ENVELOPE, eid, "sistema")
    assert a["arquivo"] and a["sha256"] == pv["anexos"][0]["sha256"]
    (b,) = _assinaturas(rid)
    assert (b["envelope"], b["envio_id"], b["sha256"]) == ("9F8E7D6C-AAAA-BBBB-CCCC-DDDDEEEEFFFF", eid,
                                                           pv["anexos"][1]["sha256"])
    # linha do tempo das duas, com o PDF que abre pelo link
    br = tempo.hoje_local().strftime("%d/%m/%Y")
    for x, ass in ((mid, a), (rid, b)):
        (ev,) = _textos(cl, x)
        assert ev["texto"].startswith(f"Documentos assinados enviados em {br} (PDF) por ")
        pdf = cl.get(f"/api/medicoes/{x}/assinados/{ev['assinatura_id']}")
        assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    assert cl.get(f"/api/medicoes/{mid}/assinados/{b['id']}").status_code == 404     # o de outra medicao nao
    s = r.json()
    assert [e["envio_id"] for e in s["envios"]] == [eid] and s["envios"][0]["vigente"] is True


def test_reajuste_so_ganha_evento_quando_o_pdf_dele_foi(api, monkeypatch):
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    pv = _previa(cl, mid).json()
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    r = _enviar(cl, mid, pv)
    assert r.status_code == 200, r.text
    assert len(_assinaturas(mid)) == 1 and _assinaturas(rid) == []
    c = db.get_conn()
    ligadas = [x[0] for x in c.execute("SELECT medicao_id FROM envio_medicoes WHERE envio_id=?", (r.json()["envio_id"],))]
    c.close()
    assert ligadas == [mid]


def test_dois_envios_simultaneos_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409: o segundo POST chega com o e-mail do primeiro ainda saindo."""
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    respostas = []

    def segundo_clique():
        t = threading.Thread(target=lambda: respostas.append(_enviar(cl, mid, pv)))
        t.start(); t.join()

    falso = CorreioFalso(no_meio=segundo_clique)
    monkeypatch.setattr(correio, "cliente", falso)
    r = _enviar(cl, mid, pv)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409]
    assert respostas[0].json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    assert len(falso.enviados) == 1 and len(_assinaturas(mid)) == 1
    assert _linha("SELECT COUNT(*) AS n FROM envios WHERE tipo='assinados'")["n"] == 1


def test_reenvio_exige_motivo_e_os_dois_ficam_na_linha_do_tempo(api, monkeypatch):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    pv = _previa(cl, mid).json()
    assert _enviar(cl, mid, pv).status_code == 200
    pv2 = _previa(cl, mid, justificativa=True).json()
    assert pv2["reenvio"] is True
    sem = _enviar(cl, mid, pv2, files=_arquivos(justificativa=True))
    assert sem.status_code == 422 and "motivo do reenvio" in sem.json()["detail"]
    r = _enviar(cl, mid, pv2, files=_arquivos(justificativa=True), motivo="faltou a justificativa de atraso")
    assert r.status_code == 200, r.text
    envios = r.json()["envios"]
    assert [e["vigente"] for e in envios] == [False, True]
    assert envios[1]["motivo"] == "faltou a justificativa de atraso"
    textos = [e["texto"] for e in _textos(cl, mid)]
    assert len(textos) == 2 and textos[0].startswith("Documentos assinados enviados em ")
    assert textos[1].startswith("Documentos assinados reenviados em ") and "faltou a justificativa" in textos[1]


def test_assinados_recusados_pela_conta_microsoft_ficam_no_sino_ate_sair(api, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
    assert _enviar(cl, mid, pv).status_code != 200
    c = db.get_conn()
    item, = sino._nao_enviados(c)
    assert (item["titulo"], item["destino"]["passo"]) == ("Documentos assinados não enviados: recusados pela conta Microsoft", "analise")
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, mid, pv).status_code == 200
    assert sino._nao_enviados(c) == []
    c.close()


def test_envio_sem_a_conferencia_da_previa_e_recusado(api, monkeypatch):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    outro = _arquivos(medicao=_pdf("outro conteudo", "Medicao assinada.pdf"))
    r = _enviar(cl, mid, pv, files=outro)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert falso.enviados == [] and _assinaturas(mid) == []


def test_falha_no_email_destrava_e_nao_grava_assinatura(api, monkeypatch):
    from app import graph
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.ErroGraph("caiu")))
    assert _enviar(cl, mid, pv).status_code == 422
    assert _assinaturas(mid) == []
    assert _linha("SELECT envio_reservado_em FROM medicao_assinados_envios WHERE medicao_id=?", mid) == \
        {"envio_reservado_em": None}
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, mid, pv).status_code == 200      # sem motivo: o que falhou nao conta como enviado


def test_data_da_assinatura_anterior_ao_boletim_da_422(api, monkeypatch):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = _enviar(cl, mid, pv, assinado_em="2026-01-02")
    assert r.status_code == 422 and "anterior à do boletim" in r.json()["detail"]
    assert falso.enviados == []


# --- por fora --------------------------------------------------------------------------------------

def test_envio_por_fora_grava_a_assinatura_sem_email(api, monkeypatch):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    hoje = tempo.hoje_local().isoformat()
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": hoje}, files=_arquivos())
    assert r.status_code == 201, r.text
    assert falso.enviados == []
    (a,) = _assinaturas(mid)
    assert (a["assinado_em"], a["envelope"], a["envio_id"], a["envio_origem"]) == (hoje, ENVELOPE, None, "externo")
    (ev,) = _textos(cl, mid)
    assert ev["texto"].startswith(f"Documentos assinados enviados em {tempo.hoje_local():%d/%m/%Y} (PDF), "
                                  "registrado por fora por ")
    assert r.json()["envios"][0]["origem"] == "externo"


def test_envio_por_fora_anterior_ao_boletim_ou_futuro_da_422(api):
    import datetime
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    for data in ("2026-01-02", (tempo.hoje_local() + datetime.timedelta(days=2)).isoformat()):
        r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": data}, files=_arquivos())
        assert r.status_code == 422
    assert _assinaturas(mid) == []


def test_por_fora_exige_o_pdf_da_medicao(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files={"justificativa": _pdf("Justificativa")})
    assert r.status_code == 422 and r.json()["detail"] == "Anexe o PDF assinado da medição"


# --- registrar assinatura com o PDF e permissao ------------------------------------------------------

def test_registrar_assinatura_com_pdf_le_o_envelope(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    hoje = tempo.hoje_local().isoformat()
    r = cl.post(f"/api/medicoes/{mid}/assinatura-com-pdf", data={"data": hoje}, files=_arquivos())
    assert r.status_code == 201, r.text
    (a,) = _assinaturas(mid)
    assert (a["envelope"], a["envio_origem"]) == (ENVELOPE, None) and a["arquivo"]
    ev = [e for e in cl.get(f"/api/medicoes/{mid}").json()["edicoes_valor"] if "DocuSign" in e["texto"]]
    assert ev[0]["texto"].endswith(f"(envelope {ENVELOPE}) (PDF) por Admin") and ev[0]["assinatura_id"] == a["id"]
    # so' a data continua como antes
    assert cl.post(f"/api/medicoes/{mid}/assinatura", json={"data": hoje}).status_code == 201


# --- achados do code-review ------------------------------------------------------------------------

def test_reajuste_que_foi_com_a_execucao_pede_motivo_para_ir_de_novo_sozinho(api, monkeypatch):
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    pv = _previa(cl, mid, reajuste=True).json()
    assert _enviar(cl, mid, pv, files=_arquivos(reajuste=True)).status_code == 200
    pv_r = _previa(cl, rid).json()
    assert pv_r["reenvio"] is True
    r = _enviar(cl, rid, pv_r)
    assert r.status_code == 422 and "motivo do reenvio" in r.json()["detail"]
    assert [e["vigente"] for e in cl.get(f"/api/medicoes/{rid}").json()["envio_assinados"]["envios"]] == [True]


def test_recusa_da_data_do_envio_por_fora_fala_da_data_do_envio(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": "2026-01-02"}, files=_arquivos())
    assert r.status_code == 422 and r.json()["detail"].startswith("A data do envio não pode ser anterior à do boletim")


def test_pdf_registrado_depois_da_assinatura_so_com_a_data(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    hoje = tempo.hoje_local().isoformat()
    assert cl.post(f"/api/medicoes/{mid}/assinatura", json={"data": hoje, "envelope": ENVELOPE}).status_code == 201
    r = cl.post(f"/api/medicoes/{mid}/assinatura-com-pdf", data={"data": hoje}, files=_arquivos())
    assert r.status_code == 201, r.text
    assert cl.post(f"/api/medicoes/{mid}/assinatura-com-pdf", data={"data": hoje}, files=_arquivos()).status_code == 422
    assert [a["arquivo"] is not None for a in _assinaturas(mid)] == [False, True]


def test_nome_gravado_e_o_do_anexo_do_email(api, monkeypatch):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid, reajuste=True)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    files = _arquivos(reajuste=True)
    files["arquivo_reajuste"] = ("Medicao assinada.pdf", files["arquivo_reajuste"][1], "application/pdf")
    r = cl.post(f"/api/medicoes/{mid}/assinados/previa", files=files)
    assert r.status_code == 200, r.text
    pv = r.json()
    assert [a["nome"] for a in pv["anexos"]] == ["Medicao assinada.pdf", "Medicao assinada (2).pdf"]
    assert _enviar(cl, mid, pv, files=files).status_code == 200
    assert _linha("SELECT nome, nome_reajuste FROM medicao_assinados_envios WHERE medicao_id=?", mid) == \
        {"nome": "Medicao assinada.pdf", "nome_reajuste": "Medicao assinada (2).pdf"}


# --- revisao da PR #635 (revisor-adversarial e gate Sol) -----------------------------------------------

def _reservar(mid, uid_email="admin@lotufo.com"):
    """Uma linha do envio desta medicao com o e-mail saindo (reserva de agora)."""
    c = db.get_conn()
    uid = c.execute("SELECT id FROM usuarios WHERE email=?", (uid_email,)).fetchone()[0]
    c.execute("INSERT INTO medicao_assinados_envios (medicao_id, origem, assinado_em, arquivo, sha256, nome, "
              "envio_reservado_em, envio_reservado_por) VALUES (?, 'sistema', ?, 'assinados/x.pdf', 'x', 'x.pdf', "
              "datetime('now'), ?)", (mid, tempo.hoje_local().isoformat(), uid))
    c.commit(); c.close()


def test_reajuste_enviado_sozinho_conta_para_a_execucao_que_leva_o_pdf_dele(api, monkeypatch):
    """1: o reajuste enviado pela pagina dele (linha com medicao_id=R) e' envio anterior quando a execucao leva o PDF
    do reajuste: pede motivo; sem o PDF do reajuste, a execucao envia o 1o dela sem motivo."""
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, rid, _previa(cl, rid).json()).status_code == 200
    pv = _previa(cl, mid, reajuste=True).json()
    assert pv["reenvio"] is True and pv["anteriores"] == 1
    r = _enviar(cl, mid, pv, files=_arquivos(reajuste=True))
    assert r.status_code == 422 and "motivo do reenvio" in r.json()["detail"]
    pv = _previa(cl, mid).json()
    assert pv["reenvio"] is False
    assert _enviar(cl, mid, pv).status_code == 200


def test_reajuste_saindo_sozinho_segura_a_execucao_que_leva_o_pdf_dele(api, monkeypatch):
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    pv = _previa(cl, mid, reajuste=True).json()
    _reservar(rid)
    r = _enviar(cl, mid, pv, files=_arquivos(reajuste=True))
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files=_arquivos(reajuste=True))
    assert r.status_code == 422 and re.match(CEDO_PARA_REGISTRAR, r.json()["detail"])
    assert falso.enviados == [] and _assinaturas(mid) == []


def _boletins_em_dias(cl, cid, dias_execucao: int, dias_reajuste: int):
    """Execucao e reajuste com boletins de N dias atras (planilha/carta enviada por fora antes deles)."""
    import datetime
    from tests.test_api_planilha_envio import _planilha
    hoje = tempo.hoje_local()
    mid = _planilha(cl, cid, reajuste_valor="500,00")
    _por_fora(cl, mid, (hoje - datetime.timedelta(days=30)).isoformat())
    rid = _linha("SELECT id FROM medicoes WHERE contrato_id=? AND numero=1 AND tipo='reajuste'", cid)["id"]
    for x, d, valor in ((mid, dias_execucao, "12.000,01"), (rid, dias_reajuste, "500,00")):
        r = _registrar_boletim(cl, x, valor=valor, data=(hoje - datetime.timedelta(days=d)).isoformat())
        assert r.status_code == 201, r.text
    return mid, rid


def test_data_antes_do_boletim_do_reajuste_e_recusada_quando_o_pdf_dele_vai(api, monkeypatch):
    """3: boletim da execucao ha' 5 dias, do reajuste ha' 1; a data de 3 dias atras so' vale sem o PDF do reajuste."""
    import datetime
    cl, cid, _ = api
    mid, rid = _boletins_em_dias(cl, cid, 5, 1)
    data = (tempo.hoje_local() - datetime.timedelta(days=3)).isoformat()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    pv = _previa(cl, mid, reajuste=True).json()
    r = _enviar(cl, mid, pv, files=_arquivos(reajuste=True), assinado_em=data)
    assert r.status_code == 422 and "anterior à do boletim" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": data}, files=_arquivos(reajuste=True))
    assert r.status_code == 422 and "anterior à do boletim" in r.json()["detail"]
    assert falso.enviados == [] and _assinaturas(rid) == []
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": data}, files=_arquivos())
    assert r.status_code == 201, r.text


def test_registro_por_fora_repetido_e_recusado(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    dados = {"enviado_em": tempo.hoje_local().isoformat()}
    assert cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data=dados, files=_arquivos()).status_code == 201
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data=dados, files=_arquivos())
    assert r.status_code == 422 and r.json()["detail"] == "Este envio dos documentos assinados já está registrado"
    assert len(_assinaturas(mid)) == 1 and len(_textos(cl, mid)) == 1


def test_envio_concluido_depois_da_previa_recusa_o_reenvio_com_409(api, monkeypatch):
    """5: duas pessoas com a previa aberta; a primeira envia, a segunda (com motivo escrito) recebe 409."""
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    pv = _previa(cl, mid).json()
    assert pv["anteriores"] == 0
    assert _enviar(cl, mid, pv).status_code == 200
    r = _enviar(cl, mid, pv, motivo="pacote corrigido pela outra pessoa")
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_CONCLUIDO_NO_MEIO"
    assert "Outro envio dos documentos assinados terminou" in r.json()["detail"]["mensagem"]
    assert len(falso.enviados) == 1
    # rodada 2: sem motivo (a previa de um 1o envio nao tem o campo) tambem e' 409, nao o 422 que pede o motivo
    r = _enviar(cl, mid, pv)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_CONCLUIDO_NO_MEIO"
    assert len(falso.enviados) == 1


def test_arquivos_acima_do_teto_do_pedido_dizem_o_que_fazer(api):
    """6: o teto do pedido (45 MB) nao sobe; a recusa diz o que fazer."""
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    grande = ("grande.pdf", b"%PDF-1.4 " + b"\0" * (46 * MB), "application/pdf")
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files={"arquivo": grande})
    assert r.status_code == 413
    assert r.json()["detail"] == "Os arquivos somam mais de 44 MB, o limite de um envio: deixe o .eml de fora"
    # no envio pelo sistema nao ha' .eml: a recusa fala do limite do e-mail
    r = cl.post(f"/api/medicoes/{mid}/assinados/previa", files={"arquivo": grande})
    assert r.status_code == 413
    assert r.json()["detail"] == "Os arquivos somam mais de 25 MB, o limite do e-mail: divida o envio"
    assert cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]["teto_registro"] == 44 * MB


def test_primeiro_envio_do_reajuste_nao_e_reenvio_na_linha_do_tempo(api, monkeypatch):
    """7: a execucao vai sem o PDF do reajuste e volta com ele: no reajuste e' o primeiro envio."""
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, mid, _previa(cl, mid).json()).status_code == 200
    pv = _previa(cl, mid, reajuste=True).json()
    r = _enviar(cl, mid, pv, files=_arquivos(reajuste=True), motivo="faltou o PDF do reajuste")
    assert r.status_code == 200, r.text
    (ev,) = _textos(cl, rid)
    assert ev["texto"].startswith("Documentos assinados enviados em ")
    textos = [e["texto"] for e in _textos(cl, mid)]
    assert textos[1].startswith("Documentos assinados reenviados em ") and "faltou o PDF do reajuste" in textos[1]


def test_assinatura_com_pdf_em_medicao_cancelada_e_recusada(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada"}).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/assinatura-com-pdf", data={"data": tempo.hoje_local().isoformat()},
                files=_arquivos())
    assert r.status_code == 422 and "cancelada" in r.json()["detail"]
    assert _assinaturas(mid) == []


def test_diretoria_recebe_403_nos_dois_atos(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    pv = _previa(cl, mid).json()
    c = db.get_conn()
    auth.criar_usuario(c, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    c.close()
    _entrar(cl, "dir@lotufo.com")
    assert _previa(cl, mid).status_code == 403
    assert _enviar(cl, mid, pv).status_code == 403
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files=_arquivos())
    assert r.status_code == 403
    assert _assinaturas(mid) == []


# --- issue #628: conferencia do pacote assinado contra o checklist do orgao --------------------------

TITULOS = ["Relatório de Capa da Medição", "Relatório de Resumo da Medição",
           "Relatório de Cronograma Físico-Financeiro de Evolução Mensal", "Relatório de Ficha do Contrato Analítica",
           "Boletim de Desempenho"]
TITULOS_REAJUSTE = ["Relatório de Cálculo de Medição Reajustada", "Relatório de Capa da Medição"]
CRONOGRAMA = TITULOS[2]
FALTA_CRONOGRAMA = f"Falta no PDF assinado: {CRONOGRAMA}"
SEM_TEXTO = "PDF sem texto: não foi possível conferir o conteúdo"


def _capa(numero=1, situacao="APROVADA", contrato=None) -> str:
    """As tres marcas da capa do SMO (texto sintetico, no leiaute de tests/fixtures/smo)."""
    campo = f"Contrato : {contrato} - Obra " if contrato else ""
    return (f"Capa da Medicao {campo}Provisoria : {numero} - {numero}a Medicao Provisoria - {situacao} Tipo : Parcial "
            "RESUMO FINANCEIRO")


def _pacote(titulos=TITULOS, sem=(), numero=1, situacao="APROVADA", nome="Medicao assinada.pdf",
            contrato=None):
    """PDF sintetico com o cabecalho de cada relatorio como o SMO imprime (o boletim em maiusculas) e a capa. Sem
    acento: a fonte padrao do PDF de teste (conftest._pdf_com_texto) nao os devolve, e a procura os ignora."""
    cab = ["BOLETIM  DE DESEMPENHO PARCIAL" if t == "Boletim de Desempenho" else t for t in titulos if t not in sem]
    texto = " ".join(f"SMO - Sistema de Gestão de Contratos e Medições {t} Página: 1 de 3" for t in cab)
    sem_acento = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode()
    return _pdf(f"Docusign Envelope ID: {ENVELOPE} {sem_acento} {_capa(numero, situacao, contrato)}", nome)


@pytest.fixture
def conferida(client_admin, tmp_path, monkeypatch):
    """A SINFRA com o checklist do pacote assinado no cadastro."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = _cadastro()
    cad["orgaos"][0]["regras"]["pacote_assinado"] = {"medicao": TITULOS, "reajuste": TITULOS_REAJUSTE}
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()[0]
    c.commit(); c.close()
    return client_admin, cid


def _mensagens(r):
    assert r.status_code == 200, r.text
    return [p["mensagem"] for p in r.json()["pendencias"]]


def test_titulos_do_pacote_ignoram_maiusculas_acentos_e_quebras_de_linha():
    from app import assinados_envio
    texto = ("RELATORIO DE CAPA DA\nMEDICAO\nPágina: 1 de 1\nRelatório   de Resumo da Medição\n"
             "relatório de cronograma físico-financeiro\n de evolução mensal\nBOLETIM DE DESEMPENHO PARCIAL")
    assert assinados_envio.titulos_que_faltam(texto, TITULOS) == ["Relatório de Ficha do Contrato Analítica"]


def test_previa_avisa_o_relatorio_que_falta_no_pdf_e_nada_com_o_pacote_completo(conferida):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)
    r = _previa(cl, mid, medicao=_pacote(sem=[CRONOGRAMA]))
    assert _mensagens(r) == [FALTA_CRONOGRAMA]
    assert r.json()["pendencias"][0]["codigo"] == "pacote_falta"
    assert _mensagens(_previa(cl, mid, medicao=_pacote())) == []
    # uma falta por peca, na ordem do cadastro
    r = _previa(cl, mid, medicao=_pacote(sem=[TITULOS[1], "Boletim de Desempenho"]))
    assert _mensagens(r) == [f"Falta no PDF assinado: {TITULOS[1]}", "Falta no PDF assinado: Boletim de Desempenho"]


def test_capa_de_outra_medicao_dentro_do_pdf_vira_aviso(conferida):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET numero_orgao=15 WHERE id=?", (mid,))
    c.commit(); c.close()
    assert _mensagens(_previa(cl, mid, medicao=_pacote(numero=14))) == ["A capa dentro do PDF é da 14ª medição"]
    assert _mensagens(_previa(cl, mid, medicao=_pacote(numero=15))) == []
    assert _mensagens(_previa(cl, mid, medicao=_pacote(numero=15, situacao="EM ANALISE"))) == [
        "A capa dentro do PDF não está aprovada (situação: EM ANALISE)"]


def test_capa_de_outra_obra_dentro_do_pdf_vira_aviso_e_so_sai_confirmada(conferida, monkeypatch):
    """O PDF assinado da mesma medicao de outro contrato: a previa e o envio dizem os dois numeros; quem envia confirma
    (avisa, nao trava: docs/adr/0002). O do contrato certo nao avisa. Vale tambem para o PDF do reajuste do par."""
    cl, cid = conferida
    c = db.get_conn()
    c.execute("UPDATE contratos SET numero_instrumento='082/2025/00/00-SINFRA' WHERE id=?", (cid,))
    c.commit(); c.close()
    mid, _, _ = _com_boletim(cl, cid, reajuste=True)
    aviso = "A capa dentro do PDF{} é do contrato 19/2024, e o desta obra é o 82/2025"
    assert _mensagens(_previa(cl, mid, medicao=_pacote(contrato="082/2025"))) == []
    outra = _pacote(contrato="019/2024", numero=3)          # o nº e' o da outra obra: basta dizer de quem e'
    r = _previa(cl, mid, medicao=outra)
    assert _mensagens(r) == [aviso.format("")]
    files = {"arquivo": _pacote(contrato="082/2025"),
             "arquivo_reajuste": _pacote(titulos=TITULOS_REAJUSTE, contrato="019/2024", nome="Reajuste assinado.pdf")}
    assert _mensagens(cl.post(f"/api/medicoes/{mid}/assinados/previa", files=files)) == [aviso.format(" do reajuste")]
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    e = _enviar(cl, mid, r.json(), files={"arquivo": outra})
    assert e.status_code == 422 and aviso.format("") in e.text, e.text
    assert _assinaturas(mid) == []
    e = _enviar(cl, mid, r.json(), files={"arquivo": outra}, confirmadas=_mensagens(r))
    assert e.status_code == 200, e.text
    assert _auditoria_do_envio(mid)["faltas_confirmadas"] == [aviso.format("")]


def test_sem_numero_do_orgao_a_capa_e_conferida_pelo_numero_da_lotufo(conferida):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)          # a 1ª medicao, sem numero_orgao
    assert _mensagens(_previa(cl, mid, medicao=_pacote(numero=2))) == ["A capa dentro do PDF é da 2ª medição"]


def test_orgao_sem_pacote_assinado_no_cadastro_nao_confere_nada(api, monkeypatch):
    from app import leitura_pdf
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    monkeypatch.setattr(leitura_pdf, "textos_por_pagina_com_limite",
                        lambda *a, **k: pytest.fail("sem a chave no cadastro o PDF nem é lido"))
    r = _previa(cl, mid)                          # PDF sem nenhum dos relatorios
    assert _mensagens(r) == []
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, mid, r.json()).status_code == 200
    assert "faltas_confirmadas" not in _auditoria_do_envio(mid)


def test_pdf_sem_texto_da_um_aviso_so(conferida):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)
    r = _previa(cl, mid, medicao=_pdf("", "Escaneado.pdf"))
    assert _mensagens(r) == [SEM_TEXTO]


def test_pdf_do_reajuste_e_conferido_contra_a_lista_do_reajuste(conferida):
    cl, cid = conferida
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)

    def reaj(**kw):
        return _pacote(TITULOS_REAJUSTE, nome="Reajuste assinado.pdf", **kw)
    falta = TITULOS_REAJUSTE[0]
    # no envio pela execucao: o da medicao contra `medicao`, o do reajuste contra `reajuste`
    r = cl.post(f"/api/medicoes/{mid}/assinados/previa",
                files={"arquivo": _pacote(), "arquivo_reajuste": reaj(sem=[falta])})
    assert _mensagens(r) == [f"Falta no PDF assinado do reajuste: {falta}"]
    # no envio pelo reajuste (issue #637): o PDF dele e' o documento da medicao de reajuste, contra `reajuste`
    r = cl.post(f"/api/medicoes/{rid}/assinados/previa", files={"arquivo": reaj(sem=[falta])})
    assert _mensagens(r) == [f"Falta no PDF assinado: {falta}"]
    assert _mensagens(cl.post(f"/api/medicoes/{rid}/assinados/previa", files={"arquivo": reaj()})) == []


def _auditoria_do_envio(mid):
    c = db.get_conn()
    try:
        r = c.execute("SELECT depois FROM audit_log WHERE acao='medicao.assinados_envio' AND entidade_id=? "
                      "ORDER BY id DESC LIMIT 1", (str(mid),)).fetchone()
        return json.loads(r[0]) if r else None
    finally:
        c.close()


def test_envio_com_falta_exige_a_confirmacao_e_audita_as_faltas(conferida, monkeypatch):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)

    def files():
        return {"arquivo": _pacote(sem=[CRONOGRAMA])}
    pv = cl.post(f"/api/medicoes/{mid}/assinados/previa", files=files()).json()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = _enviar(cl, mid, pv, files=files())
    assert r.status_code == 422, r.text
    d = r.json()["detail"]
    assert d["codigo"] == "CONFIRMAR_PENDENCIAS" and d["pendencias"] == [FALTA_CRONOGRAMA]
    # a confirmacao de outra lista nao vale
    r = _enviar(cl, mid, pv, files=files(), confirmadas=["Falta no PDF assinado: outra"])
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "CONFIRMAR_PENDENCIAS"
    assert falso.enviados == [] and _assinaturas(mid) == [] and _auditoria_do_envio(mid) is None
    r = _enviar(cl, mid, pv, files=files(), confirmadas=[FALTA_CRONOGRAMA])
    assert r.status_code == 200, r.text
    assert len(falso.enviados) == 1
    assert _auditoria_do_envio(mid)["faltas_confirmadas"] == [FALTA_CRONOGRAMA]


def test_envio_com_o_pacote_completo_sai_sem_confirmacao(conferida, monkeypatch):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)
    pv = cl.post(f"/api/medicoes/{mid}/assinados/previa", files={"arquivo": _pacote()}).json()
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert _enviar(cl, mid, pv, files={"arquivo": _pacote()}).status_code == 200
    assert "faltas_confirmadas" not in _auditoria_do_envio(mid)


def test_registro_por_fora_com_falta_exige_a_confirmacao_e_audita(conferida):
    cl, cid = conferida
    mid, _, _ = _com_boletim(cl, cid)
    hoje = tempo.hoje_local().isoformat()
    url = f"/api/medicoes/{mid}/assinados/envio-externo"
    r = cl.post(url, data={"enviado_em": hoje}, files={"arquivo": _pacote(sem=[CRONOGRAMA])})
    assert r.status_code == 422, r.text
    d = r.json()["detail"]
    assert d["codigo"] == "CONFIRMAR_PENDENCIAS" and d["pendencias"] == [FALTA_CRONOGRAMA]
    assert "registro do envio" in d["mensagem"]
    assert _assinaturas(mid) == []
    r = cl.post(url, data={"enviado_em": hoje, "confirmadas": [FALTA_CRONOGRAMA]},
                files={"arquivo": _pacote(sem=[CRONOGRAMA])})
    assert r.status_code == 201, r.text
    assert _auditoria_do_envio(mid)["faltas_confirmadas"] == [FALTA_CRONOGRAMA]


# --- o e-mail que saiu com a marca final por gravar, e o que ficou sem confirmacao --------------------------------

def test_assinados_que_sairam_sem_a_marca_final_concluem_o_registro(api, monkeypatch):
    cl, cid, _ = api
    mid, rid, _ = _com_boletim(cl, cid, reajuste=True)
    pv = _previa(cl, mid, reajuste=True).json()
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    marca_final_falha(monkeypatch)
    assert _enviar(cl, mid, pv, files=_arquivos(reajuste=True)).status_code == 500
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_assinados"]["reserva"]
    assert "Este e-mail já saiu" in s["ja_saiu"] and _assinaturas(mid) == []
    concluir_o_registro(cl, s["tabela"], s["id"])
    (a,), (b,) = _assinaturas(mid), _assinaturas(rid)
    assert (a["sha256"], b["sha256"]) == tuple(x["sha256"] for x in pv["anexos"])
    eid = _linha("SELECT id FROM envios WHERE tipo='assinados'")["id"]
    assert (a["envelope"], a["envio_id"], b["envio_id"], a["envio_origem"]) == (ENVELOPE, eid, eid, "sistema")
    assert falso.enviados == [pv["assunto"]]


def test_registro_por_fora_encerra_os_assinados_sem_confirmacao(api):
    cl, cid, _ = api
    mid, _, _ = _com_boletim(cl, cid)
    _reservar(mid)
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files=_arquivos())
    assert r.status_code == 422 and re.match(CEDO_PARA_REGISTRAR, r.json()["detail"]), r.text
    c = db.get_conn()
    c.execute("UPDATE medicao_assinados_envios SET envio_reservado_em=datetime('now','-20 minutes')"); c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/assinados/envio-externo", data={"enviado_em": tempo.hoje_local().isoformat()},
                files=_arquivos())
    assert r.status_code == 201 and r.json()["reserva"] is None, r.text

"""Parte B da carta da medicao (issue #953): o PDF da planilha e os documentos "vai no oficio" anexados, o PDF montado
com as ancoras do DocuSign, o assinado, a carta pronta da obra sem texto e o que vai no e-mail da planilha/carta."""
import hashlib
import io
import json
import re

import pypdf
import pypdfium2 as pdfium
import pytest
from fpdf import FPDF
from PIL import Image

from app import assinatura, cadastro_aplicar, conferencia_cartas, db, leitura_pdf, planilha_envio
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import XLSX
from tests.test_api_nova_medicao import _auditoria
from tests.test_api_planilha_envio import PECAS, _cadastro
from tests.test_cartas_medicao import _carta
from tests.test_protocolo import CARTAS, _digitalizada

DIRETORIA = "Diretora Exemplo"
ANCORA = "#ass-diretoria#"
PECAS_NO_OFICIO = [{**PECAS[0], "no_oficio": True}, *PECAS[1:]]


EM_SEGUNDO_PLANO = conferencia_cartas._em_segundo_plano
ENVELOPE = "0A1B2C3D-0000-4000-8000-00000000ABCD"


@pytest.fixture(autouse=True)
def _conferencia_na_hora(monkeypatch):
    """A conferencia do assinado roda numa thread do servidor; aqui, na hora, para o teste ler o resultado."""
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", conferencia_cartas.rodar)


def _em_form(pdf: bytes) -> bytes:
    """Cada pagina original dentro de um Form XObject, como o DocuSign devolve (conferido nas cartas reais)."""
    origem, destino = pdfium.PdfDocument(pdf), pdfium.PdfDocument.new()
    try:
        for i in range(len(origem)):
            larg, alt = origem[i].get_size()
            pagina = destino.new_page(larg, alt)
            pagina.insert_obj(origem.page_as_xobject(i, destino).as_pageobject())
            pagina.gen_content()
        saida = io.BytesIO()
        destino.save(saida)
        return saida.getvalue()
    finally:
        destino.close(); origem.close()


def _assinar(pdf: bytes, envelope: str | None = ENVELOPE, sem_assinatura=(), certificado=True, em_form=False,
             logo_em_todas=False, a_mao=()) -> bytes:
    """O PDF como o DocuSign o devolve (conferido nas cartas reais): o carimbo "Docusign Envelope ID" em todas as
    paginas, a assinatura como imagem em cada ancora (menos nas paginas de `sem_assinatura`) e o certificado no fim.
    `em_form`: o original dentro de um Form; `logo_em_todas`: uma imagem a mais em toda pagina (um logotipo); `a_mao`:
    paginas sem ancora assinadas num campo posto a' mao no DocuSign."""
    png = io.BytesIO()
    Image.new("RGB", (40, 12), (20, 20, 120)).save(png, format="PNG")
    ancoras = [t.count(ANCORA) for t in _paginas(pdf)]
    leitor = pypdf.PdfReader(io.BytesIO(_em_form(pdf) if em_form else pdf))
    camada = FPDF(unit="pt")
    camada.set_auto_page_break(False)
    camada.set_font("Helvetica", size=8)
    for i, pg in enumerate(leitor.pages):
        larg, alt = float(pg.mediabox.width), float(pg.mediabox.height)
        camada.add_page(format=(larg, alt))
        if envelope:
            camada.text(20, 14, f"Docusign Envelope ID: {envelope}")
        if logo_em_todas:
            camada.image(io.BytesIO(png.getvalue()), x=larg - 60, y=10, w=40, h=12)
        if i + 1 not in sem_assinatura:
            for k in range(ancoras[i] or (i + 1 in a_mao)):
                camada.image(io.BytesIO(png.getvalue()), x=60 + 50 * k, y=alt / 2, w=40, h=12)
    sobre = pypdf.PdfReader(io.BytesIO(bytes(camada.output())))
    escritor = pypdf.PdfWriter(clone_from=leitor)
    for destino, c in zip(escritor.pages, sobre.pages):
        destino.merge_page(c)
    if certificado:
        escritor.append(pypdf.PdfReader(io.BytesIO(_pdf_com_texto("Certificado de Conclusão do envelope"))))
    saida = io.BytesIO()
    escritor.write(saida)
    return saida.getvalue()


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))

    def aplicar(pecas=PECAS, **contrato):
        cad = _cadastro(pecas, **contrato)
        cad["geral"]["cartas"] = {**CARTAS, "diretoria": DIRETORIA}
        c = db.get_conn()
        cadastro_aplicar.aplicar(c, 1, cad)
        cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
        c.commit(); c.close()
        return cid
    return client_admin, aplicar


def _pdf(texto: str, nome="arquivo.pdf"):
    return (nome, _pdf_com_texto(texto), "application/pdf")


def _xlsx(texto="reajuste"):
    return ("reajuste.xlsx", b"PK\x03\x04" + texto.encode() + b"\x00" * 64, XLSX)


def _abrir(cl, cid, numero=4, arquivos=None, **dados):
    """A Nova medicao como a parte B a faz: sem a carta assinada, com o PDF da planilha (o nome da diretoria impresso
    sozinho na linha, como no bloco de assinatura)."""
    files = {"planilha": ("planilha.xlsx", b"PK\x03\x04" + str(numero).encode() + b"\x00" * 64, XLSX)}
    files.update({"planilha_pdf": _pdf(DIRETORIA, "planilha.pdf")}
                 if arquivos is None else arquivos)
    return cl.post(f"/api/contratos/{cid}/planilhas", files=files,
                   data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                         "periodo_fim": "2026-07-31", "valor": "12.345,67", **dados})


def _medicao(cl, cid, **kw) -> int:
    r = _abrir(cl, cid, **kw)
    assert r.status_code == 201, r.text
    return r.json()["medicao_id"]


def _estado(cl, mid) -> dict:
    r = cl.get(f"/api/medicoes/{mid}/cartas")
    assert r.status_code == 200, r.text
    return r.json()


def _texto(carta: dict, numero="404", **extra) -> dict:
    """O que a janela "Montar PDF" devolve: o texto conferido e o A/C que o cadastro sugeria quando ela abriu."""
    return {**({"ac_sugerido": carta["ac_sugerido"]} if "ac_sugerido" in carta else {}),
            "numero_oficio": numero, **{k: carta[k] for k in ("data", "destinatario", "ac", "referencia", "assunto",
                                                              "vocativo", "corpo")}, **extra}


def _montar(cl, mid, papel="medicao", numero="404", **extra):
    carta = next(c for c in _estado(cl, mid)["cartas"] if c["papel"] == papel)
    return cl.post(f"/api/medicoes/{mid}/cartas/{papel}/montar", json=_texto(carta, numero, **extra))


def _revisar(cl, mid, valor="12.000,00", oficio=None, texto="revisao"):
    """A revisao (Rev01...) como a parte D da #954 a faz: sem a carta assinada, que e' montada no passo."""
    files = {"planilha": ("planilha.xlsx", b"PK\x03\x04" + texto.encode() + b"\x00" * 64, XLSX)}
    if oficio:
        files["oficio"] = oficio
    return cl.post(f"/api/medicoes/{mid}/planilhas", files=files,
                   data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": valor,
                         "motivo": "fiscal devolveu"})


def _paginas(pdf: bytes) -> list[str]:
    """O texto de cada pagina como o DocuSign o le (o pdfium tambem le o texto invisivel das ancoras)."""
    doc = pdfium.PdfDocument(pdf)
    try:
        return [doc[i].get_textpage().get_text_range() for i in range(len(doc))]
    finally:
        doc.close()


def _regra_ativa(cid):
    """Sem a regra de espelho ativa a obra nao tem o passo "Planilha e carta" nem documentos na abertura."""
    c = db.get_conn()
    c.execute("INSERT INTO espelho_regras (contrato_id, situacao, regra, modelos, sha256) VALUES (?,'ativa','{}','{}','x')",
              (cid,))
    c.commit(); c.close()


def _previa(cl, mid):
    return cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={})


def _corpo(pv: dict, **extra) -> dict:
    return {**{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
            "anexos_previa": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]],
            "pendencias_previa": [p["mensagem"] for p in pv["pendencias"]], **extra}


def _linhas(sql, *args):
    c = db.get_conn()
    try:
        return [dict(r) for r in c.execute(sql, args)]
    finally:
        c.close()


# --- abertura ----------------------------------------------------------------------------------------------

def test_abertura_sem_carta_guarda_o_pdf_da_planilha(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    e = _estado(cl, mid)
    assert e["cadastrado"] and not e["carta_da_versao"] and e["pronta"] is None
    (arq,) = e["arquivos"]
    assert arq["tipo"] == "planilha_pdf" and arq["atual"]["nome"] == "planilha.pdf" and not arq["atual"]["desatualizado"]
    (carta,) = e["cartas"]
    assert carta["montada"] is None and carta["faltam"] == [] and carta["numero_oficio"] is None
    auditado = _linhas("SELECT acao FROM audit_log WHERE entidade='medicao' AND entidade_id=? "
                       "AND acao='medicao.planilha_arquivo'", mid)
    assert len(auditado) == 1


def test_abertura_recusa_arquivo_que_a_medicao_nao_recebe(api):
    """A planilha de reajuste sem o reajuste: a recusa desfaz a medicao inteira."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    r = _abrir(cl, cid, arquivos={"reajuste_xlsx": _xlsx()})
    assert r.status_code == 422 and "não recebe planilha de reajuste" in r.json()["detail"]
    assert _linhas("SELECT id FROM medicoes WHERE contrato_id=?", cid) == []


def test_abertura_da_obra_sem_texto_nao_recebe_o_pdf_da_planilha(api):
    cl, aplicar = api
    r = _abrir(cl, aplicar())
    assert r.status_code == 422 and "não recebe pdf da planilha" in r.json()["detail"]


def test_sugestao_diz_o_que_a_abertura_oferece(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta("junto"))
    s = cl.get(f"/api/contratos/{cid}/planilhas/sugestao").json()
    assert s["carta_montada"] and s["reajuste_na_carta"]
    s = cl.get(f"/api/contratos/{aplicar(carta_medicao=_carta('sem_carta'))}/planilhas/sugestao").json()
    assert s["carta_montada"] and not s["reajuste_na_carta"]
    s = cl.get(f"/api/contratos/{aplicar()}/planilhas/sugestao").json()
    assert not s["carta_montada"] and not s["reajuste_na_carta"]


# --- montar, assinar, enviar --------------------------------------------------------------------------------

def test_montar_poe_a_ancora_na_carta_e_na_pagina_da_planilha_com_o_nome(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = _montar(cl, mid)
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["numero_oficio"] == "CT-404-LT-2026" and m["paginas"] == 2 and m["faltam"] == [] and m["usos"] == []
    (carta,) = m["cartas"]
    assert carta["montada"]["numero_oficio"] == "CT-404-LT-2026" and not carta["montada"]["assinada"]
    pdf = cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado")
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    paginas = _paginas(pdf.content)
    assert len(paginas) == 2 and all(ANCORA in p for p in paginas) and DIRETORIA in paginas[1]
    assert cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/assinado").status_code == 404
    (ev,) = _linhas("SELECT depois FROM audit_log WHERE acao='medicao.carta_montada' AND entidade_id=?", mid)
    assert '"paginas_com_ancora": 2' in ev["depois"]


def test_montada_sem_assinatura_vai_com_a_confirmacao_e_o_numero_e_o_da_carta(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    pv = _previa(cl, mid).json()
    assert pv["oficio_da_carta"] and pv["numero_oficio"] == "CT-404-LT-2026"
    assert [p["codigo"] for p in pv["pendencias"]] == ["carta_sem_assinatura", "peca"]
    assert pv["anexos"][0]["nome"].startswith("CT-404-LT-2026 - ") and pv["anexos"][0]["origem"] == "oficio"
    # #993 (P28): sem motivo escrito; a lista das pendencias confirmada basta
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    (env,) = _linhas("SELECT numero_oficio FROM medicao_planilha_envios WHERE medicao_id=? AND envio_id IS NOT NULL",
                     mid)
    assert env["numero_oficio"] == "CT-404-LT-2026"


def test_assinada_tira_a_pendencia_e_vai_no_lugar_da_montada(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    m = _montar(cl, mid).json()
    assinado = _assinar(cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content)
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": ("ass.pdf", assinado,
                                                                                     "application/pdf")})
    assert r.status_code == 200, r.text
    (carta,) = r.json()["cartas"]
    assert carta["montada"]["assinada"] and carta["montada"]["assinada_em"]
    pv = _previa(cl, mid).json()
    assert [p["codigo"] for p in pv["pendencias"]] == ["peca"]
    assert pv["anexos"][0]["sha256"] == hashlib.sha256(assinado).hexdigest()
    baixado = cl.get(f"/api/medicoes/{mid}/cartas/{carta['montada']['id']}/assinado")
    assert baixado.status_code == 200 and baixado.content == assinado


def test_assinada_antes_de_montar_e_recusada(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("x")})
    assert r.status_code == 422 and "Monte a carta" in r.json()["detail"]


def test_sem_carta_montada_o_email_nao_sai(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = _previa(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == "Monte a carta da medição"
    c = db.get_conn()
    try:
        s = planilha_envio.situacao(c, mid)
    finally:
        c.close()
    assert not s["disponivel"] and s["carta_montada"]


def test_trocar_o_pdf_da_planilha_desatualiza_a_carta_assinada(api):
    """Q7: mudanca depois da assinatura invalida o assinado; nada trava, a janela avisa e pede justificativa."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("assinada")}).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                files={"arquivo": _pdf(f"planilha corrigida {DIRETORIA}", "nova.pdf")})
    assert r.status_code == 200, r.text
    (carta,) = r.json()["cartas"]
    assert carta["montada"]["desatualizada"] and r.json()["arquivos"][0]["atual"]["nome"] == "nova.pdf"
    codigos = [p["codigo"] for p in _previa(cl, mid).json()["pendencias"]]
    assert "carta_desatualizada" in codigos
    m = _montar(cl, mid).json()                       # monta de novo: a nova vale, sem assinado
    (carta,) = m["cartas"]
    assert not carta["montada"]["desatualizada"] and not carta["montada"]["assinada"]


def test_remover_o_pdf_da_planilha_deixa_a_falta_como_pendencia(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    (arq,) = _estado(cl, mid)["arquivos"]
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos/{arq['atual']['id']}/remover")
    assert r.status_code == 200 and r.json()["arquivos"][0]["atual"] is None
    assert r.json()["cartas"][0]["faltam"] == [{"rotulo": "PDF da planilha", "exigido": True}]
    assert _montar(cl, mid).status_code == 200      # monta mesmo assim (so' a carta)
    codigos = [p["codigo"] for p in _previa(cl, mid).json()["pendencias"]]
    assert "carta_falta" in codigos
    assert cl.get(f"/api/medicoes/{mid}/planilha-arquivos/{arq['atual']['id']}").status_code == 200


def test_planilha_xlsx_no_lugar_do_pdf_e_recusada(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"}, files={"arquivo": _xlsx()})
    assert r.status_code == 415
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "boletim"}, files={"arquivo": _pdf("x")})
    assert r.status_code == 422


# --- duas cartas ---------------------------------------------------------------------------------------------

def test_carta_separada_monta_duas_e_o_email_leva_as_duas_e_a_planilha_de_reajuste(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta("carta_separada"))
    mid = _medicao(cl, cid, reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx(),
        "reajuste_pdf": _pdf(f"reajuste {DIRETORIA}", "reajuste.pdf")})
    e = _estado(cl, mid)
    assert [a["tipo"] for a in e["arquivos"] if a["atual"]] == ["planilha_pdf", "reajuste_xlsx", "reajuste_pdf"]
    assert _montar(cl, mid).status_code == 200
    e = _estado(cl, mid)
    assert e["cartas"][1]["numero_oficio"] == "CT-405-LT-2026"      # o seguinte ao da primeira
    r = _montar(cl, mid, "reajuste", "405")
    assert r.status_code == 200, r.text
    paginas = _paginas(cl.get(f"/api/medicoes/{mid}/cartas/{r.json()['carta_id']}/montado").content)
    assert len(paginas) == 2 and "reajuste" in paginas[1] and "planilha" not in paginas[1]
    pv = _previa(cl, mid).json()
    nomes = [a["nome"] for a in pv["anexos"]]
    assert nomes[0].startswith("CT-404-LT-2026 - ") and nomes[1].startswith("CT-405-LT-2026 - ")
    assert nomes[1].endswith(" - Reajuste.pdf") and any(n.startswith("Planilha de reajuste - ") for n in nomes)
    assert [p["codigo"] for p in pv["pendencias"]].count("carta_sem_assinatura") == 2


def test_email_separado_nao_junta_as_cartas_no_envio_da_planilha(api):
    """Issue #956: medicao e reajuste em e-mails separados (email_separado) nao saem juntos num e-mail so' do envio
    da planilha/carta; o cadastro ja' recusa o jeito fora da MT-PAR, SES e prefeituras, e o envio recusa de novo."""
    from app import cartas_medicao
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta("email_separado"))
    mid = _medicao(cl, cid, reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx(),
        "reajuste_pdf": _pdf(f"reajuste {DIRETORIA}", "reajuste.pdf")})
    r = _previa(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == cartas_medicao.EMAIL_SEPARADO
    assert set(cartas_medicao.FAMILIAS_EMAIL_SEPARADO) == set(planilha_envio.FAMILIAS_SEM_ENVIO)


def test_carta_do_reajuste_herda_o_ac_editado_e_o_ac_vale_para_as_proximas(api):
    """Q11: o A/C trocado vale para as proximas cartas do contrato; a edicao do corpo, so' para aquela carta."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    mid = _medicao(cl, cid)
    assert _montar(cl, mid, ac=["A/C: fiscal novo", "Engenheiro Fiscal"], corpo="Texto só desta carta.").status_code == 200
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["ac"] == ["A/C: fiscal novo", "Engenheiro Fiscal"] and carta["corpo"] == "Texto só desta carta."
    proxima = _medicao(cl, cid, numero=5)
    (carta,) = _estado(cl, proxima)["cartas"]
    assert carta["ac"] == ["A/C: fiscal novo", "Engenheiro Fiscal"] and carta["corpo"] != "Texto só desta carta."


def test_carta_do_reajuste_herda_destinatario_e_ac_da_carta_da_medicao(api):
    """Q11: montada a carta da medicao com o destinatario e o A/C editados, a do reajuste da mesma medicao vem com eles."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta("carta_separada")), reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx(),
        "reajuste_pdf": _pdf(f"reajuste {DIRETORIA}", "reajuste.pdf")})
    assert _montar(cl, mid, destinatario=["À Secretaria Nova"], ac=["A/C: fiscal novo"]).status_code == 200
    reajuste = _estado(cl, mid)["cartas"][1]
    assert reajuste["papel"] == "reajuste"
    assert reajuste["destinatario"] == ["À Secretaria Nova"] and reajuste["ac"] == ["A/C: fiscal novo"]


FISCAL = {"nome": "Beatriz Exemplo", "email": "fiscal@exemplo.gov.br", "desde": "2026-01-01", "cargo": "Engenheira Fiscal",
          "tratamento": "Senhora", "portaria": "Portaria 010/2026"}
FISCAL_NOVO = {"nome": "Carlos Exemplo", "email": "fiscal2@exemplo.gov.br", "desde": "2026-07-20",
               "cargo": "Engenheiro Fiscal", "tratamento": "Senhor", "portaria": "Portaria 099/2026"}


@pytest.mark.parametrize("carta_antiga", [False, True])
@pytest.mark.parametrize("ac", [None, ["A/C: Beatriz Exemplo", "Setor de Medições"]])
def test_troca_de_fiscal_no_cadastro_vale_na_carta_seguinte(api, ac, carta_antiga):
    """O A/C da ultima carta, editado ou nao, so' vale ate' o cadastro mudar; vale tambem na carta montada antes de o
    sistema guardar o A/C sugerido (`carta_antiga`), e na mesma medicao, ao montar de novo."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    mid = _medicao(cl, cid)
    assert _montar(cl, mid, **({"ac": ac} if ac else {})).status_code == 200
    if carta_antiga:
        c = db.get_conn()
        c.execute("UPDATE medicao_cartas SET texto=json_remove(texto, '$.ac_sugerido')"); c.commit(); c.close()
    proxima = _medicao(cl, cid, numero=5)
    assert _estado(cl, proxima)["cartas"][0]["ac"] == (ac or ["A/C: Beatriz Exemplo", "Engenheira Fiscal",
                                                              "Portaria 010/2026"])
    assert aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO]) == cid
    for medicao in (proxima, mid):
        (carta,) = _estado(cl, medicao)["cartas"]
        assert carta["ac"] == ["A/C: Carlos Exemplo", "Engenheiro Fiscal", "Portaria 099/2026"]
        assert carta["vocativo"] == "Prezado Senhor," and carta["ac_sugerido"] == carta["ac"]
    # o A/C mudado depois da troca volta a valer para as proximas (Q11)
    assert _montar(cl, proxima, numero="405", ac=["A/C: Setor de Protocolo"]).status_code == 200
    assert _estado(cl, _medicao(cl, cid, numero=6))["cartas"][0]["ac"] == ["A/C: Setor de Protocolo"]


def test_tratamento_corrigido_no_cadastro_vale_ao_montar_de_novo(api):
    """So' o tratamento muda (Senhor para Senhora): o A/C e' o mesmo, e a carta montada de novo comecava com o vocativo
    errado. O que a pessoa escreveu no lugar do sugerido fica."""
    cl, aplicar = api
    errado = {**FISCAL, "tratamento": "Senhor"}
    cid = aplicar(carta_medicao=_carta(), fiscais=[errado])
    mid, a_mao = _medicao(cl, cid), _medicao(cl, cid, numero=5)
    assert _montar(cl, mid).status_code == 200
    assert _montar(cl, a_mao, numero="405", vocativo="Prezados Senhores,").status_code == 200
    vocativo = lambda m: _estado(cl, m)["cartas"][0]["vocativo"]                     # noqa: E731
    assert vocativo(mid) == "Prezado Senhor,"
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    assert vocativo(mid) == "Prezada Senhora," and vocativo(a_mao) == "Prezados Senhores,"
    # o vocativo do texto da obra tambem se corrige no cadastro
    aplicar(carta_medicao=_carta(vocativo="Ilustríssima Senhora,"), fiscais=[FISCAL])
    assert vocativo(mid) == "Ilustríssima Senhora," and vocativo(a_mao) == "Prezados Senhores,"


def test_fiscal_tirado_do_cadastro_sai_da_carta_e_do_email(api):
    """O fiscal de outra obra, posto por engano e tirado do arquivo: nem o "A/C" nem o Para o trazem."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    mid = _medicao(cl, cid)
    assert _estado(cl, mid)["cartas"][0]["ac"][0] == "A/C: Carlos Exemplo"
    assert _montar(cl, mid).status_code == 200
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["ac"][0] == "A/C: Beatriz Exemplo" and carta["vocativo"] == "Prezada Senhora,"
    para = _previa(cl, mid).json()["para"]
    assert FISCAL["email"] in para and FISCAL_NOVO["email"] not in para


def test_nome_do_fiscal_corrigido_no_cadastro_vale_na_carta(api):
    """O nome escrito errado (ou outra pessoa no e-mail geral do orgao), corrigido com o mesmo e-mail e a mesma data."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[{**FISCAL, "nome": "Beatris Exemplo"}])
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    assert _estado(cl, mid)["cartas"][0]["ac"][0] == "A/C: Beatriz Exemplo"
    assert _estado(cl, mid)["cartas"][0]["montada"]["ac_mudou"] == (
        "Carta da medição diz A/C: Beatris Exemplo, e o cadastro agora diz A/C: Beatriz Exemplo: confira e monte a carta de novo")


def _enviada(cl, cid, numero, sem=()) -> list[str]:
    """Abre, monta e envia a medicao, tirando `sem` do Para; devolve o Para da previa."""
    mid = _medicao(cl, cid, numero=numero)
    assert _montar(cl, mid, numero=f"4{numero:02d}").status_code == 200
    pv = _previa(cl, mid).json()
    pv = {**pv, "para": [x for x in pv["para"] if x not in sem]}
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    return pv["para"]


def _para(cl, cid, numero) -> list[str]:
    mid = _medicao(cl, cid, numero=numero)
    assert _montar(cl, mid, numero=f"4{numero:02d}").status_code == 200
    return _previa(cl, mid).json()["para"]


def test_fiscal_titular_que_volta_depois_do_substituto_volta_ao_email(api):
    """A titular ja' foi num envio, o substituto recebeu o ultimo, e o arquivo traz a titular de novo numa linha nova."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    assert FISCAL["email"] in _enviada(cl, cid, 4)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    assert FISCAL_NOVO["email"] in _enviada(cl, cid, 5)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO, {**FISCAL, "desde": "2026-07-28"}])
    para = _para(cl, cid, 6)
    assert para.count(FISCAL["email"]) == 1 and FISCAL_NOVO["email"] not in para
    # tirada a' mao num envio de depois da volta, segue fora: ai' foi a pessoa
    _enviada(cl, cid, 7, sem=[FISCAL["email"]])
    assert not {FISCAL["email"], FISCAL_NOVO["email"]} & set(_para(cl, cid, 8))


def test_fiscal_certo_volta_ao_email_quando_a_pessoa_so_tirou_o_errado(api):
    """A previa trazia o fiscal de outra obra no lugar do certo; a pessoa apagou o errado e enviou. Corrigido o cadastro,
    o certo volta: foi o sistema que o tirou, nao ela."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    _enviada(cl, cid, 4)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    para = _enviada(cl, cid, 5, sem=[FISCAL_NOVO["email"]])
    assert not {FISCAL["email"], FISCAL_NOVO["email"]} & set(para)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    assert _para(cl, cid, 6).count(FISCAL["email"]) == 1


@pytest.mark.parametrize("errado", [
    [FISCAL, FISCAL_NOVO], [{**FISCAL, "email": "outro.endereco@exemplo.gov.br"}]], ids=["outra_obra", "email_trocado"])
def test_email_ao_fiscal_tirado_do_cadastro_nao_o_traz_de_volta(api, errado):
    """O erro so' se descobre porque um e-mail saiu ao fiscal errado. Corrigido o cadastro, o Para do proximo volta ao
    fiscal certo, mesmo ele ja' tendo ido num envio; o que a pessoa acrescentou no ultimo envio continua."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    assert FISCAL["email"] in _enviada(cl, cid, 4)
    aplicar(carta_medicao=_carta(), fiscais=errado)
    assert errado[-1]["email"] in _enviada(cl, cid, 5) and FISCAL["email"] not in _enviada(cl, cid, 6)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    mid = _medicao(cl, cid, numero=7)
    assert _montar(cl, mid, numero="407").status_code == 200
    pv = _previa(cl, mid).json()
    assert errado[-1]["email"] not in pv["para"] + pv["copia"] and pv["para"].count(FISCAL["email"]) == 1
    pv["para"] = [x for x in pv["para"] if x != FISCAL["email"]] + ["setor@exemplo.gov.br"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    # o fiscal certo tirado a' mao num envio de depois da correcao segue fora, como sempre foi
    mid = _medicao(cl, cid, numero=8)
    assert _montar(cl, mid, numero="408").status_code == 200
    para = _previa(cl, mid).json()["para"]
    assert "setor@exemplo.gov.br" in para and FISCAL["email"] not in para and errado[-1]["email"] not in para


def test_ac_do_contrato_trocado_no_cadastro_vale_na_carta_seguinte(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(ac=["A/C: Setor A"]))
    assert _montar(cl, _medicao(cl, cid)).status_code == 200
    aplicar(carta_medicao=_carta(ac=["A/C: Setor B"]))
    assert _estado(cl, _medicao(cl, cid, numero=5))["cartas"][0]["ac"] == ["A/C: Setor B"]


@pytest.mark.parametrize("fiscais", [[FISCAL_NOVO], [FISCAL, FISCAL_NOVO]], ids=["trocado", "acrescentado"])
def test_ac_escrito_no_texto_da_obra_com_o_fiscal_de_antes_e_apontado(api, fiscais):
    """O "A/C" de `carta_medicao.ac` vence a lista de fiscais. Trocado so' o fiscal, a carta segue com o nome de antes, e o
    passo e a janela de envio dizem isso, antes e depois de montar; o A/C que a pessoa corrige a' mao cala o aviso."""
    cl, aplicar = api
    texto = _carta(ac=["A/C: Eng.ª BEATRIZ EXEMPLO", "Engenheira Fiscal"])
    cid = aplicar(carta_medicao=texto, fiscais=[FISCAL])
    mid = _medicao(cl, cid)
    assert _estado(cl, mid)["cartas"][0]["ac_aviso"] is None
    assert _montar(cl, mid).status_code == 200 and "carta_ac" not in _codigos(cl, mid)
    aplicar(carta_medicao=texto, fiscais=fiscais)
    aviso = "Carta da medição aos cuidados de Beatriz Exemplo, e o fiscal da obra agora é Carlos Exemplo: confira o A/C"
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["ac"] == texto["ac"] and carta["ac_aviso"] == aviso
    pv = _previa(cl, mid).json()
    assert [p["mensagem"] for p in pv["pendencias"] if p["codigo"] == "carta_ac"] == [aviso]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))         # e' aviso: confirmado, o e-mail sai
    assert r.status_code == 200, r.text
    assert _estado(cl, mid)["cartas"][0]["ac_aviso"] is None                    # a carta que ja' saiu nao o traz
    quinta = _medicao(cl, cid, numero=5)
    assert _estado(cl, quinta)["cartas"][0]["ac_aviso"] == aviso                # antes de montar
    assert _montar(cl, quinta, numero="405", ac=["A/C: Carlos Exemplo"]).status_code == 200
    assert _estado(cl, quinta)["cartas"][0]["ac_aviso"] is None and "carta_ac" not in _codigos(cl, quinta)


def test_ac_escrito_a_mao_com_o_fiscal_que_saiu_e_apontado_na_carta_seguinte(api):
    """O texto da obra diz so' o setor, e a pessoa poe o nome da fiscal na carta: ele vale para as seguintes. Trocado o
    fiscal so' na lista, o texto da obra nao muda, e a carta seguinte sairia com o nome de quem saiu, sem aviso."""
    cl, aplicar = api
    texto = _carta(ac=["A/C: Setor de Medições"])
    cid = aplicar(carta_medicao=texto, fiscais=[FISCAL])
    mid = _medicao(cl, cid)
    assert _montar(cl, mid, ac=["A/C: Beatriz Exemplo"]).status_code == 200
    assert _estado(cl, mid)["cartas"][0]["ac_aviso"] is None
    aplicar(carta_medicao=texto, fiscais=[FISCAL, FISCAL_NOVO])
    aviso = "Carta da medição aos cuidados de Beatriz Exemplo, e o fiscal da obra agora é Carlos Exemplo: confira o A/C"
    quinta = _medicao(cl, cid, numero=5)
    (carta,) = _estado(cl, quinta)["cartas"]
    assert (carta["ac"], carta["ac_aviso"]) == (["A/C: Beatriz Exemplo"], aviso)
    assert _montar(cl, quinta, numero="405", ac=carta["ac"]).status_code == 200
    assert [p["mensagem"] for p in _previa(cl, quinta).json()["pendencias"] if p["codigo"] == "carta_ac"] == [aviso]
    assert _montar(cl, quinta, numero="405", ac=["A/C: Setor de Medições"]).status_code == 200
    assert _estado(cl, quinta)["cartas"][0]["ac_aviso"] is None and "carta_ac" not in _codigos(cl, quinta)


def test_ac_do_texto_da_obra_so_e_apontado_quando_cita_um_fiscal_de_antes(api):
    """Um setor ou outra pessoa no "A/C" nao e' engano. O nome corrigido na lista e deixado errado no texto e'."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(ac=["A/C: Setor de Medições"]), fiscais=[FISCAL, FISCAL_NOVO])
    mid = _medicao(cl, cid)
    aviso = lambda: _estado(cl, mid)["cartas"][0]["ac_aviso"]                    # noqa: E731
    assert aviso() is None
    aplicar(carta_medicao=_carta(ac=["A/C: Beatriz Exemplo"]), fiscais=[{**FISCAL, "nome": "Beatriz"}])
    assert aviso() is None                              # o vigente esta' no texto
    aplicar(carta_medicao=_carta(ac=["A/C: Beatriz Exemplo"]), fiscais=[FISCAL])
    aplicar(carta_medicao=_carta(ac=["A/C: Beatriz Exemplo"]), fiscais=[{**FISCAL, "nome": "Diana Exemplo"}])
    assert aviso() == "Carta da medição aos cuidados de Beatriz Exemplo, e o fiscal da obra agora é Diana Exemplo: confira o A/C"
    aplicar(carta_medicao=_carta(ac=["A/C: Beatriz Exemplo"]), fiscais=[])
    assert aviso() == "Carta da medição aos cuidados de Beatriz Exemplo, que não é mais fiscal da obra no cadastro: confira o A/C"


@pytest.mark.parametrize("na_lista, no_texto", [
    ("Beatriz Maria Exemplo", "A/C: Eng.ª Beatriz Exemplo"),
    ("Beatriz Exemplo da Silva", "A/C: Beatriz Exemplo - Fiscal"),
    ("Eng. Beatriz M. Exemplo", "A/C Beatriz Maria Exemplo Fiscal do Contrato"),
], ids=["nome_do_meio", "ultimo_sobrenome", "titulo_e_abreviado"])
def test_ac_do_texto_da_obra_com_o_fiscal_de_antes_escrito_de_outro_jeito_e_apontado(api, na_lista, no_texto):
    """A lista costuma trazer o nome inteiro da portaria, e o texto da carta, o de uso."""
    cl, aplicar = api
    texto, antes = _carta(ac=[no_texto]), {**FISCAL, "nome": na_lista}
    cid = aplicar(carta_medicao=texto, fiscais=[antes])
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200 and "carta_ac" not in _codigos(cl, mid)
    aplicar(carta_medicao=texto, fiscais=[antes, FISCAL_NOVO])
    aviso = f"Carta da medição aos cuidados de {na_lista}, e o fiscal da obra agora é Carlos Exemplo: confira o A/C"
    assert _estado(cl, mid)["cartas"][0]["ac_aviso"] == aviso
    assert [p["mensagem"] for p in _previa(cl, mid).json()["pendencias"] if p["codigo"] == "carta_ac"] == [aviso]


def test_aviso_do_ac_do_texto_diz_o_nome_como_a_carta_o_traz(api):
    """O nome ja' foi escrito de dois jeitos na lista: vale o que esta' inteiro no "A/C", nao o mais comprido."""
    cl, aplicar = api
    texto = _carta(ac=["A/C: Beatriz Exemplo"])
    cid = aplicar(carta_medicao=texto, fiscais=[{**FISCAL, "nome": "Beatriz Maria Exemplo"}])
    aplicar(carta_medicao=texto, fiscais=[FISCAL])
    aplicar(carta_medicao=texto, fiscais=[FISCAL_NOVO])
    assert _estado(cl, _medicao(cl, cid))["cartas"][0]["ac_aviso"] == \
        "Carta da medição aos cuidados de Beatriz Exemplo, e o fiscal da obra agora é Carlos Exemplo: confira o A/C"


@pytest.mark.parametrize("linha, nome, traz", [
    ("A/C: Beatriz Exemplo", "BEATRIZ EXEMPLO", True),
    ("A/C: Beatriz Exemplo e Carlos Exemplo", "Carlos de Exemplo", True),
    ("A/C: Dra. Beatriz", "Beatriz Exemplo", True),
    ("A/C: Fiscal Beatriz", "Beatriz Exemplo", True),
    ("A/C: João Souza e Silva", "João Souza e Silva", True),
    ("A/C: Ana Maria Exemplo", "Ana Paula Exemplo", False),
    ("A/C: Ana Maria", "Maria Exemplo", False),
    ("A/C: Beatriz Exemplo e Carlos Modelo", "Beatriz Modelo", False),
    ("A/C: Setor de Medições", "Beatriz Exemplo", False),
    ("A/C: Setor A", "Ana Exemplo", False),
    ("A/C: Beatriz Exemplo", "Fiscal de Outra Obra", False),
    ("A/C: Beatriz Exemplo", None, False),
])
def test_ac_traz_a_pessoa_com_o_mesmo_primeiro_nome_e_sobrenomes_que_batem(linha, nome, traz):
    from app import ac_da_carta
    assert ac_da_carta.cita([linha, "Fiscal do Contrato"], nome) is traz


def test_ac_com_as_mesmas_linhas_em_outra_ordem_nao_e_apontado(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(ac=["A/C: Setor A", "Setor B"]))
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200
    aplicar(carta_medicao=_carta(ac=["Setor B", "A/C: Setor A"]))
    assert _estado(cl, mid)["cartas"][0]["montada"]["ac_mudou"] is None and "carta_ac" not in _codigos(cl, mid)


def _carta_de_antes():
    """As cartas montadas antes de o sistema guardar o A/C sugerido (e o que entrou nelas)."""
    c = db.get_conn()
    c.execute("UPDATE medicao_cartas SET texto=json_remove(texto, '$.ac_sugerido', '$.sem_campo', '$.levou')")
    c.commit(); c.close()


AC_A, AC_B = ["A/C: Beatriz Exemplo, Portaria 010/2026"], ["A/C: Carlos Exemplo, Portaria 099/2026"]


@pytest.mark.parametrize("antes, depois, sai, entra", [
    ({"carta_medicao": _carta(ac=AC_A), "fiscais": [FISCAL]},
     {"carta_medicao": _carta(ac=AC_B), "fiscais": [FISCAL, FISCAL_NOVO]}, AC_A, AC_B),
    ({"carta_medicao": _carta(), "fiscais": [FISCAL]},
     {"carta_medicao": _carta(), "fiscais": [{**FISCAL, "portaria": "Portaria 077/2026"}]},
     ["A/C: Beatriz Exemplo", "Engenheira Fiscal", "Portaria 010/2026"],
     ["A/C: Beatriz Exemplo", "Engenheira Fiscal", "Portaria 077/2026"]),
    ({"carta_medicao": _carta(ac=AC_A), "fiscais": [FISCAL]}, {"carta_medicao": _carta(), "fiscais": [FISCAL]},
     AC_A, ["A/C: Beatriz Exemplo", "Engenheira Fiscal", "Portaria 010/2026"]),
], ids=["ac_do_contrato", "portaria", "ac_do_contrato_tirado"])
def test_ac_de_carta_de_antes_segue_o_cadastro_quando_ninguem_o_editou(api, antes, depois, sai, entra):
    """A carta sem o A/C sugerido guardado: a auditoria diz o que o cadastro sugeria. Vale tambem se, ainda na versao
    antiga, a medicao seguinte repetiu o A/C velho depois da troca."""
    cl, aplicar = api
    cid = aplicar(**antes)
    mid = _medicao(cl, cid)
    assert _estado(cl, mid)["cartas"][0]["ac"] == sai and _montar(cl, mid).status_code == 200
    _carta_de_antes()
    assert _estado(cl, mid)["cartas"][0]["ac"] == sai
    aplicar(**depois)
    quinta = _medicao(cl, cid, numero=5)
    assert _estado(cl, quinta)["cartas"][0]["ac"] == entra and _estado(cl, mid)["cartas"][0]["ac"] == entra
    assert _montar(cl, quinta, numero="405", ac=sai).status_code == 200
    _carta_de_antes()
    assert _estado(cl, _medicao(cl, cid, numero=6))["cartas"][0]["ac"] == entra


def test_ac_editado_numa_carta_de_antes_vale_ate_o_cadastro_mudar(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(ac=AC_A), fiscais=[FISCAL])
    aplicar(carta_medicao=_carta(ac=AC_B), fiscais=[FISCAL])
    assert _montar(cl, _medicao(cl, cid), ac=["A/C: Setor de Protocolo"]).status_code == 200
    _carta_de_antes()
    assert _estado(cl, _medicao(cl, cid, numero=5))["cartas"][0]["ac"] == ["A/C: Setor de Protocolo"]
    aplicar(carta_medicao=_carta(ac=AC_A), fiscais=[FISCAL])
    assert _estado(cl, _medicao(cl, cid, numero=6))["cartas"][0]["ac"] == AC_A


@pytest.mark.parametrize("editado", [False, True])
def test_troca_de_fiscal_com_a_janela_de_montar_aberta_nao_prende_o_ac_antigo(api, editado):
    """O cadastro muda entre abrir a janela e clicar em "Montar PDF": o nome que estava nela nao e' escolha da pessoa, e
    a proxima carta segue o cadastro. Depois de abrir de novo, o A/C que ela escreve volta a valer."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    mid = _medicao(cl, cid)
    (janela,) = _estado(cl, mid)["cartas"]
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    if editado:
        janela["ac"] = [*janela["ac"], "Setor de Medições"]
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/montar", json=_texto(janela)).status_code == 200
    novo = ["A/C: Carlos Exemplo", "Engenheiro Fiscal", "Portaria 099/2026"]
    assert _estado(cl, mid)["cartas"][0]["ac"] == novo
    assert _estado(cl, _medicao(cl, cid, numero=5))["cartas"][0]["ac"] == novo
    assert _montar(cl, mid, ac=["A/C: Setor de Protocolo"]).status_code == 200
    assert _estado(cl, _medicao(cl, cid, numero=6))["cartas"][0]["ac"] == ["A/C: Setor de Protocolo"]


@pytest.mark.parametrize("carta_antiga", [False, True])
def test_carta_montada_com_o_ac_que_o_cadastro_trocou_e_apontada(api, carta_antiga):
    """O fiscal de outra obra saiu do cadastro com a carta ja' assinada: a tela e a janela de envio dizem os dois nomes,
    sem travar. Montada de novo, o aviso some; a carta que ja' saiu nao o traz."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    mid = _medicao(cl, cid)
    m = _montar(cl, mid).json()
    _anexar_assinada(cl, mid, _assinar(cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content))
    if carta_antiga:
        _carta_de_antes()
    assert _estado(cl, mid)["cartas"][0]["montada"]["ac_mudou"] is None and "carta_ac" not in _codigos(cl, mid)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    aviso = ("Carta da medição diz A/C: Carlos Exemplo, Engenheiro Fiscal, Portaria 099/2026, e o cadastro agora diz A/C: "
             "Beatriz Exemplo, Engenheira Fiscal, Portaria 010/2026: confira e monte a carta de novo")
    assert _estado(cl, mid)["cartas"][0]["montada"]["ac_mudou"] == aviso
    pv = _previa(cl, mid).json()
    assert {"codigo": "carta_ac", "mensagem": aviso} in pv["pendencias"]
    assert _montar(cl, mid).status_code == 200 and "carta_ac" not in _codigos(cl, mid)
    aplicar(carta_medicao=_carta(), fiscais=[{**FISCAL, "portaria": "Portaria 077/2026"}])
    pv = _previa(cl, mid).json()
    assert [p["mensagem"] for p in pv["pendencias"] if p["codigo"] == "carta_ac"] == [
        "Carta da medição diz Portaria 010/2026, e o cadastro agora diz Portaria 077/2026: confira e monte a carta de novo"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))         # e' aviso: confirmado, o e-mail sai
    assert r.status_code == 200, r.text
    assert _estado(cl, mid)["cartas"][0]["montada"]["ac_mudou"] is None


def test_ac_que_a_pessoa_escreveu_nao_e_apontado_ate_o_cadastro_mudar(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    mid = _medicao(cl, cid)
    assert _montar(cl, mid, ac=["A/C: Setor de Protocolo"]).status_code == 200 and "carta_ac" not in _codigos(cl, mid)
    aplicar(carta_medicao=_carta(), fiscais=[FISCAL, FISCAL_NOVO])
    assert "carta_ac" in _codigos(cl, mid)
    assert _montar(cl, mid, ac=["A/C: Setor de Protocolo"]).status_code == 200 and "carta_ac" not in _codigos(cl, mid)


def test_fiscal_da_epoca_desfaz_as_mudancas_do_cadastro(api):
    """Cada mudanca que o `cadastro aplicar` audita (fiscal novo, tirado, de volta, e-mail, nome e descricao) se desfaz."""
    import datetime

    from app import ac_da_carta
    _, aplicar = api
    passos = [[FISCAL], [FISCAL, FISCAL_NOVO], [FISCAL], [{**FISCAL, "portaria": "Portaria 077/2026"}],
              [{**FISCAL, "nome": "Beatriz de Exemplo", "cargo": "Arquiteta"}], [FISCAL], [{**FISCAL, "email": None}], [FISCAL_NOVO], [FISCAL, {**FISCAL_NOVO, "cargo": "Arquiteto"}], []]
    vistos = []
    for fiscais in passos:
        cid = aplicar(carta_medicao=_carta(), fiscais=fiscais)
        vistos.append(_linhas("SELECT MAX(id) AS id FROM audit_log")[0]["id"])
    c = db.get_conn()
    try:
        for fiscais, marco in zip(passos, vistos):
            f = ac_da_carta.fiscal(c, cid, marco, datetime.date(2026, 8, 1))
            assert (f and {k: f[k] for k in FISCAL}) == (fiscais[-1] if fiscais else None)
        assert ac_da_carta.fiscal(c, cid, vistos[1], datetime.date(2026, 3, 1))["nome"] == FISCAL["nome"]
    finally:
        c.close()


def test_ac_de_medicao_cancelada_nao_vale_para_as_proximas(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    mid = _medicao(cl, cid)
    padrao = _estado(cl, mid)["cartas"][0]["ac"]
    assert _montar(cl, mid, ac=["A/C: fiscal da medição cancelada"]).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/estado", json={"estado": "cancelada", "motivo": "aberta por engano"})
    assert r.status_code == 200, r.text
    (carta,) = _estado(cl, _medicao(cl, cid, numero=5))["cartas"]
    assert carta["ac"] == padrao


def test_medidor_do_pacote_conta_as_cartas_montadas_e_a_planilha_de_reajuste(api):
    """O medidor do passo soma o que vai no e-mail: as duas cartas montadas e a planilha de reajuste da versao."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta("carta_separada")), reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx("x" * 500),
        "reajuste_pdf": _pdf(f"reajuste {DIRETORIA}", "reajuste.pdf")})
    assert cl.get(f"/api/medicoes/{mid}").json()["pacote_planilha"]["carta"] is None     # nada montado ainda
    medicao = _montar(cl, mid)
    reajuste = _montar(cl, mid, "reajuste", "405")
    tamanhos = [len(cl.get(f"/api/medicoes/{mid}/cartas/{r.json()['carta_id']}/montado").content)
                for r in (medicao, reajuste)]
    p = cl.get(f"/api/medicoes/{mid}").json()["pacote_planilha"]
    assert p["carta"] == sum(tamanhos)
    planilha = 4 + 1 + 64        # o .xlsx da abertura (`_abrir`)
    assert p["planilha"] == planilha + len(_xlsx("x" * 500)[1])
    assert p["total"] == p["carta"] + p["planilha"] + p["pecas"]


def test_numero_de_carta_montada_avisa_na_outra_medicao(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200
    outra = _medicao(cl, cid, numero=5)
    r = cl.get(f"/api/medicoes/{outra}/cartas/numero", params={"numero": "404"}).json()
    assert r["numero_oficio"] == "CT-404-LT-2026" and len(r["usos"]) == 1 and r["usos"][0].startswith("carta montada")
    assert cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": "404"}).json()["usos"] == []
    assert cl.get(f"/api/medicoes/{outra}/cartas/numero", params={"numero": "404", "data": "2027-01-05"}).json()[
        "numero_oficio"] == "CT-404-LT-2027"


def test_carta_email_e_arquivos_dizem_o_numero_da_medicao_no_orgao(api):
    """O orgao conhece a nossa 4a como 9a: a carta (a do reajuste tambem), o assunto e os nomes levam o 9."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta("carta_separada")), numero_orgao="9", reajuste_valor="1.000,01",
                   arquivos={"planilha_pdf": _pdf("planilha", "planilha.pdf"), "reajuste_pdf": _pdf("reajuste", "reajuste.pdf")})
    for papel, numero in (("medicao", "404"), ("reajuste", "405")):
        carta_id = _montar(cl, mid, papel, numero).json()["carta_id"]
        carta = _paginas(cl.get(f"/api/medicoes/{mid}/cartas/{carta_id}/montado").content)[0]
        assert "9ª" in carta and "4ª" not in carta, papel
    pv = _previa(cl, mid).json()
    assert "9ª Medição" in pv["assunto"] and "4ª" not in pv["assunto"] + pv["corpo"]
    assert len(pv["anexos"]) == 3 and all("09ª Medição" in a["nome"] for a in pv["anexos"])
    assert cl.get(f"/api/medicoes/{mid}").json()["numero"] == 4          # dentro do sistema segue o nosso


# --- vai no oficio ------------------------------------------------------------------------------------------

def test_documento_vai_no_oficio_entra_no_pdf_montado(api):
    """Q10: onde o sistema monta a carta, o documento marcado "vai no oficio" se anexa em PDF e entra depois da
    planilha; nao vai solto no e-mail."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(PECAS_NO_OFICIO, carta_medicao=_carta()))
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["faltam"] == [{"rotulo": "Memória de cálculo da medição", "exigido": True}]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": ("memoria.xlsx", b"PK\x03\x04memoria" + b"\x00" * 64, XLSX)})
    assert r.status_code == 422 and "é um PDF" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": _pdf("memoria de calculo", "memoria.pdf")})
    assert r.status_code == 200, r.text
    m = _montar(cl, mid).json()
    paginas = _paginas(cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content)
    assert len(paginas) == 3 and "memoria de calculo" in paginas[2]
    pv = _previa(cl, mid).json()
    assert not any("memoria" in a["nome"] for a in pv["anexos"])
    assert [p["codigo"] for p in pv["pendencias"]] == ["carta_sem_assinatura"]


def test_documento_vai_no_oficio_na_abertura(api):
    cl, aplicar = api
    cid = aplicar(PECAS_NO_OFICIO, carta_medicao=_carta())
    _regra_ativa(cid)
    r = _abrir(cl, cid, arquivos={"planilha_pdf": _pdf(DIRETORIA), "documentos": _pdf("memoria", "memoria.pdf")},
               documentos_tipos="boletim")
    assert r.status_code == 201, r.text
    assert _estado(cl, r.json()["medicao_id"])["cartas"][0]["faltam"] == []


def test_sem_texto_cadastrado_o_documento_vai_no_oficio_continua_fora(api):
    cl, aplicar = api
    cid = aplicar(PECAS_NO_OFICIO)
    _regra_ativa(cid)
    r = _abrir(cl, cid, arquivos={"oficio": _pdf("oficio"), "documentos": _pdf("memoria", "memoria.pdf")},
               documentos_tipos="boletim")
    assert r.status_code == 422 and r.json()["detail"] == "Esta peça vai na carta de ofício assinada"


def test_documento_que_e_a_planilha_impressa_nao_se_anexa_nem_falta(api):
    """Decisao do dono de 06/12/2026: a memoria de calculo da SINFRA e' a propria planilha impressa (`na_planilha`).
    Onde o sistema monta a carta, o PDF da planilha a leva: nao se anexa (nem na abertura nem no passo), nao falta na
    carta, nao entra no historico do que faltou e nao vira pendencia do e-mail."""
    cl, aplicar = api
    cid = aplicar([{**PECAS[0], "no_oficio": True, "na_planilha": True}, *PECAS[1:]], carta_medicao=_carta())
    _regra_ativa(cid)
    r = _abrir(cl, cid, arquivos={"planilha_pdf": _pdf(DIRETORIA), "documentos": _pdf("memoria", "memoria.pdf")},
               documentos_tipos="boletim")
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.PECA_NA_PLANILHA
    sug = cl.get(f"/api/contratos/{cid}/planilhas/sugestao").json()
    assert next(d for d in sug["documentos"] if d["tipo"] == "boletim")["na_planilha"] is True
    mid = _medicao(cl, cid)
    assert _estado(cl, mid)["cartas"][0]["faltam"] == []
    (faltou,) = _auditoria(mid, "medicao.documentos_abertura")
    assert "boletim" not in [x["tipo"] for x in faltou["faltando"]]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": _pdf("memoria de calculo", "memoria.pdf")})
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.PECA_NA_PLANILHA
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert s["carta_montada"] is True
    assert next(p for p in s["pecas_do_orgao"] if p["tipo"] == "boletim")["na_planilha"] is True
    _montar(cl, mid)
    pv = _previa(cl, mid).json()
    assert not any("Memória" in p["mensagem"] for p in pv["pendencias"])


# --- obra sem texto cadastrado (Q14) ---------------------------------------------------------------------------

def test_obra_sem_texto_anexa_a_carta_pronta_no_passo(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(), arquivos={})
    e = _estado(cl, mid)
    assert e["aviso"] == "Texto da carta não cadastrado para esta obra" and e["pronta"] is None
    r = _previa(cl, mid)
    assert r.status_code == 422 and "anexe a carta assinada" in r.json()["detail"]
    pronta = _assinar(_pdf_com_texto("carta pronta assinada"))
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": ("pronta.pdf", pronta, "application/pdf")})
    assert r.status_code == 200, r.text
    assert r.json()["pronta"]["assinada"] and r.json()["pronta"]["origem"] == "pronta"
    assert r.json()["pronta"]["conferencia"] == {"situacao": "terminou", "ok": True, "avisos": []}
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert pv["numero_oficio"] == "CT-337-LT-2026" and not pv["oficio_da_carta"]
    assert [p["codigo"] for p in pv["pendencias"]] == ["peca"]


def test_carta_pronta_so_na_obra_sem_texto(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": _pdf("x")})
    assert r.status_code == 422 and "monte a carta no sistema" in r.json()["detail"]


# --- legado e revisao --------------------------------------------------------------------------------------

def test_versao_com_carta_assinada_segue_como_antes(api):
    """A medicao aberta com a carta assinada (antes da parte B, ou ja' enviada por fora) e a revisao registrada com
    ela antes da parte D da #954: o e-mail leva a carta da versao e o numero digitado."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()), arquivos={"oficio": _pdf("oficio assinado")})
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert not pv["oficio_da_carta"] and pv["numero_oficio"] == "CT-337-LT-2026"
    assert "carta_sem_assinatura" not in [p["codigo"] for p in pv["pendencias"]]
    assert _estado(cl, mid)["carta_da_versao"]


def test_carta_da_versao_ja_enviada_nao_muda(api):
    """Enviada a versao (por fora ou pelo sistema), a carta dela e os arquivos nao mudam mais pela API: so' na revisao."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "SIGA"})
    assert r.status_code == 201, r.text
    r = _montar(cl, mid)
    assert r.status_code == 422 and "já foi enviada" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("assinada")})
    assert r.status_code in (409, 422) and "já foi enviada" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                files={"arquivo": _pdf(f"outra {DIRETORIA}", "outra.pdf")})
    assert r.status_code in (409, 422) and "já foi enviada" in r.json()["detail"]


def test_revisao_nao_leva_a_planilha_de_reajuste_da_versao_anterior(api):
    """Revisao da medicao com reajuste: a planilha de reajuste anexada na versao 1 nao vai no e-mail da versao 2
    (pendencia, sem travar); anexada de novo, vai."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta("sem_carta")), reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx("versao 1")})
    assert _montar(cl, mid).status_code == 200
    pv = _previa(cl, mid)
    assert pv.status_code == 200, pv.text
    assert any(a["nome"].startswith("Planilha de reajuste - ") for a in pv.json()["anexos"])
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "SIGA"})
    assert r.status_code == 201, r.text
    r = _revisar(cl, mid)
    assert r.status_code == 201, r.text
    assert _montar(cl, mid, numero="338").status_code == 200       # #954 (parte D): a carta da revisao e' montada
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={}).json()
    assert pv["versao"] == 2
    assert not any(a["nome"].startswith("Planilha de reajuste - ") for a in pv["anexos"])
    assert "reajuste_desatualizado" in [p["codigo"] for p in pv["pendencias"]]
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "reajuste_xlsx"}, files={"arquivo": _xlsx("versao 2")})
    assert r.status_code == 200, r.text
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={}).json()
    assert any(a["nome"].startswith("Planilha de reajuste - ") for a in pv["anexos"])
    assert "reajuste_desatualizado" not in [p["codigo"] for p in pv["pendencias"]]


# --- cadastro ------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("valor, erro", [("Diretora Exemplo", False), (None, False), ("", True), ("  ", True),
                                         (["Diretora"], True), ("x" * 201, True)])
def test_diretoria_do_cadastro_das_cartas(tmp_path, valor, erro):
    import yaml

    from app import cadastro_arquivos
    (tmp_path / "cartas.yaml").write_text(yaml.safe_dump({"diretoria": valor} if valor is not None else {}),
                                          encoding="utf-8")
    erros = []
    r = cadastro_arquivos._cartas(tmp_path, set(), erros)
    assert bool(erros) == erro, erros
    assert r["diretoria"] == (None if erro or valor is None else valor)


# --- parte C: a conferencia do assinado, em segundo plano (Q6) -------------------------------------------------

def _montada(cl, aplicar, **contrato):
    mid = _medicao(cl, aplicar(carta_medicao=_carta(), **contrato))
    m = _montar(cl, mid).json()
    return mid, m["carta_id"], cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content


def _anexar_assinada(cl, mid, pdf, papel="medicao"):
    r = cl.post(f"/api/medicoes/{mid}/cartas/{papel}/assinada", files={"arquivo": ("ass.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    return next(c for c in r.json()["cartas"] if c["papel"] == papel)["montada"]


def _na_conferencia(monkeypatch, erro: Exception):
    """A leitura da conferencia falha com `erro`; as outras leituras (o upload confere o PDF) seguem."""
    real = leitura_pdf.com_limite

    def falha(pdf, modo, *a, **k):
        if modo == "conferir_carta":
            raise erro
        return real(pdf, modo, *a, **k)
    monkeypatch.setattr(leitura_pdf, "com_limite", falha)


def _codigos(cl, mid) -> list[str]:
    return [p["codigo"] for p in _previa(cl, mid).json()["pendencias"]]


def test_conferencia_confere_cada_ancora_e_registra(api):
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    m = _anexar_assinada(cl, mid, _assinar(montado))
    assert m["conferencia"] == {"situacao": "terminou", "ok": True, "avisos": []}
    (ev,) = _linhas("SELECT usuario_id, depois FROM audit_log WHERE acao='medicao.carta_conferida' AND entidade_id=?",
                    mid)
    depois = json.loads(ev["depois"])
    assert depois["carta_id"] == cid and depois["situacao"] == "terminou" and depois["ok"] is True
    (gravada,) = _linhas("SELECT conferencia FROM medicao_cartas WHERE id=?", cid)
    c = json.loads(gravada["conferencia"])
    assert c["ancoras"] == 2 and c["ancoras_sem_assinatura"] == 0 and c["envelope"] == ENVELOPE


def test_ancora_sem_assinatura_vira_pendencia_sem_travar(api):
    """A pagina da planilha com o nome da diretoria voltou sem a assinatura: aviso na tela e pendencia no envio."""
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    m = _anexar_assinada(cl, mid, _assinar(montado, sem_assinatura={2}))
    assert m["conferencia"]["situacao"] == "terminou" and not m["conferencia"]["ok"]
    assert [a["mensagem"] for a in m["conferencia"]["avisos"]] == [
        "Página 2 sem a assinatura na âncora da diretoria."]
    pend = _previa(cl, mid).json()["pendencias"]
    assert pend[0] == {"codigo": "carta_conferencia",
                       "mensagem": "Carta da medição: Página 2 sem a assinatura na âncora da diretoria."}


def _planilha_com_dois_nomes() -> bytes:
    pdf = FPDF(orientation="L")
    pdf.add_page()
    pdf.set_font("Helvetica", size=10)
    pdf.text(20, 20, "PLANILHA DE MEDICAO")
    pdf.text(30, 155, DIRETORIA)
    pdf.text(170, 155, "Engenheiro Exemplo Junior")
    return bytes(pdf.output())


def test_pagina_com_o_nome_da_diretoria_e_sem_campo_e_apontada(api):
    """O nome da diretoria divide a linha com outro: a pagina vai ao DocuSign sem o campo. A tela e a janela de envio
    dizem qual e', antes de assinar e depois, ate' a pagina voltar assinada."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()),
                   arquivos={"planilha_pdf": ("p.pdf", _planilha_com_dois_nomes(), "application/pdf")})
    m = _montar(cl, mid).json()
    montado = cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content
    assert ANCORA not in _paginas(montado)[1]
    antes = ("Página 2 com o nome da diretoria e sem o campo de assinatura: se ela assina ali, ponha o campo no DocuSign")
    assert m["cartas"][0]["montada"]["sem_campo"] == antes
    assert {"codigo": "carta_sem_campo", "mensagem": f"Carta da medição: {antes}"} in _previa(cl, mid).json()["pendencias"]
    voltou = _anexar_assinada(cl, mid, _assinar(montado))
    assert voltou["conferencia"]["ok"] and voltou["sem_campo"] == (
        "Página 2 com o nome da diretoria e sem a assinatura: se ela assina ali, ponha o campo no DocuSign e assine de novo")
    assert "carta_sem_campo" in _codigos(cl, mid)
    voltou = _anexar_assinada(cl, mid, _assinar(montado, a_mao={2}))
    assert voltou["conferencia"]["ok"] and voltou["sem_campo"] is None
    assert "carta_sem_campo" not in _codigos(cl, mid)


def test_simbolo_que_o_pdf_nao_desenha_e_apontado_na_tela_e_na_janela_de_envio(api):
    """Texto colado com um simbolo que a letra da carta nao tem: ele some do PDF, e so' o registro do servidor sabia. A
    tabulacao do Excel sai como espaco, sem aviso."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    m = _montar(cl, mid, corpo="Concreto (m3)\t10\t850,00\n\n✓ Conferido ☑\n\nAtenciosamente,").json()
    aviso = ("O PDF da carta sai sem estes símbolos, que a letra dela não tem: ✓ ☑. Troque-os no texto e monte a carta de novo")
    assert m["cartas"][0]["montada"]["letra"] == aviso
    assert {"codigo": "carta_letra", "mensagem": f"Carta da medição: {aviso}"} in _previa(cl, mid).json()["pendencias"]
    assert "10 850,00" in re.sub(r"\s+", " ", _paginas(cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content)[0])
    m = _montar(cl, mid, corpo="Conferido.\n\nAtenciosamente,").json()
    assert m["cartas"][0]["montada"]["letra"] is None and "carta_letra" not in _codigos(cl, mid)


def test_carta_que_ja_foi_ao_orgao_nao_manda_trocar_o_simbolo(api):
    """Enviada com a pendencia confirmada, a carta nao se monta mais: a pagina nao pede o que o servidor recusa. A revisao
    ainda por enviar volta a avisar."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    _montar(cl, mid, corpo="✓ Conferido\n\nAtenciosamente,")
    assert _estado(cl, mid)["cartas"][0]["montada"]["letra"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(_previa(cl, mid).json())).status_code == 200
    assert _estado(cl, mid)["cartas"][0]["montada"]["letra"] is None
    assert _montar(cl, mid, numero="405").status_code == 422
    assert _revisar(cl, mid).status_code == 201
    assert "✓" in _montar(cl, mid, numero="405", corpo="✓ Conferido\n\nAtenciosamente,").json()["cartas"][0]["montada"]["letra"]


def test_carta_com_todos_os_campos_nao_aponta_pagina_nenhuma(api):
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    assert _estado(cl, mid)["cartas"][0]["montada"]["sem_campo"] is None
    assert _anexar_assinada(cl, mid, _assinar(montado))["sem_campo"] is None


def test_pdf_que_nao_passou_pelo_docusign(api):
    """O montado anexado como assinado: um aviso so', sem repetir a falta de cada ancora."""
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    m = _anexar_assinada(cl, mid, montado)
    assert [a["codigo"] for a in m["conferencia"]["avisos"]] == ["nao_assinado"]
    assert "carta_conferencia" in _codigos(cl, mid)


def test_assinado_de_outra_carta(api):
    cl, aplicar = api
    mid, _, _ = _montada(cl, aplicar)
    m = _anexar_assinada(cl, mid, _assinar(_pdf_com_texto("outra carta qualquer, de outra obra")))
    assert "pagina_diferente" in {a["codigo"] for a in m["conferencia"]["avisos"]}


def _planilha_impressa(total: str) -> bytes:
    """Uma pagina cheia de numeros: entre duas versoes, so' o total muda."""
    pdf = FPDF(orientation="L")
    pdf.add_page()
    pdf.set_font("Helvetica", size=8)
    for i in range(30):
        pdf.cell(0, 4.5, f"{i + 1}.1 SERVICO DE EXEMPLO M3 100,00 200,00 300,00", new_x="LMARGIN", new_y="NEXT")
    pdf.cell(0, 6, f"TOTAL DA MEDICAO R$ {total}", new_x="LMARGIN", new_y="NEXT")
    pdf.cell(0, 6, DIRETORIA, new_x="LMARGIN", new_y="NEXT")
    return bytes(pdf.output())


def test_assinado_da_montagem_anterior_nao_passa_como_conferido(api):
    """A carta foi montada de novo com a planilha certa e o assinado que volta e' o da montagem de antes: a tela e a
    janela de envio apontam a pagina. O assinado da montagem de agora passa, tambem com o original dentro de Form."""
    cl, aplicar = api
    antiga, nova = _planilha_impressa("112.345,67"), _planilha_impressa("12.345,67")
    mid = _medicao(cl, aplicar(carta_medicao=_carta()), arquivos={"planilha_pdf": ("p.pdf", antiga, "application/pdf")})

    def montado() -> bytes:
        carta = _montar(cl, mid)
        assert carta.status_code == 200, carta.text
        return cl.get(f"/api/medicoes/{mid}/cartas/{carta.json()['carta_id']}/montado").content
    velho = _assinar(montado())
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                files={"arquivo": ("p2.pdf", nova, "application/pdf")})
    assert r.status_code == 200, r.text
    agora = montado()
    aviso = ("Página 2 do assinado não bate com o pacote montado: a 2 é o mesmo documento com outro texto (12.345,67 "
             "do montado não está no assinado).")
    assert [a["mensagem"] for a in _anexar_assinada(cl, mid, velho)["conferencia"]["avisos"]] == [
        assinatura.OUTRA_MONTAGEM, aviso]
    assert {"codigo": "carta_conferencia", "mensagem": f"Carta da medição: {aviso}"} in _previa(cl, mid).json()["pendencias"]
    for em_form in (False, True):
        assert _anexar_assinada(cl, mid, _assinar(agora, em_form=em_form))["conferencia"]["ok"]


@pytest.mark.parametrize("o_que", ["fiscal", "planilha_digitalizada", "valor_tirado_do_texto"])
def test_assinado_de_outra_montagem_e_acusado_sem_numero_novo(api, o_que):
    """O que mudou entre as montagens nao deixa numero faltando no assinado de antes: so' o nome do fiscal, a planilha
    digitalizada (sem texto) ou um valor tirado do texto. O codigo invisivel da montagem acusa, na tela e na janela."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta(), fiscais=[FISCAL])
    mid = _medicao(cl, cid, arquivos={"planilha_pdf": (
        "p.pdf", _digitalizada("TOTAL R$ 112.345,67"), "application/pdf")})

    def montado(**extra) -> bytes:
        m = _montar(cl, mid, **extra)
        assert m.status_code == 200, m.text
        return cl.get(f"/api/medicoes/{mid}/cartas/{m.json()['carta_id']}/montado").content
    corpo = _estado(cl, mid)["cartas"][0]["corpo"]
    velho = _assinar(montado(**({"corpo": f"{corpo}\n\nValor de R$ 112.345,67."} if "valor" in o_que else {})))
    if o_que == "fiscal":
        aplicar(carta_medicao=_carta(), fiscais=[FISCAL, {**FISCAL_NOVO, "portaria": None}])
    elif o_que == "planilha_digitalizada":
        r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                    files={"arquivo": ("p2.pdf", _digitalizada("TOTAL R$ 12.345,67"), "application/pdf")})
        assert r.status_code == 200, r.text
    agora = montado(corpo=corpo)
    assert not any("#mont-" in t for t in (assinatura.sem_marca(t) for t in assinatura.textos(agora)))
    voltou = _anexar_assinada(cl, mid, velho)["conferencia"]
    assert assinatura.OUTRA_MONTAGEM in [a["mensagem"] for a in voltou["avisos"]] and not voltou["ok"]
    assert {"codigo": "carta_conferencia", "mensagem": f"Carta da medição: {assinatura.OUTRA_MONTAGEM}"} in \
        _previa(cl, mid).json()["pendencias"]
    for em_form in (False, True):
        assert _anexar_assinada(cl, mid, _assinar(agora, em_form=em_form))["conferencia"]["ok"]
    # montada de novo sem mudar nada, a carta e' a mesma: o assinado que ja' voltou serve
    montado(corpo=corpo)
    assert _anexar_assinada(cl, mid, _assinar(agora))["conferencia"]["ok"]


def test_carta_pronta_sem_carimbo_do_docusign(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(), arquivos={})
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": _pdf("carta pronta sem assinatura")})
    assert r.status_code == 200, r.text
    c = r.json()["pronta"]["conferencia"]
    assert c["situacao"] == "terminou" and [a["codigo"] for a in c["avisos"]] == ["nao_assinado"]
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert "carta_conferencia" in [p["codigo"] for p in pv["pendencias"]]


def test_conferencia_que_nao_terminou_tenta_de_novo(api, monkeypatch):
    """Tempo esgotado: "nao terminou", pendencia no envio e "Tentar novamente"; a que terminou nao roda de novo."""
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    real = leitura_pdf.com_limite
    _na_conferencia(monkeypatch, leitura_pdf.TextoInadequado("O PDF demorou mais de 300 s para ser lido"))
    m = _anexar_assinada(cl, mid, _assinar(montado))
    assert m["conferencia"] == {"situacao": "nao_terminou", "motivo": "A conferência não terminou"}
    assert "carta_sem_conferencia" in _codigos(cl, mid)
    monkeypatch.setattr(leitura_pdf, "com_limite", real)
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 200, r.text
    assert r.json()["cartas"][0]["montada"]["conferencia"]["ok"] is True
    assert "carta_sem_conferencia" not in _codigos(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 409 and "troque o anexo" in r.json()["detail"]
    assert len(_linhas("SELECT id FROM audit_log WHERE acao='medicao.carta_conferir_de_novo' AND entidade_id=?",
                       mid)) == 1


def test_conferencia_rodando_nao_espera_e_nao_repete(api, monkeypatch):
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: None)
    m = _anexar_assinada(cl, mid, _assinar(montado))
    assert m["conferencia"] == {"situacao": "conferindo"}
    assert "carta_conferindo" in _codigos(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 409 and "já está rodando" in r.json()["detail"]


@pytest.mark.parametrize("mexer", ["processo", "inicio"])
def test_rodada_do_servidor_reiniciado_ou_velha_nao_terminou(api, monkeypatch, mexer):
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: None)
    _anexar_assinada(cl, mid, _assinar(montado))
    (r,) = _linhas("SELECT conferencia FROM medicao_cartas WHERE id=?", cid)
    marca = {**json.loads(r["conferencia"]), **({"processo": "outro"} if mexer == "processo"
                                                 else {"inicio": "2026-01-01T00:00:00+00:00"})}
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE medicao_cartas SET conferencia=? WHERE id=?", (json.dumps(marca), cid))
    c.close()
    assert _estado(cl, mid)["cartas"][0]["montada"]["conferencia"]["situacao"] == "nao_terminou"
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", conferencia_cartas.rodar)
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 200 and r.json()["cartas"][0]["montada"]["conferencia"]["ok"] is True


def test_rodada_velha_nao_grava_sobre_o_anexo_novo(api, monkeypatch):
    """Trocar o assinado no meio da conferencia: o resultado da rodada velha e' descartado."""
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda carta_id, rodada: rodadas.append(rodada))
    _anexar_assinada(cl, mid, montado)
    _anexar_assinada(cl, mid, _assinar(montado))
    conferencia_cartas.rodar(cid, rodadas[0])
    assert _estado(cl, mid)["cartas"][0]["montada"]["conferencia"] == {"situacao": "conferindo"}
    conferencia_cartas.rodar(cid, rodadas[1])
    assert _estado(cl, mid)["cartas"][0]["montada"]["conferencia"]["ok"] is True


def test_conferir_carta_sem_assinado_e_de_outra_medicao(api):
    cl, aplicar = api
    mid, cid, _ = _montada(cl, aplicar)
    assert cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={}).status_code == 404
    outra = _medicao(cl, aplicar(carta_medicao=_carta()), numero=5)
    assert cl.post(f"/api/medicoes/{outra}/cartas/{cid}/conferir", json={}).status_code == 404


def test_rodada_que_quebra_nao_fica_presa(api, monkeypatch):
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    _na_conferencia(monkeypatch, ValueError("PDF inválido (KeyError): 'ancora'"))   # erro do filho, nosso
    m = _anexar_assinada(cl, mid, _assinar(montado))
    assert m["conferencia"] == {"situacao": "nao_terminou", "motivo": "A conferência não terminou"}


def test_assinado_do_docusign_com_o_original_dentro_de_form(api):
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    assert _anexar_assinada(cl, mid, _assinar(montado, em_form=True))["conferencia"]["ok"] is True
    m = _anexar_assinada(cl, mid, _assinar(montado, em_form=True, sem_assinatura={2}))
    assert [a["codigo"] for a in m["conferencia"]["avisos"]] == ["ancora_sem_assinatura"]


def test_imagem_que_o_carimbo_poe_em_toda_pagina_nao_conta_como_assinatura(api):
    """Revisao da parte C, achado 4: um logotipo em toda pagina nao passa a pagina sem assinatura."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()), arquivos={"planilha_pdf": _pdf("folha sem nome impresso")})
    m = _montar(cl, mid).json()
    montado = cl.get(f"/api/medicoes/{mid}/cartas/{m['carta_id']}/montado").content
    assert [t.count(ANCORA) for t in _paginas(montado)] == [1, 0]
    c = _anexar_assinada(cl, mid, _assinar(montado, sem_assinatura={1}, logo_em_todas=True))["conferencia"]
    assert [a["mensagem"] for a in c["avisos"]] == ["Página 1 sem a assinatura na âncora da diretoria."]
    assert _anexar_assinada(cl, mid, _assinar(montado, logo_em_todas=True))["conferencia"]["ok"] is True


def test_conferir_carta_sem_ancora_lida_e_assinado_ilegivel():
    from app import assinatura
    sem_ancora = _pdf_com_texto("carta montada sem a ancora")
    r = assinatura.conferir_carta({"montado": sem_ancora, "assinado": _assinar(sem_ancora), "ancora": ANCORA})
    assert [a["codigo"] for a in r["avisos"]] == ["ancora_nao_lida"]
    r = assinatura.conferir_carta({"montado": sem_ancora, "assinado": b"%PDF-1.4 sem nada", "ancora": ANCORA})
    assert r == {"ok": False, "avisos": [{"codigo": "ilegivel", "mensagem": assinatura.ILEGIVEL}]}


def test_pendencias_que_mudaram_depois_da_previa_recusam_o_envio(api, monkeypatch):
    """Revisao da parte C, achado 1: a conferencia terminou com a janela aberta; a justificativa era para outra lista."""
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda carta_id, rodada: rodadas.append(rodada))
    _anexar_assinada(cl, mid, montado)                       # o montado, sem passar pelo DocuSign
    pv = _previa(cl, mid).json()
    assert "carta_conferindo" in [p["codigo"] for p in pv["pendencias"]]
    conferencia_cartas.rodar(cid, rodadas[0])
    corpo = _corpo(pv, justificativa="a conferência ainda roda, envio assim")
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert "pendências mudaram" in r.json()["detail"]["mensagem"]
    pv = _previa(cl, mid).json()
    corpo = _corpo(pv, justificativa="a diretoria assina e reenvia")
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo).status_code == 200


def test_carta_desatualizada_nao_traz_a_conferencia_do_assinado_velho(api):
    cl, aplicar = api
    mid, _, montado = _montada(cl, aplicar)
    _anexar_assinada(cl, mid, montado)
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                files={"arquivo": _pdf(f"{DIRETORIA} nova", "planilha2.pdf")})
    assert r.status_code == 200, r.text
    codigos = _codigos(cl, mid)
    assert "carta_desatualizada" in codigos and "carta_conferencia" not in codigos


def test_tentar_de_novo_so_na_carta_vigente_e_com_quem_pediu(api, monkeypatch):
    """Revisao da parte C, achados 5 e 7."""
    from app import auth, cartas_medicao
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    real = leitura_pdf.com_limite
    _na_conferencia(monkeypatch, leitura_pdf.TextoInadequado("fila"))
    _anexar_assinada(cl, mid, _assinar(montado))
    nova = _montar(cl, mid).json()["carta_id"]                 # montar de novo: a assinada vai para o historico
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 409 and "não é mais a vigente" in r.json()["detail"]
    _anexar_assinada(cl, mid, _assinar(cl.get(f"/api/medicoes/{mid}/cartas/{nova}/montado").content))
    monkeypatch.setattr(leitura_pdf, "com_limite", real)
    c = db.get_conn()
    try:
        outro = auth.criar_usuario(c, "Engenharia", "eng@lotufo.com", "senha-forte-123", "engenharia")
        rodada = cartas_medicao.conferir_de_novo(c, outro, mid, nova)
    finally:
        c.close()
    conferencia_cartas.rodar(nova, rodada)
    ev = _linhas("SELECT usuario_id FROM audit_log WHERE acao='medicao.carta_conferida' AND entidade_id=? ORDER BY id",
                 mid)[-1]
    assert ev["usuario_id"] == outro


def test_tentar_de_novo_depois_do_envio_e_recusado(api, monkeypatch):
    """A versao enviada nao muda mais: nem a conferencia da carta dela roda de novo."""
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    _na_conferencia(monkeypatch, leitura_pdf.TextoInadequado("fila"))
    _anexar_assinada(cl, mid, _assinar(montado))
    pv = _previa(cl, mid).json()
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, justificativa="conferência fica para depois")
                   ).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={})
    assert r.status_code == 409 and "já foi enviada" in r.json()["detail"]
    assert _linhas("SELECT id FROM audit_log WHERE acao='medicao.carta_conferir_de_novo'") == []


def test_thread_que_quebra_nao_derruba_nada(monkeypatch, caplog):
    """Revisao da parte C, achado 8: nem a falha fora da leitura (banco travado, por exemplo) escapa da thread."""
    def quebra(carta_id, rodada):
        raise RuntimeError("database is locked")
    monkeypatch.setattr(conferencia_cartas, "_rodar", quebra)
    conferencia_cartas.rodar(1, "x")
    assert "conferencia da carta 1" in caplog.text


def test_rodada_descartada_desiste_da_vaga(api, monkeypatch):
    """Revisao da parte C, achado 6: trocar o anexo enquanto a rodada velha espera a vaga a solta para a nova."""
    import threading
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda carta_id, rodada: rodadas.append(rodada))
    monkeypatch.setattr(conferencia_cartas, "ESPERA_VAGA_S", 0.05)
    _anexar_assinada(cl, mid, montado)
    assert conferencia_cartas._VAGA.acquire(timeout=5)
    try:
        velha = threading.Thread(target=conferencia_cartas.rodar, args=(cid, rodadas[0]))
        velha.start()
        _anexar_assinada(cl, mid, _assinar(montado))
        velha.join(5)
        assert not velha.is_alive()
    finally:
        conferencia_cartas._VAGA.release()
    conferencia_cartas.rodar(cid, rodadas[1])
    assert _estado(cl, mid)["cartas"][0]["montada"]["conferencia"]["ok"] is True


def test_thread_da_conferencia_grava_sozinha(api, monkeypatch):
    """O caminho de producao: a thread de verdade, fora do pedido."""
    import threading
    cl, aplicar = api
    mid, cid, montado = _montada(cl, aplicar)
    threads = []
    real = threading.Thread

    def guardar(*a, **k):
        t = real(*a, **k)
        threads.append(t)
        return t
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", EM_SEGUNDO_PLANO)
    monkeypatch.setattr(conferencia_cartas.threading, "Thread", guardar)
    _anexar_assinada(cl, mid, _assinar(montado))
    (t,) = [x for x in threads if x.name.startswith("conferencia-carta-")]
    t.join(120)
    assert _estado(cl, mid)["cartas"][0]["montada"]["conferencia"]["ok"] is True


# --- concorrencia (regra do envio) ---------------------------------------------------------------------------

def test_dois_envios_simultaneos_com_a_carta_montada_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409; e, com o e-mail saindo, a carta nao se monta nem recebe o assinado (409)."""
    import threading

    from app import correio
    from tests.test_envio_reserva import CorreioFalso
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    cid = _montar(cl, mid).json()["carta_id"]
    real = leitura_pdf.com_limite
    _na_conferencia(monkeypatch, leitura_pdf.TextoInadequado("fila"))      # a conferencia nao terminou
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("assinada")}).status_code == 200
    monkeypatch.setattr(leitura_pdf, "com_limite", real)
    pv = _previa(cl, mid).json()
    corpo = _corpo(pv, justificativa="memória vai no próximo envio")
    respostas = []

    def no_meio():
        def outro():
            respostas.append(cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo))
            respostas.append(_montar(cl, mid))
            respostas.append(cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("outra")}))
            respostas.append(cl.post(f"/api/medicoes/{mid}/cartas/{cid}/conferir", json={}))
        t = threading.Thread(target=outro)
        t.start(); t.join()

    falso = CorreioFalso(no_meio=no_meio)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409, 409, 409, 409]
    assert isinstance(respostas[3].json()["detail"], dict)        # o detalhe da reserva, nao "ja' terminou"
    assert len(falso.enviados) == 1


# --- o documento da carta que chega depois do envio ------------------------------------------------------------

def _enviada_sem_a_memoria(cl, aplicar) -> int:
    cid = aplicar(PECAS_NO_OFICIO, carta_medicao=_carta())
    _regra_ativa(cid)
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(_previa(cl, mid).json()))
    assert r.status_code == 200, r.text
    return mid


def _memoria(cl, mid, texto="memoria de calculo"):
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": _pdf(texto, "memoria.pdf")})
    assert r.status_code == 200, r.text


def _complemento(cl, mid) -> dict:
    return cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["complemento"]


def _corpo_do_complemento(cl, mid) -> dict:
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa").json()
    return {k: v for k, v in _corpo(pv).items() if k != "pendencias_previa"}


@pytest.mark.parametrize("carta_antiga", [False, True])
def test_documento_da_carta_anexado_depois_do_envio_sai_no_complemento(api, carta_antiga):
    """`carta_antiga`: a montada antes de guardar o que levou; ali quem decide e' a hora do anexo."""
    cl, aplicar = api
    mid = _enviada_sem_a_memoria(cl, aplicar)
    if carta_antiga:
        _carta_de_antes()
        c = db.get_conn()       # no teste, tudo cai no mesmo segundo
        c.execute("UPDATE medicao_cartas SET criado_em=datetime('now', '-1 hour')"); c.commit(); c.close()
    assert not _complemento(cl, mid)["disponivel"]
    _memoria(cl, mid)
    assert _complemento(cl, mid) == {"disponivel": True, "documentos": ["memoria.pdf"]}
    corpo = _corpo_do_complemento(cl, mid)
    assert "memória de cálculo da medição" in corpo["corpo"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200, r.text
    assert not _complemento(cl, mid)["disponivel"]


def test_documento_anexado_enquanto_a_carta_e_montada_sai_no_complemento(api, monkeypatch):
    """Outra pessoa anexa a memoria durante a montagem: a hora da carta e' depois da do anexo, mas ela nao a levou."""
    from app import ancoras_docusign
    cl, aplicar = api
    cid = aplicar(PECAS_NO_OFICIO, carta_medicao=_carta())
    _regra_ativa(cid)
    mid = _medicao(cl, cid)
    montar, feito = ancoras_docusign.com_limite, []

    def no_meio(*a, **k):
        if not feito:
            feito.append(1)
            _memoria(cl, mid)
        return montar(*a, **k)
    monkeypatch.setattr(ancoras_docusign, "com_limite", no_meio)
    m = _montar(cl, mid)
    assert m.status_code == 200, m.text
    pdf = cl.get(f"/api/medicoes/{mid}/cartas/{m.json()['carta_id']}/montado").content
    assert feito and "memoria de calculo" not in " ".join(_paginas(pdf))
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(_previa(cl, mid).json()))
    assert r.status_code == 200, r.text
    assert _complemento(cl, mid) == {"disponivel": True, "documentos": ["memoria.pdf"]}


@pytest.mark.parametrize("carta_antiga", [False, True])
def test_documento_que_foi_dentro_da_carta_nao_sai_no_complemento(api, carta_antiga):
    """Nem o mesmo arquivo tirado e anexado de novo; o corrigido, sim."""
    cl, aplicar = api
    cid = aplicar(PECAS_NO_OFICIO, carta_medicao=_carta())
    _regra_ativa(cid)
    mid = _medicao(cl, cid)
    _memoria(cl, mid)
    assert _montar(cl, mid).status_code == 200
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(_previa(cl, mid).json()))
    assert r.status_code == 200, r.text
    if carta_antiga:
        _carta_de_antes()
        c = db.get_conn()
        c.execute("UPDATE medicao_cartas SET criado_em=datetime('now', '-1 hour')")
        c.execute("UPDATE medicao_planilha_pecas SET criado_em=datetime('now', '-2 hours')"); c.commit(); c.close()
    assert not _complemento(cl, mid)["disponivel"]
    (peca,) = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["pecas"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas/{peca['id']}/remover").status_code == 200
    _memoria(cl, mid)
    assert not _complemento(cl, mid)["disponivel"]
    _memoria(cl, mid, "memoria de calculo corrigida")
    assert _complemento(cl, mid)["documentos"] == ["memoria.pdf"]


def test_dois_complementos_simultaneos_com_o_documento_da_carta_mandam_um_email_so(api, monkeypatch):
    import threading

    from app import correio
    from tests.test_envio_reserva import CorreioFalso
    cl, aplicar = api
    mid = _enviada_sem_a_memoria(cl, aplicar)
    _memoria(cl, mid)
    corpo, respostas = _corpo_do_complemento(cl, mid), []

    def no_meio():
        t = threading.Thread(target=lambda: respostas.append(
            cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)))
        t.start(); t.join()
    falso = CorreioFalso(no_meio=no_meio)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409] and len(falso.enviados) == 1

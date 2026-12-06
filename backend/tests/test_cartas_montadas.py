"""Parte B da carta da medicao (issue #953): o PDF da planilha e os documentos "vai no oficio" anexados, o PDF montado
com as ancoras do DocuSign, o assinado, a carta pronta da obra sem texto e o que vai no e-mail da planilha/carta."""
import hashlib

import pypdfium2 as pdfium
import pytest

from app import cadastro_aplicar, db, planilha_envio
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import XLSX
from tests.test_api_nova_medicao import _auditoria
from tests.test_api_planilha_envio import PECAS, _cadastro
from tests.test_cartas_medicao import _carta
from tests.test_protocolo import CARTAS

DIRETORIA = "Diretora Exemplo"
ANCORA = "#ass-diretoria#"
PECAS_NO_OFICIO = [{**PECAS[0], "no_oficio": True}, *PECAS[1:]]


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
    return {"numero_oficio": numero, **{k: carta[k] for k in ("data", "destinatario", "ac", "referencia", "assunto",
                                                              "vocativo", "corpo")}, **extra}


def _montar(cl, mid, papel="medicao", numero="404", **extra):
    carta = next(c for c in _estado(cl, mid)["cartas"] if c["papel"] == papel)
    return cl.post(f"/api/medicoes/{mid}/cartas/{papel}/montar", json=_texto(carta, numero, **extra))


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
            "anexos_previa": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]], **extra}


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


def test_montada_sem_assinatura_vai_com_justificativa_e_o_numero_e_o_da_carta(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    pv = _previa(cl, mid).json()
    assert pv["oficio_da_carta"] and pv["numero_oficio"] == "CT-404-LT-2026"
    assert [p["codigo"] for p in pv["pendencias"]] == ["carta_sem_assinatura", "peca"]
    assert pv["anexos"][0]["nome"].startswith("CT-404-LT-2026 - ") and pv["anexos"][0]["origem"] == "oficio"
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and "justificativa" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, justificativa="a diretoria assina amanhã"))
    assert r.status_code == 200, r.text
    (env,) = _linhas("SELECT numero_oficio FROM medicao_planilha_envios WHERE medicao_id=? AND envio_id IS NOT NULL",
                     mid)
    assert env["numero_oficio"] == "CT-404-LT-2026"


def test_assinada_tira_a_pendencia_e_vai_no_lugar_da_montada(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    assinado = _pdf_com_texto("carta assinada pela diretoria")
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
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": _pdf("carta pronta assinada")})
    assert r.status_code == 200, r.text
    assert r.json()["pronta"]["assinada"] and r.json()["pronta"]["origem"] == "pronta"
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert pv["numero_oficio"] == "CT-337-LT-2026" and not pv["oficio_da_carta"]
    assert [p["codigo"] for p in pv["pendencias"]] == ["peca"]


def test_carta_pronta_so_na_obra_sem_texto(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": _pdf("x")})
    assert r.status_code == 422 and "monte a carta no sistema" in r.json()["detail"]


# --- legado e revisao (Q15) ---------------------------------------------------------------------------------

def test_versao_com_carta_assinada_segue_como_antes(api):
    """A medicao aberta com a carta assinada (antes da parte B, ou ja' enviada por fora) e a revisao, que ainda pede a
    carta (Q15): o e-mail leva a carta da versao e o numero digitado."""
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
    from tests.test_api_planilha_envio import _arquivos_planilha
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta("sem_carta")), reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf(f"planilha {DIRETORIA}", "planilha.pdf"), "reajuste_xlsx": _xlsx("versao 1")})
    assert _montar(cl, mid).status_code == 200
    pv = _previa(cl, mid)
    assert pv.status_code == 200, pv.text
    assert any(a["nome"].startswith("Planilha de reajuste - ") for a in pv.json()["anexos"])
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "SIGA"})
    assert r.status_code == 201, r.text
    r = cl.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha("revisao"),
                data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.000,00",
                      "motivo": "fiscal devolveu"})
    assert r.status_code == 201, r.text
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    assert pv["versao"] == 2
    assert not any(a["nome"].startswith("Planilha de reajuste - ") for a in pv["anexos"])
    assert "reajuste_desatualizado" in [p["codigo"] for p in pv["pendencias"]]
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "reajuste_xlsx"}, files={"arquivo": _xlsx("versao 2")})
    assert r.status_code == 200, r.text
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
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


# --- concorrencia (regra do envio) ---------------------------------------------------------------------------

def test_dois_envios_simultaneos_com_a_carta_montada_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409; e, com o e-mail saindo, a carta nao se monta nem recebe o assinado (409)."""
    import threading

    from app import correio
    from tests.test_envio_reserva import CorreioFalso
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("assinada")}).status_code == 200
    pv = _previa(cl, mid).json()
    corpo = _corpo(pv, justificativa="memória vai no próximo envio")
    respostas = []

    def no_meio():
        def outro():
            respostas.append(cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo))
            respostas.append(_montar(cl, mid))
            respostas.append(cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("outra")}))
        t = threading.Thread(target=outro)
        t.start(); t.join()

    falso = CorreioFalso(no_meio=no_meio)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409, 409, 409]
    assert len(falso.enviados) == 1

"""Carta da medicao escrita pelo sistema, com o texto do contrato (issue #953): regra do cadastro, quais cartas a
medicao tem, numeros, carta sugerida e PDF de conferencia."""
import datetime

import pytest

from app import assinatura, cadastro_aplicar, cartas_medicao, db, pdfs
from tests.test_api_planilha_envio import _cadastro, _planilha

TEXTOS = {"medicao": {"assunto": "Assunto: {numero} medição contratual",
                      "corpo": "Encaminhamos os serviços relativos à {numero_2} ({numero_extenso}) medição, período "
                               "{periodo}, do contrato {instrumento}.\n\nAtenciosamente,"},
          "reajuste": {"assunto": "Assunto: reajuste da {numero} medição",
                       "corpo": "Encaminhamos o reajustamento da {numero_2} medição ({competencia}).\n\nAtenciosamente,"},
          "medicao_reajuste": {"assunto": "Assunto: {numero} medição contratual e reajuste",
                               "corpo": "Encaminhamos a {numero} medição e o seu reajuste.\n\nCordialmente,"}}


def _carta(modo="carta_separada", **extra) -> dict:
    return {"reajuste": modo, "textos": TEXTOS, **extra}


def _normalizar(bruto):
    erros = []
    return cartas_medicao.normalizar(bruto, lambda campo, msg: erros.append(f"{campo}: {msg}")), erros


# --- cadastro ------------------------------------------------------------------------------------------

def test_cadastro_valido_volta_normalizado():
    c, erros = _normalizar(_carta(destinatario=["Secretaria de Exemplo", "Setor de Obras"], ac=["A/C: fiscal do contrato"],
                                  vocativo="Prezada Senhora,"))
    assert erros == [] and c["reajuste"] == "carta_separada"
    assert c["destinatario"] == ["Secretaria de Exemplo", "Setor de Obras"] and c["referencia"] is None
    assert set(c["textos"]) == {"medicao", "reajuste", "medicao_reajuste"}
    assert _normalizar(None) == (None, [])


@pytest.mark.parametrize("modo, falta", [("junto", "medicao_reajuste"), ("carta_separada", "reajuste"),
                                         ("email_separado", "reajuste")])
def test_cada_jeito_de_reajuste_exige_o_seu_texto(modo, falta):
    textos = {k: v for k, v in TEXTOS.items() if k != falta}
    c, erros = _normalizar({"reajuste": modo, "textos": textos})
    assert c is None and erros == [f"carta_medicao.textos.{falta}: o reajuste `{modo}` precisa deste texto"]


def test_sem_carta_de_reajuste_so_precisa_do_texto_de_medicao():
    c, erros = _normalizar({"reajuste": "sem_carta", "textos": {"medicao": TEXTOS["medicao"]}})
    assert erros == [] and list(c["textos"]) == ["medicao"]
    c, erros = _normalizar({"reajuste": "sem_carta", "textos": {"reajuste": TEXTOS["reajuste"]}})
    assert c is None and "carta_medicao.textos.medicao" in erros[0]


def test_cadastro_recusa_o_que_nao_conhece():
    for bruto, trecho in (
            ("texto", "use um mapa"),
            ({"reajuste": "as_vezes", "textos": TEXTOS}, "diga como o reajuste vai"),
            (_carta(fecho="Atenciosamente"), "chave desconhecida: fecho"),
            ({"reajuste": "junto", "textos": {**TEXTOS, "aditivo": TEXTOS["medicao"]}}, "texto desconhecido: aditivo"),
            ({"reajuste": "sem_carta", "textos": {"medicao": {"assunto": "x"}}}, "use assunto e corpo"),
            ({"reajuste": "sem_carta", "textos": {"medicao": {"assunto": "x", "corpo": "da {medicao_n}"}}},
             "campo desconhecido: {medicao_n}"),
            ({"reajuste": "sem_carta", "textos": {"medicao": {"assunto": "x", "corpo": "chave { aberta"}}},
             "chave mal formada"),
            ({"reajuste": "sem_carta", "textos": {"medicao": {"assunto": "x", "corpo": "da {numero:>9}"}}},
             "chave mal formada"),
            ({"reajuste": "sem_carta", "textos": {"medicao": {"assunto": "x", "corpo": "da {periodo!r}"}}},
             "chave mal formada"),
            ({"reajuste": ["junto"], "textos": TEXTOS}, "diga como o reajuste vai"),
            ({"reajuste": "junto", 3: "x", "textos": {**TEXTOS, 4: TEXTOS["medicao"]}}, "chave desconhecida: 3"),
            (_carta(destinatario="Secretaria"), "use uma lista"),
            (_carta(ac=[]), "use uma lista")):
        c, erros = _normalizar(bruto)
        assert c is None and any(trecho in e for e in erros), (bruto, erros)


def test_cadastro_exemplo_tem_carta_valida():
    from pathlib import Path

    from app import cadastro_arquivos
    raiz = Path(__file__).resolve().parents[2] / "cadastro-exemplo"
    cad = cadastro_arquivos.preparar(raiz)
    com_carta = {c["nome_curto"]: c["carta_medicao"]["reajuste"] for c in cad["contratos"] if c.get("carta_medicao")}
    assert com_carta == {"Obra Própria": "carta_separada", "Obra Consórcio": "junto"}


# --- quais cartas ------------------------------------------------------------------------------------

def test_papeis_pelo_cadastro_e_pelo_reajuste():
    assert cartas_medicao.papeis(None, True) == ()
    for modo, com in (("junto", ("medicao_reajuste",)), ("carta_separada", ("medicao", "reajuste")),
                      ("email_separado", ("medicao", "reajuste")), ("sem_carta", ("medicao",))):
        assert cartas_medicao.papeis({"reajuste": modo}, True) == com
        assert cartas_medicao.papeis({"reajuste": modo}, False) == ("medicao",)


def test_numero_seguinte():
    assert cartas_medicao.seguinte("CT-404-LT-2026") == "CT-405-LT-2026"
    assert cartas_medicao.seguinte("CT-999-LT-2026") == "CT-1000-LT-2026"
    assert cartas_medicao.seguinte("CARTA-048-2026") == "CARTA-049-2026"


# --- pela API ------------------------------------------------------------------------------------------

@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))

    def aplicar(**contrato):
        c = db.get_conn()
        cadastro_aplicar.aplicar(c, 1, _cadastro(**contrato))
        cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
        c.commit(); c.close()
        return cid
    return client_admin, aplicar


def _medicao(cl, cid, **extra) -> int:
    return _planilha(cl, cid, numero=4, **extra)        # o auxiliar ja' confere o 201 e devolve o id


def test_contrato_sem_texto_cadastrado_avisa_e_nao_tem_carta(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar())
    r = cl.get(f"/api/medicoes/{mid}/cartas").json()
    assert r == {"medicao_id": mid, "cadastrado": False, "aviso": "Texto da carta não cadastrado para esta obra",
                 "reajuste": None, "com_reajuste": False, "cartas": [], "arquivos": [], "pronta": None,
                 "carta_da_versao": True, "com_envio": True}
    assert cl.get(f"/api/medicoes/{mid}/cartas?numero=404").json()["cartas"] == []


def test_medicao_sem_reajuste_tem_so_a_carta_de_medicao(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.get(f"/api/medicoes/{mid}/cartas?numero=404").json()
    assert r["cadastrado"] and r["reajuste"] == "carta_separada" and not r["com_reajuste"]
    (c,) = r["cartas"]
    assert c["papel"] == "medicao" and c["rotulo"] == "Carta da medição"
    assert c["numero_oficio"] == "CT-404-LT-2026" and c["na_carta"] == "CT/404/LT/2026" and c["usos"] == []
    assert c["assunto"] == "Assunto: 4ª medição contratual"
    assert c["corpo"].startswith("Encaminhamos os serviços relativos à 04ª (quarta) medição, período 01/07/2026 a "
                                 "31/07/2026, do contrato IC 082/2025.")
    assert c["referencia"].startswith("Ref.: Contrato n.º IC 082/2025") 
    # sem destinatario e "A/C" no cadastro do contrato: o do orgao e o fiscal vigente, como na carta de pleito
    assert c["destinatario"] == ["SINFRA - SUEF II"] and c["ac"] == ["A/C: Beatriz Exemplo", "Engenheira Fiscal"]
    assert c["vocativo"] == "Prezada Senhora,"
    datetime.date.fromisoformat(c["data"])          # o dia local do servidor (a pessoa pode trocar)


@pytest.mark.parametrize("modo, esperado", [
    ("carta_separada", [("medicao", "CT-404-LT-2026"), ("reajuste", "CT-405-LT-2026")]),
    ("email_separado", [("medicao", "CT-404-LT-2026"), ("reajuste", "CT-405-LT-2026")]),
    ("junto", [("medicao_reajuste", "CT-404-LT-2026")]),
    ("sem_carta", [("medicao", "CT-404-LT-2026")])])
def test_medicao_com_reajuste_segue_o_jeito_do_contrato(api, modo, esperado):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta(modo)),
                   reajuste_valor="1.000,01")
    r = cl.get(f"/api/medicoes/{mid}/cartas?numero=404").json()
    assert r["com_reajuste"] and [(c["papel"], c["numero_oficio"]) for c in r["cartas"]] == esperado
    if modo == "carta_separada":
        medicao, reajuste = r["cartas"]
        assert reajuste["assunto"] == "Assunto: reajuste da 4ª medição"
        assert "reajustamento da 04ª medição (07/2026)" in reajuste["corpo"]
        # a carta de reajuste nasce com o destinatario e o "A/C" da de medicao
        assert (reajuste["destinatario"], reajuste["ac"]) == (medicao["destinatario"], medicao["ac"])


def test_destinatario_ac_e_vocativo_do_cadastro_do_contrato(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta(
        destinatario=["Secretaria de Exemplo", "Setor de Obras"], ac=["A/C: fiscal do contrato", "Engenheira Fiscal"],
        vocativo="Prezada Senhora,", referencia="Ref.: {instrumento}, obra {obra}")))
    (c,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    assert c["destinatario"] == ["Secretaria de Exemplo", "Setor de Obras"]
    assert c["ac"] == ["A/C: fiscal do contrato", "Engenheira Fiscal"] and c["vocativo"] == "Prezada Senhora,"
    assert c["referencia"] == "Ref.: IC 082/2025, obra Obra SINFRA" and c["numero_oficio"] is None


def test_numero_ja_usado_avisa_sem_travar(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    mid = _medicao(cl, cid)
    c = db.get_conn()
    c.execute("INSERT INTO pleitos (contrato_id, tipo, numero_oficio) VALUES (?, 'prazo', 'CT-404-LT-2026')", (cid,))
    c.commit(); c.close()
    (carta,) = cl.get(f"/api/medicoes/{mid}/cartas?numero=404").json()["cartas"]
    assert len(carta["usos"]) == 1 and carta["usos"][0].startswith("pleito de prazo")
    assert cl.get(f"/api/medicoes/{mid}/cartas?numero=sem").status_code == 422


def _corpo_da_previa(carta: dict, **extra) -> dict:
    return {"numero_oficio": "404", **{k: carta[k] for k in ("data", "destinatario", "ac", "referencia", "assunto",
                                                             "vocativo", "corpo")}, **extra}


def test_previa_devolve_o_pdf_com_o_texto_editado(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    (carta,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_corpo_da_previa(
        carta, data="2026-08-03", corpo="Texto conferido e alterado pela engenharia.\n\nAtenciosamente,"))
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert pdfs.paginas(r.content) == 1
    texto = " ".join(" ".join(assinatura.textos(r.content)).split())
    assert "CT/404/LT/2026" in texto and "3 de agosto de 2026" in texto
    assert "Texto conferido e alterado pela engenharia." in texto and "serviços relativos" not in texto


def test_assinatura_do_contrato_vence_a_da_familia(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta(assinatura=["CONSÓRCIO DE EXEMPLO", "Representante de Exemplo"])))
    (carta,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_corpo_da_previa(carta))
    texto = " ".join(" ".join(assinatura.textos(r.content)).split())
    assert "CONSÓRCIO DE EXEMPLO Representante de Exemplo" in texto


def test_previa_recusa_a_carta_que_a_medicao_nao_tem(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    (carta,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/reajuste/previa", json=_corpo_da_previa(carta))
    assert r.status_code == 422 and "não tem esta carta" in r.json()["detail"]
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa",
                   json=_corpo_da_previa(carta, numero_oficio="sem numero")).status_code == 422
    assert cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa",
                   json=_corpo_da_previa(carta, destinatario=["  "])).status_code == 422


def test_previa_sem_texto_cadastrado_recusa(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar())
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json={
        "numero_oficio": "404", "destinatario": ["Órgão"], "referencia": "Ref.", "assunto": "Assunto",
        "vocativo": "Prezados,", "corpo": "Texto"})
    assert r.status_code == 422 and r.json()["detail"] == "Texto da carta não cadastrado para esta obra"


def test_vocativo_do_cadastro_leva_os_campos(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta(vocativo="Prezados, ({numero} medição) {{fixo}}")))
    (c,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    assert c["vocativo"] == "Prezados, (4ª medição) {fixo}"


def _medicao_direta(cid, tipo, numero=4) -> int:
    from app import medicoes
    c = db.get_conn()
    mid = medicoes.criar(c, 1, {"contrato_id": cid, "numero": numero, "tipo": tipo, "competencia": "2026-07",
                                "valor_centavos": 101})
    c.commit(); c.close()
    return mid


def test_medicao_de_reajuste_nao_tem_carta_propria(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    _medicao(cl, cid, reajuste_valor="1.000,01")
    c = db.get_conn()
    rid = c.execute("SELECT id FROM medicoes WHERE contrato_id=? AND tipo='reajuste'", (cid,)).fetchone()["id"]
    c.close()
    r = cl.get(f"/api/medicoes/{rid}/cartas").json()
    assert r["cartas"] == [] and r["aviso"] is None
    corpo = {"numero_oficio": "404", "destinatario": ["Órgão"], "referencia": "Ref.", "assunto": "Assunto",
             "vocativo": "Prezados,", "corpo": "Texto"}
    assert cl.post(f"/api/medicoes/{rid}/cartas/medicao/previa", json=corpo).status_code == 422


def test_projeto_com_execucao_de_mesmo_numero_nao_leva_o_reajuste(api):
    """Issue #951: com a execucao de mesmo nº e competencia, o reajuste e' o par dela; o projeto fica so' com a carta
    de medicao, sem a segunda numeracao."""
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    execucao = _medicao(cl, cid, reajuste_valor="1.000,01")
    projeto = _medicao_direta(cid, "projeto")
    assert [c["papel"] for c in cl.get(f"/api/medicoes/{execucao}/cartas").json()["cartas"]] == ["medicao", "reajuste"]
    r = cl.get(f"/api/medicoes/{projeto}/cartas").json()
    assert not r["com_reajuste"] and [c["papel"] for c in r["cartas"]] == ["medicao"]


def test_objeto_longo_no_contrato_nao_recusa_a_referencia_que_o_sistema_sugere(api):
    """A Referencia vem pronta com o objeto do contrato inteiro: acima de 300 letras, a carta recusava o proprio texto."""
    cl, aplicar = api
    objeto = " ".join(["Execução das obras de exemplo do trecho"] * 15)            # perto de 600 letras
    mid = _medicao(cl, aplicar(carta_medicao=_carta(), objeto_carta=objeto))
    (carta,) = cl.get(f"/api/medicoes/{mid}/cartas").json()["cartas"]
    assert len(carta["referencia"]) > 600 and objeto in carta["referencia"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_corpo_da_previa(carta))
    assert r.status_code == 200, r.text
    texto = " ".join(" ".join(assinatura.textos(r.content)).split())
    assert objeto in texto
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/previa", json=_corpo_da_previa(carta, referencia="x" * 1001))
    assert r.status_code == 422

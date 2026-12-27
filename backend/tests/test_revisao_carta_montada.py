"""Issue #954, parte D: a revisao da planilha (Rev01, Rev02) na obra com o texto da carta cadastrado nao pede a carta
assinada pronta. A carta da revisao e' montada no passo, como a da abertura (#953), e sai pelo envio da revisao: na
mesma conversa de e-mail e com "RE:" no assunto. A carta de uma versao ja' enviada nao vai de novo."""
import json
import threading

import pytest

from app import correio, db
from tests.test_api_medicoes import XLSX
from tests.test_api_planilha_envio import _linha
from tests.test_cartas_montadas import (PECAS_NO_OFICIO, _corpo, _estado, _medicao, _montar, _paginas, _pdf, _previa,
                                        _revisar, _texto, api)  # noqa: F401 (fixture)
from tests.test_cartas_medicao import _carta
from tests.test_envio_reserva import CorreioFalso
from tests.test_versoes_planilha import _ler, _planilha_lida, _resposta_com_planilha

JUSTIFICATIVA = "a diretoria assina na volta"


def _enviar(cl, mid) -> dict:
    pv = _previa(cl, mid)
    assert pv.status_code == 200, pv.text
    pv = pv.json()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, justificativa=JUSTIFICATIVA))
    assert r.status_code == 200, r.text
    return {**pv, "envio_id": r.json()["envio_id"]}


def _enviada_pelo_sistema(cl, aplicar, numero=4) -> tuple[int, dict]:
    mid = _medicao(cl, aplicar(carta_medicao=_carta()), numero=numero)
    assert _montar(cl, mid).status_code == 200
    return mid, _enviar(cl, mid)


def _versoes(cl, mid) -> list[tuple[int, str]]:
    return [(v["versao"], v["fato"]) for v in cl.get(f"/api/medicoes/{mid}").json()["planilhas"]]


def test_revisao_da_obra_com_texto_sai_com_a_carta_montada_na_mesma_conversa(api, tmp_path):
    cl, aplicar = api
    mid, primeiro = _enviada_pelo_sistema(cl, aplicar)
    r = _revisar(cl, mid)
    assert r.status_code == 201, r.text
    assert r.json()["versao"] == 2
    v2 = _linha("SELECT arquivo, sha256 FROM medicao_planilhas WHERE medicao_id=? AND versao=2", mid)
    assert v2 == {"arquivo": None, "sha256": None}          # sem a carta assinada pronta
    # a carta enviada na versao 1 nao e' a da revisao: sem numero nem situacao, e o e-mail nao sai sem montar
    e = _estado(cl, mid)
    assert not e["carta_da_versao"]
    (carta,) = e["cartas"]
    assert carta["montada"] is None and carta["numero_oficio"] is None
    r = _previa(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == "Monte a carta da medição"
    # montada com o numero novo, a revisao sai com a carta dela, na conversa do primeiro envio
    m = _montar(cl, mid, numero="405")
    assert m.status_code == 200, m.text
    pv = _enviar(cl, mid)
    assert pv["versao"] == 2 and pv["oficio_da_carta"] and pv["numero_oficio"] == "CT-405-LT-2026"
    assert pv["anexos"][0]["nome"].startswith("CT-405-LT-2026 - ") and pv["anexos"][0]["origem"] == "oficio"
    assert any(" - Rev01" in a["nome"] for a in pv["anexos"])
    assert pv["assunto"] == "RE: " + primeiro["assunto"]
    enviados = [json.loads(a.read_text(encoding="utf-8")) for a in sorted((tmp_path / "sim" / "enviados").glob("*.json"))]
    assert [x["resposta"] for x in enviados] == [False, True]
    assert enviados[1]["conversa"] == enviados[0]["conversa"]
    env = _linha("SELECT numero_oficio FROM medicao_planilha_envios WHERE envio_id=?", pv["envio_id"])
    assert env["numero_oficio"] == "CT-405-LT-2026"
    assert _versoes(cl, mid) == [(1, "enviada"), (2, "enviada")]
    # depois do envio, a carta da revisao e' a vigente e nao muda mais
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["montada"]["id"] == m.json()["carta_id"] and carta["numero_oficio"] == "CT-405-LT-2026"


def test_carta_da_revisao_parte_do_texto_conferido_da_carta_anterior(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid, corpo="Texto conferido pela engenharia.").status_code == 200
    _enviar(cl, mid)
    assert _revisar(cl, mid).status_code == 201
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["corpo"] == "Texto conferido pela engenharia." and carta["montada"] is None


def test_numero_da_carta_ja_enviada_avisa_na_revisao(api):
    cl, aplicar = api
    mid, _ = _enviada_pelo_sistema(cl, aplicar)
    assert _revisar(cl, mid).status_code == 201
    r = cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": "404"})
    assert r.status_code == 200, r.text
    assert r.json()["usos"] == ["carta desta medição já enviada"]
    r = _montar(cl, mid, numero="404")
    assert r.status_code == 200 and r.json()["usos"] == ["carta desta medição já enviada"]
    # o numero novo nao avisa
    assert cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": "406"}).json()["usos"] == []


def test_numero_remontado_antes_do_envio_nao_avisa_como_enviado(api):
    """A carta remontada com outro numero antes do envio: so' o numero que saiu avisa na revisao."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid, numero="404").status_code == 200
    assert _montar(cl, mid, numero="410").status_code == 200
    assert _enviar(cl, mid)["numero_oficio"] == "CT-410-LT-2026"
    assert _revisar(cl, mid).status_code == 201
    numero = lambda n: cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": n}).json()["usos"]  # noqa: E731
    assert numero("404") == [] and numero("410") == ["carta desta medição já enviada"]


def _duas_cartas(cl, cid, numero=4) -> int:
    return _medicao(cl, cid, numero=numero, reajuste_valor="1.000,01", arquivos={
        "planilha_pdf": _pdf("planilha", "planilha.pdf"), "reajuste_pdf": _pdf("reajuste", "reajuste.pdf")})


def _usos_de(cl, mid, numero, papel=None):
    return cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": numero, **({"papel": papel} if papel else {})}).json()["usos"]


def test_as_duas_cartas_da_medicao_com_o_mesmo_numero_avisam(api):
    """O numero da carta da medicao passa ao que a do reajuste ja' tinha: avisa ao digitar, ao montar e antes do envio."""
    cl, aplicar = api
    mid = _duas_cartas(cl, aplicar(carta_medicao=_carta("carta_separada")))
    assert _montar(cl, mid, numero="420").json()["usos"] == []
    assert _montar(cl, mid, "reajuste", "421").json()["usos"] == []
    mesmo = [p for p in _previa(cl, mid).json()["pendencias"] if p["codigo"] == "oficio_repetido"]
    assert mesmo == []
    assert _usos_de(cl, mid, "421", "medicao") == ["carta do reajuste desta medição"]
    assert _usos_de(cl, mid, "420", "medicao") == [] and _usos_de(cl, mid, "421", "reajuste") == []     # o dela mesma
    r = _montar(cl, mid, numero="421")
    assert r.status_code == 200 and r.json()["usos"] == ["carta do reajuste desta medição"]              # avisa, nao trava
    pv = _previa(cl, mid).json()
    assert [p["mensagem"] for p in pv["pendencias"] if p["codigo"] == "oficio_repetido"] == [
        "As duas cartas estão com o mesmo número, CT/421/LT/2026: monte uma delas com outro"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200


def test_numero_da_carta_do_reajuste_enviada_segue_avisando_depois_das_revisoes(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta("carta_separada"))
    mid = _duas_cartas(cl, cid)
    for k, (medicao, reajuste) in enumerate((("404", "405"), ("410", "411"), ("420", "421"))):
        if k:
            assert _revisar(cl, mid, texto=f"rev{k}").status_code == 201
        assert _montar(cl, mid, numero=medicao).status_code == 200
        if k == 1:
            assert _montar(cl, mid, "reajuste", "499").status_code == 200       # remontada antes de sair: nao foi
        assert _montar(cl, mid, "reajuste", reajuste).status_code == 200
        if k < 2:
            _enviar(cl, mid)
    outra = _duas_cartas(cl, cid, numero=5)
    for n in ("404", "405", "410", "411", "420", "421"):
        (uso,) = _usos_de(cl, outra, n)
        assert "4ª" in uso, (n, uso)
    assert _usos_de(cl, outra, "499") == []
    # na propria medicao, o numero que ja' foi ao orgao tambem nao se repete
    for n in ("404", "405", "410", "411"):
        assert _usos_de(cl, mid, n, "reajuste") == ["carta desta medição já enviada"], n
    assert _usos_de(cl, mid, "499", "reajuste") == []


def test_revisao_igual_a_versao_enviada_vale_para_trocar_a_carta(api):
    """Sem o oficio, a revisao com a mesma planilha, periodo e valor da versao enviada troca so' a carta; o clique
    duplo nela continua recusado."""
    cl, aplicar = api
    mid, _ = _enviada_pelo_sistema(cl, aplicar)
    planilha = ("planilha.xlsx", b"PK\x03\x04" + b"4" + b"\x00" * 64, XLSX)       # a mesma da abertura
    dados = {"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.345,67", "motivo": "destinatário errado"}
    r = cl.post(f"/api/medicoes/{mid}/planilhas", files={"planilha": planilha}, data=dados)
    assert r.status_code == 201 and r.json()["versao"] == 2, r.text
    r = cl.post(f"/api/medicoes/{mid}/planilhas", files={"planilha": planilha}, data=dados)
    assert r.status_code == 422 and "igual à versão 2" in r.json()["detail"]


def test_versao_enviada_com_a_carta_da_anterior_fica_com_ela(api):
    """Q7: a versao 2 que saiu com a carta montada na versao 1 (desatualizada, com justificativa) fica com essa carta
    na tela, no medidor e no pacote; a revisao seguinte monta a sua."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    m = _montar(cl, mid).json()
    assert _revisar(cl, mid).status_code == 201
    assert _enviar(cl, mid)["versao"] == 2
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["montada"]["id"] == m["carta_id"] and carta["numero_oficio"] == "CT-404-LT-2026"
    assert cl.get(f"/api/medicoes/{mid}").json()["pacote_planilha"]["carta"]
    assert _revisar(cl, mid, valor="11.000,00", texto="rev02").status_code == 201
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["montada"] is None


def test_pacote_do_portal_da_versao_enviada_com_a_carta_da_anterior(client_admin, tmp_path, monkeypatch):
    from app import cadastro_aplicar
    from tests import test_cartas_montadas as T
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = T._cadastro(T.PECAS, carta_medicao=_carta())
    cad["geral"]["cartas"] = {**T.CARTAS, "diretoria": T.DIRETORIA}
    cad["orgaos"][0]["regras"]["canal"] = "portal"
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
    c.commit(); c.close()
    cl = client_admin
    mid = _medicao(cl, cid)
    assert _montar(cl, mid).status_code == 200
    assert _revisar(cl, mid).status_code == 201
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "Portal"})
    assert r.status_code == 201, r.text
    r = cl.get(f"/api/medicoes/{mid}/envio-planilha/pacote")
    assert r.status_code == 200, r.text


def _descartar(cl, mid, versao) -> None:
    r = cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": versao, "motivo": "a planilha era de outra obra"})
    assert r.status_code == 201, r.text


@pytest.mark.parametrize("por_fora", [False, True])
def test_carta_da_revisao_descartada_nao_conta_como_enviada(api, por_fora):
    """Descartada a revisao, a tela volta a mostrar a carta que o orgao tem; o numero da descartada fica livre, aqui e nas
    outras obras, e o da que saiu continua avisando."""
    from app import oficios
    cl, aplicar = api
    if por_fora:
        mid = _medicao(cl, aplicar(carta_medicao=_carta()))
        assert _montar(cl, mid, numero="404").status_code == 200
        assert cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "Outlook"}).status_code == 201
    else:
        mid, _ = _enviada_pelo_sistema(cl, aplicar)
    assert _revisar(cl, mid).status_code == 201
    assert _montar(cl, mid, numero="405").status_code == 200
    _descartar(cl, mid, 2)
    (carta,) = _estado(cl, mid)["cartas"]
    assert (carta["numero_oficio"], carta["montada"]["desatualizada"]) == ("CT-404-LT-2026", False)
    assert _revisar(cl, mid, valor="13.000,00", texto="a certa").status_code == 201
    usos = [cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": n}).json()["usos"] for n in ("404", "405")]
    assert usos == [["carta desta medição já enviada"], []]
    c = db.get_conn()
    try:
        assert oficios.usos(c, "CT-405-LT-2026") == []
    finally:
        c.close()


def test_pacote_do_portal_depois_de_descartar_a_revisao_e_o_que_foi_ao_orgao(client_admin, tmp_path, monkeypatch):
    import io
    import zipfile

    from app import cadastro_aplicar
    from tests import test_cartas_montadas as T
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = T._cadastro(T.PECAS)          # sem o texto da carta: vai a carta pronta, anexada no passo
    cad["orgaos"][0]["regras"]["canal"] = "portal"
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
    c.commit(); c.close()
    cl = client_admin
    mid = _medicao(cl, cid, arquivos={})
    pacote = lambda: {n: z.read(n) for z in [zipfile.ZipFile(io.BytesIO(cl.get(f"/api/medicoes/{mid}/envio-planilha/pacote").content))]
                      for n in z.namelist()}
    r = cl.post(f"/api/medicoes/{mid}/cartas/pronta", files={"arquivo": _pdf("a que foi")})
    assert r.status_code == 200, r.text
    assert cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "Portal"}).status_code == 201
    foi = pacote()
    assert _revisar(cl, mid, oficio=_pdf("a do engano")).status_code == 201
    _descartar(cl, mid, 2)
    assert pacote() == foi
    assert not _estado(cl, mid)["pronta"]["desatualizada"]


def test_pacote_do_portal_volta_com_a_planilha_de_reajuste_que_a_revisao_descartada_trocou(client_admin, tmp_path, monkeypatch):
    """A revisao do engano trocou o PDF da planilha e a planilha de reajuste. Descartada, valem os que foram ao orgao."""
    import io
    import zipfile

    from app import cadastro_aplicar
    from tests import test_cartas_montadas as T
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = T._cadastro(T.PECAS, carta_medicao=_carta())
    cad["geral"]["cartas"] = {**T.CARTAS, "diretoria": T.DIRETORIA}
    cad["orgaos"][0]["regras"]["canal"] = "portal"
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
    c.commit()
    cl = client_admin
    mid = _medicao(cl, cid)
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, estado, competencia) SELECT contrato_id, numero, 'reajuste', 'prevista', competencia "
              "FROM medicoes WHERE id=?", (mid,))
    c.commit(); c.close()

    def anexar(tipo, arquivo):
        r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": tipo}, files={"arquivo": arquivo})
        assert r.status_code in (200, 201), r.text
    pacote = lambda: {n: z.read(n) for z in [zipfile.ZipFile(io.BytesIO(cl.get(f"/api/medicoes/{mid}/envio-planilha/pacote").content))]
                      for n in z.namelist()}
    anexar("planilha_pdf", _pdf(f"planilha UM {T.DIRETORIA}", "planilha.pdf"))
    anexar("reajuste_xlsx", T._xlsx("versao 1"))
    anexar("reajuste_pdf", _pdf("reajuste", "reajuste.pdf"))
    assert _montar(cl, mid).status_code == 200
    assert _montar(cl, mid, papel="reajuste", numero="405").status_code == 200
    assert cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "Portal"}).status_code == 201
    foi = pacote()
    assert len(foi) == 4
    assert _revisar(cl, mid).status_code == 201
    anexar("planilha_pdf", _pdf(f"planilha DOIS {T.DIRETORIA}", "planilha2.pdf"))
    anexar("reajuste_xlsx", T._xlsx("versao 2"))
    _descartar(cl, mid, 2)
    assert pacote() == foi
    estado = _estado(cl, mid)
    assert [k["montada"]["desatualizada"] for k in estado["cartas"]] == [False, False]
    assert {a["tipo"]: a["atual"]["nome"] for a in estado["arquivos"]}["planilha_pdf"] == "planilha.pdf"


def test_assinada_da_carta_ja_enviada_nao_entra_na_revisao(api):
    cl, aplicar = api
    mid, _ = _enviada_pelo_sistema(cl, aplicar)
    assert _revisar(cl, mid).status_code == 201
    r = cl.post(f"/api/medicoes/{mid}/cartas/medicao/assinada", files={"arquivo": _pdf("assinada velha")})
    assert r.status_code == 422 and "Monte a carta" in r.json()["detail"]
    antiga = _linha("SELECT id FROM medicao_cartas WHERE medicao_id=?", mid)["id"]
    r = cl.post(f"/api/medicoes/{mid}/cartas/{antiga}/conferir", json={})
    assert r.status_code == 409 and "não é mais a vigente" in r.json()["detail"]


def test_revisao_da_obra_com_texto_recusa_a_carta_assinada_pronta(api):
    cl, aplicar = api
    mid, _ = _enviada_pelo_sistema(cl, aplicar)
    r = _revisar(cl, mid, oficio=_pdf("oficio assinado"))
    assert r.status_code == 422 and "montada no sistema" in r.json()["detail"]
    assert _versoes(cl, mid) == [(1, "enviada")]


def test_obra_sem_texto_a_revisao_segue_pedindo_a_carta_assinada(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(), arquivos={"oficio": _pdf("oficio assinado")})
    r = _revisar(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == "Anexe a carta de ofício assinada"
    r = _revisar(cl, mid, oficio=_pdf("oficio da revisao"))
    assert r.status_code == 201, r.text
    assert _estado(cl, mid)["carta_da_versao"]


def test_revisao_antes_do_primeiro_envio_segue_com_a_carta_montada_desatualizada(api):
    """A carta da versao 1 que nao saiu segue sendo a carta (Q7 da #953): desatualizada, pede justificativa."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    assert _montar(cl, mid).status_code == 200
    assert _revisar(cl, mid).status_code == 201
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["montada"]["desatualizada"] and carta["numero_oficio"] == "CT-404-LT-2026"
    pv = _previa(cl, mid).json()
    assert pv["versao"] == 2 and pv["numero_oficio"] == "CT-404-LT-2026"
    assert "carta_desatualizada" in [p["codigo"] for p in pv["pendencias"]]


def test_revisao_depois_da_versao_recebida_monta_a_carta_e_segue_a_sequencia(api, tmp_path):
    """A versao recebida na resposta do orgao (parte C) nao tem oficio: a revisao registrada depois dela e' a 3 e sai
    com a carta montada."""
    cl, aplicar = api
    mid, primeiro = _enviada_pelo_sistema(cl, aplicar, numero=1)
    conversa = _linha("SELECT conversa_id FROM envios WHERE id=?", primeiro["envio_id"])["conversa_id"]
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    [nova] = _ler(cl)
    assert [p["versao"] for p in nova["planilhas"]] == [2]
    assert _versoes(cl, mid) == [(1, "enviada"), (2, "recebida")]
    # a recebida ja' esta' com o orgao: a carta nao se monta nela
    assert _montar(cl, mid, numero="405").status_code == 422
    r = _revisar(cl, mid, valor="12.000,00")
    assert r.status_code == 201 and r.json()["versao"] == 3
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["montada"] is None
    assert _montar(cl, mid, numero="405").status_code == 200
    pv = _enviar(cl, mid)
    assert pv["versao"] == 3 and pv["numero_oficio"] == "CT-405-LT-2026"
    assert any(" - Rev02" in a["nome"] for a in pv["anexos"])
    assert pv["assunto"].startswith("RE: ")
    assert _versoes(cl, mid) == [(1, "enviada"), (2, "recebida"), (3, "enviada")]


# --- o PDF da planilha de outra versao ---------------------------------------------------------------------------

def _com_pdf(cl, aplicar, texto="TOTAL 12.345,67", **contrato) -> int:
    return _medicao(cl, aplicar(carta_medicao=_carta(), **contrato), arquivos={"planilha_pdf": _pdf(texto, "planilha.pdf")})


def _na_carta(cl, mid, carta_id) -> str:
    return " ".join(_paginas(cl.get(f"/api/medicoes/{mid}/cartas/{carta_id}/montado").content))


@pytest.mark.parametrize("enviada", [False, True])
def test_carta_da_revisao_nao_leva_o_pdf_da_planilha_anterior(api, enviada):
    """O PDF impresso da versao 1 traz o total antigo: fica fora da carta da revisao e a janela diz que falta. Trocado
    pelo da versao nova, entra. Depois do envio, a carta que saiu nao vira "desatualizada"."""
    cl, aplicar = api
    mid = _com_pdf(cl, aplicar)
    assert _montar(cl, mid).status_code == 200
    if enviada:
        _enviar(cl, mid)
    assert _revisar(cl, mid, valor="10.000,00").status_code == 201
    m = _montar(cl, mid, numero="405").json()
    falta = {"rotulo": "PDF da planilha desta versão", "exigido": True}
    assert m["cartas"][0]["faltam"] == [falta] and m["arquivos"][0]["atual"]["desatualizado"]
    assert "TOTAL 12.345,67" not in _na_carta(cl, mid, m["carta_id"])
    assert {"codigo": "carta_falta", "mensagem": "Carta da medição sem PDF da planilha desta versão"} in \
        _previa(cl, mid).json()["pendencias"]
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"},
                files={"arquivo": _pdf("TOTAL 10.000,00", "nova.pdf")})
    assert r.status_code == 200 and r.json()["cartas"][0]["faltam"] == []
    m = _montar(cl, mid, numero="405").json()
    assert "TOTAL 10.000,00" in _na_carta(cl, mid, m["carta_id"])
    assert "carta_falta" not in [p["codigo"] for p in _enviar(cl, mid)["pendencias"]]


def test_carta_enviada_sem_o_pdf_desta_versao_nao_vira_desatualizada(api):
    cl, aplicar = api
    mid = _com_pdf(cl, aplicar)
    assert _revisar(cl, mid, valor="10.000,00").status_code == 201
    assert _montar(cl, mid).status_code == 200
    _enviar(cl, mid)
    assert not _estado(cl, mid)["cartas"][0]["montada"]["desatualizada"]


def test_carta_enviada_antes_da_regra_com_o_pdf_anterior_fica_como_saiu(api, monkeypatch):
    """A carta da revisao que ja' saiu com o PDF da versao anterior: a tela nao a da' como desatualizada nem sem o PDF."""
    from app import cartas_medicao
    cl, aplicar = api
    mid = _com_pdf(cl, aplicar)
    assert _revisar(cl, mid, valor="10.000,00").status_code == 201
    with monkeypatch.context() as antes:
        antes.setattr(cartas_medicao, "_de_outra_planilha", lambda *a: False)
        assert _montar(cl, mid).status_code == 200
        _enviar(cl, mid)
    (carta,) = _estado(cl, mid)["cartas"]
    assert not carta["montada"]["desatualizada"] and carta["faltam"] == []


def test_revisao_que_so_troca_a_carta_leva_o_mesmo_pdf_da_planilha(api):
    """A mesma planilha registrada de novo: o PDF impresso dela continua valendo."""
    cl, aplicar = api
    mid = _com_pdf(cl, aplicar)
    assert _montar(cl, mid).status_code == 200
    _enviar(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/planilhas",
                files={"planilha": ("planilha.xlsx", b"PK\x03\x04" + b"4" + b"\x00" * 64, XLSX)},
                data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.345,67",
                      "motivo": "destinatário errado"})
    assert r.status_code == 201, r.text
    m = _montar(cl, mid, numero="405").json()
    assert m["cartas"][0]["faltam"] == [] and not m["arquivos"][0]["atual"]["desatualizado"]
    assert "TOTAL 12.345,67" in _na_carta(cl, mid, m["carta_id"])


def test_documento_da_carta_anexado_antes_da_revisao_pede_conferencia(api):
    """A memoria de calculo da versao anterior continua na carta (pode ainda valer), e a janela pede para conferir."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(PECAS_NO_OFICIO, carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": _pdf("memoria de calculo", "memoria.pdf")})
    assert r.status_code == 200, r.text
    assert _montar(cl, mid).status_code == 200
    assert "carta_documento_antigo" not in [p["codigo"] for p in _previa(cl, mid).json()["pendencias"]]
    c = db.get_conn()       # a revisao vem depois: no teste, tudo cai no mesmo segundo
    c.execute("UPDATE medicao_planilha_pecas SET criado_em=datetime('now', '-1 hour')"); c.commit(); c.close()
    assert _revisar(cl, mid).status_code == 201
    assert _montar(cl, mid, numero="405").status_code == 200
    avisos = [p["mensagem"] for p in _previa(cl, mid).json()["pendencias"] if p["codigo"] == "carta_documento_antigo"]
    assert avisos == ["Carta da medição leva Memória de cálculo da medição de antes da planilha revisada: confira se "
                      "ainda vale ou anexe o documento novo e monte a carta de novo"]


# --- o periodo corrigido na revisao ----------------------------------------------------------------------------

def _revisar_periodo(cl, mid, inicio="2026-06-16", fim="2026-07-15"):
    r = cl.post(f"/api/medicoes/{mid}/planilhas",
                files={"planilha": ("planilha.xlsx", b"PK\x03\x04rev" + b"\x00" * 64, XLSX)},
                data={"periodo_inicio": inicio, "periodo_fim": fim, "valor": "12.000,00", "motivo": "período corrigido"})
    assert r.status_code == 201, r.text


@pytest.mark.parametrize("enviada", [False, True])
def test_carta_da_revisao_traz_o_periodo_da_versao_nova(api, enviada):
    """O texto conferido continua o ponto de partida da carta da revisao; o periodo e' o da planilha que vai."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    corpo = _estado(cl, mid)["cartas"][0]["corpo"].replace("Atenciosamente,", "Segue também o diário de obra.")
    assert _montar(cl, mid, corpo=corpo).status_code == 200
    if enviada:
        _enviar(cl, mid)
    _revisar_periodo(cl, mid)
    (carta,) = _estado(cl, mid)["cartas"]
    assert carta["corpo"] == corpo.replace("01/07/2026 a 31/07/2026", "16/06/2026 a 15/07/2026") != corpo
    m = _montar(cl, mid, numero="405").json()
    assert "16/06/2026 a 15/07/2026" in _na_carta(cl, mid, m["carta_id"])
    pv = _previa(cl, mid).json()
    assert "carta_periodo" not in [p["codigo"] for p in pv["pendencias"]]


@pytest.mark.parametrize("entre", [" até ", " à ", "  a  ", " a\n", " – ", " até o dia "])
def test_periodo_da_versao_anterior_escrito_de_outro_jeito_tambem_se_troca_e_avisa(api, entre):
    """So' o periodo escrito como o sistema escreve era trocado e apontado; com "ate'" no meio, a carta da revisao saia com as
    datas de antes, calada."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    corpo = _estado(cl, mid)["cartas"][0]["corpo"].replace("01/07/2026 a 31/07/2026", f"01/07/2026{entre}31/07/2026")
    assert _montar(cl, mid, corpo=corpo).status_code == 200
    _revisar_periodo(cl, mid)
    assert _estado(cl, mid)["cartas"][0]["corpo"] == corpo.replace(f"01/07/2026{entre}31/07/2026", f"16/06/2026{entre}15/07/2026") != corpo
    # em todo lugar do texto, cada um com a sua ligacao
    dobro = f"{corpo}\n\nMedido de 01/07/2026 a 31/07/2026."
    assert _montar(cl, mid, corpo=dobro).status_code == 200
    novo = _estado(cl, mid)["cartas"][0]["corpo"]
    assert "31/07/2026" not in novo and novo.endswith("Medido de 16/06/2026 a 15/07/2026.")
    assert _montar(cl, mid, corpo=corpo).status_code == 200         # a pessoa pos o velho de volta: ao menos avisa
    (aviso,) = [p["mensagem"] for p in _previa(cl, mid).json()["pendencias"] if p["codigo"] == "carta_periodo"]
    assert aviso.startswith(f"Carta da medição diz {' '.join(f'01/07/2026{entre}31/07/2026'.split())}, e a planilha é de 16/06/2026 a 15/07/2026")


def test_carta_sugerida_depois_do_envio_por_fora_traz_o_periodo_da_revisao(api):
    """Sem carta montada antes: a que o sistema escreve segue a versao vigente, nao a medicao, que congelou no envio."""
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-07-05", "meio": "SIGA"})
    assert r.status_code == 201, r.text
    _revisar_periodo(cl, mid)
    assert "16/06/2026 a 15/07/2026" in _estado(cl, mid)["cartas"][0]["corpo"]


def test_carta_que_cita_so_o_periodo_da_versao_anterior_vira_pendencia(api):
    cl, aplicar = api
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    antigo = _estado(cl, mid)["cartas"][0]["corpo"]
    _revisar_periodo(cl, mid)
    pendencias = lambda: [p["mensagem"] for p in _previa(cl, mid).json()["pendencias"]         # noqa: E731
                          if p["codigo"] == "carta_periodo"]
    assert _montar(cl, mid, corpo=antigo).status_code == 200
    assert pendencias() == ["Carta da medição diz 01/07/2026 a 31/07/2026, e a planilha é de 16/06/2026 a 15/07/2026: "
                            "confira o texto e monte a carta de novo"]
    # o texto que explica a correcao cita os dois: nao se mexe nele nem se avisa
    dois = "O período de 01/07/2026 a 31/07/2026 foi corrigido para 16/06/2026 a 15/07/2026."
    assert _montar(cl, mid, corpo=dois).status_code == 200
    assert pendencias() == [] and _estado(cl, mid)["cartas"][0]["corpo"] == dois


# --- concorrencia (regra do envio) ---------------------------------------------------------------------------

def test_dois_envios_simultaneos_da_revisao_com_a_carta_montada_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409; e, com o e-mail da revisao saindo, a carta dela nao se monta de novo (409)."""
    cl, aplicar = api
    mid, _ = _enviada_pelo_sistema(cl, aplicar)
    assert _revisar(cl, mid).status_code == 201
    assert _montar(cl, mid, numero="405").status_code == 200
    pv = _previa(cl, mid).json()
    corpo = _corpo(pv, justificativa=JUSTIFICATIVA)
    carta = _estado(cl, mid)["cartas"][0]
    respostas = []

    def no_meio():
        def outro():
            respostas.append(cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo))
            respostas.append(cl.post(f"/api/medicoes/{mid}/cartas/medicao/montar", json=_texto(carta, "406")))
        t = threading.Thread(target=outro)
        t.start(); t.join()

    falso = CorreioFalso(no_meio=no_meio)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409, 409]
    assert len(falso.enviados) == 1
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM medicao_planilha_envios WHERE medicao_id=? AND envio_id IS NOT NULL",
                         (mid,)).fetchone()[0] == 2
    finally:
        c.close()

"""Issue #954, parte D: a revisao da planilha (Rev01, Rev02) na obra com o texto da carta cadastrado nao pede a carta
assinada pronta. A carta da revisao e' montada no passo, como a da abertura (#953), e sai pelo envio da revisao: na
mesma conversa de e-mail e com "RE:" no assunto. A carta de uma versao ja' enviada nao vai de novo."""
import json
import threading

from app import correio, db
from tests.test_api_planilha_envio import _linha
from tests.test_cartas_montadas import (_corpo, _estado, _medicao, _montar, _pdf, _previa, _revisar, _texto,
                                        api)  # noqa: F401 (fixture)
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
    assert r.json()["usos"] == ["carta da versão 1 desta medição, já enviada"]
    r = _montar(cl, mid, numero="404")
    assert r.status_code == 200 and r.json()["usos"] == ["carta da versão 1 desta medição, já enviada"]
    # o numero novo nao avisa
    assert cl.get(f"/api/medicoes/{mid}/cartas/numero", params={"numero": "406"}).json()["usos"] == []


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

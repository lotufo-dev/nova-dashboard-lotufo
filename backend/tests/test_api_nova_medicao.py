"""Nova medicao (#925): a planilha/carta e o envio por fora numa gravacao so', tudo ou nada, e o que a tela avisa
enquanto a pessoa preenche (periodo sugerido, nº que ja' existe, periodo depois de hoje e do prazo, situacao da obra)."""
import datetime

import pytest

from app import tempo
from tests.test_api_medicoes import _arquivos_planilha
from tests.test_api_planilha_envio import LINK_SIGA, _linha, _processos, api, com_siga  # noqa: F401 (fixtures)


def _nova(cl, cid, numero=1, **extra):
    return cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha(f"oficio {numero}"),
                   data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                         "periodo_fim": "2026-07-31", "valor": "12.345,67", **extra})


def _medicoes(cid):
    return _linha("SELECT COUNT(*) AS n FROM medicoes WHERE contrato_id=?", cid)["n"]


def test_sem_envio_continua_em_planilha_gerada(api):
    cl, cid, _ = api
    for enviada in (None, "nao"):
        extra = {"enviada": enviada} if enviada else {}
        r = _nova(cl, cid, numero=1 if enviada is None else 2, **extra)
        assert r.status_code == 201, r.text
        assert _linha("SELECT estado FROM medicoes WHERE id=?", r.json()["medicao_id"]) == {"estado": "planilha_gerada"}


def test_enviada_por_fora_grava_o_envio_junto_e_congela_os_dois_pedidos(api):
    cl, cid, _ = api
    r = _nova(cl, cid, reajuste_valor="500,00", enviada="sim", enviado_em="2026-08-03", meio="Protocolo no balcão",
              numero_protocolo="1234/2026")
    assert r.status_code == 201, r.text
    mid, rid = r.json()["medicao_id"], r.json()["reajuste_medicao_id"]
    assert r.json()["estado"] == "planilha_enviada"
    m = cl.get(f"/api/medicoes/{mid}").json()
    assert (m["estado"], m["planilha_enviada_em"], m["planilha_envio_origem"]) == \
        ("planilha_enviada", "2026-08-03", "externo")
    assert [(e["versao"], e["origem"]) for e in m["envio_planilha"]["envios"]] == [(1, "externo")]
    # o pedido congelou nos dois: a execucao e o reajuste que nasceu junto
    assert cl.put(f"/api/medicoes/{rid}/valor", json={"campo": "protocolado", "valor": "1,00"}).status_code == 422
    assert cl.get(f"/api/medicoes/{rid}").json()["planilha_envio_origem"] == "externo"


def test_recusa_do_envio_nao_deixa_a_medicao_criada(api, monkeypatch):
    cl, cid, cid_mtpar = api
    amanha = (tempo.hoje_local() + datetime.timedelta(days=1)).isoformat()
    casos = [({"enviado_em": amanha, "meio": "E-mail"}, "futura"),
             ({"enviado_em": "", "meio": "E-mail"}, "data do envio"),
             ({"enviado_em": "2026-08-03", "meio": " "}, "meio"),
             # sem o modelo do link do SIGA configurado, link nenhum e' aceito
             ({"enviado_em": "2026-08-03", "meio": "SIGA", "numero_protocolo": "https://outro.exemplo.com/?n=AbC123"},
              "")]
    for envio, trecho in casos:
        r = _nova(cl, cid, enviada="sim", **envio)
        assert r.status_code == 422 and trecho in r.json()["detail"], (envio, r.text)
    assert _medicoes(cid) == 0
    # a MT-PAR nao envia a planilha/carta ao orgao: o envio recusa e a medicao some com ele
    r = _nova(cl, cid_mtpar, enviada="sim", enviado_em="2026-08-03", meio="E-mail")
    assert r.status_code == 422 and "não envia a planilha/carta" in r.json()["detail"]
    assert _medicoes(cid_mtpar) == 0
    # o .eml que nao e' e-mail recusa depois do registro: desfaz tudo
    r = cl.post(f"/api/contratos/{cid}/planilhas",
                files={**_arquivos_planilha("oficio 1"), "eml": ("envio.eml", b"nada de e-mail", "message/rfc822")},
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-31", "valor": "12.345,67", "enviada": "sim",
                      "enviado_em": "2026-08-03", "meio": "E-mail"})
    assert r.status_code == 422, r.text
    assert _medicoes(cid) == 0


def test_link_do_siga_colado_cria_o_processo_da_medicao(api, com_siga):
    cl, cid, _ = api
    r = _nova(cl, cid, enviada="sim", enviado_em="2026-08-03", meio="SIGA", numero_protocolo=LINK_SIGA)
    assert r.status_code == 201, r.text
    (p,) = _processos(cl)
    assert (p["codigo"], p["medicao_id"], p["contrato_id"]) == ("AbCdEf1234", r.json()["medicao_id"], cid)
    # o link nao vira o nº do protocolo da medicao
    assert _linha("SELECT COUNT(*) AS n FROM medicao_protocolos WHERE medicao_id=? AND numero_processo LIKE '%://%'",
                  r.json()["medicao_id"])["n"] == 0


EML = (b"From: Engenharia <engenharia@exemplo.com.br>\r\nTo: medicao@orgao-a.exemplo.com.br\r\n"
       b"Date: Mon, 03 Aug 2026 10:00:00 -0400\r\nSubject: 1a medicao\r\n\r\ncorpo")


def _nova_com_eml(cl, cid, numero, **extra):
    return cl.post(f"/api/contratos/{cid}/planilhas",
                   files={**_arquivos_planilha(f"oficio {numero}"), "eml": ("envio.eml", EML, "message/rfc822")},
                   data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                         "periodo_fim": "2026-07-31", "valor": "12.345,67", "enviada": "sim",
                         "enviado_em": "2026-08-03", "meio": "E-mail", **extra})


def _emls():
    from app import arquivos
    return sorted(p.name for p in arquivos.pasta("evidencias").glob("*.eml"))


def test_link_do_siga_recusado_nao_deixa_o_eml_na_pasta(api, com_siga):
    """O link de um processo ja' ligado a outra medicao recusa a Nova medicao inteira (422) e o .eml nao fica sem
    dono em `evidencias/`: o link e' conferido antes de o .eml ser gravado."""
    cl, cid, _ = api
    assert _nova(cl, cid, enviada="sim", enviado_em="2026-08-03", meio="SIGA", numero_protocolo=LINK_SIGA).status_code == 201
    r = _nova_com_eml(cl, cid, 2, numero_protocolo=LINK_SIGA)
    assert r.status_code == 422, r.text
    assert _medicoes(cid) == 1 and _emls() == []


def test_falha_no_commit_apaga_o_eml_que_o_registro_criou(api, monkeypatch):
    """A Nova medicao cujo COMMIT falha (disco cheio) depois de o .eml ser gravado apaga o arquivo que este registro
    criou: o banco voltou atras e nenhuma linha o cita."""
    from app import medicao_planilhas
    from tests.test_notas_envio import _ConexaoQueFalhaNoCommit
    cl, cid, _ = api
    real = medicao_planilhas.registrar_com_envio
    monkeypatch.setattr(medicao_planilhas, "registrar_com_envio",
                        lambda conn, *a, **k: real(_ConexaoQueFalhaNoCommit(conn), *a, **k))
    with pytest.raises(OSError):
        _nova_com_eml(cl, cid, 1)
    assert _medicoes(cid) == 0 and _emls() == []
    monkeypatch.setattr(medicao_planilhas, "registrar_com_envio", real)
    r = _nova_com_eml(cl, cid, 1)
    assert r.status_code == 201 and len(_emls()) == 1 and "eml" not in r.json()


def test_numero_do_protocolo_acima_de_100_caracteres_recusa_e_o_link_sem_esquema_vale(api, com_siga):
    cl, cid, _ = api
    r = _nova(cl, cid, enviada="sim", enviado_em="2026-08-03", meio="Protocolo", numero_protocolo="1" * 101)
    assert r.status_code == 422 and "100 caracteres" in r.json()["detail"]
    assert _medicoes(cid) == 0
    assert _nova(cl, cid, enviada="sim", enviado_em="2026-08-03", meio="Protocolo", numero_protocolo="1" * 100).status_code == 201
    # o link do SIGA sem o "https://" e' link: vai para o acompanhamento, nao para o nº do protocolo
    r = _nova(cl, cid, numero=2, enviada="sim", enviado_em="2026-08-03", meio="SIGA",
              numero_protocolo=LINK_SIGA.removeprefix("https://"))
    assert r.status_code == 201, r.text
    assert [p["medicao_id"] for p in _processos(cl)] == [r.json()["medicao_id"]]


def test_e_link_reconhece_o_link_sem_esquema_so_no_dominio_do_siga(com_siga):
    from app.medicao_planilhas import e_link
    assert e_link(LINK_SIGA) and e_link(LINK_SIGA.removeprefix("https://")) and e_link("www.exemplo.com.br/x")
    assert not e_link("1234/2026") and not e_link("outro.exemplo.com.br/acompanhar?n=AbCdEf1234") and not e_link("")


def test_periodo_sugerido_continua_do_dia_seguinte_ao_fim_da_anterior(api):
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio 1"),
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-20", "valor": "1.000,00"})
    assert r.status_code == 201, r.text
    s = cl.get(f"/api/contratos/{cid}/planilhas/sugestao").json()
    assert (s["numero"], s["competencia"], s["periodo_inicio"], s["periodo_fim"]) == \
        (2, "2026-08", "2026-07-21", "2026-08-31")
    assert s["anterior"]["numero"] == 1 and s["anterior"]["pedido_centavos"] == 1_000_00
    # a competencia escolhida longe da anterior volta ao dia 1
    s = cl.get(f"/api/contratos/{cid}/planilhas/sugestao", params={"competencia": "2026-11"}).json()
    assert (s["numero"], s["competencia"], s["periodo_inicio"], s["periodo_fim"]) == \
        (2, "2026-11", "2026-11-01", "2026-11-30")


def test_avisos_da_tela(api):
    cl, cid, _ = api
    assert _nova(cl, cid).status_code == 201
    url = f"/api/contratos/{cid}/planilhas/avisos"
    hoje = tempo.hoje_local()
    fim = (hoje + datetime.timedelta(days=40)).isoformat()
    r = cl.get(url, params={"numero": 2, "competencia": "2026-08", "periodo_inicio": "2026-08-01",
                            "periodo_fim": fim})
    assert r.status_code == 200, r.text
    d = r.json()
    assert any("depois de hoje" in a for a in d["avisos"])
    assert d["numero_existente"] is None and d["obra"] == {"situacao": None, "desde": None}
    assert d["anterior"]["numero"] == 1 and d["anterior"]["periodo_fim"] == "2026-07-31"
    assert "saldo_centavos" in d
    # o nº que ja' existe volta com o estado, para a tela avisar antes da recusa
    d = cl.get(url, params={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01"}).json()
    assert d["numero_existente"]["estado"] == "planilha_gerada" and d["numero_existente"]["rotulo"]

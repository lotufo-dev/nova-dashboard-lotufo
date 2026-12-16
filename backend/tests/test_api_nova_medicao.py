"""Nova medicao (#925): a planilha/carta e o envio por fora numa gravacao so', tudo ou nada, e o que a tela avisa
enquanto a pessoa preenche (periodo sugerido, nº que ja' existe, periodo depois de hoje e do prazo, situacao da obra)."""
import datetime

import pytest

from app import tempo
from tests.test_api_medicoes import _arquivos_planilha
from tests.test_api_planilha_envio import LINK_SIGA, _linha, _processos, api, com_siga  # noqa: F401 (fixtures)


def _nova(cl, cid, numero=1, carta_reajuste=False, **extra):
    from tests.conftest import _pdf_com_texto
    files = _arquivos_planilha(f"oficio {numero}")
    if carta_reajuste:
        files["reajuste_carta"] = ("carta reajuste.pdf", _pdf_com_texto(f"carta do reajuste {numero}"), "application/pdf")
    return cl.post(f"/api/contratos/{cid}/planilhas", files=files,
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
    envio = {"reajuste_valor": "500,00", "enviada": "sim", "enviado_em": "2026-08-03", "meio": "Protocolo no balcão",
             "numero_protocolo": "1234/2026"}
    # #1078: o reajuste enviado por fora vai com a carta dele; sem ela, nada se grava
    r = _nova(cl, cid, **envio)
    assert r.status_code == 422 and "carta do reajuste" in r.json()["detail"], r.text
    assert _medicoes(cid) == 0
    r = _nova(cl, cid, carta_reajuste=True, **envio)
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
    # a carta do reajuste fica na principal, na versao 1, e o passo a mostra para baixar
    carta = m["carta_reajuste"]
    assert carta["nome"] == "carta reajuste.pdf"
    baixada = cl.get(f"/api/medicoes/{mid}/planilha-arquivos/{carta['id']}")
    assert baixada.status_code == 200 and baixada.content.startswith(b"%PDF")
    assert _linha("SELECT COUNT(*) AS n FROM medicao_planilha_arquivos a JOIN medicao_planilhas v ON v.id=a.planilha_id "
                  "WHERE a.medicao_id=? AND a.tipo='reajuste_carta' AND v.versao=1", mid) == {"n": 1}


def test_carta_do_reajuste_so_com_o_reajuste_enviado_por_fora(api):
    cl, cid, _ = api
    envio = {"enviada": "sim", "enviado_em": "2026-08-03", "meio": "E-mail"}
    for extra in ({"reajuste_valor": "500,00"}, envio):     # sem o envio, ou sem o reajuste
        r = _nova(cl, cid, carta_reajuste=True, **extra)
        assert r.status_code == 422 and "carta do reajuste vai com o reajuste" in r.json()["detail"], (extra, r.text)
    assert _medicoes(cid) == 0
    # o envio por fora sem reajuste continua sem pedir carta do reajuste
    assert _nova(cl, cid, **envio).status_code == 201


def test_cadastro_que_junta_o_reajuste_na_carta_nao_pede_a_carta_dele(api, monkeypatch):
    from app import cartas_medicao
    cl, cid, _ = api
    monkeypatch.setattr(cartas_medicao, "na_abertura_cadastro", lambda conn, contrato_id: {"reajuste": "junto"})
    r = _nova(cl, cid, reajuste_valor="500,00", enviada="sim", enviado_em="2026-08-03", meio="E-mail")
    assert r.status_code == 201, r.text
    assert cartas_medicao.carta_propria_do_reajuste(None) is True
    assert cartas_medicao.carta_propria_do_reajuste({"reajuste": "sem_carta"}) is False
    assert cartas_medicao.carta_propria_do_reajuste({"reajuste": "carta_separada"}) is True


def _previsto(cid, centavos):
    from app import db
    conn = db.get_conn()
    try:
        conn.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice, aplica_a) VALUES (?,'2024-06','INCC','')",
                     (cid,))
        conn.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, "
                     "valor_previsto_centavos, origem) VALUES (?, '2024-06', 2026, '2026-07', ?, 'manual')",
                     (cid, centavos))
        conn.commit()
    finally:
        conn.close()


def test_reajuste_diferente_do_calculado_pede_justificativa_e_a_auditoria_grava(api):
    """#1078: o calculado (R$ 1.000,01) nao entra sozinho; o valor da carta, diferente dele, entra com a justificativa."""
    cl, cid, _ = api
    _previsto(cid, 1_000_01)
    base = {"reajuste_valor": "2.000,03", "reajuste_data_base": "2024-06"}
    r = _nova(cl, cid, **base)
    assert r.status_code == 422 and "difere do calculado (R$ 1.000,01)" in r.json()["detail"], r.text
    r = _nova(cl, cid, reajuste_justificativa="curta", **base)
    assert r.status_code == 422 and "justificativa" in r.json()["detail"]
    assert _medicoes(cid) == 0
    r = _nova(cl, cid, reajuste_justificativa="valor da carta de reajuste enviada", **base)
    assert r.status_code == 201, r.text
    rid = r.json()["reajuste_medicao_id"]
    assert _linha("SELECT valor_protocolado_centavos AS v FROM medicoes WHERE id=?", rid) == {"v": 2_000_03}
    ev = _linha("SELECT json_extract(depois, '$.calculado_centavos') AS c, json_extract(depois, '$.justificativa') AS j "
                "FROM audit_log WHERE acao='medicao.reajuste_justificado' AND entidade_id=?", str(rid))
    assert ev == {"c": 1_000_01, "j": "valor da carta de reajuste enviada"}


def test_reajuste_igual_ao_calculado_nao_pede_justificativa(api):
    cl, cid, _ = api
    _previsto(cid, 1_000_01)
    r = _nova(cl, cid, reajuste_valor="1.000,01", reajuste_data_base="2024-06")
    assert r.status_code == 201, r.text
    assert _linha("SELECT COUNT(*) AS n FROM audit_log WHERE acao='medicao.reajuste_justificado'") == {"n": 0}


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


# --- #952: documentos complementares na abertura ---------------------------------------------------------------

def _regra_ativa(cid):
    from app import db
    c = db.get_conn()
    c.execute("INSERT INTO espelho_regras (contrato_id, situacao, regra, modelos, sha256) VALUES (?,'ativa','{}','{}','x')",
              (cid,))
    c.commit(); c.close()


def _doc(nome, conteudo=b"%PDF-1.4 documento"):
    return ("documentos", (nome, conteudo, "application/pdf"))


def _nova_com_documentos(cl, cid, documentos, tipos, numero=1, **extra):
    arquivos = list(_arquivos_planilha(f"oficio {numero}").items()) + documentos
    return cl.post(f"/api/contratos/{cid}/planilhas", files=arquivos,
                   data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                         "periodo_fim": "2026-07-31", "valor": "12.345,67", "documentos_tipos": tipos, **extra})


def _auditoria(mid, acao):
    import json
    return [json.loads(r["depois"]) for r in _todas(
        "SELECT depois FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND acao=? ORDER BY id", str(mid), acao)]


def _todas(sql, *args):
    from app import db
    c = db.get_conn()
    try:
        return [dict(r) for r in c.execute(sql, args)]
    finally:
        c.close()


def test_sugestao_traz_os_documentos_so_na_obra_com_o_passo_da_planilha_e_o_do_oficio_no_fim(api, monkeypatch):
    from tests.test_api_planilha_envio import PECAS
    cl, cid, cid_mtpar = api
    # sem a regra de espelho ativa a obra nao tem o passo "Planilha e carta": nenhum documento
    assert cl.get(f"/api/contratos/{cid}/planilhas/sugestao?tipo=execucao").json()["documentos"] == []
    _regra_ativa(cid)
    docs = cl.get(f"/api/contratos/{cid}/planilhas/sugestao?tipo=execucao").json()["documentos"]
    assert [d["tipo"] for d in docs] == ["boletim", "fotos"]
    assert docs[0] == {"tipo": "boletim", "rotulo": "Memória de cálculo da medição", "exigida": True, "no_oficio": False,
                       "na_planilha": False}
    # o que vai no oficio, primeiro no cadastro, vai para o fim (decisao do dono de 05/12/2026)
    from app import cadastro_aplicar, db
    from tests.test_api_planilha_envio import _cadastro
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, _cadastro(pecas=[{**PECAS[0], "no_oficio": True}, *PECAS[1:]]))
    c.commit(); c.close()
    docs = cl.get(f"/api/contratos/{cid}/planilhas/sugestao?tipo=execucao").json()["documentos"]
    assert [(d["tipo"], d["no_oficio"]) for d in docs] == [("fotos", False), ("boletim", True)]
    # a MT-PAR nao recebe a planilha/carta: nenhum documento, mesmo com a regra ativa
    _regra_ativa(cid_mtpar)
    assert cl.get(f"/api/contratos/{cid_mtpar}/planilhas/sugestao?tipo=execucao").json()["documentos"] == []


def test_documentos_entram_na_mesma_gravacao_e_o_historico_grava_o_que_faltou(api):
    cl, cid, _ = api
    _regra_ativa(cid)
    r = _nova_com_documentos(cl, cid, [_doc("fotos.pdf")], ["fotos"])
    assert r.status_code == 201, r.text
    mid = r.json()["medicao_id"]
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert [(p["tipo"], p["nome"], p["ext"]) for p in s["pecas"]] == [("fotos", "fotos.pdf", "pdf")]
    (abertura,) = _auditoria(mid, "medicao.documentos_abertura")
    assert abertura == {"anexados": ["fotos"],
                        "faltando": [{"tipo": "boletim", "rotulo": "Memória de cálculo da medição", "exigida": True}]}


def test_documentos_com_o_envio_externo_e_sem_documento_algum(api):
    cl, cid, _ = api
    _regra_ativa(cid)
    r = _nova_com_documentos(cl, cid, [_doc("memoria.pdf"), _doc("fotos.pdf")], ["boletim", "fotos"], enviada="sim",
                             enviado_em="2026-08-03", meio="E-mail")
    assert r.status_code == 201, r.text
    mid = r.json()["medicao_id"]
    assert r.json()["estado"] == "planilha_enviada"
    assert sorted(p["tipo"] for p in cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["pecas"]) == ["boletim", "fotos"]
    assert _auditoria(mid, "medicao.documentos_abertura") == [{"anexados": ["boletim", "fotos"], "faltando": []}]
    # sem documento nenhum, o registro grava e o historico diz que faltaram os dois
    r = _nova(cl, cid, numero=2)
    assert r.status_code == 201, r.text
    (abertura,) = _auditoria(r.json()["medicao_id"], "medicao.documentos_abertura")
    assert [f["tipo"] for f in abertura["faltando"]] == ["boletim", "fotos"]


def test_documento_recusado_nao_cria_a_medicao_nem_grava_arquivo(api, tmp_path):
    from tests.test_api_planilha_envio import PECAS
    cl, cid, cid_mtpar = api
    _regra_ativa(cid)
    casos = [([_doc("x.pdf")], ["planilha"], "não pede este documento"),
             ([_doc("x.pdf")], ["reajuste-qualquer"], "não pede este documento"),
             ([_doc("a.pdf"), _doc("b.pdf")], ["fotos", "fotos"], "Um arquivo por documento"),
             ([_doc("a.pdf")], [], "precisa do tipo"),
             ([_doc("a.docx", b"PK\x03\x04 nada")], ["fotos"], ""),          # nao e' PDF: a guarda do arquivo recusa
             ([_doc("a.pdf", b"nao sou pdf")], ["fotos"], "")]
    for docs, tipos, trecho in casos:
        r = _nova_com_documentos(cl, cid, docs, tipos)
        assert r.status_code in (415, 422) and trecho in r.text, (tipos, r.text)
    assert _medicoes(cid) == 0
    # a MT-PAR nao recebe documento na abertura
    _regra_ativa(cid_mtpar)
    r = _nova_com_documentos(cl, cid_mtpar, [_doc("fotos.pdf")], ["fotos"])
    assert r.status_code == 422 and "não recebe documentos complementares" in r.json()["detail"]
    assert _medicoes(cid_mtpar) == 0
    # o que vai no oficio nao se anexa
    from app import cadastro_aplicar, db
    from tests.test_api_planilha_envio import _cadastro
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, _cadastro(pecas=[{**PECAS[0], "no_oficio": True}, *PECAS[1:]]))
    c.commit(); c.close()
    r = _nova_com_documentos(cl, cid, [_doc("memoria.pdf")], ["boletim"])
    assert r.status_code == 422, r.text
    assert _medicoes(cid) == 0


def test_documentos_que_passam_do_teto_somados_sao_recusados_sem_criar_a_medicao(api, monkeypatch):
    # a soma e' conferida arquivo a arquivo (segunda revisao da #952): 20 arquivos de 40 MB nao ficam na memoria
    from app import api_medicoes
    cl, cid, _ = api
    _regra_ativa(cid)
    monkeypatch.setattr(api_medicoes, "TETO_DOCUMENTOS_NA_ABERTURA", 30)
    um = b"%PDF-1.4 " + b"x" * 11                                    # 20 bytes: um passa, dois juntos nao
    r = _nova_com_documentos(cl, cid, [_doc("a.pdf", um), _doc("b.pdf", um)], ["fotos", "boletim"])
    assert r.status_code == 413 and "passam de" in r.json()["detail"], r.text
    assert _medicoes(cid) == 0
    r = _nova_com_documentos(cl, cid, [_doc("a.pdf", um)], ["fotos"])
    assert r.status_code == 201, r.text


def test_recusa_do_envio_desfaz_os_documentos_junto(api):
    cl, cid, _ = api
    _regra_ativa(cid)
    amanha = (tempo.hoje_local() + datetime.timedelta(days=1)).isoformat()
    r = _nova_com_documentos(cl, cid, [_doc("fotos.pdf")], ["fotos"], enviada="sim", enviado_em=amanha, meio="E-mail")
    assert r.status_code == 422
    r = cl.post(f"/api/contratos/{cid}/planilhas",
                files=list(_arquivos_planilha("oficio 1").items()) + [_doc("fotos.pdf"),
                                                                       ("eml", ("envio.eml", b"nada", "message/rfc822"))],
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
                      "valor": "12.345,67", "documentos_tipos": ["fotos"], "enviada": "sim", "enviado_em": "2026-08-03",
                      "meio": "E-mail"})
    assert r.status_code == 422, r.text
    assert _medicoes(cid) == 0
    assert _todas("SELECT COUNT(*) AS n FROM medicao_planilha_pecas") == [{"n": 0}]


def _sem_carta(cl, cid, numero=1, **extra):
    arquivos = _arquivos_planilha("sem carta")
    return cl.post(f"/api/contratos/{cid}/planilhas", files={"planilha": arquivos["planilha"]},
                   data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                         "periodo_fim": "2026-07-31", "valor": "12.345,67", **extra})


def test_registro_sem_carta_so_onde_a_planilha_nao_vai_ao_orgao(api):
    """#953 (Q8): na MT-PAR a carta e' a da nota e so' existe depois: a planilha se registra sem ela. Na obra com o
    passo "Planilha e carta", a planilha ja' enviada por fora traz a carta; a recusa nao cria a medicao. A que vai
    pelo sistema se registra sem ela (parte B): a carta e' montada e assinada no passo."""
    cl, sinfra, mtpar = api
    r = _sem_carta(cl, sinfra, enviada="sim", enviado_em="2026-08-03", meio="E-mail")
    assert r.status_code == 422 and "carta de ofício assinada" in r.json()["detail"] and _medicoes(sinfra) == 0
    r = _sem_carta(cl, sinfra)
    assert r.status_code == 201, r.text
    assert _linha("SELECT arquivo FROM medicao_planilhas WHERE medicao_id=?", r.json()["medicao_id"])["arquivo"] is None
    r = _sem_carta(cl, mtpar)
    assert r.status_code == 201, r.text
    v = _linha("SELECT arquivo, sha256, arquivo_planilha FROM medicao_planilhas WHERE medicao_id=?", r.json()["medicao_id"])
    assert v["arquivo"] is None and v["sha256"] is None and v["arquivo_planilha"]
    # quem tem a carta na hora ainda a anexa
    assert _nova(cl, mtpar, numero=2).status_code == 201


def test_oficio_que_demora_e_recusado_com_o_nome_e_sem_mandar_preencher(api, monkeypatch):
    """#1021: a recusa por tempo diz qual arquivo e manda tentar de novo (o oficio e' obrigatorio)."""
    from app import leitura_pdf
    cl, cid, _ = api
    def demora(pdf, pacote=False):
        raise leitura_pdf.LeituraDemorou("O PDF demorou mais de 60 s para ser lido — preencha manualmente.")
    monkeypatch.setattr(leitura_pdf, "paginas_com_limite", demora)
    r = _nova(cl, cid)
    assert r.status_code == 415, r.text
    detalhe = r.json()["detail"]
    assert detalhe.startswith("oficio.pdf: ") and "tente de novo" in detalhe and "manualmente" not in detalhe
    assert _medicoes(cid) == 0


def test_arquivos_acima_do_teto_do_pedido_dizem_o_que_fazer(api):
    """#1020: a planilha de obra grande somada ao oficio passava do teto do pedido e a recusa nao dizia o que fazer."""
    cl, cid, _ = api
    grande = ("planilha.xlsx", b"PK\x03\x04" + b"\0" * (46 * 1024 * 1024), "application/octet-stream")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={"planilha": grande}, data={"numero": 1})
    assert r.status_code == 413
    assert r.json()["detail"] == ("Os arquivos somam mais de 44 MB, o limite de um registro: anexe a planilha em PDF "
                                  "ou uma versão sem as abas de memória")
    assert _medicoes(cid) == 0


def test_planilha_xlsx_de_obra_grande_e_registrada(api):
    """#1019: a planilha .xlsx vai a 40 MB (o PDF da planilha continua em 25 MB); acima, a recusa diz o teto."""
    from tests.test_api_medicoes import _arquivos_planilha as arquivos
    cl, cid, _ = api
    dados = {"competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
             "valor": "12.345,67"}
    grande = ("planilha.xlsx", b"PK\x03\x04" + b"\0" * (30 * 1024 * 1024), "application/octet-stream")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={**arquivos("oficio 1"), "planilha": grande},
                data={"numero": 1, **dados})
    assert r.status_code == 201, r.text
    acima = ("planilha.xlsx", b"PK\x03\x04" + b"\0" * (40 * 1024 * 1024), "application/octet-stream")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={**arquivos("oficio 2"), "planilha": acima},
                data={"numero": 2, **dados})
    assert r.status_code == 413, r.text
    assert "40 MB" in r.json()["detail"]
    pdf = ("planilha.pdf", b"%PDF-1.4" + b"\0" * (26 * 1024 * 1024), "application/pdf")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={**arquivos("oficio 3"), "planilha": pdf},
                data={"numero": 3, **dados})
    assert r.status_code == 413 and "25 MB" in r.json()["detail"], r.text
    assert _medicoes(cid) == 1


def test_enviada_por_fora_le_o_oficio_do_cabecalho_da_carta(api):
    """#1079: a Nova medicao "ja' enviada" nao pede o nº do oficio; ele vem da carta assinada anexada, e a pagina da
    medicao (Analise do orgao) mostra o Oficio em vez de "—"."""
    cl, cid, _ = api
    arquivos_ = _arquivos_planilha("Cuiaba, 9 de dezembro de 2026 CT/452/LT/2026 A SINFRA")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files=arquivos_, data={
        "numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
        "valor": "12.345,67", "enviada": "sim", "enviado_em": "2026-08-03", "meio": "E-mail"})
    assert r.status_code == 201, r.text
    m = cl.get(f"/api/medicoes/{r.json()['medicao_id']}").json()
    [envio] = m["envio_planilha"]["envios"]
    assert envio["numero_oficio"].split("-")[1:] in (["452", "LT", "2026"], ["452", "2026"])


def test_envio_por_fora_sem_o_reajuste_nao_congela_o_previsto(api):
    """#1078 (segunda revisao): o campo Reajuste vem vazio; a prevista de reajuste do nº com pedido nao foi junto e nao
    congela sem carta nem aviso. Ela segue editavel, para o reajuste atrasado (#966)."""
    cl, cid, _ = api
    rid = cl.post(f"/api/contratos/{cid}/medicoes",
                  json={"numero": 1, "tipo": "reajuste", "competencia": "2026-07", "valor": "300,00"}).json()["id"]
    assert _linha("SELECT valor_protocolado_centavos AS v FROM medicoes WHERE id=?", rid) == {"v": 300_00}
    r = _nova(cl, cid, enviada="sim", enviado_em="2026-08-03", meio="E-mail")
    assert r.status_code == 201, r.text
    assert _linha("SELECT planilha_enviada_em AS e FROM medicoes WHERE id=?", rid) == {"e": None}
    assert cl.put(f"/api/medicoes/{rid}/valor", json={"campo": "protocolado", "valor": "301,00"}).status_code == 200

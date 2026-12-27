"""Issue #966: o reajuste de uma medicao cuja planilha/carta ja' saiu sem ele ganha planilha/carta propria, a carta do
reajuste e o envio pelo sistema num e-mail so' dele (decisao do dono de 16/12/2026: carta e envio pelo sistema)."""
import pytest

from app import db, medicao_planilhas, medicoes, planilha_envio
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import XLSX
from tests.test_api_planilha_envio import PECAS
from tests.test_cartas_medicao import TEXTOS, _carta
from tests.test_cartas_montadas import (DIRETORIA, _assinar, _complemento, _conferencia_na_hora, _corpo,  # noqa: F401
                                        _corpo_do_complemento, _estado, _linhas,
                                        _medicao, _montar, _paginas, _pdf, _previa, _regra_ativa, api)


def _sair(mid):
    """A planilha/carta da principal saiu (o envio em si e' de outros testes)."""
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='planilha_enviada', planilha_enviada_em='2026-08-05', "
              "planilha_envio_origem='externo' WHERE id=?", (mid,))
    c.commit(); c.close()


def _atrasado(cl, mid, valor="1.234,56", **data):
    return cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": valor, **data},
                   files={"planilha": ("reajuste.xlsx", b"PK\x03\x04reajuste" + b"\x00" * 64, XLSX)})


def _principal(cl, aplicar, **contrato):
    cid = aplicar(**contrato)
    _regra_ativa(cid)
    mid = _medicao(cl, cid, arquivos={"planilha_pdf": _pdf(DIRETORIA, "planilha.pdf")}
                   if contrato.get("carta_medicao") else {})
    _sair(mid)
    return cid, mid


def test_registra_o_reajuste_com_a_planilha_propria_e_o_passo(api):
    cl, aplicar = api
    cid, mid = _principal(cl, aplicar, carta_medicao=_carta())
    r = _atrasado(cl, mid)
    assert r.status_code == 201, r.text
    rid = r.json()["medicao_id"]
    (m,) = _linhas("SELECT * FROM medicoes WHERE id=?", rid)
    assert (m["tipo"], m["numero"], m["competencia"], m["estado"]) == ("reajuste", 4, "2026-07", "planilha_gerada")
    assert m["valor_protocolado_centavos"] == 123456 and m["valor_protocolado_origem"] == "manual"
    assert (m["periodo_inicio"], m["periodo_fim"]) == ("2026-07-01", "2026-07-31")
    (v,) = _linhas("SELECT * FROM medicao_planilhas WHERE medicao_id=?", rid)
    assert v["versao"] == 1 and v["arquivo"] is None and v["arquivo_planilha"] and v["acumulado_anterior_centavos"] == 0
    (ev,) = _linhas("SELECT depois FROM audit_log WHERE acao='medicao.reajuste_atrasado' AND entidade_id=?", rid)
    assert f'"medicao_principal_id": {mid}' in ev["depois"]
    c = db.get_conn()
    try:
        assert 1 in medicoes.passos_das_medicoes(c)(m)
    finally:
        c.close()
    e = _estado(cl, rid)
    assert e["cadastrado"] and e["com_envio"] and [x["papel"] for x in e["cartas"]] == ["reajuste"]
    assert [a["tipo"] for a in e["arquivos"]] == ["reajuste_pdf"]
    assert "reajustamento da 04ª medição (07/2026)" in e["cartas"][0]["corpo"]
    # a principal nao ganha a carta do reajuste na revisao: o reajuste tem a sua
    assert [x["papel"] for x in _estado(cl, mid)["cartas"]] == ["medicao"]


def test_reajuste_atrasado_leva_o_periodo_da_ultima_versao_da_principal(api):
    """O periodo da medicao congela no primeiro envio; a revisao que o corrigiu so' o tem na versao da planilha."""
    cl, aplicar = api
    textos = {**TEXTOS, "reajuste": {"assunto": "Assunto: reajuste da {numero} medição", "corpo":
                                     "Encaminhamos o reajustamento da {numero_2} medição, período {periodo}.\n\nAtenciosamente,"}}
    _, mid = _principal(cl, aplicar, carta_medicao={"reajuste": "carta_separada", "textos": textos})
    r = cl.post(f"/api/medicoes/{mid}/planilhas", data={"periodo_inicio": "2026-06-16", "periodo_fim": "2026-07-15",
                                                        "valor": "12.000,00", "motivo": "período corrigido"},
                files={"planilha": ("planilha.xlsx", b"PK\x03\x04rev" + b"\x00" * 64, XLSX)})
    assert r.status_code == 201, r.text
    r = _atrasado(cl, mid)
    assert r.status_code == 201, r.text
    rid = r.json()["medicao_id"]
    assert "período 16/06/2026 a 15/07/2026" in _estado(cl, rid)["cartas"][0]["corpo"]
    for tabela, coluna in (("medicoes", "id"), ("medicao_planilhas", "medicao_id")):
        (m,) = _linhas(f"SELECT periodo_inicio, periodo_fim FROM {tabela} WHERE {coluna}=?", rid)
        assert (m["periodo_inicio"], m["periodo_fim"]) == ("2026-06-16", "2026-07-15")


TEXTO_COM_PERIODO = {**TEXTOS, "reajuste": {"assunto": "Assunto: reajuste da {numero} medição", "corpo":
                                            "Encaminhamos o reajustamento da {numero_2} medição, período {periodo}.\n\nAtenciosamente,"}}


def _corrigir_periodo(cl, mid, inicio="2026-06-16", fim="2026-07-15"):
    r = cl.post(f"/api/medicoes/{mid}/planilhas", data={"periodo_inicio": inicio, "periodo_fim": fim, "valor": "12.000,00",
                                                        "motivo": "período corrigido"},
                files={"planilha": ("planilha.xlsx", b"PK\x03\x04rev" + inicio.encode() + b"\x00" * 64, XLSX)})
    assert r.status_code == 201, r.text


def test_periodo_corrigido_na_principal_chega_ao_reajuste_ja_registrado(api):
    """A carta e o e-mail do reajuste registrado antes da revisao dizem o periodo de agora, e a carta ja' montada avisa."""
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao={"reajuste": "carta_separada", "textos": TEXTO_COM_PERIODO})
    rid = _atrasado(cl, mid).json()["medicao_id"]
    r = cl.post(f"/api/medicoes/{rid}/planilha-arquivos", data={"tipo": "reajuste_pdf"},
                files={"arquivo": _pdf("planilha de reajuste", "reajuste.pdf")})
    assert r.status_code == 200, r.text
    carta = _estado(cl, rid)["cartas"][0]
    assert "período 01/07/2026 a 31/07/2026" in carta["corpo"]
    montar = {"numero_oficio": "405", **{k: carta[k] for k in ("data", "destinatario", "ac", "referencia", "assunto", "vocativo", "corpo")}}
    assert cl.post(f"/api/medicoes/{rid}/cartas/reajuste/montar", json=montar).status_code == 200
    _corrigir_periodo(cl, mid)
    assert "período 16/06/2026 a 15/07/2026" in _estado(cl, rid)["cartas"][0]["corpo"]
    assert "carta_periodo" in [p["codigo"] for p in _previa(cl, rid).json()["pendencias"]]
    c = db.get_conn()
    try:
        v = planilha_envio._vigente(c, rid)
        assert (v["periodo_inicio"], v["periodo_fim"]) == ("2026-06-16", "2026-07-15")
        assert medicao_planilhas.periodos(c, [mid, rid]) == {mid: ("2026-06-16", "2026-07-15"), rid: ("2026-06-16", "2026-07-15")}
    finally:
        c.close()


def test_periodo_proprio_do_reajuste_nao_acompanha_a_principal(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]
    _corrigir_periodo(cl, rid, "2026-07-10", "2026-07-20")
    _corrigir_periodo(cl, mid)
    c = db.get_conn()
    try:
        assert medicao_planilhas.periodos(c, [rid]) == {rid: ("2026-07-10", "2026-07-20")}
    finally:
        c.close()


def test_periodo_corrigido_na_revisao_vale_para_a_medicao_seguinte(api):
    """A sugestao, a anterior da tela e o aviso de dias pulados partem da versao mais nova da planilha."""
    cl, aplicar = api
    cid, mid = _principal(cl, aplicar, carta_medicao=_carta())
    _corrigir_periodo(cl, mid)
    c = db.get_conn()
    try:
        s = medicao_planilhas.sugestao(c, cid, "execucao")
        assert (s["numero"], s["periodo_inicio"], s["periodo_fim"]) == (5, "2026-07-16", "2026-08-31")
        assert (s["anterior"]["periodo_inicio"], s["anterior"]["periodo_fim"]) == ("2026-06-16", "2026-07-15")
        assert medicao_planilhas.avisos(c, cid, "execucao", 5, "2026-08", "2026-07-16") == []
        assert "terminou em 15/07/2026" in medicao_planilhas.avisos(c, cid, "execucao", 5, "2026-08", "2026-08-01")[0]
    finally:
        c.close()


def test_reajuste_negativo_e_recusado_sem_gravar(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    r = _atrasado(cl, mid, valor="-500,00")
    assert r.status_code == 422 and "negativo" in r.json()["detail"]
    assert _linhas("SELECT id FROM medicoes WHERE tipo='reajuste'") == []


def test_recusa_antes_de_a_planilha_da_principal_sair(api):
    cl, aplicar = api
    cid = aplicar(carta_medicao=_carta())
    _regra_ativa(cid)
    mid = _medicao(cl, cid)
    r = _atrasado(cl, mid)
    assert r.status_code == 422 and "ainda não foi enviada" in r.json()["detail"]
    assert _linhas("SELECT id FROM medicoes WHERE tipo='reajuste'") == []


def test_recusa_o_segundo_e_o_que_parte_de_um_reajuste(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]
    r = _atrasado(cl, mid)
    assert r.status_code == 422 and "já está com planilha/carta gerada" in r.json()["detail"]
    r = _atrasado(cl, rid)
    assert r.status_code == 422 and "execução ou de projeto" in r.json()["detail"]
    assert len(_linhas("SELECT id FROM medicao_planilhas WHERE medicao_id=?", rid)) == 1


def test_a_prevista_do_reajuste_recebe_a_planilha(api):
    cl, aplicar = api
    cid, mid = _principal(cl, aplicar, carta_medicao=_carta())
    c = db.get_conn()
    prevista = medicoes.criar(c, 1, {"contrato_id": cid, "numero": 4, "tipo": "reajuste", "competencia": "2026-07"})
    c.commit(); c.close()
    r = _atrasado(cl, mid)
    assert r.status_code == 201, r.text
    assert r.json()["medicao_id"] == prevista
    assert len(_linhas("SELECT id FROM medicoes WHERE tipo='reajuste'")) == 1


def test_carta_do_reajuste_montada_vai_num_email_so_dele(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]
    pv = _previa(cl, rid)
    assert pv.status_code == 422 and "Monte a carta do reajuste" in pv.json()["detail"]
    r = cl.post(f"/api/medicoes/{rid}/planilha-arquivos", data={"tipo": "reajuste_pdf"},
                files={"arquivo": _pdf("planilha de reajuste", "reajuste.pdf")})
    assert r.status_code == 200, r.text
    carta = _estado(cl, rid)["cartas"][0]
    r = cl.post(f"/api/medicoes/{rid}/cartas/reajuste/montar", json={
        "numero_oficio": "405", **{k: carta[k] for k in ("data", "destinatario", "ac", "referencia", "assunto",
                                                         "vocativo", "corpo")}})
    assert r.status_code == 200, r.text
    assert r.json()["faltam"] == [] and r.json()["paginas"] == 2
    pv = _previa(cl, rid).json()
    nomes = [a["nome"] for a in pv["anexos"]]
    assert nomes[0] == "CT-405-LT-2026 - Obra SINFRA - Reajuste da 04ª Medição (07.2026).pdf"
    assert nomes[1] == "Planilha de reajuste - Obra SINFRA - Reajuste da 04ª Medição (07.2026).zip" and len(nomes) == 2
    r = cl.post(f"/api/medicoes/{rid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    (m,) = _linhas("SELECT estado, planilha_envio_origem FROM medicoes WHERE id=?", rid)
    assert m == {"estado": "planilha_enviada", "planilha_envio_origem": "sistema"}
    # a principal segue como estava
    assert _linhas("SELECT estado FROM medicoes WHERE id=?", mid) == [{"estado": "planilha_enviada"}]


@pytest.mark.parametrize("carta_medicao", [None, {"reajuste": "junto", "textos": {
    k: TEXTOS[k] for k in ("medicao", "medicao_reajuste")}}], ids=["sem_texto", "junto_sem_texto_do_reajuste"])
def test_sem_texto_do_reajuste_a_carta_pronta_vai_no_envio(api, carta_medicao):
    cl, aplicar = api
    contrato = {"carta_medicao": carta_medicao} if carta_medicao else {}
    _, mid = _principal(cl, aplicar, **contrato)
    rid = _atrasado(cl, mid).json()["medicao_id"]
    e = _estado(cl, rid)
    assert not e["cadastrado"] and e["cartas"] == [] and e["arquivos"] == []
    pronta = _assinar(_pdf_com_texto("carta do reajuste assinada"))
    r = cl.post(f"/api/medicoes/{rid}/cartas/pronta", files={"arquivo": ("pronta.pdf", pronta, "application/pdf")})
    assert r.status_code == 200, r.text
    pv = cl.post(f"/api/medicoes/{rid}/envio-planilha/previa", json={"numero_oficio": "406"}).json()
    assert pv["anexos"][0]["nome"] == "CT-406-LT-2026 - Obra SINFRA - Reajuste da 04ª Medição (07.2026).pdf"


def test_dois_registros_simultaneos_gravam_um_reajuste_so(api, monkeypatch):
    """1x201 e 1x422: o segundo, no meio do primeiro, encontra o reajuste ja' com a planilha."""
    import threading

    from app import medicao_planilhas
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    respostas, real = [], medicao_planilhas._gravar_versao

    def no_meio(*a, **kw):
        pid = real(*a, **kw)
        if not respostas:
            respostas.append(None)
            t = threading.Thread(target=lambda: respostas.append(_atrasado(cl, mid)))
            t.start(); t.join(0.5)
            respostas.append(t)
        return pid
    monkeypatch.setattr(medicao_planilhas, "_gravar_versao", no_meio)
    r = _atrasado(cl, mid)
    assert r.status_code == 201, r.text
    respostas[-1].join(30) if isinstance(respostas[-1], threading.Thread) else None
    (outra,) = [x for x in respostas if x is not None and not isinstance(x, threading.Thread)]
    assert outra.status_code in (409, 422)
    assert len(_linhas("SELECT id FROM medicoes WHERE tipo='reajuste'")) == 1
    assert len(_linhas("SELECT p.id FROM medicao_planilhas p JOIN medicoes m ON m.id=p.medicao_id "
                       "WHERE m.tipo='reajuste'")) == 1


def test_a_planilha_do_reajuste_atrasado_se_revisa_como_a_da_medicao(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]
    r = cl.post(f"/api/medicoes/{rid}/planilhas", data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
                                                        "valor": "1.000,00", "motivo": "fiscal corrigiu o índice"},
                files={"planilha": ("reajuste-rev01.xlsx", b"PK\x03\x04rev01" + b"\x00" * 64, XLSX)})
    assert r.status_code == 201, r.text
    assert [v["acumulado_anterior_centavos"] for v in _linhas(
        "SELECT acumulado_anterior_centavos FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao", rid)] == [0, 0]


def test_o_detalhe_do_reajuste_traz_o_pedido_da_medicao_dele(api):
    """A revisao da planilha so' de reajuste se confere contra esse valor; na propria medicao ele nao vem."""
    cl, aplicar = api
    _, mid = _principal(cl, aplicar)
    rid = _atrasado(cl, mid).json()["medicao_id"]
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] and (d["pedido_da_principal_centavos"], d["tipo_da_principal"]) == (None, None)
    r = cl.get(f"/api/medicoes/{rid}").json()
    assert (r["pedido_da_principal_centavos"], r["tipo_da_principal"]) == (d["valor_protocolado_centavos"], "execucao")


def test_a_resposta_do_orgao_na_conversa_do_reajuste_le_o_total_do_reajuste(client_admin, monkeypatch):
    """A planilha de reajuste traz o valor da medicao (a base do calculo): a versao recebida do reajuste nao pode
    pegar esse total."""
    from app import leitor_planilha, respostas_orgao

    class Caixa:
        def planilhas_da_mensagem(self, msg, teto):
            return [("reajuste-rev.xlsx", b"PK\x03\x04resposta" + b"\x00" * 64, None)]
    vazio = {"motivo": None, "arquivo": None, "origem": None, "confirmou": None, "avisos": []}
    monkeypatch.setattr(leitor_planilha, "ler_arquivos", lambda arqs, n, *a: {
        "medicao": {**vazio, "valor_centavos": 9_000_000}, "reajuste": {**vazio, "valor_centavos": 123_456}})
    (lida,) = respostas_orgao._ler_planilhas(Caixa(), {}, 4, "reajuste")
    assert lida["valor_lido_centavos"] == 123_456
    (lida,) = respostas_orgao._ler_planilhas(Caixa(), {}, 4, "execucao")
    assert lida["valor_lido_centavos"] == 9_000_000


def _mtpar(aplicar, estado="protocolada"):
    """A 12ª da obra MT-PAR (sem o passo Planilha e carta), ja' com o protocolo da nota (#1073)."""
    aplicar()
    c = db.get_conn()
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra MTPAR'").fetchone()["id"]
    mid = medicoes.criar(c, 1, {"contrato_id": cid, "numero": 12, "tipo": "execucao", "competencia": "2026-10"})
    c.execute("UPDATE medicoes SET estado=? WHERE id=?", (estado, mid))
    c.commit(); c.close()
    return cid, mid


def test_obra_sem_o_passo_da_planilha_registra_o_reajuste_previsto_sem_planilha(api):
    """Issue #1073: na MT-PAR a carta e' a da nota; o reajuste atrasado e' a medicao de reajuste prevista com o pedido,
    que forma o par com a execucao e segue o boletim, o espelho, a nota e o protocolo dela."""
    cl, aplicar = api
    _, mid = _mtpar(aplicar)
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "6.472,44"})
    assert r.status_code == 201, r.text
    assert r.json()["estado"] == "prevista" and r.json()["versao"] is None
    rid = r.json()["medicao_id"]
    (m,) = _linhas("SELECT * FROM medicoes WHERE id=?", rid)
    assert (m["tipo"], m["numero"], m["competencia"], m["estado"]) == ("reajuste", 12, "2026-10", "prevista")
    assert m["valor_protocolado_centavos"] == 647244 and m["valor_protocolado_origem"] == "manual"
    assert _linhas("SELECT id FROM medicao_planilhas WHERE medicao_id=?", rid) == []
    c = db.get_conn()
    try:
        principal = dict(c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
        assert medicoes.outra_metade(c, principal)["id"] == rid
    finally:
        c.close()
    (ev,) = _linhas("SELECT depois FROM audit_log WHERE acao='medicao.reajuste_atrasado' AND entidade_id=?", rid)
    assert f'"medicao_principal_id": {mid}' in ev["depois"]
    # de novo, com a prevista ainda sem nada andado: corrige o pedido dela, sem outra medicao
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "6.400,00"})
    assert r.status_code == 201 and r.json()["medicao_id"] == rid
    assert _linhas("SELECT valor_protocolado_centavos v FROM medicoes WHERE tipo='reajuste'") == [{"v": 640000}]
    # depois que o reajuste andou (o boletim), ja' nao
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='boletim_recebido' WHERE id=?", (rid,))
    c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "1,00"})
    assert r.status_code == 422 and "já está" in r.json()["detail"]


def test_obra_sem_o_passo_recusa_a_planilha_e_a_principal_ainda_prevista(api):
    cl, aplicar = api
    _, mid = _mtpar(aplicar)
    r = _atrasado(cl, mid)
    assert r.status_code == 422 and "entra sem planilha" in r.json()["detail"]
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='prevista' WHERE id=?", (mid,))
    c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "6.472,44"})
    assert r.status_code == 422 and "entra junto dela, no espelho" in r.json()["detail"]
    assert _linhas("SELECT id FROM medicoes WHERE tipo='reajuste'") == []


def test_obra_sem_o_passo_recusa_o_reajuste_negativo(api):
    cl, aplicar = api
    _, mid = _mtpar(aplicar)
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "-100,00"})
    assert r.status_code == 422 and "negativo" in r.json()["detail"]
    assert _linhas("SELECT id FROM medicoes WHERE tipo='reajuste'") == []


def test_obra_com_o_passo_exige_a_planilha(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    r = cl.post(f"/api/medicoes/{mid}/reajuste-atrasado", data={"valor": "1.234,56"})
    assert r.status_code == 422 and "Anexe a planilha de reajuste" in r.json()["detail"]


def test_recusa_o_reajuste_que_ja_foi_com_a_planilha_da_principal(api):
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    c = db.get_conn()
    v = c.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=?", (mid,)).fetchone()["id"]
    c.execute("INSERT INTO medicao_planilha_arquivos (medicao_id, tipo, planilha_id, nome, arquivo, sha256, tamanho, "
              "usuario_id) VALUES (?,'reajuste_xlsx',?,'reajuste.xlsx','planilhas/x.xlsx',?,10,1)", (mid, v, "c" * 64))
    c.commit(); c.close()
    r = _atrasado(cl, mid)
    assert r.status_code == 422 and "já foi ao órgão com a planilha/carta dela" in r.json()["detail"]


def test_o_reajuste_so_na_revisao_descartada_ainda_e_atrasado(api):
    """A planilha de reajuste foi anexada a uma revisao que se descartou: ela nao foi ao orgao, e o registro continua aberto."""
    from tests.test_cartas_montadas import _revisar, _xlsx
    cl, aplicar = api
    _, mid = _principal(cl, aplicar, carta_medicao=_carta())
    c = db.get_conn()
    cid = c.execute("SELECT contrato_id FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
    medicoes.criar(c, 1, {"contrato_id": cid, "numero": 4, "tipo": "reajuste", "competencia": "2026-07"})
    c.commit(); c.close()
    assert _revisar(cl, mid).status_code == 201
    r = cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "reajuste_xlsx"}, files={"arquivo": _xlsx()})
    assert r.status_code == 200, r.text
    r = cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": 2, "motivo": "o reajuste vai em carta propria"})
    assert r.status_code == 201, r.text
    assert _atrasado(cl, mid).status_code == 201


def test_o_reajuste_atrasado_nao_avisa_periodo_fora_de_ordem(api):
    from app import avisos_medicao
    cl, aplicar = api
    cid, mid = _principal(cl, aplicar, carta_medicao=_carta())
    c = db.get_conn()
    medicoes.criar(c, 1, {"contrato_id": cid, "numero": 3, "tipo": "reajuste", "competencia": "2026-03"})
    c.execute("UPDATE medicoes SET periodo_inicio='2026-03-01', periodo_fim='2026-03-31' WHERE tipo='reajuste'")
    c.commit(); c.close()
    rid = _atrasado(cl, mid).json()["medicao_id"]
    c = db.get_conn()
    try:
        assert avisos_medicao.fora_de_ordem(c, dict(c.execute("SELECT * FROM medicoes WHERE id=?", (rid,)).fetchone())) is None
    finally:
        c.close()


def test_documento_que_vai_na_carta_entra_na_do_reajuste_atrasado(api):
    """O documento de reajuste marcado "vai no oficio" era aceito e nao ia a lugar nenhum: nem na carta, nem no e-mail, nem no
    complemento. A falta dele fica na lista ate' anexar; os da medicao seguem fora desta carta."""
    cl, aplicar = api
    pecas = [{**PECAS[0], "no_oficio": True}, PECAS[1],
             {"tipo": "outro", "rotulo": "Memória de cálculo do reajuste", "exigida": True, "no_oficio": True, "naturezas": ["reajuste"]},
             PECAS[3]]
    _, mid = _principal(cl, lambda **k: aplicar(pecas, **k), carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]
    faltam = lambda: [x["rotulo"] for x in _estado(cl, rid)["cartas"][0]["faltam"]]                              # noqa: E731
    assert faltam() == ["PDF da planilha de reajuste", "Memória de cálculo do reajuste"]
    assert cl.post(f"/api/medicoes/{rid}/envio-planilha/pecas", data={"tipo": "outro"},
                   files={"arquivo": _pdf("memoria do reajuste", "memoria.pdf")}).status_code == 200
    assert cl.post(f"/api/medicoes/{rid}/planilha-arquivos", data={"tipo": "reajuste_pdf"},
                   files={"arquivo": _pdf("planilha de reajuste", "reajuste.pdf")}).status_code == 200
    assert faltam() == []
    m = _montar(cl, rid, papel="reajuste", numero="406")
    assert m.status_code == 200, m.text
    texto = " ".join(_paginas(cl.get(f"/api/medicoes/{rid}/cartas/{m.json()['carta_id']}/montado").content))
    assert "planilha de reajuste" in texto and "memoria do reajuste" in texto


@pytest.mark.parametrize("antes_do_envio", [False, True])
def test_documento_da_carta_do_reajuste_atrasado_anexado_depois_do_envio_sai_no_complemento(api, antes_do_envio):
    """A carta ja' saiu e nao se monta de novo: o documento que ela nao levou sai no complemento, como na da medicao, e uma vez
    so'. O que foi dentro dela nao volta."""
    cl, aplicar = api
    pecas = [{**PECAS[0], "no_oficio": True}, PECAS[1],
             {"tipo": "outro", "rotulo": "Memória de cálculo do reajuste", "exigida": True, "no_oficio": True, "naturezas": ["reajuste"]},
             PECAS[3]]
    _, mid = _principal(cl, lambda **k: aplicar(pecas, **k), carta_medicao=_carta())
    rid = _atrasado(cl, mid).json()["medicao_id"]

    def anexar():
        r = cl.post(f"/api/medicoes/{rid}/envio-planilha/pecas", data={"tipo": "outro"},
                    files={"arquivo": _pdf("memoria do reajuste", "memoria.pdf")})
        assert r.status_code == 200, r.text
    assert cl.post(f"/api/medicoes/{rid}/planilha-arquivos", data={"tipo": "reajuste_pdf"},
                   files={"arquivo": _pdf("planilha de reajuste", "reajuste.pdf")}).status_code == 200
    if antes_do_envio:
        anexar()
    assert _montar(cl, rid, papel="reajuste", numero="406").status_code == 200
    r = cl.post(f"/api/medicoes/{rid}/envio-planilha", json=_corpo(_previa(cl, rid).json()))
    assert r.status_code == 200, r.text
    assert not _complemento(cl, rid)["disponivel"]
    if antes_do_envio:
        return
    anexar()
    assert _complemento(cl, rid) == {"disponivel": True, "documentos": ["memoria.pdf"]}
    r = cl.post(f"/api/medicoes/{rid}/envio-planilha/complemento", json=_corpo_do_complemento(cl, rid))
    assert r.status_code == 200, r.text
    assert not _complemento(cl, rid)["disponivel"]

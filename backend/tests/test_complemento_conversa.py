"""Issue #954 (P14): a planilha revisada e o documento complementar saem como resposta na mesma conversa de e-mail
da medicao, e nao num e-mail novo. O complemento e' um envio proprio, com reserva, e entra na linha do tempo."""
import json
import sqlite3
import threading

import pytest

from app import correio, db, envio_reserva, planilha_envio, tempo
from tests.test_api_planilha_envio import (_corpo, _enviada, _fora, _linha, _medicao, _peca, _planilha, _pronta, _resposta_simulada,
                                           _revisar, _usuario, api)  # noqa: F401 (fixture)
from tests.test_correio import _msg, caixa_com_recado_interno, conferir_que_o_recado_nao_foi
from tests.test_envio_reserva import CorreioFalso, concluir_o_registro, encerrar_o_envio, marca_final_falha, sempre_travado


def _enviados(tmp_path) -> list[dict]:
    return [json.loads(a.read_text(encoding="utf-8")) for a in sorted((tmp_path / "sim" / "enviados").glob("*.json"))]


def _complemento(cl, mid):
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert pv.status_code == 200, pv.text
    pv = pv.json()
    corpo = {k: pv[k] for k in ("para", "copia", "assunto", "corpo")}
    corpo["sugeridos"] = {k: pv[k] for k in ("para", "copia")}
    corpo["anexos_previa"] = [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]]
    return pv, corpo


def _foto(cl, mid, conteudo=b"%PDF-1.4 fotos novas"):
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("fotos.pdf", conteudo, "application/pdf")})
    assert r.status_code == 200, r.text


def test_revisao_enviada_pelo_sistema_sai_na_conversa_do_primeiro_envio(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _revisar(cl, mid, "11.000,00")
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    assert pv["resposta"]["assunto"].startswith("CT-337-LT-2026")
    # decisao do dono (06/12): o assunto anterior com "RE:", para o orgao ver na mesma conversa
    assert pv["assunto"] == "RE: " + pv["resposta"]["assunto"]
    assert any(" - Rev01" in a["nome"] for a in pv["anexos"])
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338"))
    assert r.status_code == 200, r.text
    primeiro, segundo = _enviados(tmp_path)
    assert (primeiro["resposta"], segundo["resposta"]) == (False, True)
    assert segundo["conversa"] == conversa
    assert _linha("SELECT conversa_id FROM envios WHERE id=?", r.json()["envio_id"]) == {"conversa_id": conversa}
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao='medicao.planilha_envio' ORDER BY id DESC")["depois"])
    assert ev["na_conversa"] is True


def test_revisao_da_planilha_enviada_por_fora_abre_conversa_nova(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _peca(cl, mid).status_code == 200
    assert _fora(cl, mid).status_code == 201
    _revisar(cl, mid, "11.000,00")
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    assert pv["resposta"] is None
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338")).status_code == 200
    [unico] = _enviados(tmp_path)
    assert unico["resposta"] is False


@pytest.mark.parametrize("qual", ["planilha", "complemento"])
def test_fiscal_trocado_com_o_email_aberto_pede_nova_conferencia(api, tmp_path, qual):
    """O fiscal trocado no cadastro depois que a janela abriu: o e-mail nao vai ao antigo sem a pessoa ver."""
    cl, cid, _ = api
    velho, novo = "fiscal@exemplo.gov.br", "fiscal.nova@exemplo.gov.br"
    if qual == "planilha":
        mid, pv = _pronta(cl, cid)
        url, corpo, ler = f"/api/medicoes/{mid}/envio-planilha", _corpo(pv), lambda: _corpo(cl.post(
            f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json())
    else:
        mid, _, _ = _enviada(cl, cid)
        _foto(cl, mid)
        url, (pv, corpo), ler = f"/api/medicoes/{mid}/envio-planilha/complemento", _complemento(cl, mid), lambda: _complemento(cl, mid)[1]
    ja = len(_enviados(tmp_path))
    assert velho in pv["para"]
    c = db.get_conn()
    c.execute("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde) VALUES (?, 'Fiscal Nova', ?, '2026-06-01')", (cid, novo))
    c.commit(); c.close()
    r = cl.post(url, json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM", r.text
    assert f"entrou: {novo}; saiu: {velho}" in r.json()["detail"]["mensagem"]
    assert len(_enviados(tmp_path)) == ja
    # a previa pedida de novo ja' traz a troca, e o envio sai
    agora = ler()
    assert novo in agora["para"] and velho not in agora["para"]
    assert cl.post(url, json=agora).status_code == 200
    assert _enviados(tmp_path)[-1]["para"] == agora["para"]


def test_complemento_leva_so_o_documento_novo_em_resposta_na_conversa(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    s = _medicao(cl, mid)["envio_planilha"]
    assert s["complemento"] == {"disponivel": False, "documentos": []}
    assert s["conversa"]["assunto"].startswith("CT-337-LT-2026")
    _foto(cl, mid)
    s = _medicao(cl, mid)["envio_planilha"]
    assert s["complemento"] == {"disponivel": True, "documentos": ["fotos.pdf"]}
    pv, corpo = _complemento(cl, mid)
    assert [a["nome"] for a in pv["anexos"]] == ["fotos.pdf"]
    assert pv["assunto"] == "RE: " + s["conversa"]["assunto"]
    assert "registro fotográfico" in pv["corpo"]
    assert pv["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@exemplo.gov.br"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200, r.text
    assert r.json()["na_conversa"] is True
    ultimo = _enviados(tmp_path)[-1]
    assert (ultimo["resposta"], ultimo["conversa"]) == (True, conversa)
    assert [a["nome"] for a in ultimo["anexos"]] == ["fotos.pdf"]
    # enviado, o documento deixa de ser novo; o complemento entra na linha do tempo
    d = _medicao(cl, mid)
    assert d["envio_planilha"]["complemento"] == {"disponivel": False, "documentos": []}
    assert any(e["texto"].startswith("Complemento enviado na mesma conversa em ") and "(fotos.pdf)" in e["texto"]
               for e in d["edicoes_valor"])
    assert _linha("SELECT 1 AS ok FROM envio_medicoes WHERE envio_id=? AND medicao_id=?",
                  r.json()["envio_id"], mid) == {"ok": 1}
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and r.json()["detail"] == "Nenhum documento novo para enviar"


@pytest.mark.parametrize("fluxo", ["revisao", "complemento"])
def test_o_recado_de_um_colega_na_conversa_nao_vai_citado_ao_orgao(api, tmp_path, monkeypatch, fluxo):
    """A pessoa encaminhou o pedido do orgao a um colega e ele respondeu, tudo na mesma conversa do Outlook."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    graph_falso = caixa_com_recado_interno(monkeypatch, tmp_path, conversa,
                                           _linha("SELECT mensagem_id FROM envios WHERE id=?", eid)["mensagem_id"])
    if fluxo == "revisao":
        _revisar(cl, mid, "11.000,00")
        pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
        r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338"))
    else:
        _foto(cl, mid)
        _, corpo = _complemento(cl, mid)
        r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200 and r.json()["na_conversa"] is True, r.text
    conferir_que_o_recado_nao_foi(graph_falso)


@pytest.mark.parametrize("na_conversa", [True, False])
def test_a_resposta_mandada_antes_de_so_citar_o_sistema_nao_e_respondida(api, tmp_path, monkeypatch, na_conversa):
    """O complemento registrado sem a `reserva` na auditoria e' de antes de a resposta citar so' o e-mail do sistema: o
    corpo dele em Enviados pode trazer outra mensagem, tambem quando o assunto trocado abriu outra conversa
    (`na_conversa: false`). Na conversa do primeiro e-mail, que nao cita ninguem, o seguinte responde a ele; na outra,
    sai como e-mail novo."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    graph_falso = caixa_com_recado_interno(monkeypatch, tmp_path, conversa,
                                           _linha("SELECT mensagem_id FROM envios WHERE id=?", eid)["mensagem_id"])
    dele = conversa if na_conversa else "CONVERSA-NOVA"
    conn = db.get_conn()
    antigo = correio.registrar_envio(conn, 1, planilha_envio.TIPO_COMPLEMENTO, "maria@l.com",
                                     ["protocolo@orgao-a.exemplo.com.br"], [], "RE: x", "<antigo@x>", [],
                                     conversa_id=dele, na_conversa=na_conversa)
    conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (antigo, mid))
    conn.commit()
    conn.close()
    graph_falso.mensagens.append(_msg("ANTIGO", "2026-11-20T09:00:00Z", "maria@l.com",
                                      "Segue o complemento.<div>Recado interno.</div>", dele, "<antigo@x>"))
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200, r.text
    assert not any("Recado interno." in json.dumps(c) for c in graph_falso.corpos)
    assert r.json()["na_conversa"] is na_conversa
    if na_conversa:
        conferir_que_o_recado_nao_foi(graph_falso)
    else:
        assert not any(u.endswith("/createReplyAll") for _, u, *_ in graph_falso.chamadas)


def test_o_mesmo_arquivo_anexado_de_novo_nao_e_documento_novo(api):
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    assert _peca(cl, mid).status_code == 200            # o mesmo boletim que ja' foi com a planilha
    assert _medicao(cl, mid)["envio_planilha"]["complemento"]["disponivel"] is False


def test_complemento_antes_do_envio_da_planilha_ou_com_revisao_pendente_recusa(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _foto(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and "depois do envio da planilha/carta" in r.json()["detail"]
    mid2, _, _ = _enviada(cl, cid, numero=2)
    _foto(cl, mid2)
    _revisar(cl, mid2, "11.000,00")
    r = cl.post(f"/api/medicoes/{mid2}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and r.json()["detail"] == "A versão 2 ainda não foi enviada: os documentos novos vão com ela"


def test_complemento_da_planilha_enviada_por_fora_recusa(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid).status_code == 201
    _foto(cl, mid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and "não foi enviada pelo sistema" in r.json()["detail"]


def test_complemento_depois_de_revisao_enviada_por_fora_recusa(api):
    """v1 pelo sistema, v2 registrada por fora: o documento anexado no meio pode ter ido com a v2."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _revisar(cl, mid, "11.000,00")
    r = _fora(cl, mid, numero_oficio="338/2026", enviado_em=tempo.hoje_local().isoformat())
    assert r.status_code == 201, r.text
    assert _medicao(cl, mid)["envio_planilha"]["complemento"]["disponivel"] is False
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and "enviada por fora do sistema" in r.json()["detail"]


def test_revisao_fora_da_conversa_diz_e_mail_novo_na_resposta_e_na_linha_do_tempo(api, monkeypatch):
    """A conversa nao esta' na caixa de quem envia (ou o Exchange abriu outra): a revisao sai como e-mail novo, e a
    tela e o historico dizem isso."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _revisar(cl, mid, "11.000,00")
    monkeypatch.setattr(correio.CorreioSimulado, "responder",
                        lambda self, conversa_id, *a, **kw: self.enviar(*a, **kw))
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338"))
    assert r.status_code == 200, r.text
    assert r.json()["na_conversa"] is False
    textos = [e["texto"] for e in _medicao(cl, mid)["edicoes_valor"]]
    assert any(t.startswith("Versão 2 da planilha/carta enviada pelo sistema") and "em e-mail novo" in t for t in textos)
    assert not any(t.startswith("Planilha/carta enviada") and "conversa" in t for t in textos)


def test_dois_complementos_simultaneos_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409: o segundo POST chega com o e-mail do primeiro ainda saindo."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    respostas = []

    def segundo_clique():
        t = threading.Thread(target=lambda: respostas.append(
            cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)))
        t.start(); t.join()

    falso = CorreioFalso(no_meio=segundo_clique)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409]
    assert respostas[0].json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    assert len(falso.enviados) == 1
    depois = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert depois.status_code == 422 and depois.json()["detail"] == "Nenhum documento novo para enviar"
    assert len(falso.enviados) == 1


def test_complemento_que_falha_antes_do_email_destrava_e_nao_registra(api, monkeypatch):
    from app import graph
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.ErroGraph("Graph fora")))
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 422
    assert _linha("SELECT envio_reservado_em, envio_id FROM medicao_complemento_envios WHERE medicao_id=?", mid) == \
        {"envio_reservado_em": None, "envio_id": None}
    assert _medicao(cl, mid)["envio_planilha"]["complemento"]["disponivel"] is True


def test_documento_trocado_depois_da_previa_recusa_o_complemento(api):
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    _foto(cl, mid, b"%PDF-1.4 outras fotos")
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"


def test_complemento_de_outra_pessoa_na_conversa_nao_vira_resposta_do_orgao(api, tmp_path):
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    c = __import__("app.db", fromlist=["db"]).get_conn()
    c.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, conversa_id) "
              "VALUES ('planilha_complemento', 1, 'engenharia@lotufo.com', '[]', '[]', 'RE: x', ?)", (conversa,))
    c.commit(); c.close()
    _resposta_simulada(tmp_path, conversa, nome="001", de="engenharia@lotufo.com", texto="segue complemento")
    _resposta_simulada(tmp_path, conversa, nome="002")
    novas = cl.post("/api/correio/respostas/ler").json()["novas"]
    assert [x["remetente"] for x in novas] == ["fiscal@orgao-a.exemplo.com.br"]


def test_complemento_que_sai_e_nao_se_registra_segura_a_reserva(api, monkeypatch):
    """O e-mail saiu e o banco nao gravou: a reserva fica (o proximo clique mandaria outro e-mail)."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)

    def nao_grava(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    original = correio.registrar_envio
    monkeypatch.setattr(correio, "registrar_envio", nao_grava)
    monkeypatch.setattr(correio.time, "sleep", lambda s: None)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code >= 500 or r.status_code == 409
    linha = _linha("SELECT envio_reservado_em, envio_id FROM medicao_complemento_envios WHERE medicao_id=?", mid)
    assert linha["envio_reservado_em"] is not None and linha["envio_id"] is None
    monkeypatch.setattr(correio, "registrar_envio", original)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"


def test_complemento_preso_trava_as_pecas_e_se_libera_pela_rota_de_envios(api):
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    c = db.get_conn()
    c.execute("INSERT INTO medicao_complemento_envios (medicao_id, envio_reservado_em, envio_reservado_por) "
              "VALUES (?,datetime('now','-30 minutes'),?)", (mid, _usuario()["id"]))
    c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    # com o complemento saindo (ou preso), as pecas nao mudam
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("outra.pdf", b"%PDF-1.4 outra", "application/pdf")})
    assert r.status_code == 409
    reserva = _medicao(cl, mid)["envio_planilha"]["reserva"]
    assert reserva["tabela"] == "medicao_complemento_envios"
    r = cl.post("/api/envios/liberar", json={"tabela": "medicao_complemento_envios", "id": reserva["id"],
                                             "justificativa": "conferi os Enviados e não saiu", "conferi_enviados": True})
    assert r.status_code == 200, r.text
    assert _linha("SELECT entidade, entidade_id FROM audit_log WHERE acao='envio.liberar' ORDER BY id DESC LIMIT 1") \
        == {"entidade": "medicao", "entidade_id": str(mid)}
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 200


@pytest.mark.parametrize("como", ["sem_registro", "sem_confirmacao"])
def test_complemento_achado_nos_enviados_se_encerra_e_o_documento_nao_volta(api, monkeypatch, como):
    """O complemento nao tem registro de envio externo: a mensagem manda encerrar, e o que ele levou conta como enviado."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    with monkeypatch.context() as mp:
        if como == "sem_registro":
            mp.setattr(correio, "registrar_envio", sempre_travado)
            mp.setattr(correio.time, "sleep", lambda s: None)
        else:
            mp.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, "x", [])))
        r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 500 and "encerre o envio no aviso do envio retido" in r.json()["detail"], r.text
    assert "externo" not in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo)
    assert r.status_code == 409 and "se saiu, encerre o envio" in r.json()["detail"]["mensagem"]
    reserva = _medicao(cl, mid)["envio_planilha"]["reserva"]
    assert reserva["saida"] == "encerrar"
    evento = encerrar_o_envio(cl, reserva["tabela"], reserva["id"])
    assert [d["nome"] for d in evento["documentos"]] == ["fotos.pdf"]
    d = _medicao(cl, mid)
    assert d["envio_planilha"]["reserva"] is None
    assert d["envio_planilha"]["complemento"] == {"disponivel": False, "documentos": []}
    assert any(e["texto"].startswith("Complemento enviado em ") and "(fotos.pdf)" in e["texto"] for e in d["edicoes_valor"])
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 422
    # o documento anexado depois sai no complemento seguinte, sozinho
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("outras.pdf", b"%PDF-1.4 outras", "application/pdf")})
    assert r.status_code == 200, r.text
    pv, corpo = _complemento(cl, mid)
    assert [a["nome"] for a in pv["anexos"]] == ["outras.pdf"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 200


def test_reserva_do_complemento_recusa_a_medicao_que_saiu_de_planilha_enviada(api):
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    c = db.get_conn()
    c.execute("INSERT INTO medicao_complemento_envios (medicao_id) VALUES (?)", (mid,))
    rid = c.execute("SELECT id FROM medicao_complemento_envios WHERE medicao_id=?", (mid,)).fetchone()[0]
    c.execute("UPDATE medicoes SET estado='boletim_recebido' WHERE id=?", (mid,))
    c.commit()
    try:
        with pytest.raises(ValueError):
            envio_reserva.reservar(c, "medicao_complemento_envios", rid, _usuario()["id"])
    finally:
        c.close()


def test_complemento_nao_responde_na_conversa_de_um_envio_de_teste(api):
    """O envio redirecionado (teste em producao) nao foi ao orgao: a conversa dele nao conta."""
    cl, cid, _ = api
    mid, eid, _ = _enviada(cl, cid)
    c = db.get_conn()
    c.execute("UPDATE audit_log SET depois=json_set(depois, '$.redirecionado_para', 'teste@lotufo.com') "
              "WHERE acao='correio.envio' AND entidade='envio' AND entidade_id=?", (str(eid),))
    c.commit(); c.close()
    assert _medicao(cl, mid)["envio_planilha"]["conversa"] is None
    # e o boletim que so' foi ao endereco de teste continua sem ter ido ao orgao
    assert _peca(cl, mid).status_code == 200
    assert _medicao(cl, mid)["envio_planilha"]["complemento"]["documentos"] != []


def test_assunto_de_resposta_leva_um_re_so():
    from app import planilha_envio
    assert planilha_envio.assunto_de_resposta("Protocolo 337") == "RE: Protocolo 337"
    assert planilha_envio.assunto_de_resposta("RE: RES: Fwd: Protocolo 337") == "RE: Protocolo 337"
    assert planilha_envio.assunto_de_resposta("re:Protocolo RE: 337") == "RE: Protocolo RE: 337"


def test_revisao_depois_do_complemento_nao_repete_o_re(api):
    """O ultimo e-mail da medicao e' o complemento ("RE: ..."): a revisao responde nele com um "RE:" so'."""
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 200
    _revisar(cl, mid, "11.000,00")
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    assert pv["resposta"]["assunto"].startswith("RE: CT-337-LT-2026")
    assert pv["assunto"] == pv["resposta"]["assunto"] and not pv["assunto"].startswith("RE: RE:")


def test_complemento_que_saiu_sem_a_marca_final_conclui_o_registro(api, monkeypatch, tmp_path):
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _, corpo = _complemento(cl, mid)
    marca_final_falha(monkeypatch)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 500
    s = _medicao(cl, mid)["envio_planilha"]["reserva"]
    assert s["tabela"] == "medicao_complemento_envios" and "Este e-mail já saiu" in s["ja_saiu"]
    concluir_o_registro(cl, s["tabela"], s["id"])
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao=?", planilha_envio.COMPLEMENTO)["depois"])
    assert ev["documentos"] == [a["nome"] for a in corpo["anexos_previa"]] and ev["na_conversa"] is True
    # o documento ja' foi: nao ha' outro complemento a mandar
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento/previa")
    assert r.status_code == 422 and r.json()["detail"] == "Nenhum documento novo para enviar"
    assert len(_enviados(tmp_path)) == 2

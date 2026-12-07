"""Classificacao da resposta do orgao com um clique e o pedido aberto na fila (issue #957, P13)."""
from app import db, fila_medicoes, respostas_orgao
from tests.test_api_planilha_envio import _enviada, _linha, _planilha, _resposta_simulada, api  # noqa: F401
from tests.test_respostas_servidor import _envio_da_medicao, _rodada

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"


def _respondida(cl, cid, tmp_path, **kw):
    mid, eid, conversa = _enviada(cl, cid, **kw)
    c = db.get_conn()       # o envio veio antes da resposta
    c.execute("UPDATE envios SET enviado_em='2026-11-09 10:00:00' WHERE id=?", (eid,)); c.commit(); c.close()
    _resposta_simulada(tmp_path, conversa, recebida_em="2026-11-10T14:00:00Z")
    assert _rodada() == 1
    rid = _linha("SELECT MAX(id) AS id FROM medicao_respostas_orgao")["id"]
    return mid, rid


def _classificar(cl, mid, rid, classificacao, texto=None, arquivo=None):
    data = {"classificacao": classificacao, **({"texto": texto} if texto is not None else {})}
    files = {"arquivo": arquivo} if arquivo else None
    return cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/classificacao", data=data, files=files)


def _com_quem(cl, mid):
    linhas = [x for g in cl.get("/api/medicoes/lista").json()["grupos"] for x in g["linhas"] if mid in x["medicao_ids"]]
    return [(x["com_quem"], x["acao"]) for x in linhas]


def test_classificar_com_um_clique_grava_mostra_e_audita(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    (antes,) = cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()
    assert (antes["classificacao"], antes["pedido_aberto"], antes["envio_tipo"], antes["arquivos"]) == \
        (None, False, "planilha", [])
    r = _classificar(cl, mid, rid, "aprovou")
    assert r.status_code == 200, r.text
    x = r.json()
    nome = _linha("SELECT nome FROM usuarios WHERE id=1")["nome"]
    assert (x["id"], x["classificacao"], x["classificacao_texto"], x["classificada_por"], x["pedido_aberto"]) == \
        (rid, "aprovou", None, nome, False)
    assert x["classificada_em"]
    # trocar vale: a ultima fica, e cada troca entra na auditoria com a anterior
    assert _classificar(cl, mid, rid, "nada_a_fazer").json()["classificacao"] == "nada_a_fazer"
    trocas = [r["antes"] for r in db.get_conn().execute(
        "SELECT antes FROM audit_log WHERE acao='medicao.resposta_classificada' ORDER BY id")]
    assert len(trocas) == 2 and '"aprovou"' in trocas[1]


def test_escolha_invalida_ou_resposta_de_outra_medicao_e_recusada(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    outra = _planilha(cl, cid, numero=2)
    assert _classificar(cl, mid, rid, "adivinhou").status_code == 422
    assert _classificar(cl, outra, rid, "aprovou").status_code == 404
    assert _classificar(cl, mid, rid, "aprovou", texto="sem texto fora de Outros").status_code == 422
    assert _classificar(cl, mid, rid, "outros").status_code == 422          # Outros pede texto ou arquivo
    assert _classificar(cl, mid, rid, "outros", texto="x" * 2001).status_code == 422
    assert _linha("SELECT classificacao FROM medicao_respostas_orgao WHERE id=?", rid)["classificacao"] is None


def test_outros_guarda_texto_e_documento_e_o_documento_se_baixa(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    r = _classificar(cl, mid, rid, "outros", texto="O fiscal pediu reunião na obra.",
                     arquivo=("ata.pdf", PDF, "application/pdf"))
    assert r.status_code == 200, r.text
    x = r.json()
    assert x["classificacao_texto"] == "O fiscal pediu reunião na obra."
    (a,) = x["arquivos"]
    assert a["nome"] == "ata.pdf"
    b = cl.get(f"/api/medicoes/{mid}/respostas-orgao/arquivos/{a['id']}")
    assert b.status_code == 200 and b.content == PDF
    outra = _planilha(cl, cid, numero=2)
    assert cl.get(f"/api/medicoes/{outra}/respostas-orgao/arquivos/{a['id']}").status_code == 404
    # arquivo que nao e' PDF nem planilha e' recusado antes de gravar
    assert _classificar(cl, mid, rid, "outros", arquivo=("x.exe", b"MZ", "application/octet-stream")).status_code == 415


def test_pedido_aberto_poe_a_medicao_com_a_lotufo_ate_o_proximo_envio(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    assert _com_quem(cl, mid) == [("orgao", None)]
    assert _classificar(cl, mid, rid, "pediu_documento").json()["pedido_aberto"] is True
    assert _com_quem(cl, mid) == [("lotufo", "atender_pedido")]
    (faixa,) = cl.get(f"/api/medicoes/andamento?contrato_id={cid}").json()
    assert (faixa["com_quem"], faixa["acao"]) == ("lotufo", "atender_pedido")    # a pagina da medicao diz o mesmo
    # trocar a classificacao fecha o pedido
    _classificar(cl, mid, rid, "nada_a_fazer")
    assert _com_quem(cl, mid) == [("orgao", None)]
    # o proximo envio do sistema naquela medicao, depois da resposta, tambem fecha
    _classificar(cl, mid, rid, "pediu_revisao")
    assert _com_quem(cl, mid) == [("lotufo", "atender_pedido")]
    _envio_da_medicao("espelho", "conversa-depois", mid)
    assert _com_quem(cl, mid) == [("orgao", None)]
    assert respostas_orgao.pedidos_abertos(db.get_conn()) == {}


def test_envio_anterior_a_resposta_nao_fecha_o_pedido(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    c = db.get_conn()
    c.execute("UPDATE envios SET enviado_em='2026-11-09 10:00:00'"); c.commit(); c.close()
    _classificar(cl, mid, rid, "pediu_documento")
    assert set(respostas_orgao.pedidos_abertos(db.get_conn())) == {mid}


def test_pedido_na_nota_de_duas_medicoes_vale_para_as_duas_e_volta_a_fila_no_pagamento(api, tmp_path):
    cl, cid, _ = api
    m1, m2 = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='protocolada', competencia='2026-11' WHERE id IN (?,?)", (m1, m2))
    c.commit(); c.close()
    _envio_da_medicao("protocolo", "conversa-nota-2", m1, m2)
    c = db.get_conn()
    c.execute("UPDATE envios SET enviado_em='2026-11-09 10:00:00'"); c.commit(); c.close()
    _resposta_simulada(tmp_path, "conversa-nota-2", recebida_em="2026-11-10T14:00:00Z", texto="Falta a certidão.")
    assert _rodada() == 1
    rid = _linha("SELECT id FROM medicao_respostas_orgao")["id"]
    assert _com_quem(cl, m1) == [] and _com_quem(cl, m2) == []          # no Pagamento, fora da fila
    assert _classificar(cl, m2, rid, "pediu_documento").status_code == 200
    assert set(fila_medicoes.pedidos(db.get_conn())) == {m1, m2}
    assert _com_quem(cl, m1) == [("lotufo", "atender_pedido")]
    assert _com_quem(cl, m2) == [("lotufo", "atender_pedido")]

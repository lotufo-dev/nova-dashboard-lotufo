"""Issue #1017: o pedido do orgao depois da nota se atende sem trocar a classificacao. "Responder com documento" sai
pelo sistema na conversa da nota; "Respondi por fora" e a mensagem mandada pelo Outlook na conversa lida (decisao do
dono de 16/12/2026: qualquer mensagem) fecham o pedido; "Reabrir" o devolve. Tudo entra na linha do tempo."""
import json
import threading

import pytest

from app import arquivos, correio, db, falhas_envio, graph, registro_envios, respostas_orgao, sino
from tests.test_api_planilha_envio import _linha, _medicao, _planilha, _resposta_simulada, api  # noqa: F401 (fixture)
from tests.test_classificacao_resposta import _classificar, _com_quem, _respondida
from tests.test_correio import caixa_com_recado_interno, conferir_que_o_recado_nao_foi
from tests.test_envio_reserva import CorreioFalso, concluir_o_registro, encerrar_o_envio, marca_final_falha
from tests.test_respostas_servidor import _envio_da_medicao, _rodada

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"
CONVERSA = "conversa-nota-1017"


def _sql(sql, *args):
    c = db.get_conn()
    try:
        c.execute(sql, args)
        c.commit()
    finally:
        c.close()


def _pedido_na_nota(cl, cid, tmp_path, duas=False, classificacao="pediu_documento"):
    """Medicao(oes) no Pagamento, com o e-mail da nota enviado pelo sistema e o orgao pedindo documento nele."""
    m1 = _planilha(cl, cid, numero=1)
    ms = [m1, _planilha(cl, cid, numero=2)] if duas else [m1]
    for m in ms:
        _sql("UPDATE medicoes SET estado='protocolada', competencia='2026-11' WHERE id=?", m)
    eid = _envio_da_medicao("protocolo", CONVERSA, *ms)
    _sql("UPDATE envios SET enviado_em='2026-11-09 10:00:00', para=?, copia=?, assunto=? WHERE id=?",
         json.dumps(["protocolo@orgao-a.exemplo.com.br"]), json.dumps(["engenharia@lotufo.com"]),
         "Nota fiscal - 1ª medição", eid)
    # o e-mail da nota no simulador: a resposta sai nessa conversa
    pasta = tmp_path / "sim" / "enviados"
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / "00-nota.json").write_text(json.dumps({"conversa": CONVERSA}), encoding="utf-8")
    _resposta_simulada(tmp_path, CONVERSA, recebida_em="2026-11-10T14:00:00Z", texto="Falta a CNO.")
    assert _rodada() == 1
    rid = _linha("SELECT MAX(id) AS id FROM medicao_respostas_orgao")["id"]
    assert _classificar(cl, m1, rid, classificacao).status_code == 200
    return ms, rid


def _resposta(cl, mid, rid):
    return next(x for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json() if x["id"] == rid)


def _anexar(cl, mid, rid, nome="CNO.pdf", conteudo=PDF):
    return cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/arquivos",
                   files={"arquivo": (nome, conteudo, "application/pdf")})


def _previa(cl, mid, rid, documentos=()):
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/previa", json={"documentos": list(documentos)})
    assert r.status_code == 200, r.text
    pv = r.json()
    corpo = {"documentos": list(documentos), **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
             "anexos_previa": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]]}
    return pv, corpo


def _textos(cl, mid):
    return [e["texto"] for e in _medicao(cl, mid)["edicoes_valor"]]


def test_responder_com_documento_sai_na_conversa_da_nota_e_fecha_o_pedido_nas_duas_medicoes(api, tmp_path):
    cl, cid, _ = api
    (m1, m2), rid = _pedido_na_nota(cl, cid, tmp_path, duas=True)
    x = _resposta(cl, m1, rid)
    assert (x["pedido_aberto"], x["responde_pelo_sistema"], x["atendimento"]) == (True, True, None)
    assert _com_quem(cl, m1) == [("lotufo", "atender_pedido")]
    # o comprovante do CNO da obra entra na escolha
    rel, _ = arquivos.gravar_bytes("obras", PDF + b"cno", "pdf")
    _sql("UPDATE contratos SET cno_arquivo=? WHERE id=?", rel, cid)
    s = cl.get(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta").json()
    assert s["recusa"] is None and s["arquivos"] == [] and s["reserva"] is None
    assert [d["chave"] for d in s["documentos_da_obra"]][:1] == ["cno"]
    # sem documento nenhum, a previa recusa
    r = cl.post(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta/previa", json={"documentos": []})
    assert r.status_code == 422 and "Anexe o documento" in r.json()["detail"]
    assert _anexar(cl, m1, rid, "Planilha CNO.pdf").status_code == 200
    pv, corpo = _previa(cl, m1, rid, ["cno"])
    assert pv["assunto"] == "RE: Nota fiscal - 1ª medição"
    # os destinatarios do ultimo e-mail da conversa, e quem pediu no Para
    assert pv["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"]
    assert pv["copia"] == ["engenharia@lotufo.com"]
    assert [(a["nome"], a["origem"]) for a in pv["anexos"]] == [("Planilha CNO.pdf", "anexado"),
                                                                 (pv["anexos"][1]["nome"], "obra")]
    assert pv["anexos"][1]["nome"].startswith("Comprovante do CNO - ")
    assert "Em atenção à solicitação" in pv["corpo"]
    r = cl.post(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 200, r.text
    assert r.json()["na_conversa"] is True
    enviado = json.loads(sorted((tmp_path / "sim" / "enviados").glob("2*.json"))[-1].read_text(encoding="utf-8"))
    assert (enviado["conversa"], enviado["resposta"]) == (CONVERSA, True)
    assert [a["nome"] for a in enviado["anexos"]] == [a["nome"] for a in pv["anexos"]]
    # o pedido fecha nas duas medicoes do e-mail da nota, e a classificacao fica
    assert respostas_orgao.pedidos_abertos(db.get_conn()) == {}
    for m in (m1, m2):
        x = _resposta(cl, m, rid)
        assert (x["classificacao"], x["pedido_aberto"], x["atendimento"]["como"]) == ("pediu_documento", False, "sistema")
        assert _com_quem(cl, m) == []
        textos = _textos(cl, m)
        assert any(t.startswith("Órgão pediu documento por e-mail em 10/11/2026") for t in textos)
        assert any(t.startswith("Resposta ao pedido do órgão enviada na mesma conversa") and "Planilha CNO.pdf" in t
                   for t in textos)
    # o arquivo que foi fica com o envio; a janela abre vazia e recusa (o pedido ja' foi atendido)
    s = cl.get(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta").json()
    assert s["arquivos"] == [] and s["recusa"] == "Este pedido já foi atendido"
    assert cl.post(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta", json=corpo).status_code == 422


def test_resposta_ao_pedido_nao_vai_ao_fiscal_tirado_do_cadastro(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _sql("UPDATE envios SET para=? WHERE conversa_id=?",
         json.dumps(["protocolo@orgao-a.exemplo.com.br", "outra.obra@orgao-a.exemplo.com.br"]), CONVERSA)
    assert _anexar(cl, mid, rid).status_code == 200
    assert "outra.obra@orgao-a.exemplo.com.br" in _previa(cl, mid, rid)[0]["para"]
    _sql("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde, fora_do_cadastro_em) VALUES (?,?,?,?,?)",
         cid, "Fiscal de Outra Obra", "outra.obra@orgao-a.exemplo.com.br", "2026-06-01", "2026-11-10 10:00:00")
    assert _previa(cl, mid, rid)[0]["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"]


@pytest.mark.parametrize("motivo", ["copia_da_obra", "extra_da_obra", "protocolo_do_orgao"])
def test_resposta_ao_pedido_vai_a_quem_deixou_de_ser_fiscal_e_o_cadastro_sugere_por_outro_motivo(api, tmp_path, motivo):
    """Quem era fiscal e passou a receber copia da obra saiu da lista de fiscais e continua no cadastro: a planilha e a nota
    vao a ele, e a resposta ao pedido na mesma conversa tambem."""
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    antiga = "antiga@orgao-a.exemplo.com.br"
    _sql("UPDATE envios SET para=?, copia=? WHERE conversa_id=?", json.dumps(["protocolo@orgao-a.exemplo.com.br"]),
         json.dumps(["engenharia@lotufo.com", antiga]), CONVERSA)
    assert _anexar(cl, mid, rid).status_code == 200
    _sql("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde, fora_do_cadastro_em) VALUES (?,?,?,?,?)",
         cid, "Fiscal Antiga", antiga, "2026-01-01", "2026-11-10 10:00:00")
    assert _previa(cl, mid, rid)[0]["copia"] == ["engenharia@lotufo.com"]
    if motivo == "protocolo_do_orgao":
        _sql("UPDATE orgaos SET regras=json_set(COALESCE(regras,'{}'), '$.protocolo_para', json(?)) "
             "WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", json.dumps([antiga]), cid)
    else:
        coluna = {"copia_da_obra": "copia_extras", "extra_da_obra": "destinatarios_extras"}[motivo]
        _sql(f"UPDATE contratos SET {coluna}=? WHERE id=?", json.dumps([antiga]), cid)
    assert _previa(cl, mid, rid)[0]["copia"] == ["engenharia@lotufo.com", antiga]


def test_so_o_pedido_de_documento_da_conversa_da_nota_se_responde_pelo_sistema(api, tmp_path):
    cl, cid, _ = api
    # na conversa da planilha, o pedido sai pelo complemento
    mid, rid = _respondida(cl, cid, tmp_path)
    _classificar(cl, mid, rid, "pediu_documento")
    x = _resposta(cl, mid, rid)
    assert (x["pedido_aberto"], x["responde_pelo_sistema"]) == (True, False)
    s = cl.get(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta").json()
    assert s["recusa"].startswith("O pedido na conversa da planilha/carta sai pelo complemento")
    assert _anexar(cl, mid, rid).status_code == 422
    # a resposta de outra medicao nao aparece aqui
    outra = _planilha(cl, cid, numero=3)
    assert cl.get(f"/api/medicoes/{outra}/respostas-orgao/{rid}/resposta").status_code == 404


def test_pedido_de_revisao_nao_se_responde_com_documento(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path, classificacao="pediu_revisao")
    assert _resposta(cl, mid, rid)["responde_pelo_sistema"] is False
    s = cl.get(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta").json()
    assert s["recusa"] == "Só o pedido de documento se responde pelo sistema"


def test_repetir_anexo_apos_perder_a_resposta_nao_duplica_a_previa_nem_a_auditoria(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    primeiro = _anexar(cl, mid, rid).json()["arquivos"]
    assert _anexar(cl, mid, rid).json()["arquivos"] == primeiro
    assert len(_previa(cl, mid, rid)[0]["anexos"]) == 1
    assert _linha("SELECT count(*) AS n FROM audit_log WHERE acao='medicao.resposta_pedido_anexo'")["n"] == 1
    assert len(_anexar(cl, mid, rid, conteudo=PDF + b"outra versao").json()["arquivos"]) == 2
    assert len(_anexar(cl, mid, rid, nome="outro.pdf").json()["arquivos"]) == 3


def test_tirar_o_arquivo_anexado_antes_de_enviar(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    s = _anexar(cl, mid, rid).json()
    (a,) = s["arquivos"]
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/arquivos/{a['id']}/tirar")
    assert r.status_code == 200 and r.json()["arquivos"] == []
    assert cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/arquivos/{a['id']}/tirar").status_code == 404
    assert len(_anexar(cl, mid, rid).json()["arquivos"]) == 1


def test_duas_respostas_simultaneas_mandam_um_email_so(api, tmp_path, monkeypatch):
    """1x200 e 1x409: o segundo POST chega com o e-mail do primeiro ainda saindo."""
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _anexar(cl, mid, rid)
    _, corpo = _previa(cl, mid, rid)
    respostas = []

    def segundo_clique():
        t = threading.Thread(target=lambda: respostas.append(
            cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)))
        t.start(); t.join()

    falso = CorreioFalso(no_meio=segundo_clique)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409]
    assert respostas[0].json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    assert len(falso.enviados) == 1
    assert cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo).status_code == 422
    assert len(falso.enviados) == 1


def test_anexo_trocado_depois_da_previa_recusa_o_envio(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _anexar(cl, mid, rid)
    _, corpo = _previa(cl, mid, rid)
    _anexar(cl, mid, rid, "outro.pdf", PDF + b"outro")
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert respostas_orgao.pedidos_abertos(db.get_conn()).keys() == {mid}


def test_o_recado_de_um_colega_na_conversa_da_nota_nao_vai_citado_ao_orgao(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _sql("UPDATE envios SET mensagem_id='<nota@x>' WHERE conversa_id=?", CONVERSA)
    graph_falso = caixa_com_recado_interno(monkeypatch, tmp_path, CONVERSA, "<nota@x>")
    assert _anexar(cl, mid, rid).status_code == 200
    _, corpo = _previa(cl, mid, rid)
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 200 and r.json()["na_conversa"] is True, r.text
    conferir_que_o_recado_nao_foi(graph_falso)


def test_respondi_por_fora_fecha_o_pedido_com_dia_e_quem_e_reabrir_devolve(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    url = f"/api/medicoes/{mid}/respostas-orgao/{rid}"
    assert cl.post(f"{url}/respondi-por-fora", json={"dia": "2026-11-09"}).status_code == 422     # antes do pedido
    assert cl.post(f"{url}/respondi-por-fora", json={"dia": "2999-01-01"}).status_code == 422     # depois de hoje
    assert cl.post(f"{url}/reabrir").status_code == 422                                          # ja' esta' aberto
    r = cl.post(f"{url}/respondi-por-fora", json={"dia": "2026-11-11"})
    assert r.status_code == 200, r.text
    x = r.json()
    nome = _linha("SELECT nome FROM usuarios WHERE id=1")["nome"]
    assert (x["classificacao"], x["pedido_aberto"]) == ("pediu_documento", False)
    assert (x["atendimento"]["como"], x["atendimento"]["dia"], x["atendimento"]["por"]) == ("fora", "2026-11-11", nome)
    assert _com_quem(cl, mid) == []
    assert cl.post(f"{url}/respondi-por-fora", json={"dia": "2026-11-11"}).status_code == 422    # nada aberto
    assert any(t == f"Pedido do órgão respondido por fora em 11/11/2026, registrado por {nome}" for t in _textos(cl, mid))
    # reabrir: o pedido volta a contar daqui em diante
    r = cl.post(f"{url}/reabrir")
    assert r.status_code == 200, r.text
    assert (r.json()["pedido_aberto"], r.json()["atendimento"]) == (True, None)
    assert _com_quem(cl, mid) == [("lotufo", "atender_pedido")]
    assert any(t == f"Pedido do órgão reaberto por {nome}" for t in _textos(cl, mid))
    # o registro por fora nao se apaga
    assert _linha("SELECT COUNT(*) AS n FROM medicao_pedidos_fora")["n"] == 1


def test_resposta_que_nao_saiu_some_de_envios_quando_o_pedido_e_respondido_por_fora(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    (tmp_path / "tokens").mkdir()
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _anexar(cl, mid, rid)
    _, corpo = _previa(cl, mid, rid)
    url = f"/api/medicoes/{mid}/respostas-orgao/{rid}"

    def nao_enviados():
        c = db.get_conn()
        try:
            return [e["codigo"] for e in registro_envios.listar(c, "7")["envios"] if e.get("falha")]
        finally:
            c.close()
    with monkeypatch.context() as m:
        m.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
        assert cl.post(f"{url}/resposta", json=corpo).status_code == 422
    assert nao_enviados() == ["resposta_pedido"]
    assert cl.post(f"{url}/respondi-por-fora", json={"dia": "2026-11-11"}).status_code == 200
    assert nao_enviados() == []
    assert cl.post(f"{url}/reabrir").status_code == 200         # o pedido volta: a resposta continua sem sair
    assert nao_enviados() == ["resposta_pedido"]


def test_minha_conta_nao_conta_o_email_que_se_resolveu_por_fora(api, tmp_path, monkeypatch):
    """A conta segue recusada: Minha conta para de contar o e-mail junto com Envios e o sino."""
    cl, cid, _ = api
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    (tmp_path / "tokens").mkdir()
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _anexar(cl, mid, rid)
    _, corpo = _previa(cl, mid, rid)
    url = f"/api/medicoes/{mid}/respostas-orgao/{rid}"
    with monkeypatch.context() as m:
        m.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
        assert cl.post(f"{url}/resposta", json=corpo).status_code == 422
    c = db.get_conn()
    item, = sino._nao_enviados(c)           # o aviso abre o passo em que esta' o "Responder com documento"
    assert (item["titulo"], item["destino"]["passo"]) == ("Resposta não enviada: recusada pela conta Microsoft", "analise")
    uid = falhas_envio.abertas(c)[0]["usuario_id"]
    assert falhas_envio.situacao(c, uid)["nao_enviados"] == 1
    assert cl.post(f"{url}/respondi-por-fora", json={"dia": "2026-11-11"}).status_code == 200
    s = falhas_envio.situacao(c, uid)
    assert s["recusada_em"] and s["nao_enviados"] == 0
    c.close()


def test_mensagem_mandada_pelo_outlook_na_conversa_fecha_o_pedido(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    # a mensagem da empresa anterior ao pedido nao fecha
    _resposta_simulada(tmp_path, CONVERSA, nome="002", de="ADMIN@lotufo.com", recebida_em="2026-11-10T13:00:00Z",
                       texto="Segue a nota.")
    assert _rodada() == 0
    assert respostas_orgao.pedidos_abertos(db.get_conn()).keys() == {mid}
    # qualquer mensagem da empresa depois do pedido fecha (decisao do dono de 16/12/2026); o corpo nao se grava
    _resposta_simulada(tmp_path, CONVERSA, nome="003", de="engenharia@lotufo.com", recebida_em="2026-11-11T12:00:00Z",
                       texto="Vou verificar.")
    # o colega da empresa em copia responde pela caixa dele: a mensagem dele entra como resposta, como antes, e fecha
    assert _rodada() == 1
    x = _resposta(cl, mid, rid)
    assert (x["classificacao"], x["pedido_aberto"], x["atendimento"]["como"]) == ("pediu_documento", False, "outlook")
    assert x["atendimento"]["por"] == "engenharia@lotufo.com"
    assert _com_quem(cl, mid) == []
    assert any(t.startswith("Pedido do órgão atendido por e-mail enviado pelo Outlook em 11/11/2026") for t in _textos(cl, mid))
    assert _linha("SELECT * FROM medicao_mensagens_proprias WHERE remetente='engenharia@lotufo.com'")["enviada_em"] \
        == "2026-11-11 12:00:00"
    # reabrir: so' a mensagem depois dele fecha de novo
    assert cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/reabrir").status_code == 200
    _rodada()
    assert respostas_orgao.pedidos_abertos(db.get_conn()).keys() == {mid}
    _resposta_simulada(tmp_path, CONVERSA, nome="004", de="engenharia@lotufo.com", recebida_em="2999-01-01T12:00:00Z",
                       texto="Segue a CNO.")
    _rodada()
    assert respostas_orgao.pedidos_abertos(db.get_conn()) == {}


def _envio_incerto(cl, mid, rid, monkeypatch, erro):
    _anexar(cl, mid, rid)
    _, corpo = _previa(cl, mid, rid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=erro))
    return corpo, cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)


def test_falha_antes_do_email_solta_a_reserva(api, tmp_path, monkeypatch):
    from app import graph
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    corpo, r = _envio_incerto(cl, mid, rid, monkeypatch, graph.ErroGraph("recusado", status=400))
    assert r.status_code == 422
    assert _linha("SELECT envio_reservado_em FROM medicao_resposta_pedido_envios")["envio_reservado_em"] is None
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo).status_code == 200


def test_envio_incerto_segura_a_reserva_e_so_sai_pela_liberacao(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    assert _resposta(cl, mid, rid)["reserva"] is None
    corpo, r = _envio_incerto(cl, mid, rid, monkeypatch, correio.EnvioIncerto(None, "x", []))
    assert r.status_code >= 500                 # o e-mail pode ter saido: a tela manda conferir os Enviados
    linha = _linha("SELECT id, envio_reservado_em FROM medicao_resposta_pedido_envios")
    assert linha["envio_reservado_em"] is not None
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    s = cl.get(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta").json()
    assert (s["reserva"]["tabela"], s["reserva"]["id"]) == ("medicao_resposta_pedido_envios", linha["id"])
    assert _resposta(cl, mid, rid)["reserva"] == s["reserva"]       # o cartao da resposta, sem abrir a janela
    # a liberacao com justificativa, depois de conferir os Enviados (reserva antiga, mais de 15 minutos)
    _sql("UPDATE medicao_resposta_pedido_envios SET envio_reservado_em=datetime('now','-20 minutes')")
    r = cl.post("/api/envios/liberar", json={"tabela": "medicao_resposta_pedido_envios", "id": linha["id"],
                                             "justificativa": "conferi os Enviados e nada saiu", "conferi_enviados": True})
    assert r.status_code == 200, r.text
    assert _linha("SELECT entidade, entidade_id FROM audit_log WHERE acao='envio.liberar'") == \
        {"entidade": "medicao", "entidade_id": str(mid)}
    assert cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo).status_code == 200


def test_copia_do_email_do_sistema_na_conversa_nao_conta_como_outlook(api, tmp_path):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    eid = _envio_da_medicao("espelho", "conversa-outra", mid)       # um envio qualquer do sistema, com o id da mensagem
    _sql("UPDATE envios SET mensagem_id='<copia-do-sistema@x>' WHERE id=?", eid)
    _resposta_simulada(tmp_path, CONVERSA, nome="002", id="<copia-do-sistema@x>", de="admin@lotufo.com",
                       recebida_em="2026-11-11T12:00:00Z", texto="o e-mail do sistema, em Enviados")
    _rodada()
    assert respostas_orgao.pedidos_abertos(db.get_conn()).keys() == {mid}


@pytest.mark.parametrize("de", ["postmaster@lotufo.com", "mailer-daemon@lotufo.com",
                                "MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@lotufo.com"])
def test_aviso_automatico_de_nao_entrega_nao_atende_o_pedido_do_orgao(api, tmp_path, de):
    """O aviso do servidor de e-mail da propria empresa nao e' mensagem de ninguem: o pedido continua na fila."""
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    _resposta_simulada(tmp_path, CONVERSA, nome="002", de=de, recebida_em="2026-11-11T09:00:00Z",
                       assunto="Não entregue: Nota fiscal - 1ª medição",
                       texto="Não foi possível entregar a mensagem a antigo@orgao-a.exemplo.com.br. 550 5.4.7")
    assert _rodada() == 1
    x = _resposta(cl, mid, rid)
    assert (x["pedido_aberto"], x["atendimento"]) == (True, None)
    assert _com_quem(cl, mid) == [("lotufo", "atender_pedido")]
    # o aviso gravado como mensagem da empresa por uma leitura antiga tambem deixa de valer
    _sql("INSERT INTO medicao_mensagens_proprias (conversa_id, mensagem_id, remetente, enviada_em) "
         "VALUES (?,'<antiga@simulado>',?,'2026-11-11 09:00:00')", CONVERSA, de.lower())
    x = _resposta(cl, mid, rid)
    assert (x["pedido_aberto"], x["atendimento"]) == (True, None)
    # a mensagem de uma pessoa da empresa continua fechando
    _resposta_simulada(tmp_path, CONVERSA, nome="003", de="engenharia@lotufo.com", recebida_em="2026-11-12T09:00:00Z")
    _rodada()
    assert _resposta(cl, mid, rid)["atendimento"]["por"] == "engenharia@lotufo.com"


def test_resposta_que_saiu_sem_a_marca_final_conclui_o_registro(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    (m1, m2), rid = _pedido_na_nota(cl, cid, tmp_path, duas=True)
    assert _anexar(cl, m1, rid).status_code == 200
    _, corpo = _previa(cl, m1, rid)
    marca_final_falha(monkeypatch)
    assert cl.post(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta", json=corpo).status_code == 500
    s = cl.get(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta").json()
    assert "Este e-mail já saiu" in s["reserva"]["ja_saiu"] and len(s["arquivos"]) == 1
    for m in (m1, m2):
        assert _resposta(cl, m, rid)["reserva"] == s["reserva"]
    concluir_o_registro(cl, s["reserva"]["tabela"], s["reserva"]["id"])
    for m in (m1, m2):
        x = _resposta(cl, m, rid)
        assert (x["pedido_aberto"], x["atendimento"]["como"], x["reserva"]) == (False, "sistema", None)
    assert cl.get(f"/api/medicoes/{m1}/respostas-orgao/{rid}/resposta").json()["arquivos"] == []


def test_resposta_achada_nos_enviados_se_encerra_e_fecha_o_pedido(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    (mid,), rid = _pedido_na_nota(cl, cid, tmp_path)
    assert _anexar(cl, mid, rid).status_code == 200
    _, corpo = _previa(cl, mid, rid)
    with monkeypatch.context() as mp:
        mp.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, "x", [])))
        r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta", json=corpo)
    assert r.status_code == 500 and "se saiu, encerre o envio" in r.json()["detail"]
    reserva = cl.get(f"/api/medicoes/{mid}/respostas-orgao/{rid}/resposta").json()["reserva"]
    encerrar_o_envio(cl, reserva["tabela"], reserva["id"])
    x = _resposta(cl, mid, rid)
    assert (x["pedido_aberto"], x["atendimento"]["como"], x["reserva"]) == (False, "fora", None)

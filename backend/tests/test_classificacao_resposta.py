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
    r = _classificar(cl, mid, rid, "outros", arquivo=("x.exe", b"MZ", "application/octet-stream"))
    assert (r.status_code, r.json()["detail"]) == (415, "Somente PDF ou .xlsx: x.exe")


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
    # o espelho vai ao faturamento, dentro da empresa: nao atende o pedido do orgao (segunda revisao)
    _envio_da_medicao("espelho", "conversa-espelho-depois", mid)
    assert _com_quem(cl, mid) == [("lotufo", "atender_pedido")]
    _envio_da_medicao("protocolo", "conversa-depois", mid)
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


def test_parada_conta_do_dia_do_pedido_e_a_fila_antiga_da_o_mesmo_ato(api, tmp_path):
    """Segunda revisao da #957: com pedido aberto, "parada ha'" conta do dia do pedido (nao do envio do passo), na lista,
    na vista do mes e na fila antiga (aba Medicoes do contratante), que tambem da' o ato "atender_pedido"."""
    import datetime
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET competencia='2026-11' WHERE id=?", (mid,)); c.commit(); c.close()
    _classificar(cl, mid, rid, "pediu_documento")
    hoje = datetime.date(2026, 11, 12)
    c = db.get_conn()
    dia = fila_medicoes.pedidos(c)[mid]
    assert dia == datetime.date(2026, 11, 10)
    (x,) = [x for g in fila_medicoes.lista(c, hoje, com_siga=False)["grupos"] for x in g["linhas"]
            if mid in x["medicao_ids"]]
    assert (x["com_quem"], x["acao"], x["parada"]["desde"], x["parada"]["dias_uteis"]) == \
        ("lotufo", "atender_pedido", "2026-11-10", 2)
    (f,) = [f for g in fila_medicoes.fila(c, hoje, mes="2026-11", com_siga=False)["grupos"] for f in g["linhas"]
            if mid in f["medicao_ids"]]
    assert (f["com_quem"], f["acao"], f["parada"]["desde"]) == ("lotufo", "atender_pedido", "2026-11-10")
    c.close()


def test_medicao_recebida_com_pedido_nao_derruba_as_vistas_e_fica_nas_concluidas(api, tmp_path):
    """Segunda revisao da #957: o pedido classificado e a medicao recebida depois (documento mandado por fora) davam
    erro 500 na vista do mes e na de 12 meses, e a medicao sumia das concluidas."""
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    _classificar(cl, mid, rid, "pediu_documento")
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='recebida', competencia='2026-11' WHERE id=?", (mid,)); c.commit(); c.close()
    assert respostas_orgao.pedidos_abertos(db.get_conn()) == {}
    assert cl.get("/api/medicoes/mes?competencia=2026-11").status_code == 200
    assert cl.get("/api/medicoes/12-meses").status_code == 200
    assert cl.get("/api/medicoes/lista").status_code == 200 and _com_quem(cl, mid) == []


def test_diretoria_nao_classifica_e_documento_grande_passa_do_limite_geral(api, tmp_path):
    from app import auth, limites
    from tests.test_api_planilha_envio import _entrar
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    # o documento do "Outros" (oficio escaneado) passa dos 2 MB do corpo comum: a rota esta' na lista de upload
    assert limites.rota_de_upload("POST", f"/api/medicoes/{mid}/respostas-orgao/{rid}/classificacao")
    grande = PDF[:-6] + b"0" * (3 * 1024 * 1024) + b"\n%%EOF"
    assert _classificar(cl, mid, rid, "outros", arquivo=("oficio.pdf", grande, "application/pdf")).status_code == 200
    c = db.get_conn()
    auth.criar_usuario(c, "Diretoria", "diretoria@lotufo.com", "senha-forte-123", "diretoria")
    c.close()
    _entrar(cl, "diretoria@lotufo.com")
    assert _classificar(cl, mid, rid, "aprovou").status_code == 403


def test_voltar_a_outros_nao_traz_os_documentos_da_classificacao_anterior(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    assert len(_classificar(cl, mid, rid, "outros", arquivo=("ata.pdf", PDF, "application/pdf")).json()["arquivos"]) == 1
    assert _classificar(cl, mid, rid, "aprovou").json()["arquivos"] == []
    assert _classificar(cl, mid, rid, "outros", texto="Reunião marcada.").json()["arquivos"] == []
    assert _linha("SELECT COUNT(*) AS n FROM medicao_resposta_arquivos")["n"] == 1     # gravado, so' nao se mostra


def test_corrigir_outros_mantem_o_documento_ate_a_pessoa_tirar(api, tmp_path):
    cl, cid, _ = api
    mid, rid = _respondida(cl, cid, tmp_path)
    _classificar(cl, mid, rid, "outros", texto="Pediu reunao.", arquivo=("ata.pdf", PDF, "application/pdf"))
    r = _classificar(cl, mid, rid, "outros", texto="Pediu reunião.").json()
    assert (r["classificacao_texto"], [a["nome"] for a in r["arquivos"]]) == ("Pediu reunião.", ["ata.pdf"])
    assert [a["nome"] for a in _classificar(cl, mid, rid, "outros").json()["arquivos"]] == ["ata.pdf"]     # so' o documento
    # outro documento entra no lugar; o X tira o que ha'
    r = _classificar(cl, mid, rid, "outros", texto="Pediu reunião.", arquivo=("ata 2.pdf", PDF, "application/pdf")).json()
    assert [a["nome"] for a in r["arquivos"]] == ["ata 2.pdf"]
    url = f"/api/medicoes/{mid}/respostas-orgao/{rid}/classificacao"
    assert cl.post(url, data={"classificacao": "outros", "sem_arquivo": "true"}).status_code == 422       # ficaria vazia
    assert cl.post(url, data={"classificacao": "outros", "texto": "Só o texto.", "sem_arquivo": "true"}).json()["arquivos"] == []


def test_orgao_que_respondeu_fica_dito_na_medicao_e_na_fila_ate_alguem_classificar(api, tmp_path):
    """Com o aviso do sino dispensado, a pagina, a linha do tempo e a fila seguem dizendo que o orgao respondeu; a
    classificacao, ou a resposta da empresa, tira o aviso. O colega e a ausencia automatica nao contam."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    c = db.get_conn()       # o envio veio antes da resposta
    c.execute("UPDATE envios SET enviado_em='2026-11-09 10:00:00' WHERE id=?", (eid,)); c.commit(); c.close()
    na_pagina = lambda: next(m for m in cl.get(f"/api/contratos/{cid}/medicoes").json() if m["id"] == mid)
    na_fila = lambda: next(x for g in cl.get("/api/medicoes/lista").json()["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
    _resposta_simulada(tmp_path, conversa, nome="001", assunto="Resposta automática: medição", recebida_em="2026-11-09T14:00:00Z")
    _resposta_simulada(tmp_path, conversa, nome="002", de="colega@lotufo.com", recebida_em="2026-11-09T15:00:00Z")
    cl.post("/api/correio/respostas/ler")
    assert na_pagina()["orgao_respondeu_em"] is None and na_fila()["orgao_respondeu_em"] is None
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-10T14:00:00Z")
    (nova,) = cl.post("/api/correio/respostas/ler").json()["novas"]
    cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": nova["id"]})
    m = na_pagina()
    assert m["orgao_respondeu_em"] == na_fila()["orgao_respondeu_em"] == "2026-11-10T14:00:00Z"
    respondeu = "Órgão respondeu por e-mail em 10/11/2026 (Fiscal do contrato)"
    assert [e["texto"] for e in m["edicoes_valor"] if "respondeu por e-mail" in e["texto"]] == [respondeu]
    assert _classificar(cl, mid, nova["id"], "nada_a_fazer").status_code == 200
    m = na_pagina()
    assert m["orgao_respondeu_em"] is None and na_fila()["orgao_respondeu_em"] is None
    assert respondeu in [e["texto"] for e in m["edicoes_valor"]]          # o fato fica na linha do tempo


def test_mensagem_da_consorciada_em_copia_nao_e_o_orgao_respondendo(api, tmp_path):
    """Quem nao e' do dominio do Para nem de orgao publico escreve em nome proprio: o sino, o alto da medicao e a linha do
    tempo dizem o nome, e nenhum diz que o orgao respondeu. O colega do fiscal e outro orgao publico contam como o orgao."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    c = db.get_conn()       # o envio veio antes da resposta
    c.execute("UPDATE envios SET enviado_em='2026-11-09 10:00:00' WHERE id=?", (eid,)); c.commit(); c.close()
    na_pagina = lambda: next(m for m in cl.get(f"/api/contratos/{cid}/medicoes").json() if m["id"] == mid)
    na_fila = lambda: next(x for g in cl.get("/api/medicoes/lista").json()["grupos"] for x in g["linhas"] if x["medicao_id"] == mid)
    _resposta_simulada(tmp_path, conversa, de="financeiro@beta.exemplo.com.br", texto="Segue a nossa parte.")
    (dela,) = cl.post("/api/correio/respostas/ler").json()["novas"]
    (i,) = [x for x in cl.get("/api/sino").json()["itens"] if x["tipo"] == "resposta"]
    assert (i["titulo"], i["grupo"]) == ("Fiscal do contrato escreveu na conversa com o órgão", "terceiro")
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": i["ate"], "grupo": "terceiro"}).json() == {"marcadas": 1}
    m = na_pagina()
    assert (m["orgao_respondeu_em"], na_fila()["orgao_respondeu_em"]) == (None, None)
    assert m["terceiro_escreveu"] == {"quem": "Fiscal do contrato", "em": "2026-11-10T14:00:00Z"}
    textos = [e["texto"] for e in m["edicoes_valor"]]
    assert "Fiscal do contrato escreveu na conversa com o órgão em 10/11/2026" in textos and not any("Órgão respondeu" in t for t in textos)
    for n, de in enumerate(("outra.pessoa@orgao-a.exemplo.com.br", "protocolo@exemplo.gov.br"), start=2):
        em = f"2026-11-1{n}T14:00:00Z"
        _resposta_simulada(tmp_path, conversa, f"00{n}", de=de, recebida_em=em)
        cl.post("/api/correio/respostas/ler")
        assert na_pagina()["orgao_respondeu_em"] == em
    assert _classificar(cl, mid, dela["id"], "nada_a_fazer").status_code == 200
    assert na_pagina()["terceiro_escreveu"] is None

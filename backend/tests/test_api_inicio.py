"""Rotas da tela inicial, das medicoes em andamento e dos dados da obra (bloco 6)."""
import pytest
from tests.conftest import novo_contrato


@pytest.fixture(autouse=True)
def _sem_certidoes(sem_certidoes_exigidas):
    """Estes testes nao sao sobre certidoes (ver conftest)."""


def _obra(cl):
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra X",
                                          "valor_original": "1.000,00"})
    mid = cl.post(f"/api/contratos/{cid}/medicoes",
                  json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    cl.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "250,00"})
    cl.post(f"/api/medicoes/{mid}/protocolo", json={  # A-09: sem nota, so' assumido
        "data": "2026-07-28", "apesar_das_pendencias": True, "justificativa": "cenário de teste sem nota"})
    return cid


def test_inicio_e_medicoes_em_andamento(client_admin):
    cid = _obra(client_admin)
    r = client_admin.get("/api/inicio")
    assert r.status_code == 200 and set(r.json()) == {"avisos", "resumo"}
    assert r.json()["resumo"]["obras_ativas"] == 1
    assert [m["contrato_id"] for m in client_admin.get("/api/medicoes/andamento?estado=protocolada").json()] == [cid]
    assert client_admin.get("/api/medicoes/andamento?estado=nota_emitida").json() == []


def test_termo_que_nao_esta_no_cadastro_nao_chega_ao_inicio_e_vai_para_o_admin(client_admin):
    # issue #649: a nota de reajuste sem termo que cubra a competencia so' diz "nao achamos o documento"; sai da lista
    # de avisos (/api/inicio), que e' tambem a fila da caixa do Inicio (#666), e vira pendencia de cadastro
    cid = _obra_reajuste("Obra R", "099/2024")
    _reajuste_com_nota(cid, 1, "2025-09", 300_05)
    tipos = {a["tipo"] for a in client_admin.get("/api/inicio").json()["avisos"]}
    assert not tipos & {"reajuste_nota_antes_do_apostilamento", "reajuste_sem_apostilamento", "reajuste_fora_da_previsao"}
    assert "avisos_importantes" not in client_admin.get("/api/inicio/painel").json()      # #666: a caixa le /api/inicio
    assert client_admin.get("/api/admin/pendencias-cadastro").json()["documentos"] == [
        {"contrato_id": cid, "obra": "Obra R", "obra_numero": None, "falta": "Termo de apostilamento da competência 09/2025 não está no cadastro",
         "desde": "2025-09", "aba": "reajuste"}]


def _obra_reajuste(nome, numero):
    """Obra com data-base 06/2024 (ciclos de 2025 e 2026 ja' abertos)."""
    from app import db
    cid = novo_contrato({"orgao": "MTPAR", "numero_instrumento": numero, "objeto": nome, "valor_original": "1.000,00"})
    c = db.get_conn()
    c.execute("UPDATE contratos SET nome_curto=? WHERE id=?", (nome, cid))
    c.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice) VALUES (?, '2024-06', 'INCC-DI')", (cid,))
    c.commit(); c.close()
    return cid


def _reajuste_com_nota(cid, numero, comp, valor):
    from app import db
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "valor_atestado_centavos) VALUES (?, ?, 'reajuste', ?, 'nota_emitida', ?, ?)", (cid, numero, comp, valor, valor))
    mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.execute("INSERT INTO notas_fiscais (coligada, numero, valor_centavos, situacao, origem) VALUES (1, ?, ?, 'ativa', 'pdf')",
              (f"NF-{mid}", valor))
    nid = c.execute("SELECT MAX(id) FROM notas_fiscais").fetchone()[0]
    c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) VALUES (?, ?, ?, 'manual')",
              (mid, nid, valor))
    c.commit(); c.close()


def test_fila_do_inicio_da_diretoria_nao_traz_a_pendencia_de_cadastro(client_admin):
    # revisor (rodada 2 da PR #579): a fila segue o perfil. Issue #649: nem a operacao nem a diretoria veem a nota
    # sem termo no cadastro. Issue #666: a caixa do Inicio le esta mesma fila, entao a pendencia nao conta nela
    from app import auth, db
    cid = _obra_reajuste("Obra Alfa", "001/2024")
    _reajuste_com_nota(cid, 1, "2025-07", 300_000_00)
    assert not [a for a in client_admin.get("/api/inicio").json()["avisos"] if a["natureza"] != "fato"]
    c = db.get_conn()
    auth.criar_usuario(c, "Diretoria", "dir@lotufo.com", "senha-forte-123", "diretoria")
    c.close()
    r = client_admin.post("/api/auth/login", json={"email": "dir@lotufo.com", "senha": "senha-forte-123"})
    client_admin.cookies.set("sessao", r.cookies.get("sessao") or client_admin.cookies.get("sessao"))
    assert "avisos_importantes" not in client_admin.get("/api/inicio/painel").json()
    assert not [a for a in client_admin.get("/api/inicio").json()["avisos"] if a["natureza"] != "fato"]
    assert client_admin.get("/api/admin/pendencias-cadastro").status_code == 403


@pytest.mark.parametrize("perfil", ["diretoria", "engenharia"])
def test_a_pagina_da_obra_traz_os_avisos_que_poem_o_selo_na_lista_de_obras(client_admin, perfil):
    """A lista marcava a obra com "Ação" (o reajuste que ninguem pediu), e a pagina dela dizia "Nenhum aviso" para a
    diretoria. A fila geral do perfil continua com o recorte dela."""
    from app import auth, db
    cid = _obra_reajuste("Obra R", "099/2024")
    outra = _obra_reajuste("Obra S", "098/2024")
    c = db.get_conn()
    auth.criar_usuario(c, "Pessoa", "pessoa@lotufo.com", "senha-forte-123", perfil)
    c.close()
    r = client_admin.post("/api/auth/login", json={"email": "pessoa@lotufo.com", "senha": "senha-forte-123"})
    client_admin.cookies.set("sessao", r.cookies.get("sessao") or client_admin.cookies.get("sessao"))
    def chave(a):
        return a["tipo"], a["nivel"], a["mensagem"]
    do_selo = {chave(a) for a in client_admin.get("/api/diretoria").json()["avisos"] if a["contrato_id"] == cid}
    da_pagina = client_admin.get(f"/api/inicio?contrato_id={cid}").json()["avisos"]
    assert "reajuste_pleito" in {t for t, _, _ in do_selo}
    assert do_selo <= {chave(a) for a in da_pagina} and {a["contrato_id"] for a in da_pagina} == {cid}
    geral = client_admin.get("/api/inicio").json()["avisos"]
    assert ("reajuste_pleito" in {a["tipo"] for a in geral}) is (perfil == "engenharia") and outra != cid


def test_dados_da_obra_e_404(client_admin):
    cid = _obra(client_admin)
    assert client_admin.get(f"/api/contratos/{cid}/cabecalho").json()["status"] == "ativo"
    assert set(client_admin.get(f"/api/contratos/{cid}/cadastro").json()) == {"datas_base", "fiscais", "aditivos",
                                                                            "instrumentos"}
    assert client_admin.get(f"/api/contratos/{cid}/notas").json()[0]["titulo"] == "1ª Medição"
    for rota in ("cabecalho", "em-aberto", "cadastro", "notas"):
        assert client_admin.get(f"/api/contratos/999/{rota}").status_code == 404


def test_painel_do_inicio(client_admin):
    _obra(client_admin)
    r = client_admin.get("/api/inicio/painel")
    assert r.status_code == 200
    # decisao do dono de 30/11/2026: os seis blocos da Inicio nova, todos da competencia em trabalho; sairam o ciclo, o
    # ciclo por contratante, o recebido em 12 meses, a previsao, o a receber e as notas do mes
    p = r.json()
    # issue #947: os vencimentos, o sexto bloco, saem com os avisos (`/api/inicio?vencimentos=1`)
    assert set(p) == {"hoje", "competencia", "medido", "protocolado", "por_contratante", "obras", "etapas", "meses"}
    assert set(p["medido"]) == {"valor_centavos", "anterior", "parcial"} and set(p["protocolado"]) == {"valor_centavos", "anterior", "sem_envio_centavos"}
    assert set(p["etapas"]) == {"em_analise_centavos", "boletim_centavos", "protocolado_centavos"}
    assert len(p["meses"]) == 12 and p["meses"][-1]["competencia"] == p["competencia"]
    assert p["obras"]["ativas"] == 1


def test_inicio_com_os_vencimentos_na_mesma_resposta_dos_avisos(client_admin):
    """Issue #947: a pagina Inicio pede os avisos e os vencimentos numa chamada so' (`?vencimentos=1`). Os avisos e o
    resumo vem iguais aos da rota sem o parametro, que as outras telas continuam lendo sem os vencimentos."""
    _obra(client_admin)
    sem = client_admin.get("/api/inicio").json()
    r = client_admin.get("/api/inicio?vencimentos=1")
    assert r.status_code == 200
    com = r.json()
    assert set(sem) == {"avisos", "resumo"} and set(com) == {"avisos", "resumo", "vencimentos"}
    assert com["avisos"] == sem["avisos"] and com["resumo"] == sem["resumo"]
    assert set(com["vencimentos"]) == {"itens", "total", "na_tela", "grupos", "limites"}
    assert [g["id"] for g in com["vencimentos"]["grupos"]] == ["reajuste", "prazo", "certidao", "garantia"]
    assert client_admin.get("/api/inicio?vencimentos=0").json() == sem


def test_painel_e_o_mesmo_para_admin_diretoria_e_engenharia(client_admin, monkeypatch):
    # o painel e' o mesmo para todo perfil, os proximos vencimentos tambem (decisao do dono de 30/11/2026: a diretoria ve
    # a mesma lista da operacao). A fila fixa tem um vencimento so' da operacao e outro so' da diretoria: os avisos de
    # cada perfil sao o recorte dele, e os vencimentos trazem os dois para todos
    import datetime

    from app import auth, avisos, db, tempo
    cid = _obra(client_admin)
    em = lambda dias: (tempo.hoje_local() + datetime.timedelta(days=dias)).isoformat()
    monkeypatch.setattr(avisos, "FONTES", [lambda conn, hoje: [
        avisos.aviso("endosso_garantia", "atencao", "Obra X: endosso", cid, "Obra X", data=em(10), sentido="prazo",
                     publico=("operacao",)),
        avisos.aviso("garantia_aquem_execucao", "atencao", "Obra X: garantia", cid, "Obra X", data=em(20), sentido="prazo",
                     publico=("diretoria",))]])
    painel = client_admin.get("/api/inicio/painel").json()
    do_admin = client_admin.get("/api/inicio?vencimentos=1").json()
    vencimentos = do_admin["vencimentos"]
    assert [x["tipo"] for x in vencimentos["itens"]] == ["endosso_garantia", "garantia_aquem_execucao"]
    assert [a["tipo"] for a in do_admin["avisos"]] == ["endosso_garantia"]
    c = db.get_conn()
    for perfil in ("diretoria", "engenharia"):
        auth.criar_usuario(c, perfil.capitalize(), f"{perfil}@lotufo.com", "senha-forte-123", perfil)
    c.close()
    for perfil in ("diretoria", "engenharia"):
        r = client_admin.post("/api/auth/login", json={"email": f"{perfil}@lotufo.com", "senha": "senha-forte-123"})
        client_admin.cookies.set("sessao", r.cookies.get("sessao") or client_admin.cookies.get("sessao"))
        assert client_admin.get("/api/inicio/painel").json() == painel
        do_perfil = client_admin.get("/api/inicio?vencimentos=1").json()
        assert do_perfil["vencimentos"] == vencimentos
        assert [a["tipo"] for a in do_perfil["avisos"]] == ["garantia_aquem_execucao" if perfil == "diretoria" else "endosso_garantia"]


def test_painel_do_inicio_exige_login(client):
    assert client.get("/api/inicio/painel").status_code == 401
    assert client.get("/api/inicio?vencimentos=1").status_code == 401
    assert client.get("/api/resumo-medicoes/matriz").status_code == 401


def test_matriz_do_resumo_das_medicoes_para_quem_via_a_inicio(client_admin):
    """19/11/2026 (decisao do dono, #805): a matriz obra por competencia (#659) saiu do painel da Inicio para o Resumo
    das medicoes. O publico e' o mesmo das duas paginas (`ver_paineis`: admin, diretoria e engenharia), e a resposta e'
    a mesma para os tres."""
    from app import auth, db
    _obra(client_admin)
    r = client_admin.get("/api/resumo-medicoes/matriz")
    assert r.status_code == 200
    assert set(r.json()) == {"competencias", "grupos"} and len(r.json()["competencias"]) == 12
    assert [(g["contratante"], len(g["obras"])) for g in r.json()["grupos"]] == [("sem órgão", 1)]
    matriz = r.json()
    c = db.get_conn()
    for perfil in ("diretoria", "engenharia"):
        auth.criar_usuario(c, perfil.capitalize(), f"{perfil}@lotufo.com", "senha-forte-123", perfil)
    c.close()
    for perfil in ("diretoria", "engenharia"):
        r = client_admin.post("/api/auth/login", json={"email": f"{perfil}@lotufo.com", "senha": "senha-forte-123"})
        client_admin.cookies.set("sessao", r.cookies.get("sessao") or client_admin.cookies.get("sessao"))
        assert client_admin.get("/api/resumo-medicoes/matriz").json() == matriz
        assert client_admin.get("/api/resumo-medicoes").status_code == 200


def test_obras_ativas_tem_uma_definicao_nas_tres_rotas(client_admin):
    """A-21 (10/10/2026): "obras ativas" = ativo sem encerramento iniciado (`avisos.ativos`) no Inicio e em
    Medicoes; o QDOP da lista de Obras conta mais obras (tudo que nao e' rescindido)."""
    from app import db
    ids = [novo_contrato({"orgao": "SINFRA", "numero_instrumento": f"IC {i}/2026", "objeto": f"Obra {i}",
                          "valor_original": "1.000,00"}) for i in range(5)]
    conn = db.get_conn()
    conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('sinfra', 'SINFRA', 'sinfra', '{}')")
    conn.execute("UPDATE contratos SET orgao_id=(SELECT id FROM orgaos WHERE chave='sinfra')")
    conn.execute("UPDATE contratos SET encerramento_iniciado_em='2026-09-01' WHERE id=?", (ids[1],))
    conn.execute("UPDATE contratos SET estado='suspenso' WHERE id=?", (ids[2],))
    conn.execute("UPDATE contratos SET estado='rescindido' WHERE id=?", (ids[3],))
    conn.commit(); conn.close()
    # 30/11/2026: o total do arco da Inicio deixa de fora tambem a obra sem fluxo de medicao (nenhuma aqui)
    inicio = client_admin.get("/api/inicio/painel").json()["obras"]["ativas"]
    obras = client_admin.get("/api/medicoes/resumo").json()["obras"]
    diretoria = client_admin.get("/api/diretoria").json()
    assert inicio == 2
    assert sum(1 for o in obras if not o["encerramento"]) == inicio
    assert sum(1 for o in obras if o["encerramento"]) == 1
    # o QDOP conta tudo que nao e' rescindido (a contagem por base, `obras_base`, nao tinha tela e saiu na #748)
    assert len(diretoria["obras"]) == 4


def test_cadastro_da_obra_traz_o_indice_da_data_base_depois_do_aplicar(client_admin):
    # issue #397: a tela da obra le o indice de contrato_datas_base (ObraAbas.tsx), nunca a tabela de precos
    from app import cadastro_aplicar, db
    from tests.test_cadastro_aplicar import _cad, _contrato
    cid = _obra(client_admin)
    conn = db.get_conn()
    conn.execute("UPDATE contratos SET indice_reajuste='SINAPI', numero_instrumento='019/2024/00/00-SINFRA' "
                 "WHERE id=?", (cid,))
    conn.commit()
    valor = conn.execute("SELECT valor_original_centavos FROM contratos WHERE id=?", (cid,)).fetchone()[0]
    c = _contrato(valor_original_centavos=valor, datas_base=[{"mes": "2023-04", "indice": "INCC-DI/FGV"}])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[c]))
    assert conn.execute("SELECT indice_reajuste FROM contratos WHERE id=?", (cid,)).fetchone()[0] == "INCC-DI/FGV"
    conn.close()
    bases = client_admin.get(f"/api/contratos/{cid}/cadastro").json()["datas_base"]
    assert [b["indice"] for b in bases] == ["INCC-DI/FGV"]

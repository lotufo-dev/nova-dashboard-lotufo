import datetime

from app import auth, db


def test_contas_microsoft_lista_quem_conectou(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    conn = db.get_conn()
    maria = auth.criar_usuario(conn, "Maria", "maria@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    (tmp_path / "tokens").mkdir()
    (tmp_path / "tokens" / f"usuario-{maria}.txt").write_text("refresh-token", encoding="utf-8")

    r = client_admin.get("/api/admin/contas-microsoft")
    assert r.status_code == 200, r.text
    por_email = {c["email"]: c for c in r.json()}
    assert por_email["maria@lotufo.com"]["conectada"] is True
    assert por_email["maria@lotufo.com"]["token_em"]
    assert por_email["admin@lotufo.com"] == {**por_email["admin@lotufo.com"], "conectada": False, "token_em": None}


def _gravar_eventos(n):
    from app import auditoria
    conn = db.get_conn()
    with db.mutacao(conn):
        for i in range(n):
            auditoria.registrar(conn, None, f"teste.evento{i}")
    conn.close()


def test_auditoria_cursor_devolve_todos_os_eventos_sem_repetir(client_admin):
    # 600 eventos (mais os do login do admin): duas chamadas com cursor percorrem tudo, ate' o primeiro
    _gravar_eventos(600)
    conn = db.get_conn()
    total = conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    conn.close()
    p1 =client_admin.get("/api/admin/auditoria", params={"limite": 500}).json()
    assert len(p1["eventos"]) == 500 and p1["ha_mais"] is True
    p2 = client_admin.get("/api/admin/auditoria",
                          params={"limite": 500, "antes_de": p1["eventos"][-1]["id"]}).json()
    ids = [e["id"] for e in p1["eventos"] + p2["eventos"]]
    assert len(ids) == total == len(set(ids))
    assert p2["ha_mais"] is False
    assert p2["eventos"][-1]["id"] == 1
    # a cadeia inteira e' verificada so' na primeira pagina; as seguintes nao repetem o custo
    assert p1["cadeia_integra"] is True and p2["cadeia_integra"] is None


def test_auditoria_ha_mais_falso_quando_a_pagina_pega_o_ultimo(client_admin):
    conn = db.get_conn()
    total = conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    conn.close()
    r = client_admin.get("/api/admin/auditoria", params={"limite": total}).json()
    assert len(r["eventos"]) == total and r["ha_mais"] is False


def test_auditoria_filtra_no_servidor_por_acao_pessoa_e_dia(client_admin):
    # Administracao > Auditoria: os filtros contam na auditoria inteira (nao so' no que a tela ja' carregou)
    from app import auditoria
    conn = db.get_conn()
    admin = conn.execute("SELECT id FROM usuarios WHERE perfil='admin'").fetchone()[0]
    with db.mutacao(conn):
        auditoria.registrar(conn, None, "teste.sistema")
        auditoria.registrar(conn, admin, "teste.admin")
        auditoria.registrar(conn, admin, "teste.admin")
    ultimo = conn.execute("SELECT MAX(id) FROM audit_log").fetchone()[0]
    conn.close()
    tudo = client_admin.get("/api/admin/auditoria").json()
    assert "teste.admin" in tudo["acoes"] and {"id": admin, "nome": "Admin"} in tudo["pessoas"] and tudo["tem_sistema"]
    r = client_admin.get("/api/admin/auditoria", params={"acao": "teste.admin"}).json()
    assert (r["total"], [e["usuario_nome"] for e in r["eventos"]]) == (2, ["Admin", "Admin"])
    r = client_admin.get("/api/admin/auditoria", params={"pessoa": "sistema", "acao": "teste.sistema"}).json()
    assert r["total"] == 1 and r["eventos"][0]["usuario_id"] is None
    hoje = datetime.date.today()
    futuro = (hoje + datetime.timedelta(days=3)).isoformat()
    assert client_admin.get("/api/admin/auditoria", params={"de": futuro}).json()["total"] == 0
    r = client_admin.get("/api/admin/auditoria", params={"ate": futuro, "pessoa": str(admin)}).json()
    assert r["total"] >= 2 and all(e["usuario_id"] == admin for e in r["eventos"]) and r["eventos"][0]["id"] == ultimo
    for errado in ({"pessoa": "0"}, {"pessoa": "x"}, {"de": "ontem"}):
        assert client_admin.get("/api/admin/auditoria", params=errado).status_code == 422


def test_auditoria_cursor_invalido_e_422_nao_500(client_admin):
    for cursor in (0, -1, 2 ** 63):
        assert client_admin.get("/api/admin/auditoria", params={"antes_de": cursor}).status_code == 422


def test_saude_do_backup_so_para_admin(client_admin):
    # issue #31: Administracao > Saude le o backup por rota de admin (o /api/health e' aberto)
    from app import backup
    pasta = backup.pasta_local()
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / "dashboard-20261013-070000.db").write_bytes(b"x" * 100)
    r = client_admin.get("/api/admin/backup")
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert corpo["guardados"] == 1 and corpo["tamanho_bytes"] == 100
    assert corpo["atrasado"] is False and corpo["ultimo_backup"]

    client_admin.post("/api/admin/usuarios", json={"nome": "Eng", "email": "eng@lotufo.com",
                                                   "senha": "senha-eng-123", "perfil": "engenharia"})
    r = client_admin.post("/api/auth/login", json={"email": "eng@lotufo.com", "senha": "senha-eng-123"})
    client_admin.cookies.clear()
    client_admin.cookies.set("sessao", r.cookies["sessao"])
    client_admin.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert client_admin.get("/api/admin/backup").status_code == 403


def test_auditoria_traz_a_obra_da_medicao_e_do_protocolo(client_admin):
    from app import auditoria
    from tests.conftest import novo_contrato
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra",
                         "valor_original": "100.000,00"})
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    conn = db.get_conn()
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?,?,?,1)",
                           (cid, "unico", "execucao")).lastrowid
        auditoria.registrar(conn, None, "protocolo.criar", "protocolo", pid)
        auditoria.registrar(conn, None, "medicao.protocolo", "medicao", 99999)  # medicao que nao existe mais
    conn.close()
    por_acao = {e["acao"]: e for e in client_admin.get("/api/admin/auditoria").json()["eventos"]}
    assert por_acao["medicao.criar"]["entidade_id"] == str(mid) and por_acao["medicao.criar"]["contrato_id"] == cid
    assert por_acao["protocolo.criar"]["contrato_id"] == cid
    assert por_acao["medicao.protocolo"]["contrato_id"] is None
    assert por_acao["auth.login"]["contrato_id"] is None


def test_auditoria_diz_o_nome_do_objeto_e_nao_o_id_do_banco(client_admin):
    """Administracao > Auditoria: a pessoa, a nota pelo numero dela, a medicao com a obra. O id do banco nao diz nada a
    ninguem, e parece numero de nota ou de medicao."""
    from app import auditoria
    from tests.conftest import novo_contrato
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra",
                         "valor_original": "100.000,00"})
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 8, "tipo": "execucao", "competencia": "2026-07"}).json()["id"]
    maria = client_admin.post("/api/admin/usuarios", json={"nome": "Maria Exemplo", "email": "maria@exemplo.com.br",
                                                           "senha": "senha-forte-123", "perfil": "diretoria"}).json()["id"]
    conn = db.get_conn()
    with db.mutacao(conn):
        nota = conn.execute("INSERT INTO notas_fiscais (coligada, numero, numero_int, emissao, valor_centavos, origem) "
                            "VALUES (1, '000000153', 153, '2026-07-10', 100, 'pdf')").lastrowid
        conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) VALUES (?,?,100,'manual')", (mid, nota))
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?,?,?,1)",
                           (cid, "unico", "execucao")).lastrowid
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?,?)", (pid, mid))
        for acao, entidade, eid in (("nota.confirmacao", "nota_fiscal", nota), ("medicao.valor_atestado", "medicao", mid),
                                    ("protocolo.criar", "protocolo", pid), ("contrato.atualizar", "contrato", cid),
                                    ("medicao.remover_teste", "medicao", 99999), ("cadastro.geral", "cadastro_geral", "sessao_analise")):
            auditoria.registrar(conn, None, acao, entidade, eid)
    conn.close()
    por_acao = {e["acao"]: e["objeto"] for e in client_admin.get("/api/admin/auditoria").json()["eventos"]}
    assert por_acao["usuario.criar"] == "Maria Exemplo" and maria
    assert por_acao["nota.confirmacao"] == "Nota 153 · IC 1/2026"
    assert por_acao["medicao.valor_atestado"] == "8ª Medição · IC 1/2026"
    assert por_acao["protocolo.criar"] == "Protocolo: 8ª Medição · IC 1/2026"
    assert por_acao["contrato.atualizar"] == "IC 1/2026"
    # o que sumiu, e o que nao tem nome, vai nulo: a tela diz so' o tipo
    assert por_acao["medicao.remover_teste"] is None and por_acao["cadastro.geral"] is None
    assert por_acao["auth.login"] is None


def test_auditoria_sabe_nomear_cada_objeto_no_banco_de_verdade(client_admin):
    """As consultas dos nomes rodam contra o esquema atual: coluna que mudar de nome quebra aqui, e nao na tela."""
    from app import auditoria, auditoria_objeto
    conn = db.get_conn()
    with db.mutacao(conn):
        for entidade in (*auditoria_objeto._NOMES, "medicao", "boletim", "espelho", "protocolo", "licitacao"):
            auditoria.registrar(conn, None, "teste.objeto", entidade, 1)
    conn.close()
    r = client_admin.get("/api/admin/auditoria", params={"acao": "teste.objeto"})
    assert r.status_code == 200 and len(r.json()["eventos"]) == len(auditoria_objeto._NOMES) + 5


def test_auditoria_so_diz_a_licitacao_a_quem_ve_licitacoes(client_admin, monkeypatch):
    from app import auditoria, permissoes
    conn = db.get_conn()
    with db.mutacao(conn):
        lid = conn.execute("INSERT INTO lic_certames (chave, resumo, dados) VALUES ('c1', 'a1b2c3d4', "
                           "'{\"sigla_orgao\": \"PME\", \"edital\": \"CE 001/2026\"}')").lastrowid
        auditoria.registrar(conn, None, "licitacoes.favorita", "licitacao", lid)
    conn.close()
    nome = lambda: client_admin.get("/api/admin/auditoria", params={"acao": "licitacoes.favorita"}).json()["eventos"][0]["objeto"]
    assert nome() == "PME · CE 001/2026"
    monkeypatch.setitem(permissoes.PERFIS, "admin", permissoes.PERFIS["admin"] - {"ver_licitacoes"})
    assert nome() is None


def test_saude_traz_a_ultima_leitura_os_processos_e_o_atraso_do_monitor_do_siga(client_admin, monkeypatch):
    # issue #330: sem leitura, nulo; com leitura, o instante (UTC, com fuso explicito), a contagem e se esta' atrasado
    from app import tempo
    UTC = datetime.timezone.utc
    agora = datetime.datetime(2026, 10, 28, 16, 0, tzinfo=UTC)          # quarta, 12h00 em Cuiaba
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora)
    assert client_admin.get("/api/admin/saude").json()["siga"] == {
        "ultima_leitura": None, "atrasado": False, "processos": 0}
    conn = db.get_conn()
    with db.mutacao(conn):
        for numero, lido in (("SINFRA-PRO-2026/00001", "2026-10-28 14:00:00"), ("SINFRA-PRO-2026/00002", "2026-10-28 15:15:00")):
            pid = conn.execute("INSERT INTO siga_processos (numero) VALUES (?)", (numero,)).lastrowid
            conn.execute("INSERT INTO siga_leituras (processo_id, lido_em) VALUES (?,?)", (pid, lido))
    conn.close()
    r = client_admin.get("/api/admin/saude")
    assert r.status_code == 200, r.text
    assert r.json()["siga"] == {"ultima_leitura": "2026-10-28T15:15:00+00:00", "atrasado": False, "processos": 2}
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora + datetime.timedelta(hours=2))   # 14h00: 2h45 sem leitura
    assert client_admin.get("/api/admin/saude").json()["siga"]["atrasado"] is True


def test_saude_so_para_admin(client_admin):
    client_admin.post("/api/admin/usuarios", json={"nome": "Eng", "email": "eng@lotufo.com",
                                                   "senha": "senha-eng-123", "perfil": "engenharia"})
    r = client_admin.post("/api/auth/login", json={"email": "eng@lotufo.com", "senha": "senha-eng-123"})
    client_admin.cookies.clear()
    client_admin.cookies.set("sessao", r.cookies["sessao"])
    client_admin.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert client_admin.get("/api/admin/saude").status_code == 403


# --- #418: bloco Seguranca da Saude: administrador entrando de uma origem nova -------------------------

from fastapi.testclient import TestClient


def _login_de(client, ip, email="admin@lotufo.com", senha="senha-forte-123"):
    r = TestClient(client.app, client=(ip, 50000)).post("/api/auth/login", json={"email": email, "senha": senha})
    assert r.status_code == 200, r.text


def _seguranca(client):
    r = client.get("/api/admin/saude")
    assert r.status_code == 200, r.text
    return r.json()["seguranca"]


def _recuar_logins(dias):
    """Os logins ja' gravados passam a ter acontecido `dias` atras (o registrar carimba com o relogio do banco)."""
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE audit_log SET criado_em=datetime(criado_em, ?) WHERE acao='auth.login'", (f"-{dias} days",))
    conn.close()


def test_seguranca_avisa_administrador_que_entra_de_origem_nova(client_admin):
    # o login do client_admin e' o primeiro desse administrador: a origem dele e' nova
    itens = _seguranca(client_admin)
    assert [(i["nivel"], i["mensagem"]) for i in itens] == [
        ("acao", "Administrador Admin entrou de uma origem nova (testclient)")]
    assert itens[0]["data"].endswith("+00:00")
    _login_de(client_admin, "10.0.0.51")
    _login_de(client_admin, "10.0.0.51")                    # a segunda vez a origem ja' foi vista: um item so'
    assert [i["mensagem"] for i in _seguranca(client_admin)] == [
        "Administrador Admin entrou de uma origem nova (10.0.0.51)",
        "Administrador Admin entrou de uma origem nova (testclient)"]


def test_seguranca_nao_avisa_origem_vista_nos_30_dias_anteriores(client_admin):
    _login_de(client_admin, "10.0.0.52")
    _recuar_logins(10)                                      # testclient e 10.0.0.52 vistos ha' 10 dias
    _login_de(client_admin, "10.0.0.52")
    assert _seguranca(client_admin) == []


def test_seguranca_avisa_origem_vista_so_antes_dos_30_dias(client_admin):
    _recuar_logins(31)                                      # testclient visto ha' 31 dias: fora da janela
    _login_de(client_admin, "testclient")
    assert [i["mensagem"] for i in _seguranca(client_admin)] == [
        "Administrador Admin entrou de uma origem nova (testclient)"]


def test_seguranca_item_fica_7_dias(client_admin, monkeypatch):
    from app import tempo
    agora = tempo.agora_utc()
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora + datetime.timedelta(days=6, hours=23))
    assert len(_seguranca(client_admin)) == 1
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora + datetime.timedelta(days=7, minutes=1))
    assert _seguranca(client_admin) == []


def test_seguranca_nao_avisa_quem_nao_e_administrador_nem_login_falho(client_admin):
    for perfil in ("engenharia", "diretoria"):
        client_admin.post("/api/admin/usuarios", json={"nome": perfil, "email": f"{perfil}@lotufo.com",
                                                       "senha": "senha-forte-123", "perfil": perfil})
        _login_de(client_admin, "10.0.0.53", f"{perfil}@lotufo.com")
    r = TestClient(client_admin.app, client=("10.0.0.54", 50000)).post(
        "/api/auth/login", json={"email": "admin@lotufo.com", "senha": "senha-errada-1"})
    assert r.status_code == 401
    assert [i["mensagem"] for i in _seguranca(client_admin)] == [
        "Administrador Admin entrou de uma origem nova (testclient)"]


def test_pendencias_de_cadastro_trazem_o_grupo_sem_data(client_admin, monkeypatch):
    # issue #656: o aviso de fato sem data sai da agenda da tela Avisos e aparece para o admin, no grupo "Sem data"
    from app import avisos
    # Administracao > Cadastro (prototipo de 03/12/2026): a certidao da empresa (com `entidade_id`) vai para a tela
    # Documentos e a capa do boletim tem tabela propria; nenhum dos dois fica em "Avisos sem data"
    monkeypatch.setattr(avisos, "FONTES", [lambda conn, hoje: [
        avisos.aviso("nota_divergente", "critico", "nota 10 diverge do espelho"),
        {**avisos.aviso("certidao_faltando", "acao", "Consorciada Beta: FGTS sem certidão"), "entidade_id": 3},
        avisos.aviso("capa_valor_contrato_divergente", "acao", "Valor do contrato: capa do SMO diz..."),
        avisos.aviso("execucao_vencendo", "acao", "execução termina", data="2030-01-10", sentido="prazo")]])
    monkeypatch.setattr("app.capa_smo.avisos", lambda conn, hoje: [])
    assert client_admin.get("/api/admin/pendencias-cadastro").json() == {
        "documentos": [], "sem_data": [{"contrato_id": None, "obra": None, "obra_numero": None, "aviso": "nota 10 diverge do espelho"}],
        "capa": [], "ultima_aplicacao": None}


def test_pendencias_de_cadastro_trazem_a_capa_lado_a_lado_e_a_ultima_aplicacao(client_admin, monkeypatch):
    from app import avisos, capa_smo
    monkeypatch.setattr(avisos, "FONTES", [])        # so' a capa (as fontes de aviso leem a capa de verdade)
    conn = db.get_conn()
    conn.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos, numero_curto, "
                 "nome_exibicao) VALUES ('SINFRA', 'IC 1/2026', 'Obra A', 'obra', 100, '001/2026', 'Rodovia MT-1')")
    cid = conn.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia) VALUES (?, 14, 'execucao', '2026-10')", (cid,))
    mid = conn.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    uid = conn.execute("SELECT id FROM usuarios WHERE perfil='admin'").fetchone()[0]
    conn.execute("INSERT INTO cadastro_aplicacoes (usuario_id, aplicado_em, resumo) VALUES (?, '2026-12-02 14:06:00', '{}')", (uid,))
    conn.commit(); conn.close()
    monkeypatch.setattr(capa_smo, "avisos", lambda conn, hoje: [
        {"contrato_id": cid, "medicao_id": mid, "valor_centavos": 100000_00, "campo": "Valor do contrato",
         "formato": "dinheiro", "na_capa": 10100000_00, "no_cadastro": 10000000_00},
        {"contrato_id": cid, "medicao_id": mid, "valor_centavos": None, "campo": "Fim da vigência", "formato": "data",
         "na_capa": "2027-02-28", "no_cadastro": "2026-12-28"}])
    r = client_admin.get("/api/admin/pendencias-cadastro").json()
    assert r["ultima_aplicacao"] == {"aplicado_em": "2026-12-02T14:06:00+00:00", "usuario_id": uid, "usuario": "Admin"}
    assert [(c["campo"], c["titulo"], c["obra_numero"], c["na_capa"], c["no_cadastro"], c["diferenca_centavos"])
            for c in r["capa"]] == [
        ("Fim da vigência", "14ª Medição", "001/2026", "2027-02-28", "2026-12-28", None),
        ("Valor do contrato", "14ª Medição", "001/2026", 10100000_00, 10000000_00, 100000_00)]


def test_seguranca_negada_a_engenharia_e_diretoria(client_admin):
    for perfil in ("engenharia", "diretoria"):
        client_admin.post("/api/admin/usuarios", json={"nome": perfil, "email": f"{perfil}@lotufo.com",
                                                       "senha": "senha-forte-123", "perfil": perfil})
        c = TestClient(client_admin.app)
        r = c.post("/api/auth/login", json={"email": f"{perfil}@lotufo.com", "senha": "senha-forte-123"})
        c.cookies.set("sessao", r.cookies["sessao"])
        assert c.get("/api/admin/saude").status_code == 403


def test_pendencias_de_cadastro_so_do_admin(client_admin):
    # issue #649: a garantia cujo ultimo registro venceu sai dos avisos de todo perfil e vai para a lista do admin;
    # engenharia e diretoria recebem 403 na rota
    conn = db.get_conn()
    conn.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos, "
                 "garantia_apolice, garantia_vigencia_fim) VALUES ('SINFRA', 'IC 1/2026', 'Obra A', 'obra', 100, "
                 "'AP-1', '2020-03-05')")
    cid = conn.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    conn.commit(); conn.close()
    r = client_admin.get("/api/admin/pendencias-cadastro")
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"documentos", "sem_data", "capa", "ultima_aplicacao"}
    assert r.json()["documentos"] == [{"contrato_id": cid, "obra": "Obra A", "obra_numero": None,
                                       "falta": "Último registro da garantia venceu em 05/03/2020",
                                       "desde": "2020-03-05", "aba": "prazos"}]
    assert not [a for a in client_admin.get("/api/inicio").json()["avisos"] if a["tipo"] == "garantia_vencendo"]
    for perfil in ("engenharia", "diretoria"):
        client_admin.post("/api/admin/usuarios", json={"nome": perfil, "email": f"{perfil}@lotufo.com",
                                                       "senha": "senha-forte-123", "perfil": perfil})
        c = TestClient(client_admin.app)
        r = c.post("/api/auth/login", json={"email": f"{perfil}@lotufo.com", "senha": "senha-forte-123"})
        c.cookies.set("sessao", r.cookies["sessao"])
        assert c.get("/api/admin/pendencias-cadastro").status_code == 403
        assert not [a for a in c.get("/api/inicio").json()["avisos"] if a["tipo"] == "garantia_vencendo"]
    assert TestClient(client_admin.app).get("/api/admin/pendencias-cadastro").status_code == 401


def _novo(client, nome, email, perfil):
    r = client.post("/api/admin/usuarios", json={"nome": nome, "email": email, "senha": "senha-forte-123", "perfil": perfil})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_seguranca_vale_o_perfil_no_momento_do_login(client_admin):
    # Gate Sol S2: promovida depois do login nao vira "Administrador entrou"; rebaixada depois continua avisando
    promovida = _novo(client_admin, "Promovida", "promovida@lotufo.com", "engenharia")
    rebaixada = _novo(client_admin, "Rebaixada", "rebaixada@lotufo.com", "admin")
    _login_de(client_admin, "10.0.0.61", "promovida@lotufo.com")
    _login_de(client_admin, "10.0.0.62", "rebaixada@lotufo.com")
    assert client_admin.put(f"/api/admin/usuarios/{promovida}", json={"perfil": "admin"}).status_code == 200
    assert client_admin.put(f"/api/admin/usuarios/{rebaixada}", json={"perfil": "engenharia"}).status_code == 200
    assert [i["mensagem"] for i in _seguranca(client_admin)] == [
        "Administrador Rebaixada entrou de uma origem nova (10.0.0.62)",
        "Administrador Admin entrou de uma origem nova (testclient)"]
    # ja' administradora: a origem que ela usou como engenharia nos 30 dias anteriores conta como vista; outra, nao
    _login_de(client_admin, "10.0.0.61", "promovida@lotufo.com")
    _login_de(client_admin, "10.0.0.63", "promovida@lotufo.com")
    assert [i["mensagem"] for i in _seguranca(client_admin)][0] == "Administrador Promovida entrou de uma origem nova (10.0.0.63)"
    assert len(_seguranca(client_admin)) == 3


def test_seguranca_login_sem_perfil_gravado_usa_o_perfil_de_hoje(client_admin):
    # login gravado antes do perfil ir para o evento: vale o perfil atual da pessoa
    from app import auditoria
    eng = _novo(client_admin, "Engenheira da obra", "eng@lotufo.com", "engenharia")
    admin_id = client_admin.get("/api/auth/eu").json()["id"]
    conn = db.get_conn()
    with db.mutacao(conn):
        auditoria.registrar(conn, admin_id, "auth.login", depois={"origem": "10.0.0.64", "navegador": None})
        auditoria.registrar(conn, eng, "auth.login", depois={"origem": "10.0.0.65", "navegador": None})
    conn.close()
    assert [i["mensagem"] for i in _seguranca(client_admin)] == [
        "Administrador Admin entrou de uma origem nova (10.0.0.64)",
        "Administrador Admin entrou de uma origem nova (testclient)"]


def test_seguranca_devolve_no_maximo_20_e_diz_quantos_ficaram_de_fora(client_admin):
    # Gate Sol S3: a lista tem teto; o que passa dele vira contagem
    from app import auditoria, seguranca
    assert client_admin.get("/api/admin/saude").json()["seguranca_fora"] == 0
    admin_id = client_admin.get("/api/auth/eu").json()["id"]
    conn = db.get_conn()
    with db.mutacao(conn):
        for i in range(25):
            auditoria.registrar(conn, admin_id, "auth.login",
                                depois={"origem": f"10.0.3.{i}", "navegador": None, "perfil": "admin"})
    conn.close()
    corpo = client_admin.get("/api/admin/saude").json()
    assert seguranca.ITENS_NA_TELA == 20
    assert (len(corpo["seguranca"]), corpo["seguranca_fora"]) == (20, 6)       # 25 + o login do client_admin
    assert corpo["seguranca"][0]["mensagem"].endswith("(10.0.3.24)")            # do mais novo ao mais antigo


def test_copia_dono_botao_so_admin_e_sem_chave_nao_gera(client_admin):
    # issue #419: sem chave publica, o botao responde "Cópia de segurança por e-mail não configurada" e nada e' gerado
    from app import backup
    r = client_admin.post("/api/admin/copia-dono")
    assert r.status_code == 409 and r.json()["detail"] == "Cópia de segurança por e-mail não configurada"
    assert not (backup.pasta_local() / "dono").exists()
    s = client_admin.get("/api/admin/backup").json()
    assert s["copia_dono_configurada"] is False and s["ultima_copia_dono"] is None

    client_admin.post("/api/admin/usuarios", json={"nome": "Eng", "email": "eng@lotufo.com",
                                                   "senha": "senha-eng-123", "perfil": "engenharia"})
    r = client_admin.post("/api/auth/login", json={"email": "eng@lotufo.com", "senha": "senha-eng-123"})
    client_admin.cookies.clear()
    client_admin.cookies.set("sessao", r.cookies["sessao"])
    client_admin.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert client_admin.post("/api/admin/copia-dono").status_code == 403


def test_copia_dono_botao_gera_e_a_saude_mostra_a_data(client_admin, tmp_path, monkeypatch):
    import pytest
    pytest.importorskip("pyrage")
    from pyrage import x25519
    from app import backup, db
    chave = tmp_path / "chave-publica-dono.txt"  # fora de pastas compartilhadas entre testes
    chave.write_text(str(x25519.Identity.generate().to_public()), encoding="utf-8")
    monkeypatch.setenv("DASH_CHAVE_PUBLICA_DONO", str(chave))
    monkeypatch.delenv("DASH_CADASTRO_DIR", raising=False)  # nunca empacota o cadastro real
    backup.criar_snapshot(db.db_path(), backup.pasta_local())
    r = client_admin.post("/api/admin/copia-dono")
    assert r.status_code == 200, r.text
    assert (backup.pasta_local() / "dono" / r.json()["arquivo"]).exists()
    s = client_admin.get("/api/admin/backup").json()
    assert s["copia_dono_configurada"] is True and s["ultima_copia_dono"] and s["copia_dono_atrasada"] is False
    assert "ultima_copia_dono" in backup.estado()

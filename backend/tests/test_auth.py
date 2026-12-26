import sqlite3

from fastapi.testclient import TestClient

from app import auditoria, db, auth

def _conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    conn = db.get_conn(); db.migrate(conn); return conn

def test_criar_e_autenticar(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123")["nome"] == "Leo"
    assert auth.autenticar(conn, "leo@lotufo.com", "errada") is None

def test_lockout_apos_5_falhas(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    for _ in range(5):
        auth.autenticar(conn, "leo@lotufo.com", "errada")
    # mesmo com senha certa, bloqueado
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is None

def test_sessao(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    token, csrf = auth.criar_sessao(conn, uid)
    s = auth.sessao_valida(conn, token)
    assert s["usuario_id"] == uid and s["csrf_token"] == csrf
    assert auth.sessao_valida(conn, "token-invalido") is None

def test_login_endpoint(client):
    # seed via app (usa o mesmo banco do client)
    r = client.post("/api/auth/login", json={"email": "x@x.com", "senha": "y"})
    assert r.status_code == 401


# --- testes adicionais (nao previstos no brief) -------------------------------

def _seed(email="leo@lotufo.com", senha="senha-forte-123", perfil="admin"):
    conn = db.get_conn()
    db.migrate(conn)
    uid = auth.criar_usuario(conn, "Leo", email, senha, perfil)
    conn.close()
    return uid

def _login(client, email="leo@lotufo.com", senha="senha-forte-123"):
    r = client.post("/api/auth/login", json={"email": email, "senha": senha})
    assert r.status_code == 200, r.text
    # cookie secure nao volta sozinho em http://testserver: injetar na jar do client
    token = r.cookies.get("sessao") or client.cookies.get("sessao")
    client.cookies.set("sessao", token)
    return r.json(), token

def test_fluxo_login_eu_logout(client):
    _seed()
    corpo, token = _login(client)
    assert corpo["nome"] == "Leo" and corpo["perfil"] == "admin" and corpo["csrf"]
    assert corpo["email"] == "leo@lotufo.com"      # gate Sol S6 (10/10/2026): login e /eu dizem o e-mail

    r = client.get("/api/auth/eu")
    assert r.status_code == 200
    assert r.json()["email"] == "leo@lotufo.com"
    assert "senha_hash" not in r.json()
    # #829: as permissoes do perfil, para a tela decidir o menu e a rota pela regra do servidor
    assert r.json()["permissoes"] == ["administrar", "editar_cadastros", "editar_config_fiscal", "editar_licitacoes", "ver_licitacoes", "ver_paineis",
                                      "ver_siga"]
    # /eu devolve o csrf da sessao: e assim que o front o recupera depois de um F5
    assert r.json()["csrf"] == corpo["csrf"]

    r = client.post("/api/auth/logout")
    assert r.status_code == 200
    client.cookies.set("sessao", token)  # cookie continua no cliente, sessao morreu
    assert client.get("/api/auth/eu").status_code == 401

def test_csrf_de_eu_serve_para_mutacao(client_admin):
    # simula o F5: o front perdeu o token (so vive em memoria) e o recupera pelo /eu
    del client_admin.headers["X-CSRF-Token"]
    assert client_admin.post("/api/rm/sincronizar").status_code == 403
    client_admin.headers["X-CSRF-Token"] = client_admin.get("/api/auth/eu").json()["csrf"]
    # passou pelo CSRF; 422 = RM nao configurado neste servidor de teste
    assert client_admin.post("/api/rm/sincronizar").status_code == 422

def test_eu_sem_cookie_401(client):
    assert client.get("/api/auth/eu").status_code == 401

def test_cookie_login_e_httponly_e_samesite(client):
    _seed()
    r = client.post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "senha-forte-123"})
    set_cookie = r.headers["set-cookie"].lower()
    assert "httponly" in set_cookie
    assert "samesite=strict" in set_cookie
    assert "secure" in set_cookie
    # o token do cookie nao e o que esta gravado no banco (guardamos o hash)
    token = r.cookies.get("sessao") or client.cookies.get("sessao")
    conn = db.get_conn()
    assert conn.execute("SELECT 1 FROM sessoes WHERE token_hash=?", (token,)).fetchone() is None
    assert auth.sessao_valida(conn, token) is not None
    conn.close()

def test_sessao_expirada(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    token, _ = auth.criar_sessao(conn, uid)
    conn.execute("UPDATE sessoes SET expira_em='2000-01-01T00:00:00+00:00'")
    conn.commit()
    assert auth.sessao_valida(conn, token) is None

def test_encerrar_sessao(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    token, _ = auth.criar_sessao(conn, uid)
    auth.encerrar_sessao(conn, token)
    assert auth.sessao_valida(conn, token) is None

def test_login_zera_tentativas(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    for _ in range(3):
        auth.autenticar(conn, "leo@lotufo.com", "errada")
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is not None
    row = conn.execute("SELECT tentativas_falhas, bloqueado_ate FROM usuarios").fetchone()
    assert row["tentativas_falhas"] == 0 and row["bloqueado_ate"] is None

def test_usuario_inativo_nao_autentica(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    conn.execute("UPDATE usuarios SET ativo=0")
    conn.commit()
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is None

def test_email_case_insensitive(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "LEO@Lotufo.com", "senha-forte-123", "admin")
    assert auth.autenticar(conn, "leo@LOTUFO.com", "senha-forte-123") is not None

def test_senha_nao_fica_em_texto_claro(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    h = conn.execute("SELECT senha_hash FROM usuarios").fetchone()["senha_hash"]
    assert "senha-forte-123" not in h
    assert h.startswith("$argon2")

def test_sessao_de_usuario_desativado_nao_vale(client):
    # revisao round 1, IMPORTANT 1: desativar o usuario tem que matar a sessao viva
    _seed()
    _login(client)
    assert client.get("/api/auth/eu").status_code == 200

    conn = db.get_conn()
    conn.execute("UPDATE usuarios SET ativo=0")
    conn.commit()
    conn.close()

    assert client.get("/api/auth/eu").status_code == 401

def test_autenticar_email_inexistente(tmp_path, monkeypatch):
    # revisao round 1, IMPORTANT 2: com o verify dummy no caminho, o retorno segue None
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    assert auth.autenticar(conn, "ninguem@lotufo.com", "senha-forte-123") is None
    assert auth.autenticar(conn, "ninguem@lotufo.com", "qualquer") is None

def test_autenticar_bloqueado_retorna_none(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    conn.execute("UPDATE usuarios SET bloqueado_ate=?",
                 ((auth._agora() + auth.timedelta(minutes=10)).isoformat(),))
    conn.commit()
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is None

def test_exigir_csrf(client):
    from fastapi import Depends
    from app.api_auth import exigir_csrf
    _seed()
    corpo, _ = _login(client)

    @client.app.post("/api/_teste_csrf")
    def _protegido(usuario: dict = Depends(exigir_csrf)):
        return {"ok": True}

    assert client.post("/api/_teste_csrf").status_code == 403
    assert client.post("/api/_teste_csrf", headers={"X-CSRF-Token": "errado"}).status_code == 403
    r = client.post("/api/_teste_csrf", headers={"X-CSRF-Token": corpo["csrf"]})
    assert r.status_code == 200

def test_login_recusa_email_longo_demais(client):
    # A tentativa falha grava o e-mail digitado no log de auditoria, que e' append-only:
    # sem teto de tamanho, uma string arbitrariamente grande incha o log de graca.
    # 254 e' o limite pratico de um endereco de e-mail (RFC), entao nada legitimo cai aqui.
    r = client.post("/api/auth/login", json={"email": "a" * 300, "senha": "y"})
    assert r.status_code == 422

def test_autenticar_hash_corrompido_retorna_none(tmp_path, monkeypatch):
    # senha_hash corrompido levanta InvalidHashError: nao pode virar 500, tem que
    # retornar None e NAO incrementar o contador (e problema de dado, nao senha errada).
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    conn.execute("UPDATE usuarios SET senha_hash='lixo-nao-argon2' WHERE id=?", (uid,))
    conn.commit()
    assert auth.autenticar(conn, "leo@lotufo.com", "qualquer-senha") is None
    assert conn.execute("SELECT tentativas_falhas FROM usuarios WHERE id=?", (uid,)).fetchone()["tentativas_falhas"] == 0


def test_cookie_sem_secure_com_DASH_SEM_TLS(client, monkeypatch):
    # producao HTTP na rede interna: sem "Secure" o navegador aceita o cookie em http://
    from app import auth, db
    conn = db.get_conn()
    auth.criar_usuario(conn, "U", "u@l.com", "senha-forte-123", "engenharia")
    conn.close()
    monkeypatch.setenv("DASH_SEM_TLS", "1")
    r = client.post("/api/auth/login", json={"email": "u@l.com", "senha": "senha-forte-123"})
    assert r.status_code == 200
    assert "secure" not in r.headers["set-cookie"].lower()
    assert "httponly" in r.headers["set-cookie"].lower()


# --- A-06 (testes de quebra 10/10/2026): contador de senhas erradas atomico ---------------

def test_dez_falhas_em_paralelo_bloqueiam_a_conta(tmp_path, monkeypatch):
    # Antes: cada tentativa lia `tentativas_falhas` fora da transacao e gravava "lido + 1";
    # 10 tentativas simultaneas gravavam 1 e o bloqueio nunca chegava (a senha certa entrava).
    import threading
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    largada = threading.Barrier(10)

    def tentar():
        c = db.get_conn()
        try:
            largada.wait()
            auth.autenticar(c, "leo@lotufo.com", "errada")
        finally:
            c.close()

    threads = [threading.Thread(target=tentar) for _ in range(10)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    row = conn.execute("SELECT bloqueado_ate FROM usuarios WHERE id=?", (uid,)).fetchone()
    assert row["bloqueado_ate"] is not None
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is None
    # bloqueio vencido (gravado no passado): a senha certa volta a entrar
    conn.execute("UPDATE usuarios SET bloqueado_ate=? WHERE id=?",
                 ((auth._agora() - auth.timedelta(minutes=1)).isoformat(), uid))
    conn.commit()
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-forte-123") is not None


# --- A-10 (testes de quebra 10/10/2026): texto do campo e-mail na auditoria ---------------

# #418: a origem e o navegador vao junto; o TestClient conecta como "testclient" e se apresenta com esse nome
TESTCLIENT = {"origem": "testclient", "navegador": "testclient"}

def _ultima_falha():
    import json
    conn = db.get_conn()
    try:
        row = conn.execute("SELECT depois FROM audit_log WHERE acao='auth.login_falha' ORDER BY id DESC LIMIT 1").fetchone()
    finally:
        conn.close()
    return json.loads(row["depois"])

def test_login_falho_com_texto_que_nao_e_email_nao_grava_o_texto(client):
    # quem cola a senha no campo e-mail deixava a senha no log append-only
    r = client.post("/api/auth/login", json={"email": "minha frase secreta 123", "senha": "x"})
    assert r.status_code == 401
    depois = _ultima_falha()
    assert "minha frase secreta 123" not in str(depois)
    # gate Sol S6: so' a faixa do tamanho, nao o numero exato de caracteres
    assert depois == {"email": None, "motivo": "texto inválido no campo e-mail", "faixa": "17-32", **TESTCLIENT}

def test_login_falho_com_senha_que_parece_email_sem_dominio_nao_grava(client):
    # gate Sol S3: "Senha@2026" passava pelo padrao (um "@" e sem espaco) e ia a' auditoria
    for texto, faixa in (("Senha@2026", "1-16"), ("x" * 40 + "@algo", ">32")):
        assert client.post("/api/auth/login", json={"email": texto, "senha": "x"}).status_code == 401
        assert _ultima_falha() == {"email": None, "motivo": "texto inválido no campo e-mail", "faixa": faixa, **TESTCLIENT}

def test_login_falho_com_email_grava_o_email(client):
    r = client.post("/api/auth/login", json={"email": "Fulano@Exemplo.com", "senha": "x"})
    assert r.status_code == 401
    assert _ultima_falha() == {"email": "fulano@exemplo.com", **TESTCLIENT}


# --- Gate Sol S1 (10/10/2026): troca de senha nao desfaz a redefinicao concorrente do admin -----

def test_trocar_senha_nao_sobrescreve_redefinicao_concorrente(tmp_path, monkeypatch):
    import pytest
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "engenharia")
    token, _ = auth.criar_sessao(conn, uid)
    real = auth._ph

    class _AdminNoMeio:
        """Enquanto o Argon2 da troca roda, o admin redefine a senha por outra conexao."""
        disparou = False
        def hash(self, senha):
            if not self.disparou and senha == "senha-do-atacante":
                self.disparou = True
                outra = db.get_conn()
                try:
                    auth.redefinir_senha(outra, None, uid, "senha-do-admin-99")
                finally:
                    outra.close()
            return real.hash(senha)
        def __getattr__(self, nome):
            return getattr(real, nome)

    monkeypatch.setattr(auth, "_ph", _AdminNoMeio())
    with pytest.raises(ValueError):
        auth.trocar_senha(conn, uid, "senha-forte-123", "senha-do-atacante", token)
    monkeypatch.setattr(auth, "_ph", real)
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-do-atacante") is None
    assert auth.autenticar(conn, "leo@lotufo.com", "senha-do-admin-99") is not None


# --- a sessao so' nasce se a senha conferida ainda e' a guardada e a conta continua ativa ----------

def _entrar_com_mudanca_no_meio(client, monkeypatch, mudar):
    """O login confere a senha; antes de a sessao nascer, `mudar(conn)` grava por outra conexao."""
    real = auth.autenticar

    def autenticar(conn, email, senha):
        u = real(conn, email, senha)
        outra = db.get_conn()
        try:
            mudar(outra)
        finally:
            outra.close()
        return u

    monkeypatch.setattr(auth, "autenticar", autenticar)
    r = client.post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "senha-forte-123"})
    monkeypatch.setattr(auth, "autenticar", real)
    conn = db.get_conn()
    try:
        sessoes = conn.execute("SELECT COUNT(*) FROM sessoes").fetchone()[0]
        acoes = [a["acao"] for a in conn.execute("SELECT acao FROM audit_log WHERE acao LIKE 'auth.%' ORDER BY id")]
    finally:
        conn.close()
    return r, sessoes, acoes


def test_login_com_a_senha_velha_e_recusado_se_ela_foi_redefinida_no_meio(client, monkeypatch):
    uid = _seed()
    r, sessoes, acoes = _entrar_com_mudanca_no_meio(
        client, monkeypatch, lambda c: auth.redefinir_senha(c, None, uid, "senha-do-admin-99"))
    assert (r.status_code, sessoes, acoes) == (401, 0, ["auth.login_falha"])
    assert "sessao" not in r.cookies
    _login(client, senha="senha-do-admin-99")


def test_login_e_recusado_se_a_conta_foi_desativada_no_meio(client, monkeypatch):
    uid = _seed()

    def desativar(c):
        with db.mutacao(c):
            c.execute("UPDATE usuarios SET ativo=0 WHERE id=?", (uid,))

    r, sessoes, acoes = _entrar_com_mudanca_no_meio(client, monkeypatch, desativar)
    assert (r.status_code, sessoes, acoes) == (401, 0, ["auth.login_falha"])


# --- #4: canal de tempo no login ------------------------------------------------------------
# Conta existente com senha errada roda um verify argon2 E grava o contador (BEGIN IMMEDIATE e
# commit com pagina alterada, que custa a escrita no WAL). "E-mail inexistente" e "conta
# bloqueada" tem que pagar o mesmo par de custos, senao o tempo entrega quais e-mails tem conta.

def _custo(conn, monkeypatch, email, senha):
    """Conta os verify argon2, as transacoes de escrita e se alguma pagina foi gravada."""
    contagem = {"verify": 0}
    real = auth._ph

    class _Contador:
        def verify(self, h, s):
            contagem["verify"] += 1
            return real.verify(h, s)
        def __getattr__(self, nome):
            return getattr(real, nome)

    monkeypatch.setattr(auth, "_ph", _Contador())
    import os
    wal = conn.execute("PRAGMA database_list").fetchone()["file"] + "-wal"
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")  # WAL zerado: o que crescer e' desta chamada
    assert os.path.getsize(wal) == 0
    sql = []
    conn.set_trace_callback(sql.append)
    try:
        assert auth.autenticar(conn, email, senha) is None
    finally:
        conn.set_trace_callback(None)
        monkeypatch.setattr(auth, "_ph", real)
    # "escreveu" = pagina gravada no WAL (o custo real); contar linhas alteradas nao serve, porque um
    # UPDATE que nao muda o valor conta linha mas nao grava pagina
    return {"verify": contagem["verify"],
            "begin_immediate": sum(1 for s in sql if s.strip().upper().startswith("BEGIN IMMEDIATE")),
            "escreveu": os.path.getsize(wal) > 0}

def _usuarios(conn):
    return [tuple(r) for r in conn.execute("SELECT * FROM usuarios ORDER BY id")]

def test_login_inexistente_custa_o_mesmo_que_senha_errada(tmp_path, monkeypatch):
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    existente = _custo(conn, monkeypatch, "leo@lotufo.com", "errada")
    assert existente == {"verify": 1, "begin_immediate": 1, "escreveu": True}
    antes = _usuarios(conn)
    assert _custo(conn, monkeypatch, "ninguem@lotufo.com", "errada") == existente
    # a escrita equivalente nao deixa rastro: nenhum dado de usuario muda
    assert _usuarios(conn) == antes

def test_login_bloqueado_custa_o_mesmo_que_senha_errada(tmp_path, monkeypatch):
    # igualado o inexistente ao existente, o bloqueado (que nao gravava) viraria o caminho distinguivel
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    auth.criar_usuario(conn, "Ana", "ana@lotufo.com", "senha-forte-456", "engenharia")
    conn.execute("UPDATE usuarios SET bloqueado_ate=? WHERE email='ana@lotufo.com'",
                 ((auth._agora() + auth.timedelta(minutes=10)).isoformat(),))
    conn.commit()
    existente = _custo(conn, monkeypatch, "leo@lotufo.com", "errada")
    antes = _usuarios(conn)
    assert _custo(conn, monkeypatch, "ana@lotufo.com", "senha-forte-456") == existente
    assert _usuarios(conn) == antes

def test_login_com_hash_corrompido_paga_verify_e_escrita(tmp_path, monkeypatch):
    # o hash invalido falha sem gastar o argon2: a resposta rapida entregaria a conta
    conn = _conn(tmp_path, monkeypatch)
    auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    auth.criar_usuario(conn, "Ana", "ana@lotufo.com", "senha-forte-456", "engenharia")
    conn.execute("UPDATE usuarios SET senha_hash='lixo-nao-argon2' WHERE email='ana@lotufo.com'")
    conn.commit()
    antes = _usuarios(conn)
    custo = _custo(conn, monkeypatch, "ana@lotufo.com", "qualquer")
    # gate Sol S1: exatamente um verify, como os outros caminhos (o formato e' conferido sem argon2)
    assert custo == {"verify": 1, "begin_immediate": 1, "escreveu": True}
    assert _usuarios(conn) == antes

def test_login_sem_nenhum_usuario_nao_quebra(tmp_path, monkeypatch):
    # banco vazio: a escrita equivalente nao tem linha onde gravar, e nao ha conta a esconder
    conn = _conn(tmp_path, monkeypatch)
    custo = _custo(conn, monkeypatch, "ninguem@lotufo.com", "qualquer")
    assert custo["verify"] == 1 and custo["begin_immediate"] == 1
    assert _usuarios(conn) == []

def test_endpoint_responde_igual_em_toda_recusa(client):
    # gate Sol S3: inexistente, senha errada, bloqueada e hash invalido: mesmo status, mesma
    # mensagem e o mesmo evento de auditoria (so' o e-mail digitado muda)
    import json
    _seed("leo@lotufo.com")
    _seed("bloq@lotufo.com")
    _seed("lixo@lotufo.com")
    _seed("cortado@lotufo.com")
    conn = db.get_conn()
    conn.execute("UPDATE usuarios SET bloqueado_ate=? WHERE email='bloq@lotufo.com'",
                 ((auth._agora() + auth.timedelta(minutes=10)).isoformat(),))
    conn.execute("UPDATE usuarios SET senha_hash='lixo-nao-argon2' WHERE email='lixo@lotufo.com'")
    # revisor, 2a rodada: hash real cortado no fim passa no formato, mas o verify levanta
    # VerificationError (nao InvalidHashError) -- antes virava 500 e entregava a conta
    conn.execute("UPDATE usuarios SET senha_hash=substr(senha_hash, 1, length(senha_hash) - 10) "
                 "WHERE email='cortado@lotufo.com'")
    conn.commit()
    respostas = []
    for email in ("ninguem@lotufo.com", "leo@lotufo.com", "bloq@lotufo.com", "lixo@lotufo.com",
                  "cortado@lotufo.com"):
        r = client.post("/api/auth/login", json={"email": email, "senha": "senha-errada-1"})
        ultimo = conn.execute("SELECT usuario_id, acao, entidade, entidade_id, depois FROM audit_log "
                              "ORDER BY id DESC LIMIT 1").fetchone()
        respostas.append((r.status_code, r.json()["detail"], tuple(ultimo)[:4], json.loads(ultimo["depois"]) == {"email": email, **TESTCLIENT}))
    conn.close()
    assert len(set(respostas)) == 1, respostas
    assert respostas[0][0] == 401

def test_escrita_equivalente_em_paralelo_preserva_os_contadores(tmp_path, monkeypatch):
    # gate Sol S3: logins inexistentes concorrentes com senhas erradas reais na conta-alvo da escrita
    # equivalente (a de menor id): o contador termina exatamente no numero de senhas erradas
    import threading
    conn = _conn(tmp_path, monkeypatch)
    uid = auth.criar_usuario(conn, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    largada = threading.Barrier(8)

    def tentar(email):
        c = db.get_conn()
        try:
            largada.wait()
            auth.autenticar(c, email, "errada")
        finally:
            c.close()

    emails = ["ninguem@lotufo.com"] * 5 + ["leo@lotufo.com"] * 3
    threads = [threading.Thread(target=tentar, args=(e,)) for e in emails]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    row = conn.execute("SELECT tentativas_falhas, bloqueado_ate FROM usuarios WHERE id=?", (uid,)).fetchone()
    assert (row["tentativas_falhas"], row["bloqueado_ate"]) == (3, None)


# --- #3: limite de tentativas de login por origem (decisao do dono de 19/10/2026: 20 erradas por IP em 15 min) ---


def _de(client, ip):
    """Outro client na MESMA app (mesmo limite em memoria), vindo de outro IP."""
    return TestClient(client.app, client=(ip, 50000))

def _conta():
    conn = db.get_conn()
    try:
        return conn.execute("SELECT tentativas_falhas, bloqueado_ate FROM usuarios WHERE email='leo@lotufo.com'").fetchone()
    finally:
        conn.close()

def _esgotar(c, n=None):
    # e-mail inexistente: gasta a cota do IP sem trancar conta nenhuma
    for i in range(auth.LIMITE_ORIGEM if n is None else n):
        assert c.post("/api/auth/login", json={"email": f"x{i}@exemplo.com.br", "senha": "errada"}).status_code == 401

def _entrar(c, senha="senha-forte-123"):
    return c.post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": senha})

def test_limite_por_origem_e_o_decidido():
    assert (auth.LIMITE_ORIGEM, auth.JANELA_ORIGEM_MIN) == (20, 15)

def test_ip_acima_do_teto_recebe_429_sem_contar_contra_a_conta(client):
    _seed()
    atacante = _de(client, "10.0.0.66")
    _esgotar(atacante)
    r = _entrar(atacante, "errada")
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) > 0
    assert "tentativas" in r.json()["detail"]
    linha = _conta()
    assert linha["tentativas_falhas"] == 0 and linha["bloqueado_ate"] is None
    # recusa antes de conferir: nem a senha certa entra por esse IP enquanto durar a janela
    assert _entrar(atacante).status_code == 429

def test_login_certo_de_outro_ip_entra_enquanto_um_ip_abusa(client):
    _seed()
    atacante = _de(client, "10.0.0.66")
    _esgotar(atacante)
    assert _entrar(atacante, "errada").status_code == 429
    assert _entrar(_de(client, "10.0.0.7")).status_code == 200

def test_login_certo_nao_gasta_a_cota_do_ip(client):
    _seed()
    c = _de(client, "10.0.0.8")
    _esgotar(c, auth.LIMITE_ORIGEM - 1)
    for _ in range(3):
        assert _entrar(c).status_code == 200
    assert c.post("/api/auth/login", json={"email": "y@exemplo.com.br", "senha": "y"}).status_code == 401
    assert c.post("/api/auth/login", json={"email": "y@exemplo.com.br", "senha": "y"}).status_code == 429

def test_cota_do_ip_volta_depois_da_janela(client, monkeypatch):
    _seed()
    agora = [1000.0]
    monkeypatch.setattr(auth, "_relogio", lambda: agora[0])
    c = _de(client, "10.0.0.9")
    _esgotar(c)
    assert _entrar(c).status_code == 429
    agora[0] += auth.JANELA_ORIGEM_MIN * 60 - 1
    assert _entrar(c).status_code == 429
    agora[0] += 2
    assert _entrar(c).status_code == 200

def test_producao_nao_aceita_x_forwarded_for():
    # revisor-adversarial: o uvicorn aceita X-Forwarded-For de 127.0.0.1 por padrao; quem tem sessao no servidor
    # trocaria de "origem" a cada pedido e furaria a cota. Sem proxy na frente, a origem e' so' a conexao.
    import pathlib
    script = (pathlib.Path(__file__).resolve().parents[2] / "scripts" / "rodar_producao.ps1").read_text(encoding="utf-8")
    comandos = [linha for linha in script.splitlines() if "-m uvicorn" in linha]
    assert len(comandos) == 2
    assert all("--no-proxy-headers" in c for c in comandos)

def test_origem_e_a_conexao_mesmo_com_x_forwarded_for(client):
    # o codigo nao le o cabecalho por conta propria: trocar o X-Forwarded-For nao da' cota nova
    c = _de(client, "10.0.0.11")
    for i in range(auth.LIMITE_ORIGEM):
        assert c.post("/api/auth/login", json={"email": f"z{i}@exemplo.com.br", "senha": "y"},
                      headers={"X-Forwarded-For": f"192.0.2.{i}"}).status_code == 401
    assert c.post("/api/auth/login", json={"email": "z@exemplo.com.br", "senha": "y"},
                  headers={"X-Forwarded-For": "192.0.2.200"}).status_code == 429

def test_tentativa_que_cai_em_banco_ocupado_conta_para_o_ip(client, monkeypatch):
    # /code-review: a senha ja' foi conferida quando o contador da conta esbarra no lock; o 503 nao devolve a vaga
    def ocupado(*a, **k):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(auth, "autenticar", ocupado)
    c = _de(client, "10.0.0.10")
    for _ in range(auth.LIMITE_ORIGEM):
        assert _entrar(c, "errada").status_code == 503
    assert _entrar(c, "errada").status_code == 429

def test_limite_por_origem_em_paralelo_nao_passa_do_teto():
    import threading
    lim = auth.LimitePorOrigem()
    aceitas = []
    def tentar():
        if lim.reservar("10.0.0.1") is not None:
            aceitas.append(1)
    ts = [threading.Thread(target=tentar) for _ in range(3 * auth.LIMITE_ORIGEM)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(aceitas) == auth.LIMITE_ORIGEM


# --- #418: o login grava de onde e com que navegador a pessoa entrou (ou tentou entrar) -----------

CHROME_WINDOWS = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/130.0.0.0 Safari/537.36")

def _ultimo(acao):
    import json
    conn = db.get_conn()
    try:
        row = conn.execute("SELECT usuario_id, depois FROM audit_log WHERE acao=? ORDER BY id DESC LIMIT 1", (acao,)).fetchone()
        return row["usuario_id"], json.loads(row["depois"]), auditoria.verificar_cadeia(conn)
    finally:
        conn.close()

def test_login_grava_origem_e_navegador_no_evento(client):
    uid = _seed()
    r = _de(client, "10.0.0.21").post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "senha-forte-123"},
                                       headers={"User-Agent": CHROME_WINDOWS})
    assert r.status_code == 200, r.text
    # a cadeia continua integra: o evento passa pelo registrar, so' com o `depois` preenchido. Gate Sol S2: o perfil
    # de quem entrou vai junto (o alerta de origem nova vale pelo perfil no momento do login, nao pelo de hoje)
    assert _ultimo("auth.login") == (uid, {"origem": "10.0.0.21", "navegador": CHROME_WINDOWS, "perfil": "admin"}, True)

def test_login_falho_grava_origem_e_navegador_junto_do_email(client):
    _seed()
    r = _de(client, "10.0.0.22").post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "errada"},
                                       headers={"User-Agent": CHROME_WINDOWS})
    assert r.status_code == 401
    # sem perfil no login falho: diria que a conta existe (e qual o perfil dela) a quem le a auditoria do e-mail digitado
    assert _ultimo("auth.login_falha") == (None, {"email": "leo@lotufo.com", "origem": "10.0.0.22",
                                                  "navegador": CHROME_WINDOWS}, True)

def test_user_agent_longo_e_cortado_em_200_caracteres(client):
    _seed()
    longo = "Mozilla/5.0 " + "x" * 500
    c = _de(client, "10.0.0.23")
    assert c.post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "senha-forte-123"},
                  headers={"User-Agent": longo}).status_code == 200
    assert _ultimo("auth.login")[1]["navegador"] == longo[:200]
    assert c.post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "errada"},
                  headers={"User-Agent": longo}).status_code == 401
    assert _ultimo("auth.login_falha")[1]["navegador"] == longo[:200]

def test_origem_gravada_e_a_conexao_mesmo_com_x_forwarded_for(client):
    _seed()
    r = _de(client, "10.0.0.24").post("/api/auth/login", json={"email": "leo@lotufo.com", "senha": "senha-forte-123"},
                                       headers={"X-Forwarded-For": "192.0.2.77"})
    assert r.status_code == 200
    assert _ultimo("auth.login")[1]["origem"] == "10.0.0.24"


def test_senha_atual_errada_na_troca_entra_na_auditoria_com_a_pessoa_e_a_origem(client):
    import json
    uid = _seed()
    c = _de(client, "10.0.0.25")
    csrf = _login(c)[0]["csrf"]

    def trocar(atual, nova="senha-nova-456"):
        return c.post("/api/auth/senha", json={"senha_atual": atual, "senha_nova": nova},
                      headers={"X-CSRF-Token": csrf, "User-Agent": CHROME_WINDOWS})

    # a senha nova curta e' recusada antes de conferir a atual: nao e' tentativa
    assert trocar("chute-errado-0", "curta").status_code == 422
    for i in range(5):
        assert trocar(f"chute-errado-{i}").status_code == 422
    assert trocar("senha-forte-123").status_code == 422      # suspensa: nem a senha certa troca
    conn = db.get_conn()
    try:
        linhas = conn.execute("SELECT usuario_id, entidade, entidade_id, depois FROM audit_log "
                              "WHERE acao='usuario.senha_recusada' ORDER BY id").fetchall()
        assert auditoria.verificar_cadeia(conn)
    finally:
        conn.close()
    acesso = {"origem": "10.0.0.25", "navegador": CHROME_WINDOWS}
    assert {(e["usuario_id"], e["entidade"], e["entidade_id"]) for e in linhas} == {(uid, "usuario", str(uid))}
    assert [json.loads(e["depois"]) for e in linhas] == (
        [{**acesso, "motivo": "Senha atual não confere"}] * 4 + [{**acesso, "motivo": "Conta temporariamente suspensa"}] * 2)
    assert "chute-errado" not in str([e["depois"] for e in linhas])

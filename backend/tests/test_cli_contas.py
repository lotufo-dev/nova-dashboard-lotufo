"""`python -m app.cli desbloquear|redefinir-senha <email>`: saida para o unico admin que se trancou (A-05, 10/10/2026)."""
import json

from app import auditoria, auth, cli, db


def _banco(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "Leo", "leo@lotufo.com", "senha-forte-123", "admin")
    return c, uid


def test_desbloquear_pela_linha_de_comando(tmp_path, monkeypatch, capsys):
    c, uid = _banco(tmp_path, monkeypatch)
    for _ in range(5):
        auth.autenticar(c, "leo@lotufo.com", "errada")
    assert auth.autenticar(c, "leo@lotufo.com", "senha-forte-123") is None
    assert cli.main(["desbloquear", "LEO@lotufo.com"]) == 0
    assert "desbloqueado" in capsys.readouterr().out.lower()
    assert auth.autenticar(c, "leo@lotufo.com", "senha-forte-123") is not None
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='usuario.desbloquear'").fetchone()[0] == 1
    c.close()


def test_redefinir_senha_pela_linha_de_comando(tmp_path, monkeypatch, capsys):
    c, uid = _banco(tmp_path, monkeypatch)
    token, _ = auth.criar_sessao(c, uid)
    monkeypatch.setattr(cli.getpass, "getpass", lambda *a, **k: "senha-nova-456")
    assert cli.main(["redefinir-senha", "leo@lotufo.com"]) == 0
    assert auth.sessao_valida(c, token) is None
    assert auth.autenticar(c, "leo@lotufo.com", "senha-nova-456") is not None
    c.close()


def test_email_desconhecido_ou_senha_curta_falham(tmp_path, monkeypatch, capsys):
    c, _ = _banco(tmp_path, monkeypatch)
    assert cli.main(["desbloquear", "ninguem@lotufo.com"]) == 1
    monkeypatch.setattr(cli.getpass, "getpass", lambda *a, **k: "curta")
    assert cli.main(["redefinir-senha", "leo@lotufo.com"]) == 1
    assert "10 caracteres" in capsys.readouterr().out
    assert auth.autenticar(c, "leo@lotufo.com", "senha-forte-123") is not None
    c.close()


def _criar_admin(monkeypatch, senha):
    monkeypatch.setattr(cli.getpass, "getpass", lambda *a, **k: senha)
    return cli.main(["criar-admin", "--nome", "Administração", "--email", "Adm@exemplo.com.br"])


def test_criar_admin_recusa_senha_vazia_ou_curta(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    for senha in ("", "1", "123456789"):
        assert _criar_admin(monkeypatch, senha) == 1
        assert "10 caracteres" in capsys.readouterr().out
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM usuarios").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0] == 0
    c.close()


def test_criar_admin_registra_na_auditoria_sem_a_senha(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    assert _criar_admin(monkeypatch, "senha-forte-123") == 0
    c = db.get_conn()
    uid = auth.autenticar(c, "adm@exemplo.com.br", "senha-forte-123")["id"]
    r = c.execute("SELECT usuario_id, entidade, entidade_id, depois FROM audit_log WHERE acao='usuario.criar'").fetchall()
    assert [(e["usuario_id"], e["entidade"], e["entidade_id"]) for e in r] == [(None, "usuario", str(uid))]
    assert json.loads(r[0]["depois"]) == {"nome": "Administração", "email": "adm@exemplo.com.br", "perfil": "admin"}
    assert auditoria.verificar_cadeia(c)
    c.close()

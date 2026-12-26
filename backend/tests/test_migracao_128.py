"""Migracao 128: `contrato_fiscais` ganha quando a linha saiu do cadastro. Nenhuma linha muda."""
import shutil

import pytest

from app import carta, db


@pytest.mark.migracao_real
def test_128_preserva_os_fiscais_e_todos_seguem_no_cadastro(tmp_path, monkeypatch):
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "128":
            shutil.copy(f, pasta / f.name)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "teste.db"))
    conn = db.get_conn()
    try:
        with monkeypatch.context() as m:
            m.setattr(db, "MIGRATIONS_DIR", pasta)
            db.migrate(conn)
        conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
                     "VALUES ('SINFRA','X/2026','obra',100)")
        conn.executemany("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde, cargo, tratamento, portaria) "
                         "VALUES (1,?,?,?,?,?,?)",
                         [("Fiscal A", "a@exemplo.com.br", "2026-01-01", "Fiscal", "Senhora", "Portaria 1/2026"),
                          ("Fiscal B", None, "2026-06-01", None, None, None)])
        conn.commit()
        antes = [tuple(r) for r in conn.execute("SELECT * FROM contrato_fiscais ORDER BY id")]
        db.migrate(conn)
        conn.execute("DELETE FROM schema_migrations WHERE nome='128_fiscal_fora_do_cadastro.sql'")
        conn.commit()
        db.migrate(conn)                                                     # roda de novo sem erro
        assert [tuple(r) for r in conn.execute("SELECT * FROM contrato_fiscais ORDER BY id")] == [
            (*linha, None) for linha in antes] and len(antes) == 2
        assert carta.fiscal_vigente(conn, 1, "2026-12-01")["nome"] == "Fiscal B"
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()

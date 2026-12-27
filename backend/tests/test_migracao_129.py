"""Migracao 129: a movimentacao do SIGA ganha quando saiu da lista do orgao. Nenhuma linha muda."""
import shutil

import pytest

from app import db, siga


@pytest.mark.migracao_real
def test_129_preserva_as_movimentacoes_e_todas_seguem_valendo(tmp_path, monkeypatch):
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "129":
            shutil.copy(f, pasta / f.name)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "teste.db"))
    conn = db.get_conn()
    try:
        with monkeypatch.context() as m:
            m.setattr(db, "MIGRATIONS_DIR", pasta)
            db.migrate(conn)
        conn.execute("INSERT INTO siga_processos (id, codigo, nome) VALUES (1, 'ABC123', 'Processo Alfa')")
        conn.executemany("INSERT INTO siga_movimentacoes (processo_id, data, evento) VALUES (1, ?, ?)",
                         [("2026-10-01 09:00:00", "Cadastro"), ("2026-10-02 09:00:00", "Transferência")])
        conn.commit()
        antes = [tuple(r) for r in conn.execute("SELECT * FROM siga_movimentacoes ORDER BY id")]
        db.migrate(conn)
        conn.execute("DELETE FROM schema_migrations WHERE nome='129_movimentacao_retirada.sql'")
        conn.commit()
        db.migrate(conn)                                                     # roda de novo sem erro
        assert [tuple(r) for r in conn.execute("SELECT * FROM siga_movimentacoes ORDER BY id")] == [
            (*linha, None) for linha in antes] and len(antes) == 2
        assert len(siga.detalhe(conn, 1)["processo"]["movimentacoes"]) == 2      # a lista leva so' a mais recente
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()

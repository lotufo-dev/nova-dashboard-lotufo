"""Uma devolucao so passa a existir com a resposta vinculada ao envio original."""
import shutil
import sqlite3

import pytest

from app import db


@pytest.mark.migracao_real
def test_127_preserva_o_banco_anterior_e_exige_vinculos(tmp_path, monkeypatch):
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "127":
            shutil.copy(f, pasta / f.name)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "teste.db"))
    conn = db.get_conn()
    try:
        with monkeypatch.context() as m:
            m.setattr(db, "MIGRATIONS_DIR", pasta)
            db.migrate(conn)
        conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
                     "VALUES ('SINFRA','X/2026','obra',100)")
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia) VALUES (1,1,'execucao','2026-05')")
        conn.commit()
        antes = tuple(conn.execute("SELECT * FROM medicoes").fetchone())
        db.migrate(conn)
        conn.execute("DELETE FROM schema_migrations WHERE nome='127_devolucoes_planilha.sql'")
        conn.commit()
        db.migrate(conn)
        assert tuple(conn.execute("SELECT * FROM medicoes").fetchone()) == antes
        assert conn.execute("SELECT COUNT(*) FROM medicao_planilha_devolucoes").fetchone()[0] == 0
        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
            conn.execute("INSERT INTO medicao_planilha_devolucoes (envio_id,planilha_id,resposta_id,destinatario) "
                         "VALUES (1,1,1,'fiscal@exemplo.com.br')")
        conn.rollback()
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()

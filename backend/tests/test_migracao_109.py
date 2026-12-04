"""Migracao 109: o texto do motivo "Outro" no descarte de licitacao (decisao 2 do dono, 03/12/2026; docs/adr/0030).
So' acrescenta uma coluna opcional; reexecutada sobre banco com dado, nada muda."""
import sqlite3

import pytest

from app import db

pytestmark = pytest.mark.migracao_real


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    yield c
    c.close()


def _descarte(c, **k) -> int:
    campos = {"chave": "edital-001", "motivo": "outro", "origem": "dashboard", "criado_em": "2026-12-04 12:00:00", **k}
    return c.execute(f"INSERT INTO lic_descartes ({', '.join(campos)}) VALUES ({', '.join('?' * len(campos))})",
                     tuple(campos.values())).lastrowid


def test_109_coluna_opcional_ate_120_caracteres(conn):
    sem = _descarte(conn)
    assert conn.execute("SELECT motivo_texto FROM lic_descartes WHERE id=?", (sem,)).fetchone()[0] is None
    conn.execute("UPDATE lic_descartes SET desfeito_em='2026-12-04 12:01:00' WHERE id=?", (sem,))
    com = _descarte(conn, motivo_texto="x" * 120)
    assert len(conn.execute("SELECT motivo_texto FROM lic_descartes WHERE id=?", (com,)).fetchone()[0]) == 120
    conn.execute("UPDATE lic_descartes SET desfeito_em='2026-12-04 12:02:00' WHERE id=?", (com,))
    with pytest.raises(sqlite3.IntegrityError):
        _descarte(conn, motivo_texto="x" * 121)


def test_109_reexecutada_nao_muda_o_dado(conn):
    did = _descarte(conn, motivo_texto="sem equipe")
    conn.commit()
    db.migrate(conn)
    assert dict(conn.execute("SELECT motivo, motivo_texto FROM lic_descartes WHERE id=?", (did,)).fetchone()) == {
        "motivo": "outro", "motivo_texto": "sem equipe"}

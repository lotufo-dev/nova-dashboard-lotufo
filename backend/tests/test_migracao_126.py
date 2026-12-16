"""Migracao 126 (issue #1078): `medicao_planilha_arquivos` aceita a carta do reajuste (`reajuste_carta`).

Reconstroi a tabela com o CHECK novo. Preserva todas as linhas e colunas e o indice, pode rodar de novo e e' atomica.
"""
import shutil
import sqlite3

import pytest

from app import db

pytestmark = pytest.mark.migracao_real

ARQUIVO = "126_carta_do_reajuste.sql"


@pytest.fixture
def antes_da_126(tmp_path, monkeypatch):
    """Banco "ate' a 125": roda todas as migracoes anteriores a 126, de uma copia da pasta."""
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "126":
            shutil.copy(f, pasta / f.name)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    original = db.MIGRATIONS_DIR
    monkeypatch.setattr(db, "MIGRATIONS_DIR", pasta)
    c = db.get_conn()
    db.migrate(c)
    monkeypatch.setattr(db, "MIGRATIONS_DIR", original)
    yield c
    c.close()


def _semear(c):
    c.execute("INSERT INTO usuarios (nome, email, senha_hash, perfil) VALUES ('U','u@l.com','x','engenharia')")
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
              "VALUES ('SINFRA','X/2026','obra',100)")
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia) VALUES (1, 1, 'execucao', '2026-05')")
    for i, tipo in enumerate(("planilha_pdf", "reajuste_xlsx", "reajuste_pdf", "reajuste_xlsx"), start=1):
        c.execute("INSERT INTO medicao_planilha_arquivos (medicao_id, tipo, nome, arquivo, sha256, tamanho, usuario_id, "
                  "removido_em, criado_em) VALUES (1,?,?,?,?,?,1,?, '2026-06-01 10:00:00')",
                  (tipo, f"a{i}.pdf", f"planilhas/a{i}", f"sha{i}", 100 * i, "2026-06-02" if i == 2 else None))
    c.commit()


def _foto(c):
    return [tuple(r) for r in c.execute("SELECT * FROM medicao_planilha_arquivos ORDER BY id")]


def _colunas(c):
    return [r[1] for r in c.execute("PRAGMA table_info(medicao_planilha_arquivos)")]


def _carta(c):
    c.execute("INSERT INTO medicao_planilha_arquivos (medicao_id, tipo, nome, arquivo, sha256, tamanho) "
              "VALUES (1,'reajuste_carta','carta.pdf','planilhas/c','shac',10)")


def test_126_roda_de_novo_preserva_as_linhas_e_aceita_a_carta_do_reajuste(antes_da_126):
    c = antes_da_126
    _semear(c)
    antes, colunas = _foto(c), _colunas(c)
    with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
        _carta(c)
    c.rollback()
    db.migrate(c)
    assert _foto(c) == antes and len(antes) == 4
    c.execute("DELETE FROM schema_migrations WHERE nome=?", (ARQUIVO,)); c.commit()
    db.migrate(c)                       # 2a vez, inteira
    assert _foto(c) == antes
    assert _colunas(c) == colunas
    assert c.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []
    assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='ix_medicao_planilha_arquivos_medicao'").fetchone()[0] == 1
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='medicao_planilha_arquivos_nova'").fetchone()[0] == 0
    _carta(c)
    c.commit()
    assert len(_foto(c)) == 5
    with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
        c.execute("INSERT INTO medicao_planilha_arquivos (medicao_id, tipo, nome, arquivo, sha256, tamanho) "
                  "VALUES (1,'outro','x','y','z',1)")
    c.rollback()


def test_126_falha_no_meio_nao_perde_linhas(antes_da_126):
    c = antes_da_126
    _semear(c)
    antes = _foto(c)
    c.execute("CREATE VIEW v_arquivos AS SELECT id FROM medicao_planilha_arquivos"); c.commit()
    with pytest.raises(sqlite3.Error):
        db.migrate(c)
    assert not c.in_transaction
    assert c.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert _foto(c) == antes
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='medicao_planilha_arquivos_nova'").fetchone()[0] == 0

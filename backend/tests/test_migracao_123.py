"""Migracao 123 (issue #959): o reajuste de mesmo nº se distingue pela competencia.

Reconstroi `medicoes` sem o UNIQUE (contrato_id, numero, tipo) e poe dois indices unicos parciais: execucao e projeto
um por nº e tipo, como antes; reajuste um por nº e competencia. Preserva todas as linhas e colunas, os dois gatilhos da
tabela, pode rodar de novo e e' atomica.
"""
import shutil
import sqlite3

import pytest

from app import db

pytestmark = pytest.mark.migracao_real

ARQUIVO = "123_reajuste_pela_competencia.sql"
ESTADOS = ("prevista", "planilha_gerada", "planilha_enviada", "boletim_recebido", "espelho_gerado",
           "espelho_enviado", "nota_emitida", "protocolada", "nf_emitida", "recebida", "cancelada", "desistida")


def _colunas(conn, tabela):
    return [r[1] for r in conn.execute(f"PRAGMA table_info({tabela})")]


@pytest.fixture
def antes_da_123(tmp_path, monkeypatch):
    """Banco "ate' a 122": roda todas as migracoes anteriores a 123, de uma copia da pasta."""
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "123":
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
    """Uma medicao em cada estado, de cada tipo, com as colunas preenchidas (a baixa inclusive), e filhas."""
    c.execute("INSERT INTO usuarios (nome, email, senha_hash, perfil) VALUES ('U','u@l.com','x','engenharia')")
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
              "VALUES ('SINFRA','X/2026','obra',100)")
    n = 0
    for tipo in ("execucao", "projeto", "reajuste"):
        for estado in ESTADOS:
            n += 1
            c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                      "valor_protocolado_origem, valor_atestado_centavos, valor_atestado_origem, motivo_represamento, "
                      "congelada, atestado_em, periodo_inicio, periodo_fim, numero_orgao, data_base_mes, ciclo, "
                      "baixa_em, baixa_por, baixa_motivo) "
                      "VALUES (1,?,?,'2026-05',?,?,'manual',?,'aceito','motivo',?,'2026-06-01','2026-05-01',"
                      "'2026-05-31',?,'2024-06',2026,?,?,?)",
                      (n, tipo, estado, 1_000_01 * n, 999_99 * n, n % 2, n,
                       *(("2026-06-02 10:00:00", 1, "nao mediu") if estado == "prevista" else (None, None, None))))
    c.execute("INSERT INTO medicao_atestos (medicao_id, valor_centavos, origem, atestado_em, usuario_id) "
              "VALUES (2, 99999, 'manual', '2026-06-01', 1)")
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (8,'2026-06-01','manual')")
    c.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, regra_sha256, criado_por) "
              "VALUES (1, 5, '2026-05', 1, 'vigente', '{}', '[]', 'abc', 1)")
    c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos) VALUES (1, 5, 500005)")
    c.commit()


def _foto(c, colunas):
    cols = ", ".join(colunas)
    return ([tuple(r) for r in c.execute(f"SELECT {cols} FROM medicoes ORDER BY id")],
            [tuple(r) for r in c.execute("SELECT id, medicao_id, valor_centavos FROM medicao_atestos ORDER BY id")],
            [tuple(r) for r in c.execute("SELECT id, medicao_id, data FROM medicao_protocolos ORDER BY id")],
            [tuple(r) for r in c.execute("SELECT espelho_id, medicao_id, valor_centavos FROM espelho_medicoes")])


def _rodar_script(c):
    sql = (db.MIGRATIONS_DIR / ARQUIVO).read_text(encoding="utf-8")
    c.executescript(db._sem_alters_ja_aplicados(c, sql))
    c.execute("PRAGMA foreign_keys=ON")


def _inserir(c, numero, tipo, competencia):
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia) VALUES (1,?,?,?)",
              (numero, tipo, competencia))


def test_123_roda_duas_vezes_preserva_as_medicoes_e_chaveia_o_reajuste_pela_competencia(antes_da_123):
    c = antes_da_123
    _semear(c)
    de_hoje = _colunas(c, "medicoes")
    antes = _foto(c, de_hoje)
    total = c.execute("SELECT COUNT(*) FROM medicoes").fetchone()[0]
    # antes da 123, o reajuste nº 25 de outra competencia era recusado
    with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
        _inserir(c, 25, "reajuste", "2026-11")
    c.rollback()
    db.migrate(c)                                   # 1a vez, pelo runner
    assert _foto(c, de_hoje) == antes
    c.execute("DELETE FROM schema_migrations WHERE nome=?", (ARQUIVO,)); c.commit()
    db.migrate(c)                                   # 2a vez, inteira
    _rodar_script(c)                                # 3a vez, o script cru
    assert _foto(c, de_hoje) == antes
    assert c.execute("SELECT COUNT(*) FROM medicoes").fetchone()[0] == total
    assert _colunas(c, "medicoes") == de_hoje       # mesmas colunas, mesma ordem
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []
    assert c.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    for filha in ("medicao_atestos", "medicao_protocolos", "envio_medicoes", "medicao_planilhas", "espelho_medicoes",
                  "medicao_cartas"):
        ddl = c.execute("SELECT sql FROM sqlite_master WHERE name=?", (filha,)).fetchone()[0]
        assert "REFERENCES medicoes(id)" in ddl and "medicoes_nova" not in ddl
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='medicoes_nova'").fetchone()[0] == 0
    # o reajuste nº 25 (de 2026-05) e o de 2026-11 convivem; o mesmo nº e competencia, nao
    _inserir(c, 25, "reajuste", "2026-11")
    with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
        _inserir(c, 25, "reajuste", "2026-11")
    c.rollback()
    # execucao e projeto continuam um por nº e tipo, em qualquer competencia
    for numero, tipo in ((1, "execucao"), (13, "projeto")):
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
            _inserir(c, numero, tipo, "2026-11")
        c.rollback()
    # os dois gatilhos voltaram: medicao nao se apaga, e a baixa sai quando a prevista anda
    with pytest.raises(sqlite3.IntegrityError, match="não se apaga"):
        c.execute("DELETE FROM medicoes WHERE id=1")
    c.rollback()
    c.execute("UPDATE medicoes SET estado='planilha_gerada' WHERE id=1")
    assert tuple(c.execute("SELECT baixa_em, baixa_por, baixa_motivo FROM medicoes WHERE id=1").fetchone()) == (
        None, None, None)
    c.rollback()


def test_123_falha_no_meio_nao_perde_medicoes(antes_da_123):
    """A reconstrucao e' uma transacao so': uma visao que le `medicoes` faz o RENAME falhar DEPOIS do DROP, e nada
    fica gravado."""
    c = antes_da_123
    _semear(c)
    de_hoje = _colunas(c, "medicoes")
    antes = _foto(c, de_hoje)
    c.execute("CREATE VIEW v_medicoes AS SELECT id FROM medicoes"); c.commit()
    with pytest.raises(sqlite3.Error):
        db.migrate(c)
    assert not c.in_transaction
    assert c.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert _foto(c, de_hoje) == antes
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='medicoes_nova'").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='medicoes_sem_delete'").fetchone()[0] == 1

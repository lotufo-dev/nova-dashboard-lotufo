"""Migracoes 106 (carta enviada fora do sistema: colunas em `pleitos`) e 107 (resposta do orgao ao pedido de
prorrogacao, tabela propria). So' acrescentam; reexecutadas sobre banco com dado, nada muda (docs/adr/0027)."""
import sqlite3

import pytest

from app import db

pytestmark = pytest.mark.migracao_real

COLUNAS = ("envio_externo_meio", "envio_externo_protocolo", "envio_externo_arquivo", "envio_externo_sha256",
           "envio_externo_por", "envio_externo_registrado_em")


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    c.execute("INSERT INTO usuarios (nome, email, senha_hash, perfil) VALUES ('Eng', 'eng@exemplo.com.br', 'x', 'engenharia')")
    c.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
              "VALUES ('Prefeitura de Exemplo', '001/2026', 'Obra de teste', 100000)")
    yield c
    c.close()


def _pleito(c, **k) -> int:
    campos = {"contrato_id": 1, "tipo": "prazo", "numero_oficio": "CT-001-EX-2026", "situacao": "enviado",
              "enviado_em": "2026-11-20", **k}
    return c.execute(f"INSERT INTO pleitos ({', '.join(campos)}) VALUES ({', '.join('?' * len(campos))})",
                     tuple(campos.values())).lastrowid


def test_106_acrescenta_as_colunas_vazias(conn):
    pid = _pleito(conn)
    colunas = {r["name"] for r in conn.execute("PRAGMA table_info(pleitos)")}
    assert set(COLUNAS) <= colunas
    assert tuple(conn.execute(f"SELECT {', '.join(COLUNAS)} FROM pleitos WHERE id=?", (pid,)).fetchone()) == (None,) * 6


def test_106_meio_so_os_tres(conn):
    _pleito(conn, envio_externo_meio="siga_sei")
    with pytest.raises(sqlite3.IntegrityError):
        _pleito(conn, numero_oficio="CT-002-EX-2026", envio_externo_meio="fax")


def test_107_resultado_e_data_validos(conn):
    pid = _pleito(conn)
    conn.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, usuario_id) VALUES (?, 'deferido', "
                 "'2026-11-25', 1)", (pid,))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, usuario_id) VALUES (?, "
                     "'deferido_parcial', '2026-11-25', 1)", (pid,))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, usuario_id) VALUES (?, "
                     "'indeferido', '25/11/2026', 1)", (pid,))


@pytest.mark.parametrize("migracao", ["106_pleito_envio_externo.sql", "107_prorrogacao_respostas.sql"])
def test_reexecutar_nao_mexe_no_que_existe(conn, migracao):
    p1 = _pleito(conn, envio_externo_meio="protocolo", envio_externo_protocolo="2026/0412", envio_externo_por=1,
                 envio_externo_registrado_em="2026-11-20 10:00:00")
    _pleito(conn, numero_oficio="CT-002-EX-2026", situacao="montado", enviado_em=None)
    conn.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, documento, usuario_id) "
                 "VALUES (?, 'indeferido', '2026-11-25', 'Ofício 1/2026', 1)", (p1,))
    conn.commit()
    tabelas = ("pleitos", "prorrogacao_respostas")
    antes = [[tuple(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY id")] for t in tabelas]
    for _ in range(2):
        conn.execute("DELETE FROM schema_migrations WHERE nome=?", (migracao,)); conn.commit()
        db.migrate(conn)
    assert [[tuple(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY id")] for t in tabelas] == antes

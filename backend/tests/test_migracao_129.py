"""Migracao 129: seis indices de leitura. So' acrescenta indice: roda em banco antigo com dado, pode rodar de novo e nao
muda linha nenhuma. E cada indice segura a leitura dele: a tabela enche com o que e' dos outros e a leitura continua do
mesmo tamanho (contada em passos do SQLite, que nao dependem da maquina); sem o indice, ela percorre a tabela."""
import datetime
import json
import shutil

import pytest

from app import db, espelhos, notas, planilha_envio, protocolo, registro_envios, respostas_orgao, seguranca
from tests.test_velocidade_leitura import passos_do_sqlite

ARQUIVO = "129_indices_das_telas.sql"
INDICES = {"ix_notas_fiscais_documento", "ix_envio_medicoes_medicao", "ix_envio_anexos_envio",
           "ix_medicao_respostas_orgao_envio", "ix_audit_log_acao", "ix_medicao_documentos_espelho"}
AGORA = datetime.datetime(2026, 11, 20, 15, 0, tzinfo=datetime.timezone.utc)
# 1 e' a medicao que a leitura pede (nota, espelho, e-mail com anexo, resposta e um login de hoje); 2, a dos outros
MINHA, OUTRA = 1, 2


def _nota(c, numero, documento_id=None, situacao="ativa"):
    c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, situacao, documento_id) "
              "VALUES (1,?,?,100001,?,?)", (numero, str(numero), situacao, documento_id))


def _documento(c, medicao_id, espelho_id, n):
    return c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256, "
                     "tamanho, espelho_id) VALUES (?, 'operacao', 'nfs', ?, ?, ?, 'x', 1, ?)",
                     (medicao_id, f"nota {n}.pdf", f"item-{n}", f"notas/{n}.pdf", espelho_id)).lastrowid


def _envio(c, medicao_id, enviado_em):
    eid = c.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, enviado_em, conversa_id) "
                    "VALUES (?, 1, 'u@exemplo.com.br', '[]', '[]', 'Planilha', ?, 'conversa')",
                    (planilha_envio.TIPO_ENVIO, enviado_em)).lastrowid
    c.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (eid, medicao_id))
    return eid


def _anexo(c, envio_id, n):
    c.execute("INSERT INTO envio_anexos (envio_id, nome, tamanho, sha256) VALUES (?,?,1,?)",
              (envio_id, f"{n}.pdf", str(n)))


def _resposta(c, medicao_id, envio_id, n):
    c.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em, "
              "classificacao) VALUES (?,?,?, 'fiscal@exemplo.com.br', '2026-11-19 12:00:00', 'pediu_documento')",
              (medicao_id, envio_id, f"mensagem-{n}"))


def _auditoria(c, acao, depois, criado_em="2026-11-20 12:00:00"):
    c.execute("INSERT INTO audit_log (usuario_id, acao, depois, criado_em, hash_prev, hash) VALUES (1,?,?,?,'x','x')",
              (acao, json.dumps(depois), criado_em))


def _semear(c):
    c.execute("INSERT INTO usuarios (id, nome, email, senha_hash, perfil) "
              "VALUES (1,'U','u@exemplo.com.br','x','admin')")
    c.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos) "
              "VALUES (1,'SINFRA','X/2026','obra',100)")
    for mid in (MINHA, OUTRA):
        c.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                  "VALUES (?,1,?,'execucao','2026-10','planilha_enviada')", (mid, mid))
        c.execute("INSERT INTO espelhos (id, contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                  "regra_sha256, criado_por) VALUES (?,1,?,'2026-10',1,'vigente','{}','[]','x',1)", (mid, mid))
    _nota(c, 1, _documento(c, MINHA, MINHA, 1), "cancelada")
    envio = _envio(c, MINHA, "2026-11-19 12:00:00")
    _anexo(c, envio, 1)
    _resposta(c, OUTRA, envio, 1)            # gravada noutra medicao: aparece nesta pelo e-mail que levou as duas
    _auditoria(c, "auth.login", {"origem": "10.0.0.1", "perfil": "admin"})
    c.commit()


def _tabelas(c):
    return {t: [tuple(r) for r in c.execute(f"SELECT * FROM {t} ORDER BY rowid")]
            for t in ("notas_fiscais", "envio_medicoes", "envio_anexos", "medicao_respostas_orgao", "audit_log",
                      "medicao_documentos", "medicoes")}


def _indices(c):
    return {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='index'")} & INDICES


@pytest.mark.migracao_real
def test_129_roda_em_banco_antigo_com_dado_e_duas_vezes_seguidas(tmp_path, monkeypatch):
    pasta = tmp_path / "migracoes"
    pasta.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if f.name < "129":
            shutil.copy(f, pasta / f.name)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "antigo.db"))
    conn = db.get_conn()
    try:
        with monkeypatch.context() as m:
            m.setattr(db, "MIGRATIONS_DIR", pasta)
            db.migrate(conn)
        _semear(conn)
        antes = _tabelas(conn)
        assert _indices(conn) == set() and all(antes.values())
        db.migrate(conn)
        assert _indices(conn) == INDICES and _tabelas(conn) == antes
        # interrompida depois do script e antes do registro: a subida seguinte roda o arquivo de novo
        conn.execute("DELETE FROM schema_migrations WHERE nome=?", (ARQUIVO,))
        conn.commit()
        db.migrate(conn)
        db.migrate(conn)
        assert _indices(conn) == INDICES and _tabelas(conn) == antes
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        # sem estatistica: com ela o SQLite reescolheria os planos de todas as consultas, e nao so' os destas
        assert conn.execute("SELECT 1 FROM sqlite_master WHERE name='sqlite_stat1'").fetchone() is None
    finally:
        conn.close()


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    _semear(c)
    yield c
    c.close()


def _eventos(c):
    out = {MINHA: []}
    respostas_orgao.eventos(c, [MINHA], out)
    return out[MINHA]


# indice: a leitura da tela e uma linha a mais dos outros (`envio`: o e-mail antigo da outra medicao)
LEITURAS = {
    "ix_notas_fiscais_documento": [
        (lambda c: notas.documentos_inativos(c, MINHA), lambda c, envio, n: _nota(c, 1000 + n)),
        (lambda c: protocolo._docs_nota(c, [MINHA]), lambda c, envio, n: _nota(c, 1000 + n))],
    "ix_envio_medicoes_medicao": [
        (lambda c: planilha_envio._conversa(c, MINHA), lambda c, envio, n: _envio(c, OUTRA, "2026-10-01 12:00:00"))],
    "ix_envio_anexos_envio": [
        (lambda c: registro_envios.listar(c, "7", AGORA.date())["envios"], lambda c, envio, n: _anexo(c, envio, n))],
    "ix_medicao_respostas_orgao_envio": [
        (_eventos, lambda c, envio, n: _resposta(c, OUTRA, envio, 1000 + n))],
    "ix_audit_log_acao": [
        (lambda c: seguranca.itens(c, AGORA),
         lambda c, envio, n: _auditoria(c, "medicao.estado", {"estado": "recebida"}))],
    "ix_medicao_documentos_espelho": [
        (lambda c: espelhos._arquivos(c, MINHA), lambda c, envio, n: _documento(c, OUTRA, OUTRA, 1000 + n))],
}


@pytest.mark.parametrize("indice, ler, outra", [(i, *x) for i, xs in LEITURAS.items() for x in xs],
                         ids=[f"{i}-{n}" for i, xs in LEITURAS.items() for n in range(len(xs))])
def test_cada_indice_da_129_segura_a_leitura_dele(conn, indice, ler, outra):
    envio = _envio(conn, OUTRA, "2026-10-01 12:00:00")
    trouxe = ler(conn)
    antes = passos_do_sqlite(conn, lambda: ler(conn))
    for n in range(500):
        outra(conn, envio, n)
    conn.commit()
    com = passos_do_sqlite(conn, lambda: ler(conn))
    assert ler(conn) == trouxe and com <= antes * 1.1, (antes, com)
    conn.execute(f"DROP INDEX {indice}")
    sem = passos_do_sqlite(conn, lambda: ler(conn))
    assert ler(conn) == trouxe and sem > com + 1000, (antes, com, sem)      # e' este indice que segura, e nao outro


def test_as_leituras_do_teste_trazem_a_linha_da_medicao(conn):
    """Sem isto, uma leitura que voltasse vazia passaria no teste acima sem conferir nada."""
    documento = conn.execute("SELECT id FROM medicao_documentos").fetchone()[0]
    assert notas.documentos_inativos(conn, MINHA) == {documento} and protocolo._docs_nota(conn, [MINHA]) == []
    conn.execute("UPDATE notas_fiscais SET situacao='ativa'")
    assert [d["id"] for d in protocolo._docs_nota(conn, [MINHA])] == [documento]
    assert planilha_envio._conversa(conn, MINHA)["assunto"] == "Planilha"
    [envio] = registro_envios.listar(conn, "7", AGORA.date())["envios"]
    assert [a["nome"] for a in envio["lista_anexos"]] == ["1.pdf"]
    assert [e["texto"][:22] for e in _eventos(conn)] == ["Órgão pediu documento "]
    assert [i["nivel"] for i in seguranca.itens(conn, AGORA)] == ["acao"]
    assert [a["documento_id"] for a in espelhos._arquivos(conn, MINHA)] == [documento]

"""Issue #1008, etapa 3: as consultas que a medida na producao apontou usam indice (migracao 123), e a leitura cara
pedida duas vezes na mesma resposta e' calculada uma vez (`db.memo_de_leitura`), sem mudar o que cada chamada recebe. O
cabecalho da obra, que tres telas esperam para escrever o nome, nao percorre as medicoes."""
import json

import pytest
from app import api_contratos, auth, contratos, db, medicoes, notas, reajuste
from tests.conftest import novo_contrato


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn()
    db.migrate(c)
    auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "engenharia")
    yield c
    c.close()


@pytest.fixture
def contrato_id(conn):
    return contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 1/2026",
                                     "objeto": "Obra X", "valor_original_centavos": 100_000_00})


def _plano(conn, sql: str) -> str:
    return " ".join(r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + sql))


def passos_do_sqlite(conn, ler) -> int:
    """Quantos passos o SQLite da' para responder: o mesmo numero em qualquer maquina, sem relogio. O plano nao basta:
    ele chama de busca o MAX que percorre o indice inteiro."""
    passos = 0

    def passo():
        nonlocal passos
        passos += 1
    conn.set_progress_handler(passo, 1)
    try:
        ler()
    finally:
        conn.set_progress_handler(None, 0)
    return passos


def test_primeiro_protocolo_da_nota_le_pelo_indice(conn):
    """A data do primeiro protocolo (subconsulta por medicao) varria `medicao_protocolos`: 65 a 150 ms por leitura das
    medicoes na producao."""
    plano = _plano(conn, f"SELECT m.id, {medicoes.SQL_PRIMEIRO_PROTOCOLO} FROM medicoes m")
    assert "ix_medicao_protocolos_medicao" in plano


def test_aditivo_de_reajuste_nao_corrigido_le_pelo_indice(conn):
    """O "nao corrigido por outro" (subconsulta em `aditivos`) varria a tabela dentro da varredura da tabela."""
    plano = _plano(conn, f"SELECT a.id FROM aditivos a WHERE a.contrato_id=1 AND {reajuste.aditivo_de_reajuste('a')}")
    assert "SCAN a" not in plano and "SCAN x" not in plano
    assert "ix_aditivos_contrato" in plano


def test_cabecalho_da_obra_nao_percorre_as_medicoes(conn, contrato_id):
    """O nome da obra (pagina da obra, da medicao e Nova medicao) esperava o faturado, o a receber e o Em aberto, que leem
    as medicoes de todas as obras: 2 mil consultas com 500 medicoes, 7 mil com 1.500. A conta sai em `/em-aberto`."""
    conn.execute("INSERT OR REPLACE INTO cadastro_geral (chave, valor) VALUES ('diretoria', ?)",
                 (json.dumps({"total_a_receber_liberado": True}),))

    def consultas(rota, **tela):
        vistas = []
        conn.set_trace_callback(vistas.append)
        resposta = rota(contrato_id, None, conn, **tela)
        conn.set_trace_callback(None)
        return len(vistas), resposta

    antes, _ = consultas(api_contratos.cabecalho, x_dash_tela="2")
    for n in range(1, 31):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                     "valor_atestado_centavos) VALUES (?,?,'execucao',?,'protocolada',1001,1001)",
                     (contrato_id, n, f"{2025 + (n - 1) // 12}-{(n - 1) % 12 + 1:02d}"))
    conn.commit()
    depois, cabecalho = consultas(api_contratos.cabecalho, x_dash_tela="2")
    assert depois == antes <= 20
    assert not {"em_aberto", "faturado_centavos", "a_receber_centavos"} & set(cabecalho)      # nenhuma tela os le' daqui
    # a conta continua existindo, na rota dela, e e' ela que cresce
    pesadas, em_aberto = consultas(api_contratos.em_aberto)
    assert em_aberto == {"valor_centavos": 30 * 1001, "linhas": 30, "a_parte_centavos": 0}
    assert pesadas > depois


def test_lembrado_calcula_uma_vez_dentro_do_memo_e_sempre_fora(conn):
    chamadas = []

    def calcular():
        chamadas.append(1)
        return [{"valor": 1}]

    assert db.lembrado(conn, ("x",), calcular) == [{"valor": 1}]
    assert db.lembrado(conn, ("x",), calcular) == [{"valor": 1}]
    assert len(chamadas) == 2                  # fora do memo, cada chamada calcula
    with db.memo_de_leitura(conn):
        primeira = db.lembrado(conn, ("x",), calcular)
        primeira[0]["valor"] = 99              # quem recebe mexe na sua copia
        assert db.lembrado(conn, ("x",), calcular) == [{"valor": 1}]
        with db.memo_de_leitura(conn):         # aberto dentro, vale o de fora
            assert db.lembrado(conn, ("x",), calcular) == [{"valor": 1}]
    assert len(chamadas) == 3
    assert not conn.in_transaction             # o retrato fechou


def test_memo_esquece_o_guardado_quando_a_conexao_grava(conn, contrato_id):
    def objeto():
        return conn.execute("SELECT objeto FROM contratos WHERE id=?", (contrato_id,)).fetchone()[0]

    with db.memo_de_leitura(conn):
        assert db.lembrado(conn, ("objeto",), objeto) == "Obra X"
        conn.execute("UPDATE contratos SET objeto='Obra Y' WHERE id=?", (contrato_id,))
        assert db.lembrado(conn, ("objeto",), objeto) == "Obra Y"
    conn.rollback()


def test_memo_de_outra_conexao_nao_vale(conn, tmp_path):
    outra = db.get_conn()
    try:
        chamadas = []
        with db.memo_de_leitura(conn):
            db.lembrado(outra, ("x",), lambda: chamadas.append(1))
            db.lembrado(outra, ("x",), lambda: chamadas.append(1))
        assert len(chamadas) == 2
    finally:
        outra.close()


def test_competencias_por_ciclo_igual_dentro_e_fora_do_memo(conn, contrato_id):
    fora = reajuste.competencias_por_ciclo(conn, contrato_id)
    with db.memo_de_leitura(conn):
        assert reajuste.competencias_por_ciclo(conn, contrato_id) == fora
        assert reajuste.competencias_por_ciclo(conn, contrato_id) == fora


@pytest.mark.parametrize("rota", ["medicoes/lista", "medicoes/mes", "medicoes/12-meses", "medicoes/andamento?contrato_id={}", "contratos/{}/ficha"])
def test_cada_tela_confere_uma_vez_as_notas_que_esperam_o_validar(client_admin, monkeypatch, rota):
    """Saber com quem esta' a medicao pede a conferencia de cada nota que espera o "Validar". A Fila a pedia seis vezes na
    mesma resposta; a pagina da obra e a da medicao, que mostram uma obra, conferiam as notas de todas."""
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra X", "valor_original": "1.000,00"})
    pedidas, real = [], notas.a_validar_desde
    monkeypatch.setattr(notas, "a_validar_desde", lambda conn, *obra: pedidas.append(obra) or real(conn, *obra))
    assert client_admin.get("/api/" + rota.format(cid)).status_code == 200
    assert pedidas == [(cid,) if "{}" in rota else (None,)]


def test_a_fila_nao_monta_de_novo_as_medicoes_em_andamento_para_contar_as_obras_que_enviaram(client_admin, monkeypatch):
    """O "X de Y obras ja' enviaram" vai na resposta da Fila e usa o tempo parado das linhas que ela ja' montou."""
    novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra X", "valor_original": "1.000,00"})
    vezes, real = [], medicoes.linhas_em_andamento
    monkeypatch.setattr(medicoes, "linhas_em_andamento", lambda *a, **k: vezes.append(1) or real(*a, **k))
    assert client_admin.get("/api/medicoes/lista").json()["planilhas"]
    assert len(vezes) == 2          # a do resumo (as competencias anteriores) e a da Fila

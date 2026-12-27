"""Baixa da medicao prevista (migracao 105; decisao do dono no prototipo de 03/12/2026): so' a administracao, com
motivo, so' na prevista e uma vez. Obra e valores ficticios."""
import json

import pytest

from app import tempo
from tests.conftest import novo_contrato


@pytest.fixture(autouse=True)
def _sem_certidoes(sem_certidoes_exigidas):
    """Nao e' sobre certidoes (ver conftest)."""


def _prevista(cl, numero=1, competencia="2026-07"):
    cid = novo_contrato({"orgao": "ÓRGÃO ALFA", "numero_instrumento": "CT 1/2026", "objeto": "Obra Alfa",
                         "valor_original": "100.000,00"})
    r = cl.post(f"/api/contratos/{cid}/medicoes", json={"numero": numero, "tipo": "execucao", "competencia": competencia})
    assert r.status_code == 201, r.text
    return cid, r.json()["id"]


def _sql(sql: str, args=()):
    from app import db
    conn = db.get_conn()
    try:
        r = conn.execute(sql, args).fetchall()
        conn.commit()
        return r
    finally:
        conn.close()


def _entrar(cl, email):
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": email, "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_baixa_grava_quando_quem_e_o_motivo_com_o_evento_na_auditoria(client_admin):
    cid, mid = _prevista(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "  Obra parada no mês  "})
    assert r.status_code == 200 and r.json() == {"ok": True}, r.text
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "prevista" and d["baixa_em"] and d["baixa_motivo"] == "Obra parada no mês"
    assert d["baixa_por_nome"] == "Admin"
    [linha] = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert (linha["baixa_em"], linha["baixa_motivo"], linha["baixa_por_nome"]) == (d["baixa_em"], "Obra parada no mês",
                                                                                    "Admin")
    [(antes, depois, uid)] = _sql("SELECT antes, depois, usuario_id FROM audit_log WHERE acao='medicao.baixa' "
                                  "AND entidade='medicao' AND entidade_id=?", (str(mid),))
    [(admin,)] = _sql("SELECT id FROM usuarios WHERE email='admin@lotufo.com'")
    assert uid == admin
    assert json.loads(antes) == {"estado": "prevista", "baixa_em": None, "baixa_por": None, "baixa_motivo": None}
    depois = json.loads(depois)
    assert (depois["baixa_motivo"], depois["baixa_por"], depois["baixa_em"]) == ("Obra parada no mês", admin, d["baixa_em"])
    # a segunda baixa recusa, com o porque
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "De novo"})
    assert r.status_code == 422 and "já tem baixa" in r.json()["detail"]
    assert len(_sql("SELECT 1 FROM audit_log WHERE acao='medicao.baixa'")) == 1


def test_sem_baixa_os_campos_vem_nulos(client_admin):
    cid, mid = _prevista(client_admin)
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["baixa_em"], d["baixa_motivo"], d["baixa_por_nome"]) == (None, None, None)
    [linha] = client_admin.get(f"/api/contratos/{cid}/medicoes").json()
    assert (linha["baixa_em"], linha["baixa_motivo"], linha["baixa_por_nome"]) == (None, None, None)


@pytest.mark.parametrize("motivo", ["", "   ", "ab", " a  "])
def test_baixa_exige_motivo(client_admin, motivo):
    _, mid = _prevista(client_admin)
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": motivo})
    assert r.status_code == 422 and r.json()["detail"] == "Informe o motivo."
    assert client_admin.get(f"/api/medicoes/{mid}").json()["baixa_em"] is None


def test_baixa_so_na_prevista(client_admin):
    _, mid = _prevista(client_admin)
    _sql("UPDATE medicoes SET estado='planilha_gerada' WHERE id=?", (mid,))
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"})
    assert r.status_code == 422 and "só a medição prevista recebe baixa" in r.json()["detail"]
    assert client_admin.post("/api/medicoes/99999/baixa", json={"motivo": "Obra parada"}).status_code == 404


def test_baixa_e_so_do_administrador(client_admin):
    from app import auth, db
    _, mid = _prevista(client_admin)
    conn = db.get_conn()
    auth.criar_usuario(conn, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    conn.close()
    _entrar(client_admin, "eng@lotufo.com")
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"})
    assert r.status_code == 403 and "administrador" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["baixa_em"] is None


def test_prevista_com_nota_ligada_nao_recebe_baixa(client_admin):
    # a nota ligada (vinculo ativo) ja' e' dinheiro a receber: a baixa nao a esconde. O vinculo desfeito nao trava.
    _, mid = _prevista(client_admin)
    [(nid,)] = _sql("INSERT INTO notas_fiscais (coligada, numero, numero_int, emissao, valor_centavos, situacao, origem) "
                    "VALUES (1, '901', 901, '2026-07-20', 100001, 'ativa', 'pdf') RETURNING id")
    _sql("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) VALUES (?, ?, 100001, 'manual')",
         (mid, nid))
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"})
    assert r.status_code == 422 and "tem nota fiscal ligada" in r.json()["detail"]
    assert client_admin.get(f"/api/medicoes/{mid}").json()["baixa_em"] is None
    _sql("UPDATE nf_alocacoes SET desfeita_em='2026-07-21 10:00:00' WHERE medicao_id=?", (mid,))
    assert client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"}).status_code == 200


def test_a_baixa_so_vale_enquanto_prevista(client_admin):
    # definicao unica (`medicoes.SQL_COM_BAIXA`, `ids_com_baixa`): a medicao que seguiu depois da baixa volta a contar
    # e sai da leitura sem baixa; o registro fica na auditoria
    from app import db, medicoes

    def com_baixa():
        conn = db.get_conn()
        try:
            return medicoes.ids_com_baixa(conn)
        finally:
            conn.close()

    _, mid = _prevista(client_admin)
    _, outra = _prevista(client_admin, numero=2, competencia="2026-08")
    for x in (mid, outra):
        assert client_admin.post(f"/api/medicoes/{x}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    assert com_baixa() == {mid, outra}
    _sql("UPDATE medicoes SET estado='planilha_gerada' WHERE id=?", (mid,))
    assert com_baixa() == {outra}
    d = client_admin.get(f"/api/medicoes/{mid}").json()
    assert (d["baixa_em"], d["baixa_motivo"], d["baixa_por_nome"]) == (None, None, None)
    assert client_admin.get(f"/api/medicoes/{outra}").json()["baixa_em"]
    assert len(_sql("SELECT 1 FROM audit_log WHERE acao='medicao.baixa' AND entidade_id=?", (str(mid),))) == 1


def test_a_prevista_com_baixa_fica_fora_do_medido_e_do_resumo(client_admin):
    # as somas (Fechamento, Resumo das medicoes, Inicio, que le os dois) ja' deixam a prevista de fora: a baixada, que
    # so' existe na prevista e nunca tem nota (teste acima), nao entra em soma nenhuma, mesmo com valor de centavo impar
    from app import db, fechamento, resumo_medicoes
    _, mid = _prevista(client_admin)
    _sql("UPDATE medicoes SET valor_protocolado_centavos=100001 WHERE id=?", (mid,))
    assert client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    conn = db.get_conn()
    try:
        assert fechamento.medido_das_competencias(conn, ["2026-07"]) == {"2026-07": 0}
        assert resumo_medicoes.partes_das_competencias(conn, ["2026-07"]) == {"2026-07": []}
    finally:
        conn.close()


def test_baixa_recusa_a_prevista_ja_enviada_ao_orgao(client_admin):
    # o reajuste prevista com o pedido congelado pelo envio da execucao (`planilha_enviada_em`) ja' saiu da casa
    _, mid = _prevista(client_admin)
    _sql("UPDATE medicoes SET planilha_enviada_em='2026-07-15', planilha_envio_origem='externo' WHERE id=?", (mid,))
    r = client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"})
    assert r.status_code == 422 and "já foi enviada ao órgão em 15/07/2026" in r.json()["detail"], r.text
    assert client_admin.get(f"/api/medicoes/{mid}").json()["baixa_em"] is None


def test_a_sugestao_da_proxima_medicao_pula_a_prevista_com_baixa(client_admin):
    cid, quinta = _prevista(client_admin, numero=5, competencia="2026-07")
    r = client_admin.post(f"/api/contratos/{cid}/medicoes", json={"numero": 6, "tipo": "execucao", "competencia": "2026-08"})
    assert r.status_code == 201, r.text

    def sugestao():
        s = client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao", params={"tipo": "execucao"}).json()
        return s["numero"], s["competencia"]

    assert sugestao() == (5, "2026-07")
    assert client_admin.post(f"/api/medicoes/{quinta}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    assert sugestao() == (6, "2026-08")


def test_lancamento_manual_sugere_a_seguinte_a_prevista_que_ja_existe(client_admin):
    """O lancamento a' mao cria a medicao: a prevista que ja' existe seria recusada (`nova`)."""
    cid, quinta = _prevista(client_admin, numero=5, competencia="2026-07")

    def sugestao(**q):
        s = client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao", params={"tipo": "execucao", **q}).json()
        return s["numero"], s["competencia"]

    assert (sugestao(), sugestao(nova=True)) == ((5, "2026-07"), (6, "2026-08"))
    assert client_admin.post(f"/api/medicoes/{quinta}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    assert sugestao(nova=True) == (6, tempo.hoje_local().isoformat()[:7])          # a obra nao mediu na competencia dela


def test_a_medicao_que_sai_da_prevista_perde_a_baixa_e_nao_a_recupera_ao_voltar(client_admin):
    # o gatilho da migracao 105 vale para todo caminho que muda o estado (aqui, o UPDATE cru, como a correcao faria)
    _, mid = _prevista(client_admin)
    assert client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    _sql("UPDATE medicoes SET estado='planilha_gerada' WHERE id=?", (mid,))
    assert tuple(_sql("SELECT baixa_em, baixa_por, baixa_motivo FROM medicoes WHERE id=?", (mid,))[0]) == (None, None, None)
    _sql("UPDATE medicoes SET estado='prevista' WHERE id=?", (mid,))
    assert client_admin.get(f"/api/medicoes/{mid}").json()["baixa_em"] is None
    # o registro da baixa continua na auditoria; a prevista sem baixa pode receber uma nova
    assert len(_sql("SELECT 1 FROM audit_log WHERE acao='medicao.baixa' AND entidade_id=?", (str(mid),))) == 1
    assert client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Parou de novo"}).status_code == 200


def test_reaplicar_a_migracao_105_nao_mexe_na_medicao_gravada(client_admin):
    # a migracao roda de novo se o registro dela faltar (executescript nao e' transacional): as colunas ja' existem, o
    # gatilho tambem, e a medicao com baixa fica como estava
    from app import db
    _, mid = _prevista(client_admin)
    assert client_admin.post(f"/api/medicoes/{mid}/baixa", json={"motivo": "Obra parada"}).status_code == 200
    antes = [tuple(x) for x in _sql("SELECT * FROM medicoes WHERE id=?", (mid,))]
    _sql("DELETE FROM schema_migrations WHERE nome='105_baixa_medicao.sql'")
    conn = db.get_conn()
    try:
        db.migrate(conn)
    finally:
        conn.close()
    assert [tuple(x) for x in _sql("SELECT * FROM medicoes WHERE id=?", (mid,))] == antes
    assert _sql("SELECT 1 FROM schema_migrations WHERE nome='105_baixa_medicao.sql'")
    assert len(_sql("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='medicoes_baixa_sai_da_prevista'")) == 1


def test_migracao_105_em_banco_novo_roda_duas_vezes_sem_duplicar_coluna(tmp_path, monkeypatch):
    from app import db
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "m.db"))
    c = db.get_conn()
    try:
        db.migrate(c)
        db.migrate(c)          # roda ao subir: a segunda vez nao estoura nem duplica coluna
        colunas = [r[1] for r in c.execute("PRAGMA table_info(medicoes)")]
        assert [x for x in colunas if x.startswith("baixa_")] == ["baixa_em", "baixa_por", "baixa_motivo"]
    finally:
        c.close()

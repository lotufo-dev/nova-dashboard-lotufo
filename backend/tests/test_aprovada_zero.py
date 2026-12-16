"""Issue #1108 (decisao do dono de 16/12/2026): a medicao aprovada com R$ 0,00 pula o passo Espelhos e se encerra."""
import json

import pytest
from app import medicoes
from tests.test_espelhos import ambiente  # noqa: F401 (fixture: obra com regra de espelho ativa)


def _medicao(conn, cid, tipo, estado, pedido, numero=42):
    cur = conn.execute(
        "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
        "valor_protocolado_origem) VALUES (?,?,?,'2026-01',?,?,?)",
        (cid, numero, tipo, estado, pedido, None if pedido is None else "manual"))
    conn.commit()
    return cur.lastrowid


def _boletim(conn, u, mid, valor, data="2026-02-10", sha="a"):
    return medicoes.registrar_boletim(conn, u["id"], mid, {"valor_centavos": valor, "data": data,
                                                           "numero_orgao": f"SMO {sha}"},
                                      {"arquivo": f"boletins/{sha}.pdf", "sha256": sha * 64})


def _ultimo_estado_auditado(conn, mid):
    r = conn.execute("SELECT depois FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND acao='medicao.estado' "
                     "ORDER BY id DESC LIMIT 1", (mid,)).fetchone()
    return json.loads(r[0]) if r else None


def test_boletim_com_aprovado_zero_encerra_a_medicao_sem_passar_por_espelhos(ambiente):
    conn, u, cid = ambiente
    mid = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    r = _boletim(conn, u, mid, 0)
    assert r["estado"] == "recebida"
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["recebida_em"][:10], m["valor_atestado_centavos"]) == ("recebida", "2026-02-10", 0)
    assert m["motivo_represamento"] == medicoes.MOTIVO_APROVADA_ZERO
    assert _ultimo_estado_auditado(conn, mid)["origem"] == medicoes.ORIGEM_APROVADA_ZERO


def test_boletim_com_valor_segue_para_espelhos(ambiente):
    conn, u, cid = ambiente
    mid = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    assert _boletim(conn, u, mid, 900_00)["estado"] == "boletim_recebido"


def test_zero_com_o_par_ainda_com_valor_espera_o_par_e_os_dois_se_encerram_juntos(ambiente):
    conn, u, cid = ambiente
    ex = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    rj = _medicao(conn, cid, "reajuste", "prevista", 50_00)
    # o reajuste pedido ainda pode ter valor: a execucao zero sai no espelho com ele
    assert _boletim(conn, u, ex, 0)["estado"] == "boletim_recebido"
    assert medicoes.detalhe(conn, ex)["estado"] == "boletim_recebido"
    assert _boletim(conn, u, rj, 0, sha="b")["estado"] == "recebida"
    assert medicoes.detalhe(conn, ex)["estado"] == "recebida"
    assert medicoes.detalhe(conn, rj)["estado"] == "recebida"


def test_zero_com_o_par_aprovado_com_valor_fica_em_espelhos(ambiente):
    conn, u, cid = ambiente
    ex = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    rj = _medicao(conn, cid, "reajuste", "prevista", 50_00)
    _boletim(conn, u, rj, 40_00, sha="b")
    assert _boletim(conn, u, ex, 0)["estado"] == "boletim_recebido"
    assert medicoes.detalhe(conn, rj)["estado"] == "boletim_recebido"


def test_zero_com_o_par_sem_pedido_e_sem_boletim_se_encerra_sozinha(ambiente):
    conn, u, cid = ambiente
    ex = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    rj = _medicao(conn, cid, "reajuste", "prevista", None)
    assert _boletim(conn, u, ex, 0)["estado"] == "recebida"
    assert medicoes.detalhe(conn, rj)["estado"] == "prevista"


def test_boletim_novo_com_valor_reabre_a_encerrada_por_zero(ambiente):
    conn, u, cid = ambiente
    mid = _medicao(conn, cid, "execucao", "planilha_enviada", 1_000_00)
    _boletim(conn, u, mid, 0)
    assert _boletim(conn, u, mid, 700_00, data="2026-02-12", sha="c")["estado"] == "boletim_recebido"
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["recebida_em"], m["valor_atestado_centavos"]) == ("boletim_recebido", None, 700_00)


def test_a_antiga_parada_em_espelhos_com_zero_se_encerra_pela_mudanca_de_estado(ambiente):
    # as paradas antes desta regra saem pela correcao de cadastro (operacao `estado`, que chama mudar_estado)
    conn, u, cid = ambiente
    mid = _medicao(conn, cid, "execucao", "boletim_recebido", 1_000_00)
    conn.execute("UPDATE medicoes SET valor_atestado_centavos=0 WHERE id=?", (mid,)); conn.commit()
    medicoes.mudar_estado(conn, u["id"], mid, "recebida", "aprovada com zero", "2026-02-10")
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida"


def test_com_valor_a_mudanca_de_estado_para_recebida_continua_recusada(ambiente):
    conn, u, cid = ambiente
    mid = _medicao(conn, cid, "execucao", "boletim_recebido", 1_000_00)
    conn.execute("UPDATE medicoes SET valor_atestado_centavos=900 WHERE id=?", (mid,)); conn.commit()
    with pytest.raises(ValueError, match="Transição inválida"):
        medicoes.mudar_estado(conn, u["id"], mid, "recebida", "sem motivo valido", "2026-02-10")

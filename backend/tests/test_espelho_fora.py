"""Issue #1029: o espelho feito fora do sistema destrava a medicao com o boletim recebido presa no passo Espelhos."""
import datetime

import pytest
from app import db, espelho_fora, espelhos, fila_medicoes, medicoes, notas, tempo
from tests.conftest import _pdf_com_texto
from tests.test_api_espelhos import ambiente_api  # noqa: F401 (fixture)
from tests.test_espelhos import _antes_do_espelho, _boletim, ambiente  # noqa: F401 (fixture)

JUST = "espelho e notas emitidos por fora em agosto"


def _com_boletim(conn, u, cid, numero=23, tipo_reajuste=False):
    mid = _antes_do_espelho(conn, cid, numero, "planilha_enviada", pedido=12_345_67)
    _boletim(conn, u, mid, 12_000_01)
    assert medicoes.detalhe(conn, mid)["estado"] == "boletim_recebido"
    return mid


def test_leva_a_medicao_ao_passo_notas_sem_gerar_espelho(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    seguiram = espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", f"  {JUST}  ")
    assert seguiram == [{"id": mid, "tipo": "execucao", "numero": 23}]
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "espelho_enviado" and m["estado"] in notas.ESTADOS_DA_NOTA
    assert (m["espelho_fora"]["feito_em"], m["espelho_fora"]["justificativa"], m["espelho_fora"]["nome"]) == (
        "2026-02-12", JUST, None)
    # nenhum espelho, nenhum documento, nenhum envio
    assert espelhos.listar(conn, cid) == []
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos").fetchone()[0] == 0
    # o valor nao muda: o pedido e o aprovado continuam os da medicao
    assert (m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (12_345_67, 12_000_01)
    # a auditoria diz de onde veio a transicao, e a linha do tempo mostra o registro
    estados = [r[0] for r in conn.execute(
        "SELECT json_extract(depois, '$.origem') FROM audit_log WHERE acao='medicao.estado' AND entidade_id=?",
        (str(mid),))]
    assert espelho_fora.ORIGEM in estados
    textos = [e["texto"] for e in medicoes.edicoes_valor(conn, [mid])[mid]]
    assert f"Espelho feito fora do sistema em 12/02/2026: {JUST}, registrado por Maria" in textos


def test_passo_espelhos_feito_com_a_data_informada_e_parada_conta_dela(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
    assert medicoes._datas_dos_passos(conn, {**dict(m), "protocolado_em": None})[3] == datetime.date(2026, 2, 12)
    [linha] = [x for x in medicoes.linhas_em_andamento(conn, hoje=datetime.date(2026, 3, 2)) if x["medicao_id"] == mid]
    assert linha["marco"] == "2026-02-12"
    # na Fila, a medicao sai do passo Espelhos: a vez e' do faturamento
    assert fila_medicoes.acao(medicoes.passo_do_estado("espelho_enviado", (1, 2, 3, 4, 5, 6)), "espelho_enviado") is None


def test_a_nota_vinculada_fecha_o_passo_notas(ambiente, monkeypatch):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    monkeypatch.setattr(notas, "faltam", lambda c, m: 0)        # a nota emitida por fora, ja' ligada
    assert notas.fechar_se_completa(conn, u["id"], mid)
    assert medicoes.detalhe(conn, mid)["estado"] == "nota_emitida"


def test_o_par_com_boletim_recebido_segue_junto(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    rid = conn.execute(
        "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
        "valor_protocolado_origem) VALUES (?,23,'reajuste','2026-01','boletim_recebido',1_000_01,'manual')",
        (cid,)).lastrowid
    conn.commit()
    seguiram = espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    assert {s["id"] for s in seguiram} == {mid, rid}
    assert medicoes.detalhe(conn, rid)["estado"] == "espelho_enviado"
    assert medicoes.detalhe(conn, rid)["espelho_fora"]["feito_em"] == "2026-02-12"


def test_o_par_ainda_sem_boletim_fica(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    rid = conn.execute(
        "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) VALUES (?,23,'reajuste','2026-01',"
        "'planilha_enviada')", (cid,)).lastrowid
    conn.commit()
    assert [s["id"] for s in espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)] == [mid]
    assert medicoes.detalhe(conn, rid)["estado"] == "planilha_enviada"


@pytest.mark.parametrize("dia,justificativa,erro", [
    ("2026-02-12", "curta", "ao menos 10 caracteres"),
    ("", JUST, "Informe a data"),
    ("12/02/2026", JUST, "Informe a data"),
    ("2025-12-31", JUST, "anterior à competência"),
])
def test_recusas(ambiente, dia, justificativa, erro):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    with pytest.raises(ValueError, match=erro):
        espelho_fora.registrar(conn, u["id"], mid, dia, justificativa)
    assert medicoes.detalhe(conn, mid)["estado"] == "boletim_recebido"


def test_recusa_data_futura(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    amanha = (tempo.hoje_local() + datetime.timedelta(days=1)).isoformat()
    with pytest.raises(ValueError, match="futura"):
        espelho_fora.registrar(conn, u["id"], mid, amanha, JUST)


def test_recusa_fora_do_boletim_recebido_e_o_registro_repetido(ambiente):
    conn, u, cid = ambiente
    prevista = _antes_do_espelho(conn, cid, 24, "prevista", pedido=1_00)
    with pytest.raises(ValueError, match="com o boletim recebido"):
        espelho_fora.registrar(conn, u["id"], prevista, "2026-02-12", JUST)
    mid = _com_boletim(conn, u, cid)
    espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    with pytest.raises(ValueError, match="já tem o espelho feito fora"):
        espelho_fora.registrar(conn, u["id"], mid, "2026-02-13", JUST)


def test_o_registro_nao_se_apaga(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    with pytest.raises(Exception, match="não se apaga"):
        conn.execute("DELETE FROM medicao_espelhos_fora")


def test_o_espelho_do_sistema_ainda_pode_ser_gerado_depois(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_000_01})
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_gerado"


def test_api_registra_com_pdf_e_baixa(client_admin, ambiente_api):  # noqa: F811
    cid = ambiente_api
    conn = db.get_conn()
    u = {"id": conn.execute("SELECT id FROM usuarios").fetchone()[0]}
    mid = _com_boletim(conn, u, cid)
    conn.close()
    pdf = _pdf_com_texto("Espelho")
    r = client_admin.post(f"/api/medicoes/{mid}/espelho-fora", data={"feito_em": "2026-02-12", "justificativa": JUST},
                          files={"arquivo": ("espelho.pdf", pdf, "application/pdf")})
    assert r.status_code == 201, r.text
    assert r.json()["medicoes"] == [{"id": mid, "tipo": "execucao", "numero": 23}]
    assert r.json()["espelho_fora"]["nome"] == "espelho.pdf"
    assert client_admin.get(f"/api/medicoes/{mid}/espelho-fora/arquivo").content == pdf
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "espelho_enviado"
    r = client_admin.post(f"/api/medicoes/{mid}/espelho-fora", data={"feito_em": "2026-02-12", "justificativa": JUST})
    assert r.status_code == 422 and "já tem" in r.json()["detail"]


def test_api_sem_arquivo_e_recusa_o_que_nao_e_pdf(client_admin, ambiente_api):  # noqa: F811
    cid = ambiente_api
    conn = db.get_conn()
    u = {"id": conn.execute("SELECT id FROM usuarios").fetchone()[0]}
    mid = _com_boletim(conn, u, cid)
    conn.close()
    r = client_admin.post(f"/api/medicoes/{mid}/espelho-fora", data={"feito_em": "2026-02-12", "justificativa": JUST},
                          files={"arquivo": ("x.pdf", b"nao e pdf", "application/pdf")})
    assert r.status_code == 415
    assert client_admin.get(f"/api/medicoes/{mid}").json()["estado"] == "boletim_recebido"
    r = client_admin.post(f"/api/medicoes/{mid}/espelho-fora", data={"feito_em": "2026-02-12", "justificativa": JUST})
    assert r.status_code == 201, r.text
    assert client_admin.get(f"/api/medicoes/{mid}/espelho-fora/arquivo").status_code == 404


def test_recusa_o_par_com_reajuste_negativo(ambiente):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                 "valor_protocolado_origem) VALUES (?,23,'reajuste','2026-01','boletim_recebido',-10_01,'manual')", (cid,))
    conn.commit()
    with pytest.raises(ValueError, match="negativo"):
        espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    assert medicoes.detalhe(conn, mid)["estado"] == "boletim_recebido"


def test_recusa_com_revisao_da_planilha_registrada_e_nao_enviada(ambiente, monkeypatch):
    conn, u, cid = ambiente
    mid = _com_boletim(conn, u, cid)

    def recusa(*_a, **_k):
        raise ValueError("tem revisão da planilha/carta registrada e não enviada")
    monkeypatch.setattr(medicoes, "conferir_espelho_da_planilha", recusa)
    with pytest.raises(ValueError, match="revisão da planilha"):
        espelho_fora.registrar(conn, u["id"], mid, "2026-02-12", JUST)
    assert medicoes.detalhe(conn, mid)["estado"] == "boletim_recebido"

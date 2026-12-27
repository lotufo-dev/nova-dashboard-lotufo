"""A leitura do RM trata cada medicao em separado: a data que nao fecha numa obra nao segura o recebimento das outras,
e fica a' vista na medicao dela. O pagamento se compara com a emissao da nota que o orgao pagou, nao com a de outra."""
import pytest

from app import avisos, correcao_medicoes, db, espelhos, medicoes, notas, sincronizacao_rm
from tests.test_rm import (_baixa, _enviar_espelho, _medicao, _nf, _nota_da_empresa_no_centro_declarado,   # noqa: F401
                           _obra_com_centro, _simulador, conn, espelho_consorcio)

CENTRO = "2.001.012"
FATURA = dict(coligada=90, numero="000000021", emissao="2026-07-15T00:00:00-04:00")


def _dia(d):
    return f"{d}T00:00:00-04:00"


def _estado(conn, mid):
    return medicoes.detalhe(conn, mid)["estado"]


def _outra_obra(conn):
    """Uma obra propria, sem relacao com a primeira: medicao protocolada e a nota 50, paga em 25/09."""
    return (_medicao(conn, _obra_com_centro(conn, CENTRO), 3, 500_01), _nf(50, 500.01, centro_custo=CENTRO),
            _baixa(50, 50, 470.01, 470.01, 1, _dia("2026-09-25")))


@pytest.fixture
def obra_propria(conn, espelho_consorcio):
    """A 27a da Obra Propria do cadastro de exemplo, com o espelho enviado, a nota do RM de 10/08 ligada (nota emitida)
    e o protocolo de 12/08. Devolve (medicao, a nota do RM)."""
    c = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, {"id": 1, "email": "u@l.com"}, c, 27, "2026-06", {"medicao": 71919073})
    mid = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    _enviar_espelho(conn, eid, [mid], em="2026-07-01 14:00:00")
    return mid, _nf(7, 719190.73, centro_custo="9.001.001")


def _protocolar(conn, mid, dia):
    medicoes.registrar_protocolo(conn, 1, mid, dia, None, None, "manual", True, "envio feito por fora")


def test_consorcio_pago_antes_da_nota_da_empresa_e_recebido_e_nao_para_as_outras_obras(conn, tmp_path, espelho_consorcio):
    """O orgao paga a fatura do consorcio em 10/09 e a empresa so' emite a nota da cota em 20/09: a medicao e' recebida
    pela fatura (docs/adr/0006), no dia do pagamento, e a nota da empresa nao entra na comparacao."""
    mid, (outra, nf_outra, baixa_outra) = espelho_consorcio, _outra_obra(conn)
    nfs = [_nf(941, 10000000.07, **FATURA), nf_outra, _nota_da_empresa_no_centro_declarado(940, emissao="2026-09-20"),
           _nf(943, 3000000.02, coligada=1, centro_custo="5.001.001", emissao=_dia("2026-09-20"))]
    r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, []))
    assert r["estado"] == "success", r
    assert medicoes.detalhe(conn, mid)["nota_emitida_em"] == "2026-09-20"
    _protocolar(conn, mid, "2026-07-20")
    r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, [
        _baixa(1, 941, 9200000.00, 9200000.00, 1, _dia("2026-09-10"), coligada=90), baixa_outra]))
    assert (r["estado"], r["recebimentos"]) == ("success", 2), r
    assert (_estado(conn, mid), medicoes.detalhe(conn, mid)["recebida_em"]) == ("recebida", "2026-09-10")
    assert _estado(conn, outra) == "recebida"


@pytest.mark.parametrize("com_fatura", [True, False])
@pytest.mark.parametrize("por", ["tela", "correcao"])
def test_consorcio_recebido_a_mao_no_dia_do_pagamento_anterior_a_nota_da_empresa(conn, tmp_path, espelho_consorcio, com_fatura, por):
    """O RM nao vai mostrar a baixa e o administrador registra o dia em que o orgao pagou a fatura (10/09). A nota da
    empresa, de 20/09, e' contra o consorcio e nao barra, com a fatura ligada ou nao, pela tela ou pela correcao."""
    mid = espelho_consorcio
    nfs = [_nota_da_empresa_no_centro_declarado(940, emissao="2026-09-20"),
           _nf(943, 3000000.02, coligada=1, centro_custo="5.001.001", emissao=_dia("2026-09-20"))]
    nfs += [_nf(941, 10000000.07, **FATURA)] if com_fatura else []
    assert sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, []))["estado"] == "success"
    assert medicoes.detalhe(conn, mid)["nota_emitida_em"] == "2026-09-20"
    _protocolar(conn, mid, "2026-07-20")
    conn.execute("UPDATE usuarios SET perfil='admin' WHERE id=1"); conn.commit()

    def registrar(data):
        if por == "tela":
            return medicoes.mudar_estado(conn, 1, mid, "recebida", "pago conforme o extrato", data, origem="manual")
        op = {"registrar_recebimento": True, "motivo": "pago conforme o extrato", "data": data}
        with db.mutacao(conn):
            return correcao_medicoes._registrar_recebimento(conn, 1, medicoes.detalhe(conn, mid), op, "extrato")

    if com_fatura:                      # a fatura e' de 15/07: antes dela o pagamento continua recusado
        with pytest.raises(ValueError, match="anterior à emissão"):
            registrar("2026-07-14")
    registrar("2026-09-10")
    assert (_estado(conn, mid), medicoes.detalhe(conn, mid)["recebida_em"]) == ("recebida", "2026-09-10")


def test_baixa_anterior_a_nota_que_ela_paga_fica_na_medicao_e_as_outras_seguem(conn, tmp_path, obra_propria):
    """Data digitada errada: a baixa de 05/08 e' anterior a' emissao (10/08) da propria nota. A medicao dela nao vira
    recebida e ganha o aviso com as duas datas; a outra obra e' recebida e a nota nova dela entra. Corrigida a data no
    RM, a rodada seguinte recebe a medicao e o aviso some."""
    (mid, nf), (outra, nf_outra, baixa_outra) = obra_propria, _outra_obra(conn)
    nfs = [nf, nf_outra]
    assert sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, []))["alocacoes"] == 2
    _protocolar(conn, mid, "2026-08-12")
    nfs.append(_nf(60, 900.0, centro_custo=CENTRO))
    r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, [
        _baixa(1, 7, 650000.0, 650000.0, 1, _dia("2026-08-05")), baixa_outra]))
    assert (r["estado"], r["recebimentos"]) == ("success", 1), r
    assert [x["medicao_id"] for x in r["recebimentos_recusados"]] == [mid]
    assert (_estado(conn, mid), _estado(conn, outra)) == ("protocolada", "recebida")
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE idmov=60").fetchone()[0] == 1
    av = [a for a in notas.avisos(conn) if a["tipo"] == "pagamento_antes_da_nota"]
    assert [(a["medicao_id"], a["mensagem"]) for a in av] == [
        (mid, "o RM diz que a nota foi paga em 05/08/2026, antes da emissão dela (10/08/2026): confira a data no "
              "RM; se estiver certa, o administrador registra o recebimento à mão, com data a partir da emissão")]
    assert [a["nivel"] for a in avisos.listar(conn, publico="todos") if a["tipo"] == "pagamento_antes_da_nota"] == ["critico"]
    r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, [
        _baixa(1, 7, 650000.0, 650000.0, 1, _dia("2026-08-25")), baixa_outra]))
    assert (r["estado"], r["recebimentos"], _estado(conn, mid)) == ("success", 1, "recebida")
    assert not [a for a in notas.avisos(conn) if a["tipo"] == "pagamento_antes_da_nota"]


def test_recebimento_a_mao_continua_recusando_a_data_anterior_a_nota(conn, tmp_path, obra_propria):
    mid, nf = obra_propria
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [nf], []))
    _protocolar(conn, mid, "2026-08-12")
    with pytest.raises(ValueError, match="anterior à emissão da nota"):
        medicoes.mudar_estado(conn, 1, mid, "recebida", "pago conforme o extrato", "2026-08-05", origem="manual")
    medicoes.mudar_estado(conn, 1, mid, "recebida", "pago conforme o extrato", "2026-08-10", origem="manual")


@pytest.mark.parametrize("por", ["tela", "correcao", "baixa"])
def test_nota_cancelada_e_refeita_o_recebimento_nao_vem_antes_da_que_vale(conn, tmp_path, obra_propria, por):
    """A medicao guarda a emissao da primeira nota (10/08); a que vale hoje e' a refeita, de 11/09. O dia entre as duas nao
    serve (docs/adr/0006: data a partir da emissao da nota), e o registro nao se desfaz. A baixa com esse dia fica no aviso."""
    mid, nf = obra_propria
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [nf], []))
    _protocolar(conn, mid, "2026-08-12")
    nfs = [{**nf, "STATUS": "C"}, _nf(8, 719190.73, centro_custo="9.001.001", emissao=_dia("2026-09-11"))]
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, []))
    m = medicoes.detalhe(conn, mid)
    assert (m["nota_emitida_em"], [n["emissao"] for n in m["notas"]]) == ("2026-08-10", ["2026-09-11"])
    conn.execute("UPDATE usuarios SET perfil='admin' WHERE id=1"); conn.commit()

    def registrar(data):
        if por == "tela":
            return medicoes.mudar_estado(conn, 1, mid, "recebida", "pago conforme o extrato", data, origem="manual")
        op = {"registrar_recebimento": True, "motivo": "pago conforme o extrato", "data": data}
        with db.mutacao(conn):
            return correcao_medicoes._registrar_recebimento(conn, 1, medicoes.detalhe(conn, mid), op, "extrato")

    if por == "baixa":
        def baixa(dia):
            return sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, [_baixa(1, 8, 650000.0, 650000.0, 1, _dia(dia))]))
        assert baixa("2026-08-20")["recebimentos"] == 0
        [aviso] = [a["mensagem"] for a in notas.avisos(conn) if a["tipo"] == "pagamento_antes_da_nota"]
        assert "paga em 20/08/2026, antes da emissão dela (11/09/2026)" in aviso
        assert baixa("2026-09-20")["recebimentos"] == 1
    else:
        with pytest.raises(ValueError, match="anterior à emissão"):
            registrar("2026-08-20")
        registrar("2026-09-20")
    assert (_estado(conn, mid), medicoes.detalhe(conn, mid)["recebida_em"]) == ("recebida", "2026-09-20")


def test_nota_guardada_com_o_ano_errado_e_recebida_quando_o_rm_traz_a_data_certa(conn, tmp_path, obra_propria):
    """A medicao que guardou a emissao com o ano trocado (digitada antes de a tela recusar data futura) nao fica presa:
    a data que vale na comparacao e' a que o RM trouxe para a nota."""
    mid, nf = obra_propria
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [nf], []))
    _protocolar(conn, mid, "2026-08-12")
    conn.execute("UPDATE medicoes SET nota_emitida_em='2027-08-10' WHERE id=?", (mid,)); conn.commit()
    r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [nf], [
        _baixa(1, 7, 650000.0, 650000.0, 1, _dia("2026-09-10"))]))
    assert (r["estado"], r["recebimentos"], medicoes.detalhe(conn, mid)["recebida_em"]) == ("success", 1, "2026-09-10")

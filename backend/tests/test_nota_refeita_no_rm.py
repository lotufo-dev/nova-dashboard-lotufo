"""O faturamento cancela (ou apaga) no RM o lancamento errado e lanca de novo a MESMA nota fiscal: a nota continua valida.
O PDF dela segue no envio ao orgao e passa ao lancamento novo, com a conferencia e a espera do "Validar"
(docs/adr/0015: "o movimento antigo vem cancelado ou so' deixa de vir")."""
import datetime
import json

import pytest

from app import cadastro_aplicar, cadastro_arquivos, correcao_medicoes, espelhos, medicoes, notas, protocolo, sincronizacao_rm
from tests.conftest import CADASTRO_EXEMPLO, _pdf_com_texto
from tests.test_notas import _nota_como, _texto, conn, usuario  # noqa: F401  (fixtures)
from tests.test_rm import _baixa, _enviar_espelho, _nf, _simulador

VALOR = 71_919_073
ANTIGA = _nf(1, 77.0, numero="000000001", centro_custo="9.9.9", emissao="2025-02-01T00:00:00-04:00")   # abre a janela


def _movimento(idmov, valor=VALOR, emissao="2026-07-15", numero=501, **campos):
    return _nf(idmov, valor / 100, numero=f"{numero:09d}", centro_custo="9.001.001", emissao=f"{emissao}T00:00:00-04:00", **campos)


@pytest.fixture
def medicao(conn, usuario):  # noqa: F811
    """A 5a medicao da Obra Propria com o espelho enviado: (medicao, a saida que espera a nota)."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 5, "2026-06", {"medicao": VALOR})
    mid = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    _enviar_espelho(conn, eid, [mid], em="2026-07-01 14:00:00")
    return mid, espelhos.detalhe(conn, eid)["saidas"][0]


@pytest.fixture
def rodada(conn, tmp_path):  # noqa: F811
    """Uma sincronizacao com as notas dadas, como se a anterior tivesse sido ha' uma hora."""
    def rodar(*nfs):
        conn.execute("UPDATE rm_sincronizacoes SET iniciado_em=datetime(iniciado_em, '-1 hour'), "
                     "terminado_em=datetime(terminado_em, '-1 hour')")
        for t in ("notas_fiscais", "baixas"):
            conn.execute(f"UPDATE {t} SET ultimo_visto_em=datetime(ultimo_visto_em, '-1 hour')")
        conn.commit()
        r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [ANTIGA, *nfs], [_baixa(1, 1, 77.0, 77.0, 1, "2025-03-01T00:00:00-04:00")]))
        assert r["estado"] == "success", r
    return rodar


def _anexar(conn, usuario, _texto, mid, saida, impressao="nota 501"):  # noqa: F811
    _texto(_nota_como(saida, 501))
    return notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(impressao), "NFS 501.pdf")


def _emissao_lida(conn, documento_id):  # noqa: F811
    return json.loads(conn.execute("SELECT leitura FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()[0])["emissao"]


def _outra_data(iso):
    return (datetime.date.fromisoformat(iso) + datetime.timedelta(days=1)).isoformat()


@pytest.mark.parametrize("como", ["cancelado", "cancelado com a data errada", "apagado", "apagado com a data errada"])
def test_o_pdf_segue_no_envio_e_passa_ao_lancamento_novo(conn, usuario, medicao, rodada, _texto, como):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    certa = _emissao_lida(conn, a["documento_id"])
    errado = {"emissao": _outra_data(certa) if "data errada" in como else certa}
    rodada(_movimento(7, **errado))
    assert medicoes.detalhe(conn, mid)["notas"][0]["idmov"] == 7
    antigo = [_movimento(7, status="C", **errado)] if como.startswith("cancelado") else []
    for _ in range(3):
        rodada(*antigo, _movimento(9, emissao=certa))
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]
    d = medicoes.detalhe(conn, mid)
    assert [(n["idmov"], n["documento_id"], n["confirmacao"]) for n in d["notas"]] == [(9, a["documento_id"], "confirmada")]
    # outra impressao da mesma nota tambem entra, no lancamento que vale
    b = _anexar(conn, usuario, _texto, mid, saida, "segunda via")
    assert b["nota_id"] == d["notas"][0]["nota_id"]
    ev = conn.execute("SELECT depois FROM audit_log WHERE acao='nota.confirmacao' AND entidade_id=? ORDER BY id",
                      (str(b["nota_id"]),)).fetchone()
    assert json.loads(ev["depois"])["origem"] == "lançamento refeito no RM"


def test_o_pdf_anexado_depois_de_o_lancamento_ser_refeito_entra(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """Cancelado antes de o PDF chegar, com o valor errado: vale o lancamento ativo que bate com o PDF."""
    mid, saida = medicao
    rodada(_movimento(7, valor=VALOR + 1))
    rodada(_movimento(7, valor=VALOR + 1, status="C"), _movimento(9))
    a = _anexar(conn, usuario, _texto, mid, saida)
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]


def test_a_nota_que_esperava_o_validar_continua_esperando(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, {**saida, "iss": saida["iss"] + 100_000})     # tributo acima do arredondamento
    rodada(_movimento(7))
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [2]
    rodada(_movimento(7, status="C"), _movimento(9))
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [2]
    notas.validar(conn, usuario, mid, confirmar=True)
    rodada(_movimento(7, status="C"), _movimento(9, status="C"), _movimento(10))           # refeita de novo, ja' validada
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [10] and notas.a_validar(conn, mid) == []


@pytest.mark.parametrize("novo", [None, {"valor": VALOR + 1}, {"numero": 502}])
def test_sem_lancamento_novo_da_mesma_nota_o_pdf_sai(conn, usuario, medicao, rodada, _texto, novo):  # noqa: F811
    mid, saida = medicao
    _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    rodada(_movimento(7, status="C"), *([_movimento(9, **novo)] if novo else []))
    assert protocolo._docs_nota(conn, [mid]) == []
    with pytest.raises(ValueError, match="cancelada"):
        _anexar(conn, usuario, _texto, mid, saida, "segunda via")


def test_o_lancamento_repetido_tirado_da_conta_pela_correcao_nao_leva_o_pdf_junto(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """docs/adr/0015, passo 3: com os dois lancamentos ativos no RM, o antigo sai por `desligar_nf` e `desconsiderar_nf`."""
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    rodada(_movimento(7), _movimento(9))
    correcao_medicoes.executar(conn, 1, [
        {"operacao": "desligar_nf", "medicao_id": mid, "nf": 501, "fonte": "reclassificada no RM"},
        {"operacao": "desconsiderar_nf", "nf": {"idmov": 7}, "coligada": 1, "motivo": "reclassificada", "fonte": "RM"}], ensaio=False)
    rodada(_movimento(7), _movimento(9))
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]


def test_o_lancamento_novo_ligado_a_outra_medicao_nao_segura_o_pdf_aqui(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    outra = medicoes.criar(conn, 1, {"contrato_id": medicoes.detalhe(conn, mid)["contrato_id"], "numero": 9, "tipo": "execucao",
                                     "competencia": "2026-08"})
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (outra,)); conn.commit()
    nova = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos) SELECT coligada, 9, "
                        "numero, numero_int, emissao, valor_centavos FROM notas_fiscais WHERE id=?", (a["nota_id"],)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, 1, nova, outra, "manual", None, "teste")
    rodada(_movimento(7, status="C"), _movimento(9))
    assert protocolo._docs_nota(conn, [mid]) == []
    assert conn.execute("SELECT documento_id FROM notas_fiscais WHERE id=?", (nova,)).fetchone()[0] is None

"""A planilha que chega de fora (na abertura da medicao ou anexada a' resposta do orgao) e' lida fora do servidor, uma por
vez e com prazo: a que foi montada para pesar nao atrasa a tela dos outros, e o motivo pede o valor a' mao."""
import io
import time

import openpyxl
import pytest

from app import leitor_planilha as lp
from app import leitura_pdf
from tests.test_api_medicoes import XLSX
from tests.test_api_notas import medicao_qualquer  # noqa: F401 (fixture)
from tests.test_leitor_planilha import V, c, controle, reajuste, resumo, xlsx

pytestmark = pytest.mark.planilha_a_parte


def pesada(abas: int, numeros: int) -> bytes:
    """Abaixo de todos os tetos de tamanho: em cada aba, 500 "MEDICAO", 500 "VALOR DAS MEDICOES" e 500 celulas "10", cada uma
    com `numeros` valores na linha."""
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for a in range(abas):
        ws = wb.create_sheet(f"Aba{a + 1}")
        for r, k in ((1, 200), (2, 200), (3, 100)):
            for col in range(1, k + 1):
                ws.cell(r, col, "MEDICAO")
                ws.cell(r, 200 + col, "VALOR DAS MEDICOES")
        for i in range(500):
            ws.cell(5 + i, 1 + i % 400, "10")
            for col in range(numeros):
                ws.cell(5 + i, 201 + col, 1.5)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


CERTA = [("54ª Medição.xlsx", xlsx([resumo(54), controle(54), reajuste(54)]))]


def test_rotulos_cruzados_aos_milhares_nao_levam_a_leitura_a_minutos():
    dados = pesada(8, 0)                                        # 8 abas levavam uns 7 s de processador; as 300 do teto, minutos
    inicio = time.process_time()
    assert lp.ler_arquivos([("x.xlsx", dados)], 10)["medicao"]["valor_centavos"] is None
    assert time.process_time() - inicio < 2


def test_totais_demais_numa_aba_param_a_leitura():
    r = lp.ler_arquivos([("x.xlsx", pesada(1, 40))], 10)
    assert (r["medicao"]["valor_centavos"], r["medicao"]["motivo"]) == (None, lp.ROTULOS_DEMAIS)


def test_a_leitura_a_parte_devolve_o_mesmo():
    assert lp.ler_com_limite(CERTA, 54) == lp.ler_arquivos(CERTA, 54)
    assert lp.ler_com_limite(CERTA, 54)["medicao"]["valor_centavos"] == c(V)


def test_o_prazo_estourado_pede_o_valor_a_mao(client_admin, medicao_qualquer, monkeypatch):  # noqa: F811
    monkeypatch.setattr(lp, "PRAZO_S", 0.01)
    cid = client_admin.get(f"/api/medicoes/{medicao_qualquer}").json()["contrato_id"]
    r = client_admin.post(f"/api/contratos/{cid}/planilhas/leitura", data={"numero": 54},
                          files={"planilha": (CERTA[0][0], CERTA[0][1], XLSX)})
    assert r.status_code == 200, r.text
    assert r.json()["medicao"] == {"valor_centavos": None, "arquivo": None, "origem": None, "confirmou": None,
                                   "motivo": lp.DEMOROU, "avisos": []} == r.json()["reajuste"]


def test_uma_planilha_por_vez_e_a_da_fila_diz_que_o_servidor_esta_ocupado(monkeypatch):
    monkeypatch.setattr(lp, "PRAZO_S", 0.2)
    assert lp._VAGA.acquire(timeout=1)
    try:
        assert lp.ler_com_limite(CERTA, 54)["medicao"]["motivo"] == lp.OCUPADO
    finally:
        lp._VAGA.release()
    assert leitura_pdf._VAGAS.acquire(blocking=False)       # a leitura de PDF tem a vaga dela, e nao espera a planilha
    leitura_pdf._VAGAS.release()

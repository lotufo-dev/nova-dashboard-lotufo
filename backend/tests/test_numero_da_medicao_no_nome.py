"""O numero da medicao no nome do arquivo e no titulo da aba: o mes, o lote e a rodovia nao sao ele. Planilhas inventadas (as
de test_leitor_planilha), certas e da medicao lancada; so' o nome ou o titulo muda."""
import pytest

from app import leitor_planilha as lp
from tests.test_leitor_planilha import c, controle, reajuste, resumo, xlsx, V


@pytest.mark.parametrize("nome, esperado", [
    ("Planilha de Medição 09_2026 - Obra.xlsx", set()),     # a competencia, com o "_" dos nomes da casa
    ("Medição 09-2026.xlsx", set()),                        # com hifen
    ("Medição 09 2026.xlsx", set()),
    ("Medição 54 - 09_2026.xlsx", {54}),
    ("MT 388 - Medição 54.xlsx", {54}),                     # a rodovia
    ("Lote 2 - Medição 54.xlsx", {54}),
    ("Medição 54.xlsx", {54}),                              # o ponto da extensao
    ("54° Medição (09_2026).xlsx", {54}),                   # o sinal de grau como ordinal
    ("54ª - Medição (09_2026).xlsx", {54}),
    ("54 Medição.xlsx", {54}), ("54 Medição 09_2026.xlsx", {54}),
    ("Medição 54 2026.xlsx", {54}), ("Medição 54-2026.xlsx", {54}),         # nao ha' mes 54: e' a medicao, e o ano
])
def test_numeros_no_nome(nome, esperado):
    assert lp.numeros_no_nome(nome) == esperado


@pytest.mark.parametrize("texto, esperado", [
    ("RODOVIA MT 388 - MEDIÇÃO 12", {12}), ("LOTE 2 - MEDIÇÃO 1", {1}), ("LOTE 2 - MEDIÇÃO Nº 1", {1}),
    ("RESUMO DA 12° MEDIÇÃO", {12}), ("12ª (DÉCIMA SEGUNDA) MEDIÇÃO", {12}), ("12ª - MEDIÇÃO 09/2026", {12}),
    ("54 MEDIÇÃO 09/2026", {54}), ("MEDIÇÃO Nº 54 - 09/2026", {54}),
    ("VALOR DA MEDIÇÃO 100.000,00", set()), ("MEDIÇÃO 09/2026", set()), ("MEDIÇÃO 09-2026", set()),
])
def test_numeros_declarados(texto, esperado):
    assert lp.numeros_declarados(lp.norm(texto)) == esperado


@pytest.mark.parametrize("nome, titulo", [
    ("Planilha de Medição 09_2026 - Obra.xlsx", None), ("MT 388 - Medição 54.xlsx", None),
    ("Planilha.xlsx", "RODOVIA MT 388 - MEDIÇÃO 54")])
def test_a_planilha_certa_preenche(nome, titulo):
    r = resumo(54)
    if titulo:
        r[1]["A1"] = titulo
    lido = lp.ler_arquivos([(nome, xlsx([r, controle(54, com_reajuste=False)]))], 54)["medicao"]
    assert (lido["valor_centavos"], lido["motivo"], lido["avisos"]) == (c(V), None, [])


def test_o_arquivo_de_outra_medicao_continua_recusado():
    lido = lp.ler_arquivos([("Medição 53.xlsx", xlsx([resumo(54), controle(54), reajuste(54)]))], 54)["medicao"]
    assert lido["valor_centavos"] is None
    assert lido["motivo"] == "o nome do arquivo diz 53ª medição, e a medição lançada é a 54ª"

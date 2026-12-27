"""O numero da medicao no nome do arquivo e no titulo da aba: o mes, o lote e a rodovia nao sao ele. Planilhas inventadas (as
de test_leitor_planilha), certas e da medicao lancada; so' o nome ou o titulo muda."""
import pytest

from app import leitor_planilha as lp
from tests.test_leitor_planilha import c, controle, eap, reajuste, resumo, xlsx, V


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


def _com_dois_numeros(nome, *abas):
    return lp.ler_arquivos([(nome, xlsx(list(abas)))], 11, no_orgao=12)["medicao"]


def _por_medicao(onze, doze):
    """Duas abas em que cada medicao tem a sua coluna, sem dizer de qual e' o arquivo: as duas colunas se leem."""
    ficha = eap(((11, onze), (12, doze)))
    controle_ = controle(12, v=doze, com_reajuste=False)
    controle_[1]["H5"] = onze
    return ficha, controle_


def test_com_dois_numeros_o_total_que_so_um_deles_acha_preenche():
    for n in (11, 12):
        lido = _com_dois_numeros("12ª Medição.xlsx", resumo(n), controle(n, com_reajuste=False))
        assert (lido["valor_centavos"], lido["motivo"]) == (c(V), None)


def test_com_dois_numeros_totais_diferentes_ou_zero_do_orgao_ficam_com_a_pessoa():
    """Preencher um dos dois seria adivinhar de qual medicao e' o arquivo."""
    lido = _com_dois_numeros("12ª Medição.xlsx", *_por_medicao(80000.0, V))
    assert lido["valor_centavos"] is None and "e outro para o do órgão" in lido["motivo"]
    lido = _com_dois_numeros("12ª Medição.xlsx", resumo(12, v=0.0), controle(12, v=0.0, com_reajuste=False))
    assert lido["valor_centavos"] is None and "zero é também" in lido["motivo"]


def test_com_dois_numeros_o_motivo_e_o_do_numero_que_a_aba_diz():
    lido = _com_dois_numeros("Planilha.xlsx", resumo(12))
    assert lido["valor_centavos"] is None and lido["motivo"].startswith("só a aba Resumo diz o valor")


@pytest.mark.planilha_a_parte
def test_os_dois_numeros_chegam_a_leitura_a_parte():
    arqs = [("12ª Medição.xlsx", xlsx([resumo(11), controle(11, com_reajuste=False)]))]
    assert lp.ler_com_limite(arqs, 11, no_orgao=12)["medicao"]["valor_centavos"] == c(V)

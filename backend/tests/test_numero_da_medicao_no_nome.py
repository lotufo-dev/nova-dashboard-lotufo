"""O numero da medicao no nome do arquivo e no titulo da aba: o mes, o lote e a rodovia nao sao ele. Planilhas inventadas (as
de test_leitor_planilha), certas e da medicao lancada; so' o nome ou o titulo muda."""
import pytest

from app import comparacao_planilhas, leitor_planilha as lp
from tests.test_leitor_planilha import c, controle, eap, reajuste, resumo, xlsx, E, V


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


@pytest.mark.parametrize("nome, esperado", [
    ("Planilha - Obra - 12ª Medição (07.2026).xlsx", {"2026-07"}),          # como o sistema escreve
    ("12ª Medição (09_2026).xlsx", {"2026-09"}), ("Medição 09-2026.xlsx", {"2026-09"}), ("12ª Med 9 2026.xlsx", {"2026-09"}),
    ("12ª Medição (06_2026 e 07_2026).xlsx", {"2026-06", "2026-07"}),
    ("12ª Medição 10.11.2026.xlsx", set()), ("12ª Medição 10-11-2026.xlsx", set()),         # o dia em que se salvou
    ("Contrato 082-2026 - 12ª Medição.xlsx", set()), ("Medição 54 2026.xlsx", set()), ("12ª Medição.xlsx", set()), (None, set()),
])
def test_meses_no_nome(nome, esperado):
    assert lp.meses_no_nome(nome) == esperado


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
    return ficha, _quadro(onze, doze)


def _quadro(onze, doze):
    """O quadro de controle, com a linha de cada medicao."""
    controle_ = controle(12, v=0.0, com_reajuste=False)
    controle_[1].update({"H5": onze, "H6": doze})
    return controle_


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


@pytest.mark.parametrize("nome", ["12ª Medição.xlsx", "Planilha.xlsx"])
@pytest.mark.parametrize("abas, motivo", [
    ([eap(((11, 80000.0), (12, 99000.0))), _quadro(80000.0, V)], "a planilha diz valores diferentes para a medição"),
    ([eap(((11, 80000.0), (12, V))), _quadro(80000.0, E("#REF!"))], "a célula do total está com erro (#REF!)"),
    ([eap(((11, 80000.0), (12, V))), controle(11, v=80000.0, com_reajuste=False)], "só a aba 3 - Res. Medição (EAP) diz o valor"),
], ids=["corrigida numa aba so", "formula com erro", "so a ficha tem a coluna"])
def test_com_dois_numeros_a_coluna_do_orgao_que_nao_fecha_nao_vira_a_do_mes_anterior(abas, motivo, nome):
    """A nossa 11ª e' a 12ª do orgao, e a planilha segue a numeracao dele: a coluna 11 e' a do mes anterior, de R$ 80.000,00."""
    lido = _com_dois_numeros(nome, *abas)
    assert lido["valor_centavos"] is None and motivo in lido["motivo"], lido
    das_versoes = comparacao_planilhas.totais(xlsx(abas), None, 11, no_orgao=12)[0]       # "Comparar versoes" le do mesmo jeito
    assert das_versoes["valor_centavos"] is None and motivo in das_versoes["motivo"]


def test_com_dois_numeros_a_coluna_futura_zerada_nao_impede_a_leitura_pelo_nosso():
    """A planilha com a NOSSA numeracao, e uma coluna ainda vazia para a medicao seguinte."""
    for nome in ("12ª Medição.xlsx", "Planilha.xlsx"):
        lido = _com_dois_numeros(nome, eap(((10, 80000.0), (11, V), (12, 0.0))), controle(11, com_reajuste=False))
        assert (lido["valor_centavos"], lido["motivo"]) == (c(V), None)


def test_com_dois_numeros_o_reajuste_que_nao_fecha_nao_vira_o_do_mes_anterior():
    por_linha = ["Reajuste", {"A5": "MEDIÇÃO", "B5": "VALOR DAS MEDIÇÕES", "C5": "VALOR DO REAJUSTE (R$)",
                              "A6": "11ª", "B6": 80000.0, "C6": 4000.0, "A7": "12ª", "B7": V, "C7": E("#REF!")}]
    dados = xlsx([*_por_medicao(80000.0, V), por_linha])
    lido = lp.ler_arquivos([("12ª Medição.xlsx", dados)], 11, no_orgao=12)["reajuste"]
    assert lido["valor_centavos"] is None and "a célula do reajuste está com erro (#REF!)" in lido["motivo"]


def test_com_dois_numeros_dois_arquivos_que_discordam_nao_viram_o_do_mes_anterior():
    arqs = [("12ª Medição.xlsx", xlsx(_por_medicao(80000.0, V))), ("12ª Medição (2).xlsx", xlsx(_por_medicao(80000.0, 98000.0)))]
    lido = lp.ler_arquivos(arqs, 11, no_orgao=12)["medicao"]
    assert lido["valor_centavos"] is None and lido["motivo"].startswith("os arquivos dizem valores diferentes")


@pytest.mark.planilha_a_parte
def test_os_dois_numeros_chegam_a_leitura_a_parte():
    arqs = [("12ª Medição.xlsx", xlsx([resumo(11), controle(11, com_reajuste=False)]))]
    assert lp.ler_com_limite(arqs, 11, no_orgao=12)["medicao"]["valor_centavos"] == c(V)

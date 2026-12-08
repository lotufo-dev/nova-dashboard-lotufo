import pytest
from app import espelho


def brl(t: str) -> int:
    return int(t.replace(".", "").replace(",", ""))


BASE = {"mao_de_obra": {"percentual": "40", "arredondamento": "trunc"}, "material": {"modo": "diferenca"},
        "inss": {"percentual": "11", "base": "mao_de_obra", "arredondamento": "trunc"},
        "iss": {"percentual": "5", "base": "mao_de_obra", "arredondamento": "trunc"},
        "irrf": {"percentual": "1,2", "base": "total", "arredondamento": "trunc"}}


def regra_simples(irrf_arred="trunc"):
    return espelho.normalizar({
        "contrato": "MT-402", "situacao": "ativa",
        "entradas": [{"chave": "medicao", "rotulo": "Valor da medição", "natureza": "medicao"},
                     {"chave": "reajuste", "rotulo": "Valor do reajuste", "natureza": "reajuste"}],
        "retencoes": {**BASE, "irrf": {**BASE["irrf"], "arredondamento": irrf_arred}},
        "saidas": [{"chave": "medicao", "natureza": "medicao", "valor": "medicao", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "medicao.docx"},
                   {"chave": "reajuste", "natureza": "reajuste", "valor": "reajuste", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "reajuste.docx"}]})


MT388 = {"contrato": "MT-388", "situacao": "prova",
         "entradas": [{"chave": "medicao", "rotulo": "Valor da medição", "natureza": "medicao"},
                      {"chave": "reajuste", "rotulo": "Valor do reajuste", "natureza": "reajuste"}],
         "parcelas": [{"chave": "med-caceres", "de": "medicao", "fator": "0,6125", "arredondamento": "round"},
                      {"chave": "med-porto", "de": "medicao", "resto_de": ["med-caceres"]},
                      {"chave": "reaj-caceres", "de": "reajuste", "fator": "0,6125", "arredondamento": "round"},
                      {"chave": "reaj-porto", "de": "reajuste", "resto_de": ["reaj-caceres"]}],
         "retencoes": {**BASE, "iss": {**BASE["iss"], "deduz_liquido": False}},
         "saidas": [
             {"chave": "caceres-medicao", "natureza": "medicao", "valor": "med-caceres", "emissor": "lotufo",
              "municipio": "Cáceres", "retencoes": {"iss": {"base": "material"}}, "modelo": "a.docx"},
             {"chave": "porto-medicao", "natureza": "medicao", "valor": "med-porto", "emissor": "lotufo",
              "municipio": "Porto Esperidião", "modelo": "b.docx"},
             {"chave": "caceres-reajuste", "natureza": "reajuste", "valor": "reaj-caceres", "emissor": "lotufo",
              "municipio": "Cáceres", "retencoes": {"iss": {"base": "material"}}, "modelo": "c.docx"},
             {"chave": "porto-reajuste", "natureza": "reajuste", "valor": "reaj-porto", "emissor": "lotufo",
              "municipio": "Porto Esperidião", "modelo": "d.docx"}]}


def linha(s):
    return tuple(s[k] for k in ("valor", "mo", "material", "inss", "iss", "irrf"))


def test_mt402_23a_irrf_arredondado():
    r = regra_simples("round")
    s = espelho.calcular(r, {"medicao": brl("187.234,61"), "reajuste": brl("12.045,67")})
    assert linha(s[0]) == (18723461, 7489384, 11234077, 823832, 374469, 224682)   # IRRF 2.246,8152: arredonda para cima
    assert linha(s[1]) == (1204567, 481826, 722741, 53000, 24091, 14455)
    assert s[0]["liquido"] == 18723461 - 823832 - 374469 - 224682
    assert s[0]["extenso"].startswith("cento e oitenta e sete mil")


def test_cavalaria_03a_tudo_truncado():
    s = espelho.calcular(regra_simples("trunc"), {"medicao": brl("412.345,42"), "reajuste": brl("76.543,01")})
    assert linha(s[0]) == (41234542, 16493816, 24740726, 1814319, 824690, 494814)
    assert linha(s[1]) == (7654301, 3061720, 4592581, 336789, 153086, 91851)


def test_mt401_32a():
    s = espelho.calcular(regra_simples("round"), {"medicao": brl("654.321,26"), "reajuste": brl("90.123,01")})
    assert linha(s[0]) == (65432126, 26172850, 39259276, 2879013, 1308642, 785186)
    assert linha(s[1]) == (9012301, 3604920, 5407381, 396541, 180246, 108148)


def test_reajuste_zero_nao_emite_e_valor_por_natureza():
    r = regra_simples()
    s = espelho.calcular(r, {"medicao": 100000, "reajuste": 0})
    assert [x["chave"] for x in s] == ["medicao"]
    assert espelho.valor_por_natureza(r, {"medicao": 100000, "reajuste": 0}) == {"execucao": 100000}


def test_mt388_10a_quatro_notas_iss_sobre_material_em_caceres():
    s = espelho.calcular(espelho.normalizar(MT388), {"medicao": brl("523.417,37"), "reajuste": brl("32.714,02")})
    assert [linha(x) for x in s] == [
        (32059314, 12823725, 19235589, 1410609, 961779, 384711),
        (20282423, 8112969, 12169454, 892426, 405648, 243389),
        (2003734, 801493, 1202241, 88164, 60112, 24044),
        (1267668, 507067, 760601, 55777, 25353, 15212)]
    assert s[0]["liquido"] == 32059314 - 1410609 - 384711          # ISS nao deduz


def test_atalaia_43a_rateio_em_dois_niveis_com_resto():
    r = espelho.normalizar({
        "contrato": "Parque Atalaia", "situacao": "prova",
        "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"}],
        "parcelas": [{"chave": "cba", "de": "medicao", "fator": "0,4125", "arredondamento": "trunc"},
                     {"chave": "vg", "de": "medicao", "resto_de": ["cba"]},
                     {"chave": "cba-lotufo", "de": "cba", "fator": "0,7", "arredondamento": "trunc"},
                     {"chave": "cba-rivoli", "de": "cba", "resto_de": ["cba-lotufo"]},
                     {"chave": "vg-lotufo", "de": "vg", "fator": "0,7", "arredondamento": "trunc"},
                     {"chave": "vg-rivoli", "de": "vg", "resto_de": ["vg-lotufo"]}],
        "retencoes": BASE,
        "saidas": [{"chave": k, "natureza": "medicao", "valor": k, "emissor": e, "municipio": m, "modelo": f"{k}.docx"}
                   for k, e, m in [("cba-lotufo", "lotufo", "Cuiabá"), ("cba-rivoli", "rivoli", "Cuiabá"),
                                   ("vg-lotufo", "lotufo", "Várzea Grande"), ("vg-rivoli", "rivoli", "Várzea Grande")]]})
    s = espelho.calcular(r, {"medicao": brl("456.789,01")})
    assert linha(s[0]) == (13189782, 5275912, 7913870, 580350, 263795, 158277)
    assert linha(s[1]) == (5652764, 2261105, 3391659, 248721, 113055, 67833)
    assert linha(s[2]) == (18785448, 7514179, 11271269, 826559, 375708, 225425)
    assert s[0]["valor"] + s[1]["valor"] + s[2]["valor"] + s[3]["valor"] == brl("456.789,01")


PROJETO = {"mao_de_obra": None, "material": None, "inss": None,
           "iss": {"percentual": "5", "base": "total", "arredondamento": "trunc"},
           "irrf": {"percentual": "4,8", "base": "total", "arredondamento": "trunc"}}


def test_brt_10a_fracao_exata_round_por_empresa_e_projeto_sem_split():
    r = espelho.normalizar({
        "contrato": "Integra BRT", "situacao": "prova",
        "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"},
                     {"chave": "projeto", "rotulo": "p", "natureza": "projeto"}],
        "parcelas": [{"chave": "cba", "de": "medicao", "fracao": [3710, 5290], "arredondamento": "trunc"},
                     {"chave": "vg", "de": "medicao", "resto_de": ["cba"]},
                     {"chave": "cba-lotufo", "de": "cba", "fator": "0,45", "arredondamento": "round"},
                     {"chave": "vg-lotufo", "de": "vg", "fator": "0,45", "arredondamento": "round"},
                     {"chave": "proj-lotufo", "de": "projeto", "fator": "0,45", "arredondamento": "round"}],
        "retencoes": BASE,
        "saidas": [{"chave": "exec-cba-lotufo", "natureza": "medicao", "valor": "cba-lotufo", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "a.docx"},
                   {"chave": "exec-vg-lotufo", "natureza": "medicao", "valor": "vg-lotufo", "emissor": "lotufo",
                    "municipio": "Várzea Grande", "modelo": "b.docx"},
                   {"chave": "proj-cba-lotufo", "natureza": "projeto", "valor": "proj-lotufo", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "c.docx", "retencoes": PROJETO}]})
    s = espelho.calcular(r, {"medicao": brl("5.312.468,07"), "projeto": 0})
    assert linha(s[0]) == (167659082, 67063632, 100595450, 7376999, 3353181, 2011908)
    assert linha(s[1]) == (71401982, 28560792, 42841190, 3141687, 1428039, 856823)
    assert len(s) == 2
    p = espelho.calcular(r, {"medicao": 0, "projeto": brl("23.456,10")})   # 0,45 -> 10.555,245: meio centavo, sobe
    assert (p[0]["valor"], p[0]["mo"], p[0]["inss"], p[0]["iss"], p[0]["irrf"]) == (1055525, None, None, 52776, 50665)


def test_estacoes_3a_fracao_47_63_truncada():
    r = espelho.normalizar({
        "contrato": "Estações BRT", "situacao": "prova",
        "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"},
                     {"chave": "reajuste", "rotulo": "r", "natureza": "reajuste"}],
        "parcelas": [{"chave": "med-cba", "de": "medicao", "fracao": [47, 63], "arredondamento": "trunc"},
                     {"chave": "med-vg", "de": "medicao", "resto_de": ["med-cba"]},
                     {"chave": "reaj-cba", "de": "reajuste", "fracao": [47, 63], "arredondamento": "trunc"},
                     {"chave": "reaj-vg", "de": "reajuste", "resto_de": ["reaj-cba"]}],
        "retencoes": BASE,
        "saidas": [{"chave": k, "natureza": n, "valor": k, "emissor": "lotufo", "municipio": m, "modelo": f"{k}.docx"}
                   for k, n, m in [("med-cba", "medicao", "Cuiabá"), ("med-vg", "medicao", "Várzea Grande"),
                                   ("reaj-cba", "reajuste", "Cuiabá"), ("reaj-vg", "reajuste", "Várzea Grande")]]})
    s = espelho.calcular(r, {"medicao": brl("2.841.562,01"), "reajuste": brl("171.600,01")})
    assert [linha(x) for x in s] == [
        (211989546, 84795818, 127193728, 9327539, 4239790, 2543874),
        (72166655, 28866662, 43299993, 3175332, 1443333, 865999),
        (12801905, 5120762, 7681143, 563283, 256038, 153622),
        (4358096, 1743238, 2614858, 191756, 87161, 52297)]


def test_leblon_resto_fica_um_centavo_menor_e_tributos_arredondados():
    r = espelho.normalizar({
        "contrato": "Leblon", "situacao": "prova",
        "entradas": [{"chave": "reajuste", "rotulo": "r", "natureza": "reajuste"}],
        "parcelas": [{"chave": "lotufo", "de": "reajuste", "fator": "0,5", "arredondamento": "round"},
                     {"chave": "rivoli", "de": "reajuste", "resto_de": ["lotufo"]}],
        "retencoes": {**BASE, "inss": {**BASE["inss"], "arredondamento": "round"},
                      "iss": {**BASE["iss"], "arredondamento": "round"},
                      "irrf": {**BASE["irrf"], "arredondamento": "round"}},
        "saidas": [{"chave": "lotufo", "natureza": "reajuste", "valor": "lotufo", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "a.docx"},
                   {"chave": "rivoli", "natureza": "reajuste", "valor": "rivoli", "emissor": "rivoli",
                    "municipio": "Cuiabá", "modelo": "b.docx"}]})
    s = espelho.calcular(r, {"reajuste": brl("23.456,59")})
    assert (s[0]["valor"], s[1]["valor"]) == (1172830, 1172829)
    assert (s[0]["inss"], s[0]["iss"], s[0]["irrf"]) == (51605, 23457, 14074)


def test_ibs_cbs_informativos_nao_deduzem_do_liquido():
    r = espelho.normalizar({**MT388, "retencoes": {
        **BASE, "ibs": {"percentual": "0,1", "base": "total", "arredondamento": "round", "vigente_desde": "2026-01-01"},
        "cbs": {"percentual": "0,9", "base": "total", "arredondamento": "round", "vigente_desde": "2026-01-01"}}})
    s = espelho.calcular(r, {"medicao": 100000, "reajuste": 0})
    assert (s[0]["ibs"], s[0]["cbs"]) == (round(s[0]["valor"] * 0.001), round(s[0]["valor"] * 0.009))
    assert s[0]["liquido"] == s[0]["valor"] - s[0]["inss"] - s[0]["iss"] - s[0]["irrf"]


def test_nome_do_arquivo_e_controles():
    r = espelho.normalizar(MT388)
    s = espelho.calcular(r, {"medicao": brl("523.417,37"), "reajuste": 0})
    assert espelho.nome_arquivo(r, r["saidas"][0], "MT-388", 10, "2026-05", "Lotufo") == \
        "ESPELHO - MT-388 - 10ª Medição (05.2026) - Cáceres.docx"     # 1 emissor: sem consorciada
    rs = regra_simples()
    assert espelho.nome_arquivo(rs, rs["saidas"][1], "MT-402", 3, "2026-05", "Lotufo") == \
        "ESPELHO - MT-402 - 03ª Reajuste (05.2026).docx"
    c = espelho.formatar_controles(s[0], 10, "2026-05")
    assert c["valor"] == "320.593,14" and c["medicao"] == "10ª" and c["periodo"] == "01/05/2026 A 31/05/2026"
    assert c["valor_extenso"].startswith("TREZENTOS E VINTE MIL, QUINHENTOS")
    assert espelho.campos_da_saida(r["saidas"][0]) == {"valor", "mo", "material", "inss", "iss", "irrf",
                                                       "valor_extenso", "medicao", "periodo"}


@pytest.mark.parametrize("quebra,trecho", [
    ({"saidas": [{"chave": "xx", "natureza": "medicao", "valor": "nao-existe", "emissor": "lotufo",
                  "municipio": "C", "modelo": "a.docx"}]}, "nao-existe"),
    ({"parcelas": [{"chave": "pp", "de": "medicao", "fator": "0,5", "arredondamento": "round", "resto_de": ["q"]}]},
     "exatamente um"),
    ({"saidas": [{"chave": "x", "natureza": "medicao", "valor": "medicao", "emissor": "lotufo",
                  "municipio": "C", "modelo": "a.docx"}]}, "chave"),          # chave de 1 caractere
    ({"retencoes": {**BASE, "iss": {**BASE["iss"], "base": "lucro"}}}, "base"),
    ({"situacao": "ligada"}, "situacao"),
])
def test_normalizar_acumula_erros(quebra, trecho):
    with pytest.raises(espelho.RegraInvalida) as e:
        espelho.normalizar({**MT388, **quebra})
    assert any(trecho in x for x in e.value.erros)


def test_saida_de_natureza_diferente_da_entrada_e_erro():
    with pytest.raises(espelho.RegraInvalida) as e:
        espelho.normalizar({**MT388, "saidas": [{"chave": "xx", "natureza": "reajuste", "valor": "med-caceres",
                                                   "emissor": "lotufo", "municipio": "C", "modelo": "a.docx"}]})
    assert any("natureza" in x for x in e.value.erros)


@pytest.mark.parametrize("quebra,trecho", [
    ({"retencoes": {**BASE, "irrf": {**BASE["irrf"], "percentual": "NaN"}}}, "domínio"),
    ({"retencoes": {**BASE, "irrf": {**BASE["irrf"], "percentual": "-1"}}}, "domínio"),
    ({"retencoes": {**BASE, "irrf": {**BASE["irrf"], "percentual": "101"}}}, "acima de 100"),
    ({"parcelas": [{"chave": "med-caceres", "de": "medicao", "fator": "Infinity", "arredondamento": "round"},
                   {"chave": "med-porto", "de": "medicao", "resto_de": ["med-caceres"]},
                   {"chave": "reaj-caceres", "de": "reajuste", "fator": "1,5", "arredondamento": "round"},
                   {"chave": "reaj-porto", "de": "reajuste", "resto_de": ["reaj-caceres"]}]}, "entre 0 e 1"),
])
def test_numeros_fora_do_dominio_sao_erro_na_validacao(quebra, trecho):
    with pytest.raises(espelho.RegraInvalida) as e:
        espelho.normalizar({**MT388, **quebra})
    assert any(trecho in x for x in e.value.erros)


def test_vigente_desde_desliga_o_tributo_antes_da_data():
    r = espelho.normalizar({**MT388, "retencoes": {**BASE, "ibs": {"percentual": "0,1", "base": "total",
                                                                    "arredondamento": "round", "vigente_desde": "2027-01-01"}}})
    antes = espelho.calcular(r, {"medicao": 100000, "reajuste": 0}, competencia="2026-12")
    depois = espelho.calcular(r, {"medicao": 100000, "reajuste": 0}, competencia="2027-01")
    assert antes[0]["ibs"] is None and depois[0]["ibs"] == round(depois[0]["valor"] * 0.001)
    assert espelho.calcular(r, {"medicao": 100000, "reajuste": 0})[0]["ibs"] is not None   # sem competencia: vale


def test_valor_acima_do_teto_e_recusado():
    # acima de 13 digitos o double deixa de imitar os 15 significativos do Excel
    with pytest.raises(ValueError, match="99.999.999.999,99"):
        espelho.calcular(regra_simples(), {"medicao": espelho.TETO_CENTAVOS + 1, "reajuste": 0})


def test_tributo_arredondado_na_celula_segue_o_round_do_excel():
    # MTPAR: C12 = ROUND(C5*1,5%;2). 11,00 x 0,015 = 0,16499999... no double: o ROUND do Excel (15 digitos)
    # da' 0,17; a leitura de celula crua (Math.round) daria 0,16
    base = {**BASE, "irrf": {"percentual": "1,5", "base": "total", "arredondamento": "round"}}
    r = espelho.normalizar({"contrato": "X", "situacao": "prova",
                            "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"}],
                            "retencoes": {**base, "irrf": {**base["irrf"], "na_celula": True}},
                            "saidas": [{"chave": "medicao", "natureza": "medicao", "valor": "medicao", "emissor": "lotufo",
                                        "municipio": "Cuiabá", "modelo": "a.docx"}]})
    assert espelho.calcular(r, {"medicao": 1100})[0]["irrf"] == 17
    r["saidas"][0]["retencoes"]["irrf"]["na_celula"] = False
    assert espelho.calcular(r, {"medicao": 1100})[0]["irrf"] == 16


def test_texto_da_obra_numero_com_zero_e_extenso_minusculo():
    r = espelho.normalizar({"contrato": "X", "situacao": "prova", "texto": {"numero_com_zero": True},
                            "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"}],
                            "retencoes": BASE,
                            "saidas": [{"chave": "medicao", "natureza": "medicao", "valor": "medicao",
                                        "emissor": "lotufo", "municipio": "Cuiabá", "modelo": "a.docx"}]})
    s = espelho.calcular(r, {"medicao": 100})[0]
    assert espelho.formatar_controles(s, 4, "2026-06", r["texto"])["medicao"] == "04ª"      # Cavalaria, Maternidade
    c = espelho.formatar_controles(s, 4, "2026-06", {"extenso_minusculo": True})             # Coxipó 2ª
    assert (c["medicao"], c["valor_extenso"]) == ("4ª", "um real")
    assert "texto" not in regra_simples()        # sem declarar, a regra (e o sha256 dela) nao muda
    with pytest.raises(espelho.RegraInvalida, match="texto"):
        espelho.normalizar({**MT388, "texto": {"caixa": True}})


# --- issue #284: o valor do espelho vem do aprovado do boletim, senao do pedido ---------------------------

def _regra_duas_fontes():
    """Como a obra com dois valores digitados de medicao (duas fontes de recurso) e um de reajuste."""
    return espelho.normalizar({
        "contrato": "X", "situacao": "ativa",
        "entradas": [{"chave": "fonte-a", "rotulo": "Medição fonte A", "natureza": "medicao"},
                     {"chave": "fonte-b", "rotulo": "Medição fonte B", "natureza": "medicao"},
                     {"chave": "reajuste", "rotulo": "Valor do reajuste", "natureza": "reajuste"}],
        "retencoes": BASE,
        "saidas": [{"chave": "saida-a", "natureza": "medicao", "valor": "fonte-a", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "a.docx"},
                   {"chave": "saida-b", "natureza": "medicao", "valor": "fonte-b", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "b.docx"},
                   {"chave": "saida-r", "natureza": "reajuste", "valor": "reajuste", "emissor": "lotufo",
                    "municipio": "Cuiabá", "modelo": "r.docx"}]})


def test_campo_unico_vem_preenchido_com_o_aprovado():
    # centavo impar: o valor do boletim entra inteiro, sem arredondar nada
    saida = espelho.entradas_pela_medicao(regra_simples(), {"reajuste": 50_00},
                                          {"execucao": (1_234_567, "boletim")})
    assert saida == {"medicao": 1_234_567, "reajuste": 50_00}
    assert espelho.valor_por_natureza(regra_simples(), saida) == {"execucao": 1_234_567, "reajuste": 50_00}


def test_campo_unico_digitado_diferente_nao_recusa_e_a_diferenca_aparece():
    # #955 (P16): o valor do orgao e' a autoridade; o digitado diferente grava e a diferenca so' aparece
    trav = {"execucao": (1_234_567, "boletim")}
    assert espelho.entradas_pela_medicao(regra_simples(), {"medicao": 1_234_567}, trav)["medicao"] == 1_234_567
    assert espelho.diferencas(regra_simples(), {"medicao": 1_234_567}, trav) == {}
    saida = espelho.entradas_pela_medicao(regra_simples(), {"medicao": 1_000_001}, trav)
    assert saida["medicao"] == 1_000_001
    assert espelho.diferencas(regra_simples(), saida, trav) == {"execucao": -234_566}   # centavo impar


def test_atestado_e_pedido_tambem_nao_recusam():
    for fonte in ("atestado", "pedido"):
        trav = {"execucao": (2, fonte)}
        assert espelho.entradas_pela_medicao(regra_simples(), {"medicao": 1}, trav) == {"medicao": 1}
        assert espelho.entradas_pela_medicao(regra_simples(), {}, trav) == {"medicao": 2}
        assert espelho.diferencas(regra_simples(), {"medicao": 3}, trav) == {"execucao": 1}


def test_mais_de_um_campo_a_divisao_e_digitada_e_a_soma_diferente_so_aparece():
    # rateio com residuo: 1.000,01 dividido em 500,00 + 500,01
    r = _regra_duas_fontes()
    trav = {"execucao": (1_000_01, "boletim")}
    ok = espelho.entradas_pela_medicao(r, {"fonte-a": 500_00, "fonte-b": 500_01}, trav)
    assert ok == {"fonte-a": 500_00, "fonte-b": 500_01} and espelho.diferencas(r, ok, trav) == {}
    menos = espelho.entradas_pela_medicao(r, {"fonte-a": 500_00, "fonte-b": 500_00}, trav)
    assert espelho.diferencas(r, menos, trav) == {"execucao": -1}
    with pytest.raises(ValueError, match="Divida.*R\\$ 1.000,01"):     # nada digitado: falta a divisao
        espelho.entradas_pela_medicao(r, {}, trav)


def test_tipo_opcional_sem_nada_digitado_fica_fora_e_digitado_diferente_so_aparece():
    # a medicao ainda sem boletim nao entra sozinha no espelho: so' quando a pessoa a poe
    r = _regra_duas_fontes()
    trav = {"execucao": (1_000_01, "pedido"), "reajuste": (300_01, "pedido")}
    saida = espelho.entradas_pela_medicao(r, {"fonte-a": 500_00, "fonte-b": 500_01}, trav, {"reajuste"})
    assert saida == {"fonte-a": 500_00, "fonte-b": 500_01}
    assert espelho.valor_por_natureza(r, saida) == {"execucao": 1_000_01}
    assert espelho.diferencas(r, saida, trav) == {}      # o reajuste ficou fora: nao ha' diferenca
    outro = espelho.entradas_pela_medicao(r, {"fonte-a": 1_000_01, "reajuste": 300_00}, trav, {"reajuste"})
    assert outro["reajuste"] == 300_00 and espelho.diferencas(r, outro, trav) == {"reajuste": -1}


def test_tipo_sem_valor_ou_que_a_regra_nao_gera_fica_como_esta():
    assert espelho.entradas_pela_medicao(regra_simples(), {"medicao": 7}, {}) == {"medicao": 7}
    assert espelho.entradas_pela_medicao(regra_simples(), {"medicao": 7}, {"projeto": (9, "boletim")}) == {"medicao": 7}


# --- issue #589: reajuste negativo abate na nota da medicao do mesmo emissor e municipio ---------------------------

def test_reajuste_negativo_abate_na_nota_da_medicao_com_o_sinal():
    """Decisao do dono de 08/11/2026: a nota nao sai negativa. O reajuste negativo (centavo impar) soma com o sinal na
    nota de medicao, que sai com o valor liquido e os tributos sobre ele; a saida de reajuste nao vira nota."""
    r = regra_simples()
    s = espelho.calcular(r, {"medicao": 1_000_01, "reajuste": -10_01})
    assert [x["chave"] for x in s] == ["medicao"]
    assert s[0]["valor"] == 990_00 and s[0]["reajuste_abatido"] == -10_01
    (so_liquido,) = espelho.calcular(r, {"medicao": 990_00})
    assert linha(s[0]) == linha(so_liquido) and s[0]["liquido"] == so_liquido["liquido"]
    assert "reajuste_abatido" not in so_liquido
    assert espelho.valor_por_natureza(r, {"medicao": 1_000_01, "reajuste": -10_01}) == {
        "execucao": 1_000_01, "reajuste": -10_01}


def test_espelho_so_de_reajuste_negativo_e_recusado():
    with pytest.raises(ValueError, match="A nota não sai com valor negativo; inclua a execução do mesmo número"):
        espelho.calcular(regra_simples(), {"reajuste": -10_01})


def test_reajuste_negativo_que_zera_ou_passa_da_medicao_e_recusado():
    for reajuste in (-1_000_01, -1_000_02):
        with pytest.raises(ValueError, match="zera a nota de medição"):
            espelho.calcular(regra_simples(), {"medicao": 1_000_01, "reajuste": reajuste})


def test_reajuste_negativo_rateado_abate_em_cada_municipio_e_fecha_no_centavo():
    """MT-388: o rateio do reajuste negativo (fator 0,6125 com resto) abate em Caceres e em Porto Esperidiao; a soma
    das notas e' a medicao mais o reajuste, ao centavo."""
    regra = espelho.normalizar(MT388)
    s = espelho.calcular(regra, {"medicao": brl("523.417,37"), "reajuste": -brl("32.714,02")})
    assert [x["chave"] for x in s] == ["caceres-medicao", "porto-medicao"]
    assert sum(x["valor"] for x in s) == brl("523.417,37") - brl("32.714,02")
    assert sum(x["reajuste_abatido"] for x in s) == -brl("32.714,02")


def test_reajuste_negativo_com_duas_notas_de_medicao_do_mesmo_emissor_e_recusado():
    with pytest.raises(ValueError, match="mais de uma nota de medição"):
        espelho.calcular(_regra_duas_fontes(), {"fonte-a": 1_000_00, "fonte-b": 1_000_00, "reajuste": -1_00})


def test_medicao_e_projeto_negativos_sao_recusados():
    with pytest.raises(ValueError, match="Valor da medição: valor negativo só no reajuste"):
        espelho.calcular(regra_simples(), {"medicao": -1, "reajuste": 0})


# --- Issue #958: a conta do emissor da NFS-e (valores inventados) -------------------------------------------------

def _regra_do_emissor(iss_base="mao_de_obra", modo="abnt", parcelas=None, saidas=("medicao",), inss=None):
    """A regra da obra e o `conta_emissor` que o cadastro poe (a regra da obra nao pode declara-lo)."""
    r = espelho.normalizar({
        "contrato": "Obra Própria", "situacao": "ativa",
        "entradas": [{"chave": "medicao", "rotulo": "Valor da medição", "natureza": "medicao"}],
        "parcelas": parcelas or [],
        "retencoes": {**BASE, "iss": {"percentual": "5", "base": iss_base, "arredondamento": "trunc"},
                      "inss": {**BASE["inss"], **(inss or {})}},
        "saidas": [{"chave": v, "natureza": "medicao", "valor": v, "emissor": "lotufo", "municipio": "Rondonópolis",
                    "modelo": f"{v}.docx"} for v in saidas]})
    for s in r["saidas"]:
        s["retencoes"]["iss"]["conta_emissor"] = modo
    return r


def _iss(valor, **kw):
    return espelho.calcular(_regra_do_emissor(**kw), {"medicao": valor})[0]["iss"]


def test_conta_do_emissor_deducao_base_e_iss_meio_centavo_ao_par():
    # 1.000,25: deducao 60% = 600,15; base 400,10; ISS 20,005 -> 20,00 (meio ao par; meio para cima daria 20,01)
    assert _iss(brl("1.000,25")) == 2000
    # 1.000,75: deducao 600,45; base 400,30; ISS 20,015 -> 20,02 (o par de cima)
    assert _iss(brl("1.000,75")) == 2002


def test_conta_do_emissor_arredonda_a_deducao_antes_da_base():
    # 1.000,26: deducao 600,156 -> 600,16; base 400,10; ISS 20,005 -> 20,00. A conta direta (1.000,26 x 2% = 20,0052)
    # daria 20,01: o DANFSe imprime a base arredondada e o ISS sai dela
    assert _iss(brl("1.000,26")) == 2000


def test_conta_do_emissor_sobre_o_material_e_sobre_o_total():
    # ISS sobre o material: a deducao e' a mao de obra (40%): 1.000,50 -> 400,20; base 600,30; ISS 30,015 -> 30,02
    assert _iss(brl("1.000,50"), iss_base="material") == 3002
    # total, sem deducao: 999,99 x 5% = 49,9995 -> 50,00
    assert _iss(brl("999,99"), iss_base="total") == 5000


def test_conta_do_emissor_parte_do_valor_mostrado_apos_o_rateio_com_residuo():
    # 2.000,51 dividido ao meio: 1.000,26 (ROUND) e o resto 1.000,25; o ISS sai do valor que cada nota mostra
    parcelas = [{"chave": "parte-a", "de": "medicao", "fator": "0,5", "arredondamento": "round"},
                {"chave": "parte-b", "de": "medicao", "resto_de": ["parte-a"]}]
    r = _regra_do_emissor("total", parcelas=parcelas, saidas=("parte-a", "parte-b"))
    s = {x["chave"]: x for x in espelho.calcular(r, {"medicao": brl("2.000,51")})}
    assert (s["parte-a"]["valor"], s["parte-b"]["valor"]) == (100026, 100025)
    assert (s["parte-a"]["iss"], s["parte-b"]["iss"]) == (5001, 5001)   # 50,013 -> 50,01; 50,0125 -> 50,01


def test_conta_do_emissor_so_no_iss_e_entra_no_liquido():
    s = espelho.calcular(_regra_do_emissor(), {"medicao": brl("1.000,25")})[0]
    # o IRRF segue a regra da obra (corte); o INSS, 11% da mao de obra mostrada (400,10), com o corte da obra
    assert (s["inss"], s["irrf"]) == (4401, 1200)
    assert s["liquido"] == s["valor"] - s["inss"] - s["iss"] - s["irrf"]


def test_conta_do_emissor_mostra_a_bc_e_a_deducao_do_danfse():
    # decisao do dono de 07/12/2026: 1.000,27 -> deducao 600,162 -> 600,16; BC 400,11; ISS 20,0055 -> 20,01. A
    # planilha mostraria mao de obra 400,10 (corte) e material 600,17, e 5% de 400,10 nao da' 20,01
    s = espelho.calcular(_regra_do_emissor(), {"medicao": brl("1.000,27")})[0]
    assert (s["mo"], s["material"], s["iss"]) == (40011, 60016, 2001)
    assert s["inss"] == 4401                                            # 11% da mao de obra mostrada: 44,0121
    # ISS sobre o material: a BC e' o material e a deducao, a mao de obra
    s = espelho.calcular(_regra_do_emissor("material"), {"medicao": brl("1.000,27")})[0]
    assert (s["mo"], s["material"], s["iss"]) == (40011, 60016, 3001)   # deducao 400,108 -> 400,11; 600,16 x 5%
    # ISS sobre o total: sem deducao, mao de obra e material seguem a planilha
    s = espelho.calcular(_regra_do_emissor("total"), {"medicao": brl("1.000,27")})[0]
    assert (s["mo"], s["material"]) == (40010, 60017)


# --- Issue #979: o INSS sai da mao de obra que o espelho mostra (valores inventados) --------------------------------

def test_inss_sai_da_mao_de_obra_mostrada_e_nao_da_cortada_da_planilha():
    # decisao do dono de 08/12/2026. 1.000,24: a planilha corta a mao de obra em 400,09 (40% = 400,096) e tirava dela
    # o INSS, 44,0099 -> 44,00. O espelho mostra a BC do DANFSe, 400,10 (deducao 600,144 -> 600,14), e quem conferia
    # fazia 400,10 x 11% = 44,011 -> 44,01. Agora o INSS e' o da linha mostrada
    s = espelho.calcular(_regra_do_emissor(), {"medicao": brl("1.000,24")})[0]
    assert (s["mo"], s["material"], s["inss"]) == (40010, 60014, 4401)
    assert s["liquido"] == s["valor"] - s["inss"] - s["iss"] - s["irrf"]
    # ISS sobre o material: a mao de obra mostrada e' a deducao do DANFSe (400,096 -> 400,10), e o INSS sai dela
    s = espelho.calcular(_regra_do_emissor("material"), {"medicao": brl("1.000,24")})[0]
    assert (s["mo"], s["material"], s["inss"]) == (40010, 60014, 4401)
    # ISS sobre o total: o espelho mostra a mao de obra da planilha (400,09) e o INSS segue saindo dela
    s = espelho.calcular(_regra_do_emissor("total"), {"medicao": brl("1.000,24")})[0]
    assert (s["mo"], s["inss"]) == (40009, 4400)
    # sem a conta do emissor nada muda: mao de obra cortada e o INSS dela
    s = espelho.calcular(_regra_do_emissor(modo=None), {"medicao": brl("1.000,24")})[0]
    assert (s["mo"], s["inss"]) == (40009, 4400)


@pytest.mark.parametrize("arredondamento, inss", [("trunc", 4400), ("round", 4401)])
def test_inss_da_mao_de_obra_mostrada_com_o_arredondamento_da_obra(arredondamento, inss):
    # 1.000,12: deducao 600,072 -> 600,07; mao de obra mostrada 400,05; 11% = 44,0055. A obra que corta mostra 44,00
    # e a que arredonda, 44,01 (pela planilha, 400,04 x 11% = 44,0044, as duas dariam 44,00). `na_celula` nao muda a
    # conta: e' um arredondamento so', sobre centavos
    for na_celula in (False, True):
        r = _regra_do_emissor(inss={"arredondamento": arredondamento, "na_celula": na_celula})
        s = espelho.calcular(r, {"medicao": brl("1.000,12")})[0]
        assert (s["mo"], s["inss"]) == (40005, inss)


def test_inss_da_mao_de_obra_mostrada_no_meio_centavo_exato():
    # 1.003,75: deducao 602,25 (exata); mao de obra mostrada 401,50; 11% = 44,165. O `round` da obra e' meio para cima
    # (44,17), nao o meio ao par do emissor (44,16); o corte da' 44,16
    for arredondamento, inss in (("round", 4417), ("trunc", 4416)):
        s = espelho.calcular(_regra_do_emissor(inss={"arredondamento": arredondamento}), {"medicao": brl("1.003,75")})[0]
        assert (s["mo"], s["inss"]) == (40150, inss)


def test_tributo_da_obra_sobre_o_material_sai_do_material_mostrado():
    # a regra vale para a linha que for a base. 1.001,82: deducao 601,092 -> 601,09, o material mostrado; 11% dele
    # = 66,1199 -> 66,11. Pela planilha o material seria 601,10 (1.001,82 - 400,72 cortada) e o tributo, 66,12
    s = espelho.calcular(_regra_do_emissor(inss={"base": "material"}), {"medicao": brl("1.001,82")})[0]
    assert (s["mo"], s["material"], s["inss"]) == (40073, 60109, 6611)


def test_inss_de_cada_nota_do_rateio_sai_da_mao_de_obra_que_ela_mostra():
    # rateio com residuo e centavo impar: 3.334,13 x 0,3 = 1.000,239 -> 1.000,24, e o resto 2.333,89. A primeira nota
    # mostra mao de obra 400,10 (INSS 44,01; pela planilha, 44,00); a segunda, 933,56 (deducao 1.400,334 -> 1.400,33)
    # e INSS 102,6916 -> 102,69
    parcelas = [{"chave": "parte-a", "de": "medicao", "fator": "0,3", "arredondamento": "round"},
                {"chave": "parte-b", "de": "medicao", "resto_de": ["parte-a"]}]
    r = _regra_do_emissor(parcelas=parcelas, saidas=("parte-a", "parte-b"))
    s = {x["chave"]: x for x in espelho.calcular(r, {"medicao": brl("3.334,13")})}
    assert (s["parte-a"]["valor"], s["parte-b"]["valor"]) == (100024, 233389)
    assert (s["parte-a"]["mo"], s["parte-a"]["inss"]) == (40010, 4401)
    assert (s["parte-b"]["mo"], s["parte-b"]["inss"]) == (93356, 10269)
    for x in s.values():
        assert x["liquido"] == x["valor"] - x["inss"] - x["iss"] - x["irrf"]


@pytest.mark.parametrize("iss_base", ["mao_de_obra", "material"])
@pytest.mark.parametrize("arredondamento", ["trunc", "round"])
def test_inss_fecha_com_a_calculadora_em_todo_valor(iss_base, arredondamento):
    # o que a decisao pede: em qualquer nota, 11% da mao de obra que o espelho mostra, cortado ou arredondado (meio
    # para cima) como a obra manda, e' o INSS do espelho
    r = _regra_do_emissor(iss_base, inss={"arredondamento": arredondamento})
    for valor in range(1_000_00, 1_003_00):
        s = espelho.calcular(r, {"medicao": valor})[0]
        assert s["inss"] == (s["mo"] * 11 + (50 if arredondamento == "round" else 0)) // 100, valor
        assert s["mo"] + s["material"] == s["valor"]


def test_conta_do_emissor_sobre_a_nota_com_reajuste_negativo_abatido():
    # issue #589: o reajuste negativo abate na nota de medicao; o ISS do emissor sai do valor ja' abatido
    # (1.100,25 - 100,00 = 1.000,25: base 400,10, ISS 20,00), nao da medicao cheia
    saidas = [{"chave": n, "natureza": n, "valor": n, "emissor": "lotufo", "municipio": "Rondonópolis",
               "modelo": f"{n}.docx"} for n in ("medicao", "reajuste")]
    r = espelho.normalizar({
        "contrato": "Obra Própria", "situacao": "ativa",
        "entradas": [{"chave": "medicao", "rotulo": "Valor da medição", "natureza": "medicao"},
                     {"chave": "reajuste", "rotulo": "Valor do reajuste", "natureza": "reajuste"}],
        "parcelas": [], "retencoes": BASE, "saidas": saidas})
    for s in r["saidas"]:
        s["retencoes"]["iss"]["conta_emissor"] = "abnt"
    s = espelho.calcular(r, {"medicao": brl("1.100,25"), "reajuste": -brl("100,00")})
    assert [x["chave"] for x in s] == ["medicao"]
    assert (s[0]["valor"], s[0]["iss"], s[0]["reajuste_abatido"]) == (100025, 2000, -10000)
    assert (s[0]["mo"], s[0]["inss"]) == (40010, 4401)                  # issue #979: 11% da mao de obra ja' abatida


def test_regra_da_obra_nao_declara_conta_do_emissor():
    with pytest.raises(espelho.RegraInvalida, match="conta_emissor"):
        espelho.normalizar({**MT388, "retencoes": {**MT388["retencoes"],
                                                   "iss": {**BASE["iss"], "conta_emissor": "abnt"}}})

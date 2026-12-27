import pathlib

import pytest

from app import leitura_certidao as lc

FIX = pathlib.Path(__file__).parent / "fixtures" / "certidoes"
CADASTRADOS = frozenset({"31200101000130", "31200606000102", "31200202000100", "31200707000175",
                         "31200303000181", "31200404000152", "31200505000123"})


def _ler(nome):
    return lc.ler((FIX / f"{nome}.txt").read_text(encoding="utf-8"), CADASTRADOS)


@pytest.mark.parametrize("nome, tipo, natureza, cnpj, emissao, validade, numero", [
    ("federal-alfa", "federal", "positiva_efeito_negativa", "31200101000130", "2026-06-24", "2026-12-21", "A1B2.C3D4.E5F6.0718"),
    ("federal-epsilon", "federal", "negativa", "31200505000123", "2026-08-03", "2027-01-30", "B2C3.D4E5.F607.1829"),
    ("fgts-alfa", "fgts", "negativa", "31200101000130", "2026-07-11", "2026-08-09", "2026071109560111223344"),
    ("fgts-gama", "fgts", "negativa", "31200303000181", "2026-07-28", "2026-08-26", "2026072807571122334455"),
    ("trabalhista-alfa", "trabalhista", "negativa", "31200101000130", "2026-06-24", "2026-12-21", "99100001/2026"),
    ("estadual-alfa", "estadual", "positiva_efeito_negativa", "31200101000130", "2026-06-24", "2026-08-22", "7ZZ1QK3M8T5N2R4B"),
    ("estadual-gama", "estadual", "negativa", "31200303000181", "2026-06-24", "2026-08-22", "9QPL4KX7TW3MB6ZC"),
    ("municipal-alfa", "municipal", "positiva_efeito_negativa", "31200101000130", "2026-06-24", "2026-07-24", "992222/2026"),
    ("municipal-delta", "municipal", "negativa", "31200404000152", "2026-07-07", "2026-10-05", "991111/2026"),
    ("municipal-vg-alfa", "municipal_vg", "positiva_efeito_negativa", "31200101000130", "2026-11-23", "2026-12-23",
     "990001/2026"),
    ("falencia-alfa", "falencia", "negativa", "31200101000130", "2026-07-13", "2026-08-21", "99200002"),
    ("falencia-delta", "falencia", "negativa", "31200404000152", "2026-08-03", "2026-09-14", "99200001"),
])
def test_certidoes_reais(nome, tipo, natureza, cnpj, emissao, validade, numero):
    r = _ler(nome)
    assert (r["tipo"], r["natureza"], r["cnpj"], r["emissao"], r["validade"], r["numero"]) == \
        (tipo, natureza, cnpj, emissao, validade, numero)
    assert r["validade_calculada"] is (tipo == "falencia")


def test_estadual_positiva_pura_e_recusada():
    with pytest.raises(lc.Recusa) as e:
        _ler("estadual-beta-cpd")
    assert e.value.motivo == "positiva" and "positiva" not in lc.DIGITAVEIS


def test_texto_curto_e_sem_texto():
    with pytest.raises(lc.Recusa) as e:
        lc.ler("   ")
    assert e.value.motivo == "sem-texto" and e.value.motivo in lc.DIGITAVEIS


def test_nome_de_glifo_da_fonte_type3_nao_conta_como_texto():
    # CRF do FGTS do site da Caixa: o pypdf devolve so' o nome de cada glifo. Tem de cair no OCR, nao em
    # `tipo-desconhecido` (o OCR nunca era tentado).
    lixo = "/0 /1 /2 /3 /4 /5 /4 /6 /7 /8 /9 \u25a1 /8 /1 \u25a1 /11\n/28 /29/30 /31 \u25a1/37 /52 /53 \ufffd /54\n" * 30
    assert lc.sem_texto(lixo)
    with pytest.raises(lc.Recusa) as e:
        lc.ler(lixo)
    assert e.value.motivo == "sem-texto"
    # barra de data, de CNPJ e de "e/ou" continua sendo texto
    assert not lc.sem_texto("Validade: 03/12/2026 a 01/01/2027 e/ou CNPJ 12.345.678/0001-90 " * 2)


def test_documento_que_nao_e_certidao():
    with pytest.raises(lc.Recusa) as e:
        lc.ler("NOTA FISCAL DE SERVICOS ELETRONICA " * 5)
    assert e.value.motivo == "tipo-desconhecido"


def test_municipal_de_varzea_grande_nao_vira_a_de_cuiaba():
    """Issue #1083: a de Varzea Grande cita "CIDADE: CUIABA" no endereco; e' tipo proprio, nao a municipal de Cuiaba."""
    texto = (FIX / "municipal-vg-alfa.txt").read_text(encoding="utf-8")
    assert lc.tipo_no_texto(texto) == "municipal_vg"
    assert lc.tipo_no_texto((FIX / "municipal-delta.txt").read_text(encoding="utf-8")) == "municipal"
    negativa = texto.replace("POSITIVA COM EFEITO NEGATIVA", "NEGATIVA")
    assert lc.ler(negativa, CADASTRADOS)["natureza"] == "negativa"


def test_cnpj_do_cadastro_vence_o_primeiro_do_texto():
    texto = (FIX / "municipal-alfa.txt").read_text(encoding="utf-8")
    assert "10200300431.200.101/0001-30" in texto        # inscricao estadual colada no CNPJ
    assert lc.ler("CNPJ 11.444.777/0001-61 " + texto, CADASTRADOS)["cnpj"] == "31200101000130"


def test_normalizacao_desfaz_ligadura_e_espaco_nao_quebravel():
    assert lc.plano("Certiﬁcado de  Regularidade") == "CERTIFICADO DE REGULARIDADE"
    assert lc.plano("Certi fi cado") == "CERTIFICADO"


def test_tipo_no_texto_pela_assinatura():
    def texto(nome):
        return (FIX / f"{nome}.txt").read_text(encoding="utf-8")
    assert lc.tipo_no_texto(texto("trabalhista-alfa")) == "trabalhista"
    assert lc.tipo_no_texto(texto("federal-alfa")) == "federal"
    assert lc.tipo_no_texto("Folha analitica do DP 4.001.00108/2026 Per:0") is None


def test_data_no_texto_em_barras_e_por_extenso():
    """A data digitada contra o PDF de texto legivel (ADR 0002, 04/12/2026)."""
    municipal = (FIX / "municipal-alfa.txt").read_text(encoding="utf-8")
    assert lc.data_no_texto(municipal, "2026-07-24")            # "valida até 24 de Julho de 2026"
    assert lc.data_no_texto(municipal, "2026-06-24")            # "quarta-feira, 24 de junho de 2026"
    assert not lc.data_no_texto(municipal, "2026-07-25")
    assert lc.data_no_texto("Validade: 21/12/2026", "2026-12-21")
    assert not lc.data_no_texto("Validade: 21/12/2026", "2026-12-20")
    assert lc.data_no_texto("emitida em 3 de março de 2026", "2026-03-03")
    assert lc.data_no_texto("emitida em 03 de março de 2026", "2026-03-03")
    assert not lc.data_no_texto("emitida em 13 de março de 2026", "2026-03-03")


@pytest.mark.parametrize("trecho, iso", [
    ("Validade: 21/12/ 2026", "2026-12-21"),           # o extrator quebra a data
    ("emitida em 1º de dezembro de 2026", "2026-12-01"),
    ("emitida em 1o de dezembro de 2026", "2026-12-01"),
    ("válida até 20.12.2026", "2026-12-20"),
    ("válida até 20-12-2026", "2026-12-20"),
    ("válida até 20/12/26", "2026-12-20"),
    ("válida até 20 / 12 / 2026", "2026-12-20"),
    ("válida até 5/1/2027", "2027-01-05"),
])
def test_data_no_texto_nos_formatos_que_os_emissores_e_o_extrator_produzem(trecho, iso):
    """Reconferencia do servidor (04/12/2026): a data que a pessoa troca e' procurada no texto normalizado."""
    assert lc.data_no_texto(trecho, iso)


@pytest.mark.parametrize("trecho, iso", [
    ("válida até 20/12/2027", "2026-12-20"),
    ("válida até 120/12/2026", "2026-12-20"),          # outro numero colado na frente
    ("válida até 20/12/261", "2026-12-20"),
    ("válida até 20/12/2026", "2026-12-02"),
])
def test_data_no_texto_nao_casa_data_vizinha(trecho, iso):
    assert not lc.data_no_texto(trecho, iso)


def test_pdf_que_junta_certidoes_diz_quais_ficaram_de_fora_e_a_sozinha_nao_acusa_outra():
    textos = {p.stem: p.read_text(encoding="utf-8") for p in FIX.glob("*.txt")}
    assert len(textos) > 5
    for nome, texto in textos.items():
        if tipo := lc.tipo_no_texto(texto):
            assert lc.outras_no_texto(texto, tipo) == [], nome
    federal, estadual = (next(t for t in textos.values() if lc.tipo_no_texto(t) == x) for x in ("federal", "estadual"))
    assert lc.outras_no_texto(estadual + "\n" + federal, "federal") == ["estadual"]

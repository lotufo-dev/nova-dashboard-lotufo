"""Leitor da planilha de medicao (issue #952): os 42 casos-limite da definicao de 05/12/2026.

Planilhas sinteticas montadas no teste, escrevendo o XML direto (o openpyxl nao grava o valor em cache da formula, e
o leitor le justamente o cache): formula com cache, celula de erro, formato de percentual, aba oculta, mesclada,
calculo manual. Valores e nomes inventados."""
import io
import zipfile
from xml.sax.saxutils import escape

import pytest

from app import dinheiro
from app import leitor_planilha as lp


# ---------------------------------------------------------------- fabrica de .xlsx
class F:            # formula com valor em cache
    def __init__(self, formula, cache):
        self.f, self.v = formula, cache


class E:            # celula com erro em cache
    def __init__(self, erro, formula="A1"):
        self.e, self.f = erro, formula


class P:            # numero com formato de percentual
    def __init__(self, v, formula=None):
        self.v, self.f = v, formula


def _cel(ref, v):
    if isinstance(v, F):
        if isinstance(v.v, str):
            return f'<c r="{ref}" t="str"><f>{escape(v.f)}</f><v>{escape(v.v)}</v></c>'
        return f'<c r="{ref}"><f>{escape(v.f)}</f><v>{v.v!r}</v></c>'
    if isinstance(v, E):
        return f'<c r="{ref}" t="e"><f>{escape(v.f)}</f><v>{escape(v.e)}</v></c>'
    if isinstance(v, P):
        f = f"<f>{escape(v.f)}</f>" if v.f else ""
        return f'<c r="{ref}" s="1">{f}<v>{v.v!r}</v></c>'
    if isinstance(v, str):
        return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{escape(v)}</t></is></c>'
    return f'<c r="{ref}"><v>{float(v)!r}</v></c>'


def _rc(ref):
    i = 0
    while ref[i].isalpha():
        i += 1
    col = 0
    for ch in ref[:i]:
        col = col * 26 + ord(ch) - 64
    return int(ref[i:]), col


NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NSR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def xlsx(abas, manual=False) -> bytes:
    """abas: lista de [nome, celulas{ref: valor}, opcoes{estado: 'hidden', mescladas: ['D5:E5']}]."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/'
                   'package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
        folhas, rels = "", ""
        for i, (nome, cels, *resto) in enumerate(abas, 1):
            op = resto[0] if resto else {}
            est = f' state="{op["estado"]}"' if op.get("estado") else ""
            folhas += f'<sheet name="{escape(nome)}" sheetId="{i}"{est} r:id="rId{i}"/>'
            rels += f'<Relationship Id="rId{i}" Type="{NSR}/worksheet" Target="worksheets/sheet{i}.xml"/>'
            linhas: dict = {}
            for ref, v in cels.items():
                r, c = _rc(ref)
                linhas.setdefault(r, []).append((c, ref, v))
            corpo = "".join(f'<row r="{r}">' + "".join(_cel(ref, v) for _c, ref, v in sorted(cs, key=lambda t: t[0]))
                            + "</row>" for r, cs in sorted(linhas.items()))
            mes = op.get("mescladas") or []
            mx = (f'<mergeCells count="{len(mes)}">' + "".join(f'<mergeCell ref="{m}"/>' for m in mes)
                  + "</mergeCells>") if mes else ""
            z.writestr(f"xl/worksheets/sheet{i}.xml",
                       f'<?xml version="1.0"?><worksheet xmlns="{NS}"><sheetData>{corpo}</sheetData>{mx}</worksheet>')
        calc = '<calcPr calcMode="manual"/>' if manual else ""
        z.writestr("xl/workbook.xml", f'<?xml version="1.0"?><workbook xmlns="{NS}" xmlns:r="{NSR}">'
                   f'<sheets>{folhas}</sheets><definedNames><definedName name="x">A!$A$1</definedName>'
                   f'</definedNames>{calc}</workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.'
                   f'openxmlformats.org/package/2006/relationships">{rels}</Relationships>')
        z.writestr("xl/styles.xml", f'<?xml version="1.0"?><styleSheet xmlns="{NS}"><cellXfs count="2">'
                   '<xf numFmtId="0"/><xf numFmtId="10"/></cellXfs></styleSheet>')
    return buf.getvalue()


# ---------------------------------------------------------------- pecas das planilhas
V, RJ = 100000.00, 5000.00


def resumo(N=12, v=V, titulo=True):
    c = {"A5": "ITEM", "B5": "DESCRIÇÃO", "C5": "VALOR CONTRATO (R$)", "D5": "NESTA MEDIÇÃO", "F5": "ACUMULADO",
         "D6": "%", "E6": "R$", "F6": "%", "G6": "R$",
         "A7": "1", "B7": "Terraplenagem", "C7": 600000.0, "D7": P(0.10), "E7": v * 0.6, "F7": P(0.5), "G7": 300000.0,
         "A8": "2", "B8": "Drenagem", "C8": 400000.0, "D8": P(0.10), "E8": v * 0.4, "F8": P(0.5), "G8": 200000.0,
         "B10": "TOTAL GERAL", "C10": F("SUM(C7:C9)", 1000000.0), "D10": P(0.10), "E10": F("SUM(E7:E9)", v),
         "F10": P(0.5), "G10": F("SUM(G7:G9)", 500000.0),
         "B11": "A DEDUZIR DAS MEDIÇÕES ANTERIORES", "G11": 500000.0 - v,
         "B12": "TOTAL DESTA MEDIÇÃO", "E12": F("G10-G11", v)}
    if titulo:
        c["A1"] = f"RESUMO DA {N}ª MEDIÇÃO"
    return ["Resumo", c, {"mescladas": ["D5:E5", "F5:G5"]}]


def controle(N=12, v=V, rj=RJ, digitado=False, com_reajuste=True):
    c = {"A3": "Nº DO", "B3": "DOC.", "H3": "MEDIÇÕES P.I", "A4": "PROCESSO", "B4": "REFERENCIA", "H4": "PERIODO",
         "I4": "ACUMULADO", "B5": f"{N - 1}ª medição", "H5": 80000.0, "I5": 80000.0,
         "B6": f"{N}ª medição", "H6": v if digitado else F("Resumo!$E$12", v), "I6": F("I5+H6", 80000.0 + v)}
    if com_reajuste:
        c.update({"J3": "MEDIÇÕES REAJUST.", "J4": "PERIODO", "K4": "ACUMULADO", "J5": 4000.0,
                  "J6": rj if digitado else F("Reajuste!$J$20", rj)})
    return ["Contr.Financ.", c, {"mescladas": ["H3:I3", "J3:K3"]}]


def reajuste(N=12, base=V, rj=RJ):
    c = {"A1": f"REAJUSTAMENTO DA {N}ª MEDIÇÃO", "A5": "ITEM", "B5": "DESCRIÇÃO", "H5": "VALOR REVISIVEL (R$)",
         "I5": "ÍNDICE", "J5": "VALOR DO REAJUSTE (R$)",
         "A7": "1", "B7": "Terraplenagem", "H7": base * 0.6, "I7": 0.05, "J7": rj * 0.6,
         "A8": "2", "B8": "Drenagem", "H8": base * 0.4, "I8": 0.05, "J8": rj * 0.4,
         "B20": "TOTAL GERAL", "H20": F("SUM(H7:H19)", base), "J20": F("SUM(J7:J19)", rj)}
    return ["Reajuste", c]


def eap(colunas=((11, 80000.0), (12, V), (13, 0.0)), a_pagar=None):
    """Ficha EAP: uma coluna por medicao; acima da coluna, "Valor Medido" e "Valor a pagar"."""
    c = {"A1": "RESUMO DE MEDIÇÃO (EAP)", "A12": "ITEM", "B12": "ETAPA", "B14": "Projeto", "B15": "Obra",
         "B16": "VALORES TOTAIS"}
    for i, (n, v) in enumerate(colunas):
        L = "DEFGHIJ"[i]
        c.update({f"{L}4": "Valor Medido:", f"{L}5": F(f"{L}16", v), f"{L}8": "Valor a pagar:",
                  f"{L}9": F(f"{L}5-{L}7", v if a_pagar is None else a_pagar.get(n, v)),
                  f"{L}12": f"MEDIÇÃO {n}", f"{L}13": "R$", f"{L}14": v * 0.25, f"{L}15": v * 0.75,
                  f"{L}16": F(f"SUM({L}14:{L}15)", v)})
    return ["3 - Res. Medição (EAP)", c]


def boletim(v=V, formula=None, nome="Boletim", titulo=None):
    c = {"A5": "ITEM", "B5": "SERVIÇO", "E5": "VALOR DESTA MEDIÇÃO (R$)", "B7": "Serviços", "E7": v,
         "B10": "TOTAL GERAL", "E10": F(formula or "SUM(E7:E9)", v)}
    if titulo:
        c["A1"] = titulo
    return [nome, c]


def mc(rotulo_valor, com_cabecalho=False, pct=None):
    """Memoria de calculo: uma parcela da medicao com o rotulo "TOTAL DESTA MEDIÇÃO" no fim."""
    c = {"A1": "MEMÓRIA DE CÁLCULO - ADMINISTRAÇÃO LOCAL", "B5": "DESCRIÇÃO", "B7": "Engenheiro", "E7": rotulo_valor,
         "B20": "TOTAL DESTA MEDIÇÃO", "E20": rotulo_valor}
    if pct is not None:
        c["D20"] = pct
    if com_cabecalho:
        c["E5"] = "VALOR DESTA MEDIÇÃO (R$)"
    return ["MC_ADM", c]


def c(x):
    return int(round(x * 100))


# ---------------------------------------------------------------- os casos
CASOS = []


def caso(nome, abas, N=12, med=None, rj=None, nome_arquivo=None, manual=False, externo=None, par=None):
    CASOS.append(pytest.param(dict(abas=abas, N=N, med=med, rj=rj, nome_arquivo=nome_arquivo, manual=manual,
                                   externo=externo, par=par), id=nome))


caso("01 base", [resumo(), controle(), reajuste()], med=c(V), rj=c(RJ))
r = resumo()
r[1].update({"B14": "TOTAL DESTA MEDIÇÃO", "E14": 70000.0})
caso("02 rotulo ambiguo na mesma aba", [r, controle(), reajuste()], med=None, rj=c(RJ))
o = resumo(v=99999.0)
o[0] = "Resumo (antigo)"
o[2] = dict(o[2], estado="hidden")
caso("03a aba oculta com outro valor", [resumo(), o, controle(), reajuste()], med=c(V), rj=c(RJ))
k = controle(com_reajuste=False)
k[2] = dict(k[2], estado="hidden")
caso("03b confirmacao so em aba oculta", [resumo(), k], med=None, rj=None)
r = resumo()
r[1]["D12"] = P(0.1164)
caso("04a percentual formatado antes do total", [r, controle(), reajuste()], med=c(V), rj=c(RJ))
r = resumo()
r[1]["D12"] = 0.1164
caso("04b percentual sem formato", [r, controle(), reajuste()], med=None, rj=c(RJ))
caso("05a coluna futura zerada, medicao certa", [eap(), controle(), reajuste()], med=c(V), rj=c(RJ))
caso("05b coluna futura zerada, lancada a 13a, nome diz 12a", [eap(), controle(), reajuste()], N=13,
     nome_arquivo="12ª Medição (11_2026) - Obra.xlsx", med=None, rj=None)
k = controle()
k[1].update({"B7": "13ª medição", "H7": F("'3 - Res. Medição (EAP)'!F16", 0.0), "J7": 0.0})
caso("05c coluna futura zerada, lancada a 13a, nome sem numero", [eap(), k], N=13,
     nome_arquivo="Planilha de Medição.xlsx", med=None, rj=None)
r = resumo()
r[1]["E10"] = E("#REF!", "SUM(#REF!)")
caso("06a REF no total", [r, controle(), reajuste()], med=None, rj=c(RJ))
r = resumo()
r[1].update({"B13": "Importa o líquido a pagar em:", "F13": E("#NAME?", "Extenso(E12)")})
caso("06b erro fora do total", [r, controle(), reajuste()], med=c(V), rj=c(RJ))
x = reajuste()
x[1]["J20"] = E("#REF!", "SUM(#REF!)")
caso("06c REF no total do reajuste", [resumo(), controle(com_reajuste=False), x], med=c(V), rj=None)
caso("07a memoria de calculo com parcela", [resumo(), controle(), reajuste(), mc(28621.18, pct=P(0.2862))],
     med=c(V), rj=c(RJ))
caso("07b rotulo de total maior que o aceito", [resumo(), controle(), reajuste(), mc(250000.0)], med=None, rj=c(RJ))
caso("07c memoria de calculo com tabela em R$", [resumo(), controle(), reajuste(), mc(28621.18, com_cabecalho=True)],
     med=None, rj=c(RJ))
k1 = controle(digitado=True, com_reajuste=False)
k2 = controle(digitado=True, com_reajuste=False)
k2[0] = "Contr.Financ. (2)"
caso("08 aba copiada", [k1, k2], med=None, rj=None)
caso("09 mesma formula copiada em duas abas",
     [boletim(formula="Dados!$B$10", titulo="BOLETIM DA 12ª MEDIÇÃO"),
      boletim(formula="Dados!$B$10", nome="Ofício", titulo="12ª MEDIÇÃO"), ["Dados", {"B10": V}]], med=None, rj=None)
caso("09b duas abas com formulas proprias", [boletim(titulo="BOLETIM DA 12ª MEDIÇÃO"), resumo()], med=c(V), rj=None)
caso("10a reajuste so no quadro", [resumo(), controle(digitado=True)], med=c(V), rj=None)
caso("10b quadro discorda da aba de reajuste", [resumo(), controle(rj=4321.0, digitado=True), reajuste()],
     med=c(V), rj=None)
caso("11a titulo velho, outras duas abas confirmam", [resumo(N=11), controle(), reajuste()], med=c(V), rj=c(RJ))
caso("11b titulo velho e so mais uma aba", [resumo(N=11), controle(com_reajuste=False)], med=None, rj=None)
caso("12 nome do arquivo de outra medicao", [resumo(), controle(), reajuste()], N=13,
     nome_arquivo="12a Med. Contrato 001_2025 (11_2026).xlsx", med=None, rj=None)
caso("18 planilha sem o numero da medicao", [resumo(titulo=False), boletim(formula="E7+E8")], med=None, rj=None)
caso("13 glosa", [eap(a_pagar={12: 90000.0}), controle(com_reajuste=False)], med=None, rj=None)
caso("14 calculo manual", [resumo(), controle(), reajuste()], manual=True, med=None, rj=None)
caso("15 total negativo", [resumo(v=-5000.0), controle(v=-5000.0, com_reajuste=False)], med=None, rj=None)
caso("16a medicao zerada, nome sem numero", [resumo(v=0.0), controle(v=0.0, rj=0.0), reajuste(base=0.0, rj=0.0)],
     nome_arquivo="Planilha de Medição.xlsx", med=None, rj=None)
caso("16b medicao zerada, nome diz a medicao", [resumo(v=0.0), controle(v=0.0, rj=0.0), reajuste(base=0.0, rj=0.0)],
     nome_arquivo="12a Med. (11_2026) - Obra.xlsx", med=0, rj=0)
caso("19 uma aba so", [eap()], med=None, rj=None)
caso("20a meio centavo de diferenca", [resumo(v=100000.005), controle(v=100000.0049, com_reajuste=False),
                                       boletim(v=100000.005, titulo="12ª MEDIÇÃO")], med=None, rj=None)
caso("20b ruido de ponto flutuante", [resumo(v=3804109.52283), controle(v=3804109.522830004, com_reajuste=False)],
     med=380410952, rj=None)
r = resumo()
r[1]["E10"] = "100.000,00"
r[1]["E12"] = "100.000,00"
caso("21 total guardado como texto", [r, controle(com_reajuste=False)], med=None, rj=None)
q = ["Resumo", {"A1": "RESUMO DA 12ª MEDIÇÃO", "D4": "QUANTIDADES", "D5": "NESTA MEDIÇÃO", "E5": "ACUMULADO",
                "B7": "Escavação", "D7": 1234.5, "B10": "TOTAL GERAL", "D10": F("SUM(D7:D9)", 1234.5)},
     {"mescladas": ["D4:E4"]}]
caso("22 tabela de quantidades", [q, controle(com_reajuste=False)], med=None, rj=None)
caso("23 aba de reajuste de outra medicao", [resumo(), controle(com_reajuste=False), reajuste(N=11)], med=c(V),
     rj=None)
caso("24 base do reajuste diferente da medicao",
     [resumo(), controle(com_reajuste=False), reajuste(base=95000.0, rj=4750.0)], med=c(V), rj=None)
caso("25 reajuste conferido pela base", [resumo(), controle(com_reajuste=False), reajuste()], med=c(V), rj=c(RJ))
caso("26 arquivo so de reajuste, sozinho", [reajuste()], med=None, rj=None)
caso("27 arquivo so de reajuste, medicao lancada igual", [reajuste()], externo=c(V), med=None, rj=c(RJ))
caso("28 arquivo so de reajuste, medicao lancada diferente", [reajuste()], externo=9800000, med=None, rj=None)
caso("17 dois arquivos da mesma medicao com valores diferentes", [resumo(), controle(), reajuste()],
     par=[resumo(v=98000.0), controle(v=98000.0, rj=4900.0), reajuste(base=98000.0, rj=4900.0)], med=None, rj=None)
caso("29 medicao num arquivo, reajuste no outro", [resumo(), controle(com_reajuste=False)], par=[reajuste()],
     med=c(V), rj=c(RJ))


def _ler(k):
    p = lp.abrir(xlsx(k["abas"], manual=k["manual"]))
    if k["par"] is not None:
        return lp.ler_conjunto([p, lp.abrir(xlsx(k["par"]))], k["N"], k["externo"], [k["nome_arquivo"]] * 2)
    lm = lp.ler_medicao(p, k["N"], k["nome_arquivo"])
    lr = lp.ler_reajuste(p, k["N"], k["externo"], leitura_medicao=lm, nome_arquivo=k["nome_arquivo"])
    return lm, lr


def test_sao_42_casos():
    assert len(CASOS) == 42


@pytest.mark.parametrize("k", CASOS)
def test_caso_limite(k):
    lm, lr = _ler(k)
    assert (lm.valor, lr.valor) == (k["med"], k["rj"]), (lm.motivo, lr.motivo)
    # preenchido tem origem e confirmacao; vazio tem motivo
    for L in (lm, lr):
        if L.valor is None:
            assert L.motivo
        else:
            assert L.origem is not None and L.confirmou is not None and not L.motivo


# ---------------------------------------------------------------- o que a tela recebe
def test_base_diz_de_onde_leu():
    lm, lr = _ler(dict(abas=[resumo(), controle(), reajuste()], N=12, manual=False, par=None, externo=None,
                       nome_arquivo=None))
    assert lm.origem.onde == "Resumo!E10"
    assert lm.confirmou.aba == "Contr.Financ."
    assert lr.origem.onde == "Reajuste!J20"
    assert lr.confirmou.onde == "Contr.Financ.!J6"


def test_titulo_velho_vira_aviso():
    lm, _ = _ler(dict(abas=[resumo(N=11), controle(), reajuste()], N=12, manual=False, par=None, externo=None,
                      nome_arquivo=None))
    assert lm.valor == c(V)
    assert lm.avisos == ["a aba Resumo diz 11ª medição"]


def test_uma_aba_so_nomeia_a_celula_no_motivo():
    lm, _ = _ler(dict(abas=[eap()], N=12, manual=False, par=None, externo=None, nome_arquivo=None))
    assert lm.valor is None
    assert "3 - Res. Medição (EAP)!" in lm.motivo and "falta outra aba" in lm.motivo
    assert "R$ 100.000,00" in lm.motivo


def test_ler_arquivos_monta_a_resposta():
    dados = xlsx([resumo(), controle(), reajuste()])
    r = lp.ler_arquivos([("12a Medição - Obra.xlsx", dados), ("carta.pdf", b"%PDF")], 12)
    assert r["medicao"] == {"valor_centavos": c(V), "arquivo": "12a Medição - Obra.xlsx", "origem": "Resumo!E10",
                            "confirmou": "Contr.Financ.!H6", "motivo": None, "avisos": []}
    assert r["reajuste"]["valor_centavos"] == c(RJ)
    assert r["reajuste"]["origem"] == "Reajuste!J20"


def test_ler_arquivos_sem_planilha_xlsx():
    r = lp.ler_arquivos([("planilha.pdf", b"%PDF")], 12)
    assert r["medicao"]["valor_centavos"] is None
    assert r["medicao"]["motivo"] == "nenhuma planilha .xlsx anexada"


def test_arquivo_que_nao_abre_vira_motivo():
    r = lp.ler_arquivos([("medicao.xlsx", b"nao e zip")], 12)
    assert r["medicao"]["valor_centavos"] is None
    assert r["medicao"]["motivo"] == "medicao.xlsx: o arquivo não abre como planilha .xlsx"
    assert r["reajuste"]["valor_centavos"] is None


def test_arquivo_que_nao_abre_ao_lado_de_um_lido_so_avisa():
    dados = xlsx([resumo(), controle(), reajuste()])
    r = lp.ler_arquivos([("a.xlsx", dados), ("b.xlsx", b"quebrado")], 12)
    assert r["medicao"]["valor_centavos"] == c(V)
    assert r["medicao"]["avisos"] == ["não lida: b.xlsx: o arquivo não abre como planilha .xlsx"]


def test_reajuste_conferido_pela_medicao_ja_lancada():
    dados = xlsx([reajuste()])
    assert lp.ler_arquivos([("reaj.xlsx", dados)], 12, medicao_centavos=c(V))["reajuste"]["valor_centavos"] == c(RJ)
    assert lp.ler_arquivos([("reaj.xlsx", dados)], 12)["reajuste"]["valor_centavos"] is None


def test_grande_demais(monkeypatch):
    monkeypatch.setattr(lp, "MAX_CELULAS", 10)
    r = lp.ler_arquivos([("m.xlsx", xlsx([resumo(), controle()]))], 12)
    assert r["medicao"]["motivo"] == "m.xlsx: a planilha é grande demais para o modelo"


def test_aba_muito_oculta_nao_conta():
    k = controle(com_reajuste=False)
    k[2] = dict(k[2], estado="veryHidden")
    lm, _ = _ler(dict(abas=[resumo(), k], N=12, manual=False, par=None, externo=None, nome_arquivo=None))
    assert lm.valor is None


# ---------------------------------------------------------------- nome do arquivo e centavos
@pytest.mark.parametrize("nome,esperado", [
    ("54a MEDIÇÃO (09_2026) - Obra.xlsx", {54}),
    ("Reaj. 35a Medição.xlsx", {35}),
    ("12ª Medição (11_2026) - Obra.xlsx", {12}),
    ("Planilha de Medição.xlsx", set()),
    ("Contrato 001_2025.xlsx", set()),
    (None, set()),
])
def test_numeros_no_nome(nome, esperado):
    assert lp.numeros_no_nome(nome) == esperado


@pytest.mark.parametrize("v,esperado", [
    (100000.005, 10000001),       # meio centavo: para cima
    (100000.0049, 10000000),
    (3804109.522830004, 380410952),
    (0.015, 2),                   # centavo impar
    (-0.015, -2),
])
def test_centavos_da_planilha(v, esperado):
    assert dinheiro.centavos_da_planilha(v) == esperado


def test_numero_fora_do_teto_nao_e_valor():
    r = resumo(v=1e15)
    lm, _ = _ler(dict(abas=[r, controle(v=1e15, com_reajuste=False)], N=12, manual=False, par=None, externo=None,
                      nome_arquivo=None))
    assert lm.valor is None


# ---------------------------------------------------------------- achados da segunda revisao
def test_numero_gigante_nao_quebra():
    r = resumo()
    r[1]["E10"] = F("SUM(E7:E9)", 1e30)
    out = lp.ler_arquivos([("12a medicao.xlsx", xlsx([r, controle(), reajuste()]))], 12)
    assert out["medicao"]["valor_centavos"] is None


def test_coluna_vizinha_com_cabecalho_proprio_nao_e_o_periodo():
    """"NESTA MEDIÇÃO" sem mescla sobre a quantidade; a vizinha, "ACUMULADO", tem o R$ embaixo: nao e' o periodo."""
    def aba(nome, form):
        return [nome, {"A1": "RESUMO DA 12ª MEDIÇÃO", "B5": "DESCRIÇÃO", "C5": "NESTA MEDIÇÃO", "D5": "ACUMULADO",
                       "C6": "QUANT.", "D6": "R$", "B7": "x", "C7": 3.0, "D7": 500000.0,
                       "B10": "TOTAL GERAL", "C10": F("SUM(C7:C9)", 3.0), "D10": F(form, 500000.0)}]
    out = lp.ler_arquivos([("x.xlsx", xlsx([aba("Resumo", "SUM(D7:D9)"), aba("Planilha", "SUM(D7:D8)")]))], 12)
    assert out["medicao"]["valor_centavos"] is None


def test_reajuste_nao_se_confirma_pelo_quadro_na_propria_aba():
    """Confirmacao (b) e' a BASE da aba de reajuste; o quadro P.I na mesma aba nao confirma (base de 77.777,00)."""
    cc = {"A1": "REAJUSTAMENTO DA 12ª MEDIÇÃO", "H5": "VALOR REVISIVEL (R$)", "J5": "VALOR DO REAJUSTE (R$)",
          "H7": 77777.0, "J7": 5000.0, "B20": "TOTAL GERAL", "H20": F("SUM(H7:H19)", 77777.0),
          "J20": F("SUM(J7:J19)", 5000.0), "M30": "MEDIÇÕES P.I", "M31": "PERIODO", "L32": "12ª medição", "M32": 100000.0}
    out = lp.ler_arquivos([("reaj.xlsx", xlsx([["Reajuste", cc]]))], 12, medicao_centavos=c(100000.0))
    assert out["reajuste"]["valor_centavos"] is None


def test_rotulos_demais_param_cedo():
    cc = {"A1": "RESUMO DA 12ª MEDIÇÃO"}
    for i in range(lp.MAX_ROTULOS + 1):
        cc[f"B{i + 2}"] = "NESTA MEDIÇÃO"
        cc[f"C{i + 2}"] = "TOTAL GERAL"
    out = lp.ler_arquivos([("x.xlsx", xlsx([["Resumo", cc]]))], 12)
    assert out["medicao"]["motivo"] == lp.ROTULOS_DEMAIS

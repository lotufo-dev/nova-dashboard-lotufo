"""O envio da medicao ao orgao nao recusa a planilha certa quando os itens tem mais de duas casas.

Dois itens de 2,5 m³ a R$ 4,01 dao 10,025 na celula (=QUANT*PRECO, sem ARRED), e o =SOMA() da' 20,05: o Excel mostra
20,05, o pedido e' 20,05 e a leitura da abertura preenche 20,05. Somar item a item, cada um ja' arredondado, da' 20,04. A
conferencia da soma no envio exigia o centavo e travava a previa e o envio, sem saida pela tela; a do pedido, logo depois,
sempre teve um real de tolerancia.

As planilhas sao montadas no XML, com os numeros como o Excel os grava (17 algarismos: 10.024999999999999). O openpyxl
grava a forma curta e esconde o caso. Numeros inventados."""
import io
import zipfile
from xml.sax.saxutils import escape

import pytest

from app import dinheiro, leitor_planilha
from app import leitura_planilha_medicao as leitura
from tests.test_api_medicoes import XLSX, _arquivos_planilha
from tests.test_api_planilha_envio import _corpo, _linha, _peca, api  # noqa: F401

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NSR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NSP = "http://schemas.openxmlformats.org/package/2006"
CABECALHO = ("ITEM", "CÓDIGO", "DISCRIMINAÇÃO", "UNID.", "QUANT.", "NESTA MEDIÇÃO", "MEDIDO ACUMULADO",
             "PREÇO UNITÁRIO R$", "NESTA MEDIÇÃO R$", "VALOR ACUMULADO R$")


def _xlsx(abas: list[tuple[str, list[list]]], escondida: str = "") -> bytes:
    def cel(ref, v):
        if isinstance(v, str):
            return f'<c r="{ref}" t="inlineStr"><is><t>{escape(v)}</t></is></c>'
        return f'<c r="{ref}"><v>{float(v):.17g}</v></c>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", f'<Types xmlns="{NSP}/content-types"><Default Extension="xml" '
                   'ContentType="application/xml"/></Types>')
        folhas = "".join(f'<sheet name="{escape(n)}" sheetId="{i}" r:id="r{i}" '
                         f'state="{"hidden" if n == escondida else "visible"}"/>' for i, (n, _) in enumerate(abas, 1))
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{NS}" xmlns:r="{NSR}"><sheets>{folhas}</sheets></workbook>')
        rels = "".join(f'<Relationship Id="r{i}" Type="{NSR}/worksheet" Target="worksheets/sheet{i}.xml"/>'
                       for i in range(1, len(abas) + 1))
        z.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="{NSP}/relationships">{rels}</Relationships>')
        for i, (_, linhas) in enumerate(abas, 1):
            corpo = "".join(f'<row r="{r}">' + "".join(cel(f"{chr(64 + c)}{r}", v) for c, v in enumerate(ln, 1)
                                                       if v is not None) + "</row>" for r, ln in enumerate(linhas, 1))
            z.writestr(f"xl/worksheets/sheet{i}.xml", f'<worksheet xmlns="{NS}"><sheetData>{corpo}</sheetData></worksheet>')
    return buf.getvalue()


def _abas(itens: list[tuple[float, float, float]], total: float | None = None) -> list[tuple[str, list[list]]]:
    """`itens`: (quantidade, preco, valor guardado na celula). O total e' o =SOMA() das celulas, na ordem."""
    soma = 0.0
    linhas = [["RESUMO DA 12ª MEDIÇÃO"], [], list(CABECALHO), ["1", None, "TERRAPLENAGEM"]]
    for i, (q, p, v) in enumerate(itens, 1):
        linhas.append([f"1.{i}", f"S{i}", f"Serviço {i}", "m³", 1000, q, q, p, v, v])
        soma += v
    total = soma if total is None else total
    linhas.append([None, None, "TOTAL GERAL", None, None, None, None, None, total, total])
    controle = [[], [], [None] * 7 + ["MEDIÇÕES P.I"], [None] * 7 + ["PERIODO", "ACUMULADO"],
                [None, "12ª medição"] + [None] * 5 + [total]]
    return [("Resumo Medição", linhas), ("Contr.Financ.", controle)]


def _planilha(itens: list[tuple[float, float, float]], total: float | None = None) -> bytes:
    return _xlsx(_abas(itens, total))


def _registrar(cl, cid, dados, valor_centavos):
    r = cl.post(f"/api/contratos/{cid}/planilhas",
                files={"oficio": _arquivos_planilha("oficio")["oficio"], "planilha": ("12ª Medição.xlsx", dados, XLSX)},
                data={"numero": 12, "competencia": "2026-07", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31",
                      "valor": dinheiro.format_brl(valor_centavos)[3:]})
    assert r.status_code == 201, r.text
    assert _peca(cl, r.json()["medicao_id"]).status_code == 200
    return f"/api/medicoes/{r.json()['medicao_id']}/envio-planilha"


DOIS = [(2.5, 4.01, 2.5 * 4.01)] * 2
TRINTA = [(q, p, q * p) for q, p in ((round(12.345 + 8.001 * i, 3), round(3.17 + 1.29 * i, 2)) for i in range(30))]


@pytest.mark.parametrize("itens, total, soma", [(DOIS, 20_05, 20_04), (TRINTA, 107_433_02, 107_433_05)])
def test_itens_com_mais_de_duas_casas_abrem_a_previa_e_o_email_sai(api, itens, total, soma):  # noqa: F811
    dados = _planilha(itens)
    lido = leitura.ler(dados)
    assert (lido["total_planilha_centavos"], lido["total_centavos"]) == (total, soma)     # os centavos do arredondamento
    assert leitor_planilha.ler_arquivos([("12ª Medição.xlsx", dados)], 12)["medicao"]["valor_centavos"] == total
    cl, cid, _ = api
    url = _registrar(cl, cid, dados, total)
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"})
    assert pv.status_code == 200, pv.text
    assert cl.post(url, json=_corpo(pv.json())).status_code == 200
    assert _linha("SELECT count(*) AS n FROM envios")["n"] == 1


def test_total_que_nao_e_a_soma_continua_travando(api):  # noqa: F811
    cl, cid, _ = api
    dados = _planilha([(1, 1000.0, 1000.0), (1, 1000.0, 1000.0)], total=2001.01)          # R$ 1,01 a mais que a soma
    url = _registrar(cl, cid, dados, 2000_00)
    r = cl.post(url + "/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and ("a soma dos itens não fecha com o total da planilha: os itens somam R$ 2.000,00 e o "
                                     "total escrito é R$ 2.001,01, diferença de R$ 1,01") in r.json()["detail"], r.text


def test_aba_resumo_escondida_nao_barra_a_medicao(api):  # noqa: F811
    """A aba "Resumo" de outra medicao, escondida, na frente da "Resumo Medição" a' vista: vale a que se ve."""
    cl, cid, _ = api
    velha = ("Resumo", _abas([(1, 500.0, 500.0)])[0][1])
    dados = _xlsx([velha, *_abas([(1, 1000.0, 1000.0), (1, 1000.0, 1000.0)])], escondida="Resumo")
    assert leitura.ler(dados)["total_centavos"] == 2000_00
    url = _registrar(cl, cid, dados, 2000_00)
    assert cl.post(url + "/previa", json={"numero_oficio": "337"}).status_code == 200


def test_so_a_aba_escondida_diz_que_ela_esta_escondida():
    with pytest.raises(leitura.PlanilhaRecusada, match="a aba Resumo está escondida na planilha"):
        leitura.ler(_xlsx(_abas(DOIS), escondida="Resumo Medição"))

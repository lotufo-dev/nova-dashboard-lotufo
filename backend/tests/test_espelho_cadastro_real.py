"""Prova das regras REAIS de cadastro/espelho/*.yaml contra os gabaritos do cadastro privado (issue #958).

O gabarito do espelho e' a NFS-e emitida (P21): `gabaritos-espelho.yaml`, no repositorio privado, traz as notas
conferidas na producao (tributos e a BC impressa no DANFSe) e os espelhos reais do motor antigo (rateio, o `valor` de
cada saida, e a regressao dos campos que a regra de hoje ainda reproduz). Os valores reais ficam la'; aqui so' a conta.
O ISS e a BC batem ao centavo (regra do emissor da NFS-e, `emissores-nfse.yaml`); INSS e IRRF, digitados na emissao e
sem prova de regra (P22), ate' 1 centavo da regra da obra. Onde o espelho mostra a BC e a deducao do DANFSe, o INSS e'
o percentual vezes a mao de obra mostrada (issue #979), e `acertos` no gabarito diz em quantas notas a regra de hoje
da' o INSS e o IRRF impressos ao centavo.
"""
import io
import os
import zipfile
from decimal import Decimal
from pathlib import Path

import pytest
import yaml
from app import cadastro_arquivos, cli, dinheiro, espelho, espelho_docx


def _cadastro_real() -> Path | None:
    """So' roda contra o cadastro REAL (repositorio privado `lotufo-cadastro`), nunca contra o exemplo."""
    pasta = os.environ.get("DASH_CADASTRO_DIR")
    if not pasta or not Path(pasta).is_dir() or Path(pasta).resolve() == (cli.REPOSITORIO / "cadastro-exemplo").resolve():
        return None
    return Path(pasta)


pytestmark = pytest.mark.skipif(
    _cadastro_real() is None or not (_cadastro_real() / "gabaritos-espelho.yaml").is_file(),
    reason="regressão contra os valores reais: defina DASH_CADASTRO_DIR apontando para o cadastro real, com "
           "gabaritos-espelho.yaml (a CI e o cadastro-exemplo não têm esses valores)")

TOLERANCIA_SEM_PROVA = 1        # centavo: INSS e IRRF digitados na emissao (P22, sem prova)


def brl(t) -> int:
    t = str(t)
    return -brl(t[1:]) if t.startswith("-") else int(t.replace(".", "").replace(",", ""))


def _gabaritos() -> dict:
    pasta = _cadastro_real()
    if pasta is None or not (pasta / "gabaritos-espelho.yaml").is_file():
        return {"notas": [], "espelhos": [], "acertos": {}}
    return yaml.safe_load((pasta / "gabaritos-espelho.yaml").read_text(encoding="utf-8"))


GABARITOS = _gabaritos()


@pytest.fixture(scope="module")
def cadastro():
    cad = cadastro_arquivos.preparar(cli.raiz_padrao())
    return {e["contrato"]: e for e in cad["espelho"]}


def test_todas_as_obras_ativas(cadastro):
    assert {k: v["situacao"] for k, v in cadastro.items()} == {k: "ativa" for k in cadastro}


def test_ha_gabarito_de_nota_e_de_espelho():
    assert GABARITOS["notas"] and GABARITOS["espelhos"]


def _saida_da_nota(regra: dict, n: dict) -> dict:
    """A saida da regra da obra que emite esta nota: natureza, empresa e municipio. Mais de uma (um espelho por
    terminal) so' serve se a conta for a mesma em todas."""
    cands = [s for s in regra["saidas"] if (s["natureza"], s["emissor"], s["municipio"])
             == (n["natureza"], n["empresa"], n["municipio"])]
    assert cands, f"nenhuma saída de {n['natureza']} de {n['empresa']} em {n['municipio']}"
    assert all(c["retencoes"] == cands[0]["retencoes"] for c in cands), "saídas candidatas com contas diferentes"
    return cands[0]


def _pela_regra(saida: dict, valor: int) -> dict:
    """A saida isolada, com o valor da nota como entrada: o motor calcula os tributos que o espelho mostraria."""
    regra = {"entradas": [{"chave": "v", "rotulo": "v", "natureza": saida["natureza"]}], "parcelas": [],
             "saidas": [{**saida, "valor": ["v"]}]}
    return espelho.calcular(regra, {"v": valor})[0]


@pytest.mark.parametrize("nota", GABARITOS["notas"], ids=[f"{n['obra']}-{n['nota']}" for n in GABARITOS["notas"]])
def test_regra_real_reproduz_a_nfse(cadastro, nota):
    saida = _saida_da_nota(cadastro[nota["obra"]]["regra"], nota)
    s = _pela_regra(saida, brl(nota["valor"]))
    fora = nota.get("fora") or {}
    assert s["valor"] == brl(nota["valor"])
    if "iss" not in fora:
        assert s["iss"] == brl(nota["iss"]), "ISS: a regra do emissor da NFS-e"
        iss = saida["retencoes"]["iss"]
        assert espelho.base_do_emissor(brl(nota["valor"]), saida["retencoes"], iss) == brl(nota["bc"]), "BC impressa"
        if iss["base"] != "total":                  # o espelho mostra a BC e a deducao que o DANFSe imprime
            linha = {"mao_de_obra": "mo", "material": "material"}[iss["base"]]
            assert s[linha] == brl(nota["bc"]) and s["mo"] + s["material"] == s["valor"], "BC no espelho"
    for t in ("inss", "irrf"):
        if t in fora:
            continue
        if nota[t] is None:
            assert s[t] is None, t
        else:
            assert abs(s[t] - brl(nota[t])) <= TOLERANCIA_SEM_PROVA, t
            cfg, iss = saida["retencoes"][t], saida["retencoes"]["iss"]
            if cfg["base"] != "total" and iss.get("conta_emissor") and iss["base"] != "total":
                # issue #979: com as linhas do DANFSe no espelho, o tributo fecha com a calculadora sobre a linha
                mostrada = s[espelho.LINHA_DA_BASE[cfg["base"]]]
                assert s[t] == dinheiro.percentual_de(mostrada, (Decimal(cfg["percentual"]),),
                                                      espelho.ARREDONDAMENTOS_DA_OBRA[cfg["arredondamento"]]), t


def test_inss_e_irrf_acertam_as_notas_que_o_gabarito_declara(cadastro):
    """INSS e IRRF nao tem prova de regra (sao digitados na emissao), mas a regra nao piora nem melhora sem o cadastro
    dizer: `acertos` no gabarito e' em quantas notas a regra de hoje da' o valor impresso, ao centavo. Issue #979: o
    INSS pela mao de obra mostrada acerta todas as que a mao de obra da planilha acertava e mais as que destoavam da
    linha mostrada."""
    contado = {"inss": 0, "irrf": 0}
    for n in GABARITOS["notas"]:
        s = _pela_regra(_saida_da_nota(cadastro[n["obra"]]["regra"], n), brl(n["valor"]))
        for t in contado:
            if n[t] is not None and t not in (n.get("fora") or {}):
                contado[t] += s[t] == brl(n[t])
    assert contado == GABARITOS["acertos"]


def test_regra_do_emissor_chega_as_saidas_provadas(cadastro):
    """Toda nota do gabarito sai de uma saida marcada com o emissor que a provou."""
    for n in GABARITOS["notas"]:
        s = _saida_da_nota(cadastro[n["obra"]]["regra"], n)
        assert s.get("nfse", {}).get("provada_por", 0) >= 1, (n["obra"], n["municipio"])
        assert s["retencoes"]["iss"]["conta_emissor"]


def test_provada_por_e_a_contagem_das_notas_do_gabarito():
    """`provada_por` de cada empresa e municipio em emissores-nfse.yaml e' o numero de notas do gabarito que provam
    o ISS com a regra de hoje (sem `fora` no ISS): a prova escrita no cadastro nao se descola das notas."""
    emissores = yaml.safe_load((_cadastro_real() / "emissores-nfse.yaml").read_text(encoding="utf-8"))
    declarado = {(q["empresa"], q["municipio"]): q["provada_por"] for q in emissores["quem_emite"] if q["provada_por"]}
    contado: dict[tuple[str, str], int] = {}
    for n in GABARITOS["notas"]:
        if "iss" not in (n.get("fora") or {}):
            contado[(n["empresa"], n["municipio"])] = contado.get((n["empresa"], n["municipio"]), 0) + 1
    assert declarado == contado


@pytest.mark.parametrize("caso", GABARITOS["espelhos"], ids=[c["caso"] for c in GABARITOS["espelhos"]])
def test_regra_real_reproduz_o_espelho_real(cadastro, caso):
    """O valor de cada saida (rateio) e, como regressao, os campos da planilha que a regra de hoje ainda reproduz."""
    saidas = {s["chave"]: s for s in espelho.calcular(cadastro[caso["obra"]]["regra"],
                                                      {k: brl(v) for k, v in caso["entradas"].items()})}
    for chave, campos in caso["saidas"].items():
        assert {c: saidas[chave][c] for c in campos} == {c: brl(v) for c, v in campos.items()}, chave


@pytest.mark.parametrize("caso", GABARITOS["espelhos"], ids=[c["caso"] for c in GABARITOS["espelhos"]])
def test_modelos_reais_recebem_os_valores(cadastro, caso):
    obra = cadastro[caso["obra"]]
    saidas = {s["chave"]: s for s in espelho.calcular(obra["regra"], {k: brl(v) for k, v in caso["entradas"].items()})}
    for chave in caso["saidas"]:
        modelo = obra["modelos"][chave]["caminho"].read_bytes()
        controles = espelho.formatar_controles(saidas[chave], 10, "2026-05")
        docx = espelho_docx.preencher(modelo, controles)
        with zipfile.ZipFile(io.BytesIO(docx)) as z:
            xml = z.read("word/document.xml").decode("utf-8")
        assert controles["valor"] in xml and controles["valor_extenso"] in xml and "10ª" in xml
        assert "01/05/2026 A 31/05/2026" in xml or "MAIO/2026" in xml     # Regiao Oeste: controle mes_ano
        if saidas[chave]["irrf"] is not None:
            assert controles["irrf"] in xml

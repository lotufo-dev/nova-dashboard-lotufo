"""Prova das regras REAIS de cadastro/espelho/*.yaml contra os gabaritos do cadastro privado (issue #958).

O gabarito do espelho e' a NFS-e emitida (P21): `gabaritos-espelho.yaml`, no repositorio privado, traz as notas
conferidas na producao (tributos) e os espelhos reais do motor antigo (rateio, o `valor` de cada saida). Os valores
reais ficam la'; aqui so' a conta. O ISS bate ao centavo (regra do emissor da NFS-e, `emissores-nfse.yaml`); INSS e
IRRF, digitados na emissao e sem prova de regra (P22), ate' 1 centavo da regra da obra.
"""
import io
import os
import zipfile
from pathlib import Path

import pytest
import yaml
from app import cadastro_arquivos, cli, espelho, espelho_docx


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
        return {"notas": [], "espelhos": []}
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
    s = _pela_regra(_saida_da_nota(cadastro[nota["obra"]]["regra"], nota), brl(nota["valor"]))
    fora = nota.get("fora") or {}
    assert s["valor"] == brl(nota["valor"])
    if "iss" not in fora:
        assert s["iss"] == brl(nota["iss"]), "ISS: a regra do emissor da NFS-e"
    for t in ("inss", "irrf"):
        if t in fora:
            continue
        if nota[t] is None:
            assert s[t] is None, t
        else:
            assert abs(s[t] - brl(nota[t])) <= TOLERANCIA_SEM_PROVA, t


def test_regra_do_emissor_chega_as_saidas_provadas(cadastro):
    """Toda nota do gabarito sai de uma saida marcada com o emissor que a provou."""
    for n in GABARITOS["notas"]:
        s = _saida_da_nota(cadastro[n["obra"]]["regra"], n)
        assert s.get("nfse", {}).get("provada_por", 0) >= 1, (n["obra"], n["municipio"])
        assert s["retencoes"]["iss"]["conta_exata"] is True


@pytest.mark.parametrize("caso", GABARITOS["espelhos"], ids=[c["caso"] for c in GABARITOS["espelhos"]])
def test_regra_real_reproduz_o_rateio(cadastro, caso):
    saidas = {s["chave"]: s for s in espelho.calcular(cadastro[caso["obra"]]["regra"],
                                                      {k: brl(v) for k, v in caso["entradas"].items()})}
    assert {k: saidas[k]["valor"] for k in caso["valor"]} == {k: brl(v) for k, v in caso["valor"].items()}


@pytest.mark.parametrize("caso", GABARITOS["espelhos"], ids=[c["caso"] for c in GABARITOS["espelhos"]])
def test_modelos_reais_recebem_os_valores(cadastro, caso):
    obra = cadastro[caso["obra"]]
    saidas = {s["chave"]: s for s in espelho.calcular(obra["regra"], {k: brl(v) for k, v in caso["entradas"].items()})}
    for chave in caso["valor"]:
        modelo = obra["modelos"][chave]["caminho"].read_bytes()
        controles = espelho.formatar_controles(saidas[chave], 10, "2026-05")
        docx = espelho_docx.preencher(modelo, controles)
        with zipfile.ZipFile(io.BytesIO(docx)) as z:
            xml = z.read("word/document.xml").decode("utf-8")
        assert controles["valor"] in xml and controles["valor_extenso"] in xml and "10ª" in xml
        assert "01/05/2026 A 31/05/2026" in xml or "MAIO/2026" in xml     # Regiao Oeste: controle mes_ano
        if saidas[chave]["irrf"] is not None:
            assert controles["irrf"] in xml

import pytest
import yaml

from app import cadastro_arquivos as ca

ORGAO = {"chave": "sinfra-suef1", "nome": "SINFRA - SUEF I", "familia": "sinfra",
         "protocolo_para": ["suef1@orgao-a.exemplo.com.br"], "folga_vigencia_dias": 90,
         "vigencia_automatica": True, "documentos_medicao": ["federal", "fgts"]}
ENTIDADE = {"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda",
            "cnpj": "31.200.101/0001-30", "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT"}
CONTRATO = {"nome_curto": "MT-402", "numero_instrumento": "019/2024/00/00-SINFRA",
            "orgao": "sinfra-suef1", "entidade": "lotufo", "objeto": "Remanescente da MT-402",
            "lei": "14.133", "valor_original": "15.127.200,00", "percentual_lotufo": "100",
            "execucao_fim": "2026-08-28", "vigencia_fim": "2026-11-22", "status": "ativo",
            "datas_base": [{"mes": "2023-04", "indice": "setorial FGV/DNIT"}],
            "instrumentos": [{"chave": "carga-legado", "tipo": "aditivo_valor", "data": "2026-08-04",
                              "delta_valor": "3.236.067,18", "objeto": "Carga inicial"}]}


FISCAL = {"nome": "Fiscal de Exemplo", "email": "fiscal@orgao-a.exemplo.com.br", "desde": "2026-01-01"}


def _escrever(raiz, orgaos=None, entidades=None, contratos=None):
    (raiz / "contratos").mkdir(parents=True, exist_ok=True)
    (raiz / "orgaos.yaml").write_text(yaml.safe_dump(orgaos or [ORGAO], allow_unicode=True), "utf-8")
    (raiz / "entidades.yaml").write_text(yaml.safe_dump(entidades or [ENTIDADE], allow_unicode=True), "utf-8")
    for c in (contratos if contratos is not None else [CONTRATO]):
        nome = c.get("_arquivo") or c["nome_curto"].lower()
        corpo = {k: v for k, v in c.items() if k != "_arquivo"}
        (raiz / "contratos" / f"{nome}.yaml").write_text(yaml.safe_dump(corpo, allow_unicode=True), "utf-8")
    return raiz


def _erros(raiz):
    with pytest.raises(ca.CadastroInvalido) as e:
        ca.preparar(raiz)
    return e.value.erros


def test_cadastro_minimo_normaliza(tmp_path):
    cad = ca.preparar(_escrever(tmp_path))
    c = cad["contratos"][0]
    assert c["valor_original_centavos"] == 1512720000
    assert c["percentual_direito_bp"] == 10000
    assert c["execucao_fim"] == "2026-08-28"
    assert c["instrumentos"][0]["delta_valor_centavos"] == 323606718
    assert cad["entidades"][0]["cnpj"] == "31200101000130"
    assert cad["orgaos"][0]["regras"]["folga_vigencia_dias"] == 90
    assert cad["avisos"] == []


def test_cnpj_com_dv_errado_e_erro(tmp_path):
    erros = _erros(_escrever(tmp_path, entidades=[{**ENTIDADE, "cnpj": "31.200.101/0001-31"}]))
    assert any("cnpj" in e.lower() for e in erros)


def test_orgao_inexistente_e_erro(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "orgao": "nao-existe"}]))
    assert any("nao-existe" in e for e in erros)


def test_nome_do_arquivo_tem_que_bater_com_nome_curto(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "_arquivo": "outra-obra"}]))
    assert any("nome_curto" in e for e in erros)


def test_arquivo_de_nome_com_acento_e_o_slug_ascii(tmp_path):
    c = {**CONTRATO, "nome_curto": "Coxipó 3ª Etapa", "_arquivo": "coxipo-3a-etapa"}
    assert ca.preparar(_escrever(tmp_path, contratos=[c]))["contratos"][0]["nome_curto"] == "Coxipó 3ª Etapa"


def test_chave_de_instrumento_repetida_e_erro(tmp_path):
    dois = CONTRATO["instrumentos"] * 2
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": dois}]))
    assert any("carga-legado" in e for e in erros)


def test_valor_em_formato_americano_e_recusado(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "valor_original": "15127200.00"}]))
    assert any("valor_original" in e for e in erros)


def test_vigencia_antes_da_execucao_e_aviso_nao_erro(tmp_path):
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "vigencia_fim": "2026-08-01"}]))
    assert any("vigência" in a.lower() for a in cad["avisos"])


def test_em_encerramento_exige_status_desde(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "status": "em_encerramento"}]))
    assert any("status_desde" in e for e in erros)


def test_encerrado_ou_rescindido_aceita_a_data_do_fato_em_status_desde(tmp_path):
    """`status_desde` e' opcional na obra encerrada ou rescindida; com ela, e' a data do encerramento (ou da
    rescisao): valida, nao futura e nao anterior ao inicio da execucao."""
    def obra(**troca):
        return _escrever(tmp_path, contratos=[{**CONTRATO, "execucao_inicio": "2024-03-11", **troca}])
    for status in ("encerrado", "rescindido"):
        assert ca.preparar(obra(status=status))["contratos"][0]["status_desde"] is None      # sem a data, como antes
        c = ca.preparar(obra(status=status, status_desde="2026-09-30"))["contratos"][0]
        assert (c["status"], c["status_desde"]) == (status, "2026-09-30")
    assert any("status_desde" in e for e in _erros(obra(status="encerrado", status_desde="30/09/2026")))
    erros = _erros(obra(status="encerrado", status_desde="2999-01-01"))
    assert any("status_desde" in e and "encerramento" in e and "futuro" in e for e in erros)
    erros = _erros(obra(status="rescindido", status_desde="2999-01-01"))
    assert any("status_desde" in e and "rescisão" in e and "futuro" in e for e in erros)
    erros = _erros(obra(status="encerrado", status_desde="2024-03-10"))
    assert any("status_desde" in e and "anterior ao início da execução (2024-03-11)" in e for e in erros)
    # no proprio dia do inicio, e sem inicio de execucao cadastrado, nao ha' o que recusar
    assert ca.preparar(obra(status="encerrado", status_desde="2024-03-11"))
    assert ca.preparar(obra(status="encerrado", status_desde="2020-01-01", execucao_inicio=None))


# --- bloco 2: geral.yaml, espelho/<slug>.yaml, modelos e emails_faturamento ---------------

import hashlib
import io
import zipfile

from app import espelho
from tests.test_espelho_docx import W, docx_minimo, sdt

REGRA_MT402 = """
contrato: MT-402
situacao: ativa
entradas:
  - {chave: medicao, rotulo: Valor da medição, natureza: medicao}
retencoes:
  mao_de_obra: {percentual: '40', arredondamento: trunc}
  material: {modo: diferenca}
  inss: {percentual: '11', base: mao_de_obra, arredondamento: trunc}
  iss: {percentual: '5', base: mao_de_obra, arredondamento: trunc}
  irrf: {percentual: '1,2', base: total, arredondamento: round}
saidas:
  - {chave: medicao, natureza: medicao, valor: medicao, emissor: lotufo, municipio: Cuiabá, modelo: medicao.docx}
"""

GERAL = ("faturamento:\n  para: [faturista@x.com]\n  copia: [leo@x.com]\n"
         "  assunto: 'Emissão NF - {medicao} ({competencia}) - {obra} - {instrumento}'\n"
         "  corpo: |\n    Bom dia.\n    Seguem espelhos.\n")


def _modelo_completo() -> bytes:
    """Um controle por campo obrigatorio do espelho (docx_minimo so' tem valor e medicao)."""
    corpo = "".join(sdt(t, "xxx") for t in espelho.CAMPOS_MODELO)
    doc = f'<?xml version="1.0"?><w:document {W}><w:body><w:p>{corpo}</w:p></w:body></w:document>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        # data fixa: o zip grava a hora de cada entrada (resolucao de 2 s); com ela a mesma chamada
        # em janelas diferentes daria bytes diferentes e o sha256 do teste de hash flutuaria
        z.writestr(zipfile.ZipInfo("word/document.xml", date_time=(2020, 1, 1, 0, 0, 0)), doc)
    return buf.getvalue()


def _com_espelho(raiz, regra=REGRA_MT402, modelo=None):
    (raiz / "espelho").mkdir(exist_ok=True)
    (raiz / "espelho" / "mt-402.yaml").write_text(regra, encoding="utf-8")
    pasta = raiz / "modelos" / "espelho" / "mt-402"; pasta.mkdir(parents=True, exist_ok=True)
    (pasta / "medicao.docx").write_bytes(modelo or _modelo_completo())
    (raiz / "geral.yaml").write_text(GERAL, encoding="utf-8")
    return raiz


def test_espelho_valido_entra_normalizado_com_hash_dos_modelos(tmp_path):
    cad = ca.preparar(_com_espelho(_escrever(tmp_path)))
    e = cad["espelho"][0]
    assert (e["contrato"], e["slug"], e["situacao"]) == ("MT-402", "mt-402", "ativa")
    assert e["regra"]["saidas"][0]["retencoes"]["iss"]["deduz_liquido"] is True
    assert e["modelos"]["medicao"]["sha256"] == hashlib.sha256(_modelo_completo()).hexdigest()
    assert cad["geral"]["faturamento"]["para"] == ["faturista@x.com"]
    assert cad["avisos"] == []


def test_espelho_de_contrato_inexistente_e_modelo_sem_controle_sao_erros(tmp_path):
    raiz = _escrever(tmp_path)
    _com_espelho(raiz, modelo=docx_minimo())
    erros = "\n".join(_erros(raiz))
    assert "medicao.docx" in erros and "material" in erros          # controle faltando
    _com_espelho(raiz, regra=REGRA_MT402.replace("contrato: MT-402", "contrato: MT-999"))
    erros = "\n".join(_erros(raiz))
    assert "MT-999" in erros and "mt-402.yaml" in erros


def test_emissor_desconhecido_e_arquivo_com_slug_errado_sao_erros(tmp_path):
    raiz = _com_espelho(_escrever(tmp_path), regra=REGRA_MT402.replace("emissor: lotufo", "emissor: acme"))
    (raiz / "espelho" / "mt-402.yaml").rename(raiz / "espelho" / "mt402.yaml")
    erros = "\n".join(_erros(raiz))
    assert "acme" in erros and "mt402.yaml" in erros


def test_duas_saidas_com_o_mesmo_nome_de_arquivo_e_erro(tmp_path):
    regra = REGRA_MT402 + "  - {chave: outra, natureza: medicao, valor: medicao, emissor: lotufo, municipio: Cuiabá, modelo: medicao.docx}\n"
    erros = "\n".join(_erros(_com_espelho(_escrever(tmp_path), regra=regra)))
    assert "mesmo arquivo" in erros and "rotulo" in erros


def _com_emissores(raiz, texto):
    (raiz / "emissores-nfse.yaml").write_text(texto, encoding="utf-8")
    return raiz


EMISSORES = "emissores:\n  nacional: {iss: abnt}\nquem_emite:\n  - {empresa: lotufo, municipio: Cuiabá, emissor: nacional, provada_por: 3}\n"


def test_emissor_nfse_provado_liga_a_conta_do_emissor_no_iss_da_saida(tmp_path):
    """Issue #958 (P22): a empresa e o municipio provados pelas notas reais calculam o ISS como o emissor; INSS,
    IRRF, percentuais, base e o arredondamento da obra ficam, e o sha256 da regra muda."""
    sem = ca.preparar(_com_espelho(_escrever(tmp_path / "a")))["espelho"][0]
    com = ca.preparar(_com_emissores(_com_espelho(_escrever(tmp_path / "b")), EMISSORES))
    e = com["espelho"][0]
    ret, ret_sem = e["regra"]["saidas"][0]["retencoes"], sem["regra"]["saidas"][0]["retencoes"]
    assert ret["iss"] == {**ret_sem["iss"], "conta_emissor": "abnt"}
    assert {k: v for k, v in ret.items() if k != "iss"} == {k: v for k, v in ret_sem.items() if k != "iss"}
    assert e["regra"]["saidas"][0]["nfse"] == {"emissor": "nacional", "provada_por": 3}
    assert e["sha256"] != sem["sha256"]
    assert com["avisos"] == []


def test_emissor_nfse_sem_prova_ou_de_outro_municipio_nao_muda_a_saida(tmp_path):
    sem = ca.preparar(_com_espelho(_escrever(tmp_path / "a")))["espelho"][0]
    for i, texto in enumerate((EMISSORES.replace("provada_por: 3", "provada_por: 0"),
                               EMISSORES.replace("Cuiabá", "Várzea Grande"))):
        e = ca.preparar(_com_emissores(_com_espelho(_escrever(tmp_path / f"b{i}")), texto))["espelho"][0]
        assert e["regra"] == sem["regra"] and e["sha256"] == sem["sha256"]


def test_emissor_nfse_casa_o_municipio_sem_acento_nem_maiuscula(tmp_path):
    # "CUIABA" no cadastro de emissores e "Cuiabá" na regra da obra sao o mesmo municipio: a conta nao se perde calada
    cad = ca.preparar(_com_emissores(_com_espelho(_escrever(tmp_path)), EMISSORES.replace("Cuiabá", " CUIABA ")))
    assert cad["espelho"][0]["regra"]["saidas"][0]["retencoes"]["iss"]["conta_emissor"] == "abnt"
    assert cad["avisos"] == []


def test_emissor_nfse_provado_que_nao_acerta_saida_e_aviso(tmp_path):
    # municipio sem saida de espelho da empresa: a linha provada nao vale em lugar nenhum, e o cadastro avisa
    cad = ca.preparar(_com_emissores(_com_espelho(_escrever(tmp_path)), EMISSORES.replace("Cuiabá", "Sinop")))
    assert any("Sinop" in a and "nenhuma saída" in a for a in cad["avisos"])
    assert "nfse" not in cad["espelho"][0]["regra"]["saidas"][0]


def test_emissor_nfse_com_material_que_nao_completa_a_mao_de_obra_e_erro(tmp_path):
    # mao de obra 40% e material 50%: a deducao do emissor (60%? 50%?) nao tem resposta na regra
    regra = REGRA_MT402.replace("material: {modo: diferenca}",
                                "material: {modo: produto, percentual: '50', arredondamento: trunc}")
    erros = "\n".join(_erros(_com_emissores(_com_espelho(_escrever(tmp_path), regra=regra), EMISSORES)))
    assert "somando 100%" in erros


def test_regra_da_obra_com_conta_do_emissor_e_erro(tmp_path):
    regra = REGRA_MT402.replace("iss: {percentual: '5', base: mao_de_obra, arredondamento: trunc}",
                                "iss: {percentual: '5', base: mao_de_obra, arredondamento: trunc, conta_emissor: abnt}")
    erros = "\n".join(_erros(_com_espelho(_escrever(tmp_path), regra=regra)))
    assert "conta_emissor" in erros and "emissores-nfse.yaml" in erros


@pytest.mark.parametrize("texto,trecho", [
    (EMISSORES.replace("empresa: lotufo", "empresa: acme"), "empresa não cadastrada"),
    (EMISSORES.replace("empresa: lotufo", "empresa: [lotufo]"), "empresa não cadastrada"),
    (EMISSORES.replace("emissor: nacional", "emissor: estadual"), "emissor 'estadual'"),
    (EMISSORES.replace("{iss: abnt}", "{cofins: abnt}"), "tributo desconhecido"),
    (EMISSORES.replace("{iss: abnt}", "{iss: abnt, inss: abnt}"), "tributo desconhecido (use iss)"),
    (EMISSORES.replace("{iss: abnt}", "{iss: round}"), "use abnt"),
    (EMISSORES + "  - {empresa: lotufo, municipio: cuiaba, emissor: nacional, provada_por: 1}\n", "repetido"),
    (EMISSORES.replace("nacional: {iss: abnt}", "- nacional"), "emissores: esperado um mapa"),
    (EMISSORES.replace("quem_emite:\n  - ", "quem_emite: "), "quem_emite: esperada uma lista"),
    (EMISSORES.replace("provada_por: 3", "provada_por: -1"), "provada_por"),
    (EMISSORES.replace("provada_por: 3", "provada_por: sim"), "provada_por"),
    (EMISSORES.replace("municipio: Cuiabá, ", ""), "municipio: obrigatório"),
    (EMISSORES + "  - {empresa: lotufo, municipio: Cuiabá, emissor: nacional, provada_por: 1}\n", "repetido"),
])
def test_emissores_nfse_invalido_e_erro(tmp_path, texto, trecho):
    erros = "\n".join(_erros(_com_emissores(_com_espelho(_escrever(tmp_path)), texto)))
    assert "emissores-nfse.yaml" in erros and trecho in erros


def test_ibs_sem_controle_no_modelo_e_aviso_nao_erro(tmp_path):
    regra = REGRA_MT402.replace("  irrf:", "  ibs: {percentual: '0,1', base: total, arredondamento: round}\n  irrf:")
    cad = ca.preparar(_com_espelho(_escrever(tmp_path), regra=regra))
    assert any("ibs" in a and "medicao.docx" in a for a in cad["avisos"])


def test_geral_faturamento_exige_para_e_assunto(tmp_path):
    raiz = _com_espelho(_escrever(tmp_path))
    (raiz / "geral.yaml").write_text("faturamento:\n  copia: []\n", encoding="utf-8")
    erros = "\n".join(_erros(raiz))
    assert "geral.yaml" in erros and "para" in erros and "assunto" in erros


def test_emails_faturamento_da_entidade_normalizados(tmp_path):
    rivoli = {"chave": "rivoli", "nome": "Rivoli", "cnpj": "11.444.777/0001-61", "papel": "consorciada",
              "emails_faturamento": [" Adm@Zeta.exemplo.com.br "]}
    cad = ca.preparar(_escrever(tmp_path, entidades=[ENTIDADE, rivoli]))
    assert next(e for e in cad["entidades"] if e["chave"] == "rivoli")["emails_faturamento"] == ["adm@zeta.exemplo.com.br"]
    assert cad["entidades"][0]["emails_faturamento"] == []
    assert cad["geral"] is None and cad["espelho"] == []


@pytest.mark.parametrize("valor", ["90", "90 dias", True, -5])
@pytest.mark.parametrize("campo", ["folga_vigencia_dias", "limite_mb_por_documento"])
def test_numero_do_orgao_que_nao_e_numero_e_recusado(tmp_path, campo, valor):
    """O texto "90" passava, e a lista de obras, os avisos e o envio da nota davam erro para todos."""
    assert any(e.startswith(f"orgaos.yaml[0]: {campo}: use um número") for e in _erros(_escrever(tmp_path, orgaos=[{**ORGAO, campo: valor}])))
    for certo in (90, None):
        assert ca.preparar(_escrever(tmp_path, orgaos=[{**ORGAO, campo: certo}]))["orgaos"][0]["regras"][campo] == certo


@pytest.mark.parametrize("campo", ["destinatarios_extras", "protocolo_para", "protocolo_assinados_para", "protocolo_copia"])
def test_email_fora_de_lista_ou_invalido_e_recusado_na_obra_e_no_orgao(tmp_path, campo):
    """Sem colchetes, o endereco virava uma letra por destinatario."""
    def pasta(valor):
        if campo == "destinatarios_extras":
            return _escrever(tmp_path, contratos=[{**CONTRATO, campo: valor}])
        return _escrever(tmp_path, orgaos=[{**ORGAO, campo: valor}])
    assert any(f"{campo}: use uma lista de e-mails" in e for e in _erros(pasta("supervisora@exemplo.com.br")))
    assert any(f"{campo}: e-mail inválido: 'supervisora'" in e for e in _erros(pasta(["supervisora"])))
    for certo in (["Supervisora@exemplo.com.br"], [], None):
        assert ca.preparar(pasta(certo))["avisos"] == []


@pytest.mark.parametrize("campo", ["{periodo}", "{competencia", "{0}", "{medicao.x}"])
def test_assunto_do_espelho_com_campo_que_o_envio_nao_preenche_e_recusado(tmp_path, campo):
    """Passava no validar, e nenhuma obra conseguia mais abrir o envio do espelho ao faturamento."""
    raiz = _escrever(tmp_path)
    (raiz / "geral.yaml").write_text(GERAL, encoding="utf-8")
    assert ca.preparar(raiz)["geral"]
    (raiz / "geral.yaml").write_text(GERAL.replace("{competencia}", campo), encoding="utf-8")
    assert _erros(raiz) == ["geral.yaml: faturamento.assunto: use só os campos {medicao}, {competencia}, {obra} e {instrumento}"]


def test_numero_de_documento_sem_aspas_e_guardado_como_texto_com_aviso(tmp_path):
    """Sem aspas, `012` chega do YAML como 10: o validar mostra o que leu e pede as aspas."""
    raiz = _escrever(tmp_path, contratos=[{**CONTRATO, "cno": 123, "numero_processo": 456, "centro_custo_rm": 9.001, "fiscais": [FISCAL], "instrumentos": [
        {"chave": "par-1", "tipo": "paralisacao", "data": "2026-05-04", "numero": "012"}]}])
    arq = raiz / "contratos" / "mt-402.yaml"
    arq.write_text(arq.read_text("utf-8").replace("numero: '012'", "numero: 012"), "utf-8")
    cad = ca.preparar(raiz)
    c = cad["contratos"][0]
    assert (c["cno"], c["numero_processo"], c["centro_custo_rm"], c["instrumentos"][0]["numero"]) == ("123", "456", "9.001", "10")
    ja = '. Se o termo já foi aplicado, escreva "10", como foi lido: o número gravado não muda'
    assert cad["avisos"] == [f"MT-402: {campo}: sem aspas no arquivo, foi lido como {lido}; confira e escreva entre aspas{mais}"
                             for campo, lido, mais in (("cno", "123", ""), ("numero_processo", "456", ""),
                                                       ("centro_custo_rm", "9.001", ""), ("instrumentos[par-1].numero", "10", ja))]


def test_campo_que_o_sistema_nao_conhece_avisa_e_diz_qual_parece(tmp_path):
    """Uma letra errada no nome do campo apagava o fim da execucao, e o aviso de prazo sumia junto. So' avisa: recusar
    pararia o cadastro que ja' tem um campo sem uso."""
    obra = {**{k: v for k, v in CONTRATO.items() if k != "execucao_fim"}, "execucao_fin": "2026-08-28", "observacao": "x",
            "fiscais": [FISCAL], "instrumentos": [
                {"chave": "ap-1", "tipo": "apostilamento_prazo", "data": "2026-05-04", "nova_execucao": "2027-03-29",
                 "nova_vigencia_fim": "2027-06-27"},
                {"chave": "end-1", "tipo": "endosso_garantia", "data": "2026-05-10", "referente": "ap-1", "marco": "provisorio"}]}
    orgao = {**{k: v for k, v in ORGAO.items() if k != "protocolo_para"}, "protocolo_pra": ["a@orgao-a.exemplo.com.br"],
             "separa_reajuste": True, "junta_naturezas": False}
    avisos = ca.preparar(_escrever(tmp_path, orgaos=[orgao], contratos=[obra]))["avisos"]
    nao_usa = "o sistema não conhece este campo e não usa o que está nele"
    assert avisos == [
        f"orgaos.yaml[sinfra-suef1]: protocolo_pra: {nao_usa}; confira se é protocolo_para",
        f"orgaos.yaml[sinfra-suef1]: separa_reajuste: {nao_usa}; quem junta ou separa o reajuste é junta_naturezas (true ou false)",
        f"MT-402: execucao_fin: {nao_usa}; confira se é execucao_fim",
        f"MT-402: observacao: {nao_usa}; confira o nome ou tire do arquivo",
        f"MT-402: instrumentos[ap-1]: nova_execucao: {nao_usa}; confira se é nova_execucao_fim. Se o aplicar recusar a "
        "troca num termo já aplicado, tire o campo e registre o certo num instrumento novo com `corrige`",
        f"MT-402: instrumentos[end-1]: marco: {nao_usa}; confira o nome ou tire do arquivo"]


def test_cadastro_de_exemplo_so_tem_campo_que_o_sistema_usa():
    from tests.conftest import CADASTRO_EXEMPLO
    assert [a for a in ca.preparar(CADASTRO_EXEMPLO)["avisos"] if "não conhece" in a] == []


def test_copia_extras_do_contrato_normalizada_e_validada(tmp_path):
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "copia_extras": [" Eng.Obra@Lotufo.com ", "eng.obra@lotufo.com"]}]))
    assert cad["contratos"][0]["copia_extras"] == ["eng.obra@lotufo.com"]
    assert ca.preparar(_escrever(tmp_path))["contratos"][0]["copia_extras"] == []
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "copia_extras": "eng@lotufo.com"}]))
    assert any("copia_extras" in e and "lista" in e for e in erros)
    for vazio_errado in ("", False, {}):
        erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "copia_extras": vazio_errado}]))
        assert any("copia_extras" in e and "lista" in e for e in erros)
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "copia_extras": ["eng@lotufo"]}]))
    assert any("copia_extras" in e and "inválido" in e for e in erros)


def test_passos_medicao_do_contrato(tmp_path):
    # issue #660: a lista dos passos que a obra tem; sem a chave vale a regra da familia do orgao (None)
    def com(valor, pasta):
        return _escrever(tmp_path / pasta, contratos=[{**CONTRATO, "passos_medicao": valor}])
    assert ca.preparar(_escrever(tmp_path / "a"))["contratos"][0]["passos_medicao"] is None
    cad = ca.preparar(com(["pagamento", "espelhos", "notas"], "b"))
    assert cad["contratos"][0]["passos_medicao"] == ["espelhos", "notas", "pagamento"]      # na ordem do fluxo
    assert ca.preparar(com([], "c"))["contratos"][0]["passos_medicao"] == []                # o fluxo nao e' da empresa
    onde = "contratos/mt-402.yaml: passos_medicao:"
    assert _erros(com(["espelhos", "boletim", "pagamento"], "d")) == [
        f"{onde} passo desconhecido: boletim (use planilha, analise, espelhos, notas, envio_nota, pagamento)"]
    assert _erros(com(["espelhos", "notas"], "e")) == [
        f"{onde} a lista precisa ter pagamento (ou ficar vazia, para a obra sem fluxo de medição)"]
    assert _erros(com(["analise", "espelhos", "pagamento"], "f")) == [f"{onde} analise só existe com planilha"]
    assert _erros(com(["notas", "notas", "pagamento"], "g")) == [f"{onde} passo repetido: notas"]
    for i, ruim in enumerate(("pagamento", {"pagamento": True}, False, "", [3, "pagamento"])):
        erros = _erros(com(ruim, f"h{i}"))
        assert len(erros) == 1 and erros[0].startswith(onde), ruim


def test_tipos_cobranca_extras_rm_do_contrato(tmp_path):
    """docs/adr/0015: os tipos de movimento do RM que so' nesta obra sao cobranca ao orgao. Vazio por padrao; recusa o
    malformado, o que ja' esta' na lista geral e o repetido."""
    def com(valor, pasta):
        return _escrever(tmp_path / pasta, contratos=[{**CONTRATO, "tipos_cobranca_extras_rm": valor}])
    def lido(raiz):
        return ca.preparar(raiz)["contratos"][0]["tipos_cobranca_extras_rm"]
    assert lido(_escrever(tmp_path / "a")) == []                    # sem a chave: so' a lista geral
    assert lido(com([], "b")) == [] and lido(com(None, "c")) == []
    assert lido(com(["2.2.03"], "d")) == ["2.2.03"]
    assert lido(com(["2.2.04", "2.2.03"], "e")) == ["2.2.03", "2.2.04"]      # em ordem, para reaplicar dar "igual"
    onde = "contratos/mt-402.yaml: tipos_cobranca_extras_rm:"
    formato = ("(use o código do tipo de movimento de nota do RM, entre aspas, no formato 2.2.NN, como '2.2.03')")
    assert _erros(com(["2.2.3"], "f")) == [f"{onde} tipo de movimento malformado: '2.2.3' {formato}"]
    assert _erros(com(["2.2.03", "1.1.21", 2.2], "g")) == [
        f"{onde} tipo de movimento malformado: '1.1.21', 2.2 {formato}"]
    for i, ruim in enumerate((["2.2.03 "], ["2.3.03"], ["2.2.003"], [203], [None], [["2.2.03"]], ["2.2.x3"])):
        erros = _erros(com(ruim, f"h{i}"))
        assert len(erros) == 1 and erros[0].startswith(f"{onde} tipo de movimento malformado"), ruim
    assert _erros(com(["2.2.01"], "i")) == [
        f"{onde} 2.2.01 já é cobrança ao órgão em toda obra (lista geral); tire daqui"]
    assert _erros(com(["2.2.03", "2.2.16", "2.2.07"], "j")) == [
        f"{onde} 2.2.16, 2.2.07 já é cobrança ao órgão em toda obra (lista geral); tire daqui"]
    assert _erros(com(["2.2.03", "2.2.03"], "k")) == [f"{onde} tipo repetido: 2.2.03"]
    for i, ruim in enumerate(("2.2.03", {"2.2.03": True}, False, "", 2.2)):
        erros = _erros(com(ruim, f"l{i}"))
        assert erros == [f"{onde} use uma lista de tipos de movimento do RM entre aspas (ex.: ['2.2.03']); [] para "
                         "nenhum"], ruim


def test_centro_custo_empresa_rm_so_em_consorcio_e_sem_repetir(tmp_path):
    """docs/adr/0005: o centro de custo da propria empresa no contrato de consorcio. Opcional; recusa o que nao e'
    texto, o contrato que nao e' de consorcio, o centro repetido em dois contratos e o que ja' e' o centro de custo
    (atual ou anterior) de uma obra propria: cada centro aponta uma obra so'."""
    rivoli = {"chave": "rivoli", "nome": "Rivoli", "cnpj": "31.200.606/0001-02", "papel": "consorciada"}
    gama = {"chave": "consorcio-gama", "nome": "Consórcio Gama", "cnpj": "31.200.404/0001-52", "papel": "consorcio",
            "consorciadas": ["lotufo", "rivoli"], "coligada_rm": 90}
    propria = {**CONTRATO, "centro_custo_rm": "9.001.001", "centros_custo_anteriores_rm": ["9.001.000"]}
    def cons(nome, instrumento, centro):
        return {**CONTRATO, "nome_curto": nome, "numero_instrumento": instrumento, "entidade": "consorcio-gama",
                "percentual_lotufo": "50", "centro_custo_empresa_rm": centro}
    def raiz(pasta, *contratos):
        return _escrever(tmp_path / pasta, entidades=[ENTIDADE, rivoli, gama], contratos=list(contratos))
    lidos = {c["nome_curto"]: c["centro_custo_empresa_rm"]
             for c in ca.preparar(raiz("a", propria, cons("Gama", "IC 1", " 9.005.001 ")))["contratos"]}
    assert lidos == {"MT-402": None, "Gama": "9.005.001"}
    assert ca.preparar(raiz("b", propria, cons("Gama", "IC 1", None)))["contratos"][0]["centro_custo_empresa_rm"] is None
    for i, ruim in enumerate(("", "   ", 9.005, ["9.005.001"])):
        assert _erros(raiz(f"c{i}", cons("Gama", "IC 1", ruim))) == [
            "contratos/gama.yaml: centro_custo_empresa_rm: use o código do centro de custo do RM entre aspas "
            "(ex.: '9.005.001')"], ruim
    assert _erros(raiz("d", {**propria, "centro_custo_empresa_rm": "9.005.001"})) == [
        "contratos/mt-402.yaml: centro_custo_empresa_rm: só vale em contrato de consórcio (na obra própria, use "
        "centro_custo_rm)"]
    assert _erros(raiz("e", cons("Gama", "IC 1", "9.005.001"), cons("Delta", "IC 2", "9.005.001"))) == [
        "contratos: centro_custo_empresa_rm 9.005.001 repetido em Delta, Gama: cada centro aponta uma obra só"]
    for i, centro in enumerate(("9.001.001", "9.001.000")):
        assert _erros(raiz(f"f{i}", propria, cons("Gama", "IC 1", centro))) == [
            f"contratos/gama.yaml: centro_custo_empresa_rm: {centro} já é o centro de custo de MT-402"]


def test_cadastro_de_exemplo_declara_o_centro_da_empresa_so_na_obra_de_consorcio():
    from tests.conftest import CADASTRO_EXEMPLO
    centros = {c["nome_curto"]: c["centro_custo_empresa_rm"] for c in ca.preparar(CADASTRO_EXEMPLO)["contratos"]}
    assert centros == {"Obra Própria": None, "Obra Consórcio": "5.001.001", "Obra Encerrada": None}


def test_cadastro_de_exemplo_declara_um_tipo_extra_so_na_obra_de_consorcio():
    from tests.conftest import CADASTRO_EXEMPLO
    tipos = {c["nome_curto"]: c["tipos_cobranca_extras_rm"] for c in ca.preparar(CADASTRO_EXEMPLO)["contratos"]}
    assert tipos == {"Obra Própria": [], "Obra Consórcio": ["2.2.03"], "Obra Encerrada": []}


def test_nome_de_exibicao_da_obra_vai_em_duas_chaves_juntas(tmp_path):
    """Decisao do dono de 30/11/2026 (`app.nome_obra`): a obra aparece como "numero curto · tipo + nome". Opcional; as
    duas chaves vao juntas, sao texto, e o ponto do meio (o separador da tela) nao entra em nenhuma."""
    def com(pasta, **chaves):
        return _escrever(tmp_path / pasta, contratos=[{**CONTRATO, **chaves}])
    lido = ca.preparar(com("a", numero_curto=" 019/2024 ", nome_exibicao="Rodovia  MT-402 "))["contratos"][0]
    assert (lido["numero_curto"], lido["nome_exibicao"]) == ("019/2024", "Rodovia MT-402")
    assert lido["nome_curto"] == "MT-402"                                   # a chave do cadastro nao muda
    sem = ca.preparar(com("b"))["contratos"][0]
    assert (sem["numero_curto"], sem["nome_exibicao"]) == (None, None)      # sem as chaves: aparece o nome_curto
    junto = "numero_curto e nome_exibicao vão juntos: a obra aparece como 'número · nome'"
    assert _erros(com("c", numero_curto="019/2024")) == [f"contratos/mt-402.yaml: nome_exibicao: {junto}"]
    assert _erros(com("d", nome_exibicao="Rodovia MT-402")) == [f"contratos/mt-402.yaml: numero_curto: {junto}"]
    # 2024 sem aspas e' numero no YAML, e a data sem aspas vira data: o validador pede o texto
    for i, ruim in enumerate((2024, "", "   ", ["019/2024"])):
        assert _erros(com(f"e{i}", numero_curto=ruim, nome_exibicao="Rodovia MT-402")) == [
            "contratos/mt-402.yaml: numero_curto: use um texto entre aspas (ex.: '082/2025')"], ruim
    assert _erros(com("f", numero_curto="019/2024", nome_exibicao=402)) == [
        "contratos/mt-402.yaml: nome_exibicao: use um texto entre aspas"]
    for i, (numero, nome, campo) in enumerate((("019/2024 · MT", "Rodovia", "numero_curto"), ("019/2024", "Rodovia · MT-402", "nome_exibicao"))):
        assert _erros(com(f"g{i}", numero_curto=numero, nome_exibicao=nome)) == [
            f"contratos/mt-402.yaml: {campo}: sem o ponto do meio (·): ele separa o número do nome na tela"]


def test_duas_obras_nao_aparecem_com_o_mesmo_nome(tmp_path):
    a = {**CONTRATO, "numero_curto": "019/2024", "nome_exibicao": "Rodovia MT-402"}
    b = {**CONTRATO, "nome_curto": "Lote 2", "numero_instrumento": "019/2024/00/01-SINFRA", "_arquivo": "lote-2",
         "numero_curto": "019/2024", "nome_exibicao": "Rodovia MT-402"}
    assert _erros(_escrever(tmp_path / "a", contratos=[a, b])) == [
        "contratos: numero_curto e nome_exibicao repetidos: 019/2024 · Rodovia MT-402"]
    # o mesmo numero em dois contratos vale (lotes do mesmo edital), desde que o nome os separe
    lidos = ca.preparar(_escrever(tmp_path / "b", contratos=[a, {**b, "nome_exibicao": "Rodovia MT-402 Lote 2"}]))["contratos"]
    assert sorted(c["nome_exibicao"] for c in lidos) == ["Rodovia MT-402", "Rodovia MT-402 Lote 2"]


def test_cadastro_de_exemplo_tem_obra_com_e_sem_nome_de_exibicao():
    from tests.conftest import CADASTRO_EXEMPLO
    nomes = {c["nome_curto"]: (c["numero_curto"], c["nome_exibicao"]) for c in ca.preparar(CADASTRO_EXEMPLO)["contratos"]}
    assert nomes == {"Obra Própria": ("001/2025", "Rodovia Obra Própria"),
                     "Obra Consórcio": ("002/2025", "Pavimentação Obra Consórcio"), "Obra Encerrada": (None, None)}


def test_orgao_com_cnpj_valido_normaliza_e_invalido_e_erro(tmp_path):
    cad = ca.preparar(_escrever(tmp_path, orgaos=[{**ORGAO, "cnpj": "31.300.101/0001-01"}]))
    assert cad["orgaos"][0]["cnpj"] == "31300101000101"
    assert "cnpj" not in cad["orgaos"][0]["regras"]
    assert ca.preparar(_escrever(tmp_path))["orgaos"][0]["cnpj"] is None       # opcional
    erros = _erros(_escrever(tmp_path, orgaos=[{**ORGAO, "cnpj": "11.111.111/1111-11"}]))
    assert any("cnpj" in e.lower() for e in erros)


def test_lista_de_documentos_do_orgao_so_aceita_chaves_conhecidas(tmp_path):
    erros = _erros(_escrever(tmp_path, orgaos=[{**ORGAO, "documentos_medicao": ["federal", "cnd-inventada"]}]))
    assert any("documentos_medicao" in e for e in erros)


def test_consorciadas_normalizadas_e_conferidas(tmp_path):
    rivoli = {"chave": "rivoli", "nome": "Rivoli", "cnpj": "31.200.606/0001-02", "papel": "consorciada"}
    leblon = {"chave": "complexo-leblon", "nome": "Consórcio Complexo Leblon", "nome_curto": "Complexo Leblon",
              "cnpj": "31.200.404/0001-52", "papel": "consorcio", "consorciadas": ["lotufo", "rivoli"],
              "regularidade_propria": True}
    cad = ca.preparar(_escrever(tmp_path, entidades=[ENTIDADE, rivoli, leblon]))
    e = {x["chave"]: x for x in cad["entidades"]}
    assert e["complexo-leblon"]["consorciadas"] == ["lotufo", "rivoli"]
    assert e["complexo-leblon"]["nome_curto"] == "Complexo Leblon"
    assert e["complexo-leblon"]["regularidade_propria"] is True
    assert e["rivoli"]["nome_curto"] == "Rivoli"          # sem nome_curto, vale o nome
    erros = _erros(_escrever(tmp_path, entidades=[ENTIDADE, {**leblon, "consorciadas": ["lotufo", "nao-existe"]}]))
    assert any("consorciadas" in x for x in erros)
    erros = _erros(_escrever(tmp_path, entidades=[{**ENTIDADE, "consorciadas": ["lotufo"]}]))
    assert any("consorciadas" in x for x in erros)       # so' consorcio tem composicao


def test_excecao_de_documentos_no_contrato(tmp_path):
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "documentos_reajuste": ["estadual"]}]))
    assert cad["contratos"][0]["documentos"] == {"reajuste": ["estadual"]}
    assert ca.preparar(_escrever(tmp_path))["contratos"][0]["documentos"] is None


# --- issue #462: peca que vai no oficio assinado --------------------------------------------------

ORGAO_PECAS = {**ORGAO, "pecas": [{"tipo": "boletim", "rotulo": "Memória de cálculo", "exigida": True, "no_oficio": True},
                                  {"tipo": "cronograma", "rotulo": "Cronograma físico-financeiro"}]}


def test_no_oficio_da_peca_do_orgao_e_booleano(tmp_path):
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[ORGAO_PECAS]))
    assert [p.get("no_oficio") for p in cad["orgaos"][0]["regras"]["pecas"]] == [True, None]
    ruim = {**ORGAO, "pecas": [{"tipo": "boletim", "rotulo": "Memória de cálculo", "no_oficio": "sim"}]}
    erros = _erros(_escrever(tmp_path / "b", orgaos=[ruim]))
    assert "orgaos.yaml[0]: pecas[0].no_oficio: use true ou false" in erros
    planilha = {**ORGAO, "pecas": [{"tipo": "planilha", "rotulo": "Planilha editável", "solto": True, "no_oficio": True}]}
    erros = _erros(_escrever(tmp_path / "c", orgaos=[planilha]))
    assert any(e.startswith("orgaos.yaml[0]: pecas[0].no_oficio: a planilha editável") for e in erros)



def test_na_planilha_da_peca_do_orgao_e_booleano(tmp_path):
    """Issue #953: a peca que e' a propria planilha impressa (a memoria de calculo da SINFRA)."""
    marcada = {**ORGAO, "pecas": [{**ORGAO_PECAS["pecas"][0], "na_planilha": True}]}
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[marcada]))
    assert cad["orgaos"][0]["regras"]["pecas"][0]["na_planilha"] is True
    ruim = {**ORGAO, "pecas": [{**ORGAO_PECAS["pecas"][0], "na_planilha": "sim"}]}
    assert "orgaos.yaml[0]: pecas[0].na_planilha: use true ou false" in _erros(_escrever(tmp_path / "b", orgaos=[ruim]))

def test_canal_do_orgao_e_email_ou_portal(tmp_path):
    """Issue #954 (P10): como o orgao recebe a planilha/carta."""
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[{**ORGAO, "canal": "portal"}]))
    assert cad["orgaos"][0]["regras"]["canal"] == "portal"
    assert "orgaos.yaml[0]: canal: use email ou portal" in _erros(_escrever(tmp_path / "b", orgaos=[{**ORGAO, "canal": "fax"}]))


def test_pecas_no_oficio_do_contrato(tmp_path):
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[ORGAO_PECAS],
                                contratos=[{**CONTRATO, "pecas_no_oficio": ["cronograma"]}]))
    assert cad["contratos"][0]["pecas_no_oficio"] == ["cronograma"]
    cad = ca.preparar(_escrever(tmp_path / "b", orgaos=[ORGAO_PECAS], contratos=[{**CONTRATO, "pecas_no_oficio": []}]))
    assert cad["contratos"][0]["pecas_no_oficio"] == []
    # sem a chave: segue o orgao (None, nao lista vazia)
    assert ca.preparar(_escrever(tmp_path / "c", orgaos=[ORGAO_PECAS]))["contratos"][0]["pecas_no_oficio"] is None
    erros = _erros(_escrever(tmp_path / "d", orgaos=[ORGAO_PECAS], contratos=[{**CONTRATO, "pecas_no_oficio": ["fotos"]}]))
    assert "contratos/mt-402.yaml: pecas_no_oficio: o órgão sinfra-suef1 não pede fotos" in erros
    for ruim in ("cronograma", ["cronograma", "cronograma"], ["video"], ["planilha"]):
        erros = _erros(_escrever(tmp_path / "e", orgaos=[ORGAO_PECAS], contratos=[{**CONTRATO, "pecas_no_oficio": ruim}]))
        assert any(e.startswith("contratos/mt-402.yaml: pecas_no_oficio:") for e in erros), ruim


def test_no_oficio_recusa_peca_solta_familia_fora_da_sinfra_e_tipo_repetido(tmp_path):
    """Gate Sol (PR #473): a marca e' por tipo e so' da SINFRA; solta e no oficio ao mesmo tempo nao fazem sentido."""
    def erros_de(pecas, familia="sinfra", pasta="x"):
        return _erros(_escrever(tmp_path / pasta, orgaos=[{**ORGAO, "familia": familia, "pecas": pecas}]))

    marcada = {"tipo": "boletim", "rotulo": "Memória de cálculo", "exigida": True, "no_oficio": True}
    assert any("pecas[0].no_oficio: a peça marcada solto: true" in e
               for e in erros_de([{**marcada, "solto": True}], pasta="a"))
    assert any("pecas[0].no_oficio: só vale na família sinfra" in e for e in erros_de([marcada], "ses", "b"))
    reajuste = {"tipo": "outro", "rotulo": "Planilha de reajuste", "exigida": True, "naturezas": ["reajuste"]}
    execucao = {"tipo": "outro", "rotulo": "Relatório", "no_oficio": True, "naturezas": ["execucao"]}
    assert any("pecas[1].no_oficio: o tipo outro aparece mais de uma vez" in e
               for e in erros_de([reajuste, execucao], pasta="c"))
    # tipo repetido sem a marca continua valendo, como antes
    ca.preparar(_escrever(tmp_path / "d", orgaos=[{**ORGAO, "pecas": [reajuste, {**execucao, "no_oficio": False}]}]))


def test_pecas_no_oficio_do_contrato_segue_as_mesmas_restricoes(tmp_path):
    def erros_de(orgao, pasta):
        return _erros(_escrever(tmp_path / pasta, orgaos=[orgao], contratos=[{**CONTRATO, "pecas_no_oficio": ["fotos"]}]))

    fotos = {"tipo": "fotos", "rotulo": "Registro fotográfico"}
    onde = "contratos/mt-402.yaml: pecas_no_oficio: "
    assert any(e.startswith(onde + "a peça marcada solto: true")
               for e in erros_de({**ORGAO, "pecas": [{**fotos, "solto": True}]}, "a"))
    assert any(e.startswith(onde + "só vale na família sinfra")
               for e in erros_de({**ORGAO, "familia": "prefeitura", "pecas": [fotos]}, "b"))
    assert any(e.startswith(onde + "o tipo fotos aparece mais de uma vez")
               for e in erros_de({**ORGAO, "pecas": [fotos, {**fotos, "rotulo": "Fotos do canteiro"}]}, "c"))


def test_cadastro_de_exemplo_poe_a_memoria_no_oficio(tmp_path):
    from tests.conftest import CADASTRO_EXEMPLO
    pecas = {p["tipo"]: p for p in ca.preparar(CADASTRO_EXEMPLO)["orgaos"][0]["regras"]["pecas"]}
    assert pecas["boletim"]["no_oficio"] is True and pecas["boletim"]["exigida"] is True
    assert not pecas["fotos"].get("no_oficio")


# --- bloco 5: cartas, pecas do orgao, CNO e dados do fiscal ---------------------------------------

def test_email_separado_so_onde_a_carta_e_a_da_nota(tmp_path):
    """Issue #956: o reajuste em e-mail separado so' vale na MT-PAR, SES e prefeituras (o envio da nota ja' manda um
    e-mail por medicao); no orgao que recebe a planilha/carta, o envio junta as cartas e o cadastro recusa."""
    carta = {"reajuste": "email_separado", "textos": {
        "medicao": {"assunto": "Assunto: {numero} medição", "corpo": "Vimos encaminhar a {numero} medição."},
        "reajuste": {"assunto": "Assunto: reajuste", "corpo": "Vimos encaminhar o reajuste."}}}
    contrato = {**CONTRATO, "carta_medicao": carta}
    erros = _erros(_escrever(tmp_path / "a", contratos=[contrato]))
    assert any("email_separado só vale onde a carta é a da nota" in e for e in erros)
    mtpar = {**ORGAO, "chave": "mtpar-exemplo", "nome": "MT-PAR Exemplo", "familia": "mtpar"}
    cad = ca.preparar(_escrever(tmp_path / "b", orgaos=[mtpar], contratos=[{**contrato, "orgao": "mtpar-exemplo"}]))
    assert cad["contratos"][0]["carta_medicao"]["reajuste"] == "email_separado"
    # a prefeitura que junta medicao e reajuste no mesmo e-mail (Pref. VG, ou `junta_naturezas` no orgao) recusa
    vg = {**ORGAO, "chave": "pref-vg", "nome": "Prefeitura VG", "familia": "prefeitura"}
    erros = _erros(_escrever(tmp_path / "c", orgaos=[vg], contratos=[{**contrato, "orgao": "pref-vg"}]))
    assert any("email_separado só vale onde a carta é a da nota" in e for e in erros)
    junta = {**ORGAO, "chave": "pref-x", "nome": "Prefeitura X", "familia": "prefeitura", "junta_naturezas": True}
    erros = _erros(_escrever(tmp_path / "d", orgaos=[junta], contratos=[{**contrato, "orgao": "pref-x"}]))
    assert any("email_separado só vale onde a carta é a da nota" in e for e in erros)
    cuiaba = {**ORGAO, "chave": "pref-cuiaba", "nome": "Prefeitura Cuiabá", "familia": "prefeitura"}
    ca.preparar(_escrever(tmp_path / "e", orgaos=[cuiaba], contratos=[{**contrato, "orgao": "pref-cuiaba"}]))


def test_cartas_ausente_passa_e_familia_ou_timbre_invalidos_sao_erro(tmp_path):
    raiz = _escrever(tmp_path)
    assert "cartas" not in (ca.preparar(raiz)["geral"] or {})
    (raiz / "cartas.yaml").write_text(yaml.safe_dump({
        "signatario": ["Fernando Exemplo Neto"], "familias": {"outra": {"carta_corpo": "x"}},
        "emitentes": {"lotufo": {"razao_social": "LOTUFO", "logo": "modelos/carta/nao-existe.png"}}},
        allow_unicode=True), "utf-8")
    erros = _erros(raiz)
    assert any("familias.outra" in e for e in erros) and any("logo" in e for e in erros)


def test_cartas_validas_guardam_o_caminho_do_timbre(tmp_path):
    raiz = _escrever(tmp_path)
    (raiz / "modelos" / "carta").mkdir(parents=True)
    (raiz / "modelos" / "carta" / "timbre.png").write_bytes(b"png")
    (raiz / "cartas.yaml").write_text(yaml.safe_dump({
        "signatario": ["Fernando Exemplo Neto"], "familias": {"mtpar": {"carta_corpo": "{lista}"}},
        "emitentes": {"lotufo": {"razao_social": "LOTUFO", "logo": "modelos/carta/timbre.png"}}},
        allow_unicode=True), "utf-8")
    cartas = ca.preparar(raiz)["geral"]["cartas"]
    assert cartas["emitentes"]["lotufo"]["logo_caminho"].endswith("timbre.png")
    assert cartas["familias"]["mtpar"]["carta_corpo"] == "{lista}"


def test_rodape_e_largura_do_logo_do_emitente_sao_conferidos(tmp_path):
    """Issue #566: `rodape` e `logo_largura_mm` passam adiante quando validos e viram erro quando nao."""
    raiz = _escrever(tmp_path / "ok")
    (raiz / "cartas.yaml").write_text(yaml.safe_dump({
        "emitentes": {"lotufo": {"razao_social": "LOTUFO", "fundo": False, "rodape": True, "logo_largura_mm": 120}}},
        allow_unicode=True), "utf-8")
    e = ca.preparar(raiz)["geral"]["cartas"]["emitentes"]["lotufo"]
    assert (e["rodape"], e["logo_largura_mm"]) == (True, 120)
    raiz = _escrever(tmp_path / "ruim")
    (raiz / "cartas.yaml").write_text(yaml.safe_dump({
        "emitentes": {"lotufo": {"razao_social": "LOTUFO", "rodape": "sim", "logo_largura_mm": 500}}},
        allow_unicode=True), "utf-8")
    erros = _erros(raiz)
    assert any("lotufo.rodape" in x for x in erros) and any("logo_largura_mm" in x for x in erros)


def test_pecas_ordem_e_destinatario_da_carta_no_orgao(tmp_path):
    ok = {**ORGAO, "carta_destinatario": ["A SINFRA"], "ordem_certidoes": ["municipal", "fgts"],
          "pecas": [{"tipo": "boletim", "rotulo": "Boletim", "exigida": True}]}
    assert ca.preparar(_escrever(tmp_path / "a", orgaos=[ok]))["orgaos"][0]["regras"]["pecas"][0]["tipo"] == "boletim"
    ruim = {**ORGAO, "carta_destinatario": "A SINFRA", "ordem_certidoes": ["regularidade"],
            "pecas": [{"tipo": "video", "rotulo": "X"}, {"tipo": "croqui", "rotulo": "C", "naturezas": ["obra"]}]}
    erros = _erros(_escrever(tmp_path / "b", orgaos=[ruim]))
    for campo in ("carta_destinatario", "ordem_certidoes", "pecas[0].tipo", "pecas[1].naturezas"):
        assert any(campo in e for e in erros), campo


def test_pecas_do_pleito_de_reajuste_no_orgao(tmp_path):
    """Issue #50: o orgao lista as pecas que o pleito de reajuste leva alem da memoria de calculo e do cronograma."""
    ok = {**ORGAO, "pecas_pleito_reajuste": ["falencia", "contrato_social", "documento_representante", "balanco"]}
    regras = ca.preparar(_escrever(tmp_path / "a", orgaos=[ok]))["orgaos"][0]["regras"]
    assert regras["pecas_pleito_reajuste"] == ["falencia", "contrato_social", "documento_representante", "balanco"]
    for ruim in (["falencia", "falencia"], ["certidao-inventada"], "balanco"):
        erros = _erros(_escrever(tmp_path / "b", orgaos=[{**ORGAO, "pecas_pleito_reajuste": ruim}]))
        assert any("pecas_pleito_reajuste" in e for e in erros), ruim
    from app import pleitos
    assert ca.PECAS_PLEITO == pleitos.PECAS_ORGAO        # copia de proposito: o cadastro nao importa o envio


def test_cno_inexistente_e_tratamento_invalido_sao_erro(tmp_path):
    c = {**CONTRATO, "cno_pdf": "anexos/mt-402/cno.pdf",
         "fiscais": [{"nome": "Ana", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-01-01", "tratamento": "Dona"}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("cno_pdf" in e for e in erros) and any("tratamento" in e for e in erros)


def test_fiscal_sem_nome_e_aviso_e_o_cadastro_segue(tmp_path):
    c = {**CONTRATO, "fiscais": [
        {"email": "Sem.Nome@orgao-a.exemplo.com.br", "desde": "2026-01-01"},
        {"nome": "  ", "email": "branco@orgao-a.exemplo.com.br", "desde": "2026-02-01"},
        {"nome": "Ana", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-03-01"}]}
    cad = ca.preparar(_escrever(tmp_path, contratos=[c]))
    assert cad["avisos"] == [
        "Contrato MT-402: fiscal sem.nome@orgao-a.exemplo.com.br sem nome",
        "Contrato MT-402: fiscal branco@orgao-a.exemplo.com.br sem nome"]
    assert len(cad["contratos"][0]["fiscais"]) == 3


def test_fiscal_com_nome_nao_gera_aviso(tmp_path):
    c = {**CONTRATO, "fiscais": [{"nome": "Ana", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-01-01"}]}
    assert ca.preparar(_escrever(tmp_path, contratos=[c]))["avisos"] == []


def test_cno_fora_da_pasta_do_cadastro_e_erro(tmp_path):
    (tmp_path / "segredo.pdf").write_bytes(b"%PDF-1.7 segredo")          # existe, mas fora da raiz
    erros = _erros(_escrever(tmp_path / "cad", contratos=[{**CONTRATO, "cno_pdf": "../segredo.pdf"}]))
    assert any("cno_pdf" in e and "pasta do cadastro" in e for e in erros)


def test_bloco7_marco_referente_pleito_e_folga_invalidos(tmp_path):
    c = {**CONTRATO, "folga_vigencia_dias": -1,
         "instrumentos": [{"chave": "marco-1", "tipo": "marco_encerramento", "data": "2026-09-01", "marco": "outro"},
                          {"chave": "endosso-1", "tipo": "endosso_garantia", "data": "2026-09-01", "referente": "nada"}],
         "pleitos_anteriores": [{"tipo": "reajuste", "oficio": "CT-122-LT-2026", "data": "2026-04-23",
                                 "data_base": "2023-04"}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    for campo in ("folga_vigencia_dias", ".marco", ".referente", "pleitos_anteriores[0].ciclo"):
        assert any(campo in e for e in erros), campo


def test_bloco8_tipo_contratante_e_modelo_do_qdop(tmp_path):
    erros = _erros(_escrever(tmp_path, orgaos=[{**ORGAO, "tipo_contratante": "MISTO"}]))
    assert any("tipo_contratante" in e for e in erros)
    raiz = _escrever(tmp_path / "ok", orgaos=[{**ORGAO, "tipo_contratante": "PÚBLICO", "nome_qdop": "SINFRA"}])
    (raiz / "geral.yaml").write_text(yaml.safe_dump({
        "faturamento": {"para": ["f@l.com"], "assunto": "{medicao} {obra}", "corpo": "x"},
        "diretoria": {"total_a_receber_liberado": False}, "qdop": {"modelo": "nao-existe.xlsx"}}), "utf-8")
    assert any("qdop.modelo" in e for e in _erros(raiz))


# --- issue #110: FRC e cobranca de certidao vem do cadastro, nao do codigo --------------------------

CONSORCIO = {"chave": "consorcio-gama", "nome": "Consórcio Gama", "cnpj": "31.200.303/0001-81", "papel": "consorcio",
             "consorciadas": ["lotufo"]}
PARTE = {"razao_social": "CONSÓRCIO GAMA", "endereco": "RUA DE EXEMPLO, 100", "municipio": "CUIABÁ - MT / BRASIL",
         "cep": "00000-000", "cnpj": "31.200.303/0001-81", "inscricao_municipal": "123456",
         "telefone": "(00) 0000-0000", "email": "contato@exemplo.com.br"}
FRC = {"formulario": "A", "ultimo_anterior": 21, "logo": "modelos/frc/gama.jpg", "rotulo_empresa": "RAZÃO SOCIAL",
       "prestador": PARTE, "tomador": {**PARTE, "razao_social": "SECRETARIA DE EXEMPLO", "email": "Fiscal@Exemplo.gov.br"},
       "descricao": {"execucao": "{n}ª MEDIÇÃO - {inicio} A {fim}"},
       "consorciadas": [{"chave": "lotufo", "cnpj": "31.200.101/0001-30", "razao_social": "CONSTRUTORA ALFA LTDA"}]}


def _com_frc(raiz, frc):
    raiz = _escrever(raiz, entidades=[ENTIDADE, CONSORCIO])
    (raiz / "modelos" / "frc").mkdir(parents=True, exist_ok=True)
    (raiz / "modelos" / "frc" / "gama.jpg").write_bytes(b"jpg")
    (raiz / "frc.yaml").write_text(yaml.safe_dump(frc, allow_unicode=True), "utf-8")
    return raiz


def test_frc_ausente_passa_e_valida_normaliza_com_o_caminho_do_logo(tmp_path):
    assert ca.preparar(_escrever(tmp_path / "sem"))["frc"] == []
    [f] = ca.preparar(_com_frc(tmp_path / "com", {"consorcio-gama": FRC}))["frc"]
    assert (f["consorcio"], f["formulario"], f["ultimo_anterior"]) == ("consorcio-gama", "A", 21)
    assert f["logo_caminho"].endswith("gama.jpg") and "logo" not in f["dados"]
    assert f["dados"]["tomador"]["email"] == "fiscal@exemplo.gov.br"
    assert f["dados"]["prestador"]["cnpj"] == "31.200.303/0001-81"       # impresso como no cadastro
    assert f["dados"]["descricao"] == FRC["descricao"] and f["dados"]["consorciadas"] == FRC["consorciadas"]
    sem_logo = ca.preparar(_com_frc(tmp_path / "sem-logo", {"consorcio-gama": {**FRC, "logo": None}}))["frc"][0]
    assert sem_logo["logo_caminho"] is None


def test_frc_de_quem_nao_e_consorcio_ou_com_campo_invalido_e_erro(tmp_path):
    ruim = {**FRC, "formulario": "B", "ultimo_anterior": -1, "logo": "../fora.jpg",
            "tomador": {**PARTE, "email": "sem-arroba"}, "prestador": {**PARTE, "cnpj": "31.200.303/0001-82"},
            "descricao": {"medicao": "x"}, "consorciadas": [{"chave": "nao-existe", "cnpj": "", "razao_social": ""}]}
    erros = "\n".join(_erros(_com_frc(tmp_path, {"consorcio-gama": ruim, "lotufo": FRC})))
    for trecho in ("frc.yaml: lotufo", "formulario", "ultimo_anterior", "logo", "tomador.email", "prestador.cnpj",
                   "descricao", "consorciadas"):
        assert trecho in erros, trecho
    placeholder = {**FRC, "descricao": {"execucao": "{n}ª MEDIÇÃO CONFORME IC {ic}"}}       # so' {n}, {inicio}, {fim}
    assert any("descricao" in e for e in _erros(_com_frc(tmp_path / "c", {"consorcio-gama": placeholder})))
    sem_campo = {**FRC, "tomador": {k: v for k, v in PARTE.items() if k != "telefone"}}
    assert any("tomador.telefone" in e for e in _erros(_com_frc(tmp_path / "b", {"consorcio-gama": sem_campo})))



def test_frc_com_qr_le_o_caminho_e_qr_invalido_e_erro(tmp_path):
    """Issue #1098: o QR do canto de cima, a' direita, e' opcional e segue a regra do logo (imagem da pasta do
    cadastro). Sem ele, `qr_caminho` vem None."""
    raiz = _com_frc(tmp_path / "com", {"consorcio-gama": {**FRC, "qr": "modelos/frc/gama-qr.png"}})
    (raiz / "modelos" / "frc" / "gama-qr.png").write_bytes(b"png")
    [f] = ca.preparar(raiz)["frc"]
    assert f["qr_caminho"].endswith("gama-qr.png") and "qr" not in f["dados"]
    assert ca.preparar(_com_frc(tmp_path / "sem", {"consorcio-gama": FRC}))["frc"][0]["qr_caminho"] is None
    for k, qr in enumerate(("../fora.png", "modelos/frc/gama.txt", "modelos/frc/nao-existe.png")):
        raiz = _com_frc(tmp_path / f"ruim{k}", {"consorcio-gama": {**FRC, "qr": qr}})
        (raiz / "modelos" / "frc" / "gama.txt").write_bytes(b"txt")
        assert any("consorcio-gama.qr: imagem .jpg ou .png" in e for e in _erros(raiz)), qr

def test_cobranca_de_certidoes_no_geral(tmp_path):
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "cobranca_certidoes": {
        "para": [" Leo@Exemplo.com.br "], "enviada_por": ["leo@exemplo.com.br", "leo.login@exemplo.com.br"]}}), "utf-8")
    assert ca.preparar(raiz)["geral"]["cobranca_certidoes"] == {
        "para": ["leo@exemplo.com.br"], "enviada_por": ["leo@exemplo.com.br", "leo.login@exemplo.com.br"]}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "cobranca_certidoes": {
        "para": [], "enviada_por": ["nao-e-email"]}}), "utf-8")
    erros = "\n".join(_erros(raiz))
    assert "cobranca_certidoes.para" in erros and "cobranca_certidoes.enviada_por" in erros


def test_copia_dono_no_geral(tmp_path):
    # issue #420: quem recebe a copia cifrada do dono e o login de quem a envia, como a cobranca de certidoes
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "copia_dono": {
        "para": [" Dono@Exemplo.com.br "], "enviada_por": ["dono@exemplo.com.br", "dono.login@exemplo.com.br"]}}), "utf-8")
    assert ca.preparar(raiz)["geral"]["copia_dono"] == {
        "para": ["dono@exemplo.com.br"], "enviada_por": ["dono@exemplo.com.br", "dono.login@exemplo.com.br"]}
    for invalido in ({"para": [], "enviada_por": ["nao-e-email"]}, "dono@exemplo.com.br"):
        (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "copia_dono": invalido}), "utf-8")
        erros = "\n".join(_erros(raiz))
        assert "copia_dono.para" in erros and "copia_dono.enviada_por" in erros


def test_responsavel_tecnico_no_geral(tmp_path):
    # Administracao > Monitoramento: o contato de quem cuida do servidor, opcional
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump(base), "utf-8")
    assert "responsavel_tecnico" not in ca.preparar(raiz)["geral"]
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "responsavel_tecnico": {
        "nome": " Responsável Técnico ", "email": "Responsavel@Exemplo.com.br"}}), "utf-8")
    assert ca.preparar(raiz)["geral"]["responsavel_tecnico"] == {
        "nome": "Responsável Técnico", "email": "responsavel@exemplo.com.br"}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "responsavel_tecnico": {"nome": "Responsável Técnico"}}),
                                     "utf-8")
    assert ca.preparar(raiz)["geral"]["responsavel_tecnico"] == {"nome": "Responsável Técnico", "email": None}
    for invalido, campo in (({"email": "responsavel@exemplo.com.br"}, "responsavel_tecnico.nome"),
                            ({"nome": "Responsável", "email": "nao-e-email"}, "responsavel_tecnico.email"),
                            ("Responsável", "responsavel_tecnico.nome")):
        (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "responsavel_tecnico": invalido}), "utf-8")
        assert campo in "\n".join(_erros(raiz))


def test_rede_do_escritorio_no_geral(tmp_path):
    # Minha conta, coluna Local (decisao 7 do dono, 03/12/2026): faixas de rede, opcionais; a real so' no privado
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump(base), "utf-8")
    assert "rede_escritorio" not in ca.preparar(raiz)["geral"]
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "rede_escritorio": [" 172.16.10.7/24 ", "192.168.77.0/24"]}), "utf-8")
    assert ca.preparar(raiz)["geral"]["rede_escritorio"] == ["172.16.10.0/24", "192.168.77.0/24"]
    for invalido, trecho in ((["172.16.10.0/24", "nao-e-faixa"], "faixa inválida"), ("172.16.10.0/24", "use uma lista"),
                             ([], "use uma lista")):
        (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "rede_escritorio": invalido}), "utf-8")
        assert trecho in "\n".join(_erros(raiz))


def test_sessao_de_analise_no_geral(tmp_path):
    # Licitacoes, janela Analisar o edital (decisao 14 do dono, 03/12/2026): nome e link da ferramenta, opcionais
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump(base), "utf-8")
    assert "sessao_analise" not in ca.preparar(raiz)["geral"]
    sessao = {"nome": " Sessão de exemplo ", "link": "https://exemplo.com.br/sessao"}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "sessao_analise": sessao}), "utf-8")
    assert ca.preparar(raiz)["geral"]["sessao_analise"] == {"nome": "Sessão de exemplo", "link": "https://exemplo.com.br/sessao"}
    for invalido, trecho in (({"link": "https://x.com.br"}, "sessao_analise.nome"),
                             ({"nome": "S", "link": "http://x.com.br"}, "use um endereço https")):
        (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "sessao_analise": invalido}), "utf-8")
        assert trecho in "\n".join(_erros(raiz))


def test_alertas_seguranca_no_geral(tmp_path):
    # issue #424: quem recebe os alertas de seguranca e o resumo diario e o login de quem os envia
    raiz = _escrever(tmp_path)
    base = {"faturamento": {"para": ["f@exemplo.com.br"], "assunto": "{medicao} {obra}", "corpo": "x"}}
    (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "alertas_seguranca": {
        "para": [" Dono@Exemplo.com.br "], "enviada_por": ["dono@exemplo.com.br"]}}), "utf-8")
    assert ca.preparar(raiz)["geral"]["alertas_seguranca"] == {
        "para": ["dono@exemplo.com.br"], "enviada_por": ["dono@exemplo.com.br"]}
    for invalido in ({"para": [], "enviada_por": ["nao-e-email"]}, "dono@exemplo.com.br"):
        (raiz / "geral.yaml").write_text(yaml.safe_dump({**base, "alertas_seguranca": invalido}), "utf-8")
        erros = "\n".join(_erros(raiz))
        assert "alertas_seguranca.para" in erros and "alertas_seguranca.enviada_por" in erros


# --- issue #65: garantia com vigencia, endosso que traz a nova vigencia ----------

def test_garantia_do_contrato_normalizada(tmp_path):
    raiz = tmp_path / "cad"
    (raiz / "anexos").mkdir(parents=True)
    (raiz / "anexos" / "gar.pdf").write_bytes(b"%PDF-1.4 gar")
    c = {**CONTRATO, "garantia": {"apolice": "AP-9", "vigencia_fim": "2027-03-31", "arquivo": "anexos/gar.pdf"},
         "instrumentos": [*CONTRATO["instrumentos"], {"chave": "end-1", "tipo": "endosso_garantia",
                                                      "data": "2026-09-01", "vigencia_fim": "2027-09-30", "apolice": "AP-9"}]}
    got = ca.preparar(_escrever(raiz, contratos=[c]))["contratos"][0]
    assert "art" not in got and "art_caminho" not in got
    assert (got["garantia_apolice"], got["garantia_vigencia_fim"]) == ("AP-9", "2027-03-31")
    assert got["garantia_caminho"].endswith("gar.pdf")
    assert got["instrumentos"][1]["dados"]["vigencia_fim"] == "2027-09-30"


def test_art_null_no_contrato_e_aceito_e_ignorado(tmp_path):
    got = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "art": None}]))["contratos"][0]
    assert "art" not in got and got["garantia_vigencia_fim"] is None


@pytest.mark.parametrize("valor", ["98765", {"numero": "1", "arquivo": "x.pdf"}])
def test_art_preenchida_no_contrato_e_recusada_em_portugues(tmp_path, valor):
    with pytest.raises(Exception) as e:
        ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "art": valor}]))
    assert "a ART saiu do contrato" in str(e.value)


def test_garantia_sem_data_arquivo_inexistente_e_endosso_com_data_ruim_sao_erro(tmp_path):
    c = {**CONTRATO, "garantia": {"apolice": "AP-9", "arquivo": "anexos/nao-existe.pdf"},
         "instrumentos": [{"chave": "end-1", "tipo": "endosso_garantia", "data": "2026-09-01",
                           "vigencia_fim": "amanha"}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("garantia.vigencia_fim" in e for e in erros)
    assert any("garantia.arquivo" in e for e in erros)
    assert any("end-1" in e and "vigencia_fim" in e for e in erros)


def test_endosso_com_vigencia_sem_apolice_e_recusado(tmp_path):
    c = {**CONTRATO, "instrumentos": [{"chave": "end-1", "tipo": "endosso_garantia", "data": "2026-09-01",
                                       "vigencia_fim": "2027-09-30"}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("end-1" in e and "apolice" in e and "apólice" in e for e in erros)


def _endosso(apolice):
    return {"chave": "end-1", "tipo": "endosso_garantia", "data": "2026-09-01", "vigencia_fim": "2027-09-30",
            "apolice": apolice}


def test_endosso_com_vigencia_em_contrato_sem_apolice_e_erro(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [_endosso("AP-1")]}]))
    assert any("end-1" in e and "garantia.apolice" in e for e in erros)


def test_endosso_de_outra_apolice_gera_aviso_nao_erro(tmp_path):
    c = {**CONTRATO, "garantia": {"apolice": "AP-1", "vigencia_fim": "2027-03-31"},
         "instrumentos": [_endosso("AP 1")]}
    cad = ca.preparar(_escrever(tmp_path, contratos=[c]))
    assert any("end-1" in a and "'AP 1'" in a and "diferente da apólice do contrato" in a for a in cad["avisos"])
    c["instrumentos"] = [_endosso("AP-1")]
    assert ca.preparar(_escrever(tmp_path, contratos=[c]))["avisos"] == []


def test_natureza_do_instrumento_de_valor_padrao_execucao_e_aceita_reajuste(tmp_path):
    """#262: aditivo de valor ganha `natureza` (execucao|reajuste); sem o campo, None (nao classificado = execucao)."""
    reaj = {"chave": "ta-08", "tipo": "aditivo_valor", "data": "2026-09-01", "delta_valor": "1.000,01",
            "natureza": "reajuste"}
    c = {**CONTRATO, "instrumentos": [*CONTRATO["instrumentos"], reaj]}
    insts = ca.preparar(_escrever(tmp_path, contratos=[c]))["contratos"][0]["instrumentos"]
    assert [i["natureza"] for i in insts] == [None, "reajuste"]
    assert "natureza" not in insts[1]["dados"]


def test_natureza_so_aceita_execucao_ou_reajuste(tmp_path):
    ruim = {"chave": "ta-08", "tipo": "aditivo_valor", "data": "2026-09-01", "delta_valor": "1.000,00",
            "natureza": "Reajuste"}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ruim]}]))
    assert any("natureza" in e and "execucao" in e and "reajuste" in e for e in erros)


def test_natureza_em_instrumento_que_nao_e_de_valor_e_erro(tmp_path):
    prazo = {"chave": "ap-01", "tipo": "apostilamento_prazo", "data": "2026-09-01",
             "nova_execucao_fim": "2027-01-01", "natureza": "reajuste"}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [prazo]}]))
    assert any("natureza" in e for e in erros)


# --- issue #256: cronograma por versao, com a data do documento (spec 2026-10-20 §2.4) -------------

def _versao(chave="contratual", origem="contratual", data="2024-03-11", itens=None, **extra):
    return {"chave": chave, "origem": origem, "data": data,
            "itens": itens if itens is not None else [{"competencia": "2024-04", "valor": "1.234,57"},
                                                      {"competencia": "2024-05", "valor": "2.000,00"}],
            **extra}


def test_cronograma_aceito_e_normalizado_em_centavos(tmp_path):
    c = {**CONTRATO, "cronograma": [
        _versao(),
        _versao("ta-01", "aditivo", "2025-02-10", [{"competencia": "2025-03", "valor": "999,99"}],
                instrumento="ta-01"),
        _versao("carta-1", "carta", "2025-08-01", [{"competencia": "2025-09", "valor": 0}]),
        _versao("smo-1", "smo", "2026-01-15", [{"competencia": "2026-02", "valor": "0,01"}])]}
    cron = ca.preparar(_escrever(tmp_path, contratos=[c]))["contratos"][0]["cronograma"]
    assert [(v["chave"], v["origem"], v["data"], v["instrumento"]) for v in cron] == [
        ("contratual", "contratual", "2024-03-11", None), ("ta-01", "aditivo", "2025-02-10", "ta-01"),
        ("carta-1", "carta", "2025-08-01", None), ("smo-1", "smo", "2026-01-15", None)]
    assert cron[0]["itens"] == [("2024-04", 123457), ("2024-05", 200000)]   # centavo impar preservado
    assert cron[2]["itens"] == [("2025-09", 0)]


def test_contrato_sem_cronograma_tem_lista_vazia(tmp_path):
    assert ca.preparar(_escrever(tmp_path))["contratos"][0]["cronograma"] == []


def test_cronograma_com_competencia_repetida_e_erro(tmp_path):
    itens = [{"competencia": "2024-04", "valor": "1,00"}, {"competencia": "2024-04", "valor": "2,00"}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": [_versao(itens=itens)]}]))
    assert any("cronograma[contratual]" in e and "competência repetida" in e and "2024-04" in e for e in erros)


@pytest.mark.parametrize("valor", ["-1,00", -100, "-0,01"])
def test_cronograma_com_valor_negativo_e_erro(tmp_path, valor):
    itens = [{"competencia": "2024-04", "valor": valor}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": [_versao(itens=itens)]}]))
    assert any("cronograma[contratual]" in e and "negativo" in e for e in erros)


def test_cronograma_com_chave_repetida_e_itens_diferentes_e_erro(tmp_path):
    outra = _versao(itens=[{"competencia": "2024-04", "valor": "9,00"}])
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": [_versao(), outra]}]))
    assert any("cronograma" in e and "chave repetida" in e and "contratual" in e for e in erros)


def test_cronograma_com_campos_invalidos_e_erro(tmp_path):
    ruins = [_versao("a1", origem="planilha"), _versao("a2", data=None), _versao("a3", data="2024-02-30"),
             _versao("a4", itens=[]), _versao("a5", itens=[{"competencia": "04/2024", "valor": "1,00"}]),
             _versao("a6", itens=[{"competencia": "2024-04", "valor": "1.00"}]), _versao("A 7"),
             _versao("a8", data="2999-01-01")]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": ruins}]))
    texto = "\n".join(erros)
    for trecho in ("cronograma[a1].origem", "cronograma[a2].data", "cronograma[a3].data", "cronograma[a4].itens",
                   "cronograma[a5].itens[0].competencia", "cronograma[a6].itens[0].valor", "cronograma[6].chave",
                   "cronograma[a8].data"):
        assert trecho in texto, trecho


def test_cronograma_com_instrumento_que_nao_e_do_contrato_gera_aviso(tmp_path):
    """`instrumento` nao se corrige depois de aplicado: chave que nao bate com um instrumento do contrato avisa."""
    c = {**CONTRATO, "cronograma": [_versao("v1", "aditivo", instrumento="ta-1"),
                                    _versao("v2", "aditivo", "2024-08-01", instrumento="carga-legado")]}
    avisos = ca.preparar(_escrever(tmp_path, contratos=[c]))["avisos"]
    assert [a for a in avisos if "cronograma" in a] == [
        "MT-402: cronograma[v1].instrumento: 'ta-1' não é chave de nenhum instrumento deste contrato; "
        "confira antes de aplicar (versão aplicada não muda)"]


def test_cronograma_com_duas_versoes_na_mesma_data_e_erro(tmp_path):
    """Gate Sol (PR #311): o desempate de mesma data dependeria da ordem de aplicacao, nao do YAML."""
    c = {**CONTRATO, "cronograma": [_versao("v1", data="2025-01-10"), _versao("v2", data="2025-01-10")]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("cronograma[v2].data" in e and "v1" in e and "mesma data" in e for e in erros)


def test_cronograma_com_campo_desconhecido_e_erro(tmp_path):
    """Gate Sol (PR #311): `instrumentoo` seria ignorado e a versao aplicada sem vinculo, imutavel depois."""
    v = _versao("v1", instrumentoo="ta-01",
                itens=[{"competencia": "2024-04", "valor": "1,00", "valr": "2,00"}])
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": [v]}]))
    assert any("cronograma[v1]" in e and "instrumentoo" in e and "desconhecido" in e for e in erros)
    assert any("cronograma[v1].itens[0]" in e and "valr" in e and "desconhecido" in e for e in erros)


def test_cronograma_que_nao_e_lista_e_erro(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma": {"chave": "x"}}]))
    assert any("cronograma" in e and "lista" in e for e in erros)


# --- issue #395: cronograma_superadas (numeros de versao ja gravados sem linha no cadastro) --------------

def test_cronograma_superadas_aceita_lista_de_inteiros(tmp_path):
    c = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma_superadas": [3, 1]}]))["contratos"][0]
    assert c["cronograma_superadas"] == [1, 3]


def test_contrato_sem_cronograma_superadas_tem_lista_vazia(tmp_path):
    assert ca.preparar(_escrever(tmp_path))["contratos"][0]["cronograma_superadas"] == []


@pytest.mark.parametrize("valor", [1, "1", [0], [-1], ["1"], [1.5], [True], [None], [1, 1], [9223372036854775808], [1_000_001]])
def test_cronograma_superadas_invalido_e_erro(tmp_path, valor):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "cronograma_superadas": valor}]))
    assert any("cronograma_superadas" in e for e in erros)


# --- issue #257: data-base com indice obrigatorio e aplica_a (spec 2026-10-20 §2.4, D7) ----------

@pytest.mark.parametrize("db_", [{"mes": "2023-04"}, {"mes": "2023-04", "indice": ""},
                                 {"mes": "2023-04", "indice": "  "}, {"mes": "2023-04", "indice": None}])
def test_data_base_sem_indice_e_recusada(tmp_path, db_):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "datas_base": [db_]}]))
    assert any("datas_base[0].indice" in e and "obrigatório" in e for e in erros)


@pytest.mark.parametrize("tabela", ["SINAPI", "sicro", " Sicro ", "SINAPI não desonerado", "Tabela SINAPI",
                                    "SICRO/DNIT", "SINAPI/SICRO", "sinapi-jan/22"])
def test_tabela_de_precos_no_indice_e_recusada(tmp_path, tabela):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "datas_base": [{"mes": "2023-04", "indice": tabela}]}]))
    assert any("datas_base[0].indice" in e and "tabela de preços" in e and "índice do reajuste" in e for e in erros)


@pytest.mark.parametrize("indice", ["INCC-DI", "FGV/DNIT", "IPCA", "SINAPIX de exemplo"])
def test_indice_de_reajuste_passa(tmp_path, indice):
    c = {**CONTRATO, "datas_base": [{"mes": "2023-04", "indice": indice}]}
    assert ca.preparar(_escrever(tmp_path, contratos=[c]))["contratos"][0]["datas_base"][0]["indice"] == indice


def test_aplica_a_e_lido_e_opcional(tmp_path):
    c = {**CONTRATO, "datas_base": [{"mes": "2022-01", "indice": "INCC-DI", "aplica_a": " itens SINAPI "},
                                    {"mes": "2022-03", "indice": " FGV/DNIT "}]}
    dbs = ca.preparar(_escrever(tmp_path, contratos=[c]))["contratos"][0]["datas_base"]
    assert dbs == [{"mes": "2022-01", "indice": "INCC-DI", "aplica_a": "itens SINAPI"},
                   {"mes": "2022-03", "indice": "FGV/DNIT", "aplica_a": ""}]


def test_ordinal_do_instrumento(tmp_path):
    """Issue #261: `ordinal` e' inteiro positivo e so' vale para aditivo ou apostilamento de prazo."""
    ta = {"chave": "ta-14", "tipo": "aditivo_prazo", "data": "2026-01-10", "numero": "099/2020/01/14",
          "nova_execucao_fim": "2026-12-31", "ordinal": 14}
    cad = ca.preparar(_escrever(tmp_path / "ok", contratos=[{**CONTRATO, "instrumentos": [ta]}]))
    inst = cad["contratos"][0]["instrumentos"][0]
    assert inst["ordinal"] == 14 and "ordinal" not in inst["dados"]
    ruins = [{**ta, "ordinal": 0}, {**ta, "chave": "ta-15", "ordinal": "14º"},
             {"chave": "par-1", "tipo": "paralisacao", "data": "2026-01-10", "ordinal": 2}]
    erros = _erros(_escrever(tmp_path / "ruim", contratos=[{**CONTRATO, "instrumentos": ruins}]))
    assert sum("ordinal" in e for e in erros) == 3, erros


# --- issue #271: apostilamento de reajuste com competencias e periodo (spec 2026-10-20 §2.2) ----------------

def _apostilamento(**dados):
    return {"chave": "ap-reaj-1", "tipo": "apostilamento_reajuste", "data": "2026-09-15", "numero": "019/2024/02/09",
            "data_base": "2023-04", "ciclo": 2026, **dados}


def test_apostilamento_com_competencias_e_periodo_e_aceito(tmp_path):
    ap = _apostilamento(periodo={"de": "2026-04", "ate": "2026-06"},
                        competencias=[{"competencia": "2026-04", "valor": "1.234,57", "medicao": 24},
                                      {"competencia": "2026-05", "valor": "0,01", "medicao": 25},
                                      {"competencia": "2026-06", "valor": "-10,00"}])
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    inst = cad["contratos"][0]["instrumentos"][0]
    assert inst["dados"]["periodo"] == {"de": "2026-04", "ate": "2026-06"}
    # o normalizado em centavos (centavo impar preservado; indice deflacionario da' reajuste negativo)
    assert ca.competencias_do_apostilamento(inst["dados"]) == [
        {"competencia": "2026-04", "valor_centavos": 123457, "medicao": 24},
        {"competencia": "2026-05", "valor_centavos": 1, "medicao": 25},
        {"competencia": "2026-06", "valor_centavos": -1000, "medicao": None}]


def test_apostilamento_so_com_percentual_e_periodo_e_aceito(tmp_path):
    ap = _apostilamento(percentual="6,76", periodo={"de": "2026-04", "ate": "2027-03"}, eficacia="2026-09-15")
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    inst = cad["contratos"][0]["instrumentos"][0]
    assert inst["dados"]["periodo"] == {"de": "2026-04", "ate": "2027-03"}
    assert ca.competencias_do_apostilamento(inst["dados"]) == []


def test_apostilamento_com_percentual_em_qualquer_forma_de_numero_e_aceito_e_fica_como_escrito(tmp_path):
    # o percentual fica guardado como foi escrito (instrumento aplicado nao muda); vazio e' ausencia, zero nao
    for i, pct in enumerate(("6,76", "6.76", "6,76%", "6,76 %", " 7 ", "-0,35", "0", 6.76, 7, 0, "", None)):
        ap = _apostilamento(percentual=pct, periodo={"de": "2026-04", "ate": "2027-03"})
        cad = ca.preparar(_escrever(tmp_path / f"caso{i}", contratos=[{**CONTRATO, "instrumentos": [ap]}]))
        assert cad["contratos"][0]["instrumentos"][0]["dados"]["percentual"] == pct


def test_apostilamento_com_percentual_que_nao_e_numero_e_erro(tmp_path):
    for i, pct in enumerate(("a definir", "   ", "%", "6,7,6", "1.234,5", "3,5 a 4", "1e3", "nan", float("nan"),
                             float("inf"), 10 ** 400, True, ["6,76"], {"valor": "6,76"})):
        ap = _apostilamento(percentual=pct, periodo={"de": "2026-04", "ate": "2027-03"})
        erros = _erros(_escrever(tmp_path / f"caso{i}", contratos=[{**CONTRATO, "instrumentos": [ap]}]))
        assert any("instrumentos[ap-reaj-1].percentual: use só o número" in e for e in erros), (pct, erros)


def test_apostilamento_de_reajuste_sem_numero_e_erro(tmp_path):
    # issue #278 (gate Sol, rodada 1 da PR #435): o oficio de reajuste cita o numero do termo
    for i, numero in enumerate((None, "", "   ")):
        ap = {**_apostilamento(percentual="6,76", periodo={"de": "2026-04", "ate": "2027-03"}), "numero": numero}
        erros = _erros(_escrever(tmp_path / f"caso{i}", contratos=[{**CONTRATO, "instrumentos": [ap]}]))
        assert any("instrumentos[0]: numero: obrigatório" in e for e in erros), erros


def test_apostilamento_com_competencia_fora_do_periodo_e_erro(tmp_path):
    ap = _apostilamento(periodo={"de": "2026-04", "ate": "2026-06"},
                        competencias=[{"competencia": "2026-04", "valor": "1,00"},
                                      {"competencia": "2026-07", "valor": "2,00"}])
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    assert any("instrumentos[ap-reaj-1].competencias[1]" in e and "fora do período" in e and "07/2026" in e
               for e in erros), erros


def test_apostilamento_com_competencia_repetida_e_erro(tmp_path):
    ap = _apostilamento(competencias=[{"competencia": "2026-04", "valor": "1,00"},
                                      {"competencia": "2026-04", "valor": "2,00"}])
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    assert any("competencias[1]" in e and "competência repetida" in e for e in erros), erros


@pytest.mark.parametrize("campo,valor,trecho", [
    ("periodo", {"de": "2026-06", "ate": "2026-04"}, "periodo"),
    ("periodo", {"de": "2026-04"}, "periodo"),
    ("periodo", {"de": "2026-04", "ate": "2026-06", "fim": "x"}, "periodo"),
    ("periodo", "2026-04", "periodo"),
    ("eficacia", "15/09/2026", "eficacia"),
    ("eficacia", "2026-09", "eficacia"),
    ("competencias", [], "competencias"),
    ("competencias", "2026-04", "competencias"),
    ("competencias", [{"competencia": "2026-13", "valor": "1,00"}], "competencias[0].competencia"),
    ("competencias", [{"competencia": "2026-04", "valor": 1234.56}], "competencias[0].valor"),
    ("competencias", [{"competencia": "2026-04"}], "competencias[0].valor"),
    ("competencias", [{"competencia": "2026-04", "valor": "--1,00"}], "competencias[0].valor"),
    ("competencias", [{"competencia": "2026-04", "valor": "1,00", "medicao": 0}], "competencias[0].medicao"),
    ("competencias", [{"competencia": "2026-04", "valor": "1,00", "medicao": "24ª"}], "competencias[0].medicao"),
    ("competencias", [{"competencia": "2026-04", "valor": "1,00", "medica": 3}], "competencias[0]"),
])
def test_apostilamento_com_competencias_ou_periodo_invalidos_e_erro(tmp_path, campo, valor, trecho):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [_apostilamento(**{campo: valor})]}]))
    assert any(f"instrumentos[ap-reaj-1].{trecho}" in e for e in erros), erros


def test_corrige_para_si_mesmo_e_recusado(tmp_path):
    ap = {**_apostilamento(), "corrige": "ap-reaj-1"}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    assert any("cadeia de correção volta a ap-reaj-1" in e for e in erros), erros


def test_corrige_em_roda_e_recusado_e_cadeia_linear_passa(tmp_path):
    a = {**_apostilamento(), "chave": "ap-a", "corrige": "ap-b"}
    b = {**_apostilamento(), "chave": "ap-b", "corrige": "ap-c"}
    c = {**_apostilamento(), "chave": "ap-c", "corrige": "ap-a"}
    erros = _erros(_escrever(tmp_path / "roda", contratos=[{**CONTRATO, "instrumentos": [a, b, c]}]))
    assert any("ap-a: a cadeia de correção volta a ap-a" in e for e in erros), erros
    linear = [{**c, "corrige": None}, b, a]
    cad = ca.preparar(_escrever(tmp_path / "linear", contratos=[{**CONTRATO, "instrumentos": linear}]))
    assert [i["corrige"] for i in cad["contratos"][0]["instrumentos"]] == [None, "ap-c", "ap-b"]


def test_apostilamento_com_competencias_sem_data_base_em_contrato_de_duas_bases_e_aviso(tmp_path):
    # gate Sol (PR #317, S2): o validar so' le os arquivos e nao sabe se o termo ja' foi aplicado (com uma base so',
    # imutavel no YAML); avisa, e o aplicar recusa so' o termo novo (test_cadastro_aplicar)
    bases = [{"mes": "2023-04", "indice": "INCC-DI", "aplica_a": "itens SINAPI"},
             {"mes": "2023-06", "indice": "FGV/DNIT", "aplica_a": "itens SICRO"}]
    ap = {k: v for k, v in _apostilamento(competencias=[{"competencia": "2026-04", "valor": "1,00"}]).items()
          if k != "data_base"}
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "datas_base": bases, "instrumentos": [ap]}]))
    assert any("instrumentos[ap-reaj-1]" in a and "data-base" in a for a in cad["avisos"]), cad["avisos"]


def test_apostilamento_sem_competencias_sem_data_base_em_contrato_de_duas_bases_tambem_e_aviso(tmp_path):
    # Gate Sol (rodada 3, PR #317): o termo so' com percentual (ou so' com `corrige`) tambem precisa da base; o aplicar
    # recusa o termo novo com ou sem competencias
    bases = [{"mes": "2023-04", "indice": "INCC-DI", "aplica_a": "itens SINAPI"},
             {"mes": "2023-06", "indice": "FGV/DNIT", "aplica_a": "itens SICRO"}]
    ap = {k: v for k, v in _apostilamento(percentual="6,76").items() if k != "data_base"}
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "datas_base": bases, "instrumentos": [ap]}]))
    assert any("instrumentos[ap-reaj-1]" in a and "data-base" in a for a in cad["avisos"]), cad["avisos"]


# --- issue #399: correcao de pleito anterior aplicado com dado errado ---------------------------------

def _com_pleitos(pleitos):
    return [{**CONTRATO, "pleitos_anteriores": pleitos}]


def test_corrige_em_pleito_normaliza_com_data_opcional(tmp_path):
    pleitos = [{"tipo": "prazo", "oficio": "CT-001-LT-2026", "data": "2026-05-06", "dias": 180,
                "corrige": {"oficio": "CT-001-LT-2026", "data": "2026-08-14"}},
               {"tipo": "conclusao", "oficio": "CT-002-LT-2026", "data": "2026-05-07",
                "corrige": {"oficio": "CT-009-LT-2026"}},
               {"tipo": "conclusao", "oficio": "CT-003-LT-2026", "data": "2026-05-08"}]
    ps = ca.preparar(_escrever(tmp_path, contratos=_com_pleitos(pleitos)))["contratos"][0]["pleitos_anteriores"]
    assert [p["corrige"] for p in ps] == [{"oficio": "CT-001-LT-2026", "data": "2026-08-14"},
                                          {"oficio": "CT-009-LT-2026", "data": None}, None]


@pytest.mark.parametrize("corrige, campo", [
    ({"data": "2026-08-14"}, "corrige.oficio"),
    ({"oficio": " "}, "corrige.oficio"),
    ({"oficio": "CT-001-LT-2026", "data": "14/08/2026"}, "corrige.data"),
    ({"oficio": "CT-001-LT-2026", "dias": 10}, "corrige"),
    ("CT-001-LT-2026", "corrige"),
])
def test_corrige_em_pleito_exige_oficio(tmp_path, corrige, campo):
    pleitos = [{"tipo": "prazo", "oficio": "CT-001-LT-2026", "data": "2026-05-06", "corrige": corrige}]
    erros = _erros(_escrever(tmp_path, contratos=_com_pleitos(pleitos)))
    assert any(f"pleitos_anteriores[0].{campo}" in e for e in erros), erros


def test_pleito_corrigido_nao_pode_ficar_na_lista_nem_ser_corrigido_duas_vezes(tmp_path):
    velho = {"tipo": "prazo", "oficio": "CT-001-LT-2026", "data": "2026-08-14"}
    novo = {"tipo": "prazo", "oficio": "CT-005-LT-2026", "data": "2026-05-06", "corrige": {"oficio": "CT-001-LT-2026"}}
    erros = _erros(_escrever(tmp_path, contratos=_com_pleitos([velho, novo])))
    assert any("pleitos_anteriores[0]" in e and "corrigido por outro item" in e for e in erros), erros
    erros = _erros(_escrever(tmp_path / "b", contratos=_com_pleitos([novo, {**novo, "oficio": "CT-006-LT-2026"}])))
    assert any("corrigem o mesmo pleito" in e for e in erros), erros


def test_corrige_de_um_oficio_com_duas_datas_base_corrige_so_a_dele(tmp_path):
    bases = [{"mes": "2023-01", "indice": "INCC-DI"}, {"mes": "2023-03", "indice": "FGV/DNIT"}]
    jan = {"tipo": "reajuste", "oficio": "CT-234-LT-2026", "data": "2026-04-23", "data_base": "2023-01", "ciclo": 2026,
           "corrige": {"oficio": "CT-234-LT-2026"}}
    mar = {**jan, "data_base": "2023-03"}
    del mar["corrige"]
    for pleitos in ([jan, mar], [jan, {**mar, "corrige": {"oficio": "CT-234-LT-2026"}}]):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "datas_base": bases,
                                                          "pleitos_anteriores": pleitos}]))
        assert len(cad["contratos"][0]["pleitos_anteriores"]) == 2




# --- issue #390 (revisor, PR #407): `ciclo`/`data_base` no aditivo de reajuste nao ficam engolidos ---

TA_REAJ = {"chave": "ta-08", "tipo": "aditivo_valor", "data": "2026-10-20", "delta_valor": "1.000,01",
           "natureza": "reajuste"}


def test_ciclo_do_aditivo_de_reajuste_e_aceito_e_vai_para_os_dados(tmp_path):
    c = {**CONTRATO, "instrumentos": [{**TA_REAJ, "ciclo": 2025, "data_base": "2023-04"}]}
    cad = ca.preparar(_escrever(tmp_path, contratos=[c]))
    assert cad["contratos"][0]["instrumentos"][0]["dados"] == {"ciclo": 2025, "data_base": "2023-04"}
    assert cad["avisos"] == []


@pytest.mark.parametrize("extra, campo", [
    ({"ciclo": "2025/26"}, "ciclo"),
    ({"natureza": "execucao", "ciclo": 2025}, "ciclo"),
    ({"natureza": "execucao", "data_base": "2023-04"}, "data_base"),
    ({"data_base": "2021-10"}, "data_base"),
])
def test_ciclo_ou_data_base_invalido_no_aditivo_e_erro(tmp_path, extra, campo):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [{**TA_REAJ, **extra}]}]))
    assert any(f"instrumentos[ta-08].{campo}" in e for e in erros), erros


@pytest.mark.parametrize("ciclo, trecho", [
    ("2025-99", "quatro dígitos"),             # formato: so' o ano
    (2023, "de 2024 a 2026"),                  # no ano da data-base (2023-04) ou antes
    (2027, "de 2024 a 2026"),                  # depois do ciclo da assinatura (20/10/2026)
])
def test_ciclo_do_aditivo_fora_do_intervalo_ou_do_formato_e_erro(tmp_path, ciclo, trecho):
    # gate Sol (rodada extra, PR #407): de ano_base + 1 ao ciclo do ultimo aniversario ate' a assinatura
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [{**TA_REAJ, "ciclo": ciclo}]}]))
    assert any("instrumentos[ta-08].ciclo" in e and trecho in e for e in erros), erros


@pytest.mark.parametrize("base, data, ciclo, trecho", [
    ("2021-10", "2026-10-20", 2021, "de 2022 a 2026"),        # o ano da propria data-base
    ("2021-10", "2026-10-20", "2025-99", "quatro dígitos"),   # truncado
    ("2023-04", "2026-03-15", 2026, "de 2024 a 2025"),        # termo de marco, aniversario em abril: o 2026 nao chegou
    ("2023-04", "2026-03-15", 2027, "de 2024 a 2025"),        # ciclo futuro
])
def test_ciclo_impossivel_do_aditivo_e_recusado_com_o_intervalo(tmp_path, base, data, ciclo, trecho):
    # issue #410: criterios de aceite, com a data-base e a data do termo de cada caso
    c = {**CONTRATO, "datas_base": [{"mes": base, "indice": "setorial FGV/DNIT"}],
         "instrumentos": [{**TA_REAJ, "data": data, "ciclo": ciclo}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("instrumentos[ta-08].ciclo" in e and trecho in e for e in erros), erros


def test_duas_correcoes_de_reajuste_do_mesmo_aditivo_sao_erro(tmp_path):
    # issue #410 (gate Sol, rodada 1, PR #452): cada termo tem no maximo uma correcao de valor; a outra corrige a
    # correcao (cadeia)
    ta2 = {**TA_REAJ, "chave": "ta-09", "data": "2026-10-25", "corrige": "ta-08"}
    ta3 = {**TA_REAJ, "chave": "ta-10", "data": "2026-10-30", "corrige": "ta-08"}
    erros = _erros(_escrever(tmp_path / "par", contratos=[{**CONTRATO, "instrumentos": [TA_REAJ, ta2, ta3]}]))
    assert any("ta-10 e ta-09 corrigem ta-08" in e for e in erros), erros
    cadeia = {**ta3, "corrige": "ta-09"}
    ca.preparar(_escrever(tmp_path / "cadeia", contratos=[{**CONTRATO, "instrumentos": [TA_REAJ, ta2, cadeia]}]))
    # o aditivo de prazo que tambem corrige o ta-08 nao conta (o motor nao o le)
    prazo = {"chave": "ta-11", "tipo": "aditivo_prazo", "data": "2026-10-31", "nova_execucao_fim": "2027-06-30",
             "corrige": "ta-08"}
    ca.preparar(_escrever(tmp_path / "prazo", contratos=[{**CONTRATO, "instrumentos": [TA_REAJ, ta2, prazo]}]))


def test_ciclo_do_aditivo_nas_pontas_do_intervalo_e_aceito(tmp_path):
    for ciclo in (2024, 2026):
        c = {**CONTRATO, "instrumentos": [{**TA_REAJ, "ciclo": ciclo}]}
        assert ca.preparar(_escrever(tmp_path / str(ciclo), contratos=[c]))["contratos"][0]["instrumentos"][0][
            "dados"]["ciclo"] == ciclo


def test_ciclo_do_aditivo_assinado_antes_do_primeiro_aniversario_e_erro(tmp_path):
    cedo = {**TA_REAJ, "data": "2024-03-31", "ciclo": 2024}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [cedo]}]))
    assert any("instrumentos[ta-08].ciclo" in e and "antes do primeiro aniversário" in e for e in erros), erros


def test_aditivo_de_reajuste_em_contrato_de_duas_bases_e_aviso(tmp_path):
    bases = [{"mes": "2023-04", "indice": "INCC-DI", "aplica_a": "itens SINAPI"},
             {"mes": "2023-06", "indice": "FGV/DNIT", "aplica_a": "itens SICRO"}]
    cad = ca.preparar(_escrever(tmp_path / "sem", contratos=[{**CONTRATO, "datas_base": bases, "instrumentos": [TA_REAJ]}]))
    assert any("instrumentos[ta-08]" in a and "não fecha ciclo" in a for a in cad["avisos"]), cad["avisos"]
    # rodada 2 (PR #407): com a `data_base` declarada, a base e' a dela; sem aviso
    com = {**TA_REAJ, "data_base": "2023-06"}
    cad = ca.preparar(_escrever(tmp_path / "com", contratos=[{**CONTRATO, "datas_base": bases, "instrumentos": [com]}]))
    assert cad["avisos"] == []

# --- issue #398: pedido de aditivo de valor (RPFO) enviado antes do sistema ----------------------------------

PEDIDO_VALOR = {"tipo": "valor", "oficio": "CT-001-LT-2026", "data": "2026-03-27", "valor": "1.000.000,00",
                "objeto": "1ª RPFO"}


def test_pleito_anterior_de_valor_valida_com_o_valor_em_centavos(tmp_path):
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "pleitos_anteriores": [PEDIDO_VALOR]}]))
    assert cad["contratos"][0]["pleitos_anteriores"] == [
        {"tipo": "valor", "oficio": "CT-001-LT-2026", "data": "2026-03-27", "data_base": None, "ciclo": None,
         "dias": None, "valor_centavos": 100000000, "objeto": "1ª RPFO", "corrige": None}]


def test_pleito_anterior_de_valor_sem_objeto_e_com_centavo_impar(tmp_path):
    p = {k: v for k, v in PEDIDO_VALOR.items() if k != "objeto"} | {"valor": "0,01"}
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "pleitos_anteriores": [p]}]))
    item = cad["contratos"][0]["pleitos_anteriores"][0]
    assert item["valor_centavos"] == 1 and item["objeto"] is None


@pytest.mark.parametrize("troca, campo", [
    ({"valor": None}, ".valor"),
    ({"valor": "1000.00"}, ".valor"),
    ({"valor": "0,00"}, ".valor"),
    ({"valor": "-1,00"}, ".valor"),
    ({"dias": 120}, ".dias"),
    ({"data_base": "2023-04"}, ".data_base"),
    ({"ciclo": 2026}, ".ciclo"),
])
def test_pleito_anterior_de_valor_exige_valor_e_recusa_dias_e_data_base(tmp_path, troca, campo):
    p = {**PEDIDO_VALOR, **troca}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "pleitos_anteriores": [p]}]))
    assert any(f"pleitos_anteriores[0]{campo}" in e for e in erros), erros


@pytest.mark.parametrize("campo, valor", [("valor", "1,00"), ("objeto", "1ª RPFO")])
def test_valor_e_objeto_so_valem_no_pleito_anterior_de_valor(tmp_path, campo, valor):
    p = {"tipo": "prazo", "oficio": "331", "data": "2025-11-10", "dias": 120, campo: valor}
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "pleitos_anteriores": [p]}]))
    assert any(f"pleitos_anteriores[0].{campo}" in e for e in erros), erros


# --- issue #391: apostilamento de reajuste sem ciclo avisa o ano que vai valer -------------------------------

def _avisos_ciclo(tmp_path, ap):
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ap]}]))
    return [a for a in cad["avisos"] if "sem ciclo" in a]


def test_apostilamento_sem_ciclo_avisa_o_ano_da_eficacia(tmp_path):
    ap = {k: v for k, v in _apostilamento(eficacia="2025-12-20").items() if k != "ciclo"}
    avisos = _avisos_ciclo(tmp_path, ap)
    assert len(avisos) == 1 and "instrumentos[ap-reaj-1]" in avisos[0]
    assert "ciclo 2025 (pelo campo eficacia)" in avisos[0] and "Diga ciclo: AAAA" in avisos[0]


def test_apostilamento_sem_ciclo_nem_eficacia_avisa_o_ano_da_data(tmp_path):
    ap = {k: v for k, v in _apostilamento().items() if k != "ciclo"}
    avisos = _avisos_ciclo(tmp_path, ap)
    assert len(avisos) == 1 and "ciclo 2026 (pelo campo data)" in avisos[0]


def test_apostilamento_com_ciclo_nao_avisa(tmp_path):
    assert _avisos_ciclo(tmp_path, _apostilamento()) == []


# Issue #489: custo por obra -- grupos da planilha do orgao, tarefas do RM e regra do custo sem tarefa
CUSTO = {"projeto_rm": "GL.C01.P001",
         "grupos": [{"nome": "Terraplanagem", "tarefas": ["001.03", "001.04"], "itens_planilha": ["2."],
                     "item_chave": {"codigo": "2.1", "unidade": "m³"}},
                    {"nome": "Drenagem", "tarefas": ["001.05"], "itens_planilha": ["3.", "4.1"]}]}


def test_custo_normaliza_na_ordem_com_os_padroes(tmp_path):
    c = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": CUSTO}]))["contratos"][0]
    assert c["custo"] == {
        "projeto_rm": "GL.C01.P001", "nao_e_custo": ["2.02", "2.01.22"], "sem_tarefa": "proporcional",
        "grupos": [{"nome": "Terraplanagem", "tarefas": ["001.03", "001.04"], "itens_planilha": ["2."],
                    "titulos_planilha": [], "item_chave": {"codigo": "2.1", "unidade": "m³"}},
                   {"nome": "Drenagem", "tarefas": ["001.05"], "itens_planilha": ["3.", "4.1"],
                    "titulos_planilha": [], "item_chave": None}]}


def test_custo_ausente_fica_vazio_e_nao_e_custo_explicito_vale(tmp_path):
    assert ca.preparar(_escrever(tmp_path / "a"))["contratos"][0]["custo"] is None
    c = ca.preparar(_escrever(tmp_path / "b", contratos=[{**CONTRATO, "custo": {**CUSTO, "nao_e_custo": ["2.03"],
                                                                                   "sem_tarefa": "proporcional"}}]))
    assert c["contratos"][0]["custo"]["nao_e_custo"] == ["2.03"]


def test_custo_tarefa_em_dois_grupos_e_recusada_com_arquivo_grupo_e_tarefa(tmp_path):
    grupos = [CUSTO["grupos"][0], {**CUSTO["grupos"][1], "tarefas": ["001.05", "001.03"]}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos}}]))
    assert ("contratos/mt-402.yaml: custo.grupos[1].tarefas: a tarefa 001.03 do grupo Drenagem já está no grupo "
            "Terraplanagem") in erros


@pytest.mark.parametrize("troca, campo", [
    ({"grupos": [{"tarefas": ["001.03"], "itens_planilha": ["2."]}]}, "custo.grupos[0].nome"),
    ({"grupos": [{"nome": "A", "tarefas": ["001.03"], "itens_planilha": ["2."]},
                 {"nome": "B", "tarefas": ["001.04"], "itens_planilha": ["2."]}]}, "custo.grupos[1].itens_planilha"),
    ({"grupos": [{"nome": "A", "tarefas": ["1"], "itens_planilha": ["2."]},
                 {"nome": "A", "tarefas": ["2"], "itens_planilha": ["3."]}]}, "custo.grupos[1].nome"),
    ({"sem_tarefa": "por_area"}, "custo.sem_tarefa"),
    ({"projeto_rm": ""}, "custo.projeto_rm"),
    ({"grupos": []}, "custo.grupos"),
    ({"grupos": [{"nome": "A", "tarefas": [1.03], "itens_planilha": ["2."]}]}, "custo.grupos[0].tarefas"),
    ({"nao_e_custo": [2.02]}, "custo.nao_e_custo"),
    ({"grupos": [{"nome": "A", "tarefas": ["1"], "itens_planilha": ["2."], "item_chave": {"codigo": "2.1"}}]},
     "custo.grupos[0].item_chave"),
    # code-review: prefixo de um grupo dentro do de outro (o codigo cairia nos dois)
    ({"grupos": [{"nome": "A", "tarefas": ["001.03"], "itens_planilha": ["2."]},
                 {"nome": "B", "tarefas": ["001.03.01"], "itens_planilha": ["3."]}]}, "custo.grupos[1].tarefas"),
    ({"grupos": [{"nome": "A", "tarefas": ["1"], "itens_planilha": ["2."]},
                 {"nome": "B", "tarefas": ["2"], "itens_planilha": ["2.1"]}]}, "custo.grupos[1].itens_planilha"),
    # code-review: campo com erro de digitacao nao vira grupo vazio calado; nome tem que ser texto
    ({"grupos": [{"nome": "A", "tarefa": ["1"], "itens_planilha": ["2."]}]}, "custo.grupos[0].tarefa"),
    ({"nao_e_custos": ["2.02"]}, "custo.nao_e_custos"),
    ({"grupos": [{"nome": True, "tarefas": ["1"], "itens_planilha": ["2."]}]}, "custo.grupos[0].nome"),
    # code-review: o item-chave e' um item do proprio grupo
    ({"grupos": [{"nome": "A", "tarefas": ["1"], "itens_planilha": ["3."],
                  "item_chave": {"codigo": "2.1", "unidade": "m³"}}]}, "custo.grupos[0].item_chave"),
])
def test_custo_invalido_e_recusado_com_o_campo(tmp_path, troca, campo):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, **troca}}]))
    assert any(e.startswith(f"contratos/mt-402.yaml: {campo}:") for e in erros), erros


def test_custo_prefixos_parecidos_sem_sobreposicao_e_sem_tarefa_vazio_passam(tmp_path):
    """`001.1` nao contem `001.10` (compara por segmento); `sem_tarefa:` vazio fica com o padrao."""
    grupos = [{"nome": "A", "tarefas": ["001.1"], "itens_planilha": ["2."]},
              {"nome": "B", "tarefas": ["001.10"], "itens_planilha": ["20."]}]
    c = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos,
                                                                           "sem_tarefa": None}}]))
    assert c["contratos"][0]["custo"]["sem_tarefa"] == "proporcional"


def test_custo_que_nao_e_mapa_e_recusado(tmp_path):
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": ["x"]}]))
    assert any(e.startswith("contratos/mt-402.yaml: custo:") for e in erros), erros


# Issue #613: titulos da planilha (sem nº de item) que formam cada grupo, e item-chave pelo codigo do servico
GRUPOS_TITULOS = [{"nome": "Drenagem", "tarefas": ["001.06"],
                   "titulos_planilha": [" DRENAGEM ", "Transporte de insumos para Drenagem"],
                   "item_chave": {"codigo": "1234567", "unidade": "m"}},
                  {"nome": "Pavimentação", "tarefas": ["001.07"], "itens_planilha": ["2."],
                   "titulos_planilha": ["PAVIMENTAÇÃO"]}]


def test_custo_titulos_planilha_normaliza_e_item_chave_sem_itens_planilha_e_aceito(tmp_path):
    c = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": GRUPOS_TITULOS}}]))
    dren, pav = c["contratos"][0]["custo"]["grupos"]
    assert dren["titulos_planilha"] == ["DRENAGEM", "Transporte de insumos para Drenagem"]
    assert dren["itens_planilha"] == [] and dren["item_chave"] == {"codigo": "1234567", "unidade": "m"}
    assert pav["titulos_planilha"] == ["PAVIMENTAÇÃO"] and pav["itens_planilha"] == ["2."]
    # o grupo sem o campo fica com a lista vazia
    c = ca.preparar(_escrever(tmp_path / "b", contratos=[{**CONTRATO, "custo": CUSTO}]))
    assert all(g["titulos_planilha"] == [] for g in c["contratos"][0]["custo"]["grupos"])


def test_custo_titulo_em_dois_grupos_recusa_com_arquivo_campo_e_os_dois_grupos(tmp_path):
    """Repetido sem acento, sem maiusculas e com espacos diferentes ainda e' o mesmo titulo."""
    grupos = [GRUPOS_TITULOS[0], {**GRUPOS_TITULOS[1], "titulos_planilha": ["transporte  de insumos para drenagem"]}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos}}]))
    assert ("contratos/mt-402.yaml: custo.grupos[1].titulos_planilha: o título transporte de insumos para drenagem "
            "do grupo Pavimentação já está no grupo Drenagem") in erros, erros


@pytest.mark.parametrize("titulos", [[""], ["  "], [12], "DRENAGEM", [None], [["DRENAGEM"]]])
def test_custo_titulo_vazio_ou_que_nao_e_texto_recusa(tmp_path, titulos):
    grupos = [{**GRUPOS_TITULOS[0], "titulos_planilha": titulos}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos}}]))
    assert any(e.startswith("contratos/mt-402.yaml: custo.grupos[0].titulos_planilha:") for e in erros), erros


def test_custo_ajuda_dos_grupos_cita_titulos_planilha(tmp_path):
    for i, grupos in enumerate(([], ["x"])):
        erros = _erros(_escrever(tmp_path / str(i), contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos}}]))
        assert any("titulos_planilha" in e for e in erros), erros


def test_custo_titulo_repetido_no_mesmo_grupo_recusa(tmp_path):
    grupos = [{**GRUPOS_TITULOS[0], "titulos_planilha": ["Drenagem", "DRENAGEM"]}]
    erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "custo": {**CUSTO, "grupos": grupos}}]))
    assert ("contratos/mt-402.yaml: custo.grupos[0].titulos_planilha: o título DRENAGEM do grupo Drenagem aparece "
            "duas vezes") in erros, erros


# --- issue #288: prazo X do boletim no orgao (spec 2026-10-20 §2.1.1) ------------------------------

def test_prazo_boletim_dias_do_orgao_inteiro_positivo(tmp_path):
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[{**ORGAO, "prazo_boletim_dias": 15}]))
    assert cad["orgaos"][0]["regras"]["prazo_boletim_dias"] == 15
    assert "prazo_boletim_dias" not in ca.preparar(_escrever(tmp_path / "b"))["orgaos"][0]["regras"]   # opcional
    for i, ruim in enumerate((0, -3, "15", 1.5, True, None)):
        erros = _erros(_escrever(tmp_path / f"r{i}", orgaos=[{**ORGAO, "prazo_boletim_dias": ruim}]))
        assert "orgaos.yaml[0]: prazo_boletim_dias: use um inteiro maior que zero" in erros


# --- issue #628: checklist do pacote assinado no orgao ---------------------------------------------

def test_pacote_assinado_do_orgao_lista_de_titulos_por_natureza(tmp_path):
    pacote = {"medicao": ["Relatório de Capa da Medição", "Boletim de Desempenho"],
              "reajuste": ["Relatório de Cálculo de Medição Reajustada"]}
    cad = ca.preparar(_escrever(tmp_path / "a", orgaos=[{**ORGAO, "pacote_assinado": pacote}]))
    assert cad["orgaos"][0]["regras"]["pacote_assinado"] == pacote
    so_medicao = ca.preparar(_escrever(tmp_path / "m", orgaos=[{**ORGAO, "pacote_assinado": {"medicao": ["Capa"]}}]))
    assert so_medicao["orgaos"][0]["regras"]["pacote_assinado"] == {"medicao": ["Capa"]}
    assert "pacote_assinado" not in ca.preparar(_escrever(tmp_path / "b"))["orgaos"][0]["regras"]   # opcional
    lista = "orgaos.yaml[0]: pacote_assinado.medicao: use uma lista, não vazia, de títulos de relatório"
    for i, (ruim, erro) in enumerate((
            ({"medicao": []}, lista), ({"medicao": ["Capa", " "]}, lista), ({"medicao": "Capa"}, lista),
            ({"medicao": [1]}, lista), ({"medicao": None}, lista),
            ({"execucao": ["Capa"]}, "orgaos.yaml[0]: pacote_assinado.execucao: chave desconhecida (use medicao ou "
                                     "reajuste)"),
            ({}, "orgaos.yaml[0]: pacote_assinado: use medicao e/ou reajuste, cada um com a lista de títulos"),
            (["Capa"], "orgaos.yaml[0]: pacote_assinado: use medicao e/ou reajuste, cada um com a lista de títulos"),
            (None, "orgaos.yaml[0]: pacote_assinado: use medicao e/ou reajuste, cada um com a lista de títulos"))):
        erros = _erros(_escrever(tmp_path / f"r{i}", orgaos=[{**ORGAO, "pacote_assinado": ruim}]))
        assert erro in erros, (ruim, erros)


def test_cadastro_exemplo_traz_o_pacote_assinado_na_familia_sinfra():
    from tests.conftest import CADASTRO_EXEMPLO
    orgao = next(o for o in ca.preparar(CADASTRO_EXEMPLO)["orgaos"] if o["familia"] == "sinfra")
    assert "Relatório de Cronograma Físico-Financeiro de Evolução Mensal" in orgao["regras"]["pacote_assinado"]["medicao"]
    assert "Relatório de Cálculo de Medição Reajustada" in orgao["regras"]["pacote_assinado"]["reajuste"]


# --- fiscal sem e-mail (migracao 094): o e-mail so' entra quando um documento do orgao o prova ----------------------

def test_fiscal_sem_email_e_aceito_com_nome_e_sai_com_email_nulo(tmp_path):
    c = {**CONTRATO, "fiscais": [
        {"nome": "Ana", "desde": "2026-01-01", "cargo": "Fiscal do Contrato", "portaria": "Portaria n.º 1/2026"},
        {"nome": "Bia", "email": "  ", "desde": "2026-02-01"},
        {"nome": "Caio", "email": " Caio@Orgao-A.exemplo.com.br ", "desde": "2026-03-01"}]}
    cad = ca.preparar(_escrever(tmp_path, contratos=[c]))
    fiscais = cad["contratos"][0]["fiscais"]
    assert [(f["nome"], f["email"]) for f in fiscais] == [
        ("Ana", None), ("Bia", None), ("Caio", "caio@orgao-a.exemplo.com.br")]
    assert fiscais[0]["cargo"] == "Fiscal do Contrato" and fiscais[0]["portaria"] == "Portaria n.º 1/2026"
    assert cad["avisos"] == []


def test_fiscal_sem_email_e_sem_nome_e_erro_e_sem_desde_tambem(tmp_path):
    c = {**CONTRATO, "fiscais": [{"desde": "2026-01-01", "cargo": "Fiscal"}, {"nome": "Ana"},
                                 {"nome": "Bia", "email": "bia@orgao-a.exemplo.com.br"}]}
    erros = _erros(_escrever(tmp_path, contratos=[c]))
    assert any("fiscais[0]" in e and "nome é obrigatório" in e for e in erros)
    assert any("fiscais[1]" in e and "desde é obrigatório" in e for e in erros)
    assert any("fiscais[2]" in e and "desde é obrigatório" in e for e in erros)


def test_fiscal_sem_email_repetido_na_mesma_data_e_erro(tmp_path):
    c = {**CONTRATO, "fiscais": [{"nome": "Ana", "desde": "2026-01-01"}, {"nome": "Ana", "desde": "2026-01-01"}]}
    assert any("fiscais[1]" in e and "repetido" in e for e in _erros(_escrever(tmp_path, contratos=[c])))


def test_cadastro_de_exemplo_tem_fiscal_sem_email():
    import pathlib
    cad = ca.preparar(pathlib.Path(__file__).parents[2] / "cadastro-exemplo")
    fiscais = [f for c in cad["contratos"] for f in c["fiscais"]]
    assert any(f["email"] is None and f["nome"] for f in fiscais) and any(f["email"] for f in fiscais)


@pytest.mark.parametrize("valor", [None, "", "  "])
def test_participacao_obrigatoria_ao_carregar_ou_reaplicar(tmp_path, valor):
    contrato = dict(CONTRATO, percentual_lotufo="50,01")
    raiz = _escrever(tmp_path, contratos=[contrato])
    assert ca.preparar(raiz)["contratos"][0]["percentual_direito_bp"] == 5001
    if valor is None:
        del contrato["percentual_lotufo"]
    else:
        contrato["percentual_lotufo"] = valor
    _escrever(tmp_path, contratos=[contrato])
    assert any("percentual_lotufo" in str(erro) for erro in _erros(raiz))


# --- numero do termo sem aspas no YAML ------------------------------------------------------------------------------

def test_numero_do_instrumento_sem_aspas_vira_texto(tmp_path):
    ta = {**CONTRATO["instrumentos"][0], "numero": 3}
    cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ta]}]))
    assert cad["contratos"][0]["instrumentos"][0]["numero"] == "3"


# --- duas correcoes do mesmo campo do mesmo termo: o validar avisa, o aplicar recusa a que ainda nao foi gravada ------

def test_duas_correcoes_do_mesmo_termo_avisam_e_nao_travam_o_cadastro(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-06-30"}
    r1 = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "delta_valor": "500,01", "nova_execucao_fim": "2027-05-30"}
    r2 = {**ta, "chave": "ta-03-ret2", "corrige": "ta-03", "delta_valor": "700,03"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-03" in a]
    assert avisos(ta, r1) == []
    dois = avisos(ta, r1, r2)
    assert len(dois) == 2 and all("ta-03-ret e ta-03-ret2 corrigem" in a and "vale a gravada por último" in a for a in dois)
    assert ["o valor de ta-03" in dois[0], "o fim da execução de ta-03" in dois[1]] == [True, True]
    # corrigida a ultima, o aviso sai
    assert avisos(ta, r1, r2, {**ta, "chave": "ta-03-ret3", "corrige": "ta-03-ret2", "delta_valor": "900,07"}) == []


def test_correcao_de_outra_natureza_com_outro_numero_avisa_que_os_dois_valores_contam(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_valor", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "500,01",
          "natureza": "execucao"}
    corr = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "natureza": "reajuste"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "os dois valores contam" in a]
    assert avisos(ta, corr) == []
    assert len(avisos(ta, {**corr, "numero": "TA 4"})) == 1


def test_valor_da_correcao_zero_anula_e_a_diferenca_avisa(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_valor", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "500,01",
          "natureza": "execucao"}
    corr = {**ta, "chave": "ta-03-ret", "corrige": "ta-03"}
    def ler(*insts):
        return _escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}])
    def avisos(*insts):
        return [a for a in ca.preparar(ler(*insts))["avisos"] if "ta-03" in a]
    assert avisos(ta, {**corr, "delta_valor": "0,00"}) == []
    # zero que nao foi escrito, sem `corrige`, ou que nao alcanca valor nenhum, e' erro
    for torto in ({k: v for k, v in corr.items() if k != "delta_valor"}, {**ta, "chave": "ta-04", "delta_valor": "0,00"}):
        assert any("aditivo de valor sem delta" in e for e in _erros(ler(ta, torto)))
    outro = {**corr, "delta_valor": "0,00", "natureza": "reajuste", "numero": "TA 4"}
    assert any("valor zero não anula nada em ta-03" in e for e in _erros(ler(ta, outro)))
    prazo = {"chave": "ta-03", "tipo": "aditivo_prazo", "data": "2026-10-05", "numero": "TA 3", "nova_execucao_fim": "2027-06-30"}
    assert any("valor zero não anula nada em ta-03" in e for e in _erros(ler(prazo, {**corr, "delta_valor": "0,00"})))
    # a diferenca (sinal contrario) soma e nao avisa, a nao ser que passe do valor do termo
    assert avisos(ta, {**corr, "delta_valor": "-450,01"}) == avisos(ta, {**corr, "delta_valor": "-500,01"}) == []
    assert ["desconta mais do que ele soma" in a for a in avisos(ta, {**corr, "delta_valor": "-500,03"})] == [True]
    errado, certo = {**corr, "delta_valor": "-30,01"}, {**corr, "chave": "ta-03-ret2", "corrige": "ta-03-ret"}
    assert avisos(ta, errado, {**certo, "delta_valor": "-20,03"}) == []
    assert ["desconta mais do que ele soma" in a for a in avisos(ta, errado, {**certo, "delta_valor": "-530,03"})] == [True]
    assert ["corrige a diferença ta-03-ret com o sinal contrário" in a
            for a in avisos(ta, errado, {**certo, "delta_valor": "400,03"})] == [True]
    zero = {**corr, "chave": "ta-03-zero", "corrige": "ta-03-ret2", "delta_valor": "0,00"}
    assert avisos(ta, errado, {**certo, "delta_valor": "400,03"}, zero) == []
    # onde ha' reajuste a correcao substitui: o estorno descontaria o termo duas vezes
    reaj = {**ta, "natureza": "reajuste"}
    for x in ({**reaj, "chave": "ta-03-ret", "corrige": "ta-03"}, corr):
        assert ["onde há reajuste" in a for a in avisos(reaj, {**x, "delta_valor": "-500,01"}) if "sinal" in a] == [True]
    # o misto que nao diz o valor e o apostilamento que nao tira o valor avisam
    misto = {**corr, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}
    assert ["sem dizer o valor" in a for a in avisos(ta, {**misto, "delta_valor": "0,00"})] == [True]
    ap = {**_apostilamento(), "corrige": "ta-03"}
    assert ["ta-03 continua contando" in a for a in avisos(ta, ap)] == [True]
    assert [a for a in avisos(ta, ap, {**corr, "delta_valor": "0,00"}) if "continua contando" in a] == []


def test_correcao_com_outra_data_de_assinatura_avisa_a_que_vale(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-06-30"}
    valor = {"chave": "ta-03-ret", "tipo": "aditivo_valor", "data": "2026-11-20", "numero": "TA 3", "corrige": "ta-03",
             "delta_valor": "500,01", "natureza": "execucao"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "data de assinatura" in a]
    assert avisos(ta, {**valor, "data": "2026-10-05"}) == []
    assert ["ta-03 e ta-03-ret" in a and "vale 05/10/2026" in a for a in avisos(ta, valor)] == [True]
    inteira = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "data": "2026-11-20"}
    assert ["vale 20/11/2026" in a for a in avisos(ta, inteira)] == [True]
    # anular o valor nao diz a data do termo, e o termo com numero proprio e' outro
    assert avisos(ta, {**valor, "delta_valor": "0,00"}) == avisos(ta, {**valor, "numero": "TA 4"}) == []


def test_aviso_de_mais_de_uma_data_lembra_o_numero_que_falta(tmp_path):
    """Sem numero, a correcao e' o termo que ela corrige; se era outro termo, a saida e' escrever o numero dele."""
    ta = {"chave": "ta-03", "tipo": "aditivo_prazo", "data": "2026-07-10", "numero": "TA 3",
          "nova_execucao_fim": "2027-03-30"}
    outro = {**ta, "chave": "ta-04", "data": "2026-09-15", "corrige": "ta-03", "nova_execucao_fim": "2027-05-30"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return ["se são termos diferentes, escreva o número de cada um" in a for a in cad["avisos"] if "ta-03" in a]
    assert avisos(ta, {k: v for k, v in outro.items() if k != "numero"}) == [True]
    assert avisos(ta, outro) == [False]
    assert avisos(ta, {**outro, "numero": "TA 4"}) == []


def test_dois_lancamentos_do_mesmo_termo_sem_corrige_avisam_que_os_valores_somam(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-06-30"}
    certo = {**ta, "chave": "ta-03-ret", "delta_valor": "500,01"}
    zero = {"chave": "ta-03-zero", "tipo": "aditivo_valor", "data": "2026-10-05", "numero": "TA 3", "corrige": "ta-03",
            "delta_valor": "0,00", "natureza": "execucao"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-03" in a]
    assert ["ta-03 e ta-03-ret" in a and "os valores somam" in a for a in avisos(ta, certo)] == [True]
    assert avisos(ta, {**certo, "corrige": "ta-03"}) == avisos(ta, certo, zero) == []


def test_termo_com_numero_que_corrige_um_sem_numero_de_outra_data_pede_o_numero_do_antigo(tmp_path):
    tres = {"chave": "ta-03", "tipo": "aditivo_prazo", "data": "2026-07-10", "nova_execucao_fim": "2027-03-30"}
    quatro = {**tres, "chave": "ta-04", "data": "2026-09-15", "numero": "TA 4", "corrige": "ta-03", "nova_execucao_fim": "2027-05-30"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-03" in a]
    assert avisos(tres, quatro) == [
        "MT-402: ta-04 corrige ta-03, que está sem número e tem outra data de assinatura: contam como dois termos. Escreva no "
        "arquivo o número de ta-03, mesmo já aplicado; se os dois são o mesmo termo, é o número de ta-04"]
    # com a mesma data e' o numero que faltava; com o numero escrito no antigo, sao dois termos
    assert avisos(tres, {**quatro, "data": tres["data"]}) == avisos({**tres, "numero": "TA 3"}, quatro) == []


def test_dois_lancamentos_do_mesmo_termo_com_naturezas_diferentes_e_prazo_avisam_para_usar_corrige(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "reajuste", "nova_execucao_fim": "2027-06-30"}
    certo = {**ta, "chave": "ta-03-ret", "natureza": "execucao"}
    zero = {**ta, "chave": "ta-03-zero", "tipo": "aditivo_valor", "corrige": "ta-03", "delta_valor": "0,00"}
    del zero["nova_execucao_fim"]
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-03" in a]
    assert ["ta-03 e ta-03-ret" in a and "saem duas vezes na carta" in a and "`corrige`" in a for a in avisos(ta, certo)] == [True]
    # com `corrige`, com o valor do errado anulado, ou com o prazo num so', nao ha' o que avisar
    assert avisos(ta, {**certo, "corrige": "ta-03"}) == avisos(ta, certo, zero) == []
    so_valor = {**{k: v for k, v in certo.items() if k != "nova_execucao_fim"}, "tipo": "aditivo_valor"}
    assert avisos(ta, so_valor) == []


def test_prazo_e_reajuste_do_mesmo_termo_so_falam_em_dois_valores_quando_os_dois_trazem_valor(tmp_path):
    """O aditivo de prazo e o reajuste com o mesmo numero, data e prazo: so' um tem valor, e o aviso mandava anula'-lo."""
    prazo = {"chave": "ta-02", "tipo": "aditivo_prazo", "data": "2026-10-05", "numero": "TA 2", "nova_vigencia_fim": "2027-06-30"}
    reajuste = {**prazo, "chave": "ta-02-r", "tipo": "aditivo_misto", "natureza": "reajuste", "delta_valor": "5.000,01"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-02" in a]
    for par in ([prazo, reajuste], [reajuste, prazo]):
        (aviso,) = avisos(*par)
        assert aviso == (f"MT-402: {par[0]['chave']} e {par[1]['chave']} têm o mesmo número, a mesma data e prazo, com naturezas "
                         "diferentes: saem duas vezes na carta. Se um corrige o outro, diga em `corrige`; no termo só de prazo, o "
                         "campo entra mesmo depois de aplicado")
    assert avisos({**prazo, "corrige": "ta-02-r"}, reajuste) == []                    # a saida que ele da'
    acrescimo = {**reajuste, "chave": "ta-02-e", "natureza": "execucao"}
    (aviso,) = avisos(acrescimo, reajuste)
    assert "saem duas vezes na carta e os dois valores contam" in aviso and "delta_valor: 0,00" in aviso
    # o valor de um deles ja' corrigido por outro lancamento: continuam contando dois
    menor = {"chave": "ta-02-v", "tipo": "aditivo_valor", "data": "2026-10-05", "numero": "TA 2", "corrige": "ta-02-e",
             "delta_valor": "500,01", "natureza": "execucao"}
    (aviso,) = avisos(acrescimo, reajuste, menor)
    assert "os dois valores contam" in aviso


@pytest.mark.parametrize("inteira", [True, False])
def test_correcao_sem_a_data_de_assinatura_e_recusada_com_os_outros_erros_do_arquivo(tmp_path, inteira):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-06-30"}
    ret = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "delta_valor": "500,01"}
    if not inteira:
        ret = {**{k: v for k, v in ret.items() if k != "nova_execucao_fim"}, "tipo": "aditivo_valor"}
    outro = {**ta, "chave": "ta-04", "numero": "TA 4", "corrige": "ta-99"}
    for torto in ({k: v for k, v in ret.items() if k != "data"}, {**ret, "data": None}):
        erros = _erros(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ta, torto, outro]}]))
        assert any("instrumentos[1]: data: obrigatória" in e for e in erros) and any("'ta-99'" in e for e in erros)


def test_termo_relancado_depois_de_outro_termo_mudar_o_que_ele_dizia_avisa_no_validar(tmp_path):
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-07-10", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-03-30"}
    outro = {**ta, "chave": "ta-04", "data": "2026-09-15", "numero": "TA 4", "corrige": "ta-03",
             "nova_execucao_fim": "2027-05-30", "delta_valor": "900,03"}
    prazo = {k: v for k, v in {**outro, "tipo": "aditivo_prazo"}.items() if k not in ("delta_valor", "natureza")}
    ret = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "delta_valor": "500,01"}
    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "ta-03" in a]
    # a data repetida nao diz nada de novo; a diferente nao vale, e o aviso diz qual vale
    assert avisos(ta, prazo, ret) == []
    assert ["vale o de ta-04, que é outro termo" in a and "(corrige: ta-04)" in a
            for a in avisos(ta, prazo, {**ret, "nova_execucao_fim": "2027-04-15"})] == [True]
    # o valor nao se ignora: vale o gravado por ultimo, e o aviso nao manda corrigir o outro termo
    assert ["ta-04 é outro termo e muda o valor que ta-03-ret também traz" in a and "tire o valor dele" in a
            for a in avisos(ta, outro, ret)] == [True]


def test_aviso_de_valores_que_somam_fica_enquanto_dois_valores_contam(tmp_path):
    """O termo lancado duas vezes sem `corrige`: corrigir o valor de um nao tira o do outro da conta."""
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-10-05", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-06-30"}
    repetido = {**ta, "chave": "ta-03-b"}
    valor = {"chave": "ta-03-valor", "tipo": "aditivo_valor", "data": "2026-10-05", "numero": "TA 3", "corrige": "ta-03",
             "delta_valor": "500,01", "natureza": "execucao"}
    zero = {**valor, "chave": "ta-03-b-zero", "corrige": "ta-03-b", "delta_valor": "0,00"}

    def avisos(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "os valores somam" in a]
    assert len(avisos(ta, repetido)) == 1
    (aviso,) = avisos(ta, repetido, valor)              # contam os dois: 500,01 e 5.000,01
    assert "ta-03-valor" in aviso and "ta-03-b" in aviso and "anule o que sobra" in aviso
    assert avisos(ta, repetido, valor, zero) == []


def test_correcao_da_correcao_de_reajuste_com_a_data_certa_nao_diz_que_os_dois_contam(tmp_path):
    """O 2º termo de reajuste foi corrigido com a data do dia do lancamento e, depois, com a data certa, como o aviso de
    datas manda: so' a ultima correcao conta, e o validar nao diz o contrario."""
    ta = {"chave": "ta-02", "tipo": "aditivo_valor", "data": "2026-05-18", "numero": "TA 2", "delta_valor": "5.000,01",
          "natureza": "reajuste", "data_base": "2023-04"}
    ret = {**ta, "chave": "ta-02-ret", "corrige": "ta-02", "data": "2026-11-20", "delta_valor": "500,01"}
    ret2 = {**ret, "chave": "ta-02-ret2", "corrige": "ta-02-ret", "data": "2026-05-18"}

    def contam(*insts):
        cad = ca.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": list(insts)}]))
        return [a for a in cad["avisos"] if "os dois contam" in a]
    assert contam(ta, ret, ret2) == []

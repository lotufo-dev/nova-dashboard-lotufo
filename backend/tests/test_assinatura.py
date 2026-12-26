"""Conferencia do PDF assinado (spec §6): paginas batem, extras so' certificado, carimbo em todas."""
from app import assinatura

G1 = "7E965481-0A1B-4C2D-8E9F-0123456789AB"
G2 = "C923C2B0-1111-2222-3333-444455556666"
MONTADO = ["CT/301/LT/2026 Cuiabá 16 de setembro Ref.: Contrato 099/2024 23ª Medição", "NOTA FISCAL 2311 valor 1.234,56", ""]


def _carimbar(paginas, guid=G1):
    return [f"Docusign Envelope ID: {guid}\n{t}" for t in paginas]


def test_assinado_certo_passa():
    r = assinatura.conferir(MONTADO, _carimbar(MONTADO))
    assert r["ok"] and r["envelope"] == G1 and r["avisos"] == []


def test_pdf_nao_assinado_e_pego():
    r = assinatura.conferir(MONTADO, MONTADO)
    assert not r["ok"] and [a["codigo"] for a in r["avisos"]] == ["nao_assinado"]


def test_pagina_trocada_e_pega():
    trocado = _carimbar([MONTADO[0], "OUTRA COISA COMPLETAMENTE DIFERENTE", ""])
    r = assinatura.conferir(MONTADO, trocado)
    assert any(a["codigo"] == "pagina_diferente" and "2" in a["mensagem"] for a in r["avisos"])


def test_certificado_no_fim_e_aceito_e_pagina_extra_qualquer_nao():
    cert = "Certificado de Conclusão\nIdentificação de envelope: " + G1
    r = assinatura.conferir(MONTADO, _carimbar(MONTADO) + [cert])
    assert r["ok"] and r["certificado"] == 1
    r = assinatura.conferir(MONTADO, _carimbar(MONTADO) + ["pagina solta"])
    assert [a["codigo"] for a in r["avisos"]] == ["paginas_extras"]


def test_pdfs_reais_do_docusign():
    """Textos por pagina de tres PDFs reais (tarefa 5.11): o CT-291 da Cavalaria (montado x assinado; paginas
    de planilha com o carimbo no fim do texto), o CT-073 da MT-388 (4 paginas + 4 de certificado, so' a
    primeira com o titulo) e o CT-286 da Orla, protocolado sem assinatura."""
    import json
    import pathlib
    fix = pathlib.Path(__file__).parent / "fixtures" / "assinatura"
    cav = json.loads((fix / "cavalaria-ct291.json").read_text(encoding="utf-8"))
    assert assinatura.conferir(cav["montado"], cav["assinado"])["ok"]
    trocado = cav["assinado"][:3] + [cav["assinado"][5]] + cav["assinado"][4:]
    assert [a["codigo"] for a in assinatura.conferir(cav["montado"], trocado)["avisos"]] == ["pagina_diferente"]
    ct073 = json.loads((fix / "mt388-ct073.json").read_text(encoding="utf-8"))["assinado"]
    r = assinatura.conferir([assinatura._ENVELOPE.sub("", t) for t in ct073[:4]], ct073)
    assert r["ok"] and r["certificado"] == 4
    ct286 = json.loads((fix / "orla-ct286.json").read_text(encoding="utf-8"))["assinado"]
    assert [a["codigo"] for a in assinatura.conferir(ct286, ct286)["avisos"]] == ["nao_assinado"]


def test_envelopes_diferentes_e_paginas_a_menos():
    misturado = _carimbar(MONTADO[:2]) + _carimbar(MONTADO[2:], G2)
    assert "envelopes_diferentes" in [a["codigo"] for a in assinatura.conferir(MONTADO, misturado)["avisos"]]
    assert "paginas_a_menos" in [a["codigo"] for a in assinatura.conferir(MONTADO, _carimbar(MONTADO[:2]))["avisos"]]


def test_bloco_da_assinatura_sai_e_o_texto_dos_assinados_reais_fica():
    """Issue #519: o rotulo, o nome e o codigo que a assinatura do DocuSign poe na pagina saem; nos assinados reais das
    fixtures (carimbo no fim, sem esse bloco no texto) nada muda."""
    import json
    import pathlib
    for rotulo in ("DocuSigned by:", "Assinado por:"):
        t = f"{rotulo}\nAssinante Exemplo\n4C6B1A2D3E4F4A5B...\nApostilamento nº 001/2025"
        assert assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) == "APOSTILAMENTONO0012025"
    for t in ("Signed by:\n\nAssinante Exemplo\n\n4c6b1a2d3e4f4a5b...\nApostilamento",   # linha em branco, minuscula
              "4C6B1A2D3E4F4A5B...\nDocuSigned by:\nApostilamento",                   # codigo antes, sem nome
              "DocuSigned by: Assinante Exemplo\n4C6B1A2D3E4F4A5B…\nApostilamento"):
        assert assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) == "APOSTILAMENTO"
    for t in ("4C6B1A2D3E4F4A5B...\nDocuSigned by:\nAssinante Exemplo\nApostilamento",    # codigo, rotulo, nome
              "DocuSigned by: Assinante Exemplo 4C6B1A2D3E4F4A5B...\nApostilamento"):     # tudo na mesma linha
        assert assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) == "APOSTILAMENTO"
    # gate Sol da PR #549: linha da carta intercalada entre o rotulo e o codigo nunca sai
    t = "Assinado por:\nTermo de Apostilamento nº 001/2025/03/02\n4C6B1A2D3E4F4A5B..."
    assert assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) == "TERMODEAPOSTILAMENTONO001202503 02".replace(" ", "")
    # gate Sol, rodada 2: pedaco da frase do termo (conjugado ou no plural) entre rotulo e codigo tambem fica
    for meio in ("está apostilado no", "das competências"):
        t = f"Assinado por:\n{meio}\n4C6B1A2D3E4F4A5B..."
        assert assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) == assinatura._plano(meio)
    # sem o codigo logo abaixo, a linha seguinte e' texto da carta e fica
    assert assinatura._plano(assinatura.sem_bloco_de_assinatura("Termo de\nAssinado por:\nApostilamento nº 1")) == \
        "TERMODEAPOSTILAMENTONO1"
    fix = pathlib.Path(__file__).parent / "fixtures" / "assinatura"
    for nome in ("cavalaria-ct291.json", "mt388-ct073.json", "orla-ct286.json"):
        for t in json.loads((fix / nome).read_text(encoding="utf-8"))["assinado"]:
            assert assinatura.sem_bloco_de_assinatura(t) == t


CARTA = "CONSTRUTORA ALFA LTDA\nAvenida das Palmeiras, 100 – Cuiabá/MT\nCNPJ: 00.000.000/0001-00\n\nCT/301/LT/2026\nCuiabá/MT, 16 de dezembro de 2026.\nRef.: Contrato 099/2024/MTPAR Complexo Cultural\n" \
        "Asst.: 26ª Medição contratual. A LOTUFO encaminha os arquivos da medição para análise e pagamento."
CERT_A = "CERTIDAO NEGATIVA DE DEBITOS TRABALHISTAS empresa exemplo emitida em 01/12/2026 validade 180 dias codigo AAAA"
CERT_B = "CERTIFICADO DE REGULARIDADE DO FGTS CRF empresa exemplo inscricao 00.000.000/0001-00 validade 30/12/2026"


def _mensagens(r):
    return {a["codigo"]: a["mensagem"] for a in r["avisos"]}


def test_divergente_diz_o_motivo_de_cada_pagina_e_trata_a_ordem_trocada_a_parte():
    """Issue #1090: a carta com outra data e outro texto, as certidoes em ordem trocada e outra emissao da certidao."""
    montado = [CARTA, "NOTA FISCAL 2311 valor 1.234,56", CERT_A, CERT_B, "PLANILHA DA MEDICAO item 1 item 2 item 3"]
    carta_outra = CARTA.replace("16 de dezembro", "10 de dezembro").replace(
        "A LOTUFO encaminha os arquivos da medição para análise e pagamento.",
        "Vimos apresentar a medição do período, com nota e certidões, e pedir o pagamento.")
    outra_emissao = CERT_A.replace("01/12/2026", "15/12/2026").replace("AAAA", "BBBB") + " controle 9F8E7D6C5B4A"
    assinado = _carimbar([carta_outra, montado[1], CERT_B, CERT_A, "UM DOCUMENTO QUALQUER SEM RELACAO NENHUMA"])
    m = _mensagens(assinatura.conferir(montado, assinado))
    assert m["ordem_trocada"] == ("Páginas 3, 4 do assinado têm o mesmo conteúdo do montado em outra ordem: a 3 do "
                                  "assinado é a 4 do montado; a 4 do assinado é a 3 do montado.")
    assert m["pagina_diferente"].startswith("Páginas 1, 5 do assinado não batem com o pacote montado: a 1 é o mesmo "
                                            "documento com outro texto (data 10 de dezembro de 2026 no assinado; 16 "
                                            "de dezembro de 2026 no montado); a 5 é outro documento.")
    assert "oficio_diferente" not in m
    r = assinatura.conferir([CARTA, CERT_A], _carimbar([CARTA, outra_emissao]))
    assert _mensagens(r)["pagina_diferente"] == ("Página 2 do assinado não bate com o pacote montado: a 2 é o mesmo "
                                                 "documento com outro texto (data 15/12/2026 no assinado; 01/12/2026 "
                                                 "no montado).")


def test_carta_de_outro_oficio_e_apontada():
    """Issue #1090: a carta do reajuste solta na caixa da medicao diz que o oficio e' outro."""
    reajuste = CARTA.replace("CT/301", "CT/302").replace("26ª Medição", "Reajuste da 26ª Medição")
    m = _mensagens(assinatura.conferir([CARTA], _carimbar([reajuste])))
    assert m["oficio_diferente"] == "A carta assinada é do ofício CT/302/LT/2026; este envio é do ofício CT/301/LT/2026."
    sem = _mensagens(assinatura.conferir([CARTA], _carimbar(["Carta sem numero nenhum de oficio, só texto corrido."])))
    assert sem["oficio_diferente"] == "A carta assinada não traz o nº do ofício deste envio (CT/301/LT/2026)."
    assert assinatura.conferir([CARTA], _carimbar([CARTA]))["ok"]
    assert assinatura.conferir(MONTADO, _carimbar(MONTADO))["ok"]          # 1a linha sem forma de oficio: nada


def test_oficio_da_carta_montada_pelo_sistema_e_lido_abaixo_do_timbre():
    """Segunda revisao da #1090: na carta real o timbre vem antes do numero (fixture da Cavalaria, CT/291)."""
    import json
    import pathlib
    cav = json.loads((pathlib.Path(__file__).parent / "fixtures" / "assinatura" / "cavalaria-ct291.json")
                     .read_text(encoding="utf-8"))
    assert assinatura._oficio_no_topo(cav["montado"][0]) == "CT/291/LT/2026"
    assert "oficio_diferente" not in _mensagens(assinatura.conferir(cav["montado"], cav["assinado"]))
    outra = [cav["assinado"][0].replace("CT/291/LT/2026", "CT/292/LT/2026")] + cav["assinado"][1:]
    assert _mensagens(assinatura.conferir(cav["montado"], outra))["oficio_diferente"] == (
        "A carta assinada é do ofício CT/292/LT/2026; este envio é do ofício CT/291/LT/2026.")
    assert assinatura._oficio_no_topo("Timbre\nCARTA Nº 012/2026\nCuiabá") == "CARTA Nº 012/2026"
    assert assinatura._outro_oficio("CARTA Nº 048/2026", "Timbre\nCARTA N° 048/2026\nCuiabá") is None
    assert assinatura._outro_oficio("CARTA Nº 048/2026", "Timbre\nCARTA N° 049/2026\nCuiabá") == "CARTA N° 049/2026"


def test_assinado_de_outro_pacote_inteiro_nao_multiplica_as_contas(monkeypatch):
    """Segunda revisao da #1090: a busca da ordem trocada nao pode comparar cada pagina com todas pela conta inteira
    do difflib (50 paginas de outro pacote levavam minutos). Conta as contas: uma por pagina, mais o teto."""
    import random
    rnd = random.Random(7)
    pagina = lambda: " ".join("".join(rnd.choice("ABCDEFGHIJ0123456789") for _ in range(8)) for _ in range(60))
    montado = [pagina() for _ in range(30)]
    contas = []
    original = assinatura._bate
    monkeypatch.setattr(assinatura, "_bate", lambda m, s: contas.append(1) or original(m, s))
    r = assinatura.conferir(montado, _carimbar([pagina() for _ in range(30)]))
    assert len(contas) <= 30 + assinatura.TETO_COMPARACOES
    assert "pagina_diferente" in _mensagens(r) and "ordem_trocada" not in _mensagens(r)
    contas.clear()
    trocado = montado[:]                                   # a ordem trocada de verdade continua achada
    trocado[3], trocado[7] = trocado[7], trocado[3]
    assert "a 4 do assinado é a 8 do montado" in _mensagens(assinatura.conferir(montado, _carimbar(trocado)))["ordem_trocada"]


def _certidao(emissao: str, validade: str, codigo: str) -> str:
    return ("CERTIDAO NEGATIVA DE DEBITOS RELATIVOS AOS TRIBUTOS FEDERAIS E A DIVIDA ATIVA DA UNIAO. Nome: CONSTRUTORA "
            "ALFA LTDA. Ressalvado o direito de a Fazenda Nacional cobrar e inscrever quaisquer dividas que vierem a ser "
            "apuradas, e certificado que nao constam pendencias em seu nome, relativas a creditos tributarios. Esta "
            "certidao e valida para o estabelecimento matriz e suas filiais. A aceitacao desta certidao esta condicionada "
            "a verificacao de sua autenticidade na Internet. Certidao emitida gratuitamente. "
            f"Emitida as 10:21:33 do dia {emissao}. Valida ate {validade}. Codigo de controle: {codigo}.")


def test_outra_emissao_da_certidao_e_outro_valor_na_planilha_sao_apontados():
    """A pagina que so' muda em numeros passa dos 90% de semelhanca: quem acusa e' o numero que falta."""
    antiga, nova = _certidao("10/06/2026", "07/12/2026", "1A2B.3C4D"), _certidao("24/12/2026", "22/06/2027", "9F8E.7D6C")
    linhas = "\n".join(f"{i}.1 SERVICO DE EXEMPLO M3 100,00 200,00" for i in range(1, 30))
    p1, p2 = f"PLANILHA\n{linhas}\nTOTAL R$ 112.345,67", f"PLANILHA\n{linhas}\nTOTAL R$ 12.345,67"
    assert assinatura._bate(assinatura._plano(nova), assinatura._plano(antiga)) >= assinatura.LIMIAR
    m = _mensagens(assinatura.conferir([CARTA, nova, p2], _carimbar([CARTA, antiga, p1])))
    assert m == {"pagina_diferente": (
        "Páginas 2, 3 do assinado não batem com o pacote montado: a 2 é o mesmo documento com outro texto (data "
        "10/06/2026 no assinado; 24/12/2026 no montado); a 3 é o mesmo documento com outro texto (12.345,67 do montado "
        "não está no assinado).")}
    assert assinatura.conferir([CARTA, nova, p2], _carimbar([CARTA, nova, p2]))["ok"]
    # a certidao de duas empresas, quase igual, em ordem trocada: e' a ordem, nao outro documento
    assert list(_mensagens(assinatura.conferir([CARTA, nova, antiga], _carimbar([CARTA, antiga, nova])))) == ["ordem_trocada"]


def test_folha_cortada_pelo_leitor_nao_acusa_numero_no_assinado_certo():
    """A folha com mais letras que o teto do leitor chega so' com o comeco e o fim, e o carimbo muda o ponto do corte:
    os numeros de perto dele ficam de fora de um dos lados. A folha inteira segue com a conferencia dos numeros."""
    from app import leitura_pdf

    class Pagina:
        def __init__(self, texto):
            self.extract_text = lambda: texto

    def folha(linhas: int, total: str) -> str:
        return "\n".join(f"{i}.1 SERVICO M3 {i * 7919 % 99991},{i % 100:02d}" for i in range(1, linhas)) + f"\nTOTAL {total}"

    def lidas(texto: str) -> tuple[list[str], list[str]]:
        return ([CARTA, leitura_pdf._texto_da_pagina(Pagina(texto))],
                _carimbar([CARTA]) + [leitura_pdf._texto_da_pagina(Pagina(_carimbar([texto])[0]))])
    grande = folha(1200, "12.345,67")
    montado, assinado = lidas(grande)
    assert len(grande) > leitura_pdf.TETO_CARACTERES_PAGINA
    so_do_montado = set(montado[1].split()) - set(assinado[1].split())
    assert any("," in x for x in so_do_montado)          # o corte tirou numeros do assinado certo
    assert assinatura.conferir(montado, assinado)["ok"]
    # a folha que so' passa do teto com o carimbo
    justa = folha(1200, "12.345,67")[-(leitura_pdf.TETO_CARACTERES_PAGINA - 10):]
    assert assinatura.conferir(*lidas(justa))["ok"]
    pequena = folha(300, "12.345,67")
    assert not assinatura.conferir([CARTA, pequena], _carimbar([CARTA, folha(300, "112.345,67")]))["ok"]


def test_espaco_e_quebra_que_o_docusign_muda_nao_acusam_numero():
    montado = "PLANILHA DA MEDICAO item 1 item 2 item 3 total R$ 12.345,67 em 24/12/2026"
    for assinado in (montado.replace("12.345,67", "12.345 ,67"), montado.replace("24/12/2026", "24/12/\n2026"),
                     montado.replace(" ", "\n")):
        assert assinatura.conferir([montado], _carimbar([assinado]))["ok"], assinado

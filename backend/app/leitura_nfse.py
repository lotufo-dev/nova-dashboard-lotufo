"""Leitor deterministico da NFS-e da Lotufo (spec §7.1). Puro: texto -> campos, sem banco nem arquivo.

Leiaute `cuiaba` = Prefeitura de Cuiaba / ISSNet online (serve tambem a Varzea Grande, que sai pelo
mesmo portal). Regras herdadas do leitor da FRC da dashboard antiga e conferidas em cinco notas
reais (tests/fixtures/nfse): INSS e' `Vl. CP Retido`; o numero vem SEMPRE do conteudo; lixo em
moeda e' None, nunca zero; totais impressos (retencao, CBS, IBS, liquido) sao lidos e conferidos
contra as parcelas -- diferenca vira aviso, nao recusa.

Leiaute `danfse` = DANFSe v2.0 do emissor nacional (notas de Cuiaba a partir de 09/2026; amostra:
nota 3106 da MT-402, tests/fixtures/nfse/3106-mt402-danfse.txt). Lido sobre o texto com os espacos
e quebras de linha NORMALIZADOS (o extrator pode por rotulo e valor na mesma linha ou em linhas
diferentes); o numero e o CNPJ do prestador sao conferidos contra a chave de acesso de 50 digitos.
O DANFSe sai de dois geradores, e o leitor aceita os dois: o do municipio ("Ambiente Gerador: 1", rotulos
"... DA NFS-E") e o do proprio emissor nacional ("Ambiente Gerador: 2", rotulos "... DA NFS-e", o canhoto
"DATA CIENTIFICAÇÃO ... N° NFS-e / CHAVE NFS-e" na frente do cabecalho, "Valor Total Apurado - CBS"). Nada
depende da ORDEM dos quadros no texto: cada campo e' o valor colado ao proprio rotulo, o quadro do prestador e
o do tomador vao do titulo ate' o proximo titulo, seja qual for, e os rotulos sao procurados fora do texto livre
(descricao do servico e informacoes complementares). Rotulo que aparece com dois valores diferentes, ou duas
chaves de acesso no mesmo PDF, e' leitura ambigua: o campo nao e' proposto e a nota vai para a fila humana.

Leiaute `centi` = NFS-e da Prefeitura de Tangara da Serra emitida pelo sistema da Centi Solucoes (as notas
da Guaxe, consorciada do Integra BRT, para a FRC; amostra: nota 20260000812 da 11a medicao,
tests/fixtures/nfse/2026812-integra-beta-vg.txt). INSS e IR vem da linha "RETENÇÕES FEDERAIS"; o ISS e' o
"ISS Retido pelo Tomador" do demonstrativo (a FRC soma retencoes); o numero e o CNPJ sao conferidos contra
a chave de acesso nacional, como no DANFSe.
Outro leiaute e' recusado com motivo: a pessoa digita numero, data e valor.
"""
import re

_MOEDA = re.compile(r"R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})")
_DATA = re.compile(r"(\d{2})/(\d{2})/(\d{4})")
_CNPJ = re.compile(r"(\d{2})\.?(\d{3})\.?(\d{3})/?(\d{4})-?(\d{2})")

MAIS_DE_UMA = re.compile(r"^campos-ausentes:.*\b(?:numero|chave_de_acesso)\b")      # o motivo do PDF com duas notas
CAMPOS_OBRIGATORIOS = ("numero", "emissao", "prestador_cnpj", "valor_centavos")


def centavos(texto) -> int | None:
    """'R$4.075.275,90' | 'R$ 1.234,56' | '1.234,56' -> centavos. '-', vazio ou lixo -> None."""
    if texto is None:
        return None
    m = re.search(r"(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})\b", str(texto))
    if not m:
        return None
    return int(m.group(1).replace(".", "")) * 100 + int(m.group(2))


def _iso(m) -> str:
    d, mes, a = m.groups()
    return f"{a}-{mes}-{d}"


def _apos(rotulo: str, texto: str, padrao: str, flags=0):
    """Primeiro `padrao` DEPOIS de `rotulo` (comparacao literal do rotulo, com acento)."""
    i = texto.find(rotulo)
    if i < 0:
        return None
    return re.search(padrao, texto[i + len(rotulo):], flags)


def _moeda_apos(rotulo: str, texto: str) -> int | None:
    m = _apos(rotulo, texto, r"^\s*(R\$\s*[\d\.]+,\d{2}|-)")
    return centavos(m.group(1)) if m else None


def _leiautes(texto: str) -> list[str]:
    """Os modelos de nota cujas marcas estao no texto. Mais de um: o PDF junta notas de modelos diferentes (a da empresa e
    a da consorciada)."""
    plano = re.sub(r"\s+", " ", texto)
    achados = []
    if "Número da Nota Fiscal" in texto and ("Vl. do Serviço" in texto or "ISSQN" in texto):
        achados.append("cuiaba")
    if "Documento Auxiliar da NFS-e" in plano and re.search(r"CHAVE DE ACESSO DA NFS-[Ee]", plano):
        achados.append("danfse")
    # A Guaxe trocou o quadro "RETENÇÕES FEDERAIS" por "TRIBUTAÇÃO FEDERAL" a partir da 15ª do Integra (09/10/2026)
    if "Centi Soluções" in plano and ("RETENÇÕES FEDERAIS" in plano or "TRIBUTAÇÃO FEDERAL" in plano) \
            and "Número da Nota" in plano:
        achados.append("centi")
    return achados


def _descricao(n: dict, desc: str) -> None:
    """Natureza, numero da medicao, periodo e competencia a partir da descricao do servico (maiusculas,
    espacos normalizados). Igual nos dois leiautes: o texto e' o que a Lotufo escreve na nota."""
    if re.search(r"REAJUST", desc):            # REAJUSTE DA / REAJUSTAMENTO / REAJUSTE REFERENTE
        n["natureza"] = "reajuste"
    # "EXECUÇÃO DE PROJETO DAS OBRAS" e' execucao de obra (Estacoes BRT, com INSS), nao projeto (#564)
    elif re.search(r"ELABORAÇÃO DE PROJETO|EXECUÇÃO DE PROJETO(?! DAS OBRAS)|(?<!EXECUÇÃO )DE PROJETO DAS OBRAS",
                   desc):
        n["natureza"] = "projeto"
    else:
        n["natureza"] = "medicao"
    m = re.search(r"(\d{1,3})\s*[ªº°]\s*MEDI", desc)
    n["numero_medicao"] = int(m.group(1)) if m else None
    m = re.search(r"PERÍODO DE (\d{2}/\d{2}/\d{4}) A (\d{2}/\d{2}/\d{4})", desc)
    n["periodo"] = None
    if m:
        ini, fim = _iso(_DATA.search(m.group(1))), _iso(_DATA.search(m.group(2)))
        if fim >= ini:
            n["periodo"] = (ini, fim)
    n["competencia"] = (n["periodo"][0][:7] if n["periodo"] else (n["emissao"][:7] if n["emissao"] else None))


def _autoconferir(n: dict) -> None:
    partes = [n["iss_centavos"], n["inss_centavos"], n["irrf_centavos"]]
    if n["retencao_total_centavos"] is not None and all(p is not None for p in partes) \
            and sum(partes) != n["retencao_total_centavos"]:
        n["avisos"].append("ISS + INSS + IRRF não fecham com a retenção total impressa na nota")
    if None not in (n["valor_centavos"], n["retencao_total_centavos"], n["liquido_centavos"]) \
            and n["valor_centavos"] - n["retencao_total_centavos"] != n["liquido_centavos"]:
        n["avisos"].append("bruto menos retenção não fecha com o líquido impresso na nota")


def _numero_unico(n: dict, padrao: str, texto: str) -> None:
    """Duas notas no mesmo PDF: nenhuma e' proposta (como no DANFSe), para a segunda nao seguir calada com a primeira. A
    segunda via repete o mesmo numero e continua valendo."""
    if len({int(x) for x in re.findall(padrao, texto)}) > 1:
        n["numero"], n["ambiguos"] = None, ["numero"]


def _cuiaba(texto: str) -> dict:
    n: dict = {"leiaute": "cuiaba", "avisos": []}
    m = _apos("Número da Nota Fiscal", texto, r"(\d+)")
    n["numero"] = int(m.group(1)) if m and int(m.group(1)) > 0 else None
    _numero_unico(n, r"Número da Nota Fiscal\s*\n\s*(\d+)", texto)
    m = _apos("Data de Geração da NFS-e", texto, r"\d{2}/\d{2}/\d{4}")
    n["emissao"] = _iso(_DATA.search(m.group(0))) if m else None

    i_tom = texto.find("IDENTIFICAÇÃO DO TOMADOR")
    prest, tom = (texto[:i_tom], texto[i_tom:]) if i_tom > 0 else (texto, "")
    for chave, trecho in (("prestador", prest), ("tomador", tom)):
        m = _apos("CNPJ/CPF/NIF:", trecho, r"\s*([\d\./-]{14,18})")
        c = _CNPJ.search(m.group(1)) if m else None
        n[f"{chave}_cnpj"] = "".join(c.groups()) if c else None
        m = _apos("Nome/Razão Social:", trecho, r"\s*([^\n]+)")
        n[f"{chave}_nome"] = m.group(1).strip() if m else None

    m = _apos("Local da Prestação:", texto, r"\s*([^\n]+?)\s+-\s+MT\b")
    n["municipio"] = m.group(1).strip() if m else None
    n["valor_centavos"] = _moeda_apos("Vl. do Serviço:", texto)
    n["iss_centavos"] = _moeda_apos("Vl. ISSQN:", texto)
    n["irrf_centavos"] = _moeda_apos("Vl. IRRF:", texto)
    n["inss_centavos"] = _moeda_apos("Vl. CP Retido:", texto)

    # Totais impressos: depois de "Total de Retenção ... IBS/CBS" vem 5 valores (retencao, CBS, IBS, liquido, total da
    # nota), na linha de baixo ou na mesma: onde a linha quebra depende da versao do extrator e do desalinho das celulas.
    m = _apos("Total de Retenção", texto, r"IBS/CBS\s*([^\n]+)")
    tot = [centavos(x) for x in _MOEDA.findall(m.group(1))] if m else []
    n["retencao_total_centavos"], n["cbs_centavos"], n["ibs_centavos"], n["liquido_centavos"] = (
        (tot + [None] * 4)[:4])

    desc = ""
    m = _apos("Descrição do Serviço:", texto, r"([\s\S]*?)(?:\nIMPOSTO SOBRE SERVIÇO|\Z)")
    if m:
        desc = re.sub(r"\s+", " ", m.group(1)).upper()
    _descricao(n, desc)
    _autoconferir(n)
    return n


_VALOR = r"\s*(R\$\s*[\d\.]+,\d{2}|-)"
_NFSE = r"NFS-[Ee]"      # o gerador do municipio imprime "NFS-E"; o do emissor nacional, "NFS-e"
# Titulos dos quadros do DANFSe. Um quadro vai do proprio titulo ate' o proximo titulo que aparecer no texto,
# qualquer que seja: assim a leitura nao depende da ordem em que o extrator devolve os quadros.
_DANFSE_TITULOS = re.compile(
    r"DANFSe v\d|DATA CIENTIFICAÇÃO|CHAVE DE ACESSO DA " + _NFSE + r"|PRESTADOR / FORNECEDOR|TOMADOR / ADQUIRENTE"
    r"|(?:O )?DESTINATÁRIO (?:DA OPERAÇÃO|É O PRÓPRIO)|INTERMEDIÁRI?O DA OPERAÇÃO|SERVIÇO PRESTADO"
    r"|TRIBUTAÇÃO MUNICIPAL|TRIBUTAÇÃO FEDERAL|TRIBUTAÇÃO IBS ?/ ?CBS|VALOR TOTAL DA " + _NFSE
    + r"|INFORMAÇÕES COMPLEMENTARES")


def _danfse_quadro(plano: str, inicio: str) -> tuple[int, int] | None:
    """(inicio, fim) do quadro que comeca em `inicio` (regex) e acaba no proximo titulo, ou None."""
    m = re.search(inicio, plano)
    if m is None:
        return None
    prox = _DANFSE_TITULOS.search(plano, m.end())
    return m.start(), (prox.start() if prox else len(plano))


def _danfse_unico(padrao: str, texto: str, campo: str, ambiguos: list) -> str | None:
    """O valor colado ao rotulo (grupo 1 de `padrao`). O mesmo rotulo com valores DIFERENTES (duas notas no
    mesmo PDF, texto embaralhado) nao e' proposto: devolve None e anota o campo em `ambiguos`."""
    achados = {re.sub(r"\s+", "", v) for v in re.findall(padrao, texto)}
    if len(achados) > 1:
        ambiguos.append(campo)
        return None
    return achados.pop() if achados else None


def _danfse(texto: str) -> dict:
    n: dict = {"leiaute": "danfse", "avisos": []}
    ambiguos: list[str] = []
    plano = re.sub(r"\s+", " ", texto)
    # Rotulos so' fora do texto livre: a descricao e as informacoes complementares citam valores e tributos
    # ("VALOR IRRF ... R$ ...") e nao podem ser lidas como campo.
    q_desc = _danfse_quadro(plano, r"Descrição do Serviço")
    q_info = _danfse_quadro(plano, r"INFORMAÇÕES COMPLEMENTARES")
    campos = plano
    for q in sorted((q for q in (q_desc, q_info) if q), reverse=True):
        campos = campos[:q[0]] + " " + campos[q[1]:]

    # Chave de acesso: municipio(7) ambiente(1) tipo de inscricao(1) CNPJ(14) numero(13) AAMM(4) codigo(9) DV(1).
    # Vale qualquer sequencia isolada de 50 digitos fora do texto livre (a do quadro e a do canhoto; as informacoes
    # complementares trazem a chave da nota SUBSTITUIDA, "NFS-e Subst.: ..."): duas diferentes sao duas notas.
    chaves = set(re.findall(r"(?<!\d)\d{50}(?!\d)", campos))
    if len(chaves) > 1:
        ambiguos.append("chave_de_acesso")
    chave = chaves.pop() if len(chaves) == 1 else None
    numero_chave = int(chave[23:36]) if chave else None
    cnpj_chave = chave[9:23] if chave else None

    def unico(padrao, campo):
        return _danfse_unico(padrao, campos, campo, ambiguos)

    def moeda(rotulo, campo):
        return centavos(unico(rotulo + _VALOR, campo))

    v = unico(r"NÚMERO DA " + _NFSE + r"\s*(\d+)\b", "numero")
    n["numero"] = int(v) if v and int(v) > 0 else (numero_chave or None)
    if numero_chave and n["numero"] and numero_chave != n["numero"]:
        n["avisos"].append("número da nota não confere com a chave de acesso")
    v = unico(r"DATA E HORA DA EMISSÃO DA " + _NFSE + r"\s*(\d{2}/\d{2}/\d{4})", "emissao")
    n["emissao"] = _iso(_DATA.search(v)) if v else None
    # "NFS-e Cancelada por Substituição"; a nota nova diz "NFS-e de Substituição Gerada"
    n["cancelada"] = re.search(r"SITUAÇÃO DA " + _NFSE + r"\s*(?:" + _NFSE + r"\s*)?(?:cancelada|substitu[ií]da)\b", campos,
                               re.IGNORECASE) is not None
    n["serie_dps"] = unico(r"SÉRIE DA DPS\s*(\d+)\b", "serie_dps")

    for parte, titulo in (("prestador", "PRESTADOR / FORNECEDOR"), ("tomador", "TOMADOR / ADQUIRENTE")):
        # o titulo do quadro vem colado ao primeiro rotulo dele; "TOMADOR/ADQUIRENTE" solto no texto nao e' o quadro
        q = _danfse_quadro(campos, titulo + r"\s+CNPJ / CPF / NIF")
        trecho = campos[q[0]:q[1]] if q else ""
        m = re.search(r"CNPJ / CPF / NIF\s*([\d\./-]{14,18})", trecho)
        c = _CNPJ.search(m.group(1)) if m else None
        n[f"{parte}_cnpj"] = "".join(c.groups()) if c else None
        m = re.search(r"Nome / Nome Empresarial\s*(.+?)\s+Município / Sigla UF", trecho)
        n[f"{parte}_nome"] = m.group(1).strip() if m else None
    if n["prestador_cnpj"] is None:
        n["prestador_cnpj"] = cnpj_chave
    elif cnpj_chave and cnpj_chave != n["prestador_cnpj"]:
        n["avisos"].append("CNPJ do prestador não confere com a chave de acesso")
    if n["tomador_cnpj"] is None:
        # o DANFSe sempre imprime o tomador, e e' por ele que a nota e' conferida contra o orgao do contrato:
        # sem ele a nota nao e' proposta (o prestador tem a chave de acesso como segunda fonte; o tomador, nao)
        ambiguos.append("tomador_cnpj")

    m = re.search(r"Local da Prestação / Sigla UF / País\s*(.+?)\s*/\s*MT\b", campos)
    n["municipio"] = m.group(1).strip() if m else None
    n["valor_centavos"] = moeda(r"VALOR DA OPERAÇÃO / SERVIÇO", "valor_centavos")
    n["iss_centavos"] = moeda(r"ISSQN Apurado", "iss_centavos")
    n["irrf_centavos"] = moeda(r"\bIRRF", "irrf_centavos")
    n["inss_centavos"] = moeda(r"Contribuição Previdenciária\s*[–-]\s*Retida", "inss_centavos")
    n["retencao_total_centavos"] = moeda(r"Total das Retenções \(ISSQN / Federais\)", "retencao_total_centavos")
    n["liquido_centavos"] = moeda(r"VALOR LÍQUIDO DA " + _NFSE, "liquido_centavos")
    n["cbs_centavos"] = moeda(r"Valor Total Apura(?:ção|do)\s*[–-]\s*CBS", "cbs_centavos")
    n["ibs_centavos"] = moeda(r"Valor Total Apurado\s*[–-]\s*IBS", "ibs_centavos")

    desc = plano[q_desc[0]:q_desc[1]].removeprefix("Descrição do Serviço") if q_desc else ""
    _descricao(n, desc.strip().upper())
    _autoconferir(n)
    n["ambiguos"] = ambiguos
    return n


_NUM = r"\s*(\d{1,3}(?:\.\d{3})*,\d{2})"
_MINUSCULAS = ("da", "das", "de", "do", "dos", "e")


def _municipio_legivel(nome: str) -> str:
    """'VÁRZEA GRANDE' -> 'Várzea Grande' (o Centi imprime ora em maiusculas, ora nao)."""
    if not nome.isupper():
        return nome
    return " ".join(p if p in _MINUSCULAS else p.capitalize() for p in nome.lower().split())


def _centi(texto: str) -> dict:
    n: dict = {"leiaute": "centi", "avisos": []}
    m = re.search(r"Chave de acesso Nota Nacional:\s*(\d{50})", texto)
    chave = m.group(1) if m else None
    numero_chave = int(chave[23:36]) if chave else None      # mesma estrutura da chave do DANFSe
    cnpj_chave = chave[9:23] if chave else None

    m = re.search(r"Número da Nota\s*\n\s*(\d+)", texto)
    n["numero"] = int(m.group(1)) if m and int(m.group(1)) > 0 else None
    # o numero sozinho na linha e' o do cabecalho; o do comprovante de retencao, na segunda via, vem colado ao texto
    _numero_unico(n, r"Número da Nota\s*\n\s*(\d+)\s*\n", texto)
    if numero_chave and n["numero"] and numero_chave != n["numero"]:
        n["avisos"].append("número da nota não confere com a chave de acesso")
    m = re.search(r"(\d{2}/\d{2}/\d{4}) \d{2}:\d{2}:\d{2}", texto)      # "Data e Hora de Emissão"
    n["emissao"] = _iso(_DATA.search(m.group(1))) if m else None

    # O extrator cola o CNPJ no rotulo seguinte: "31.200.202/0001-00CNPJ:" (prestador) e
    # "31.300.101/0001-01CNPJ/CPF:" (tomador).
    m = re.search(r"([\d\./-]{18})CNPJ:\s", texto)
    c = _CNPJ.search(m.group(1)) if m else None
    n["prestador_cnpj"] = "".join(c.groups()) if c else cnpj_chave
    if cnpj_chave and n["prestador_cnpj"] != cnpj_chave:
        n["avisos"].append("CNPJ do prestador não confere com a chave de acesso")
    m = re.search(r"CNPJ/CPF:\s*\n([^\n]+)", texto)
    n["prestador_nome"] = m.group(1).strip() if m else None
    m = re.search(r"([\d\./-]{18})CNPJ/CPF:", texto)
    c = _CNPJ.search(m.group(1)) if m else None
    n["tomador_cnpj"] = "".join(c.groups()) if c else None
    n["tomador_nome"] = None

    m = re.search(r"Serviço prestado em\s*\n\s*(.+?)\s+-\s+MT\b", texto)
    n["municipio"] = _municipio_legivel(m.group(1).strip()) if m else None
    m = re.search(r"Valor dos Serviços" + _NUM + r"\s+Desconto", texto)
    n["valor_centavos"] = centavos(m.group(1)) if m else None

    # "RETENÇÕES FEDERAIS COFINS INSS IR CSLL PIS" e os cinco valores na linha de baixo
    m = re.search(r"RETENÇÕES FEDERAIS COFINS INSS IR CSLL\s*PIS" + _NUM * 5, texto)
    if m is None:
        # Modelo novo (09/10/2026): "TRIBUTAÇÃO FEDERAL COFINS - Débito Apuração Própria | Contrib. Previdenciária
        # - Retida | IRRF | Contribuições Sociais - Retidas | PIS - Débito Apuração Própria", mesma ordem
        # COFINS, INSS, IR, CSLL, PIS e os cinco valores depois do ultimo rotulo.
        m = re.search(r"TRIBUTAÇÃO FEDERAL\s*COFINS[\s\S]{0,300}?PIS\s*-\s*Débito Apuração Própria" + _NUM * 5, texto)
    federais = [centavos(x) for x in m.groups()] if m else [None] * 5
    n["inss_centavos"], n["irrf_centavos"] = federais[1], federais[2]
    # Demonstrativo: desconto incondicionado, retencoes federais, ISS retido pelo tomador e valor liquido
    m = re.search(r"Demonstrativo\s+Valor dos Serviços" + _NUM * 4, texto)
    desconto, ret_federais, iss_retido, liquido = ([centavos(x) for x in m.groups()] if m else [None] * 4)
    n["iss_centavos"] = iss_retido
    n["liquido_centavos"] = liquido
    n["retencao_total_centavos"] = (ret_federais + iss_retido
                                    if ret_federais is not None and iss_retido is not None else None)
    n["cbs_centavos"] = n["ibs_centavos"] = None          # o extrator embaralha a linha do IBS/CBS
    if None not in federais and ret_federais is not None and sum(federais) != ret_federais:
        n["avisos"].append("COFINS + INSS + IR + CSLL + PIS não fecham com as retenções federais da nota")
    if desconto:
        n["avisos"].append("nota com desconto incondicionado")

    m = re.search(r"Descrição:\s*([\s\S]*?)(?:\nMÃO DE OBRA|\nTOMADOR DE SERVIÇOS|\Z)", texto)
    _descricao(n, re.sub(r"\s+", " ", m.group(1)).upper() if m else "")
    _autoconferir(n)
    return n


def ler(texto: str) -> dict:
    """{ok, motivo, leiaute, ...campos}. `ok=False` com motivo `sem-texto`, `leiaute-desconhecido`,
    `sem-numero` (rascunho) ou `campos-ausentes:<lista>` (campo obrigatorio que nao foi achado e
    qualquer campo lido com dois valores diferentes, no DANFSe, ou dois numeros de nota nos outros, ou notas de
    modelos diferentes no mesmo PDF: leitura ambigua nao vira nota). O `numero` nessa lista e' sempre o do PDF com mais
    de uma nota (`MAIS_DE_UMA`)."""
    if not (texto or "").strip():
        return {"ok": False, "motivo": "sem-texto", "leiaute": None}
    leiautes = _leiautes(texto)
    if not leiautes:
        return {"ok": False, "motivo": "leiaute-desconhecido", "leiaute": None}
    leiaute = leiautes[0]
    if len(leiautes) > 1:
        return {"ok": False, "motivo": "campos-ausentes:numero", "leiaute": leiaute}
    n = {"cuiaba": _cuiaba, "danfse": _danfse, "centi": _centi}[leiaute](texto)
    ambiguos = n.pop("ambiguos", [])
    if n["numero"] is None and "numero" not in ambiguos:
        return {"ok": False, "motivo": "sem-numero", "leiaute": leiaute}
    faltando = [c for c in CAMPOS_OBRIGATORIOS if n.get(c) is None]
    faltando += [c for c in ambiguos if c not in faltando]
    if faltando:
        return {"ok": False, "motivo": "campos-ausentes:" + ",".join(faltando), "leiaute": leiaute}
    return {"ok": True, "motivo": None, **n}

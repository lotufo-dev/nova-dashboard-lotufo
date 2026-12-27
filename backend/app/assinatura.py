"""Conferencia do PDF assinado no DocuSign (spec 2026-09-21 §6), por AVISO. Bloco 5.

Tres regras, sobre o texto de cada pagina (o carimbo do DocuSign sai como texto extraivel):
(1) as N primeiras paginas do assinado batem com as N do pacote montado, ignorando o carimbo;
(2) paginas a mais no fim so' se forem o "Certificado de Conclusao" do DocuSign;
(3) todas as N paginas tem o carimbo "Docusign Envelope ID: <GUID>", o mesmo em todas.
Pega pagina trocada e, sobretudo, PDF que ainda nao foi assinado (o CT-286 da Orla foi protocolado
sem nenhuma pagina carimbada). Comparacao por semelhanca e nao por igualdade: o DocuSign reescreve o
PDF e o extrator devolve espacos e quebras diferentes. A semelhanca sozinha nao ve a outra emissao da certidao nem a
planilha com outro total (a pagina so' muda em numeros, 97% igual): por isso todo numero do montado tem de estar no
assinado (`_numeros_que_faltam`). E o assinado tem de trazer o codigo invisivel da montagem de agora
(`carta.marca_da_montagem`), que acusa a diferenca que o texto nao mostra: a pagina digitalizada, o nome trocado, o valor
tirado. O PDF montado antes de a carta levar o codigo confere so' pelo texto.
"""
import re
import unicodedata
from collections import Counter
from difflib import SequenceMatcher

from app import leitura_pdf, pdfs

LIMIAR = 0.90
_ENVELOPE = re.compile(r"DOCUSIGN\s+ENVELOPE\s+ID\s*:?\s*([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})",
                       re.IGNORECASE)
_CERTIFICADO = re.compile(r"CERTIFICADO\s+DE\s+CONCLUS|CERTIFICATE\s+OF\s+COMPLETION", re.IGNORECASE)


_MARCA = re.compile(r"#\s*mont-((?:[0-9a-f]\s*){32})#")
OUTRA_MONTAGEM = "O assinado não é o do PDF montado agora: anexe o assinado desta montagem."


def sem_marca(texto: str) -> str:
    return _MARCA.sub(" ", texto or "")


def _marcas(paginas: list[str]) -> set[str]:
    return {re.sub(r"\s", "", m) for t in paginas for m in _MARCA.findall(t or "")}


# O texto que a assinatura do DocuSign poe na pagina: o rotulo, o nome de quem assinou e o codigo (hex e "..."). A
# conferencia do termo (`protocolo._plano_sem_timbre`) o tira antes de juntar as paginas (issue #519). So' sai o que e'
# do widget: o rotulo, o codigo (linha so' de hex) e, colado a eles, uma linha com cara de nome proprio (so' letras,
# ate' 6 palavras, sem numero, "nº" ou palavra do oficio). Linha da carta intercalada fica (gate Sol da PR #549).
_ROTULO = re.compile(r"(?:(?:DOCU)?SIGNED\s+BY|ASSINADO\s+POR)\s*:", re.IGNORECASE)
_CODIGO_RE = r"(?=[0-9A-F]*[0-9])[0-9A-F]{12,}(?:\.{3}|…)?"
_CODIGO = re.compile(rf"(?<![0-9A-Z]){_CODIGO_RE}(?![0-9A-Z])", re.IGNORECASE)
_SO_CODIGO = re.compile(rf"^\s*{_CODIGO_RE}\s*$", re.IGNORECASE)
_NOME = re.compile(r"^[^\W\d_ºª][^\d_ºª/:;()]{1,79}$")
# radicais do oficio e da frase do termo: plural e conjugacao tambem nao contam como nome (gate Sol, rodada 2)
_DO_OFICIO = ("TERMO", "APOSTIL", "REAJUST", "COMPETENC", "MEDICA", "MEDICO", "CONTRAT", "OFICIO", "NOTA")


def _e_nome(linha: str) -> bool:
    t = linha.strip()
    if not _NOME.match(t) or len(t.split()) > 6:
        return False
    return not any(_plano(w).startswith(r) for w in t.split() for r in _DO_OFICIO)


def sem_bloco_de_assinatura(texto: str) -> str:
    linhas = (texto or "").split("\n")
    for i, linha in enumerate(linhas):
        m = _ROTULO.search(linha)
        if not m:
            continue
        resto = _CODIGO.sub(" ", linha[m.end():]).strip()       # tudo na mesma linha: rotulo, nome e codigo
        linhas[i] = linha[:m.start()] + ("" if not resto or _e_nome(resto) else " " + resto)
        nome = bool(resto)
        for passo in (-1, 1):                                     # codigo antes ou depois; nome colado ao bloco
            k = i + passo
            while 0 <= k < len(linhas) and abs(k - i) <= 3:
                if not linhas[k].strip():
                    k += passo
                    continue
                if _SO_CODIGO.match(linhas[k]):
                    linhas[k] = ""
                elif passo == 1 and not nome and _e_nome(linhas[k]) and not _ROTULO.search(linhas[k]):
                    linhas[k], nome = "", True
                else:
                    break
                k += passo
    return "\n".join("" if _SO_CODIGO.match(x) else x for x in linhas)


def _plano(texto: str) -> str:
    t = _ENVELOPE.sub(" ", sem_marca(texto))
    t = "".join(unicodedata.normalize("NFKD", c)[:1] for c in t)
    return re.sub(r"[^0-9A-Z]", "", t.upper())


def _lista(paginas: list[int]) -> str:
    return ", ".join(str(p) for p in paginas[:12]) + (" …" if len(paginas) > 12 else "")


def _paginas(paginas: list[int]) -> str:
    """"Página 3" ou "Páginas 1, 3, 4" (issue #1090: nada de "Página(s)")."""
    return ("Página " if len(paginas) == 1 else "Páginas ") + _lista(paginas)


def _bate(m: str, s: str) -> float:
    """A semelhanca entre duas paginas ja' no `_plano`; 1.0 quando as duas estao vazias."""
    if not m and not s:
        return 1.0
    if not m or not s:
        return 0.0
    return SequenceMatcher(None, m, s, autojunk=False).ratio()


_NUMERO = re.compile(r"\d[\d./,:-]*")


def _numeros_que_faltam(montado: str, assinado: str) -> list[str]:
    """Os numeros (data, valor, codigo) da pagina montada que a assinada nao traz, como estao impressos. Conta como
    faltando so' o que falta pelos dois jeitos de ler: numero a numero e, no texto sem espaco nem pontuacao (`_plano`),
    a sequencia de algarismos em que ele cai. Um espaco a mais que o extrator ponha no assinado nao acusa nada.
    A folha que o leitor cortou (`leitura_pdf._texto_da_pagina`: so' o comeco e o fim) fica de fora: o carimbo muda o
    ponto do corte, e o numero que falta no lido pode estar no arquivo. Dela, o codigo da montagem diz se e' a mesma."""
    if max(len(montado or ""), len(assinado or "")) > leitura_pdf.TETO_CARACTERES_PAGINA:
        return []
    def lidos(t: str) -> list[str]:
        return [x.rstrip("./,:-") for x in _NUMERO.findall(_ENVELOPE.sub(" ", sem_marca(t)))]
    so_digitos = lambda x: re.sub(r"\D", "", x)                                              # noqa: E731
    tem = Counter(so_digitos(x) for x in lidos(assinado))
    faltam = []
    for x in lidos(montado):
        if tem[so_digitos(x)] > 0:
            tem[so_digitos(x)] -= 1
        else:
            faltam.append(x)
    if not faltam or not Counter(re.findall(r"\d+", _plano(montado))) - Counter(re.findall(r"\d+", _plano(assinado))):
        return []
    return faltam


# Abaixo do LIMIAR, mas ainda o mesmo documento (outra emissao da certidao, a carta com outra data ou outro texto):
# a partir daqui a pagina e' "o mesmo documento com outro texto"; abaixo, "outro documento".
PARECIDA = 0.5
_DATA = re.compile(r"\b(\d{1,2}/\d{1,2}/\d{4}|\d{1,2}\s+de\s+[a-zç]+\s+de\s+\d{4})\b", re.IGNORECASE)
# o numero do oficio como a carta o imprime (`oficios.na_carta`): "CT/301/LT/2026" ou "CARTA Nº 301/2026"
_OFICIO = re.compile(r"(?<![0-9A-Z])(?:CT\s*/\s*\d{1,4}\s*/\s*[A-Z]{1,6}\s*/\s*\d{4}|CARTA\s+N\s*[º°O.]?\s*\d{1,4}\s*/\s*\d{4})"
                     r"(?![0-9])", re.IGNORECASE)
_LINHAS_DO_TOPO = 15            # o timbre vem antes: o oficio fica nas primeiras linhas, antes do corpo


def _datas(texto: str) -> list[str]:
    vistas: list[str] = []
    for m in _DATA.finditer(texto or ""):
        d = re.sub(r"\s+", " ", m.group(1))
        if d not in vistas:
            vistas.append(d)
    return vistas


def _motivo(i: int, montado: str, assinado: str, semelhanca: float, faltam: list[str]) -> str:
    if semelhanca < PARECIDA:
        return f"a {i} é outro documento"
    motivo = f"a {i} é o mesmo documento com outro texto"
    dm, da = _datas(montado), _datas(assinado)
    so_m, so_a = [d for d in dm if d not in da], [d for d in da if d not in dm]
    if so_m and so_a:
        motivo += f" (data {so_a[0]} no assinado; {so_m[0]} no montado)"
    elif faltam:
        motivo += f" ({faltam[0]} do montado não está no assinado)"
    return motivo


def _oficio_no_topo(pagina: str) -> str | None:
    topo = "\n".join((pagina or "").split("\n")[:_LINHAS_DO_TOPO])
    m = _OFICIO.search(topo)
    return re.sub(r"\s+", " ", re.sub(r"\s*/\s*", "/", m.group(0))).upper() if m else None


def _outro_oficio(oficio: str, pagina: str) -> str | None:
    """Issue #1090: a carta assinada de outro oficio (a do reajuste na caixa da medicao). None quando a 1a pagina do
    assinado traz o oficio deste envio; senao, o oficio que o topo dela traz, ou "" se nao traz nenhum."""
    if _plano(oficio) in _plano(pagina):
        return None
    topo = _oficio_no_topo(pagina)
    if topo and _chave_do_oficio(topo) == _chave_do_oficio(oficio):      # "Nº" x "N°": o mesmo oficio
        return None
    return topo or ""


def _chave_do_oficio(oficio: str) -> str:
    return _plano(re.sub(r"N\s*[º°O.]?\s*(?=\d)", "", oficio.upper()))


def _pedacos(t: str) -> set[str]:
    return {t[i:i + 5] for i in range(0, max(len(t) - 4, 1))}


# teto de contas inteiras do difflib na busca da ordem trocada: o que passa dele fica como pagina divergente
TETO_COMPARACOES = 40


def conferir(montado: list[str], assinado: list[str]) -> dict:
    n, a = len(montado), len(assinado)
    avisos = []
    comum = min(n, a)
    if a < n:
        avisos.append({"codigo": "paginas_a_menos",
                       "mensagem": f"O assinado tem {a} páginas; o pacote montado tem {n}."})
    oficio = _oficio_no_topo(montado[0]) if montado else None
    outro = _outro_oficio(oficio, assinado[0]) if oficio and a else None
    if outro is not None:
        avisos.append({"codigo": "oficio_diferente", "mensagem": (
            f"A carta assinada é do ofício {outro}; este envio é do ofício {oficio}." if outro else
            f"A carta assinada não traz o nº do ofício deste envio ({oficio}).")})
    elif (desta := _marcas(montado)) and not desta & _marcas(assinado):
        avisos.append({"codigo": "outra_montagem", "mensagem": OUTRA_MONTAGEM})
    planos_m = [_plano(t) for t in montado]
    planos_a = [_plano(t) for t in assinado[:comum]]
    semelhanca = [_bate(planos_m[i], planos_a[i]) for i in range(comum)]
    faltam = [_numeros_que_faltam(montado[i], assinado[i]) for i in range(comum)]
    diferentes = [i for i in range(comum) if semelhanca[i] < LIMIAR or faltam[i]]
    # issue #1090: a pagina do assinado que e' outra pagina do montado (mesmo conteudo, outra ordem) e' a parte
    trocadas: list[tuple[int, int]] = []
    motivos: list[tuple[int, str]] = []
    livres = set(diferentes)            # so' a pagina do montado que falta no proprio lugar, e uma vez (permutacao)
    # a conta inteira do difflib e' cara (segundos numa pagina de certidao): antes dela, os pedacos de 5 letras em comum
    # (pagina de outro documento quase nao tem) e um teto de contas, para o assinado de outro pacote inteiro nao travar
    pedacos = {k: _pedacos(planos_m[k]) for k in diferentes}
    contas = 0
    for i in diferentes:
        j = None
        meus = _pedacos(planos_a[i])
        for k in sorted(livres):
            if k == i or not planos_m[k] or not meus or contas >= TETO_COMPARACOES:
                continue
            parte = len(meus & pedacos[k]) / len(meus | pedacos[k])
            if parte < 0.6:
                continue
            contas += 1
            if _bate(planos_m[k], planos_a[i]) >= LIMIAR and not _numeros_que_faltam(montado[k], assinado[i]):
                j = k
                break
        if j is not None:
            livres.discard(j)
            trocadas.append((i + 1, j + 1))
        else:
            motivos.append((i + 1, _motivo(i + 1, montado[i], assinado[i], semelhanca[i], faltam[i])))
    if motivos:
        avisos.append({"codigo": "pagina_diferente", "mensagem": (
            f"{_paginas([p for p, _ in motivos])} do assinado {'não bate' if len(motivos) == 1 else 'não batem'} "
            "com o pacote montado: "
            + "; ".join(t for _, t in motivos[:12]) + ".")})
    if trocadas:
        avisos.append({"codigo": "ordem_trocada", "mensagem": (
            f"{_paginas([p for p, _ in trocadas])} do assinado {'tem' if len(trocadas) == 1 else 'têm'} o mesmo "
            "conteúdo do montado em outra ordem: "
            + "; ".join(f"a {p} do assinado é a {q} do montado" for p, q in trocadas[:12]) + ".")})
    # O certificado pode ter varias paginas (CT-073: 4) e so' a primeira traz o titulo: dali em diante,
    # tudo e' certificado. Pagina a mais ANTES do titulo e' que e' suspeita.
    inicio = next((n + j for j, t in enumerate(assinado[n:]) if _CERTIFICADO.search((t or "")[:400])), a)
    extras = list(range(n + 1, inicio + 1))
    if extras:
        avisos.append({"codigo": "paginas_extras",
                       "mensagem": f"{_paginas(extras)} a mais no fim, que não são o certificado do DocuSign."})
    ids = []
    for i in range(comum):
        m = _ENVELOPE.search(assinado[i] or "")
        ids.append(m.group(1).upper() if m else None)
    sem = [i + 1 for i, g in enumerate(ids) if not g]
    if comum and len(sem) == comum:
        avisos.append({"codigo": "nao_assinado",
                       "mensagem": "Nenhuma página tem o carimbo do DocuSign: o PDF parece não assinado."})
    elif sem:
        avisos.append({"codigo": "sem_carimbo", "mensagem": f"{_paginas(sem)} sem o carimbo do DocuSign."})
    distintos = {g for g in ids if g}
    if len(distintos) > 1:
        avisos.append({"codigo": "envelopes_diferentes",
                       "mensagem": f"O carimbo traz {len(distintos)} envelopes diferentes."})
    return {"ok": not avisos, "avisos": avisos, "envelope": next(iter(distintos)) if len(distintos) == 1 else None,
            "paginas_montado": n, "paginas_assinado": a, "certificado": a - n - len(extras) if a > n else 0}


def textos(pdf: bytes) -> list[str]:
    """O texto de cada pagina de um pacote (montado ou assinado), com o teto de paginas do pacote."""
    return leitura_pdf.textos_por_pagina_com_limite(pdf, pdfs.TETO_PAGINAS_PACOTE)


def tem_carimbo(texto: str) -> bool:
    """O texto do PDF traz o carimbo do DocuSign ("Docusign Envelope ID: ...")?"""
    return _ENVELOPE.search(texto or "") is not None


def paginas_com(paginas: list[str], frase: str) -> list[str]:
    """As paginas cujo texto traz `frase`, sem contar acento, caixa, espaco e pontuacao (o DocuSign quebra linhas)."""
    alvo = _plano(frase)
    return [t for t in paginas if alvo in _plano(t)]


def conferir_pdfs(montado_pdf: bytes, assinado_pdf: bytes) -> dict:
    return conferir(textos(montado_pdf), textos(assinado_pdf))


# --- carta da medicao (issue #953, parte C) -------------------------------------------------------------------
# O DocuSign poe a assinatura como IMAGEM, sem texto (conferido em 47 cartas reais assinadas de 10 a 12/2026: nenhuma
# traz "DocuSigned by"); o original vai para dentro de um Form, com as imagens dele intactas. A ancora da diretoria
# (`ancoras_docusign`) e' texto invisivel que fica no assinado. Por isso a conferencia de cada ancora conta imagens: a
# pagina com k ancoras no montado tem de ter, no assinado, pelo menos k imagens a mais que no montado. Contar (e nao
# casar posicao) segue valendo quando o DocuSign envolve a pagina num Form com outra matriz. O ganho que TODA pagina
# teve (um logotipo no carimbo, por exemplo) e' descontado: a linha de base e' o menor ganho das paginas sem ancora.
TETO_PAGINAS_CARTA = 650        # o montado vai ate' `ancoras_docusign.TETO_PAGINAS` (600); o assinado traz o certificado
ILEGIVEL = "O PDF assinado não pôde ser lido para a conferência: anexe o arquivo que o DocuSign entregou"


def _paginas_pdfium(pdf: bytes, ancora: str) -> list[tuple[int, int]]:
    """(ancoras, imagens) de cada pagina, pelo pdfium: ele le o texto invisivel e as imagens dentro de Form."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    doc = pdfium.PdfDocument(pdf)
    try:
        out = []
        for i in range(len(doc)):
            pagina = doc[i]
            try:
                tp = pagina.get_textpage()
                try:
                    texto = tp.get_text_range()
                finally:
                    tp.close()
                imagens = sum(1 for _ in pagina.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]))
            finally:
                pagina.close()
            out.append((texto.count(ancora), imagens))
        return out
    finally:
        doc.close()


def conferir_carta(opcoes: dict) -> dict:
    """Roda no subprocesso de `leitura_pdf.com_limite` (os PDFs vem de fora). `opcoes`: `assinado` (bytes), `montado`
    (bytes ou None), `ancora` (o texto da ancora) e `sem_campo` (paginas com o nome da diretoria e sem ancora). Com o
    montado, a conferencia do pacote (`conferir`) e a de cada ancora; sem ele (carta pronta da obra sem texto, Q14), so'
    se passou pelo DocuSign."""
    from app import leitura_pdf
    try:        # o assinado vem de fora: o que nao se le e' resultado da conferencia, nao falha dela
        assinado = leitura_pdf.textos_por_pagina(opcoes["assinado"], TETO_PAGINAS_CARTA)
        a = _paginas_pdfium(opcoes["assinado"], opcoes["ancora"]) \
            if opcoes.get("montado") is not None and opcoes.get("ancora") else []
    except MemoryError:             # do servidor, nao do arquivo: "nao terminou", e a pessoa tenta de novo
        raise
    except Exception:
        return {"ok": False, "avisos": [{"codigo": "ilegivel", "mensagem": ILEGIVEL}]}
    if opcoes.get("montado") is None:
        ids = {m.group(1).upper() for t in assinado for m in [_ENVELOPE.search(t or "")] if m}
        avisos = [] if ids else [{"codigo": "nao_assinado",
                                  "mensagem": "Nenhuma página tem o carimbo do DocuSign: a carta parece não assinada."}]
        return {"ok": not avisos, "avisos": avisos, "envelope": next(iter(ids)) if len(ids) == 1 else None,
                "paginas_assinado": len(assinado)}
    montado = leitura_pdf.textos_por_pagina(opcoes["montado"], TETO_PAGINAS_CARTA)
    r = conferir(montado, assinado)
    if not opcoes.get("ancora"):      # issue #956: o pacote do envio da nota montado antes da ancora, como antes
        return r
    m = _paginas_pdfium(opcoes["montado"], opcoes["ancora"])
    comum = min(len(m), len(a))
    ganho = [a[i][1] - m[i][1] for i in range(comum)]
    # a pagina com o nome da diretoria e sem ancora (`sem_campo`) pode ter sido assinada com o campo posto a' mao: nao
    # entra na linha de base, e sai da lista se ganhou imagem
    sem_campo = set(opcoes.get("sem_campo") or [])
    base = max(0, min((ganho[i] for i in range(comum) if not m[i][0] and i + 1 not in sem_campo), default=0))
    faltam = [i + 1 for i in range(comum) if m[i][0] and ganho[i] - base < m[i][0]]
    faltam += [i + 1 for i in range(comum, len(m)) if m[i][0]]
    nao_assinado = any(x["codigo"] == "nao_assinado" for x in r["avisos"])
    if not any(x[0] for x in m):      # toda carta montada tem ao menos a ancora da carta: sem ela, nada foi conferido
        r["avisos"].append({"codigo": "ancora_nao_lida", "mensagem": "A âncora da diretoria não foi lida no PDF "
                                                                     "montado: confira a assinatura no arquivo"})
    elif faltam and not nao_assinado:
        r["avisos"].append({"codigo": "ancora_sem_assinatura",
                            "mensagem": f"{_paginas(faltam)} sem a assinatura na âncora da diretoria."})
    r["ok"] = not r["avisos"]
    r["sem_campo"] = sorted(p for p in sem_campo if p > comum or ganho[p - 1] - base < 1)
    r["ancoras"] = sum(x[0] for x in m)
    r["ancoras_sem_assinatura"] = sum(m[i - 1][0] for i in faltam)
    return r

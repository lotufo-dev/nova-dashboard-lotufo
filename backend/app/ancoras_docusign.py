"""Ancoras de texto invisiveis para o AutoPlace do DocuSign (issue #626).

A pessoa solta os PDFs do pacote de medicao, informa o nome (como esta' impresso) de cada papel que assina, e baixa
um PDF juntado com, em cada ponto de assinatura, um texto invisivel por signatario (`#ass-fiscal#`...). No DocuSign
basta um campo de assinatura por signatario com a insercao automatica pelo texto da ancora. Nada e' gravado: a
ferramenta recebe os PDFs, devolve o PDF e a lista de paginas, e esquece.

Onde a ancora vai (medido no pacote real da SINFRA de 09/11/2026 e confirmado no DocuSign nos dois testes da issue):
1. Linha que e' so' nome de signatario (mais rotulos de uma palavra terminados em `:` e os prefixos `Eng.`/`Civil`):
   a ancora vai 4 pt a' esquerda do inicio do nome, com o topo 11 pt acima do topo do nome.
2. Pagina de Diario de Obra (linha `DIARIO DE OBRA` no alto): sem nome impresso, tres ancoras no rodape.
3. Pagina sem ancora que a pessoa marcar: as mesmas tres do rodape.

A posicao de cada letra vem do pypdfium2 (le texto dentro de XObject, o que o visitor do pypdf nao faz). A leitura e a
sobreposicao rodam NO SUBPROCESSO com limite de `leitura_pdf` (os PDFs vem de fora): ver o modo "ancoras" de
`leitura_pdf._trabalho`.
"""
import io
import re
import threading
import unicodedata

import pypdf
import pypdfium2 as pdfium
from fpdf import FPDF
from fpdf.enums import TextMode
from pypdf import Transformation

from app import leitura_pdf, pdfs

# Os quatro papeis, na ordem em que a tela os mostra: chave, rotulo na tela e texto da ancora.
PAPEIS: dict[str, tuple[str, str]] = {
    "fiscal": ("Fiscal do órgão", "#ass-fiscal#"),
    "supervisor": ("Supervisor (supervisora)", "#ass-supervisor#"),
    "executora": ("Responsável técnico da executora", "#ass-executora#"),
    # issue #1024: consorcio com dois responsaveis da executora na linha de assinatura, cada um com a sua ancora
    "executora2": ("Segundo responsável da executora", "#ass-executoradois#"),
    "superior": ("Superior imediato do fiscal", "#ass-superior#"),
    # issue #953: a carta da medicao ao orgao e' assinada so' pela diretoria (carta e paginas da planilha com o nome)
    "diretoria": ("Diretoria", "#ass-diretoria#"),
}
# Papeis do rodape (Diario e paginas marcadas) e o x absoluto de cada um, em pt da borda esquerda da pagina como ela
# e' vista (onde a pessoa assinou a mao no pacote real). O superior imediato nao assina o rodape.
RODAPE: dict[str, float] = {"fiscal": 116.0, "supervisor": 272.0, "executora": 426.0}

TAMANHO_PT = 5.0
RECUO_X_PT = 4.0                # a ancora comeca 4 pt antes do nome
SOBE_PT = 11.0                  # o topo da ancora fica 11 pt acima do topo do nome
BASELINE_RODAPE_PT = 2.0
ASCENDENTE = 0.718              # Helvetica: altura da letra (cap height) / corpo, para o topo da ancora

# Prefixos que aparecem junto do nome no bloco de assinatura ("Eng. Civil Fulano"); "Engª" vira "enga" e "Engº", "engo".
PREFIXOS = frozenset({"eng", "enga", "engo", "engenheiro", "engenheira", "civil"})
# O Diario de Obra tem a linha no alto: so' conta a que esta' no terco de cima da pagina.
TITULO_DIARIO = "diario de obra"
FRACAO_ALTO = 0.7
# Vao entre dois nomes na mesma linha (colunas do bloco de assinatura), em alturas de letra: o espaco entre as palavras
# de um nome fica perto de 0.3; entre as colunas do SMO, acima de 4.
LIMIAR_BLOCO = 1.0
# Vao que separa duas regioes da pagina na mesma linha (o rodape da memoria: a obra a' esquerda e o nome de quem assina
# no canto direito), em fracao da largura da pagina: cada regiao e' julgada sozinha. A coluna de uma tabela fica bem
# mais perto (no pacote real, o vao entre o nome e o numero do CREA numa lista de equipe e' menos de 10%).
FRACAO_REGIAO = 0.25
# Ate' quantas alturas de letra a linha de dois nomes (um nao informado) pode ficar da comissao de tres ou mais.
LINHAS_DA_COMISSAO = 6
# Palavra de cargo ou funcao: o bloco que a tem nao e' nome de quem assina (a lista da equipe, "Ana Souza  Responsavel
# Tecnico", nao e' linha de assinatura; segunda revisao do #1024).
CARGOS = frozenset({"responsavel", "tecnico", "tecnica", "fiscal", "fiscais", "supervisor", "supervisora", "supervisao",
                    "superintendente", "coordenador", "coordenadora", "gerente", "diretor", "diretora", "titular",
                    "substituto", "substituta", "residente", "secretario", "secretaria", "presidente", "membro",
                    "contrato", "contratada", "contratante", "executora", "obra", "obras", "assinatura", "mestre",
                    "encarregado", "encarregada", "arquiteto", "arquiteta", "urbanista", "engenharia", "consorcio",
                    "construtora", "ltda", "andamento"})
CONECTORES = frozenset({"de", "da", "do", "das", "dos", "e"})

TETO_PAGINAS = 600              # o pacote real da SINFRA tem 467 paginas: o teto do protocolo (400) o recusaria
TEMPO_LIMITE_S = 120.0
# Vaga PROPRIA, uma so': a leitura de ate 2 min do pacote nao pode segurar as duas vagas de `leitura_pdf._VAGAS`, de que
# dependem a certidao, o pacote do protocolo e o boletim. Segundo uso simultaneo recebe a mesma frase de espera.
_VAGA = threading.BoundedSemaphore(1)

SOMA_DEMAIS = "Os arquivos somam mais de {mb} MB: separe o pacote."
SEM_ANCORA = "Nenhuma página recebeu âncora: "
ACHADO_DEMAIS = "O pacote tem {n} páginas, acima do limite de {teto}: separe em dois."


def normalizar(texto: str) -> str:
    """Sem acento, sem caixa e so' letras e numeros: `Engª` -> `enga`, `Eng.` -> `eng`."""
    base = unicodedata.normalize("NFKD", texto)
    return "".join(c for c in base if c.isalnum() and not unicodedata.combining(c)).lower()


def _palavras(nome: str) -> list[str]:
    ps = [normalizar(p) for p in nome.split()]
    return [p for p in ps if p and p not in PREFIXOS]


# --- leitura da pagina ----------------------------------------------------------------------------------------

def _visivel(caixa, giro: int, larg: float, alt: float, ox: float, oy: float) -> tuple[float, float, float, float]:
    """Caixa do caractere (esquerda, baixo, direita, topo) no espaco do usuario -> a mesma na pagina como e' vista,
    com origem no canto inferior esquerdo dela. `larg` x `alt` sao o tamanho SEM giro, `ox, oy` a origem da caixa."""
    l, b, r, t = caixa[0] - ox, caixa[1] - oy, caixa[2] - ox, caixa[3] - oy
    if giro == 90:
        return b, larg - r, t, larg - l
    if giro == 180:
        return larg - r, alt - t, larg - l, alt - b
    if giro == 270:
        return alt - t, l, alt - b, r
    return l, b, r, t


def _sobrepoe(b1: float, t1: float, b2: float, t2: float) -> bool:
    """Os dois trechos de altura se cobrem em pelo menos metade do menor (a letra pequena, como o `ª`, cabe na linha)."""
    return min(t1, t2) - max(b1, b2) >= 0.5 * min(t1 - b1, t2 - b2)


def _linhas(chars: list[tuple[str, float, float, float, float]]) -> list[list[dict]]:
    """Agrupa os caracteres em linhas (pela altura) e cada linha em palavras (pelo vao entre as letras). Cada palavra:
    texto, esquerda, base e topo na pagina como e' vista."""
    linhas: list[list] = []                 # cada uma: [baixo, topo, caracteres]
    for c in chars:                         # na ordem do fluxo do PDF
        for lin in linhas[-3:]:
            if _sobrepoe(c[2], c[4], lin[0], lin[1]):
                lin[0], lin[1] = min(lin[0], c[2]), max(lin[1], c[4])
                lin[2].append(c)
                break
        else:
            linhas.append([c[2], c[4], [c]])
    if len(linhas) <= 400:                  # pagina com milhares de linhas (planilha) nao e' bloco de assinatura
        i = 0                               # colunas lidas em outra ordem: junta as linhas que se sobrepoem
        while i < len(linhas):
            j = i + 1
            while j < len(linhas):
                if _sobrepoe(linhas[i][0], linhas[i][1], linhas[j][0], linhas[j][1]):
                    b = linhas.pop(j)
                    linhas[i][0], linhas[i][1] = min(linhas[i][0], b[0]), max(linhas[i][1], b[1])
                    linhas[i][2].extend(b[2])
                else:
                    j += 1
            i += 1
    linhas = [lin[2] for lin in linhas]
    saida = []
    for lin in linhas:
        lin.sort(key=lambda c: c[1])
        palavras, atual = [], [lin[0]]
        for c in lin[1:]:
            ant = atual[-1]
            # os dois pontos tem caixa curta e o vao antes dele engana: ele sempre cola na palavra anterior
            if c[0] != ":" and c[1] - ant[3] > 0.15 * max(c[4] - c[2], ant[4] - ant[2]):
                palavras.append(atual)
                atual = []
            atual.append(c)
        palavras.append(atual)
        saida.append([{"texto": "".join(c[0] for c in p), "esq": p[0][1], "dir": max(c[3] for c in p),
                       "base": min(c[2] for c in p), "topo": max(c[4] for c in p)} for p in palavras])
    return saida


def _blocos(palavras: list[dict]) -> list[list[dict]]:
    """A linha partida nos blocos que o relatorio alinha em colunas: um vao maior que a altura da letra separa um
    nome do outro (o espaco entre as palavras de um nome e' bem menor)."""
    blocos: list[list[dict]] = []
    for p in palavras:
        if blocos:
            ant = blocos[-1][-1]
            if p["esq"] - ant["dir"] <= LIMIAR_BLOCO * max(p["topo"] - p["base"], ant["topo"] - ant["base"]):
                blocos[-1].append(p)
                continue
        blocos.append([p])
    return blocos


def _regioes(palavras: list[dict], largura: float) -> list[list[dict]]:
    """A linha partida onde o vao passa de `FRACAO_REGIAO` da largura da pagina."""
    regioes: list[list[dict]] = []
    for p in palavras:
        if regioes and p["esq"] - regioes[-1][-1]["dir"] <= FRACAO_REGIAO * largura:
            regioes[-1].append(p)
        else:
            regioes.append([p])
    return regioes


def _titulo_diario(linha: list[dict]) -> bool:
    """A linha comeca por "Diario de Obra", sozinho ou separado do resto por um vao bem maior que o espaco entre as
    palavras dele (o Diario da SINFRA divide a linha do titulo com a superintendencia e a data). No meio da linha
    ("Anexos: Diario de Obra  Fotos", "3. Diario de Obra  12") e' sumario, nao titulo."""
    alvo = TITULO_DIARIO.split()
    norm = [normalizar(p["texto"]) for p in linha]
    for i in range(len(norm) - len(alvo) + 1):
        if norm[i:i + len(alvo)] != alvo:
            continue
        titulo = linha[i:i + len(alvo)]
        dentro = max(b["esq"] - a["dir"] for a, b in zip(titulo, titulo[1:]))
        limite = max(3 * dentro, 6.0)
        antes = i == 0
        resto = "".join(p["texto"] for p in linha[i + len(alvo):])
        if resto and re.fullmatch(r"[.…_]*\d{1,4}", resto):
            continue                                   # "Diario de Obra ........ 12": linha de sumario (a data fica)
        depois = i + len(alvo) == len(linha) or linha[i + len(alvo)]["esq"] - titulo[-1]["dir"] > limite
        if antes and depois:
            return True
    return False


def _titulo_em_duas_linhas(linha: list[dict], seguinte: list[dict]) -> bool:
    """O titulo quebrado em duas linhas no canto do cabecalho ("DIARIO DE" em cima, "OBRA" embaixo, como no Diario do
    consorcio do Parque Atalaia): o primeiro bloco de uma linha e o primeiro da seguinte, um sob o outro, formam o
    titulo."""
    if not linha or not seguinte:
        return False
    cima, baixo = _blocos(linha)[0], _blocos(seguinte)[0]
    if not cima[0]["esq"] <= baixo[0]["esq"] <= cima[-1]["dir"]:
        return False
    return [normalizar(p["texto"]) for p in cima + baixo] == TITULO_DIARIO.split()


def _nomes_em_sequencia(norm: list[str], ordem: list[tuple[str, list[str]]]) -> list[tuple[int, list[str]]] | None:
    """(inicio, papeis) de cada nome informado que, um depois do outro (e prefixos), forma o bloco inteiro; None se
    sobra palavra."""
    achados, i = [], 0
    while i < len(norm):
        if norm[i] == "" or norm[i] in PREFIXOS:
            i += 1
            continue
        for _, ps in ordem:
            if norm[i:i + len(ps)] == ps:
                # a mesma pessoa em dois papeis (fiscal e superior) leva as duas ancoras
                achados.append((i, len(ps), [outro for outro, qs in ordem if qs == ps]))
                i += len(ps)
                break
        else:
            return None
    return achados


def _abreviado(norm: list[str], ordem: list[tuple[str, list[str]]]) -> list[str]:
    """Papeis cujo nome informado e' o do bloco sem algum nome do meio ("Ana Souza" no bloco "Ana Maria Souza"): o
    primeiro e o ultimo batem e os demais aparecem na mesma ordem."""
    ps = [p for p in norm if p and p not in PREFIXOS]
    saida = []
    for papel, qs in ordem:
        if len(qs) < 2 or len(ps) <= len(qs) or ps[0] != qs[0] or ps[-1] != qs[-1]:
            continue
        resto = iter(ps[1:-1])
        if all(q in resto for q in qs[1:-1]):
            saida.append(papel)
    return saida


def _parece_nome(bloco: list[dict]) -> bool:
    """Bloco que pode ser o nome de quem assina e nao foi informado: de duas a seis palavras so' de letras, cada uma
    comecando por maiuscula (ou um conector como "dos")."""
    textos = [p["texto"].rstrip(".") for p in bloco]
    textos = [t for t in textos if normalizar(t) not in PREFIXOS]
    if any(normalizar(t) in CARGOS for t in textos):
        return False
    if not 2 <= len(textos) <= 6 or textos[0].lower() in CONECTORES or textos[-1].lower() in CONECTORES:
        return False
    return all(t.isalpha() and (t[0].isupper() or t.lower() in CONECTORES) for t in textos)


def _nomes_da_linha(palavras: list[dict], nomes: dict[str, list[str]]) -> tuple[list[tuple[str, float, float]], list[str]]:
    """(papel, esquerda, topo) de cada nome informado da linha e os nomes impressos nela que nao foram informados --
    ou nada se a linha tem qualquer outra coisa alem de nomes, rotulos terminados em `:` e prefixos. Nome no meio de
    frase ou de tabela nao recebe ancora. A linha de assinatura do SMO traz ate' tres nomes por linha, um por
    coluna; um nome nao informado (o segundo responsavel da executora) nao derruba os outros (#1024)."""
    ordem = sorted(nomes.items(), key=lambda kv: -len(kv[1]))
    achados, sobras = [], []
    for bloco in _blocos(palavras):
        # o rotulo ("Comissão:") fica fora do nome, mas so' depois de partir os blocos: no meio de uma frase
        # ("Fiscal do contrato: Ana Souza") ele cola o resto no nome
        bloco = [p for p in bloco if not p["texto"].endswith(":")]
        if not bloco:
            continue
        norm = [normalizar(p["texto"]) for p in bloco]
        seq = _nomes_em_sequencia(norm, ordem)
        if seq is not None:
            for i, n, papeis in seq:
                topo = max(p["topo"] for p in bloco[i:i + n])
                achados += [(papel, bloco[i]["esq"], topo) for papel in papeis]
            continue
        if not _parece_nome(bloco):
            return [], []
        abreviados = _abreviado(norm, ordem)
        if abreviados:
            inicio = next(k for k, t in enumerate(norm) if t and t not in PREFIXOS)
            topo = max(p["topo"] for p in bloco)
            achados += [(papel, bloco[inicio]["esq"], topo) for papel in abreviados]
        else:
            sobras.append(" ".join(p["texto"] for p in bloco))
    if not achados:
        return [], []
    return achados, sobras


def _impresso(linhas: list[list[dict]], nomes: dict[str, list[str]]) -> list[str]:
    """Papeis cujo nome informado aparece impresso na pagina, em qualquer lugar (frase, tabela, assinatura): a base do
    aviso de "nome impresso sem ancora"."""
    norms = [[normalizar(p["texto"]) for p in lin] for lin in linhas]
    norms = [[t for t in n if t and t not in PREFIXOS] for n in norms]
    return [papel for papel, ps in nomes.items()
            if any(n[k:k + len(ps)] == ps for n in norms for k in range(len(n) - len(ps) + 1))]


class Pagina:
    """Uma pagina do pacote juntado: tamanho como e' vista, a ancora que a leitura achou e por que."""
    def __init__(self, numero: int, largura: float, altura: float):
        self.numero = numero
        self.largura = largura
        self.altura = altura
        self.motivo: str | None = None                   # "nome", "diario", "rodape" ou None (sem ancora)
        self.ancoras: list[tuple[str, float, float]] = []   # (papel, x, base) na pagina como e' vista
        self.sobras: list[str] = []          # nomes na linha de assinatura que nao foram informados (#1024)
        self.impressos: list[str] = []       # papeis cujo nome informado aparece impresso na pagina (#1024)

    def papeis(self) -> list[str]:
        return [a[0] for a in self.ancoras]


def _rodape(pg: Pagina) -> list[tuple[str, float, float]]:
    return [(papel, max(0.0, min(x, pg.largura - 60.0)), BASELINE_RODAPE_PT) for papel, x in RODAPE.items()]


def ler_paginas(pdf: bytes, papeis: dict[str, str], com_diario: bool = True) -> list[Pagina]:
    """Le o texto posicionado de cada pagina e decide as ancoras automaticas (nome e Diario). `papeis`: papel -> nome.
    Sem `com_diario` (a carta da medicao, #953), a pagina de Diario de Obra so' recebe a ancora do nome, como as outras."""
    nomes = {papel: _palavras(nome) for papel, nome in papeis.items() if _palavras(nome)}
    doc = pdfium.PdfDocument(pdf)
    leitor = pypdf.PdfReader(io.BytesIO(pdf))
    paginas = []
    try:
        for i in range(len(doc)):
            pp = leitor.pages[i]
            caixa = pp.cropbox
            larg, alt = float(caixa.width), float(caixa.height)
            giro = int(pp.get("/Rotate", 0) or 0) % 360
            visiv = (alt, larg) if giro in (90, 270) else (larg, alt)
            pg = Pagina(i + 1, *visiv)
            pagina = doc[i]
            tp = pagina.get_textpage()
            try:
                texto = tp.get_text_range()
                chars = []
                for k, ch in enumerate(texto):
                    if ch.isspace() or not ch.isprintable():
                        continue
                    l, b, r, t = _visivel(tp.get_charbox(k, loose=True), giro, larg, alt, float(caixa.left), float(caixa.bottom))
                    if r > l and t > b:
                        chars.append((ch, l, b, r, t))
            finally:
                tp.close()
                pagina.close()
            linhas = sorted(_linhas(chars), key=lambda lin: -max(p["topo"] for p in lin)) if chars else []
            diario = any((_titulo_diario(lin) or _titulo_em_duas_linhas(lin, seg))
                         and max(p["topo"] for p in lin) >= FRACAO_ALTO * pg.altura
                         for lin, seg in zip(linhas, linhas[1:] + [[]])) and com_diario
            pg.impressos = _impresso(linhas, nomes) if nomes else []
            if diario:
                pg.motivo = "diario"
                pg.ancoras = _rodape(pg)
            elif nomes:
                lidas = []
                for lin in linhas:
                    achados, sobras = _nomes_da_linha(lin, nomes)
                    regioes = _regioes(lin, pg.largura)
                    for k in range(1, len(regioes)):
                        if achados:
                            break
                        # so' o lado direito vale sozinho: o nome de quem assina no fim do rodape, com a obra na
                        # outra ponta; um nome na primeira coluna de uma tabela larga nao (segunda revisao do #1024)
                        achados, sobras = _nomes_da_linha([p for r in regioes[k:] for p in r], nomes)
                    if achados:
                        blocos = len({esq for _, esq, _ in achados}) + len(sobras)
                        lidas.append((achados, sobras, blocos, max(p["topo"] - p["base"] for p in lin),
                                      max(p["topo"] for p in lin)))
                # nome nao informado so' com sinal de linha de assinatura: tres nomes ou mais na linha (a comissao),
                # ou a linha logo abaixo ou acima de uma assim (a capa: tres em cima, dois embaixo). "Ana Souza  Mestre
                # de Obras" sozinha e' lista de equipe, nao assinatura (segunda revisao do #1024)
                comissoes = [(h, t) for _, _, b, h, t in lidas if b >= 3]
                for achados, sobras, blocos, h, topo in lidas:
                    if sobras and blocos < 3 and not any(abs(topo - t) <= LINHAS_DA_COMISSAO * max(h, hc) for hc, t in comissoes):
                        continue
                    for papel, esq, topo_nome in achados:
                        base = min(topo_nome + SOBE_PT - TAMANHO_PT * ASCENDENTE, pg.altura - TAMANHO_PT)
                        pg.ancoras.append((papel, max(0.0, esq - RECUO_X_PT), base))
                    pg.sobras += [x for x in sobras if x not in pg.sobras]
                if pg.ancoras:
                    pg.motivo = "nome"
                # o nome com o do meio abreviado conta como impresso onde recebeu ancora
                pg.impressos += [p for p in dict.fromkeys(pg.papeis()) if p not in pg.impressos]
            paginas.append(pg)
    finally:
        doc.close()
    return paginas


def aplicar_marcacoes(paginas: list[Pagina], marcar: set[int], desmarcar: set[int]) -> None:
    """`desmarcar`: paginas que ficam sem ancora (valem sobre as automaticas); `marcar`: paginas sem ancora que
    recebem o rodape."""
    for pg in paginas:
        if pg.numero in desmarcar:
            pg.motivo, pg.ancoras = None, []
        elif pg.numero in marcar and pg.motivo is None:
            pg.motivo, pg.ancoras = "rodape", _rodape(pg)


def sem_ancora(paginas: list[dict], papeis: dict[str, str]) -> str | None:
    """O motivo de o pacote nao ter ancora nenhuma (#1024), ou None se alguma pagina tem. O PDF sem ancora nao sai
    como "PDF com ancoras": no DocuSign o campo de assinatura nao cairia em pagina alguma."""
    if any(p["papeis"] for p in paginas):
        return None
    impressas = sum(1 for p in paginas if p.get("impressos"))
    if not any(n.strip() for n in papeis.values()):
        return SEM_ANCORA + "informe o nome de quem assina como está impresso, ou marque as páginas que recebem o rodapé."
    if impressas:
        return SEM_ANCORA + (f"o nome informado está impresso em {impressas} página{'s' if impressas > 1 else ''}, mas "
                             "fora de uma linha de assinatura. Confira o nome ou marque as páginas que recebem o rodapé.")
    return SEM_ANCORA + "nenhum nome informado aparece impresso no pacote. Confira a grafia como está no documento."


# --- sobreposicao ---------------------------------------------------------------------------------------------

def _sobreposicao(paginas: list[Pagina], mostrar: bool) -> pypdf.PdfReader:
    """Um PDF so' com as ancoras: uma pagina do tamanho de cada pagina ancorada, texto Helvetica 5 pt. Sem `mostrar`
    o texto e' invisivel (modo de renderizacao 3: o DocuSign o le e a impressao nao o mostra); com `mostrar`, vermelho."""
    pdf = FPDF(unit="pt")
    pdf.set_auto_page_break(False)
    pdf.set_font("Helvetica", size=TAMANHO_PT)
    pdf.text_mode = TextMode.FILL if mostrar else TextMode.INVISIBLE
    if mostrar:
        pdf.set_text_color(255, 0, 0)
    for pg in paginas:
        pdf.add_page(format=(pg.largura, pg.altura))
        for papel, x, base in pg.ancoras:
            pdf.text(x, pg.altura - base, PAPEIS[papel][1])
    return pypdf.PdfReader(io.BytesIO(bytes(pdf.output())))


def carimbar(pdf: bytes, paginas: list[Pagina], mostrar: bool) -> bytes:
    """O PDF juntado com as ancoras. So' as paginas ancoradas sao tocadas; a de `/Rotate` passa por
    `transfer_rotation_to_content` antes, para a ancora sair em pe."""
    ancoradas = [pg for pg in paginas if pg.ancoras]
    escritor = pypdf.PdfWriter(clone_from=leitura_pdf.leitor_de_pdf(pdf, pacote=True))
    sobre = _sobreposicao(ancoradas, mostrar)
    for pg, camada in zip(ancoradas, sobre.pages):
        destino = escritor.pages[pg.numero - 1]
        if int(destino.get("/Rotate", 0) or 0) % 360:
            destino.transfer_rotation_to_content()
        caixa = destino.cropbox
        destino.merge_transformed_page(camada, Transformation().translate(float(caixa.left), float(caixa.bottom)))
    saida = io.BytesIO()
    escritor.write(saida)
    return saida.getvalue()


# --- entrada (roda no subprocesso) ---------------------------------------------------------------------------

def processar(opcoes: dict) -> dict:
    """Junta, le e (se `gerar`) carimba. `opcoes`: partes, papeis (papel -> nome), marcar, desmarcar, mostrar, gerar.
    Devolve `{"pdf": bytes | None, "paginas": [...]}`; `paginas` traz TODAS, com `motivo` e `papeis` ja' com as
    marcacoes da pessoa aplicadas."""
    juntado, n = leitura_pdf._juntar(opcoes["partes"])
    if n > TETO_PAGINAS:
        raise leitura_pdf.TextoInadequado(ACHADO_DEMAIS.format(n=n, teto=TETO_PAGINAS))
    paginas = ler_paginas(juntado, opcoes["papeis"], opcoes.get("diario", True))
    aplicar_marcacoes(paginas, set(opcoes["marcar"]), set(opcoes["desmarcar"]))
    pdf = carimbar(juntado, paginas, opcoes["mostrar"]) if opcoes["gerar"] else None
    return {"pdf": pdf, "paginas": [{"pagina": pg.numero, "motivo": pg.motivo, "papeis": pg.papeis(),
                                     "sobras": pg.sobras, "impressos": pg.impressos} for pg in paginas]}


def com_limite(partes: list[bytes], papeis: dict[str, str], marcar=(), desmarcar=(), mostrar=False,
               gerar=True, diario=True) -> dict:
    """`processar` no subprocesso com limite de tempo e a guarda de streams de `leitura_pdf` (PDF vem de fora)."""
    if sum(len(p) for p in partes) > pdfs.TETO_BYTES_PACOTE:
        raise leitura_pdf.TextoInadequado(SOMA_DEMAIS.format(mb=pdfs.TETO_BYTES_PACOTE // (1024 * 1024)))
    return leitura_pdf.com_limite(b"", "ancoras", TEMPO_LIMITE_S, {
        "partes": list(partes), "papeis": papeis, "marcar": sorted(marcar), "desmarcar": sorted(desmarcar),
        "mostrar": mostrar, "gerar": gerar, "diario": diario}, vagas=_VAGA)

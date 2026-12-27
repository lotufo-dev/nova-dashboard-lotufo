"""Leitor da planilha de medicao: o valor da medicao do periodo e o do reajuste, para preencher a abertura (#952).

Um leitor so' para todas as obras. Regra de ouro: so' preenche quando duas celulas, de duas abas diferentes, achadas
pelo ROTULO (vocabulario fechado, nunca a posicao nem o nome da aba), dizem o mesmo valor ao centavo, nenhuma outra
celula reconhecida diz outro valor, e a planilha diz que e' da medicao N. Fora disso, vazio com o motivo, e a pessoa
digita; o que ela digita sempre vale sobre o lido. O valor lido e' o PEDIDO (o que a planilha da empresa diz).

A especificacao, com a prova em planilhas reais e os casos-limite, e' a da issue #952 (definicao de 05/12/2026).
O leitor garante o que o arquivo diz, nao que o arquivo e' a versao final: quem segura isso e' a tela, mostrando o
nome do arquivo e as celulas.

Le direto do XML (zipfile + defusedxml), com teto no que DE FATO se descompacta (por parte e no arquivo inteiro): o
numero guardado na celula (o cache da ultima gravacao), o texto da formula, se o formato e' de percentual, o estado
da aba e as mescladas. Aba oculta nao e' lida para nada. Nada aqui grava.

Esta leitura nao substitui a do medido por grupo (`leitura_planilha_medicao`, custo da obra), que le outra coisa.
"""
import io
import math
import posixpath
import re
import threading
import time
import unicodedata
import zipfile
from dataclasses import dataclass, field
from typing import NamedTuple

from defusedxml import ElementTree       # XML de fora: sem entidade expandida

from app import dinheiro, leitura_pdf
from app.leitura_planilha_medicao import (COMPRESSOES, GRANDE_DEMAIS, MAX_BYTES_ARQUIVO, MAX_BYTES_RELS,
                                          MAX_BYTES_TEXTOS, MAX_ENTRADAS, MAX_TEXTOS, PlanilhaRecusada,
                                          _recusar_indice_grande)

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
NS_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
NS_PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"

MAX_COLUNAS = 400
MAX_LINHAS = 20_000
MAX_CELULAS = 1_500_000                 # somadas as abas visiveis; a maior real tem ~510 mil (~215 bytes cada)
MAX_MESCLADAS = 50_000
MAX_ROTULOS = 500                       # celulas que casam um mesmo grupo de rotulo numa aba (os lacos cruzam pares)
MAX_ACHADOS = 5_000                     # totais achados numa aba: os rotulos abaixo do teto ainda se cruzam aos milhares
ROTULOS_DEMAIS = "a planilha repete rótulos de total demais para ler"
# a leitura `ler_com_limite`: uma por vez, e o prazo conta desde a espera pela vaga. A maior de verdade (510 mil celulas) leva
# poucos segundos; a do teto de celulas, 25 s (#1019)
PRAZO_S = 60.0
_VAGA = threading.BoundedSemaphore(1)
DEMOROU = "a leitura da planilha demorou demais e foi interrompida; digite o valor"
OCUPADO = "o servidor estava lendo outra planilha; digite o valor ou anexe de novo em alguns minutos"
NAO_LEU = "a planilha não pôde ser lida; digite o valor"
MAX_BYTES_WORKBOOK = 30_000_000         # inteiro: o calcPr (calculo manual) vem depois dos nomes definidos
MAX_BYTES_ESTILOS = 30_000_000          # a real chega a 11 MB
MAX_BYTES_ABA = 150_000_000             # cada aba lida; a maior aba visivel real tem ~56 MB descompactada
MAX_BYTES_TOTAL = 400_000_000           # tudo o que se descompacta de um arquivo (contra o zip-bomba)
MAX_ABAS = 300
MAX_N = 400
EXTENSOES = (".xlsx", ".xlsm")


# ---------------------------------------------------------------- leitura bruta do XML
@dataclass(slots=True)
class Cel:
    v: object = None          # numero (float), texto (str), bool ou None
    f: str | None = None      # texto da formula (sem "="); na dependente de compartilhada, o da mestra prefixado
    si: str | None = None     # indice da formula compartilhada
    erro: str | None = None   # "#REF!", "#DIV/0!"... quando o cache e' um erro
    pct: bool = False         # formato de numero com "%"
    tem_f: bool = False


@dataclass
class Aba:
    nome: str
    estado: str               # "visible", "hidden", "veryHidden"
    cel: dict = field(default_factory=dict)       # (linha, coluna) -> Cel, a partir de 1
    mescladas: list = field(default_factory=list)  # (r1, c1, r2, c2)

    @property
    def visivel(self) -> bool:
        return self.estado == "visible"


@dataclass
class Pasta:
    abas: list
    calculo_manual: bool = False


def col_num(letras: str) -> int:
    n = 0
    for ch in letras:
        n = n * 26 + (ord(ch) - 64)
    return n


def col_letra(n: int) -> str:
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


_REF = re.compile(r"^([A-Z]{1,3})(\d{1,7})$")


def _rc(ref: str):
    m = _REF.match(ref.upper())
    if not m:
        return None
    return int(m.group(2)), col_num(m.group(1))


_PCT_EMBUTIDOS = {9, 10}


class _Contada:
    """Uma parte do zip aberta, que para no teto da parte e no orcamento do arquivo inteiro."""

    def __init__(self, bruto, teto: int, gasto: list):
        self._bruto, self._teto, self._lidos, self._gasto = bruto, teto, 0, gasto

    def read(self, n: int = -1) -> bytes:
        pedaco = self._bruto.read(64 * 1024 if n is None or n < 0 else min(n, 64 * 1024))
        self._lidos += len(pedaco)
        self._gasto[0] += len(pedaco)
        if self._lidos > self._teto or self._gasto[0] > MAX_BYTES_TOTAL:
            raise PlanilhaRecusada(GRANDE_DEMAIS)
        return pedaco


def _eventos(z, nome: str, teto: int, gasto: list):
    try:
        info = z.getinfo(nome)
    except KeyError:
        raise PlanilhaRecusada("o arquivo não abre como planilha .xlsx") from None
    if info.compress_type not in COMPRESSOES:
        raise PlanilhaRecusada("a planilha usa uma compressão que o Excel não grava")
    with z.open(info) as bruto:
        yield from ElementTree.iterparse(_Contada(bruto, teto, gasto), events=("start", "end"))


def _textos(z, gasto: list) -> list[str]:
    """Os textos compartilhados (as celulas de texto apontam para eles pelo indice)."""
    if "xl/sharedStrings.xml" not in z.namelist():
        return []
    saida: list[str] = []
    raiz = None
    for ev, el in _eventos(z, "xl/sharedStrings.xml", MAX_BYTES_TEXTOS, gasto):
        if ev == "start":
            if el.tag == f"{NS}sst":
                raiz = el
            continue
        if el.tag == f"{NS}si":
            partes = []
            for filho in el:
                t = filho if filho.tag == f"{NS}t" else filho.find(f"{NS}t") if filho.tag == f"{NS}r" else None
                if t is not None:
                    partes.append(t.text or "")
            saida.append("".join(partes))
            if raiz is not None:
                raiz.clear()
            if len(saida) > MAX_TEXTOS:
                raise PlanilhaRecusada(GRANDE_DEMAIS)
    return saida


def _formatos_pct(z, gasto: list) -> list[bool]:
    """Por indice de estilo de celula (atributo s), se o formato de numero tem '%' (fora de aspas e colchetes)."""
    if "xl/styles.xml" not in z.namelist():
        return []
    custom: dict[int, str] = {}
    saida: list[bool] = []
    dentro_xfs = False
    for ev, el in _eventos(z, "xl/styles.xml", MAX_BYTES_ESTILOS, gasto):
        if ev == "start":
            if el.tag == f"{NS}cellXfs":
                dentro_xfs = True
            continue
        if el.tag == f"{NS}numFmt":
            try:
                custom[int(el.get("numFmtId"))] = el.get("formatCode") or ""
            except (TypeError, ValueError):
                pass
        elif el.tag == f"{NS}xf" and dentro_xfs:
            try:
                i = int(el.get("numFmtId") or 0)
            except ValueError:
                i = 0
            limpo = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", custom.get(i, ""))
            saida.append(i in _PCT_EMBUTIDOS or "%" in limpo)
            el.clear()
        elif el.tag == f"{NS}cellXfs":
            dentro_xfs = False
        elif el.tag in (f"{NS}cellStyleXfs", f"{NS}fonts", f"{NS}fills", f"{NS}borders", f"{NS}dxfs"):
            el.clear()
    return saida


def abrir(dados: bytes) -> Pasta:
    """A pasta com as celulas das abas visiveis (as ocultas entram so' com nome e estado). Levanta PlanilhaRecusada
    quando o arquivo nao abre como planilha ou passa dos tetos."""
    try:
        if len(dados) > MAX_BYTES_ARQUIVO:
            raise PlanilhaRecusada(GRANDE_DEMAIS)
        _recusar_indice_grande(dados)
        with zipfile.ZipFile(io.BytesIO(dados)) as z:
            if len(z.infolist()) > MAX_ENTRADAS:
                raise PlanilhaRecusada(GRANDE_DEMAIS)
            return _abrir(z)
    except PlanilhaRecusada:
        raise
    except Exception as e:      # arquivo de fora: zip ou XML quebrado vira recusa, nao erro 500
        raise PlanilhaRecusada("o arquivo não abre como planilha .xlsx") from e


def _abrir(z) -> Pasta:
    gasto = [0]
    lista, manual = [], False
    for ev, el in _eventos(z, "xl/workbook.xml", MAX_BYTES_WORKBOOK, gasto):
        if ev != "end":
            continue
        if el.tag == f"{NS}sheet":
            lista.append((el.get("name") or "", el.get("state") or "visible", el.get(f"{NS_REL}id") or ""))
            if len(lista) > MAX_ABAS:
                raise PlanilhaRecusada(GRANDE_DEMAIS)
        elif el.tag == f"{NS}calcPr":
            manual = (el.get("calcMode") or "") == "manual"
        elif el.tag in (f"{NS}definedName", f"{NS}definedNames"):
            el.clear()
    alvos = {}
    for ev, el in _eventos(z, "xl/_rels/workbook.xml.rels", MAX_BYTES_RELS, gasto):
        if ev == "end" and el.tag == f"{NS_PKG}Relationship":
            alvo = (el.get("Target") or "").replace("\\", "/")
            alvos[el.get("Id")] = alvo.lstrip("/") if alvo.startswith("/") else posixpath.normpath(f"xl/{alvo}")
    textos = _textos(z, gasto)
    pct = _formatos_pct(z, gasto)
    nomes = set(z.namelist())
    abas, celulas = [], [0]
    for nome, estado, rid in lista:
        aba = Aba(nome=nome, estado=estado)
        abas.append(aba)
        if estado != "visible":
            continue
        caminho = alvos.get(rid)
        if not caminho or caminho not in nomes or "/worksheets/" not in caminho:
            continue        # grafico, macro
        _ler_aba(z, caminho, aba, textos, pct, celulas, gasto)
    return Pasta(abas=abas, calculo_manual=manual)


def _ler_aba(z, caminho, aba: Aba, textos, pct, celulas: list, gasto: list) -> None:
    mestras: dict[str, str] = {}
    dados_aba = None
    linha_n = 0
    for ev, el in _eventos(z, caminho, MAX_BYTES_ABA, gasto):
        if ev == "start":
            if el.tag == f"{NS}sheetData":
                dados_aba = el
            continue
        if el.tag == f"{NS}mergeCell":
            ref = el.get("ref") or ""
            if ":" in ref:
                a, b = ref.split(":", 1)
                ra, rb = _rc(a), _rc(b)
                if ra and rb:
                    aba.mescladas.append((ra[0], ra[1], rb[0], rb[1]))
                    if len(aba.mescladas) > MAX_MESCLADAS:
                        raise PlanilhaRecusada(GRANDE_DEMAIS)
            continue
        if el.tag != f"{NS}row":
            continue
        try:
            linha_n = int(el.get("r") or linha_n + 1)
        except ValueError:
            linha_n += 1
        if linha_n > MAX_LINHAS:
            if dados_aba is not None:
                dados_aba.clear()
            continue
        col_n = 0
        for c in el:
            if c.tag != f"{NS}c":
                continue
            rc = _rc(c.get("r") or "")
            col_n = rc[1] if rc else col_n + 1
            if col_n > MAX_COLUNAS:
                continue
            cel = _celula(c, textos, pct, mestras)
            if cel is None:
                continue
            aba.cel[(linha_n, col_n)] = cel
            celulas[0] += 1
            if celulas[0] > MAX_CELULAS:
                raise PlanilhaRecusada(GRANDE_DEMAIS)
        if dados_aba is not None:
            dados_aba.clear()
    for cel in aba.cel.values():
        if cel.si is not None and not cel.f:
            cel.f = "<compartilhada>" + mestras.get(cel.si, "")


def _celula(c, textos, pct, mestras) -> Cel | None:
    tipo = c.get("t")
    fel = c.find(f"{NS}f")
    vel = c.find(f"{NS}v")
    cel = Cel()
    if fel is not None:
        cel.tem_f = True
        cel.f = fel.text or ""
        if fel.get("t") == "shared":
            cel.si = fel.get("si")
            if cel.f:
                mestras[cel.si] = cel.f
    if tipo == "inlineStr":
        is_ = c.find(f"{NS}is")
        cel.v = "".join(t.text or "" for t in is_.iter(f"{NS}t")) if is_ is not None else None
    elif vel is not None and vel.text is not None:
        bruto = vel.text
        if tipo == "s":
            try:
                cel.v = textos[int(bruto)]
            except (ValueError, IndexError):
                cel.v = None
        elif tipo == "str":
            cel.v = bruto
        elif tipo == "e":
            cel.erro = bruto
        elif tipo == "b":
            cel.v = bruto == "1"
        else:
            try:
                n = float(bruto)
                cel.v = n if math.isfinite(n) else None
            except ValueError:
                cel.v = None
    try:
        s = int(c.get("s") or 0)
        cel.pct = pct[s] if 0 <= s < len(pct) else False
    except ValueError:
        pass
    if cel.v is None and cel.erro is None and not cel.tem_f:
        return None
    if isinstance(cel.v, str) and not cel.v.strip() and not cel.tem_f:
        return None
    return cel


# ---------------------------------------------------------------- vocabulario
# {N} vira o numero da medicao. Comparado pelo texto inteiro da celula, sem acento, em maiusculas, espacos reduzidos,
# pontilhado e ":"/"." do fim retirados. Rotulo fora da lista nao e' lido: a planilha fica vazia, nao errada.
VOCAB = {
    # cabecalho da coluna do periodo
    "hp_nesta": r"^NESTA MEDICAO( \(?R\$\)?)?$",
    "hp_valor_desta": r"^VALOR DESTA MEDICAO( \(?R\$\)?)?$",
    "hp_no_periodo": r"^NO PERIODO( \(?R\$\)?)?$",
    "hp_medicao_n": r"^MEDICAO 0*{N}$",
    "hp_valor_n_medicao": r"^VALOR 0*{N} ?\.?[AO]? MEDICAO$",
    # linha do total geral
    "tr_total_geral": r"^TOTAL GERAL$",
    "tr_total_acumulado": r"^TOTAL ACUMULADO$",
    "tr_valor_total": r"^VALOR TOTAL$",
    "tr_valor_total_acumulado": r"^VALOR TOTAL ACUMULADO$",
    "tr_totais": r"^TOTAIS$",
    "tr_valores_totais": r"^VALORES TOTAIS$",
    # rotulo de linha do total do periodo (o valor e' o primeiro numero a direita)
    "rp_total_desta": r"^TOTAL DESTA MEDICAO$",
    "rp_total_nesta": r"^TOTAL NESTA MEDICAO$",
    "rp_total_geral_nesta": r"^TOTAL GERAL NESTA MEDICAO$",
    "rp_nesta": r"^NESTA MEDICAO$",
    "rp_valor_liquido_desta": r"^VALOR LIQUIDO DESTA MEDICAO$",
    # ficha EAP: rotulo acima da coluna "MEDICAO N", valor na celula de baixo
    "ea_valor_medido": r"^VALOR MEDIDO$",
    "ea_valor_a_pagar": r"^VALOR A PAGAR$",
    # quadro de controle financeiro
    "q_medicoes_pi": r"^MEDICOES P\.? ?I\.?$",
    "q_medicoes_reajust": r"^MEDICOES REAJUST(\.|E|AMENTO)?$",
    "q_periodo": r"^PERIODO$",
    "q_linha_n_medicao": r"^0*{N} ?[AO]? MEDICAO$",
    # aba de reajuste
    "rj_valor_do_reajuste": r"^VALOR DO REAJUSTE( \(R\))?( \(?R\$\)?)?$",
    "rj_valor_reajustado": r"^VALOR REAJUSTADO$",
    "bs_valor_revisivel": r"^VALOR REVISIVEL( \(R\$\))?$",
    "bs_valor_das_medicoes": r"^VALOR DAS MEDICOES$",
    "rt_total_geral_reajuste": r"^TOTAL GERAL DO REAJUSTE DAS MEDICOES JA REALIZADAS$",
    "rt_total_reajuste": r"^TOTAL REAJUSTE$",
    "lg_cab_medicao": r"^MEDICAO$",
    "lg_linha_n": r"^0*{N} ?[AO]?$",
}
GRUPOS = {
    "cab_periodo": ["hp_nesta", "hp_valor_desta", "hp_no_periodo", "hp_medicao_n", "hp_valor_n_medicao"],
    "linha_total": ["tr_total_geral", "tr_total_acumulado", "tr_valor_total", "tr_valor_total_acumulado", "tr_totais",
                    "tr_valores_totais"],
    "rot_periodo": ["rp_total_desta", "rp_total_nesta", "rp_total_geral_nesta", "rp_nesta", "rp_valor_liquido_desta"],
    "cab_reajuste": ["rj_valor_do_reajuste", "rj_valor_reajustado"],
    "linha_total_reajuste": ["tr_total_geral", "tr_totais", "rt_total_geral_reajuste", "rt_total_reajuste"],
}
POR_N = {"hp_medicao_n", "hp_valor_n_medicao"}          # cabecalhos que ja' dizem o numero da medicao


def norm(s) -> str:
    s = unicodedata.normalize("NFKD", str(s).replace("°", "º"))      # "12° MEDIÇÃO": o sinal de grau como ordinal
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.replace("\xa0", " ").upper()
    s = re.sub(r"\.{2,}", " ", s)               # pontilhado "Total Nesta Medição ........"
    s = re.sub(r"\s+", " ", s).strip()
    return s.rstrip(" :.").strip()


def _brl(c: int | None) -> str:
    return "—" if c is None else dinheiro.format_brl(c)


@dataclass
class Achado:
    tipo: str                 # T, R, E, Ep, Q (fortes); t, B (so' confirmam); r (so' a trava de parcela); RT, RN, RQ
    aba: str
    lin: int
    col: int
    valor: int | None         # centavos; None = a celula tem erro em cache
    vocab: frozenset
    formula: str | None = None
    por_n: bool = False       # o caminho ja' amarra a medicao N
    erro: str | None = None

    @property
    def onde(self) -> str:
        return f"{self.aba}!{col_letra(self.col)}{self.lin}"


@dataclass
class Leitura:
    valor: int | None = None
    motivo: str = ""
    origem: Achado | None = None
    confirmou: Achado | None = None
    achados: list = field(default_factory=list)
    avisos: list = field(default_factory=list)
    arquivo: str | None = None


class _Ix:
    """Indice de uma aba visivel: rotulos normalizados e acesso a numero."""

    def __init__(self, aba: Aba, N: int):
        self.aba, self.N = aba, N
        self.txt = {rc: norm(c.v) for rc, c in aba.cel.items() if isinstance(c.v, str) and c.v.strip()}
        self.rx = {k: re.compile(v.replace("{N}", str(N))) for k, v in VOCAB.items()}
        self.larg = {(r1, c1): c2 - c1 + 1 for (r1, c1, r2, c2) in aba.mescladas}
        self.alt = {(r1, c1): r2 - r1 + 1 for (r1, c1, r2, c2) in aba.mescladas}
        self._rot: dict[str, list] = {}
        self._linhas: dict[int, list[int]] | None = None
        self.achados = 0

    def casa(self, grupo_ou_id: str, texto: str) -> str | None:
        for i in GRUPOS.get(grupo_ou_id, [grupo_ou_id]):
            if self.rx[i].match(texto):
                return i
        return None

    def rotulos(self, grupo_ou_id: str) -> list:
        if grupo_ou_id not in self._rot:
            out = []
            for rc, t in self.txt.items():
                i = self.casa(grupo_ou_id, t)
                if i:
                    out.append((rc, i))
                    if len(out) > MAX_ROTULOS:
                        raise PlanilhaRecusada(ROTULOS_DEMAIS)
            self._rot[grupo_ou_id] = out
        return self._rot[grupo_ou_id]

    def colunas_da_linha(self, r: int) -> list[int]:
        if self._linhas is None:
            self._linhas = {}
            for (rr, cc) in self.aba.cel:
                self._linhas.setdefault(rr, []).append(cc)
            for cols in self._linhas.values():
                cols.sort()
        return self._linhas.get(r, [])

    def num(self, r: int, c: int):
        """(centavos, celula) do numero em (r, c); (None, celula) se erro; None se nao ha' numero (vazio, texto,
        percentual, fora do teto)."""
        x = self.aba.cel.get((r, c))
        if x is None:
            return None
        if x.erro:
            return (None, x)
        if isinstance(x.v, bool) or not isinstance(x.v, float) or x.pct:
            return None
        if abs(x.v) * 100 > dinheiro.TETO_CENTAVOS:       # antes de converter: o Decimal estoura perto de 1e26
            return (None, Cel(v=x.v, f=x.f, erro="valor fora do limite", tem_f=x.tem_f))   # trava como um #REF!
        return (dinheiro.centavos_da_planilha(x.v), x)


def _achado(tipo, ix: _Ix, r, c, n, vocab, por_n=False) -> Achado:
    v, cel = n
    ix.achados += 1
    if ix.achados > MAX_ACHADOS:
        raise PlanilhaRecusada(ROTULOS_DEMAIS)
    return Achado(tipo, ix.aba.nome, r, c, v, frozenset(vocab), cel.f if cel.tem_f else None, por_n=por_n,
                  erro=cel.erro)


_RX_DINHEIRO = re.compile(r"R\$|\bVALOR(ES)?\b|\bPRECOS?\b")


def _cobre(ix: _Ix, r, c) -> str:
    """O texto da celula que cobre (r, c): a propria, ou a mesclada que passa por ela."""
    if (r, c) in ix.txt:
        return ix.txt[(r, c)]
    for (r1, c1, r2, c2) in ix.aba.mescladas:
        if r1 <= r <= r2 and c1 <= c <= c2 and (r1, c1) in ix.txt:
            return ix.txt[(r1, c1)]
    return ""


def _cabecalhos_periodo(ix: _Ix) -> list:
    """[(linha, coluna do valor, id, dinheiro)]. A coluna do valor e' a do sub-cabecalho "R$" quando o cabecalho cobre
    "%" e "R$"; senao, a propria. `dinheiro`: o cabecalho, o de cima ou o de baixo diz R$, VALOR ou PREÇO (coluna de
    quantidade tambem se chama "NESTA MEDIÇÃO")."""
    out = []
    for (r, c), i in ix.rotulos("cab_periodo"):
        larg = min(ix.larg.get((r, c), 1), 4)
        alt = ix.alt.get((r, c), 1)
        col, sub = c, False
        for cc in range(c, c + max(larg, 2)):
            if cc >= c + larg and (r, cc) in ix.txt:
                break               # a vizinha nao mesclada com cabecalho proprio ("ACUMULADO") e' outra coluna
            if ix.txt.get((r + alt, cc)) == "R$":
                col, sub = cc, True
                break
        proprio = ix.txt[(r, c)]
        acima = " ".join(_cobre(ix, r - k, c) for k in (1, 2))
        dinheiro_ = sub or bool(_RX_DINHEIRO.search(proprio)) or (
            bool(_RX_DINHEIRO.search(acima)) and "QUANT" not in acima)
        out.append((r, col, i, dinheiro_))
    return out


def _indices(pasta: Pasta, N: int) -> list[_Ix]:
    return [_Ix(a, N) for a in pasta.abas if a.visivel and a.cel]


def achados_medicao(pasta: Pasta, N: int) -> list[Achado]:
    out: list[Achado] = []
    ixs = _indices(pasta, N)
    for ix in ixs:
        cabs = _cabecalhos_periodo(ix)
        # T: linha de total geral x coluna do periodo ("t" quando a coluna nao se diz de dinheiro)
        for (lr, lc), idl in ix.rotulos("linha_total"):
            for (hr, hc, idh, din) in cabs:
                if hr >= lr or hc == lc:
                    continue
                n = ix.num(lr, hc)
                if n is not None:
                    out.append(_achado("T" if din else "t", ix, lr, hc, n, {idl, idh}, por_n=idh in POR_N))
        # R: rotulo do total do periodo -> primeiro numero a direita, parando no primeiro texto
        for (r, c), idr in ix.rotulos("rot_periodo"):
            alvo = None
            for cc in (cc for cc in ix.colunas_da_linha(r) if cc > c):
                if (r, cc) in ix.txt:
                    break
                n = ix.num(r, cc)
                if n is not None:
                    alvo = (cc, n)
                    break
            if alvo is None:
                continue
            forte = any(hr < r and din for (hr, _hc, _i, din) in cabs)   # tabela em R$ acima do rotulo
            out.append(_achado("R" if forte else "r", ix, r, alvo[0], alvo[1], {idr}))
        # E/Ep: "Valor Medido" / "Valor a pagar" acima da coluna "MEDIÇÃO N", valor na celula de baixo
        cols_n: dict[int, list] = {}
        for (r0, c0), idh in ix.rotulos("cab_periodo"):
            if idh in POR_N:
                cols_n.setdefault(c0, []).append((r0, idh))
        for ide in ("ea_valor_medido", "ea_valor_a_pagar"):
            for (r, c), _i in ix.rotulos(ide):
                if c not in cols_n or not any(hr > r for hr, _ in cols_n[c]):
                    continue
                n = ix.num(r + 1, c)
                if n is None:
                    continue
                _hr, idh = min(x for x in cols_n[c] if x[0] > r)
                out.append(_achado("E" if ide == "ea_valor_medido" else "Ep", ix, r + 1, c, n, {ide, idh},
                                   por_n=True))
        # Q: quadro de controle financeiro, linha "Nª medição" x MEDIÇÕES P.I / PERIODO
        out += _quadro(ix, "q_medicoes_pi", "Q")
        # B: base do reajuste (so' confirma)
        for (hr, hc), idb in ix.rotulos("bs_valor_revisivel"):
            for (lr, lc), idl in ix.rotulos("linha_total"):
                if lr > hr:
                    n = ix.num(lr, hc)
                    if n is not None:
                        out.append(_achado("B", ix, lr, hc, n, {idb, idl}))
        out += _razao(ix, "bs_valor_das_medicoes", "B")
    # T/R achado em aba que tem coluna de reajuste e' a base do reajuste (so' confirma)
    abas_rj = {ix.aba.nome for ix in ixs if ix.rotulos("cab_reajuste")}
    for a in out:
        if a.tipo in ("T", "t", "R", "r") and a.aba in abas_rj:
            a.tipo = "B"
    return out


def _quadro(ix: _Ix, id_grupo: str, tipo: str) -> list[Achado]:
    out = []
    for (hr, hc), idg in ix.rotulos(id_grupo):
        pcol = None
        for dc in (0, 1):
            if ix.casa("q_periodo", ix.txt.get((hr + 1, hc + dc), "")):
                pcol = hc + dc
                break
        if pcol is None:
            continue
        for (r, c), idl in ix.rotulos("q_linha_n_medicao"):
            if r > hr + 1 and c < hc:
                n = ix.num(r, pcol)
                if n is not None:
                    out.append(_achado(tipo, ix, r, pcol, n, {idg, "q_periodo", idl}, por_n=True))
    return out


def _razao(ix: _Ix, id_coluna: str, tipo: str) -> list[Achado]:
    """Razao por medicao: coluna "Medição" com "8ª" e a coluna pedida na mesma linha."""
    out = []
    cabs: dict[int, list] = {}          # por linha e por coluna: os tres rotulos cruzados um a um davam 125 milhoes de voltas
    for (mr, mc), idm in ix.rotulos("lg_cab_medicao"):
        cabs.setdefault(mr, []).append((mc, idm))
    linhas: dict[int, list] = {}
    for (r, c), idl in ix.rotulos("lg_linha_n"):
        linhas.setdefault(c, []).append((r, idl))
    for (hr, hc), idc in ix.rotulos(id_coluna):
        for mc, idm in cabs.get(hr, []):
            if mc >= hc:
                continue
            for r, idl in linhas.get(mc, []):
                if r > hr:
                    n = ix.num(r, hc)
                    if n is not None:
                        out.append(_achado(tipo, ix, r, hc, n, {idc, idm, idl}, por_n=True))
    return out


# o numero depois de "MEDICAO": o seguido de "/" e o mes seguido do ano ("09_2026", "09-2026", "09 2026") sao a competencia;
# o ponto so' desfaz a leitura quando vem outro algarismo ("100.000,00"), porque o de "Medição 54.xlsx" e' o da extensao
_DEPOIS = r"(?:N\.?O?\.? ?)?(?!(?:0?[1-9]|1[0-2])[-_ ]20\d{2}(?!\d))0*(\d{1,3})(?![\d/]|[.,]\d)"
_RX_N2 = re.compile(rf"\bMEDICAO {_DEPOIS}")
# "12ª MEDIÇÃO", "12ª - MEDIÇÃO", "12ª (DÉCIMA SEGUNDA) MEDIÇÃO"; sem o ordinal, so' o numero encostado e sem outro depois
# da palavra: em "MT 388 - MEDIÇÃO 54" e em "LOTE 2 - MEDIÇÃO 1" o numero da medicao e' o de depois
_RX_N1 = re.compile(r"(?<![\d/.,-])0*(\d{1,3})(?: ?\.?[AO]\.? ?(?:\([^)]{0,40}\) ?)?-? ?MEDICAO\b"
                    rf"| ?MEDICAO\b(?! ?-? ?{_DEPOIS}))")


def numeros_declarados(texto_norm: str) -> set[int]:
    s = set()
    for rx in (_RX_N1, _RX_N2):
        for m in rx.finditer(texto_norm):
            n = int(m.group(1))
            if 0 < n <= MAX_N:
                s.add(n)
    return s


_RX_NOME = re.compile(r"(?<![\d/.,-])0*(\d{1,3}) ?\.?[AO]?\.? ?_?(?:MED(?:ICAO)?|REAJ(?:USTE|USTAMENTO)?)(?![A-Z])")


def numeros_no_nome(nome_arquivo: str | None) -> set[int]:
    """Os numeros de medicao que o NOME do arquivo declara ("54a MEDIÇÃO (09_2026)...", "Reaj. 35a Medição...")."""
    if not nome_arquivo:
        return set()
    t = norm(nome_arquivo)
    s = {int(m.group(1)) for m in _RX_NOME.finditer(t)} | numeros_declarados(t)
    return {n for n in s if 0 < n <= MAX_N}


# o mes no nome: "(07.2026)", como o sistema escreve, "09_2026", "09-2026". O dia inteiro ("10.11.2026") e' o de quem salvou
_RX_DIA = re.compile(r"(?<!\d)\d{1,2}([-_. ])\d{1,2}\1\d{4}(?!\d)")
_RX_MES = re.compile(r"(?<!\d)(0?[1-9]|1[0-2])[-_. ](20\d{2})(?!\d)")


def meses_no_nome(nome_arquivo: str | None) -> set[str]:
    """As competencias ("AAAA-MM") que o nome do arquivo diz."""
    return {f"{ano}-{int(mes):02d}" for mes, ano in _RX_MES.findall(_RX_DIA.sub(" ", nome_arquivo or ""))}


class Desta(NamedTuple):
    """Onde o nosso numero e o do orgao diferem, o que separa a planilha desta medicao da de outra da mesma obra."""
    competencia: str | None         # a desta, "AAAA-MM"
    outra: str | None               # a que no orgao tem o NOSSO numero, como se le: "11ª medição (06/2026)"


def _pode_ser_da_outra(nome_arquivo: str | None, N: int, no_orgao: int, desta: Desta | None) -> str | None:
    """O total saiu so' pelo nosso numero, que no orgao e' o de outra medicao da obra (a nossa 12ª e' a 13ª dele, e a 12ª dele e' a
    nossa 11ª): devolvida na conversa errada, a planilha dela entraria como a desta. O numero do orgao ou o mes desta, no nome
    do arquivo, dizem que e' ela; o mes de outra, ou nada, fica com a pessoa."""
    if desta is None or no_orgao in numeros_no_nome(nome_arquivo):
        return None
    if desta.competencia and (meses := meses_no_nome(nome_arquivo)):
        if desta.competencia in meses:
            return None
        return (f"o nome do arquivo diz {' e '.join(_mes_br(m) for m in sorted(meses))}, e a medição lançada é a de "
                f"{_mes_br(desta.competencia)}")
    return desta.outra and (f"a planilha diz {N}ª medição, e no órgão esse número é o da nossa {desta.outra}: confira de qual das "
                            "duas ela é")


def _mes_br(competencia: str) -> str:
    return f"{competencia[5:7]}/{competencia[:4]}"


def _nome_diz_outra(nome_arquivo: str | None, N: int, nossos: tuple[int, ...] = ()) -> str | None:
    """`nossos`: os dois numeros da medicao, o da Lotufo e o do orgao, quando sao diferentes; o nome pode dizer qualquer um."""
    s = numeros_no_nome(nome_arquivo)
    if s and not s & {N, *nossos}:
        return (f"o nome do arquivo diz {max(s)}ª medição, e a medição lançada é a "
                + (f"{nossos[0]}ª ({nossos[1]}ª no órgão)" if nossos else f"{N}ª"))
    return None


def medicao_declarada(pasta: Pasta, nome_aba: str, N: int) -> set[int]:
    """Os numeros de medicao que a aba declara no proprio nome e acima da primeira tabela reconhecida."""
    aba = next(a for a in pasta.abas if a.nome == nome_aba)
    ix = _Ix(aba, N)
    cabs = [r for (r, _c), _i in ix.rotulos("cab_periodo")]
    for g in ("q_medicoes_pi", "q_medicoes_reajust", "cab_reajuste", "bs_valor_revisivel", "bs_valor_das_medicoes"):
        cabs += [r for (r, _c), _i in ix.rotulos(g)]
    limite = min(min(cabs) - 1, 30) if cabs else 15
    s = numeros_declarados(norm(nome_aba))
    for (r, _c), t in ix.txt.items():
        if r <= limite:
            s |= numeros_declarados(t)
    return s


_RX_CLONE = re.compile(r"\s*(\(\d+\)|- ?COPIA|COPIA)\s*$")


def _base_nome(nome: str) -> str:
    """O nome da aba sem a marca de copia ("Contr.Financ. (5)", "Resumo - Cópia"), e sem a pontuacao do fim
    retirada DEPOIS da marca (senao "Contr.Financ." e "Contr.Financ. (2)" dariam nomes diferentes)."""
    n = norm(nome)
    while True:
        m = _RX_CLONE.sub("", n).strip().rstrip(" :.-_").strip()
        if m == n:
            return n
        n = m


_ORDEM = {"T": 0, "R": 1, "E": 2, "Ep": 3, "Q": 4, "t": 5, "B": 6}
FORTES = ("T", "R", "E", "Ep", "Q")


def _testemunhas(achados: list[Achado]) -> list[Achado]:
    """Uma testemunha por ABA (a de caminho mais forte). Nao sao testemunhas diferentes: duas celulas da mesma aba;
    a aba copiada; duas celulas, em abas diferentes, com a mesma formula escrita. A celula que so' aponta para outra
    aba (=Resumo!R179) conta: quem a acha e' o rotulo da propria aba."""
    out: list[Achado] = []
    for a in sorted(achados, key=lambda a: _ORDEM.get(a.tipo, 9)):
        if not any(_base_nome(a.aba) == _base_nome(b.aba) or (bool(a.formula) and a.formula == b.formula)
                   for b in out):
            out.append(a)
    return out


CALCULO_MANUAL = "a planilha está com cálculo manual: os valores guardados podem estar desatualizados"


def ler_medicao(pasta: Pasta, N: int, nome_arquivo: str | None = None, nossos: tuple[int, ...] = ()) -> Leitura:
    L = Leitura(arquivo=nome_arquivo)
    if pasta.calculo_manual:
        L.motivo = CALCULO_MANUAL
        return L
    if outra := _nome_diz_outra(nome_arquivo, N, nossos):
        L.motivo = outra
        return L
    ach = achados_medicao(pasta, N)
    L.achados = ach
    fortes = [a for a in ach if a.tipo in FORTES]
    if not fortes:
        L.motivo = "nenhum total da medição reconhecido em aba visível"
        return L
    com_erro = [a for a in fortes if a.valor is None]
    if com_erro:
        L.motivo = f"a célula do total está com erro ({com_erro[0].erro}) em {com_erro[0].onde}"
        return L
    if len({a.valor for a in fortes}) > 1:
        ex = "; ".join(f"{a.onde} = {_brl(a.valor)}" for a in fortes[:6])
        L.motivo = f"a planilha diz valores diferentes para a medição: {ex}"
        return L
    v = fortes[0].valor
    if v < 0:
        L.motivo = f"total negativo em {fortes[0].onde}"
        return L
    if v == 0 and N not in numeros_no_nome(nome_arquivo):
        L.motivo = (f"a planilha diz 0,00 em {fortes[0].onde} e o nome do arquivo não diz que é a {N}ª medição: "
                    f"zero é também o que diz a coluna de uma medição futura")
        return L
    apoio = [a for a in ach if a.valor == v and a.tipo in FORTES + ("B", "t")]
    decl = {nome: medicao_declarada(pasta, nome, N) for nome in {a.aba for a in apoio}}
    outra = sorted(nome for nome, d in decl.items() if d and max(d) != N)
    for nome in outra:
        L.avisos.append(f"a aba {nome} diz {max(decl[nome])}ª medição")
    tes = _testemunhas([a for a in apoio if a.aba not in outra])
    if not any(a.tipo in FORTES for a in tes):
        L.motivo = (f"{L.avisos[0]}, e a medição lançada é a {N}ª" if outra
                    else f"nenhum total da medição reconhecido para a {N}ª")
        return L
    if len(tes) < 2:
        L.motivo = f"só a aba {tes[0].aba} diz o valor ({tes[0].onde} = {_brl(v)}); falta outra aba para conferir"
        if outra:
            L.motivo += f" ({L.avisos[0]}, e a medição lançada é a {N}ª)"
        return L
    if not any(a.por_n or (decl[a.aba] and max(decl[a.aba]) == N) for a in tes):
        L.motivo = f"a planilha não diz de qual medição é o total ({tes[0].onde} = {_brl(v)})"
        return L
    maior = [a for a in ach if a.tipo == "r" and a.valor is not None and a.valor > v]
    if maior:
        L.motivo = (f"{maior[0].onde} diz {_brl(maior[0].valor)} como total desta medição, mais que {_brl(v)} "
                    f"de {tes[0].onde}")
        return L
    L.valor, L.origem, L.confirmou = v, tes[0], tes[1]
    return L


# ---------------------------------------------------------------- reajuste
def achados_reajuste(pasta: Pasta, N: int) -> list[Achado]:
    out: list[Achado] = []
    for ix in _indices(pasta, N):
        cabs = ix.rotulos("cab_reajuste")
        for (hr, hc), idh in cabs:
            # RT: linha de total x coluna do valor do reajuste
            for (lr, lc), idl in ix.rotulos("linha_total_reajuste"):
                if lr <= hr:
                    continue
                n = ix.num(lr, hc)
                if n is not None:
                    out.append(_achado("RT", ix, lr, hc, n, {idh, idl}))
            # RN: linha "Nª MEDIÇÃO" x coluna do valor do reajuste
            for (r, c), idl in ix.rotulos("q_linha_n_medicao"):
                if r > hr and c < hc:
                    n = ix.num(r, hc)
                    if n is not None:
                        out.append(_achado("RN", ix, r, hc, n, {idh, idl}, por_n=True))
        for idh in GRUPOS["cab_reajuste"]:
            out += _razao(ix, idh, "RN")
        # RQ: quadro de controle, linha "Nª medição" x MEDIÇÕES REAJUST. / PERIODO (so' confirma)
        out += _quadro(ix, "q_medicoes_reajust", "RQ")
    return out


def ler_reajuste(pasta: Pasta, N: int, medicao_centavos: int | None = None,
                 leitura_medicao: Leitura | None = None, nome_arquivo: str | None = None,
                 nossos: tuple[int, ...] = ()) -> Leitura:
    """`medicao_centavos`: o valor da medicao conhecido de fora (lido no arquivo de medicao enviado junto, ou ja'
    lancado). Sem ele, vale o valor da medicao lido e conferido neste mesmo arquivo."""
    L = Leitura(arquivo=nome_arquivo)
    if pasta.calculo_manual:
        L.motivo = CALCULO_MANUAL
        return L
    if outra := _nome_diz_outra(nome_arquivo, N, nossos):
        L.motivo = outra
        return L
    ach = achados_reajuste(pasta, N)
    L.achados = ach
    fonte = [a for a in ach if a.tipo in ("RT", "RN")]
    if not fonte:
        L.motivo = "o arquivo não tem aba de reajuste com o total do período"
        if any(a.tipo == "RQ" for a in ach):
            L.motivo += " (o quadro de controle financeiro, sozinho, não vale: pode ter sido digitado antes do cálculo)"
        return L
    com_erro = [a for a in fonte if a.valor is None]
    if com_erro:
        L.motivo = f"a célula do reajuste está com erro ({com_erro[0].erro}) em {com_erro[0].onde}"
        return L
    if len({a.valor for a in fonte}) > 1:
        ex = "; ".join(f"{a.onde} = {_brl(a.valor)}" for a in fonte[:6])
        L.motivo = f"a aba de reajuste diz valores diferentes: {ex}"
        return L
    v = fonte[0].valor
    if v < 0:
        L.motivo = f"reajuste negativo em {fonte[0].onde}"
        return L
    if v == 0 and N not in numeros_no_nome(nome_arquivo):
        L.motivo = (f"a aba de reajuste diz 0,00 em {fonte[0].onde} e o nome do arquivo não diz que é a {N}ª "
                    f"medição: zero é também o que diz a linha de uma medição futura")
        return L
    fonte.sort(key=lambda a: a.tipo != "RN")
    orig = fonte[0]
    abas_fonte = {a.aba for a in fonte}
    amarra = any(a.por_n for a in fonte)
    for nome in sorted(abas_fonte):
        decl = medicao_declarada(pasta, nome, N)
        if decl and max(decl) != N:
            L.motivo = f"a aba {nome} diz {max(decl)}ª medição, e a medição lançada é a {N}ª"
            return L
        if decl and max(decl) == N:
            amarra = True
    if not amarra:
        L.motivo = f"a aba de reajuste não diz de qual medição é ({orig.onde} = {_brl(v)})"
        return L
    rq = [a for a in ach if a.tipo == "RQ" and a.valor is not None]
    diverge = next((a for a in rq if a.valor != v), None)
    if diverge is not None:
        L.motivo = (f"o quadro de controle diz {_brl(diverge.valor)} ({diverge.onde}) e a aba de reajuste diz "
                    f"{_brl(v)} ({orig.onde})")
        return L
    # (a) o quadro de controle, em outra aba, diz o mesmo valor
    conf = next((a for a in rq if a.valor == v and a.aba not in abas_fonte), None)
    # (b) a base sobre a qual a aba calcula o reajuste e' o valor da medicao
    if conf is None:
        if medicao_centavos is None:
            lm = leitura_medicao if leitura_medicao is not None else ler_medicao(pasta, N, nome_arquivo, nossos)
            medicao_centavos = lm.valor
        if medicao_centavos is not None:
            # a base (VALOR REVISIVEL, VALOR DAS MEDICOES) ou o quadro P.I dentro da propria aba de reajuste (onde ele
            # e' a coluna sobre a qual o reajuste e' calculado); uma base da aba que diz outro valor desfaz a conferencia
            na_aba = [a for a in achados_medicao(pasta, N) if a.tipo in ("B", "Q") and a.aba in abas_fonte]
            if not any(a.tipo == "B" and a.valor != medicao_centavos for a in na_aba):
                conf = next((a for a in na_aba if a.valor == medicao_centavos), None)
    if conf is None:
        L.motivo = (f"só a aba de reajuste diz o valor ({orig.onde} = {_brl(v)}); falta o quadro de controle ou a base "
                    f"igual ao valor da medição para conferir")
        return L
    L.valor, L.origem, L.confirmou = v, orig, conf
    return L


# ---------------------------------------------------------------- arquivos enviados juntos
def ler_conjunto(pastas: list[Pasta], N: int, medicao_centavos: int | None = None, nomes: list[str | None] | None = None,
                 no_orgao: int | None = None, desta: Desta | None = None) -> tuple[Leitura, Leitura]:
    """(medicao, reajuste) de `_ler_conjunto`. `no_orgao`: o nº da medicao no orgao. Quando ele e' outro, o nome do arquivo
    pode dizer qualquer um dos dois (o sistema manda a planilha com o do orgao), e as abas tambem: le-se com cada um. `desta`: o que
    diz se a planilha pode ser a de outra medicao; sem ele nao se pergunta (as versoes ja' registradas)."""
    if no_orgao in (None, N):
        return _ler_conjunto(pastas, N, medicao_centavos, nomes)
    lidos = [_ler_conjunto(pastas, n, medicao_centavos, nomes, (N, no_orgao)) for n in (N, no_orgao)]
    return tuple(_de_um_dos_numeros(*par, N, no_orgao, desta) for par in zip(*lidos))


def _de_um_dos_numeros(nosso: Leitura, do_orgao: Leitura, N: int, no_orgao: int, desta: Desta | None = None) -> Leitura:
    """A leitura que achou o total. A do nosso numero so' vale quando a planilha nao tem nada com o do orgao: na que tem uma
    coluna por medicao com a numeracao dele, a nossa e' a de um mes anterior, e a do orgao que nao fecha (corrigida numa aba
    so', com erro de formula) fica vazia, com o motivo dela. Os dois numeros achando totais diferentes, ou zero na do orgao (o
    nome que o sistema da' sempre diz esse numero, e zero e' tambem o da medicao futura): fica vazio."""
    if do_orgao.valor is None:
        if any(a.por_n and a.valor != 0 for a in do_orgao.achados):         # zero e' o que diz a coluna de uma medicao futura
            return do_orgao
        if nosso.valor is not None and (duvida := _pode_ser_da_outra(nosso.arquivo, N, no_orgao, desta)):
            return Leitura(arquivo=nosso.arquivo, motivo=duvida)
        # sem total nenhum, o motivo e' o da leitura com o numero que as abas dizem
        return do_orgao if nosso.valor is None and nosso.avisos and not do_orgao.avisos else nosso
    if nosso.valor is None and do_orgao.valor:
        return do_orgao
    if nosso.valor == do_orgao.valor:
        return nosso
    return Leitura(arquivo=nosso.arquivo, motivo=(
        f"a planilha diz 0,00 em {do_orgao.origem.onde} para a {no_orgao}ª medição: zero é também o que diz a coluna de uma "
        "medição futura" if nosso.valor is None else
        f"a planilha tem um total para o nosso número ({nosso.origem.onde} = {_brl(nosso.valor)}) e outro para o do órgão "
        f"({do_orgao.origem.onde} = {_brl(do_orgao.valor)})"))


def _ler_conjunto(pastas: list[Pasta], N: int, medicao_centavos: int | None, nomes: list[str | None] | None,
                  nossos: tuple[int, ...] = ()) -> tuple[Leitura, Leitura]:
    """(medicao, reajuste) para os arquivos da MESMA medicao. Cada arquivo e' lido sozinho; dois arquivos que
    preenchem valores diferentes deixam vazio. O reajuste de um arquivo so' de reajuste e' conferido contra a medicao
    lida no outro (ou contra `medicao_centavos`, o valor ja' lancado)."""
    nomes = nomes or [None] * len(pastas)
    meds = [ler_medicao(p, N, nm, nossos) for p, nm in zip(pastas, nomes)]
    lidos = [m for m in meds if m.valor is not None]
    if len({m.valor for m in lidos}) > 1:
        med = Leitura(motivo="os arquivos dizem valores diferentes para a medição: "
                             + "; ".join(f"{m.arquivo or m.origem.aba}: {m.origem.onde} = {_brl(m.valor)}"
                                         for m in lidos))
    elif lidos:
        med = lidos[0]
    else:
        med = meds[0] if meds else Leitura(motivo="nenhum arquivo")
    base = med.valor if med.valor is not None else medicao_centavos
    rjs = [ler_reajuste(p, N, base, nome_arquivo=nm, nossos=nossos) for p, nm in zip(pastas, nomes)]
    lidos = [r for r in rjs if r.valor is not None]
    if len({r.valor for r in lidos}) > 1:
        rj = Leitura(motivo="os arquivos dizem valores diferentes para o reajuste: "
                            + "; ".join(f"{r.arquivo or r.origem.aba}: {r.origem.onde} = {_brl(r.valor)}"
                                        for r in lidos))
    elif lidos:
        rj = lidos[0]
    else:
        com_fonte = [r for r in rjs if any(a.tipo in ("RT", "RN") for a in r.achados)]
        rj = com_fonte[0] if com_fonte else (rjs[0] if rjs else Leitura(motivo="nenhum arquivo"))
    for vazia, todas in ((med, meds), (rj, rjs)):       # `_de_um_dos_numeros` olha o que se achou em qualquer dos arquivos
        if vazia.valor is None:
            vazia.achados = [a for x in todas for a in x.achados]
    return med, rj


def _json(L: Leitura) -> dict:
    return {"valor_centavos": L.valor, "arquivo": L.arquivo if L.valor is not None else None,
            "origem": L.origem.onde if L.origem else None, "confirmou": L.confirmou.onde if L.confirmou else None,
            "motivo": L.motivo or None, "avisos": list(L.avisos)}


def _vazia(motivo: str) -> dict:
    vazio = {"valor_centavos": None, "arquivo": None, "origem": None, "confirmou": None, "motivo": motivo}
    return {"medicao": {**vazio, "avisos": []}, "reajuste": {**vazio, "avisos": []}}


def ler_com_limite(arquivos: list[tuple[str, bytes]], N: int, medicao_centavos: int | None = None,
                   prazo: float | None = None, no_orgao: int | None = None, desta: Desta | None = None) -> dict:
    """`ler_arquivos` num subprocesso, como a leitura de PDF (`leitura_pdf.com_limite`): a planilha pesada, que pode vir
    de fora, nao segura as telas dos outros, e a que passa do prazo volta sem valor, com o motivo. Nunca levanta."""
    if not any((nome or "").lower().endswith(EXTENSOES) for nome, _dados in arquivos):
        return ler_arquivos(arquivos, N, medicao_centavos, no_orgao, desta)      # nada a abrir: sem o custo do processo
    ate = time.monotonic() + (PRAZO_S if prazo is None else prazo)
    try:
        return leitura_pdf.com_limite(b"", "planilha", None, (arquivos, N, medicao_centavos, no_orgao, desta), ate=ate, vagas=_VAGA)
    except leitura_pdf.LeituraOcupada:
        return _vazia(OCUPADO)
    except leitura_pdf.LeituraDemorou:
        return _vazia(DEMOROU)
    except ValueError:                  # o processo morreu (memoria) ou o leitor quebrou: o motivo tecnico fica no log
        return _vazia(NAO_LEU)


def ler_arquivos(arquivos: list[tuple[str, bytes]], N: int, medicao_centavos: int | None = None,
                 no_orgao: int | None = None, desta: Desta | None = None) -> dict:
    """A leitura dos arquivos anexados a abertura da medicao N: {"medicao": {...}, "reajuste": {...}}, cada um com
    `valor_centavos` (ou None), `arquivo` (o nome do lido), `origem` e `confirmou` ("Aba!Célula"), `motivo` (por que
    ficou vazio) e `avisos`. So' .xlsx e .xlsm entram; os outros (PDF) sao ignorados. Arquivo que nao abre: vazio com
    o motivo. `medicao_centavos`: a medicao ja' lancada, so' para conferir o reajuste. `no_orgao` e `desta`: `ler_conjunto`."""
    pastas, nomes, recusas = [], [], []
    for nome, dados in arquivos:
        if not (nome or "").lower().endswith(EXTENSOES):
            continue
        try:
            pastas.append(abrir(dados))
            nomes.append(nome)
        except PlanilhaRecusada as e:
            recusas.append(f"{nome}: {e}")
    if not pastas:
        return _vazia("; ".join(recusas) or "nenhuma planilha .xlsx anexada")
    try:
        med, rj = ler_conjunto(pastas, N, medicao_centavos, nomes, no_orgao, desta)
    except PlanilhaRecusada as e:
        med = rj = Leitura(motivo=str(e))
    saida = {"medicao": _json(med), "reajuste": _json(rj)}
    if recusas:
        for k in ("medicao", "reajuste"):
            saida[k]["avisos"] = saida[k]["avisos"] + [f"não lida: {r}" for r in recusas]
    return saida

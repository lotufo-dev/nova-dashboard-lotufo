"""O que mudou, item a item, entre duas versoes da planilha de uma medicao (issue #610).

So' leitura: os dois xlsx ja' guardados com as versoes de `medicao_planilhas` passam pelo leitor da aba de resumo
(`leitura_planilha_medicao`, sem cadastro de custo: o grupo nao importa aqui) e se comparam. Nada se grava (D3 de
20/10/2026: a dashboard registra so' o total pedido e o aprovado).

- Chave do item: o nº do item quando as duas planilhas tem essa coluna; sem ela, codigo + discriminacao + ordem de
  ocorrencia (o "s/c" se repete). Nº repetido tambem conta a ocorrencia.
- Mudou: valor desta medicao (centavos) ou quantidade desta medicao (3 casas) diferente; o item que so' existe numa
  versao e' "incluido" ou "retirado". Item igual nao entra.
- A soma dos itens de cada versao tem de fechar, no centavo, com o TOTAL DESTA MEDIÇÃO (ou TOTAL GERAL) escrito na
  propria planilha, quando ela o escreve: diferenca que nao fecha nao se mostra.
- Versao que o leitor recusa, planilha em PDF, sem planilha ou acima do teto do leitor: "nao comparavel".

Issue #954 (P35), entre duas versoes quaisquer: os totais da medicao e do reajuste vem sempre, pelo leitor da
abertura (`leitor_planilha`, o mesmo que preenche a medicao nova); o que ele nao leu volta com `valor_centavos` None e
o motivo, e a tela diz "não lido". O item a item continua so' no desenho conhecido (o modelo da SINFRA, acima). Fora
dele, quando o tamanho das abas visiveis muda entre as versoes, a mensagem e' ESTRUTURA_MUDOU.
"""
import logging
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from app import arquivos, leitor_planilha
from app import leitura_planilha_medicao as leitura

log = logging.getLogger("app.comparacao_planilhas")

MENSAGEM = "Não reconheci a planilha desta versão para comparar; abra os dois arquivos"
UMA_VERSAO = "Esta medição tem uma versão só da planilha/carta"
SEM_VERSAO = "Esta medição não tem planilha/carta registrada"
MESMA_VERSAO = "Escolha duas versões diferentes para comparar"
SEM_ANTERIOR = "Não há versão anterior a esta para comparar"
NAO_ENCONTRADA = "Versão da planilha/carta não encontrada nesta medição"
ESTRUTURA_MUDOU = "A estrutura mudou; compare no Excel"
NAO_XLSX = "a planilha desta versão não é .xlsx"
_MILESIMO = Decimal("0.001")


def _quantidade(q: str | None) -> Decimal:
    """Quantidade desta medicao arredondada a 3 casas (vazia conta zero). Acima da precisao do decimal (26+
    digitos, arquivo de fora) a versao nao se compara."""
    try:
        d = Decimal(q).quantize(_MILESIMO, rounding=ROUND_HALF_UP) if q is not None else Decimal("0.000")
    except InvalidOperation:
        raise leitura.PlanilhaRecusada("a quantidade do item passa do máximo aceito") from None
    return d if d != 0 else Decimal("0.000")      # sem "-0.000"


def _texto_qtd(d: Decimal | None) -> str | None:
    return None if d is None else format(d, "f")


def _chaves(itens: list[dict], por_numero: bool) -> list[tuple]:
    vistos: dict[tuple, int] = {}
    saida = []
    for it in itens:
        base = (it["item"],) if por_numero else (it["codigo"] or "", it["descricao"] or "")
        vistos[base] = vistos.get(base, 0) + 1
        saida.append((*base, vistos[base]))
    return saida


def _fecha(lido: dict) -> None:
    """A soma dos itens fecha com o total escrito na planilha (quando ela escreve um)."""
    escrito = lido.get("total_planilha_centavos")
    if escrito is not None and escrito != lido["total_centavos"]:
        raise leitura.PlanilhaRecusada("a soma dos itens não fecha com o total da planilha")


def comparar_leituras(de: dict, para: dict) -> dict:
    """{"total_de", "total_para", "diferenca_centavos", "itens"} entre duas leituras de `leitura.ler`. Levanta
    `leitura.PlanilhaRecusada` se a soma de uma delas nao fecha com o total da propria planilha."""
    _fecha(de)
    _fecha(para)
    itens_de, itens_para = de["itens"], para["itens"]
    por_numero = all(it["item"] for it in itens_de + itens_para)
    lado_para = dict(zip(_chaves(itens_para, por_numero), itens_para))
    usados = set()
    saida = []

    def linha(base: dict, situacao: str, a: dict | None, b: dict | None) -> dict:
        qa = _quantidade(a["quantidade_medida"]) if a else None
        qb = _quantidade(b["quantidade_medida"]) if b else None
        va = a["valor_medido_centavos"] if a else None
        vb = b["valor_medido_centavos"] if b else None
        # sem codigo, o nº do item identifica a linha (a tela mostra "codigo · discriminacao")
        return {"codigo": base["codigo"] or base["item"], "discriminacao": base["descricao"], "unidade": base["unidade"],
                "situacao": situacao, "quantidade_de": _texto_qtd(qa), "quantidade_para": _texto_qtd(qb),
                "valor_de_centavos": va, "valor_para_centavos": vb, "diferenca_centavos": (vb or 0) - (va or 0)}

    for chave, a in zip(_chaves(itens_de, por_numero), itens_de):
        b = lado_para.get(chave)
        if b is None:
            saida.append(linha(a, "retirado", a, None))
            continue
        usados.add(chave)
        if (a["valor_medido_centavos"] != b["valor_medido_centavos"]
                or _quantidade(a["quantidade_medida"]) != _quantidade(b["quantidade_medida"])):
            saida.append(linha(a, "alterado", a, b))
    for chave, b in lado_para.items():
        if chave not in usados:
            saida.append(linha(b, "incluido", None, b))
    # o total de cada versao e' a soma dos seus itens e o item igual difere 0: a soma das diferencas e' a dos totais
    return {"total_de": de["total_centavos"], "total_para": para["total_centavos"],
            "diferenca_centavos": sum(i["diferenca_centavos"] for i in saida), "itens": saida}


def _bytes_da_versao(arquivo: str | None) -> bytes:
    """O xlsx guardado da versao; `PlanilhaRecusada` para o que nao se le (sem planilha, PDF, acima do teto do
    leitor). Arquivo gravado que sumiu da pasta e' LookupError (404, como no download do anexo)."""
    if not arquivo or not arquivo.lower().endswith(".xlsx"):
        raise leitura.PlanilhaRecusada(NAO_XLSX)
    try:
        caminho = arquivos.caminho_seguro(arquivo)
    except ValueError:
        raise LookupError("Arquivo não encontrado") from None
    if not caminho.is_file():
        raise LookupError("Arquivo não encontrado")
    if caminho.stat().st_size > leitura.MAX_BYTES_ARQUIVO:
        raise leitura.PlanilhaRecusada(leitura.GRANDE_DEMAIS)       # nem se le para a memoria
    return caminho.read_bytes()


def _ler_versao(arquivo: str | None) -> dict:
    """A leitura item a item (modelo da SINFRA) do xlsx da versao."""
    return leitura.ler(_bytes_da_versao(arquivo))


FALHOU_LEITOR = "a planilha não pôde ser lida"


def _nao_lido(motivo: str) -> dict:
    return {"valor_centavos": None, "motivo": motivo}


def totais(dados: bytes | None, recusa: str | None, numero: int) -> tuple[dict, dict, tuple | None]:
    """(medicao, reajuste, tamanho das abas) de uma versao. Cada total e' {"valor_centavos", "motivo"}, lido pelo
    leitor da abertura; o tamanho e' a tupla (nome, ultima linha, ultima coluna) das abas visiveis, ou None quando o
    arquivo nao abre."""
    if dados is None:
        return _nao_lido(recusa or NAO_XLSX), _nao_lido(recusa or NAO_XLSX), None
    try:
        pasta = leitor_planilha.abrir(dados)
    except leitura.PlanilhaRecusada as e:
        return _nao_lido(str(e)), _nao_lido(str(e)), None
    except Exception:       # o leitor nunca derruba a comparacao (o item a item do modelo SINFRA continua)
        log.exception("leitor dos totais da comparacao")
        return _nao_lido(FALHOU_LEITOR), _nao_lido(FALHOU_LEITOR), None
    tamanho = tuple((a.nome, max((r for r, _ in a.cel), default=0), max((c for _, c in a.cel), default=0))
                    for a in pasta.abas if a.visivel)
    try:
        med, rj = leitor_planilha.ler_conjunto([pasta], numero)
    except leitura.PlanilhaRecusada as e:
        return _nao_lido(str(e)), _nao_lido(str(e)), tamanho
    except Exception:
        log.exception("leitor dos totais da comparacao")
        return _nao_lido(FALHOU_LEITOR), _nao_lido(FALHOU_LEITOR), tamanho
    return ({"valor_centavos": med.valor, "motivo": med.motivo or None},
            {"valor_centavos": rj.valor, "motivo": rj.motivo or None}, tamanho)


def _escolher(versoes: list, de: int | None, para: int | None):
    """(versao de, versao para) pedidas; sem parametros, a penultima e a ultima. ValueError (422) ou LookupError
    (404: a versao nao e' desta medicao)."""
    if not versoes:
        raise ValueError(SEM_VERSAO)
    if len(versoes) == 1:
        raise ValueError(UMA_VERSAO)
    por_numero = {v["versao"]: v for v in versoes}
    if para is None:
        v_para = versoes[-1]
    elif para in por_numero:
        v_para = por_numero[para]
    else:
        raise LookupError(NAO_ENCONTRADA)
    if de is None:
        anteriores = [v for v in versoes if v["versao"] < v_para["versao"]]
        if not anteriores:
            raise ValueError(SEM_ANTERIOR)
        v_de = anteriores[-1]
    elif de in por_numero:
        v_de = por_numero[de]
    else:
        raise LookupError(NAO_ENCONTRADA)
    if v_de["versao"] == v_para["versao"]:
        raise ValueError(MESMA_VERSAO)
    return v_de, v_para


def _lado(v, numero: int) -> tuple[dict, bytes | None, tuple | None]:
    """O lado de uma versao na resposta, com os totais do leitor; devolve tambem os bytes (para o item a item) e o
    tamanho das abas."""
    dados, recusa = None, None
    try:
        dados = _bytes_da_versao(v["arquivo_planilha"])
    except leitura.PlanilhaRecusada as e:
        recusa = str(e)
    med, rj, tamanho = totais(dados, recusa, numero)
    return {"versao": v["versao"], "planilha_id": v["id"], "medicao": med, "reajuste": rj}, dados, tamanho


def comparar(conn, medicao_id: int, de: int | None = None, para: int | None = None) -> dict:
    """A resposta da rota (contrato com a tela das issues #611 e #954). So' le: nada se grava. `comparavel` diz se
    houve o item a item; os totais (`de.medicao`, `de.reajuste`...) vem sempre."""
    numero = conn.execute("SELECT numero FROM medicoes WHERE id=?", (medicao_id,)).fetchone()["numero"]
    versoes = conn.execute("SELECT id, versao, arquivo_planilha FROM medicao_planilhas WHERE medicao_id=? "
                           "ORDER BY versao", (medicao_id,)).fetchall()
    v_de, v_para = _escolher(versoes, de, para)
    lado_de, dados_de, tam_de = _lado(v_de, numero)
    lado_para, dados_para, tam_para = _lado(v_para, numero)
    try:
        if dados_de is None or dados_para is None:
            raise leitura.PlanilhaRecusada(NAO_XLSX)
        r = comparar_leituras(leitura.ler(dados_de), leitura.ler(dados_para))
    except leitura.PlanilhaRecusada:
        mudou = tam_de is not None and tam_para is not None and tam_de != tam_para
        return {"comparavel": False, "estrutura_mudou": mudou, "mensagem": ESTRUTURA_MUDOU if mudou else MENSAGEM,
                "de": lado_de, "para": lado_para}
    return {"comparavel": True, "estrutura_mudou": False, "de": {**lado_de, "total_centavos": r["total_de"]},
            "para": {**lado_para, "total_centavos": r["total_para"]},
            "diferenca_centavos": r["diferenca_centavos"], "itens": r["itens"]}

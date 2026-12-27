"""As duas exportacoes da pagina Financeiro (04/12/2026): o CSV do Em aberto (uma linha por nota, com o recorte da tela)
e o do Fechamento (uma linha por medicao do ano). Os numeros sao os da tela, lidos de `a_receber.a_receber` e de
`fechamento.fechamento`, com a mesma trava (`diretoria._liberado`): aqui so' se arruma em linhas.

O Em aberto leva tambem o que fica a' parte, cada linha marcada como fora do total (a nota sem medicao, a competencia
anterior a 2025 e o que o RM deixou de informar), para a planilha fechar com a tela: a soma das linhas "no total" e' o
numero do alto. Texto que vem do cadastro (obra, contratante, numero de nota ou de processo) passa por
`api_paineis._texto_seguro` em quem escreve o arquivo."""
import datetime

from app import fechamento, fila_medicoes

NO_TOTAL = "no total"
A_PARTE = {"nota_sem_medicao": "fora do total: nota sem medição vinculada",
           "anterior": "fora do total: competência anterior a 2025",
           "sem_atualizacao": "fora do total: sem atualização do RM desde {}"}

CABECALHO_EM_ABERTO = ["Contratante", "Obra", "Medição", "Competência", "Nota", "Protocolo", "Processo",
                       "Dias úteis sem movimentação", "Em aberto (R$)", "Situação", "Conta"]
# protocolado - recebido = em aberto + sem atualizacao do RM, linha a linha (docs/adr/0023)
CABECALHO_FECHAMENTO = ["Competência", "Contratante", "Obra", "Medição", "Notas", "Situação", "Medido (R$)",
                        "Aprovado (R$)", "Protocolado (R$)", "Recebido (R$)", "Em aberto (R$)",
                        "Sem atualização do RM (R$)"]

SITUACAO_DA_LINHA = {"nota": "Nota em aberto", "repasse": "Aguardando repasse", "sem_nota": "Sem nota vinculada"}
SITUACAO_DA_MEDICAO = {"aprovada_sem_protocolo": "Aprovada, sem protocolo", "em_analise": "Em análise no órgão",
                       "no_passo": "No passo {}",
                       "sem_nota": "Sem nota vinculada", "aguarda_repasse": "Aguardando repasse",
                       "paga_em_parte": "Paga em parte", "em_aberto": "Em aberto", "recebida": "Recebida",
                       "sem_valor": "Encerrada sem valor", "sem_atualizacao": "Sem atualização do RM desde {}"}


def _situacao_da_medicao(x: dict) -> str:
    """O texto da situacao da medicao; a sem atualizacao do RM diz desde quando (a nota aberta mais antiga nessa)."""
    s = x["situacao"]
    if not s:
        return ""
    texto = SITUACAO_DA_MEDICAO.get(s, "")
    if s == "sem_atualizacao":
        desde = min((n["sem_atualizacao_desde"] for n in x["notas"] if n.get("sem_atualizacao_desde")), default=None)
        return texto.format(_data(desde)) if desde else "Sem atualização do RM"
    if s == "no_passo":
        return texto.format(x["passo"])
    return texto


def _data(iso: str | None) -> str:
    return datetime.date.fromisoformat(iso[:10]).strftime("%d/%m/%Y") if iso else ""


def _competencia(comp: str | None) -> str:
    return f"{comp[5:7]}/{comp[:4]}" if comp else ""


def nome_da_medicao(numero, tipo: str | None) -> str:
    return fila_medicoes._nome_na_lista([{"numero": numero, "tipo": tipo or "execucao"}])


def _processo(p: dict | None) -> str:
    if not p:
        return ""
    return ("Ofício " if p["tipo"] == "oficio" else "Proc. ") + p["numero"]


def chave_da_resposta(r: dict, chave: str | None) -> str | None:
    """A chave de `?contratante=` como a resposta a escreve ("SINFRA" e' a "sinfra"): sem diferenciar maiusculas, como
    `contratante.py`. A que nao e' de grupo nenhum fica como veio (e nao recorta nada)."""
    if chave is None:
        return None
    alvo = chave.lower()
    return next((g["chave"] for g in r["contratantes"] if g["chave"] is not None and g["chave"].lower() == alvo), chave)


def nome_em_aberto(r: dict, chave: str | None, hoje: datetime.date) -> str:
    """O nome do arquivo do Em aberto: com o recorte da tela (o contratante pela chave, ou a obra), e o dia."""
    recorte = f"obra-{r['obra']['contrato_id']}-" if r.get("obra") else f"{chave}-" if chave else ""
    return f"em-aberto-{recorte}{hoje.isoformat()}.csv"


def linhas_em_aberto(r: dict, chave: str | None) -> list[list]:
    """As linhas do CSV do Em aberto a partir da resposta de `a_receber.a_receber` (liberada), recortada pela chave do
    contratante (`chave`, a de `?contratante=`; nula = todos). Os valores vao em centavos inteiros; quem escreve formata.
    Cada linha: os campos de `CABECALHO_EM_ABERTO` e, no fim, o valor em centavos para a formatacao."""
    out = []
    chave = chave_da_resposta(r, chave)
    for g in r["contratantes"]:
        if chave is not None and g["chave"] != chave:
            continue
        for e in g["linhas"]:
            parada = e.get("parada") or {}
            dias = "" if parada.get("dias_uteis") is None else str(parada["dias_uteis"])
            out.append([g["contratante"], e["obra"], nome_da_medicao(e["medicao_numero"], e["tipo"]),
                        _competencia(e["competencia"]), e["numero"] or "", _data(e["protocolo_em"] or e["emitida_em"]),
                        _processo(e.get("processo")), dias, e["valor_centavos"], SITUACAO_DA_LINHA[e["tipo_aberto"]],
                        NO_TOTAL])
        ap = g["a_parte"]
        for n in ap["notas_sem_medicao"]:
            out.append([g["contratante"], n["obra"], "", "", n["numero"] or "", "", "", "", n["valor_centavos"],
                        "Vinculada a medição não enviada" if n.get("ligada_a_medicao_nao_enviada") else "Sem medição vinculada",
                        A_PARTE["nota_sem_medicao"]])
        for e in ap["anteriores"]:
            out.append([g["contratante"], e["obra"], nome_da_medicao(e["medicao_numero"], e["tipo"]),
                        _competencia(e["competencia"]), e["numero"] or "", _data(e["protocolo_em"] or e["emitida_em"]),
                        _processo(e.get("processo")), "", e["valor_centavos"], SITUACAO_DA_LINHA[e["tipo_aberto"]],
                        A_PARTE["anterior"]])
        for e in (ap["sem_atualizacao"] or {}).get("linhas", []):
            medicao = nome_da_medicao(e["medicao_numero"], e["tipo"]) if e.get("medicao_id") else ""
            out.append([g["contratante"], e["obra"], medicao, _competencia(e.get("competencia")), e["numero"] or "",
                        _data(e.get("protocolo_em") or e.get("emitida_em")), "", "", e["valor_centavos"],
                        SITUACAO_DA_LINHA.get(e.get("tipo_aberto"), "Sem medição vinculada"),
                        A_PARTE["sem_atualizacao"].format(_data(e["sem_atualizacao_desde"]))])
    return out


def linhas_fechamento(f: dict, ano: str, contratantes: dict[int, str]) -> list[list]:
    """As linhas do CSV do Fechamento de `ano`, uma por medicao, da resposta de `fechamento.fechamento` (com a trava ja'
    aplicada: sem o total liberado, recebido e em aberto vem nulos e saem vazios). Valores em centavos ou None.
    `contratantes`: o de `contratantes_das_obras`."""
    out = []
    for m in f["meses"]:
        if m["competencia"][:4] != ano:
            continue
        for o in m["obras"]:
            for x in o["medicoes"]:
                notas = ", ".join(n["numero"] for n in x["notas"] if n["numero"])
                out.append([_competencia(m["competencia"]), contratantes.get(o["contrato_id"], ""), o["obra"],
                            nome_da_medicao(x["numero"], x["tipo"]), notas,
                            _situacao_da_medicao(x),
                            x["medido_centavos"], x["aprovado_centavos"], x["protocolado_centavos"],
                            x["recebido_centavos"], x["em_aberto_centavos"], x[fechamento.SEM_ATUALIZACAO]])
    return out


def contratantes_das_obras(conn) -> dict[int, str]:
    return {cid: nome for cid, (nome, _) in fechamento._contratantes(conn).items()}

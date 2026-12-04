"""O Em aberto do Financeiro (a aba Em aberto da pagina Financeiro; issue #816, refeita no kit em 04/12/2026; o
endereco `/api/a-receber` ficou do tempo em que a pagina se chamava "A receber"): o em aberto nota a nota, agrupado por
contratante e, dentro dele, pela data do protocolo, a mais antiga primeiro. So' leitura.

Pergunta da tela: "o que foi cobrado e ainda nao entrou, e ha' quanto tempo esta' parado". A conta NAO e' desta pagina:
e' a de `fechamento.em_aberto` (docs/adr/0023, "Em aberto numa conta so'"), a mesma do Fechamento ao centavo. Daqui sai
so' o arranjo da tela, pronto:

- o total (`em_aberto_centavos`, `por_ano`, `quantidade`) e, por contratante (`contratantes`), o subtotal, o de cada ano,
  as linhas e o que fica a' parte (`a_parte`). O contratante e' o par (nome, chave) de `fechamento._contratantes` (a
  chave e' a da pagina dele em Obras e o valor de `?contratante=`). Entram os contratantes com alguma linha (no total
  ou a' parte) e os de contrato ativo ou suspenso sem nada em aberto, com zero, para a opcao continuar na fileira do
  filtro. A ordem: o grupo com chave antes do sem chave (o contrato sem orgao no cadastro vai no fim da lista); dentro
  de cada um, o maior em aberto primeiro, empate pelo nome e depois pela chave.
- por linha: o numero do processo (`processo`), o tempo parado (`parada`) desde o PRIMEIRO protocolo (sem protocolo, na
  obra sem o passo "Envio da nota", desde a emissao da nota), pela regra do passo Pagamento da fila de Medicoes
  (`fila_medicoes._parada`: nunca critico, a espera e' do orgao; decisao do dono de 03/12/2026, sem atraso nem prazo do
  orgao em tela nenhuma), com a revisao da medicao reapresentada (`medicoes.revisoes_do_protocolo`). No repasse sem
  baixa o orgao ja' pagou: a linha leva a data do recebimento (`orgao_pagou_em`) e nao tem tempo parado.
- a' parte, fora do total (docs/adr/0006 e 0023): as notas de cobranca sem medicao ligada, uma a uma (a ligada a medicao
  ainda nao enviada leva `ligada_a_medicao_nao_enviada`); as linhas de competencia anterior a 2025, uma a uma; e o que o
  RM deixou de informar, somado, com o dia mais antigo e as linhas (`sem_atualizacao`, para o CSV). E o PAR SUGERIDO (`pares`): na obra com
  exatamente uma nota sem medicao (que nao esteja ligada a medicao nao enviada) e exatamente uma medicao protocolada sem
  nota, a sugestao de que as duas sao a mesma cobranca. E' so' sugestao: nada se liga sozinho (docs/adr/0005); quem
  confere anexa o PDF da nota na medicao.
- `obra`: com `contrato_id`, tudo recortado para uma obra (o filtro por obra da tela); o contratante continua o dela.
- `baixas_rm`: quando a sincronizacao do RM terminou bem pela ultima vez (`lidas_em`, hora local) e se isso passou do
  limite do sino (`sino.RM_ATRASO`): com as baixas atrasadas, o Em aberto pode incluir nota ja' paga.

Com o total a receber ainda nao liberado no cadastro (`diretoria._liberado`, a trava do Fechamento, do Inicio e da
lista de Obras), nada do em aberto sai do servidor: nem valor, nem linha, nem contagem (a contagem de notas em aberto
deixaria deduzir quais foram pagas). Quem ve o Fechamento ve esta pagina (`ver_paineis`).
"""
import datetime

from app import db, diretoria, fechamento, fila_medicoes, medicoes, nome_obra, sino, tempo

# o contrato ainda em execucao: o contratante dele fica na fileira do filtro mesmo sem nada em aberto
ESTADOS_NA_FILEIRA = ("ativo", "suspenso")
# a medicao que ainda nao foi ao orgao: nao mede (`medicoes.ESTADOS_NO_MEDIDO`), nao foi cancelada nem desistida
ESTADOS_NAO_ENVIADA = ("prevista", "planilha_gerada")


class ObraDesconhecida(LookupError):
    pass


def a_receber(conn, hoje: datetime.date | None = None, contrato_id: int | None = None,
              agora: datetime.datetime | None = None) -> dict:
    with db.leitura(conn):
        return _a_receber(conn, hoje or tempo.hoje_local(), contrato_id, agora or tempo.agora_utc())


def _dia(iso: str | None) -> datetime.date | None:
    return datetime.date.fromisoformat(iso[:10]) if iso else None


def baixas_do_rm(conn, agora: datetime.datetime) -> dict:
    """Quando as baixas do RM foram lidas pela ultima vez (a ultima sincronizacao bem-sucedida, em hora local, ISO) e se
    passou do limite do sino (`sino.RM_ATRASO`). Sem sincronizacao boa nenhuma: `lidas_em` nulo e nao atrasadas (o
    servidor sem RM nao tem baixa nenhuma para estar atrasada)."""
    boa = sino._instante(conn.execute("SELECT MAX(terminado_em) FROM rm_sincronizacoes WHERE estado='success'").fetchone()[0])
    if boa is None:
        return {"lidas_em": None, "atrasadas": False}
    agora = agora if agora.tzinfo else agora.replace(tzinfo=datetime.timezone.utc)
    return {"lidas_em": tempo.para_local(boa).replace(tzinfo=None).isoformat(timespec="minutes"),
            "atrasadas": agora - boa > sino.RM_ATRASO}


def processos(conn) -> dict[int, dict]:
    """Medicao -> o numero que identifica a cobranca no orgao, para a linha do Em aberto: o processo do protocolo da nota
    (o mais novo que tem numero), senao o processo da planilha/carta, senao o do SIGA ligado a' medicao, senao o oficio
    do protocolo da nota. `tipo` e' "processo" ou "oficio". O protocolo desfeito (docs/adr/0006) nao conta."""
    out: dict[int, dict] = {}

    def por(sql: str, tipo: str) -> None:
        for r in conn.execute(sql):
            if r[0] not in out and (r[1] or "").strip():
                out[r[0]] = {"tipo": tipo, "numero": r[1].strip()}

    por("SELECT medicao_id, numero_processo FROM medicao_protocolos WHERE etapa='nota' AND desfeita_em IS NULL "
        "ORDER BY data DESC, id DESC", "processo")
    por("SELECT medicao_id, numero_processo FROM medicao_protocolos WHERE etapa='planilha' ORDER BY id DESC", "processo")
    por("SELECT medicao_id, numero FROM siga_processos WHERE medicao_id IS NOT NULL ORDER BY id DESC", "processo")
    por("SELECT medicao_id, numero_oficio FROM medicao_protocolos WHERE etapa='nota' AND desfeita_em IS NULL "
        "ORDER BY data DESC, id DESC", "oficio")
    return out


def _a_parte_vazia() -> dict:
    return {"notas_sem_medicao": [], "notas_sem_medicao_centavos": 0, "anteriores": [], "anteriores_centavos": 0,
            "sem_atualizacao": None, "pares": []}


def _grupo(nome: str, chave: str | None, anos: list[str]) -> dict:
    return {"contratante": nome, "chave": chave, "quantidade": 0, "em_aberto_centavos": 0,
            "por_ano": dict.fromkeys(anos, 0), "linhas": [], "a_parte": _a_parte_vazia()}


def _somar_sem_atualizacao(a_parte: dict, e: dict) -> None:
    s = a_parte["sem_atualizacao"] or {"desde": e["sem_atualizacao_desde"], "valor_centavos": 0, "quantidade": 0,
                                       "linhas": []}
    s["desde"] = min(s["desde"], e["sem_atualizacao_desde"])
    s["valor_centavos"] += e["valor_centavos"]
    s["quantidade"] += 1
    s["linhas"].append(e)
    a_parte["sem_atualizacao"] = s


def _linha(e: dict, m: dict, hoje: datetime.date, revisoes: dict[int, dict], procs: dict[int, dict]) -> dict:
    """Uma linha do em aberto (`fechamento.em_aberto`) com o processo e o tempo parado dela; `m` e' a medicao em
    `diretoria._medicoes` (o recebimento)."""
    base = {**e, "processo": procs.get(e["medicao_id"])}
    if e["tipo_aberto"] == "repasse":
        return {**base, "parada": None, "orgao_pagou_em": (m["recebida_em"] or "")[:10] or None}
    parada = fila_medicoes._parada(_dia(e["protocolo_em"] or e["emitida_em"]), hoje, fila_medicoes.PASSO_PAGAMENTO,
                                   revisoes.get(e["medicao_id"]))
    return {**base, "parada": parada, "orgao_pagou_em": None}


def _ligadas_a_medicao_nao_enviada(conn, nota_ids: list[int]) -> set[int]:
    """Das notas sem medicao ligada (`fechamento._notas_sem_medicao`: nenhum vinculo ativo com medicao que mede), as
    que tem vinculo ativo com medicao ainda nao enviada ao orgao (`ESTADOS_NAO_ENVIADA`)."""
    if not nota_ids:
        return set()
    marcas = ",".join("?" * len(nota_ids))
    estados = ",".join("?" * len(ESTADOS_NAO_ENVIADA))
    return {r[0] for r in conn.execute(
        f"SELECT DISTINCT a.nota_id FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id WHERE a.desfeita_em IS NULL "
        f"AND a.nota_id IN ({marcas}) AND m.estado IN ({estados})", (*nota_ids, *ESTADOS_NAO_ENVIADA))}


def pares_sugeridos(linhas: list[dict], soltas: list[dict]) -> list[dict]:
    """O par nota sem medicao x medicao sem nota (so' sugestao, docs/adr/0005): na obra com exatamente uma nota sem
    medicao que nao esteja ligada a medicao nao enviada (`soltas`) e exatamente uma linha de medicao protocolada sem
    nota (`linhas`, as do total), as duas. Em qualquer outro caso nao ha' o que sugerir sem adivinhar."""
    notas: dict[int, list[dict]] = {}
    for n in soltas:
        if not n.get("ligada_a_medicao_nao_enviada"):
            notas.setdefault(n["contrato_id"], []).append(n)
    sem_nota: dict[int, list[dict]] = {}
    for e in linhas:
        if e["tipo_aberto"] == "sem_nota":
            sem_nota.setdefault(e["contrato_id"], []).append(e)
    out = []
    for cid, ns in notas.items():
        es = sem_nota.get(cid, [])
        if len(ns) == 1 and len(es) == 1:
            n, e = ns[0], es[0]
            out.append({"nota_id": n["nota_id"], "nota_numero": n["numero"], "contrato_id": cid, **nome_obra.repassar(e),
                        "medicao_id": e["medicao_id"], "medicao_numero": e["medicao_numero"], "tipo": e["tipo"],
                        "competencia": e["competencia"]})
    return sorted(out, key=lambda p: (p["obra"], p["nota_numero"]))


def _obra(conn, contrato_id: int) -> dict:
    r = conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c WHERE c.id=?", (contrato_id,)).fetchone()
    if r is None:
        raise ObraDesconhecida(contrato_id)
    return {"contrato_id": r["id"], **nome_obra.campos(r)}


def _a_receber(conn, hoje: datetime.date, contrato_id: int | None, agora: datetime.datetime) -> dict:
    obra = _obra(conn, contrato_id) if contrato_id is not None else None
    cabeca = {"hoje": hoje.isoformat(), "baixas_rm": baixas_do_rm(conn, agora), "obra": obra}
    if not diretoria._liberado(conn):
        return {**cabeca, "anos": list(fechamento.anos(hoje)), "total_a_receber_liberado": False}
    contratante_de = fechamento._contratantes(conn)
    de = {m["id"]: m for m in diretoria._medicoes(conn)}
    revisoes = medicoes.revisoes_do_protocolo(conn)
    procs = processos(conn)
    partes = fechamento.em_aberto(conn, contrato_id)
    # os anos vao de 2025 ao corrente (relogio do servidor) ou ao da competencia mais nova: nenhuma cobranca some
    anos = list(fechamento.anos(hoje, [e["competencia"] for e in partes["total"]]))
    cabeca["anos"] = anos
    # issue #864: o grupo e' o par (nome, chave), a linha do contratante na aba "Por contratante" do Fechamento
    grupos: dict[tuple[str, str | None], dict] = {}

    def grupo_de(cid: int) -> dict:
        nome, chave = contratante_de[cid]
        return grupos.setdefault((nome, chave), _grupo(nome, chave, anos))

    for e in partes["total"]:
        g = grupo_de(e["contrato_id"])
        g["linhas"].append(_linha(e, de[e["medicao_id"]], hoje, revisoes, procs))
        g["quantidade"] += 1
        g["em_aberto_centavos"] += e["valor_centavos"]
        g["por_ano"][e["competencia"][:4]] += e["valor_centavos"]
    for e in partes["anteriores"]:
        ap = grupo_de(e["contrato_id"])["a_parte"]
        ap["anteriores"].append({**e, "processo": procs.get(e["medicao_id"])})
        ap["anteriores_centavos"] += e["valor_centavos"]
    for e in partes["sem_atualizacao"]:
        _somar_sem_atualizacao(grupo_de(e["contrato_id"])["a_parte"], e)
    previstas = _ligadas_a_medicao_nao_enviada(conn, [n["nota_id"] for n in partes["notas_sem_medicao"]])
    soltas = [{**n, "ligada_a_medicao_nao_enviada": n["nota_id"] in previstas} for n in partes["notas_sem_medicao"]]
    for n in soltas:
        ap = grupo_de(n["contrato_id"])["a_parte"]
        ap["notas_sem_medicao"].append(n)
        ap["notas_sem_medicao_centavos"] += n["valor_centavos"]
    pares = pares_sugeridos(partes["total"], soltas)
    for p in pares:
        grupo_de(p["contrato_id"])["a_parte"]["pares"].append(p)
    if contrato_id is None:
        for cid, o in medicoes._obras_com_contratante(conn).items():
            if o["estado"] in ESTADOS_NA_FILEIRA:
                grupo_de(cid)
    elif contrato_id in contratante_de:
        grupo_de(contrato_id)
    lista = sorted(grupos.values(), key=lambda g: (g["chave"] is None, -g["em_aberto_centavos"],
                                                   *diretoria.ordem_do_contratante((g["contratante"], g["chave"]))))
    a_parte = _a_parte_vazia()
    for g in lista:
        ap = g["a_parte"]
        for k in ("notas_sem_medicao", "anteriores", "pares"):
            a_parte[k].extend(ap[k])
        a_parte["notas_sem_medicao_centavos"] += ap["notas_sem_medicao_centavos"]
        a_parte["anteriores_centavos"] += ap["anteriores_centavos"]
        for e in (ap["sem_atualizacao"] or {}).get("linhas", []):
            _somar_sem_atualizacao(a_parte, e)
    a_parte["notas_sem_medicao"].sort(key=lambda e: (e["emissao"] or "9999", e["obra"], e["numero"]))
    a_parte["anteriores"].sort(key=fechamento.ordem_do_em_aberto)
    a_parte["pares"].sort(key=lambda p: (p["obra"], p["nota_numero"]))
    return {**cabeca, "total_a_receber_liberado": True,
            "em_aberto_centavos": sum(g["em_aberto_centavos"] for g in lista),
            "por_ano": {a: sum(g["por_ano"][a] for g in lista) for a in anos},
            "quantidade": sum(g["quantidade"] for g in lista),
            "a_parte": a_parte, "contratantes": lista}

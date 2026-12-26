import datetime
import json
import sqlite3
from decimal import Decimal, ROUND_HALF_UP

from app import nome_obra
from app import auditoria, correcao_aditivo, db, entidades, tempo

CAMPOS = ["obra_id", "entidade_id", "orgao", "numero_instrumento", "objeto",
          "valor_original_centavos", "data_base", "indice_reajuste", "vigencia_inicio",
          "vigencia_fim", "execucao_inicio", "execucao_fim", "numero_processo",
          "pasta_sharepoint", "percentual_direito_bp", "centro_custo_rm"]

# Entidade do grupo que assina o contrato. 1 = Lotufo (semeada na migracao 006): e' o
# caso da esmagadora maioria dos contratos, e obrigar o cadastro a escolher a entidade
# em toda obra propria so' criaria campo para errar. Obra de consorcio aponta para a
# entidade do consorcio -- e' o que faz o checklist de protocolo cobrar as certidoes do
# CNPJ certo.
ENTIDADE_PADRAO = 1

TRANSICOES = {"ativo": {"suspenso", "encerrado", "rescindido"},
              "suspenso": {"ativo"}, "encerrado": set(), "rescindido": set()}
EVENTO_POR_ESTADO = {"suspenso": "suspensao", "ativo": "retomada",
                     "encerrado": "encerramento", "rescindido": "rescisao"}


def criar(conn: sqlite3.Connection, usuario_id: int, dados: dict) -> int:
    # O default vive AQUI, e nao no schema: o SQLite recusa `ADD COLUMN ... REFERENCES
    # ... DEFAULT <valor>` (ver a migracao 009), entao a coluna e' nullable e quem
    # garante que todo contrato NOVO nasce com entidade e' esta linha.
    dados = {"entidade_id": ENTIDADE_PADRAO, **dados}
    presentes = [c for c in CAMPOS if c in dados]
    with db.mutacao(conn):
        cur = conn.execute(
            f"INSERT INTO contratos ({','.join(presentes)}) VALUES ({','.join('?' * len(presentes))})",
            [dados[c] for c in presentes])
        auditoria.registrar(conn, usuario_id, "contrato.criar", "contrato", str(cur.lastrowid),
                            depois={c: dados.get(c) for c in presentes})
    return cur.lastrowid


def atualizar(conn: sqlite3.Connection, usuario_id: int, contrato_id: int, dados: dict) -> None:
    presentes = [c for c in CAMPOS if c in dados]
    if not presentes:
        return
    with db.mutacao(conn):
        # a leitura do "antes" vem DEPOIS do BEGIN IMMEDIATE: e' o mesmo instante
        # em que o UPDATE acontece, entao a auditoria descreve a versao real trocada.
        antes = dict(conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone())
        # Valor original congela no primeiro protocolo: depois disso saldo e curva so
        # mudam por aditivo (vigente = original + deltas), nunca por reescrita.
        if ("valor_original_centavos" in presentes
                and dados["valor_original_centavos"] != antes["valor_original_centavos"]
                and conn.execute("SELECT 1 FROM medicoes WHERE contrato_id=? AND congelada=1 LIMIT 1",
                                 (contrato_id,)).fetchone()):
            raise ValueError("Valor original congelado: o contrato já tem medição protocolada; "
                             "altere o valor por aditivo")
        conn.execute(f"UPDATE contratos SET {','.join(f'{c}=?' for c in presentes)} WHERE id=?",
                     [dados[c] for c in presentes] + [contrato_id])
        auditoria.registrar(conn, usuario_id, "contrato.atualizar", "contrato", str(contrato_id),
                            antes={c: antes[c] for c in presentes},
                            depois={c: dados[c] for c in presentes})


def mudar_estado(conn, usuario_id: int, contrato_id: int, novo: str, data: str, observacao) -> None:
    with db.mutacao(conn):
        r = conn.execute("SELECT estado, entidade_id FROM contratos WHERE id=?",
                         (contrato_id,)).fetchone()
        atual = r["estado"]
        if novo not in TRANSICOES.get(atual, set()):
            raise ValueError(f"Transição inválida: {atual} → {novo}")
        # A OUTRA porta da mesma regra de `entidades.desativar` (que recusa desativar
        # entidade com contrato ativo): sem esta, bastava suspender o contrato,
        # desativar a entidade e retomar o contrato para chegar ao mesmo estado
        # proibido -- contrato em execucao pendurado num CNPJ que sumiu dos paineis e
        # do checklist de protocolo, com a pendencia aparecendo so' na sessao do orgao.
        if novo == "ativo":
            e = entidades.detalhe(conn, entidade_de(r))
            if e is not None and not e["ativo"]:
                raise ValueError(f"Entidade {e['nome']} está desativada; reative-a "
                                 f"antes de reativar o contrato")
        cur = conn.execute("UPDATE contratos SET estado=? WHERE id=? AND estado=?", (novo, contrato_id, atual))
        db.exigir_uma_linha(cur, "Estado do contrato mudou concorrentemente; tente novamente")
        conn.execute("INSERT INTO contrato_eventos (contrato_id, tipo, data, observacao) VALUES (?,?,?,?)",
                     (contrato_id, EVENTO_POR_ESTADO[novo], data, observacao))
        auditoria.registrar(conn, usuario_id, "contrato.mudar_estado", "contrato", str(contrato_id),
                            antes={"estado": atual}, depois={"estado": novo, "data": data})


def aditivos_que_valem(conn: sqlite3.Connection, contrato_id: int, corretor: dict | None = None) -> list[dict]:
    """Os aditivos assinados do contrato, em ordem de assinatura, sem o que outro aditivo corrigiu (`corrige_chave`,
    migracao 059). Instrumento aplicado nao se altera: a correcao e' um instrumento novo, que substitui no corrigido so'
    o que ela traz -- o valor, o fim da execucao, o fim da vigencia. O de prazo que corrige um misto troca a data e o
    valor do misto fica. Numa cadeia (TA3 corrige TA2, que corrige TA1) vale o ultimo que diz cada coisa. A conta e' a de
    `correcao_aditivo.resolver`; a do valor de reajuste e' a mesma do motor (`reajuste.aditivo_de_reajuste`).

    A linha fica: `trazia` sao os campos que ela tinha e `corrigido` os que a correcao levou. `corretor`: o aditivo
    ainda nao gravado, para o retrato do valor anterior partir do contrato sem o que ele corrige."""
    linhas = [dict(r) for r in conn.execute(
        "SELECT * FROM aditivos WHERE contrato_id=? AND status='assinado' ORDER BY id", (contrato_id,))]
    saiu, _ = correcao_aditivo.resolver([*linhas, *([{"cancelado_em": None, **corretor}] if corretor else [])])
    for a, perdeu in zip(linhas, saiu):
        a["trazia"] = [k for k in correcao_aditivo.CAMPOS if correcao_aditivo.traz(a, k)]
        a["corrigido"] = [k for k in a["trazia"] if k in perdeu]
        for k in a["corrigido"]:
            a[k] = 0 if k == correcao_aditivo.VALOR else None
    return sorted(linhas, key=lambda a: (a["data_assinatura"] or "", a["id"]))


def termos_que_valem(conn: sqlite3.Connection, contrato_id: int) -> list[dict]:
    """Um item por termo assinado, para quem conta ou cita os termos (a carta de prazo, a curva, a contagem da obra). A
    correcao com o mesmo numero e' o mesmo termo lancado de novo: os dois viram um item so', com os dados da correcao e,
    do corrigido, os campos que ela nao trouxe. A correcao com numero proprio e' outro termo, e os dois ficam.

    `ids` e `chaves`: as linhas que formam o termo. `de_prazo`: trouxe alguma data, ainda que outro termo a tenha
    corrigido. `corrigido_por_outro`: ha' termo que corrige este, no todo ou em parte. `substituido`: outro termo levou
    tudo o que ele trazia. `anulado`: o valor foi anulado e nao sobrou data."""
    linhas = aditivos_que_valem(conn, contrato_id)
    por_chave = {a["chave_cadastro"]: a for a in linhas if a["chave_cadastro"]}
    grupo = {a["id"]: [a] for a in linhas}               # o termo de cada linha, do lancamento mais novo ao mais antigo
    for x in sorted(linhas, key=lambda a: a["id"]):
        alvo, vistos = por_chave.get(x["corrige_chave"]), {x["id"]}
        while alvo is not None and alvo["id"] not in vistos:
            vistos.add(alvo["id"])
            if grupo[alvo["id"]] is not grupo[x["id"]] and correcao_aditivo.mesmo_termo(x, alvo):
                junto = [*grupo[x["id"]], *grupo[alvo["id"]]]
                for a in junto:
                    grupo[a["id"]] = junto
            alvo = por_chave.get(alvo["corrige_chave"])
    termos = []
    for a in linhas:
        juntos = grupo[a["id"]]
        # quem so' anula o valor nao descreve o termo: a data e o numero citados sao os do lancamento anterior
        if a is not next((x for x in juntos if not correcao_aditivo.anula_valor(x)), juntos[0]):
            continue
        com_valor = next((x for x in juntos if x[correcao_aditivo.VALOR]), None)
        t = {**a, "ids": [x["id"] for x in juntos], "chaves": [x["chave_cadastro"] for x in juntos],
             "de_prazo": any({"nova_execucao_fim", "nova_vigencia_fim"} & set(x["trazia"]) for x in juntos),
             "ordinal": next((x["ordinal"] for x in juntos if x["ordinal"]), None)}
        for k in ("nova_execucao_fim", "nova_vigencia_fim"):
            t[k] = next((x[k] for x in juntos if x[k]), None)
        t[correcao_aditivo.VALOR] = sum(x[correcao_aditivo.VALOR] for x in juntos)
        if com_valor is not None:
            t["natureza"], t["tipo"] = com_valor["natureza"], com_valor["tipo"]
        elif t["natureza"] is None:
            t["natureza"] = next((x["natureza"] for x in juntos if x["natureza"]), None)
        t["corrigido_por_outro"] = any(x["corrige_chave"] and x["corrige_chave"] in t["chaves"] and x["id"] not in t["ids"]
                                       and not x["cancelado_em"] for x in linhas)
        sobrou = com_valor is not None or t["nova_execucao_fim"] or t["nova_vigencia_fim"]
        t["anulado"] = not sobrou and any(correcao_aditivo.anula_valor(x) and not x["corrigido"] for x in juntos)
        t["substituido"] = not sobrou and not t["anulado"] and any(x["trazia"] for x in juntos)
        termos.append(t)
    return termos


def vigente(conn: sqlite3.Connection, contrato_id: int, corretor: dict | None = None) -> dict:
    c = dict(conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone())
    valor = c["valor_original_centavos"]
    reajuste = 0      # #262: aditivo de valor de natureza reajuste (SES) -- no vigente, fora do saldo
    vig_fim, exe_fim = c["vigencia_fim"], c["execucao_fim"]
    for a in aditivos_que_valem(conn, contrato_id, corretor):
        valor += a["delta_valor_centavos"]
        if a["natureza"] == "reajuste":
            reajuste += a["delta_valor_centavos"]
        vig_fim = a["nova_vigencia_fim"] or vig_fim
        exe_fim = a["nova_execucao_fim"] or exe_fim
    return {**c, "entidade_id": entidade_de(c), "valor_vigente_centavos": valor,
            # a base do saldo: o vigente a precos iniciais (o medido de execucao e' a precos iniciais)
            "valor_vigente_execucao_centavos": valor - reajuste, "valor_reajuste_centavos": reajuste,
            "cota_vigente_centavos": cota(valor, c["percentual_direito_bp"]),
            "vigencia_fim_vigente": vig_fim, "execucao_fim_vigente": exe_fim}


# 100,00% em pontos-base. Contrato próprio tem este valor e a cota é o valor cheio.
DIREITO_INTEGRAL_BP = 10000


def cota(centavos: int | None, percentual_bp: int | None) -> int | None:
    """A parte da Lotufo num valor do contrato (spec §3 decisão 14).

    Arredondamento único, meio para cima, como todo dinheiro do projeto. Contrato
    próprio (100%) devolve o próprio valor, sem passar por divisão -- não existe
    centavo a perder onde não há rateio.
    """
    if centavos is None:
        return None
    bp = DIREITO_INTEGRAL_BP if percentual_bp is None else percentual_bp
    if bp == DIREITO_INTEGRAL_BP:
        return centavos
    return int((Decimal(centavos) * bp / DIREITO_INTEGRAL_BP).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def entidade_de(contrato) -> int:
    """A entidade do contrato, com NULL lido como Lotufo (COALESCE de leitura).

    A coluna e' nullable por imposicao do SQLite (migracao 009). Deixar o NULL vazar
    para quem le transformaria "contrato da Lotufo gravado antes da 009" em "contrato
    sem entidade" -- e o checklist de protocolo, que e' a razao da coluna existir,
    devolveria vazio justamente para os contratos mais antigos da carteira.
    """
    return contrato["entidade_id"] or ENTIDADE_PADRAO


def listar(conn: sqlite3.Connection) -> list[dict]:
    ids = [r["id"] for r in conn.execute("SELECT id FROM contratos ORDER BY numero_instrumento")]
    return [vigente(conn, i) for i in ids]


# --- bloco 6: cabecalho e cadastro da pagina da obra (spec §10.3) ------------------------------------

def _dias_ate(iso: str | None, hoje: datetime.date) -> int | None:
    try:
        return (datetime.date.fromisoformat(iso) - hoje).days if iso else None
    except ValueError:
        return None


def _status_desde(conn, contrato_id: int, status: str, v: dict, prazo: dict) -> str | None:
    """A data em que a obra entrou no status de hoje, quando o sistema a tem: a ordem de paralisacao sem reinicio
    (suspensa), o inicio do encerramento, ou o evento de encerramento/rescisao. A obra ativa nao tem; o evento
    gravado pela carga inicial leva a data da carga, nao a do fato, e fica de fora. Nada e' inferido."""
    if status == "em_encerramento":
        return v["encerramento_iniciado_em"][:10]
    if status == "suspenso":
        return prazo["paralisacao"]["desde"][:10] if prazo["paralisacao"] else None
    tipo = EVENTO_POR_ESTADO.get(status)
    if status == "ativo" or tipo is None:
        return None
    return data_do_evento_de_estado(conn, contrato_id, tipo)


def data_do_evento_de_estado(conn, contrato_id: int, tipo: str) -> str | None:
    """A data do evento de estado que vale para o contrato: o ultimo gravado daquele tipo. Evento nao se edita; a
    correcao da data e' um evento novo (o `cadastro aplicar` grava um quando `status_desde` muda), por isso vale a
    ordem de gravacao e nao a maior data. O evento da carga inicial leva a data da carga, nao a do fato: fica de fora."""
    r = conn.execute("SELECT data FROM contrato_eventos WHERE contrato_id=? AND tipo=? "
                     "AND COALESCE(observacao, '') NOT LIKE 'Carga inicial%' ORDER BY id DESC LIMIT 1",
                     (contrato_id, tipo)).fetchone()
    return r["data"][:10] if r and r["data"] else None


def cabecalho(conn: sqlite3.Connection, contrato_id: int, hoje: datetime.date | None = None) -> dict:
    """Orgao, instrumento, valor vigente e cota, prazos com os dias que faltam e o status da obra."""
    hoje = hoje or tempo.hoje_local()
    v = vigente(conn, contrato_id)
    o = conn.execute("SELECT nome FROM orgaos WHERE id=?", (v["orgao_id"],)).fetchone() if v.get("orgao_id") else None
    status = "em_encerramento" if v["estado"] == "ativo" and v.get("encerramento_iniciado_em") else v["estado"]
    from app import medicoes, prazos  # import tardio: importam este modulo ou sao importados por quem importa
    # #662: execucao registrada vencida e aditivo posterior so' de vigencia: a data fica, sem dias (nada de "vencido")
    prazo = prazos.situacao(conn, contrato_id, hoje)
    sem_prazo = prazo["execucao_sem_prazo"] is not None
    sem_fluxo = contrato_id in medicoes.sem_fluxo(conn)
    dias_execucao = None if sem_prazo else _dias_ate(v["execucao_fim_vigente"], hoje)
    dias_vigencia = _dias_ate(v["vigencia_fim_vigente"], hoje)
    return {"id": contrato_id, **nome_obra.campos(v),
            "orgao": o["nome"] if o else v["orgao"], "instrumento": v["numero_instrumento"],
            "valor_vigente_centavos": v["valor_vigente_centavos"], "cota_vigente_centavos": v["cota_vigente_centavos"],
            "percentual_lotufo_bp": v["percentual_direito_bp"] or DIREITO_INTEGRAL_BP,
            # os inicios (so' leitura) alimentam as linhas do tempo da pagina da obra; nulos quando o cadastro nao os tem
            "execucao_inicio": v.get("execucao_inicio"), "vigencia_inicio": v.get("vigencia_inicio"),
            "execucao_fim": v["execucao_fim_vigente"], "execucao_sem_prazo": sem_prazo,
            "dias_execucao": dias_execucao,
            "vigencia_fim": v["vigencia_fim_vigente"], "dias_vigencia": dias_vigencia,
            "status": status,
            # desde quando a obra esta' assim, para o painel "Prazo" dizer o estado no lugar de contar dias de um
            # prazo que nao corre mais: a ordem de paralisacao, o inicio do encerramento, o evento do encerramento
            "status_desde": _status_desde(conn, contrato_id, status, v, prazo),
            "paralisada_desde": prazo["paralisacao"]["desde"][:10] if prazo["paralisacao"] else None,
            # o nivel de cada prazo, decidido num lugar so' (`prazos.situacao`, a regra dos avisos e da aba Prazos): o
            # numero dos dias e o selo das linhas do tempo da pagina da obra mostram o mesmo
            "nivel_execucao": prazo["nivel_execucao"], "nivel_vigencia": prazo["nivel_vigencia"],
            # issue #660: os passos da medicao que a obra inicia (familia do orgao e `passos_medicao` do cadastro); a
            # lista vazia do cadastro e' a obra sem fluxo de medicao, que nao oferece "Iniciar"
            "sem_fluxo_medicao": sem_fluxo,
            "passos_medicao": [] if sem_fluxo else list(medicoes.passos_da_obra(conn, contrato_id))}


def cadastro_da_obra(conn: sqlite3.Connection, contrato_id: int) -> dict:
    """O que o cadastro versionado tem da obra, so' para leitura (abas Reajuste, Prazos e Contrato)."""
    def linhas(sql):
        return [dict(r) for r in conn.execute(sql, (contrato_id,))]
    instrumentos = linhas("SELECT id, chave, tipo, numero, data, dados, pdf FROM instrumentos "
                          "WHERE contrato_id=? ORDER BY data, id")
    for i in instrumentos:
        i["dados"] = json.loads(i["dados"] or "{}")
    return {"datas_base": linhas("SELECT mes, indice, aplica_a FROM contrato_datas_base WHERE contrato_id=? ORDER BY mes"),
            "fiscais": linhas("SELECT nome, email, desde, cargo, tratamento, portaria FROM contrato_fiscais "
                              "WHERE contrato_id=? ORDER BY desde, id"),
            "aditivos": linhas("SELECT id, chave_cadastro, forma, tipo, numero, data_assinatura, delta_valor_centavos, "
                               "nova_execucao_fim, nova_vigencia_fim, status FROM aditivos WHERE contrato_id=? "
                               "ORDER BY data_assinatura, id"),
            "instrumentos": instrumentos}


def custo_grupos(conn: sqlite3.Connection, contrato_id: int) -> list[dict]:
    """Issue #489: grupos de custo da obra (secao `custo:` do cadastro), na ordem do yaml. Sem cadastro, lista vazia."""
    return [{"ordem": r["ordem"], "nome": r["nome"], "tarefas": json.loads(r["tarefas"]),
             "itens_planilha": json.loads(r["itens_planilha"]), "titulos_planilha": json.loads(r["titulos_planilha"]),
             "item_chave": {"codigo": r["item_chave_codigo"], "unidade": r["item_chave_unidade"]}
             if r["item_chave_codigo"] else None}
            for r in conn.execute("SELECT ordem, nome, tarefas, itens_planilha, titulos_planilha, item_chave_codigo, "
                                  "item_chave_unidade FROM custo_grupos WHERE contrato_id=? ORDER BY ordem, id",
                                  (contrato_id,))]

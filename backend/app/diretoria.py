"""Numeros da diretoria (spec 2026-09-21 §10.5, bloco 8): o Resumo e o QDOP da lista de Obras (`painel`), o a
receber da lista e da pagina da obra e as contas que o Inicio e o Fechamento reaproveitam (prazo do orgao, notas do
RM, cobranca ao orgao). As telas Carteira e A receber sairam na issue #748. Tudo na COTA da Lotufo; vocabulario
fixo: medido, faturado (nota emitida), protocolado, recebido. O total a receber (valor do protocolado) so' aparece com o cadastro
liberando (`geral.yaml: diretoria.total_a_receber_liberado`), depois da conciliacao com a controladoria.

Corte de 2026-09-25 (decisao do dono): o faturado ate o QDOP de 22/09/2026 conta como pago, menos o que o RM
mostra em aberto. O "a receber" soma as medicoes que esperam o pagamento (`espera_pagamento`: as protocoladas e, na
obra sem o passo "Envio da nota", as de nota emitida, #743) e as cobrancas do RM ainda nao pagas que nenhuma
medicao em aberto representa (`_notas_em_aberto`), com a idade contada da emissao da nota. Na cota (Inicio e lista de
Obras, `a_receber_na_cota`), a medicao de consorcio com a nota da propria empresa ligada segue a conta do Fechamento
(#756, docs/adr/0006).

Valor de uma medicao: o atestado quando houver, senao o protocolado (a mesma regra do "medido" dos paineis),
convertido para a cota uma vez, com o arredondamento unico de `contratos.cota`.
"""
import contextlib
import datetime
import json
import math

from app import nome_obra
from app import (avisos as _av, cobranca_orgao, conciliacao, contratos, medicoes, paineis, qdop, reajuste,
                 sincronizacao_rm, tempo)

# Prazo do orgao (docs/adr/0007, issue #711): o terceiro quartil dos dias entre o protocolo e o recebimento, com no
# minimo cinco recebimentos em doze meses. A conta e' uma so' (`prazos_do_orgao`); nao ha' numero padrao.
PRAZO_QUARTIL, PRAZO_MINIMO_CASOS, PRAZO_JANELA_DIAS = 0.75, 5, 365
ESPERANDO_NOTA = ("espelho_gerado", "espelho_enviado")
ESPERANDO_PROTOCOLO = ("nota_emitida",)
PROTOCOLADAS = ("protocolada", "nf_emitida")
# #561: fora do medido = o que nao esta' em `medicoes.ESTADOS_NO_MEDIDO` (conta a partir do envio da planilha/carta). A
# planilha gerada sai junto: o `complemento_rm` nao a conta como lancada, e conta-la aqui somaria ela e a nota do RM.
FORA = ("cancelada", "desistida", "prevista", "planilha_gerada")
COMPETENCIA_NOTA_VALE = "2026-06"   # `complemento_rm`: a carga do historico trouxe as medicoes ate' 05/2026
TOLERANCIA_CENTAVOS = 100      # titulo pago com ate R$ 1,00 de diferenca nao e' divida (arredondamento do RM)
# Issue #563: so' a nota de cobranca ao orgao entra no a receber e no faturado do RM. A regra mora em
# `app/cobranca_orgao.py` (docs/adr/0015): a lista geral abaixo e os tipos extras de cada contrato, decididos por
# `cobranca_orgao.e_cobranca` com o contrato da nota. O nome continua aqui para quem ja' o le deste modulo; conta
# nova pergunta a `e_cobranca`, nao a esta lista.
CODTMV_COBRANCA = cobranca_orgao.CODTMV_COBRANCA


def _quantil(valores: list[int], q: float) -> int:
    """Pela posicao mais proxima: o elemento de posicao ceil(q*n) na lista ordenada."""
    v = sorted(valores)
    return v[max(0, math.ceil(q * len(v)) - 1)]


def _d(iso: str | None) -> datetime.date | None:
    try:
        return datetime.date.fromisoformat(iso[:10]) if iso else None
    except ValueError:
        return None


def _medicoes(conn) -> list[dict]:
    """As medicoes com o contrato e o orgao. `sem_protocolo` (issue #743, docs/adr/0006): a medicao com nota emitida
    da obra cujo cadastro nao tem o passo "Envio da nota" (`medicoes.recebe_sem_protocolo`). La' a nota emitida ja'
    e' a cobranca: a medicao espera o pagamento como a protocolada (`espera_pagamento`).
    `recebida_pelo_repasse` (issue #842): a data do recebimento veio da baixa da nota da empresa em consorcio
    (`sincronizacao_rm.datar_recebidas`), o dia em que a cota entrou; nao e' caso do prazo do orgao (docs/adr/0007)."""
    passos_de = medicoes.passos_das_medicoes(conn)
    return [{**dict(r), "sem_protocolo": medicoes.recebe_sem_protocolo(r["estado"], passos_de(r))} for r in conn.execute(
        "SELECT m.*, c.percentual_direito_bp AS pct, c.orgao_id, c.estado AS contrato_estado, "
        f"{nome_obra.SQL}, o.nome AS orgao_nome, o.familia AS orgao_familia, "
        f"o.chave AS orgao_chave, {sincronizacao_rm.SQL_DATADA_PELO_REPASSE} AS recebida_pelo_repasse, "
        "(SELECT MIN(mp.data) FROM medicao_protocolos mp WHERE mp.medicao_id=m.id AND mp.etapa='nota' AND mp.desfeita_em IS NULL) AS protocolo_em "
        "FROM medicoes m JOIN contratos c ON c.id=m.contrato_id LEFT JOIN orgaos o ON o.id=c.orgao_id")]


def espera_pagamento(m: dict) -> bool:
    """A medicao foi cobrada do orgao e espera o pagamento: a protocolada (`PROTOCOLADAS`) e a de nota emitida da obra
    sem o passo "Envio da nota" (`sem_protocolo`, de `_medicoes`). A UNICA resposta do Inicio, da lista de Obras e da
    pagina da obra a "esta medicao entra no a receber?"; a do Fechamento e' `fechamento._em_cobranca`, igual."""
    return m["estado"] in PROTOCOLADAS or bool(m.get("sem_protocolo"))


def cobrada_em(m: dict) -> str | None:
    """De quando a espera pelo pagamento conta: o primeiro protocolo da nota; na medicao sem protocolo da obra sem o
    passo "Envio da nota", a emissao da nota (docs/adr/0006)."""
    return m["nota_emitida_em"] if m.get("sem_protocolo") else m["protocolo_em"]


def _cota(m: dict) -> int:
    valor = m["valor_atestado_centavos"] if m["valor_atestado_centavos"] is not None else m["valor_protocolado_centavos"]
    return contratos.cota(valor or 0, m["pct"]) or 0


def _cheio(m: dict) -> int:
    return m["valor_atestado_centavos"] if m["valor_atestado_centavos"] is not None else m["valor_protocolado_centavos"] or 0


def prazos_do_orgao(ms: list[dict], hoje: datetime.date) -> dict[str, int]:
    """O prazo de pagamento de cada contratante, em dias (docs/adr/0007; a UNICA conta de prazo do sistema: a previsao
    de entrada, o "Atrasado" e a matriz do Inicio saem daqui).

    E' o terceiro quartil (`_quantil`: o elemento de posicao ceil(0,75 * n) dos dias em ordem, sempre um prazo que
    aconteceu, sem interpolar) dos dias entre o primeiro protocolo da nota e o recebimento, das medicoes recebidas nos
    ultimos 365 dias. O contratante e' a sigla de `_contratante` (a SINFRA inteira, nao cada superintendencia).
    Cada medicao recebida e' um caso (execucao e reajuste pagos juntos contam dois). Nao e' caso a recebida sem data
    de protocolo ou sem `recebida_em` (o corte de 25/09/2026; e a recebida sem protocolo da obra sem o passo "Envio
    da nota", issue #743, docs/adr/0007), a de recebimento anterior ao protocolo nem a de
    recebimento com data depois de hoje. Tambem nao e' caso a medicao de consorcio cuja data do recebimento e' a do
    repasse da cota (`recebida_pelo_repasse`, issue #842): o prazo mede o pagamento do orgao, e o repasse leva junto a
    demora do consorcio. Contratante com menos de PRAZO_MINIMO_CASOS recebimentos fica FORA do
    dicionario: e' "sem previsao", e ninguem preenche com numero padrao."""
    desde = hoje - datetime.timedelta(days=PRAZO_JANELA_DIAS)
    dias: dict[str, list[int]] = {}
    for m in ms:
        recebida, protocolo = _d(m["recebida_em"]), _d(m["protocolo_em"])
        if m["estado"] != "recebida" or not recebida or not protocolo or not desde <= recebida <= hoje or recebida < protocolo:
            continue
        if m.get("recebida_pelo_repasse"):
            continue
        dias.setdefault(_contratante(m), []).append((recebida - protocolo).days)
    return {k: _quantil(v, PRAZO_QUARTIL) for k, v in dias.items() if len(v) >= PRAZO_MINIMO_CASOS}


def esperada(m: dict, prazos: dict[str, int]) -> datetime.date | None:
    """A data esperada do recebimento de uma medicao: o primeiro protocolo da nota + o prazo do contratante
    (`prazos_do_orgao`). Sem a data do protocolo ou com o contratante sem prazo, nao ha' data esperada. Atrasada e' a
    protocolada com essa data anterior a hoje: passou do que e' normal naquele orgao. A medicao que espera o
    pagamento sem protocolo (obra sem o passo "Envio da nota", #743) nao tem data esperada: o prazo do orgao e'
    contado do protocolo (docs/adr/0007)."""
    protocolo, prazo = _d(m["protocolo_em"]), prazos.get(_contratante(m))
    if protocolo is None or prazo is None:
        return None
    return protocolo + datetime.timedelta(days=prazo)


def _mapa_contratos(conn) -> tuple[dict, dict, dict]:
    """Os contratos com a coligada da entidade, e os indices para achar a obra de uma nota do RM sem medicao:
    por (coligada, centro de custo, atual ou anterior) e, para consorcio sem centro, so' pela coligada."""
    contr = {r["id"]: dict(r) for r in conn.execute(f"""
        SELECT c.id, c.percentual_direito_bp pct, c.orgao_id, c.estado, {nome_obra.SQL},
               c.centro_custo_rm, c.centros_custo_anteriores_rm, e.coligada_rm col, o.nome orgao_nome,
               o.familia orgao_familia, o.chave orgao_chave
        FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1) LEFT JOIN orgaos o ON o.id=c.orgao_id""")}
    por_centro, por_coligada = {}, {}
    for c in contr.values():
        centros = [c["centro_custo_rm"], *json.loads(c["centros_custo_anteriores_rm"] or "[]")]
        for cc in filter(None, (x and x.strip() for x in centros)):
            por_centro.setdefault((c["col"], cc), []).append(c["id"])
        if not (c["centro_custo_rm"] or "").strip() and c["col"] not in (None, 1):
            por_coligada.setdefault(c["col"], []).append(c["id"])
    return contr, por_centro, por_coligada


# Decisao do dono de 17/11/2026 (docs/adr/0006, "A receber antigo, a' parte"): pendencia de competencia anterior a este
# ano fica fora do total das telas da diretoria e aparece a' parte. A UNICA definicao do ano: o Fechamento conta o "em
# aberto anterior" pelo mesmo valor (`fechamento.ANOS` comeca nele), e o Inicio e a lista de Obras separam por ele.
ANO_INICIAL = "2025"
DIAS_SEM_ATUALIZACAO = 2    # nota que o RM nao informa ha' mais que isto, contado da ultima nota que ele informou


def sem_atualizacao_do_rm(conn) -> dict[int, str]:
    """As notas do RM que a sincronizacao deixou de receber: nota -> o dia (AAAA-MM-DD, hora local) em que o RM a
    informou pela ultima vez. A consulta de notas e a de titulos so' trazem a nota emitida nos ultimos 24 meses; a que
    sai da janela para de vir e o titulo dela fica como estava, "em aberto" para sempre: a dashboard nao sabe se foi
    pago. (Dentro da janela, a nota que para de vir e' marcada como excluida no RM e ja' nao conta: issue #755.)
    "Deixou de receber" e' nao ter vindo nas rodadas dos ultimos `DIAS_SEM_ATUALIZACAO` dias, contados da nota vista
    por ultimo: com a sincronizacao inteira parada, nenhuma nota fica mais velha que as outras e nada muda de lugar."""
    ultima = conn.execute("SELECT MAX(ultimo_visto_em) FROM notas_fiscais WHERE idmov IS NOT NULL").fetchone()[0]
    if not ultima:
        return {}
    limite = (datetime.datetime.fromisoformat(ultima) - datetime.timedelta(days=DIAS_SEM_ATUALIZACAO)).isoformat(" ")
    return {r["id"]: tempo.para_local(datetime.datetime.fromisoformat(r["ultimo_visto_em"])).date().isoformat()
            for r in conn.execute("SELECT id, ultimo_visto_em FROM notas_fiscais WHERE idmov IS NOT NULL "
                                  "AND situacao='ativa' AND excluida_rm_em IS NULL AND ultimo_visto_em < ?", (limite,))}


def marcar_a_parte(conn, linhas: list[dict]) -> list[dict]:
    """docs/adr/0006 ("A receber antigo, a' parte"): marca em cada linha do a receber o que a tira do total.
    - `sem_atualizacao_desde`: o RM deixou de informar a nota (`sem_atualizacao_do_rm`). Na linha de nota, a propria
      nota; na medicao que espera o pagamento, quando TODAS as notas ligadas a ela, da coligada do contrato, estao
      assim (a baixa que a fecharia nao chega mais). Vale o dia mais antigo.
    - `anterior`: competencia anterior a `ANO_INICIAL`. A da medicao; na nota do RM, a da medicao a que esta' ligada
      e, sem medicao, o ano da emissao (a nota nao fatura competencia posterior a' emissao dela).
    - `a_parte`: uma das duas. A linha a' parte nao entra no total nem em "ha' mais de 60 dias"."""
    sem = sem_atualizacao_do_rm(conn)
    das_medicoes: dict[int, list[int]] = {}
    if sem:
        for r in conn.execute("""SELECT a.medicao_id, n.id FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                                 JOIN medicoes m ON m.id=a.medicao_id JOIN contratos c ON c.id=m.contrato_id
                                 JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
                                 WHERE a.desfeita_em IS NULL AND n.situacao='ativa' AND n.coligada=e.coligada_rm"""):
            das_medicoes.setdefault(r["medicao_id"], []).append(r["id"])
    for x in linhas:
        if x["tipo"] == "nota":
            desde = sem.get(x["nota_id"])
            referencia = x["competencia_da_medicao"] or x["protocolo_em"]       # a emissao, na nota sem medicao
        else:
            notas = das_medicoes.get(x["id"], [])
            desde = min(sem[n] for n in notas) if notas and all(n in sem for n in notas) else None
            referencia = x["competencia"]
        x["sem_atualizacao_desde"] = desde
        x["anterior"] = bool(referencia) and referencia[:4] < ANO_INICIAL
        x["a_parte"] = x["anterior"] or desde is not None
    return linhas


def a_receber_na_cota(conn, ms: list[dict] | None = None) -> list[dict]:
    """A UNICA lista do a receber do Inicio e da lista de Obras, na COTA (`_a_receber_cota` da' o valor de cada linha):
    1. a medicao que espera o pagamento (`espera_pagamento`), pelo valor dela na cota, com a data de `cobrada_em`;
    2. a cobranca do RM em aberto que nenhuma medicao em aberto representa (`_notas_em_aberto`);
    3. em consorcio com a nota da PROPRIA empresa ligada a' medicao (decisao do dono de 17/11/2026, issue #756,
       docs/adr/0006), vale a conta do Fechamento, pela mesma funcao que decide quais notas contam
       (`fechamento._notas_da_conta`, por `fechamento.cota_pela_nota_da_empresa`): a medicao que espera o pagamento
       entra pelo que esta' em aberto nas notas da empresa (a face menos o que foi baixado nos titulos delas), e nao
       pelo valor da medicao; a medicao ja' RECEBIDA (o orgao pagou o consorcio) com a nota da empresa sem baixa
       entra por esse em aberto (`repasse`: quem deve e' o consorcio); e a fatura do consorcio que a nota da empresa
       tirou da conta nao entra por (2), mesmo com titulo aberto. Sem a nota da empresa ligada, nada muda."""
    from app import fechamento   # import local: fechamento importa este modulo
    ms = _medicoes(conn) if ms is None else ms
    pela_empresa, preteridas = fechamento.cota_pela_nota_da_empresa(conn)
    out = []
    for m in ms:
        aberto = pela_empresa.get(m["id"])
        if espera_pagamento(m):
            out.append({**m, "protocolo_em": cobrada_em(m), "cota_em_aberto_centavos": aberto})
        elif m["estado"] == "recebida" and aberto:
            out.append({**m, "repasse": True, "cota_em_aberto_centavos": aberto})
    return marcar_a_parte(conn, out + _notas_em_aberto(conn, preteridas))


def _a_receber_cota(x: dict) -> int:
    """O valor de uma linha de `a_receber_na_cota`: o em aberto das notas da empresa quando a medicao de consorcio
    conta por elas (ja' e' a cota); senao, o valor da medicao ou da nota na cota (`_cota`)."""
    aberto = x.get("cota_em_aberto_centavos")
    return _cota(x) if aberto is None else aberto


def _a_receber_cheio(conn) -> list[dict]:
    """O a receber em valor CHEIO (pagina da obra, que mostra o contrato inteiro): o que o orgao deve ao contrato. As
    medicoes que esperam o pagamento e as cobrancas do RM em aberto. A nota da empresa ao consorcio nao entra aqui:
    ela e' a cota, e o repasse do consorcio nao e' divida do orgao."""
    return [m for m in _medicoes(conn) if espera_pagamento(m)] + _notas_em_aberto(conn)


def _notas_em_aberto(conn, preteridas=frozenset()) -> list[dict]:
    """Cobrancas do RM (nota ativa com titulo nao pago) que nenhuma medicao em aberto representa, no formato das
    medicoes protocoladas: nota sem medicao, ou ligada so' a medicao ja' fechada (recebida pelo corte, por
    exemplo). A obra vem da medicao ligada ou do centro de custo (atual ou anterior); consorcio sem centro, pela
    coligada. So' notas da coligada da entidade do contrato: a NFS-e da Lotufo em obra de consorcio e' repassada
    pelo consorcio e nao e' cobranca ao orgao. O valor e' o que falta dos titulos (liquido), titulo a titulo, na cota.
    Nota ligada a medicao recebida a mao fica fora (issue #203): o registro manual vale, e o titulo ainda aberto
    no RM aparece na Saude, nao de novo no a receber. So' o registro do administrador na tela tira a nota daqui
    (decisao de 17/11/2026, docs/adr/0006): a ligada a medicao fechada pelo corte ou recebida pela correcao de
    cadastro continua (o que o RM mostra em aberto segue a receber pelas notas) e aparece tambem na Saude
    (`sincronizacao_rm._recebidas_sem_baixa`). Issue #713: a nota que chega DEPOIS do recebimento a mao e'
    ligada a' medicao pelo casador do RM (`sincronizacao_rm._candidatas`) e sai daqui por esta mesma regra; antes
    ficava solta e somava, pelo centro de custo, um dinheiro que ja' entrou. So' nota de cobranca ao orgao (#563):
    a de tipo da lista geral e, na obra a que a nota foi atribuida, a dos tipos extras dela
    (`cobranca_orgao.e_cobranca`, docs/adr/0015).
    `preteridas` (issue #756, so' na cota: `a_receber_na_cota`): as faturas do consorcio que a nota da propria empresa
    tirou da conta da medicao a que estao ligadas; ficam fora, para a mesma cobranca nao entrar duas vezes."""
    em_aberto = set(ESPERANDO_NOTA + ESPERANDO_PROTOCOLO + PROTOCOLADAS)
    a_mao = conciliacao.recebidas_a_mao(conn)
    contr, por_centro, por_coligada = _mapa_contratos(conn)
    extras = cobranca_orgao.extras_por_contrato(conn)
    tipos = cobranca_orgao.tipos_buscados(extras)
    out = []
    # issue #755: a nota excluida no RM nao e' ativa; o filtro fica escrito para a conta nao depender so' da situacao
    for n in conn.execute("SELECT * FROM notas_fiscais WHERE idmov IS NOT NULL AND situacao='ativa' AND emissao IS NOT NULL "
                          f"AND excluida_rm_em IS NULL AND codtmv IN ({','.join('?' * len(tipos))})", tipos):
        ligadas = conn.execute("""SELECT m.id, m.contrato_id, m.estado, m.competencia, a.id AS alocacao_id, a.partilhada
                                  FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id
                                  WHERE a.nota_id=? AND a.desfeita_em IS NULL ORDER BY a.id""", (n["id"],)).fetchall()
        partilhada = any(r["partilhada"] for r in ligadas)
        if not partilhada and any(r["estado"] in em_aberto for r in ligadas):
            continue                                        # a medicao em aberto ja' conta
        if n["id"] in preteridas:
            continue                                        # a medicao conta pela nota da empresa ao consorcio (#756)
        if not partilhada and ligadas and all(r["id"] in a_mao for r in ligadas):
            continue                                        # recebida a mao: o registro manual vale (#203)
        if ligadas:
            cid = ligadas[0]["contrato_id"]
        else:
            ids = por_centro.get((n["coligada"], (n["centro_custo"] or "").strip())) or por_coligada.get(n["coligada"]) or []
            cid = ids[0] if len(ids) == 1 else None
        c = contr.get(cid)
        if c is None or c["col"] != n["coligada"]:
            continue
        if not cobranca_orgao.e_cobranca(n["codtmv"], c["id"], extras):
            continue                                        # tipo extra de outra obra: nesta nao e' cobranca
        # Issue #253: a falta e' contada titulo a titulo (a conta da #35 e da #251): juros num titulo nao
        # escondem outro titulo aberto da mesma nota.
        falta = sincronizacao_rm._falta_por_titulo(conn, n["id"], aberto_inteiro=True, baixa_total_quita=True)
        if falta <= TOLERANCIA_CENTAVOS:
            continue
        if partilhada:
            # docs/adr/0005 ("Uma nota em mais de uma medicao"): a falta da nota reparte-se entre as partes
            # (`sincronizacao_rm.partes_da_nota`). A parte da medicao em aberto ja' conta por ela e a da recebida a'
            # mao nao conta (#203); ficam a parte da medicao fechada de outro jeito e o resto que nenhuma medicao levou
            partes = sincronizacao_rm.partes_da_nota(conn, n["id"], falta)
            falta = partes[None] + sum(partes.get(r["alocacao_id"], 0) for r in ligadas
                                       if r["estado"] not in em_aberto and r["id"] not in a_mao)
            if falta <= 0:
                continue
        out.append({"estado": "protocolada", "tipo": "nota", "numero": n["numero"], "nf": _numero_nf(n["numero"]),
                    "valor_atestado_centavos": None, "valor_protocolado_centavos": falta, "pct": c["pct"],
                    "protocolo_em": n["emissao"], "orgao_id": c["orgao_id"], "orgao_nome": c["orgao_nome"],
                    "orgao_familia": c["orgao_familia"], "orgao_chave": c["orgao_chave"],
                    **nome_obra.repassar(c), "contrato_id": c["id"], "contrato_estado": c["estado"],
                    "competencia": None, "recebida_em": None, "nota_id": n["id"],
                    # para `marcar_a_parte`: a competencia da medicao (fechada) a que a nota esta' ligada
                    "competencia_da_medicao": min((r["competencia"] for r in ligadas), default=None)})
    return out


def _notas_do_rm(conn) -> list[tuple]:
    """As notas do RM com o contrato de cada uma: `(nota, contrato, tem_medicao_ativa)`. A obra da nota e' a de
    `_notas_em_aberto`: a medicao ligada, senao o centro de custo (atual ou anterior), senao a coligada do consorcio sem
    centro; so' notas da coligada da entidade do contrato (a NFS-e da Lotufo em obra de consorcio e' repassada pelo
    consorcio). Nota que nao cai em nenhum contrato cadastrado fica fora, e so' entra a de cobranca ao orgao (#563) no
    contrato em que caiu (`cobranca_orgao.e_cobranca`: a lista geral e os tipos extras daquele contrato)."""
    contr, por_centro, por_coligada = _mapa_contratos(conn)
    extras = cobranca_orgao.extras_por_contrato(conn)
    tipos = cobranca_orgao.tipos_buscados(extras)
    ligadas: dict[int, list] = {}
    for r in conn.execute("SELECT a.nota_id, m.contrato_id, m.estado FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id "
                          "WHERE a.desfeita_em IS NULL ORDER BY a.id"):
        ligadas.setdefault(r["nota_id"], []).append((r["contrato_id"], r["estado"]))
    out = []
    for n in conn.execute("SELECT id, coligada, idmov, numero, numero_int, centro_custo, emissao, valor_centavos, situacao, "
                          f"codtmv FROM notas_fiscais WHERE idmov IS NOT NULL AND codtmv IN ({','.join('?' * len(tipos))})",
                          tipos):
        lig = ligadas.get(n["id"], [])
        if lig:
            cid = lig[0][0]
        else:
            ids = por_centro.get((n["coligada"], (n["centro_custo"] or "").strip())) or por_coligada.get(n["coligada"]) or []
            cid = ids[0] if len(ids) == 1 else None
        c = contr.get(cid)
        if c is None or c["col"] != n["coligada"] or not cobranca_orgao.e_cobranca(n["codtmv"], c["id"], extras):
            continue
        # #561: so' a medicao que mede (`medicoes.ESTADOS_NO_MEDIDO`) representa a nota; a planilha gerada, nao
        out.append((n, c, any(estado in medicoes.ESTADOS_NO_MEDIDO for _, estado in lig)))
    return out


def notas_gemeas_de_tipo_extra(conn, contrato_id: int, tipos) -> list[dict]:
    """docs/adr/0015: as notas que contam DUAS VEZES nesta obra com os tipos extras `tipos` declarados. No RM, a nota
    reclassificada (ou com o movimento refeito) chega como movimento novo: outro idmov; mesmo numero, emissao e valor.
    A antiga que so' deixa de vir e' marcada como excluida pela sincronizacao (issue #755) e sai sozinha; o par que
    sobra aqui e' o de duas notas que o banco ainda tem como ativas (as duas vindo do RM, ou a antiga ainda a' espera
    das duas rodadas completas da marca). Devolve cada par: a nota ativa de tipo extra que conta nesta obra e a gemea
    dela, QUALQUER outra nota ativa que tambem conta (em qualquer obra), de tipo da lista geral ou de tipo extra: mesma
    coligada, mesmo numero, mesma emissao e mesmo valor. `idmov_antiga` e' o movimento mais antigo do par (o menor
    idmov) e `idmov_nova`, o outro. So' le; quem recusa ou avisa e' o `cadastro aplicar`.

    Parte de `_notas_do_rm`, a conta do faturado: le os tipos extras ja' gravados no banco, entao e' chamada depois de
    o cadastro gravar o contrato, na mesma transacao. Nota que nao conta (de outra coligada que nao a da entidade do
    contrato, sem obra) nao forma par: ela nao dobra soma nenhuma."""
    def chave(n) -> tuple:
        numero = n["numero_int"] if n["numero_int"] is not None else (n["numero"] or "").strip()
        return (n["coligada"], numero, n["emissao"], n["valor_centavos"])
    ativas = [(n, c) for n, c, _ in _notas_do_rm(conn) if n["situacao"] == "ativa"]
    grupos: dict[tuple, list] = {}
    for n, _ in ativas:
        grupos.setdefault(chave(n), []).append(n)
    pares, vistos = [], set()
    for n, c in ativas:
        if c["id"] != contrato_id or n["codtmv"] not in tipos:
            continue
        for g in grupos[chave(n)]:
            par = frozenset((n["id"], g["id"]))
            if g["id"] == n["id"] or par in vistos:
                continue                # duas do tipo extra na mesma obra: o par aparece uma vez
            vistos.add(par)
            antiga, nova = sorted((n, g), key=lambda x: x["idmov"])
            pares.append({"obra": c["obra"], "coligada": n["coligada"], "numero": n["numero"], "emissao": n["emissao"],
                          "valor_centavos": n["valor_centavos"], "idmov_antiga": antiga["idmov"],
                          "tipo_antiga": antiga["codtmv"], "idmov_nova": nova["idmov"], "tipo_nova": nova["codtmv"]})
    return pares


def _pct_do_recebido(conn) -> dict[int, int | None]:
    """A UNICA definicao de quais notas entram no recebido do RM do Inicio (o do mes e o dos 12 meses) e com que
    percentual a baixa de cada uma conta: nota -> percentual (nulo = integral).
    - As notas de cobranca da coligada da entidade do contrato (`_notas_do_rm`), pelo percentual do contrato: na obra
      propria, a nota da empresa; em consorcio, a fatura do consorcio vezes a cota.
    - Em consorcio com a nota da PROPRIA empresa ligada a' medicao (decisao do dono de 17/11/2026, issue #756,
      docs/adr/0006), a mesma escolha do Fechamento (`fechamento.notas_do_recebido_em_consorcio`, sobre
      `fechamento._notas_da_conta`): conta a baixa do titulo da nota da empresa, pela face (ela ja' e' a cota: o
      dinheiro entrou quando o consorcio repassou), e a fatura do consorcio da mesma medicao nao entra. Nunca as duas.
    O recebido do Inicio continua sendo o LIQUIDO baixado, pelo mes da baixa; o do Fechamento, o bruto, pela
    competencia. A regra de quais notas contam e' a mesma nas duas telas."""
    from app import fechamento   # import local: fechamento importa este modulo
    da_empresa, preteridas = fechamento.notas_do_recebido_em_consorcio(conn)
    pct: dict[int, int | None] = {n["id"]: c["pct"] for n, c, _ in _notas_do_rm(conn) if n["id"] not in preteridas}
    pct.update(dict.fromkeys(da_empresa))
    return pct


def rm_por_mes(conn) -> tuple[dict[str, int], dict[str, int]]:
    """(faturado, recebido) por mes, na cota, direto do RM (06/11/2026, telas da diretoria). O cadastro de medicoes pode
    estar atrasado; a nota e a baixa chegam sozinhas do RM, entao a serie mensal da diretoria sai delas.

    Faturado: o bruto das notas ativas do RM, pelo mes da emissao. Recebido: o que foi baixado nos titulos da nota
    (`sincronizacao_rm.STATUS_RECEBIDO`), pelo mes da baixa; e' o liquido que entrou (o titulo nasce sem as retencoes).
    A obra de cada nota e' a de `_notas_do_rm`; quais notas entram no recebido, e com que percentual, e' de
    `_pct_do_recebido` (em consorcio com a nota da propria empresa ligada, a baixa dela, e nao a da fatura do
    consorcio). O faturado nao tem tela e continua pela fatura do consorcio (docs/backlog.md). Issue #755: a nota e o
    titulo excluidos no RM (o que o RM deixou de
    devolver) ficam fora das duas contas: a nota marcada nao e' ativa, e o titulo marcado nao e' lido."""
    pct_da_nota = _pct_do_recebido(conn)
    faturado: dict[str, int] = {}
    recebido: dict[str, int] = {}
    for n, c, _ in _notas_do_rm(conn):
        if n["situacao"] == "ativa" and n["emissao"]:
            mes = n["emissao"][:7]
            faturado[mes] = faturado.get(mes, 0) + (contratos.cota(n["valor_centavos"], c["pct"]) or 0)
    # issue #755: o titulo excluido no RM (`excluida_rm_em`) nao e' dinheiro recebido
    for b in conn.execute("SELECT nota_id, valor_baixado_centavos, status_lan, data_baixa FROM baixas "
                          "WHERE data_baixa IS NOT NULL AND nota_id IS NOT NULL AND excluida_rm_em IS NULL"):
        if b["status_lan"] not in sincronizacao_rm.STATUS_RECEBIDO or b["nota_id"] not in pct_da_nota:
            continue
        mes = b["data_baixa"][:7]
        recebido[mes] = recebido.get(mes, 0) + (contratos.cota(b["valor_baixado_centavos"] or 0, pct_da_nota[b["nota_id"]]) or 0)
    return faturado, recebido


def recebido_rm_no_mes(conn, mes: str) -> dict:
    """Issue #642 (faixa do ciclo no Inicio): o recebido de UM mes pela conta de `rm_por_mes` (baixa com status de
    `sincronizacao_rm.STATUS_RECEBIDO`, pelo mes da baixa, na cota, nota a nota de `_pct_do_recebido`), com quantas
    notas tiveram baixa com valor no mes (a nota com dois titulos baixados conta uma vez)."""
    pct_da_nota = _pct_do_recebido(conn)
    valor, notas = 0, set()
    for b in conn.execute("SELECT nota_id, valor_baixado_centavos, status_lan FROM baixas "
                          "WHERE nota_id IS NOT NULL AND excluida_rm_em IS NULL AND substr(data_baixa, 1, 7)=?", (mes,)):
        if b["status_lan"] not in sincronizacao_rm.STATUS_RECEBIDO or b["nota_id"] not in pct_da_nota:
            continue
        valor += contratos.cota(b["valor_baixado_centavos"] or 0, pct_da_nota[b["nota_id"]]) or 0
        if (b["valor_baixado_centavos"] or 0) > 0:
            notas.add(b["nota_id"])
    return {"valor_centavos": valor, "notas": len(notas)}


def complemento_rm(conn) -> dict[int, dict[str, int]]:
    """Medicao que o RM mostra e o sistema ainda nao tem (06/11/2026): por contrato e competencia, em valor CHEIO, quanto
    as notas do RM passam do que esta' lancado. Vale so' de `COMPETENCIA_NOTA_VALE` em diante (a carga do historico
    cobriu as medicoes ate' o mes anterior). A competencia de uma nota sem medicao e' o mes anterior ao da emissao (a
    medicao de um mes e' faturada no seguinte); so' entram notas ativas que nenhuma medicao ativa representa. O
    complemento da competencia e' `max(0, notas sem medicao - medicoes lancadas)`: onde a medicao existe e cobre as
    notas, nada entra; onde falta (ou foi lancada por valor menor), entra a diferenca. Some quando a medicao e' lancada.
    Nao distingue execucao de reajuste: a nota do RM nao diz."""
    soltas: dict[int, dict[str, int]] = {}
    for n, c, tem_medicao in _notas_do_rm(conn):
        if tem_medicao or n["situacao"] != "ativa" or not n["emissao"]:
            continue
        ano, mes = int(n["emissao"][:4]), int(n["emissao"][5:7])
        comp = _mes(datetime.date(ano, mes, 1), -1)
        if comp >= COMPETENCIA_NOTA_VALE:
            d = soltas.setdefault(c["id"], {})
            d[comp] = d.get(comp, 0) + n["valor_centavos"]
    if not soltas:
        return {}
    lancado: dict[tuple, int] = {}
    for m in conn.execute("SELECT contrato_id, competencia, estado, COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) v "
                          "FROM medicoes WHERE competencia>=?", (COMPETENCIA_NOTA_VALE,)):
        if m["estado"] in medicoes.ESTADOS_NO_MEDIDO:     # #561: o lancado e' o que mede, como o medido da Carteira
            lancado[(m["contrato_id"], m["competencia"])] = lancado.get((m["contrato_id"], m["competencia"]), 0) + m["v"]
    out: dict[int, dict[str, int]] = {}
    for cid, por_comp in soltas.items():
        for comp, v in por_comp.items():
            falta = v - lancado.get((cid, comp), 0)
            if falta > 0:
                out.setdefault(cid, {})[comp] = falta
    return out


def _complemento_no_medido(conn, ms: list[dict], compl: dict[int, dict[str, int]], cache: dict) -> dict[int, dict[str, int]]:
    """O complemento que entra no medido da obra (saldo, executado): a nota do RM nao diz se e' execucao, projeto
    ou reajuste, entao o complemento de cada contrato para no que ainda falta executar (vigente de execucao - medido
    das medicoes, execucao e projeto, #742), das competencias mais antigas para as mais novas. Assim uma nota de
    reajuste de obra ja' toda medida nao deixa o saldo negativo."""
    medido = _medido_por_contrato(ms)
    out: dict[int, dict[str, int]] = {}
    for cid, por_comp in compl.items():
        falta = max(0, _vigente(conn, cid, cache)["valor_vigente_execucao_centavos"] - medido.get(cid, 0))
        for comp in sorted(por_comp):
            v = min(por_comp[comp], falta)
            if v > 0:
                out.setdefault(cid, {})[comp] = v
                falta -= v
    return out


def _complemento_na_cota(conn, compl: dict[int, dict[str, int]]) -> dict[str, int]:
    """O complemento por competencia, na cota (cada contrato com o percentual dele, arredondamento unico por parcela)."""
    pct = {r["id"]: r["percentual_direito_bp"] for r in conn.execute("SELECT id, percentual_direito_bp FROM contratos")}
    out: dict[str, int] = {}
    for cid, por_comp in compl.items():
        for comp, v in por_comp.items():
            out[comp] = out.get(comp, 0) + (contratos.cota(v, pct.get(cid)) or 0)
    return out


# o contratante das telas da diretoria quando o contrato nao tem orgao no cadastro (`_contratante`)
SEM_ORGAO = "sem órgão"


def _contratante(m: dict) -> str:
    """O contratante de uma medicao ou nota: a sigla de Medicoes e de Obras ("SINFRA" para a familia toda, sem separar
    por superintendencia; decisao do dono de 06/11/2026 para as telas da diretoria)."""
    return medicoes.contratante(m.get("orgao_familia"), m.get("orgao_chave"), m.get("orgao_nome"), None)[0] \
        if m.get("orgao_nome") else SEM_ORGAO


def chave_do_contratante(familia: str | None, chave: str | None) -> str | None:
    """A chave estavel do contratante, para o endereco da pagina dele em Obras (issue #805): sai do que
    `medicoes.contratante` usa para agrupar, nunca do nome escrito. A familia "sinfra" e' um contratante so' (todas as
    superintendencias); nos outros, a chave do orgao no cadastro (`orgaos.chave`). Contrato sem orgao no cadastro nao
    tem chave (nem pagina de contratante)."""
    return "sinfra" if familia == "sinfra" else chave or None


def linha_do_contratante(nome: str, familia: str | None, chave: str | None) -> tuple[str, str | None]:
    """Issue #864: a linha de um contratante nas telas da diretoria que abrem um total por contratante (a aba "Por
    contratante" do Fechamento, a pagina Em aberto e o ciclo por contratante do Inicio): o par (nome, chave da pagina
    dele, `chave_do_contratante`), nunca o nome sozinho. Assim dois orgaos do cadastro com o mesmo nome e chaves
    diferentes ficam em duas linhas, e o contrato sem orgao no cadastro cujo texto e' igual a' sigla de um contratante
    ("SINFRA") fica na linha dele, sem chave, e nao dentro da do contratante de verdade (que perderia a chave, o link e
    o filtro quando o sem orgao chegasse primeiro). `nome` e' o que a tela escreve; `familia` e `chave` sao as do orgao
    do contrato no cadastro (nulas no contrato sem orgao)."""
    return nome, chave_do_contratante(familia, chave)


def ordem_do_contratante(linha: tuple[str, str | None]) -> tuple[str, str]:
    """Issue #864: o desempate entre duas linhas de contratante com o mesmo valor, nas tres telas de
    `linha_do_contratante`: o nome sem acento e sem caixa (`medicoes._chave_nome`), depois a chave (a linha sem chave
    primeiro)."""
    nome, chave = linha
    return medicoes._chave_nome(nome), chave or ""


def contratante_da_obra(conn, contrato_id: int) -> dict:
    """O contratante de UMA obra, com a chave da pagina dele: o que o caminho "Obras > contratante > obra" da pagina
    da obra precisa (issue #805). A sigla e' a da lista de Obras (`medicoes.contratante`)."""
    r = conn.execute("SELECT c.orgao AS orgao_texto, o.familia, o.chave, o.nome FROM contratos c "
                     "LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?", (contrato_id,)).fetchone()
    return {"contratante": medicoes.contratante(r["familia"], r["chave"], r["nome"], r["orgao_texto"])[0],
            "contratante_chave": chave_do_contratante(r["familia"], r["chave"])}


def _numero_nf(numero) -> str:
    s = str(numero or "").strip()
    return str(int(s)) if s.isdigit() else s


def _liberado(conn) -> bool:
    r = conn.execute("SELECT valor FROM cadastro_geral WHERE chave='diretoria'").fetchone()
    return bool(json.loads(r["valor"]).get("total_a_receber_liberado")) if r else False


def _mes(d: datetime.date, soma: int = 0) -> str:
    total = d.year * 12 + d.month - 1 + soma
    return f"{total // 12:04d}-{total % 12 + 1:02d}"


def _medido(ms: list[dict], mes: str, compl: dict[str, int] | None = None) -> int:
    return sum(_cota(m) for m in ms if m["competencia"] == mes and m["estado"] not in FORA) + (compl or {}).get(mes, 0)


# Issue #279 (spec 2026-10-20 §2.2): a competencia de reajuste ja' medida (pedida, aprovada ou faturada) que nenhum
# apostilamento cobre (`reajuste.competencias_por_ciclo`)
ESPERANDO_APOSTILAMENTO = ("pedida", "aprovada", "faturada")


def _esperando_apostilamento(conn, contrato_id: int) -> list[dict]:
    """As competencias de reajuste do contrato ja' medidas e ainda nao recebidas que nenhum termo cobre, pelo criterio
    unico da aba Reajuste (`reajuste.cobertura_das_competencias` e `reajuste.termo_sem_meses`, issue #275): nem o
    apostilamento que lista o mes (`apostilada`), nem o termo sem meses que fecha o ciclo, nem o so' com `periodo`
    no mes do periodo (`reajuste.termo_cobre_o_mes`, issue #444). A medicao sem data-base no
    contrato de duas (grupo sem data-base de `competencias_por_ciclo`) so' fica coberta quando todas as datas-base em
    que o mes tem reajuste o cobrem; sem nenhuma (contrato sem data-base, ou mes antes do 1o aniversario de todas,
    revisor na rodada 2 da PR #431), nenhum termo a cobre e ela espera."""
    grupos = reajuste.competencias_por_ciclo(conn, contrato_id)
    if not grupos:
        return []
    coberta = reajuste.cobertura_das_competencias(conn, contrato_id, grupos)
    out = []
    for g in grupos:
        for x in g["competencias"]:
            if x["estado"] not in ESPERANDO_APOSTILAMENTO and x["medido_nao_recebido_centavos"] is None:
                continue                  # nada medido, ou tudo ja' recebido
            if not coberta(g["data_base_mes"], g["ciclo"], x):
                out.append(x)
    return out


def _reajustes_sem_apostilamento(conn) -> dict:
    """Por obra (todo contrato menos o rescindido, a base do QDOP: o reajuste so' sai com o apostilamento), as
    competencias de reajuste ja' medidas que esperam apostilamento (`_esperando_apostilamento`) e o valor ja' medido
    e ainda nao recebido delas (o aprovado de cada medicao, senao o pedido), na cota: o cheio da obra somado e
    convertido uma vez, como a carteira (arredondamento unico). Obra sem nenhuma nao aparece. As competencias de uma
    obra sao os meses (a mesma competencia em duas datas-base conta uma vez)."""
    obras = []
    for c in conn.execute(f"SELECT c.id, {nome_obra.SQL}, c.percentual_direito_bp pct "
                          "FROM contratos c WHERE c.estado<>'rescindido'"):
        xs = _esperando_apostilamento(conn, c["id"])
        if xs:
            obras.append({"contrato_id": c["id"], **nome_obra.repassar(c),
                          "competencias": len({x["competencia"] for x in xs}),
                          "valor_centavos": contratos.cota(sum(x["medido_nao_recebido_centavos"] or 0 for x in xs),
                                                           c["pct"]) or 0})
    obras.sort(key=lambda o: (-o["valor_centavos"], o["obra"]))
    return {"competencias": sum(o["competencias"] for o in obras), "valor_centavos": sum(o["valor_centavos"] for o in obras),
            "obras": obras}


def _vigente(conn, contrato_id: int, cache: dict) -> dict:
    """`contratos.vigente` lido uma vez por painel: a carteira e a tabela de obras usam o mesmo (#262)."""
    chave = ("vigente", contrato_id)
    if chave not in cache:
        cache[chave] = contratos.vigente(conn, contrato_id)
    return cache[chave]


def _medido_por_contrato(ms: list[dict], compl: dict[int, dict[str, int]] | None = None) -> dict[int, int]:
    """#262: o medido CHEIO por contrato (`paineis.mede_no_medido`, a regra de `paineis.saldo`: execucao e projeto,
    #742), tirado da mesma leitura de medicoes do painel (`ms`), para a carteira e a tabela de obras nao divergirem na
    mesma resposta."""
    medido: dict[int, int] = {}
    for m in ms:
        if paineis.mede_no_medido(m):
            valor = m["valor_atestado_centavos"] if m["valor_atestado_centavos"] is not None else m["valor_protocolado_centavos"] or 0
            medido[m["contrato_id"]] = medido.get(m["contrato_id"], 0) + valor
    # o que o RM mostra e ainda nao foi lancado (`complemento_rm`) conta como medido da obra
    for cid, por_comp in (compl or {}).items():
        medido[cid] = medido.get(cid, 0) + sum(por_comp.values())
    return medido


def _medido_ano(ms: list[dict], hoje: datetime.date, compl: dict[str, int]) -> dict:
    """O "Medido em <ano>" do Resumo: o medido (`_medido`) das competencias do ano ate' o mes atual, na cota, com o
    complemento do RM por competencia (`complemento_rm`, na cota)."""
    meses = [f"{hoje.year:04d}-{k:02d}" for k in range(1, hoje.month + 1)]
    return {"ano": f"{hoje.year:04d}", "valor_centavos": sum(_medido(ms, x, compl) for x in meses)}


def _a_precos_iniciais(conn, linha: dict, medido: int, cache: dict) -> dict:
    """#262 (gate Sol): a linha da tabela de obras na base do saldo da obra (`paineis.saldo`) e da carteira, logo
    acima na tela: PI+VA, VA, saldo e percentuais com o vigente de execucao, sem o aditivo de reajuste, que fica so' na coluna do
    reajuste. `medido` e' o da obra (execucao e projeto, #742) nos estados que medem, CHEIO
    (`_medido_por_contrato`, da mesma
    leitura de medicoes e do mesmo vigente da carteira); a coluna "faturados" continua a do QDOP. O saldo aplica a
    cota uma vez sobre o saldo cheio, como a carteira. O QDOP exportado continua com o vigente cheio (#352)."""
    v = _vigente(conn, linha["contrato_id"], cache)
    pct = v["percentual_direito_bp"]
    execucao = v["valor_vigente_execucao_centavos"]
    # va e os percentuais nao tem tela, mas a linha do `qdop.linhas` (a do arquivo exportado) os traz no vigente cheio:
    # sobrescritos aqui, a linha da tela fica toda na mesma base em vez de misturar duas
    pi_va = contratos.cota(execucao, pct) or 0
    return {"pi_va": pi_va, "va": pi_va - linha["pi"], "saldo": contratos.cota(execucao - medido, pct) or 0,
            "pct_recebido": medido / execucao if execucao else 0,
            "pct_a_receber": (execucao - medido) / execucao if execucao else 0}


def _obras(conn, ms: list[dict], hoje: datetime.date, avisos: list[dict], cache: dict,
           compl: dict[int, dict[str, int]] | None = None, faturado_a_mais: dict[int, dict[str, int]] | None = None) -> list[dict]:
    """`compl`: o complemento do medido (`_complemento_no_medido`), que entra no medido e no saldo; `faturado_a_mais`:
    o complemento inteiro (`complemento_rm`), que entra na coluna "faturados"."""
    por_obra: dict = {}
    for a in avisos:
        if a.get("contrato_id"):
            por_obra.setdefault(a["contrato_id"], []).append(a)
    out = []
    medido = _medido_por_contrato(ms, compl)
    for linha in qdop.linhas(conn, hoje):
        # a nota do RM sem medicao lancada e' faturado por definicao: entra na coluna "faturados" da tela, na cota
        falta = sum((faturado_a_mais or {}).get(linha["contrato_id"], {}).values())
        if falta:
            pct = _vigente(conn, linha["contrato_id"], cache)["percentual_direito_bp"]
            linha = {**linha, "faturados": linha["faturados"] + (contratos.cota(falta, pct) or 0)}
        av = por_obra.get(linha["contrato_id"], [])
        # D10: o farol separa os niveis do aviso: critico = vermelho; acao = acao; o resto (atencao) = atencao
        niveis = {a["nivel"] for a in av}
        farol = "vermelho" if "critico" in niveis else "acao" if "acao" in niveis else "atencao" if av else "verde"
        # A5 (mapa de 2026-09-28; backlog de 2026-09-25): os motivos um a um, na ordem dos avisos (nivel e
        # dias), sem o prefixo com o nome da obra, que a linha ja' mostra. `motivo` fica para o QDOP exportado.
        prefixo = f"{av[0]['obra']}: " if av and av[0].get("obra") else None
        motivos = [{"tipo": a["tipo"], "nivel": a["nivel"], "dias": a["dias"], "valor_centavos": a["valor_centavos"],
                    "texto": a["mensagem"][len(prefixo):] if prefixo and a["mensagem"].startswith(prefixo) else a["mensagem"]}
                   for a in av]
        # a linha do `qdop.linhas` traz o `nome_curto` (e' a do arquivo exportado); a tela mostra o nome de `nome_obra`
        out.append({**linha, **nome_obra.campos(_vigente(conn, linha["contrato_id"], cache)),
                    **_a_precos_iniciais(conn, linha, medido.get(linha["contrato_id"], 0), cache), "farol": farol,
                    "motivo": "; ".join(a["mensagem"] for a in av), "motivos": motivos})
    return out


def da_obra(conn, contrato_id: int) -> dict:
    """Faturado e a receber de UMA obra, em valor CHEIO (a pagina da obra mostra o contrato inteiro; mapa de
    2026-09-28, mudanca A3). As regras sao as desta tela e do QDOP: faturado = medicoes com nota emitida,
    protocoladas, com NF do legado ou recebidas, no atestado quando houver; a receber = as medicoes que
    esperam o pagamento (`espera_pagamento`: protocoladas, com NF do legado e, na obra sem o passo "Envio da nota",
    com nota emitida), mais as cobrancas do RM em aberto da obra (`_notas_em_aberto`): `_a_receber_cheio`. O a
    receber so' tem valor com o total liberado, como o protocolado desta tela."""
    faturado = conn.execute(
        "SELECT COALESCE(SUM(COALESCE(valor_atestado_centavos, valor_protocolado_centavos)), 0) FROM medicoes "
        "WHERE contrato_id=? AND estado IN ('nota_emitida','protocolada','nf_emitida','recebida')", (contrato_id,)).fetchone()[0]
    a_receber = None
    if _liberado(conn):
        a_receber = sum(_cheio(x) for x in _a_receber_cheio(conn) if x["contrato_id"] == contrato_id)
    return {"faturado_centavos": faturado, "a_receber_centavos": a_receber}


def a_receber_por_obra(conn, na_cota: bool = False) -> dict[int, int] | None:
    """O a receber de TODAS as obras de uma vez, em valor CHEIO, pela mesma conta de `da_obra` (#509).
    Sem o total liberado, nulo: a lista mostra "—" em vez de um numero nao conciliado. Obra sem nada a receber fica de fora.
    `na_cota` (lista de Obras, #645): cada cobranca na cota da Lotufo, pela lista do Inicio (`a_receber_na_cota`); em
    consorcio com a nota da propria empresa ligada, pelo em aberto dela (#756). Na cota, so' o que entra no total: o
    que fica a' parte (anterior a `ANO_INICIAL` ou sem atualizacao do RM) sai em `a_receber_na_cota_por_obra`."""
    if na_cota:
        par = a_receber_na_cota_por_obra(conn)
        return None if par is None else par[0]
    if not _liberado(conn):
        return None
    por_obra: dict[int, int] = {}
    for x in _a_receber_cheio(conn):
        por_obra[x["contrato_id"]] = por_obra.get(x["contrato_id"], 0) + _cheio(x)
    return por_obra


def a_receber_na_cota_por_obra(conn) -> tuple[dict[int, int], dict[int, dict[str, int]]] | None:
    """Para a lista de Obras, na cota, pela lista unica do Inicio (`a_receber_na_cota`): (o a receber de cada obra, so'
    com o que entra no total; o que fica a' parte em cada obra: competencia anterior a `ANO_INICIAL` ou nota sem
    atualizacao do RM, docs/adr/0006). As duas somas, obra a obra, fecham com os numeros do Inicio. Sem o total
    liberado, nulo."""
    if not _liberado(conn):
        return None
    total: dict[int, int] = {}
    a_parte: dict[int, dict[str, int]] = {}
    for x in a_receber_na_cota(conn):
        if not x["a_parte"]:
            total[x["contrato_id"]] = total.get(x["contrato_id"], 0) + _a_receber_cota(x)
            continue
        # as mesmas duas partes do Inicio (`inicio._a_receber`): a linha que e' as duas conta em "sem atualizacao"
        da_obra_ = a_parte.setdefault(x["contrato_id"], {"anterior_centavos": 0, "sem_atualizacao_centavos": 0})
        da_obra_["sem_atualizacao_centavos" if x["sem_atualizacao_desde"] else "anterior_centavos"] += _a_receber_cota(x)
    return total, a_parte


@contextlib.contextmanager
def _leitura_unica(conn):
    """#262 (revisor): o painel inteiro le uma fotografia so' do banco. Uma transacao de leitura (BEGIN adiado: a
    fotografia e' a da primeira leitura) faz `qdop.linhas`, carteira e medicoes verem o mesmo
    estado, mesmo com um `cadastro aplicar` ou uma medicao gravando em outra conexao no meio. Em WAL (`db.get_conn`)
    a leitura nao segura a escrita de ninguem. Com transacao ja' aberta por quem chamou, le nela e nao a fecha."""
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN")
    try:
        yield
    finally:
        if conn.in_transaction:
            conn.commit()                # so' houve leitura; commit so' encerra a transacao


def painel(conn, hoje: datetime.date | None = None) -> dict:
    """O Resumo e o QDOP da lista de Obras (issue #748: sairam da Carteira, que deixou de existir). O resto da antiga
    tela da diretoria (faixas do a receber, faturado do RM por mes, proximos meses, ritmo e desvio) saiu com ela; os
    reajustes esperando apostilamento por obra (#279) foram para o Resumo; a curva do previsto e do medido saiu na #802
    (sem previsto x medido em tela nenhuma): o backend so' calcula o que alguma tela mostra."""
    hoje = hoje or tempo.hoje_local()
    with _leitura_unica(conn):
        ms = _medicoes(conn)
        cache: dict = {}
        avisos = _av.listar(conn, hoje, publico="diretoria")
        # 06/11/2026: o que o RM mostra e ainda nao tem medicao lancada entra no medido da diretoria (`complemento_rm`)
        compl = complemento_rm(conn)
        no_medido = _complemento_no_medido(conn, ms, compl, cache)
        return {"hoje": hoje.isoformat(), "medido_ano": _medido_ano(ms, hoje, _complemento_na_cota(conn, compl)),
                # #279: o reajuste ja' medido das competencias sem apostilamento, por obra (bloco do Resumo de Obras)
                "reajustes_apostilamento": _reajustes_sem_apostilamento(conn),
                # #805: o prazo de pagamento de cada contratante, em dias, pela conta unica (`prazos_do_orgao`,
                # docs/adr/0007); a chave e' a sigla do contratante da lista de Obras. Contratante sem casos
                # suficientes fica fora: e' "sem previsao"
                "prazo_pagamento": prazos_do_orgao(ms, hoje),
                "obras": _obras(conn, ms, hoje, avisos, cache, no_medido, compl), "avisos": avisos}

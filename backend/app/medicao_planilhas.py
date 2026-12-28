"""Planilha/carta de medicao (issue #281; spec 2026-10-20 §2.1, passo 1; D3, D6).

Cada registro e' uma versao de `medicao_planilhas` (evento append-only, migracao 042); a 1a poe a medicao em
`planilha_gerada`, as seguintes (Rev01, Rev02...) exigem motivo. O pedido vai para `valor_protocolado_centavos`
(o "pedido" da spec) enquanto a planilha nao foi enviada; depois do envio o pedido congelado e' o da versao
enviada, e a revisao so' acrescenta a versao. So' total e periodo (D3): a planilha vai anexada.

Modulo proprio, ao lado de `medicoes.py`: o boletim, a assinatura e a lista em andamento (issues irmas) mexem la'.
"""
import datetime
import json
import logging
import re
from urllib.parse import urlsplit

from app import arquivos, auditoria, contratos, db, dinheiro, envio_reserva, espelho, leitor_planilha, medicoes, reajuste, tempo
from app.medicoes import ESTADOS_NO_MEDIDO, LOTE_AUDITORIA, _data_br, _json_dict, nome_medicao, rotulo_estado

log = logging.getLogger("app.medicao_planilhas")

# o reajuste nao entra pela planilha/carta: nasce pelo campo "Reajuste" do formulario da execucao, em prevista,
# com data-base e ciclo (decisao do dono na #276, 08/11/2026)
TIPOS = ("execucao", "projeto")
ESTADOS_REVISAO = ("planilha_gerada", "planilha_enviada")
FORA_DO_ACUMULADO = ("prevista", "cancelada", "desistida")
# #561: o acumulado anterior (congelado na versao da planilha/carta) parte da lista unica do medido e soma a planilha
# gerada: ela ocupa o numero e, no envio por fora sem registro, o orgao ja' a recebeu. O Medido da obra nao a conta.
ESTADOS_NO_ACUMULADO = (*ESTADOS_NO_MEDIDO, "planilha_gerada")


def _mes_seguinte(competencia: str) -> str:
    if competencia >= "9999-12":        # o ultimo mes do calendario, gravado antes do limite da competencia
        return competencia
    ano, mes = int(competencia[:4]), int(competencia[5:7])
    return f"{ano + mes // 12:04d}-{mes % 12 + 1:02d}"


def _mes_br(competencia: str) -> str:
    return f"{competencia[5:7]}/{competencia[:4]}"


def acumulado_anterior(conn, contrato_id: int, tipo: str, numero: int, competencia: str | None) -> int:
    """Soma das medicoes anteriores: o aprovado (atestado) de cada uma, senao o pedido (protocolado). So' os estados
    de ESTADOS_NO_ACUMULADO (#561: o medido mais a planilha gerada; prevista, cancelada e desistida nao contam).
    Na execucao, soma execucao e projeto (#995, como paineis.TIPOS_NO_MEDIDO): a carta protocolada no orgao acumula
    os dois (docs/adr/0012). A execucao anterior e' a de numero menor, como sempre. O projeto anterior e' o de
    COMPETENCIA menor que a da medicao: as duas series podem ter numeracao propria (`_sugestao`, UNIQUE por contrato,
    numero e tipo), e o numero de uma nao diz o que veio antes na outra; o projeto da mesma competencia e' parte da
    mesma medicao e nao entra. Sem competencia (ou projeto sem ela), o projeto nao entra. No projeto, so' a propria
    serie, por numero. O reajuste fica fora sempre.
    Calculado na hora em `sugestao` (Nova medicao), na conferencia do nº (api_medicoes.avisos_planilha) e em cada
    versao nova (`registrar`, `revisar`, `usar_recebida`). A versao ja' gravada guarda o seu
    `acumulado_anterior_centavos` (`versoes`, auditoria) como historico: nao se recalcula. Soma em Python: o SUM do
    SQLite e' int64 e estoura com valores que cabem um a um na coluna (mesmo motivo de paineis.saldo)."""
    if tipo == "reajuste":          # #966: a planilha/carta do reajuste atrasado nao acumula
        return 0
    if tipo == "execucao":
        serie, params = "((tipo='execucao' AND numero<?) OR (tipo='projeto' AND competencia<?))", (numero, competencia)
    else:
        serie, params = "tipo=? AND numero<?", (tipo, numero)
    return sum(r["v"] for r in conn.execute(
        "SELECT COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) AS v FROM medicoes "
        f"WHERE contrato_id=? AND {serie} AND estado IN ({','.join('?' * len(ESTADOS_NO_ACUMULADO))})",
        (contrato_id, *params, *ESTADOS_NO_ACUMULADO)))


def _anterior(conn, contrato_id: int, tipo: str, numero: int):
    """A medicao imediatamente anterior (maior numero abaixo deste), fora prevista, cancelada e desistida, com o periodo
    de agora (`periodos`: a revisao depois do envio so' o corrige na versao da planilha)."""
    r = conn.execute(
        "SELECT id, numero, competencia, periodo_inicio, periodo_fim, valor_protocolado_centavos "
        "FROM medicoes WHERE contrato_id=? AND tipo=? "
        f"AND numero<? AND estado NOT IN ({','.join('?' * len(FORA_DO_ACUMULADO))}) ORDER BY numero DESC LIMIT 1",
        (contrato_id, tipo, numero, *FORA_DO_ACUMULADO)).fetchone()
    if r is None:
        return None
    inicio, fim = periodos(conn, [r["id"]]).get(r["id"], (r["periodo_inicio"], r["periodo_fim"]))
    return {**dict(r), "periodo_inicio": inicio, "periodo_fim": fim}


def avisos(conn, contrato_id: int, tipo: str, numero: int, competencia: str, inicio: str) -> list[str]:
    """Avisos que NAO impedem a gravacao: periodo que se sobrepoe ao da medicao anterior ou pula dias depois
    dela, e competencia anterior a da medicao anterior. Anterior sem periodo registrado (historico) nao avisa
    sobre o periodo. O reajuste atrasado (#966) tem o periodo da principal: nao avisa."""
    if tipo == "reajuste":
        return []
    ant = _anterior(conn, contrato_id, tipo, numero)
    if ant is None:
        return []
    saida = []
    if ant["periodo_fim"]:
        fim_ant = datetime.date.fromisoformat(ant["periodo_fim"])
        ini = datetime.date.fromisoformat(inicio)
        if ini <= fim_ant:
            saida.append(f"O período se sobrepõe ao da {ant['numero']}ª medição, que vai até "
                         f"{_data_br(ant['periodo_fim'])}")
        elif ini > fim_ant + datetime.timedelta(days=1):
            saida.append(f"O período pula dias: a {ant['numero']}ª medição terminou em "
                         f"{_data_br(ant['periodo_fim'])} e esta começa em {_data_br(inicio)}")
    if competencia < ant["competencia"]:
        saida.append(f"Competência {_mes_br(competencia)} anterior à da {ant['numero']}ª medição "
                     f"({_mes_br(ant['competencia'])})")
    return saida


def anterior_da_tela(conn, contrato_id: int, tipo: str, numero: int) -> dict | None:
    """A medicao anterior para a Nova medicao (#925): o nº, a competencia, o periodo e o SOLICITADO dela (o valor
    pedido; o aviso de valor muito baixo compara o pedido com o pedido). Nula na primeira."""
    ant = _anterior(conn, contrato_id, tipo, numero)
    if ant is None:
        return None
    return {"medicao_id": ant["id"], "numero": ant["numero"], "competencia": ant["competencia"],
            "periodo_inicio": ant["periodo_inicio"], "periodo_fim": ant["periodo_fim"],
            "pedido_centavos": ant["valor_protocolado_centavos"]}


def periodo_sugerido(conn, contrato_id: int, tipo: str, numero: int, competencia: str) -> tuple[str, str]:
    """O periodo da Nova medicao (#925, decisao do dono de 03/12/2026): ate' o fim do mes da competencia, a partir do
    dia seguinte ao fim da medicao anterior quando esse dia cai no mes anterior a' competencia ou dentro dela (o
    periodo quebrado continua de onde parou); senao, do dia 1 (a anterior sem periodo, ou longe da competencia)."""
    inicio, fim = espelho.periodo_do_mes(competencia)
    ant = _anterior(conn, contrato_id, tipo, numero)
    if ant is None or not ant["periodo_fim"] or ant["periodo_fim"] >= datetime.date.max.isoformat():     # nao ha' dia seguinte
        return inicio, fim
    seguinte = (datetime.date.fromisoformat(ant["periodo_fim"]) + datetime.timedelta(days=1)).isoformat()
    primeiro = datetime.date.fromisoformat(inicio)
    mes_antes = (primeiro - datetime.timedelta(days=1)).replace(day=1).isoformat()
    return (seguinte if mes_antes <= seguinte <= fim else inicio), fim


def avisos_da_tela(conn, contrato_id: int, tipo: str, numero: int, competencia: str, inicio: str,
                   fim: str | None, hoje: datetime.date | None = None) -> dict:
    """O que a Nova medicao avisa enquanto a pessoa preenche (#925), sem impedir a gravacao (as recusas continuam em
    `conferir_registro`): os avisos de periodo (`avisos`) e o fim do periodo depois de hoje e depois do prazo de
    execucao do contrato; o nº que ja' existe (o registro o recusa: a tela avisa antes, com o link); a prevista desse
    nº que era de outra competencia (o registro a usa na competencia escolhida); a situacao da obra (suspensa, em
    encerramento, encerrada ou rescindida; o registro continua liberado) e a medicao anterior."""
    hoje = hoje or tempo.hoje_local()
    saida = avisos(conn, contrato_id, tipo, numero, competencia, inicio)
    c = contratos.vigente(conn, contrato_id)
    prazo = (c["execucao_fim_vigente"] or "")[:10] or None
    if fim and fim > hoje.isoformat():
        saida.append(f"O período termina em {_data_br(fim)}, depois de hoje")
    if fim and prazo and fim > prazo:
        saida.append(f"O período ultrapassa o prazo de execução do contrato, {_data_br(prazo)}")
    ja = conn.execute("SELECT id, estado, competencia FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=?",
                      (contrato_id, numero, tipo)).fetchone()
    existente = prevista = None
    if ja is not None and ja["estado"] != "prevista":
        existente = {"medicao_id": ja["id"], "estado": ja["estado"], "rotulo": rotulo_estado(ja["estado"])}
    elif ja is not None and ja["competencia"] and ja["competencia"] != competencia:
        prevista = {"medicao_id": ja["id"], "numero": numero, "competencia": ja["competencia"]}
    cab = contratos.cabecalho(conn, contrato_id, hoje)
    situacao = cab["status"] if cab["status"] in ("suspenso", "em_encerramento", "encerrado", "rescindido") else None
    return {"avisos": saida, "numero_existente": existente, "prevista_de_outra_competencia": prevista,
            "obra": {"situacao": situacao, "desde": cab["status_desde"] if situacao else None},
            "prazo_execucao": prazo, "anterior": anterior_da_tela(conn, contrato_id, tipo, numero)}


def _saldo(conn, contrato_id: int, tipo: str, acumulado: int, pedido: int | None) -> dict:
    """saldo = vigente − acumulado anterior (e − pedido, no `saldo_apos_pedido`). O acumulado conta as medicoes
    anteriores pela lista do medido de paineis.saldo mais a planilha gerada (#561, ESTADOS_NO_ACUMULADO; spec §2.1
    passo 1, "soma dos aprovados, senao pedidos").
    So' a execucao tem saldo contra o valor do contrato; no projeto, os saldos sao nulos. O acumulado da execucao
    soma execucao e projeto anteriores (#995, `acumulado_anterior`): e' o que vai ao orgao na planilha/carta, e o
    projeto sai do saldo como no saldo da obra (paineis.saldo, #742, docs/adr/0012)."""
    c = contratos.vigente(conn, contrato_id)
    vigente = c["valor_vigente_centavos"]
    # a base do saldo e' a da execucao, como a do painel (#262, paineis.saldo): o aditivo de reajuste nao entra
    base = c["valor_vigente_execucao_centavos"]
    if tipo != "execucao":
        return {"vigente_centavos": vigente, "acumulado_anterior_centavos": acumulado,
                "saldo_centavos": None, "saldo_apos_pedido_centavos": None}
    return {"vigente_centavos": vigente, "acumulado_anterior_centavos": acumulado,
            "saldo_centavos": base - acumulado,
            "saldo_apos_pedido_centavos": None if pedido is None else base - acumulado - pedido}


def tipo_da_ultima(conn, contrato_id: int) -> str:
    """Issue #567: o tipo da ultima medicao de execucao ou projeto da obra (competencia mais recente; na mesma, a
    execucao), fora prevista, cancelada e desistida. O reajuste nao conta: acompanha o numero da execucao e sai
    depois dela (como em medicoes, #154), e pre-seleciona-lo trocaria a serie da proxima medicao. Sem medicao:
    execucao."""
    r = conn.execute(
        "SELECT tipo FROM medicoes WHERE contrato_id=? AND tipo IN ('execucao','projeto') "
        f"AND estado NOT IN ({','.join('?' * len(FORA_DO_ACUMULADO))}) "
        "ORDER BY competencia DESC, tipo='execucao' DESC, numero DESC, id DESC LIMIT 1",
        (contrato_id, *FORA_DO_ACUMULADO)).fetchone()
    return r["tipo"] if r is not None else "execucao"


def sugestao(conn, contrato_id: int, tipo: str | None = None, competencia: str | None = None, nova: bool = False) -> dict:
    """Nº (ultimo + 1; o do orgao tambem, onde ja' difere, D6), competencia (a da 1a prevista, senao o mes
    seguinte ao da ultima, senao o mes corrente), periodo (`periodo_sugerido`: do dia seguinte ao fim da anterior),
    a medicao anterior (`anterior_da_tela`), acumulado, saldo e os documentos complementares da abertura (#952).
    Sem tipo, o da ultima medicao da obra (issue #567: a obra so' de projeto sugere a proxima de projeto). Tudo de
    um retrato so' (db.leitura): uma medicao gravada no meio nao mistura o nº de depois com a competencia de antes.
    `competencia` (#925): a escolhida pela pessoa no lugar da sugerida (o nº continua o sugerido). `nova`: o lancamento a'
    mao cria a medicao, e a prevista que ja' existe seria recusada: a sugestao e' a seguinte a ela."""
    from app import cartas_medicao, planilha_envio      # import local: os dois importam este modulo
    with db.leitura(conn):
        s = _sugestao(conn, contrato_id, tipo_da_ultima(conn, contrato_id) if tipo is None else tipo, competencia, nova)
        # #952: os documentos complementares que a abertura oferece para este tipo
        return {**s, "documentos": planilha_envio.documentos_da_abertura(conn, contrato_id, s["tipo"]),
                "limite_do_email": planilha_envio.limite_do_email(conn, contrato_id),
                **cartas_medicao.na_abertura(conn, contrato_id)}


def _sugestao(conn, contrato_id: int, tipo: str, escolhida: str | None = None, nova: bool = False) -> dict:
    # a prevista com baixa nao e' a proxima: a obra nao mediu naquela competencia (medicoes.SQL_COM_BAIXA)
    previstas = conn.execute(
        "SELECT numero, competencia FROM medicoes WHERE contrato_id=? AND tipo=? AND estado='prevista' "
        f"AND NOT ({medicoes.SQL_COM_BAIXA}) ORDER BY competencia, numero", (contrato_id, tipo)).fetchall()
    prevista = previstas[0] if previstas and not nova else None
    ultima = conn.execute(
        "SELECT numero, competencia, numero_orgao FROM medicoes WHERE contrato_id=? AND tipo=? "
        f"AND estado NOT IN ({','.join('?' * len(FORA_DO_ACUMULADO))}) ORDER BY numero DESC LIMIT 1",
        (contrato_id, tipo, *FORA_DO_ACUMULADO)).fetchone()
    # o numero conta tambem as canceladas/desistidas: (contrato, numero, tipo) e' UNIQUE, e sugerir o nº de uma
    # cancelada levaria a uma gravacao recusada
    maior = conn.execute("SELECT MAX(numero) FROM medicoes WHERE contrato_id=? AND tipo=?",
                         (contrato_id, tipo)).fetchone()[0] or 0
    if prevista is not None:
        numero, competencia = prevista["numero"], prevista["competencia"]
    elif ultima is not None or previstas:
        numero, competencia = maior + 1, _mes_seguinte(max(r["competencia"] for r in (ultima, *previstas) if r is not None))
    else:
        numero, competencia = maior + 1, tempo.hoje_local().isoformat()[:7]
    competencia = escolhida or competencia
    numero_orgao = None
    if ultima is not None and ultima["numero_orgao"] is not None and numero > ultima["numero"]:
        numero_orgao = ultima["numero_orgao"] + (numero - ultima["numero"])
    inicio, fim = periodo_sugerido(conn, contrato_id, tipo, numero, competencia)
    acumulado = acumulado_anterior(conn, contrato_id, tipo, numero, competencia)
    return {"tipo": tipo, "numero": numero, "numero_orgao": numero_orgao, "competencia": competencia,
            "periodo_inicio": inicio, "periodo_fim": fim, "anterior": anterior_da_tela(conn, contrato_id, tipo, numero),
            **_saldo(conn, contrato_id, tipo, acumulado, None)}


def para_o_leitor(conn, contrato_id: int, numero: int, no_orgao: int | None, competencia: str | None) -> dict:
    """O que o leitor da planilha (`leitor_planilha.ler_com_limite`) precisa alem do nosso nº, onde o da medicao no orgao e'
    outro: ele e o que separa a planilha dela da de outra da obra que no orgao tem o NOSSO nº."""
    if no_orgao in (None, numero):
        return {}
    r = conn.execute("SELECT numero, tipo, competencia FROM medicoes WHERE contrato_id=? AND numero_orgao=? AND numero<>? "
                     "AND tipo<>'reajuste' ORDER BY competencia DESC, id DESC LIMIT 1", (contrato_id, numero, numero)).fetchone()
    outra = r and f"{medicoes.titulo(r).replace('Medição', 'medição')} ({_mes_br(r['competencia'])})"
    return {"no_orgao": no_orgao, "desta": leitor_planilha.Desta(competencia, outra)}


def _conferir_periodo(inicio: str, fim: str) -> None:
    for d, rotulo in ((inicio, "O início do período"), (fim, "O fim do período")):
        tempo.conferir_data_digitada(datetime.date.fromisoformat(d), rotulo, futura=True)
    if inicio > fim:
        raise ValueError("Período inválido: o início é depois do fim")


def _gravar_versao(conn, usuario_id: int, medicao_id: int, versao: int, dados: dict, acumulado: int,
                   anexos: dict, motivo: str | None) -> int:
    cur = conn.execute(
        "INSERT INTO medicao_planilhas (medicao_id, versao, periodo_inicio, periodo_fim, valor_pedido_centavos, "
        "acumulado_anterior_centavos, arquivo, sha256, arquivo_planilha, sha256_planilha, origem, usuario_id, motivo) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,'manual',?,?)",
        (medicao_id, versao, dados["periodo_inicio"], dados["periodo_fim"], dados["valor_centavos"], acumulado,
         anexos["arquivo"], anexos["sha256"], anexos["arquivo_planilha"], anexos["sha256_planilha"], usuario_id,
         motivo))
    return cur.lastrowid


def _evento(dados: dict, versao: int, pid: int, acumulado: int, anexos: dict, avisos_: list[str]) -> dict:
    return {"versao": versao, "planilha_id": pid, "periodo_inicio": dados["periodo_inicio"],
            "periodo_fim": dados["periodo_fim"], "valor_pedido_centavos": dados["valor_centavos"],
            "acumulado_anterior_centavos": acumulado, "sha256": anexos["sha256"],
            "sha256_planilha": anexos["sha256_planilha"], "avisos": avisos_}


def conferir_registro(conn, contrato_id: int, dados: dict):
    """Recusas da 1a versao (ValueError), sem gravar nada: a rota chama ANTES de gravar os anexos, para a recusa
    nao deixar arquivo sem registro, e `registrar` chama de novo dentro da transacao. Devolve a medicao que ja'
    existe com o mesmo nº e tipo (so' pode ser uma prevista), ou None, e o reajuste conferido (`_conferir_reajuste`)."""
    numero, tipo, competencia = dados["numero"], dados["tipo"], dados["competencia"]
    if tipo not in TIPOS:
        raise ValueError("A planilha/carta é de medição de execução ou de projeto")
    _conferir_periodo(dados["periodo_inicio"], dados["periodo_fim"])
    medicoes.conferir_sinal(tipo, dados["valor_centavos"])      # issue #589: so' o reajuste que acompanha tem sinal
    c = contratos.vigente(conn, contrato_id)
    inicio_contrato = c.get("execucao_inicio") or c.get("vigencia_inicio")
    if inicio_contrato and competencia < inicio_contrato[:7]:
        raise ValueError(f"Competência {_mes_br(competencia)} é anterior ao início do contrato "
                         f"({_mes_br(inicio_contrato[:7])})")
    ja = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=?",
                      (contrato_id, numero, tipo)).fetchone()
    if ja is not None and ja["estado"] != "prevista":
        # so' orienta a revisao onde ela e' aceita (revisor, rodada 1)
        dica = ": para corrigir a planilha/carta, registre uma revisão" if ja["estado"] in ESTADOS_REVISAO else ""
        raise ValueError(f"{nome_medicao(numero, tipo)} já existe neste contrato e está "
                         f"{rotulo_estado(ja['estado'])}{dica}")
    return ja, _conferir_reajuste(conn, contrato_id, dados)


def execucao_do_mesmo_numero(conn, contrato_id: int, numero: int, competencia: str):
    """Issue #951: a medicao de execucao ativa (fora cancelada e desistida) de mesmo nº e competencia, ou None. Com
    ela, o reajuste desse nº e' o par dela (`medicoes._par_do_boletim`, `notas_envio`): o projeto de mesmo nº nao o
    grava nem o congela."""
    return conn.execute("SELECT id FROM medicoes WHERE contrato_id=? AND numero=? AND tipo='execucao' AND competencia=? "
                        "AND estado NOT IN ('cancelada','desistida')", (contrato_id, numero, competencia)).fetchone()


def reajuste_do_numero(conn, contrato_id: int, numero: int, competencia: str, tipo: str = "execucao"):
    """Issue #276: a medicao de reajuste de mesmo nº que a planilha/carta completaria. Devolve a prevista da mesma
    competencia (sem pedido do espelho) ou None quando nao existe; a que nao recebe o reajuste (outro estado, outra
    competencia, pedido do espelho, pedido congelado no envio de uma planilha/carta) e' recusada (ValueError, com o
    motivo). Issue #951: na planilha/carta de projeto, a execucao de mesmo nº e competencia tambem recusa. Issue #959:
    o reajuste de mesmo nº que acompanha outra execucao ou projeto, em outra competencia, nao e' este
    (`medicoes.reajuste_da_chave`)."""
    nome = nome_medicao(numero, "reajuste")
    minusculo = f"{nome[0].lower()}{nome[1:]}"
    if tipo == "projeto" and execucao_do_mesmo_numero(conn, contrato_id, numero, competencia) is not None:
        raise ValueError(f"A {minusculo} acompanha a medição {numero} de execução: deixe o reajuste em branco")
    r = medicoes.reajuste_da_chave(conn, contrato_id, numero, competencia, tipo)
    if r is None:
        return None
    if r["estado"] != "prevista":
        raise ValueError(f"{nome} já existe neste contrato e está {rotulo_estado(r['estado'])}")
    if r["competencia"] != competencia:
        raise ValueError(f"{nome} já existe neste contrato com a competência {_mes_br(r['competencia'])}")
    if r["valor_protocolado_origem"] == "espelho":
        raise ValueError(f"O pedido da {minusculo} vem do espelho: deixe o reajuste em branco")
    if r["planilha_enviada_em"]:
        raise ValueError(f"O pedido da {minusculo} congelou no envio da planilha/carta: deixe o reajuste em branco")
    return r


def _conferir_reajuste(conn, contrato_id: int, dados: dict):
    """Issue #276 (decisao do dono, 08/11/2026): com o campo "Reajuste" preenchido, a planilha/carta faz nascer a
    medicao de reajuste de mesmo nº e competencia, em `prevista`, com o pedido, a data-base e o ciclo. Issue #951
    (P01, 05/12/2026): vale para a de execucao e para a de projeto. Ja' existindo a prevista de reajuste desse nº
    (`reajuste_do_numero`), ela recebe os valores; sem data-base escolhida, vale a que ela ja' tem. Devolve
    (data-base, ciclo, medicao de reajuste existente ou None); sem o campo, None."""
    if dados.get("reajuste_centavos") is None:
        if dados.get("reajuste_data_base"):
            raise ValueError("Informe o valor do reajuste ou deixe a data-base em branco")
        return None
    numero, competencia = dados["numero"], dados["competencia"]
    if dados["tipo"] not in TIPOS:
        raise ValueError("O reajuste acompanha só a planilha/carta de execução ou de projeto")
    r = reajuste_do_numero(conn, contrato_id, numero, competencia, dados["tipo"])
    escolhida = dados.get("reajuste_data_base") or (r["data_base_mes"] if r is not None else None)
    base, ciclo = reajuste.base_e_ciclo_da_medicao(conn, contrato_id, competencia, escolhida, numero)
    calculado = calculado_do_reajuste(conn, contrato_id, competencia, numero, base)
    # #1078: o calculado nao entra sozinho no campo; o valor diferente dele pede a justificativa, que a auditoria grava
    if calculado is not None and calculado != dados["reajuste_centavos"] and \
            len((dados.get("reajuste_justificativa") or "").strip()) < reajuste.MIN_JUSTIFICATIVA:
        raise ValueError(f"O reajuste difere do calculado ({dinheiro.format_brl(calculado)}): escreva a justificativa, "
                         f"com {reajuste.MIN_JUSTIFICATIVA} caracteres ou mais")
    return base, ciclo, r, calculado


def calculado_do_reajuste(conn, contrato_id: int, competencia: str, numero: int, base: str | None) -> int | None:
    """#1078: o reajuste calculado para a data-base (a sugestao da tela, `reajuste.sugestao_da_medicao`), ou None."""
    s = reajuste.sugestao_da_medicao(conn, contrato_id, competencia, numero)
    return next((b["valor_centavos"] for b in s["bases"] if b["data_base_mes"] == base), None)


REAJUSTE_JUSTIFICADO = "medicao.reajuste_justificado"
CAMPOS_REAJUSTE = ("valor_protocolado_centavos", "valor_protocolado_origem", "data_base_mes", "ciclo")


def _gravar_reajuste(conn, usuario_id: int, contrato_id: int, dados: dict, conferido) -> int | None:
    """Issue #276: cria (ou completa a prevista de) a medicao de reajuste que acompanha a planilha/carta, com
    auditoria. Devolve o id dela, ou None sem o campo."""
    if conferido is None:
        return None
    base, ciclo, ja, calculado = conferido
    numero, competencia, valor = dados["numero"], dados["competencia"], dados["reajuste_centavos"]
    if ja is None:
        rid = medicoes.criar(conn, usuario_id, {"contrato_id": contrato_id, "numero": numero, "tipo": "reajuste",
                                                "competencia": competencia, "valor_centavos": valor,
                                                "data_base_mes": base, "ciclo": ciclo})
        _justificativa_do_reajuste(conn, usuario_id, rid, dados, calculado)
        return rid
    rid, antes = ja["id"], {k: ja[k] for k in CAMPOS_REAJUSTE}
    cur = conn.execute(
        "UPDATE medicoes SET valor_protocolado_centavos=?, valor_protocolado_origem='manual', data_base_mes=?, "
        "ciclo=? WHERE id=? AND estado='prevista' AND COALESCE(valor_protocolado_origem, '') <> 'espelho'",
        (valor, base, ciclo, rid))
    db.exigir_uma_linha(cur, "Estado da medição de reajuste mudou concorrentemente; tente novamente")
    auditoria.registrar(conn, usuario_id, "medicao.reajuste_da_planilha", "medicao", rid, antes, {
        "valor_protocolado_centavos": valor, "valor_protocolado_origem": "manual", "data_base_mes": base,
        "ciclo": ciclo})
    _justificativa_do_reajuste(conn, usuario_id, rid, dados, calculado)
    return rid


def _justificativa_do_reajuste(conn, usuario_id: int, rid: int, dados: dict, calculado: int | None) -> None:
    """#1078: o reajuste registrado diferente do calculado grava o calculado e a justificativa de quem digitou."""
    if calculado is None or calculado == dados["reajuste_centavos"]:
        return
    auditoria.registrar(conn, usuario_id, REAJUSTE_JUSTIFICADO, "medicao", rid, None, {
        "valor_protocolado_centavos": dados["reajuste_centavos"], "calculado_centavos": calculado,
        "justificativa": (dados.get("reajuste_justificativa") or "").strip()})


class RevisaoMaisNova(ValueError):
    """Outra versao entrou depois da que a pessoa tinha na tela. Avisa e espera ela confirmar (`versao_vista` passa a ser a
    nova): a versao dela tomaria o lugar da outra sem ninguem saber."""
    def __init__(self, conn, r):
        quem = "chegou na resposta do órgão" if r["id"] in {x[0] for x in conn.execute(
            "SELECT planilha_id FROM medicao_resposta_planilhas WHERE medicao_id=?", (r["medicao_id"],))} else \
            f"foi registrada{' por ' + r['usuario'] if r['usuario'] else ''}"
        super().__init__(f"A versão {r['versao']} {quem} em {tempo.para_local(datetime.datetime.fromisoformat(r['criado_em'])):%d/%m/%Y, às %H:%M}, "
                         f"com {dinheiro.format_brl(r['valor_pedido_centavos'])}, depois de esta página abrir. Confira antes: "
                         "a sua entra no lugar dela")
        self.versao = r["versao"]

    def detalhe(self) -> dict:
        return {"codigo": "REVISAO_MAIS_NOVA", "mensagem": str(self), "versao": self.versao}


def conferir_revisao(conn, medicao_id: int, dados: dict):
    """Recusas da revisao (ValueError), sem gravar nada; mesmo uso de `conferir_registro`. Devolve a medicao."""
    if not (dados.get("motivo") or "").strip():
        raise ValueError("Informe o motivo da revisão da planilha/carta")
    _conferir_periodo(dados["periodo_inicio"], dados["periodo_fim"])
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m["estado"] not in ESTADOS_REVISAO:
        raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: "
                         "a planilha/carta só se revisa antes do boletim do órgão")
    if conn.execute("SELECT 1 FROM medicao_planilhas WHERE medicao_id=?", (medicao_id,)).fetchone() is None:
        raise ValueError("Esta medição não tem planilha/carta registrada para revisar")
    if (vista := dados.get("versao_vista")) is not None and (nova := conn.execute(
            "SELECT p.*, u.nome AS usuario FROM medicao_planilhas p LEFT JOIN usuarios u ON u.id=p.usuario_id "
            "WHERE p.medicao_id=? AND p.versao>? ORDER BY p.versao DESC LIMIT 1", (medicao_id, vista)).fetchone()) is not None:
        raise RevisaoMaisNova(conn, nova)
    return m


CAMPOS_MEDICAO = ("estado", "competencia", "valor_protocolado_centavos", "valor_protocolado_origem",
                  "periodo_inicio", "periodo_fim", "numero_orgao")


def registrar(conn, usuario_id: int, contrato_id: int, dados: dict, anexos: dict) -> dict:
    """1a versao: cria a medicao (ou promove a prevista do mesmo nº e tipo) em `planilha_gerada`, com periodo,
    pedido e nº do orgao. Devolve a medicao, a versao, o acumulado, o saldo e os avisos de periodo."""
    numero, tipo, competencia = dados["numero"], dados["tipo"], dados["competencia"]
    with db.mutacao(conn):
        ja, conferido = conferir_registro(conn, contrato_id, dados)
        avisos_ = avisos(conn, contrato_id, tipo, numero, competencia, dados["periodo_inicio"])
        acumulado = acumulado_anterior(conn, contrato_id, tipo, numero, competencia)
        valores = (competencia, dados["valor_centavos"], dados["periodo_inicio"], dados["periodo_fim"],
                   dados.get("numero_orgao"))
        if ja is None:
            cur = conn.execute(
                "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                "valor_protocolado_origem, periodo_inicio, periodo_fim, numero_orgao) "
                "VALUES (?,?,?,?,'planilha_gerada',?,'manual',?,?,?)", (contrato_id, numero, tipo, *valores))
            mid, antes = cur.lastrowid, None
        else:
            mid, antes = ja["id"], {k: ja[k] for k in CAMPOS_MEDICAO}
            cur = conn.execute(
                "UPDATE medicoes SET estado='planilha_gerada', competencia=?, valor_protocolado_centavos=?, "
                # COALESCE: sem nº do orgao no formulario, o que a prevista ja' tinha fica
                "valor_protocolado_origem='manual', periodo_inicio=?, periodo_fim=?, "
                "numero_orgao=COALESCE(?, numero_orgao) WHERE id=? AND estado='prevista'", (*valores, mid))
            db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
        numero_orgao = conn.execute("SELECT numero_orgao FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
        pid = _gravar_versao(conn, usuario_id, mid, 1, dados, acumulado, anexos, None)
        auditoria.registrar(conn, usuario_id, "medicao.planilha", "medicao", mid, antes, {
            "estado": "planilha_gerada", "numero": numero, "tipo": tipo, "competencia": competencia,
            "numero_orgao": numero_orgao, **_evento(dados, 1, pid, acumulado, anexos, avisos_)})
        saldo = _saldo(conn, contrato_id, tipo, acumulado, dados["valor_centavos"])
        reajuste_id = _gravar_reajuste(conn, usuario_id, contrato_id, dados, conferido)
    return {"medicao_id": mid, "versao": 1, "estado": "planilha_gerada", "avisos": avisos_,
            "reajuste_medicao_id": reajuste_id, **saldo}


def revisar(conn, usuario_id: int, medicao_id: int, dados: dict, anexos: dict) -> dict:
    """Revisao (Rev01, Rev02...): versao nova com motivo. Antes do envio, o pedido e o periodo da medicao passam a
    ser os da revisao; depois do envio ficam os da versao enviada (o pedido congela no envio, spec §2.1)."""
    motivo = (dados.get("motivo") or "").strip()
    with db.mutacao(conn):
        m = conferir_revisao(conn, medicao_id, dados)
        vigente = conn.execute(
            "SELECT versao, valor_pedido_centavos, periodo_inicio, periodo_fim, sha256, sha256_planilha "
            "FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao DESC LIMIT 1", (medicao_id,)).fetchone()
        # dois cliques em "revisar" nao viram duas versoes iguais (revisor e gate Sol, rodada 1). #954 (parte D): sem
        # o oficio (a carta e' montada no passo), a revisao igual a' versao ja' enviada ou recebida vale: ela troca a
        # carta (a da versao enviada nao muda mais) ou devolve ao orgao, com a carta, a planilha que ele mandou
        from app import planilha_envio
        if (vigente["valor_pedido_centavos"], vigente["periodo_inicio"], vigente["periodo_fim"], vigente["sha256"],
                vigente["sha256_planilha"]) == (dados["valor_centavos"], dados["periodo_inicio"], dados["periodo_fim"],
                                                 anexos["sha256"], anexos["sha256_planilha"]) and not (
                anexos["sha256"] is None and vigente["versao"] <= planilha_envio._ultima_enviada(conn, dict(m))):
            raise ValueError(f"Esta revisão é igual à versão {vigente['versao']} já registrada")
        versao = vigente["versao"] + 1
        avisos_ = avisos(conn, m["contrato_id"], m["tipo"], m["numero"], m["competencia"], dados["periodo_inicio"])
        acumulado = acumulado_anterior(conn, m["contrato_id"], m["tipo"], m["numero"], m["competencia"])
        antes = None
        if m["estado"] == "planilha_gerada":
            antes = {k: m[k] for k in ("valor_protocolado_centavos", "periodo_inicio", "periodo_fim")}
            cur = conn.execute(
                "UPDATE medicoes SET valor_protocolado_centavos=?, valor_protocolado_origem='manual', "
                "periodo_inicio=?, periodo_fim=? WHERE id=? AND estado='planilha_gerada'",
                (dados["valor_centavos"], dados["periodo_inicio"], dados["periodo_fim"], medicao_id))
            db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
        pid = _gravar_versao(conn, usuario_id, medicao_id, versao, dados, acumulado, anexos, motivo)
        auditoria.registrar(conn, usuario_id, "medicao.planilha", "medicao", medicao_id, antes,
                            {"motivo": motivo, **_evento(dados, versao, pid, acumulado, anexos, avisos_)})
        # o pedido do saldo e' o que FICOU na medicao: depois do envio a revisao nao o troca (gate Sol, rodada 1)
        pedido = dados["valor_centavos"] if m["estado"] == "planilha_gerada" else m["valor_protocolado_centavos"]
        saldo = _saldo(conn, m["contrato_id"], m["tipo"], acumulado, pedido)
    return {"medicao_id": medicao_id, "versao": versao, "estado": m["estado"], "avisos": avisos_, **saldo}


# --- issue #966: o reajuste atrasado, com planilha/carta e envio proprios -------------------------------------------

REAJUSTE_ATRASADO = "medicao.reajuste_atrasado"


def com_planilha_propria(conn, m: dict) -> bool:
    """O reajuste atrasado (#966): a medicao de reajuste com planilha/carta propria (versao registrada). Ela tem o
    passo "Planilha e carta", a carta do reajuste e o envio num e-mail so' dela."""
    return m["tipo"] == "reajuste" and conn.execute(
        "SELECT 1 FROM medicao_planilhas WHERE medicao_id=? LIMIT 1", (m["id"],)).fetchone() is not None


def _principal_saiu(p: dict) -> bool:
    """A planilha/carta da principal ja' saiu (pelo sistema ou por fora), ou ela ja' passou do passo."""
    return bool(p["planilha_enviada_em"]) or p["estado"] not in ("prevista", "planilha_gerada")


def _reajuste_foi_na_carta(conn, p: dict) -> bool:
    """A planilha/carta ja' enviada da principal levou o reajuste: a carta do reajuste (ou a junta) ou a planilha de
    reajuste anexada a uma versao que saiu. Esse reajuste nao e' atrasado (segunda revisao da #966)."""
    from app import planilha_envio
    ultima = planilha_envio._ultima_enviada(conn, p)
    if not ultima:      # a principal que passou do passo sem envio gravado (carga do historico): todas as versoes
        ultima = conn.execute("SELECT COALESCE(MAX(versao), 0) FROM medicao_planilhas WHERE medicao_id=?",
                              (p["id"],)).fetchone()[0]
    return ultima > 0 and conn.execute(
        "SELECT 1 FROM medicao_cartas mc JOIN medicao_planilhas v ON v.id=mc.planilha_id WHERE mc.medicao_id=:m "
        "AND mc.papel IN ('reajuste','medicao_reajuste') AND v.versao<=:u AND v.versao NOT IN (SELECT value FROM json_each(:d)) "
        "UNION ALL SELECT 1 FROM medicao_planilha_arquivos a JOIN medicao_planilhas v ON v.id=a.planilha_id "
        "WHERE a.medicao_id=:m AND a.tipo IN ('reajuste_xlsx','reajuste_pdf','reajuste_carta') AND v.versao<=:u "
        "AND v.versao NOT IN (SELECT value FROM json_each(:d)) LIMIT 1",
        {"m": p["id"], "u": ultima, "d": json.dumps(sorted(descartadas(conn, p["id"])))}).fetchone() is not None


def com_passo_da_planilha(conn, p: dict) -> bool:
    """A medicao `p` tem o passo "Planilha e carta" (fora da MT-PAR, da SES, das prefeituras e da obra que o cadastro
    tirou do passo; sem a regra de espelho ativa, so' a que passou pela planilha). A mesma leitura dos passos que a
    pagina mostra: onde a tela oferece o reajuste sem planilha, o servidor o aceita."""
    return 1 in medicoes.passos_das_medicoes(conn)(p)


def conferir_reajuste_atrasado(conn, principal_id: int, dados: dict) -> tuple[dict, dict | None, str | None,
                                                                                int | None]:
    """Issue #966 (decisao do dono de 16/12/2026: carta e envio pelo sistema): o reajuste de uma medicao cuja
    planilha/carta ja' saiu sem ele (o da 1a e o da 2a dos Terminais BRT, o da 29a do Leblon) ganha planilha/carta
    propria, com a carta do reajuste e o e-mail so' dele. Recusas sem gravar nada (ValueError). Devolve (principal,
    reajuste existente ou None, data-base, ciclo). O reajuste e' o da principal: mesmo nº e competencia
    (`medicoes.reajuste_da_chave`, #959); a prevista dele recebe a planilha, e o que ja' congelou, ja' tem planilha ou
    ja' passou do espelho e' recusado.

    Issue #1073: na obra sem o passo "Planilha e carta" (MT-PAR: a carta e' a da nota), o reajuste atrasado nao tem
    planilha: e' a medicao de reajuste da principal, prevista com o pedido, a data-base e o ciclo, que forma o par
    com ela (#625). Dali seguem o boletim, o espelho, a nota e o protocolo dela (a nota "a' parte" do RM se liga)."""
    p = conn.execute("SELECT * FROM medicoes WHERE id=?", (principal_id,)).fetchone()
    if p is None:
        raise ValueError("Medição não encontrada")
    p = dict(p)
    nome = nome_medicao(p["numero"], p["tipo"])
    if p["tipo"] not in TIPOS:
        raise ValueError("O reajuste atrasado parte da medição de execução ou de projeto")
    if p["estado"] in ("cancelada", "desistida"):
        raise ValueError(f"{nome} está {rotulo_estado(p['estado'])}")
    if p["tipo"] == "projeto" and execucao_do_mesmo_numero(conn, p["contrato_id"], p["numero"], p["competencia"]):
        raise ValueError(f"O reajuste da medição {p['numero']} acompanha a de execução: registre-o por ela")
    com_planilha = com_passo_da_planilha(conn, p)
    if com_planilha and _reajuste_foi_na_carta(conn, p):
        raise ValueError(f"O reajuste da medição {p['numero']} já foi ao órgão com a planilha/carta dela")
    if not _principal_saiu(p):
        if not com_planilha:
            raise ValueError(f"{nome} ainda está {rotulo_estado(p['estado'])}: o reajuste entra junto dela, no "
                             "espelho")
        raise ValueError(f"A planilha/carta da {nome[0].lower()}{nome[1:]} ainda não foi enviada: o reajuste vai "
                         "junto dela, no campo Reajuste da planilha/carta")
    if dados.get("valor_centavos") is None:
        raise ValueError("Informe o valor do reajuste")
    if dados["valor_centavos"] < 0:      # a versao da planilha/carta guarda pedido >= 0 (CHECK da tabela)
        # com planilha, a versao guarda pedido >= 0 (CHECK); sem ela, o negativo nao anda depois da nota da principal
        # (o espelho do sistema e o feito fora recusam o reajuste negativo sozinho): segunda revisao da #1073
        raise ValueError("O reajuste negativo não entra depois da medição: ele é abatido no espelho dela")
    r = medicoes.reajuste_da_chave(conn, p["contrato_id"], p["numero"], p["competencia"], p["tipo"])
    nome_r = nome_medicao(p["numero"], "reajuste")
    if r is not None:
        r = dict(r)
        if r["competencia"] != p["competencia"]:
            raise ValueError(f"{nome_r} já existe neste contrato com a competência {_mes_br(r['competencia'])}")
        if r["estado"] != "prevista" or com_planilha_propria(conn, r):
            raise ValueError(f"{nome_r} já está {rotulo_estado(r['estado'])}" + (
                " com planilha/carta própria" if r["estado"] == "prevista" else ""))
        if r["planilha_enviada_em"]:
            raise ValueError(f"O pedido da {nome_r[0].lower()}{nome_r[1:]} congelou no envio da planilha/carta da "
                             "medição: ele já foi ao órgão")
        if r["valor_protocolado_origem"] == "espelho":
            raise ValueError(f"O pedido da {nome_r[0].lower()}{nome_r[1:]} vem do espelho")
    escolhida = dados.get("data_base_mes") or (r["data_base_mes"] if r is not None else None)
    base, ciclo = reajuste.base_e_ciclo_da_medicao(conn, p["contrato_id"], p["competencia"], escolhida, p["numero"])
    return p, r, base, ciclo


def periodos(conn, medicao_ids: list[int]) -> dict[int, tuple[str, str]]:
    """{medicao: (inicio, fim)}: o periodo da ultima versao da planilha dela (o da medicao congela no envio, e a revisao
    que o corrige so' o tem na versao); sem versao, o gravado na medicao. O reajuste que foi na planilha da principal nao
    tem periodo proprio: e' o dela. O registrado depois (`registrar_reajuste_atrasado`) leva o da principal daquele dia, e
    acompanha a revisao que a corrige; o periodo que a principal nunca teve e' do reajuste, e fica. Sem nenhum, a medicao
    fica de fora. O espelho e a carta da nota dizem este periodo: a medicao pode cobrir mais de um mes."""
    out: dict[int, tuple[str, str]] = {}
    principal: dict[int, int] = {}
    for i in range(0, len(medicao_ids), 500):
        lote = medicao_ids[i:i + 500]
        for r in conn.execute(
                "SELECT m.*, p.periodo_inicio AS p_ini, p.periodo_fim AS p_fim "
                "FROM medicoes m LEFT JOIN medicao_planilhas p ON p.medicao_id=m.id AND p.versao=(SELECT MAX(versao) "
                f"FROM medicao_planilhas WHERE medicao_id=m.id) WHERE m.id IN ({','.join('?' * len(lote))})", lote):
            if r["p_ini"] and r["p_fim"]:
                out[r["id"]] = (r["p_ini"], r["p_fim"])
            elif r["periodo_inicio"] and r["periodo_fim"]:
                out[r["id"]] = (r["periodo_inicio"], r["periodo_fim"])
            if r["tipo"] == "reajuste" and (par := medicoes.outra_metade(conn, r)) is not None and (
                    r["id"] not in out or _ja_foi_o_periodo(conn, par["id"], out[r["id"]])):
                principal[r["id"]] = par["id"]
    das_principais = periodos(conn, sorted(set(principal.values()))) if principal else {}
    return out | {rid: das_principais[pid] for rid, pid in principal.items() if pid in das_principais}


def _ja_foi_o_periodo(conn, medicao_id: int, periodo: tuple[str, str]) -> bool:
    """Alguma versao da planilha da medicao teve este periodo."""
    return conn.execute("SELECT 1 FROM medicao_planilhas WHERE medicao_id=? AND periodo_inicio=? AND periodo_fim=? LIMIT 1",
                        (medicao_id, *periodo)).fetchone() is not None


def _periodo_da_principal(conn, p: dict) -> tuple[str, str]:
    """O da principal (`periodos`), ou o mes dela."""
    return periodos(conn, [p["id"]]).get(p["id"]) or espelho.periodo_do_mes(p["competencia"])


def registrar_reajuste_atrasado(conn, usuario_id: int, principal_id: int, dados: dict, anexos: dict | None) -> dict:
    """Issue #966: a medicao de reajuste da principal (a prevista dela, ou uma nova) vai a `planilha_gerada` com o
    pedido, a data-base, o ciclo e o periodo da principal, e a versao 1 da planilha/carta dela, com a planilha de
    reajuste (.xlsx). Dali em diante ela segue o passo "Planilha e carta" como a principal: a carta do reajuste
    (montada pelo texto `reajuste` do cadastro, com o PDF da planilha de reajuste; sem o texto, a carta pronta
    anexada), o envio pelo sistema num e-mail so' dela, ou o registro por fora.

    Issue #1073: na obra sem o passo, sem planilha (`anexos` None): a medicao de reajuste fica `prevista` com o pedido,
    a data-base, o ciclo e o periodo da principal, e segue os passos dela."""
    with db.mutacao(conn):
        p, r, base, ciclo = conferir_reajuste_atrasado(conn, principal_id, dados)
        valor = dados["valor_centavos"]
        medicoes.conferir_sinal("reajuste", valor)
        ini, fim = _periodo_da_principal(conn, p)
        if r is None:
            rid = medicoes.criar(conn, usuario_id, {"contrato_id": p["contrato_id"], "numero": p["numero"],
                                                    "tipo": "reajuste", "competencia": p["competencia"],
                                                    "valor_centavos": valor, "data_base_mes": base, "ciclo": ciclo})
            antes = None
        else:
            rid, antes = r["id"], {k: r[k] for k in (*CAMPOS_REAJUSTE, "estado", "periodo_inicio", "periodo_fim")}
        com_planilha = com_passo_da_planilha(conn, p)
        if com_planilha and anexos is None:
            raise ValueError("Anexe a planilha de reajuste")
        estado = "planilha_gerada" if com_planilha else "prevista"
        cur = conn.execute(
            "UPDATE medicoes SET estado=?, valor_protocolado_centavos=?, valor_protocolado_origem='manual', "
            "data_base_mes=?, ciclo=?, periodo_inicio=?, periodo_fim=? WHERE id=? AND estado='prevista' "
            "AND planilha_enviada_em IS NULL", (estado, valor, base, ciclo, ini, fim, rid))
        db.exigir_uma_linha(cur, "Estado da medição de reajuste mudou concorrentemente; tente novamente")
        if not com_planilha:
            auditoria.registrar(conn, usuario_id, REAJUSTE_ATRASADO, "medicao", rid, antes, {
                "estado": "prevista", "medicao_principal_id": p["id"], "valor_protocolado_centavos": valor,
                "valor_protocolado_origem": "manual", "data_base_mes": base, "ciclo": ciclo,
                "periodo_inicio": ini, "periodo_fim": fim})
            return {"medicao_id": rid, "versao": None, "estado": "prevista", "medicao_principal_id": p["id"]}
        versao = {"periodo_inicio": ini, "periodo_fim": fim, "valor_centavos": valor}
        pid = _gravar_versao(conn, usuario_id, rid, 1, versao, 0, anexos, None)
        auditoria.registrar(conn, usuario_id, REAJUSTE_ATRASADO, "medicao", rid, antes, {
            "estado": "planilha_gerada", "medicao_principal_id": p["id"], "valor_protocolado_centavos": valor,
            "valor_protocolado_origem": "manual", "data_base_mes": base, "ciclo": ciclo,
            **_evento(versao, 1, pid, 0, anexos, [])})
    return {"medicao_id": rid, "versao": 1, "estado": "planilha_gerada", "medicao_principal_id": p["id"]}


FATO_RECEBIDA, FATO_ENVIADA, FATO_ANEXADA = "recebida", "enviada", "anexada"


def _fato(r) -> tuple[str, str]:
    """(fato, quando) de uma versao (#954, P31): o que o sistema sabe dela, sem dizer de quem e' a revisao. Recebida na
    resposta do e-mail (o instante da resposta), enviada pelo sistema (o 1o envio dela) ou anexada a' mao (o registro;
    o envio por fora tambem e' anexada a' mao). Instantes em ISO com o fuso."""
    if r["recebida_em"]:
        return FATO_RECEBIDA, r["recebida_em"]
    if r["enviada_em"]:
        return FATO_ENVIADA, tempo.iso_utc(r["enviada_em"])
    return FATO_ANEXADA, tempo.iso_utc(r["criado_em"])


def versoes(conn, medicao_id: int) -> list[dict]:
    """Todas as versoes da planilha/carta, da 1a a vigente (a tela mostra todas, spec §2.1 Revisoes), cada uma com o
    fato que o sistema sabe dela (`fato`, `fato_em`, #954)."""
    saida, de_volta = [], versoes_de_volta(conn, medicao_id)
    for r in conn.execute(
            "SELECT p.id, p.versao, p.periodo_inicio, p.periodo_fim, p.valor_pedido_centavos, "
            "p.acumulado_anterior_centavos, p.sha256, p.sha256_planilha, p.origem, p.motivo, p.criado_em, "
            "u.nome AS usuario, (SELECT r.recebida_em FROM medicao_resposta_planilhas rp "
            "JOIN medicao_respostas_orgao r ON r.id=rp.resposta_id WHERE rp.planilha_id=p.id) AS recebida_em, "
            "(SELECT MIN(v.enviado_em) FROM medicao_planilha_envios e JOIN envios v ON v.id=e.envio_id "
            "WHERE e.planilha_id=p.id AND v.enviado_em IS NOT NULL) AS enviada_em "
            "FROM medicao_planilhas p LEFT JOIN usuarios u ON u.id=p.usuario_id "
            "WHERE p.medicao_id=? ORDER BY p.versao", (medicao_id,)):
        d = dict(r)
        d["fato"], d["fato_em"] = _fato(r)
        d["volta_a"] = de_volta.get(r["versao"])       # repete a versao que o orgao tem: conta como enviada
        del d["recebida_em"], d["enviada_em"]
        saida.append(d)
    return saida


def versao_recebida(conn, medicao_id: int) -> int:
    """A maior versao recebida na resposta do orgao (#954); 0 sem nenhuma. O orgao ja' a tem: ela nao se envia de
    volta (conta como enviada em `planilha_envio._ultima_enviada`)."""
    return conn.execute("SELECT MAX(p.versao) FROM medicao_resposta_planilhas rp JOIN medicao_planilhas p "
                        "ON p.id=rp.planilha_id WHERE rp.medicao_id=?", (medicao_id,)).fetchone()[0] or 0


def versoes_de_volta(conn, medicao_id: int) -> dict[int, int]:
    """{versao: a versao enviada que ela repete}: as de `voltar_a_enviada`, pelos eventos da auditoria (append-only)."""
    return {r["versao"]: r["enviada"] for r in conn.execute(
        "SELECT json_extract(depois, '$.versao') AS versao, json_extract(depois, '$.volta.enviada') AS enviada FROM audit_log "
        "WHERE entidade='medicao' AND entidade_id=? AND acao='medicao.planilha' AND json_extract(depois, '$.volta') IS NOT NULL",
        (str(medicao_id),))}


def descartadas(conn, medicao_id: int) -> set[int]:
    """As versoes que sairam da vez sem ir ao orgao: as registradas entre a enviada e a que a repete (`voltar_a_enviada`).
    A que depois se registrou como enviada por fora foi, e sai daqui."""
    volta = versoes_de_volta(conn, medicao_id)
    return {x for nova, enviada in volta.items() for x in range(enviada + 1, nova)} - versoes_enviadas(conn, medicao_id) if volta else set()


def a_que_o_orgao_tem(conn, medicao_id: int, versao: int) -> int:
    """A versao que `versao` repete (`versoes_de_volta`), que e' a que foi ao orgao; ela mesma, quando nao repete outra."""
    volta = versoes_de_volta(conn, medicao_id)
    while versao in volta:
        versao = volta[versao]
    return versao


def _repetir(conn, usuario_id: int, medicao_id: int, enviada: int, nova: int, texto: str, volta: dict) -> int:
    """Dentro da transacao: a versao `nova`, igual a' `enviada`, com o `texto` por motivo e o `volta` no evento."""
    e = conn.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=? AND versao=?", (medicao_id, enviada)).fetchone()
    dados = {"periodo_inicio": e["periodo_inicio"], "periodo_fim": e["periodo_fim"], "valor_centavos": e["valor_pedido_centavos"]}
    anexos = {k: e[k] for k in ("arquivo", "sha256", "arquivo_planilha", "sha256_planilha")}
    pid = _gravar_versao(conn, usuario_id, medicao_id, nova, dados, e["acumulado_anterior_centavos"], anexos, texto)
    auditoria.registrar(conn, usuario_id, "medicao.planilha", "medicao", medicao_id, None, {
        "motivo": texto, **_evento(dados, nova, pid, e["acumulado_anterior_centavos"], anexos, []), "volta": {"enviada": enviada, **volta}})
    return pid


class VersaoDescartada(ValueError):
    """O registro do envio por fora de uma versao que outra pessoa descartou: avisa e espera a confirmacao (`descartada_vista`)."""
    def __init__(self, conn, medicao_id: int, versao: int):
        r = next(x for x in conn.execute(
            "SELECT a.criado_em, a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.entidade='medicao' "
            "AND a.entidade_id=? AND a.acao='medicao.planilha' AND json_extract(a.depois, '$.volta') IS NOT NULL "
            "AND json_extract(a.depois, '$.versao')>? ORDER BY a.id", (str(medicao_id), versao)))
        porque = _json_dict(r["depois"])["volta"].get("porque")
        super().__init__(f"A versão {versao} foi descartada{' por ' + r['nome'] if r['nome'] else ''} em "
                         f"{tempo.para_local(datetime.datetime.fromisoformat(r['criado_em'])):%d/%m/%Y, às %H:%M}"
                         f"{f' ({porque})' if porque else ''}. Se ela foi ao órgão, registre assim mesmo: ela volta a ser a versão da medição")

    def detalhe(self) -> dict:
        return {"codigo": "VERSAO_DESCARTADA", "mensagem": str(self)}


MIN_MOTIVO_DA_VOLTA = 10


def voltar_a_enviada(conn, usuario_id: int, medicao_id: int, versao: int, motivo: str) -> dict:
    """A revisao `versao`, registrada por engano e ainda nao enviada, sai da vez: entra uma versao igual a' que o orgao tem
    (`volta` na auditoria), que ja' conta como enviada (`planilha_envio._ultima_enviada`) e nao vai a ele de novo. A
    descartada e o que ja' foi ao orgao ficam na lista das versoes: a versao registrada nao se altera nem se apaga (042)."""
    from app import planilha_envio
    motivo = (motivo or "").strip()
    if len(motivo) < MIN_MOTIVO_DA_VOLTA:
        raise ValueError(f"Escreva o motivo, com {MIN_MOTIVO_DA_VOLTA} caracteres ou mais")
    with db.mutacao(conn):
        m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone())
        if m["estado"] != "planilha_enviada":
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: só se descarta a revisão "
                             "registrada depois do envio e antes do boletim do órgão")
        vigente = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=?", (medicao_id,)).fetchone()[0]
        enviada = planilha_envio._ultima_enviada(conn, m)
        if vigente is None or vigente <= enviada:
            raise ValueError("Não há revisão por enviar nesta medição")
        # a maior das que foram a ele ou vieram dele, sem as copias: a descartada pode se registrar como enviada depois de outra entrar
        enviada = max(planilha_envio.versoes_enviadas(conn, m) | {versao_recebida(conn, medicao_id), 1})
        if vigente != versao:
            raise medicoes.Mudou(f"A versão {vigente} entrou enquanto esta página estava aberta. Confira antes de descartar")
        if planilha_envio._reserva(conn, medicao_id) is not None:
            raise ValueError("Há um envio da planilha/carta não concluído: resolva-o no aviso do envio retido antes de descartar a revisão")
        nova = vigente + 1
        pid = _repetir(conn, usuario_id, medicao_id, enviada, nova, f"Volta à versão {enviada}, que o órgão tem: {motivo}",
                       {"descartada": vigente, "porque": motivo})
    return {"medicao_id": medicao_id, "versao": nova, "planilha_id": pid, "enviada": enviada, "descartada": vigente}


ESTADO_DA_RECEBIDA = "planilha_enviada"


def recusa_da_recebida(conn, medicao_id: int, anexo: dict) -> str | None:
    """Por que a planilha recebida na resposta do orgao nao vira versao (None: vira). So' depois do envio e antes do
    boletim (como a revisao enviada), uma vez so', e nunca a mesma planilha de uma versao ja' registrada (o orgao que
    devolve o arquivo que recebeu nao cria versao)."""
    if anexo["planilha_id"] is not None:
        v = conn.execute("SELECT versao FROM medicao_planilhas WHERE id=?", (anexo["planilha_id"],)).fetchone()
        return f"Esta planilha já é a versão {v['versao']}"
    if anexo["arquivo"] is None:
        return "A planilha não foi baixada do e-mail"
    m = conn.execute("SELECT id, numero, tipo, estado FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m["estado"] != ESTADO_DA_RECEBIDA:
        return (f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: a planilha só vira versão "
                "depois do envio e antes do boletim do órgão")
    # a revisao registrada e ainda nao enviada vai ao orgao antes: a recebida por cima dela contaria como enviada e
    # a revisao nunca sairia (segunda revisao da #954). O envio em andamento (reserva) tambem segura
    from app import planilha_envio
    vigente = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=?", (medicao_id,)).fetchone()[0]
    if vigente and vigente > planilha_envio._ultima_enviada(conn, dict(m)):
        return (f"A versão {vigente} da planilha/carta ainda não foi enviada: a planilha da resposta só vira versão "
                "depois do envio dela")
    if planilha_envio._reserva(conn, medicao_id) is not None:
        return "Há um envio da planilha/carta em andamento: a planilha da resposta só vira versão depois dele"
    igual = conn.execute("SELECT versao FROM medicao_planilhas WHERE medicao_id=? AND sha256_planilha=? "
                         "ORDER BY versao LIMIT 1", (medicao_id, anexo["sha256"])).fetchone()
    if igual:
        return f"É a mesma planilha da versão {igual['versao']}"
    return None


def _em_utc(texto: str) -> datetime.datetime:
    d = datetime.datetime.fromisoformat(texto.replace("Z", "+00:00"))
    return (d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)).astimezone(datetime.timezone.utc)


def _a_que_vale(conn, medicao_id: int) -> dict | None:
    """A versao vigente, com o fato dela; a que so' repete a enviada (`volta_a`) vale pelo fato da que ela repete."""
    todas = {v["versao"]: v for v in versoes(conn, medicao_id)}
    return todas[a_que_o_orgao_tem(conn, medicao_id, max(todas))] if todas else None


def mais_nova_que_a_resposta(conn, medicao_id: int, recebida_em: str) -> int | None:
    """O numero da versao vigente quando ela e' posterior a' resposta de `recebida_em` (None: a resposta e' a mais nova).
    A resposta pode ser lida muito depois de escrita (conta desconectada, conversa lida por outra pessoa): a planilha
    dela nao vira versao sozinha por cima de uma revisao que saiu, ou de outra resposta que chegou, depois. A 1a versao
    nao conta: a conversa nasce com o envio dela. O envio por fora so' tem o dia: a resposta do mesmo dia, de antes do
    registro, tambem espera a escolha de quem opera (`mesmo_dia_do_envio_por_fora`)."""
    from app import planilha_envio
    v = _a_que_vale(conn, medicao_id)
    if v is None or v["versao"] == 1:
        return None
    chegou = _em_utc(recebida_em)
    if v["fato"] == FATO_RECEBIDA:
        return v["versao"] if chegou < _em_utc(v["fato_em"]) else None
    if v["fato"] == FATO_ENVIADA:
        return v["versao"] if chegou <= _em_utc(v["fato_em"]) else None
    fora = [e for e in planilha_envio.envios(conn, medicao_id)
            if e["origem"] == "externo" and e["versao"] == v["versao"] and e["enviado_em"]]
    if not fora:
        return None
    dia, dia_do_envio = tempo.para_local(chegou).date().isoformat(), fora[-1]["enviado_em"][:10]
    antes = dia < dia_do_envio or (dia == dia_do_envio and chegou <= _em_utc(fora[-1]["registrado_em"]))
    return v["versao"] if antes else None


def mesmo_dia_do_envio_por_fora(conn, medicao_id: int, recebida_em: str) -> bool:
    """A resposta e' do dia em que a versao vigente saiu por fora, sem hora: o orgao pode ter respondido antes ou depois de
    recebe-la, e a tela nao afirma nenhum dos dois."""
    from app import planilha_envio
    v = _a_que_vale(conn, medicao_id)
    if v is None or v["fato"] in (FATO_RECEBIDA, FATO_ENVIADA):
        return False
    fora = [e for e in planilha_envio.envios(conn, medicao_id)
            if e["origem"] == "externo" and e["versao"] == v["versao"] and e["enviado_em"]]
    return bool(fora) and tempo.para_local(_em_utc(recebida_em)).date().isoformat() == fora[-1]["enviado_em"][:10]


def usar_recebida(conn, usuario_id: int | None, medicao_id: int, anexo_id: int,
                  valor_centavos: int | None = None) -> dict:
    """A planilha .xlsx da resposta do orgao vira a proxima versao (#954, decisao do dono em 06/12/2026). Sozinha
    (`usuario_id` None, origem 'detectado') quando o leitor achou o total da medicao no arquivo: o total lido e' o da
    versao. Pela tela ("Usar como versao", origem 'aceito') quando nao achou: o total e' o que a pessoa conferiu
    (`valor_centavos`). O periodo e' o da versao anterior; o acumulado e' calculado na hora (`acumulado_anterior`);
    a versao nao tem oficio (o orgao mandou so' a planilha). Sozinha, a resposta anterior a' versao vigente nao vira
    versao (`mais_nova_que_a_resposta`); pela tela, a escolha e' da pessoa. ValueError com o motivo da recusa (`recusa_da_recebida`)."""
    with db.mutacao(conn):
        a = conn.execute("SELECT rp.*, r.recebida_em FROM medicao_resposta_planilhas rp JOIN medicao_respostas_orgao r "
                         "ON r.id=rp.resposta_id WHERE rp.id=? AND rp.medicao_id=?", (anexo_id, medicao_id)).fetchone()
        if a is None:
            raise LookupError("Planilha da resposta não encontrada nesta medição")
        a = dict(a)
        if recusa := recusa_da_recebida(conn, medicao_id, a):
            raise ValueError(recusa)
        if usuario_id is None and (nova := mais_nova_que_a_resposta(conn, medicao_id, a["recebida_em"])):
            raise ValueError(f"A resposta chegou antes da versão {nova}")
        valor = valor_centavos if valor_centavos is not None else a["valor_lido_centavos"]
        if valor is None:
            raise ValueError("Informe o total da medição nesta planilha")
        if valor < 0:
            raise ValueError("O total da medição não pode ser negativo")
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        anterior = conn.execute("SELECT versao, periodo_inicio, periodo_fim FROM medicao_planilhas WHERE medicao_id=? "
                                "ORDER BY versao DESC LIMIT 1", (medicao_id,)).fetchone()
        versao = anterior["versao"] + 1
        dia = tempo.para_local(datetime.datetime.fromisoformat(a["recebida_em"].replace("Z", "+00:00"))).date()
        motivo = f"Recebida na resposta do órgão de {dia.strftime('%d/%m/%Y')} ({a['nome']})"[:1000]
        dados = {"periodo_inicio": anterior["periodo_inicio"], "periodo_fim": anterior["periodo_fim"],
                 "valor_centavos": valor}
        acumulado = acumulado_anterior(conn, m["contrato_id"], m["tipo"], m["numero"], m["competencia"])
        cur = conn.execute(
            "INSERT INTO medicao_planilhas (medicao_id, versao, periodo_inicio, periodo_fim, valor_pedido_centavos, "
            "acumulado_anterior_centavos, arquivo, sha256, arquivo_planilha, sha256_planilha, origem, usuario_id, "
            "motivo) VALUES (?,?,?,?,?,?,NULL,NULL,?,?,?,?,?)",
            (medicao_id, versao, dados["periodo_inicio"], dados["periodo_fim"], valor, acumulado, a["arquivo"],
             a["sha256"], "detectado" if usuario_id is None else "aceito", usuario_id, motivo))
        pid = cur.lastrowid
        db.exigir_uma_linha(conn.execute(
            "UPDATE medicao_resposta_planilhas SET planilha_id=? WHERE id=? AND planilha_id IS NULL", (pid, anexo_id)),
            "A planilha da resposta virou versão concorrentemente; atualize a tela")
        anexos = {"sha256": None, "sha256_planilha": a["sha256"]}
        auditoria.registrar(conn, usuario_id, "medicao.planilha", "medicao", medicao_id, None,
                            {"motivo": motivo, **_evento(dados, versao, pid, acumulado, anexos, []),
                             "recebida": {"resposta_id": a["resposta_id"], "anexo_id": anexo_id, "nome": a["nome"],
                                          "valor_lido_centavos": a["valor_lido_centavos"]}})
    return {"medicao_id": medicao_id, "versao": versao, "planilha_id": pid}


def ler_grupos_da_recebida(conn, usuario_id: int | None, r: dict) -> dict | None:
    """A leitura por grupo da versao recebida (`usar_recebida` -> `r`), como a da revisao registrada pela tela
    (`api_medicoes._ler_grupos`): sem ela, a medicao sairia do medido por grupo (o filtro vigente so' ve a leitura
    da versao vigente). Depois do registro, fora da transacao dele. Nunca derruba quem chama: o erro fica no log
    (a carga `medicoes planilhas` le de novo a versao sem leitura)."""
    from app import medicao_grupos
    try:
        rel = conn.execute("SELECT arquivo_planilha FROM medicao_planilhas WHERE id=?",
                           (r["planilha_id"],)).fetchone()[0]
        dados = arquivos.caminho_seguro(rel).read_bytes()
        return medicao_grupos.ler_versao(conn, usuario_id, r["medicao_id"], r["versao"], dados)
    except Exception:
        log.exception("leitura por grupo da versao recebida %s da medicao %s", r["versao"], r["medicao_id"])
        return None


def anexo(conn, medicao_id: int, planilha_id: int, peca: str) -> dict | None:
    """O anexo (`oficio` ou `planilha`) de UMA versao, so' se a versao for da medicao pedida (gate Sol S3: a versao
    de outra medicao nao se baixa pela URL desta). Devolve o caminho gravado, que a rota resolve com
    `arquivos.caminho_seguro` e nunca expoe, e o que ela precisa para o nome do arquivo."""
    coluna = {"oficio": "p.arquivo", "planilha": "p.arquivo_planilha"}[peca]
    r = conn.execute(f"SELECT {coluna} AS arquivo, p.versao, m.numero FROM medicao_planilhas p "
                     "JOIN medicoes m ON m.id=p.medicao_id WHERE p.id=? AND p.medicao_id=?",
                     (planilha_id, medicao_id)).fetchone()
    return dict(r) if r else None


# --- issue #283: planilha/carta enviada por fora e nº do SIGA (spec 2026-10-20 §2.1, passo 2; E3) -------------

ENVIO = "medicao.planilha_envio"          # o envio (por fora; o do sistema, issue #282, grava o mesmo evento)
NUMERO_SIGA = "medicao.numero_siga"
ESTADOS_ENVIO = ("planilha_gerada", "planilha_enviada")
# O nº do SIGA da planilha/carta entra do envio ate' antes do protocolo da nota. Mora em `medicao_protocolos` com
# etapa 'planilha' (migracao 054): os paineis, a conciliacao e as telas so' contam a etapa 'nota' como protocolo
ESTADOS_NUMERO_SIGA = ("planilha_enviada", "boletim_recebido", "espelho_gerado", "espelho_enviado", "nota_emitida")
TETO_MEIO = 200
REAJUSTE_CONGELADO = "medicao.reajuste_congelado"


def congelar_reajuste_do_envio(conn, usuario_id: int, m: dict, data: str, origem: str) -> int | None:
    """Issue #590 (spec 2026-10-20 §2.2, "como na execucao"): dentro da transacao do 1o envio da planilha/carta de
    execucao ou de projeto (#951; pelo sistema ou por fora), a medicao de reajuste de mesmo nº e competencia, em
    `prevista` e com pedido, tem o pedido congelado (no projeto, so' sem execucao de mesmo nº e competencia). Congela como a execucao, pelo marcador do envio (`planilha_enviada_em`, que
    `medicoes.definir_valor` recusa), nao por `congelada` (do protocolo da nota; tambem congela o valor original do
    contrato). A de reajuste continua `prevista` ate' o espelho a promover. Sem pedido, nada muda. Devolve o id dela."""
    if m["tipo"] not in TIPOS:
        return None
    if m["tipo"] == "projeto" and execucao_do_mesmo_numero(conn, m["contrato_id"], m["numero"], m["competencia"]):
        return None      # #951: o reajuste desse nº e' o par da execucao; congela no envio dela
    r = conn.execute(
        "SELECT id, valor_protocolado_centavos FROM medicoes WHERE contrato_id=? AND numero=? AND tipo='reajuste' "
        "AND competencia=? AND estado='prevista' AND valor_protocolado_centavos IS NOT NULL "
        "AND planilha_enviada_em IS NULL", (m["contrato_id"], m["numero"], m["competencia"])).fetchone()
    if r is None:
        return None
    cur = conn.execute("UPDATE medicoes SET planilha_enviada_em=?, planilha_envio_origem=? WHERE id=? "
                       "AND estado='prevista' AND planilha_enviada_em IS NULL", (data, origem, r["id"]))
    # nao recusa: no envio pelo sistema isto roda depois do e-mail, onde nada recusa (a leitura acima e' do mesmo lock)
    if not cur.rowcount:
        return None
    auditoria.registrar(conn, usuario_id, REAJUSTE_CONGELADO, "medicao", r["id"],
                        {"planilha_enviada_em": None, "planilha_envio_origem": None},
                        {"planilha_enviada_em": data, "planilha_envio_origem": origem,
                         "valor_protocolado_centavos": r["valor_protocolado_centavos"], "medicao_execucao_id": m["id"]})
    return r["id"]


def liberar_reajuste_devolvido(conn, usuario_id: int, mid: int, evento_id: int) -> bool:
    """Sob a mesma transacao da devolucao. So desfaz o congelamento ligado
    ao envio. Se houve andamento do reajuste, o par exige conferencia manual."""
    for ev in conn.execute("SELECT id, entidade_id, depois FROM audit_log WHERE entidade='medicao' AND acao=? "
                           "AND id>? ORDER BY id", (REAJUSTE_CONGELADO, evento_id)):
        dados = _json_dict(ev["depois"]) or {}
        if dados.get("medicao_execucao_id") != mid or dados.get("planilha_envio_origem") != "sistema":
            continue
        rid = int(ev["entidade_id"])
        if _acontecido_depois(conn, rid, ev, set()):
            return False
        data = dados.get("planilha_enviada_em")
        cur = conn.execute("UPDATE medicoes SET planilha_enviada_em=NULL, planilha_envio_origem=NULL WHERE id=? "
                           "AND estado='prevista' AND planilha_enviada_em=? AND planilha_envio_origem='sistema'",
                           (rid, data))
        if not cur.rowcount:
            return False
        auditoria.registrar(conn, usuario_id, REAJUSTE_DESCONGELADO, "medicao", rid,
                            {"planilha_enviada_em": data, "planilha_envio_origem": "sistema"},
                            {"planilha_enviada_em": None, "planilha_envio_origem": None,
                             "medicao_execucao_id": mid, "envio_auditoria_id": evento_id})
        return True
    return True


def _versao_enviada(conn, medicao_id: int) -> int:
    """A maior das `versoes_enviadas`; 0 sem evento. Quem chama trata `planilha_enviada` sem evento como a 1a enviada."""
    return max(versoes_enviadas(conn, medicao_id), default=0)


def versoes_enviadas(conn, medicao_id: int) -> set[int]:
    """As versoes ja' enviadas, pelos eventos de envio da auditoria (append-only, como `notas_envio.liberacao`)."""
    versoes = set()
    devolvidos = {r[0] for r in conn.execute(
        "SELECT d.envio_id FROM medicao_planilha_devolucoes d JOIN medicao_planilhas p ON p.id=d.planilha_id "
        "WHERE p.medicao_id=?", (medicao_id,))}
    desfeitos = envios_desfeitos(conn, [medicao_id])        # o envio por fora desfeito nao conta
    for (aid, depois) in conn.execute("SELECT id, depois FROM audit_log WHERE entidade='medicao' AND entidade_id=? "
                                      "AND acao=?", (str(medicao_id), ENVIO)):
        if aid in desfeitos:
            continue
        evento = _json_dict(depois) or {}
        if evento.get("envio_id") in devolvidos:
            continue
        v = evento.get("versao")
        if isinstance(v, int):
            versoes.add(v)
    return versoes


_DA_VERSAO = ("valor_protocolado_centavos", "periodo_inicio", "periodo_fim")     # o que a medicao leva da versao


RESERVA = "medicao_planilha_envios"


def _reserva_da_versao(conn, planilha_id: int) -> int | None:
    r = conn.execute(f"SELECT id FROM {RESERVA} WHERE planilha_id=? AND envio_id IS NULL "
                     "AND envio_reservado_em IS NOT NULL", (planilha_id,)).fetchone()
    return r["id"] if r else None


def conferir_envio_externo(conn, medicao_id: int, dados: dict) -> tuple[dict, dict]:
    """Recusas do "enviado por fora" (ValueError), sem gravar nada: a rota chama antes de ler o .eml e
    `registrar_envio_externo` de novo sob o lock. Devolve (medicao, versao vigente da planilha/carta).
    Na 1a vez a medicao esta' em `planilha_gerada`; depois, so' uma revisao ainda nao enviada vai (E3).
    `dados["versao"]`: a que a pessoa tinha na tela, e e' dela o envio; a revisao que entrou no meio continua por enviar.
    A que outra pessoa descartou no meio so' se registra com `dados["descartada_vista"]` (`VersaoDescartada`)."""
    try:
        data = datetime.date.fromisoformat(dados.get("enviado_em") or "")
    except (TypeError, ValueError):
        raise ValueError("Data do envio inválida (use AAAA-MM-DD)") from None
    tempo.conferir_data_digitada(data, "A data do envio")
    if not (dados.get("meio") or "").strip():
        raise ValueError("Informe o meio do envio (como a planilha/carta foi enviada)")
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    vigente = conn.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=? AND versao<=COALESCE(?, versao) "
                           "ORDER BY versao DESC LIMIT 1", (medicao_id, dados.get("versao"))).fetchone()
    if vigente is None:
        raise ValueError("Esta medição não tem planilha/carta registrada para enviar")
    if m["estado"] not in ESTADOS_ENVIO:
        raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: "
                         "a planilha/carta só se envia antes do boletim do órgão")
    if vigente["versao"] in (volta := versoes_de_volta(conn, medicao_id)):
        raise ValueError(f"A versão {vigente['versao']} é igual à versão {volta[vigente['versao']]}, que o órgão já tem: para enviar "
                         "de novo, registre uma revisão")
    if m["estado"] == "planilha_enviada" and vigente["versao"] == versao_recebida(conn, medicao_id):
        raise ValueError(f"A versão {vigente['versao']} da planilha/carta veio do órgão na resposta do e-mail: "
                         "para enviar de novo, registre uma revisão")
    if m["estado"] == "planilha_enviada" and vigente["versao"] <= (enviada := max(_versao_enviada(conn, medicao_id), 1)):
        raise ValueError(f"A versão {enviada} da planilha/carta já foi enviada: para enviar de novo, "
                         "registre uma revisão")
    if not dados.get("descartada_vista") and vigente["versao"] in descartadas(conn, medicao_id):
        raise VersaoDescartada(conn, medicao_id, vigente["versao"])
    # o envio retido de uma versao anterior se resolve antes: quem o acha nos Enviados chega aqui pela mensagem dele, e o
    # registro gravaria como enviada a revisao, que nao saiu. Com a vigente tambem retida, o registro e' o dela. O retido de
    # uma revisao que entrou depois da versao da tela nao diz nada desta
    rid = _reserva_da_versao(conn, vigente["id"])
    if rid is None and (anterior := conn.execute(
            f"SELECT p.versao FROM {RESERVA} e JOIN medicao_planilhas p ON p.id=e.planilha_id WHERE e.medicao_id=? "
            "AND e.envio_id IS NULL AND e.envio_reservado_em IS NOT NULL AND p.versao<? ORDER BY p.versao LIMIT 1",
            (medicao_id, vigente["versao"])).fetchone()) is not None:
        raise ValueError(f"O envio da versão {anterior['versao']} não foi concluído: resolva-o no aviso do envio retido antes "
                         f"de registrar o da versão {vigente['versao']}")
    # a versao que esta' saindo pelo sistema (reserva ativa) nao se registra por fora: seriam dois envios da mesma. A
    # presa, que o sistema nao sabe se saiu, este registro encerra
    try:
        if rid is not None:
            envio_reserva.conferir_por_fora(conn, RESERVA, rid)
    except envio_reserva.EnvioEmAndamento as e:
        raise ValueError(str(e)) from None
    if m["estado"] == "planilha_enviada" and m["planilha_enviada_em"] and data.isoformat() < m["planilha_enviada_em"]:
        raise ValueError(f"A data do envio da revisão é anterior ao primeiro envio ({_data_br(m['planilha_enviada_em'])})")
    oficio_e_processo(conn, dict(m), dados, data)       # recusa o oficio sem numero e o link do SIGA invalido
    return dict(m), dict(vigente)


TETO_NUMERO_PROTOCOLO = 100     # o nº do processo; o link do SIGA vai ate' `TETO_PROCESSO_OU_LINK`
TETO_PROCESSO_OU_LINK = 300


def oficio_e_processo(conn, m: dict, dados: dict, data: datetime.date) -> dict:
    """O oficio e o campo "Processo ou link do SIGA" do envio por fora (pagina da medicao, 04/12/2026), conferidos e
    normalizados. O oficio segue o do envio pelo sistema (`planilha_envio._oficio`: `oficios.canonico` com a sigla da
    entidade; sem ano digitado, o ano do envio). O campo do processo leva o nº do processo (vira o nº do SIGA da
    planilha/carta, como antes) ou o link de acompanhamento do SIGA (https://...), que liga o processo do codigo a'
    medicao pelo caminho do link colado no passo de analise (`siga.acompanhar_link_da_medicao`, issue #668).
    -> {"numero_oficio", "numero_protocolo", "link_siga", "codigo_siga"} (None no que nao veio)."""
    from app import oficios, siga       # import local: siga importa medicoes
    out = {"numero_oficio": None, "numero_protocolo": None, "link_siga": None, "codigo_siga": None}
    texto = (dados.get("numero_oficio") or "").strip()
    if texto:
        c = conn.execute("SELECT entidade_id FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()
        sigla = "LT"
        if c and c["entidade_id"]:
            sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?", (c["entidade_id"],)).fetchone()[0]
        out["numero_oficio"] = oficios.canonico(texto, sigla, data.year)
    processo = (dados.get("numero_protocolo") or "").strip()
    if len(processo) > TETO_PROCESSO_OU_LINK:
        raise ValueError(f"Processo ou link do SIGA longo demais (até {TETO_PROCESSO_OU_LINK} caracteres)")
    if processo and e_link(processo):       # a mesma regra da Nova medicao (com esquema, www. ou o dominio do SIGA)
        out["codigo_siga"] = siga.extrair_codigo(processo)      # outro dominio ou sem codigo: siga.LINK_INVALIDO
        out["link_siga"] = processo
    elif processo:
        if len(processo) > TETO_NUMERO_PROTOCOLO:
            raise ValueError(f"Número do processo longo demais (até {TETO_NUMERO_PROTOCOLO} caracteres; "
                             "o link do SIGA começa com https://)")
        out["numero_protocolo"] = processo
    return out


# #1079: o nº da carta de oficio assinada, lido do cabecalho ("CT/452/LT/2026", "CT-452-LT-2026" ou "CARTA Nº 048/2026")
_OFICIO_NA_CARTA = re.compile(r"\b(?:CT\s*[/-]\s*(\d{1,4})\s*[/-]\s*[A-Z]{1,8}\s*[/-]\s*(20\d{2})"
                              r"|CARTA\s*N\s*[º°o.]*\s*(\d{1,4})\s*/\s*(20\d{2}))", re.IGNORECASE)


def oficio_da_carta(pdf: bytes | None) -> str | None:
    """#1079: o nº do oficio escrito no alto da carta assinada (1a pagina, leitura em subprocesso com limite), no
    formato que `oficio_e_processo` normaliza ("452/2026"). None quando nao ha' texto, o PDF nao abre ou o cabecalho
    nao traz o nº: o envio por fora segue sem ele, como antes."""
    if not pdf:
        return None
    from app import leitura_pdf
    try:
        texto = next(iter(leitura_pdf.paginas_iniciais_com_limite(pdf, 1)), "")
    except (leitura_pdf.TextoInadequado, ValueError, OSError):
        log.info("carta sem nº de oficio legivel", exc_info=True)
        return None
    achado = _OFICIO_NA_CARTA.search(texto or "")
    if achado is None:
        return None
    numero, ano = (achado.group(1), achado.group(2)) if achado.group(1) else (achado.group(3), achado.group(4))
    return f"{numero}/{ano}"


def oficio_da_carta_vigente(conn, medicao_id: int, versao: int | None = None) -> str | None:
    """#1079: o nº lido da carta da versao vigente da planilha/carta, ou da `versao` que a pessoa enviou (o envio por fora
    sem o nº digitado)."""
    r = conn.execute("SELECT arquivo FROM medicao_planilhas WHERE medicao_id=? AND versao<=COALESCE(?, versao) "
                     "ORDER BY versao DESC LIMIT 1", (medicao_id, versao)).fetchone()
    if r is None or not r["arquivo"]:
        return None
    try:
        pdf = arquivos.caminho_seguro(r["arquivo"]).read_bytes()
    except (OSError, ValueError):
        return None
    return oficio_da_carta(pdf)


def _linha_siga(conn, medicao_id: int):
    return conn.execute("SELECT id, numero_processo FROM medicao_protocolos WHERE medicao_id=? AND etapa='planilha'",
                        (medicao_id,)).fetchone()


def _gravar_numero_siga(conn, usuario_id: int, m: dict, numero: str) -> dict | None:
    """Dentro da transacao do chamador. A 1a vez cria a linha da planilha/carta (etapa 'planilha') em
    `medicao_protocolos`, na data do envio; depois, corrige o numero na mesma linha, com o antes e o depois na
    auditoria (o mesmo do nº do SIGA do envio da nota por fora, `notas_envio.registrar_numero_orgao`).
    #1079: o processo da obra que ja' tem esse nº na tela SIGA (acompanhado, solto) passa a ser o da medicao
    (`siga.ligar_pelo_numero`); o mesmo nº de novo so' e' recusado quando nao ha' processo a ligar. Devolve o antes do
    processo ligado (para o desfazer do envio por fora), ou None."""
    from app import siga        # import local: siga importa medicoes
    linha = _linha_siga(conn, m["id"])
    if linha is None:
        conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, etapa) "
                     "VALUES (?,?,?,'manual','planilha')", (m["id"], m["planilha_enviada_em"], numero))
        auditoria.registrar(conn, usuario_id, NUMERO_SIGA, "medicao", m["id"], None,
                            {"numero_processo": numero, "data": m["planilha_enviada_em"]})
        return siga.ligar_pelo_numero(conn, usuario_id, m["id"], numero)
    if linha["numero_processo"] == numero:
        ligado = siga.ligar_pelo_numero(conn, usuario_id, m["id"], numero)
        if ligado is None:
            raise ValueError("Este número do SIGA já está registrado")
        return ligado
    conn.execute("UPDATE medicao_protocolos SET numero_processo=? WHERE id=?", (numero, linha["id"]))
    auditoria.registrar(conn, usuario_id, NUMERO_SIGA, "medicao", m["id"],
                        {"numero_processo": linha["numero_processo"]}, {"numero_processo": numero})
    return siga.ligar_pelo_numero(conn, usuario_id, m["id"], numero)


def registrar_numero_siga(conn, usuario_id: int, medicao_id: int, numero: str) -> None:
    """O nº do SIGA que o orgao devolve, nos dois caminhos do envio (sistema e por fora)."""
    numero = (numero or "").strip()
    if not numero:
        raise ValueError("Informe o número do SIGA")
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m["estado"] not in ESTADOS_NUMERO_SIGA or not m["planilha_enviada_em"]:
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: "
                             "o número do SIGA vem depois do envio da planilha/carta e antes do protocolo da nota")
        _gravar_numero_siga(conn, usuario_id, dict(m), numero)


def registrar_envio_externo(conn, usuario_id: int, medicao_id: int, dados: dict,
                            eml: tuple[str, bytes] | None = None, congelar_reajuste: bool = True) -> dict:
    """"Enviado por fora": data, meio, nº do protocolo (opcional; e' o nº do SIGA) e o .eml (opcional, com a mesma
    conferencia do envio da nota por fora). A 1a vez poe a medicao em `planilha_enviada` com origem `externo` e
    congela o pedido; uma revisao enviada por fora so' registra o envio dela (o pedido fica o da 1a enviada).
    `eml` na resposta: o arquivo gravado (`rel`) e se foi ESTE registro que o criou (`novo`), para quem chama dentro
    de uma transacao maior (`registrar_com_envio`) apagar o .eml se ela falhar depois; a rota nao o devolve."""
    from app import notas_envio, siga  # import local: notas_envio importa protocolo, que importa medicoes
    conferir_envio_externo(conn, medicao_id, dados)
    if eml:
        if len(eml[1]) > notas_envio.TETO_EML:
            raise ValueError("Arquivo .eml acima de 25 MB")
        if not notas_envio._e_email(eml[1]):
            raise ValueError(notas_envio.NAO_E_EML)
    data = datetime.date.fromisoformat(dados["enviado_em"]).isoformat()     # "20260803" grava "2026-08-03"
    meio = dados["meio"].strip()
    gravado: dict = {}
    try:
        with db.mutacao(conn):
            try:
                m, vigente = conferir_envio_externo(conn, medicao_id, dados)     # de novo, sob o lock
                rid = _reserva_da_versao(conn, vigente["id"])
                encerrada = envio_reserva.encerrar_por_fora(conn, RESERVA, rid) if rid is not None else None
                nova = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=? AND versao>?",
                                    (medicao_id, vigente["versao"])).fetchone()[0]      # a revisao que entrou no meio
                # a que entrou por o colega ter descartado esta nao se envia: o descarte deixa de valer
                depois_do_descarte = nova if nova in versoes_de_volta(conn, medicao_id) else None
                nova = None if depois_do_descarte else nova
                campos = oficio_e_processo(conn, m, dados, datetime.date.fromisoformat(data))
                protocolo_ = campos["numero_protocolo"]
                rel = None
                if eml:     # depois das conferencias: a recusa nao deixa arquivo solto (mesmo de notas_envio)
                    ja_existia = (arquivos.pasta("evidencias") / f"{arquivos.sha_de(eml[1])}.eml").exists()
                    rel, sha = arquivos.gravar_bytes("evidencias", eml[1], "eml")
                    gravado.update(rel=rel, novo=not ja_existia)
                    cur = conn.execute("INSERT OR IGNORE INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, "
                                       "item_id, arquivo, sha256, tamanho) VALUES (?,'operacao','evidencia_orgao',?,?,?,?,?)",
                                       (medicao_id, (eml[0] or "envio.eml")[-200:], sha, rel, sha, len(eml[1])))
                    gravado["linha_inserida"] = cur.rowcount == 1
                antes, reajuste_id = None, None
                if m["estado"] == "planilha_gerada":
                    antes = {k: m[k] for k in ("estado", "planilha_enviada_em", "planilha_envio_origem")}
                    if nova is not None:
                        # o pedido e' o da versao que foi ao orgao, como no envio pelo sistema, e nao o da revisao
                        antes |= {k: m[k] for k in _DA_VERSAO}
                        conn.execute("UPDATE medicoes SET valor_protocolado_centavos=?, periodo_inicio=?, periodo_fim=? "
                                     "WHERE id=? AND estado='planilha_gerada'",
                                     (vigente["valor_pedido_centavos"], vigente["periodo_inicio"], vigente["periodo_fim"],
                                      medicao_id))
                    # o pedido congela pelo estado, como no envio pelo sistema; `congelada` e' do protocolo da nota
                    # (ele tambem congela o valor original do contrato)
                    cur = conn.execute(
                        "UPDATE medicoes SET estado='planilha_enviada', planilha_enviada_em=?, "
                        "planilha_envio_origem='externo' WHERE id=? AND estado='planilha_gerada'",
                        (data, medicao_id))
                    db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
                    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone())
                    # issue #590: o pedido do reajuste que nasceu com esta planilha/carta congela junto
                    # #1078: na Nova medicao, o reajuste que nao veio no registro (campo vazio) nao foi junto: a prevista
                    # dele fica sem congelar, e segue pelo reajuste atrasado (#966) com a carta dele
                    if congelar_reajuste:
                        reajuste_id = congelar_reajuste_do_envio(conn, usuario_id, m, data, "externo")
                # o nº do protocolo so' vira o nº do SIGA quando ainda nao ha' um: o da revisao fica so' no evento do
                # envio (corrigir o nº gravado e' pela rota do nº do SIGA)
                cria_siga = bool(protocolo_) and _linha_siga(conn, medicao_id) is None
                # o que este registro mexe alem do evento, para o desfazer (`desfazer_envio_externo`) voltar so' isso
                desfazer = {"siga_numero_criado": cria_siga, "reajuste_congelado_id": reajuste_id}
                # o .eml: a linha da evidencia e o arquivo saem no desfazer so' se foi ESTE registro que os criou (o
                # INSERT OR IGNORE nao insere a evidencia repetida; o arquivo de mesmo sha ja' podia existir)
                if rel:
                    desfazer.update(eml_linha_inserida=bool(gravado.get("linha_inserida")),
                                    eml_arquivo_novo=bool(gravado.get("novo")))
                if campos["codigo_siga"]:
                    desfazer["siga_processos_antes"] = _processos_do_link(conn, medicao_id, campos["codigo_siga"])
                if cria_siga:
                    # #1079: o processo da obra que ja' tem este nº na tela SIGA liga a' medicao junto (o desfazer solta)
                    p_siga = siga.processo_da_obra_pelo_numero(conn, medicao_id, protocolo_)
                    if p_siga is not None:
                        desfazer["siga_ligado_pelo_numero"] = {"id": p_siga["id"], "categoria": p_siga["categoria"],
                                                               "contrato_id": p_siga["contrato_id"]}
                auditoria.registrar(conn, usuario_id, ENVIO, "medicao", medicao_id, antes, {
                    "estado": "planilha_enviada", "origem": "externo", "versao": vigente["versao"],
                    "planilha_id": vigente["id"], "enviado_em": data, "meio": meio,
                    "numero_protocolo": protocolo_, "eml": rel,
                    # pagina da medicao (04/12/2026): o oficio e o link do SIGA do envio por fora
                    "numero_oficio": campos["numero_oficio"], "link_siga": campos["link_siga"],
                    **({"reserva_encerrada": encerrada} if encerrada else {}),
                    "desfazer": desfazer})
                envio_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]     # o evento acima
                if cria_siga:
                    _gravar_numero_siga(conn, usuario_id, m, protocolo_)
                if campos["link_siga"]:
                    siga.acompanhar_link_da_medicao(conn, usuario_id, medicao_id, campos["link_siga"])
                repetida = None
                if depois_do_descarte:
                    versao = depois_do_descarte + 1
                    repetida = {"medicao_id": medicao_id, "versao": versao, "planilha_id": _repetir(
                        conn, usuario_id, medicao_id, vigente["versao"], versao,
                        f"Volta à versão {vigente['versao']}, registrada como enviada ao órgão depois de descartada", {})}
            except BaseException:
                if gravado.get("novo"):         # ainda sob o lock: o arquivo que ESTE registro criou sai
                    try:
                        arquivos.caminho_seguro(gravado["rel"]).unlink(missing_ok=True)
                        gravado["novo"] = False
                    except Exception:
                        pass
                raise
    except BaseException:
        if gravado.get("novo"):                 # falha no proprio COMMIT
            notas_envio._remover_eml_sem_registro(conn, gravado["rel"])
        raise
    # `envio_auditoria_id`: o evento deste envio, que o Desfazer da tela manda de volta (desfaz este, e nao outro);
    # `desfaz`: falso no registro que encerrou o envio retido e no da versao descartada (a tela nao oferece o Desfazer);
    # `repetida`: a versao que entrou, igual a' descartada que foi ao orgao;
    # `versao_por_enviar`: a revisao que entrou enquanto a pessoa registrava, e que ela ainda nao viu;
    # `eml`: o que a Nova medicao (`registrar_com_envio`) limpa se a transacao de fora voltar atras
    return {"medicao_id": medicao_id, "estado": "planilha_enviada", "versao": vigente["versao"],
            "envio_auditoria_id": envio_id, "desfaz": encerrada is None and repetida is None, "versao_por_enviar": nova, "repetida": repetida,
            "eml": {"rel": gravado["rel"], "novo": bool(gravado.get("novo"))} if gravado.get("rel") else None}


# --- desfazer o envio por fora (pagina da medicao, 04/12/2026; regras comuns em `desfazer`) -------------------------

ENVIO_DESFEITO = "medicao.planilha_envio_desfeito"
REAJUSTE_DESCONGELADO = "medicao.reajuste_descongelado"
SIGA_NUMERO_DESFEITO = "medicao.numero_siga_desfeito"
_COLUNAS_PROCESSO = ("codigo", "numero", "nome", "contrato_id", "protocolo_id", "medicao_id", "categoria",
                     "medicao_vinculada_por", "medicao_vinculada_em")
# o que guarda o processo do SIGA: com uma linha destas, o processo criado pelo link nao se apaga (so' perde o vinculo)
_REFERENCIAS_PROCESSO = (("siga_leituras", "processo_id"), ("siga_movimentacoes", "processo_id"),
                         ("siga_pedidos", "processo_id"), ("siga_encerramentos", "processo_id"),
                         ("medicao_respostas_orgao", "siga_processo_id"))


def _processos_do_link(conn, medicao_id: int, codigo: str) -> dict:
    """O retrato dos processos do SIGA que o link pode mexer (`siga._ligar`: o ligado a' medicao, o do codigo e o que
    so' tem o nº do SIGA da medicao), antes de ligar, e o maior id: o desfazer volta estas linhas e tira o vinculo do
    processo que o link criou."""
    from app import siga
    linha = _linha_siga(conn, medicao_id)
    numero = siga.sem_espacos(linha["numero_processo"]) if linha and linha["numero_processo"] else None
    linhas = [dict(r) for r in conn.execute(
        f"SELECT id, {', '.join(_COLUNAS_PROCESSO)} FROM siga_processos WHERE medicao_id=? OR codigo=? "
        "OR (codigo IS NULL AND ? IS NOT NULL AND UPPER(numero)=UPPER(?))", (medicao_id, codigo, numero, numero))]
    return {"codigo": codigo, "maior_id": conn.execute("SELECT COALESCE(MAX(id), 0) FROM siga_processos").fetchone()[0],
            "linhas": linhas}


def envios_desfeitos(conn, medicao_ids: list[int]) -> set[int]:
    """Os ids dos eventos de envio (`ENVIO`) que o desfazer tirou: deixam de contar em toda leitura do envio."""
    out: set[int] = set()
    for i in range(0, len(medicao_ids), LOTE_AUDITORIA):
        lote = [str(x) for x in medicao_ids[i:i + LOTE_AUDITORIA]]
        out |= {int(r[0]) for r in conn.execute(
            "SELECT json_extract(depois, '$.envio_auditoria_id') FROM audit_log WHERE entidade='medicao' AND acao=? "
            f"AND entidade_id IN ({','.join('?' * len(lote))})", (ENVIO_DESFEITO, *lote)) if r[0] is not None}
    return out


def _acontecido_depois(conn, entidade_id: int, ev, permitidas: set[str]) -> bool:
    """Algum evento da medicao depois do envio, fora os que o proprio registro gravou na mesma transacao? Estes
    (`permitidas`, no maximo um de cada) sao os primeiros depois dele: a transacao (BEGIN IMMEDIATE) nao deixa outro
    escritor entrar no meio. O segundo do mesmo tipo (o nº do SIGA corrigido depois, outro link) ja' e' "depois"."""
    resta = set(permitidas)
    for (acao,) in conn.execute("SELECT acao FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND id>? "
                                "ORDER BY id", (str(entidade_id), ev["id"])):
        if acao not in resta:
            return True
        resta.discard(acao)
    return False


def desfazer_envio_externo(conn, usuario: dict, medicao_id: int, envio_id: int | None = None) -> None:
    """Desfaz o ultimo envio por fora da planilha/carta (o "Desfazer" de 15 s da tela): so' de quem registrou ou do
    administrador, ate' `desfazer.JANELA` depois e so' se nada aconteceu depois (sem boletim, revisao, outro envio,
    nº do SIGA corrigido...). Na 1a enviada a medicao volta a `planilha_gerada` e o pedido congelado no envio e'
    solto (o da medicao e o do reajuste que congelou junto); na revisao, so' o envio dela sai. O nº do SIGA criado pelo
    registro sai; o processo que o link ligou perde o vinculo (o criado agora, sem leitura, sai). O evento do envio
    fica na auditoria e um evento novo (`ENVIO_DESFEITO`) leva o antes completo e o id dele, que toda leitura do envio
    deixa de contar. `envio_id` (o `envio_auditoria_id` do registro, que a tela devolve): desfaz esse envio e recusa se
    outro envio entrou depois dele. A evidencia .eml que o registro inseriu sai; o arquivo, so' se nenhuma linha o cita.
    Recusas: `desfazer.NaoDesfaz` (409), `desfazer.SemPermissao` (403), ValueError (422)."""
    from app import desfazer, notas_envio
    eml_solto = None
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m is None:
            raise ValueError("Medição não encontrada")
        ev = conn.execute("SELECT id, usuario_id, depois, criado_em FROM audit_log WHERE entidade='medicao' "
                          "AND entidade_id=? AND acao=? ORDER BY id DESC LIMIT 1", (str(medicao_id), ENVIO)).fetchone()
        d = (_json_dict(ev["depois"]) or {}) if ev else {}
        if ev is None or d.get("origem") != "externo":
            raise ValueError("Esta medição não tem envio por fora da planilha/carta a desfazer")
        if envio_id is not None and ev["id"] != envio_id:
            raise desfazer.NaoDesfaz("Outro envio da planilha/carta foi registrado depois deste: o registro não se "
                                     "desfaz mais (corrija com um registro novo)")
        if ev["id"] in envios_desfeitos(conn, [medicao_id]):
            raise desfazer.NaoDesfaz("Este envio por fora já foi desfeito")
        desfazer.conferir(usuario, ev["usuario_id"], ev["criado_em"])
        if d.get("reserva_encerrada"):
            raise desfazer.NaoDesfaz(desfazer.ENCERROU_O_ENVIO)
        o_que = d.get("desfazer") or {}
        antes_ev = conn.execute("SELECT antes FROM audit_log WHERE id=?", (ev["id"],)).fetchone()["antes"]
        antes_ev = _json_dict(antes_ev) if antes_ev else None
        permitidas = {NUMERO_SIGA} if o_que.get("siga_numero_criado") else set()
        if d.get("link_siga"):
            permitidas |= {"protocolo.siga"}
        if m["estado"] != "planilha_enviada" or _acontecido_depois(conn, medicao_id, ev, permitidas):
            raise desfazer.NaoDesfaz("Algo aconteceu na medição depois do envio: o registro não se desfaz mais "
                                     "(corrija com um registro novo)")
        reajuste_id = o_que.get("reajuste_congelado_id")
        if reajuste_id is not None and _acontecido_depois(conn, reajuste_id, ev, set()):
            raise desfazer.NaoDesfaz("O reajuste que congelou com o envio mudou depois: o registro não se desfaz mais")
        feito: dict = {"envio_auditoria_id": ev["id"], "versao": d.get("versao")}
        if antes_ev:        # a 1a enviada: a medicao volta ao estado de antes e o pedido fica solto
            cur = conn.execute("UPDATE medicoes SET estado=?, planilha_enviada_em=?, planilha_envio_origem=? "
                               "WHERE id=? AND estado='planilha_enviada'",
                               (antes_ev["estado"], antes_ev.get("planilha_enviada_em"),
                                antes_ev.get("planilha_envio_origem"), medicao_id))
            db.exigir_uma_linha(cur, "A medição mudou enquanto o envio era desfeito: confira e tente de novo")
            if "valor_protocolado_centavos" in antes_ev:        # o envio era de versao anterior a' vigente: volta o dela
                conn.execute("UPDATE medicoes SET valor_protocolado_centavos=?, periodo_inicio=?, periodo_fim=? WHERE id=?",
                             (*(antes_ev[k] for k in _DA_VERSAO), medicao_id))
                feito.update({k: antes_ev[k] for k in _DA_VERSAO})
            feito.update(estado=antes_ev["estado"], planilha_enviada_em=antes_ev.get("planilha_enviada_em"),
                         planilha_envio_origem=antes_ev.get("planilha_envio_origem"))
        if reajuste_id is not None:
            r = conn.execute("SELECT planilha_enviada_em, planilha_envio_origem FROM medicoes WHERE id=?",
                             (reajuste_id,)).fetchone()
            cur = conn.execute("UPDATE medicoes SET planilha_enviada_em=NULL, planilha_envio_origem=NULL WHERE id=? "
                               "AND estado='prevista' AND planilha_enviada_em=?", (reajuste_id, d.get("enviado_em")))
            if cur.rowcount:
                auditoria.registrar(conn, usuario["id"], REAJUSTE_DESCONGELADO, "medicao", reajuste_id, dict(r),
                                    {"planilha_enviada_em": None, "planilha_envio_origem": None,
                                     "medicao_execucao_id": medicao_id, "envio_auditoria_id": ev["id"]})
                feito["reajuste_descongelado_id"] = reajuste_id
        if o_que.get("siga_numero_criado"):
            linha = _linha_siga(conn, medicao_id)
            if linha is not None:
                conn.execute("DELETE FROM medicao_protocolos WHERE id=? AND etapa='planilha'", (linha["id"],))
                auditoria.registrar(conn, usuario["id"], SIGA_NUMERO_DESFEITO, "medicao", medicao_id,
                                    {"numero_processo": linha["numero_processo"]},
                                    {"numero_processo": None, "envio_auditoria_id": ev["id"]})
                feito["numero_siga_desfeito"] = linha["numero_processo"]
        if o_que.get("siga_processos_antes"):
            feito["processos_siga"] = _voltar_processos(conn, o_que["siga_processos_antes"])
        if o_que.get("siga_ligado_pelo_numero"):
            from app import siga        # import local: siga importa medicoes
            if siga.desligar_pelo_numero(conn, usuario["id"], medicao_id, o_que["siga_ligado_pelo_numero"]):
                feito["processo_siga_desligado"] = o_que["siga_ligado_pelo_numero"]["id"]
        if d.get("eml") and o_que.get("eml_linha_inserida"):
            conn.execute("DELETE FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='evidencia_orgao' AND arquivo=?",
                         (medicao_id, d["eml"]))
            feito["eml_desfeito"] = d["eml"]
            if o_que.get("eml_arquivo_novo"):
                eml_solto = d["eml"]
        auditoria.registrar(conn, usuario["id"], ENVIO_DESFEITO, "medicao", medicao_id,
                            {"envio": d, "envio_antes": antes_ev, "estado": m["estado"],
                             "planilha_enviada_em": m["planilha_enviada_em"],
                             "planilha_envio_origem": m["planilha_envio_origem"]}, feito)
    # depois do COMMIT: o arquivo que o registro criou sai, sob o lock, so' se nenhuma linha o cita
    if eml_solto:
        notas_envio._remover_eml_sem_registro(conn, eml_solto)


def _voltar_processos(conn, retrato: dict) -> list[dict]:
    """Volta os processos do SIGA ao retrato de antes do link. O processo criado pelo link (id acima do maior de
    antes) sai, se nada o guarda; senao fica, sem vinculo, em Outros. -> o que mudou, para a auditoria."""
    mudou = []
    # primeiro o criado pelo link (so' o do codigo do link: o que o robo criou no meio tempo nao e' deste registro)
    for (pid,) in conn.execute("SELECT id FROM siga_processos WHERE id>? AND codigo=? AND par_medicao_id IS NULL",
                               (retrato.get("maior_id") or 0, retrato.get("codigo"))).fetchall():
        guardado = any(conn.execute(f"SELECT 1 FROM {t} WHERE {col}=? LIMIT 1", (pid,)).fetchone()
                       for t, col in _REFERENCIAS_PROCESSO)
        if guardado:
            conn.execute("UPDATE siga_processos SET contrato_id=NULL, protocolo_id=NULL, medicao_id=NULL, "
                         "categoria='outros' WHERE id=?", (pid,))
            mudou.append({"id": pid, "sem_vinculo": True})
        else:
            conn.execute("DELETE FROM siga_processos WHERE id=?", (pid,))
            mudou.append({"id": pid, "apagado": True})
    for r in retrato.get("linhas") or []:
        cur = conn.execute(f"UPDATE siga_processos SET {', '.join(c + '=?' for c in _COLUNAS_PROCESSO)} WHERE id=? AND par_medicao_id IS NULL",
                     (*(r[c] for c in _COLUNAS_PROCESSO), r["id"]))
        if cur.rowcount:
            mudou.append({"id": r["id"], "voltou": True})
    return mudou


def e_link(texto: str | None) -> bool:
    """O texto do "Nº do protocolo ou link do SIGA" e' um link (vai para o acompanhamento do processo): com esquema,
    comecando em "www." ou, sem esquema, no dominio do modelo de link do SIGA ("siga.exemplo/...?n=...")."""
    from app import siga               # import local: siga importa medicoes
    t = (texto or "").strip().lower()
    if "://" in t or t.startswith("www."):
        return True
    modelo = siga.link_do_processo("x" * 6)
    host = (urlsplit(modelo).hostname or "").lower() if modelo else ""
    return bool(host) and re.split(r"[/?#]", t, maxsplit=1)[0] == host


def conferir_envio_da_nova(dados: dict) -> None:
    """Recusas do envio por fora da Nova medicao que nao dependem da medicao (ValueError), antes de gravar os anexos:
    a data (valida e nao futura), o meio e o link do SIGA (que o acompanhamento recusaria depois)."""
    from app import siga               # import local: siga importa medicoes
    try:
        data = datetime.date.fromisoformat(dados.get("enviado_em") or "")
    except (TypeError, ValueError):
        raise ValueError("Informe a data do envio (AAAA-MM-DD)") from None
    tempo.conferir_data_digitada(data, "A data do envio")
    if not (dados.get("meio") or "").strip():
        raise ValueError("Informe o meio do envio (como a planilha/carta foi enviada)")
    texto = (dados.get("numero_protocolo") or "").strip()
    if e_link(texto):
        siga.extrair_codigo(texto)
    elif len(texto) > TETO_NUMERO_PROTOCOLO:
        raise ValueError(f"O nº do protocolo passa de {TETO_NUMERO_PROTOCOLO} caracteres: cole o link do SIGA ou só o nº")


def registrar_com_envio(conn, usuario_id: int, contrato_id: int, dados: dict, anexos: dict,
                        envio: dict | None = None, eml: tuple[str, bytes] | None = None,
                        documentos: list[dict] | None = None, arquivos_planilha: list[dict] | None = None,
                        carta_reajuste: dict | None = None) -> dict:
    """A Nova medicao numa transacao so' (#925): a 1a versao da planilha/carta (`registrar`) e, com `envio` ("Sim,
    enviada fora do sistema"), o envio por fora (`registrar_envio_externo`: o pedido congela, e o do reajuste que nasce
    junto tambem) e o link do SIGA, se colado (`siga.acompanhar_link_da_medicao`). TUDO OU NADA: a recusa de qualquer
    parte desfaz a medicao, para nao ficar uma medicao criada sem o envio que a pessoa informou. O `db.mutacao` e'
    reentrante: as tres partes rodam dentro da mesma transacao. A obra que nao envia a planilha/carta ao orgao (sem o
    passo "Planilha e carta", a MT-PAR) recusa o envio.
    #952: os documentos complementares anexados na abertura (`documentos`, ja' gravados no disco) entram na mesma
    transacao, e o historico grava o que faltou.
    #953 (Q5, Q9): `arquivos_planilha` (tipo, nome, arquivo, sha256, tamanho; ja' gravados no disco), o PDF da planilha
    e a planilha de reajuste e o PDF dela, que entram nas cartas montadas pelo sistema.
    #1078: `carta_reajuste` (nome, arquivo, sha256, tamanho; ja' gravada no disco), a carta do reajuste que foi ao orgao
    por fora junto com a planilha/carta: so' com o envio e com o reajuste registrado junto. Entra na principal, na
    versao 1 (`medicao_planilha_arquivos`, tipo `reajuste_carta`)."""
    from app import cartas_medicao, notas_envio, planilha_envio, siga  # import local: importam medicoes
    gravado: dict = {}
    try:
        with db.mutacao(conn):
            r = registrar(conn, usuario_id, contrato_id, dados, anexos)
            planilha_envio.gravar_documentos_da_abertura(conn, usuario_id, r["medicao_id"], contrato_id, dados["tipo"],
                                                         documentos or [])
            if arquivos_planilha:
                cartas_medicao.gravar_arquivos_da_abertura(conn, usuario_id, r["medicao_id"], arquivos_planilha)
            if envio is None:
                return r
            m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (r["medicao_id"],)).fetchone())
            if 1 not in medicoes.passos_das_medicoes(conn)(m):
                raise ValueError("Esta obra não envia a planilha/carta ao órgão: registre a medição sem o envio")
            texto = (envio.get("numero_protocolo") or "").strip()
            link = texto if e_link(texto) else None
            if link:            # antes do envio: o .eml e' a ultima escrita, e o link recusado nao chega a grava-lo
                siga.acompanhar_link_da_medicao(conn, usuario_id, r["medicao_id"], link)
            feito = registrar_envio_externo(conn, usuario_id, r["medicao_id"],
                                            {**envio, "numero_protocolo": None if link else texto}, eml,
                                            congelar_reajuste=dados.get("reajuste_centavos") is not None)
            gravado.update(feito.get("eml") or {})
            if carta_reajuste is not None:
                if not r.get("reajuste_medicao_id"):
                    raise ValueError("A carta do reajuste vai com o reajuste: informe o valor do reajuste")
                v = conn.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao DESC LIMIT 1",
                                 (r["medicao_id"],)).fetchone()
                cartas_medicao.inserir_arquivo(conn, usuario_id, r["medicao_id"], v["id"], "reajuste_carta",
                                               carta_reajuste["nome"], carta_reajuste["arquivo"],
                                               carta_reajuste["sha256"], carta_reajuste["tamanho"])
    except BaseException:
        # a transacao voltou atras (o COMMIT de fora falhou, ou algo depois do envio): o .eml que este registro criou
        # sai, se nenhuma linha o cita (`_remover_eml_sem_registro`, sob o lock de escrita)
        if gravado.get("novo"):
            notas_envio._remover_eml_sem_registro(conn, gravado["rel"])
        raise
    return {**r, "estado": "planilha_enviada"}


def dia_local(criado_em: str) -> str:
    return tempo.para_local(datetime.datetime.fromisoformat(criado_em)).date().isoformat()


def eventos_geracao(conn, medicao_ids: list[int], out: dict[int, list[dict]]) -> None:
    """Linha do tempo (#568): um evento por versao da planilha/carta gerada (a 1a e as revisoes), na hora do registro.
    #1079: a versao registrada DEPOIS de enviada por fora (a Nova medicao "ja' enviada", o lancamento retroativo) nao
    foi gerada aqui: o evento diz "registrada (envio feito por fora)" e fica no dia do envio, antes dele."""
    por_fora = _envios_por_fora(conn, medicao_ids)
    for i in range(0, len(medicao_ids), LOTE_AUDITORIA):
        lote = [str(x) for x in medicao_ids[i:i + LOTE_AUDITORIA]]
        for r in conn.execute(
                "SELECT a.entidade_id, a.depois, a.criado_em, u.nome FROM audit_log a "
                "LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE a.entidade='medicao' AND a.acao='medicao.planilha' AND a.entidade_id IN ({','.join('?' * len(lote))}) "
                "ORDER BY a.id", lote):
            d = _json_dict(r["depois"]) or {}
            versao = d.get("versao")
            if not isinstance(versao, int):
                versao = 1
            if isinstance(d.get("volta"), dict):
                # a descartada que depois se registrou como enviada foi ao orgao; a volta a ela e' o proprio envio, ja' dito
                if saiu := d["volta"].get("descartada"):
                    foi = saiu not in descartadas(conn, int(r["entidade_id"]))
                    out[int(r["entidade_id"])].append({"data": dia_local(r["criado_em"]), "texto": (
                        f"Revisão {saiu} da planilha/carta descartada{'' if foi else ', sem ter ido ao órgão'} ({d.get('motivo')})")
                        + (f" por {r['nome']}" if r["nome"] else "")})
                continue
            texto = "Planilha/carta gerada" if versao == 1 else f"Versão {versao} da planilha/carta gerada"
            if isinstance(d.get("recebida"), dict):     # #954: a planilha da resposta do orgao, sem "pelo sistema"
                texto = f"Versão {versao} da planilha/carta recebida na resposta do órgão"
                out[int(r["entidade_id"])].append({"data": dia_local(r["criado_em"]), "texto": texto + (
                    f" (usada como versão por {r['nome']})" if r["nome"] else "")})
                continue
            if d.get("motivo"):
                texto += f" (motivo: {d['motivo']})"
            # so' o dia (de Cuiaba), como os outros marcos do envio: com hora, o "enviada por fora" do mesmo dia
            # (so' data) ia para antes da geracao na ordenacao por texto
            dia = tempo.para_local(datetime.datetime.fromisoformat(r["criado_em"])).date().isoformat()
            enviada = por_fora.get((int(r["entidade_id"]), versao))
            if enviada and enviada < dia:
                qual = "Planilha/carta registrada" if versao == 1 else f"Versão {versao} da planilha/carta registrada"
                out[int(r["entidade_id"])].append({"data": enviada, "texto": (
                    f"{qual} por {r['nome']} (envio feito por fora)" if r["nome"] else f"{qual} (envio feito por fora)")})
                continue
            out[int(r["entidade_id"])].append({"data": dia,
                                               "texto": f"{texto} por {r['nome']}" if r["nome"]
                                               else f"{texto} pelo sistema"})


def _envios_por_fora(conn, medicao_ids: list[int]) -> dict[tuple[int, int], str]:
    """(medicao, versao) -> o dia do primeiro envio por fora da versao (o desfeito nao conta)."""
    desfeitos = envios_desfeitos(conn, medicao_ids)
    out: dict[tuple[int, int], str] = {}
    for i in range(0, len(medicao_ids), LOTE_AUDITORIA):
        lote = [str(x) for x in medicao_ids[i:i + LOTE_AUDITORIA]]
        for r in conn.execute(f"SELECT id, entidade_id, depois FROM audit_log WHERE entidade='medicao' AND acao=? "
                              f"AND entidade_id IN ({','.join('?' * len(lote))}) ORDER BY id", (ENVIO, *lote)):
            d = _json_dict(r["depois"]) or {}
            if r["id"] in desfeitos or d.get("origem") != "externo" or not isinstance(d.get("enviado_em"), str):
                continue
            chave = (int(r["entidade_id"]), int(d.get("versao") or 1))
            out[chave] = min(out.get(chave, d["enviado_em"]), d["enviado_em"])
    return out


def eventos_envio(conn, medicao_ids: list[int], out: dict[int, list[dict]]) -> None:
    """Linha do tempo: um evento por envio da planilha/carta, na data do envio (como a assinatura). O envio por fora
    desfeito (`desfazer_envio_externo`) nao aparece."""
    desfeitos = envios_desfeitos(conn, medicao_ids)
    for i in range(0, len(medicao_ids), LOTE_AUDITORIA):
        lote = [str(x) for x in medicao_ids[i:i + LOTE_AUDITORIA]]
        for r in conn.execute(
                "SELECT a.id, a.entidade_id, a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE a.entidade='medicao' AND a.acao=? AND a.entidade_id IN ({','.join('?' * len(lote))}) "
                "ORDER BY a.id", (ENVIO, *lote)):
            if r["id"] in desfeitos:
                continue
            d = _json_dict(r["depois"]) or {}
            envio = None
            if d.get("enviado_em") is None and isinstance(d.get("envio_id"), int):
                # envio pelo sistema (#282): a auditoria guarda o e-mail; data e assunto vem de `envios`
                envio = conn.execute("SELECT e.enviado_em, e.assunto, dev.destinatario FROM envios e "
                                     "LEFT JOIN medicao_planilha_devolucoes dev ON dev.envio_id=e.id WHERE e.id=?",
                                     (d["envio_id"],)).fetchone()
            try:
                versao = int(d.get("versao") or 1)
                if envio:
                    data = tempo.iso_utc(envio["enviado_em"])
                    dia = tempo.para_local(datetime.datetime.fromisoformat(envio["enviado_em"])).date().isoformat()
                else:
                    data = dia = datetime.date.fromisoformat(d["enviado_em"]).isoformat()
            except (ValueError, TypeError, KeyError):
                continue
            qual = "Planilha/carta" if versao == 1 else f"Versão {versao} da planilha/carta"
            como = "por fora" if d.get("origem") == "externo" else "pelo sistema"
            detalhe = ", ".join(x for x in (d.get("meio"), d.get("origem") == "externo" and d.get("numero_oficio") and
                                            f"ofício {d['numero_oficio']}",
                                            d.get("numero_protocolo") and f"protocolo {d['numero_protocolo']}",
                                            d.get("link_siga") and "link do SIGA",
                                            # #954: a revisao respondida na conversa do envio anterior, ou nao
                                            "na_conversa" in d and ("na mesma conversa" if d["na_conversa"]
                                                                    else "em e-mail novo"),
                                            envio and f"assunto: {envio['assunto']}") if x)
            if envio and envio["destinatario"]:
                texto = f"{qual} não entregue a {envio['destinatario']}. Tentativa em {_data_br(dia)}"
            else:
                texto = f"{qual} enviada {como} em {_data_br(dia)}" + (f" ({detalhe})" if detalhe else "")
            out[int(r["entidade_id"])].append({"data": data, "texto": f"{texto} por {r['nome']}" if r["nome"]
                                               else f"{texto} pelo sistema"})

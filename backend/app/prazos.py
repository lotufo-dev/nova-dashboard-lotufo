"""Prazo do contrato (spec 2026-09-21 §7.3 e §7.4), bloco 7.

O relogio e' a EXECUCAO. Vigencia so' conta onde o orgao nao prorroga sozinho. Paralisacao aberta
suspende o relogio. Instrumento retroativo e' sinalizado, nunca recusado. Em encerramento os avisos de
prazo param e fica so' a comunicacao de conclusao.
"""
import calendar
import datetime
import json
import math
import re
from decimal import Decimal
from fractions import Fraction

from app import nome_obra
from app import avisos as _av, contratos, dinheiro, tempo, texto

# Os limites do prazo da obra, num lugar so' (spec de 21/09/2026, §11, aviso "Execução vencendo": 60 dias do fim,
# critico aos 30). Valem para os avisos, o farol da lista de Obras (que sai dos avisos), a aba Prazos, o numero dos
# dias e as linhas do tempo da pagina da obra: tudo passa por `nivel_do_prazo`.
DIAS_EXECUCAO, DIAS_CRITICO, DIAS_VIGENCIA = 60, 30, 60


def nivel_do_prazo(dias: int | None, limite: int = DIAS_EXECUCAO) -> str:
    """`critico` a ate' DIAS_CRITICO dias do fim (ou vencido), `atencao` a ate' `limite` dias, senao `normal`."""
    if dias is None:
        return "normal"
    return "critico" if dias <= DIAS_CRITICO else "atencao" if dias <= limite else "normal"


def _dias_a_cobrar(estado: str, s: dict) -> tuple[int | None, int | None]:
    """(dias ate' o fim da execucao, dias ate' o fim da vigencia) da obra, nulos onde nao ha' prazo a cobrar: a regra
    unica dos avisos, das telas e dos Vencimentos da Inicio. So' a obra ativa e fora do encerramento tem prazo a cobrar.
    A execucao da obra paralisada nao conta (D16: Lei 14.133, art. 115, par. 5o), nem a sem prazo conhecido (#662:
    `dias_execucao` nulo). A vigencia que o orgao prorroga junto com a execucao tambem nao."""
    if estado != "ativo" or s["encerramento"]:
        return None, None
    return None if s["paralisacao"] else s["dias_execucao"], None if s["vigencia_automatica"] else s["dias_vigencia"]


def _niveis(estado: str, s: dict) -> tuple[str, str]:
    """(nivel da execucao, nivel da vigencia) da obra, dos prazos a cobrar (`_dias_a_cobrar`)."""
    execucao, vigencia = _dias_a_cobrar(estado, s)
    return nivel_do_prazo(execucao, DIAS_EXECUCAO), nivel_do_prazo(vigencia, DIAS_VIGENCIA)


ENDOSSO_PRAZO, ENDOSSO_JANELA = 5, 60


def _d(s: str | None) -> datetime.date | None:
    """Data do banco; ilegivel (cadastro antigo) vira None em vez de derrubar a tela."""
    try:
        return datetime.date.fromisoformat(s[:10]) if s else None
    except ValueError:
        return None


def _br(s: str | None) -> str:
    return f"{s[8:10]}/{s[5:7]}/{s[:4]}" if s else ""


def _instrumentos_prazo(conn, contrato_id: int) -> list[dict]:
    """Aditivos e apostilamentos de prazo assinados, em ordem, cada um com a execucao que ele prorroga, o sinal de
    retroativo (assinado depois do fim da execucao anterior) e `contado`, a posicao entre os termos de prazo da mesma
    forma. O que outro termo corrigiu fica de fora e guarda o lugar na contagem; a correcao com o mesmo numero e o
    corrigido sao um termo so' (`contratos.termos_que_valem`)."""
    c = conn.execute("SELECT execucao_fim FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    exe_ant = c["execucao_fim"] if c else None
    out, conta = [], {}
    for a in contratos.termos_que_valem(conn, contrato_id):
        if not a["de_prazo"]:
            continue
        forma = a.get("forma") or "termo_aditivo"
        a["contado"] = conta[forma] = conta.get(forma, 0) + 1
        if not a["nova_execucao_fim"] and not a["nova_vigencia_fim"]:
            continue
        a["retroativo"] = bool(exe_ant and a["data_assinatura"] and a["data_assinatura"] > exe_ant)
        a["execucao_anterior"] = exe_ant
        exe_ant = a["nova_execucao_fim"] or exe_ant
        out.append(a)
    return out


def _execucao_sem_prazo(insts: list[dict], exe: str | None, hoje: datetime.date) -> dict | None:
    """Issue #662: o fim de execucao registrado ja' passou e ha' instrumento de prazo assinado DEPOIS dele que
    prorroga a vigencia sem trazer a execucao (e nenhum mais novo que a traga). O que se sabe e' so' isso: o ultimo
    prazo de execucao registrado terminou e o contrato foi prorrogado; o prazo de execucao de hoje nao esta' no
    cadastro. Devolve {aditivo_em, execucao_fim} (o mais novo desses instrumentos), ou None. Nada e' inferido."""
    exe_d = _d(exe)
    if not exe_d or exe_d >= hoje:
        return None
    depois = []
    for a in insts:
        if a["nova_execucao_fim"]:
            depois = []          # este traz a execucao: os de so' vigencia anteriores a ele nao contam
        elif a["nova_vigencia_fim"] and (a["data_assinatura"] or "")[:10] > exe[:10]:
            depois.append(a)
    return {"aditivo_em": depois[-1]["data_assinatura"][:10], "execucao_fim": exe[:10]} if depois else None


def execucao_sem_prazo(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict | None:
    """`_execucao_sem_prazo` da obra, para quem nao precisa da `situacao` inteira (cabecalho da pagina da obra)."""
    exe = contratos.vigente(conn, contrato_id).get("execucao_fim_vigente")
    return _execucao_sem_prazo(_instrumentos_prazo(conn, contrato_id), exe, hoje or tempo.hoje_local())


def _outros(conn, contrato_id: int, tipo: str) -> list[dict]:
    return [{**dict(r), "dados": json.loads(r["dados"] or "{}")} for r in conn.execute(
        "SELECT * FROM instrumentos WHERE contrato_id=? AND tipo=? ORDER BY data, id", (contrato_id, tipo))]


def _paralisacao(conn, contrato_id: int) -> dict | None:
    """A ultima paralisacao sem reinicio depois dela."""
    eventos = sorted(_outros(conn, contrato_id, "paralisacao") + _outros(conn, contrato_id, "reinicio"),
                     key=lambda x: (x["data"], x["id"]))
    if eventos and eventos[-1]["tipo"] == "paralisacao":
        return {"desde": eventos[-1]["data"], "numero": eventos[-1]["numero"]}
    return None


def paradas_na_competencia(conn, competencia: str) -> set[int]:
    """As obras paralisadas a competencia inteira (AAAA-MM): a ordem ja' valia no dia 1º e nenhum reinicio saiu ate' o fim do
    mes. A paralisada no meio do mes, ou depois dele, trabalhou nele e ainda tem o que medir; a reiniciada nele, tambem."""
    paradas: set[int] = set()
    for r in conn.execute("SELECT contrato_id, tipo, data FROM instrumentos WHERE tipo IN ('paralisacao','reinicio') "
                          "AND substr(data, 1, 7) <= ? ORDER BY data, id", (competencia,)):
        if r["tipo"] == "reinicio":
            paradas.discard(r["contrato_id"])
        elif r["data"][:10] <= f"{competencia}-01":
            paradas.add(r["contrato_id"])
    return paradas


def _regras(conn, c: dict) -> dict:
    if not c.get("orgao_id"):
        return {}
    r = conn.execute("SELECT regras FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
    return json.loads(r["regras"] or "{}") if r else {}


def _pleito(conn, contrato_id: int, tipo: str) -> dict | None:
    r = conn.execute("SELECT * FROM pleitos WHERE contrato_id=? AND tipo=? AND situacao='enviado' "
                     "ORDER BY enviado_em DESC, id DESC LIMIT 1", (contrato_id, tipo)).fetchone()
    return dict(r) if r else None


def _pedido_em_curso(conn, contrato_id: int, insts: list[dict] | None = None) -> dict | None:
    """O pedido de prorrogacao enviado e ainda sem resposta: o ultimo pleito de prazo enviado, a menos que um
    instrumento de prazo tenha sido assinado no dia do envio ou depois (qualquer um deles atende o pedido) ou que o
    orgao o tenha indeferido (`prorrogacao_respostas`, docs/adr/0027). O deferido continua em curso, esperando o
    termo aditivo no cadastro, e leva a resposta em `resposta`."""
    pedido = _pleito(conn, contrato_id, "prazo")
    insts = _instrumentos_prazo(conn, contrato_id) if insts is None else insts
    if pedido and any((a["data_assinatura"] or "") >= pedido["enviado_em"][:10] for a in insts):
        return None
    if pedido:
        resposta = resposta_da_prorrogacao(conn, pedido["id"])
        if resposta and resposta["resultado"] == "indeferido":
            return None
        pedido["resposta"] = resposta
    return pedido


# --- resposta do orgao ao pedido de prorrogacao (pedidos comuns de 03/12/2026; docs/adr/0027) ----------------------

RESULTADOS_PRORROGACAO = ("indeferido", "deferido", "sem_efeito")
_DATA_ISO = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def _resposta(r) -> dict:
    return {k: r[k] for k in ("id", "pleito_id", "resultado", "data", "documento", "texto", "corrige_resposta_id",
                              "criado_em")}


def resposta_da_prorrogacao(conn, pleito_id: int) -> dict | None:
    """A resposta que vale para o pedido: a mais recente (a correcao e' resposta nova); anulada ('sem_efeito'),
    nenhuma."""
    r = conn.execute("SELECT * FROM prorrogacao_respostas WHERE pleito_id=? ORDER BY id DESC LIMIT 1",
                     (pleito_id,)).fetchone()
    return _resposta(r) if r and r["resultado"] != "sem_efeito" else None


def registrar_resposta_prorrogacao(conn, usuario_id: int, pleito_id: int, resultado: str, data: str,
                                   documento: str | None = None, texto: str | None = None,
                                   hoje: datetime.date | None = None) -> int:
    """Registra a resposta do orgao ao pedido de prorrogacao enviado mais recente da obra, com a auditoria.
    'indeferido' encerra o pedido; 'deferido' o mantem esperando o termo aditivo; 'sem_efeito' anula a anterior.
    Havendo resposta anterior no mesmo pedido, a nova a corrige (`corrige_resposta_id`)."""
    from app import auditoria, db           # import tardio, como nas outras escritas deste modulo
    hoje = hoje or tempo.hoje_local()
    documento = (documento or "").strip() or None
    texto = (texto or "").strip() or None
    if resultado not in RESULTADOS_PRORROGACAO:
        raise ValueError("Resposta inválida: indeferido, deferido ou registro sem efeito")
    try:
        dia = datetime.date.fromisoformat(data) if _DATA_ISO.match(data or "") else None
    except ValueError:
        dia = None
    with db.mutacao(conn):
        r = conn.execute("SELECT * FROM pleitos WHERE id=?", (pleito_id,)).fetchone()
        if r is None:
            raise ValueError("Pedido não encontrado")
        p = dict(r)
        if p["tipo"] != "prazo" or p["situacao"] != "enviado":
            raise ValueError("Só se registra a resposta do órgão em pedido de prorrogação enviado")
        ultimo = _pleito(conn, p["contrato_id"], "prazo")
        if ultimo and ultimo["id"] != p["id"]:
            raise ValueError(f"Registre a resposta no pedido mais recente ({ultimo['numero_oficio'] or 'ofício sem número'})")
        insts = _instrumentos_prazo(conn, p["contrato_id"])
        if any((a["data_assinatura"] or "") >= p["enviado_em"][:10] for a in insts):
            raise ValueError("O pedido já foi atendido por um instrumento de prazo: não há resposta a registrar")
        a = conn.execute("SELECT * FROM prorrogacao_respostas WHERE pleito_id=? ORDER BY id DESC LIMIT 1",
                         (pleito_id,)).fetchone()
        anterior = _resposta(a) if a else None
        if resultado == "sem_efeito" and (anterior is None or anterior["resultado"] == "sem_efeito"):
            raise ValueError("Não há resposta registrada neste pedido para deixar sem efeito")
        if dia is None:
            raise ValueError("Data inválida: use AAAA-MM-DD")
        if dia.isoformat() < str(p["enviado_em"])[:10]:
            raise ValueError(f"Data da resposta anterior ao envio do pedido ({_br(str(p['enviado_em'])[:10])})")
        if dia > hoje:
            raise ValueError("Data da resposta futura")
        if documento and len(documento) > 300:
            raise ValueError("Documento longo demais")
        rid = conn.execute("INSERT INTO prorrogacao_respostas (pleito_id, resultado, data, documento, texto, "
                           "corrige_resposta_id, usuario_id) VALUES (?,?,?,?,?,?,?)",
                           (pleito_id, resultado, dia.isoformat(), documento, texto,
                            anterior["id"] if anterior else None, usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "prorrogacao.resposta", "pleito", pleito_id, anterior,
                            {"resposta_id": rid, "resultado": resultado, "data": dia.isoformat(),
                             "documento": documento, "texto": texto, "contrato_id": p["contrato_id"],
                             "corrige_resposta_id": anterior["id"] if anterior else None})
    return rid


def situacao(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    v = contratos.vigente(conn, contrato_id)
    regras = _regras(conn, v)
    insts = _instrumentos_prazo(conn, contrato_id)
    pedido = _pedido_em_curso(conn, contrato_id, insts)
    exe, vig = v.get("execucao_fim_vigente"), v.get("vigencia_fim_vigente")
    exigida = v.get("folga_vigencia_dias") if v.get("folga_vigencia_dias") is not None \
        else regras.get("folga_vigencia_dias")
    exe_d, vig_d = _d(exe), _d(vig)
    real = (vig_d - exe_d).days if exe_d and vig_d else None
    endosso = None
    if insts:
        ult = insts[-1]
        endossos = _outros(conn, contrato_id, "endosso_garantia")
        entregue = any((e["dados"].get("referente") and e["dados"]["referente"] in ult["chaves"])
                       or e["data"] >= (ult["data_assinatura"] or "") for e in endossos)
        assinado = _d(ult["data_assinatura"])
        dias = (hoje - assinado).days if assinado else None
        endosso = {"instrumento": ult.get("numero") or ult.get("chave_cadastro"), "chave": ult.get("chave_cadastro"),
                   "assinado_em": ult["data_assinatura"], "dias": dias, "entregue": entregue}
    enc = None
    if v.get("encerramento_iniciado_em"):
        marcos = {m["dados"].get("marco"): m["data"] for m in _outros(conn, contrato_id, "marco_encerramento")}
        enc = {"desde": v["encerramento_iniciado_em"], "marcos": marcos,
               "conclusao_comunicada": _pleito(conn, contrato_id, "conclusao") is not None}
    # #662: sem prazo de execucao conhecido nao ha' dias a contar (nem aviso, nem selo de vencido); a data fica
    sem_prazo = _execucao_sem_prazo(insts, exe, hoje)
    s = {"execucao_fim": exe, "dias_execucao": (exe_d - hoje).days if exe_d and not sem_prazo else None,
         "execucao_sem_prazo": sem_prazo,
         "vigencia_fim": vig, "dias_vigencia": (vig_d - hoje).days if vig_d else None,
         "vigencia_automatica": bool(regras.get("vigencia_automatica")),
         "folga": {"exigida": exigida, "real": real,
                   "quebrada": exigida is not None and real is not None and real < exigida},
         "paralisacao": _paralisacao(conn, contrato_id), "pedido": pedido, "instrumentos": insts,
         "endosso": endosso, "encerramento": enc}
    # o nivel de cada prazo, para a tela so' mostrar (aba Prazos, numero dos dias e linhas do tempo da pagina da obra)
    s["nivel_execucao"], s["nivel_vigencia"] = _niveis(v["estado"], s)
    return s


def resumo(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict:
    """O prazo de uma obra para a lista de Obras (mapa de 2026-09-28, mudanca A9): os dias ate' o fim da
    execucao e da vigencia, se o orgao prorroga a vigencia junto, e o pedido de prorrogacao em curso (enviado e
    ainda sem instrumento), com os dias desde o envio."""
    hoje = hoje or tempo.hoje_local()
    s = situacao(conn, contrato_id, hoje)
    p = s["pedido"]
    enviado = _d(p["enviado_em"]) if p else None
    return {"dias_execucao": s["dias_execucao"], "dias_vigencia": s["dias_vigencia"],
            "vigencia_automatica": s["vigencia_automatica"],
            "paralisada_desde": s["paralisacao"]["desde"] if s["paralisacao"] else None,
            "pedido_prorrogacao": {"enviado_em": p["enviado_em"][:10], "numero_oficio": p.get("numero_oficio"),
                                   "dias": (hoje - enviado).days if enviado else None} if p else None}


# Numero do termo no formato contrato/ano/tipo/termo ("099/2020/01/14", "088/2023/02/10-SINFRA"): o
# ultimo bloco e' o numero do termo. Termo 00 e' o proprio contrato.
# So' o sufixo institucional (ex.: "-SINFRA") pode seguir; qualquer outro resto invalida a leitura.
_TERMO_NO_NUMERO = re.compile(r"\s*\d+/\d{4}/\d{1,2}/(\d{1,3})(-[A-Z]+)?\s*")


def _ordinal(a: dict, contado: int) -> int:
    """Issue #261: o ordinal do termo sai do numero (sufixo /14), depois do `ordinal` do cadastro e so' na
    falta dos dois da contagem dos instrumentos carregados (cadastro parcial escreveria "1º" no 14º)."""
    m = _TERMO_NO_NUMERO.fullmatch(a.get("numero") or "")
    if m and int(m.group(1)) > 0:
        return int(m.group(1))
    return a.get("ordinal") or contado


def pedidos_de_valor(conn, contrato_id: int) -> list[dict]:
    """Issue #398: os pedidos de aditivo de valor (RPFO, readequacao) do cadastro, do mais recente ao mais antigo,
    cada um com o aditivo que o atendeu: o primeiro aditivo de valor (acrescimo de execucao) assinado no dia do envio ou depois (a mesma
    ligacao por data do pedido de prorrogacao, em `situacao`), ou None (sem resposta). O ordinal do termo e' o de
    `_ordinal`, contado entre os termos aditivos assinados do contrato na falta dele."""
    aditivos, conta = [], {}
    for a in contratos.termos_que_valem(conn, contrato_id):
        if not a["data_assinatura"] or a["anulado"]:
            continue
        forma = a.get("forma") or "termo_aditivo"
        conta[forma] = conta.get(forma, 0) + 1
        # acrescimo de execucao: supressao (delta negativo) e aditivo de reajuste (SES, #262) nao respondem a RPFO
        if a["tipo"] in ("valor", "misto") and a["delta_valor_centavos"] > 0 and a.get("natureza") != "reajuste":
            nome = "TA" if forma == "termo_aditivo" else "apostilamento"
            aditivos.append({"numero": a["numero"], "data_assinatura": a["data_assinatura"],
                             "rotulo": f"{_ordinal(a, conta[forma])}º {nome}"})
    out = []
    for p in conn.execute("SELECT id, numero_oficio, enviado_em, valor_centavos, objeto FROM pleitos "
                          "WHERE contrato_id=? AND tipo='valor' AND situacao='enviado' "
                          "ORDER BY enviado_em DESC, id DESC", (contrato_id,)):
        p = dict(p)
        p["atendido_por"] = next((a for a in aditivos if a["data_assinatura"] >= (p["enviado_em"] or "")[:10]), None)
        out.append(p)
    return out


def historico_texto(conn, contrato_id: int) -> str:
    """Secao "1. HISTORICO DO CONTRATO" da carta de prazo: um paragrafo por instrumento de prazo, com o
    ordinal do termo (`_ordinal`), contado por forma (termo aditivo x termo de apostilamento) na falta dele."""
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    linhas = [f"O Contrato n.º {c['numero_instrumento']} tem execução original até "
              f"{_br(c['execucao_fim'])} e vigência original até {_br(c['vigencia_fim'])}."]
    for a in _instrumentos_prazo(conn, contrato_id):
        forma = a.get("forma") or "termo_aditivo"
        nome = "termo aditivo" if forma == "termo_aditivo" else "termo de apostilamento"
        partes = []
        if a["nova_execucao_fim"]:
            partes.append(f"término da execução em {_br(a['nova_execucao_fim'])}")
        if a["nova_vigencia_fim"]:
            partes.append(f"{'' if partes else 'término '}da vigência em {_br(a['nova_vigencia_fim'])}")
        linhas.append(f"O {_ordinal(a, a['contado'])}º {nome} n.º {a['numero'] or 's/n'} foi assinado em "
                      f"{_br(a['data_assinatura'])}, com {' e '.join(partes)}.")
    return "\n\n".join(linhas)


MESES_RITMO = 6
TETO_DIAS = 3650   # o mesmo teto do pedido na API (api_pleitos.CriarIn.dias)
ACIMA_DO_TETO = "No ritmo dos últimos 6 meses o pedido passaria de 3.650 dias, o máximo."


def _somar_meses(d: datetime.date, n: int) -> datetime.date:
    """`d` mais `n` meses no calendario; dia que o mes nao tem vira o ultimo dele (31/01 + 1 = 28/02)."""
    a, m = divmod(d.month - 1 + n, 12)
    ano, mes = d.year + a, m + 1
    return datetime.date(ano, mes, min(d.day, calendar.monthrange(ano, mes)[1]))


def _mm_aaaa(comp: str) -> str:
    return f"{comp[5:7]}/{comp[:4]}"


def sugestao_dias(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict:
    """Issue #292 (spec 2026-10-20 §4 item 3): os dias de prorrogacao que a carta de prazo sugere. Ritmo = medido
    de EXECUCAO nas `MESES_RITMO` competencias fechadas (as anteriores ao mes de `hoje`) dividido por elas,
    arredondado uma vez a centavos (e' esse o ritmo da tela e o da conta); meses que faltam = saldo a executar (o de
    `paineis.saldo`: vigente de execucao menos o medido de execucao e projeto, #262, #742) / ritmo. O ritmo fica so'
    com a execucao (decisao do dono de 16/11/2026, docs/adr/0012): projeto pago nao e' obra andando; conclusao estimada = `hoje` mais esses meses
    no calendario (a fracao do ultimo mes arredonda para cima); dias = conclusao estimada menos o fim de execucao
    vigente. Sem fim de execucao, sem saldo, sem ritmo, com conclusao ate' o fim vigente ou acima do teto do pedido,
    `dias` e' None e `motivo` diz por que. E' so' sugestao: a pessoa confirma ou muda o numero ao criar o oficio, e o
    envio segue o caminho de sempre (carta, assinado, envio)."""
    from app import paineis   # paineis -> avisos; aqui dentro para nao virar ciclo de import
    hoje = hoje or tempo.hoje_local()
    sal = paineis.saldo(conn, contrato_id)
    exe = contratos.vigente(conn, contrato_id).get("execucao_fim_vigente")
    exe_d = _d(exe)
    primeiro = hoje.replace(day=1)
    meses = [_somar_meses(primeiro, -i).strftime("%Y-%m") for i in range(MESES_RITMO, 0, -1)]
    # o medido de EXECUCAO da janela, nos estados do medido de `paineis.saldo` (atestado ou protocolado): o projeto
    # entra no saldo, nao no ritmo (#742, docs/adr/0012). Soma em Python
    medido = sum(r["v"] for r in conn.execute(
        "SELECT COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) AS v FROM medicoes "
        f"WHERE contrato_id=? AND tipo='execucao' AND estado IN ({','.join('?' * len(paineis.ESTADOS_VALIDOS))}) "
        f"AND competencia IN ({','.join('?' * len(meses))})", (contrato_id, *paineis.ESTADOS_VALIDOS, *meses)))
    saldo = sal["saldo_centavos"]
    ritmo = dinheiro._aplicar(Decimal(medido) / MESES_RITMO, "round2") if medido > 0 else None
    out = {"saldo_centavos": saldo, "medido_periodo_centavos": medido, "meses": MESES_RITMO, "de": meses[0],
           "ate": meses[-1], "ritmo_centavos": ritmo, "execucao_fim": exe, "novo_fim": None, "dias": None,
           "motivo": None}
    janela = f"de {_mm_aaaa(meses[0])} a {_mm_aaaa(meses[-1])}"
    if not exe_d:
        return {**out, "motivo": "Sem fim de execução no cadastro: não há de onde contar os dias."}
    if saldo <= 0:
        return {**out, "motivo": "Sem saldo a executar: não há dias a sugerir."}
    if medido <= 0:
        return {**out, "motivo": f"Sem medição de execução {janela}: sem ritmo para sugerir os dias."}
    if not ritmo:
        return {**out, "motivo": f"Ritmo {janela} abaixo de R$ 0,01/mês: sem ritmo para sugerir os dias."}
    faltam = Fraction(saldo, ritmo)   # meses, exato (sem float), com o mesmo ritmo que a tela mostra
    inteiros = math.floor(faltam)
    try:
        fim = _somar_meses(hoje, inteiros)
        resto = faltam - inteiros   # mes exato: o mes seguinte nem entra na conta (perto do ano 9999 ele nao existe)
        extra = math.ceil((_somar_meses(hoje, inteiros + 1) - fim).days * resto) if resto else 0
        conclusao = fim + datetime.timedelta(days=extra)
    except (ValueError, OverflowError):   # saldo enorme num ritmo irrisorio: a data passaria do ano 9999
        return {**out, "motivo": ACIMA_DO_TETO}
    dias = (conclusao - exe_d).days
    if dias <= 0:
        return {**out, "novo_fim": conclusao.isoformat(),
                "motivo": f"No ritmo {janela} a obra termina em {_br(conclusao.isoformat())}, até o fim da execução "
                          f"({_br(exe)}): não há dias a pedir."}
    if dias > TETO_DIAS:
        return {**out, "novo_fim": conclusao.isoformat(), "motivo": ACIMA_DO_TETO}
    return {**out, "novo_fim": conclusao.isoformat(), "dias": dias}


def competencias_restantes(hoje: datetime.date, execucao_fim: datetime.date) -> int:
    """Issue #803: as competencias que restam ate' o fim da execucao, do mes de `hoje` ao mes do fim, as duas contadas
    (a de hoje ainda nao fechou: a medicao dela esta' por vir)."""
    return (execucao_fim.year - hoje.year) * 12 + execucao_fim.month - hoje.month + 1


def necessario_por_mes(saldo_centavos: int, competencias: int) -> int:
    """Issue #803: quanto medir por mes para zerar `saldo_centavos` em `competencias` meses, arredondado uma vez a
    centavos, como o ritmo. Uma conta so' para o valor cheio (a comparacao com o ritmo) e para o da cota (a tela)."""
    return dinheiro._aplicar(Decimal(saldo_centavos) / competencias, "round2")


def ritmo_e_prazo(conn, contrato_id: int, hoje: datetime.date | None = None) -> dict:
    """Issue #655: o ritmo do painel "Prazo" da pagina da obra. E' a conta de `sugestao_dias`, so' mostrada: ritmo
    mensal e conclusao estimada nesse ritmo (o saldo a executar e o fim da execucao sairam daqui com os cartoes que
    os mostravam: a tela os tem no topo e na linha do tempo).

    Issue #803: o NECESSARIO por mes para terminar no prazo, `necessario_centavos` = saldo a executar (o mesmo do
    ritmo, `paineis.saldo`) / `competencias_restantes` (do mes de hoje ao mes do fim da execucao vigente, as duas
    contadas). Os dois ficam None onde nao ha' prazo a cumprir: sem fim de execucao (ou sem prazo de execucao
    conhecido, #662), sem saldo, execucao vencida, obra parada, encerrada ou com medicao final.

    `situacao`: "no_prazo" quando o ritmo e' igual ou maior que o necessario; "atrasa", com `dias_alem` (os dias da
    conclusao estimada alem do fim da execucao), quando o ritmo fica abaixo do necessario ou a execucao ja' venceu;
    None quando a conta nao fecha (sem fim de execucao, sem saldo ou sem medicao na janela). Ritmo abaixo do
    necessario poe sempre a conclusao depois do fim da execucao (ela conta os meses a partir do dia de hoje); o
    contrario nao vale: no ritmo do necessario a conclusao estimada pode passar do fim por menos de um mes, porque o
    necessario conta inteira a competencia de hoje, que ainda vai ser medida. Acima do teto do pedido (`TETO_DIAS`)
    a conta tambem nao fecha: ritmo tao baixo (obra que mal comecou ou quase parada) nao representa a obra, e uma
    conclusao decadas a frente nao e' informacao; `conclusao`, `situacao` e `dias_alem` ficam None. Valores cheios,
    como os da sugestao."""
    hoje = hoje or tempo.hoje_local()
    s = sugestao_dias(conn, contrato_id, hoje)
    conclusao, exe = _d(s["novo_fim"]), _d(s["execucao_fim"])
    dias = (conclusao - exe).days if conclusao and exe else None
    # #803: execucao vencida (no dia do fim ainda nao venceu) ou sem saldo: nao ha' competencia que reste nem o que
    # dividir. Sem prazo de execucao conhecido (#662) a execucao registrada ja' venceu: cai aqui tambem
    restam = competencias_restantes(hoje, exe) if exe and exe >= hoje and s["saldo_centavos"] > 0 else None
    if dias is not None and dias > TETO_DIAS:
        conclusao = dias = None
    # #662: sem prazo de execucao conhecido nao ha' com o que comparar a conclusao (a conta nao fecha); a data fica
    if dias is not None and execucao_sem_prazo(conn, contrato_id, hoje):
        conclusao = dias = None
    # so' a obra ativa, fora do encerramento e sem paralisacao tem prazo a cobrar (`_niveis`): na que ja' fez a
    # medicao final, encerrou ou esta' parada, "N dias alem do prazo" pelo ritmo nao e' informacao
    v = contratos.vigente(conn, contrato_id)
    if v["estado"] != "ativo" or v.get("encerramento_iniciado_em") or _paralisacao(conn, contrato_id):
        conclusao = dias = restam = None
    necessario = necessario_por_mes(s["saldo_centavos"], restam) if restam else None
    ritmo = s["ritmo_centavos"]
    no_ritmo = necessario is not None and ritmo is not None and ritmo >= necessario
    atrasa = not no_ritmo and dias is not None and dias > 0
    return {"ritmo_centavos": ritmo,
            "necessario_centavos": necessario, "competencias_restantes": restam,
            "conclusao": conclusao.isoformat() if conclusao and dias is not None else None,
            "situacao": "no_prazo" if no_ritmo else "atrasa" if atrasa else None,
            "dias_alem": dias if atrasa else None}


# A regua do andamento (decisao do dono de 18/11/2026, issue #822). O corte: a partir de ADIANTADA_DESDE_PCT do
# necessario, adiantada; de ATENCAO_DESDE_PCT ate' ele, atencao; abaixo, devagar. Fica fora da regua a obra com ate'
# COMPETENCIAS_PRAZO_NO_FIM competencias de prazo pela frente (o necessario vira o saldo inteiro em um ou dois meses),
# a que tem pedido de prorrogacao sem resposta e a que nao tem medicao de execucao nas COMPETENCIAS_SEM_MEDICAO
# ultimas competencias fechadas (parada de fato).
ADIANTADA_DESDE_PCT, ATENCAO_DESDE_PCT = 100, 70
COMPETENCIAS_PRAZO_NO_FIM = 2
COMPETENCIAS_SEM_MEDICAO = 3


def _ultima_medicao_de_execucao(conn, contrato_id: int) -> str | None:
    """A competencia (AAAA-MM) da ultima medicao de execucao com valor, nos estados que contam no ritmo
    (`sugestao_dias`); None na obra que nunca mediu execucao."""
    from app import paineis   # paineis -> avisos; aqui dentro para nao virar ciclo de import
    r = conn.execute(
        "SELECT MAX(competencia) FROM medicoes WHERE contrato_id=? AND tipo='execucao' "
        f"AND estado IN ({','.join('?' * len(paineis.ESTADOS_VALIDOS))}) "
        "AND COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) > 0",
        (contrato_id, *paineis.ESTADOS_VALIDOS)).fetchone()
    return r[0][:7] if r and r[0] else None


def leitura_do_andamento(ritmo: int | None, necessario: int | None, competencias: int | None,
                         prorrogacao_pedida: bool, ultima_medicao: str | None, hoje: datetime.date,
                         execucao_fim: str | None = None) -> dict:
    """A leitura do andamento da obra, uma so' para a lista de Obras, a pagina do contratante e a pagina da obra
    (decisao do dono de 18/11/2026, issue #822). A tela so' escreve o que vem aqui; o corte nao se repete nela.

    `situacao`: "adiantada", "atencao" ou "devagar", com `pct` (o ritmo sobre o necessario, inteiro, por piso: 99,6%
    ainda e' atencao). Sem `situacao`, `motivo` diz por que a obra com prazo a cumprir ficou fora da regua, nesta
    ordem:
    - "prazo_no_fim": restam ate' `COMPETENCIAS_PRAZO_NO_FIM` competencias (`prorrogacao_pedida` diz se ha' pedido
      enviado e ainda sem resposta; `execucao_fim`, o fim da execucao vigente, AAAA-MM-DD, para a Situacao da obra
      escrever "Prazo no fim · execucao ate' dd/mm" no lugar de "Em dia", decisao do dono de 19/11/2026);
    - "prorrogacao_pedida": ha' pedido de prorrogacao enviado e ainda sem resposta, com mais prazo que isso pela
      frente (o necessario conta contra um fim que a obra ja' pediu para mudar);
    - "sem_medicao": a ultima medicao de execucao (`sem_medicao_desde`, AAAA-MM) e' anterior as
      `COMPETENCIAS_SEM_MEDICAO` ultimas competencias fechadas, com ou sem ritmo na janela.
    Sem `situacao` e sem `motivo` nao ha' leitura a escrever: sem prazo a cumprir (`necessario` nulo) ou obra que
    ainda nao mediu execucao. Os dois limites do corte vao junto, para o desenho da barra."""
    out = {"situacao": None, "pct": None, "motivo": None, "prorrogacao_pedida": False, "sem_medicao_desde": None,
           "execucao_fim": None, "atencao_desde_pct": ATENCAO_DESDE_PCT, "adiantada_desde_pct": ADIANTADA_DESDE_PCT}
    if necessario is None or necessario <= 0 or competencias is None:
        return out
    if competencias <= COMPETENCIAS_PRAZO_NO_FIM:
        return {**out, "motivo": "prazo_no_fim", "prorrogacao_pedida": prorrogacao_pedida,
                "execucao_fim": execucao_fim[:10] if execucao_fim else None}
    if prorrogacao_pedida:
        return {**out, "motivo": "prorrogacao_pedida", "prorrogacao_pedida": True}
    primeira_que_conta = _somar_meses(hoje.replace(day=1), -COMPETENCIAS_SEM_MEDICAO).strftime("%Y-%m")
    if ultima_medicao and ultima_medicao < primeira_que_conta:
        return {**out, "motivo": "sem_medicao", "sem_medicao_desde": ultima_medicao}
    if ritmo is None or ritmo < 0:
        return out
    pct = ritmo * 100 // necessario
    return {**out, "pct": pct,
            "situacao": "adiantada" if pct >= ADIANTADA_DESDE_PCT else "atencao" if pct >= ATENCAO_DESDE_PCT else "devagar"}


def ritmo_na_cota(conn, contrato_id: int, hoje: datetime.date, percentual_bp: int | None, saldo_na_cota: int) -> dict:
    """`ritmo_e_prazo` com o ritmo e o necessario na COTA da Lotufo: a conta UNICA do painel "Prazo" da pagina da obra
    (`ficha_obra.da_obra`, #655, #803) e da coluna Andamento da lista de Obras (`api_contratos.listar`, #805).
    O ritmo e' a cota do ritmo cheio. O necessario por mes e' `saldo_na_cota` (o saldo a executar que a tela mostra:
    `paineis.posicao_na_cota`) dividido pelas competencias que restam, para a conta da tela fechar ao centavo: a cota
    aplicada ao necessario cheio poderia ficar a um centavo do saldo da tela dividido (o saldo da tela e' a diferenca
    de dois valores ja' arredondados). Conclusao, situacao e dias nao mudam com a cota (saldo e ritmo na mesma
    proporcao).

    `leitura` (#822): a leitura do andamento (`leitura_do_andamento`), sobre os dois valores na cota, os que a tela
    mostra. E' aqui que ela nasce, para as duas rotas a devolverem igual. Na obra fora da regua (prazo no fim,
    prorrogacao pedida, sem medicao) o selo da conclusao estimada continua (decisao do dono de 19/11/2026): "Prazo no
    fim" diz que a regua nao se aplica; `situacao` e `dias_alem` dizem quando a obra termina no ritmo de hoje, a
    medida que separa justamente as obras perto do fim."""
    r = ritmo_e_prazo(conn, contrato_id, hoje)
    if r["ritmo_centavos"] is not None:
        r["ritmo_centavos"] = contratos.cota(r["ritmo_centavos"], percentual_bp)
    if r["necessario_centavos"] is not None:
        r["necessario_centavos"] = necessario_por_mes(saldo_na_cota, r["competencias_restantes"])
    # o pedido e a ultima medicao so' se consultam na obra com prazo a cumprir: sem necessario nao ha' leitura
    com_prazo = r["necessario_centavos"] is not None
    r["leitura"] = leitura_do_andamento(
        r["ritmo_centavos"], r["necessario_centavos"], r["competencias_restantes"],
        com_prazo and _pedido_em_curso(conn, contrato_id) is not None,
        _ultima_medicao_de_execucao(conn, contrato_id) if com_prazo else None, hoje,
        contratos.vigente(conn, contrato_id).get("execucao_fim_vigente") if com_prazo else None)
    return r


def vencimentos(conn, hoje: datetime.date, ate_dias: int) -> list[dict]:
    """O fim da execucao e o da vigencia de cada obra com prazo a cobrar (`_dias_a_cobrar`), dos vencidos ate' `ate_dias` a'
    frente, para os Vencimentos da Inicio. Sai da data, e nao dos avisos, que tem regua propria e mudam de tipo quando o
    prazo vence ou a prorrogacao e' pedida. `pedido`: a prorrogacao em curso (`_pedido_em_curso`), ou None."""
    out = []
    for c in conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c WHERE c.estado='ativo'").fetchall():
        s = situacao(conn, c["id"], hoje)
        execucao, vigencia = _dias_a_cobrar("ativo", s)
        for tipo, data, dias in (("execucao_vencendo", s["execucao_fim"], execucao),
                                 ("vigencia_vencendo", s["vigencia_fim"], vigencia)):
            if dias is not None and dias <= ate_dias:
                out.append({"tipo": tipo, "contrato_id": c["id"], "obra": nome_obra.exibicao(c), "data": data[:10],
                            "pedido": s["pedido"], "destino": {"tela": "contrato", "id": c["id"], "aba": "prazos"}})
    return out


def avisos(conn, hoje: datetime.date | None = None) -> list[dict]:
    hoje = hoje or tempo.hoje_local()
    out = []
    for c in conn.execute(f"SELECT c.id, c.estado, {nome_obra.COLUNAS} FROM contratos c WHERE c.estado IN ('ativo','suspenso')"):
        nome, cid = nome_obra.exibicao(c), c["id"]
        s = situacao(conn, cid, hoje)
        destino = {"tela": "contrato", "id": cid, "aba": "prazos"}
        paralisada = _av.aviso("obra_paralisada", "atencao", f"paralisada desde {_br(s['paralisacao']['desde'])}",
                               cid, nome, publico=("diretoria",), destino=destino, data=s["paralisacao"]["desde"],
                               sentido="desde") if s["paralisacao"] else None
        if c["estado"] == "suspenso":
            # o contrato suspenso (como a casa cadastra a obra paralisada) nao tem aviso de prazo: so' o da paralisacao
            out += [paralisada] if paralisada else []
            continue
        if s["encerramento"]:
            desde = _d(s["encerramento"]["desde"])
            if not s["encerramento"]["conclusao_comunicada"] and desde:
                dias = (hoje - desde).days
                out.append(_av.aviso("conclusao_nao_comunicada", "acao",
                                     f"em encerramento desde {_br(s['encerramento']['desde'])} "
                                     f"({texto.dias(dias)}); conclusão não comunicada",
                                     cid, nome, dias=dias, destino=destino,
                                     data=desde.isoformat(), sentido="desde"))
            continue
        sem_prazo = s["execucao_sem_prazo"]
        if sem_prazo:
            # #662: no lugar do aviso de execucao vencida, a pendencia de cadastro (so' o admin a le)
            out.append(_av.aviso("execucao_sem_prazo", "atencao",
                                 f"Aditivo de {_br(sem_prazo['aditivo_em'])} prorroga a vigência sem o prazo de "
                                 f"execução; último prazo de execução registrado: {_br(sem_prazo['execucao_fim'])}",
                                 cid, nome, destino=destino, data=sem_prazo["aditivo_em"], sentido="desde",
                                 natureza="ausencia"))
        if paralisada:
            out.append(paralisada)
        else:
            dias = s["dias_execucao"]
            if s["pedido"]:
                desde = (hoje - (_d(s["pedido"]["enviado_em"]) or hoje)).days
                vencida = dias is not None and dias < 0
                deferido = (s["pedido"].get("resposta") or {}).get("resultado") == "deferido"
                msg = (f"prorrogação pedida em {_br(s['pedido']['enviado_em'])} "
                       f"({s['pedido']['numero_oficio']}); "
                       + (f"deferida em {_br(s['pedido']['resposta']['data'])}, termo aditivo pendente no cadastro"
                          if deferido else f"instrumento pendente há {texto.dias(desde)}"))
                if vencida:
                    msg += f"; execução vencida há {texto.dias(-dias)}"
                # #662: sem prazo de execucao conhecido o aviso conta desde o pedido, e nao ate' a execucao registrada
                quando = {"dias": desde, "data": s["pedido"]["enviado_em"][:10], "sentido": "desde"} if sem_prazo \
                    else {"dias": dias, "data": s["execucao_fim"], "sentido": "prazo"}
                # quem age (docs/adr/0027): sem resposta, o orgao; deferido, a Lotufo (o aditivo entra pelo cadastro)
                out.append({**_av.aviso("instrumento_pendente", "critico" if vencida else "atencao", msg, cid, nome,
                                        publico=("operacao", "diretoria") if vencida else ("operacao",),
                                        destino=destino, **quando),
                            "quem_age": "lotufo" if deferido else "orgao", "pleito_id": s["pedido"]["id"]})
            elif dias is not None and dias < 0:
                # issue #1082: a carta protocolada por fora que esta' no SIGA e ainda nao foi registrada aqui
                from app import siga
                no_siga = len(siga.aditivos_sem_carta(conn, cid))
                sem = ("sem pedido de prorrogação" if not no_siga else
                       f"sem pedido de prorrogação registrado ({texto.contar(no_siga, 'processo', 'processos')} de "
                       f"aditivo no SIGA sem a carta em Pedidos e cartas)")
                out.append(_av.aviso("instrumento_pendente", "critico",
                                     f"execução vencida há {texto.dias(-dias)}, {sem}",
                                     cid, nome, dias=dias, publico=("operacao", "diretoria"), destino=destino,
                                     data=s["execucao_fim"], sentido="prazo"))
            elif s["nivel_execucao"] != "normal":
                out.append(_av.aviso("execucao_vencendo", s["nivel_execucao"],
                                     f"execução termina em {texto.dias(dias)} ({_br(s['execucao_fim'])})",
                                     cid, nome, dias=dias, destino=destino, data=s["execucao_fim"], sentido="prazo"))
        if s["nivel_vigencia"] != "normal":
            dv = s["dias_vigencia"]
            out.append(_av.aviso("vigencia_vencendo", s["nivel_vigencia"],
                                 f"vigência termina em {texto.dias(dv)} ({_br(s['vigencia_fim'])})" if dv >= 0
                                 else f"vigência vencida há {texto.dias(-dv)} ({_br(s['vigencia_fim'])})",
                                 cid, nome, dias=dv, destino=destino, data=s["vigencia_fim"], sentido="prazo"))
        if s["folga"]["quebrada"]:
            out.append(_av.aviso("folga_quebrada", "acao",
                                 f"execução até {_br(s['execucao_fim'])} e vigência até {_br(s['vigencia_fim'])}: "
                                 f"folga de {texto.dias(s['folga']['real'])}, o órgão pede {s['folga']['exigida']}",
                                 cid, nome, destino=destino))
        e = s["endosso"]
        if e and not e["entregue"] and e["dias"] is not None and e["dias"] <= ENDOSSO_JANELA:
            falta = ENDOSSO_PRAZO - e["dias"]
            quando = f"vence em {texto.dias(falta)}" if falta >= 0 else f"atrasado {texto.dias(-falta)}"
            out.append(_av.aviso("endosso_garantia", "atencao" if falta >= 0 else "acao",
                                 f"endosso do seguro-garantia do {e['instrumento']} "
                                 f"(assinado em {_br(e['assinado_em'])}) {quando}", cid, nome, dias=falta,
                                 destino=destino, data=(hoje + datetime.timedelta(days=falta)).isoformat(),
                                 sentido="prazo"))
    return out

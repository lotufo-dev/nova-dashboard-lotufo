"""Curva e saldo da obra (aba Contrato; spec §6): reajuste como serie propria, saldo com formula
visivel. `alertas` delega ao registro de avisos. O Painel geral e o da Engenharia sairam no bloco 9
(a tela da Diretoria, `app/diretoria.py`, substitui o consolidado).

Repositorio SO DE LEITURA: nao escreve nada, logo nao registra auditoria nem
precisa dos padroes de corrida (UPDATE condicional) das camadas de escrita.
"""
import datetime
import sqlite3

from app import avisos, contratos, cronograma, medicoes, tempo

ESTADOS_VALIDOS = medicoes.ESTADOS_NO_MEDIDO  # medem (#561: a mesma lista do acumulado do formulario)
TIPOS = ("execucao", "reajuste", "projeto")
# #742 (decisao do dono de 16/11/2026, #670; docs/adr/0012): o medido da obra soma execucao e projeto; o reajuste fica
# em serie propria, fora do medido e do saldo.
TIPOS_NO_MEDIDO = ("execucao", "projeto")
_QT = ",".join("?" * len(TIPOS_NO_MEDIDO))
# Placeholders derivados da constante: se ESTADOS_VALIDOS mudar de tamanho, as
# queries acompanham sozinhas em vez de quebrar num "IN (?,?,?)" fixo.
_QS = ",".join("?" * len(ESTADOS_VALIDOS))


def _data_cadastro(valor) -> datetime.date | None:
    """Data ISO vinda do BANCO -> date; texto vazio/ilegivel -> None.

    A API valida datas com pydantic, mas aditivos ainda entram sem essa porta
    (nao ha rota de aditivo). Um unico registro torto nao pode derrubar o painel
    de alertas inteiro -- e, pela regra da casa, dado ilegivel simplesmente nao
    vira metrica (nenhum alerta) em vez de virar um alerta inventado.

    Tolerancia SO para dado ja gravado: parametro de quem chama (`hoje`) e' parseado
    estrito, para um argumento errado falhar na cara do chamador em vez de virar
    silenciosamente "hoje".
    """
    if not valor:
        return None
    try:
        return datetime.date.fromisoformat(str(valor))
    except ValueError:
        return None


def _medido(conn, contrato_id: int) -> dict[str, dict]:
    """competencia -> {execucao, reajuste, projeto} em centavos + `pendente` por tipo + o pedido e o aprovado
    da execucao em separado.

    A pendencia de atestado e por SERIE, nao por competencia: um reajuste ainda nao
    atestado no mesmo mes nao pode marcar como provisoria a execucao ja atestada
    (as series sao independentes, §6).
    """
    out: dict[str, dict] = {}
    for m in map(medicoes.com_o_sinal, conn.execute(
            f"SELECT m.*, {medicoes.SQL_APROVADO} AS aprovado_com_sinal FROM medicoes m WHERE m.contrato_id=? AND m.estado IN ({_QS})",
            (contrato_id, *ESTADOS_VALIDOS))):
        comp = m["competencia"]
        p = out.setdefault(comp, {**{t: 0 for t in TIPOS},
                                  "pendente": {t: False for t in TIPOS},
                                  "pedido_execucao": None, "aprovado_execucao": None})
        # issue #647: o pedido (protocolado) e o aprovado (atestado) da execucao, cada um na sua soma; None
        # enquanto nenhuma medicao da competencia tem o valor (a tela mostra "—", nunca um zero inventado)
        if m["tipo"] == "execucao":
            for chave, campo in (("pedido_execucao", "valor_protocolado_centavos"),
                                 ("aprovado_execucao", "valor_atestado_centavos")):
                if m[campo] is not None:
                    p[chave] = (p[chave] or 0) + m[campo]
        if m["valor_atestado_centavos"] is not None:
            valor = m["valor_atestado_centavos"]
        else:
            valor = m["valor_protocolado_centavos"] or 0
            if valor:
                p["pendente"][m["tipo"]] = True   # §6: protocolado enquanto nao atestada -- marcado
        p[m["tipo"]] += valor
    return out


def curva(conn: sqlite3.Connection, contrato_id: int) -> list[dict]:
    previsto = cronograma.previsto_efetivo(conn, contrato_id)
    medido = _medido(conn, contrato_id)
    comps = sorted(set(previsto) | set(medido))
    vazio: dict = {t: 0 for t in TIPOS}
    saida = []
    for c in comps:
        m = medido.get(c, vazio)
        pend = m.get("pendente", {})
        saida.append({"competencia": c,
                      "previsto_centavos": previsto.get(c, 0),
                      "medido_execucao_centavos": m["execucao"],
                      "medido_reajuste_centavos": m["reajuste"],
                      "medido_projeto_centavos": m["projeto"],
                      "pedido_execucao_centavos": m.get("pedido_execucao"),
                      "aprovado_execucao_centavos": m.get("aprovado_execucao"),
                      # `atestado_pendente` qualifica a EXECUCAO (o numero-titulo da evolucao
                      # mensal); as demais series vao em `pendente_por_tipo`. O saldo soma execucao
                      # e projeto (#742), cada serie aqui continua separada.
                      "atestado_pendente": pend.get("execucao", False),
                      "pendente_por_tipo": {t: pend.get(t, False) for t in TIPOS}})
    return saida


def curva_s(conn: sqlite3.Connection, contrato_id: int) -> list[dict]:
    """Issue #293 (spec 2026-10-20 §4 item 3, D9): a curva S que vai com a carta de prazo, a mesma conta de
    `curvaS` (frontend/src/obra.ts) sobre os numeros de `curva` e de `cronograma.curva_comparativa`. O eixo e' a
    uniao das competencias, com os meses vazios do meio; tudo acumulado em centavos. `previsto_anterior_centavos`
    e' None sem repactuacao; `medido_centavos` (execucao) e' None depois do ultimo mes medido. Sem nada previsto nem
    medido, lista vazia. #742: continua so' com a execucao, que e' o realizado contra o cronograma e o que vai ao
    orgao com a carta de prazo; o projeto entra no medido e no saldo da obra (`saldo`), nao aqui (docs/adr/0012)."""
    pontos = {p["competencia"]: p for p in curva(conn, contrato_id)}
    anterior = cronograma.curva_comparativa(conn, contrato_id)["anterior"] if pontos else None
    previsto_anterior = {a["competencia"]: a["previsto_centavos"] for a in anterior or []}
    comps = sorted(set(pontos) | set(previsto_anterior))
    if not comps:
        return []
    def indice(comp: str) -> int:           # meses desde o ano zero: o eixo anda por conta, nunca por texto
        return int(comp[:4]) * 12 + int(comp[5:7]) - 1
    eixo = [f"{i // 12:04d}-{i % 12 + 1:02d}" for i in range(indice(comps[0]), indice(comps[-1]) + 1)]
    medidos = [i for i, c in enumerate(eixo) if c in pontos and pontos[c]["medido_execucao_centavos"] > 0]
    ultimo_medido = medidos[-1] if medidos else -1
    saida, vigente, ant, medido = [], 0, 0, 0
    for i, c in enumerate(eixo):
        p = pontos.get(c)
        vigente += p["previsto_centavos"] if p else 0
        medido += p["medido_execucao_centavos"] if p else 0
        ant += previsto_anterior.get(c, 0)
        saida.append({"competencia": c, "previsto_vigente_centavos": vigente,
                      "previsto_anterior_centavos": ant if anterior else None,
                      "medido_centavos": medido if i <= ultimo_medido else None})
    return saida


def mede_no_medido(m) -> bool:
    """A medicao entra no medido da obra de `saldo` (a regra das consultas daqui, para quem ja' tem a linha: a carteira
    da Diretoria, #262): execucao ou projeto (#742), num dos estados que medem."""
    return m["tipo"] in TIPOS_NO_MEDIDO and m["estado"] in ESTADOS_VALIDOS


def medido_por_contrato(conn: sqlite3.Connection) -> dict[int, int]:
    """O `medido_centavos` de `saldo`, de todos os contratos numa consulta so' (a lista de Obras). Mesma regra, e a
    soma tambem em Python, pelo motivo dito em `saldo`."""
    medido: dict[int, int] = {}
    for r in conn.execute(
            "SELECT contrato_id, COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) AS v "
            f"FROM medicoes WHERE tipo IN ({_QT}) AND estado IN ({_QS})", (*TIPOS_NO_MEDIDO, *ESTADOS_VALIDOS)):
        medido[r["contrato_id"]] = medido.get(r["contrato_id"], 0) + r["v"]
    return medido


def saldo(conn: sqlite3.Connection, contrato_id: int) -> dict:
    vig = contratos.vigente(conn, contrato_id)
    # Mesma regra da curva (§6): vale o atestado; enquanto nao ha atestado, entra o
    # protocolado -- por isso a formula abaixo diz "medido" e explicita o fallback,
    # em vez de prometer um "atestado" que nem sempre existe.
    # A soma e' feita em PYTHON, nao com SUM() do SQLite: o acumulador do SQLite e'
    # int64 e estoura ("integer overflow", OperationalError) com duas medicoes que
    # individualmente CABEM na coluna. Como o erro vem do dado gravado, ele derrubaria
    # curva/saldo/consolidado/CSV com 500 ate' alguem apagar a medicao. O int do Python
    # e' ilimitado: o saldo fica absurdamente negativo -- aritmetica honesta sobre dado
    # absurdo -- e o painel continua respondendo.
    # #742: o medido soma execucao e projeto (`TIPOS_NO_MEDIDO`); o reajuste continua fora.
    medido = sum(r["v"] for r in conn.execute(
        "SELECT COALESCE(valor_atestado_centavos, valor_protocolado_centavos, 0) AS v "
        f"FROM medicoes WHERE contrato_id=? AND tipo IN ({_QT}) AND estado IN ({_QS})",
        (contrato_id, *TIPOS_NO_MEDIDO, *ESTADOS_VALIDOS)))
    # #262 (spec 2026-10-20 §3.2): medido e contratado na mesma base, a precos iniciais. O aditivo de reajuste
    # (SES) entra no vigente do contrato, mas fica fora do saldo e aparece a parte.
    return {"vigente_centavos": vig["valor_vigente_centavos"],
            "vigente_execucao_centavos": vig["valor_vigente_execucao_centavos"],
            "reajuste_contratado_centavos": vig["valor_reajuste_centavos"],
            "medido_centavos": medido,
            "saldo_centavos": vig["valor_vigente_execucao_centavos"] - medido,
            # a base destes numeros e' o valor cheio; em consorcio a tela diz isso, porque o topo da pagina da obra
            # mostra o mesmo saldo na cota (`posicao_na_cota`)
            "percentual_bp": vig["percentual_direito_bp"] or contratos.DIREITO_INTEGRAL_BP,
            "formula": "saldo = vigente de execução (sem aditivo de reajuste) − medido (execução e projeto: atestado; "
                       "pedido enviado ao órgão ou protocolado enquanto não atestado); reajustes em série própria"}


def posicao_na_cota(vigente_execucao_centavos: int, medido_centavos: int, percentual_bp: int | None) -> dict:
    """Valor vigente de execucao, medido (execucao e projeto, #742) e saldo na cota da Lotufo (#646, #645): a conta
    UNICA do topo da pagina da obra e da lista de Obras. Entram os cheios de `saldo` (a precos iniciais, sem o aditivo
    de reajuste); vigente e medido arredondam uma vez cada e o saldo e' a diferenca dos dois, para a conta da tela
    fechar ao centavo."""
    vigente = contratos.cota(vigente_execucao_centavos, percentual_bp)
    medido = contratos.cota(medido_centavos, percentual_bp)
    return {"vigente_centavos": vigente, "medido_centavos": medido, "saldo_centavos": vigente - medido}


# ------------------------------------------------------------------ avisos

def alertas(conn: sqlite3.Connection, hoje: str | None = None, com_siga: bool = True) -> list[dict]:
    """Bloco 6: os avisos vem do registro unico (`app/avisos.py`, spec §11). Sem `hoje`, a data de Cuiaba
    (`tempo.hoje_local`), nao a do relogio da maquina. Sairam os alertas antigos de data-base, reajuste sem
    par, medicao sem protocolo e prazo vencido (virou nivel do aviso de prazo)."""
    hoje_d = datetime.date.fromisoformat(hoje) if hoje else tempo.hoje_local()
    return avisos.listar(conn, hoje_d, com_siga=com_siga)

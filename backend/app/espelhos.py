"""Espelho de NF como ato de operacao (spec §3 passos 1-2, §4): a medicao nasce aqui.

Uma linha em `espelhos` por (contrato, numero, versao) cobre as medicoes geradas juntas (espelho_medicoes; o
Projeto tem numeracao propria, #208). Gerar de novo = versao nova (a anterior das mesmas medicoes vira `substituido`);
nada e' sobrescrito. Arquivos .docx gravados pelo sha256 em <dados>/espelhos. O envio ao
faturamento sai pela conta de quem clica (correio.py) e liga o envio as medicoes.
"""
import datetime
import html
import json
import re

from app import nome_obra
from app import arquivos, auditoria, contratos, correio, db, dinheiro, envio_reserva, espelho, espelho_docx, medicao_planilhas
from app import medicoes, tempo
from app import html_email


def regra_do_contrato(conn, contrato_id: int) -> dict | None:
    r = conn.execute("SELECT situacao, regra, modelos FROM espelho_regras WHERE contrato_id=?",
                     (contrato_id,)).fetchone()
    if r is None:
        return None
    return {"situacao": r["situacao"], "regra": json.loads(r["regra"]), "modelos": json.loads(r["modelos"])}


def _exigir_ativa(conn, contrato_id) -> dict:
    r = regra_do_contrato(conn, contrato_id)
    if r is None or r["situacao"] != "ativa":
        raise ValueError("Esta obra ainda não gera espelho pelo sistema (fluxo antigo): regra ausente ou em prova")
    return r


def nome_emissor(chave: str) -> str:
    """Nome curto da emissora no arquivo: a chave do cadastro com inicial maiuscula (Lotufo, Rivoli, Guaxe)."""
    return chave.capitalize()


def validar_periodo(competencia: str, inicio: str | None, fim: str | None) -> tuple[str, str] | None:
    """Periodo informado (ISO) ou None = mes civil da competencia. Os dois ou nenhum; inicio <= fim; ate'
    um ano; e o periodo tem de tocar o mes da competencia (Coxipo 3a 12a: 06 e 07/2026, competencia 07)."""
    if not inicio and not fim:
        return None
    if not (inicio and fim):
        raise ValueError("período: informe início e fim, ou nenhum dos dois (mês inteiro)")
    try:
        # fromisoformat tambem aceita '20260801' e '2026-W31-6': o contrato da API e' AAAA-MM-DD
        if not all(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", d) for d in (inicio, fim)):  # A-14: so' 0-9
            raise ValueError
        ini, f = datetime.date.fromisoformat(inicio), datetime.date.fromisoformat(fim)
    except ValueError:
        raise ValueError("período: data inválida") from None
    if ini > f:
        raise ValueError("período: o início é depois do fim")
    if (f - ini).days > 366:
        raise ValueError("período: mais de um ano")
    mes_ini, mes_fim = espelho.periodo_do_mes(competencia)
    if f.isoformat() < mes_ini or ini.isoformat() > mes_fim:
        raise ValueError("período: não inclui nenhum dia do mês da competência")
    if (ini.isoformat(), f.isoformat()) == (mes_ini, mes_fim):
        return None
    return ini.isoformat(), f.isoformat()


def _obra(c: dict) -> str:
    return c["nome_curto"] or c["objeto"]


def _mes_br(competencia: str) -> str:
    return f"{competencia[5:7]}/{competencia[:4]}"


def _conferir_inicio(c: dict, competencia: str) -> None:
    """A-20 (testes de quebra 10/10/2026): competencia 2020-01 no MT-401 (execucao desde 2023-03) montava o
    espelho sem aviso. Antes do inicio da execucao (ou da vigencia, se a execucao esta' vazia) nao ha' medicao."""
    inicio = c["execucao_inicio"] or c["vigencia_inicio"]
    if not inicio:  # gate Sol S2: sem data nenhuma a conferencia acima nao vale nada
        raise ValueError("Contrato sem data de início cadastrada: complete o cadastro antes de gerar espelho")
    if competencia < inicio[:7]:
        raise ValueError(f"Competência {_mes_br(competencia)} é anterior ao início do contrato ({_mes_br(inicio)})")


MIN_JUSTIFICATIVA_SEM_BOLETIM = 10


def _principal(tipos) -> str | None:
    """O tipo da principal que o espelho gera (#959): a execucao, senao o projeto; no espelho so' de reajuste, nenhum."""
    return next((t for t in ("execucao", "projeto") if t in tipos), None)


def _principal_das_entradas(regra: dict, entradas: dict) -> str | None:
    """A principal pelas entradas que a pessoa digitou (antes de a medicao preencher as dela)."""
    return _principal({espelho.TIPO_POR_NATUREZA[e["natureza"]] for e in regra["entradas"] if e["chave"] in entradas})


def _existentes(conn, contrato_id, numero, competencia, principal: str | None = None) -> dict[str, dict]:
    """As medicoes deste numero (uma por tipo), com o que decide o valor travado e a trava do boletim (#284). O
    reajuste e' o da competencia do espelho (#959: um por nº e competencia, `medicoes.reajuste_da_chave`); o de outra
    competencia, que acompanha outra execucao ou projeto de mesmo nº, nao e' deste espelho: `principal` e' o tipo da
    principal gerada (`_principal`), para o espelho da execucao nº 4 nao pegar o reajuste do projeto nº 4."""
    out = {m["tipo"]: dict(m) for m in conn.execute(
        "SELECT id, tipo, estado, competencia, valor_protocolado_centavos, valor_protocolado_origem, "
        "valor_atestado_centavos, planilha_enviada_em, numero_orgao FROM medicoes WHERE contrato_id=? AND numero=? "
        "AND tipo<>'reajuste'", (contrato_id, numero))}
    r = medicoes.reajuste_da_chave(conn, contrato_id, numero, competencia, principal)
    if r is not None:
        out["reajuste"] = {k: r[k] for k in ("id", "tipo", "estado", "competencia", "valor_protocolado_centavos",
                                             "valor_protocolado_origem", "valor_atestado_centavos",
                                             "planilha_enviada_em", "numero_orgao")}
    return out


def _numero_no_orgao(existentes: dict[str, dict], tipos, numero: int) -> int:
    """O nº que vai na nota, no e-mail ao faturamento e no nome dos arquivos: o do orgao, quando a medicao tem outro la'
    (`medicoes.no_orgao`). `tipos`: as medicoes deste espelho; a de execucao ou projeto manda, e o reajuste segue a dela."""
    ordem = [t for t in ("execucao", "projeto") if t in tipos] or ["reajuste", "execucao", "projeto"]
    return next((n for t in ordem if (n := existentes.get(t, {}).get("numero_orgao"))), numero)


def _reajuste_e_da_execucao(conn, contrato_id: int, numero: int, competencia: str, tipos) -> bool:
    """O projeto sai neste espelho sem a execucao de mesmo nº e competencia, que existe: o reajuste desse nº e mes e'
    o par da execucao (#951, a regra da planilha/carta em `medicao_planilhas.reajuste_do_numero`). O que ja' esta' com o
    projeto, sem a execucao, no espelho vigente e' do projeto: gerar de novo e' a versao nova do mesmo par. O mesmo vale no
    espelho que levou os tres, depois que a execucao ja' passou dele (nota emitida em diante): os dois que ficaram se
    geram juntos. A execucao prevista com baixa nao mediu e nao tem par."""
    if _principal(tipos) != "projeto":
        return False
    exe = medicao_planilhas.execucao_do_mesmo_numero(conn, contrato_id, numero, competencia)
    if exe is None or exe["id"] in medicoes.ids_com_baixa(conn):
        return False
    r = medicoes.reajuste_da_chave(conn, contrato_id, numero, competencia, "projeto")
    juntos = [ms for ms in _medicoes_por_espelho(conn, contrato_id, numero).values() if r and r["id"] in {m["id"] for m in ms}]
    return not any(_principal({m["tipo"] for m in ms if m["tipo"] != "execucao" or m["estado"] in medicoes.ESTADOS_ESPELHO})
                   == "projeto" for ms in juntos)


def _recusar_reajuste_da_execucao(conn, contrato_id: int, numero: int, competencia: str, por_tipo: dict[str, int]) -> None:
    if por_tipo.get("reajuste") and _reajuste_e_da_execucao(conn, contrato_id, numero, competencia, por_tipo):
        nome = medicoes.nome_medicao(numero, "reajuste")
        raise ValueError(f"A {nome[0].lower()}{nome[1:]} acompanha a medição {numero} de execução: deixe o reajuste em "
                         "branco")


def _travados(conn, existentes: dict[str, dict]) -> dict[str, tuple[int, str]]:
    """Issue #284: {tipo: (centavos, fonte)} das medicoes que o espelho ainda alcanca (antes do espelho ou nele):
    o aprovado, senao o pedido; `fonte` e' "boletim", "atestado" ou "pedido". A protocolada nao entra: o espelho
    dela nao se gera mais."""
    out = {}
    for tipo, m in existentes.items():
        if m["estado"] in (*medicoes.ESTADOS_ANTES_DO_ESPELHO, *medicoes.ESTADOS_ESPELHO):
            v = medicoes.valor_travado(m)
            if v is not None and medicoes.desconta_na_nota(m):
                v = m["valor_protocolado_centavos"], "pedido"      # o aprovado gravado antes da recusa nao tem o sinal
            if v is not None:
                # a fonte diz de onde veio o aprovado: do boletim (com o PDF) ou do atestado digitado, que tambem
                # vale (decisao do dono de 03/11/2026)
                fonte = v[1] if v[1] != "aprovado" else ("boletim" if medicoes.tem_boletim(conn, m["id"]) else "atestado")
                out[tipo] = (v[0], fonte)
    return out


def _sem_boletim(conn, existentes: dict[str, dict], tipos) -> list[dict]:
    """Medicoes geradas agora que ja' existiam antes do espelho e nao tem o boletim do orgao (decisao do dono de
    03/11/2026): so' seguem com justificativa. Gerar de novo um espelho ja' gerado nao pede nada. O reajuste negativo
    nao conta: ele nunca recebe boletim, e fora daqui o desconto entra sozinho na nota da medicao."""
    return [m for t, m in sorted(existentes.items())
            if t in tipos and m["estado"] in medicoes.ESTADOS_SEM_BOLETIM and not medicoes.desconta_na_nota(m)
            and not medicoes.tem_boletim(conn, m["id"])]


def _vigentes(conn, contrato_id, numero) -> list[tuple]:
    """(id, versao, envio_id, tipo) de cada medicao nos espelhos vigentes do numero."""
    return [tuple(r) for r in conn.execute(
        "SELECT e.id, e.versao, e.envio_id, m.tipo FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
        "JOIN medicoes m ON m.id=em.medicao_id WHERE e.contrato_id=? AND e.numero=? AND e.situacao='vigente' "
        "ORDER BY e.id, m.tipo", (contrato_id, numero))]


def _retrato(existentes: dict[str, dict], vigentes: list[tuple], tipos, travados) -> tuple:
    """O que a geracao confere de novo sob o lock (gate Sol, #284), so' dos tipos gerados agora: cada medicao com o
    estado exato, os valores e o travado, e os espelhos vigentes que tem alguma delas, com o envio. O envio (ou
    reenvio) da v1 terminado durante a montagem do .docx muda o retrato, e a v2 nao substitui a v1 enviada sem
    ninguem ver; o reenvio do espelho de outra medicao (a execucao, na geracao so' do projeto) nao recusa."""
    tipos = sorted(set(tipos))
    return ([tuple(sorted(existentes[t].items())) if t in existentes else None for t in tipos],
            [travados.get(t) for t in tipos],
            sorted({(i, v, envio) for i, v, envio, t in vigentes if t in tipos}))


class ConferenciaMudou(ValueError):
    """A conferencia que a pessoa tinha na tela ja' nao e' a de agora: outra pessoa gerou ou enviou o espelho, ou o
    aprovado mudou. A rota responde 409; `medicao_id` e' a medicao para onde a tela aponta."""
    codigo = "CONFERENCIA_MUDOU"

    def __init__(self, mensagem: str, medicao_id: int | None):
        super().__init__(mensagem)
        self.medicao_id = medicao_id

    def detalhe(self) -> dict:
        return {"mensagem": str(self), "codigo": self.codigo, "medicao_id": self.medicao_id}


def _conferido(conn, contrato_id: int, numero: int, competencia: str, principal: str | None, tipos) -> dict:
    """O que a pessoa ve na conferencia e a geracao tem de encontrar igual, por tipo gerado: a medicao, o valor dela
    (aprovado, senao pedido) e os espelhos vigentes dela, enviados ou nao. Vai na previa e volta em `gerar`."""
    existentes = _existentes(conn, contrato_id, numero, competencia, principal)
    travados = _travados(conn, existentes)
    vigentes = {r["id"]: {"id": r["id"], "versao": r["versao"], "enviado": bool(r["enviado"])} for r in conn.execute(
        "SELECT e.id, e.versao, m.tipo, e.envio_id IS NOT NULL OR e.envio_externo_em IS NOT NULL AS enviado FROM espelhos e "
        "JOIN espelho_medicoes em ON em.espelho_id=e.id JOIN medicoes m ON m.id=em.medicao_id "
        "WHERE e.contrato_id=? AND e.numero=? AND e.situacao='vigente' ORDER BY e.versao", (contrato_id, numero))
        if r["tipo"] in tipos}
    return {"medicoes": {t: existentes[t]["id"] if t in existentes else None for t in sorted(tipos)},
            "valores": {t: travados[t][0] if t in travados else None for t in sorted(tipos)},
            "espelhos": list(vigentes.values())}


def _quando(texto_utc: str) -> str:
    em = tempo.para_local(datetime.datetime.fromisoformat(texto_utc))
    return f"às {em:%H:%M}" if em.date() == tempo.hoje_local() else f"em {em:%d/%m/%Y}, às {em:%H:%M}"


def _exigir_conferencia_atual(conn, contrato_id: int, numero: int, competencia: str, principal: str | None,
                              visto: dict | None) -> None:
    """Sem `visto` (quem chama nao mostrou conferencia) nada se compara."""
    if visto is None:
        return
    agora = _conferido(conn, contrato_id, numero, competencia, principal, set(visto["valores"]))
    if agora == visto:
        return
    mudou, antes = [], {e["id"]: e for e in visto["espelhos"]}
    for e in agora["espelhos"]:
        r = conn.execute("SELECT e.criado_em, u.nome AS gerou, v.enviado_em, ue.nome AS enviou, e.envio_externo_registrado_em, "
                         "ux.nome AS registrou FROM espelhos e LEFT JOIN usuarios u ON u.id=e.criado_por "
                         "LEFT JOIN envios v ON v.id=e.envio_id LEFT JOIN usuarios ue ON ue.id=v.usuario_id "
                         "LEFT JOIN usuarios ux ON ux.id=e.envio_externo_por WHERE e.id=?", (e["id"],)).fetchone()
        if e["id"] not in antes:
            mudou.append(f"{r['gerou'] or 'outro usuário'} gerou a versão {e['versao']} deste espelho {_quando(r['criado_em'])}")
        if e["enviado"] and not antes.get(e["id"], {}).get("enviado"):
            quem, em = (r["enviou"], r["enviado_em"]) if r["enviado_em"] else (r["registrou"], r["envio_externo_registrado_em"])
            mudou.append(f"{quem or 'outro usuário'} enviou a versão {e['versao']} deste espelho ao faturamento {_quando(em)}")
    for tipo, valor in agora["valores"].items():
        nome = medicoes.nome_medicao(numero, tipo)
        if valor is not None and valor != visto["valores"][tipo]:
            mudou.append(f"o valor da {nome} agora é {dinheiro.format_brl(valor)}")
        elif not mudou and agora["medicoes"][tipo] != visto["medicoes"].get(tipo):
            mudou.append(f"a {nome} já foi registrada nesta obra")
    texto = "; ".join(mudou) or "a medição mudou depois da conferência"
    medicao = agora["medicoes"].get(_principal(agora["medicoes"]) or "reajuste")
    raise ConferenciaMudou(f"O espelho não foi gerado: {texto}. Confira de novo antes de gerar.", medicao)


def _regra_crua(conn, contrato_id) -> tuple | None:
    """A linha da regra do espelho como esta' no banco (situacao, regra, modelos, sha256): capturada no inicio da
    geracao e conferida sob o lock (gate Sol, #284), e o sha gravado no espelho e' o capturado."""
    r = conn.execute("SELECT situacao, regra, modelos, sha256 FROM espelho_regras WHERE contrato_id=?",
                     (contrato_id,)).fetchone()
    return tuple(r) if r else None


def _opcionais(conn, existentes: dict[str, dict]) -> set[str]:
    return ({m["tipo"] for m in _sem_boletim(conn, existentes, set(existentes))}
            | {t for t, m in existentes.items() if m["estado"] in medicoes.ESTADOS_ESPELHO})


def _recusar_planilha_sendo_enviada(conn, numero: int, existentes: dict[str, dict], tipos) -> None:
    """A planilha/carta com o e-mail ao orgao saindo (ou preso) nao ganha espelho: o envio poe a medicao em
    `planilha_enviada` com o pedido que ele leva."""
    for t in sorted(tipos):
        m = existentes.get(t)
        if m is None or m["estado"] not in ("planilha_gerada", "planilha_enviada"):
            continue
        r = conn.execute("SELECT id FROM medicao_planilha_envios "
                         "WHERE medicao_id=? AND envio_id IS NULL AND envio_reservado_em IS NOT NULL LIMIT 1",
                         (m["id"],)).fetchone()
        if r is not None:
            em = envio_reserva.reservado(conn, "medicao_planilha_envios", r["id"])
            if em.ja_saiu:
                raise ValueError(f"Envio da planilha/carta da {medicoes.nome_medicao(numero, t)}: {em}")
            raise ValueError(f"A planilha/carta da {medicoes.nome_medicao(numero, t)} "
                             f"está sendo enviada ao órgão (iniciado às {em.reservado_em[11:16]} por "
                             f"{em.reservado_por_nome}): aguarde o envio terminar para gerar o espelho")


def _regra_capturada(crua: tuple | None) -> dict:
    """A regra de `_regra_crua` (situacao, regra, modelos, sha256) como `regra_do_contrato` a devolve, ativa."""
    if crua is None or crua[0] != "ativa":
        raise ValueError("Esta obra ainda não gera espelho pelo sistema (fluxo antigo): regra ausente ou em prova")
    return {"situacao": crua[0], "regra": json.loads(crua[1]), "modelos": json.loads(crua[2])}


def _conferir_planilhas(conn, numero: int, existentes: dict[str, dict], tipos, competencia: str) -> None:
    """Issue #289, para cada medicao gerada agora: a planilha/carta so' recebe espelho sem envio saindo pelo sistema,
    sem revisao pendente e na competencia dela (medicoes.conferir_espelho_da_planilha); a so' gerada segue pela trava
    do boletim, com justificativa (#460). Vem antes da trava do boletim."""
    for t in sorted(tipos):
        m = existentes.get(t)
        if m is not None and m["estado"] in (*medicoes.ESTADOS_ANTES_DO_ESPELHO, *medicoes.ESTADOS_ESPELHO):
            medicoes.conferir_espelho_da_planilha(conn, m, numero, t, competencia)


def _calcular(conn, contrato_id, numero, competencia, entradas, regra_crua: tuple | None = None):
    """Devolve (regra, contrato, saidas, valor por tipo, entradas usadas, medicoes existentes,
    (travados, opcionais)). Com `regra_crua` (a captura de `gerar`), a conta usa ESSA regra e nao a relida do banco
    (gate Sol, #284: duas aplicacoes do cadastro no meio voltariam a regra a' captura e o espelho sairia com o sha
    de uma e o calculo de outra)."""
    r = _exigir_ativa(conn, contrato_id) if regra_crua is None else _regra_capturada(regra_crua)
    regra = r["regra"]
    chaves = {e["chave"] for e in regra["entradas"]}
    estranhas = set(entradas) - chaves
    if estranhas:
        raise ValueError(f"entrada desconhecida para esta obra: {sorted(estranhas)}")
    existentes = _existentes(conn, contrato_id, numero, competencia, _principal_das_entradas(regra, entradas))
    travados = _travados(conn, existentes)
    # issue #284: o valor que a medicao ja' tem (aprovado, senao pedido) vem preenchido e nao muda. So' entra
    # sozinha a que espera o espelho (boletim recebido); a ainda sem boletim e a que ja' tem espelho (revisor: o
    # espelho so' de reajuste nao pode puxar a execucao ja' enviada) entram se a pessoa as puser (nada digitado = fora)
    opcionais = _opcionais(conn, existentes)
    if "reajuste" in travados:
        # o reajuste que espera o espelho da execucao nao entra sozinho no do projeto, nem pede a divisao entre os campos
        sem_ele = {t: v for t, v in travados.items() if t != "reajuste"}
        principais = espelho.valor_por_natureza(regra, espelho.entradas_pela_medicao(regra, entradas, sem_ele, opcionais))
        if _reajuste_e_da_execucao(conn, contrato_id, numero, competencia, principais):
            travados = sem_ele
            existentes.pop("reajuste")
    entradas = espelho.entradas_pela_medicao(regra, entradas, travados, opcionais)
    _recusar_reajuste_da_execucao(conn, contrato_id, numero, competencia, espelho.valor_por_natureza(regra, entradas))
    saidas = espelho.calcular(regra, entradas, competencia)
    if not saidas:
        raise ValueError("nenhuma nota a emitir: todos os valores estão zerados")
    c = contratos.vigente(conn, contrato_id)
    _conferir_inicio(c, competencia)
    por_chave = {s["chave"]: s for s in regra["saidas"]}
    no_orgao = _numero_no_orgao(existentes, espelho.valor_por_natureza(regra, entradas), numero)
    for s in saidas:
        s["nome_arquivo"] = espelho.nome_arquivo(regra, por_chave[s["chave"]], _obra(c), no_orgao, competencia,
                                                 nome_emissor(s["emissor"]))
    return r, c, saidas, espelho.valor_por_natureza(regra, entradas), entradas, existentes, (travados, opcionais)


def _medicoes_por_espelho(conn, contrato_id, numero) -> dict[int, list[dict]]:
    """{espelho_id: [{tipo, estado}]} dos espelhos VIGENTES deste numero, numa consulta so'."""
    por_espelho: dict[int, list[dict]] = {}
    for r in conn.execute(
            "SELECT e.id, m.id AS medicao_id, m.tipo, m.estado FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
            "JOIN medicoes m ON m.id=em.medicao_id WHERE e.contrato_id=? AND e.numero=? AND e.situacao='vigente'",
            (contrato_id, numero)):
        por_espelho.setdefault(r["id"], []).append({"id": r["medicao_id"], "tipo": r["tipo"], "estado": r["estado"]})
    return por_espelho


def _espelhos_anteriores(conn, contrato_id, numero, tipos, reajuste_id: int | None = None) -> list[int]:
    """Espelhos vigentes que a geracao destes tipos substitui (#208). Decide pelas medicoes ligadas
    (espelho_medicoes), nao so' pelo numero: a 3a de Projeto e a 3a de execucao sao medicoes diferentes.
    - todas as medicoes do espelho estao sendo geradas: substitui;
    - sobra medicao ja' protocolada (fora de ESTADOS_ESPELHO): o espelho fica vigente para ela, intocado, e o
      novo cobre so' as geradas (o protocolado e' congelado);
    - sobra medicao ainda em espelho: recusa, para nao deixa-la sem espelho vigente (gere junto).
    O reajuste gerado e' so' o `reajuste_id` (#959): o de mesmo nº de outra competencia e' outra medicao."""
    tipos = set(tipos)

    def gerada(m) -> bool:
        return m["tipo"] in tipos and (m["tipo"] != "reajuste" or m["id"] == reajuste_id)
    ids = []
    for eid, meds in sorted(_medicoes_por_espelho(conn, contrato_id, numero).items()):
        if not any(gerada(m) for m in meds):
            continue
        resto = [m for m in meds if not gerada(m)]
        if not resto:
            ids.append(eid)
            continue
        abertas = sorted(m["tipo"] for m in resto if m["estado"] in medicoes.ESTADOS_ESPELHO)
        if abertas:
            nomes = " e ".join(medicoes.nome_medicao(numero, t) for t in abertas)
            verbo = "estão" if len(abertas) > 1 else "está"
            ainda = "ainda não foram protocoladas" if len(abertas) > 1 else "ainda não foi protocolada"
            raise ValueError(f"{nomes} {verbo} no mesmo espelho e {ainda}: gere junto para fazer uma versão nova")
    return ids


def _recusar_envio_reservado(conn, contrato_id, numero, tipos, para: str = "gerar uma versão nova") -> None:
    """Espelho vigente destas medicoes com envio ao faturamento reservado nao se substitui (#210): o e-mail que
    esta' saindo leva os arquivos dele, e a medicao seria marcada enviada com o valor velho. Vale tambem para o
    misto que ficaria superado (fica vigente, mas a medicao gerada passaria a valer pela versao nova).
    `para` (issue #798): o ato recusado, no texto; o registro do envio por fora usa a mesma recusa."""
    marcas = ",".join("?" * len(tipos))
    r = conn.execute(
        "SELECT e.id, e.versao FROM espelhos e "
        "JOIN espelho_medicoes em ON em.espelho_id=e.id JOIN medicoes m ON m.id=em.medicao_id "
        "WHERE e.contrato_id=? AND e.numero=? AND e.situacao='vigente' AND e.envio_reservado_em IS NOT NULL "
        f"AND m.tipo IN ({marcas}) ORDER BY e.versao LIMIT 1", (contrato_id, numero, *tipos)).fetchone()
    if r is None:
        return
    em = envio_reserva.reservado(conn, "espelhos", r["id"])
    if em.ja_saiu:
        raise ValueError(f"Envio da versão {r['versao']} deste espelho: {em}")
    raise ValueError(f"A versão {r['versao']} deste espelho está sendo enviada ao faturamento (iniciado às "
                     f"{em.reservado_em[11:16]} por {em.reservado_por_nome}): aguarde o envio terminar para {para}. "
                     "Se o envio foi interrompido, confira a caixa de Enviados do Outlook e libere o envio.")


def _aviso_do_periodo(conn, competencia: str, periodo: tuple[str, str] | None, medicao_ids: list[int]) -> str | None:
    """O periodo do espelho vai na nota: diferente do da medicao (a que cobre dois meses, no espelho so' do ultimo), avisa
    e segue. A medicao sem periodo gravado nao tem com que comparar."""
    do_espelho = periodo or espelho.periodo_do_mes(competencia)
    outro = next((p for p in medicao_planilhas.periodos(conn, medicao_ids).values() if p != do_espelho), None)
    if outro is None:
        return None
    dizer = [f"{_data_br(ini)} a {_data_br(fim)}" for ini, fim in (do_espelho, outro)]
    return f"O período do espelho ({dizer[0]}) é diferente do período da medição ({dizer[1]}): confira"


def previa(conn, contrato_id: int, numero: int, competencia: str, entradas: dict[str, int],
           periodo: tuple[str, str] | None = None) -> dict:
    """A previa nao recusa a falta do boletim: mostra (`sem_boletim` em cada medicao) para a tela pedir a
    justificativa; quem recusa e' `gerar`. `travados` e `entradas` dizem o valor que veio da medicao (#284)."""
    digitadas = dict(entradas)
    r, _, saidas, por_tipo, entradas, existentes, (travados, opcionais) = _calcular(conn, contrato_id, numero,
                                                                                   competencia, entradas)
    _espelhos_anteriores(conn, contrato_id, numero, list(por_tipo), (existentes.get("reajuste") or {}).get("id"))
    sem_todos = {m["tipo"] for m in _sem_boletim(conn, existentes, set(existentes))}
    sem = sem_todos & set(por_tipo)
    # #955 (P16): o digitado diferente do aprovado (senao do pedido) nao recusa; a diferenca aparece
    difere = espelho.diferencas(r["regra"], entradas, travados)
    avisos, meds = [], []
    if aviso := _aviso_do_periodo(conn, competencia, periodo, [existentes[t]["id"] for t in por_tipo if t in existentes]):
        avisos.append(aviso)
    for tipo, valor in por_tipo.items():
        ex = existentes.get(tipo)
        if ex and ex["estado"] not in (*medicoes.ESTADOS_ANTES_DO_ESPELHO, *medicoes.ESTADOS_ESPELHO):
            raise ValueError(f"{medicoes.nome_medicao(numero, tipo)} já está {medicoes.rotulo_estado(ex['estado'])}: "
                             "não pode gerar espelho de novo")
        # Issue #289: a planilha/carta so' recebe espelho sem envio saindo, sem revisao pendente e na competencia dela; o
        # valor e' o travado (aprovado, senao pedido) desde a #284
        if ex and ex["estado"] in (*medicoes.ESTADOS_ANTES_DO_ESPELHO, *medicoes.ESTADOS_ESPELHO):
            medicoes.conferir_espelho_da_planilha(conn, ex, numero, tipo, competencia)
        if ex and ex["estado"] in medicoes.ESTADOS_ESPELHO:
            avisos.append(f"{medicoes.nome_medicao(numero, tipo)} já tem espelho: será gerada uma versão nova")
        # A-20: so' aviso -- pode ser medicao atrasada de verdade. Conta so' a de numero menor: a seguinte, ja' no orgao,
        # tem mesmo a competencia maior.
        ultima = conn.execute(
            "SELECT numero, competencia FROM medicoes WHERE contrato_id=? AND tipo=? AND numero<? "
            "AND estado NOT IN ('cancelada','desistida') ORDER BY competencia DESC, numero DESC LIMIT 1",
            (contrato_id, tipo, numero)).fetchone()
        if ultima and competencia < ultima["competencia"]:
            avisos.append(f"Competência {_mes_br(competencia)} é anterior à da última medição "
                          f"(nº {ultima['numero']}, {_mes_br(ultima['competencia'])}): confira")
        meds.append({"tipo": tipo, "valor_centavos": valor, "existente": ex["estado"] if ex else None,
                     "sem_boletim": tipo in sem})
    return {"saidas": saidas, "medicoes": meds, "avisos": avisos, "periodo": espelho.periodo(competencia, periodo),
            "entradas": entradas,
            "conferido": _conferido(conn, contrato_id, numero, competencia, _principal_das_entradas(r["regra"], digitadas),
                                    set(por_tipo)),
            # todos os valores que vem das medicoes deste numero, tambem os da medicao que ficou fora (`opcional`:
            # so' entra digitada; `sem_boletim`: entra com a justificativa)
            "travados": [{"tipo": t, "valor_centavos": v, "fonte": f, "opcional": t in opcionais,
                          "sem_boletim": t in sem_todos, "diferenca_centavos": difere.get(t)}
                         for t, (v, f) in sorted(travados.items())]}


def _conferir_boletim(conn, numero: int, existentes: dict[str, dict], tipos, justificativa: str | None) -> list[dict]:
    """A trava do boletim (#284): a medicao sem boletim so' segue com a justificativa. Devolve as que seguem sem."""
    sem = _sem_boletim(conn, existentes, tipos)
    if not sem:
        return []
    if not (justificativa or "").strip():
        nomes = " e ".join(medicoes.nome_medicao(numero, m["tipo"]) for m in sem)
        raise ValueError(f"{nomes} ainda sem o boletim do órgão: registre o boletim ou informe a justificativa para "
                         "seguir sem boletim")
    if len(justificativa.strip()) < MIN_JUSTIFICATIVA_SEM_BOLETIM:
        raise ValueError(f"Seguir sem boletim exige justificativa (ao menos {MIN_JUSTIFICATIVA_SEM_BOLETIM} "
                         "caracteres)")
    return sem


def gerar(conn, usuario: dict, contrato_id: int, numero: int, competencia: str,
          entradas: dict[str, int], motivo: str | None = None, periodo: tuple[str, str] | None = None,
          justificativa_sem_boletim: str | None = None, conferido: dict | None = None) -> int:
    """`conferido`: o que a previa devolveu a quem clicou (`_conferido`); diferente do de agora, `ConferenciaMudou`."""
    # #284 (gate Sol): a regra e os espelhos vigentes capturados ANTES da conta; sob o lock, o retrato dos tipos
    # gerados e a regra sao conferidos de novo, e o sha gravado e' o desta captura (nao o relido depois do .docx)
    regra0, vigentes0 = _regra_crua(conn, contrato_id), _vigentes(conn, contrato_id, numero)
    digitadas = dict(entradas)
    if conferido is not None:      # antes da conta: a recusa dela falaria do valor que falta, e nao do que mudou
        _exigir_conferencia_atual(conn, contrato_id, numero, competencia,
                                  _principal_das_entradas(_regra_capturada(regra0)["regra"], digitadas), conferido)
    r, c, saidas, por_tipo, entradas, existentes, (travados, _) = _calcular(conn, contrato_id, numero, competencia,
                                                                           entradas, regra0)
    principal = _principal_das_entradas(r["regra"], digitadas)      # #959: a mesma da conta, sob o lock
    retrato = _retrato(existentes, vigentes0, por_tipo, travados)
    difere = espelho.diferencas(r["regra"], entradas, travados)
    _recusar_planilha_sendo_enviada(conn, numero, existentes, por_tipo)   # o e-mail ao orgao saindo explica mais
    _conferir_planilhas(conn, numero, existentes, por_tipo, competencia)               # #289: antes do boletim
    _conferir_boletim(conn, numero, existentes, por_tipo, justificativa_sem_boletim)   # recusa antes de montar
    modelos = {k: arquivos.caminho_seguro(m["arquivo"]).read_bytes() for k, m in r["modelos"].items()}
    # so' calculo antes da transacao: preencher os modelos nao toca banco nem disco
    gerados = [(s, espelho_docx.preencher(modelos[s["chave"]], espelho.formatar_controles(
                   s, _numero_no_orgao(existentes, por_tipo, numero), competencia, r["regra"].get("texto"), periodo)))
               for s in saidas]
    regra_sha = regra0[3] if regra0 else None       # regra que surgiu no meio: a conferencia abaixo recusa
    with db.mutacao(conn):
        # A versao anterior e' a vigente das MESMAS medicoes (#208; a medicao e' unica por
        # contrato+numero+tipo): trocar a competencia e' correcao, nao espelho novo -- substitui, nao duplica.
        anteriores = _espelhos_anteriores(conn, contrato_id, numero, list(por_tipo), (_existentes(
            conn, contrato_id, numero, competencia, principal).get("reajuste") or {}).get("id"))
        _exigir_conferencia_atual(conn, contrato_id, numero, competencia, principal, conferido)
        _recusar_envio_reservado(conn, contrato_id, numero, list(por_tipo))   # sob o mesmo lock da reserva (#210)
        if _regra_crua(conn, contrato_id) != regra0:
            raise ValueError("A regra do espelho desta obra mudou enquanto o espelho era gerado: gere de novo")
        # #284, sob o lock: boletim, revisao, envio ou cancelamento entre a conta e a gravacao mudam o valor que o
        # espelho tem de usar ou o espelho que ele substitui
        agora = _existentes(conn, contrato_id, numero, competencia, principal)
        if _retrato(agora, _vigentes(conn, contrato_id, numero), por_tipo, _travados(conn, agora)) != retrato:
            raise ValueError("A medição mudou enquanto o espelho era gerado: confira os valores e gere de novo")
        _recusar_reajuste_da_execucao(conn, contrato_id, numero, competencia, por_tipo)
        _recusar_planilha_sendo_enviada(conn, numero, agora, por_tipo)
        _conferir_planilhas(conn, numero, agora, por_tipo, competencia)
        sem_boletim = _conferir_boletim(conn, numero, agora, por_tipo, justificativa_sem_boletim)
        reajuste_id = (agora.get("reajuste") or {}).get("id")
        ids = {tipo: medicoes.criar_para_espelho(conn, usuario["id"], contrato_id, numero, tipo, competencia, valor,
                                                 reajuste_id)
               for tipo, valor in por_tipo.items()}
        # UNIQUE (contrato_id, numero, versao) da 020: a versao segue a sequencia do numero, de todos os tipos
        versao = 1 + (conn.execute("SELECT COALESCE(MAX(versao), 0) FROM espelhos WHERE contrato_id=? AND numero=?",
                                   (contrato_id, numero)).fetchone()[0])
        for aid in anteriores:
            conn.execute("UPDATE espelhos SET situacao='substituido', substituido_em=datetime('now'), motivo=? "
                         "WHERE id=?", (motivo, aid))
        cur = conn.execute(
            "INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
            "regra_sha256, criado_por, periodo_inicio, periodo_fim) VALUES (?,?,?,?,'vigente',?,?,?,?,?,?)",
            (contrato_id, numero, competencia, versao, json.dumps(entradas),
             json.dumps(saidas, ensure_ascii=False), regra_sha, usuario["id"], *(periodo or (None, None))))
        eid = cur.lastrowid
        # issue #359: o valor de cada medicao neste espelho, para o aviso de aprovado mudado depois dele
        for tipo, mid in sorted(ids.items(), key=lambda x: x[1]):
            # issue #589: o valor com sinal (078) sempre; o da 065 so' quando nao e' negativo (o CHECK dela)
            conn.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos, "
                         "valor_com_sinal_centavos) VALUES (?,?,?,?)",
                         (eid, mid, por_tipo[tipo] if por_tipo[tipo] >= 0 else None, por_tipo[tipo]))
        resumo = []
        for s, docx in gerados:
            caminho, sha = arquivos.gravar_bytes("espelhos", docx, "docx")
            mid = ids[espelho.TIPO_POR_NATUREZA[s["natureza"]]]
            conn.execute(
                "INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256, "
                "tamanho, espelho_id, saida, consorciada, municipio) "
                "VALUES (?,'sistema','espelho',?,?,?,?,?,?,?,?,?)",
                (mid, s["nome_arquivo"], f"{eid}:{sha}", caminho, sha, len(docx), eid, s["chave"],
                 nome_emissor(s["emissor"]), s["municipio"]))
            resumo.append({"nome": s["nome_arquivo"], "sha256": sha})
        auditoria.registrar(conn, usuario["id"], "espelho.gerar", "espelho", eid, None,
                            {"contrato_id": contrato_id, "numero": numero, "competencia": competencia,
                             "versao": versao, "entradas": entradas, "periodo": periodo,
                             "substitui": anteriores[0] if anteriores else None, "substituidos": anteriores,
                             "motivo": motivo,
                             "arquivos": resumo,
                             # #955 (P16): o valor usado diferente do aprovado (senao do pedido), sem trava
                             **({"diferencas": {t: {"centavos": d, "fonte": travados[t][1]}
                                                for t, d in difere.items()}} if difere else {}),
                             **({"sem_boletim": {"justificativa": justificativa_sem_boletim.strip(),
                                                 "medicoes": [m["id"] for m in sem_boletim]}} if sem_boletim else {})})
        for m in sem_boletim:
            # issue #460: a planilha/carta so' gerada segue sem o envio ao orgao registrado, e o registro diz isso
            sem_envio = {"envio_planilha_registrado": False} if m["estado"] == "planilha_gerada" else {}
            auditoria.registrar(conn, usuario["id"], "medicao.sem_boletim", "medicao", m["id"], {"estado": m["estado"]},
                                {"justificativa": justificativa_sem_boletim.strip(), "espelho_id": eid, **sem_envio})
    return eid


def _arquivos(conn, espelho_id) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id AS documento_id, medicao_id, saida, nome, tamanho, sha256 FROM medicao_documentos "
        "WHERE espelho_id=? ORDER BY id", (espelho_id,))]


def detalhe(conn, espelho_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM espelhos WHERE id=?", (espelho_id,)).fetchone()
    if r is None:
        return None
    d = dict(r)
    d["entradas"], d["saidas"] = json.loads(d["entradas"]), json.loads(d["saidas"])
    # `superado` (#208): espelho misto que ficou vigente para a medicao protocolada, mas outra das medicoes dele
    # ja' tem espelho vigente mais novo -- para essa medicao ele nao vale (nem na tela, nem no envio).
    d["medicoes"] = [{**dict(m), "superado": bool(m["superado"])} for m in conn.execute(
        "SELECT m.id, m.tipo, m.estado, m.valor_protocolado_centavos, "
        "(? = 'vigente' AND EXISTS (SELECT 1 FROM espelho_medicoes em2 JOIN espelhos e2 ON e2.id=em2.espelho_id "
        " WHERE em2.medicao_id=m.id AND e2.situacao='vigente' AND e2.versao > ?)) AS superado "
        "FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id WHERE em.espelho_id=? ORDER BY m.tipo",
        (d["situacao"], d["versao"], espelho_id))]
    d["arquivos"] = _arquivos(conn, espelho_id)
    d["criado_por_nome"] = (conn.execute("SELECT nome FROM usuarios WHERE id=?", (d["criado_por"],)).fetchone()
                            or [None])[0]
    d["envio"] = None
    if d["envio_id"]:
        e = conn.execute("SELECT id, remetente, para, copia, assunto, enviado_em FROM envios WHERE id=?",
                         (d["envio_id"],)).fetchone()
        d["envio"] = {**dict(e), "para": json.loads(e["para"]), "copia": json.loads(e["copia"])}
    # issue #798: o envio ao faturamento feito por fora, registrado nesta versao (o dia informado, sem hora)
    d["envio_externo"] = None
    if d["envio_externo_em"]:
        d["envio_externo"] = {
            "enviado_em": d["envio_externo_em"], "observacao": d["envio_externo_observacao"],
            "registrado_em": d["envio_externo_registrado_em"],
            "registrado_por_nome": (conn.execute("SELECT nome FROM usuarios WHERE id=?",
                                                 (d["envio_externo_por"],)).fetchone() or [None])[0]}
    d["reserva"] = envio_reserva.leitura(conn, "espelhos", espelho_id)      # o envio retido: o passo avisa e o resolve
    return d


def listar(conn, contrato_id: int) -> list[dict]:
    # versao antes da competencia (#208): no mesmo numero a versao cresce a cada geracao, entao o mais novo vem
    # primeiro mesmo quando a versao nova tem competencia anterior
    ids = [r[0] for r in conn.execute("SELECT id FROM espelhos WHERE contrato_id=? "
                                      "ORDER BY numero DESC, versao DESC", (contrato_id,))]
    return [detalhe(conn, i) for i in ids]


# --- issue #359: o aprovado mudou depois do espelho ----------------------------------------------------------

# Decisao do dono de 03/11/2026: o boletim novo com outro valor pode ser glosa, correcao ou reemissao do orgao; o aviso
# so' diz que o aprovado mudou, nunca que e' glosa. Situacoes de `desatualizadas`, com o texto do aviso:
APROVADO_MUDOU = "aprovado_mudou"           # espelho gerado ou enviado: gerar de novo
NOTA_EMITIDA = "nota_emitida"               # nota emitida: o espelho nao se gera mais (revisor, PR #474)
NAO_CONFERIDO = "nao_conferido"             # espelho antigo sem valor de referencia nenhum (gate Sol, PR #474)
TEXTO_AVISO = {APROVADO_MUDOU: "o aprovado mudou depois do espelho, gere o espelho de novo",
               NOTA_EMITIDA: "o aprovado mudou depois do espelho e a nota já foi emitida",
               NAO_CONFERIDO: "não foi possível conferir o valor do espelho antigo, gere o espelho de novo"}
# uma situacao por medicao; no par (ou no espelho com mais de uma), a que pede o ato vem primeiro
PRIORIDADE = {APROVADO_MUDOU: 0, NAO_CONFERIDO: 1, NOTA_EMITIDA: 2}
# a nota emitida segue avisando (a nota da v1 lancada pelo RM leva a medicao a `nota_emitida` com o aviso na tela);
# do protocolo em diante o aviso sai
ESTADOS_DO_AVISO = (*medicoes.ESTADOS_ESPELHO, "nota_emitida")


_VALOR_NO_ESPELHO = ("CASE WHEN em.valor_centavos IS NULL AND em.valor_com_sinal_centavos < 0 "
                     "THEN em.valor_com_sinal_centavos ELSE em.valor_centavos END")


def _valor_pelas_entradas(crua: tuple | None, regra_sha256: str | None, entradas: str, tipo: str) -> int | None:
    """O valor da medicao `tipo` no espelho de antes da 065, pelas entradas gravadas nele (JSON por chave da regra),
    somadas por natureza (`espelho.valor_por_natureza`, a conta da geracao). So' com a regra da obra que ainda e' a do
    espelho (mesmo sha256): com outra regra, as chaves das entradas podem nao dizer a mesma natureza. `crua` e' a linha
    de `_regra_crua`. Sem valor daquela natureza (ou com outra regra), None."""
    if crua is None or crua[3] != regra_sha256:
        return None
    return espelho.valor_por_natureza(json.loads(crua[1]), json.loads(entradas)).get(tipo)


def valor_no_espelho(conn, espelho_id: int, medicao_id: int) -> dict:
    """Issue #883: o valor de uma medicao num espelho e de onde ele veio, pela mesma leitura de `desatualizadas`: a
    coluna de `espelho_medicoes` (065, e a 078 para o negativo do reajuste), senao as entradas do proprio espelho
    pela regra da obra, se ainda for a dele. Sem o fallback de `desatualizadas` (o aprovado de entao, senao o pedido):
    aquilo e' o que o espelho travou, nao o que ele leva. No espelho de mais de uma medicao (execucao e reajuste), as
    entradas separam o valor de cada uma pela natureza da regra.

    Devolve {valor_centavos, origem ('coluna' | 'entradas' | None), sem_valor (por que nao ha' valor, ou None)}."""
    r = conn.execute(
        f"SELECT {_VALOR_NO_ESPELHO} AS valor, e.contrato_id, e.entradas, e.regra_sha256, m.tipo "
        "FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id JOIN medicoes m ON m.id=em.medicao_id "
        "WHERE em.espelho_id=? AND em.medicao_id=?", (espelho_id, medicao_id)).fetchone()
    if r is None:
        raise ValueError(f"a medição {medicao_id} não está no espelho {espelho_id}")
    if r["valor"] is not None:
        return {"valor_centavos": r["valor"], "origem": "coluna", "sem_valor": None}
    crua = _regra_crua(conn, r["contrato_id"])
    valor = _valor_pelas_entradas(crua, r["regra_sha256"], r["entradas"], r["tipo"])
    if valor is not None:
        return {"valor_centavos": valor, "origem": "entradas", "sem_valor": None}
    if crua is None or crua[3] != r["regra_sha256"]:
        porque = ("a regra do espelho da obra não é mais a que gerou este espelho, e sem ela as entradas não dizem "
                  "de qual medição é cada valor")
    else:
        porque = f"as entradas do espelho não têm valor de {medicoes.ROTULO_TIPO.get(r['tipo'], r['tipo'])}"
    return {"valor_centavos": None, "origem": None, "sem_valor": porque}


def _diferencas_do_aprovado(conn, espelho_ids: set[int]) -> dict[tuple[int, str], int]:
    """#955 (P16): {(espelho, tipo): valor no espelho menos o aprovado} das medicoes em que o espelho saiu, por escolha
    de quem gerou, com valor diferente do APROVADO (boletim ou atestado) daquela hora; vem da auditoria de `gerar`. A
    diferenca contra o pedido nao entra: sem aprovado na hora, o boletim que chega depois se compara com o espelho."""
    out: dict[tuple[int, str], int] = {}
    ids = sorted(espelho_ids)
    for i in range(0, len(ids), 500):
        lote = ids[i:i + 500]
        for r in conn.execute("SELECT entidade_id, depois FROM audit_log WHERE acao='espelho.gerar' AND entidade='espelho' "
                              f"AND entidade_id IN ({','.join('?' * len(lote))})", [str(x) for x in lote]):
            for tipo, d in (json.loads(r["depois"] or "{}").get("diferencas") or {}).items():
                if isinstance(d, dict) and d.get("fonte") in ("boletim", "atestado"):
                    out[(int(r["entidade_id"]), tipo)] = int(d["centavos"])
    return out


def _aprovado_da_escolha(conn, medicao_id: int, espelho_id: int, valor: int, escolhidos: dict[tuple[int, str], int],
                         tipo: str) -> int:
    """O aprovado que valia quando `valor` entrou no espelho desta medicao. Versao nova com o mesmo valor da anterior nao
    e' escolha nova (o formulario partia dele): vale o de quando ele entrou, e o aviso fica ate' o valor mudar."""
    anteriores = conn.execute(
        f"SELECT e.id, {_VALOR_NO_ESPELHO} AS valor FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "WHERE em.medicao_id=? AND e.versao < (SELECT versao FROM espelhos WHERE id=?) ORDER BY e.versao DESC",
        (medicao_id, espelho_id)).fetchall()
    for a in anteriores:
        if a["valor"] != valor:
            break
        espelho_id = a["id"]
    escolhido = escolhidos.get((espelho_id, tipo))
    if escolhido is None:
        escolhido = _diferencas_do_aprovado(conn, {espelho_id}).get((espelho_id, tipo), 0)
    return valor - escolhido


def desatualizadas(conn, medicao_id: int | None = None) -> list[dict]:
    """Medicoes com espelho gerado, enviado ou nota emitida cujo aprovado vigente difere do valor delas no espelho
    vigente mais novo (fora o reajuste de pedido negativo: o aprovado gravado nele perdeu o sinal, e o espelho usa o
    pedido, `_travados`), menos a diferenca escolhida contra o aprovado ao gerar (#955, `_aprovado_da_escolha`; `situacao` APROVADO_MUDOU, ou NOTA_EMITIDA na nota emitida, onde o espelho nao se gera mais).

    O valor do espelho vem de `espelho_medicoes.valor_centavos` (065); o negativo do reajuste, de
    `valor_com_sinal_centavos` (078, issue #589). No espelho de antes da coluna: das entradas
    gravadas pela regra da obra, se ela ainda e' a do espelho (mesmo sha256); senao, do que o espelho travou ao ser
    gerado (#284): o aprovado que valia entao (ultimo atesto ate' o espelho), senao o pedido. Sem nenhum dos dois nao
    ha' como comparar: NAO_CONFERIDO (na nota emitida, o texto da nota emitida, que nao pede o espelho).

    Uma consulta so' (rodada 2 da PR #474): as versoes vigentes por medicao numa CTE, pelo indice de
    `espelho_medicoes (medicao_id, espelho_id)` da 065, e o nome da obra junto. Devolve {id, contrato_id, obra, numero,
    tipo, estado, espelho_id, situacao, aprovado_centavos, espelho_centavos}."""
    marcas = ",".join("?" * len(ESTADOS_DO_AVISO))
    linhas = conn.execute(
        "WITH alvo AS (SELECT id FROM medicoes "
        f"  WHERE estado IN ({marcas}) AND valor_atestado_centavos IS NOT NULL "
        "  AND NOT (tipo='reajuste' AND COALESCE(valor_protocolado_centavos, 0) < 0) AND (? IS NULL OR id=?)), "
        "vig AS (SELECT em.medicao_id, MAX(e.versao) AS versao FROM alvo JOIN espelho_medicoes em ON em.medicao_id=alvo.id "
        "  JOIN espelhos e ON e.id=em.espelho_id WHERE e.situacao='vigente' GROUP BY em.medicao_id) "
        f"SELECT m.id, m.contrato_id, {nome_obra.SQL}, m.numero, m.tipo, m.estado, "
        "m.valor_atestado_centavos AS aprovado, m.valor_protocolado_centavos AS pedido, e.id AS espelho_id, "
        # issue #589: o valor da 065 manda; so' o negativo (que a 065 nao guarda) vem da coluna com sinal (078). A 065
        # nula sem negativo continua sendo o espelho de antes da coluna
        f"{_VALOR_NO_ESPELHO} AS valor_centavos, e.entradas, e.regra_sha256, "
        f"CASE WHEN {_VALOR_NO_ESPELHO} IS NULL THEN (SELECT a.valor_centavos "
        "  FROM medicao_atestos a "
        "  WHERE a.medicao_id=m.id AND a.criado_em <= e.criado_em ORDER BY a.id DESC LIMIT 1) END AS aprovado_no_espelho "
        "FROM vig JOIN medicoes m ON m.id=vig.medicao_id JOIN contratos c ON c.id=m.contrato_id "
        # a versao e' unica por (contrato, numero) (UNIQUE da 020) e a medicao, por (contrato, numero, tipo)
        "JOIN espelhos e ON e.contrato_id=m.contrato_id AND e.numero=m.numero AND e.versao=vig.versao "
        "JOIN espelho_medicoes em ON em.espelho_id=e.id AND em.medicao_id=m.id ORDER BY m.id",
        (*ESTADOS_DO_AVISO, medicao_id, medicao_id)).fetchall()
    regras: dict[int, tuple | None] = {}
    escolhidos = _diferencas_do_aprovado(conn, {r["espelho_id"] for r in linhas})
    out = []
    for r in linhas:
        valor = r["valor_centavos"]
        if valor is None:
            if r["contrato_id"] not in regras:
                regras[r["contrato_id"]] = _regra_crua(conn, r["contrato_id"])
            valor = _valor_pelas_entradas(regras[r["contrato_id"]], r["regra_sha256"], r["entradas"], r["tipo"])
            if valor is None:
                # o que o espelho travou ao ser gerado (#284): o aprovado de entao, senao o pedido
                valor = r["aprovado_no_espelho"] if r["aprovado_no_espelho"] is not None else r["pedido"]
        # #955 (P16): o espelho que saiu com valor diferente do aprovado (a diferenca so' aparece) compara o aprovado
        # de hoje com o aprovado de quando foi gerado: o aviso e' do aprovado que MUDOU depois do espelho
        referencia = valor
        if valor is not None and (r["espelho_id"], r["tipo"]) in escolhidos:
            referencia = _aprovado_da_escolha(conn, r["id"], r["espelho_id"], valor, escolhidos, r["tipo"])
        if valor is None:
            situacao = NOTA_EMITIDA if r["estado"] == "nota_emitida" else NAO_CONFERIDO
        elif r["aprovado"] != referencia:
            situacao = NOTA_EMITIDA if r["estado"] == "nota_emitida" else APROVADO_MUDOU
        else:
            continue
        out.append({"id": r["id"], "contrato_id": r["contrato_id"], **nome_obra.repassar(r), "numero": r["numero"],
                    "tipo": r["tipo"], "estado": r["estado"], "espelho_id": r["espelho_id"], "situacao": situacao,
                    "aprovado_centavos": r["aprovado"], "espelho_centavos": valor})
    return out


# --- envio ao faturamento (spec §5.2) --------------------------------------------------------

def _geral(conn) -> dict:
    r = conn.execute("SELECT valor FROM cadastro_geral WHERE chave='faturamento'").fetchone()
    if r is None:
        raise ValueError("cadastro geral sem `faturamento`: rode `cadastro aplicar` com geral.yaml")
    return json.loads(r["valor"])


def rotulo_medicao(numero: int, saidas: list[dict]) -> str:
    """'10ª Medição', '10ª Medição e Reajuste', '14ª Medição e Projeto', '3ª Medição, Projeto e Reajuste'."""
    nat = {s["natureza"] for s in saidas}
    partes = [n for n, presente in (("Medição", "medicao" in nat), ("Projeto", "projeto" in nat),
                                    ("Reajuste", "reajuste" in nat)) if presente]
    texto = partes[0] if len(partes) == 1 else ", ".join(partes[:-1]) + " e " + partes[-1]
    return f"{numero}ª {texto}"


def saudacao() -> str:
    return "Bom dia." if tempo.para_local(tempo.agora_utc()).hour < 12 else "Boa tarde."


def _recusar_superado(conn, d: dict, faca: str = "envie aquela versão") -> None:
    """Espelho misto com uma medicao que ja' tem espelho mais novo (#208) nao se envia: mandaria ao faturamento
    o valor velho dela. A versao mais nova e' a que vale para essa medicao. `faca` (issue #798): o que fazer, no
    texto; o registro do envio por fora usa a mesma recusa."""
    for m in d["medicoes"]:
        if m["superado"]:
            v = conn.execute("SELECT MAX(e.versao) FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
                             "WHERE em.medicao_id=? AND e.situacao='vigente'", (m["id"],)).fetchone()[0]
            raise ValueError(f"{medicoes.nome_medicao(d['numero'], m['tipo'])} tem espelho mais novo "
                             f"(versão {v}): {faca}")


class AprovadoMudou(envio_reserva.EnvioEmAndamento):
    """409 `APROVADO_MUDOU` do envio do espelho com o valor de antes: avisa e so' segue confirmado (docs/adr/0002)."""

    def __init__(self, itens: list[dict]):
        partes = [f"{x['medicao']}: o espelho leva {dinheiro.format_brl(x['espelho_centavos'])}, e o aprovado agora é "
                  f"{dinheiro.format_brl(x['aprovado_centavos'])}" for x in itens]
        super().__init__(f"O e-mail não foi enviado: o aprovado mudou depois do espelho. {'; '.join(partes)}. Gere o espelho "
                         "de novo ou confirme o envio com o valor do espelho.", "APROVADO_MUDOU")
        self.itens = itens

    def detalhe(self) -> dict:
        return {**super().detalhe(), "aprovado_mudou": self.itens}


def aprovado_mudou(conn, d: dict) -> list[dict]:
    """As medicoes do espelho `d` (`detalhe`) cujo aprovado de agora nao e' o de quando ele foi gerado (`desatualizadas`)."""
    out = []
    for m in d["medicoes"]:
        for x in desatualizadas(conn, medicao_id=m["id"]):
            if x["espelho_id"] == d["id"] and x["situacao"] != NAO_CONFERIDO:
                out.append({"medicao_id": x["id"], "medicao": medicoes.nome_medicao(x["numero"], x["tipo"]),
                            "aprovado_centavos": x["aprovado_centavos"], "espelho_centavos": x["espelho_centavos"]})
    return out


def previa_envio(conn, espelho_id: int, remetente: str | None = None) -> dict:
    d = detalhe(conn, espelho_id)
    if d is None:
        raise ValueError("espelho não encontrado")
    if d["situacao"] != "vigente":
        raise ValueError("esta versão do espelho foi substituída; envie a versão vigente")
    _recusar_superado(conn, d)
    g = _geral(conn)
    c = contratos.vigente(conn, d["contrato_id"])
    emissores = {s["emissor"] for s in d["saidas"]}
    extras = []
    for e in conn.execute("SELECT chave, emails_faturamento FROM entidades "
                          "WHERE papel='consorciada' AND chave IS NOT NULL"):
        if e["chave"] in emissores and e["emails_faturamento"]:
            extras += json.loads(e["emails_faturamento"])
    para = list(dict.fromkeys(g["para"] + extras))
    # o e-mail de login e a conta do Outlook podem ser diferentes; nenhum dos dois vai em copia de si mesmo
    fora = {(remetente or "").lower()} | correio.contas_do_usuario(conn, remetente or "")
    copia = [e for e in g["copia"] if e not in para and e.lower() not in fora]
    existentes = _existentes(conn, d["contrato_id"], d["numero"], d["competencia"], _principal({m["tipo"] for m in d["medicoes"]}))
    no_orgao = _numero_no_orgao(existentes, {m["tipo"] for m in d["medicoes"]}, d["numero"])
    assunto = g["assunto"].format(medicao=rotulo_medicao(no_orgao, d["saidas"]),
                                  competencia=f"{d['competencia'][5:7]}/{d['competencia'][:4]}",
                                  obra=_obra(c), instrumento=c["numero_instrumento"])
    corpo = g["corpo"].replace("{saudacao}", saudacao())
    anexos = [{"nome": a["nome"], "tamanho": a["tamanho"]} for a in d["arquivos"]]
    total = sum(a["tamanho"] for a in anexos)
    avisos = []
    if total > correio.MAX_TOTAL:
        avisos.append(f"anexos somam {total // 1024 // 1024} MB; o limite do e-mail é "
                      f"{correio.MAX_TOTAL // 1024 // 1024} MB")
    # so' o envio que cobre uma destas medicoes (#208): o da 3a de execucao nao e' substituido pelo da 3a de Projeto
    mids = [m["id"] for m in d["medicoes"]]
    ja = conn.execute(
        "SELECT MAX(e.versao) FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
        # issue #798: o envio registrado como feito por fora tambem e' envio desta medicao ao faturamento
        "WHERE (e.envio_id IS NOT NULL OR e.envio_externo_em IS NOT NULL) "
        f"AND em.medicao_id IN ({','.join('?' * len(mids))})",
        mids).fetchone()[0] if mids else None
    if ja is not None:
        avisos.append(f"a versão {ja} deste espelho já foi enviada ao faturamento; este envio substitui")
    return {"para": para, "copia": copia, "assunto": assunto, "corpo": corpo,
            "anexos": anexos, "total": total, "limite": correio.MAX_TOTAL, "avisos": avisos,
            "aprovado_mudou": aprovado_mudou(conn, d)}


def _html(texto: str) -> str:
    if html_email.eh_html(texto):           # corpo formatado no editor (issue #191): so' a lista fechada passa
        return html_email.sanitizar(texto)
    return "".join(f"<p>{html.escape(linha) or '&nbsp;'}</p>" for linha in texto.strip().splitlines())


def enviar(conn, usuario: dict, espelho_id: int, para: list[str], copia: list[str], assunto: str,
           corpo: str, cco: list[str] | None = None, reenviar: bool = False,
           aprovado_visto: dict[int, int] | None = None) -> int:
    """`aprovado_visto`: {medicao: aprovado} que a pessoa confirmou ao mandar o espelho com o valor de antes."""
    d = detalhe(conn, espelho_id)
    if d is None or d["situacao"] != "vigente":
        raise ValueError("esta versão do espelho foi substituída; envie a versão vigente")
    _recusar_superado(conn, d)
    if not para:
        raise ValueError("informe ao menos um destinatário")
    # Antes de mandar o e-mail (que nao se desfaz): medicao encerrada nesse meio-tempo nao
    # recebe espelho. Protocolada continua podendo (o estado so' anda para a frente).
    _recusar_medicao_fechada(d, "o espelho não pode ser enviado")
    # Reenviar a versao vigente continua permitido ("este envio substitui"), mas so' confirmado (S8, 10/10/2026):
    # um clique repetido depois de o primeiro terminar le o envio_id novo, passa pela reserva e manda o segundo
    # e-mail ao faturamento sem ninguem decidir. Leitura so', antes de reservar.
    if d["envio_id"] is not None and not reenviar:
        e = conn.execute("SELECT e.enviado_em, u.nome FROM envios e LEFT JOIN usuarios u ON u.id=e.usuario_id "
                         "WHERE e.id=?", (d["envio_id"],)).fetchone()
        em = tempo.para_local(datetime.datetime.fromisoformat(e["enviado_em"]))
        nome = e["nome"] or "outro usuário"
        raise envio_reserva.EnvioEmAndamento(
            f"Esta versão do espelho já foi enviada ao faturamento (às {em:%H:%M} por {nome}). Para mandar de novo, "
            "confirme o reenvio.", "ESPELHO_JA_ENVIADO", em.isoformat(), nome)
    # Issue #798: o envio registrado como feito por fora tambem e' envio. Mandar pelo sistema depois dele e' reenvio,
    # e so' sai confirmado (seria o segundo pedido de emissao das mesmas notas ao faturamento).
    if d["envio_externo"] is not None and not reenviar:
        raise _ja_enviado_por_fora(d["envio_externo"])
    # Reserva atomica antes do e-mail (A-01, 10/10/2026): barra o envio SIMULTANEO, ou o que leu antes de outro
    # terminar.
    envio_reserva.reservar(conn, "espelhos", espelho_id, usuario["id"], d["envio_id"])
    try:
        # Issue #798: o registro por fora gravado entre a leitura acima e a reserva. Com a reserva tomada nenhum
        # registro novo entra (ele a recusa), entao esta leitura decide: se ja' ha' registro que este envio nao viu,
        # o e-mail nao sai e a reserva e' solta pelo `except` abaixo. Dos dois atos ao mesmo tempo, so' um vence.
        agora = detalhe(conn, espelho_id)
        if agora["envio_externo_em"] != d["envio_externo_em"]:
            raise _ja_enviado_por_fora(agora["envio_externo"])
        _recusar_medicao_fechada(agora, "o espelho não pode ser enviado")      # cancelada entre a leitura e a reserva
        # o boletim novo que chegou com a janela aberta: a confirmacao vale so' para o aprovado que a pessoa viu
        mudou = aprovado_mudou(conn, agora)
        if any((aprovado_visto or {}).get(x["medicao_id"]) != x["aprovado_centavos"] for x in mudou):
            raise AprovadoMudou(mudou)
        # com que valor o espelho saiu, e qual aprovado a pessoa viu ao confirmar: fica na auditoria do envio
        marca = {"aprovado_mudou": [{k: x[k] for k in ("medicao_id", "espelho_centavos", "aprovado_centavos")} for x in mudou]}
        anexos = []
        for a in d["arquivos"]:
            rel = conn.execute("SELECT arquivo FROM medicao_documentos WHERE id=?",
                               (a["documento_id"],)).fetchone()[0]
            anexos.append((a["nome"], arquivos.caminho_seguro(rel).read_bytes()))
        if sum(len(b) for _, b in anexos) > correio.MAX_TOTAL:
            raise ValueError("anexos acima do limite do e-mail; divida o envio")
        # Envia e SO' ENTAO registra (correio.enviar_e_registrar): falha de envio nao muda nada.
        envio_id = correio.enviar_e_registrar(conn, usuario, "espelho", para, copia, assunto, _html(corpo), anexos,
                                              cco=cco, reserva=("espelhos", [espelho_id]), marca=marca,
                                              falha={"chave": f"espelho:{espelho_id}", "objeto_id": espelho_id,
                                                     "contrato_id": d["contrato_id"], "medicao_id": d["medicoes"][0]["id"]})
    except correio.EnvioNaoRegistrado:
        raise                                       # o e-mail saiu: a reserva fica e segura a repeticao
    except Exception:
        envio_reserva.liberar_com_retentativa(conn, "espelhos", espelho_id)    # nada saiu: destrava e sobe o erro
        raise
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_enviado(conn, usuario["id"], envio_id, [espelho_id], marca)
    return envio_id


def marcar_enviado(conn, usuario_id: int, envio_id: int, ids: list[int], marca: dict) -> None:
    """A marca final do envio do espelho, dentro da mutacao de quem chama (como `protocolo.marcar_enviado`)."""
    from app import notas   # import local: notas importa este modulo pela cadeia frc/medicoes
    for espelho_id in ids:
        d = detalhe(conn, espelho_id)
        envio_reserva.liberar(conn, "espelhos", espelho_id)
        for m in d["medicoes"]:
            conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)",
                         (envio_id, m["id"]))
            medicoes.marcar_espelho_enviado(conn, usuario_id, m["id"])
            # gate Sol, rodada 5 da PR #555: a versao nova do espelho pode ja' estar atendida pelas notas alocadas
            # (valor corrigido para o da nota, ou natureza sem saida da Lotufo com a fatura ja' casada); como o
            # fechamento so' rodava ao alocar, a medicao ficava em `espelho_enviado` sem nada a esperar
            notas.fechar_se_completa(conn, usuario_id, m["id"])
        conn.execute("UPDATE espelhos SET envio_id=? WHERE id=?", (envio_id, espelho_id))
        auditoria.registrar(conn, usuario_id, "espelho.enviar", "espelho", espelho_id, None,
                            {"envio_id": envio_id, "medicoes": [m["id"] for m in d["medicoes"]],
                             **({"aprovado_mudou": marca["aprovado_mudou"]} if marca.get("aprovado_mudou") else {})})


# --- envio ao faturamento feito por fora (issue #798) ----------------------------------------------------------

ENVIO_EXTERNO = "espelho.envio_externo"
TETO_OBSERVACAO_EXTERNO = 500


def _recusar_medicao_fechada(d: dict, consequencia: str) -> None:
    """Medicao cancelada ou desistida nao recebe espelho, nem pelo e-mail do sistema nem pelo registro por fora."""
    fechadas = [m for m in d["medicoes"] if m["estado"] in ("cancelada", "desistida")]
    if fechadas:
        raise ValueError(f"{medicoes.nome_medicao(d['numero'], fechadas[0]['tipo'])} está "
                         f"{medicoes.rotulo_estado(fechadas[0]['estado'])}: {consequencia}")


def _data_br(iso: str) -> str:
    return datetime.date.fromisoformat(iso).strftime("%d/%m/%Y")


def _registrado_em_local(externo: dict) -> str:
    """O instante do registro por fora em ISO local (Cuiaba), como o `reservado_em` das outras recusas de envio."""
    return tempo.para_local(datetime.datetime.fromisoformat(externo["registrado_em"])).isoformat()


def _ja_enviado_por_fora(externo: dict) -> envio_reserva.EnvioEmAndamento:
    """409 `ESPELHO_JA_ENVIADO` do envio pelo sistema depois do registro por fora: a tela pede a confirmacao do
    reenvio, como na versao ja' enviada pelo sistema."""
    nome = externo["registrado_por_nome"] or "outro usuário"
    return envio_reserva.EnvioEmAndamento(
        "O envio desta versão do espelho ao faturamento já está registrado como feito por fora (em "
        f"{_data_br(externo['enviado_em'])}, registrado por {nome}). Para mandar pelo sistema, confirme o reenvio.",
        "ESPELHO_JA_ENVIADO", _registrado_em_local(externo), nome)


def _data_do_envio_externo(d: dict, enviado_em: str) -> str:
    """O dia do envio feito por fora (AAAA-MM-DD): obrigatorio, nao futuro e nao anterior ao periodo do espelho. O
    dia pode ser anterior a' geracao do espelho no sistema (o registro vem depois do fato), mas nao ao periodo que
    ele mede: a data vale como o dia do pedido da nota (docs/adr/0005), e um ano digitado errado abriria o vinculo
    pela saida do espelho a nota antiga de mesmo valor."""
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", enviado_em or ""):
            raise ValueError
        data = datetime.date.fromisoformat(enviado_em)
    except (TypeError, ValueError):
        raise ValueError("Data do envio inválida (use AAAA-MM-DD)") from None
    if data > tempo.hoje_local():
        raise ValueError("A data do envio não pode ser futura")
    inicio = d["periodo_inicio"] or espelho.periodo_do_mes(d["competencia"])[0]
    if data.isoformat() < inicio:
        raise ValueError(f"A data do envio é anterior ao período do espelho (início em {_data_br(inicio)})")
    return data.isoformat()


def registrar_envio_externo(conn, usuario_id: int, espelho_id: int, enviado_em: str,
                            observacao: str | None = None) -> dict:
    """"Já enviei por fora" (issue #798): o espelho foi ao faturamento por e-mail, fora do sistema. Grava o dia do
    envio, a observacao e quem registrou na versao vigente e leva as medicoes dela de `espelho_gerado` a
    `espelho_enviado` (e a `nota_emitida`, se as notas ja' estao alocadas), como o envio pelo sistema. Nenhum e-mail
    sai e nenhuma reserva e' tomada: tudo acontece num `db.mutacao` (BEGIN IMMEDIATE), o mesmo lock da reserva do
    envio pelo sistema, entao de dois registros simultaneos, ou de um registro e um envio, so' um vence.

    Recusas: versao substituida ou superada, medicao cancelada ou desistida e data invalida (ValueError); versao ja'
    enviada pelo sistema ou ja' registrada por fora (EnvioEmAndamento, 409: o registro repetido nao duplica); envio
    pelo sistema reservado ou em andamento (ValueError, como nos registros por fora da planilha/carta e dos
    assinados)."""
    from app import notas   # import local: notas importa este modulo pela cadeia frc/medicoes
    obs = (observacao or "").strip() or None
    if obs and len(obs) > TETO_OBSERVACAO_EXTERNO:
        raise ValueError(f"Observação longa demais (até {TETO_OBSERVACAO_EXTERNO} caracteres)")
    with db.mutacao(conn):
        d = detalhe(conn, espelho_id)
        if d is None:
            raise ValueError("espelho não encontrado")
        if d["situacao"] != "vigente":
            raise ValueError("esta versão do espelho foi substituída; registre o envio da versão vigente")
        _recusar_superado(conn, d, "registre o envio daquela versão")
        _recusar_medicao_fechada(d, "o envio do espelho não pode ser registrado")
        data = _data_do_envio_externo(d, enviado_em)
        if d["envio"] is not None:
            em = tempo.para_local(datetime.datetime.fromisoformat(d["envio"]["enviado_em"]))
            raise envio_reserva.EnvioEmAndamento(
                f"Esta versão do espelho já foi enviada ao faturamento pelo sistema (em {em:%d/%m/%Y} às {em:%H:%M}): "
                "não há envio por fora a registrar.", "ESPELHO_JA_ENVIADO", em.isoformat())
        if d["envio_externo"] is not None:
            ja = d["envio_externo"]
            nome = ja["registrado_por_nome"] or "outro usuário"
            raise envio_reserva.EnvioEmAndamento(
                f"O envio por fora desta versão do espelho já está registrado (em {_data_br(ja['enviado_em'])}, por "
                f"{nome}).", "ESPELHO_ENVIO_EXTERNO_JA_REGISTRADO", _registrado_em_local(ja), nome)
        # o e-mail que esta' saindo pelo sistema nao se registra por fora: seriam dois envios. O preso, que o sistema nao
        # sabe se saiu, este registro encerra
        try:
            encerrada = envio_reserva.encerrar_por_fora(conn, "espelhos", espelho_id)
        except envio_reserva.EnvioEmAndamento as e:
            if not e.ja_saiu:
                raise ValueError(str(e)) from None
            encerrada = None        # a recusa vem logo abaixo, com a versao do espelho
        _recusar_envio_reservado(conn, d["contrato_id"], d["numero"], [m["tipo"] for m in d["medicoes"]],
                                 "registrar o envio por fora")
        # as mesmas condicoes no UPDATE: quem barra o perdedor de uma corrida e' ele, nao a leitura acima
        cur = conn.execute(
            "UPDATE espelhos SET envio_externo_em=?, envio_externo_observacao=?, envio_externo_por=?, "
            "envio_externo_registrado_em=datetime('now') WHERE id=? AND situacao='vigente' AND envio_id IS NULL "
            "AND envio_externo_em IS NULL AND envio_reservado_em IS NULL", (data, obs, usuario_id, espelho_id))
        db.exigir_uma_linha(cur, "O espelho mudou enquanto o envio era registrado: confira e tente de novo")
        estados = {}        # o estado de cada medicao antes, para o desfazer voltar so' as que este registro levou
        for m in d["medicoes"]:
            estados[m["id"]] = conn.execute("SELECT estado FROM medicoes WHERE id=?", (m["id"],)).fetchone()[0]
            medicoes.marcar_espelho_enviado(conn, usuario_id, m["id"])
            # como no envio pelo sistema: as notas ja' alocadas (anexadas antes do registro) fecham a medicao
            notas.fechar_se_completa(conn, usuario_id, m["id"])
        depois_de = {r[0]: r[1] for r in conn.execute(
            f"SELECT id, estado FROM medicoes WHERE id IN ({','.join('?' * len(estados))})", list(estados))}
        auditoria.registrar(conn, usuario_id, ENVIO_EXTERNO, "espelho", espelho_id, {"envio_externo_em": None},
                            {"envio_externo_em": data, "observacao": obs, "versao": d["versao"],
                             "medicoes": [m["id"] for m in d["medicoes"]],
                             **({"reserva_encerrada": encerrada} if encerrada else {}),
                             # pagina da medicao (04/12/2026): o que o desfazer volta
                             "estados_antes": {str(k): v for k, v in estados.items()},
                             "estados_depois": {str(k): v for k, v in depois_de.items()}})
        evento = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
    # `envio_auditoria_id`: o evento deste registro, que o Desfazer da tela manda de volta (desfaz este, e nao outro);
    # `desfaz`: a tela so' oferece o Desfazer quando `desfazer_envio_externo` o aceitaria
    return {"espelho_id": espelho_id, "enviado_em": data, "envio_auditoria_id": evento,
            "desfaz": encerrada is None and all(depois_de[k] in (v, "espelho_enviado") for k, v in estados.items())}


ENVIO_EXTERNO_DESFEITO = "espelho.envio_externo_desfeito"


def desfazer_envio_externo(conn, usuario: dict, espelho_id: int, envio_id: int | None = None) -> None:
    """O "Desfazer" (15 s na tela) do "Já enviei por fora" do espelho (pagina da medicao, 04/12/2026; regras comuns em
    `desfazer`): ate' `desfazer.JANELA` depois do registro, de quem registrou ou do administrador, e so' se nada
    aconteceu depois (envio pelo sistema, versao nova do espelho, nota anexada, outro evento das medicoes). Limpa o
    registro por fora da versao (`envio_externo_*`, migracao 095) e as medicoes que ele levou de `espelho_gerado` a
    `espelho_enviado` voltam. Se o registro ja' fechou a medicao em `nota_emitida` (notas alocadas antes), nao se
    desfaz. O evento do registro fica; um evento novo leva o antes completo. `envio_id` (o `envio_auditoria_id` do
    registro, que a tela devolve): desfaz esse registro e recusa se outro entrou no lugar dele, como na planilha/carta.
    Recusas: `desfazer.NaoDesfaz` (409), `desfazer.SemPermissao` (403), ValueError (422)."""
    from app import desfazer
    with db.mutacao(conn):
        e = conn.execute("SELECT * FROM espelhos WHERE id=?", (espelho_id,)).fetchone()
        if e is None:
            raise ValueError("espelho não encontrado")
        ev = conn.execute("SELECT id, acao, depois FROM audit_log WHERE entidade='espelho' AND entidade_id=? "
                          "AND acao IN (?, ?) ORDER BY id DESC LIMIT 1",
                          (str(espelho_id), ENVIO_EXTERNO, ENVIO_EXTERNO_DESFEITO)).fetchone()
        if ev is not None and ev["acao"] == ENVIO_EXTERNO_DESFEITO and not e["envio_externo_em"]:
            raise desfazer.NaoDesfaz("O envio por fora deste espelho já foi desfeito")
        if not e["envio_externo_em"] or ev is None:
            raise ValueError("Esta versão do espelho não tem envio por fora a desfazer")
        if envio_id is not None and ev["id"] != envio_id:
            raise desfazer.NaoDesfaz("Outro envio por fora deste espelho foi registrado depois deste: ele fica como está")
        desfazer.conferir(usuario, e["envio_externo_por"], e["envio_externo_registrado_em"])
        depois_ev = medicoes._json_dict(ev["depois"]) or {}
        if depois_ev.get("reserva_encerrada"):
            raise desfazer.NaoDesfaz(desfazer.ENCERROU_O_ENVIO)
        ids = [int(x) for x in depois_ev.get("medicoes") or []]
        antes_est, depois_est = depois_ev.get("estados_antes") or {}, depois_ev.get("estados_depois") or {}
        algo_depois = desfazer.NaoDesfaz("Algo aconteceu depois do registro (envio pelo sistema, versão nova, nota "
                                         "anexada...): o envio por fora não se desfaz mais")
        if e["envio_id"] is not None or e["envio_reservado_em"] or e["situacao"] != "vigente" or not depois_est:
            raise algo_depois
        if conn.execute("SELECT 1 FROM audit_log WHERE entidade='espelho' AND entidade_id=? AND id>? LIMIT 1",
                        (str(espelho_id), ev["id"])).fetchone():
            raise algo_depois
        atuais = {r[0]: r[1] for r in conn.execute(
            f"SELECT id, estado FROM medicoes WHERE id IN ({','.join('?' * len(ids))})", ids)} if ids else {}
        for mid in ids:
            if atuais.get(mid) != depois_est.get(str(mid)) or conn.execute(
                    "SELECT 1 FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND id>? LIMIT 1",
                    (str(mid), ev["id"])).fetchone():
                raise algo_depois
            if depois_est.get(str(mid)) not in (antes_est.get(str(mid)), "espelho_enviado"):
                m = conn.execute("SELECT numero, tipo FROM medicoes WHERE id=?", (mid,)).fetchone()
                raise desfazer.NaoDesfaz(f"A {medicoes.titulo(dict(m))} passou a nota emitida com o registro (as notas "
                                         "já estavam anexadas): o envio por fora não se desfaz mais")
        cur = conn.execute("UPDATE espelhos SET envio_externo_em=NULL, envio_externo_observacao=NULL, "
                           "envio_externo_por=NULL, envio_externo_registrado_em=NULL WHERE id=? "
                           "AND envio_externo_em IS NOT NULL AND envio_id IS NULL", (espelho_id,))
        db.exigir_uma_linha(cur, "O espelho mudou enquanto o envio era desfeito: confira e tente de novo")
        voltaram = []
        for mid in ids:
            if antes_est.get(str(mid)) == "espelho_gerado" and depois_est.get(str(mid)) == "espelho_enviado":
                cur = conn.execute("UPDATE medicoes SET estado='espelho_gerado' WHERE id=? AND estado='espelho_enviado'",
                                   (mid,))
                db.exigir_uma_linha(cur, "A medição mudou enquanto o envio era desfeito: confira e tente de novo")
                auditoria.registrar(conn, usuario["id"], "medicao.estado", "medicao", mid,
                                    {"estado": "espelho_enviado"},
                                    {"estado": "espelho_gerado", "motivo": "Envio do espelho por fora desfeito"})
                voltaram.append(mid)
        auditoria.registrar(conn, usuario["id"], ENVIO_EXTERNO_DESFEITO, "espelho", espelho_id,
                            {"envio_externo_em": e["envio_externo_em"],
                             "envio_externo_observacao": e["envio_externo_observacao"],
                             "envio_externo_por": e["envio_externo_por"],
                             "envio_externo_registrado_em": e["envio_externo_registrado_em"],
                             "estados": {str(k): v for k, v in atuais.items()}},
                            {"envio_externo_em": None, "envio_auditoria_id": ev["id"], "medicoes_voltaram": voltaram})


def eventos_envio_externo(conn, medicao_ids: list[int], out: dict[int, list[dict]]) -> None:
    """Linha do tempo da medicao: um evento por envio do espelho registrado como feito por fora, no dia informado
    (como o envio por fora da planilha/carta), com a observacao e quem registrou."""
    for i in range(0, len(medicao_ids), medicoes.LOTE_AUDITORIA):
        lote = medicao_ids[i:i + medicoes.LOTE_AUDITORIA]
        for r in conn.execute(
                "SELECT em.medicao_id, e.versao, e.envio_externo_em, e.envio_externo_observacao, u.nome "
                "FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
                "LEFT JOIN usuarios u ON u.id=e.envio_externo_por "
                f"WHERE e.envio_externo_em IS NOT NULL AND em.medicao_id IN ({','.join('?' * len(lote))}) "
                "ORDER BY e.id", lote):
            qual = "Espelho enviado" if r["versao"] == 1 else f"Versão {r['versao']} do espelho enviada"
            texto = f"{qual} ao faturamento por fora em {_data_br(r['envio_externo_em'])}"
            evento = {"data": r["envio_externo_em"],
                      "texto": f"{texto}, registrado por {r['nome']}" if r["nome"] else f"{texto}, registrado pelo sistema"}
            if r["envio_externo_observacao"]:
                # #1079: a observacao vai na linha de baixo, e nao entre parenteses no texto: ela costuma recontar o
                # proprio envio ("Lançamento retroativo: espelho enviado ao faturamento...") e o evento lia repetido
                evento["detalhe"] = r["envio_externo_observacao"]
            out[r["medicao_id"]].append(evento)

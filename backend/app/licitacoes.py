"""Licitacoes (issue #908, docs/adr/0018): o que o radar entrega e o que as telas leem.

A dashboard nao le fonte nenhuma. O radar, de fora, manda os certames ja' classificados (tipo de obra, distancia,
nota e motivo das Recomendadas, rotulo de cada mudanca) e fecha a rodada com a lista do que mostra hoje, a situacao
das fontes e, ate' o corte, as favoritas e as descartadas dele. Aqui se grava como veio e se calcula so' o que
depende do dia (dias uteis ate' a sessao, sessao passada) e das decisoes (favorita, descartada, mudanca vista), que
depois do corte sao gravadas por `licitacoes_decisoes.py`. Nada se apaga.
"""
import datetime
import hashlib
import json
import unicodedata

from app import db, feriados, tempo

ETAPAS = (("acompanhando", "Acompanhando"), ("em_analise", "Em análise"), ("proposta_enviada", "Proposta enviada"),
          ("vencida", "Ganha"), ("perdida", "Perdida"), ("desistida", "Desistida"), ("encerrada", "Encerrada"))
ROTULO_ETAPA = dict(ETAPAS)
ETAPA_PADRAO = "acompanhando"
# a etapa final encerra a favorita (decisao do dono de 26/11/2026, #906): sai da Triagem e do calendario e fica entre as
# encerradas das Favoritas, onde o resultado publicado depois continua aparecendo
ETAPAS_FINAIS = ("perdida", "desistida", "encerrada")    # decisao 6 do dono (03/12/2026): Encerrada tambem encerra

PRAZO_CRITICO = 5                 # dias uteis ate' o prazo: critico ate' aqui
PRAZO_BREVE = 15                  # vence em breve ate' aqui; e' tambem o corte da Triagem
MUDANCA_RECENTE = 7               # dias corridos em que a mudanca de uma favorita fica na Triagem
HORA_DA_LEITURA = 10              # antes dessa hora (Cuiaba) a leitura de hoje ainda nao e' esperada
FOLGA_FUTURO = datetime.timedelta(minutes=10)

LEITURA_NO_FUTURO = "Data da leitura no futuro: confira o relógio da máquina do radar"
LEITURA_ANTIGA = "Leitura mais antiga que a última gravada"
LEITURA_FORA_DA_FAIXA = "Data da leitura fora da faixa aceita"
DESCARTE_FORA_DA_FAIXA = "Data do descarte fora da faixa aceita: "
CONFERENCIA_FORA_DA_FAIXA = "Data da conferência fora da faixa aceita: "
PAR_REPETIDO = "Par repetido na rodada: "
ANO_MINIMO_DA_LEITURA = 2020
CHAVE_DESCONHECIDA = "Licitação que a dashboard ainda não recebeu: "
DECISOES_NA_DASHBOARD = "As decisões das licitações estão na dashboard desde "


class DecisoesNaDashboard(Exception):
    """Depois do corte o radar nao manda decisao: busca (a rota responde 409)."""

_UM_DIA = datetime.timedelta(days=1)
_COLUNAS = ("resumo", "dados", "uf", "data_sessao", "valor_centavos", "encerrada", "nova", "grande_vulto", "nota")


# --- o que o radar entrega ---------------------------------------------------------------------------------

def corte_em(conn) -> str | None:
    """Quando as decisoes passaram do radar para a dashboard (UTC); None = ainda estao com o radar."""
    r = conn.execute("SELECT corte_em FROM lic_estado WHERE id=1").fetchone()
    return r["corte_em"] if r else None


def _lado_das_decisoes(conn) -> str:
    return "dashboard" if corte_em(conn) else "radar"


def estado(conn) -> dict:
    """O que o radar pergunta antes de mandar: o resumo de cada certame gravado e de que lado estao as decisoes."""
    corte = corte_em(conn)
    return {"decisoes": "dashboard" if corte else "radar", "corte_em": tempo.iso_utc(corte) if corte else None,
            "resumos": {r["chave"]: r["resumo"] for r in conn.execute("SELECT chave, resumo FROM lic_certames")}}


def gravar_certames(conn, certames: list[dict]) -> dict:
    """Grava os certames novos e os de resumo diferente. O de resumo igual nao muda nada."""
    novos = alterados = 0
    with db.mutacao(conn):
        tem = {r["chave"]: r["resumo"] for r in conn.execute("SELECT chave, resumo FROM lic_certames")}
        for c in certames:
            chave, resumo = c["chave"], c["resumo"]
            if tem.get(chave) == resumo:
                continue
            dados = {k: v for k, v in c.items() if k not in ("chave", "resumo")}
            rec = dados.get("recomendada")
            valores = (resumo, json.dumps(dados, ensure_ascii=False, sort_keys=True), dados["uf"],
                       dados["data_sessao"], dados["valor_centavos"], int(dados["encerrada"]), int(dados["nova"]),
                       int(dados["grande_vulto"]), rec["nota"] if rec else None)
            if chave in tem:
                conn.execute(f"UPDATE lic_certames SET {', '.join(c + '=?' for c in _COLUNAS)}, "
                             "atualizado_em=datetime('now') WHERE chave=?", (*valores, chave))
                alterados += 1
            else:
                conn.execute(f"INSERT INTO lic_certames (chave, {', '.join(_COLUNAS)}) "
                             f"VALUES (?{', ?' * len(_COLUNAS)})", (chave, *valores))
                novos += 1
            tem[chave] = resumo
    return {"recebidos": len(certames), "novos": novos, "alterados": alterados}


def _utc(dt: datetime.datetime) -> str:
    return dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def fechar_leitura(conn, lido_em: datetime.datetime, chaves: list[str], fontes: list[dict],
                   decisoes: dict | None, alertas: list[dict] | None = None, pares: list[dict] | None = None,
                   resultados: dict | None = None) -> dict:
    """Fecha a rodada do radar: o que ele lista hoje, a situacao das fontes, os alertas do dia, os pares que ele nao
    conseguiu provar iguais (`pares`; None nao mexe nos gravados), o quadro de resultados (None: vale o ultimo) e, ate'
    o corte, as favoritas, as descartadas e as conferencias dele. Confere tudo antes de gravar: chave que a dashboard
    nao recebeu (numa lista, num alerta, num par) recusa o fechamento inteiro, e decisao mandada depois do corte
    tambem."""
    if lido_em.year < ANO_MINIMO_DA_LEITURA:            # antes de qualquer conta com fuso, que estouraria no ano 1
        raise ValueError(LEITURA_FORA_DA_FAIXA)
    if lido_em > tempo.agora_utc() + FOLGA_FUTURO:
        raise ValueError(LEITURA_NO_FUTURO)
    agora = tempo.agora_utc()
    for d in [*((decisoes or {}).get("descartadas") or []), *((decisoes or {}).get("conferencias") or [])]:
        quando = datetime.datetime.fromisoformat(d["quando"]) if d.get("quando") else None
        # o ano primeiro, sem conta com fuso (que estouraria no ano 1 e no 9999); depois, nada no futuro
        if quando and (not ANO_MINIMO_DA_LEITURA <= quando.year <= agora.year or quando > agora + FOLGA_FUTURO):
            raise ValueError((DESCARTE_FORA_DA_FAIXA if "chave" in d else CONFERENCIA_FORA_DA_FAIXA) + d.get("chave", d.get("par")))
    lido = _utc(lido_em)
    listadas = set(chaves)
    favoritas = None if decisoes is None else {f["chave"]: f for f in decisoes.get("favoritas") or []}
    # `descartadas` ausente (radar que ainda nao as manda) nao e' lista vazia: nao mexe nas que existem
    descartadas = (None if decisoes is None or decisoes.get("descartadas") is None
                   else {d["chave"]: d for d in decisoes["descartadas"]})
    conferencias = (None if decisoes is None or decisoes.get("conferencias") is None
                    else {c["par"]: c for c in decisoes["conferencias"]})
    alertas = alertas or []
    nos_alertas = {k for a in alertas for k in a["chaves"]}
    nos_pares = {k for p in pares or [] for k in (p["a"], p["b"])}
    vistos: set[str] = set()
    for p in pares or []:
        if p["par"] in vistos:
            raise ValueError(PAR_REPETIDO + p["par"])
        vistos.add(p["par"])
    with db.mutacao(conn):
        corte = corte_em(conn)
        if decisoes is not None and corte:
            dia = tempo.para_local(datetime.datetime.fromisoformat(corte)).strftime("%d/%m/%Y")
            raise DecisoesNaDashboard(DECISOES_NA_DASHBOARD + dia)
        ultima = conn.execute("SELECT MAX(lido_em) FROM lic_leituras").fetchone()[0]
        if ultima and lido < ultima:
            raise ValueError(LEITURA_ANTIGA)
        gravados = {r["chave"]: r["fora_desde"] for r in conn.execute("SELECT chave, fora_desde FROM lic_certames")}
        for chave in sorted((listadas | set(favoritas or ()) | set(descartadas or ()) | nos_alertas | nos_pares) - set(gravados)):
            raise ValueError(CHAVE_DESCONHECIDA + chave)
        saiu = [(lido, k) for k, fora in gravados.items() if fora is None and k not in listadas]
        voltou = [(k,) for k, fora in gravados.items() if fora is not None and k in listadas]
        conn.executemany("UPDATE lic_certames SET fora_desde=? WHERE chave=?", saiu)
        conn.executemany("UPDATE lic_certames SET fora_desde=NULL WHERE chave=?", voltou)
        # a mesma rodada mandada de novo nao cria linha, mas vale o que ela diz agora
        conn.execute("INSERT INTO lic_leituras (lido_em, certames, fontes, alertas, resultados) VALUES (?,?,?,?,?) "
                     "ON CONFLICT(lido_em) DO UPDATE SET certames=excluded.certames, fontes=excluded.fontes, "
                     # o quadro ausente na rodada reenviada nao apaga o que ela trouxe da primeira vez
                     "alertas=excluded.alertas, resultados=COALESCE(excluded.resultados, lic_leituras.resultados)",
                     (lido, len(listadas), json.dumps(fontes, ensure_ascii=False), json.dumps(alertas, ensure_ascii=False),
                      None if resultados is None else json.dumps(resultados, ensure_ascii=False)))
        espelhadas = _espelhar_favoritas(conn, favoritas, lido) if favoritas is not None else None
        descartes = _espelhar_descartes(conn, descartadas, lido) if descartadas is not None else None
        conferidas = _espelhar_conferencias(conn, conferencias, lido) if conferencias is not None else None
        pendentes = _gravar_pares(conn, pares, lido) if pares is not None else None
    return {"listados": len(listadas), "fora": len(saiu), "favoritas": espelhadas, "descartadas": descartes,
            "conferencias": conferidas, "pares": pendentes}


def _gravar_pares(conn, pares: list[dict], lido: str) -> int:
    """Os pares que o radar lista hoje: entra o que falta, o que mudou de chave ou de motivo acompanha, o que voltou
    perde `fora_desde`, e o que ele nao lista mais (resolveu sozinho, com prova forte) ganha a data. O par que passou a
    ser de outros certames nao leva a resposta dada aos antigos: a conferencia em vigor e' desfeita, com a data, e
    guarda as chaves a que respondeu. A ordem dos dois lados nao conta."""
    gravados = {r["par"]: r for r in conn.execute("SELECT id, par, chave_a, chave_b, motivo, fora_desde FROM lic_pares")}
    vieram = set()
    for p in pares:
        vieram.add(p["par"])
        atual = gravados.get(p["par"])
        if atual is None:
            conn.execute("INSERT INTO lic_pares (par, chave_a, chave_b, motivo) VALUES (?,?,?,?)",
                         (p["par"], p["a"], p["b"], p["motivo"]))
            continue
        if {atual["chave_a"], atual["chave_b"]} != {p["a"], p["b"]}:
            conn.execute("UPDATE lic_conferencias SET desfeita_em=? WHERE par=? AND desfeita_em IS NULL", (lido, p["par"]))
        if (atual["chave_a"], atual["chave_b"], atual["motivo"], atual["fora_desde"]) != (p["a"], p["b"], p["motivo"], None):
            conn.execute("UPDATE lic_pares SET chave_a=?, chave_b=?, motivo=?, fora_desde=NULL WHERE id=?",
                         (p["a"], p["b"], p["motivo"], atual["id"]))
    conn.executemany("UPDATE lic_pares SET fora_desde=? WHERE id=?",
                     [(lido, r["id"]) for par, r in gravados.items() if r["fora_desde"] is None and par not in vieram])
    return len(vieram)


def _espelhar_conferencias(conn, conferencias: dict[str, dict], lido: str) -> int:
    """Ate' o corte as conferencias sao espelho do radar: entra a que falta, com a data que tinha la' (`quando`; sem
    ela, a hora deste espelho); a que mudou de resposta ou de certames e' refeita (a antiga fica, com a data); a que ele
    nao manda mais e' desfeita."""
    ativas = {r["par"]: r for r in conn.execute(
        "SELECT id, par, chave_a, chave_b, resposta FROM lic_conferencias WHERE desfeita_em IS NULL AND origem='radar'")}
    for par, c in conferencias.items():
        atual = ativas.get(par)
        if atual is not None and (atual["resposta"], {atual["chave_a"], atual["chave_b"]}) == (c["resposta"], {c["a"], c["b"]}):
            continue
        if atual is not None:
            conn.execute("UPDATE lic_conferencias SET desfeita_em=? WHERE id=?", (lido, atual["id"]))
        quando = _utc(datetime.datetime.fromisoformat(c["quando"])) if c.get("quando") else None
        conn.execute("INSERT INTO lic_conferencias (par, chave_a, chave_b, resposta, origem, autor_radar, criada_em) "
                     "VALUES (?,?,?,?,'radar',?,COALESCE(?, datetime('now')))",
                     (par, c["a"], c["b"], c["resposta"], c.get("autor"), quando))
    conn.executemany("UPDATE lic_conferencias SET desfeita_em=? WHERE id=?",
                     [(lido, r["id"]) for par, r in ativas.items() if par not in conferencias])
    return len(conferencias)


def _espelhar_descartes(conn, descartadas: dict[str, dict], lido: str) -> int:
    """Ate' o corte as descartadas tambem sao espelho do radar: entra a que falta, com a data que tinha no radar
    (`quando`; sem ela, a hora deste espelho), o motivo e a data acompanham, e a que ele nao manda mais e' desfeita,
    com a data."""
    ativos = {r["chave"]: r for r in conn.execute(
        "SELECT id, chave, motivo, criado_em FROM lic_descartes WHERE desfeito_em IS NULL AND origem='radar'")}
    for chave, d in descartadas.items():
        atual = ativos.get(chave)
        quando = _utc(datetime.datetime.fromisoformat(d["quando"])) if d.get("quando") else None
        if atual is None:
            conn.execute("INSERT INTO lic_descartes (chave, motivo, origem, autor_radar, criado_em) "
                         "VALUES (?,?,'radar',?,COALESCE(?, datetime('now')))", (chave, d["motivo"], d.get("autor"), quando))
            continue
        if atual["motivo"] != d["motivo"]:
            conn.execute("UPDATE lic_descartes SET motivo=? WHERE id=?", (d["motivo"], atual["id"]))
        if quando is not None and atual["criado_em"] != quando:
            conn.execute("UPDATE lic_descartes SET criado_em=? WHERE id=?", (quando, atual["id"]))
    conn.executemany("UPDATE lic_descartes SET desfeito_em=? WHERE id=?",
                     [(lido, r["id"]) for chave, r in ativos.items() if chave not in descartadas])
    return len(descartadas)


def _espelhar_favoritas(conn, favoritas: dict[str, dict], lido: str) -> int:
    """Ate' o corte as favoritas sao espelho do radar: entra a que falta, a etapa, o dia e o autor acompanham, e a
    que ele nao manda mais sai, com a data. A linha da que saiu fica."""
    ativas = {r["chave"]: r for r in conn.execute(
        "SELECT id, chave, desde, etapa, autor_radar FROM lic_favoritas WHERE removida_em IS NULL AND origem='radar'")}
    for chave, f in favoritas.items():
        desde, etapa, autor = f["desde"], f.get("etapa"), f.get("autor")
        atual = ativas.get(chave)
        if atual is None:
            conn.execute("INSERT INTO lic_favoritas (chave, desde, etapa, etapa_em, origem, autor_radar) "
                         "VALUES (?,?,?,?,'radar',?)", (chave, desde, etapa, lido if etapa else None, autor))
            continue
        if atual["etapa"] != etapa:
            conn.execute("UPDATE lic_favoritas SET etapa=?, etapa_em=? WHERE id=?", (etapa, lido, atual["id"]))
        if (atual["desde"], atual["autor_radar"]) != (desde, autor):
            # tirada e favoritada de novo no radar entre duas rodadas: vale o dia novo
            conn.execute("UPDATE lic_favoritas SET desde=?, autor_radar=? WHERE id=?", (desde, autor, atual["id"]))
    conn.executemany("UPDATE lic_favoritas SET removida_em=? WHERE id=?",
                     [(lido, r["id"]) for chave, r in ativas.items() if chave not in favoritas])
    return len(favoritas)


# --- o que depende do dia ----------------------------------------------------------------------------------

def dias_uteis_ate(hoje: datetime.date, data: datetime.date) -> int:
    """Dias uteis de hoje ate' a data: hoje nao conta, o dia da data conta. No proprio dia, 0; passada, negativo."""
    if data >= hoje:
        return feriados.dias_uteis_entre(hoje + _UM_DIA, data + _UM_DIA)
    return -feriados.dias_uteis_entre(data + _UM_DIA, hoje + _UM_DIA)


def situacao_do_prazo(dias_uteis: int | None, passado: bool = False) -> str | None:
    """Critico ate' 5 dias uteis, vence em breve ate' 15; acima disso, passado ou sem data, sem situacao. Passado se
    decide pela data, nao pelos dias uteis: de sexta para sabado nao ha' dia util nenhum."""
    if dias_uteis is None or passado:
        return None
    return "critico" if dias_uteis <= PRAZO_CRITICO else "breve" if dias_uteis <= PRAZO_BREVE else None


def _dia_util_anterior(d: datetime.date) -> datetime.date:
    d -= _UM_DIA
    while not feriados.dia_util(d):
        d -= _UM_DIA
    return d


def leitura(conn) -> dict:
    """A ultima leitura do radar e se ela esta' atrasada: e' de antes do dia esperado, que e' hoje, se hoje e' dia
    util e ja' passou da hora da leitura, ou o dia util anterior."""
    r = conn.execute("SELECT lido_em, fontes FROM lic_leituras ORDER BY lido_em DESC LIMIT 1").fetchone()
    agora = tempo.para_local(tempo.agora_utc())
    hoje = agora.date()
    esperado = hoje if feriados.dia_util(hoje) and agora.hour >= HORA_DA_LEITURA else _dia_util_anterior(hoje)
    if r is None:
        return {"lido_em": None, "atrasada": True, "fontes_com_problema": 0}
    lido = tempo.para_local(datetime.datetime.fromisoformat(r["lido_em"])).date()
    return {"lido_em": tempo.iso_utc(r["lido_em"]), "atrasada": lido < esperado,
            "fontes_com_problema": sum(1 for f in json.loads(r["fontes"]) if f.get("problema"))}


# --- as linhas das telas -----------------------------------------------------------------------------------

_DA_LINHA = ("orgao", "sigla_orgao", "grupo_orgao", "orgao_de_interesse", "esfera", "municipio", "uf", "cidade", "km", "edital",
             "modalidade", "objeto", "tipo_obra", "valor_centavos", "valor_rotulo", "situacao", "data_publicacao",
             "data_sessao", "hora_sessao", "primeira_vez", "link", "portal", "fontes", "recomendada")


def _data(texto: str | None) -> datetime.date | None:
    return datetime.date.fromisoformat(texto) if texto else None


def _prazos(dados: dict, hoje: datetime.date) -> list[dict]:
    """Os prazos da favorita, em ordem de data: os do dossie, quando ha', e a sessao, que nunca falta (o dossie
    pode vir sem prazo nenhum, ou sem a sessao)."""
    brutos = list((dados.get("dossie") or {}).get("prazos") or [])
    if dados.get("data_sessao") and not any(p["codigo"] == "sessao" for p in brutos):
        brutos.append({"codigo": "sessao", "rotulo": "Sessão", "data": dados["data_sessao"],
                       "hora": dados.get("hora_sessao"), "aviso": ""})
    prazos = []
    for p in sorted(brutos, key=lambda p: (p["data"], p.get("hora") or "99:99")):
        data = _data(p["data"])
        du, passado = dias_uteis_ate(hoje, data), data < hoje
        # `hoje` vai escrito: zero dias uteis tambem e' o prazo de sabado visto na sexta, e a tela nao compara data
        prazos.append({**p, "dias_uteis": du, "passado": passado, "hoje": data == hoje,
                       "situacao": situacao_do_prazo(du, passado)})
    return prazos


def chave_da_mudanca(h: dict) -> str:
    """A identidade de uma mudanca: resumo curto e estavel da data, do rotulo e do texto. O que foi visto se marca por
    ela, e nao pela data: a mudanca que o radar traz depois com a data de outra ja' vista (ele le mais de uma vez por
    dia) nasce nao vista."""
    return hashlib.sha256("\n".join((h["data"], h["rotulo"], h.get("texto") or "")).encode()).hexdigest()[:16]


def mudancas(dados: dict, fav) -> list[dict]:
    """As mudancas do certame desde o dia em que foi favoritado, da mais recente para a mais antiga, cada uma com a
    `chave` dela. `vista`: a chave esta' na lista das que alguem ja' marcou como vistas."""
    vistas = set(json.loads(fav["mudancas_vistas"] or "[]"))
    lista: dict[str, dict] = {}                      # por chave: o mesmo evento lido em duas fontes e' uma mudanca so'
    for h in dados.get("historico") or []:
        if h.get("rotulo") and h["data"] >= fav["desde"]:
            chave = chave_da_mudanca(h)
            lista.setdefault(chave, {"chave": chave, "data": h["data"], "texto": h["texto"], "rotulo": h["rotulo"],
                                     "vista": chave in vistas})
    return sorted(lista.values(), key=lambda m: m["data"], reverse=True)


def _etapa(dossie: dict, fav) -> str:
    """A etapa da favorita: a do dossie, quando ha'; senao a escolhida (no radar ou na tela); senao a padrao."""
    return dossie.get("etapa") or fav["etapa"] or ETAPA_PADRAO


def _favorita(fav, dados: dict, hoje: datetime.date, encerrada: bool) -> dict:
    dossie = dados.get("dossie")
    etapa = _etapa(dossie or {}, fav)
    prazos = _prazos(dados, hoje)
    if encerrada:                                       # licitacao encerrada nao tem prazo correndo
        prazos = [{**p, "situacao": None} for p in prazos]
    lista = mudancas(dados, fav)
    return {"desde": fav["desde"], "etapa": etapa, "etapa_rotulo": ROTULO_ETAPA[etapa],
            "etapa_do_dossie": bool(dossie and dossie.get("etapa")), "dossie": (dossie or {}).get("pasta"),
            "selos": (dossie or {}).get("selos") or [],
            "prazos": prazos, "proximo_prazo": next((p for p in prazos if not p["passado"]), None),
            "mudancas": lista, "mudancas_novas": sum(1 for m in lista if not m["vista"])}


def _suspensa(dados: dict) -> bool:
    """O radar diz que a licitacao esta' suspensa: na situacao dela ou no grupo, que tambem conta a suspensao publicada
    por uma fonte antes de o PNCP mudar a situacao."""
    return "suspens" in f"{dados.get('situacao') or ''} {dados.get('situacao_grupo') or ''}".lower()


def _linha(row, hoje: datetime.date, fav=None) -> dict:
    """A licitacao como as telas a mostram: o que o radar mandou, o que depende do dia e, na favorita, a etapa, os
    prazos e as mudancas. Uma funcao so' para a Triagem e para as Favoritas."""
    dados = json.loads(row["dados"])
    sessao = _data(dados.get("data_sessao"))
    du = dias_uteis_ate(hoje, sessao) if sessao else None
    passou = sessao is not None and sessao < hoje                        # pela data: ver situacao_do_prazo
    # a favorita com prazo do dossie que ainda nao passou (recurso, assinatura, depois da sessao) continua em aberto:
    # a proposta enviada tem prazo correndo. O que o radar diz encerrado continua encerrado, e a favorita na etapa
    # final (perdida, desistida) tambem, com prazo por vir ou nao.
    dossie = dados.get("dossie") or {}
    corre = fav is not None and any(p["data"] >= hoje.isoformat() for p in dossie.get("prazos") or [])
    encerrada = bool(dados["encerrada"]) or (passou and not corre) or (fav is not None and _etapa(dossie, fav) in ETAPAS_FINAIS)
    linha = {"id": row["id"], "chave": row["chave"], **{k: dados.get(k) for k in _DA_LINHA}, "dias_uteis": du,
             "sessao_hoje": sessao == hoje, "suspensa": _suspensa(dados),
             "prazo": None if encerrada else situacao_do_prazo(du, passou), "encerrada": encerrada, "favorita": None}
    if fav is not None:
        linha["favorita"] = _favorita(fav, dados, hoje, encerrada)
    return linha


def _linhas_das_favoritas(conn, hoje: datetime.date) -> list[dict]:
    """As favoritas ativas: as em aberto primeiro, pela sessao mais proxima (a em aberto com a sessao ja' passada, pelo
    proximo prazo do dossie); as encerradas depois."""
    linhas = [_linha(r, hoje, r) for r in conn.execute(
        "SELECT c.id, c.chave, c.dados, f.desde, f.etapa, f.mudancas_vistas FROM lic_favoritas f "
        "JOIN lic_certames c ON c.chave=f.chave WHERE f.removida_em IS NULL")]

    def dias(l: dict) -> int:
        proximo = l["favorita"]["proximo_prazo"]
        if not l["encerrada"] and proximo is not None and l["data_sessao"] and l["data_sessao"] < hoje.isoformat():
            return proximo["dias_uteis"]
        return l["dias_uteis"] if l["dias_uteis"] is not None else 9999

    linhas.sort(key=lambda l: (l["encerrada"], dias(l), -(l["valor_centavos"] or 0), l["chave"]))
    return linhas


def favoritas(conn) -> dict:
    """As favoritas ativas, para a lista e para o quadro: `etapas` sao as colunas do quadro e as opcoes de etapa da
    tela, na ordem, com os rotulos."""
    with db.leitura(conn):
        return {"leitura": leitura(conn), "decisoes": _lado_das_decisoes(conn),
                "etapas": [{"etapa": e, "rotulo": r, "final": e in ETAPAS_FINAIS} for e, r in ETAPAS],
                "favoritas": _linhas_das_favoritas(conn, tempo.hoje_local())}


_DO_PRAZO_NO_CALENDARIO = ("id", "chave", "orgao", "sigla_orgao", "edital", "modalidade", "objeto", "link", "encerrada", "suspensa")


def _mes(primeiro: datetime.date, meses: int) -> str:
    """O mes a `meses` de distancia do dia 1 dado, AAAA-MM."""
    n = primeiro.year * 12 + primeiro.month - 1 + meses
    return f"{n // 12:04d}-{n % 12 + 1:02d}"


def calendario(conn, mes: str | None = None) -> dict:
    """O mes (AAAA-MM; sem ele, o de hoje em Cuiaba) com cada prazo das favoritas no dia dele. Os prazos sao os da
    lista, pela mesma funcao; aqui so' se arrumam em semanas, de domingo a sabado. A tela nao faz conta com data: o
    mes anterior e o proximo, o dia de hoje, os dias fora do mes e se o mes e' o de hoje (`mes_atual`) vem escritos."""
    with db.leitura(conn):
        hoje = tempo.hoje_local()
        primeiro = datetime.date.fromisoformat(f"{mes}-01") if mes else hoje.replace(day=1)
        do_mes = primeiro.isoformat()[:7]
        por_dia: dict[str, list[dict]] = {}
        for l in _linhas_das_favoritas(conn, hoje):
            final = l["favorita"]["etapa"] in ETAPAS_FINAIS
            for p in l["favorita"]["prazos"]:
                if final and not p["passado"]:              # a etapa final encerrou a favorita: o que vencia nao vence mais
                    continue
                if p["data"][:7] == do_mes:
                    por_dia.setdefault(p["data"], []).append(
                        {**p, "licitacao": {k: l[k] for k in _DO_PRAZO_NO_CALENDARIO}})
        for prazos in por_dia.values():
            prazos.sort(key=lambda p: (p.get("hora") or "99:99", p["licitacao"]["chave"], p["codigo"]))
        dia = primeiro - datetime.timedelta(days=(primeiro.weekday() + 1) % 7)       # o domingo da primeira semana
        semanas = []
        while dia.isoformat()[:7] <= do_mes:
            semana = []
            for _ in range(7):
                data = dia.isoformat()
                semana.append({"data": data, "do_mes": data[:7] == do_mes, "hoje": dia == hoje,
                               "prazos": por_dia.get(data, [])})
                dia += _UM_DIA
            semanas.append(semana)
        return {"leitura": leitura(conn), "decisoes": _lado_das_decisoes(conn), "mes": do_mes,
                "anterior": _mes(primeiro, -1), "proximo": _mes(primeiro, 1), "mes_atual": do_mes == hoje.isoformat()[:7],
                "prazos": sum(len(p) for p in por_dia.values()), "semanas": semanas}


def _pede_atencao(linha: dict, hoje: datetime.date, cortado: bool) -> bool:
    """A favorita em aberto entra na Triagem com prazo em ate' 15 dias uteis ou com mudanca que ninguem viu. Antes do
    corte ninguem marca mudanca como vista (a tela nao grava): vale a mudanca dos ultimos 7 dias."""
    if linha["encerrada"]:
        return False
    fav = linha["favorita"]
    proximo = fav["proximo_prazo"]
    if proximo is not None and proximo["dias_uteis"] <= PRAZO_BREVE:
        return True
    if cortado:
        return fav["mudancas_novas"] > 0
    recente = (hoje - datetime.timedelta(days=MUDANCA_RECENTE)).isoformat()
    return any(m["data"] >= recente for m in fav["mudancas"])


def _novas_desde(conn, novas: list[dict]) -> dict | None:
    """Quantas das novas apareceram depois do ultimo dia de leitura anterior ao da ultima (o radar le mais de uma
    vez por dia: a rodada da tarde nao pode zerar a conta da manha); sem leitura em dia anterior, nada."""
    def dia(lido_em: str) -> str:
        return tempo.para_local(datetime.datetime.fromisoformat(lido_em)).date().isoformat()
    ultima = conn.execute("SELECT MAX(lido_em) FROM lic_leituras").fetchone()[0]
    if ultima is None:
        return None
    # a ultima leitura de antes da meia-noite (de Cuiaba) do dia da ultima: por consulta, e nao pelas N ultimas
    # linhas, que num dia de muitas rodadas sao todas do mesmo dia
    anterior = conn.execute("SELECT MAX(lido_em) FROM lic_leituras WHERE lido_em < ?",
                            (tempo.inicio_do_dia_utc(dia(ultima)),)).fetchone()[0]
    if anterior is None:
        return None
    desde = dia(anterior)
    return {"desde": desde, "quantas": sum(1 for l in novas if (l["primeira_vez"] or "") > desde)}


def triagem(conn) -> dict:
    """O que pede decisao agora: as favoritas com prazo chegando ou mudanca nao vista e as recomendadas que ainda nao
    sao favoritas nem foram descartadas. Decidiu, sai. As contagens do alto saem das mesmas linhas."""
    with db.leitura(conn):
        hoje = tempo.hoje_local()
        lado = _lado_das_decisoes(conn)
        favs = _linhas_das_favoritas(conn, hoje)
        decididas = {l["chave"] for l in favs} | {r["chave"] for r in conn.execute(
            "SELECT chave FROM lic_descartes WHERE desfeito_em IS NULL")}
        # com a favorita, para "encerrada" ser a mesma de Todas e das Favoritas (a etapa final, o prazo do dossie)
        listadas = [(r["nova"], _linha(r, hoje, r if r["desde"] is not None else None)) for r in conn.execute(
            "SELECT c.id, c.chave, c.dados, c.nova, f.desde, f.etapa, f.mudancas_vistas FROM lic_certames c "
            "LEFT JOIN lic_favoritas f ON f.chave=c.chave AND f.removida_em IS NULL "
            "WHERE c.fora_desde IS NULL AND (c.nova=1 OR c.nota IS NOT NULL)")]
        abertas = [(nova, l) for nova, l in listadas if not l["encerrada"]]
        recomendadas = [l for _, l in abertas if l["recomendada"] and l["chave"] not in decididas]
        recomendadas.sort(key=lambda l: (-l["recomendada"]["nota"], -(l["valor_centavos"] or 0),
                                         l["recomendada"]["km"] if l["recomendada"]["km"] is not None else 9999,
                                         l["dias_uteis"] if l["dias_uteis"] is not None else 9999, l["chave"]))
        atencao = [l for l in favs if _pede_atencao(l, hoje, lado == "dashboard")]
        atencao.sort(key=lambda l: (l["favorita"]["proximo_prazo"] or {}).get("dias_uteis", 9999))
        novas = [l for nova, l in abertas if nova]
        por_orgao: dict[str, int] = {}
        for l in novas:
            if l["orgao_de_interesse"]:
                por_orgao[l["grupo_orgao"]] = por_orgao.get(l["grupo_orgao"], 0) + 1
        return {"leitura": leitura(conn), "decisoes": lado,
                # "Favoritas em aberto" (o numero do alto no kit): a encerrada (etapa final, sessao passada) nao conta
                "contagens": {"recomendadas": len(recomendadas), "favoritas": sum(1 for l in favs if not l["encerrada"]),
                              "novas": len(novas),
                              "novas_desde": _novas_desde(conn, novas),
                              "por_orgao": [{"orgao": o, "novas": n} for o, n in sorted(por_orgao.items())]},
                "favoritas": atencao, "recomendadas": recomendadas}


def resumo(conn) -> dict:
    """A linha das licitacoes na Inicio: os numeros sao os da Triagem, pela mesma funcao."""
    t = triagem(conn)
    return {"leitura": t["leitura"], "recomendadas": t["contagens"]["recomendadas"], "favoritas": len(t["favoritas"])}


# --- Todas e Grande vulto (fatia 3 da #906) -----------------------------------------------------------------------

VISTAS_TODAS = {"novas": "nova", "grande-vulto": "grande_vulto"}       # a vista e a coluna que a recorta
ORDENS = (("padrao", "Padrão"), ("prazo", "Prazo"), ("publicacao", "Publicação"), ("valor", "Valor"))
_MI = 100_000_000                                                       # R$ 1 milhao, em centavos
# as faixas: o codigo, o rotulo e o teto (o valor abaixo do teto; a distancia ate' o teto, inclusive)
FAIXAS_VALOR = (("ate-1mi", "Até R$ 1 mi", _MI), ("1-10mi", "De R$ 1 a 10 mi", 10 * _MI),
                ("10-50mi", "De R$ 10 a 50 mi", 50 * _MI), ("50-150mi", "De R$ 50 a 150 mi", 150 * _MI),
                ("150mi", "R$ 150 mi ou mais", None), ("sem-valor", "Sem valor", None))
FAIXAS_KM = (("ate-100", "Até 100 km", 100), ("100-300", "De 100 a 300 km", 300), ("300-600", "De 300 a 600 km", 600),
             ("acima-600", "Acima de 600 km", None), ("sem-km", "Sem distância", None))
SITUACOES = (("em-aberto", "Em aberto"), ("encerrada", "Encerrada"))
DECISOES = (("favorita", "Favorita"), ("descartada", "Descartada"), ("sem-decisao", "Sem decisão"))
SEPARADOR = "|"                                                         # entre os valores de um filtro, no endereco
_BUSCAVEL = ("orgao", "unidade", "sigla_orgao", "edital", "processo", "objeto", "objeto_completo", "municipio", "cidade")


def _sem_acento(texto: str) -> str:
    # pelo ASCII, e nao caractere por caractere: o objeto completo tem ate' 8 mil caracteres, e sao ~1.200 certames
    return unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode("ascii").casefold()


def rotulo_do_motivo(motivo: str, texto: str | None = None) -> str:
    """O motivo do descarte como a tela o escreve: "tipo de obra" vira "Tipo de obra"; o "Outro" com o texto que a
    pessoa escreveu vira "Outro: <texto>" (decisao 2 do dono, 03/12/2026)."""
    rotulo = motivo[0].upper() + motivo[1:]
    return f"{rotulo}: {texto}" if motivo == "outro" and texto else rotulo


def _faixa_valor(centavos: int | None) -> str:
    if centavos is None:
        return "sem-valor"
    return next(codigo for codigo, _, teto in FAIXAS_VALOR if teto is None or centavos < teto)


def _faixa_km(km: int | None) -> str:
    if km is None:
        return "sem-km"
    return next(codigo for codigo, _, teto in FAIXAS_KM if teto is None or km <= teto)


def _da_linha(chave: str):
    return lambda l: l[chave] or ""


# os filtros de escolha, na ordem da tela: o nome no endereco, o rotulo, o valor de cada linha e as opcoes fixas (sem
# elas, as opcoes saem dos valores das linhas da vista, em ordem alfabetica)
_FILTROS = (
    ("tipo", "Tipo de obra", _da_linha("tipo_obra"), None),
    ("modalidade", "Modalidade", _da_linha("modalidade"), None),
    ("orgao", "Órgão", _da_linha("grupo_orgao"), None),
    ("esfera", "Esfera", _da_linha("esfera"), None),
    ("valor", "Valor", lambda l: _faixa_valor(l["valor_centavos"]), [(c, r) for c, r, _ in FAIXAS_VALOR]),
    ("km", "Distância", lambda l: _faixa_km(l["km"]), [(c, r) for c, r, _ in FAIXAS_KM]),
    ("situacao", "Situação", lambda l: "encerrada" if l["encerrada"] else "em-aberto", list(SITUACOES)),
    ("decisao", "Decisão", lambda l: "favorita" if l["favorita"] else "descartada" if l["descarte"] else "sem-decisao",
     list(DECISOES)),
    ("portal", "Portal", _da_linha("portal"), None),
)


def _ordenar(linhas: list[dict], ordem: str) -> None:
    """As quatro ordens; em todas, as encerradas depois das em aberto e, no empate, a chave."""
    def dia(texto: str | None) -> int:
        return datetime.date.fromisoformat(texto).toordinal() if texto else 0
    chaves = {
        "padrao": lambda l: (l["recomendada"] is None, -(l["recomendada"] or {}).get("nota", 0),
                             l["dias_uteis"] if l["dias_uteis"] is not None else 9999),
        "prazo": lambda l: (l["data_sessao"] is None, l["data_sessao"] or "", l["hora_sessao"] or "99:99"),
        "publicacao": lambda l: (l["data_publicacao"] is None, -dia(l["data_publicacao"])),
        "valor": lambda l: (l["valor_centavos"] is None, -(l["valor_centavos"] or 0)),
    }
    linhas.sort(key=lambda l: (l["encerrada"], *chaves[ordem](l), l["chave"]))


def todas(conn, vista: str, filtros: dict, ordem: str = "padrao") -> dict:
    """A lista inteira de uma vista (as novas, ou as de grande vulto) que o radar mostra hoje, com a busca, os filtros
    e a ordem. Cada linha e' a mesma da Triagem e das Favoritas (`_linha`), com a decisao em vigor. Cada filtro de
    escolha vem com as opcoes e a quantidade de cada uma, contada com os outros filtros aplicados: e' quantas linhas a
    lista teria escolhendo-a. `filtros`: q, tipo, modalidade, orgao, esfera, valor, km, situacao, decisao, portal
    (texto; vazio e' sem filtro) e sessao_de, sessao_ate (data ou None)."""
    coluna = VISTAS_TODAS[vista]
    with db.leitura(conn):
        hoje = tempo.hoje_local()
        linhas = []
        for r in conn.execute(
                "SELECT c.id, c.chave, c.dados, f.desde, f.etapa, f.mudancas_vistas, d.motivo, d.motivo_texto, d.criado_em "
                "FROM lic_certames c "
                "LEFT JOIN lic_favoritas f ON f.chave=c.chave AND f.removida_em IS NULL "
                "LEFT JOIN lic_descartes d ON d.chave=c.chave AND d.desfeito_em IS NULL "
                f"WHERE c.fora_desde IS NULL AND c.{coluna}=1"):
            linha = _linha(r, hoje, r if r["desde"] is not None else None)
            linha["descarte"] = (None if r["motivo"] is None else
                                 {"motivo": r["motivo"], "rotulo": rotulo_do_motivo(r["motivo"], r["motivo_texto"]),
                                  "quando": tempo.iso_utc(r["criado_em"])})
            dados = json.loads(r["dados"])
            linha["_busca"] = _sem_acento(" ".join([r["chave"], *(str(dados.get(k) or "") for k in _BUSCAVEL)]))
            linhas.append(linha)

        palavras = _sem_acento(filtros.get("q") or "").split()
        de, ate = filtros.get("sessao_de"), filtros.get("sessao_ate")
        desde = filtros.get("desde")

        def passa_fixos(l: dict) -> bool:
            """A busca e as datas da sessao, que nao tem opcoes para contar."""
            if any(p not in l["_busca"] for p in palavras):
                return False
            if desde and (l["primeira_vez"] or "") <= desde.isoformat():
                return False
            if (de or ate) and l["data_sessao"] is None:
                return False
            return not ((de and l["data_sessao"] < de.isoformat()) or (ate and l["data_sessao"] > ate.isoformat()))

        # cada filtro aceita mais de um valor, separados por "|" (o painel Filtrar do kit marca varias caixas): a linha
        # passa com qualquer um deles
        escolhidos = {nome: {v for v in (filtros.get(nome) or "").split(SEPARADOR) if v} for nome, *_ in _FILTROS}
        com_busca = [l for l in linhas if passa_fixos(l)]           # a busca e as datas valem para toda contagem

        def passa(l: dict, menos: str | None = None) -> bool:
            return all(not v or nome == menos or valor(l) in v for (nome, _, valor, _), v in zip(_FILTROS, escolhidos.values()))

        opcoes_dos_filtros = []
        for nome, rotulo, valor, fixas in _FILTROS:
            contagem: dict[str, int] = {}
            for l in com_busca:
                if passa(l, menos=nome):
                    contagem[valor(l)] = contagem.get(valor(l), 0) + 1
            opcoes = fixas if fixas is not None else [(v, v) for v in sorted({valor(l) for l in linhas} - {""})]
            escolhido = escolhidos[nome]
            existentes = {v for v, _ in opcoes}
            opcoes = [*opcoes, *((v, v) for v in sorted(escolhido - existentes))]  # o valor do endereco que nao existe: com zero
            opcoes_dos_filtros.append({"filtro": nome, "rotulo": rotulo, "escolhido": sorted(escolhido),
                                       "opcoes": [{"valor": v, "rotulo": r, "n": contagem.get(v, 0)} for v, r in opcoes]})

        achadas = [l for l in com_busca if passa(l)]
        _ordenar(achadas, ordem)
        for l in achadas:
            del l["_busca"]
        return {"leitura": leitura(conn), "decisoes": _lado_das_decisoes(conn), "vista": vista, "total": len(linhas),
                "ordem": ordem, "ordens": [{"ordem": o, "rotulo": r} for o, r in ORDENS],
                "filtros": opcoes_dos_filtros, "linhas": achadas}


# --- Fontes, Resultados e a Saude (fatia 4 da #906) ---------------------------------------------------------------

RESPOSTAS = (("mesmo", "Mesmo registro"), ("outro", "Registro diferente"))   # os botoes da tela no kit (03/12/2026)
ROTULO_RESPOSTA = dict(RESPOSTAS)


def _situacao_da_fonte(f: dict) -> str:
    """Problema e' critico; aguardando (o robo esperando a proxima janela, a pagina fora do ar de proposito) vence em
    breve; o resto, lido."""
    return "critico" if f.get("problema") else "breve" if f.get("aguardando") else "feito"


def _linhas_por_chave(conn, hoje: datetime.date, chaves) -> dict[str, dict]:
    """As linhas das telas (`_linha`, com a favorita) dos certames pedidos, por chave."""
    return {r["chave"]: _linha(r, hoje, r if r["desde"] is not None else None) for r in conn.execute(
        "SELECT c.id, c.chave, c.dados, f.desde, f.etapa, f.mudancas_vistas FROM lic_certames c "
        "LEFT JOIN lic_favoritas f ON f.chave=c.chave AND f.removida_em IS NULL "
        "WHERE c.chave IN (SELECT value FROM json_each(?))", (json.dumps(sorted(set(chaves))),))}


def fontes(conn) -> dict:
    """O radar leu tudo hoje? A situacao de cada fonte na ultima leitura, os alertas do dia por regra (com as linhas
    das licitacoes) e a conferencia: os pares pendentes no radar sem resposta e os ja' respondidos que ele ainda lista
    (a resposta chega a ele na rodada seguinte)."""
    with db.leitura(conn):
        hoje = tempo.hoje_local()
        r = conn.execute("SELECT fontes, alertas FROM lic_leituras ORDER BY lido_em DESC LIMIT 1").fetchone()
        lidas = json.loads(r["fontes"]) if r else []
        alertas = json.loads(r["alertas"]) if r else []
        pares = conn.execute(
            "SELECT p.id, p.par, p.chave_a, p.chave_b, p.motivo, c.resposta, c.criada_em, c.autor_radar, u.nome "
            "FROM lic_pares p LEFT JOIN lic_conferencias c ON c.par=p.par AND c.desfeita_em IS NULL "
            "LEFT JOIN usuarios u ON u.id=c.criada_por WHERE p.fora_desde IS NULL ORDER BY p.id").fetchall()
        linhas = _linhas_por_chave(conn, hoje, [k for a in alertas for k in a["chaves"]]
                                   + [k for p in pares for k in (p["chave_a"], p["chave_b"])])
        descartadas = {r["chave"] for r in conn.execute("SELECT chave FROM lic_descartes WHERE desfeito_em IS NULL")}

        def sobra(l: dict) -> bool:
            """O alerta lista so' o que nao esta' nas listas da Triagem: sem favorita, sem descarte e fora das
            recomendadas a decidir (decisao 3 do dono, 03/12/2026: nelas, a regra vira selo na linha)."""
            return l["favorita"] is None and l["chave"] not in descartadas and not (l["recomendada"] and not l["encerrada"])
        pendentes, conferidos = [], []
        for p in pares:
            a, b = linhas.get(p["chave_a"]), linhas.get(p["chave_b"])
            if a is None or b is None:                       # so' por edicao manual do banco: o radar manda os dois lados
                continue
            item = {"id": p["id"], "par": p["par"], "motivo": p["motivo"], "a": a, "b": b}
            if p["resposta"] is None:
                pendentes.append(item)
            else:
                conferidos.append({**item, "resposta": p["resposta"], "resposta_rotulo": ROTULO_RESPOSTA[p["resposta"]],
                                   "quem": p["nome"] or p["autor_radar"], "quando": tempo.iso_utc(p["criada_em"])})
        return {"leitura": leitura(conn), "decisoes": _lado_das_decisoes(conn),
                "fontes": [{**f, "situacao": _situacao_da_fonte(f)} for f in lidas],
                "alertas": [{"regra": a["regra"], "nome": a["nome"], "chaves": [k for k in a["chaves"] if k in linhas],
                             "linhas": [linhas[k] for k in a["chaves"] if k in linhas and sobra(linhas[k])]}
                            for a in alertas],
                "respostas": [{"resposta": c, "rotulo": r} for c, r in RESPOSTAS],
                "pares": pendentes, "conferidos": conferidos}


def _taxa(vencidas: int, participadas: int) -> int | None:
    """Vencidas sobre participadas, em milesimos, arredondado (metade para cima); sem participada, nenhuma."""
    return None if participadas == 0 else (vencidas * 2000 + participadas) // (2 * participadas)


def resultados(conn) -> dict:
    """Como fomos nas que participamos: o ultimo quadro que o radar mandou (ele calcula dos dossies), com a data da
    leitura que o trouxe e a taxa de cada grupo. Sem quadro, `resultados` nulo."""
    with db.leitura(conn):
        r = conn.execute("SELECT lido_em, resultados FROM lic_leituras WHERE resultados IS NOT NULL "
                         "ORDER BY lido_em DESC LIMIT 1").fetchone()
        quadro = None
        if r is not None:
            quadro = json.loads(r["resultados"])
            for grupo in ("por_tipo", "por_modalidade"):
                quadro[grupo] = [{**g, "taxa": _taxa(g["vencidas"], g["participadas"])} for g in quadro[grupo]]
        return {"leitura": leitura(conn), "decisoes": _lado_das_decisoes(conn),
                "lido_em": tempo.iso_utc(r["lido_em"]) if r else None, "resultados": quadro}


def saude(conn) -> dict:
    """Administracao > Saude: a ultima leitura do radar, se esta' atrasada (a mesma conta de "O radar nao le desde"),
    quantas fontes tiveram problema nela e a situacao do cartao: atrasada ou com fonte com problema e' critico, como a
    fonte com problema na pagina Fontes (`_situacao_da_fonte`); lida e sem problema, feito; sem leitura nenhuma, nenhuma
    (o radar ainda nao entrega, como o monitor do SIGA antes da primeira leitura)."""
    with db.leitura(conn):
        l = leitura(conn)
        situacao = None if l["lido_em"] is None else "critico" if l["atrasada"] or l["fontes_com_problema"] else "feito"
        return {**l, "situacao": situacao}

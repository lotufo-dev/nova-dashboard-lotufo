"""Carta da medicao escrita pelo sistema, com o texto fixo de cada contrato (issue #953, peca 3 da #950).

O levantamento das cartas reais (42 cartas, 05/10 a 04/12/2026) mostrou que o texto e' do CONTRATO, nao do orgao: num
mesmo orgao ha' obras com textos diferentes e com jeitos diferentes de mandar o reajuste. Por isso o cadastro do
contrato ganha `carta_medicao` (migracao 110), e a pessoa nao escolhe o que a carta leva: o sistema decide pelo
cadastro e por a medicao ter ou nao o reajuste de mesmo nº (decisao do dono de 06/12/2026).

O jeito de o reajuste ir (`reajuste` do cadastro):
- `junto`: uma carta so', com o texto `medicao_reajuste`;
- `carta_separada`: duas cartas, de numeros seguidos, no mesmo e-mail;
- `email_separado`: medicao e reajuste em e-mails separados, no mesmo dia (MT-PAR, decisao do dono de 06/12/2026). So'
  vale onde a carta e' a da nota (MT-PAR, SES e prefeituras, `FAMILIAS_EMAIL_SEPARADO`): ali nao ha' envio da
  planilha/carta, e o envio da nota ja' manda um e-mail (e uma carta) por medicao (#956, peca 6). O cadastro recusa o
  jeito no orgao que recebe a planilha, e `do_envio` nao junta num e-mail o que ele manda separar;
- `sem_carta`: o reajuste nao tem carta; sai so' a de medicao.
A medicao sem reajuste leva sempre so' a carta de medicao.

Mudam a cada carta o numero (digitado: o contador e' da empresa e vive fora do sistema), a data, o nº da medicao e o
periodo. O resto vem do cadastro, e a pessoa confere e pode editar antes do PDF. O desenho e' um so', o de `carta.gerar`
(o das cartas de pleito): muda por contrato o texto, nao a posicao dos blocos.

Aqui ficam a regra do cadastro (`normalizar`, usada por `cadastro_arquivos`), a decisao de quais cartas a medicao tem,
a carta sugerida e o PDF dela (parte A), e, na parte B, os arquivos da planilha que entram na carta (o PDF exportado
do Excel e a planilha de reajuste), o PDF montado com as ancoras do DocuSign (tabela `medicao_cartas`, migracao 111),
o assinado, a carta pronta do contrato sem texto e as cartas que vao no e-mail (`do_envio`, lido por
`planilha_envio`). A conferencia do assinado, em segundo plano, e' a parte C (`conferencia_cartas`).
"""
import datetime
import json
import re
import string

from app import ac_da_carta, arquivos, assinatura, auditoria, carta, conferencia_cartas, db, medicao_planilhas, medicoes, oficios, tempo

MODOS = ("junto", "carta_separada", "email_separado", "sem_carta")
# Issue #956: onde a carta e' a da nota e o envio da nota ja' separa medicao e reajuste (as familias sem envio da
# planilha/carta, `planilha_envio.FAMILIAS_SEM_ENVIO`)
FAMILIAS_EMAIL_SEPARADO = ("mtpar", "ses", "prefeitura")
EMAIL_SEPARADO = ("O cadastro desta obra manda o reajuste num e-mail separado, mas neste órgão a planilha e as "
                  "cartas vão num e-mail só: o cadastro da obra precisa pôr a carta do reajuste no mesmo e-mail antes "
                  "do envio")
PAPEIS = ("medicao", "reajuste", "medicao_reajuste")
ROTULO = {"medicao": "Carta da medição", "reajuste": "Carta do reajuste",
          "medicao_reajuste": "Carta da medição e do reajuste"}
# O texto que o jeito do reajuste exige, alem do de medicao (que todo contrato com carta tem).
_EXIGE = {"junto": "medicao_reajuste", "carta_separada": "reajuste", "email_separado": "reajuste", "sem_carta": None}
# Os campos que o texto do cadastro pode usar entre chaves. `numero` e' "4ª", `numero_2` e' "04ª" e `numero_extenso`
# e' "quarta": as cartas reais usam as tres formas.
CAMPOS = ("numero", "numero_2", "numero_extenso", "periodo", "competencia", "instrumento", "obra", "objeto",
          "municipio", "razao_social", "cnpj")
_CHAVES = ("reajuste", "destinatario", "ac", "referencia", "vocativo", "assinatura", "textos")
REFERENCIA_PADRAO = "Ref.: Contrato n.º {instrumento} – {objeto}"
COM_CARTA = ("execucao", "projeto")      # as medicoes que tem planilha/carta propria
SEM_TEXTO = "Texto da carta não cadastrado para esta obra"
TETO_LINHAS = 12            # destinatario e "A/C": blocos curtos no alto da carta
TETO_LINHA = 300
TETO_REFERENCIA = 1000      # a referencia sugerida traz o objeto do contrato por extenso, que o cadastro nao limita
TETO_CORPO = 20000


# --- cadastro ----------------------------------------------------------------------------------------

def _campos_do_texto(texto: str) -> list[str] | None:
    """Os campos entre chaves do texto; None quando as chaves estao mal formadas ou o campo leva formato
    (`{numero:x}`, `{periodo!r}`), que o `preencher` nao aplica."""
    try:
        partes = [(nome, spec, conv) for _, nome, spec, conv in string.Formatter().parse(texto) if nome is not None]
    except ValueError:
        return None
    if any(spec or conv for _, spec, conv in partes):     # {numero:x}, {periodo!r}: o campo vai como esta'
        return None
    return [nome for nome, _, _ in partes]


def _conferir_texto(texto, onde: str, falha) -> str | None:
    if not isinstance(texto, str) or not texto.strip():
        falha(onde, "use um texto")
        return None
    usados = _campos_do_texto(texto)
    if usados is None:
        falha(onde, "chave mal formada: use {campo} sem formato, e para escrever uma chave no texto, dobre: {{ e }}")
        return None
    fora = sorted({c for c in usados if c not in CAMPOS})
    if fora:
        falha(onde, f"campo desconhecido: {', '.join('{' + c + '}' for c in fora)} "
                    f"(use {', '.join('{' + c + '}' for c in CAMPOS)})")
        return None
    return texto.strip()


def _linhas(valor, onde: str, falha) -> list[str] | None:
    if valor is None:
        return None
    if (not isinstance(valor, list) or not valor or len(valor) > TETO_LINHAS
            or any(not isinstance(x, str) or not x.strip() or len(x) > TETO_LINHA for x in valor)):
        falha(onde, f"use uma lista de 1 a {TETO_LINHAS} linhas de texto")
        return None
    return [x.strip() for x in valor]


def normalizar(bruto, falha) -> dict | None:
    """`carta_medicao` do contrato no cadastro, conferido. `falha(campo, mensagem)` recebe cada problema; com
    qualquer um, devolve None (o contrato fica sem texto de carta e o `cadastro aplicar` recusa pelos erros)."""
    if bruto is None:
        return None
    ok = True

    def erro(campo, msg):
        nonlocal ok
        ok = False
        falha(f"carta_medicao.{campo}" if campo else "carta_medicao", msg)

    if not isinstance(bruto, dict):
        erro("", f"use um mapa com {', '.join(_CHAVES)}")
        return None
    sobra = sorted(str(k) for k in bruto if k not in _CHAVES)
    if sobra:
        erro("", f"chave desconhecida: {', '.join(map(str, sobra))} (use {', '.join(_CHAVES)})")
    modo = bruto.get("reajuste")
    if not isinstance(modo, str) or modo not in MODOS:
        modo = None
        erro("reajuste", f"diga como o reajuste vai: {', '.join(MODOS)}")
    out = {"reajuste": modo, "destinatario": _linhas(bruto.get("destinatario"), "destinatario", erro),
           "ac": _linhas(bruto.get("ac"), "ac", erro), "assinatura": _linhas(bruto.get("assinatura"), "assinatura", erro),
           "referencia": None, "vocativo": None, "textos": {}}
    for campo in ("referencia", "vocativo"):
        if bruto.get(campo) is not None:
            out[campo] = _conferir_texto(bruto[campo], campo, erro)
    textos = bruto.get("textos")
    if not isinstance(textos, dict):
        erro("textos", f"use um mapa com os textos ({', '.join(PAPEIS)}), cada um com assunto e corpo")
        return None
    sobra = sorted(str(k) for k in textos if k not in PAPEIS)
    if sobra:
        erro("textos", f"texto desconhecido: {', '.join(map(str, sobra))} (use {', '.join(PAPEIS)})")
    for papel in PAPEIS:
        t = textos.get(papel)
        if t is None:
            continue
        if not isinstance(t, dict) or sorted(map(str, t)) != ["assunto", "corpo"]:
            erro(f"textos.{papel}", "use assunto e corpo")
            continue
        assunto = _conferir_texto(t["assunto"], f"textos.{papel}.assunto", erro)
        corpo = _conferir_texto(t["corpo"], f"textos.{papel}.corpo", erro)
        if corpo is not None and len(corpo) > TETO_CORPO:
            erro(f"textos.{papel}.corpo", f"texto com mais de {TETO_CORPO} caracteres")
        out["textos"][papel] = {"assunto": assunto, "corpo": corpo}
    if "medicao" not in textos:
        erro("textos.medicao", "todo contrato com carta precisa do texto da carta de medição")
    exigido = _EXIGE.get(modo) if modo else None
    if exigido and exigido not in textos:
        erro(f"textos.{exigido}", f"o reajuste `{modo}` precisa deste texto")
    return out if ok else None


def do_contrato(c: dict) -> dict | None:
    """O texto cadastrado do contrato (linha de `contratos`), ou None."""
    return json.loads(c["carta_medicao"]) if c.get("carta_medicao") else None


# --- quais cartas a medicao tem --------------------------------------------------------------------

def papeis(cadastro: dict | None, com_reajuste: bool) -> tuple[str, ...]:
    """As cartas da medicao, na ordem em que sao numeradas. Sem texto cadastrado, nenhuma: a carta vem pronta."""
    if cadastro is None:
        return ()
    if not com_reajuste or cadastro["reajuste"] == "sem_carta":
        return ("medicao",)
    if cadastro["reajuste"] == "junto":
        return ("medicao_reajuste",)
    return ("medicao", "reajuste")


def tem_carta(conn, m: dict) -> bool:
    """A medicao com planilha/carta propria: a de execucao, a de projeto e o reajuste atrasado (#966), que ganhou a
    sua depois de a planilha/carta da principal sair sem ele."""
    return m["tipo"] in COM_CARTA or medicao_planilhas.com_planilha_propria(conn, m)


def cadastro_da_medicao(conn, m: dict, c: dict) -> dict | None:
    """O texto cadastrado que vale para a carta da medicao. O reajuste atrasado (#966) usa o texto `reajuste` do
    cadastro; a obra sem ele (o reajuste ia junto, na carta da medicao, ou sem carta) segue com a carta pronta."""
    cadastro = do_contrato(c)
    if cadastro is not None and m["tipo"] == "reajuste" and "reajuste" not in cadastro["textos"]:
        return None
    return cadastro


def papeis_da_medicao(conn, m: dict, cadastro: dict | None) -> tuple[str, ...]:
    """As cartas desta medicao: o reajuste atrasado (#966) tem so' a carta do reajuste."""
    if m["tipo"] == "reajuste":
        return ("reajuste",) if cadastro is not None and tem_carta(conn, m) else ()
    return papeis(cadastro, reajuste_da_medicao(conn, m) is not None)


def reajuste_da_medicao(conn, m: dict) -> dict | None:
    """A medicao de reajuste que acompanha a planilha/carta de `m` (issues #276 e #951): mesmo contrato, nº e
    competencia, ativa. So' a de execucao e a de projeto tem reajuste junto."""
    if m["tipo"] not in COM_CARTA:
        return None
    if m["tipo"] == "projeto" and medicao_planilhas.execucao_do_mesmo_numero(
            conn, m["contrato_id"], m["numero"], m["competencia"]):
        return None              # issue #951: com a execucao de mesmo nº, o reajuste e' o par dela
    r = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo='reajuste' AND competencia=? "
                     "AND estado NOT IN ('cancelada','desistida')",
                     (m["contrato_id"], m["numero"], m["competencia"])).fetchone()
    if r is None or medicao_planilhas.com_planilha_propria(conn, dict(r)):
        return None              # #966: o reajuste atrasado tem planilha/carta e envio proprios
    return dict(r)


# --- a carta sugerida --------------------------------------------------------------------------------

def _br(iso: str | None) -> str:
    return datetime.date.fromisoformat(iso).strftime("%d/%m/%Y") if iso else ""


def _periodos(conn, m: dict) -> list[str]:
    """Os periodos da medicao, como a carta os escreve: primeiro o de agora (`medicao_planilhas.periodos`), depois os das
    versoes da planilha dela."""
    ini, fim = medicao_planilhas.periodos(conn, [m["id"]]).get(m["id"], (None, None))
    linhas = [{"periodo_inicio": ini, "periodo_fim": fim}, *(dict(r) for r in conn.execute(
        "SELECT periodo_inicio, periodo_fim FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao DESC", (m["id"],)))]
    return list(dict.fromkeys(f"{_br(x['periodo_inicio'])} a {_br(x['periodo_fim'])}"
                              if x.get("periodo_inicio") and x.get("periodo_fim") else "" for x in linhas))


_PERIODO = "{}([^0-9]{{1,20}}){}"


def _cita_periodo(texto: str, periodo: str) -> re.Match | None:
    """As duas datas do periodo no texto, com qualquer ligacao entre elas ("a", "até", "à", outro espaco): o grupo 1."""
    return re.search(_PERIODO.format(*periodo.split(" a ")), texto)


def _periodo_de_antes(texto: str, periodos: list[str]) -> re.Match | None:
    """O periodo de uma versao anterior que o texto cita sem citar o da vigente; None se nao ha'."""
    if not periodos[0] or _cita_periodo(texto, periodos[0]):
        return None
    return next((m for x in periodos[1:] if x and (m := _cita_periodo(texto, x))), None)


def _com_o_periodo_da_versao(texto: dict, periodos: list[str]) -> dict:
    """O texto conferido da carta anterior, com o periodo da versao vigente no lugar do de antes."""
    out = dict(texto)
    for k in TETO_TEXTO:
        if velho := _periodo_de_antes(out[k], periodos):        # em todo lugar do texto, com a ligacao de cada um
            out[k] = re.sub(_PERIODO.format(velho[0][:10], velho[0][-10:]),
                            lambda m: m[1].join(periodos[0].split(" a ")), out[k])
    return out


def _campos(conn, c: dict, m: dict) -> dict:
    from app import pleitos      # import local: pleitos puxa o envio inteiro
    em = carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}
    m = medicoes.no_orgao(conn, m)
    return {"numero": f"{m['numero']}ª", "numero_2": f"{m['numero']:02d}ª",
            "numero_extenso": carta.ordinal_extenso(m["numero"]), "periodo": _periodos(conn, m)[0],
            "competencia": f"{m['competencia'][5:7]}/{m['competencia'][:4]}",
            "instrumento": c.get("numero_instrumento") or "", "obra": pleitos._obra(c),
            "objeto": carta.objeto_do_contrato(c) or "", "municipio": c.get("municipio") or "Cuiabá",
            "razao_social": em.get("razao_social", ""), "cnpj": em.get("cnpj", "")}


def _contexto(conn, medicao_id: int) -> tuple[dict, dict]:
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()
    return dict(m), dict(c)


def _sigla(conn, c: dict) -> str | None:
    if not c.get("entidade_id"):
        return "LT"
    return conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?", (c["entidade_id"],)).fetchone()["sigla_oficio"]


seguinte = oficios.seguinte       # a sugestao para a segunda carta do mesmo envio


def numeros(conn, medicao_id: int, digitado: str, quantas: int, hoje: datetime.date | None = None,
            papel: str | None = None) -> list[dict]:
    """O numero de cada carta a partir do que a pessoa digitou para a primeira: o canonico, como sai na carta e os
    outros documentos que ja' o usam (aviso, nao trava). `papel`: a carta que leva o numero, quando e' uma so'."""
    hoje = hoje or tempo.hoje_local()
    _, c = _contexto(conn, medicao_id)
    canon, out = oficios.canonico(digitado, _sigla(conn, c), hoje.year), []
    for _ in range(quantas):
        out.append({"numero_oficio": canon, "na_carta": oficios.na_carta(canon), "usos": _usos(conn, canon, medicao_id, papel)})
        canon = seguinte(canon)
    return out


JA_ENVIADA = "carta desta medição já enviada"
MESMO_NUMERO = "As duas cartas estão com o mesmo número, {numero}: monte uma delas com outro"


def que_sairam(conn, medicao_id: int) -> set[int]:
    """As cartas montadas da medicao que ja' foram ao orgao: de cada versao enviada (pelo sistema ou por fora) e de cada
    papel, a ultima montada ate' ela. A remontada antes do envio e a da revisao descartada nao sairam."""
    from app import planilha_envio
    m, _ = _contexto(conn, medicao_id)
    return {r[0] for v in planilha_envio.versoes_enviadas(conn, m) for r in conn.execute(
        "SELECT MAX(x.id) FROM medicao_cartas x JOIN medicao_planilhas p ON p.id=x.planilha_id "
        "WHERE x.medicao_id=? AND x.origem='montada' AND p.versao<=? AND p.versao NOT IN (SELECT value FROM json_each(?)) "
        "GROUP BY x.papel", (medicao_id, v, _descartadas(conn, medicao_id)))}


def _usos(conn, canon: str, medicao_id: int, papel: str | None = None) -> list[str]:
    """Os outros documentos com o numero (aviso, nao trava): os de fora desta medicao, a carta desta mesma medicao que
    ja' foi ao orgao (#954, parte D: o numero dela nao se repete na revisao) e, com o `papel` da carta numerada, a outra
    carta montada da medicao. A da revisao descartada soltou o numero."""
    out = oficios.usos(conn, canon, ignorar=("medicao", medicao_id))
    sairam = que_sairam(conn, medicao_id)
    montadas = conn.execute("SELECT id, papel FROM medicao_cartas WHERE medicao_id=? AND numero_oficio=? AND origem='montada' "
                            "ORDER BY id", (medicao_id, canon)).fetchall()
    if any(r["id"] in sairam for r in montadas) or conn.execute(
            "SELECT 1 FROM medicao_planilha_envios WHERE medicao_id=? AND numero_oficio=? AND envio_id IS NOT NULL",
            (medicao_id, canon)).fetchone():
        out.append(JA_ENVIADA)
    elif papel and (outra := next((r for r in montadas if r["papel"] != papel and r["id"] == (_atual(conn, medicao_id, r["papel"]) or {}).get("id")), None)):
        out.append(f"{_no_meio(ROTULO[outra['papel']])} desta medição")
    return out


def _ac_do_cadastro(conn, c: dict, cadastro: dict, hoje: datetime.date) -> list[str]:
    """O "A/C" do cadastro do contrato; sem ele, o do fiscal vigente (como na carta de pleito)."""
    return _ac(cadastro, carta.fiscal_vigente(conn, c["id"], hoje.isoformat()))


def _ac(cadastro: dict, f: dict | None) -> list[str]:
    if cadastro.get("ac") is not None:
        return cadastro["ac"]
    if not f or not (f["nome"] or f["email"]):
        return []
    return [x.strip() for x in (f"A/C: {f['nome'] or f['email']}", f.get("cargo"), f.get("portaria")) if x and x.strip()]


def _ac_sugerido(conn, c: dict, texto: dict) -> list[str] | None:
    """O "A/C" que o cadastro sugeria quando o de `texto` (uma carta montada) entrou nas cartas do contrato. A carta de
    antes de guardar o sugerido: o cadastro da epoca, pela auditoria, na primeira carta com o mesmo "A/C" (as seguintes
    so' o repetiam, mesmo depois de o cadastro mudar). None se a auditoria nao diz."""
    if "ac_sugerido" in texto:
        return texto["ac_sugerido"]
    for r in conn.execute("SELECT mc.id, mc.medicao_id, mc.texto FROM medicao_cartas mc JOIN medicoes m ON m.id=mc.medicao_id "
                          "WHERE m.contrato_id=? AND mc.origem='montada' ORDER BY mc.id", (c["id"],)):
        t = json.loads(r["texto"])
        if t["ac"] != texto["ac"]:
            continue
        if "ac_sugerido" in t:
            return t["ac_sugerido"]
        quando = ac_da_carta.marco(conn, "medicao.carta_montada", "medicao", r["medicao_id"], r["id"])
        return quando and _ac(ac_da_carta.texto_do_contrato(conn, c, quando[0]) or {},
                              ac_da_carta.fiscal(conn, c["id"], *quando[:2]))
    return None


def _ac_mudou(conn, m: dict, c: dict, v: dict, a: dict, do_cadastro: list[str]) -> str | None:
    """O aviso da carta montada (ou ja' assinada) com um "A/C" que o cadastro trocou depois dela. O que a pessoa escreveu
    com o cadastro de agora a' vista nao e' apontado, nem a carta que ja' saiu."""
    from app import planilha_envio
    if a["origem"] != "montada" or v["versao"] <= planilha_envio._ultima_enviada(conn, m):
        return None
    texto = json.loads(a["texto"])
    if texto["ac"] == do_cadastro or _ac_sugerido(conn, c, texto) in (None, do_cadastro):
        return None
    return ac_da_carta.mudou(ROTULO[a["papel"]], texto["ac"], do_cadastro)


def _ac_de_antes(conn, m: dict, c: dict, v: dict | None, cadastro: dict, papel: str, ac: list[str],
                 hoje: datetime.date) -> str | None:
    """Na obra com o "A/C" escrito no texto, o aviso da carta que traz um fiscal que deu lugar a outro: o do texto ou o que a
    pessoa escreveu numa carta e vale para as seguintes (a troca feita so' na lista nao muda nenhum dos dois). A carta que
    ja' saiu nao e' apontada."""
    from app import planilha_envio
    if cadastro.get("ac") is None or (v and v["versao"] <= planilha_envio._ultima_enviada(conn, m)):
        return None
    velho = ac_da_carta.fiscal_de_antes(conn, c["id"], ac, hoje)
    if velho is None:
        return None
    return f"{ROTULO[papel]} aos cuidados de {velho[0]}, " + (
        f"e o fiscal da obra agora é {velho[1]}" if velho[1] else "que não é mais fiscal da obra no cadastro") + ": confira o A/C"


def _ac_ainda_vale(conn, c: dict, texto: dict, do_cadastro: list[str]) -> bool:
    """Se o "A/C" de uma carta montada vale para a proxima: so' enquanto o cadastro sugere o mesmo de quando ela foi
    montada. Trocou o fiscal ou o "A/C" do cadastro, vale o do cadastro, como o e-mail ja' faz (docs/adr/0002, emenda de
    16/12/2026)."""
    return _ac_sugerido(conn, c, texto) == do_cadastro


def _vocativo(cadastro: dict, f: dict | None) -> str:
    """O do texto da obra; sem ele, o do tratamento do fiscal."""
    return cadastro.get("vocativo") or {"Senhor": "Prezado Senhor,", "Senhora": "Prezada Senhora,"}.get(
        (f or {}).get("tratamento"), "Prezados Senhores,")


def _vocativo_era_o_sugerido(conn, c: dict, a: dict, campos: dict) -> bool:
    """Se a carta `a` saiu com o vocativo que o cadastro sugeria na epoca (o que a auditoria conta), e nao com um que a
    pessoa escreveu: so' ele da' lugar ao de agora."""
    quando = ac_da_carta.marco(conn, "medicao.carta_montada", "medicao", a["medicao_id"], a["id"])
    if quando is None:
        return False
    da_epoca = _vocativo(ac_da_carta.texto_do_contrato(conn, c, quando[0]) or {}, ac_da_carta.fiscal(conn, c["id"], *quando[:2]))
    return json.loads(a["texto"])["vocativo"] == carta.preencher(da_epoca, campos)


def _destinatario_e_ac(conn, c: dict, cadastro: dict, hoje: datetime.date) -> tuple[list[str], list[str], str]:
    """Destinatario, "A/C" e vocativo: o do cadastro do contrato; sem ele, o do orgao e o fiscal vigente (como na carta
    de pleito). O "A/C" mudado na ultima carta montada do contrato vence os dois (Q11), ate' o cadastro mudar."""
    from app import pleitos
    _, regras, o = pleitos._orgao(conn, c) if c.get("orgao_id") else (None, {}, {"nome": c.get("orgao") or ""})
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    # Q11: o "A/C" mudado numa carta vale para os proximos envios do contrato: vem da ultima carta montada dele
    # (a de medicao cancelada ou desistida nao conta: o A/C dela nao chegou a valer)
    ultima = conn.execute("SELECT mc.texto FROM medicao_cartas mc JOIN medicoes m ON m.id=mc.medicao_id "
                          "WHERE m.contrato_id=? AND mc.origem='montada' "
                          "AND m.estado NOT IN ('cancelada', 'desistida') ORDER BY mc.id DESC LIMIT 1",
                          (c["id"],)).fetchone()
    ac, texto = _ac_do_cadastro(conn, c, cadastro, hoje), json.loads(ultima["texto"]) if ultima else None
    if texto and _ac_ainda_vale(conn, c, texto, ac):
        ac = texto["ac"]
    return cadastro.get("destinatario") or regras.get("carta_destinatario") or [o["nome"]], ac, _vocativo(cadastro, f)


def sugeridas(conn, medicao_id: int, hoje: datetime.date | None = None) -> dict:
    """As cartas da medicao como o cadastro as escreve, para a pessoa conferir e editar. Sem texto cadastrado,
    `cadastrado` e' False e `aviso` diz por que: o passo segue pedindo a carta pronta e assinada."""
    hoje = hoje or tempo.hoje_local()
    m, c = _contexto(conn, medicao_id)
    cadastro = cadastro_da_medicao(conn, m, c)
    if not tem_carta(conn, m):      # a de reajuste vai na carta da execucao; as outras nao tem carta propria
        return {"medicao_id": medicao_id, "cadastrado": cadastro is not None, "aviso": None, "reajuste": None,
                "com_reajuste": False, "cartas": []}
    if cadastro is None:
        return {"medicao_id": medicao_id, "cadastrado": False, "aviso": SEM_TEXTO, "reajuste": None, "cartas": []}
    com_reajuste = m["tipo"] != "reajuste" and reajuste_da_medicao(conn, m) is not None
    campos = _campos(conn, c, m)
    destinatario, ac, vocativo = _destinatario_e_ac(conn, c, cadastro, hoje)
    vocativo = carta.preencher(vocativo, campos)
    referencia = carta.preencher(cadastro.get("referencia") or (
        REFERENCIA_PADRAO if campos["objeto"] else REFERENCIA_PADRAO.split(" – ")[0]), campos)
    cartas = []
    for papel in papeis_da_medicao(conn, m, cadastro):
        t = cadastro["textos"][papel]
        cartas.append({"papel": papel, "rotulo": ROTULO[papel], "data": hoje.isoformat(),
                       "destinatario": destinatario, "ac": ac, "referencia": referencia,
                       "assunto": carta.preencher(t["assunto"], campos), "vocativo": vocativo,
                       "corpo": carta.preencher(t["corpo"], campos)})
    return {"medicao_id": medicao_id, "cadastrado": True, "aviso": None, "reajuste": cadastro["reajuste"],
            "com_reajuste": com_reajuste, "cartas": cartas}


# --- o PDF da carta ------------------------------------------------------------------------------------

def _local(conn, c: dict, campos: dict) -> tuple[str, list[str]]:
    """A cidade da data e as linhas da assinatura: as da familia do orgao em `cartas.yaml`, como na carta de pleito.
    A assinatura do contrato (`carta_medicao.assinatura`) vem antes: a carta do consorcio nao se assina como a da
    empresa."""
    from app import pleitos
    cfg = carta.config(conn)
    familia = pleitos._orgao(conn, c)[0] if c.get("orgao_id") else None
    fam = (cfg.get("familias") or {}).get(familia) or {}
    proprio = (do_contrato(c) or {}).get("assinatura")
    return (carta.preencher(fam.get("local") or "Cuiabá/MT", campos),
            proprio or fam.get("assinatura") or cfg.get("signatario") or [])


def _pdf_carta(conn, m: dict, c: dict, papel: str, dados: dict, hoje: datetime.date,
               ancora: str | None = None, junto: list | None = None) -> tuple[bytes, str, datetime.date]:
    """(PDF da carta, numero canonico, data). Recusa a carta que a medicao nao tem. `junto`: o que vai com ela no PDF
    montado, para o codigo da montagem; sem ele (a previa), a carta sai sem o codigo."""
    cadastro = cadastro_da_medicao(conn, m, c)
    if cadastro is None:
        raise ValueError(SEM_TEXTO)
    if not tem_carta(conn, m) or papel not in papeis_da_medicao(conn, m, cadastro):
        raise ValueError(f"{medicoes.titulo(m)} não tem esta carta")
    data = datetime.date.fromisoformat(dados["data"]) if dados.get("data") else hoje
    if dados.get("data"):       # como na carta da nota (#1090): nem depois de hoje, nem antes do periodo
        desde = medicoes.inicio_do_periodo(m)
        inicio = datetime.date.fromisoformat(desde[0])
        if inicio > hoje:       # nenhuma data serve: o que esta' adiantado e' o periodo
            raise ValueError(f"O período da medição começa em {inicio:%d/%m/%Y}, depois de hoje: confira o período")
        tempo.conferir_data_digitada(data, "A data da carta", desde=desde, hoje=hoje)
    canon = oficios.canonico(dados.get("numero_oficio") or "", _sigla(conn, c), data.year)
    local, assinatura = _local(conn, c, _campos(conn, c, m))
    from app import pleitos
    mtpar = c.get("orgao_id") and pleitos._orgao(conn, c)[0] == "mtpar"
    ct = carta.Carta(
        numero=oficios.na_carta(canon), local_data=f"{local}, {carta.data_extenso(data)}.",
        destinatario=dados["destinatario"], ac=dados.get("ac") or [], referencia=dados["referencia"],
        assunto=dados["assunto"], vocativo=dados["vocativo"], corpo=dados["corpo"], assinatura=assinatura,
        emitente=carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}, ancora=ancora,
        entrelinha=carta.ENTRELINHA_MTPAR if mtpar else 1.0)      # #1090: como a carta do Word da MT-PAR
    if junto is not None:
        ct.marca = carta.marca_da_montagem([ct, *junto])
    return carta.gerar(ct), canon, data


def gerar(conn, medicao_id: int, papel: str, dados: dict, hoje: datetime.date | None = None) -> bytes:
    """O PDF de uma carta com o que a pessoa conferiu: `numero_oficio` (digitado), `data` (ISO; sem ela, hoje),
    `destinatario`, `ac`, `referencia`, `assunto`, `vocativo` e `corpo`. O papel tem de ser um dos da medicao. So' a
    carta, sem a planilha nem as ancoras: e' a previa, que nao grava nada."""
    m, c = _contexto(conn, medicao_id)
    return _pdf_carta(conn, m, c, papel, dados, hoje or tempo.hoje_local())[0]


# --- parte B: os arquivos da planilha que entram nas cartas ------------------------------------------------
#
# Issue #953 (Q5, Q9, Q10): a pessoa exporta o PDF da planilha no Excel, com as abas que vao, e o anexa (na abertura
# ou no passo); a planilha de reajuste em arquivo separado tambem entra (vai no e-mail, zipada como a da medicao). O
# PDF montado de cada carta junta a carta, o PDF da planilha e os documentos marcados "vai no oficio" (#462).

ARQUIVOS = {"planilha_pdf": ("PDF da planilha", "pdf"), "reajuste_xlsx": ("Planilha de reajuste", "xlsx"),
            "reajuste_pdf": ("PDF da planilha de reajuste", "pdf"),
            # #1078: a carta do reajuste que foi ao orgao por fora (Nova medicao, envio externo); fora dos pedidos do passo
            "reajuste_carta": ("Carta do reajuste", "pdf")}
MONTE_DE_NOVO = "A planilha foi revisada enquanto a carta era montada: monte a carta de novo"
CARTA_REMONTADA = "A carta foi montada de novo enquanto o assinado subia: baixe a carta nova e assine de novo"
SEM_ASSINATURA = "{rotulo} sem assinatura conferida"
DESATUALIZADA = ("{rotulo} montada antes da última mudança da planilha ou dos documentos que vão nela: monte e assine "
                 "de novo")
OUTRO_PERIODO = "{rotulo} diz {velho}, e a planilha é de {agora}: confira o texto e monte a carta de novo"
DOCUMENTO_ANTIGO = ("{rotulo} leva {documento} de antes da planilha revisada: confira se ainda vale ou anexe o documento "
                    "novo e monte a carta de novo")


def _no_meio(rotulo: str) -> str:
    """O rotulo no meio da frase: "carta assinada", mas "PDF da planilha"."""
    return rotulo if rotulo[1:2].isupper() else f"{rotulo[:1].lower()}{rotulo[1:]}"


def arquivos_da_planilha(conn, medicao_id: int) -> dict[str, dict]:
    """O arquivo vigente de cada tipo (o ultimo anexado e nao trocado). Na versao que repete a enviada, no lugar da revisao
    descartada, os que foram com a enviada: os anexados ate' ela, tambem o que a descartada trocou ou tirou."""
    from app import medicao_planilhas
    vigente = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=?", (medicao_id,)).fetchone()[0]
    enviada = medicao_planilhas.a_que_o_orgao_tem(conn, medicao_id, vigente)
    onde, params = "AND a.removido_em IS NULL", ()
    if enviada != vigente:
        onde = ("AND COALESCE(p.versao, 0)<=? AND (a.removido_em IS NULL OR a.removido_em>=(SELECT x.criado_em FROM medicao_planilhas x "
                "WHERE x.medicao_id=a.medicao_id AND x.versao=?))")
        params = (enviada, enviada + 1)
    return {r["tipo"]: dict(r) for r in conn.execute(
        "SELECT a.id, a.tipo, a.planilha_id, a.nome, a.arquivo, a.sha256, a.tamanho, a.criado_em, u.nome AS usuario "
        "FROM medicao_planilha_arquivos a LEFT JOIN usuarios u ON u.id=a.usuario_id LEFT JOIN medicao_planilhas p ON p.id=a.planilha_id "
        f"WHERE a.medicao_id=? {onde} ORDER BY a.id", (medicao_id, *params))}


def arquivos_pedidos(conn, m: dict, c: dict) -> list[str]:
    """Os arquivos que a medicao oferece anexar: o PDF da planilha onde a carta e' montada pelo sistema; a planilha de
    reajuste (e o PDF dela, se uma carta a leva) quando a medicao tem o reajuste de mesmo nº. O reajuste atrasado
    (#966) tem a planilha de reajuste como a planilha da versao: pede so' o PDF dela, que entra na carta montada."""
    if m["tipo"] == "reajuste":
        return ["reajuste_pdf"] if tem_carta(conn, m) and cadastro_da_medicao(conn, m, c) is not None else []
    if m["tipo"] not in COM_CARTA:
        return []
    cadastro, com_reajuste = do_contrato(c), reajuste_da_medicao(conn, m) is not None
    out = ["planilha_pdf"] if cadastro is not None else []
    if com_reajuste:
        out.append("reajuste_xlsx")
        if cadastro is not None and any(p in ("reajuste", "medicao_reajuste") for p in papeis(cadastro, True)):
            out.append("reajuste_pdf")
    return out


def inserir_arquivo(conn, usuario_id: int, medicao_id: int, planilha_id: int, tipo: str, nome: str, rel: str,
                    sha: str, tamanho: int) -> int:
    """Dentro de uma transacao: o arquivo novo do tipo; o anterior ganha `removido_em` (nada se apaga)."""
    antes = conn.execute("SELECT id, nome, sha256 FROM medicao_planilha_arquivos WHERE medicao_id=? AND tipo=? "
                         "AND removido_em IS NULL", (medicao_id, tipo)).fetchone()
    conn.execute("UPDATE medicao_planilha_arquivos SET removido_em=datetime('now') WHERE medicao_id=? AND tipo=? "
                 "AND removido_em IS NULL", (medicao_id, tipo))
    aid = conn.execute(
        "INSERT INTO medicao_planilha_arquivos (medicao_id, tipo, planilha_id, nome, arquivo, sha256, tamanho, "
        "usuario_id) VALUES (?,?,?,?,?,?,?,?)",
        (medicao_id, tipo, planilha_id, nome, rel, sha, tamanho, usuario_id)).lastrowid
    auditoria.registrar(conn, usuario_id, "medicao.planilha_arquivo", "medicao", medicao_id,
                        dict(antes) if antes else None,
                        {"arquivo_id": aid, "tipo": tipo, "nome": nome, "sha256": sha, "planilha_id": planilha_id})
    return aid


def na_abertura_cadastro(conn, contrato_id: int) -> dict | None:
    """O texto da carta cadastrado no contrato, ou None."""
    r = conn.execute("SELECT carta_medicao FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    return do_contrato(dict(r)) if r else None


def na_abertura(conn, contrato_id: int) -> dict:
    """O que a Nova medicao oferece anexar para as cartas: o PDF da planilha onde o sistema monta a carta e, com o
    reajuste preenchido, a planilha de reajuste e (se uma carta leva o reajuste) o PDF dela."""
    r = conn.execute("SELECT carta_medicao FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    cadastro = do_contrato(dict(r)) if r else None
    return {"carta_montada": cadastro is not None,
            "reajuste_na_carta": cadastro is not None and any(p in ("reajuste", "medicao_reajuste")
                                                               for p in papeis(cadastro, True)),
            "carta_do_reajuste": carta_propria_do_reajuste(cadastro)}


def carta_propria_do_reajuste(cadastro: dict | None) -> bool:
    """#1078: o reajuste enviado por fora tem carta propria (a pedir no registro): fora do cadastro que junta o reajuste
    na carta da medicao (`junto`) ou que o manda sem carta (`sem_carta`). Sem texto cadastrado, a carta e' a pronta, e a
    do reajuste e' propria."""
    return cadastro is None or cadastro["reajuste"] not in ("junto", "sem_carta")


def gravar_arquivos_da_abertura(conn, usuario_id: int, medicao_id: int, lista: list[dict]) -> None:
    """Dentro da transacao da Nova medicao (`medicao_planilhas.registrar_com_envio`): os arquivos da planilha anexados
    na abertura (ja' gravados no disco), na versao 1. O que a medicao nao recebe e' recusado e desfaz o registro."""
    m, c = _contexto(conn, medicao_id)
    pedidos = arquivos_pedidos(conn, m, c)
    v = conn.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao DESC LIMIT 1",
                     (medicao_id,)).fetchone()
    for a in lista:
        if a["tipo"] not in pedidos:
            raise ValueError(f"{medicoes.titulo(m)} não recebe {ARQUIVOS[a['tipo']][0].lower()}")
        inserir_arquivo(conn, usuario_id, medicao_id, v["id"], a["tipo"], a["nome"], a["arquivo"], a["sha256"],
                        a["tamanho"])


def _editavel(conn, medicao_id: int) -> tuple[dict, dict, dict]:
    """(medicao, contrato, versao vigente): o que muda a carta so' muda enquanto a planilha/carta pode ser enviada
    (familia com envio, antes do boletim, sem e-mail saindo) e com a planilha registrada."""
    from app import planilha_envio
    m = planilha_envio._medicao(conn, medicao_id)
    c, _, _ = planilha_envio._editavel(conn, m)
    v = planilha_envio._vigente(conn, medicao_id)
    if v is None:
        raise ValueError(f"{medicoes.titulo(m)} não tem planilha registrada")
    if v["versao"] <= planilha_envio._ultima_enviada(conn, m):     # o que saiu nao muda: muda a revisao
        raise ValueError(f"A versão {v['versao']} já foi enviada: registre a revisão para mudar a carta ou os arquivos")
    return m, c, v


def anexar_arquivo(conn, usuario_id: int, medicao_id: int, tipo: str, nome: str, dados: bytes) -> int:
    if tipo not in ARQUIVOS:
        raise ValueError("Arquivo desconhecido: use o PDF da planilha, a planilha de reajuste ou o PDF dela")
    m, c, _ = _editavel(conn, medicao_id)
    if tipo not in arquivos_pedidos(conn, m, c):
        raise ValueError(f"{medicoes.titulo(m)} não recebe {ARQUIVOS[tipo][0].lower()}")
    rel, sha = arquivos.gravar_bytes("planilhas", dados, ARQUIVOS[tipo][1])
    with db.mutacao(conn):
        _, _, v = _editavel(conn, medicao_id)       # de novo sob o lock: o estado pode ter mudado no meio
        return inserir_arquivo(conn, usuario_id, medicao_id, v["id"], tipo, nome, rel, sha, len(dados))


def remover_arquivo(conn, usuario_id: int, medicao_id: int, arquivo_id: int) -> None:
    with db.mutacao(conn):
        _editavel(conn, medicao_id)
        a = conn.execute("SELECT tipo, nome, sha256 FROM medicao_planilha_arquivos WHERE id=? AND medicao_id=? "
                         "AND removido_em IS NULL", (arquivo_id, medicao_id)).fetchone()
        if a is None:
            raise ValueError("Arquivo não encontrado")
        conn.execute("UPDATE medicao_planilha_arquivos SET removido_em=datetime('now') WHERE id=?", (arquivo_id,))
        auditoria.registrar(conn, usuario_id, "medicao.planilha_arquivo", "medicao", medicao_id, dict(a),
                            {"arquivo_id": arquivo_id, "removido": True})


def arquivo(conn, medicao_id: int, arquivo_id: int) -> dict | None:
    """Um arquivo da planilha (vigente ou trocado), so' pela medicao dona dele."""
    r = conn.execute("SELECT * FROM medicao_planilha_arquivos WHERE id=? AND medicao_id=?",
                     (arquivo_id, medicao_id)).fetchone()
    return dict(r) if r else None


# --- parte B: o PDF montado, o assinado e a carta pronta ------------------------------------------------------

def _descartadas(conn, medicao_id: int) -> str:
    """As versoes que sairam da vez sem ir ao orgao (`medicao_planilhas.descartadas`), para o `json_each` da consulta."""
    from app import medicao_planilhas
    return json.dumps(sorted(medicao_planilhas.descartadas(conn, medicao_id)))


def _como_saiu(conn, v: dict | None) -> dict | None:
    """A versao que so' repete a enviada, no lugar da revisao descartada, fica com a carta e os arquivos da que ela repete."""
    from app import medicao_planilhas
    if v is None or (versao := medicao_planilhas.a_que_o_orgao_tem(conn, v["medicao_id"], v["versao"])) == v["versao"]:
        return v
    r = conn.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=? AND versao=?", (v["medicao_id"], versao)).fetchone()
    return {**dict(r), "periodo_inicio": v["periodo_inicio"], "periodo_fim": v["periodo_fim"]}


def _atual(conn, medicao_id: int, papel: str) -> dict | None:
    """A ultima carta do papel; a da revisao descartada nao conta."""
    r = conn.execute("SELECT mc.* FROM medicao_cartas mc LEFT JOIN medicao_planilhas p ON p.id=mc.planilha_id WHERE mc.medicao_id=? AND mc.papel=? "
                     "AND (p.id IS NULL OR p.versao NOT IN (SELECT value FROM json_each(?))) ORDER BY mc.id DESC LIMIT 1",
                     (medicao_id, papel, _descartadas(conn, medicao_id))).fetchone()
    return dict(r) if r else None


def _ja_saiu(conn, m: dict, v: dict, a: dict) -> bool:
    """A carta `a` e' de uma versao anterior a `v` que ja' foi ao orgao (ou que veio dele): nao e' a carta da revisao
    (#954, parte D). Ela levou o numero e a planilha daquela versao; ir de novo no e-mail da revisao repetiria o
    oficio. A revisao monta a sua. A carta de uma versao anterior que nao saiu segue valendo, desatualizada (Q7). A
    versao `v` ja' enviada fica com a carta com que saiu, mesmo a de uma versao anterior (Q7): o pacote do portal e a
    tela seguem mostrando-a."""
    from app import planilha_envio
    if a["planilha_id"] == v["id"]:
        return False
    ultima = planilha_envio._ultima_enviada(conn, m)
    if v["versao"] <= ultima:
        return False
    r = conn.execute("SELECT versao FROM medicao_planilhas WHERE id=?", (a["planilha_id"],)).fetchone()
    return r is not None and r["versao"] <= ultima


def _montada_da_vez(conn, m: dict, v: dict, papel: str) -> dict | None:
    """A carta montada que vale para a versao `v`: a ultima do papel, se for montada e nao de uma versao ja' enviada."""
    a = _atual(conn, m["id"], papel)
    return a if a and a["origem"] == "montada" and not _ja_saiu(conn, m, v, a) else None


def carta_da_medicao(conn, medicao_id: int, carta_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM medicao_cartas WHERE id=? AND medicao_id=?", (carta_id, medicao_id)).fetchone()
    return dict(r) if r else None


def _planilha_mudou_em(conn, v: dict) -> str:
    """Quando a planilha da versao `v` entrou: o registro da primeira versao com o mesmo arquivo. A revisao que so'
    troca a carta repete a planilha, e o que acompanhava a versao anterior continua valendo."""
    return conn.execute("SELECT MIN(criado_em) FROM medicao_planilhas WHERE medicao_id=? AND "
                        "(id=? OR sha256_planilha=?)", (v["medicao_id"], v["id"], v["sha256_planilha"])).fetchone()[0]


def _de_outra_planilha(conn, v: dict, arq: dict) -> bool:
    """O PDF impresso anexado numa versao com outro arquivo de planilha: traz o total e as quantidades dela."""
    if arq["planilha_id"] == v["id"]:
        return False
    r = conn.execute("SELECT sha256_planilha FROM medicao_planilhas WHERE id=?", (arq["planilha_id"],)).fetchone()
    return r is None or r["sha256_planilha"] is None or r["sha256_planilha"] != v["sha256_planilha"]


def _partes(conn, m: dict, c: dict, papel: str, v: dict | None, outra_planilha: bool = False) -> tuple[list[dict], list[dict]]:
    """(partes, faltam) do PDF montado depois da carta: o PDF da planilha, o da planilha de reajuste (na carta que
    leva o reajuste) e os documentos "vai no oficio" (#462), na ordem do cadastro do orgao. A carta do reajuste que
    sai com a da medicao leva so' a planilha de reajuste (Q10). O PDF impresso de outra versao da planilha fica de fora, como a planilha de
    reajuste em .xlsx (`planilha_envio._reajuste_da_versao`), salvo com `outra_planilha`. `faltam`: {rotulo, exigido} do
    que ficou de fora."""
    from app import pleitos, planilha_envio
    from app.protocolo import tipos_no_oficio
    arqs = arquivos_da_planilha(conn, m["id"])
    partes, faltam = [], []
    leva_medicao, leva_reajuste = papel in ("medicao", "medicao_reajuste"), papel in ("reajuste", "medicao_reajuste")

    def parte(tipo: str, obrigatorio: bool) -> None:
        if tipo in arqs and v is not None and not outra_planilha and _de_outra_planilha(conn, v, arqs[tipo]):
            faltam.append({"rotulo": f"{ARQUIVOS[tipo][0]} desta versão", "exigido": True})
        elif tipo in arqs:
            partes.append({"rotulo": ARQUIVOS[tipo][0], "arquivo": arqs[tipo]["arquivo"], "sha256": arqs[tipo]["sha256"]})
        elif obrigatorio:
            faltam.append({"rotulo": ARQUIVOS[tipo][0], "exigido": True})
    if leva_medicao:
        parte("planilha_pdf", True)
    if leva_reajuste:
        parte("reajuste_pdf", papel == "reajuste")     # na carta junta, o reajuste pode estar na planilha da medicao
    # os documentos da medicao vao na carta dela; o reajuste atrasado (#966) so' tem a do reajuste, e leva os dele
    if (leva_medicao or m["tipo"] == "reajuste") and c.get("orgao_id"):
        familia, regras, _ = pleitos._orgao(conn, c)
        no_oficio = tipos_no_oficio(familia, regras, c)
        pecas = [dict(r) for r in conn.execute(
            "SELECT tipo, arquivo, sha256, criado_em FROM medicao_planilha_pecas WHERE medicao_id=? AND removida_em IS NULL "
            "AND ext='pdf' ORDER BY id", (m["id"],))]
        for x in planilha_envio._config_pecas(regras, m["tipo"], no_oficio):
            if not x["no_oficio"] or x["na_planilha"]:      # na_planilha: o PDF da planilha ja' a traz
                continue
            docs = [p for p in pecas if p["tipo"] == x["tipo"]]
            partes += [{"rotulo": x["rotulo"], "arquivo": p["arquivo"], "sha256": p["sha256"],
                        "criado_em": p["criado_em"]} for p in docs]
            if not docs:
                faltam.append({"rotulo": x["rotulo"], "exigido": bool(x["exigida"])})
    return partes, faltam


def _partes_da_carta(conn, m: dict, c: dict, papel: str, v: dict | None, a: dict | None) -> tuple[list[dict], list[dict]]:
    """As partes da carta `a`. A versao que ja' saiu fica com o que levou, mesmo o PDF de outra versao da planilha."""
    from app import planilha_envio
    if a is not None and v is not None and v["versao"] <= planilha_envio._ultima_enviada(conn, m):
        levou = _partes(conn, m, c, papel, v, outra_planilha=True)
        if a["base_sha256"] == _base(v["id"], levou[0]):
            return levou
    return _partes(conn, m, c, papel, v)


def _base(planilha_id: int, partes: list[dict]) -> str:
    """O que entrou no PDF montado alem da carta: a versao da planilha e o conteudo de cada parte, na ordem."""
    return arquivos.sha_de(json.dumps([planilha_id, [p["sha256"] for p in partes]]).encode())


def _desatualizada(conn, m: dict, c: dict, v: dict, a: dict) -> bool:
    """A carta montada deixou de bater com o que entra nela (Q7): a planilha foi revisada, o PDF dela foi trocado ou um
    documento "vai no oficio" entrou ou saiu. O assinado dela deixa de valer."""
    if a["origem"] != "montada":
        return a["planilha_id"] != v["id"]
    return a["planilha_id"] != v["id"] or a["base_sha256"] != _base(v["id"], _partes_da_carta(conn, m, c, a["papel"], v, a)[0])


TETO_TEXTO = {"referencia": TETO_REFERENCIA, "assunto": TETO_LINHA, "vocativo": TETO_LINHA, "corpo": TETO_CORPO}


def _texto_conferido(dados: dict) -> dict:
    """O texto que a pessoa conferiu, limpo; recusa o que falta (a rota ja' limita tamanhos)."""
    destinatario = [x.strip() for x in dados.get("destinatario") or [] if x.strip()]
    if not destinatario:
        raise ValueError("Informe o destinatário da carta")
    texto = {"destinatario": destinatario, "ac": [x.strip() for x in dados.get("ac") or [] if x.strip()]}
    for k in TETO_TEXTO:
        v = (dados.get(k) or "").strip()
        if not v:
            raise ValueError(f"Informe {'o' if k != 'referencia' else 'a'} {k} da carta")
        texto[k] = v
    return texto


def montar(conn, usuario_id: int, medicao_id: int, papel: str, dados: dict, hoje: datetime.date | None = None) -> dict:
    """"Montar PDF" (Q-fluxo de 06/12/2026): a carta com o texto conferido e a ancora da diretoria na linha da
    assinatura, o PDF da planilha com a ancora em cada pagina que traz o nome impresso da diretoria (`diretoria` de
    `cartas.yaml`) e os documentos "vai no oficio". Cada montagem e' uma linha nova: a anterior e o assinado dela ficam
    no historico, e a carta vigente passa a ser esta, sem assinado."""
    from app import ancoras_docusign, leitura_pdf, pdfs
    hoje = hoje or tempo.hoje_local()
    m, c, v = _editavel(conn, medicao_id)
    texto = _texto_conferido(dados)
    partes, faltam = _partes(conn, m, c, papel, v)
    nome = (carta.config(conn).get("diretoria") or "").strip()
    conteudos = [arquivos.caminho_seguro(p["arquivo"]).read_bytes() for p in partes]
    pdf_carta, canon, data = _pdf_carta(conn, m, c, papel, {**dados, **texto}, hoje,
                                        ancora=ancoras_docusign.PAPEIS["diretoria"][1], junto=conteudos)
    paginas_carta = pdfs.paginas(pdf_carta)
    conteudos.insert(0, pdf_carta)
    try:
        r = ancoras_docusign.com_limite(conteudos, {"diretoria": nome} if nome else {},
                                        desmarcar=range(1, paginas_carta + 1), diario=False)
    except leitura_pdf.TextoInadequado as e:
        raise ValueError(str(e)) from None
    except ValueError as e:
        raise ValueError(f"Um dos PDFs que entram na carta não pôde ser lido. {e}") from None
    pdf = r["pdf"]
    rel, sha = arquivos.gravar_bytes("planilhas", pdf, "pdf")
    ancoradas = [p["pagina"] for p in r["paginas"] if p["papeis"]]
    # o nome da diretoria impresso fora de uma linha que o leitor reconhece (cargo, CREA ou outro nome ao lado): a pagina
    # vai ao DocuSign sem o campo, e a tela e a janela de envio dizem qual e'
    sem_campo = [p["pagina"] for p in r["paginas"]
                 if p["pagina"] > paginas_carta and "diretoria" in p["impressos"] and not p["papeis"]]
    # o A/C que o cadastro sugeria quando a janela abriu (ela o devolve): o cadastro pode ter mudado ate' o clique, e o
    # nome que ja' estava nela nao e' escolha da pessoa
    sugerido = dados.get("ac_sugerido")
    guardar = {**texto, "ac_sugerido": sugerido if sugerido is not None
               else _ac_do_cadastro(conn, c, cadastro_da_medicao(conn, m, c), hoje),
               "sem_campo": sem_campo,
               "levou": [p["sha256"] for p in partes]}      # o complemento so' leva o que nenhuma carta enviada levou
    with db.mutacao(conn):
        _, _, agora = _editavel(conn, medicao_id)
        if agora["id"] != v["id"]:
            raise ValueError(MONTE_DE_NOVO)
        cid = conn.execute(
            "INSERT INTO medicao_cartas (medicao_id, papel, origem, planilha_id, numero_oficio, data, texto, "
            "base_sha256, montado_arquivo, montado_sha256, montado_paginas, usuario_id) "
            "VALUES (?,?,'montada',?,?,?,?,?,?,?,?,?)",
            (medicao_id, papel, v["id"], canon, data.isoformat(), json.dumps(guardar, ensure_ascii=False),
             _base(v["id"], partes), rel, sha, len(r["paginas"]), usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.carta_montada", "medicao", medicao_id, None, {
            "carta_id": cid, "papel": papel, "numero_oficio": canon, "data": data.isoformat(), "sha256": sha,
            "paginas": len(r["paginas"]), "paginas_com_ancora": len(ancoradas) + paginas_carta,
            "paginas_sem_campo": sem_campo,
            "faltam": [x["rotulo"] for x in faltam]})
    return {"carta_id": cid, "numero_oficio": canon, "paginas": len(r["paginas"]), "faltam": faltam,
            "usos": _usos(conn, canon, medicao_id, papel)}


def _sem_campo(a: dict) -> str | None:
    """As paginas da carta com o nome da diretoria impresso e sem o campo de assinatura, menos as que voltaram do
    DocuSign assinadas (o campo posto a' mao)."""
    paginas = json.loads(a["texto"] or "{}").get("sem_campo") or []
    conferida = json.loads(a["conferencia"] or "{}") if a["assinado_arquivo"] else {}
    voltou = conferida.get("situacao") == "terminou"
    if voltou:
        paginas = conferida.get("sem_campo", paginas)
    if not paginas:
        return None
    return (f"{assinatura._paginas(paginas)} com o nome da diretoria e sem "
            + ("a assinatura: se ela assina ali, ponha o campo no DocuSign e assine de novo" if voltou else
               "o campo de assinatura: se ela assina ali, ponha o campo no DocuSign"))


def _letra(a: dict) -> str | None:
    """Os simbolos do texto conferido que a letra da carta nao desenha."""
    t = json.loads(a["texto"] or "{}")
    return carta.aviso_sem_desenho([*t.get("destinatario", []), *t.get("ac", []), *(t.get(k) for k in TETO_TEXTO)])


def receber_assinado(conn, usuario_id: int, medicao_id: int, papel: str, pdf: bytes) -> tuple[int, str]:
    """O PDF montado de volta do DocuSign. Trocar o assinado e' anexar de novo. Grava a marca de uma conferencia nova
    (parte C): devolve (carta_id, rodada), e quem chama a dispara depois do commit (`conferencia_cartas.disparar`)."""
    m, _, v = _editavel(conn, medicao_id)
    a = _montada_da_vez(conn, m, v, papel)
    if a is None:
        raise ValueError("Monte a carta antes de anexar a assinada")
    rel, sha = arquivos.gravar_bytes("planilhas", pdf, "pdf")
    with db.mutacao(conn):
        m, _, v = _editavel(conn, medicao_id)
        agora = _montada_da_vez(conn, m, v, papel)      # de novo sob o lock: a versao pode ter saido no meio
        if agora is None or agora["id"] != a["id"]:
            raise ValueError(CARTA_REMONTADA)
        marca, rodada = conferencia_cartas.marca(usuario_id)
        conn.execute("UPDATE medicao_cartas SET assinado_arquivo=?, assinado_sha256=?, assinado_em=datetime('now'), "
                     "assinado_por=?, conferencia=? WHERE id=?", (rel, sha, usuario_id, marca, a["id"]))
        auditoria.registrar(conn, usuario_id, "medicao.carta_assinada", "medicao", medicao_id,
                            {"sha256": agora["assinado_sha256"]} if agora["assinado_sha256"] else None,
                            {"carta_id": a["id"], "papel": papel, "sha256": sha})
    return a["id"], rodada


def anexar_pronta(conn, usuario_id: int, medicao_id: int, pdf: bytes) -> tuple[int, str]:
    """Q14: no contrato sem texto cadastrado, a carta pronta e assinada se anexa no passo (a abertura deixou de
    pedi-la). Vale para a versao vigente da planilha. Devolve (carta_id, rodada) da conferencia, como
    `receber_assinado`."""
    m, c, _ = _editavel(conn, medicao_id)
    if cadastro_da_medicao(conn, m, c) is not None:
        raise ValueError("Esta obra tem o texto da carta cadastrado: monte a carta no sistema")
    if not tem_carta(conn, m):
        raise ValueError(f"{medicoes.titulo(m)} não tem carta própria")
    rel, sha = arquivos.gravar_bytes("planilhas", pdf, "pdf")
    with db.mutacao(conn):
        _, _, v = _editavel(conn, medicao_id)
        marca, rodada = conferencia_cartas.marca(usuario_id)
        cid = conn.execute(
            "INSERT INTO medicao_cartas (medicao_id, papel, origem, planilha_id, assinado_arquivo, assinado_sha256, "
            "assinado_em, assinado_por, conferencia, usuario_id) "
            "VALUES (?,'medicao','pronta',?,?,?,datetime('now'),?,?,?)",
            (medicao_id, v["id"], rel, sha, usuario_id, marca, usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.carta_pronta", "medicao", medicao_id, None,
                            {"carta_id": cid, "sha256": sha, "planilha_id": v["id"]})
    return cid, rodada


def conferir_de_novo(conn, usuario_id: int, medicao_id: int, carta_id: int) -> str:
    """"Tentar novamente" (parte C): so' na carta vigente (a montada atual do papel, ou a pronta mais nova da versao
    vigente) de medicao que ainda se edita. Devolve a rodada a disparar."""
    with db.mutacao(conn):
        _, _, v = _editavel(conn, medicao_id)
        a = carta_da_medicao(conn, medicao_id, carta_id)
        if a is None:
            raise LookupError("Carta assinada não encontrada")
        if a["origem"] == "montada":
            vigente = _montada_da_vez(conn, _contexto(conn, medicao_id)[0], v, a["papel"])
        else:
            vigente = conn.execute("SELECT * FROM medicao_cartas WHERE medicao_id=? AND origem='pronta' AND planilha_id=? "
                                   "ORDER BY id DESC LIMIT 1", (medicao_id, v["id"])).fetchone()
        if vigente is None or vigente["id"] != carta_id:
            raise ValueError("Esta carta não é mais a vigente: confira a carta de agora")
        return conferencia_cartas.tentar_de_novo(conn, usuario_id, medicao_id, carta_id)


# --- parte B: o que vai no e-mail ---------------------------------------------------------------------------

def _montadas(conn, m: dict, v: dict) -> bool:
    """A medicao segue o caminho das cartas montadas: contrato com texto e, se a versao trouxe a carta assinada (a
    abertura de antes da parte B e a revisao registrada antes da parte D da #954), alguma carta montada sobre esta
    versao. A versao sem carta (a revisao de agora, a recebida na resposta do orgao) e' sempre deste caminho."""
    if not tem_carta(conn, m):
        return False
    c = conn.execute("SELECT carta_medicao FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()
    if not c or cadastro_da_medicao(conn, m, dict(c)) is None:
        return False
    return v["arquivo"] is None or conn.execute(
        "SELECT 1 FROM medicao_cartas WHERE medicao_id=? AND planilha_id=? AND origem='montada' LIMIT 1",
        (m["id"], v["id"])).fetchone() is not None


def do_envio(conn, m: dict, v: dict) -> dict:
    """As cartas que vao no e-mail da planilha/carta: `cartas` [{papel, rotulo, numero_oficio (None: digitado no
    envio), arquivo, sha256}], `pendencias` (pedem justificativa, nao travam: Q7) e `recusa` (sem carta nenhuma, o
    e-mail nao sai)."""
    v = _como_saiu(conn, v)
    if not _montadas(conn, m, v):
        papel = "reajuste" if m["tipo"] == "reajuste" else "medicao"     # #966: a carta pronta do reajuste atrasado
        if v["arquivo"]:
            return {"cartas": [{"papel": papel, "rotulo": ROTULO[papel], "numero_oficio": None,
                                "arquivo": v["arquivo"], "sha256": v["sha256"]}], "pendencias": [], "recusa": None}
        pronta = conn.execute("SELECT * FROM medicao_cartas WHERE medicao_id=? AND origem='pronta' AND planilha_id=? "
                              "ORDER BY id DESC LIMIT 1", (m["id"], v["id"])).fetchone()
        if pronta is None:
            return {"cartas": [], "pendencias": [], "recusa": f"A versão {v['versao']} não tem a carta assinada: "
                                                              "anexe a carta assinada"}
        return {"cartas": [{"papel": papel, "rotulo": ROTULO[papel], "numero_oficio": None,
                            "arquivo": pronta["assinado_arquivo"], "sha256": pronta["assinado_sha256"]}],
                "pendencias": conferencia_cartas.pendencias(dict(pronta), ROTULO[papel]), "recusa": None}
    c = dict(conn.execute("SELECT * FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone())
    cadastro = cadastro_da_medicao(conn, m, c)
    vao = papeis_da_medicao(conn, m, cadastro)
    # issue #956: o e-mail da planilha/carta nao junta o que o cadastro manda separar (o cadastro ja' recusa o jeito no
    # orgao que recebe a planilha; aqui fica a trava do que foi aplicado antes)
    if cadastro["reajuste"] == "email_separado" and len(vao) > 1:
        return {"cartas": [], "pendencias": [], "recusa": EMAIL_SEPARADO}
    cartas, pend = [], []
    for papel in vao:
        a = _montada_da_vez(conn, m, v, papel)
        rotulo = ROTULO[papel]
        if a is None:
            return {"cartas": [], "pendencias": [], "recusa": f"Monte a {rotulo[0].lower()}{rotulo[1:]}"}
        cartas.append({"papel": papel, "rotulo": rotulo, "numero_oficio": a["numero_oficio"],
                       "arquivo": a["assinado_arquivo"] or a["montado_arquivo"],
                       "sha256": a["assinado_sha256"] or a["montado_sha256"]})
        desat = _desatualizada(conn, m, c, v, a)
        periodos, texto = _periodos(conn, m), json.loads(a["texto"])
        if desat:
            pend.append({"codigo": "carta_desatualizada", "mensagem": DESATUALIZADA.format(rotulo=rotulo)})
        elif velho := next((x for k in TETO_TEXTO if (x := _periodo_de_antes(texto[k], periodos))), None):
            pend.append({"codigo": "carta_periodo", "mensagem": OUTRO_PERIODO.format(
                rotulo=rotulo, velho=" ".join(velho[0].split()), agora=periodos[0])})
        hoje = tempo.hoje_local()
        if ac_mudou := (_ac_mudou(conn, m, c, v, a, _ac_do_cadastro(conn, c, cadastro, hoje))
                        or _ac_de_antes(conn, m, c, v, cadastro, papel, texto["ac"], hoje)):
            pend.append({"codigo": "carta_ac", "mensagem": ac_mudou})
        if not a["assinado_arquivo"]:
            pend.append({"codigo": "carta_sem_assinatura", "mensagem": SEM_ASSINATURA.format(rotulo=rotulo)})
        pend += conferencia_cartas.pendencias(dict(a), rotulo, desat)
        if not desat and (sem_campo := _sem_campo(a)):
            pend.append({"codigo": "carta_sem_campo", "mensagem": f"{rotulo}: {sem_campo}"})
        if letra := _letra(a):
            pend.append({"codigo": "carta_letra", "mensagem": f"{rotulo}: {letra}"})
        partes, faltam = _partes_da_carta(conn, m, c, papel, v, a)
        for x in faltam:
            if x["exigido"]:
                pend.append({"codigo": "carta_falta", "mensagem": f"{rotulo} sem {_no_meio(x['rotulo'])}"})
        mudou = _planilha_mudou_em(conn, v)
        pend += [{"codigo": "carta_documento_antigo", "mensagem": DOCUMENTO_ANTIGO.format(rotulo=rotulo,
                                                                                         documento=x["rotulo"])}
                 for x in partes if x.get("criado_em") and x["criado_em"] < mudou]
    if len(cartas) > 1 and len({x["numero_oficio"] for x in cartas}) == 1:
        pend.append({"codigo": "oficio_repetido", "mensagem": MESMO_NUMERO.format(
            numero=oficios.na_carta(cartas[0]["numero_oficio"]))})
    return {"cartas": cartas, "pendencias": pend, "recusa": None}


# --- parte B: o que a tela mostra -----------------------------------------------------------------------------

def _resumo(a: dict | None, desatualizada: bool, ac_mudou: str | None = None, saiu: bool = False) -> dict | None:
    """`saiu`: a carta de versao que ja' foi ao orgao. Ela nao se monta mais, e o aviso que manda monta-la nao aparece."""
    if a is None:
        return None
    return {"id": a["id"], "origem": a["origem"], "numero_oficio": a["numero_oficio"],
            "na_carta": oficios.na_carta(a["numero_oficio"]) if a["numero_oficio"] else None, "data": a["data"],
            "paginas": a["montado_paginas"], "montada_em": tempo.iso_utc(a["criado_em"]),
            "assinada": bool(a["assinado_arquivo"]),
            "assinada_em": tempo.iso_utc(a["assinado_em"]) if a["assinado_em"] else None,
            "conferencia": conferencia_cartas.ler(a["conferencia"]) if a["assinado_arquivo"] else None,
            "sem_campo": None if desatualizada or a["origem"] != "montada" else _sem_campo(a),
            "letra": _letra(a) if a["origem"] == "montada" and not saiu else None,
            "ac_mudou": ac_mudou, "desatualizada": desatualizada}


def estado(conn, medicao_id: int, hoje: datetime.date | None = None) -> dict:
    """O bloco "Cartas" do passo: cada carta com o texto a conferir (o da ultima montagem desta medicao; sem ela, o
    sugerido pelo cadastro), o numero (o da montagem, ou o seguinte ao da primeira carta), a situacao e o que falta no
    PDF; os arquivos da planilha; e, no contrato sem texto, a carta pronta anexada."""
    from app import planilha_envio
    hoje = hoje or tempo.hoje_local()
    m, c = _contexto(conn, medicao_id)
    v = _como_saiu(conn, planilha_envio._vigente(conn, medicao_id))
    s = sugeridas(conn, medicao_id, hoje)
    arqs = arquivos_da_planilha(conn, medicao_id)
    lista_arquivos = [{"tipo": t, "rotulo": ARQUIVOS[t][0], "ext": ARQUIVOS[t][1],
                       "atual": ({k: arqs[t][k] for k in ("id", "nome", "tamanho", "usuario")}
                                 | {"criado_em": tempo.iso_utc(arqs[t]["criado_em"]),
                                    "desatualizado": v is not None and arqs[t]["planilha_id"] != v["id"]
                                    and (ARQUIVOS[t][1] != "pdf" or _de_outra_planilha(conn, v, arqs[t]))})
                       if t in arqs else None}
                      for t in arquivos_pedidos(conn, m, c)]
    cartas, primeiro, anterior = [], None, None
    saiu = v is not None and v["versao"] <= planilha_envio._ultima_enviada(conn, m)
    cadastro = cadastro_da_medicao(conn, m, c)
    do_cadastro = _ac_do_cadastro(conn, c, cadastro, hoje) if s["cartas"] else []
    for sug in s["cartas"]:
        ultima = _atual(conn, medicao_id, sug["papel"])
        ultima = ultima if ultima and ultima["origem"] == "montada" else None
        # #954 (parte D): a carta de uma versao ja' enviada nao e' a da revisao (sem numero nem situacao), mas o texto
        # conferido dela e' o ponto de partida da carta da revisao
        a = ultima if ultima and not (v and _ja_saiu(conn, m, v, ultima)) else None
        texto = {k: sug[k] for k in TETO_TEXTO | {"destinatario": 0, "ac": 0}}
        if ultima:
            de_antes = _com_o_periodo_da_versao(json.loads(ultima["texto"]), _periodos(conn, m))
            fiscal_mudou = not _ac_ainda_vale(conn, c, de_antes, do_cadastro)
            do_sistema = {*(("ac", "vocativo") if fiscal_mudou else ()),
                          *(("vocativo",) if _vocativo_era_o_sugerido(conn, c, ultima, _campos(conn, c, m)) else ())}
            texto = {k: sug[k] if k in do_sistema else de_antes[k] for k in texto}
        if ultima is None and anterior:     # Q11: a carta do reajuste herda o destinatario e o A/C da carta da medicao
            texto.update({k: anterior[k] for k in ("destinatario", "ac")})
        anterior = anterior or (texto if ultima else None)
        numero = a["numero_oficio"] if a else (seguinte(primeiro) if primeiro else None)
        desat = bool(a and v and _desatualizada(conn, m, c, v, a))
        cartas.append({"papel": sug["papel"], "rotulo": sug["rotulo"], "data": hoje.isoformat(), **texto,
                       "ac_sugerido": do_cadastro,
                       "ac_aviso": _ac_de_antes(conn, m, c, v, cadastro, sug["papel"], texto["ac"], hoje),
                       "numero_oficio": numero, "na_carta": oficios.na_carta(numero) if numero else None,
                       "montada": _resumo(a, desat, _ac_mudou(conn, m, c, v, a, do_cadastro) if a and v else None, saiu),
                       "faltam": _partes_da_carta(conn, m, c, sug["papel"], v, a)[1]})
        primeiro = primeiro or numero
    pronta = None
    if not s["cadastrado"] and v is not None and tem_carta(conn, m):
        r = conn.execute("SELECT mc.* FROM medicao_cartas mc JOIN medicao_planilhas p ON p.id=mc.planilha_id WHERE mc.medicao_id=? "
                         "AND mc.origem='pronta' AND p.versao NOT IN (SELECT value FROM json_each(?)) ORDER BY mc.id DESC LIMIT 1",
                         (medicao_id, _descartadas(conn, medicao_id))).fetchone()
        pronta = _resumo(dict(r), dict(r)["planilha_id"] != v["id"]) if r else None
    return {**{k: s[k] for k in ("medicao_id", "cadastrado", "aviso", "reajuste")},
            "com_reajuste": s.get("com_reajuste", False), "cartas": cartas, "arquivos": lista_arquivos,
            "pronta": pronta, "carta_da_versao": bool(v and v["arquivo"]),
            # o passo "Planilha e carta" existe (a carta vai ao orgao): fora dele a tela nao mostra o bloco
            "com_envio": 1 in medicoes.passos_das_medicoes(conn)(m)}


def numero(conn, medicao_id: int, digitado: str, data: datetime.date | None = None, papel: str | None = None) -> dict:
    """O numero digitado como sai na carta e onde mais ele ja' foi usado (aviso, nao trava). O ano e' o da data da
    carta."""
    return numeros(conn, medicao_id, digitado, 1, data, papel)[0]

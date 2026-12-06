"""Carta da medicao escrita pelo sistema, com o texto fixo de cada contrato (issue #953, peca 3 da #950).

O levantamento das cartas reais (42 cartas, 05/10 a 04/12/2026) mostrou que o texto e' do CONTRATO, nao do orgao: num
mesmo orgao ha' obras com textos diferentes e com jeitos diferentes de mandar o reajuste. Por isso o cadastro do
contrato ganha `carta_medicao` (migracao 110), e a pessoa nao escolhe o que a carta leva: o sistema decide pelo
cadastro e por a medicao ter ou nao o reajuste de mesmo nº (decisao do dono de 06/12/2026).

O jeito de o reajuste ir (`reajuste` do cadastro):
- `junto`: uma carta so', com o texto `medicao_reajuste`;
- `carta_separada`: duas cartas, de numeros seguidos, no mesmo e-mail;
- `email_separado`: duas cartas, cada uma no seu e-mail (o envio em dois e-mails e' da peca 6, #956);
- `sem_carta`: o reajuste nao tem carta; sai so' a de medicao.
A medicao sem reajuste leva sempre so' a carta de medicao.

Mudam a cada carta o numero (digitado: o contador e' da empresa e vive fora do sistema), a data, o nº da medicao e o
periodo. O resto vem do cadastro, e a pessoa confere e pode editar antes do PDF. O desenho e' um so', o de `carta.gerar`
(o das cartas de pleito): muda por contrato o texto, nao a posicao dos blocos.

Aqui ficam a regra do cadastro (`normalizar`, usada por `cadastro_arquivos`), a decisao de quais cartas a medicao tem,
a carta sugerida e o PDF dela. Guardar a carta, montar o PDF com a planilha e as ancoras e receber o assinado sao da
segunda parte da #953.
"""
import datetime
import json
import string

from app import carta, medicao_planilhas, medicoes, oficios, tempo

MODOS = ("junto", "carta_separada", "email_separado", "sem_carta")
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
    return dict(r) if r else None


# --- a carta sugerida --------------------------------------------------------------------------------

def _br(iso: str | None) -> str:
    return datetime.date.fromisoformat(iso).strftime("%d/%m/%Y") if iso else ""


def _campos(conn, c: dict, m: dict) -> dict:
    from app import pleitos      # import local: pleitos puxa o envio inteiro
    em = carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}
    periodo = f"{_br(m.get('periodo_inicio'))} a {_br(m.get('periodo_fim'))}" if m.get("periodo_inicio") and m.get(
        "periodo_fim") else ""
    return {"numero": f"{m['numero']}ª", "numero_2": f"{m['numero']:02d}ª",
            "numero_extenso": carta.ordinal_extenso(m["numero"]), "periodo": periodo,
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


def seguinte(canon: str) -> str:
    """O numero logo depois de `canon` ("CT-404-LT-2026" -> "CT-405-LT-2026"): a sugestao para a segunda carta do
    mesmo envio. O contador e' da empresa: e' sugestao, a pessoa confere."""
    partes = canon.split("-")
    partes[1] = f"{int(partes[1]) + 1:03d}"
    return "-".join(partes)


def numeros(conn, medicao_id: int, digitado: str, quantas: int, hoje: datetime.date | None = None) -> list[dict]:
    """O numero de cada carta a partir do que a pessoa digitou para a primeira: o canonico, como sai na carta e os
    outros documentos que ja' o usam (aviso, nao trava)."""
    hoje = hoje or tempo.hoje_local()
    _, c = _contexto(conn, medicao_id)
    canon, out = oficios.canonico(digitado, _sigla(conn, c), hoje.year), []
    for _ in range(quantas):
        out.append({"numero_oficio": canon, "na_carta": oficios.na_carta(canon),
                    "usos": oficios.usos(conn, canon, ignorar=("medicao", medicao_id))})
        canon = seguinte(canon)
    return out


def _destinatario_e_ac(conn, c: dict, cadastro: dict, hoje: datetime.date) -> tuple[list[str], list[str], str]:
    """Destinatario, "A/C" e vocativo: o do cadastro do contrato; sem ele, o do orgao e o fiscal vigente (como na carta
    de pleito)."""
    from app import pleitos
    _, regras, o = pleitos._orgao(conn, c) if c.get("orgao_id") else (None, {}, {"nome": c.get("orgao") or ""})
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    ac = cadastro.get("ac")
    if ac is None:
        ac = []
        if f and (f["nome"] or f["email"]):
            ac = [f"A/C: {f['nome'] or f['email']}", *[x for x in (f.get("cargo"), f.get("portaria")) if x]]
    vocativo = cadastro.get("vocativo") or {"Senhor": "Prezado Senhor,", "Senhora": "Prezada Senhora,"}.get(
        (f or {}).get("tratamento"), "Prezados Senhores,")
    return cadastro.get("destinatario") or regras.get("carta_destinatario") or [o["nome"]], ac, vocativo


def sugeridas(conn, medicao_id: int, hoje: datetime.date | None = None) -> dict:
    """As cartas da medicao como o cadastro as escreve, para a pessoa conferir e editar. Sem texto cadastrado,
    `cadastrado` e' False e `aviso` diz por que: o passo segue pedindo a carta pronta e assinada."""
    hoje = hoje or tempo.hoje_local()
    m, c = _contexto(conn, medicao_id)
    cadastro = do_contrato(c)
    if m["tipo"] not in COM_CARTA:      # a de reajuste vai na carta da execucao; as outras nao tem carta propria
        return {"medicao_id": medicao_id, "cadastrado": cadastro is not None, "aviso": None, "reajuste": None,
                "com_reajuste": False, "cartas": []}
    if cadastro is None:
        return {"medicao_id": medicao_id, "cadastrado": False, "aviso": SEM_TEXTO, "reajuste": None, "cartas": []}
    com_reajuste = reajuste_da_medicao(conn, m) is not None
    campos = _campos(conn, c, m)
    destinatario, ac, vocativo = _destinatario_e_ac(conn, c, cadastro, hoje)
    vocativo = carta.preencher(vocativo, campos)
    referencia = carta.preencher(cadastro.get("referencia") or (
        REFERENCIA_PADRAO if campos["objeto"] else REFERENCIA_PADRAO.split(" – ")[0]), campos)
    cartas = []
    for papel in papeis(cadastro, com_reajuste):
        t = cadastro["textos"][papel]
        cartas.append({"papel": papel, "rotulo": ROTULO[papel], "data": hoje.isoformat(),
                       "destinatario": destinatario, "ac": ac, "referencia": referencia,
                       "assunto": carta.preencher(t["assunto"], campos), "vocativo": vocativo,
                       "corpo": carta.preencher(t["corpo"], campos)})
    return {"medicao_id": medicao_id, "cadastrado": True, "aviso": None, "reajuste": cadastro["reajuste"],
            "com_reajuste": com_reajuste, "cartas": cartas}


# --- o PDF ---------------------------------------------------------------------------------------------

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


def gerar(conn, medicao_id: int, papel: str, dados: dict, hoje: datetime.date | None = None) -> bytes:
    """O PDF de uma carta com o que a pessoa conferiu: `numero_oficio` (digitado), `data` (ISO; sem ela, hoje),
    `destinatario`, `ac`, `referencia`, `assunto`, `vocativo` e `corpo`. O papel tem de ser um dos da medicao."""
    hoje = hoje or tempo.hoje_local()
    m, c = _contexto(conn, medicao_id)
    cadastro = do_contrato(c)
    if cadastro is None:
        raise ValueError(SEM_TEXTO)
    if m["tipo"] not in COM_CARTA or papel not in papeis(cadastro, reajuste_da_medicao(conn, m) is not None):
        raise ValueError(f"{medicoes.titulo(m)} não tem esta carta")
    data = datetime.date.fromisoformat(dados["data"]) if dados.get("data") else hoje
    canon = oficios.canonico(dados.get("numero_oficio") or "", _sigla(conn, c), data.year)
    local, assinatura = _local(conn, c, _campos(conn, c, m))
    return carta.gerar(carta.Carta(
        numero=oficios.na_carta(canon), local_data=f"{local}, {carta.data_extenso(data)}.",
        destinatario=dados["destinatario"], ac=dados.get("ac") or [], referencia=dados["referencia"],
        assunto=dados["assunto"], vocativo=dados["vocativo"], corpo=dados["corpo"], assinatura=assinatura,
        emitente=carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}))

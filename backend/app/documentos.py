"""Documentos de protocolo (spec 2026-09-21 §9, bloco 4).

Duas gavetas. CERTIDAO tem validade e e' da empresa: tabela `certidoes`, historico append-only de
`certidoes.py`, que continua sendo a unica fonte de "o que valia na data". REGULARIDADE MENSAL e'
por competencia e por empresa: tabela `regularidades`, o PDF que o DP monta (folha, SEFIP/eSocial,
INSS), anexado uma vez e usado em todos os protocolos do mes.

O que e' EXIGIDO vem do cadastro: lista do orgao por natureza (medicao/projeto ou reajuste),
excecao do contrato, e em obra de consorcio as certidoes do consorcio e de cada consorciada.
"""
import calendar
import datetime
import io
import json
import re
import sqlite3
import unicodedata
import zipfile
from pathlib import Path

from app import nome_obra
from app import (arquivos, auditoria, certidoes, contratos, db, entidades, feriados, garantias, leitura_certidao,
                 leitura_pdf, tempo, texto)

TIPOS = leitura_certidao.TIPOS
TIPOS_ZIP = ("federal", "fgts", "trabalhista", "estadual", "municipal", "municipal_vg")    # D7 (09/10/2026): falencia fora
REGULARIDADE = "regularidade"
ROTULO = {"federal": "federal", "fgts": "FGTS", "trabalhista": "trabalhista", "estadual": "estadual",
          "municipal": "municipal", "municipal_vg": "municipal de Várzea Grande", "falencia": "falência"}
VALIDADE_CURTA_DIAS = 31          # FGTS e municipal: ~30 dias de validade
LIMIAR_CURTA, LIMIAR_LONGA = 7, 15
DIA_REGULARIDADE = 10
# A-19 e gate Sol S5 (10/10/2026): teto da validade por tipo. Vem dos prazos REAIS das 54 certidoes de producao (lidas
# do PDF) em 10/10/2026 -- federal e CNDT 180, estadual sempre 59, municipal 30 a 90, FGTS 29, falencia 42-43 (dias
# uteis) -- com folga de poucos dias por tipo. Vale para a digitada e para a lida (S6, OCR que troca o ano).
VALIDADE_MAXIMA_DIAS = {"federal": 185, "trabalhista": 185, "estadual": 65, "municipal": 95, "municipal_vg": 95, "fgts": 35, "falencia": 60}
_COMPETENCIA = re.compile(r"^[0-9]{4}-(0[1-9]|1[0-2])$")  # A-14 (10/10/2026): \d casa digito arabe-indico


def _d(iso: str) -> datetime.date:
    return datetime.date.fromisoformat(iso)


def _br(iso: str) -> str:
    return _d(iso).strftime("%d/%m/%Y")


def _mes_br(mes: str) -> str:
    return f"{mes[5:7]}/{mes[:4]}"


def _nome(e: dict) -> str:
    return e.get("nome_curto") or e["nome"]


def limiar(cert: dict) -> int:
    """7 dias para a certidao de ate 31 dias de validade (FGTS, municipal), 15 para as demais."""
    total = (_d(cert["validade"]) - _d(cert["emissao"])).days
    return LIMIAR_CURTA if total <= VALIDADE_CURTA_DIAS else LIMIAR_LONGA


def tipo_por_chave(conn: sqlite3.Connection, chave: str) -> dict:
    r = conn.execute("SELECT * FROM certidao_tipos WHERE chave=?", (chave,)).fetchone()
    if r is None:
        raise ValueError(f"Tipo de certidão sem cadastro: {chave}")
    return dict(r)


# --- exigencia --------------------------------------------------------------------------------

def exigidos(conn: sqlite3.Connection, contrato_id: int, natureza: str) -> dict:
    """{'entidades': [ids], 'tipos': [linhas de certidao_tipos], 'regularidade': entidade | None}.

    Precedencia: excecao do contrato > lista do orgao > (contrato SEM orgao) tipos
    `aplicavel_por_padrao`, o comportamento de antes do cadastro versionado, que os contratos da tela
    antiga e os testes ainda usam. Projeto segue a lista da medicao.

    A regularidade mensal e' da Lotufo, salvo quando a entidade do contrato tem folha propria
    (`regularidade_propria`, o Complexo Leblon): ai' e' a dela.
    """
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None:
        raise ValueError(f"Contrato {contrato_id} não encontrado")
    chave = "reajuste" if natureza == "reajuste" else "medicao"
    lista = None
    if c["documentos"]:
        lista = json.loads(c["documentos"]).get(chave)
    if lista is None and c["orgao_id"] is not None:
        o = conn.execute("SELECT regras FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
        lista = json.loads(o["regras"]).get(f"documentos_{chave}") if o else None
    if lista is None:
        tipos = [dict(r) for r in conn.execute(
            "SELECT * FROM certidao_tipos WHERE aplicavel_por_padrao=1 ORDER BY id")]
        lista = []
    else:
        tipos = [tipo_por_chave(conn, k) for k in lista if k in TIPOS]
    ent = contratos.entidade_de(c)
    ents = [ent] + [r[0] for r in conn.execute(
        "SELECT consorciada_id FROM entidade_consorciadas WHERE consorcio_id=? ORDER BY consorciada_id", (ent,))]
    propria = conn.execute("SELECT regularidade_propria FROM entidades WHERE id=?", (ent,)).fetchone()
    if propria and propria[0]:
        dona = ent
    else:
        lotufo = conn.execute("SELECT id FROM entidades WHERE papel='lotufo' ORDER BY id LIMIT 1").fetchone()
        dona = lotufo[0] if lotufo else None
    return {"entidades": ents, "tipos": tipos, "regularidade": dona if REGULARIDADE in lista else None}


def _exigidos_ativos(conn) -> tuple[dict[int, dict[int, dict]], dict[int, int], set[int], dict[int, list[int]]]:
    """Uniao das exigencias dos contratos ATIVOS, nas duas naturezas.
    -> ({entidade: {tipo_id: tipo}}, {entidade: primeiro contrato}, {entidades com regularidade exigida},
        {entidade: todos os contratos que a exigem})"""
    cert: dict[int, dict[int, dict]] = {}
    contrato_de: dict[int, int] = {}
    regs: set[int] = set()
    obras_de: dict[int, list[int]] = {}

    def exige(e: int, cid: int):
        contrato_de.setdefault(e, cid)
        if cid not in obras_de.setdefault(e, []):
            obras_de[e].append(cid)

    for r in conn.execute("SELECT id FROM contratos WHERE estado='ativo' ORDER BY id").fetchall():
        for natureza in ("execucao", "reajuste"):
            ex = exigidos(conn, r["id"], natureza)
            if ex["tipos"]:
                for e in ex["entidades"]:
                    exige(e, r["id"])
                    cert.setdefault(e, {}).update({t["id"]: t for t in ex["tipos"]})
            # A regularidade vale por si: orgao que so' a exige tambem gera aviso (gate Sol, achado 5).
            if ex["regularidade"]:
                regs.add(ex["regularidade"])
                exige(ex["regularidade"], r["id"])
    return cert, contrato_de, regs, obras_de


# --- situacao ---------------------------------------------------------------------------------

def situacao(conn: sqlite3.Connection, entidade_id: int, tipo: dict, hoje: datetime.date,
             vencida_mais_recente: bool = False) -> dict:
    """`vencida_mais_recente` (issue #956): sem a vigente, a vencida de maior validade (a que vai no envio da nota), e
    nao a ultima arquivada (`certidoes.ultima_emissao`)."""
    v = certidoes.vigente(conn, entidade_id, tipo["id"], na_data=hoje.isoformat())
    if v:
        dias = (_d(v["validade"]) - hoje).days
        return {"situacao": "vencendo" if dias <= limiar(v) else "ok", "dias": dias, "certidao": v}
    if certidoes.nao_se_aplica_vigora(conn, entidade_id, tipo["id"]):
        return {"situacao": "nao_se_aplica", "dias": None, "certidao": None}
    ultima = certidoes.ultima_emissao(conn, entidade_id, tipo["id"], hoje.isoformat(), por_validade=vencida_mais_recente)
    return {"situacao": "vencida" if ultima else "faltando", "dias": None, "certidao": ultima}


# --- proximo protocolo e "Renovar agora" (#658) -------------------------------------------------

def _um_mes_depois(d: datetime.date) -> datetime.date:
    if (d.year, d.month) == (datetime.MAXYEAR, 12):
        return datetime.date.max
    ano, mes = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
    return datetime.date(ano, mes, min(d.day, calendar.monthrange(ano, mes)[1]))


def proximos_protocolos(conn: sqlite3.Connection, hoje: datetime.date | None = None) -> dict[int, datetime.date | None]:
    """{contrato ativo: data prevista do proximo protocolo de nota}. Um mes depois do ultimo protocolo de nota da obra
    (medicao cancelada ou desistida nao conta); com nota emitida esperando protocolo, hoje; previsto que ja' passou
    tambem e' hoje (o protocolo atrasado pode sair a qualquer dia). None = obra sem protocolo anterior.

    A nota emitida da obra cujo cadastro nao tem o passo "Envio da nota" nao espera protocolo (#743): a decisao e' a
    mesma do dinheiro, `medicoes.recebe_sem_protocolo`."""
    from app import medicoes        # import local: medicoes importa checklist, que importa este modulo
    hoje = hoje or tempo.hoje_local()
    passos_de = medicoes.passos_das_medicoes(conn)
    esperando = {m["contrato_id"] for m in conn.execute(
        "SELECT contrato_id, tipo, estado, planilha_enviada_em FROM medicoes WHERE estado='nota_emitida'")
        if not medicoes.recebe_sem_protocolo(m["estado"], passos_de(m))}
    out: dict[int, datetime.date | None] = {}
    for r in conn.execute(
            "SELECT c.id, "
            "(SELECT MAX(mp.data) FROM medicao_protocolos mp JOIN medicoes m ON m.id=mp.medicao_id "
            " WHERE m.contrato_id=c.id AND mp.etapa='nota' AND mp.desfeita_em IS NULL AND m.estado NOT IN ('cancelada','desistida')) AS ultimo "
            "FROM contratos c WHERE c.estado='ativo' ORDER BY c.id").fetchall():
        if r["id"] in esperando:
            out[r["id"]] = hoje
        elif r["ultimo"]:
            out[r["id"]] = max(hoje, _um_mes_depois(_d(r["ultimo"][:10])))
        else:
            out[r["id"]] = None
    return out


def renovar_agora(conn: sqlite3.Connection, hoje: datetime.date | None = None,
                  previstos: dict[int, datetime.date | None] | None = None) -> list[dict]:
    """As certidoes a renovar para nao travar o proximo protocolo, uma linha por (empresa, certidao): a vencida, a que
    nunca foi anexada e a que vence ate' o dia do proximo protocolo previsto de alguma obra ativa que a exige. Para a
    obra sem protocolo anterior vale o limite de `LIMIAR_CURTA` dias. `proximo_protocolo` e' o primeiro protocolo
    previsto que a certidao trava (None quando so' o limite de dias a trouxe). Primeiro o que ja' trava (vencida,
    faltando), depois por validade. Nao muda `situacao` (avisos, checklist e Inicio leem de la')."""
    hoje = hoje or tempo.hoje_local()
    previstos = proximos_protocolos(conn, hoje) if previstos is None else previstos
    exigencias: dict[tuple[int, int], tuple[dict, list[datetime.date | None]]] = {}
    for cid, previsto in previstos.items():
        vistos = set()
        for natureza in ("execucao", "reajuste"):
            ex = exigidos(conn, cid, natureza)
            for e in ex["entidades"]:
                for t in ex["tipos"]:
                    if (e, t["id"]) not in vistos:
                        vistos.add((e, t["id"]))
                        exigencias.setdefault((e, t["id"]), (t, []))[1].append(previsto)
    ordem_papel = {"lotufo": 0, "consorcio": 1, "consorciada": 2}
    ents = {e["id"]: e for e in entidades.listar(conn) if e["ativo"]}
    out = []
    for (eid, _), (t, datas_obras) in exigencias.items():
        if eid not in ents:
            continue
        s = situacao(conn, eid, t, hoje)
        if s["situacao"] == "nao_se_aplica":
            continue
        datas = sorted(d for d in datas_obras if d is not None)
        validade = s["certidao"]["validade"][:10] if s["certidao"] else None
        if s["situacao"] in ("vencida", "faltando"):
            trava = datas[:1]
        else:
            trava = [d for d in datas if _d(validade) <= d][:1]
            if not trava and not (None in datas_obras and s["dias"] <= LIMIAR_CURTA):
                continue
        out.append({"entidade_id": eid, "entidade": _nome(ents[eid]), "tipo_id": t["id"], "chave": t["chave"],
                    "tipo": t["nome"], "link_emissao": t["link_emissao"], "situacao": s["situacao"], "dias": s["dias"],
                    "validade": validade, "certidao_id": s["certidao"]["id"] if s["certidao"] else None,
                    "proximo_protocolo": trava[0].isoformat() if trava else None})
    out.sort(key=lambda x: (0 if x["situacao"] in ("vencida", "faltando") else 1, x["validade"] or "9999",
                            ordem_papel.get(ents[x["entidade_id"]]["papel"], 9), x["entidade"],
                            TIPOS.index(x["chave"]) if x["chave"] in TIPOS else 99))
    return out


# --- regularidade mensal ----------------------------------------------------------------------

def _mes_menos(mes: str, n: int) -> str:
    a, m = int(mes[:4]), int(mes[5:7])
    total = a * 12 + (m - 1) - n
    return f"{total // 12:04d}-{total % 12 + 1:02d}"


def competencia_esperada(hoje: datetime.date) -> str:
    """Competencia da regularidade que o protocolo de HOJE leva.

    Medido nos protocolos de 2026: 22/06 levou 04/2026 e 16/09 levou 07/2026 (mes menos 2); 03/08
    levou 05/2026 (mes menos 3): antes do dia 10 o DP ainda nao fechou a do mes menos 2.
    """
    return _mes_menos(hoje.isoformat()[:7], 2 if hoje.day >= DIA_REGULARIDADE else 3)


# A folha analitica do DP nem sempre abre o PDF: no pacote dos consorcios a pag. 1 e' o comprovante do CNO e o
# cabecalho da folha vem na 2a ou 3a (issue #1071). Procura nas primeiras paginas, nao so' na 1a.
PAGINAS_DA_FOLHA = 5


def _competencia_no_texto(texto: str) -> str | None:
    m = (re.search(r"\d\.\d{3}\.\d{3}\s*(0[1-9]|1[0-2])/(20\d{2})\s*Per:", texto)
         or re.search(r"(0[1-9]|1[0-2])/(20\d{2})\s*Per:\s*\d", texto))
    return f"{m.group(2)}-{m.group(1)}" if m else None


def folha_do_pdf(pdf: bytes) -> tuple[str | None, str]:
    """(competencia "AAAA-MM", texto da pagina do cabecalho da folha do DP) -- a 1a das `PAGINAS_DA_FOLHA` primeiras
    paginas que traz o cabecalho "... 4.001.001 08/2026 Per:0" (o extrator cola o codigo da empresa na data:
    "4.001.00108/2026 Per:0"). Sem cabecalho: (None, texto da 1a pagina). Uma leitura so' do PDF: a empresa e' lida
    na MESMA pagina da competencia (issue #1071). Com o servidor ocupado nao se sabe se e' folha: `LeituraOcupada`
    sobe, para a folha nao entrar sem conferencia nem ser recusada como outra coisa."""
    try:
        paginas = leitura_pdf.paginas_iniciais_com_limite(pdf, PAGINAS_DA_FOLHA) or []
    except leitura_pdf.LeituraOcupada:
        raise
    except (leitura_pdf.TextoInadequado, ValueError):
        return None, ""
    for pagina in paginas:
        competencia = _competencia_no_texto(pagina or "")
        if competencia:
            return competencia, pagina
    return None, (paginas[0] or "") if paginas else ""


def competencia_do_pdf(pdf: bytes) -> str | None:
    """Competencia ("AAAA-MM") impressa no cabecalho da folha analitica do DP (ver `folha_do_pdf`). None quando nao
    acha.

    09/10/2026: a regularidade do Consorcio Integra de 08/2026 entrou como 07/2026 porque o botao do envio
    mandava o mes SUGERIDO (antes do dia 10, mes menos 3). O que vale e' o que o PDF diz."""
    return folha_do_pdf(pdf)[0]


def _sem_acento_maiusculo(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", t) if unicodedata.category(c) != "Mn").upper()


def reconhecer_regularidade(conn, pdf: bytes) -> dict | None:
    """O PDF e' a folha do DP? -> {"competencia", "entidade_id", "entidade"} (a empresa pelo nome impresso no
    cabecalho; entidade None quando nenhuma ou mais de uma empresa ativa do cadastro aparece no texto) ou
    None se nao e' folha (nao traz a competencia no cabecalho do DP). Decide pelo CONTEUDO, nao pelo nome do
    arquivo (issue #513)."""
    competencia, pagina = folha_do_pdf(pdf)
    if competencia is None:
        return None
    achadas = empresas_na_folha(conn, pagina)
    candidatas = [e["id"] for e in achadas]
    # Mais de uma empresa no cabecalho (folha do consorcio que cita a lider): nao adivinha, fila humana -- e a
    # escolha fica restrita as que a folha cita (`candidatas`; vazia quando nenhuma aparece).
    if len(achadas) != 1:
        return {"competencia": competencia, "entidade_id": None, "entidade": None, "candidatas": candidatas}
    return {"competencia": competencia, "entidade_id": achadas[0]["id"], "entidade": _nome(achadas[0]),
            "candidatas": candidatas}


def empresas_na_folha(conn, texto: str) -> list[dict]:
    """As empresas ativas do cadastro cujo nome (ou nome curto) aparece no cabecalho da folha do DP."""
    plano = _sem_acento_maiusculo(texto)
    achadas = []
    for e in entidades.listar(conn):
        if not e["ativo"]:
            continue
        for nome in (e["nome"], e.get("nome_curto")):
            n = _sem_acento_maiusculo(nome or "").strip()
            if len(n) >= 4 and n in plano:
                achadas.append(e)
                break
    return achadas


def conferir_empresa_da_folha(conn, entidade_id: int, pdf: bytes) -> None:
    """A folha do DP vai no pacote do protocolo: a empresa escolhida tem de aparecer nela (nome ou CNPJ) quando outra
    do cadastro aparece (ADR 0002, 04/12/2026). Folha que nao cita empresa nenhuma do cadastro segue com a escolha
    da pessoa. Tambem recusa o PDF que e' uma certidao: a rota da regularidade nao confere competencia de certidao.
    So' quando o cabecalho da folha (a competencia) nao aparece: a folha legitima pode citar "PREFEITURA MUNICIPAL DE
    CUIABA" numa secao e casar com a assinatura da certidao municipal."""
    competencia, texto = folha_do_pdf(pdf)
    tipo = leitura_certidao.tipo_no_texto(texto)
    if tipo and competencia is None:
        raise ValueError(f"Este PDF é uma certidão ({tipo_por_chave(conn, tipo)['nome']}), não a folha do DP: "
                         "anexe-o como certidão")
    cnpjs = set(leitura_certidao.cnpjs_no_texto(texto))
    citadas = {e["id"]: e for e in empresas_na_folha(conn, texto)}
    citadas.update({e["id"]: e for e in entidades.listar(conn) if e["ativo"] and e["cnpj"] in cnpjs})
    if citadas and entidade_id not in citadas:
        nomes = ", ".join(sorted(_nome(e) for e in citadas.values()))
        escolhida = entidades.detalhe(conn, entidade_id)
        raise ValueError(f"A folha é de {nomes}, não de {_nome(escolhida) if escolhida else entidade_id}: "
                         "confira o arquivo ou a empresa")


# Regularidade append-only: desfazer um engano e' anexar de novo. O mesmo arquivo e' a folha de UMA empresa e de UM mes,
# e vale o ultimo anexo dele: a folha anexada na empresa e no mes certos sai dos errados, e a anexada de novo volta a
# ser a do mes. As linhas trocadas ficam na tabela e na auditoria.
_ULTIMO_ANEXO = "NOT EXISTS (SELECT 1 FROM regularidades d WHERE d.sha256=r.sha256 AND d.id>r.id)"


def conferir_regularidade(conn, entidade_id: int, competencia: str, lida_no_pdf: bool = False) -> None:
    """Guardas baratas da regularidade; a rota as chama ANTES de gravar o PDF (gate Sol, achado 6). O mes corrente so'
    quando e' o do cabecalho da folha (`lida_no_pdf`): digitado, e' engano, e iria ao orgao na frente dos certos."""
    if not _COMPETENCIA.match(competencia or ""):
        raise ValueError(f"Competência inválida: {competencia!r} (use AAAA-MM)")
    if int(competencia[:4]) < tempo.ANO_MINIMO:
        raise ValueError(f"A competência {_mes_br(competencia)} está com o ano {int(competencia[:4])}: confira o ano, com quatro números")
    corrente = tempo.hoje_local().isoformat()[:7]
    if competencia > corrente:
        raise ValueError(f"A competência {_mes_br(competencia)} ainda não aconteceu")
    if competencia == corrente and not lida_no_pdf:
        raise ValueError(f"A competência {_mes_br(competencia)} ainda não acabou: confira o mês da folha")
    e = entidades.detalhe(conn, entidade_id)
    if e is None:
        raise ValueError(f"Entidade {entidade_id} não encontrada")
    if not e["ativo"]:
        raise ValueError(f"Entidade '{_nome(e)}' está desativada e não aceita novos documentos")


def registrar_regularidade(conn, usuario_id: int, entidade_id: int, competencia: str, arquivo: str,
                           sha256: str, tamanho: int, nome_original: str | None, lido: dict | None = None,
                           lida_no_pdf: bool = False) -> int:
    """`lido`: a pessoa corrigiu a empresa que a leitura da folha propos (ou escolheu a que ela nao achou); a
    auditoria ganha, na mesma transacao, `regularidade.correcao_manual` com o lido e o gravado."""
    with db.mutacao(conn):
        conferir_regularidade(conn, entidade_id, competencia, lida_no_pdf)
        vale = conn.execute(f"SELECT sha256 FROM regularidades r WHERE entidade_id=? AND competencia=? AND {_ULTIMO_ANEXO} "
                            "ORDER BY id DESC LIMIT 1", (entidade_id, competencia)).fetchone()
        if vale is not None and vale["sha256"] == sha256:
            raise ValueError("Este arquivo já está anexado para essa competência")
        cur = conn.execute(
            "INSERT INTO regularidades (entidade_id, competencia, arquivo, sha256, tamanho, nome_original, usuario_id) "
            "VALUES (?,?,?,?,?,?,?)", (entidade_id, competencia, arquivo, sha256, tamanho, nome_original, usuario_id))
        rid = cur.lastrowid
        auditoria.registrar(conn, usuario_id, "regularidade.registrar", "regularidade", rid, None,
                            {"entidade_id": entidade_id, "competencia": competencia, "arquivo": arquivo,
                             "sha256": sha256, "tamanho": tamanho, "nome_original": nome_original})
        if lido is not None:
            auditoria.registrar(conn, usuario_id, "regularidade.correcao_manual", "regularidade", rid, lido,
                                {"entidade_id": entidade_id, "competencia": competencia})
    return rid


def saiu_de(conn, regularidade_id: int) -> dict | None:
    """De onde o anexo `regularidade_id` tirou o arquivo: o mes e a empresa (`entidade`, None quando e' a mesma) em que
    ele valia ate' ali (`_ULTIMO_ANEXO`). None quando o arquivo e' novo ou foi anexado de novo no mesmo lugar."""
    r = conn.execute("SELECT d.competencia, d.entidade_id, d.competencia=r.competencia AS mesmo_mes, "
                     "d.entidade_id=r.entidade_id AS mesma_empresa FROM regularidades r JOIN regularidades d "
                     "ON d.sha256=r.sha256 AND d.id<r.id WHERE r.id=? ORDER BY d.id DESC LIMIT 1",
                     (regularidade_id,)).fetchone()
    if r is None or (r["mesmo_mes"] and r["mesma_empresa"]):
        return None
    return {"competencia": r["competencia"],
            "entidade": None if r["mesma_empresa"] else _nome(entidades.detalhe(conn, r["entidade_id"]))}


def regularidade_vigente(conn, entidade_id: int) -> dict | None:
    r = conn.execute(f"SELECT * FROM regularidades r WHERE entidade_id=? AND {_ULTIMO_ANEXO} "
                     "ORDER BY competencia DESC, id DESC LIMIT 1", (entidade_id,)).fetchone()
    return dict(r) if r else None


def situacao_regularidade(conn, entidade_id: int, hoje: datetime.date) -> dict:
    v = regularidade_vigente(conn, entidade_id)
    esperada = competencia_esperada(hoje)
    s = "ok" if v and v["competencia"] >= esperada else ("atrasada" if v else "faltando")
    return {"situacao": s, "competencia": v["competencia"] if v else None, "esperada": esperada, "regularidade": v}


# --- gravar certidao --------------------------------------------------------------------------

OBS_OCR = "lida por OCR"


def texto_para_leitura(pdf: bytes, texto: str) -> tuple[str, bool]:
    """(texto, veio_do_ocr). PDF sem texto passa pelo OCR local; se o OCR nao esta instalado ou
    falha, volta o texto vazio e a leitura recusa com `sem-texto` (campos digitados, como antes)."""
    if not leitura_certidao.sem_texto(texto):
        return texto, False
    ocr = leitura_pdf.texto_por_ocr_com_limite(pdf)
    if ocr is None or leitura_certidao.sem_texto(ocr):
        return texto, False
    return ocr, True


def ler(conn, texto: str) -> dict:
    """Leitura + empresa do cadastro (pelo CNPJ) + tipo cadastrado. Recusa com motivo estavel."""
    cads = {e["cnpj"]: e for e in entidades.listar(conn)}
    lido = leitura_certidao.ler(texto, frozenset(cads))
    e = cads.get(lido["cnpj"])
    if e is None:
        c = lido["cnpj"]
        raise leitura_certidao.Recusa(
            "empresa-desconhecida",
            f"O CNPJ {c[:2]}.{c[2:5]}.{c[5:8]}/{c[8:12]}-{c[12:]} do documento não é de nenhuma empresa do cadastro.")
    # Gate Sol S6 (10/10/2026): OCR que le 2027 onde era 2026 instalaria uma vigente errada. Datas fora do prazo
    # normal do tipo (ou emissao futura) nao gravam como automatica: viram digitacao, ja' preenchida com o lido.
    if problema_nas_datas(lido["tipo"], lido["emissao"], lido["validade"]):
        raise leitura_certidao.Recusa(
            "datas-implausiveis",
            f"As datas lidas (emissão {_br(lido['emissao'])}, validade {_br(lido['validade'])}) não batem com o prazo "
            "normal desta certidão: confira no documento e digite",
            lidos={"entidade_id": e["id"], "tipo": lido["tipo"], "emissao": lido["emissao"],
                   "validade": lido["validade"], "natureza": lido["natureza"]})
    t = tipo_por_chave(conn, lido["tipo"])
    return {**lido, "entidade_id": e["id"], "entidade": _nome(e), "tipo_id": t["id"], "tipo_nome": t["nome"]}


def problema_nas_datas(tipo_chave: str, emissao: str, validade: str) -> str | None:
    """Emissao futura ou de ano impossivel, ou validade acima do teto do tipo (A-19, S5): a frase para a pessoa, ou None."""
    if _d(emissao) > tempo.hoje_local():
        return "A data de emissão não pode ser futura: confira as datas no documento"
    try:
        tempo.conferir_data_digitada(_d(emissao), "A data de emissão")
    except ValueError as e:
        return str(e)
    dias, teto = (_d(validade) - _d(emissao)).days, VALIDADE_MAXIMA_DIAS[tipo_chave]
    if dias > teto:
        return (f"Validade de {dias} dias passa do máximo de {teto} para certidão {ROTULO[tipo_chave]}: "
                "confira as datas no documento")
    return None


def dados_manuais(conn, entidade_id: int, tipo_chave: str, emissao: str, validade: str | None,
                  natureza: str | None, numero: str | None, cnpjs_do_texto: list[str] = ()) -> dict:
    """Campos digitados. `cnpjs_do_texto`: os CNPJs validos do PDF, quando ele tem texto -- a empresa
    digitada precisa ser uma delas (a CND da Guaxe nao vai para a Lotufo)."""
    if tipo_chave not in TIPOS:
        raise ValueError(f"Tipo inválido: {tipo_chave!r}")
    if natureza not in leitura_certidao.NATUREZAS:
        raise ValueError("Informe se a certidão é negativa ou positiva com efeito de negativa "
                         "(certidão positiva não serve para protocolo)")
    e = entidades.detalhe(conn, entidade_id)
    if e is None:
        raise ValueError(f"Entidade {entidade_id} não encontrada")
    if not e["ativo"]:
        raise ValueError(f"Entidade '{_nome(e)}' está desativada e não aceita novas certidões")
    if cnpjs_do_texto and e["cnpj"] not in cnpjs_do_texto:
        raise ValueError(f"O CNPJ de {_nome(e)} não aparece no documento — confira se o arquivo é dessa empresa")
    emissao = _d(emissao).isoformat()
    if not validade and tipo_chave == "falencia":
        validade = feriados.somar_dias_uteis(_d(emissao), leitura_certidao.DIAS_UTEIS_FALENCIA).isoformat()
    if not validade:
        raise ValueError("Informe a validade")
    # A-19: a pagina em branco digitada com validade em 2099 virava a vigente e escondia a real.
    problema = problema_nas_datas(tipo_chave, emissao, validade)
    if problema:
        raise ValueError(problema)
    t = tipo_por_chave(conn, tipo_chave)
    return {"entidade_id": entidade_id, "entidade": _nome(e), "tipo": tipo_chave, "tipo_id": t["id"],
            "tipo_nome": t["nome"], "emissao": emissao, "validade": _d(validade).isoformat(),
            "natureza": natureza, "numero": (numero or "").strip() or None}


def linha_igual(conn, dados: dict, sha256: str) -> int | None:
    """A certidao vigente gravada com este PDF e com todos os dados iguais (a repetida de verdade)."""
    r = conn.execute("SELECT id FROM certidoes WHERE entidade_id=? AND tipo_id=? AND emissao=? AND validade=? AND "
                     "natureza IS ? AND COALESCE(numero, '')=? AND sha256=? AND estado='vigente' ORDER BY id",
                     (dados["entidade_id"], dados["tipo_id"], dados["emissao"], dados["validade"], dados["natureza"],
                      dados.get("numero") or "", sha256.lower())).fetchone()
    return r[0] if r else None


def conferir_com_o_texto(conn, texto: str, dados: dict, lidos: dict | None = None) -> None:
    """PDF de texto legivel (pypdf, nao OCR): o tipo e as datas digitados tem de bater com o PDF (ADR 0002,
    04/12/2026). O tipo digitado e' o da assinatura do texto, quando ela existe. A data so' precisa aparecer no texto
    quando o leitor a leu (`lidos`) e a pessoa a trocou: a correcao de uma leitura que deu certo. Data que o leitor nao
    achou ("21/12/ 2026" quebrado pelo extrator, formato que o regex nao conhece) entra como digitada, com a auditoria
    da correcao, como no OCR -- senao a certidao legitima ficaria sem saida. A validade da falencia e' calculada (30
    dias uteis), nao impressa. Sem isso o Corrigir liberava a trava do pacote: CNDT gravada como CND Federal, validade
    empurrada um dia."""
    tipo = leitura_certidao.tipo_no_texto(texto)
    if tipo and tipo != dados["tipo"]:
        raise ValueError(f"O PDF é a {tipo_por_chave(conn, tipo)['nome']}, não a {dados['tipo_nome']}: "
                         "escolha o tipo certo")
    lidos = lidos or {}

    def trocada(campo: str) -> bool:
        return bool(lidos.get(campo)) and lidos[campo] != dados[campo]

    if trocada("emissao") and not leitura_certidao.data_no_texto(texto, dados["emissao"]):
        raise ValueError(f"A emissão {_br(dados['emissao'])} não aparece no PDF: confira a data no documento")
    if dados["tipo"] == "falencia":
        calculada = feriados.somar_dias_uteis(_d(dados["emissao"]), leitura_certidao.DIAS_UTEIS_FALENCIA).isoformat()
        if dados["validade"] != calculada:
            raise ValueError(f"A validade da certidão de falência é calculada: {_br(calculada)} "
                             f"({leitura_certidao.DIAS_UTEIS_FALENCIA} dias úteis da emissão)")
    elif trocada("validade") and not leitura_certidao.data_no_texto(texto, dados["validade"]):
        raise ValueError(f"A validade {_br(dados['validade'])} não aparece no PDF: confira a data no documento")


def mesmo_pdf_vigente(conn, dados: dict, sha256: str, qualquer: bool = False) -> list[int]:
    """As certidoes vigentes da mesma empresa e tipo gravadas com este mesmo PDF; `qualquer`, de qualquer empresa e
    tipo (a correcao: o PDF pode ter sido gravado antes no tipo ou na empresa errada)."""
    if qualquer:
        return [r[0] for r in conn.execute(
            "SELECT id FROM certidoes WHERE sha256=? AND estado='vigente' ORDER BY id", (sha256.lower(),))]
    return [r[0] for r in conn.execute(
        "SELECT id FROM certidoes WHERE entidade_id=? AND tipo_id=? AND sha256=? AND estado='vigente' ORDER BY id",
        (dados["entidade_id"], dados["tipo_id"], sha256.lower()))]


def mesmo_pdf_diferente(conn, dados: dict, sha256: str) -> bool:
    """Ha' linha vigente deste PDF (de qualquer empresa e tipo) com dados diferentes do digitado? Entao o digitado igual
    ao lido nao e' "Corrigir sem mudar nada": e' a correcao de volta a' leitura, depois de uma correcao errada."""
    for r in conn.execute("SELECT entidade_id, tipo_id, emissao, validade, natureza, numero FROM certidoes "
                          "WHERE sha256=? AND estado='vigente'", (sha256.lower(),)):
        if (r[0], r[1], r[2], r[3], r[4], r[5] or None) != (
                dados["entidade_id"], dados["tipo_id"], dados["emissao"], dados["validade"], dados["natureza"],
                dados.get("numero") or None):
            return True
    return False


def mesmo_pdf_em_outro_lugar(conn, dados: dict, sha256: str) -> list[int]:
    """As vigentes deste PDF em outra empresa ou outro tipo."""
    aqui = mesmo_pdf_vigente(conn, dados, sha256)
    return [i for i in mesmo_pdf_vigente(conn, dados, sha256, qualquer=True) if i not in aqui]


def lugares(conn, ids: list[int]) -> list[str]:
    """"Beta (municipal)" de cada certidao, na ordem, uma vez cada."""
    out = [conn.execute("SELECT c.entidade_id, t.chave, t.nome FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id "
                        "WHERE c.id=?", (i,)).fetchone() for i in ids]
    return list(dict.fromkeys(f"{_nome(entidades.detalhe(conn, r['entidade_id']))} ({ROTULO.get(r['chave'], r['nome'])})"
                              for r in out))


def salvo_como(conn, sha256: str) -> list[dict]:
    """As certidoes vigentes que este mesmo PDF ja' guarda: a correcao diz antes qual delas sai."""
    return [{**dict(conn.execute("SELECT c.entidade_id, t.chave AS tipo FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id "
                                 "WHERE c.id=?", (i,)).fetchone()), "nome": lugares(conn, [i])[0]}
            for i in mesmo_pdf_vigente(conn, {}, sha256, qualquer=True)]


def _e_lista(itens: list[str]) -> str:
    return itens[0] if len(itens) == 1 else ", ".join(itens[:-1]) + " e " + itens[-1]


def _sem_arquivo(certidao) -> bool:
    """O PDF desta certidao nao esta' mais na pasta de dados (numa volta de copia, por exemplo). A linha antiga, de fora
    da pasta das certidoes, nunca teve arquivo ali."""
    return certidao["arquivo"].startswith("certidoes/") and not arquivos.caminho_seguro(certidao["arquivo"]).is_file()


def devolver_arquivo(conn, usuario_id: int, dados: dict, sha256: str, pdf: bytes) -> dict | None:
    """O arquivo de uma certidao que vale sumiu da pasta e a pessoa anexou este mesmo PDF: ele volta para la', mesmo que a
    leitura de agora traga outros dados (alguem ja' tinha corrigido a certidao) ou que ela seja de outra empresa ou tipo.
    Devolve `id` e os dados da certidao que o recebeu, como ela esta' salva: a igual a' de agora, senao a da mesma empresa e
    tipo, senao a do outro lugar. None quando nao ha' arquivo a devolver (e a repetida e' recusada como sempre)."""
    igual = linha_igual(conn, dados, sha256)
    ids = [*([] if igual is None else [igual]), *mesmo_pdf_vigente(conn, dados, sha256),
           *mesmo_pdf_vigente(conn, dados, sha256, qualquer=True)]
    for cid in dict.fromkeys(ids):
        r = conn.execute("SELECT c.id, c.arquivo, c.entidade_id, c.tipo_id, t.chave AS tipo, t.nome AS tipo_nome, c.emissao, "
                         "c.validade, c.natureza, c.numero FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id WHERE c.id=?",
                         (cid,)).fetchone()
        if not _sem_arquivo(r):
            continue
        arquivos.gravar_bytes("certidoes", pdf, "pdf")
        with db.mutacao(conn):
            auditoria.registrar(conn, usuario_id, "certidao.arquivo_de_volta", "certidao", cid, None, {"arquivo": r["arquivo"]})
        return {**{k: r[k] for k in r.keys() if k != "arquivo"}, "entidade": _nome(entidades.detalhe(conn, r["entidade_id"]))}
    return None


def com_outro_pdf(conn, dados: dict, sha256: str, troca: bool) -> list[dict]:
    """As vigentes da mesma certidao (empresa, tipo, emissao, validade) gravadas com outro arquivo. `troca`: as que este pode
    substituir, porque foram digitadas (o arquivo pode ser o errado) ou porque o arquivo delas sumiu da pasta; senao, as
    outras (lidas do proprio PDF, ou gravadas antes de o sistema guardar a leitura). `sumiu`: o arquivo nao esta' la'."""
    linhas = [{**dict(r), "sumiu": _sem_arquivo(r)} for r in conn.execute(
        "SELECT id, nome_original, leitura, arquivo FROM certidoes WHERE entidade_id=? AND tipo_id=? AND emissao=? "
        "AND validade=? AND sha256<>? AND estado='vigente' ORDER BY id",
        (dados["entidade_id"], dados["tipo_id"], dados["emissao"], dados["validade"], sha256.lower()))]
    return [x for x in linhas if (x["leitura"] == "manual" or x["sumiu"]) == troca]


def ja_lida(conn, dados: dict, sha256: str) -> int | None:
    """A mesma certidao ja' vale, lida de outro arquivo: o deste nao tem o que trocar."""
    return next((x["id"] for x in com_outro_pdf(conn, dados, sha256, troca=False)), None)


def ja_guardada(conn, dados: dict, sha256: str) -> int | None:
    """A certidao ja' esta' salva e fica como esta': gravada igual com este PDF, ou lida de outro arquivo."""
    return linha_igual(conn, dados, sha256) or ja_lida(conn, dados, sha256)


def _entre_parenteses(nome: str | None) -> str:
    return f" ({nome})" if nome else ""


def na_frente(conn, dados: dict, sha256: str) -> dict | None:
    """A certidao que vale (a que vai no pacote) para a empresa e o tipo, quando nao e' esta, ja' gravada: outra de
    validade maior ou, na mesma validade, de emissao mais nova. `None` se a que vale e' a deste PDF ou esta mesma
    certidao, lida de outro arquivo."""
    tipo = dict(conn.execute("SELECT * FROM certidao_tipos WHERE id=?", (dados["tipo_id"],)).fetchone())
    vale = situacao(conn, dados["entidade_id"], tipo, tempo.hoje_local(), vencida_mais_recente=True)["certidao"]
    if vale is None or vale["sha256"] == sha256.lower():
        return None
    return None if vale["id"] in [x["id"] for x in com_outro_pdf(conn, dados, sha256, troca=False)] else vale


def _pode_ser_o_pdf_errado(vale: dict, dados: dict) -> bool:
    """A que vale no lugar desta pode ser esta mesma certidao com o arquivo errado: so' a digitada. Se esta ja' venceu e a
    outra nao, a outra e' a renovacao, e tira-la deixaria a empresa so' com a vencida."""
    return vale["leitura"] == "manual" and not dados["validade"] < tempo.hoje_local().isoformat() <= vale["validade"]


def aviso_na_frente(conn, dados: dict, sha256: str) -> str | None:
    """A frase da ficha quando esta certidao esta' gravada e outra e' a que vale. A digitada pode ser o PDF errado
    com a data um pouco maior: a pessoa a tira com Trocar o PDF."""
    vale = na_frente(conn, dados, sha256)
    if vale is None:
        return None
    sujeito = "A mais recente" if vale["validade"] < tempo.hoje_local().isoformat() else "A que vale"     # a vencida nao vale
    return (f"{sujeito} continua sendo a de {_br(vale['validade'])}, emitida em {_br(vale['emissao'])}"
            + _entre_parenteses(vale["nome_original"])
            + (". Se ela é esta certidão com o PDF errado, use Trocar o PDF" if _pode_ser_o_pdf_errado(vale, dados) else ""))


def trocadas(conn, dados: dict, sha256: str) -> list[int]:
    """As vigentes que o Trocar o PDF revoga, digitadas ou sem o arquivo: a mesma certidao com outro arquivo ou, quando esta ja'
    esta' guardada (`ja_guardada`), a que vale no lugar dela (`aviso_na_frente`)."""
    if ja_guardada(conn, dados, sha256) is None:
        return [x["id"] for x in com_outro_pdf(conn, dados, sha256, troca=True)]
    vale = na_frente(conn, dados, sha256)
    return [vale["id"]] if vale and _pode_ser_o_pdf_errado(vale, dados) else []


def conferir_repetida(conn, dados: dict, sha256: str, corrige: bool, nas_duas: bool = False,
                      trocar_pdf: bool = False) -> list[int]:
    """A recusa de repetida (ValueError), a mesma na rota (antes de o PDF ir para o disco) e na transacao que grava.
    Devolve as linhas vigentes deste PDF que a correcao vai revogar (nenhuma, sem correcao): a da mesma empresa e tipo,
    quando existe (o PDF que traz duas certidoes tem uma corrigida e a outra fica); sem ela, as de todos os outros
    lugares (o PDF foi salvo na empresa ou no tipo errado). Quando a digitada ja' esta' gravada igual e o PDF tambem vale
    em outro lugar, corrigir e' tira-lo de la' (o Salvar nas duas clicado por engano): a igual fica como esta'.

    Sem correcao, o mesmo PDF ja' vigente e' recusado tambem quando esta' em outra empresa ou outro tipo (ADR 0002): a
    foto digitada na empresa errada continuaria valendo la' e iria no pacote dela. So' nesse caso a pessoa pode dizer
    que o PDF traz mesmo as duas certidoes (`nas_duas`).

    A mesma certidao digitada com outro arquivo (que pode ser o PDF errado) so' entra se a pessoa disser que troca o PDF
    (`trocar_pdf`): quem grava revoga as de `trocadas`. A que o sistema leu do proprio PDF nao se troca: o arquivo dela e' o
    certo, e a carta ja' assinada que a leva continua valendo; a nao ser que o arquivo tenha sumido da pasta. Corrigir so' tira este PDF de onde ele estava, e Trocar o
    PDF so' tira a digitada que vale no lugar dela."""
    aqui = mesmo_pdf_vigente(conn, dados, sha256)
    em_outro = mesmo_pdf_em_outro_lugar(conn, dados, sha256)
    onde = lugares(conn, em_outro)
    igual = linha_igual(conn, dados, sha256)

    if ja_guardada(conn, dados, sha256) is not None:
        if trocar_pdf and trocadas(conn, dados, sha256):
            return []
        # de onde Corrigir tira este PDF: dos outros lugares; quando a guardada e' de outro arquivo, primeiro desta mesma
        # empresa e tipo, onde ele esta' com outros dados
        tirar = em_outro if igual is not None else aqui or em_outro
        if corrige and tirar and not nas_duas:
            return [i for i in aqui if i != igual and i not in tirar] + tirar
        aviso = aviso_na_frente(conn, dados, sha256)
        raise ValueError(f"Esta certidão já está cadastrada (válida até {_br(dados['validade'])})"
                         + (f". {aviso}" if aviso else "")
                         + (f". Este PDF também vale como certidão de {_e_lista(lugares(conn, tirar))}: se lá foi engano, "
                            "use Corrigir para tirá-lo de lá" if tirar else ""))
    outras = com_outro_pdf(conn, dados, sha256, troca=True)
    if outras and not trocar_pdf:
        nome = _entre_parenteses(outras[-1]["nome_original"])
        raise ValueError(f"Esta certidão já está cadastrada (válida até {_br(dados['validade'])})"
                         + (f", mas o arquivo dela{nome} não está mais na pasta do sistema" if outras[-1]["sumiu"]
                            else f" com outro arquivo{nome}") + ". Para guardar este no lugar dele, use "
                         "Trocar o PDF")
    if corrige:                     # `nas_duas`: a corrigida entra e a que o mesmo PDF ja' guardava continua
        return aqui or ([] if nas_duas else em_outro)
    if aqui:
        raise ValueError(f"Este PDF já está cadastrado como certidão vigente de {dados['entidade']} "
                         f"({dados['tipo_nome']}): para mudar os dados, use Corrigir"
                         + (f". Ele também vale como certidão de {_e_lista(onde)}, que continua como está" if onde else ""))
    if onde and not nas_duas:
        raise ValueError(f"Este PDF já está cadastrado como certidão vigente de {_e_lista(onde)}. Se foi engano, use "
                         "Corrigir para tirá-lo de lá; se ele traz "
                         f"{'as duas certidões' if len(onde) == 1 else 'mesmo todas as certidões'}, use Salvar nas duas")
    return []


_CAMPOS_DA_LEITURA = ("entidade_id", "tipo", "emissao", "validade", "natureza", "numero")


def resumo_da_leitura(dados: dict) -> dict:
    """Os campos que a pessoa pode corrigir, como o leitor (ou a digitacao) os deixou: o par lido x corrigido da
    auditoria da correcao manual."""
    return {k: dados.get(k) for k in _CAMPOS_DA_LEITURA}


def gravar_certidao(conn, usuario_id: int, dados: dict, arquivo: str, sha256: str,
                    nome_original: str | None, leitura: str, ocr: bool = False, lido: dict | None = None,
                    nas_duas: bool = False, trocar_pdf: bool = False) -> int:
    """Grava a certidao. `lido`: a pessoa corrigiu o que o leitor propos (decisao 7 do dono na tela Documentos,
    03/12/2026); a auditoria ganha, na mesma transacao, o evento `certidao.correcao_manual` com o lido e o corrigido.

    O mesmo PDF ja' vigente (04/12/2026): sem correcao, recusa (seria uma segunda linha; `conferir_repetida`); com
    correcao, a anterior e' revogada na mesma transacao, com a
    auditoria de `certidao.marcar_estado` -- nao ha' tela de revogar, e a correcao e' justamente a troca dela. Na
    correcao sem linha deste PDF nesta empresa e tipo, ele e' procurado em QUALQUER empresa e tipo (gravado antes no tipo
    errado pelo OCR ou pela digitacao do PDF sem texto), a revogacao vem antes da conferencia de repetida (corrigir so' a natureza ou o numero
    nao e' repetida) e os ids revogados vao no `lido` da auditoria."""
    with db.mutacao(conn):      # BEGIN IMMEDIATE: a conferencia e o INSERT nao se intercalam com outro escritor
        anteriores = conferir_repetida(conn, dados, sha256, lido is not None, nas_duas, trocar_pdf)
        for trocada in trocadas(conn, dados, sha256) if trocar_pdf else []:
            certidoes.marcar_estado(conn, usuario_id, trocada, "revogada", "substituída por outro PDF da mesma certidão")
        if lido is not None:
            for anterior in anteriores:
                certidoes.marcar_estado(conn, usuario_id, anterior, "revogada", "substituída pela correção manual")
            if anteriores:
                lido = {**lido, "revogadas": anteriores}
        # a que ja' estava gravada igual, ou lida de outro arquivo, fica (a correcao tirou o PDF de outro lugar; a troca
        # tirou a que valia no lugar dela)
        cid = igual = ja_guardada(conn, dados, sha256)
        if cid is None:
            cid = certidoes.registrar(conn, usuario_id, dados["entidade_id"], dados["tipo_id"], dados["emissao"],
                                      dados["validade"], arquivo, sha256, "upload", dados.get("numero"),
                                      natureza=dados["natureza"], leitura=leitura, nome_original=nome_original,
                                      observacao=OBS_OCR if ocr else None)
        if lido is not None and (igual is None or anteriores):
            auditoria.registrar(conn, usuario_id, "certidao.correcao_manual", "certidao", cid,
                                lido, resumo_da_leitura(dados))
        return cid


# --- painel, avisos, ZIP ----------------------------------------------------------------------

def _regularidades_anexadas(conn, entidade_id: int, limite: int = 24) -> list[dict]:
    """As ultimas regularidades anexadas da entidade (a mais recente primeiro): competencia e dia do anexo."""
    return [{"id": r["id"], "competencia": r["competencia"], "anexada_em": tempo.para_local(datetime.datetime.fromisoformat(r["criado_em"])).date().isoformat()}
            for r in conn.execute(f"SELECT id, competencia, criado_em FROM regularidades r WHERE entidade_id=? AND {_ULTIMO_ANEXO} "
                                  "ORDER BY competencia DESC, id DESC LIMIT ?", (entidade_id, limite))]


def _primeiro_previsto(previstos: dict[int, datetime.date | None], contratos_ids: list[int]) -> str | None:
    datas = [previstos[c] for c in contratos_ids if previstos.get(c) is not None]
    return min(datas).isoformat() if datas else None


FAMILIAS = {"mtpar": "MTPAR", "sinfra": "SINFRA", "ses": "SES", "prefeitura": "Prefeituras"}


def _cobre_execucao(conn, contrato_id: int, g: dict | None) -> dict:
    """A garantia vale ate' o fim da execucao (mais a folga do orgao)? {"cobre": True|False|None, "ate": data exigida}.
    None quando falta a garantia ou o fim da execucao: a tela mostra "-" (a mesma conta do aviso da #294)."""
    exigida = garantias.cobertura_exigida(conn, contrato_id)
    if g is None or exigida is None:
        return {"cobre": None, "ate": exigida}
    return {"cobre": g["vigencia_fim"][:10] >= exigida, "ate": exigida}


def painel(conn, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    cert, _, regs, obras_de = _exigidos_ativos(conn)
    nomes = {r["id"]: nome_obra.campos(r) for r in conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c")}
    tipos = [tipo_por_chave(conn, k) for k in TIPOS]
    com_docs = {r[0] for r in conn.execute(
        "SELECT entidade_id FROM certidoes UNION SELECT entidade_id FROM regularidades")}
    ordem = {"lotufo": 0, "consorcio": 1, "consorciada": 2}
    # a empresa contratada de toda obra ativa ou suspensa entra (a garantia dela mora na pagina da empresa, #161)
    contratadas = {contratos.entidade_de(r) for r in conn.execute(
        "SELECT entidade_id FROM contratos WHERE estado IN ('ativo','suspenso')")}
    ents = sorted((e for e in entidades.listar(conn)
                   if e["id"] in cert or e["id"] in regs or e["id"] in com_docs or e["id"] in contratadas),
                  key=lambda e: (ordem.get(e["papel"], 9), _nome(e)))
    # Redesenho de Documentos (#161): quem compoe cada consorcio (so' leitura), para a pagina da empresa.
    consorciadas: dict[int, list[int]] = {}
    consorcios: dict[int, list[int]] = {}
    for r in conn.execute("SELECT consorcio_id, consorciada_id FROM entidade_consorciadas ORDER BY consorciada_id"):
        consorciadas.setdefault(r[0], []).append(r[1])
        consorcios.setdefault(r[1], []).append(r[0])
    # #658: o que renovar para nao travar o proximo protocolo; cada certidao leva a marca e a data que ela trava
    previstos = proximos_protocolos(conn, hoje)
    renovar = renovar_agora(conn, hoje, previstos)
    a_renovar = {(x["entidade_id"], x["tipo_id"]): x for x in renovar}
    empresas = []
    for e in ents:
        linhas = []
        for t in tipos:
            s = situacao(conn, e["id"], t, hoje)
            r = a_renovar.get((e["id"], t["id"]))
            linhas.append({"tipo_id": t["id"], "chave": t["chave"], "tipo": t["nome"], "link_emissao": t["link_emissao"],
                           "exigida": t["id"] in cert.get(e["id"], {}), **s,
                           "renovar": r is not None, "proximo_protocolo": r["proximo_protocolo"] if r else None})
        tem_reg = e["id"] in regs or regularidade_vigente(conn, e["id"]) is not None
        # A7 (mapa de 2026-09-28): as obras ativas que exigem a empresa, para saber de quem e' a certidao.
        obras = sorted(({"contrato_id": cid, **nomes[cid]} for cid in obras_de.get(e["id"], [])),
                       key=lambda o: o["obra"])
        empresas.append({"entidade_id": e["id"], "entidade": _nome(e), "cnpj": e["cnpj"], "papel": e["papel"],
                         "certidoes": linhas, "regularidade_exigida": e["id"] in regs,
                         "regularidade": situacao_regularidade(conn, e["id"], hoje) if tem_reg else None,
                         "obras": obras, "consorciadas": consorciadas.get(e["id"], []),
                         # Documentos no kit (04/12/2026): o primeiro protocolo previsto entre as obras que exigem a
                         # empresa, para o atalho "Usar dd/mm" da janela do ZIP
                         "proximo_protocolo": _primeiro_previsto(previstos, obras_de.get(e["id"], [])),
                         "consorcios": consorcios.get(e["id"], []),
                         "regularidades_anexadas": _regularidades_anexadas(conn, e["id"]),
                         # #651: mes anterior ao primeiro PDF da empresa nao e' cobrado (a lista acima tem teto)
                         "primeira_regularidade": conn.execute(
                             f"SELECT MIN(competencia) FROM regularidades r WHERE entidade_id=? AND {_ULTIMO_ANEXO}",
                             (e["id"],)).fetchone()[0]})
    # Issue #65: garantia (com validade) por contrato ativo ou suspenso (a obra paralisada segue com a garantia ate' a
    # baixa), junto das certidoes.
    obras = []
    for r in conn.execute("SELECT c.id, c.entidade_id, c.orgao, c.cno, c.art, c.garantia_apolice, c.garantia_arquivo, "
                          "c.cno_arquivo, o.familia, o.regras FROM contratos c "
                          "LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.estado IN ('ativo','suspenso') "
                          f"ORDER BY {nome_obra.SQL_OBRA}, c.id"):
        g = garantias.garantia(conn, r["id"], hoje)
        obras.append({"contrato_id": r["id"], **nomes[r["id"]], "entidade_id": contratos.entidade_de(r),
                      "orgao": FAMILIAS.get(r["familia"]) or (r["orgao"] or "").strip() or "Sem órgão",
                      # #651: o mesmo padrao do QDOP (sem a chave no cadastro, publico)
                      "tipo_contratante": json.loads(r["regras"] or "{}").get("tipo_contratante") or "PÚBLICO",
                      "garantia": g, "cobre_execucao": _cobre_execucao(conn, r["id"], g),
                      "art": (r["art"] or "").strip() or None, "cno": (r["cno"] or "").strip() or None,
                      # Documentos no kit (04/12/2026): a apolice do cadastro mesmo sem vigencia, e se ha' o PDF da
                      # apolice e o do comprovante do CNO ("Ver apolice", "Ver comprovante")
                      "apolice": (r["garantia_apolice"] or "").strip() or None,
                      "apolice_arquivo": bool(r["garantia_arquivo"]), "cno_arquivo": bool(r["cno_arquivo"])})
    return {"hoje": hoje.isoformat(), "empresas": empresas, "contratos": obras, "renovar_agora": renovar}


def _certidoes_exigidas(conn, cert: dict[int, dict[int, dict]], hoje: datetime.date):
    """(empresa, [(rotulo, situacao)]) de cada empresa ativa, com as certidoes que as obras ativas exigem dela (`cert`, de
    `_exigidos_ativos`), na ordem de TIPOS."""
    for eid in sorted(cert):
        e = entidades.detalhe(conn, eid)
        if e is None or not e["ativo"]:
            continue
        yield e, [(ROTULO.get(t["chave"], t["nome"]), situacao(conn, eid, t, hoje)) for t in sorted(
            cert[eid].values(), key=lambda t: TIPOS.index(t["chave"]) if t["chave"] in TIPOS else 99)]


def vencimentos(conn, hoje: datetime.date, ate_dias: int) -> list[dict]:
    """Cada certidao exigida com a validade dela, das vencidas ate' `ate_dias` a' frente, para os Vencimentos da Inicio. Sai
    da data, e nao do aviso, que so' nasce a 7 ou 15 dias do fim (`limiar`). A que falta nao tem data e fica fora."""
    cert, contrato_de, _, _ = _exigidos_ativos(conn)
    return [{"entidade_id": e["id"], "entidade": _nome(e), "contrato_id": contrato_de[e["id"]], "rotulo": rot,
             "data": s["certidao"]["validade"][:10]}
            for e, certidoes_dela in _certidoes_exigidas(conn, cert, hoje) for rot, s in certidoes_dela
            if s["certidao"] and (_d(s["certidao"]["validade"][:10]) - hoje).days <= ate_dias]


def avisos(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Spec §11: 'Documentos da empresa' (uma linha por empresa) e 'Regularidade do mes' (dia 10)."""
    hoje = hoje or tempo.hoje_local()
    cert, contrato_de, regs, _ = _exigidos_ativos(conn)
    out = []
    for e, certidoes_dela in _certidoes_exigidas(conn, cert, hoje):
        eid = e["id"]
        partes, grave, validades = [], False, []
        for rot, s in certidoes_dela:
            if s["situacao"] == "vencida":
                partes.append(f"{rot} vencida em {_br(s['certidao']['validade'])}")
                grave = True
                validades.append(s["certidao"]["validade"])
            elif s["situacao"] == "faltando":
                partes.append(f"{rot} sem certidão")
                grave = True
            elif s["situacao"] == "vencendo":
                partes.append(f"{rot} vence hoje" if s["dias"] == 0 else
                              f"{rot} vence em {texto.dias(s['dias'])}")
                validades.append(s["certidao"]["validade"])
        if partes:
            # D10 (o dono, 2026-09-26): certidao vencida ou faltando e' CRITICO, no aviso e na tela
            # (a matriz de Documentos e o checklist ja' a mostram em vermelho, como pendencia que trava).
            # `data` (A8): a validade mais antiga entre as que venceram ou vencem (a que pesa primeiro).
            # A11 (mapa de 2026-09-28): o nome da empresa, para a tela de Avisos agrupar e rotular por ela
            out.append({"tipo": "documentos_empresa", "nivel": "critico" if grave else "atencao",
                        "entidade_id": eid, "entidade": _nome(e), "contrato_id": contrato_de[eid],
                        "mensagem": f"{_nome(e)}: {'; '.join(partes)}",
                        "data": min(validades)[:10] if validades else None})
    if hoje.day >= DIA_REGULARIDADE:
        for eid in sorted(regs):
            s = situacao_regularidade(conn, eid, hoje)
            if s["situacao"] == "ok":
                continue
            e = entidades.detalhe(conn, eid)
            ultima = f"; a última é de {_mes_br(s['competencia'])}" if s["competencia"] else ""
            # `data` (A8): o dia do mes a partir do qual a regularidade e' cobrada (o aviso nasce nele).
            out.append({"tipo": "regularidade_mes", "nivel": "acao", "entidade_id": eid, "entidade": _nome(e),
                        "contrato_id": contrato_de[eid],
                        "mensagem": f"{_nome(e)}: regularidade de {_mes_br(s['esperada'])} não anexada{ultima}",
                        "data": hoje.replace(day=DIA_REGULARIDADE).isoformat()})
    return out


def zip_vigentes(conn, entidade_id: int, na_data: str) -> tuple[str, bytes]:
    ids = [v["id"] for chave in TIPOS_ZIP
           if (v := certidoes.vigente(conn, entidade_id, tipo_por_chave(conn, chave)["id"], na_data=na_data))]
    return zip_certidoes(conn, entidade_id, ids, na_data, vazio=f"não tem nenhuma certidão vigente em {_br(na_data)}")


def zip_certidoes(conn, entidade_id: int, certidao_ids: list[int], na_data: str,
                  vazio: str = "não tem nenhuma certidão escolhida") -> tuple[str, bytes]:
    """O ZIP das certidoes da empresa, na ordem de TIPOS_ZIP (a falencia nunca entra, D7). `certidao_ids`: as que vao,
    vigentes ou nao (issue #956: a escolha do envio da nota pode levar a vencida, com alerta na confirmacao)."""
    e = entidades.detalhe(conn, entidade_id)
    if e is None:
        raise ValueError(f"Entidade {entidade_id} não encontrada")
    nome = re.sub(r'[\\/:*?"<>|]', "-", _nome(e))
    linhas = {r["chave"]: dict(r) for r in conn.execute(
        f"SELECT c.*, t.chave FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id "
        f"WHERE c.entidade_id=? AND c.id IN ({','.join('?' * len(certidao_ids))})",
        [entidade_id, *certidao_ids])} if certidao_ids else {}
    buf, n = io.BytesIO(), 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for chave in TIPOS_ZIP:
            v = linhas.get(chave)
            if v is None or not v["arquivo"].startswith("certidoes/"):
                continue
            caminho = arquivos.caminho_seguro(v["arquivo"])
            if not caminho.is_file():       # gate Sol, achado 11: erro de dominio, nao 500
                raise ValueError(f"O PDF da certidão {ROTULO[chave]} de {_nome(e)} não está na pasta de dados "
                                 f"— anexe de novo")
            z.write(caminho, f"{nome} - {chave.upper()} - {v['validade']}.pdf")
            n += 1
    if n == 0:
        raise ValueError(f"{_nome(e)} {vazio}")
    return f"Certidoes - {nome} - {na_data}.zip", buf.getvalue()


# --- ZIP de varias empresas (Documentos no kit, 04/12/2026) -------------------------------------
# Um ZIP so', com uma pasta por empresa. Em cada pasta, as exigidas da empresa entre as de TIPOS_ZIP vigentes na data
# (a falencia nunca entra, D7). A que falta fica fora e o motivo vai para a tela, que confere antes de baixar (a mesma
# conta da previa e do resultado). Arquivo que sumiu da pasta de dados deixa a empresa sem pasta, sem derrubar as
# outras: a tela diz qual anexar de novo.

def _slug(nome: str) -> str:
    sem = "".join(c for c in unicodedata.normalize("NFD", nome) if unicodedata.category(c) != "Mn").lower()
    return re.sub(r"[^a-z0-9]+", "-", sem).strip("-") or "empresa"


def _motivo_fora(conn, entidade_id: int, tipo_id: int, na_data: str, hoje: str) -> dict:
    """Por que a certidao exigida nao vale na data: vencida (ou valida so' ate' antes da data), emitida depois dela,
    ou sem registro."""
    ultima = certidoes.ultima_emissao(conn, entidade_id, tipo_id, na_data)
    if ultima:
        validade = ultima["validade"][:10]
        return {"motivo": "vencida" if validade < hoje else "valida_ate", "validade": validade}
    depois = conn.execute("SELECT 1 FROM certidoes WHERE entidade_id=? AND tipo_id=? AND estado='vigente' "
                          "AND emissao > ? LIMIT 1", (entidade_id, tipo_id, na_data)).fetchone()
    return {"motivo": "emitida_depois" if depois else "sem_registro", "validade": None}


def conteudo_zip(conn, entidade_ids: list[int], na_data: str, hoje: datetime.date | None = None) -> list[dict]:
    """O que cada empresa leva no ZIP na data, na ordem pedida: [{entidade_id, entidade, vao: [chave], faltam: [{chave,
    motivo, validade}], total, falha}]. `falha` (a empresa fica sem pasta): None, {"motivo": "arquivo", "chave"} (o PDF
    nao esta' na pasta de dados), "nenhuma_vigente" ou "nenhuma_exigida"."""
    na_data = datetime.date.fromisoformat(na_data).isoformat()
    hoje_iso = (hoje or tempo.hoje_local()).isoformat()
    cert, _, _, _ = _exigidos_ativos(conn)
    out = []
    for eid in dict.fromkeys(entidade_ids):
        e = entidades.detalhe(conn, eid)
        if e is None:
            raise ValueError(f"Entidade {eid} não encontrada")
        exigidas = {t["chave"]: t for t in cert.get(eid, {}).values()}
        vao, faltam, arquivos_vao, falha = [], [], [], None
        for chave in TIPOS_ZIP:
            t = exigidas.get(chave)
            if t is None:
                continue
            v = certidoes.vigente(conn, eid, t["id"], na_data=na_data)
            if v is None or not v["arquivo"].startswith("certidoes/"):
                if v is None and certidoes.nao_se_aplica_vigora(conn, eid, t["id"]):
                    continue                    # declarada "nao se aplica": nao e' exigida desta empresa
                faltam.append({"chave": chave, **_motivo_fora(conn, eid, t["id"], na_data, hoje_iso)})
                continue
            caminho = arquivos.caminho_seguro(v["arquivo"])
            if not caminho.is_file() and falha is None:
                falha = {"motivo": "arquivo", "chave": chave}
            vao.append(chave)
            arquivos_vao.append((chave, caminho, v["validade"]))
        total = len(vao) + len(faltam)
        if falha is None and not vao:
            falha = {"motivo": "nenhuma_exigida" if total == 0 else "nenhuma_vigente"}
        out.append({"entidade_id": eid, "entidade": _nome(e), "vao": vao, "faltam": faltam, "total": total,
                    "falha": falha, "_arquivos": arquivos_vao})
    return out


def _sem_interno(c: dict) -> dict:
    return {k: v for k, v in c.items() if not k.startswith("_")}


def previa_zip(conn, entidade_ids: list[int], na_data: str) -> list[dict]:
    return [_sem_interno(c) for c in conteudo_zip(conn, entidade_ids, na_data)]


def zip_empresas(conn, entidade_ids: list[int], na_data: str) -> tuple[str, bytes, list[dict]]:
    """(nome do arquivo, bytes, conteudo) do ZIP com uma pasta por empresa. Nenhuma pasta: ValueError."""
    conteudo = conteudo_zip(conn, entidade_ids, na_data)
    com_pasta = [c for c in conteudo if c["falha"] is None]
    if not com_pasta:
        raise ValueError(f"Nenhuma das empresas marcadas tem certidão vigente em {_br(na_data)}")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for c in com_pasta:
            pasta = re.sub(r'[\\/:*?"<>|]', "-", c["entidade"])
            for chave, caminho, validade in c["_arquivos"]:
                z.write(caminho, f"{pasta}/{pasta} - {chave.upper()} - {validade}.pdf")
    nome = (f"{_slug(com_pasta[0]['entidade'])}_certidoes_{na_data}.zip" if len(com_pasta) == 1
            else f"certidoes_{na_data}.zip")
    return nome, buf.getvalue(), [_sem_interno(c) for c in conteudo]


# --- carga inicial (decisao 13) ---------------------------------------------------------------

class _Ensaio(Exception):
    """Sinal interno: desfaz a transacao do ensaio."""


def importar_pasta(conn, usuario_id: int, pasta: Path, ensaio: bool, hoje: datetime.date | None = None) -> dict:
    hoje_iso = (hoje or tempo.hoje_local()).isoformat()
    rel = {"ensaio": ensaio, "gravadas": [], "repetidas": [], "vencidas": [], "positivas": [], "sem_leitura": []}
    candidatos = []
    for p in sorted(Path(pasta).rglob("*.pdf")):
        nome = str(p.relative_to(pasta))
        if p.stat().st_size > arquivos.TETO_BYTES:       # mesmo teto do upload
            rel["sem_leitura"].append({"arquivo": nome, "motivo": f"maior que {arquivos.TETO_MB} MB"})
            continue
        dados = p.read_bytes()
        try:
            texto = leitura_pdf.texto_de_pdf_com_limite(dados)
        except Exception as e:        # PDF que nao abre ou estoura teto: fila humana
            rel["sem_leitura"].append({"arquivo": nome, "motivo": type(e).__name__})
            continue
        texto, ocr = texto_para_leitura(dados, texto)
        try:
            lido = ler(conn, texto)
        except leitura_certidao.Recusa as e:
            (rel["positivas"] if e.motivo == "positiva" else rel["sem_leitura"]).append(
                {"arquivo": nome, "motivo": e.motivo, **({"ocr": True} if ocr else {})})
            continue
        if lido["validade"] < hoje_iso:
            rel["vencidas"].append({"arquivo": nome, "validade": lido["validade"]})
            continue
        candidatos.append((nome, dados, lido, ocr))
    if not ensaio:     # arquivo em disco ANTES do banco: orfao por hash e' inofensivo, linha sem arquivo nao
        for _, dados, _, _ in candidatos:
            arquivos.gravar_bytes("certidoes", dados, "pdf")
    try:
        with db.mutacao(conn):
            for nome, dados, lido, ocr in candidatos:
                sha = arquivos.sha_de(dados)
                try:
                    cid = gravar_certidao(conn, usuario_id, lido, f"certidoes/{sha}.pdf", sha, Path(nome).name,
                                          "automatica", ocr=ocr)
                except ValueError as e:
                    rel["repetidas"].append({"arquivo": nome, "motivo": str(e)})
                    continue
                rel["gravadas"].append({"arquivo": nome, "id": cid, "entidade": lido["entidade"],
                                        "tipo": lido["tipo"], "validade": lido["validade"],
                                        **({"ocr": True} if ocr else {})})
            if ensaio:
                raise _Ensaio
    except _Ensaio:
        pass
    return rel

"""Notas a enviar ao contratante (plano 2026-10-09; mapeamento 2026-10-08 §3, §5, §6a).

Nota emitida -> envio da nota ao orgao (pelo sistema, sobre `protocolo` etapa `nota`/`unico`, ou registrado
como feito por fora) -> aguardando pagamento (= `protocolada`). Um ENVIO e' um e-mail: na SINFRA e na Pref. VG
medicao e reajuste da mesma competencia vao juntos (D9); na MTPAR e na SES, um por medicao.
"""
import datetime
import json
import logging
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr, parsedate_to_datetime

from app import nome_obra
from app import (andamento_envio, arquivos, auditoria, conferencia_cartas, db, documentos, envio_reserva, frc, medicoes, notas, oficios, protocolo, tempo,
                 texto)

log = logging.getLogger(__name__)

SUB_SINFRA = {"sinfra-sagpm": "SAGPM", "sinfra-suef1": "SUEF I", "sinfra-suef2": "SUEF II", "sinfra-supu": "SUPU",
              "sinfra-sacid": "SACID"}
AVISO_DIAS = 15                    # D8: certidao a menos de 15 dias = aviso
NATUREZA = {"execucao": "medição", "reajuste": "reajuste", "projeto": "projeto"}
TETO_EML = 25 * 1024 * 1024
# A-11 (testes de quebra 10/10/2026): um PNG renomeado para .eml virou evidencia e protocolou. Sinais de que nao e' e-mail.
BINARIOS = (b"%PDF-", b"\x89PNG", b"PK\x03\x04", b"\xff\xd8\xff")
NAO_E_EML = ("O arquivo não é um e-mail salvo (.eml): na caixa de Enviados do Outlook, arraste o e-mail para uma "
             "pasta do computador e anexe o arquivo .eml gerado")
_PIOR = {"ok": 0, "aviso": 1, "falta": 2, "vencida": 3}
# Issue #188 (opcao A, decisao de 15/10/2026): execucao e reajuste do mesmo numero e competencia sao as duas metades
# de um envio onde o orgao junta. A espera fica na tela e no envio; o estado de cada medicao nao muda. Desde 09/12/2026
# o projeto sem execucao de mesmo nº e competencia faz o papel da execucao (`medicoes.outra_metade`).
COMPLETAS = ("nota_emitida", "protocolada", "nf_emitida", "recebida")
LIBERACAO = "notas.envio_sem_a_outra_metade"


def _grupo(familia: str, o: dict) -> str:
    return {"sinfra": "SINFRA", "mtpar": "MTPAR", "ses": "SES-MT"}.get(familia) or \
        {"pref-vg": "Pref. VG", "pref-cuiaba": "Pref. Cuiabá"}.get(o["chave"], o["nome"])


def _etapa(familia: str) -> str:
    return "nota" if familia == "sinfra" else "unico"


def _br(iso: str, fmt: str = "%d/%m/%Y") -> str:
    return datetime.date.fromisoformat(iso[:10]).strftime(fmt)


def _ativos(conn, etapa: str, medicao_id: int) -> list[dict]:
    """Protocolos de envio da nota ainda nao enviados nem descartados que contem a medicao."""
    return [dict(r) for r in conn.execute(
        "SELECT p.* FROM protocolo_medicoes pm JOIN protocolos p ON p.id=pm.protocolo_id WHERE pm.medicao_id=? "
        "AND p.etapa=? AND p.situacao NOT IN ('descartado','enviado') ORDER BY p.id DESC", (medicao_id, etapa))]


def _descricao(ms: list[dict]) -> str:
    tipos = {m["tipo"] for m in ms}
    if len(ms) == 2 and tipos in ({"execucao", "reajuste"}, {"projeto", "reajuste"}) and len({m["numero"] for m in ms}) == 1:
        return f"{ms[0]['numero']}ª medição{' de projeto' if 'projeto' in tipos else ''} + reajuste"
    return " + ".join(medicoes.titulo(m).replace("Medição", "medição") for m in ms)


# --- medicao e reajuste: a outra metade (issue #188) -----------------------------------------------

def _outras_metades(conn, m) -> list[dict]:
    """A outra metade de `m` (`medicoes.outra_metade`: o reajuste e a execucao ou, sem ela, o projeto), em lista."""
    o = medicoes.outra_metade(conn, m)
    return [dict(o)] if o else []


def _junta(conn, c: dict) -> tuple[bool, str | None]:
    """(o orgao junta medicao e reajuste no mesmo e-mail, o nome curto do orgao)."""
    if not c.get("orgao_id"):
        return False, None
    familia, regras, o = protocolo._orgao(conn, c)
    return protocolo.junta_naturezas(regras, o, protocolo._etapa(familia, _etapa(familia))), _grupo(familia, o)


def liberacao(conn, medicao_id: int) -> dict | None:
    """A saida de emergencia registrada na auditoria (quem, quando, por que), ou None."""
    r = conn.execute("SELECT a.depois, a.criado_em, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                     "WHERE a.entidade='medicao' AND a.entidade_id=? AND a.acao=? ORDER BY a.id DESC LIMIT 1",
                     (str(medicao_id), LIBERACAO)).fetchone()
    if r is None:
        return None
    depois = json.loads(r["depois"] or "{}")
    return {"justificativa": depois.get("justificativa"), "em": r["criado_em"], "por": r["nome"]}


def espera(conn, m, c: dict | None = None) -> dict | None:
    """Onde o orgao junta (SINFRA, Pref. VG): a outra metade ainda sem as notas segura o envio desta. Cancelada,
    desistida ou ja' enviada nao segura; a saida de emergencia (`liberar_sem_a_outra`) solta."""
    outras = [x for x in _outras_metades(conn, m) if x["estado"] in protocolo.SEM_NOTA]
    if not outras:
        return None
    junta, _ = _junta(conn, c or protocolo._contrato(conn, m["contrato_id"]))
    if not junta or liberacao(conn, m["id"]):
        return None
    x = outras[0]
    return {"medicao_id": x["id"], "titulo": medicoes.titulo(x), "tipo": x["tipo"],
            "texto": "esperando as notas do reajuste" if x["tipo"] == "reajuste" else "esperando as notas da medição"}


def com_a_outra_metade(conn, ms: list[dict]) -> list[dict]:
    """Issue #1014: onde o orgao junta, a nota da outra metade que espera o "Validar" segura o envio desta, mesmo
    separada dela no envio. Devolve `ms` mais a outra metade com a nota emitida que nao esta' no envio; a liberacao
    (`liberar_sem_a_outra`) solta, como na espera. Segunda revisao: so' segura a nota que o "Validar" deixa seguir
    (grupos 1 e 2); a do grupo 3 volta ao faturamento e a metade pronta sai sem ela, como antes (pendencia A-18). A
    outra metade ja' enviada (registro do protocolo que falhou depois do e-mail) nao segura."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    ids = {m["id"] for m in ms}
    extra: dict[int, dict] = {}

    def segura(x: dict) -> bool:
        pend = notas.a_validar(conn, x["id"])
        return bool(pend) and all(n["grupo"] < 3 for n in pend) and not _protocolo_enviado(conn, x["id"])

    for m in ms:
        outras = [x for x in _outras_metades(conn, m)
                  if x["estado"] == "nota_emitida" and x["id"] not in ids and segura(x)]
        if not outras or liberacao(conn, m["id"]):
            continue
        if _junta(conn, protocolo._contrato(conn, m["contrato_id"]))[0]:
            extra.update({x["id"]: x for x in outras})
    return [*ms, *extra.values()]


def recusar_se_espera(conn, m, c: dict | None = None) -> None:
    c = c or protocolo._contrato(conn, m["contrato_id"])
    e = espera(conn, m, c)
    if e:
        sem = "Enviar a medição sem o reajuste…" if m["tipo"] != "reajuste" else "Enviar o reajuste sem a medição…"
        raise ValueError(f"{medicoes.titulo(m)} está {e['texto']}: na {_junta(conn, c)[1]} a medição e o reajuste vão "
                         f"no mesmo e-mail. Anexe as notas do {e['titulo']} ou use “{sem}” na página da medição")


def par(conn, medicao_id: int) -> dict:
    """Pagina da medicao: as duas metades (a principal, execucao ou projeto, primeiro), com as notas esperadas, o que falta, a espera e a
    liberacao de cada uma. Sem a outra metade (ou com uma das duas encerrada por excecao), `metades` vem vazia."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    m = dict(m)
    c = protocolo._contrato(conn, m["contrato_id"])
    junta, orgao = _junta(conn, c)
    outras = [x for x in _outras_metades(conn, m) if x["estado"] not in ("cancelada", "desistida")]
    if m["estado"] in ("cancelada", "desistida") or not outras:
        return {"junta": junta, "orgao": orgao, "metades": []}
    metades = []
    for x in sorted([m, outras[0]], key=lambda y: y["tipo"] == "reajuste"):
        metades.append({"medicao_id": x["id"], "tipo": x["tipo"], "titulo": medicoes.titulo(x), "estado": x["estado"],
                        "esperadas": notas.esperadas(conn, x["id"]), "faltam": notas.faltam(conn, x["id"]),
                        "completa": x["estado"] in COMPLETAS,
                        "espera": espera(conn, x, c) if x["estado"] == "nota_emitida" else None,
                        "liberacao": liberacao(conn, x["id"])})
    return {"junta": junta, "orgao": orgao, "metades": metades}


def liberar_sem_a_outra(conn, usuario_id: int, medicao_id: int, justificativa: str) -> None:
    """Saida de emergencia: a metade pronta segue sozinha e a outra vai depois, num envio proprio. Justificativa
    obrigatoria, gravada na auditoria (e dali na linha do tempo)."""
    j = (justificativa or "").strip()
    if len(j) < protocolo.MIN_JUSTIFICATIVA:
        raise ValueError(f"Informe a justificativa (ao menos {protocolo.MIN_JUSTIFICATIVA} caracteres)")
    with db.mutacao(conn):           # confere e grava sob o lock: dois cliques nao registram duas liberacoes
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] != "nota_emitida":
            raise ValueError(f"{medicoes.titulo(m)} não está com a nota emitida (está "
                             f"{medicoes.ROTULO_ESTADO.get(m['estado'], m['estado'])})")
        e = espera(conn, m)
        if e is None:
            raise ValueError(f"{medicoes.titulo(m)} não está esperando a outra metade: o envio já está liberado")
        auditoria.registrar(conn, usuario_id, LIBERACAO, "medicao", m["id"], None,
                            {"justificativa": j, "outra_medicao_id": e["medicao_id"]})


# --- itens do envio --------------------------------------------------------------------------------

def _sem_zeros(numero) -> str | None:
    """"000000019" (como o RM guarda) -> "19", o numero como a nota o traz."""
    s = str(numero or "").strip()
    return (str(int(s)) if s.isdigit() else s) or None


def _notas_sem_pdf(conn, m: dict, so: set[int] | None = None) -> list[dict]:
    """O que falta anexar numa medicao do envio que ainda nao tem PDF de nota: as notas ja' ligadas a ela (as mesmas
    do passo Notas, que conta a nota do RM mesmo sem o PDF), uma linha por nota, com o numero. O passo Notas dizia
    "2 de 2" e o envio "Falta a nota fiscal", sem dizer de qual: a nota existe, o que falta e' o PDF dela. Sem nota
    ligada, uma linha so', sem numero (falta a nota mesmo). `cancelada`: a impressao diz que a nota foi cancelada, e falta
    a nova; quando a nova chega, a cancelada sai da lista (o PDF dela seria recusado). `so`: so' estas notas (as de
    `protocolo.notas_sem_o_pdf`)."""
    ligadas = [n for n in notas._alocadas(conn, m["id"])
               if (n.get("situacao") or "ativa") == "ativa" and not n.get("desconsiderada_em") and not n.get("excluida_rm_em")
               and (so is None or n["id"] in so)]
    base = {"natureza": m["tipo"], "medicao_id": m["id"]}
    canceladas = {n["id"]: n["falta_a_nova"] for n in notas.canceladas_ligadas(conn, m["id"])}
    return [{**base, "numero": _sem_zeros(n["numero"]), "valor_centavos": n["valor_vinculo_centavos"],
             **({"cancelada": True} if n["id"] in canceladas else {})} for n in ligadas if canceladas.get(n["id"], True)] \
        or [{**base, "numero": None, "valor_centavos": None}]


def _esperam_a_nova(conn, m: dict) -> list[dict]:
    """Das notas da medicao que ja' tem PDF para o envio, as que a impressao mostra canceladas: sem esta linha, o e-mail
    sairia com uma nota a menos e nada diria. No consorcio, quem diz e' a FRC (`protocolo.faltas_consorcio`)."""
    return [] if frc.de_consorcio(conn, m["id"]) else [x for x in _notas_sem_pdf(conn, m) if x.get("cancelada")]


def _itens(conn, c: dict, familia: str, ms: list[dict], hoje: datetime.date,
           oferecidas: list[dict] | None = None, por_fora: bool = False) -> tuple[list[dict], list[dict], list[str]]:
    """(itens, notas, avisos curtos). Estados: ok | aviso (<15 dias) | falta | vencida (vai com alerta, issue #956).
    `oferecidas` (segunda revisao da PR #984, achado 12): a escolha das certidoes do envio aberto; com ela, a certidao
    segue o que vai (a vencida desmarcada vira "fora do envio", nao "vencida"). `por_fora`: o sistema nao viu esse e-mail e
    nao diz qual folha do DP foi nele."""
    e = protocolo._etapa(familia, _etapa(familia))
    # issue #873: a mesma lista do envio (protocolo._docs_nota), para o passo contar so' a nota que vai ao orgao
    docs = protocolo._docs_nota(conn, [m["id"] for m in ms])
    tipo_de = {m["id"]: m["tipo"] for m in ms}
    nfs = [d for d in docs if d["tipo_doc"] != "fatura"]
    # o numero da nota: o lido do PDF; sem ele (PDF que a leitura nao entendeu), o da nota ligada a este documento. Sem
    # nenhum dos dois o arquivo fica na medicao, fora do envio.
    # issue #925: e o valor da nota ligada ao documento, para a lista de anexos do passo mostrar o valor de cada NF. E' o que o
    # PDF diz: o lancamento do RM em que ele esta' pode ser o da nota vizinha (docs/adr/0005)
    for d in nfs:
        r = conn.execute("SELECT numero, COALESCE(valor_pdf_centavos, valor_centavos) AS valor_centavos FROM notas_fiscais "
                         "WHERE documento_id=? ORDER BY id DESC LIMIT 1", (d["id"],)).fetchone()
        if r is None and d["numero_nf"] and not d["consorciada"]:       # a segunda via: a nota esta' com o PDF de antes
            r = conn.execute(
                "SELECT n.numero, COALESCE(n.valor_pdf_centavos, n.valor_centavos) AS valor_centavos FROM notas_fiscais n "
                "JOIN medicao_documentos x ON x.id=n.documento_id WHERE x.medicao_id=? AND n.situacao='ativa' "
                "AND LTRIM(TRIM(x.numero_nf),'0')=LTRIM(TRIM(?),'0') AND x.consorciada IS NULL ORDER BY n.id DESC LIMIT 1",
                (d["medicao_id"], str(d["numero_nf"]))).fetchone()
        if not d["numero_nf"]:
            d["numero_nf"] = _sem_zeros(r["numero"]) if r else None
        d["valor_nota"] = r["valor_centavos"] if r else None
    de_fora = {x["documento_id"] for x in protocolo.notas_de_fora(conn, ms)}
    notas = [{"numero": d["numero_nf"], "natureza": tipo_de[d["medicao_id"]], "municipio": d["municipio"],
              "arquivo": d["nome"], "consorciada": d["consorciada"], "medicao_id": d["medicao_id"],
              "valor_centavos": d["valor_nota"], "de_fora": d["id"] in de_fora} for d in nfs]
    itens, curtos = [], []
    if de_fora:                 # vai no e-mail: avisa, e a pessoa confirma vendo
        curtos.append("Nota de empresa fora do contrato")
    sem_nota = [m for m in ms if not any(d["medicao_id"] == m["id"] for d in nfs)]
    por_natureza = {}
    for d in nfs:
        por_natureza.setdefault(NATUREZA[tipo_de[d["medicao_id"]]], []).append(d["numero_nf"] or d["nome"])
    detalhe = " · ".join(f"NFS {', '.join(v)} ({k})" for k, v in por_natureza.items())
    esperam = [x for m in ms if m not in sem_nota for x in _esperam_a_nova(conn, m)]
    if sem_nota or esperam:
        detalhe = "; ".join(x for x in (
            detalhe, "Falta a nota: " + ", ".join(medicoes.titulo(m) for m in sem_nota) if sem_nota else "",
            *(f"NF {x['numero']} cancelada: falta a nova" for x in esperam)) if x)
        curtos.append("Falta a nota fiscal")
    sem_o_pdf = protocolo.notas_sem_o_pdf(conn, ms)
    if sem_o_pdf:
        detalhe += "; Falta o PDF: NFS " + ", ".join(x["numero"] for x in sem_o_pdf)
        curtos.append("Falta o PDF de nota ligada à medição")
    sem_leitura = protocolo.notas_sem_leitura(conn, ms)
    if sem_leitura:     # so' o fato: o registro por fora mostra e grava esta frase, e o e-mail dele ja' saiu
        detalhe = "; ".join(x for x in (detalhe, "PDF sem leitura: " + ", ".join(x["nome"] for x in sem_leitura)) if x)
        curtos.append("PDF de nota sem leitura")
    itens.append({"chave": "notas", "rotulo": f"Notas fiscais ({len(nfs)})" if len(nfs) != 1 else "Nota fiscal (1)",
                  "detalhe": detalhe, "estado": "falta" if sem_nota or esperam or sem_o_pdf or sem_leitura
                  else "aviso" if de_fora else "ok",
                  "sem_leitura": [{"arquivo": x["nome"], "natureza": tipo_de[x["medicao_id"]], "medicao_id": x["medicao_id"],
                                   "outra_empresa": x["outra_empresa"]} for x in sem_leitura],
                  "sem_pdf": [*(x for m in sem_nota for x in _notas_sem_pdf(conn, m)), *esperam,
                              *(x for m in ms if (so := {y["nota_id"] for y in sem_o_pdf if y["medicao_id"] == m["id"]})
                                for x in _notas_sem_pdf(conn, m, so))]})
    if c.get("entidade_id"):
        faltas = protocolo.faltas_consorcio(conn, c, ms)
        consorciadas = conn.execute("SELECT 1 FROM entidade_consorciadas WHERE consorcio_id=?",
                                    (c["entidade_id"],)).fetchone()
        if consorciadas:
            # FRC (2026-10-09): a dashboard gera a FRC sem assinatura na etapa 3; o que vai ao orgao e' a ASSINADA,
            # anexada aqui como documento `fatura` (uma por medicao). Arrastar e soltar no proprio item.
            for m in ms:
                # issue #169: so' conta a assinada ligada a' FRC vigente e nao desatualizada (frc.assinada)
                a = frc.assinada(conn, m["id"])
                d = a["documento"]
                # issue #148: a FRC gerada (sem assinatura) vigente, para a etapa 4 oferecer baixa-la; desatualizada
                # (as notas mudaram depois dela) nao se oferece: assinaria valores velhos
                g = None if d else a["frc"]
                if a["recusa"]:         # nao se justifica: o envio fica bloqueado (protocolo.frc_recusadas)
                    curtos.append("FRC fora do cadastro" if a["recusa"] == frc.SEM_CADASTRO
                                  else "Sem espelho para a FRC" if a["recusa"] == frc.SEM_ESPELHO
                                  else "FRC assinada não é a da FRC vigente")
                detalhe = (f"Assinada anexada · {d['nome']}" if d else a["recusa"] if a["recusa"]
                           else "Falta a assinada: as notas mudaram depois da FRC gerada; gere de novo na etapa 3 "
                                "(Nota fiscal), assine no DocuSign e anexe aqui" if g and g["desatualizada"]
                           else "Falta a assinada: baixe a FRC gerada, assine no DocuSign e anexe aqui" if g
                           else "Falta a FRC assinada: gere na etapa 3 (Nota fiscal), assine no DocuSign e anexe aqui")
                itens.append({"chave": f"frc:{m['id']}", "medicao_id": m["id"],
                              "rotulo": "FRC assinada" + (f" · {medicoes.titulo(m)}" if len(ms) > 1 else ""),
                              "detalhe": detalhe, "frc_gerada": g["numero"] if g and not g["desatualizada"] else None,
                              "estado": "ok" if d else "falta", "acao": None if d else "anexar_frc",
                              "bloqueia": bool(a["recusa"])})
            notas_faltam = [f for f in faltas if not f.endswith("FRC assinada não anexada")]
            itens.append({"chave": "consorcio", "rotulo": "Notas das consorciadas",
                          "detalhe": "; ".join(notas_faltam) or "todas anexadas",
                          "estado": "falta" if notas_faltam else "ok"})
            curtos += faltas
    natureza = "execucao" if any(m["tipo"] != "reajuste" for m in ms) else "reajuste"
    ex = documentos.exigidos(conn, c["id"], natureza)
    varias = len(ex["entidades"]) > 1
    escolha = {x["chave"]: x for x in oferecidas} if oferecidas else None
    for eid in ex["entidades"] if ex["tipos"] else []:
        ent = dict(conn.execute("SELECT * FROM entidades WHERE id=?", (eid,)).fetchone())
        nome = ent["nome_curto"] or ent["nome"]
        estado, msgs = "ok", []
        for t in ex["tipos"]:
            rot = documentos.ROTULO.get(t["chave"], t["nome"])
            x = escolha.get(f"{eid}:{t['chave']}") if escolha is not None else None
            if x is not None and not x["marcada"]:
                est, msg = "falta", f"{rot} {'sem certidão' if x['certidao_id'] is None else 'fora do envio'}"
                msgs.append(msg)
                estado = max(estado, est, key=_PIOR.get)
                continue
            s = documentos.situacao(conn, eid, t, hoje) if x is None else {
                "situacao": x["situacao"], "certidao": {"validade": x["validade"]},
                "dias": (datetime.date.fromisoformat(x["validade"]) - hoje).days}
            if s["situacao"] == "vencida":
                est, msg = "vencida", f"{rot} vencida em {_br(s['certidao']['validade'], '%d/%m')}"
            elif s["situacao"] == "faltando":
                est, msg = "falta", f"{rot} sem certidão"
            elif s["situacao"] in ("ok", "vencendo") and s["dias"] < AVISO_DIAS:
                est, msg = "aviso", f"{rot} vence hoje" if s["dias"] == 0 else \
                    f"{rot} vence em {texto.dias(s['dias'])}"
            else:
                continue
            msgs.append(msg)
            estado = max(estado, est, key=_PIOR.get)
        item = {"chave": f"certidoes:{ent['chave'] or eid}", "rotulo": f"Certidões {nome} ({len(ex['tipos'])})",
                "detalhe": " · ".join(msgs) or "todas válidas", "estado": estado, "entidade_id": eid}
        if estado in ("vencida", "falta"):
            item["acao"] = "anexar_certidao"
        itens.append(item)
        curtos += [f"{nome}: {x}" if varias else x for x in msgs]
    if ex["regularidade"] and "regularidade" in e.soltos:
        eid = ex["regularidade"]
        ent = dict(conn.execute("SELECT * FROM entidades WHERE id=?", (eid,)).fetchone())
        s = documentos.situacao_regularidade(conn, eid, hoje)
        mes = documentos._mes_br(s["esperada"])
        item = {"chave": f"regularidade:{ent['chave'] or eid}", "rotulo": "Regularidade mensal",
                "entidade_id": eid, "competencia": s["esperada"]}
        if s["situacao"] == "ok":
            item.update(detalhe=f"{s['competencia'][5:7]}/{s['competencia'][:4]}", estado="ok")
        else:
            vai = None if por_fora else s["competencia"]       # a ultima anexada, de um mes anterior: e' ela que vai no e-mail
            falta = f"O DP ainda não enviou o arquivo de {mes}"
            item.update(detalhe=falta + (f": vai o de {documentos._mes_br(vai)}" if vai else ""),
                        detalhe_por_fora=falta,         # a frase que o registro por fora confere (`faltas_externo`)
                        estado="falta", acao="anexar_regularidade", vai=vai)
            curtos.append(f"Regularidade de {documentos._mes_br(vai)} no lugar da de {mes}" if vai else "Falta a regularidade")
        itens.append(item)
    return itens, notas, curtos


def _tem_par(conn, m) -> bool:
    """Issue #959: outra medicao ativa de mesmo contrato, nº e competencia que `m`."""
    return conn.execute("SELECT 1 FROM medicoes WHERE contrato_id=? AND numero=? AND competencia=? AND id<>? "
                        "AND estado NOT IN ('cancelada', 'desistida')",
                        (m["contrato_id"], m["numero"], m["competencia"], m["id"])).fetchone() is not None


def _irmas(conn, c: dict, familia: str, o: dict, ms: list[dict], hoje: datetime.date) -> list[dict]:
    """Issue #172: onde medicao e reajuste vao no mesmo e-mail (SINFRA, Pref. VG), a irma (mesmo numero, o outro tipo
    do par execucao x reajuste) com nota emitida que ficou fora deste envio, para o registro por fora leva-la junto.
    Nao se oferece a irma bloqueada (FRC assinada que nao vale: o registro por fora contornaria o bloqueio; a certidao
    vencida deixou de bloquear, issue #956) nem a que tem envio proprio ja' montado ou assinado (o registro descartaria
    esse protocolo); rascunho nao conta."""
    regras = json.loads(o.get("regras") or "{}")
    if not protocolo.junta_naturezas(regras, o, protocolo._etapa(familia, _etapa(familia))):
        return []
    dentro = {m["id"] for m in ms}
    outro = {"execucao": "reajuste", "reajuste": "execucao"}
    achadas: dict[int, dict] = {}
    for m in ms:
        candidatas = list(conn.execute(
            "SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=? AND estado='nota_emitida' ORDER BY id",
            (c["id"], m["numero"], outro[m["tipo"]]))) if m["tipo"] in outro else []
        # decisao do dono de 09/12/2026: o projeto sem execucao de mesmo nº e competencia e o reajuste dele sao irmas
        o = medicoes.outra_metade(conn, m)
        if o is not None and "projeto" in (m["tipo"], o["tipo"]) and o["estado"] == "nota_emitida":
            candidatas.append(o)
        # issue #959: com o Projeto e a Execucao em series de nº proprias, o reajuste nº 4 do projeto de 03/2026 nao e'
        # irma da execucao nº 4 de 11/2026. A irma de outra competencia so' vem quando nem ela nem esta medicao tem par
        # na propria competencia (como `sincronizacao_rm._irma_valida`)
        candidatas = [r for r in candidatas if r["competencia"] == m["competencia"]
                      or not (_tem_par(conn, r) or _tem_par(conn, m))]
        for r in candidatas:
            if r["id"] in dentro or any(p["situacao"] != "rascunho" for p in _ativos(conn, _etapa(familia), r["id"])):
                continue
            # issue #589: o reajuste negativo absorvido nao tem nota propria e vai com a execucao, nao como irma
            if medicoes.absorvida(conn, r["id"]):
                continue
            # rodada 3 da PR #179: nem a irma com item que bloqueia (FRC assinada recusada, sem espelho, sem cadastro)
            if any(i.get("bloqueia") for i in _itens(conn, c, familia, [dict(r)], hoje)[0]):
                continue
            # issue #562 (revisor, rodada 2 da PR #581): a conferencia da irma, para o registro por fora pedir o motivo
            # quando so' ela diverge do espelho
            achadas[r["id"]] = {"medicao_id": r["id"], "titulo": medicoes.titulo(r), "tipo": r["tipo"],
                                "divergencias": notas.divergencias_da_medicao(conn, r["id"])}
    return list(achadas.values())


def _envio(conn, c: dict, familia: str, o: dict, ms: list[dict], protocolo_id: int | None,
           hoje: datetime.date) -> dict:
    # achado 12 da segunda revisao da PR #984: com o envio aberto, as certidoes seguem a escolha dele
    oferecidas = protocolo.certidoes_oferecidas(conn, protocolo._linha(conn, protocolo_id), hoje) if protocolo_id else None
    itens, nfs, curtos = _itens(conn, c, familia, ms, hoje, oferecidas)
    estados = {i["estado"] for i in itens}
    esperas = [x for m in ms if (x := espera(conn, m, c))]
    # issue #188: a espera vem antes do resto, porque e' ela que segura o envio
    # issue #956 (docs/adr/0002, 07/12/2026): a certidao vencida nao bloqueia; vai com alerta, como pendencia
    situacao = "esperando" if esperas else \
        "bloqueado" if any(i.get("bloqueia") for i in itens) else \
        "pendente" if estados & {"falta", "vencida"} else "a_pedido" if o["chave"] == "pref-cuiaba" else "pronto"
    if esperas:
        curtos = [esperas[0]["texto"].capitalize(), *curtos]
    # rodada 4 da PR #179: o pacote montado com a FRC assinada anterior bloqueia o envio; a lista mostra
    elif protocolo_id and (r := [x for x in protocolo.frc_recusadas(conn, protocolo._linha(conn, protocolo_id))
                                 if x in protocolo.PACOTE_SEM_A_FRC_VIGENTE]):
        situacao = "bloqueado"
        curtos.append("Pacote com a FRC assinada anterior: monte de novo" if r[0] == protocolo.PACOTE_FRC_VELHA
                      else "Pacote sem a FRC assinada: monte de novo")
    # issue #873: o pacote montado com as notas de antes tambem bloqueia, e a lista mostra
    elif protocolo_id and protocolo.notas_do_pacote_mudaram(conn, protocolo._linha(conn, protocolo_id)):
        situacao = "bloqueado"
        curtos.append("Pacote com as notas de antes: monte de novo")
    # issue #956: a escolha das certidoes mudou depois da montagem
    elif protocolo_id and protocolo.certidoes_do_pacote_mudaram(conn, protocolo._linha(conn, protocolo_id), hoje):
        situacao = "bloqueado"
        curtos.append("Pacote com as certidões de antes: monte de novo")
    ids = sorted(m["id"] for m in ms)
    # issue #589: o reajuste que o espelho descontou saiu na nota da execucao: o envio dela vale o liquido do par
    cobradas = [m for m in ms if not medicoes.absorvida(conn, m["id"])] or ms
    emitida = max((m["desde"] for m in ms if m.get("desde")), default=None)
    return {"chave": f"c{c['id']}:" + "-".join(f"m{i}" for i in ids), "contrato_id": c["id"],
            # `nome_curto`: a busca da tela acha a obra tambem pelo nome de antes
            **nome_obra.campos(c), "nome_curto": c.get("nome_curto"), "orgao": _grupo(familia, o),
            "orgao_sub": SUB_SINFRA.get(o["chave"]) if familia == "sinfra" else None, "familia": familia,
            "grupo": _grupo(familia, o), "a_pedido": o["chave"] == "pref-cuiaba", "medicao_ids": ids,
            "descricao": _descricao(ms), "notas": nfs, "espera": esperas[0] if esperas else None,
            "valor_centavos": sum(medicoes.valor_do_par(conn, m["id"], m.get("valor_centavos")) or 0 for m in cobradas),
            "emitida_em": emitida,
            "dias": (hoje - datetime.date.fromisoformat(emitida)).days if emitida else None,
            "situacao": situacao, "aviso": " · ".join(dict.fromkeys(curtos)) or None, "itens": itens,
            "protocolo_id": protocolo_id, "irmas": _irmas(conn, c, familia, o, ms, hoje),
            # issue #562: a conferencia das notas contra o espelho, campo a campo (grau divergente pede o motivo no
            # envio; arredondamento so' avisa), e a nota maior que a medicao
            "divergencias": [d for m in ms for d in notas.divergencias_da_medicao(conn, m["id"])],
            "acima_da_medicao": [x for m in ms for x in notas.acima_da_medicao(conn, m["id"])],
            # so' leitura (16/10/2026): o envio comecado cujo e-mail pode estar saindo; a pagina da medicao so' oferece "Liberar envio preso" com ele
            "envio_reservado_em": (conn.execute("SELECT envio_reservado_em FROM protocolos WHERE id=?", (protocolo_id,)).fetchone() or [None])[0]
            if protocolo_id else None,
            # de quem sao os Enviados a conferir antes de liberar
            "reservado_por": (conn.execute("SELECT u.nome FROM protocolos p JOIN usuarios u ON u.id=p.envio_reservado_por "
                                           "WHERE p.id=?", (protocolo_id,)).fetchone() or [None])[0]
            if protocolo_id else None,
            # o e-mail saiu e falta a marca final: a tela oferece concluir o registro, no lugar de liberar
            "envio_ja_saiu": envio_reserva.ja_saiu(conn, "protocolos", protocolo_id) if protocolo_id else None,
            # issue #1018: o e-mail que um pedido vivo esta' enviando agora (anexo N de M); sem ele, a reserva e' retida
            "envio_andamento": andamento_envio.ler("protocolos", protocolo_id) if protocolo_id else None}


# --- lista -----------------------------------------------------------------------------------------

def _agrupar(conn, familia: str, regras: dict, o: dict, ms: list[dict]) -> dict[tuple, list[dict]]:
    """Os envios de um contrato: protocolo ja' iniciado manda; senao a regra do orgao (competencia ou um por medicao).
    Tambem confere, no registro por fora, que as medicoes pedidas sao um envio da lista (gate Sol S1, PR #178)."""
    etapa = _etapa(familia)
    junta = protocolo.junta_naturezas(regras, o, protocolo._etapa(familia, etapa))
    grupos: dict[tuple, list[dict]] = {}
    for m in ms:
        ativos = _ativos(conn, etapa, m["id"])
        k = ("p", ativos[0]["id"]) if ativos else ("c", m["competencia"]) if junta else ("m", m["id"])
        grupos.setdefault(k, []).append(m)
    return grupos


def a_enviar(conn, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    por_contrato: dict[int, list[dict]] = {}
    for m in medicoes.em_andamento(conn, estado="nota_emitida"):
        if m["recebe_sem_protocolo"]:
            continue                          # #743: a obra sem o passo "Envio da nota" nao envia a nota ao orgao
        por_contrato.setdefault(m["contrato_id"], []).append(m)
    envios = []
    for cid, ms in por_contrato.items():
        c = protocolo._contrato(conn, cid)
        if not c.get("orgao_id"):
            continue                          # sem orgao no cadastro nao ha para quem mandar
        familia, regras, o = protocolo._orgao(conn, c)
        for k, gm in _agrupar(conn, familia, regras, o, ms).items():
            envios.append(_envio(conn, c, familia, o, gm, k[1] if k[0] == "p" else None, hoje))
    contadores = {"Todas": len(envios)}
    for x in envios:
        contadores[x["grupo"]] = contadores.get(x["grupo"], 0) + 1
    return {"envios": envios, "contadores": contadores}


# --- iniciar, detalhe, enviar ----------------------------------------------------------------------

def iniciar(conn, usuario_id: int, contrato_id: int, medicao_ids: list[int], numero_oficio: str | None = None,
            manter: bool = False, descartar_carta: bool = False) -> int:
    """Cria (ou devolve) o protocolo do envio. Outra composicao (juntar/separar) refaz o que nao foi enviado, com os
    documentos, os links e a escolha das certidoes dele. A carta que alguem ja' montou ou assinou so' se descarta com
    `descartar_carta` (protocolo.CartaPronta).
    `manter` (issue #925, a abertura automatica do passo): com protocolo ativo de alguma destas medicoes, devolve esse
    e nao recompoe; a lista lida na tela pode ser anterior a um juntar feito noutra aba."""
    c = protocolo._contrato(conn, contrato_id)
    familia, regras, o = protocolo._orgao(conn, c)
    etapa = _etapa(familia)
    e = protocolo._etapa(familia, etapa)
    ids = sorted(set(medicao_ids or []))
    if not ids:
        raise ValueError("Escolha ao menos uma medição")
    for mid in ids:
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
        if m is None or m["contrato_id"] != contrato_id:
            raise ValueError("Medição de outro contrato")
        if m["estado"] != "nota_emitida":
            raise ValueError(f"{medicoes.titulo(m)} não está com a nota emitida ({m['estado']})")
        recusar_se_espera(conn, m, c)
    if len(ids) > 1 and not protocolo.junta_naturezas(regras, o, e):
        raise ValueError("Neste órgão cada nota vai no seu e-mail (um ofício por nota)")
    canon = None
    if e.carta and numero_oficio:
        sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?",
                             (c["entidade_id"],)).fetchone()["sigla_oficio"] if c.get("entidade_id") else "LT"
        canon = oficios.canonico(numero_oficio, sigla, tempo.hoje_local().year)
    # issue #925: o passo Envio da nota abre o envio sozinho; a leitura do que ja' existe e a criacao vao na mesma
    # transacao, para duas abas abertas ao mesmo tempo nao criarem dois protocolos (a segunda devolve o da primeira)
    with db.mutacao(conn):
        ativos = {p["id"]: p for mid in ids for p in _ativos(conn, etapa, mid)}
        for p in ativos.values():
            atuais = sorted(r[0] for r in conn.execute("SELECT medicao_id FROM protocolo_medicoes WHERE protocolo_id=?",
                                                       (p["id"],)))
            if atuais == ids and (canon is None or canon == p["numero_oficio"]):
                return p["id"]
        if manter and ativos:
            return min(ativos)
        anterior = None if numero_oficio else next((p for p in ativos.values() if p["numero_oficio"]), None)
        if not descartar_carta and (pronta := next((p for p in ativos.values() if p["situacao"] in ("montado", "assinado")), None)):
            raise protocolo.CartaPronta(conn, pronta)
        for p in ativos.values():
            protocolo.descartar(conn, usuario_id, p["id"], "Envio recomposto na página Notas")
        novo = protocolo.criar(conn, usuario_id, contrato_id, etapa, ids, anterior["numero_oficio"] if anterior else numero_oficio,
                               herdado_de=anterior["id"] if anterior else None)
        protocolo.herdar(conn, usuario_id, list(ativos.values()), novo)
        return novo


def _paginas(conn, p: dict, familia: str, regras: dict, hoje: datetime.date) -> list[str]:
    """O que vai dentro do PDF unico, na ordem de `montar` (MTPAR: oficio, NF, municipal, trabalhista...). Issue #956
    (P39): na MTPAR com mais de uma NF, cada carta vem seguida da sua nota."""
    e = protocolo._etapa(familia, p["etapa"])
    ms = protocolo._medicoes(conn, p["id"])
    out = ["Capa"] if e.capa else []
    cartas = protocolo.oficios_previstos(conn, p)
    por_nf = len(cartas) > 1
    for parte in e.partes:
        if parte == "carta":
            if por_nf:
                docs = protocolo._docs_nota(conn, [m["id"] for m in ms])
                for c in cartas:
                    out.append(f"Ofício {oficios.na_carta(c['numero_oficio'])}")
                    out += [f"NF {c['nf']}"] * max(1, sum(protocolo.chave_nf(d) == c["nf"] for d in docs
                                                          if d["tipo_doc"] != "fatura"))
            else:
                out.append(f"Ofício {oficios.na_carta(p['numero_oficio'])}" if p["numero_oficio"] else "Ofício")
        elif parte == "notas":
            out += [("FRC " if d["tipo_doc"] == "fatura" else "NF ") + (d["numero_nf"] or d["nome"])
                    for d in protocolo._docs_nota(conn, [m["id"] for m in ms])
                    if not (por_nf and d["tipo_doc"] != "fatura")]
        elif parte == "certidoes":      # issue #956: as escolhidas (no pacote montado, as que ele levou)
            out += [f"Certidão {documentos.ROTULO.get(x['chave'].split(':')[1], x['rotulo'])} – {x['entidade']}"
                    for x in protocolo.certidoes_que_vao(conn, p, hoje)]
        elif parte == "pecas":
            out += [x["nome"] for x in protocolo._pecas(conn, p["id"]) if x["ext"] == "pdf" and x["tipo"] != protocolo.ANEXO]
    return out


def detalhe_envio(conn, protocolo_id: int, remetente: str | None = None, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    p = protocolo._linha(conn, protocolo_id)
    if p["etapa"] not in ("nota", "unico"):
        raise ValueError("Este protocolo não é de envio de nota")
    c = protocolo._contrato(conn, p["contrato_id"])
    familia, regras, o = protocolo._orgao(conn, c)
    e = protocolo._etapa(familia, p["etapa"])
    mids = {m["id"] for m in protocolo._medicoes(conn, protocolo_id)}
    ms = [m for m in medicoes.em_andamento(conn, contrato_id=c["id"]) if m["id"] in mids]
    pv = protocolo.previa_envio(conn, [protocolo_id], remetente=remetente, hoje=hoje)
    mudou = protocolo.apostilamento_mudou(conn, p)          # issue #278
    # issue #873: as notas que vao ao orgao mudaram depois da montagem; issue #956: as certidoes escolhidas tambem
    # achado 2 da segunda revisao da PR #984: a certidao renovada depois da montagem pede montar de novo, sem bloquear
    renovadas = protocolo.certidoes_renovadas(conn, p, hoje)
    # quarta rodada: no pacote de antes da 115, a exigida anexada depois da montagem tambem pede montar de novo
    anexadas = [protocolo._nome_da_certidao(x) for x in protocolo.certidoes_anexadas_depois(conn, p, hoje)]
    remontar = (mudou is not None or protocolo.texto_nao_guardado(conn, p) is not None
                or protocolo.notas_do_pacote_mudaram(conn, p) is not None
                or protocolo.certidoes_do_pacote_mudaram(conn, p, hoje) is not None or bool(renovadas)
                or bool(anexadas)
                # o "A/C" que o cadastro trocou: a janela manda montar a carta de novo
                or any(x["codigo"] == "carta_ac" for x in pv["pendencias"])
                # quinta rodada: a revogada que o pacote levou (a duvidosa do pacote antigo nao trava, mas pede montar)
                or any(x.get("revogada") for x in protocolo.certidoes_oferecidas(conn, p, hoje)))
    carta = None
    if e.carta:
        try:
            corpo = p["corpo_carta"] or protocolo.corpo_padrao(conn, protocolo_id)
        except ValueError:
            corpo = None
        cartas = protocolo.oficios_previstos(conn, p)
        carta = {"oficio": protocolo._e_lista([oficios.na_carta(x["numero_oficio"]) for x in cartas]) if cartas
                 else oficios.na_carta(p["numero_oficio"]) if p["numero_oficio"] else None,
                 # issue #956 (P20, P39): cada carta do pacote (uma por NF na MTPAR) e a conferencia do assinado, que roda
                 # em segundo plano e fica gravada (a tela mostra o selo e a janela lista o que ela apontou)
                 "cartas": [{"numero_oficio": x["numero_oficio"], "na_carta": oficios.na_carta(x["numero_oficio"]),
                             "nf": x["nf"]} for x in cartas],
                 "conferencia": conferencia_cartas.ler(p["conferencia"]) if p["assinado_arquivo"] else None,
                 # #1090: a data que a pessoa informou na ultima montagem; a tela comeca o campo nela (montar de novo
                 # nao a perde); sem ela, o campo comeca em hoje
                 "data": protocolo.data_da_carta(conn, p),
                 "corpo": protocolo.para_tela(corpo),                                           # issue #448
                 "paginas": _paginas(conn, p, familia, regras, hoje), "montado": bool(p["montado_arquivo"]),
                 "assinado": bool(p["assinado_arquivo"]),
                 "nome_arquivo": protocolo.nome_arquivo(conn, p) if p["montado_arquivo"] else None}
    return {"envio": _envio(conn, c, familia, o, ms, protocolo_id, hoje) if ms else None, "familia": familia,
            "etapa": p["etapa"], "protocolo_id": protocolo_id, "situacao_protocolo": p["situacao"], "carta": carta,
            "previa": {k: pv[k] for k in ("para", "copia", "assunto", "corpo", "anexos", "total", "limite", "links")},
            # issue #956: a janela de confirmacao lista o que falta e, em alerta, a certidao que vai vencida; o envio
            # manda a lista confirmada e a escolha das certidoes (`certidoes`, as chaves; `certidoes_oferecidas`, a lista
            # da escolha, com a emissao e a validade de cada uma)
            "bloqueio": pv["bloqueio"], "pendencias": [x["mensagem"] for x in pv["pendencias"]],
            # achado 9: o codigo de cada pendencia, para a janela separar o que falta do que so' avisa
            "pendencias_itens": [{"codigo": x["codigo"], "mensagem": x["mensagem"]} for x in pv["pendencias"]],
            "renovadas": renovadas, "anexadas": anexadas,
            "vencidas": [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == protocolo.CERTIDAO_VENCIDA],
            "certidoes": pv["certidoes"], "certidoes_oferecidas": protocolo.certidoes_oferecidas(conn, p, hoje),
            # issue #278: reajuste sem apostilamento que cubra a competencia: o envio pede justificativa escrita;
            # `remontar`: o termo mudou depois da montagem e o pacote tem de ser montado de novo (o bloqueio diz isso);
            # `remontar_liberado`: todo motivo do bloqueio e' de montar de novo (issue #448: a FRC velha no pacote junto
            # com o termo mudado, sim)
            "exige_justificativa": pv["exige_justificativa"],
            # issue #448: o pacote de antes sem o texto guardado tambem pede montar de novo
            "remontar": remontar, "remontar_liberado": remontar and all(
                x.startswith(protocolo.MOTIVOS_DE_MONTAR_DE_NOVO) for x in protocolo.motivos_bloqueio(conn, p, hoje)),
            "extras": [{"id": x["id"], "nome": x["nome"], "tamanho": x["tamanho"]}
                       for x in protocolo._pecas(conn, protocolo_id) if x["tipo"] == protocolo.ANEXO]}


def enviar(conn, usuario: dict, protocolo_id: int, para: list[str], copia: list[str], assunto: str, corpo: str,
           justificativa: str | None, cco: list[str] | None = None, *, anexos_previa: list[dict],
           confirmadas: list[str] | None = None, certidoes_previa: list[str] | None = None,
           links_previa: list[int] | None = None, sugeridos: dict | None = None) -> int:
    """Envia pelo Outlook de quem esta' logado e marca `protocolada` (protocolo.enviar). Bloqueio -> protocolo.Bloqueio.
    `anexos_previa` (issue #100): os anexos que a tela mostrou; se o servidor montar outros, recusa antes de reservar
    (protocolo.AnexosMudaram). Obrigatorio (gate Sol S1, PR #141): None nao vira envio sem conferencia.
    `confirmadas` (issue #213): o que falta e a certidao que vai vencida, confirmados na janela; sem ela ou diferente ->
    protocolo.ConfirmarPendencias. Issue #956: nenhum motivo e' pedido por isso (a `justificativa` fica so' para o
    reajuste sem apostilamento e a nota divergente); `certidoes_previa`, a escolha das certidoes que a previa mostrou."""
    if anexos_previa is None:
        raise ValueError("Faltam os anexos da prévia: abra a prévia de novo para conferir o que vai no e-mail")
    p = protocolo._linha(conn, protocolo_id)
    if p["etapa"] not in ("nota", "unico"):
        raise ValueError("Este protocolo não é de envio de nota")
    # issue #188: a espera pela outra metade e' conferida dentro de protocolo.enviar, sob o lock da reserva
    # issue #1018: o andamento (anexo N de M) fica legivel pela tela enquanto este pedido envia
    with andamento_envio.acompanhar("protocolos", protocolo_id):
        return protocolo.enviar(conn, usuario, [protocolo_id], para, copia, assunto, corpo, justificativa, cco=cco,
                                anexos_previa=anexos_previa, confirmadas=confirmadas,
                                certidoes_previa=certidoes_previa, links_previa=links_previa, sugeridos=sugeridos)


# --- envio feito por fora --------------------------------------------------------------------------

def _e_email(dados: bytes) -> bool:
    """E-mail salvo: nao comeca por assinatura de binario, From com endereco de verdade, Date interpretavel e To ou
    Subject preenchido (gate Sol S3, 10/10/2026: "From: x" e "Date: y" digitados num texto passavam). A data NAO e'
    comparada com a do envio informado: fuso e reencaminhamento tornariam isso fragil."""
    if dados.startswith(BINARIOS):
        return False
    try:
        cab = BytesParser(policy=policy.default).parsebytes(dados, headersonly=True)
        _, endereco = parseaddr(str(cab.get("From") or ""))
        usuario, _, dominio = endereco.rpartition("@")
        if not usuario or "." not in dominio:
            return False
        parsedate_to_datetime(str(cab.get("Date") or ""))
        return any(str(cab.get(k) or "").strip() for k in ("To", "Subject"))
    except Exception:       # cabecalho torto quebra o parser de varios jeitos: para nos e' "nao e' e-mail"
        return False


def _conferir_externo(conn, ids: list[int], irmas: set[int]) -> list[dict]:
    """As medicoes do registro por fora, conferidas. Roda antes de gravar o .eml e de novo DENTRO da transacao
    (revisor da PR #178): outro registro ou envio entre as duas leituras nao pode passar. Recusa a medicao fora de
    `nota_emitida`, contratos diferentes, protocolo com o e-mail saindo pelo sistema (ou que saiu e espera a conclusao do
    registro; o preso, que o sistema nao sabe se saiu, o registro por fora encerra) e, em
    `irmas` (as que a tela juntou a' medicao da pagina), a que `_irmas` nao ofereceria."""
    ms = []
    for mid in ids:
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
        if m is None:
            raise ValueError(f"Medição {mid} não encontrada")
        if m["estado"] != "nota_emitida":
            raise ValueError(f"{medicoes.titulo(m)} não está com a nota emitida ({m['estado']})")
        ms.append(dict(m))
    for m in ms:
        recusar_se_espera(conn, m)                     # issue #188: o registro por fora tambem espera
    if len({m["contrato_id"] for m in ms}) > 1:       # issue #172: um e-mail e' de um contrato so'
        raise ValueError("Medição de outro contrato")
    for m in ms:
        for p in (p for etapa in ("nota", "unico") for p in _ativos(conn, etapa, m["id"])):
            try:
                envio_reserva.conferir_por_fora(conn, "protocolos", p["id"])
            except envio_reserva.EnvioEmAndamento as e:
                raise ValueError(f"{medicoes.titulo(m)}: {e}") from None
    principais = [m for m in ms if m["id"] not in irmas]
    if len(principais) > 1 or irmas:
        c = protocolo._contrato(conn, ms[0]["contrato_id"])
        familia, regras, o = protocolo._orgao(conn, c)
    if len(principais) > 1:
        # gate Sol S1 (PR #178): varias medicoes so' como um envio da lista (o cliente nao escolhe o que junta)
        grupos = _agrupar(conn, familia, regras, o, medicoes.em_andamento(conn, contrato_id=c["id"],
                                                                          estado="nota_emitida"))
        if sorted(m["id"] for m in principais) not in [sorted(m["id"] for m in g) for g in grupos.values()]:
            raise ValueError("Estas medições não vão no mesmo envio: registre cada uma no envio dela")
    if irmas:
        validas = {i["medicao_id"] for i in _irmas(conn, c, familia, o, principais, tempo.hoje_local())}
        for m in ms:
            if m["id"] in irmas and m["id"] not in validas:
                raise ValueError(f"{medicoes.titulo(m)} não pode ir neste registro (envio próprio montado ou "
                                 "assinado, bloqueio ou órgão que tramita separado): registre-a no envio dela")
    return ms


REGISTRO_EXTERNO = "o registro do envio"      # issue #230: o que a confirmacao do que falta libera aqui


def faltas_externo(conn, ms: list[dict], hoje: datetime.date | None = None) -> list[dict]:
    """Issue #230: o que falta no registro por fora, na regra do envio (#213): os itens do envio em falta ou vencidos
    e a FRC recusada, um por linha ("<item>: <detalhe>"). So' avisa: o registro por fora nao ganha bloqueio novo. A
    certidao vencida vem marcada (`vencida`) para a auditoria a gravar a parte (issue #956), sem motivo pedido."""
    c = protocolo._contrato(conn, ms[0]["contrato_id"])
    if not c.get("orgao_id"):
        # issue #562 (gate Sol, rodada 1 da PR #581): sem orgao no cadastro nao ha' itens do envio a conferir, mas a
        # nota que espera o "Validar" (issue #996) continua pedindo a confirmacao
        return protocolo.notas_a_validar(conn, ms)
    familia, _, _ = protocolo._orgao(conn, c)
    itens = _itens(conn, c, familia, ms, hoje or tempo.hoje_local(), por_fora=True)[0]
    # issue #278 (revisor, rodada 1 da PR #435): o reajuste sem termo que cubra a competencia, como no envio pelo
    # sistema (MT-PAR e Prefeitura); com ele, a observacao faz as vezes da justificativa (`_conferir_observacao`)
    # issue #996: a nota que espera o "Validar" do passo Notas entra na lista do que falta (sem motivo escrito)
    # issue #956 (docs/adr/0002, emenda de 07/12/2026): a certidao vencida passa com a confirmacao, sem justificativa;
    # `vencida` marca o item para a auditoria
    return protocolo.faltas_de_apostilamento(protocolo.apostilamentos(conn, familia, ms)) + [
        {"codigo": i["chave"].split(":")[0], "mensagem": f"{i['rotulo']}: {i['detalhe']}",
         **({"vencida": True} if i["estado"] == "vencida" else {})} for i in itens
        if i["estado"] in ("falta", "vencida") or i.get("bloqueia")] + protocolo.notas_a_validar(conn, ms)


OBSERVACAO_SEM_APOSTILAMENTO = ("Sem apostilamento que cubra a competência do reajuste: a observação faz as vezes da "
                                f"justificativa e precisa de pelo menos {protocolo.MIN_JUSTIFICATIVA} caracteres")


def _conferir_observacao(faltas: list[dict], obs: str) -> None:
    if any(x["codigo"] == protocolo.SEM_APOSTILAMENTO for x in faltas) and len(obs) < protocolo.MIN_JUSTIFICATIVA:
        raise ValueError(OBSERVACAO_SEM_APOSTILAMENTO)


SEM_OBSERVACAO = ("Informe a observação (como e para quem a nota foi enviada), o nº do ofício, o processo ou link do "
                  "SIGA, ou o .eml do envio")
TETO_NUMERO_PROCESSO = 100      # o nº do processo; o link do SIGA vai ate' `TETO_PROCESSO_OU_LINK`
TETO_PROCESSO_OU_LINK = 300


def processo_ou_link(texto: str | None) -> tuple[str | None, str | None]:
    """O campo "Processo ou link do SIGA" (pagina da medicao, 04/12/2026): (nº do processo, codigo do SIGA). O link de
    acompanhamento (https://...) vira o codigo (`siga.extrair_codigo`: outro dominio ou sem codigo recusa); o resto e'
    o nº do processo no orgao, ate' `TETO_NUMERO_PROCESSO`."""
    from app import siga
    texto = (texto or "").strip()
    if not texto:
        return None, None
    if len(texto) > TETO_PROCESSO_OU_LINK:
        raise ValueError(f"Processo ou link do SIGA longo demais (até {TETO_PROCESSO_OU_LINK} caracteres)")
    if texto.lower().startswith(("http://", "https://")):
        return None, siga.extrair_codigo(texto)
    if len(texto) > TETO_NUMERO_PROCESSO:
        raise ValueError(f"Número do processo longo demais (até {TETO_NUMERO_PROCESSO} caracteres; o link do SIGA "
                         "começa com https://)")
    return texto, None


def envio_externo(conn, usuario_id: int, medicao_ids: list[int], enviado_em: str, observacao: str | None,
                  eml: tuple[str, bytes] | None = None, irma_ids: list[int] | None = None,
                  confirmadas: list[str] | None = None, numero_oficio: str | None = None,
                  numero_processo: str | None = None) -> None:
    """A nota divergente do espelho deixou de pedir motivo escrito (issue #996, no lugar do #562): a que espera o
    "Validar" do passo Notas entra na lista do que falta, confirmada como o resto.
    `irma_ids` (issue #172): a irma marcada no formulario, alem das medicoes do envio (`medicao_ids`).
    `confirmadas` (issue #230): o que falta, confirmado no aviso; sem ela ou diferente -> protocolo.ConfirmarPendencias.
    `numero_oficio` (issue #231): o oficio digitado vai para o protocolo da medicao; vazio, o do ultimo envio dela.
    `numero_processo` (pagina da medicao, 04/12/2026): "Processo ou link do SIGA": o nº vai para o protocolo da medicao
    (o mesmo de `registrar_numero_orgao`); o link liga o processo do SIGA a' primeira medicao do envio.
    A certidao vencida passa com a confirmacao, sem justificativa (issue #956, docs/adr/0002): a auditoria grava quais
    iam vencidas. A observacao ("Como e para quem a nota foi enviada") e' opcional quando ha' oficio, processo ou .eml.
    Conferida aqui e de novo sob o lock."""
    irmas = set(irma_ids or [])
    ids = sorted(set(medicao_ids or []) | irmas)
    if not set(medicao_ids or []):
        raise ValueError("Escolha ao menos uma medição")
    if irmas & set(medicao_ids):                      # gate Sol S1 (PR #178): a irma nao vira "medicao do envio"
        raise ValueError("A mesma medição veio como do envio e como irmã: abra o registro de novo")
    try:
        data = datetime.date.fromisoformat(enviado_em)
    except (TypeError, ValueError):
        raise ValueError("Data do envio inválida (use AAAA-MM-DD)") from None
    tempo.conferir_data_digitada(data, "A data do envio")
    obs = (observacao or "").strip()
    processo, codigo_siga = processo_ou_link(numero_processo)
    if not obs and not (numero_oficio or "").strip() and not (numero_processo or "").strip() and not eml:
        raise ValueError(SEM_OBSERVACAO)
    ms = _conferir_externo(conn, ids, irmas)
    # o tempo parado conta do PRIMEIRO envio (#914): o ano velho digitado ficava para sempre, e o registro seguinte, com
    # a data certa, so' somava uma "Rev. 1"
    for m in ms:
        tempo.conferir_data_digitada(data, "A data do envio", desde=medicoes.primeiro_envio_da_nota(conn, m))
    oficio = _oficio_externo(conn, ms[0]["contrato_id"], numero_oficio, data)
    if eml:
        if len(eml[1]) > TETO_EML:
            raise ValueError("Arquivo .eml acima de 25 MB")
        if not _e_email(eml[1]):
            raise ValueError(NAO_E_EML)
    # #1080 (decisao do dono de 16/12: "o registro por fora deve permitir registrar o envio verdadeiro"): o que
    # faltava se confere no dia do envio informado, e nao hoje; a certidao valida naquele dia nao e' pendencia
    faltas = faltas_externo(conn, ms, data)
    protocolo._conferir_confirmacao(faltas, confirmadas, REGISTRO_EXTERNO)
    _conferir_observacao(faltas, obs)     # issue #278
    gravado: dict = {}
    try:
        _registrar_externo(conn, usuario_id, ids, irmas, data, obs, eml, gravado, confirmadas, oficio,
                           processo=processo, codigo_siga=codigo_siga)
    except BaseException:
        if gravado.get("novo"):
            _remover_eml_sem_registro(conn, gravado["rel"])
        raise


def _oficio_externo(conn, contrato_id: int, digitado: str | None, data: datetime.date) -> str | None:
    """Issue #231: o oficio digitado no registro por fora, normalizado como no envio pelo sistema (`iniciar`):
    `oficios.canonico` com a sigla da entidade do contrato (LT sem entidade; entidade sem sigla, CARTA-NNN-AAAA).
    O ano, sem ano digitado, e' o do envio: o oficio saiu naquela data."""
    texto = (digitado or "").strip()
    if not texto:
        return None
    c = protocolo._contrato(conn, contrato_id)
    sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?",
                         (c["entidade_id"],)).fetchone()["sigla_oficio"] if c.get("entidade_id") else "LT"
    return oficios.canonico(texto, sigla, data.year)


def _remover_eml_sem_registro(conn, rel: str) -> None:
    """Issue #180: o registro falhou no proprio COMMIT (ou a limpeza sob o lock falhou) depois de gravar um .eml que nao
    existia. O banco voltou atras; o arquivo sai, sob o lock de escrita, so' se nenhuma linha o cita: outro registro
    com o mesmo .eml que entrou depois do ROLLBACK e antes daqui o achou ja' gravado e o usa. Se nem isso der
    (disco ou banco fora), o arquivo fica: orfao e' melhor que registro apontando para o nada.
    So' le' o banco: o lock e' pego e devolvido com ROLLBACK, sem depender de um COMMIT que acabou de falhar."""
    proprio = not conn.in_transaction       # dentro de um envelope de fora, o lock ja' e' dele
    try:
        if proprio:
            conn.execute("BEGIN IMMEDIATE")
        try:
            # quem cita o .eml de `evidencias`: a evidencia da medicao e o envio por fora dos assinados
            # (`assinados_envio`, coluna `eml`), que grava na mesma pasta pelo mesmo sha
            if not conn.execute("SELECT 1 FROM medicao_documentos WHERE arquivo=? UNION ALL "
                                "SELECT 1 FROM medicao_assinados_envios WHERE eml=? LIMIT 1", (rel, rel)).fetchone():
                arquivos.caminho_seguro(rel).unlink(missing_ok=True)
        finally:
            if proprio:
                conn.rollback()
    except Exception:
        log.warning("Envio por fora: o .eml %s ficou na pasta sem registro (a limpeza falhou)", rel, exc_info=True)


def _registrar_externo(conn, usuario_id: int, ids: list[int], irmas: set[int], data: datetime.date, obs: str,
                       eml: tuple[str, bytes] | None, gravado: dict, confirmadas: list[str] | None = None,
                       oficio: str | None = None, processo: str | None = None,
                       codigo_siga: str | None = None) -> None:
    from app import siga        # import local, como em `processo_ou_link`
    rel = sha = None
    with db.mutacao(conn):
        try:
            ms = _conferir_externo(conn, ids, irmas)        # de novo, sob o lock: a corrida perdida e' recusada
            # issue #230: o que falta, de novo sob o lock; e' esta lista (nao a lida antes) que vai na auditoria e na
            # ressalva, que junta a observacao e a lista
            no_lock = faltas_externo(conn, ms, data)
            protocolo._conferir_confirmacao(no_lock, confirmadas, REGISTRO_EXTERNO)
            _conferir_observacao(no_lock, obs)
            faltam = [x["mensagem"] for x in no_lock]
            # issue #956: a certidao que ia vencida, a parte na auditoria (sem motivo pedido)
            vencidas = [x["mensagem"] for x in no_lock if x.get("vencida")]
            partes = [p for p in (obs, f"{protocolo.CONFIRMADO_COM_FALTA}{'; '.join(faltam)}" if faltam else "") if p]
            ressalva = "Envio feito por fora" + (f": {'; '.join(partes)}" if partes else "")
            if eml:     # gate Sol S2 (PR #178): depois das conferencias, para a recusa nao deixar arquivo solto
                # issue #180: anota se ESTE registro criou o arquivo; o que ja' existia (mesmo hash) nunca e' apagado
                ja_existia = (arquivos.pasta("evidencias") / f"{arquivos.sha_de(eml[1])}.eml").exists()
                rel, sha = arquivos.gravar_bytes("evidencias", eml[1], "eml")
                gravado.update(rel=rel, novo=not ja_existia)
            # issue #589: a execucao antes do reajuste: o reajuste negativo absorvido e' protocolado por ela
            ordem = sorted(ms, key=lambda x: x["tipo"] == "reajuste")
            encerradas = []
            for m in ordem:
                medicoes.registrar_protocolo(conn, usuario_id, m["id"], data.isoformat(),
                                             oficio or protocolo._oficio_da_medicao(conn, m["id"]), processo, "manual",
                                             apesar_das_pendencias=True, justificativa=ressalva)
                if faltam:      # quem confirmou e quando: o usuario e o carimbo da propria linha da auditoria
                    auditoria.registrar(conn, usuario_id, "protocolo.envio_confirmado", "medicao", m["id"], None,
                                        {"pendencias": faltam, **({"vencidas": vencidas} if vencidas else {})})
                conn.execute("UPDATE medicoes SET envio_origem='externo', envio_externo_em=?, envio_externo_obs=? "
                             "WHERE id=?", (data.isoformat(), obs or None, m["id"]))
                if rel:
                    conn.execute("INSERT OR IGNORE INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, "
                                 "arquivo, sha256, tamanho) VALUES (?,'operacao','evidencia_orgao',?,?,?,?,?)",
                                 (m["id"], (eml[0] or "envio.eml")[-200:], sha, rel, sha, len(eml[1])))
                for etapa in ("nota", "unico"):
                    for p in _ativos(conn, etapa, m["id"]):
                        if presa := envio_reserva.encerrar_por_fora(conn, "protocolos", p["id"]):
                            encerradas.append(presa)
                        protocolo.descartar(conn, usuario_id, p["id"], protocolo.POR_FORA)
            if codigo_siga:     # o link do SIGA: o processo liga a' primeira medicao do envio (como o protocolo por fora)
                siga.registrar_link_medicao(conn, usuario_id, ordem[0]["id"], codigo_siga, None)
            auditoria.registrar(conn, usuario_id, "notas.envio_externo", "medicao", ids[0], None,
                                {"medicoes": ids, "enviado_em": data.isoformat(), "observacao": obs or None, "eml": rel,
                                 **({"numero_oficio": oficio} if oficio else {}),       # issue #231
                                 **({"numero_processo": processo} if processo else {}),
                                 **({"codigo_siga": codigo_siga} if codigo_siga else {}),
                                 **({"reservas_encerradas": encerradas} if encerradas else {}),
                                 **({"vencidas": vencidas} if vencidas else {}),  # issue #956
                                 # revisor adversarial da PR #237: o registro do protocolo da medicao so' grava a
                                 # justificativa com certidao pendente; a ressalva "<observacao>; <lista>" fica aqui
                                 **({"confirmadas": faltam, "ressalva": "; ".join(p for p in (
                                     obs, protocolo.CONFIRMADO_COM_FALTA + "; ".join(faltam)) if p)}
                                    if faltam else {})})
        except BaseException:
            # gate Sol S1 (PR #199): ainda sob o lock de escrita, antes do ROLLBACK. O arquivo que ESTE registro criou
            # ninguem mais cita (so' este caminho grava .eml em evidencias, sempre sob o lock): sai sem consultar o
            # banco nem pegar o lock de novo. So' a falha no proprio COMMIT fica para `_remover_eml_sem_registro`.
            if gravado.get("novo"):
                try:
                    arquivos.caminho_seguro(gravado["rel"]).unlink(missing_ok=True)
                    gravado["novo"] = False
                except Exception:
                    pass
            raise


# --- aguardando pagamento --------------------------------------------------------------------------

def _protocolo_enviado(conn, medicao_id: int):
    return conn.execute(
        "SELECT p.id, p.numero_orgao, e.enviado_em FROM protocolo_medicoes pm JOIN protocolos p ON p.id=pm.protocolo_id "
        "JOIN envios e ON e.id=p.envio_id WHERE pm.medicao_id=? AND p.situacao='enviado' AND p.etapa IN ('nota','unico') "
        "ORDER BY p.id DESC LIMIT 1", (medicao_id,)).fetchone()


def _mesmo_envio_externo(conn, medicao_id: int, outra_id: int) -> bool:
    """As duas medicoes sao o par (mesma obra e nº) e o registro por fora vigente de cada uma e' o mesmo envio (mesmo
    dia e oficio, como a pagina da medicao os junta numa linha so')."""
    par = conn.execute("SELECT 1 FROM medicoes a JOIN medicoes b ON b.contrato_id=a.contrato_id AND b.numero=a.numero "
                       "WHERE a.id=? AND b.id=?", (medicao_id, outra_id)).fetchone()
    if par is None:
        return False
    def registro(mid):
        return conn.execute("SELECT data, numero_oficio FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' "
                            "AND desfeita_em IS NULL AND protocolo_id IS NULL ORDER BY id DESC LIMIT 1", (mid,)).fetchone()
    a, b = registro(medicao_id), registro(outra_id)
    return a is not None and b is not None and tuple(a) == tuple(b)


def _ultimo_protocolo(conn, medicao_id: int):
    return conn.execute("SELECT id, data, numero_processo FROM medicao_protocolos WHERE medicao_id=? "
                        "AND etapa='nota' AND desfeita_em IS NULL ORDER BY id DESC LIMIT 1", (medicao_id,)).fetchone()


def aguardando_pagamento(conn) -> list[dict]:
    out = []
    for r in conn.execute(
            f"SELECT m.*, {nome_obra.COLUNAS}, o.familia, o.chave AS orgao_chave, o.nome AS orgao_nome, {medicoes.SQL_VALOR} AS valor "
            "FROM medicoes m JOIN contratos c ON c.id=m.contrato_id LEFT JOIN orgaos o ON o.id=c.orgao_id "
            "WHERE m.estado='protocolada'"):
        p = _protocolo_enviado(conn, r["id"])
        mp = _ultimo_protocolo(conn, r["id"])
        if r["envio_origem"] == "externo":
            enviada = r["envio_externo_em"]
        elif p:
            enviada = tempo.para_local(datetime.datetime.fromisoformat(p["enviado_em"])).date().isoformat()
        else:
            enviada = mp["data"][:10] if mp else None
        numero = (p["numero_orgao"] if p else None) or (mp["numero_processo"] if mp else None)
        out.append({"medicao_id": r["id"], "contrato_id": r["contrato_id"],
                    **nome_obra.campos(r),
                    "orgao": _grupo(r["familia"], {"chave": r["orgao_chave"], "nome": r["orgao_nome"]})
                    if r["familia"] else None,
                    "descricao": medicoes.titulo(r).replace("Medição", "medição"),
                    # issue #360: o mesmo valor da linha das Medicoes (aprovado, senao pedido), nao o pedido
                    "valor_centavos": r["valor"],
                    "enviada_em": enviada, "numero_orgao": numero,
                    "familia": r["familia"], "origem": r["envio_origem"] or ("sistema" if p else None),
                    "protocolo_id": p["id"] if p else None,
                    "sem_numero_orgao": r["familia"] == "mtpar" and not numero})
    return sorted(out, key=lambda x: (x["enviada_em"] or "", x["medicao_id"]), reverse=True)


def registrar_numero_orgao(conn, usuario_id: int, medicao_id: int, numero: str) -> None:
    """D10: nº do SIGA (MTPAR). Envio pelo sistema: no protocolo; feito por fora: no registro do protocolo.
    Pagina da medicao (04/12/2026): aceita tambem o link de acompanhamento do SIGA (https://..., ate' 300), que liga o
    processo do codigo ao protocolo enviado (`protocolo.registrar_numero_orgao`, issue #328) ou, no envio por fora, a'
    medicao (`siga.registrar_link_medicao`); o nº gravado fica como esta'."""
    from app import siga
    texto = (numero or "").strip()
    if not texto:  # A-15 (10/10/2026): vazio apagava o numero gravado; nao ha' "apagar" na tela
        raise ValueError(protocolo.NUMERO_ORGAO_VAZIO)
    numero, codigo = processo_ou_link(texto)
    p = _protocolo_enviado(conn, medicao_id)
    if p:
        if codigo:
            # o par (execucao e reajuste no mesmo protocolo) salva o link uma vez por medicao: o mesmo link do mesmo
            # protocolo, de novo, ja' esta' gravado (a rota do protocolo continua recusando o repetido, issue #328)
            if codigo == siga.codigo_do_protocolo(conn, p["id"]):
                return
            protocolo.registrar_numero_orgao(conn, usuario_id, p["id"], "", None, link_siga=texto)
        else:
            protocolo.registrar_numero_orgao(conn, usuario_id, p["id"], numero, None)
        return
    mp = _ultimo_protocolo(conn, medicao_id)
    if mp is None:
        raise ValueError("Medição sem envio registrado")
    if codigo:
        with db.mutacao(conn):
            # o par registrado por fora no mesmo envio (mesmo dia e oficio): o processo ja' ligado a' outra metade e'
            # o deste envio, e o segundo Salvar nao muda nada
            ligado = conn.execute("SELECT medicao_id, protocolo_id FROM siga_processos WHERE codigo=? ORDER BY id LIMIT 1",
                                  (codigo,)).fetchone()
            if ligado is not None and ligado["protocolo_id"] is None and ligado["medicao_id"] not in (None, medicao_id) \
                    and _mesmo_envio_externo(conn, medicao_id, ligado["medicao_id"]):
                return
            siga.registrar_link_medicao(conn, usuario_id, medicao_id, codigo, mp["numero_processo"])
        return
    with db.mutacao(conn):
        conn.execute("UPDATE medicao_protocolos SET numero_processo=? WHERE id=?", (numero, mp["id"]))
        auditoria.registrar(conn, usuario_id, "medicao.numero_orgao", "medicao", medicao_id,
                            {"numero_processo": mp["numero_processo"]}, {"numero_processo": numero})

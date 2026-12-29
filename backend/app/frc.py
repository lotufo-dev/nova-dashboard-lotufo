"""FRC -- Fatura de Recebimento de Consorcio gerada pela dashboard (decisoes do dono, 2026-10-09).

Depois que cada consorciada emite a sua NFS-e contra o consorcio, a FRC (1 pagina) junta essas notas e vai ao
orgao com elas. A FRC e' SO' A SOMA das notas: bruto, INSS, IRRF, ISS e liquido vem da leitura de cada PDF
(nada de cota sobre a medicao), e nota sem leitura confiavel bloqueia a geracao.

As notas esperadas sao as saidas do espelho vigente da natureza da medicao (empresa x municipio, todas as
consorciadas); cada uma e' atendida pelo PDF de nota anexado na medicao (tipo_doc 'nfs') cujo CNPJ do
prestador e municipio, lidos do CONTEUDO, casam com ela -- nunca pelo nome do arquivo.

Uma FRC por linha de `medicoes` (medicao, reajuste e projeto separados). Sai padrao e SEM assinatura, em PDF e
em planilha; a assinada (DocuSign, por fora) entra no envio como documento `fatura` -- a gerada NAO conta como
a FRC do envio (fica em `frcs`, nunca em medicao_documentos). Formulario A = Integra BRT e Complexo Leblon,
desenhado sobre a FRC 21 real (14/09/2026); outro consorcio mostra INDISPONIVEL.
"""
import collections
import datetime
import hashlib
import io
import json
import re
import zipfile
from pathlib import Path

from fpdf import FPDF
from openpyxl import Workbook, load_workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.drawing.image import Image as ImagemXlsx
from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
from openpyxl.drawing.xdr import XDRPositiveSize2D
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

from app import arquivos, auditoria, carta, db, espelho, leitura_nfse, leitura_pdf, medicoes, tempo

INDISPONIVEL = "Geração da FRC ainda não disponível para este consórcio"
TRIBUTOS = ("inss", "irrf", "iss")


def _br(centavos: int) -> str:
    return espelho._fmt(centavos)


def _data_br(iso: str) -> str:
    return datetime.date.fromisoformat(iso[:10]).strftime("%d/%m/%Y")


def numero_na_frc(leitura: dict) -> str:
    """Numero da nota como a FRC imprime. O Centi (Guaxe) numera AAAA + 7 digitos ('20260000204'); a FRC 21 real
    escreve '2026204'. Os demais leiautes saem como lidos."""
    return _encurtado(leitura["numero"]) if leitura.get("leiaute") == "centi" else str(leitura["numero"])


def _encurtado(numero) -> str:
    """AAAA + 7 digitos -> AAAA + o numero sem os zeros ('20260000204' -> '2026204'); os demais como estao."""
    s = str(numero)
    return s[:4] + str(int(s[4:])) if len(s) == 11 and s[:2] == "20" else s


# --- consorcio, cadastro e numeracao -----------------------------------------------------------------

def _contexto(conn, medicao_id: int) -> tuple[dict, dict | None, dict | None]:
    """(medicao, entidade do consorcio ou None, cadastro da FRC ou None)."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    ent = conn.execute("SELECT e.* FROM contratos c JOIN entidades e ON e.id=c.entidade_id "
                       "WHERE c.id=? AND e.papel='consorcio'", (m["contrato_id"],)).fetchone()
    if ent is None:
        return dict(m), None, None
    cad = conn.execute("SELECT * FROM frc_consorcios WHERE consorcio=?", (ent["chave"],)).fetchone() \
        if ent["chave"] else None
    return dict(m), dict(ent), ({**dict(cad), "dados": json.loads(cad["dados"])} if cad else None)


def _vigente(conn, medicao_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM frcs WHERE medicao_id=? AND substituida_em IS NULL ORDER BY id DESC LIMIT 1",
                     (medicao_id,)).fetchone()
    return dict(r) if r else None


def ultima(conn, consorcio: str) -> int:
    """A ultima FRC registrada do consorcio: a semente (antes do sistema) ou a maior FRC vigente."""
    r = conn.execute("SELECT MAX(numero) FROM frcs WHERE consorcio=? AND substituida_em IS NULL",
                     (consorcio,)).fetchone()[0]
    semente = conn.execute("SELECT ultimo_anterior FROM frc_consorcios WHERE consorcio=?", (consorcio,)).fetchone()
    return max(r or 0, semente[0] if semente else 0)


# --- notas esperadas e notas anexadas ------------------------------------------------------------------

def _leitura(conn, doc: dict) -> dict:
    """A leitura guardada no anexo (migracao 032). Documento anexado antes dela: le o PDF uma vez e guarda."""
    if doc.get("leitura"):
        return json.loads(doc["leitura"])
    try:
        pdf = arquivos.caminho_seguro(doc["arquivo"]).read_bytes()
        lida = leitura_nfse.ler(leitura_pdf.texto_de_pdf_com_limite(pdf))
    except (OSError, ValueError, leitura_pdf.TextoInadequado):
        return {"ok": False, "motivo": "sem-texto", "leiaute": None}
    with db.mutacao(conn):
        conn.execute("UPDATE medicao_documentos SET leitura=? WHERE id=? AND leitura IS NULL",
                     (json.dumps(lida, ensure_ascii=False), doc["id"]))
    return lida


def valores(l: dict) -> tuple[dict | None, str | None]:
    """Bruto, INSS, IRRF, ISS, retencoes e liquido de uma nota lida -- ou o motivo de nao servir a' FRC.
    Tributo nao lido so' vale zero se o total de retencoes impresso fechar sem ele; e o liquido impresso tem
    que ser o bruto menos as retencoes (nota com PIS/COFINS retidos, por exemplo, nao fecha e bloqueia)."""
    bruto, liquido = l.get("valor_centavos"), l.get("liquido_centavos")
    if bruto is None or liquido is None:
        return None, "valor bruto ou líquido não lido na nota"
    partes = {t: l.get(f"{t}_centavos") for t in TRIBUTOS}
    soma = sum(v or 0 for v in partes.values())
    total = l.get("retencao_total_centavos")
    faltando = [t.upper() for t, v in partes.items() if v is None]
    if faltando and total is None:
        return None, f"{', '.join(faltando)} não lido{'s' if len(faltando) > 1 else ''} na nota"
    if total is not None and total != soma:
        return None, "INSS + IRRF + ISS não fecham com o total de retenções da nota"
    if bruto - soma != liquido:
        return None, "bruto menos retenções não fecha com o líquido da nota"
    return {"bruto": bruto, **{t: v or 0 for t, v in partes.items()}, "retencoes": soma, "liquido": liquido}, None


def _mesmo_municipio(a: str | None, b: str | None) -> bool:
    return bool(a and b) and a.strip().lower() == b.strip().lower()


def checklist(conn, m: dict) -> dict:
    """Saidas esperadas do espelho vigente (todas as empresas) com o PDF que atende cada uma.

    Casamento pelo que foi LIDO: empresa (CNPJ do prestador -> entidade) e municipio; senao empresa e valor
    exato. Mais de um PDF para a mesma saida: vale o ultimo anexado. PDF sem leitura (rascunho sem numero,
    leiaute desconhecido) e PDF lido que nao casa com nenhuma saida aparecem a' parte."""
    from app import notas          # import local: notas importa este modulo
    esp = notas._espelho_vigente(conn, m["id"])
    natureza = next(k for k, v in espelho.TIPO_POR_NATUREZA.items() if v == m["tipo"])
    saidas = [s for s in (esp["saidas"] if esp else []) if s["natureza"] == natureza]
    nomes = {r["chave"]: r["nome_curto"] or r["nome"] for r in conn.execute(
        "SELECT chave, nome, nome_curto FROM entidades WHERE chave IS NOT NULL")}
    por_cnpj = {r["cnpj"]: r["chave"] for r in conn.execute("SELECT cnpj, chave FROM entidades WHERE chave IS NOT NULL")}
    inativos = notas.documentos_inativos(conn, m["id"])
    lidas, nao_lidas = [], []
    for d in conn.execute("SELECT id, nome, arquivo, leitura FROM medicao_documentos WHERE medicao_id=? "
                          "AND tipo_doc='nfs' AND arquivo IS NOT NULL ORDER BY id DESC", (m["id"],)):
        if d["id"] in inativos:
            continue
        l = _leitura(conn, dict(d))
        if l.get("ok"):
            lidas.append({"documento_id": d["id"], "nome": d["nome"], "leitura": l,
                          "empresa": por_cnpj.get(l.get("prestador_cnpj"))})
        else:
            nao_lidas.append({"documento_id": d["id"], "nome": d["nome"], "motivo": l.get("motivo")})
    usados: set[int] = set()
    itens = []
    for s in saidas:
        cand = [x for x in lidas if x["documento_id"] not in usados and x["empresa"] == s["emissor"]]
        doc = next((x for x in cand if _mesmo_municipio(x["leitura"].get("municipio"), s["municipio"])), None) \
            or next((x for x in cand if x["leitura"].get("valor_centavos") == s["valor"]), None)
        item = {"chave": s["chave"], "empresa": nomes.get(s["emissor"], s["emissor"].capitalize()),
                "emissor": s["emissor"], "municipio": s["municipio"], "esperado_centavos": s["valor"],
                "situacao": "falta", "documento_id": None, "nome": None, "numero": None, "valores": None,
                "problema": None}
        if doc:
            usados.add(doc["documento_id"])
            v, problema = valores(doc["leitura"])
            item.update(situacao="anexada", documento_id=doc["documento_id"], nome=doc["nome"],
                        numero=numero_na_frc(doc["leitura"]), valores=v, problema=problema,
                        _leitura=doc["leitura"])
        itens.append(item)
    sobras = [{"documento_id": x["documento_id"], "nome": x["nome"], "numero": numero_na_frc(x["leitura"]),
               "empresa": nomes.get(x["empresa"], "empresa fora do cadastro") if x["empresa"] else "empresa fora do cadastro",
               "emissor": x["empresa"], "municipio": x["leitura"].get("municipio"),
               "mesma_nota": any(i["situacao"] == "anexada" and i["emissor"] == x["empresa"]
                                 and _encurtado(i["numero"]) == _encurtado(x["leitura"]["numero"])
                                 and i["_leitura"]["valor_centavos"] == x["leitura"]["valor_centavos"] for i in itens)}
              for x in lidas if x["documento_id"] not in usados]
    return {"itens": itens, "nao_lidas": nao_lidas, "sobras": sobras, "tem_espelho": esp is not None}


def falta_da_consorciada(conn, medicao_id: int, emissor: str, valor_centavos: int | None) -> bool:
    """A medicao ainda espera, na FRC, uma nota desta consorciada com este valor exato? E' a prova que a resposta ao
    e-mail do espelho usa para ligar a nota de consorciada a' medicao certa quando o e-mail levou mais de uma
    (`respostas_orgao._medicao_do_pdf`): a saida dela nao esta' em `notas.esperadas`, que so' traz as da Lotufo."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None or valor_centavos is None:
        return False
    return any(i["situacao"] == "falta" and i["emissor"] == emissor and i["esperado_centavos"] == valor_centavos
               for i in checklist(conn, dict(m))["itens"])


def atendida_por(conn, medicao_id: int, documento_id: int) -> bool:
    """O PDF (id de `medicao_documentos`) e' o que atende uma das notas esperadas pela FRC desta medicao?"""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    return m is not None and any(i["documento_id"] == documento_id for i in checklist(conn, dict(m))["itens"])


def de_consorcio(conn, medicao_id: int) -> bool:
    """A medicao e' de obra de consorcio (o contrato e' de uma entidade de papel consorcio)?"""
    return _contexto(conn, medicao_id)[1] is not None


def falta_gerar(conn, medicao_id: int) -> bool:
    """A FRC desta medicao (consorcio com a FRC no cadastro) ainda nao foi gerada: a nota de alguma consorciada pode estar
    para chegar. So' le' o banco (nao abre PDF, como o `checklist`)."""
    return _contexto(conn, medicao_id)[2] is not None and _vigente(conn, medicao_id) is None


def falta_a_nova(conn, medicao_id: int) -> bool:
    """Uma impressao mostrou cancelada uma nota desta medicao, e a FRC espera a que a substitui: a da consorciada nao e'
    nota ligada (`notas.canceladas_sem_a_nova`)."""
    from app import notas          # import local: notas importa este modulo
    m, ent, _ = _contexto(conn, medicao_id)
    return (ent is not None and bool(notas._canceladas_no_pdf(conn, medicao_id))
            and any(i["situacao"] == "falta" for i in checklist(conn, m)["itens"]))


def fora_do_envio(conn, medicao_id: int) -> set[int]:
    """Issue #873 (docs/adr/0017): os PDFs de nota da medicao (ids de `medicao_documentos`) que NAO vao ao orgao.

    Obra de consorcio com espelho vigente que espera notas nesta natureza: vai ao orgao o que a FRC soma, e a FRC e' o
    `checklist`. Fica fora o PDF que o sistema SABE que nao e' nota da FRC:
    - a nota substituida: o PDF lido que sobra, de empresa e municipio cuja nota esperada ja' e' atendida por outro PDF
      (o ultimo anexado), mesmo com outra nota ainda em falta;
    - com todas as esperadas atendidas, tudo o que sobra: o lido que nao atende nenhuma e o que nao foi lido.
    Enquanto falta nota esperada, o PDF que sobra sem ser substituido (CNPJ que o cadastro nao liga a' empresa,
    municipio lido diferente) e o nao lido podem ser a nota que falta. O envio ainda exige identificacao fiscal
    e exclui os documentos inativos, inclusive na obra propria.
    O documento nao se apaga nem se marca: continua na medicao, como historico.
    Medicao sem espelho: nada fica fora. Obra propria: so' a nota de outra empresa que veio pela resposta do faturamento
    (a nota da propria empresa segue o vinculo, `notas.py`)."""
    from app import respostas_orgao          # import local: respostas_orgao importa este modulo
    m, ent, _ = _contexto(conn, medicao_id)
    if ent is None:
        return respostas_orgao.guardadas_de_outra_empresa(conn, medicao_id)
    ck = checklist(conn, m)
    if not ck["itens"]:
        return set()
    if all(i["situacao"] == "anexada" for i in ck["itens"]):
        return {x["documento_id"] for x in ck["sobras"]} | {x["documento_id"] for x in ck["nao_lidas"]}
    atendidas = [i for i in ck["itens"] if i["situacao"] == "anexada"]
    return {x["documento_id"] for x in ck["sobras"]
            if any(i["emissor"] == x["emissor"] and _mesmo_municipio(i["municipio"], x["municipio"]) for i in atendidas)}


def _bloqueio(ck: dict) -> str | None:
    if not ck["itens"]:
        return ("A medição não tem espelho vigente com as notas esperadas." if not ck["tem_espelho"]
                else "O espelho desta medição não tem notas esperadas para esta natureza.")
    faltam = [f"{i['empresa']} · {i['municipio']}" for i in ck["itens"] if i["situacao"] == "falta"]
    if faltam:
        return f"Falta{'m' if len(faltam) > 1 else ''} {len(faltam)} nota{'s' if len(faltam) > 1 else ''}: " \
               + ", ".join(faltam)
    ruins = [f"NF {i['numero']} ({i['empresa']}): {i['problema']}" for i in ck["itens"] if i["problema"]]
    return "Nota sem leitura confiável — " + "; ".join(ruins) if ruins else None


def _espera_validar(conn, medicao_id: int) -> str | None:
    """A nota que espera o "Validar" (#996) pode estar errada e ser reemitida: a FRC so' se gera depois dele, sozinha ou
    pelo botao."""
    from app import notas       # import local: notas importa este modulo
    esperam = [str(x["numero"]) for x in notas.a_validar(conn, medicao_id)]
    if not esperam:
        return None
    return ((f"A nota {esperam[0]} espera" if len(esperam) == 1 else f"As notas {', '.join(esperam)} esperam")
            + " o Validar: a FRC é gerada depois dele")


def _linhas(ck: dict, cad: dict) -> list[dict]:
    """Linhas de INFORMACOES COMPLEMENTARES: por consorciada (ordem do cadastro), depois pelo numero da nota."""
    ordem = {c["chave"]: i for i, c in enumerate(cad["dados"]["consorciadas"])}
    dados = {c["chave"]: c for c in cad["dados"]["consorciadas"]}
    out = []
    for i in ck["itens"]:
        c = dados.get(i["emissor"])
        if c is None:
            raise ValueError(f"Consorciada {i['empresa']} sem CNPJ e razão social no cadastro da FRC")
        out.append({"numero": i["numero"], "cnpj": c["cnpj"], "razao_social": c["razao_social"],
                    "documento_id": i["documento_id"], **i["valores"], "_ordem": (ordem[i["emissor"]], int(i["numero"]))})
    out.sort(key=lambda x: x.pop("_ordem"))
    return out


def _periodo(m: dict, ck: dict) -> tuple[str, str]:
    """Periodo da descricao: o que as notas trazem (o mais comum), senao o mes civil da competencia."""
    lidos = [tuple(i["_leitura"]["periodo"]) for i in ck["itens"] if i.get("_leitura") and i["_leitura"].get("periodo")]
    if lidos:
        return collections.Counter(lidos).most_common(1)[0][0]
    return espelho.periodo_do_mes(m["competencia"])


# --- situacao (o que a tela mostra) ----------------------------------------------------------------------

def situacao(conn, medicao_id: int) -> dict:
    m, ent, cad = _contexto(conn, medicao_id)
    if ent is None:
        return {"disponivel": False, "consorcio": None, "motivo": None}
    if cad is None:
        return {"disponivel": False, "consorcio": ent["nome"], "motivo": INDISPONIVEL}
    ck = checklist(conn, m)
    vig = _vigente(conn, medicao_id)
    ult = ultima(conn, cad["consorcio"])
    frc = None
    if vig:
        cnpj = {x["chave"]: x["cnpj"] for x in cad["dados"]["consorciadas"]}
        atuais = [{"documento_id": i["documento_id"], "numero": i["numero"], "cnpj": cnpj.get(i["emissor"]), **i["valores"]}
                  for i in ck["itens"] if i["situacao"] == "anexada" and i["valores"]]
        frc = {"numero": vig["numero"], "data_geracao": vig["data_geracao"], "gerada_em": vig["gerada_em"],
               "gerada_por": (conn.execute("SELECT nome FROM usuarios WHERE id=?", (vig["gerada_por"],)).fetchone()
                              or [None])[0],
               "bruto_centavos": vig["bruto_centavos"], "liquido_centavos": vig["liquido_centavos"],
               "desatualizada": not _mesmas_notas(atuais, json.loads(vig["notas"]))}
    # a nota que chegou em mais de uma impressao: a assinada continua valendo, e o envio avisa. Nem todo leiaute diz que a
    # nota foi cancelada. Olha as impressoes, e nao a FRC: gera-la de novo, ou com o numero da assinada, nao confere a nota
    outras = {(x["emissor"], _encurtado(x["numero"])) for x in ck["sobras"] if x["mesma_nota"]}
    reimpressas = [i["numero"] for i in ck["itens"]
                   if i["situacao"] == "anexada" and (i["emissor"], _encurtado(i["numero"])) in outras]
    itens = [{k: v for k, v in i.items() if not k.startswith("_")} for i in ck["itens"]]
    bloqueio = _bloqueio(ck) or _espera_validar(conn, medicao_id)
    # Rodada 3 da PR #179 (decisao de produto de 15/10/2026): sem espelho vigente com as notas esperadas e sem FRC gerada,
    # a dashboard nao gera a FRC e a feita a' mao nao vale: o anexo e o envio ficam bloqueados (SEM_ESPELHO).
    doc, recusa = (None, SEM_ESPELHO) if vig is None and not itens else \
        _escolher_assinada(_faturas(conn, medicao_id), vig, bool(frc and frc["desatualizada"]))
    return {"disponivel": True, "consorcio": ent["nome"], "motivo": None, "itens": itens,
            "nao_lidas": ck["nao_lidas"], "sobras": ck["sobras"], "reimpressas": reimpressas,
            "completa": bool(itens) and all(i["situacao"] == "anexada" for i in itens),
            "bloqueio": bloqueio, "ultima": ult, "sugerido": vig["numero"] if vig else ult + 1, "frc": frc,
            "assinada": doc is not None, "assinada_documento": doc, "assinada_recusa": recusa,
            "assinada_controla": True}


# --- FRC assinada (issue #169) --------------------------------------------------------------------------------
# A assinada (documento `fatura`) guarda a linha de `frcs` vigente quando foi anexada (migracao 038) e so' vale para
# o envio enquanto essa linha for a vigente e nao estiver desatualizada: a assinada de uma FRC substituida (notas
# trocadas, FRC gerada de novo) nao sai ao orgao com os valores velhos.

# Rodada 3 da PR #179 (decisao de produto de 15/10/2026): FRC feita a' mao so' valeria em contrato marcado "sem formulario",
# e essa marca nao existe no cadastro; entao obra de consorcio sem a FRC no cadastro, ou medicao sem espelho vigente,
# bloqueia o anexo da assinada e o envio.
SEM_CADASTRO = ("A FRC deste consórcio não está no cadastro: a FRC feita à mão não vale para o envio, que fica "
                "bloqueado até o formulário da FRC entrar no cadastro")
SEM_ESPELHO = ("A medição não tem espelho vigente com as notas esperadas: sem ele a dashboard não gera a FRC e a FRC "
               "feita à mão não vale para o envio; gere o espelho e depois a FRC na etapa 3 (Nota fiscal)")
CORROMPIDO = ("O PDF da FRC assinada está inválido ou corrompido: baixe de novo do DocuSign o PDF assinado e anexe "
              "aqui")

# O PDF que a dashboard gera sai sem assinatura e traz tudo o que a conferencia da assinada procura (numero, valores e
# notas): e' reconhecido pelo arquivo, igual a um de `frcs`
GERADA_SEM_ASSINATURA = ("Este PDF é a FRC gerada pela dashboard, sem assinatura: assine no DocuSign e anexe o PDF que "
                         "ele devolve")

DESATUALIZADA = "As notas mudaram depois desta FRC: gere de novo na etapa 3 (Nota fiscal) antes de baixar"


def _faturas(conn, medicao_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id, nome, frc_id, EXISTS (SELECT 1 FROM frcs f WHERE f.pdf_sha256=d.sha256) AS gerada "
        "FROM medicao_documentos d WHERE medicao_id=? AND tipo_doc='fatura' AND arquivo IS NOT NULL ORDER BY id",
        (medicao_id,))]


def _nao_e_a_vigente(numero: int) -> str:
    return (f"Este PDF não é a FRC nº {numero} vigente (número, notas ou valores não batem): baixe a FRC gerada, assine no "
            "DocuSign e anexe a assinada dela")


def recusar_a_gerada(conn, medicao_id: int, pdf: bytes) -> None:
    """Antes de ler e gravar o PDF anexado como FRC assinada: o que a propria dashboard gerou nao tem assinatura. So'
    manda assinar o que imprime a FRC vigente desta medicao; o de uma FRC trocada ou de outra medicao manda baixar a
    vigente. Chamada depois de `precisa_ler`: a medicao tem FRC vigente."""
    geradas = [dict(r) for r in conn.execute("SELECT * FROM frcs WHERE pdf_sha256=?", (arquivos.sha_de(pdf),))]
    if geradas:
        vig = _vigente(conn, medicao_id)
        raise ValueError(GERADA_SEM_ASSINATURA if any(esperados(g) == esperados(vig) for g in geradas)
                         else _nao_e_a_vigente(vig["numero"]))


def sem_carimbo(conn, medicao_id: int) -> bool:
    """A FRC assinada que vai no envio foi lida no anexo e nao tem o carimbo do DocuSign (a gerada, salva de novo por
    outro programa). A anexada antes de o carimbo ser guardado nao diz nada."""
    doc = assinada(conn, medicao_id)["documento"]
    r = conn.execute("SELECT leitura FROM medicao_documentos WHERE id=?", (doc["id"],)).fetchone() if doc else None
    return bool(r and r["leitura"]) and json.loads(r["leitura"]).get("docusign") is False


def _escolher_assinada(docs: list[dict], vig: dict | None, desatualizada: bool) -> tuple[dict | None, str | None]:
    """(a assinada que vale, ou None; por que a anexada nao vale, ou None quando nenhuma foi anexada)."""
    validas = [d for d in docs if vig and d["frc_id"] == vig["id"] and not d["gerada"]]
    if validas and not desatualizada:
        return {"id": validas[-1]["id"], "nome": validas[-1]["nome"]}, None
    if not docs:
        return None, None
    if vig is None:
        return None, ("A FRC assinada anexada não corresponde a nenhuma FRC gerada: gere na etapa 3 (Nota fiscal), "
                      "assine no DocuSign e anexe aqui")
    if desatualizada:
        return None, (f"As notas mudaram depois da FRC nº {vig['numero']}: gere de novo na etapa 3 (Nota fiscal), "
                      "assine no DocuSign e anexe aqui")
    if any(d["gerada"] and d["frc_id"] == vig["id"] for d in docs):
        return None, (f"A FRC nº {vig['numero']} anexada é a gerada pela dashboard, sem assinatura: assine no DocuSign e "
                      "anexe aqui")
    return None, (f"A FRC assinada anexada não é a da FRC nº {vig['numero']} vigente: baixe a FRC gerada, assine no "
                  "DocuSign e anexe aqui")


def assinada(conn, medicao_id: int) -> dict:
    """A FRC assinada que vai no envio. `controla`: obra de consorcio, so' vale a assinada da FRC vigente (`recusa`
    diz por que a anexada nao vale, ou por que nenhuma vale: sem espelho, sem a FRC no cadastro). Obra propria: a
    ultima anexada, como antes."""
    s = situacao(conn, medicao_id)
    if s["disponivel"]:
        return {"controla": s["assinada_controla"], "documento": s["assinada_documento"],
                "recusa": s["assinada_recusa"], "frc": s["frc"]}
    if s["consorcio"] is not None:                     # consorcio sem a FRC no cadastro (rodada 3 da PR #179)
        return {"controla": True, "documento": None, "recusa": SEM_CADASTRO, "frc": None}
    docs = _faturas(conn, medicao_id)
    return {"controla": False, "documento": {"id": docs[-1]["id"], "nome": docs[-1]["nome"]} if docs else None,
            "recusa": None, "frc": None}


SEM_TEXTO = ("O PDF da FRC assinada não tem texto para conferir com a FRC gerada: anexe o PDF que o DocuSign entrega, "
             "não uma digitalização")


def _recusa_sem_ler(s: dict) -> dict | None:
    """A recusa que nao precisa do PDF (sem a FRC no cadastro, sem espelho, sem FRC gerada, desatualizada); devolve a
    FRC vigente da situacao `s` quando o PDF tem que ser conferido, None em obra propria."""
    if s["consorcio"] is None:
        return None
    if not s["disponivel"]:
        raise ValueError(SEM_CADASTRO)
    if s["frc"] is None:
        raise ValueError(SEM_ESPELHO if not s["itens"] else
                         "Gere a FRC na etapa 3 (Nota fiscal) antes de anexar a assinada")
    if s["frc"]["desatualizada"]:
        raise ValueError(f"As notas mudaram depois da FRC nº {s['frc']['numero']}: gere de novo na etapa 3 (Nota "
                         "fiscal), assine no DocuSign e anexe a nova")
    return s["frc"]


def precisa_ler(conn, medicao_id: int) -> bool:
    """Antes de ler o PDF e de gravar o arquivo: as recusas baratas sobem aqui (sem gastar uma vaga do leitor nem deixar
    arquivo solto); True quando a assinada tem que ser conferida pelo texto (obra de consorcio)."""
    return _recusa_sem_ler(situacao(conn, medicao_id)) is not None


def ler_assinada(pdf: bytes) -> dict:
    """O texto do PDF assinado, lido FORA da transacao (a leitura roda num subprocesso e leva ate' segundos; dentro do
    BEGIN IMMEDIATE seguraria os outros escritores). A falha fica guardada e sobe em `para_assinar`: a de leitura
    (leitor ocupado, tempo estourado) com a frase dela, que manda tentar de novo; PDF corrompido com CORROMPIDO
    (rodada 3 da PR #179: nada de "PDF inválido (PdfReadError): ..." na tela)."""
    try:
        return {"texto": leitura_pdf.texto_de_pdf_com_limite(pdf), "erro": None}
    except (leitura_pdf.TextoInadequado, leitura_pdf.PdfComSenha) as e:
        return {"texto": None, "erro": e}
    except ValueError:
        return {"texto": None, "erro": ValueError(CORROMPIDO)}


def _no_texto(texto: str, esperado: str) -> bool:
    """`esperado` como palavra inteira no texto, aceitando espaco ou quebra de linha DENTRO dele (o DocuSign quebra
    numero e valor na coluna estreita: "10.000.\n000,07"). Palavra inteira: antes e depois nao pode vir letra, digito,
    ponto, virgula, barra ou hifen; a nota 3456 nao passa por estar dentro da inscricao 123456 (rodada 3 da PR #179).
    Issue #1027: o "R$" colado depois do valor ("1.234,56R$", a FRC da planilha exportada para PDF, com o "R$" numa
    celula a' direita) nao conta como continuacao do numero."""
    padrao = r"\s*".join(re.escape(ch) for ch in esperado)
    return re.search(rf"(?<![\w.,/-]){padrao}(?!(?!R\$)[\w.,/-])", texto) is not None


def esperados(vig: dict) -> list[str]:
    """O que a FRC `vig` (linha de `frcs`) imprime e o PDF assinado tem que trazer: numero, bruto, liquido e o numero
    de cada nota, encurtado (`_no_texto_a_nota` aceita os dois jeitos de escreve-lo)."""
    return [f"{vig['numero']:05d}", _br(vig["bruto_centavos"]), _br(vig["liquido_centavos"]),
            *(_encurtado(x["numero"]) for x in json.loads(vig["notas"]))]


def _no_texto_a_nota(texto: str, encurtado: str) -> bool:
    """A nota no texto, com o numero encurtado ou inteiro ('2026204' ou '20260000204'): a FRC gerada aqui escreve o da
    impressao que chegou, e a do consorcio, o que ele costuma usar. E' a mesma nota."""
    m = re.fullmatch(r"(20\d\d)([1-9]\d{0,6})", encurtado)
    return _no_texto(texto, encurtado) or bool(m) and _no_texto(texto, m[1] + m[2].zfill(7))


def _notas_e_valores_no_texto(texto: str, vig: dict) -> bool:
    _, bruto, liquido, *numeros = esperados(vig)
    return _no_texto(texto, bruto) and _no_texto(texto, liquido) and all(_no_texto_a_nota(texto, n) for n in numeros)


def no_texto(texto: str, vig: dict) -> bool:
    """A FRC `vig` inteira no texto (cada item de `esperados` como palavra inteira, ver `_no_texto`)."""
    return _no_texto(texto, esperados(vig)[0]) and _notas_e_valores_no_texto(texto, vig)


def para_assinar(conn, medicao_id: int, lida: dict | None) -> int | None:
    """A FRC (frcs.id) que o PDF assinado assina; `lida` e' o `ler_assinada` do PDF (None em obra propria). Chamada
    DENTRO da transacao do anexo (rodada 3 da PR #179): a FRC gerada de novo ou desatualizada entre a conferencia e o
    INSERT nao deixa o anexo ligado a' versao velha. Sem FRC gerada, desatualizada, sem espelho ou sem a FRC no
    cadastro, recusa. Revisor adversarial na PR #179: a FRC gerada de novo pode manter o numero, entao o PDF tem que
    trazer, no TEXTO, o numero, o total bruto, o total liquido e o numero de cada nota da FRC vigente; a assinada da
    versao anterior (outra nota, outro valor) e' recusada. Obra propria: None (entra sem vinculo, como antes)."""
    atual = _recusa_sem_ler(situacao(conn, medicao_id))
    if atual is None:
        return None
    n = atual["numero"]
    vig = _vigente(conn, medicao_id)
    # Falha de leitura sobe com a frase dela; SEM_TEXTO so' quando o PDF foi lido e nao tem texto (revisor adversarial
    # na PR #179, rodada 2).
    if lida is None:
        raise ValueError("Leia o PDF da FRC assinada antes de conferir")       # defesa: chamador sem ler_assinada
    if lida["erro"] is not None:
        raise lida["erro"]
    texto = lida["texto"]
    if not texto.strip():
        raise ValueError(SEM_TEXTO)
    if not no_texto(texto, vig):
        raise ValueError(_nao_e_a_vigente(n))
    return vig["id"]


# Issue #1027 (decisao do dono de 16/12/2026, opcao A): o consorcio numera FRC por fora, e a assinada pode chegar com
# outro numero que o da FRC gerada aqui (a dashboard so' conhece as que ela gerou). Com as notas e os valores iguais, a
# dashboard gera de novo a FRC com o numero da assinada e liga a assinada a ela, no mesmo anexo (`notas.anexar_pdf`):
# `numero_da_assinada` acha o numero (fora da transacao), `preparar` desenha, e `gravar(pela_assinada=...)` grava sob o
# lock do anexo, que confere a assinada contra a FRC nova. Numero que outra medicao ja' usa continua recusado.

# O formulario imprime o numero da FRC com 5 digitos e zero a' esquerda ("00055"); o DocuSign pode quebra-lo na coluna
# ("000\n55"). So' conta o numero com zero a' esquerda: telefone, inscricao municipal e numero de nota de 5 digitos nao
# viram numero de FRC (segunda revisao, 16/12/2026)
_NUMERO_FRC = re.compile(r"(?<![\w.,/-])(\d(?:\s*\d){4})(?!(?!R\$)[\w.,/-])")


def _numeros_de_frc(texto: str) -> set[int]:
    out = set()
    for x in _NUMERO_FRC.findall(texto):
        junto = re.sub(r"\s", "", x)
        if junto.startswith("0"):
            out.add(int(junto))
    return out - {0}


def numero_da_assinada(conn, medicao_id: int, lida: dict | None) -> int | None:
    """O numero da FRC assinada quando so' ele difere da FRC vigente: o texto traz o bruto, o liquido e o numero de cada
    nota da vigente, e um unico numero de FRC, que nao e' o dela. Senao None, e a conferencia de sempre (`para_assinar`)
    decide e da' a recusa."""
    try:
        if _recusa_sem_ler(situacao(conn, medicao_id)) is None:
            return None
    except ValueError:
        return None
    if lida is None or lida["erro"] is not None or not (lida["texto"] or "").strip():
        return None
    vig, texto = _vigente(conn, medicao_id), lida["texto"]
    if no_texto(texto, vig) or not _notas_e_valores_no_texto(texto, vig):
        return None
    achados = _numeros_de_frc(texto) - {int(e) for e in esperados(vig)[3:] if e.isdigit()}
    if len(achados) != 1 or vig["numero"] in achados:
        return None
    return achados.pop()


def _data_da_assinada(texto: str) -> datetime.date | None:
    """So' a Data de Geracao identificada no cabecalho. No PDF da planilha o numero e a serie podem vir
    antes da data, na mesma linha de valores. Sem leitura segura, vale a data de hoje como na geracao comum."""
    campos = re.split(r"\bdata\s+de\s+gera[cç][aã]o\b", texto, flags=re.I)
    if len(campos) != 2:
        return None
    # A celula acaba na data. Se houver outra informacao antes do proximo campo, nao escolher entre datas.
    valor = re.split(r"\b(?:data\s+de\s+vencimento|natureza\s+da\s+opera[cç][aã]o|sigla)\b",
                     campos[1], maxsplit=1, flags=re.I)[0].strip()
    data = re.fullmatch(r"(?::\s*)?(?:0(?:\s*\d){4}\s+[uú]nica\s+)?(\d{2}/\d{2}/\d{4})", valor, re.I)
    if not data:
        return None
    try:
        dia = datetime.datetime.strptime(data[1], "%d/%m/%Y").date()
        tempo.conferir_data_digitada(dia, "A data de geração")
        return dia
    except ValueError:
        return None


def preparar_pela_assinada(conn, medicao_id: int, lida: dict | None, nome: str) -> dict | None:
    """A FRC vigente desenhada de novo com o numero da assinada (`numero_da_assinada`), pronta para o `gravar` dentro
    da transacao do anexo; None quando a assinada nao tem outro numero. Numero que outra medicao ja' usa: recusa."""
    n = numero_da_assinada(conn, medicao_id, lida)
    if n is None:
        return None
    vig = _vigente(conn, medicao_id)
    try:
        prep = preparar(conn, medicao_id, n, data_da_assinada=_data_da_assinada(lida["texto"]))
    except ValueError as e:
        raise ValueError(f"Este PDF é a FRC nº {n}, e a gerada pela dashboard é a nº {vig['numero']}: {e}") from None
    return {**prep, "pela_assinada": {"frc_id": vig["id"], "numero_gerado": vig["numero"], "documento": nome}}


# --- geracao ------------------------------------------------------------------------------------------------

def nome_arquivo(conn, medicao_id: int, ext: str) -> str:
    m, ent, _ = _contexto(conn, medicao_id)
    vig = _vigente(conn, medicao_id)
    return f"FRC {vig['numero']} - {ent['nome'].upper()} ({medicoes.titulo(medicoes.no_orgao(conn, m)).upper()}).{ext}"


def gerar(conn, usuario: dict, medicao_id: int, numero: int) -> dict:
    """Gera (ou gera de novo) a FRC da medicao com o numero dado. Bloqueio -> ValueError com o motivo."""
    return gravar(conn, usuario, preparar(conn, medicao_id, numero))


def preparar(conn, medicao_id: int, numero: int, *, data_da_assinada: datetime.date | None = None) -> dict:
    """A FRC com o numero dado desenhada e gravada no disco (fora da transacao: o desenho leva tempo), pronta para o
    `gravar`. Bloqueio -> ValueError com o motivo."""
    m, ent, cad = _contexto(conn, medicao_id)
    if ent is None:
        raise ValueError("A FRC é só de obra de consórcio")
    if cad is None:
        raise ValueError(INDISPONIVEL)
    if m["estado"] in ("cancelada", "desistida"):
        raise ValueError(f"Medição {m['estado']} não gera FRC")
    # Issue #110: o logo vem do cadastro, copiado para a pasta de dados; sem ele a FRC sairia sem o papel timbrado.
    if cad["dados"].get("logo") and carta._arquivo_de_dados(cad["dados"]["logo"]) is None:
        raise ValueError("Logo da FRC não encontrado na pasta de dados: aplique o cadastro")
    if cad["dados"].get("qr") and carta._arquivo_de_dados(cad["dados"]["qr"]) is None:        # issue #1098
        raise ValueError("QR da FRC não encontrado na pasta de dados: aplique o cadastro")
    if not isinstance(numero, int) or numero < 1:
        raise ValueError("Número da FRC tem que ser um inteiro positivo")
    ck = checklist(conn, m)
    bloqueio = _bloqueio(ck) or _espera_validar(conn, medicao_id)
    if bloqueio:
        raise ValueError(bloqueio)
    usada = conn.execute("SELECT medicao_id FROM frcs WHERE consorcio=? AND numero=? AND substituida_em IS NULL "
                         "AND medicao_id<>?", (cad["consorcio"], numero, medicao_id)).fetchone()
    if usada:
        outra = conn.execute("SELECT * FROM medicoes WHERE id=?", (usada[0],)).fetchone()
        raise ValueError(f"FRC nº {numero} já é a da {medicoes.titulo(outra)}")
    linhas = _linhas(ck, cad)
    tot = {k: sum(x[k] for x in linhas) for k in ("bruto", *TRIBUTOS, "retencoes", "liquido")}
    if tot["bruto"] - tot["inss"] - tot["irrf"] - tot["iss"] != tot["liquido"]:      # defesa: cada nota ja' fecha
        raise ValueError("Soma das notas não fecha: bruto − INSS − IRRF − ISS ≠ líquido")
    inicio, fim = _periodo(m, ck)
    modelo = cad["dados"]["descricao"].get(m["tipo"])
    if not modelo:
        raise ValueError(f"Cadastro da FRC sem descrição para {medicoes.titulo(m).lower()}")
    data = (data_da_assinada or tempo.hoje_local()).isoformat()
    doc = {"numero": numero, "data": _data_br(data), "dados": cad["dados"], "linhas": linhas, "totais": tot,
           "descricao": modelo.format(n=medicoes.no_orgao(conn, m)["numero"], inicio=_data_br(inicio), fim=_data_br(fim)),
           "nome_consorcio": cad["dados"]["prestador"]["razao_social"]}
    pdf = desenhar_pdf(doc)
    xlsx = desenhar_xlsx(doc)
    rel_pdf, sha_pdf = arquivos.gravar_bytes("frc", pdf, "pdf")          # disco ANTES do banco
    rel_xlsx, sha_xlsx = arquivos.gravar_bytes("frc", xlsx, "xlsx")
    return {"medicao_id": medicao_id, "consorcio": cad["consorcio"], "numero": numero, "data": data, "linhas": linhas,
            "data_da_assinada": data_da_assinada is not None,
            "totais": tot, "pdf": (rel_pdf, sha_pdf), "xlsx": (rel_xlsx, sha_xlsx)}


def _mesmas_notas(a: list[dict], b: list[dict]) -> bool:
    """As duas listas de linhas trazem as mesmas notas com os mesmos valores, uma a uma? A mesma nota pode ter varias
    impressoes: outro arquivo com a empresa, o numero e os valores iguais nao muda o que a FRC soma. A do portal nacional
    traz o numero inteiro que a do Centi encurta na FRC (`numero_na_frc`): compara-se o encurtado dos dois lados."""
    livres = list(b)
    for x in a:
        igual = next((y for y in livres if all(x[k] == y[k] for k in ("bruto", *TRIBUTOS, "retencoes", "liquido"))
                      and (x["documento_id"] == y["documento_id"]
                           or (x["cnpj"], _encurtado(x["numero"])) == (y["cnpj"], _encurtado(y["numero"])))), None)
        if igual is None:
            return False
        livres.remove(igual)
    return not livres


def _impresso(rel_xlsx: str) -> dict | None:
    """O que a planilha da FRC diz, celula a celula, menos a data em que foi gerada, e as imagens dela (o logo e o QR do
    consorcio), pelo conteudo; None sem o arquivo no disco."""
    p = arquivos.caminho_seguro(rel_xlsx)
    if not p.is_file():
        return None
    with p.open("rb") as f:
        ws = load_workbook(f, rich_text=True).active
        celulas = {c.coordinate: str(c.value) for linha in ws.iter_rows() for c in linha
                   if c.value is not None and c.coordinate != CELULA_DA_DATA}
        with zipfile.ZipFile(f) as z:
            return {**celulas, **{n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("xl/media/")}}


def _assinada_segue(conn, medicao_id: int, anterior: dict | None, prep: dict) -> bool:
    """A FRC gerada de novo diz o mesmo que a vigente (numero, notas, valores, periodo, cadastro e imagens), e a assinada dela esta'
    valendo: troca-la faria a diretoria assinar outra vez um documento igual."""
    if anterior is None or anterior["numero"] != prep["numero"] or not _mesmas_notas(json.loads(anterior["notas"]), prep["linhas"]):
        return False
    if _escolher_assinada(_faturas(conn, medicao_id), anterior, False)[0] is None:
        return False
    antes = _impresso(anterior["xlsx"])
    return antes is not None and antes == _impresso(prep["xlsx"][0])


def gravar(conn, usuario: dict, prep: dict, pela_assinada: dict | None = None) -> dict:
    """Grava no banco a FRC do `preparar` como a vigente da medicao (a anterior fica substituida) e a auditoria. Com a
    assinada valendo e nada diferente (`_assinada_segue`), nada se grava: devolve a vigente, com `mantida`.
    `pela_assinada` (issue #1027): a FRC gerada de novo com o numero da assinada feita por fora; vai na auditoria."""
    medicao_id, numero, tot, linhas, data = prep["medicao_id"], prep["numero"], prep["totais"], prep["linhas"], prep["data"]
    consorcio = prep["consorcio"]
    (rel_pdf, sha_pdf), (rel_xlsx, sha_xlsx) = prep["pdf"], prep["xlsx"]
    with db.mutacao(conn):
        # segunda revisao de 10/12/2026: de novo sob o lock de escrita. A geracao sozinha (duas leituras de resposta ao
        # mesmo tempo, uma medicao cada) leria a mesma "ultima" e gravaria duas FRCs vigentes com o mesmo numero
        usada = conn.execute("SELECT medicao_id FROM frcs WHERE consorcio=? AND numero=? AND substituida_em IS NULL "
                             "AND medicao_id<>?", (consorcio, numero, medicao_id)).fetchone()
        if usada:
            outra = conn.execute("SELECT * FROM medicoes WHERE id=?", (usada[0],)).fetchone()
            raise ValueError(f"FRC nº {numero} já é a da {medicoes.titulo(outra)}")
        anterior = _vigente(conn, medicao_id)
        # A FRC vigente tem que ser a que o PDF conferiu (ninguem gerou de novo enquanto
        # o PDF era lido) e as notas e os valores tem que ser os dela, linha a linha
        if pela_assinada and (anterior is None or anterior["id"] != pela_assinada["frc_id"]
                              or not _mesmas_notas(json.loads(anterior["notas"]), linhas)):
            raise ValueError("A FRC mudou enquanto o PDF da assinada era lido: anexe a assinada de novo")
        if not pela_assinada and _assinada_segue(conn, medicao_id, anterior, prep):
            return {"id": anterior["id"], "numero": numero, "mantida": True, **{f"{k}_centavos": v for k, v in tot.items()}}
        if anterior:
            conn.execute("UPDATE frcs SET substituida_em=datetime('now') WHERE id=?", (anterior["id"],))
        cur = conn.execute(
            "INSERT INTO frcs (medicao_id, consorcio, numero, data_geracao, bruto_centavos, inss_centavos, "
            "irrf_centavos, iss_centavos, liquido_centavos, notas, pdf, pdf_sha256, xlsx, xlsx_sha256, gerada_por) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (medicao_id, consorcio, numero, data, tot["bruto"], tot["inss"], tot["irrf"], tot["iss"],
             tot["liquido"], json.dumps(linhas, ensure_ascii=False), rel_pdf, sha_pdf, rel_xlsx, sha_xlsx,
             usuario["id"]))
        auditoria.registrar(conn, usuario["id"], "frc.gerar", "medicao", medicao_id,
                            {"numero": anterior["numero"]} if anterior else None,
                            {"frc_id": cur.lastrowid, "numero": numero, "consorcio": consorcio,
                             "bruto": tot["bruto"], "inss": tot["inss"], "irrf": tot["irrf"], "iss": tot["iss"],
                             "liquido": tot["liquido"], "notas": [x["numero"] for x in linhas],
                             "pdf_sha256": sha_pdf, "xlsx_sha256": sha_xlsx,
                             **({"pela_assinada": pela_assinada, "data_geracao": data,
                                 "data_da_assinada": prep["data_da_assinada"]} if pela_assinada else {})})
    return {"id": cur.lastrowid, "numero": numero, "mantida": False, **{f"{k}_centavos": v for k, v in tot.items()}}


def gerar_se_completa(conn, usuario: dict, medicao_id: int) -> dict | None:
    """A ultima nota esperada que chega gera a FRC sozinha, com o numero sugerido (ultima + 1). Ja' gerada,
    incompleta ou bloqueada: nada (a tela mostra o motivo)."""
    try:
        s = situacao(conn, medicao_id)
        if not s["disponivel"] or not s["completa"] or s["bloqueio"] or s["frc"]:
            return None
        return gerar(conn, usuario, medicao_id, s["sugerido"])
    except ValueError:
        return None


def arquivo(conn, medicao_id: int, ext: str) -> Path | None:
    vig = _vigente(conn, medicao_id)
    if vig is None:
        return None
    p = arquivos.caminho_seguro(vig["pdf" if ext == "pdf" else "xlsx"])
    return p if p.is_file() else None


# --- desenho: PDF (fpdf2) ----------------------------------------------------------------------------------
# Medidas em mm tiradas da FRC do consorcio feita na planilha e exportada para PDF (Complexo Leblon, 31a medicao,
# 09/12/2026; issue #1098): a grade ocupa a largura toda da pagina (6 a 202,6 mm), sem a coluna vazia entre SEQ. e a
# descricao, com o logo no canto de cima a' esquerda, o QR a' direita e o nome do consorcio sob a linha do meio. Antes
# ela seguia a FRC 21 impressa com margem (17,9 a 189,8 mm), e a gerada saia estreita.

X0, X1 = 6.0, 202.6
CINZA = (217, 217, 217)
CAB = (18.8, 45.1)                                                     # cabecalho: logo | identificacao | QR
CAB_X = (71.1, 137.7)
COL_SERV = (6.0, 17.0, 137.7, 148.5, 159.3, 181.0, 202.6)             # SEQ | DESCRICAO | UM | QTDE | VU | VT
COL_INFO = (6.0, 17.0, 49.4, 137.7, 159.3, 181.0, 202.6)              # NFSE | CNPJ | RAZAO | BRUTO | RET | LIQ
X_DIREITA = 138.2                                                      # CEP, inscricao e e-mail dos dados


class _Pdf(FPDF):
    def __init__(self):
        super().__init__(unit="mm", format="A4")
        self.set_auto_page_break(False)
        self.set_margins(0, 0, 0)
        fonte = carta.fonte_carta()
        if fonte:
            self.add_font("Frc", "", str(fonte[0]))
            self.add_font("Frc", "B", str(fonte[1]))
            self.fonte, self.unicode = "Frc", True
        else:
            self.fonte, self.unicode = "Helvetica", False
        self.set_line_width(0.2)
        self.set_draw_color(0, 0, 0)

    def t(self, s: str) -> str:
        if self.unicode:
            return s
        for de, para in carta._TROCAS_LATIN1.items():
            s = s.replace(de, para)
        return s.encode("latin-1", "replace").decode("latin-1")

    def texto(self, x: float, y: float, w: float, s: str, tam: float, negrito: bool = False, align: str = "L"):
        """Uma linha com o centro vertical em `y`."""
        self.set_font(self.fonte, "B" if negrito else "", tam)
        self.set_xy(x, y - tam * 0.2)
        self.cell(w, tam * 0.4, self.t(s), align=align)

    def rotulo_valor(self, x: float, y: float, rotulo: str, valor: str, tam: float = 6.5):
        self.set_font(self.fonte, "", tam)
        larg = self.get_string_width(self.t(rotulo + " "))
        self.texto(x, y, larg, rotulo + " ", tam)
        self.texto(x + larg, y, 130, valor, tam, negrito=True)

    def caixa(self, x0: float, y0: float, x1: float, y1: float, fundo: bool = False):
        if fundo:
            self.set_fill_color(*CINZA)
        self.rect(x0, y0, x1 - x0, y1 - y0, style="DF" if fundo else "D")

    def imagem(self, arq: Path, x0: float, y0: float, x1: float, y1: float, larg: float, alt: float):
        """A imagem no maior tamanho que cabe em `larg` x `alt` sem deformar, centrada no quadro (x0, y0, x1, y1)."""
        from PIL import Image          # o fpdf2 ja' depende do Pillow
        with Image.open(arq) as im:
            w, h = im.size
        esc = min(larg / w, alt / h)
        w, h = w * esc, h * esc
        self.image(str(arq), x=(x0 + x1 - w) / 2, y=(y0 + y1 - h) / 2, w=w, h=h)


def _bloco_dados(pdf: _Pdf, y_barra: float, y_corpo: float, y_fim: float, titulo: str, d: dict):
    pdf.caixa(X0, y_barra, X1, y_corpo, fundo=True)
    pdf.texto(X0, (y_barra + y_corpo) / 2, X1 - X0, titulo, 7.1, True, "C")
    pdf.caixa(X0, y_corpo, X1, y_fim)
    linhas = [y_corpo + 4.35 + 2.9 * k for k in range(5)]
    esq = [("Nome/Razão Social:", d["razao_social"]), ("ENDEREÇO:", d["endereco"]),
           ("MUNICÍPIO/ESTADO/PAIS:", d["municipio"]), ("CNPJ:", d["cnpj"]), ("TELEFONE:", d["telefone"])]
    for y, (r, v) in zip(linhas, esq):
        pdf.rotulo_valor(X0 + 0.7, y, r, v)
    dir_ = [("CEP:", d["cep"]), ("INSCRIÇÃO MUNICIPAL:", d["inscricao_municipal"]), ("E-MAIL:", d["email"])]
    for y, (r, v) in zip(linhas[2:], dir_):
        pdf.rotulo_valor(X_DIREITA, y, r, v)


def desenhar_pdf(doc: dict) -> bytes:
    d = doc["dados"]
    pdf = _Pdf()
    pdf.add_page()
    # cabecalho: logo | titulo e identificacao | QR (os dois do cadastro do consorcio)
    y0, y1 = CAB
    xa, xb = CAB_X
    logo = carta._arquivo_de_dados(d.get("logo"))   # copiado do cadastro para a pasta de dados (issue #110)
    if logo:
        pdf.imagem(logo, X0, y0, xa, y1, 52.0, y1 - y0 - 0.2)
    else:
        pdf.set_font(pdf.fonte, "B", 9)
        pdf.set_xy(X0 + 2, y0 + 8)
        pdf.multi_cell(xa - X0 - 4, 4.5, pdf.t(doc["nome_consorcio"]), align="C")
    qr = carta._arquivo_de_dados(d.get("qr"))       # issue #1098: o QR da FRC do consorcio, se o cadastro tiver
    if qr:
        pdf.imagem(qr, xb, y0, X1, y1, 26.1, y1 - y0 - 0.2)
    pdf.caixa(X0, y0, X1, y1)                       # a moldura por cima das imagens (o branco delas cobriria a linha)
    pdf.line(xa, y0, xa, y1)
    pdf.line(xb, y0, xb, y1)
    pdf.texto(xa, y0 + 3.05, xb - xa, "FATURA DE RECEBIMENTO DE CONSÓRCIO", 7.1, True, "C")
    pdf.set_fill_color(*CINZA)
    pdf.rect(xa, 24.6, xb - xa, 14.7, style="F")
    colunas = ((74.9, 19.9), (94.6, 19.9), (114.8, 19.9))
    for (x, w), (r1, v1), (r2, v2) in zip(colunas, (("Número da Fatura", f"{doc['numero']:05d}"),
                                                    ("Série", "ÚNICA"), ("Data de Geração", doc["data"])),
                                          (("Natureza da Operação", "RECEBIMENTO"), ("Sigla", "FRC"),
                                           ("Data de Vencimento", "25 DDL"))):
        pdf.texto(x, 26.25, w, r1, 4.7, False, "C")
        pdf.texto(x, 29.25, w, v1, 5.9, True, "C")
        pdf.texto(x, 34.95, w, r2, 4.7, False, "C")
        pdf.texto(x, 37.95, w, v2, 5.9, True, "C")
    pdf.set_font(pdf.fonte, "", 4.7)
    rot = pdf.t("Código Autenticador Interno: ")
    larg = pdf.get_string_width(rot)
    pdf.set_font(pdf.fonte, "B", 5.9)
    larg_v = pdf.get_string_width("GL.SGI.FRP.300")
    x = xa + (xb - xa - larg - larg_v) / 2
    pdf.texto(x, 42.3, larg, rot, 4.7)
    pdf.texto(x + larg, 42.3, larg_v + 1, "GL.SGI.FRP.300", 5.9, True)

    _bloco_dados(pdf, 45.1, 51.0, 71.3, "DADOS DO PRESTADOR DE SERVIÇOS", d["prestador"])
    _bloco_dados(pdf, 71.3, 77.2, 97.5, "DADOS DO TOMADOR DE SERVIÇOS", d["tomador"])

    # servico (sem a coluna vazia que a FRC 21 tinha entre SEQ. e a descricao: a do consorcio nao tem)
    ys0, ys1, ys2 = 97.5, 103.1, 122.5
    pdf.caixa(X0, ys0, X1, ys1, fundo=True)
    for x in COL_SERV[1:-1]:
        pdf.line(x, ys0, x, ys2)
    for (a, b), s in zip(zip(COL_SERV, COL_SERV[1:]), ("SEQ.", "DESCRIÇÃO DOS SERVIÇOS", "U.M.", "QTDE.",
                                                         "V. UNITÁRIO", "VALOR TOTAL")):
        pdf.texto(a, (ys0 + ys1) / 2, b - a, s, 7.1, True, "C")
    pdf.caixa(X0, ys1, X1, ys2)
    meio = (ys1 + ys2) / 2
    pdf.texto(COL_SERV[0], meio, COL_SERV[1] - COL_SERV[0], "1", 5.9, False, "C")
    pdf.set_font(pdf.fonte, "", 5.9)
    larg_desc = COL_SERV[2] - COL_SERV[1] - 1.0
    linhas_desc = pdf.multi_cell(larg_desc, 2.7, pdf.t(doc["descricao"]), align="C", dry_run=True, output="LINES")
    pdf.set_xy(COL_SERV[1] + 0.5, meio - len(linhas_desc) * 2.7 / 2)
    pdf.multi_cell(larg_desc, 2.7, pdf.t(doc["descricao"]), align="C")
    pdf.texto(COL_SERV[2], meio, COL_SERV[3] - COL_SERV[2], "UND.", 5.9, False, "C")
    pdf.texto(COL_SERV[3], meio, COL_SERV[4] - COL_SERV[3], "1", 5.9, False, "C")
    tot = doc["totais"]
    for (a, b) in ((COL_SERV[4], COL_SERV[5]), (COL_SERV[5], COL_SERV[6])):
        pdf.texto(a + 1.4, meio, 8, "R$", 5.9)
        pdf.texto(a, meio, b - a - 2.1, _br(tot["bruto"]), 5.9, False, "R")

    # totais
    y, alt_tot, xv = ys2, 5.41, COL_SERV[5]
    for rotulo, chave in (("TOTAL BRUTO FATURADO", "bruto"), ("RETENÇÃO DE INSS", "inss"), ("RETENÇÃO DE IRRF", "irrf"),
                          ("RETENÇÃO DE ISS", "iss"), ("TOTAL LIQUIDO FATURADO", "liquido")):
        pdf.caixa(X0, y, X1, y + alt_tot, fundo=True)
        pdf.line(xv, y, xv, y + alt_tot)
        pdf.texto(X0, y + alt_tot / 2, xv - X0 - 0.5, rotulo, 4.7, True, "R")
        pdf.texto(xv + 1.1, y + alt_tot / 2, 8, "R$", 4.7, True)
        pdf.texto(xv, y + alt_tot / 2, X1 - xv - 0.6, _br(tot[chave]), 4.7, True, "R")
        y += alt_tot

    # informacoes complementares
    y = 152.5
    pdf.caixa(X0, y, X1, y + 2.9, fundo=True)
    pdf.texto(X0, y + 1.45, X1 - X0, "INFORMAÇÕES COMPLEMENTARES", 7.1, True, "C")
    y += 2.9
    cab = ("N° NFSE", "CNPJ", d.get("rotulo_empresa") or "RAZÃO SOCIAL", "V. BRUTO", "RETENÇÕES", "V. LIQUIDO")
    linhas = [cab] + [(x["numero"], x["cnpj"], x["razao_social"], _br(x["bruto"]), _br(x["retencoes"]), _br(x["liquido"]))
                      for x in doc["linhas"]]
    for i, linha in enumerate(linhas):
        pdf.caixa(X0, y, X1, y + 3.75)
        for x in COL_INFO[1:-1]:
            pdf.line(x, y, x, y + 3.75)
        for (a, b), s in zip(zip(COL_INFO, COL_INFO[1:]), linha):
            pdf.texto(a, y + 1.875, b - a, str(s), 4.7, i == 0, "C")
        y += 3.75

    # linhas para as assinaturas (a FRC sai sem assinatura: o DocuSign assina por fora); o consorcio assina na do meio,
    # e o nome dele vai embaixo dela, como na FRC do consorcio. Muitas notas empurram as linhas para baixo
    y_ass = max(184.1, y + 17.5)
    pdf.line(xa, y_ass, xb, y_ass)
    pdf.texto(xa, y_ass + 1.55, xb - xa, doc["nome_consorcio"], 6.5, False, "C")
    pdf.line(X0, y_ass + 2.9, 60.4, y_ass + 2.9)
    pdf.line(COL_SERV[3], y_ass + 2.9, X1, y_ass + 2.9)
    return bytes(pdf.output())


# --- desenho: planilha (openpyxl) ---------------------------------------------------------------------------
# A FRC original e' uma planilha: a grade abaixo segue as mesmas divisas do PDF (colunas A..J) e as mesmas alturas.

_LARGURAS_MM = (11.0, 32.4, 21.7, 22.2, 22.2, 22.2, 10.8, 10.8, 21.7, 21.6)
_ALT_CAB = (5.8, 2.9, 3.1, 2.7, 2.9, 3.1, 5.8)          # mm das linhas 1-7, de cima para baixo
_FINO = Side(style="thin", color="000000")
_CINZA = PatternFill("solid", fgColor="D9D9D9")
# A grade e as fontes vao 1,5x maiores que no PDF (Arial no Excel pede folga) e o "ajustar a 1 pagina" devolve ao A4.
ESCALA = 1.5


CELULA_DA_DATA = "F3"       # "Data de Geração", no cabecalho


def desenhar_xlsx(doc: dict) -> bytes:
    d = doc["dados"]
    wb = Workbook()
    ws = wb.active
    ws.title = "FRC"
    ws.sheet_view.showGridLines = False
    for i, mm in enumerate(_LARGURAS_MM):
        ws.column_dimensions[chr(65 + i)].width = round((mm * ESCALA * 96 / 25.4 - 5) / 7, 2)   # unidade do Excel

    def alt(linha: int, mm: float):
        ws.row_dimensions[linha].height = round(mm * ESCALA * 2.835, 1)

    def cel(ref: str, valor, tam: float = 8, negrito: bool = False, h: str = "center", fundo: bool = False,
            quebra: bool = False, fmt: str | None = None):
        c = ws[ref]
        c.value = valor
        c.font = Font(name="Arial", size=tam, bold=negrito)
        c.alignment = Alignment(horizontal=h, vertical="center", wrap_text=quebra)
        if fundo:
            c.fill = _CINZA
        if fmt:
            c.number_format = fmt
        return c

    def juntar(faixa: str):
        ws.merge_cells(faixa)

    def moldura(faixa: str, fundo: bool = False):
        linhas = ws[faixa if ":" in faixa else f"{faixa}:{faixa}"]
        for r, linha in enumerate(linhas):
            for k, c in enumerate(linha):
                c.border = Border(left=_FINO if k == 0 else None, right=_FINO if k == len(linha) - 1 else None,
                                  top=_FINO if r == 0 else None, bottom=_FINO if r == len(linhas) - 1 else None)
                if fundo:
                    c.fill = _CINZA

    def rico(rotulo: str, valor: str, tam: float = 9.5):
        return CellRichText(TextBlock(InlineFont(rFont="Arial", sz=tam), rotulo + " "),
                            TextBlock(InlineFont(rFont="Arial", sz=tam, b=True), valor))

    px = ESCALA * 96 / 25.4                             # pixels por mm na grade
    emu = 9525                                          # EMU por pixel

    def imagem(arq: Path, col: int, larg_quadro: float, larg: float, alt_max: float):
        """A imagem no maior tamanho que cabe em `larg` x `alt_max` (mm), centrada no quadro do cabecalho que comeca na
        coluna `col` e tem `larg_quadro` mm de largura."""
        img = ImagemXlsx(str(arq))
        esc = min(larg * px / img.width, alt_max * px / img.height)
        img.width, img.height = round(img.width * esc), round(img.height * esc)
        dx = (larg_quadro * px - img.width) / 2
        dy = (sum(_ALT_CAB) * px - img.height) / 2
        img.anchor = OneCellAnchor(_from=AnchorMarker(col=col, row=0, colOff=round(dx) * emu, rowOff=round(dy) * emu),
                                   ext=XDRPositiveSize2D(img.width * emu, img.height * emu))
        ws.add_image(img)

    # cabecalho (linhas 1-7): logo | titulo e identificacao | QR
    for linha, mm in zip(range(1, 8), _ALT_CAB):
        alt(linha, mm)
    juntar("A1:C7"); moldura("A1:C7")
    juntar("G1:J7"); moldura("G1:J7")
    moldura("D1:F7")
    juntar("D1:F1"); cel("D1", "FATURA DE RECEBIMENTO DE CONSÓRCIO", 10.5, True)
    for col, (r1, v1), (r2, v2) in zip("DEF", (("Número da Fatura", f"{doc['numero']:05d}"), ("Série", "ÚNICA"),
                                               ("Data de Geração", doc["data"])),
                                       (("Natureza da Operação", "RECEBIMENTO"), ("Sigla", "FRC"),
                                        ("Data de Vencimento", "25 DDL"))):
        cel(f"{col}2", r1, 7, fundo=True); cel(f"{col}3", v1, 9, True, fundo=True)
        ws[f"{col}4"].fill = _CINZA
        cel(f"{col}5", r2, 7, fundo=True); cel(f"{col}6", v2, 9, True, fundo=True)
    juntar("D7:F7"); ws["D7"].value = rico("Código Autenticador Interno:", "GL.SGI.FRP.300", 7)
    ws["D7"].alignment = Alignment(horizontal="center", vertical="center")
    logo = carta._arquivo_de_dados(d.get("logo"))   # copiado do cadastro para a pasta de dados (issue #110)
    if logo:
        imagem(logo, 0, sum(_LARGURAS_MM[:3]), 52.0, sum(_ALT_CAB) - 0.2)
    else:
        cel("A1", doc["nome_consorcio"], 12, True, quebra=True)
    qr = carta._arquivo_de_dados(d.get("qr"))       # issue #1098
    if qr:
        imagem(qr, 6, sum(_LARGURAS_MM[6:]), 26.1, sum(_ALT_CAB) - 0.2)

    def dados(inicio: int, titulo: str, p: dict) -> int:
        alt(inicio, 5.9)
        juntar(f"A{inicio}:J{inicio}"); moldura(f"A{inicio}:J{inicio}", fundo=True)
        cel(f"A{inicio}", titulo, 10.5, True, fundo=True)
        alt(inicio + 1, 1.2)
        esq = [("Nome/Razão Social:", p["razao_social"]), ("ENDEREÇO:", p["endereco"]),
               ("MUNICÍPIO/ESTADO/PAIS:", p["municipio"]), ("CNPJ:", p["cnpj"]), ("TELEFONE:", p["telefone"])]
        dir_ = [None, None, ("CEP:", p["cep"]), ("INSCRIÇÃO MUNICIPAL:", p["inscricao_municipal"]), ("E-MAIL:", p["email"])]
        for k, (e, dd) in enumerate(zip(esq, dir_)):
            r = inicio + 2 + k
            alt(r, 3.3)          # acento de maiuscula (Ó, Á) pede a linha mais alta que no PDF
            ws[f"A{r}"].value = rico(*e)
            if dd:
                ws[f"G{r}"].value = rico(*dd)
        alt(inicio + 7, 2.6)
        moldura(f"A{inicio + 1}:J{inicio + 7}")
        return inicio + 8

    r = dados(8, "DADOS DO PRESTADOR DE SERVIÇOS", d["prestador"])
    r = dados(r, "DADOS DO TOMADOR DE SERVIÇOS", d["tomador"])

    # servico (sem coluna vazia entre SEQ. e a descricao, como na FRC do consorcio)
    alt(r, 5.6)
    for faixa, s in (("A", "SEQ."), ("B:F", "DESCRIÇÃO DOS SERVIÇOS"), ("G", "U.M."), ("H", "QTDE."),
                     ("I", "V. UNITÁRIO"), ("J", "VALOR TOTAL")):
        a, _, b = faixa.partition(":")
        if b:
            juntar(f"{a}{r}:{b}{r}")
        moldura(f"{a}{r}:{b or a}{r}", fundo=True)
        cel(f"{a}{r}", s, 10.5, True, fundo=True)
    r += 1
    alt(r, 19.4)
    juntar(f"B{r}:F{r}")
    for faixa in ("A", "B:F", "G", "H", "I", "J"):
        a, _, b = faixa.partition(":")
        moldura(f"{a}{r}:{b or a}{r}")
    tot = doc["totais"]
    cel(f"A{r}", 1, 9); cel(f"B{r}", doc["descricao"], 9, quebra=True); cel(f"G{r}", "UND.", 9)
    cel(f"H{r}", 1, 9)
    moeda = '"R$" * #,##0.00'
    cel(f"I{r}", tot["bruto"] / 100, 9, h="right", fmt=moeda); cel(f"J{r}", tot["bruto"] / 100, 9, h="right", fmt=moeda)
    r += 1
    for rotulo, chave in (("TOTAL BRUTO FATURADO", "bruto"), ("RETENÇÃO DE INSS", "inss"), ("RETENÇÃO DE IRRF", "irrf"),
                          ("RETENÇÃO DE ISS", "iss"), ("TOTAL LIQUIDO FATURADO", "liquido")):
        alt(r, 5.41)
        juntar(f"A{r}:I{r}"); moldura(f"A{r}:I{r}", fundo=True); moldura(f"J{r}", fundo=True)
        cel(f"A{r}", rotulo, 7, True, h="right", fundo=True)
        cel(f"J{r}", tot[chave] / 100, 7, True, h="right", fundo=True, fmt=moeda)
        r += 1
    alt(r, 2.9)
    r += 1

    # informacoes complementares
    alt(r, 2.9)
    juntar(f"A{r}:J{r}"); moldura(f"A{r}:J{r}", fundo=True)
    cel(f"A{r}", "INFORMAÇÕES COMPLEMENTARES", 10.5, True, fundo=True)
    r += 1
    faixas = ("A", "B", "C:F", "G:H", "I", "J")
    cab = ("N° NFSE", "CNPJ", d.get("rotulo_empresa") or "RAZÃO SOCIAL", "V. BRUTO", "RETENÇÕES", "V. LIQUIDO")
    linhas = [cab] + [(x["numero"], x["cnpj"], x["razao_social"], x["bruto"] / 100, x["retencoes"] / 100,
                       x["liquido"] / 100) for x in doc["linhas"]]
    for i, linha in enumerate(linhas):
        alt(r, 3.75)
        for faixa, v in zip(faixas, linha):
            a, _, b = faixa.partition(":")
            if b:
                juntar(f"{a}{r}:{b}{r}")
            moldura(f"{a}{r}:{b or a}{r}")
            cel(f"{a}{r}", v, 7, i == 0, fmt="#,##0.00" if isinstance(v, float) else None)
        r += 1

    # linhas para as assinaturas, como no PDF: o nome do consorcio sob a do meio
    alt(r, 17.5)
    for c in "DEF":
        ws[f"{c}{r}"].border = Border(bottom=_FINO)
    r += 1
    alt(r, 2.9)
    juntar(f"D{r}:F{r}"); cel(f"D{r}", doc["nome_consorcio"], 9.5)
    for c in "ABHIJ":
        ws[f"{c}{r}"].border = Border(bottom=_FINO)

    ws.print_area = f"A1:J{r}"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = "portrait"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 1
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_options.horizontalCentered = True
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


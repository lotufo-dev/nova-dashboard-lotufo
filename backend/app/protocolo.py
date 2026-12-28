"""Protocolo de medicao feito pelo sistema (bloco 5; spec 2026-09-21 §3 passos 4 a 7, §5.3, §5.4, §6).

Um PROTOCOLO e' um documento a assinar e um oficio. A FAMILIA do orgao decide as ETAPAS (SINFRA tem
duas: medicao assinada e nota), as PARTES do PDF e os anexos SOLTOS do e-mail; o CADASTRO do orgao
decide destinatarios, textos, pecas tecnicas e sua ordem, ordem das certidoes e limite por documento.

Ciclo: rascunho -> montado (PDF gerado para assinar) -> assinado (PDF do DocuSign conferido) ->
enviado (e-mail aceito). Descartado sai do ciclo. O que falta vira PENDENCIA (avisa e deixa seguir);
so' bloqueia o que e' erro (medicao encerrada, sem destinatario, anexos acima do teto do e-mail).
"""
import datetime
import hashlib
import json
import os
import re
from dataclasses import dataclass, replace
from html import escape, unescape

from app import nome_obra
from app import (ac_da_carta, arquivos, assinatura, auditoria, carta, cadastro_arquivos, checklist, correio, db,
                 documentos, envio_reserva, espelhos, frc, leitura_pdf, medicoes, oficios, pdfs, tempo)
from app import ancoras_docusign, conferencia_cartas, destinatarios, html_email, medicao_planilhas, reajuste, siga

TIPOS_PECA = cadastro_arquivos.TIPOS_PECA
ROTULO_NATUREZA = {"execucao": "Medição", "projeto": "Projeto", "reajuste": "Reajuste"}
ENCERRADAS = ("cancelada", "desistida", "recebida")
SEM_NOTA = ("prevista", "espelho_gerado", "espelho_enviado")
MIN_JUSTIFICATIVA = 10           # enviar com pendencia exige uma frase, nao "." (gate Sol do bloco 5)
# 09/10/2026: documento extra do envio (ex.: justificativa tecnica). Vai SEMPRE solto no e-mail, em qualquer orgao,
# nunca dentro do PDF da carta -- por isso anexar ou remover nao desfaz o montado/assinado.
ANEXO = "anexo"
CONFIRMADO_COM_FALTA = "Envio confirmado com o que faltava: "     # issue #213
JUSTIFICATIVA_POS_ENVIO ="Pendência surgida entre a prévia e o envio; o e-mail já tinha saído"
# Issue #278 (spec 2026-10-20 §4 item 2): na MT-PAR e na Prefeitura o oficio de reajuste da Nª medicao e' da Lotufo e
# cita o apostilamento que cobre a competencia. Sem termo que a cubra, a nota de reajuste nao pode sair: o aviso vai
# entre as pendencias (desde a montagem) e o envio, alem da confirmacao do que falta, exige justificativa escrita.
# Na SINFRA o oficio de reajuste e' aba do caderno (feito por fora); na SES o reajuste sai por aditivo (#390).
FAMILIAS_OFICIO_REAJUSTE = ("mtpar", "prefeitura")
SEM_APOSTILAMENTO = "sem_apostilamento"
JUSTIFICATIVA_SEM_APOSTILAMENTO = ("Sem apostilamento que cubra a competência do reajuste: escreva a justificativa do "
                                   f"envio, com pelo menos {MIN_JUSTIFICATIVA} caracteres")
# Issue #996 (decisao do dono de 09/12/2026): a nota que espera o "Validar" do passo Notas (a que chegou pela resposta
# do faturamento, ou cuja conferencia com o espelho passa do arredondamento) trava o envio da nota; a janela do Validar
# substitui o motivo escrito da nota divergente (#562). No registro por fora ela e' pendencia (`NOTA_A_VALIDAR`).
NOTA_A_VALIDAR = "nota_a_validar"
NOTA_SEM_LEITURA = "nota_sem_leitura"
NOTA_DE_FORA = "nota_de_fora"
NOTA_SEM_PDF = "nota_sem_pdf"
# Issue #956 (P19 e regra geral da issue #950; docs/adr/0002, emenda de 07/12/2026): nenhum envio pede motivo. A
# janela de confirmacao lista o que vai, o que falta e a certidao que vai vencida; "Confirmar" envia, e a auditoria
# grava a lista sozinha. Substitui o "Enviar sem ela, com justificativa" da issue #925 no envio da nota.
ETAPAS_DA_NOTA = ("nota", "unico")       # o envio da nota ao orgao (notas_envio._etapa)
# Issue #956: as certidoes do envio da nota sao escolhidas pela pessoa (`certidoes_selecao`, migracao 115). A exigida
# que nao vai e' pendencia `certidao` (falta); a escolhida vencida vai, e e' pendencia `certidao_vencida` (alerta).
CERTIDAO_FALTA = "certidao"
CERTIDAO_VENCIDA = "certidao_vencida"
CERTIDOES_MUDARAM = ("As certidões escolhidas mudaram depois que o pacote foi montado: monte o pacote de novo (e "
                     "assine de novo, se já tinha assinado)")
# terceira rodada da revisao da PR #984: a marcada que o pacote nao leva (a exigida anexada depois da montagem, ou a
# marcada depois): a pessoa nao mexeu no que o pacote levou, entao o texto diz as duas saidas
CERTIDAO_FORA_DO_PACOTE = ("Há certidão marcada que não está no pacote montado: monte o pacote de novo para levá-la "
                           "(e assine de novo, se já tinha assinado) ou desmarque-a")
SELECAO_MUDOU = "As certidões escolhidas mudaram depois da prévia: confira o e-mail de novo antes de enviar"
LINKS_MUDARAM = "Os links do OneDrive mudaram depois da prévia: confira o e-mail de novo antes de enviar"
APOSTILAMENTO_MUDOU = ("O apostilamento do reajuste mudou depois da montagem: monte o pacote de novo (e assine de novo, "
                       "se já tinha assinado)")
# Rodada 2 da PR #435: a frase do termo nunca fica no texto editavel. O texto da carta (o padrao, o gravado e o editado)
# guarda o marcador; a frase entra so' na montagem, do mesmo `apostilamentos` que vai gravado no pacote.
MARCADOR_APOSTILAMENTO = "{apostilamento}"
# Issue #448: a tela nao mostra o marcador cru; mostra este texto, que a API converte de volta antes de montar.
MARCADOR_NA_TELA = "[citação do termo de apostilamento]"
TEXTO_SEM_O_TERMO = ("O texto da carta não cita o termo de apostilamento de agora: na seção Protocolo, escreva "
                     f"{MARCADOR_NA_TELA} no parágrafo em que o ofício cita o termo e monte o pacote de novo")
# Issue #448: o GUID entre chaves do link do SharePoint (sourcedoc={6C5B...-...}) nao e' campo; o resto continua
_GUID = r"[0-9A-Fa-f]{8}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{4}-?[0-9A-Fa-f]{12}"
_CAMPO_SEM_DADO = re.compile(r"\{(?!" + _GUID + r"\})[^{}\s]+\}")
# Issue #448: o marcador legivel escrito diferente (sem acento, com erro) nao e' convertido: sairia cru no oficio
_ABRE_CITACAO = re.compile(r"\[\s*cita[cç][aã]o", re.IGNORECASE)
_CITA_O_TERMO = re.compile(r"termo\s+de\s+apost|apostil", re.IGNORECASE)
MARCADOR_TORTO = (f"O texto da carta tem a citação do termo escrita diferente: use exatamente {MARCADOR_NA_TELA} "
                  "(ou apague-a)")
NUMERO_ORGAO_VAZIO = "Informe o número do protocolo no órgão"
# A-13 (testes de quebra 10/10/2026): o link vira <a href> no e-mail oficial ao orgao; so' o OneDrive e o SharePoint
# da Lotufo. Comparacao exata do host: "...sharepoint.com.evil.test" nao passa. Issue #118: os hosts vem de
# DASH_SHAREPOINT_HOSTS (separados por virgula; repositorio publico); sem a variavel, nenhum link passa.
VARIAVEL_HOSTS_LINK = "DASH_SHAREPOINT_HOSTS"


def marcador_torto(texto: str) -> bool:
    """Ha' no texto um trecho entre colchetes que tenta citar o termo: "[citação..." ou "[... apostil...", fechado na mesma
    linha. Olha cada citacao uma vez: numa expressao so', um texto cheio de "[" sem fechar segurava o servidor por minutos."""
    def fecha(i: int) -> bool:
        fim = texto.find("]", i)
        return fim >= 0 and texto.find("\n", i, fim) < 0

    def abre(i: int) -> bool:
        quebra = texto.rfind("\n", 0, i)
        ultima = max(quebra, texto.rfind("]", 0, i))
        # o "[" na mesma linha, ou no fim da linha de cima, so' com espaco depois dele
        return texto.find("[", ultima + 1, i) >= 0 or (ultima == quebra >= 0 and texto[:quebra].rstrip().endswith("["))

    return (any(fecha(m.end()) for m in _ABRE_CITACAO.finditer(texto))
            or any(fecha(m.end()) and abre(m.start()) for m in _CITA_O_TERMO.finditer(texto)))


def dominios_link() -> tuple[str, ...]:
    return tuple(h for h in (x.strip().lower() for x in os.environ.get(VARIAVEL_HOSTS_LINK, "").split(",")) if h)


@dataclass(frozen=True)
class Etapa:
    chave: str                  # 'unico' | 'medicao' | 'nota'
    rotulo: str
    carta: bool                 # gera carta e passa pela assinatura
    capa: bool                  # SES: pagina "42ª MEDIÇÃO / PERÍODO"
    divisorias: bool            # SES: pagina de titulo antes de cada secao
    partes: tuple[str, ...]     # ordem do PDF: 'carta', 'notas', 'certidoes', 'pecas'
    soltos: tuple[str, ...]     # anexos do e-mail fora do PDF: 'planilha', 'notas', 'certidoes_zip', 'cno',
                                # 'regularidade', 'pecas_soltas'
    marca_protocolada: bool
    junta_naturezas: bool       # execucao e reajuste no mesmo e-mail (cada um no seu PDF)


FAMILIAS: dict[str, tuple[Etapa, ...]] = {
    "mtpar": (Etapa("unico", "Protocolo", True, False, False, ("carta", "notas", "certidoes"), (), True, False),),
    "ses": (Etapa("unico", "Protocolo", True, True, True, ("carta", "notas", "certidoes", "pecas"), (), True, False),),
    "sinfra": (Etapa("medicao", "Medição assinada", True, False, False, ("carta", "pecas"), ("planilha",), False, True),
               # D5 (09/10/2026): sem a ficha do CNO; relatorios assinados (BRT, SACID) vao soltos quando anexados.
               Etapa("nota", "Nota, certidões e regularidade", False, False, False, (),
                     ("notas", "certidoes_zip", "regularidade", "pecas_soltas"), True, True)),
    "prefeitura": (Etapa("unico", "Protocolo", True, False, False, ("carta", "notas"),
                         ("certidoes_zip", "pecas_soltas"), True, False),),
}


# --- leitura ---------------------------------------------------------------------------------------

def _contrato(conn, contrato_id: int) -> dict:
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None:
        raise ValueError(f"Contrato {contrato_id} não encontrado")
    return dict(c)


def _orgao(conn, c: dict) -> tuple[str, dict, dict]:
    if not c.get("orgao_id"):
        raise ValueError("Contrato sem órgão no cadastro: não há família de protocolo")
    o = conn.execute("SELECT * FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
    return o["familia"], json.loads(o["regras"] or "{}"), dict(o)


def etapas_do_contrato(conn, contrato_id: int) -> list[Etapa]:
    familia, _, _ = _orgao(conn, _contrato(conn, contrato_id))
    return list(FAMILIAS[familia])


def _etapa(familia: str, chave: str) -> Etapa:
    for e in FAMILIAS[familia]:
        if e.chave == chave:
            return e
    raise ValueError(f"A família {familia} não tem a etapa {chave!r}")


def _junta_do_orgao(regras: dict, o: dict) -> bool:
    """D9 (09/10/2026): orgao que recebe medicao e reajuste no mesmo e-mail e no mesmo oficio (Pref. VG, CT-254).
    Regra `junta_naturezas` do cadastro; sem ela, a Pref. VG junta e as demais seguem a familia."""
    return bool(regras.get("junta_naturezas", o.get("chave") == "pref-vg"))


def junta_naturezas(regras: dict, o: dict, e: Etapa) -> bool:
    return e.junta_naturezas or _junta_do_orgao(regras, o)


class Bloqueio(ValueError):
    """O que impede o envio sem saida pela confirmacao (FRC assinada que nao vale, pacote a montar de novo). A certidao
    vencida deixou de bloquear em 07/12/2026 (issue #956, docs/adr/0002)."""


class ConfirmarPendencias(ValueError):
    """Issue #213 (decisao do dono de 16/10/2026): documento faltando nao bloqueia, mas o envio so' sai com a
    confirmacao de quem clicou sobre a lista do que falta. Sem confirmacao, ou com a lista confirmada diferente da
    de agora, o envio e' recusado antes da reserva; `pendencias` e' a lista de agora, para a tela pedir de novo."""
    codigo = "CONFIRMAR_PENDENCIAS"

    def __init__(self, mensagem: str, itens: list[dict]):
        super().__init__(mensagem)
        self.itens = [{"codigo": x["codigo"], "mensagem": x["mensagem"]} for x in itens]
        self.pendencias = [x["mensagem"] for x in itens]

    def detalhe(self) -> dict:
        # `itens` leva o codigo, para a tela manter o nivel de cada linha (certidao e' critico)
        return {"codigo": self.codigo, "mensagem": str(self), "pendencias": self.pendencias, "itens": self.itens}


class AnexosMudaram(ValueError):
    """Issue #100 (gate Sol S2, PR #141): a lista de anexos de agora nao e' a da previa. Subclasse de ValueError, entao a
    rota do protocolo responde como antes; a do envio da nota manda `codigo` para a tela recarregar so' nesse caso."""
    codigo = "ANEXOS_MUDARAM"


titulo = medicoes.titulo          # bloco 6: o titulo mora em `medicoes` (lista de medicoes em andamento)


def _obra(c: dict) -> str:
    return nome_obra.curto(c)


def _medicoes(conn, protocolo_id: int) -> list[dict]:
    return [medicoes.com_o_sinal(r) for r in conn.execute(
        f"SELECT m.*, {medicoes.SQL_APROVADO} AS aprovado_com_sinal FROM protocolo_medicoes pm JOIN medicoes m ON m.id=pm.medicao_id "
        "WHERE pm.protocolo_id=? ORDER BY m.tipo='reajuste', m.id", (protocolo_id,))]


def _periodo(conn, m: dict) -> str:
    """O periodo da medicao, que o boletim assinado e o resumo dela tambem dizem; sem ele, o do espelho; senao, o mes.
    Pela medicao a carta sai certa mesmo com o espelho so' do ultimo mes, que depois da nota nao se gera mais."""
    if da_medicao := medicao_planilhas.periodos(conn, [m["id"]]).get(m["id"]):
        ini, fim = (datetime.date.fromisoformat(d) for d in da_medicao)
        return f"{ini:%d/%m/%Y} a {fim:%d/%m/%Y}"
    e = conn.execute(
        "SELECT e.periodo_inicio, e.periodo_fim FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "WHERE em.medicao_id=? AND e.situacao='vigente' ORDER BY e.versao DESC LIMIT 1", (m["id"],)).fetchone()
    ano, mes = int(m["competencia"][:4]), int(m["competencia"][5:7])
    ini = datetime.date(ano, mes, 1)
    fim = datetime.date(ano + (mes == 12), mes % 12 + 1, 1) - datetime.timedelta(days=1)
    if e and e["periodo_inicio"] and e["periodo_fim"]:
        ini, fim = datetime.date.fromisoformat(e["periodo_inicio"]), datetime.date.fromisoformat(e["periodo_fim"])
    return f"{ini:%d/%m/%Y} a {fim:%d/%m/%Y}"


def _de_cada_mes(ms: list[dict]) -> list[dict]:
    """A primeira medicao de cada competencia do envio, na ordem dele: a medicao e o reajuste do mesmo mes contam uma vez."""
    return list({m["competencia"]: m for m in reversed(ms)}.values())[::-1]


def _periodos(conn, ms: list[dict]) -> str:
    return " e ".join(dict.fromkeys(_periodo(conn, m) for m in _de_cada_mes(ms)))


def _vias_de_antes(conn, docs: list[dict]) -> set[int]:
    """Obra propria: dos PDFs da mesma nota numa medicao (baixado de novo, reenviado pelo faturamento), os anteriores ao ultimo
    anexado. E' a mesma nota quando o numero, o emissor e o valor sao iguais e o municipio nao diz outra coisa (cada prefeitura
    numera as suas); na duvida, o PDF sem valor lido nem digitado, vao os dois. No consorcio, quem escolhe e' a FRC (`frc.fora_do_envio`)."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    fora: set[int] = set()
    vias: dict[tuple, list] = {}
    for d in docs:
        if d["tipo_doc"] != "fatura" and (numero := (d["numero_nf"] or "").strip().lstrip("0")):
            vias.setdefault((d["medicao_id"], numero), []).append(d["id"])
    for (mid, _), ids in vias.items():
        if len(ids) < 2 or frc.de_consorcio(conn, mid):
            continue
        # a nota digitada, sem leitura, e' da propria empresa
        propria = conn.execute("SELECT cnpj FROM entidades WHERE coligada_rm=?", (notas._coligada_lotufo(conn),)).fetchone()
        lidas = [conn.execute(
            "SELECT d.id, COALESCE(json_extract(d.leitura,'$.prestador_cnpj'), ?) AS emissor, d.municipio, "
            "COALESCE(json_extract(d.leitura,'$.valor_centavos'), (SELECT COALESCE(n.valor_pdf_centavos, n.valor_centavos) "
            "FROM notas_fiscais n WHERE n.documento_id=d.id ORDER BY n.id DESC LIMIT 1)) AS valor "
            "FROM medicao_documentos d WHERE d.id=?",
            (propria["cnpj"] if propria else None, i)).fetchone() for i in sorted(ids, reverse=True)]
        valem: list = []
        for r in lidas:
            if any(r["emissor"] == v["emissor"] and r["valor"] is not None and r["valor"] == v["valor"]
                   and (None in (r["municipio"], v["municipio"]) or r["municipio"] == v["municipio"]) for v in valem):
                fora.add(r["id"])
            else:
                valem.append(r)
    return fora


def _docs_nota(conn, medicao_ids: list[int]) -> list[dict]:
    """Os PDFs de nota e a FRC assinada que vao ao orgao, na ordem do envio: a unica lista de onde saem o PDF unico,
    os anexos soltos, os numeros da carta, o corpo do e-mail e o passo de envio da tela."""
    if not medicao_ids:
        return []
    from app import notas
    marcas = ",".join("?" * len(medicao_ids))
    docs = [dict(r) for r in conn.execute(
        f"SELECT id, medicao_id, tipo_doc, nome, numero_nf, municipio, consorciada, arquivo FROM medicao_documentos "
        f"WHERE medicao_id IN ({marcas}) AND tipo_doc IN ('nfs','nf','fatura') AND arquivo IS NOT NULL "
        # O historico guarda inclusive anexos nao identificados e notas que o RM cancelou.
        # O numero digitado na conferencia manual tambem identifica o PDF.
        "AND (tipo_doc='fatura' OR NULLIF(TRIM(numero_nf), '') IS NOT NULL OR EXISTS ("
        "SELECT 1 FROM notas_fiscais n WHERE n.documento_id=medicao_documentos.id AND n.situacao='ativa')) "
        "ORDER BY tipo_doc='fatura', id", medicao_ids)]
    # Issue #169: com a FRC gerada pela dashboard, so' a assinada da FRC vigente vai; a de FRC substituida fica.
    assinadas = {mid: frc.assinada(conn, mid) for mid in {d["medicao_id"] for d in docs if d["tipo_doc"] == "fatura"}}
    # Issue #873 (docs/adr/0017): na obra de consorcio vai a nota que a FRC soma; a substituida fica na medicao.
    fora = {i for mid in {d["medicao_id"] for d in docs if d["tipo_doc"] == "nfs"} for i in frc.fora_do_envio(conn, mid)}
    fora.update(i for mid in medicao_ids for i in notas.documentos_inativos(conn, mid))
    fora |= _vias_de_antes(conn, [d for d in docs if d["id"] not in fora])
    return [d for d in docs if d["id"] not in fora
            and (d["tipo_doc"] != "fatura" or not assinadas[d["medicao_id"]]["controla"]
                 or (assinadas[d["medicao_id"]]["documento"] or {}).get("id") == d["id"])]


def _pecas(conn, protocolo_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT * FROM protocolo_pecas WHERE protocolo_id=? AND removida_em IS NULL ORDER BY id", (protocolo_id,))]


# O anexo gravado no banco que nao esta' mais na pasta de dados: a previa e o envio recusam com esta frase (409), em
# vez de 500. No envio, a leitura dos anexos vem antes da reserva e, de novo, antes do e-mail: nada sai nem e' gravado.
ARQUIVO_AUSENTE = "Um arquivo deste envio não está mais disponível no servidor."


def _bytes(rel: str) -> bytes:
    return arquivos.caminho_seguro(rel).read_bytes()


def _linha(conn, protocolo_id: int) -> dict:
    r = conn.execute("SELECT * FROM protocolos WHERE id=?", (protocolo_id,)).fetchone()
    if r is None:
        raise ValueError(f"Protocolo {protocolo_id} não encontrado")
    return dict(r)


# --- criar e pecas ---------------------------------------------------------------------------------

def _canonico(conn, c: dict, numero_oficio: str | None) -> str:
    sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?",
                         (c["entidade_id"],)).fetchone()["sigla_oficio"] if c.get("entidade_id") else "LT"
    return oficios.canonico(numero_oficio or "", sigla, tempo.hoje_local().year)


def conferir_numero(conn, contrato_id: int, digitado: str, protocolo_id: int | None = None) -> dict:
    """O numero digitado como sai na carta e onde ele ja' foi usado, fora deste protocolo (aviso, nao trava)."""
    canon = _canonico(conn, _contrato(conn, contrato_id), digitado)
    return {"numero_oficio": canon, "na_carta": oficios.na_carta(canon),
            "usos": oficios.usos(conn, canon, ignorar=("protocolo", protocolo_id) if protocolo_id else None)}


def trocar_numero(conn, usuario_id: int, protocolo_id: int, numero_oficio: str) -> None:
    """O numero do oficio digitado errado se corrige ate' o envio: os anexos, os links e a escolha das certidoes ficam, e a
    carta montada (e a assinada) deixa de valer, porque leva o numero antigo."""
    with db.mutacao(conn):
        p = _linha(conn, protocolo_id)
        _editavel(p, conn)
        c = _contrato(conn, p["contrato_id"])
        if not _etapa(_orgao(conn, c)[0], p["etapa"]).carta:
            raise ValueError("Este envio não tem carta: o nº do ofício não se aplica")
        canon, antigo = _canonico(conn, c, numero_oficio), p["numero_oficio"]
        if canon == antigo:
            return
        corpo = oficios.renumerar(p["corpo_carta"], antigo, canon)          # o texto editado pode citar o numero
        conn.execute("UPDATE protocolos SET numero_oficio=?, corpo_carta=? WHERE id=?", (canon, corpo, protocolo_id))
        _voltar_a_rascunho(conn, p)
        # o PDF com o numero de antes nao vai no e-mail nem se baixa mais; `montado_em` diz que houve uma carta (`_exigir_montada`)
        conn.execute("UPDATE protocolos SET montado_arquivo=NULL, montado_sha256=NULL, montado_paginas=NULL, montado_frcs=NULL, montado_notas=NULL, "
                     "montado_apostilamentos=NULL, montado_certidoes=NULL, montado_oficios=NULL WHERE id=?", (protocolo_id,))
        auditoria.registrar(conn, usuario_id, "protocolo.corrigir", "protocolo", protocolo_id,
                            {"numero_oficio": antigo, "situacao": p["situacao"],
                             **{k: p[k] for k in ("montado_sha256", "assinado_sha256") if p[k]}},
                            {"numero_oficio": canon, "ano_digitado": oficios.digitou_o_ano(numero_oficio)})


def criar(conn, usuario_id: int, contrato_id: int, etapa: str, medicao_ids: list[int],
          numero_oficio: str | None, herdado_de: int | None = None) -> int:
    """`herdado_de`: o protocolo de onde vem o numero, quando o envio se refaz; se o ano dele foi digitado vem junto."""
    c = _contrato(conn, contrato_id)
    familia, regras, o = _orgao(conn, c)
    e = _etapa(familia, etapa)
    ids = sorted(set(medicao_ids or []))
    if not ids:
        raise ValueError("Escolha ao menos uma medição")
    ms = [dict(r) for r in conn.execute(f"SELECT * FROM medicoes WHERE id IN ({','.join('?' * len(ids))})", ids)]
    if len(ms) != len(ids) or any(m["contrato_id"] != contrato_id for m in ms):
        raise ValueError("Medição de outro contrato")
    for m in ms:
        if m["estado"] in ENCERRADAS:
            raise ValueError(f"{titulo(m)} está {m['estado']}: não recebe protocolo")
    naturezas = {m["tipo"] for m in ms}
    # Sem carta (SINFRA, nota) nao ha oficio a separar; a Pref. VG junta no mesmo oficio (D9).
    if len(naturezas) > 1 and not (familia == "ses" or (e.junta_naturezas and not e.carta)
                                   or _junta_do_orgao(regras, o)):
        raise ValueError("Execução e reajuste vão em protocolos separados (um ofício para cada)")
    # 09/12/2026: no par projeto + reajuste a natureza e' a do projeto, a principal (o conjunto nao tem ordem)
    natureza = next((x for x in ("execucao", "projeto") if x in naturezas), None) or next(iter(naturezas))
    canon = _canonico(conn, c, numero_oficio) if e.carta else None
    ano_digitado = oficios.digitou_o_ano(numero_oficio) if herdado_de is None else oficios.ano_digitado(conn, "protocolo", herdado_de)
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, numero_oficio, usuario_id) "
                           "VALUES (?,?,?,?,?)", (contrato_id, etapa, natureza, canon, usuario_id)).lastrowid
        for mid in ids:
            conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?,?)", (pid, mid))
        auditoria.registrar(conn, usuario_id, "protocolo.criar", "protocolo", pid, None,
                            {"etapa": etapa, "medicoes": ids, "numero_oficio": canon,
                             **({"ano_digitado": ano_digitado} if canon else {})})
    return pid


def herdar(conn, usuario_id: int, de: list[dict], para: int) -> None:
    """O envio refeito (outra nota junto, outro numero) leva o que a pessoa ja' preparou nos que ele substitui: os documentos,
    os links do OneDrive e a escolha das certidoes. O mesmo documento anexado nos dois vai uma vez so'. Na transacao de quem
    descarta os de antes."""
    pecas = {(x["tipo"], x["nome"], x["sha256"]): x for p in de for x in _pecas(conn, p["id"])}
    for x in pecas.values():
        conn.execute("INSERT INTO protocolo_pecas (protocolo_id, tipo, nome, arquivo, sha256, tamanho, ext) VALUES (?,?,?,?,?,?,?)",
                     (para, *(x[k] for k in ("tipo", "nome", "arquivo", "sha256", "tamanho", "ext"))))
    por_link = {(x["nome"], x["url"]): x for p in de for x in links(conn, p["id"])}
    for x in por_link.values():
        conn.execute("INSERT INTO protocolo_links (protocolo_id, nome, url) VALUES (?,?,?)", (para, x["nome"], x["url"]))
    escolhas = [p["certidoes_selecao"] for p in de if p["certidoes_selecao"] is not None]
    if len(escolhas) > 1:           # a tirada num deles continua fora
        lidas = [x for p in de if (x := _escolha_guardada(p)) and "exata" not in x]
        fora = {k for x in lidas for k in x["fora"]}
        escolhas = [json.dumps({"fora": sorted(fora), "dentro": sorted({k for x in lidas for k in x["dentro"]} - fora)})]
    if escolhas:
        conn.execute("UPDATE protocolos SET certidoes_selecao=? WHERE id=?", (escolhas[0], para))
    if pecas or por_link or escolhas:
        auditoria.registrar(conn, usuario_id, "protocolo.herdar", "protocolo", para, None,
                            {"de": [p["id"] for p in de], "pecas": [x["nome"] for x in pecas.values()],
                             "links": [x["nome"] for x in por_link.values()], "certidoes": bool(escolhas)})


class CartaPronta(ValueError):
    """Refazer o envio jogaria fora a carta que alguem ja' montou ou assinou: so' com a pessoa dizendo que e' isso."""

    def __init__(self, conn, p: dict):
        assinada = p["situacao"] == "assinado"
        r = conn.execute("SELECT a.criado_em, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                         "WHERE a.entidade='protocolo' AND a.entidade_id=? AND a.acao=? ORDER BY a.id DESC LIMIT 1",
                         (str(p["id"]), "protocolo.assinado" if assinada else "protocolo.montar")).fetchone()
        por = f"{', anexada' if assinada else ''} por {r['nome']} em {tempo.para_local(datetime.datetime.fromisoformat(r['criado_em'])):%d/%m/%Y}" \
            if r and r["nome"] else ""
        super().__init__(f"O ofício {p['numero_oficio']} já tem a carta {'assinada' if assinada else 'montada'}{por}. "
                         "Continuar descarta essa carta")

    def detalhe(self) -> dict:
        return {"codigo": "CARTA_PRONTA", "mensagem": str(self)}


POR_FORA = "Envio registrado como feito por fora"       # o motivo do descarte da carta que o orgao recebeu por fora


def eventos_descarte(conn, medicao_ids: list[int], out: dict[int, list[dict]]) -> None:
    """Linha do tempo: a carta montada ou assinada que se descartou, com quem e o PDF que ficou guardado. A que se entregou por
    fora (`POR_FORA`) nao foi jogada fora: a linha do envio ja' a conta."""
    for i in range(0, len(medicao_ids), 500):
        lote = medicao_ids[i:i + 500]
        for r in conn.execute(
                "SELECT pm.medicao_id, pm.protocolo_id, a.id, a.criado_em, u.nome FROM protocolo_medicoes pm "
                "JOIN audit_log a ON a.entidade='protocolo' AND a.entidade_id=CAST(pm.protocolo_id AS TEXT) "
                "LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE a.acao='protocolo.assinado_removido' AND pm.medicao_id IN ({','.join('?' * len(lote))})", lote):
            out[r["medicao_id"]].append({"data": r["criado_em"], "texto": f"Carta assinada removida por {r['nome']}",
                                       "carta_descartada_id": r["protocolo_id"], "remocao_id": r["id"]})
        for r in conn.execute(
                "SELECT pm.medicao_id, p.id, p.numero_oficio, p.assinado_arquivo, a.criado_em, a.antes, a.depois, u.nome "
                "FROM protocolo_medicoes pm JOIN protocolos p ON p.id=pm.protocolo_id AND p.situacao='descartado' "
                "JOIN audit_log a ON a.entidade='protocolo' AND a.entidade_id=CAST(p.id AS TEXT) AND a.acao='protocolo.descartar' "
                "LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE pm.medicao_id IN ({','.join('?' * len(lote))}) ORDER BY a.id", lote):
            situacao = json.loads(r["antes"] or "{}").get("situacao")
            if situacao not in ("montado", "assinado") or json.loads(r["depois"] or "{}").get("motivo") == POR_FORA:
                continue
            assinada = situacao == "assinado"
            texto = f"Carta {'assinada' if assinada else 'montada'} do ofício {r['numero_oficio']} descartada"
            evento = {"data": r["criado_em"], "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"}
            if assinada and r["assinado_arquivo"]:
                evento["carta_descartada_id"] = r["id"]
            out[r["medicao_id"]].append(evento)


def _editavel(p: dict, conn) -> None:
    if p["situacao"] in ("enviado", "descartado"):
        raise ValueError(f"Protocolo {p['situacao']}: não pode ser alterado")
    # issue #448 (gate Sol e revisor, rodadas 1 e 2): com a reserva, o pacote ja' foi lido pelo envio; a recusa diz
    # quem iniciou e quando, e manda conferir os Enviados e liberar (a reserva pode estar presa)
    if p.get("envio_reservado_em"):
        raise envio_reserva.reservado(conn, "protocolos", p["id"])


def _voltar_a_rascunho(conn, p: dict) -> None:
    """Mudou o conteudo depois de montado: o PDF montado (e o assinado) deixam de valer."""
    if p["situacao"] in ("montado", "assinado"):
        conn.execute("UPDATE protocolos SET situacao='rascunho', assinado_arquivo=NULL, assinado_sha256=NULL, "
                     "conferencia=NULL WHERE id=?", (p["id"],))


def adicionar_peca(conn, usuario_id: int, protocolo_id: int, tipo: str, nome: str, dados: bytes, ext: str) -> int:
    if tipo not in TIPOS_PECA and tipo != ANEXO:
        raise ValueError(f"Tipo de peça inválido: {tipo!r}")
    if ext not in ("pdf", "xlsx", "zip"):
        raise ValueError("A peça é um PDF ou uma planilha .xlsx")
    if ext == "zip" and tipo != ANEXO:
        raise ValueError("Arquivo .zip só entra como documento complementar do envio")
    p = _linha(conn, protocolo_id)
    _editavel(p, conn)
    if p["etapa"] == "medicao":       # issue #462: a peca que vai no oficio assinado nao se anexa (nem cobra)
        c = _contrato(conn, p["contrato_id"])
        familia, regras, _ = _orgao(conn, c)
        if tipo in tipos_no_oficio(familia, regras, c):
            raise ValueError(PECA_NO_OFICIO)
    rel, sha = arquivos.gravar_bytes("protocolos", dados, ext)
    with db.mutacao(conn):
        agora = _linha(conn, protocolo_id)             # issue #448: de novo sob o lock (reserva de envio)
        _editavel(agora, conn)
        peca_id = conn.execute(
            "INSERT INTO protocolo_pecas (protocolo_id, tipo, nome, arquivo, sha256, tamanho, ext) "
            "VALUES (?,?,?,?,?,?,?)", (protocolo_id, tipo, nome, rel, sha, len(dados), ext)).lastrowid
        if tipo != ANEXO:
            _voltar_a_rascunho(conn, agora)       # o retrato de agora: montado no meio tambem deixa de valer
        auditoria.registrar(conn, usuario_id, "protocolo.peca", "protocolo", protocolo_id, None,
                            {"peca_id": peca_id, "tipo": tipo, "nome": nome, "sha256": sha})
    return peca_id


def links(conn, protocolo_id: int) -> list[dict]:
    """Arquivos por link do OneDrive (migracao 034): vao no corpo do e-mail, fora do limite dos anexos."""
    return [dict(r) for r in conn.execute(
        "SELECT id, nome, url FROM protocolo_links WHERE protocolo_id=? AND removido_em IS NULL ORDER BY id",
        (protocolo_id,))]


def adicionar_link(conn, usuario_id: int, protocolo_id: int, nome: str, url: str) -> int:
    nome, url = (nome or "").strip(), (url or "").strip()
    if not nome:
        raise ValueError("Dê um nome ao arquivo do link (ex.: Documento juntado - 15ª Medição)")
    if len(nome) > 200:
        raise ValueError("Nome do arquivo acima de 200 caracteres")
    if not re.fullmatch(r"https://\S{8,2000}", url):
        raise ValueError("Cole o link completo do OneDrive (começa com https://)")
    dominios = dominios_link()
    if not dominios:
        raise ValueError("Links do OneDrive ou SharePoint não estão liberados neste servidor: "
                         "o administrador precisa configurar os endereços permitidos")
    # O texto literal entre "https://" e a PRIMEIRA "/" tem que ser um host da lista: "\", "@" (userinfo), ":" (porta),
    # "%", "?" e "#" ficam de fora. "https://evil.test\@host/..." daria hostname=host no urlparse, mas o navegador le "\"
    # como "/" e abre evil.test. Sem urlparse: ele tambem lancaria erro em ingles para "[" ou barra Unicode.
    m = re.match(r"https://([^/]*)/", url)
    if not m or m.group(1).lower() not in dominios:
        raise ValueError(f"Cole um link do OneDrive ou SharePoint da Lotufo ({' ou '.join(dominios)})")
    p = _linha(conn, protocolo_id)
    _editavel(p, conn)
    with db.mutacao(conn):
        _editavel(_linha(conn, protocolo_id), conn)     # issue #448: de novo sob o lock (reserva de envio)
        link_id = conn.execute("INSERT INTO protocolo_links (protocolo_id, nome, url) VALUES (?,?,?)",
                               (protocolo_id, nome, url)).lastrowid
        auditoria.registrar(conn, usuario_id, "protocolo.link", "protocolo", protocolo_id, None,
                            {"link_id": link_id, "nome": nome, "url": url})
    return link_id


def remover_link(conn, usuario_id: int, protocolo_id: int, link_id: int) -> None:
    p = _linha(conn, protocolo_id)
    _editavel(p, conn)
    with db.mutacao(conn):
        _editavel(_linha(conn, protocolo_id), conn)     # issue #448: de novo sob o lock (reserva de envio)
        n = conn.execute("UPDATE protocolo_links SET removido_em=datetime('now') "
                         "WHERE id=? AND protocolo_id=? AND removido_em IS NULL", (link_id, protocolo_id)).rowcount
        if n != 1:
            raise ValueError("Link não encontrado")
        auditoria.registrar(conn, usuario_id, "protocolo.link_removido", "protocolo", protocolo_id, None,
                            {"link_id": link_id})


def remover_peca(conn, usuario_id: int, protocolo_id: int, peca_id: int) -> None:
    p = _linha(conn, protocolo_id)
    _editavel(p, conn)
    tipo = conn.execute("SELECT tipo FROM protocolo_pecas WHERE id=? AND protocolo_id=?", (peca_id, protocolo_id)).fetchone()
    with db.mutacao(conn):
        agora = _linha(conn, protocolo_id)             # issue #448: de novo sob o lock (reserva de envio)
        _editavel(agora, conn)
        n = conn.execute("UPDATE protocolo_pecas SET removida_em=datetime('now') "
                         "WHERE id=? AND protocolo_id=? AND removida_em IS NULL", (peca_id, protocolo_id)).rowcount
        if n != 1:
            raise ValueError("Peça não encontrada")
        if tipo[0] != ANEXO:
            _voltar_a_rascunho(conn, agora)       # o retrato de agora: montado no meio tambem deixa de valer
        auditoria.registrar(conn, usuario_id, "protocolo.peca_removida", "protocolo", protocolo_id, None,
                            {"peca_id": peca_id})


PECA_RESTAURADA = "protocolo.peca_restaurada"


def desfazer_remocao_peca(conn, usuario: dict, protocolo_id: int, peca_id: int) -> None:
    """O Desfazer (15 s na tela) do "Remover" da peca (#1046; regras comuns em `desfazer.remocao`): a peca volta como
    se fosse anexada de novo. O protocolo tem que estar editavel (nem enviado, nem com o envio reservado), e a peca
    tecnica volta o montado a rascunho, como anexar. Recusas: `desfazer.NaoDesfaz` (409), `desfazer.SemPermissao`
    (403), ValueError (422)."""
    from app import desfazer
    _editavel(_linha(conn, protocolo_id), conn)
    with db.mutacao(conn):
        agora = _linha(conn, protocolo_id)             # issue #448: de novo sob o lock (reserva de envio)
        _editavel(agora, conn)
        pc = conn.execute("SELECT tipo, removida_em FROM protocolo_pecas WHERE id=? AND protocolo_id=?",
                          (peca_id, protocolo_id)).fetchone()
        if pc is None:
            raise ValueError("Peça não encontrada")
        ev = desfazer.remocao(conn, usuario, "protocolo", protocolo_id, "protocolo.peca_removida", "peca_id", peca_id,
                              pc["removida_em"])
        cur = conn.execute("UPDATE protocolo_pecas SET removida_em=NULL WHERE id=? AND removida_em IS NOT NULL",
                           (peca_id,))
        db.exigir_uma_linha(cur, "A peça mudou enquanto a remoção era desfeita: confira e tente de novo")
        if pc["tipo"] != ANEXO:
            _voltar_a_rascunho(conn, agora)
        auditoria.registrar(conn, usuario["id"], PECA_RESTAURADA, "protocolo", protocolo_id,
                            {"peca_id": peca_id, "removida_em": pc["removida_em"]},
                            {"peca_id": peca_id, "removida_em": None, "remocao_auditoria_id": ev})

# --- carta -----------------------------------------------------------------------------------------

def _config_pecas(regras: dict, natureza: str | None = None) -> list[dict]:
    """Pecas do orgao; com `natureza`, so' as que valem para ela (`naturezas` ausente = todas)."""
    out = [{"exigida": False, "solto": False, **x} for x in (regras.get("pecas") or [])]
    return [x for x in out if not natureza or not x.get("naturezas") or natureza in x["naturezas"]]


FAMILIAS_NO_OFICIO = ("sinfra",)       # so' a SINFRA manda as pecas dentro do oficio da planilha/carta (#462)
PECA_NO_OFICIO = "Esta peça vai na carta de ofício assinada"


def tipos_no_oficio(familia: str, regras: dict, c: dict) -> set[str]:
    """Issue #462: tipos de peca que vao dentro do PDF assinado do oficio (nao cobram e nao se anexam). A lista do
    contrato (`contratos.pecas_no_oficio`, migracao 064; vazia desliga todas) substitui a marca `no_oficio` das
    pecas do orgao. Fora da SINFRA a marca nao vale (o cadastro a recusa; aqui, por garantia, e' ignorada)."""
    if familia not in FAMILIAS_NO_OFICIO:
        return set()
    do_contrato = c.get("pecas_no_oficio")
    if do_contrato is not None:
        return set(json.loads(do_contrato))
    return {x["tipo"] for x in (regras.get("pecas") or []) if x.get("no_oficio") is True}


def _brl(centavos: int) -> str:
    inteiro, cent = divmod(abs(int(centavos)), 100)
    return ("-" if centavos < 0 else "") + f"{inteiro:,}".replace(",", ".") + f",{cent:02d}"


def _numeros_nf(docs: list[dict]) -> str:
    nums = [d["numero_nf"] for d in docs if d["tipo_doc"] in ("nfs", "nf") and d.get("numero_nf")]
    if nums:
        return "NF nº " + ", ".join(dict.fromkeys(nums))
    nomes = [(d["nome"] or "").rsplit(".", 1)[0] for d in docs if d["tipo_doc"] in ("nfs", "nf")]
    return ", ".join(dict.fromkeys(nomes)) or "NF"


def _valor_da_nota(m: dict) -> int:
    """Issue #284 (decisao do dono de 03/11/2026): a nota sai pelo aprovado do boletim, senao pelo pedido (como
    notas.py confere a nota); o pedido fica congelado na medicao."""
    v = m["valor_atestado_centavos"] if m["valor_atestado_centavos"] is not None else m["valor_protocolado_centavos"]
    return v or 0


def _lista(conn, p: dict, familia: str, regras: dict, ms: list[dict], docs: list[dict] | None = None) -> str:
    """Itens da carta: notas (numero e valor), certidoes, pecas. SES numera; as outras usam i., ii. `docs` (issue #956,
    a carta por NF da MTPAR): as notas desta carta; sem ele, as do envio."""
    e = _etapa(familia, p["etapa"])
    itens = []
    docs = _docs_nota(conn, [m["id"] for m in ms]) if docs is None else docs
    if familia == "ses":
        # issue #589: o reajuste negativo saiu na nota da execucao, que ja' vem com o desconto
        total = sum(medicoes.valor_do_par(conn, m["id"], _valor_da_nota(m)) for m in ms
                    if not medicoes.absorvida(conn, m["id"]))
        itens.append(f"Nota Fiscal – R$ {_brl(total)}")
    elif "notas" in e.partes:
        itens.append(f"Nota fiscal de prestação de serviços – {_numeros_nf(docs)}")
    if "certidoes" in e.partes or familia == "prefeitura":
        itens.append("Certidões de regularidade fiscal")
    presentes = {x["tipo"] for x in _pecas(conn, p["id"])}
    for cfg in _config_pecas(regras, p["natureza"]):
        if not cfg["solto"] and (cfg["exigida"] or cfg["tipo"] in presentes):
            itens.append(cfg["rotulo"])
    romanos = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"]
    fim = lambda k: "." if k == len(itens) - 1 else ";"                          # noqa: E731
    if familia == "ses":
        linhas = [f"{k + 1}. {t}" for k, t in enumerate(itens)]
    elif familia == "sinfra":                      # como no CT-058: "I - ...;" e o ultimo com ponto final
        linhas = [f"{romanos[k].upper()} - {t}{fim(k)}" for k, t in enumerate(itens)]
    else:                             # como no CT-301: "i. ...;" e o ultimo com ponto final
        linhas = [f"{romanos[k]}. {t}{'.' if k == len(itens) - 1 else ';'}" for k, t in enumerate(itens)]
    if familia == "ses" and len(ms) > 1:           # "Sendo: 41ª Medição – R$ ..." logo abaixo da nota
        linhas[1:1] = [f"   Sendo: {titulo(medicoes.no_orgao(conn, m))} – R$ {_brl(_valor_da_nota(m))}" for m in ms]
    return "\n".join(linhas)


def apostilamentos(conn, familia: str, ms: list[dict]) -> list[dict]:
    """Issue #278: cada medicao de reajuste do oficio da MT-PAR e da Prefeitura, na ordem da competencia, com o
    apostilamento que a cobre agora: {medicao_id, competencia (MM/AAAA), chave, numero}, chave e numero nulos quando
    nenhum cobre. E' o que a montagem grava (`montado_apostilamentos`, migracao 060) e o envio confere de novo. Nas
    outras familias o oficio nao cita o termo: lista vazia."""
    if familia not in FAMILIAS_OFICIO_REAJUSTE:
        return []
    out, grupos = [], {}            # a leitura do ciclo por competencia, uma vez por contrato
    for m in sorted((m for m in ms if m["tipo"] == "reajuste"), key=lambda m: (m["competencia"], m["id"])):
        if m["contrato_id"] not in grupos:
            grupos[m["contrato_id"]] = reajuste.competencias_por_ciclo(conn, m["contrato_id"])
        t = reajuste.apostilamento_da_medicao(conn, m, grupos[m["contrato_id"]]) or {}
        out.append({"medicao_id": m["id"], "competencia": f"{m['competencia'][5:7]}/{m['competencia'][:4]}",
                    "chave": t.get("chave"), "numero": (str(t.get("numero") or "").strip() or None)})
    return out


def frase_do_apostilamento(aps: list[dict]) -> str:
    """O campo {apostilamento} das cartas e e-mails: uma frase que cita, em par, cada competencia do reajuste e o termo
    que a cobre ("O reajuste da competência 09/2026 está apostilado no Termo de Apostilamento nº X; o da competência
    10/2026, no Termo de Apostilamento nº Y."). So' cita competencia com termo e numero; sem nenhuma (oficio so' de
    execucao, ou reajuste sem termo) fica vazia e o paragrafo some do texto (`_sem_linhas_vazias`)."""
    por_termo: dict[str, list[str]] = {}
    for a in aps:
        if a["numero"] and a["competencia"] not in por_termo.setdefault(a["numero"], []):
            por_termo[a["numero"]].append(a["competencia"])
    if not por_termo:
        return ""

    def das(cs: list[str]) -> str:
        return ("da competência " if len(cs) == 1 else "das competências ") + _e_lista(cs)

    (n0, c0), *resto = por_termo.items()
    return (f"O reajuste {das(c0)} está apostilado no Termo de Apostilamento nº {n0}"
            + "".join(f"; o {das(cs)}, no Termo de Apostilamento nº {n}" for n, cs in resto) + ".")


def faltas_de_apostilamento(aps: list[dict]) -> list[dict]:
    """As pendencias `sem_apostilamento` (uma por competencia): sem termo que a cubra, ou com termo sem numero no
    cadastro (o oficio nao tem o que citar). Com qualquer uma, o envio exige justificativa (`exige_justificativa`)."""
    out, vistas = [], set()
    for a in aps:
        if a["numero"] or a["competencia"] in vistas:
            continue
        vistas.add(a["competencia"])
        msg = (f"Nenhum apostilamento cobre {a['competencia']}; a nota de reajuste não pode sair antes dele."
               if not a["chave"] else
               f"O apostilamento que cobre {a['competencia']} está sem número no cadastro; o ofício sai sem citá-lo.")
        out.append({"codigo": SEM_APOSTILAMENTO, "mensagem": msg})
    return out


def _sem_linhas_vazias(texto: str) -> str:
    """O paragrafo de um campo vazio ({apostilamento} no oficio so' de execucao) nao deixa linha em branco a mais."""
    return re.sub(r"\n[ \t]*(\n[ \t]*)+\n", "\n\n", texto)


def campos_sem_dado(*textos: str | None) -> list[str]:
    """Os campos {x} que sobraram no texto (`carta._Campos` os deixa a' vista): documento com eles nao sai."""
    return sorted({x for t in textos for x in _CAMPO_SEM_DADO.findall(t or "")})


def para_tela(texto: str | None) -> str | None:
    """Issue #448: o texto da carta como a tela mostra, com o marcador legivel no lugar de {apostilamento}."""
    return texto.replace(MARCADOR_APOSTILAMENTO, MARCADOR_NA_TELA) if texto else texto


def texto_da_tela(p: dict) -> str | None:
    """Issue #448: o "Texto da carta" do protocolo como a tela mostra. Enviado, com a frase do termo que foi ao orgao
    (a do mapa gravado na montagem); antes disso, com o marcador legivel."""
    if p["situacao"] != "enviado" or not p.get("corpo_carta"):
        return para_tela(p.get("corpo_carta"))
    gravado = json.loads(p["montado_apostilamentos"]) if p.get("montado_apostilamentos") else None
    frase = frase_do_apostilamento(gravado["apostilamentos"]) if gravado and gravado.get("cita") else ""
    return _renderizar(p["corpo_carta"], frase)


def da_tela(texto: str | None) -> str | None:
    """Issue #448: o texto que veio da tela, com o marcador legivel convertido de volta em {apostilamento}."""
    return texto.replace(MARCADOR_NA_TELA, MARCADOR_APOSTILAMENTO) if texto else texto


def _renderizar(texto: str, frase: str) -> str:
    """O texto da carta com a frase do termo no lugar do marcador (o paragrafo vazio some)."""
    return _sem_linhas_vazias(texto.replace(MARCADOR_APOSTILAMENTO, frase)).strip()


def _familia_cita_o_termo(textos: dict, p: dict) -> bool:
    """O texto da familia (corpo ou assunto da carta) tem o campo {apostilamento}."""
    return any(MARCADOR_APOSTILAMENTO in (_texto(textos, k, p) or "") for k in ("carta_corpo", "carta_assunto"))


def _campos(conn, p: dict, c: dict, familia: str, regras: dict, ms: list[dict], frase: str | None = None,
            oficio: str | None = None, docs: list[dict] | None = None) -> dict:
    """`frase`: a do termo de apostilamento, ja' lida por quem monta ou monta a previa; None mantem o marcador
    {apostilamento} no texto (o texto padrao da carta, que a tela mostra e edita). `oficio` e `docs` (issue #956): o
    numero e as notas de uma das cartas por NF da MTPAR; sem eles, os do protocolo."""
    em = carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}
    lista = _lista(conn, p, familia, regras, ms, docs)
    ms = [medicoes.no_orgao(conn, m) for m in ms]
    m0 = ms[0]
    oficio = oficio or p["numero_oficio"]
    return {"apostilamento": MARCADOR_APOSTILAMENTO if frase is None else frase,            # issue #278
            "razao_social": em.get("razao_social", ""), "cnpj": em.get("cnpj", ""),
            "oficio": oficio or "",
            "oficio_barra": oficios.na_carta(oficio) if oficio else "", "medicao": " e ".join(titulo(m) for m in ms),
            # "à 23ª Medição" / "ao Reajuste da 23ª Medição" (a carta real diz "relativos a ...")
            "a_medicao": " e ".join(("ao " if m["tipo"] == "reajuste" else "à ") + titulo(m) for m in ms),
            "municipio": c.get("municipio") or "Cuiabá",
            "numero": f"{m0['numero']}ª", "numero_extenso": carta.ordinal_extenso(m0["numero"]),
            "periodo": _periodos(conn, ms),
            "competencia": " e ".join(f"{m['competencia'][5:7]}/{m['competencia'][:4]}" for m in _de_cada_mes(ms)),
            "obra": _obra(c), "instrumento": c.get("numero_instrumento") or "",
            "objeto": carta.objeto_na_frase(carta.objeto_do_contrato(c)),
            "lista": lista, "saudacao": espelhos.saudacao()}


def _texto(textos: dict, chave: str, p: dict) -> str:
    """Texto da familia; protocolo so' de reajuste usa `reajuste_<chave>` quando existe (SINFRA, CT-051)."""
    return textos.get(f"reajuste_{chave}") if p["natureza"] == "reajuste" and textos.get(f"reajuste_{chave}") \
        else textos[chave]


def corpo_padrao(conn, protocolo_id: int, p: dict | None = None) -> str:
    """O texto padrao da carta, com o marcador {apostilamento} no lugar da frase do termo (issue #278: a frase entra
    so' na montagem). `p`: a linha com o numero que esta montagem vai gravar."""
    p = p or _linha(conn, protocolo_id)
    c = _contrato(conn, p["contrato_id"])
    familia, regras, _ = _orgao(conn, c)
    textos = carta.config(conn)["familias"][familia]
    return carta.preencher(_texto(textos, "carta_corpo", p), _campos(
        conn, p, c, familia, regras, _medicoes(conn, protocolo_id))).strip()


def _ac(f: dict | None, familia: str) -> list[str]:
    """O "A/C" da carta: o fiscal do cadastro."""
    if not f:
        return []
    ac, cargo = [f"A/C: {f['nome']}"], f.get("cargo")
    if familia == "mtpar":            # #1090 (decisao do dono, 16/12/2026): como no CT-472 do Word, "Fiscal de Obra"
        ac.append(FISCAL_MTPAR)
        cargo = None if cargo and "fiscal" in cargo.lower() else cargo
    return ac + [x for x in (cargo, f.get("portaria")) if x]


def _montagem(conn, p: dict) -> tuple[int, datetime.date, bool] | None:
    """(linha da auditoria, data impressa na carta, se a pessoa informou essa data) da ultima montagem. A montagem de antes
    de guardar `data_informada`: a data diferente do dia dela, menos a que a tela repetiu sozinha de uma montagem
    anterior feita naquele dia."""
    quando = ac_da_carta.marco(conn, "protocolo.montar", "protocolo", p["id"])
    if quando is None:
        return None
    ultimo, dia, montagem = quando
    data = datetime.date.fromisoformat(montagem["data_carta"]) if montagem.get("data_carta") else dia
    informada = montagem.get("data_informada")
    if informada is None:
        informada = data != dia and data not in [
            tempo.para_local(datetime.datetime.fromisoformat(r["criado_em"])).date() for r in conn.execute(
                "SELECT criado_em FROM audit_log WHERE entidade='protocolo' AND entidade_id=? AND acao='protocolo.montar' "
                "AND id<?", (str(p["id"]), ultimo))]
    return ultimo, data, informada


def _ac_mudou(conn, p: dict, familia: str, hoje: datetime.date) -> str | None:
    """O aviso do pacote montado (ou ja' assinado) cuja carta diz um "A/C" que o cadastro trocou depois da montagem. A
    carta com data informada (a de um envio que ja' aconteceu) segue o fiscal daquele dia."""
    montagem = _montagem(conn, p)
    if montagem is None:
        return None
    ultimo, data, informada = montagem
    antes = _ac(ac_da_carta.fiscal(conn, p["contrato_id"], ultimo, data), familia)
    agora = _ac(carta.fiscal_vigente(conn, p["contrato_id"], (data if informada else hoje).isoformat()), familia)
    if informada and not agora and carta.fiscal_vigente(conn, p["contrato_id"], hoje.isoformat()):
        # montar de novo com esta data tira o "A/C": o fiscal daquele dia deu lugar ao novo no arquivo
        return (f"Carta {'diz ' + ', '.join(antes) if antes else 'sem A/C'}, e o cadastro não tem fiscal em "
                f"{data.strftime('%d/%m/%Y')}: confira a data da carta")
    return ac_da_carta.mudou("Carta", antes, agora) if antes != agora else None


def _carta(conn, p: dict, corpo: str, hoje: datetime.date, frase: str = "", oficio: str | None = None,
           docs: list[dict] | None = None, ancora: str | None = None) -> carta.Carta:
    """`corpo` ja' renderizado; `frase`, a do termo, entra tambem no assunto. `oficio` e `docs`: os de uma carta por NF
    (issue #956); `ancora`: o texto invisivel do DocuSign na linha da assinatura (o pacote montado leva)."""
    c = _contrato(conn, p["contrato_id"])
    familia, regras, o = _orgao(conn, c)
    cfg = carta.config(conn)
    ms = _medicoes(conn, p["id"])
    campos = _campos(conn, p, c, familia, regras, ms, frase, oficio, docs)
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    ac = _ac(f, familia)
    vocativo = {"Senhor": "Prezado Senhor,", "Senhora": "Prezada Senhora,"}.get((f or {}).get("tratamento"),
                                                                              "Prezados Senhores,")
    ref = f"Ref.: Contrato n.º {campos['instrumento']}"
    objeto = carta.objeto_do_contrato(c)
    if objeto:
        ref += f" – {objeto}"
    textos = cfg["familias"][familia]
    local = carta.preencher(textos.get("local") or "Cuiabá/MT", campos)
    # #1090: no assunto da carta da MT-PAR, "26ª medição" e "Reajuste 26ª medição", como no Word (o e-mail nao muda)
    campos_assunto = {**campos, "medicao": " e ".join(_medicao_no_assunto(medicoes.no_orgao(conn, m)) for m in ms)} \
        if familia == "mtpar" else campos
    return carta.Carta(numero=oficios.na_carta(oficio or p["numero_oficio"]),
                       local_data=f"{local}, {carta.data_extenso(hoje)}.",
                       destinatario=regras.get("carta_destinatario") or [o["nome"]], ac=ac, referencia=ref,
                       assunto=carta.preencher(_texto(textos, "carta_assunto", p), campos_assunto),
                       vocativo=vocativo, corpo=corpo, assinatura=textos.get("assinatura") or cfg.get("signatario") or [],
                       emitente=carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {},
                       ancora=ancora, entrelinha=carta.ENTRELINHA_MTPAR if familia == "mtpar" else 1.0)


FISCAL_MTPAR = "Fiscal de Obra"
DATA_DA_CARTA_FUTURA = "A data da carta não pode ser depois de hoje."
DATA_DA_CARTA_ANTIGA = "A data da carta não pode ser antes de {inicio}, o início do período da medição."


def _medicao_no_assunto(m: dict) -> str:
    base = f"{m['numero']}ª medição" + (" de projeto" if m["tipo"] == "projeto" else "")
    return f"Reajuste {base}" if m["tipo"] == "reajuste" else base


# --- cartas do pacote (issue #956, P20 e P39) -------------------------------------------------------
#
# A carta do envio da nota sai com a ancora da diretoria na linha da assinatura, como a carta da medicao (#953), e o
# assinado volta e e' conferido em segundo plano (`conferencia_cartas`, alvo PROTOCOLO). Na MTPAR a carta e' a da nota
# e e' uma por NF (P39): com duas notas ou mais, o pacote leva carta 1 + NF 1, carta 2 + NF 2 e as certidoes no fim, no
# mesmo e-mail; cada carta tem o seu numero, em sequencia a partir do digitado (docs/adr/0033). Com uma NF (ou
# nenhuma), a carta unica de sempre.
FAMILIAS_CARTA_POR_NF = ("mtpar",)
ANCORA_DA_CARTA = ancoras_docusign.PAPEIS["diretoria"][1]
TEXTO_SEM_A_LISTA = ("O texto da carta foi editado sem a lista das notas: com mais de uma nota, cada carta leva só a "
                     "sua. Volte ao texto padrão (ou deixe a lista como o sistema a escreve) e monte de novo")


def chave_nf(d: dict) -> str:
    """A nota de um PDF de nota: o numero (o nome do arquivo, sem numero lido)."""
    return d["numero_nf"] or d["nome"]


def grupos_nf(docs: list[dict]) -> list[tuple[str, list[dict]]]:
    """Segunda revisao da PR 985: as notas do envio, uma vez cada (os PDFs de mesmo numero que
    `_vias_de_antes` deixou ir ficam na mesma carta), em ordem de numero (nao na ordem do anexo)."""
    grupos: dict[str, list[dict]] = {}
    for d in docs:
        if d["tipo_doc"] in ("nfs", "nf"):
            grupos.setdefault(chave_nf(d), []).append(d)
    ordem = lambda k: (0, int(k), "") if k.isdigit() else (1, 0, k)                 # noqa: E731
    return sorted(grupos.items(), key=lambda g: ordem(g[0]))


def por_nf(familia: str, docs: list[dict]) -> bool:
    """P39: a carta por NF (MTPAR) com mais de uma nota."""
    return familia in FAMILIAS_CARTA_POR_NF and len(grupos_nf(docs)) > 1


def oficios_previstos(conn, p: dict) -> list[dict]:
    """As cartas do pacote, [{numero_oficio, nf}] em ordem: as que o pacote montado levou ou, sem ele, as que sairiam
    agora. O pacote montado antes da migracao 116 (`montado_oficios` nulo) levou a carta unica."""
    if p["situacao"] in ("montado", "assinado", "enviado"):
        if p.get("montado_oficios"):
            return json.loads(p["montado_oficios"])
        return [{"numero_oficio": p["numero_oficio"], "nf": None}] if p["numero_oficio"] else []
    familia, _, e, _ = _contexto(conn, p)
    if not e.carta or not p["numero_oficio"]:
        return []
    docs = _docs_nota(conn, [m["id"] for m in _medicoes(conn, p["id"])]) if "notas" in e.partes else []
    if not por_nf(familia, docs):
        return [{"numero_oficio": p["numero_oficio"], "nf": None}]
    grupos = grupos_nf(docs)
    return [{"numero_oficio": n, "nf": chave}
            for n, (chave, _) in zip(oficios.em_sequencia(p["numero_oficio"], len(grupos)), grupos)]


# --- montar ----------------------------------------------------------------------------------------

def nome_arquivo(conn, p: dict) -> str:
    """Spec §4.4: `{OFICIO} - {obra} - {nº}ª {Natureza} ({MM.AAAA}).pdf`."""
    c = _contrato(conn, p["contrato_id"])
    ms = [medicoes.no_orgao(conn, m) for m in _medicoes(conn, p["id"])]
    doc = p["numero_oficio"] or ("NOTA" if p["etapa"] == "nota" else "PROTOCOLO")
    if p["numero_oficio"] and len(numeros := [x["numero_oficio"] for x in oficios_previstos(conn, p)]) > 1:
        doc = " e ".join(numeros)                   # issue #956 (P39): as cartas por NF da MTPAR, no mesmo PDF
    comp = " e ".join(f"{m['competencia'][5:7]}.{m['competencia'][:4]}" for m in _de_cada_mes(ms))
    numeros = " e ".join(dict.fromkeys(f"{m['numero']:02d}ª" for m in ms))
    return f"{doc} - {_obra(c)} - {numeros} {ROTULO_NATUREZA[p['natureza']]} ({comp}).pdf"


# --- certidoes do envio (issue #956, P19) -----------------------------------------------------------

def _com_certidoes(e: Etapa) -> bool:
    return "certidoes" in e.partes or "certidoes_zip" in e.soltos


def _pdf_na_pasta(rel: str | None) -> bool:
    """O PDF da certidao esta' na pasta de dados (a previa abre sem ele; o envio e a montagem recusam)."""
    try:
        return bool(rel) and arquivos.caminho_seguro(rel).is_file()
    except ValueError:
        return False


def _situacao_da_validade(validade: str, emissao: str | None, hoje: datetime.date) -> str:
    """A situacao da certidao que o pacote levou, pela validade dela (a mesma regua de `documentos.situacao`)."""
    if validade < hoje.isoformat():
        return "vencida"
    dias = (datetime.date.fromisoformat(validade) - hoje).days
    lim = documentos.limiar({"validade": validade, "emissao": emissao}) if emissao else documentos.LIMIAR_LONGA
    return "vencendo" if dias <= lim else "ok"


def _escolha_guardada(p: dict) -> dict | None:
    """A escolha gravada no protocolo: {"fora": exigidas desmarcadas, "dentro": nao exigidas marcadas}, ou None (o
    padrao: as exigidas que existem). Guardar o que a pessoa mudou, e nao a lista inteira, faz a exigida anexada depois
    entrar marcada (segunda revisao da PR #984, achado 3). Lista (o formato da primeira versao): a escolha exata."""
    if p.get("certidoes_selecao") is None:
        return None
    v = json.loads(p["certidoes_selecao"])
    if isinstance(v, list):
        return {"exata": set(v)}
    return {"fora": set(v.get("fora") or []), "dentro": set(v.get("dentro") or [])}


def _marcada(guardada: dict | None, chave: str, exigida: bool) -> bool:
    if guardada is None:
        return exigida
    if "exata" in guardada:
        return chave in guardada["exata"]
    return chave not in guardada["fora"] if exigida else chave in guardada["dentro"]


def _oferecidas_hoje(conn, p: dict, hoje: datetime.date) -> list[dict]:
    """A lista da escolha pelo que existe hoje (a montagem, a escolha e o ZIP solto usam esta). Por empresa do envio,
    as exigidas e as outras que tem certidao anexada (no ZIP solto, so' as de `documentos.TIPOS_ZIP`: a falencia nao
    entra, D7), na ordem do cadastro do orgao. Cada uma com a certidao que iria (a vigente; sem ela, a vencida de maior
    validade), a emissao, a validade, a situacao (`ok`, `vencendo`, `vencida`, `faltando`), se e' exigida, se esta'
    marcada e se o PDF sumiu da pasta (`sem_arquivo`). A exigida sem certidao nenhuma vem sem `certidao_id` e nunca
    marcada; a nao exigida sem certidao, e a que "nao se aplica", ficam fora."""
    _, regras, e, c = _contexto(conn, p)
    if not _com_certidoes(e):
        return []
    ex = documentos.exigidos(conn, c["id"], p["natureza"])
    permitidas = documentos.TIPOS_ZIP if "certidoes_zip" in e.soltos else documentos.TIPOS
    tipos = {t["chave"]: t for t in ex["tipos"] if t.get("chave") in permitidas}
    exigidas = set(tipos)
    for k in permitidas:
        if k not in tipos:
            r = conn.execute("SELECT * FROM certidao_tipos WHERE chave=?", (k,)).fetchone()
            if r is not None:
                tipos[k] = dict(r)
    ordem = list(regras.get("ordem_certidoes") or sorted(exigidas))
    chaves = sorted(tipos, key=lambda k: (k not in exigidas, ordem.index(k) if k in ordem else len(ordem),
                                          permitidas.index(k)))
    guardada = _escolha_guardada(p)
    out = []
    for eid in ex["entidades"]:
        ent = conn.execute("SELECT nome, nome_curto FROM entidades WHERE id=?", (eid,)).fetchone()
        for k in chaves:
            s = documentos.situacao(conn, eid, tipos[k], hoje, vencida_mais_recente=True)
            cert = s["certidao"] if s["situacao"] in ("ok", "vencendo", "vencida") and s["certidao"] else None
            if cert is None and not (k in exigidas and s["situacao"] == "faltando"):
                continue
            chave = f"{eid}:{k}"
            out.append({"chave": chave, "entidade_id": eid, "entidade": ent["nome_curto"] or ent["nome"], "tipo": k,
                        "rotulo": tipos[k]["nome"], "exigida": k in exigidas, "situacao": s["situacao"],
                        "certidao_id": cert["id"] if cert else None, "emissao": cert["emissao"] if cert else None,
                        "validade": cert["validade"] if cert else None,
                        "sem_arquivo": cert is not None and not _pdf_na_pasta(cert.get("arquivo")),
                        "marcada": cert is not None and _marcada(guardada, chave, k in exigidas)})
    return out


def _levou(conn, p: dict, e: Etapa, hoje: datetime.date, oferecidas: list[dict] | None = None) -> list[dict] | None:
    """O que o pacote montado levou (`montado_certidoes`); None sem pacote com certidoes. O pacote montado antes da 115
    (sem o retrato) levou as exigidas que existiam na montagem: o retrato se refaz pelo cadastro (`_retrato_antigo`)."""
    if not _pacote_com_certidoes(e, p):
        return None
    if p.get("montado_certidoes") is None:
        levou = _retrato_antigo(conn, p, _oferecidas_hoje(conn, p, hoje) if oferecidas is None else oferecidas)
    else:
        levou = json.loads(p["montado_certidoes"])
    if levou is None or not _pacote_aberto(p):      # o enviado guarda o que foi, com a data que tinha
        return levou
    return [{**x, **(_corrigida(conn, x["certidao_id"]) or {})} for x in levou]


def _corrigida(conn, certidao_id: int) -> dict | None:
    """A certidao do pacote foi corrigida so' nos dados (revogada, e a mesma empresa e tipo tem vigente com o mesmo PDF)?
    O documento que vai e' o mesmo: vale a linha corrigida, com a data certa. None se nao foi corrigida."""
    r = conn.execute(
        "SELECT h.id AS certidao_id, h.emissao, h.validade FROM certidoes c JOIN certidoes h ON h.entidade_id=c.entidade_id "
        "AND h.tipo_id=c.tipo_id AND h.sha256=c.sha256 AND h.estado='vigente' WHERE c.id=? AND c.estado='revogada' "
        "ORDER BY h.validade DESC, h.emissao DESC, h.id DESC LIMIT 1", (certidao_id,)).fetchone()
    return dict(r) if r else None


def _retrato_antigo(conn, p: dict, oferecidas: list[dict]) -> list[dict] | None:
    """Terceira rodada da revisao da PR #984 (achado B): o pacote montado antes da migracao 115 nao guardou o que levou.
    Antes da #956 ele levava, de cada exigida, a certidao registrada ate' a montagem (a de maior validade; a revogada
    depois da montagem tambem, porque valia entao). Refeito aqui, ele diz qual foi vencida e qual foi renovada depois
    (`certidoes_renovadas`), sem travar o envio. Sem a data da montagem, None (o envio segue como antes)."""
    montado_em = p.get("montado_em")
    if not montado_em:
        return None
    # `montado_em` e' UTC com hora; `estado_em` e' a data local da revogacao, sem hora (quarta rodada, achado 2)
    dia_local = tempo.para_local(datetime.datetime.fromisoformat(montado_em)).date().isoformat()
    out = []
    for x in oferecidas:
        if not x["exigida"]:
            continue
        for r in conn.execute(
                "SELECT c.id, c.emissao, c.validade, c.estado, c.estado_em FROM certidoes c "
                "JOIN certidao_tipos t ON t.id=c.tipo_id "
                "WHERE c.entidade_id=? AND t.chave=? AND c.criado_em<=? "
                "AND c.estado IN ('vigente', 'revogada') "
                "ORDER BY c.validade DESC, c.emissao DESC, c.id DESC",
                (x["entidade_id"], x["tipo"], montado_em)):
            levada = _revogada_depois(conn, r, montado_em, dia_local) if r["estado"] == "revogada" else True
            if levada is False:
                continue
            out.append({"chave": x["chave"], "certidao_id": r["id"], "entidade": x["entidade"], "rotulo": x["rotulo"],
                        "emissao": r["emissao"], "validade": r["validade"],
                        **({"duvidosa": True} if levada is None else {})})
            break
    return out


def _revogada_depois(conn, r, montado_em: str, dia_local: str) -> bool | None:
    """Quinta rodada da revisao da PR #984 (achado 2): a certidao revogada foi revogada depois da montagem (o pacote a
    levou)? A hora vem da auditoria (`certidao.marcar_estado`, UTC, como `montado_em`). Sem ela, so' a data local:
    revogada noutro dia decide; no mesmo dia da montagem, None (duvidosa: a linha avisa e pede montar de novo, sem
    travar)."""
    a = conn.execute("SELECT MAX(criado_em) FROM audit_log WHERE acao='certidao.marcar_estado' AND entidade='certidao' "
                     "AND entidade_id=?", (str(r["id"]),)).fetchone()[0]
    if a is not None:
        return a > montado_em
    if r["estado_em"] is None:      # revogada antes da migracao 008, sem data: some de toda data (certidoes.vigente)
        return False
    if r["estado_em"] != dia_local:
        return r["estado_em"] > dia_local
    return None


def _revogadas_no_pacote(conn, levou: list[dict]) -> set[str]:
    """As chaves das certidoes que o pacote montado levou e que alguem revogou depois (trocou o PDF, tirou da empresa
    errada): o pacote leva o documento errado ao orgao. A corrigida so' nos dados (`_corrigida`) nao conta: o pacote esta'
    certo. A `duvidosa` (`_retrato_antigo`) tambem nao."""
    out = set()
    for x in levou:
        r = conn.execute("SELECT estado FROM certidoes WHERE id=?", (x["certidao_id"],)).fetchone()
        if not x.get("duvidosa") and r is not None and r["estado"] == "revogada" and _corrigida(conn, x["certidao_id"]) is None:
            out.add(x["chave"])
    return out


def certidoes_oferecidas(conn, p: dict, hoje: datetime.date) -> list[dict]:
    """A lista da escolha que a tela mostra (issue #956, P19). Com o pacote montado, a certidao que ele levou toma o
    lugar da de hoje (a emissao, a validade e a situacao dela): a tela mostra o que vai. `renovada`: hoje iria outra
    (a certidao foi renovada depois da montagem; montar de novo a leva). `revogada`: a que o pacote levou foi revogada
    depois; com outra no lugar, a linha e' a de hoje (a que entra ao montar de novo) e a caixa segue."""
    out = _oferecidas_hoje(conn, p, hoje)
    levou = _levou(conn, p, _contexto(conn, p)[2], hoje, out)
    if levou is None:
        return out
    por_chave = {x["chave"]: x for x in levou}
    revogadas = _revogadas_no_pacote(conn, levou)
    for x in out:
        if (l := por_chave.get(x["chave"])) is not None:
            hoje_id = x["certidao_id"]
            if hoje_id is None:
                # achado A da terceira rodada: a que o pacote levou nao existe mais hoje (revogada). A linha nao vira a
                # do pacote (a caixa marcaria uma certidao que a escolha recusa): fica sem caixa, "revogada: monte de
                # novo"
                x["revogada"] = True
                continue
            if x["chave"] in revogadas:
                x["revogada"] = True
                continue
            x.update(certidao_id=l["certidao_id"], emissao=l.get("emissao"), validade=l["validade"],
                     situacao=_situacao_da_validade(l["validade"], l.get("emissao"), hoje), sem_arquivo=False,
                     renovada=hoje_id != l["certidao_id"])
    # a nao exigida que o pacote levou e que hoje nao existe mais: a linha some da lista de hoje; volta, revogada
    tem = {x["chave"] for x in out}
    for l in levou:
        if l["chave"] not in tem:
            eid, tipo = l["chave"].split(":", 1)
            out.append({"chave": l["chave"], "entidade_id": int(eid), "entidade": l["entidade"], "tipo": tipo,
                        "rotulo": l["rotulo"], "exigida": False, "situacao": "faltando", "certidao_id": None,
                        "emissao": None, "validade": None, "sem_arquivo": False, "marcada": False, "revogada": True})
    return out


def marcadas(conn, p: dict, hoje: datetime.date, oferecidas: list[dict] | None = None) -> list[str]:
    """As chaves das certidoes escolhidas agora, em ordem (a conferencia da previa e do pacote montado)."""
    return sorted(x["chave"] for x in (_oferecidas_hoje(conn, p, hoje) if oferecidas is None else oferecidas)
                  if x["marcada"])


def _padrao(oferecidas: list[dict]) -> list[str]:
    """A escolha padrao: as exigidas que existem."""
    return sorted(x["chave"] for x in oferecidas if x["exigida"] and x["certidao_id"] is not None)


def _nome_da_certidao(x: dict) -> str:
    return f"{x['entidade']}: {x['rotulo']}"


def escolher_certidoes(conn, usuario_id: int, protocolo_id: int, chaves: list[str],
                       hoje: datetime.date | None = None) -> None:
    """Grava a escolha das certidoes do envio. Cada chave tem de ser de uma certidao oferecida e existente. Sem motivo:
    desmarcar a exigida vira pendencia (o que falta), listada na janela de confirmacao do envio. Grava so' o que difere
    do padrao (a exigida desmarcada e a nao exigida marcada); igual ao padrao, grava vazio (`NULL`)."""
    hoje = hoje or tempo.hoje_local()
    with db.mutacao(conn):           # confere e grava sob o lock: a reserva do envio le' a escolha depois dela
        p = _linha(conn, protocolo_id)
        _editavel(p, conn)
        oferecidas = _oferecidas_hoje(conn, p, hoje)
        if not oferecidas:
            raise ValueError("Este envio não leva certidões")
        por_chave = {x["chave"]: x for x in oferecidas}
        disponiveis = {k for k, x in por_chave.items() if x["certidao_id"] is not None}
        pedidas = sorted(set(chaves))
        if fora := [x for x in pedidas if x not in disponiveis]:
            nomes = [_nome_da_certidao(por_chave[k]) for k in fora if k in por_chave]
            outras = len(fora) - len(nomes)
            if outras:
                nomes.append("1 certidão de fora deste envio" if outras == 1 else f"{outras} certidões de fora deste envio")
            raise ValueError(f"Certidão que não está disponível para este envio: {'; '.join(nomes)}. Abra o envio de novo")
        antes = marcadas(conn, p, hoje, oferecidas)
        if pedidas == antes:
            return
        desmarcadas = sorted(k for k in disponiveis if por_chave[k]["exigida"] and k not in pedidas)
        a_mais = [k for k in pedidas if not por_chave[k]["exigida"]]
        valor = json.dumps({"fora": desmarcadas, "dentro": a_mais}) if desmarcadas or a_mais else None
        conn.execute("UPDATE protocolos SET certidoes_selecao=? WHERE id=?", (valor, protocolo_id))
        auditoria.registrar(conn, usuario_id, "protocolo.certidoes", "protocolo", protocolo_id, {"certidoes": antes},
                            {"certidoes": pedidas})


def _pacote_com_certidoes(e: Etapa, p: dict) -> bool:
    return e.carta and "certidoes" in e.partes and bool(p.get("montado_arquivo"))


_RETRATO = ("chave", "certidao_id", "entidade", "rotulo", "emissao", "validade")


def certidoes_que_vao(conn, p: dict, hoje: datetime.date, oferecidas: list[dict] | None = None) -> list[dict]:
    """As certidoes que vao no e-mail, com a validade: dentro do pacote montado, as que ele levou (`montado_certidoes`);
    no ZIP solto, ou antes da montagem, as escolhidas agora. `vencida`: a validade ja' passou hoje."""
    levou = _levou(conn, p, _contexto(conn, p)[2], hoje, oferecidas)
    if levou is not None:
        vao = levou
    else:
        vao = [{k: x[k] for k in _RETRATO}
               for x in (_oferecidas_hoje(conn, p, hoje) if oferecidas is None else oferecidas) if x["marcada"]]
    return [{**x, "vencida": x["validade"] < hoje.isoformat()} for x in vao]


def pendencias_certidoes(conn, p: dict, hoje: datetime.date) -> list[dict]:
    """A exigida que nao vai (desmarcada ou sem certidao) e a escolhida que vai vencida, uma linha cada."""
    oferecidas = _oferecidas_hoje(conn, p, hoje)
    out = [{"codigo": CERTIDAO_FALTA, "mensagem": f"{_nome_da_certidao(x)} "
                                                  f"{'sem certidão' if x['certidao_id'] is None else 'fora do envio'}"}
           for x in oferecidas if x["exigida"] and not x["marcada"]]
    out += [{"codigo": CERTIDAO_VENCIDA, "mensagem": f"{x['entidade']}: {x['rotulo']} vencida em "
                                                     f"{datetime.date.fromisoformat(x['validade']):%d/%m/%Y}"}
            for x in certidoes_que_vao(conn, p, hoje, oferecidas) if x["vencida"]]
    # quarta rodada (achado 3): no pacote de antes da 115, a exigida anexada depois da montagem nao vai no e-mail
    out += [{"codigo": CERTIDAO_FALTA, "mensagem": f"{_nome_da_certidao(x)} anexada depois da montagem: não vai no pacote"}
            for x in certidoes_anexadas_depois(conn, p, hoje, oferecidas)]
    return out


def _pacote_aberto(p: dict) -> bool:
    return bool(p.get("montado_arquivo")) and p["situacao"] not in ("enviado", "descartado")


def certidoes_anexadas_depois(conn, p: dict, hoje: datetime.date, oferecidas: list[dict] | None = None) -> list[dict]:
    """Quarta rodada da revisao da PR #984 (achado 3): no pacote montado antes da 115, a exigida que faltava na montagem
    e foi anexada depois (o retrato refeito nao a tem). Nao trava: o passo pede montar de novo para leva-la, e a janela
    de confirmacao diz que ela nao vai. No pacote com o retrato, a mesma situacao trava (`CERTIDAO_FORA_DO_PACOTE`)."""
    if not _pacote_aberto(p) or p.get("montado_certidoes") is not None:
        return []
    oferecidas = _oferecidas_hoje(conn, p, hoje) if oferecidas is None else oferecidas
    levou = _levou(conn, p, _contexto(conn, p)[2], hoje, oferecidas)
    if levou is None:
        return []
    ja = {x["chave"] for x in levou}
    return [x for x in oferecidas if x["marcada"] and x["exigida"] and x["chave"] not in ja]


def certidoes_do_pacote_mudaram(conn, p: dict, hoje: datetime.date | None = None) -> str | None:
    """Issue #956: o pacote montado leva dentro as certidoes escolhidas na montagem. Escolha mudada depois pede montar de
    novo. O pacote de antes da migracao 115 (sem o retrato) levou as exigidas vigentes: pede so' quando a escolha de
    agora difere da padrao."""
    if not p.get("montado_arquivo") or p["situacao"] in ("enviado", "descartado"):
        return None
    if not _pacote_com_certidoes(_contexto(conn, p)[2], p):
        return None
    oferecidas = _oferecidas_hoje(conn, p, hoje or tempo.hoje_local())
    agora = marcadas(conn, p, hoje or tempo.hoje_local(), oferecidas)
    if p.get("montado_certidoes") is None:
        retrato = _retrato_antigo(conn, p, oferecidas)
        if retrato is None:          # sem a data da montagem: a escolha padrao e' o que ele levou
            return None if agora == _padrao(oferecidas) else CERTIDOES_MUDARAM
        # quinta rodada (achado 1): compara com o que o retrato refeito diz que o pacote levou, como no pacote novo.
        # A revogada depois da montagem (quarta rodada) ou desmarcada pede montar de novo; a duvidosa (revogada no dia
        # da montagem, sem a hora) so' avisa. A exigida anexada depois nao trava (`certidoes_anexadas_depois`), e
        # desmarca-la libera; a nao exigida marcada (o pacote antigo nunca a levou) pede montar de novo ou desmarcar.
        por = {x["chave"]: x for x in oferecidas}
        if any(not x.get("duvidosa") and not por.get(x["chave"], {}).get("marcada") for x in retrato) \
                or _revogadas_no_pacote(conn, retrato):
            return CERTIDOES_MUDARAM
        levou = {x["chave"] for x in retrato}
        if any(k not in levou and not por[k]["exigida"] for k in agora):
            return CERTIDAO_FORA_DO_PACOTE
        return None
    retrato = json.loads(p["montado_certidoes"])
    # a certidao do pacote revogada depois da montagem (o PDF trocado, tirado da empresa errada), mesmo com outra no lugar
    if _revogadas_no_pacote(conn, retrato):
        return CERTIDOES_MUDARAM
    levou = {x["chave"] for x in retrato}
    if levou == set(agora):
        return None
    # so' entrou certidao (nada do que o pacote levou saiu): montar de novo ou desmarcar a que entrou
    return CERTIDAO_FORA_DO_PACOTE if levou < set(agora) else CERTIDOES_MUDARAM


def certidoes_renovadas(conn, p: dict, hoje: datetime.date) -> list[str]:
    """Segunda revisao da PR #984 (achado 2): as certidoes que o pacote montado levou e que hoje iriam por outra (a
    renovada anexada depois da montagem). Nao bloqueia: o passo oferece montar de novo. A revogada nao entra: ela
    bloqueia (`certidoes_do_pacote_mudaram`) e a linha dela diz "revogada"."""
    if not p.get("montado_arquivo") or p["situacao"] in ("enviado", "descartado"):
        return []
    oferecidas = _oferecidas_hoje(conn, p, hoje)
    levou = _levou(conn, p, _contexto(conn, p)[2], hoje, oferecidas)
    if levou is None:
        return []
    hoje_por = {x["chave"]: x for x in oferecidas}
    revogadas = _revogadas_no_pacote(conn, levou)
    # a exigida anexada depois da montagem do pacote antigo tem aviso proprio (`certidoes_anexadas_depois`)
    return [_nome_da_certidao(x) for x in levou
            if (h := hoje_por.get(x["chave"])) and h["certidao_id"] not in (None, x["certidao_id"])
            and x["chave"] not in revogadas]


def certidoes_sem_arquivo(conn, p: dict, hoje: datetime.date) -> str | None:
    """Achado 5 da segunda revisao: a certidao escolhida cujo PDF sumiu da pasta. A previa abre (o ZIP sai sem ela) e o
    envio e a montagem recusam, com o nome dela; o pacote ja' montado leva o PDF dentro e nao conta."""
    sem = [_nome_da_certidao(x) for x in certidoes_oferecidas(conn, p, hoje) if x["marcada"] and x["sem_arquivo"]]
    return (f"Certidão sem o PDF na pasta de dados: {'; '.join(sem)}. Anexe de novo ou desmarque"
            if sem else None)


def _certidoes_pdf(conn, p: dict, hoje: datetime.date) -> tuple[list[bytes], list[dict]]:
    """Os PDFs das certidoes escolhidas, na ordem da lista, e o retrato do que foi (`montado_certidoes`)."""
    vao = [x for x in _oferecidas_hoje(conn, p, hoje) if x["marcada"]]
    if sem := [_nome_da_certidao(x) for x in vao if x["sem_arquivo"]]:
        raise ValueError(f"Certidão sem o PDF na pasta de dados: {'; '.join(sem)}. Anexe de novo ou desmarque")
    arquivos_de = {r["id"]: r["arquivo"] for r in conn.execute(
        f"SELECT id, arquivo FROM certidoes WHERE id IN ({','.join('?' * len(vao))})",
        [x["certidao_id"] for x in vao])} if vao else {}
    return [_bytes(arquivos_de[x["certidao_id"]]) for x in vao], [{k: x[k] for k in _RETRATO} for x in vao]


def montar(conn, usuario_id: int, protocolo_id: int, corpo: str | None = None,
           hoje: datetime.date | None = None, refazer_texto: bool = False,
           data_carta: datetime.date | None = None) -> dict:
    """`data_carta` (issue #1090): a data impressa na carta, para quem monta a carta de um envio que ja' aconteceu;
    sem ela, hoje. Nao pode ser depois de hoje. As certidoes do pacote seguem as de hoje.
    `refazer_texto` (issue #278): quem monta sem mostrar o texto (a tela de envio da nota) aceita que o texto
    gravado sem o campo {apostilamento}, quando o da familia o tem, de' lugar ao padrao; sem isso, a montagem recusa.
    Issue #448: so' troca o gravado que e' o padrao sem o campo; o editado a' mao nunca e' trocado sem aviso."""
    hoje = hoje or tempo.hoje_local()
    if data_carta and data_carta > hoje:
        raise ValueError(DATA_DA_CARTA_FUTURA)
    dia = data_carta or hoje
    p = _linha(conn, protocolo_id)
    if data_carta:      # a carta nao sai antes do periodo que ela encaminha (o fiscal da data e' o daquele tempo)
        inicio = min(datetime.date.fromisoformat(m["competencia"] + "-01") for m in _medicoes(conn, protocolo_id))
        if data_carta < inicio:
            raise ValueError(DATA_DA_CARTA_ANTIGA.format(inicio=inicio.strftime("%d/%m/%Y")))
    _editavel(p, conn)
    c = _contrato(conn, p["contrato_id"])
    familia, regras, _ = _orgao(conn, c)
    e = _etapa(familia, p["etapa"])
    if not e.carta:
        raise ValueError("Esta etapa não tem pacote para assinar: os arquivos vão soltos no e-mail")
    # o ano do numero e' o da data da carta: em janeiro, a de um envio de dezembro nao leva numero do ano novo
    antigo, do_ano = p["numero_oficio"], oficios.na_data(conn, "protocolo", protocolo_id, p["numero_oficio"], dia)
    p = {**p, "numero_oficio": do_ano, "corpo_carta": oficios.renumerar(p["corpo_carta"], antigo, do_ano)}
    # Issue #956 (docs/adr/0002, 07/12/2026): a certidao vencida escolhida entra no pacote; o envio a lista em alerta,
    # pelo que o pacote levou (`montado_certidoes`)
    # Corpo vazio nao e' carta: vale o texto ja' gravado ou, na falta dele, o padrao da familia.
    # Issue #278: o texto (padrao, gravado ou editado) guarda o marcador {apostilamento}, nunca a frase do termo; so' o
    # editado fica gravado (o padrao se refaz com os dados de agora). O texto usado vai na auditoria da montagem, e o
    # envio o grava (issue #448). A frase sai de `aps`, lido uma vez aqui, e vai no corpo, no assunto e no mapa.
    padrao = corpo_padrao(conn, protocolo_id, p)
    recebido = oficios.renumerar((corpo or "").strip(), antigo, do_ano)
    base = recebido or p["corpo_carta"] or padrao
    ms = _medicoes(conn, protocolo_id)
    aps = apostilamentos(conn, familia, ms)
    textos = carta.config(conn)["familias"][familia]
    if aps and MARCADOR_APOSTILAMENTO in _texto(textos, "carta_corpo", p) and MARCADOR_APOSTILAMENTO not in base:
        # o texto da tela de antes (com a frase de um termo velho), o editado sem o campo ou o gravado antigo
        # issue #448: so' o padrao gravado antes do campo existir da' lugar ao padrao de agora
        if recebido or not refazer_texto or _renderizar(base, "") != _renderizar(padrao, ""):
            raise ValueError(TEXTO_SEM_O_TERMO)
        base = padrao
    if marcador_torto(base):
        raise ValueError(MARCADOR_TORTO)
    editado = None if base.strip() == padrao.strip() else base
    frase = frase_do_apostilamento(aps)
    cita = MARCADOR_APOSTILAMENTO in base or MARCADOR_APOSTILAMENTO in (_texto(textos, "carta_assunto", p) or "")
    # issue #956 (P20, P39): cada carta sai com a ancora da diretoria; na MTPAR com mais de uma NF, uma carta por NF,
    # cada uma com a sua nota na lista e o seu numero, em sequencia
    docs_do_envio = _docs_nota(conn, [m["id"] for m in ms]) if "notas" in e.partes else []
    # (segunda revisao da PR 985) uma carta por nota, nao por PDF: os PDFs da mesma NF vao juntos atras da carta dela;
    # o numero do protocolo no texto ({oficio}, {oficio_barra}, ou escrito na edicao) vira o de cada carta
    cartas_nf: list[tuple[str, str, list[dict], carta.Carta]] = []
    if por_nf(familia, docs_do_envio):
        toda = _lista(conn, p, familia, regras, ms, docs_do_envio)
        if toda not in base:
            raise ValueError(TEXTO_SEM_A_LISTA)
        grupos = grupos_nf(docs_do_envio)
        primeiro = p["numero_oficio"]
        for numero, (chave, ds) in zip(oficios.em_sequencia(primeiro, len(grupos)), grupos):
            corpo_nf = (base.replace(toda, _lista(conn, p, familia, regras, ms, ds))
                        .replace(oficios.na_carta(primeiro), oficios.na_carta(numero)).replace(primeiro, numero))
            cartas_nf.append((numero, chave, ds, _carta(conn, p, _renderizar(corpo_nf, frase), dia, frase, numero, ds,
                                                        ancora=ANCORA_DA_CARTA)))
        a_assinar = cartas_nf[0][3]
    else:
        a_assinar = _carta(conn, p, _renderizar(base, frase), dia, frase, ancora=ANCORA_DA_CARTA)
    for ct in [x[3] for x in cartas_nf] or [a_assinar]:
        if sem_dado := campos_sem_dado(ct.corpo, ct.assunto):
            raise ValueError(f"A carta tem campo sem dado: {', '.join(sem_dado)}. Corrija o texto da carta (ou o do "
                             "cadastro das cartas) antes de montar")
    montado_oficios = ([{"numero_oficio": n, "nf": chave} for n, chave, _, _ in cartas_nf]
                       or [{"numero_oficio": p["numero_oficio"], "nf": None}])
    em = carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}
    partes: list[bytes | carta.Carta | list[str]] = []         # PDF pronto, carta a gerar ou linhas da capa/divisoria
    if e.capa:
        partes.append([" e ".join(titulo(medicoes.no_orgao(conn, m)) for m in ms).upper(), f"PERÍODO: {_periodos(conn, ms)}"])
    pecas = _pecas(conn, protocolo_id)
    config_pecas = _config_pecas(regras)
    frcs_no_pacote: list[int] | None = None
    notas_no_pacote: list[int] | None = None
    certidoes_no_pacote: list[dict] | None = None
    for parte in e.partes:
        if parte == "carta":
            if cartas_nf:          # P39: carta 1 + NF 1, carta 2 + NF 2...
                for _, _, ds, ct in cartas_nf:
                    partes += [ct, *(_bytes(d["arquivo"]) for d in ds)]
            else:
                partes.append(a_assinar)
        elif parte == "notas":
            docs = docs_do_envio
            frcs_no_pacote = sorted(d["id"] for d in docs if d["tipo_doc"] == "fatura")   # issue #169 (041)
            notas_no_pacote = sorted(d["id"] for d in docs if d["tipo_doc"] != "fatura")  # issue #873 (096)
            ja_foram = {d["id"] for _, _, ds, _ in cartas_nf for d in ds}
            docs = [d for d in docs if d["id"] not in ja_foram]          # a NF ja' foi atras da carta dela
            if docs and e.divisorias:
                partes.append(["NOTA FISCAL"])
            partes += [_bytes(d["arquivo"]) for d in docs]
        elif parte == "certidoes":
            certs, certidoes_no_pacote = _certidoes_pdf(conn, p, hoje)         # issue #956 (115)
            if certs and e.divisorias:
                partes.append(["CERTIDÕES"])
            partes += certs
        elif parte == "pecas":
            conhecidos = set()
            for cfg in config_pecas:
                conhecidos.add(cfg["tipo"])
                das = [x for x in pecas if x["tipo"] == cfg["tipo"] and x["ext"] == "pdf" and not cfg["solto"]]
                if das and e.divisorias:
                    partes.append([cfg["rotulo"].upper()])
                partes += [_bytes(x["arquivo"]) for x in das]
            partes += [_bytes(x["arquivo"]) for x in pecas
                       if x["ext"] == "pdf" and x["tipo"] not in conhecidos and x["tipo"] != ANEXO]
    marca = carta.marca_da_montagem(partes)
    pdf, n = leitura_pdf.juntar_com_limite([
        x if isinstance(x, bytes) else carta.pagina_titulo(x, em) if isinstance(x, list) else
        carta.gerar(replace(x, marca=marca)) for x in partes])
    if len(pdf) > pdfs.TETO_BYTES_PACOTE:
        raise ValueError(f"Pacote de {len(pdf) // (1024 * 1024)} MB, acima do limite de "
                         f"{pdfs.TETO_BYTES_PACOTE // (1024 * 1024)} MB: separe as peças")
    rel, sha = arquivos.gravar_bytes("protocolos", pdf, "pdf")
    with db.mutacao(conn):
        # issue #448 (gate Sol, rodada 1): de novo sob o lock; com a reserva de envio, o PDF ja' foi lido pelo envio
        agora = _linha(conn, protocolo_id)
        _editavel(agora, conn)
        if agora["numero_oficio"] != antigo:       # a carta pronta leva o numero de antes
            raise ValueError(NUMERO_MUDOU)
        conn.execute("UPDATE protocolos SET corpo_carta=?, montado_arquivo=?, montado_sha256=?, montado_paginas=?, "
                     "montado_em=datetime('now'), assinado_arquivo=NULL, assinado_sha256=NULL, conferencia=NULL, "
                     "situacao='montado', montado_frcs=?, montado_notas=?, montado_apostilamentos=?, montado_certidoes=?, "
                     "montado_oficios=?, numero_oficio=? WHERE id=?",
                     (editado, rel, sha, n, None if frcs_no_pacote is None else json.dumps(frcs_no_pacote),
                      None if notas_no_pacote is None else json.dumps(notas_no_pacote),
                      # o mapa do que foi de fato renderizado: so' o texto que usa a frase compara depois
                      # issue #519: com o timbre desta montagem, que a conferencia do assinado tira das paginas
                      json.dumps({"cita": cita, "apostilamentos": aps if cita else [],
                                  "timbre": carta.textos_do_timbre(em)})
                      if familia in FAMILIAS_OFICIO_REAJUSTE else None,
                      None if certidoes_no_pacote is None else json.dumps(certidoes_no_pacote),
                      json.dumps(montado_oficios, ensure_ascii=False), do_ano, protocolo_id))
        auditoria.registrar(conn, usuario_id, "protocolo.montar", "protocolo", protocolo_id, None,
                            {"sha256": sha, "paginas": n, "tamanho": len(pdf), "corpo": base,       # issue #448
                             "oficios": [x["numero_oficio"] for x in montado_oficios],               # issue #956
                             "data_carta": dia.isoformat(), "data_informada": data_carta is not None,   # issue #1090
                             **({"numero_antes": antigo} if antigo != do_ano else {}),
                             **({"certidoes": [x["chave"] for x in certidoes_no_pacote]}
                                if certidoes_no_pacote is not None else {})})
    return {"arquivo": rel, "sha256": sha, "paginas": n, "tamanho": len(pdf), "nome": nome_arquivo(conn, p),
            "numero_mudou": antigo != do_ano}


# --- pendencias, detalhe e lista -------------------------------------------------------------------

def _irmas_fora(conn, p: dict, ms: list[dict]) -> list[dict]:
    """Execucao e reajuste do mesmo numero e competencia, com nota emitida, fora deste envio. `separado`: a irma
    esta' noutro envio ainda ativo da mesma etapa (gate Sol S1, 10/10/2026: dois rascunhos nao anulam a regra). So'
    sai da conta a irma ja' enviada. Par exato execucao x reajuste (S2); desde 09/12/2026 (decisao do dono), tambem o
    projeto sem execucao de mesmo nº e competencia e o reajuste dele (`medicoes.outra_metade`)."""
    dentro = {m["id"] for m in ms}
    achadas: dict[int, dict] = {}
    for m in ms:
        o = medicoes.outra_metade(conn, m)
        do_projeto = o["id"] if o is not None and "projeto" in (m["tipo"], o["tipo"]) else None
        for r in conn.execute(
                "SELECT x.*, EXISTS (SELECT 1 FROM protocolo_medicoes pm JOIN protocolos q ON q.id=pm.protocolo_id "
                "WHERE pm.medicao_id=x.id AND q.etapa=? AND q.situacao NOT IN ('descartado','enviado')) AS separado "
                "FROM medicoes x WHERE x.contrato_id=? AND x.numero=? AND x.competencia=? "
                "AND x.estado='nota_emitida' "
                "AND ((?='execucao' AND x.tipo='reajuste') OR (?='reajuste' AND x.tipo='execucao') OR x.id=?) "
                "AND NOT EXISTS (SELECT 1 FROM protocolo_medicoes pm JOIN protocolos q ON q.id=pm.protocolo_id "
                "WHERE pm.medicao_id=x.id AND q.etapa=? AND q.situacao='enviado')",
                (p["etapa"], p["contrato_id"], m["numero"], m["competencia"], m["tipo"], m["tipo"], do_projeto,
                 p["etapa"])):
            # issue #589: o reajuste negativo absorvido pela execucao nao tem nota propria e e' protocolado com ela
            if r["id"] not in dentro and not medicoes.absorvida(conn, r["id"]):
                achadas[r["id"]] = dict(r)
    return list(achadas.values())


def notas_a_validar(conn, ms: list[dict]) -> list[dict]:
    """Issue #996: uma linha `nota_a_validar` por nota das medicoes que espera o "Validar" do passo Notas
    (`notas.a_validar`); a do grupo 3 diz o que fazer. Trava o envio pelo sistema (`motivos_bloqueio`) e e' pendencia
    do registro por fora e do protocolo registrado a' mao."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    out = []
    for m in ms:
        pend = notas.a_validar(conn, m["id"])
        estado = (conn.execute("SELECT estado FROM medicoes WHERE id=?", (m["id"],)).fetchone()[0]) if pend else None
        for x in pend:
            msg = (notas.motivo_da_trava(x, estado) if x["grupo"] == 3
                   else f"a NF {x['numero']} espera o Validar no passo Notas")
            out.append({"codigo": NOTA_A_VALIDAR, "medicao_id": m["id"], "mensagem": f"{titulo(m)}: {msg}"})
    return out


def notas_sem_leitura(conn, ms: list[dict]) -> list[dict]:
    """Os PDFs de nota anexados que ficam fora do envio porque nao se sabe o numero (nem lido, nem digitado): {codigo,
    medicao_id, nome, outra_empresa, mensagem}. O que a FRC completa dispensa (docs/adr/0017) nao avisa. No consorcio, os
    dados digitados sao sempre os da nota da propria empresa; a de outra consorciada so' vale pelo PDF que o sistema le.
    `outra_empresa`: a pessoa ja' disse que e' (`notas.dizer_de_outra_empresa`)."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    out = []
    for m in ms:
        parados = notas.documentos_sem_nota(conn, m["id"])
        if not parados:
            continue
        fora = {d["id"] for d in _docs_nota(conn, [m["id"]])} | frc.fora_do_envio(conn, m["id"])
        fazer = ("Se é a nota da Lotufo, informe o número, a data e o valor dele no passo Notas. Se é a de outra consorciada, "
                 "anexe o PDF original dela" if frc.de_consorcio(conn, m["id"])
                 else "Informe o número, a data e o valor dele no passo Notas")
        de_outra = notas.documentos_de_outra_empresa(conn, m["id"])
        out += [{"codigo": NOTA_SEM_LEITURA, "medicao_id": m["id"], "nome": d["nome"], "outra_empresa": d["documento_id"] in de_outra,
                 "mensagem": f"{titulo(m)}: o PDF {d['nome']} não foi lido e não vai no e-mail. "
                             + ("É de outra empresa do consórcio: anexe o PDF original dela no passo Notas"
                                if d["documento_id"] in de_outra else fazer)}
                for d in parados if d["documento_id"] not in fora]
    return out


def notas_de_fora(conn, ms: list[dict]) -> list[dict]:
    """Os PDFs de nota de empresa fora do contrato (a de um fornecedor, solta em Notas) que vao neste e-mail, e na carta que
    leva as notas: {codigo, medicao_id, documento_id, nome, mensagem}. Nao trava: a pessoa confirma vendo."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    out = []
    for m in ms:
        if not (de_fora := notas.documentos_de_fora(conn, m["id"])):
            continue
        vao = {d["id"] for d in _docs_nota(conn, [m["id"]])}
        out += [{"codigo": NOTA_DE_FORA, "medicao_id": m["id"], "documento_id": d["documento_id"], "nome": d["nome"],
                 "mensagem": f"{titulo(m)}: a nota {d['nome']} é de uma empresa que não é deste contrato e vai ao órgão. Se "
                             "foi anexada por engano, use Tirar das notas no passo Notas"}
                for d in de_fora if d["documento_id"] in vao]
    return out


def notas_sem_o_pdf(conn, ms: list[dict]) -> list[dict]:
    """As notas ligadas a' medicao cujo PDF nao vai no e-mail, quando o de outra nota dela vai (sem PDF nenhum, a falta e' a
    da medicao inteira, `sem_nota`): {codigo, medicao_id, nota_id, numero, mensagem}. No consorcio, so' a nota da propria
    empresa: a do consorcio e' a FRC, e a que outra substituiu fica fora pela regra da FRC (docs/adr/0017). A que a impressao
    mostra cancelada nao entra: o PDF dela nao vai mesmo, e o que falta e' a nova (`notas.canceladas_ligadas`)."""
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    out = []
    for m in ms:
        vao = [d for d in _docs_nota(conn, [m["id"]]) if d["tipo_doc"] != "fatura"]
        if not vao:
            continue
        consorcio = frc.de_consorcio(conn, m["id"])
        ids = {d["id"] for d in vao} | (frc.fora_do_envio(conn, m["id"]) if consorcio else set())
        numeros = {str(d["numero_nf"]).strip().lstrip("0") for d in vao if d["numero_nf"] and not d["consorciada"]}
        canceladas = {n["id"] for n in notas.canceladas_ligadas(conn, m["id"])}
        for n in notas._alocadas(conn, m["id"]):
            numero = str(n["numero"] or "").strip().lstrip("0")
            if (n["situacao"] == "ativa" and n["id"] not in canceladas and n["documento_id"] not in ids and numero not in numeros
                    and (not consorcio or n["coligada"] == notas._coligada_lotufo(conn))):
                out.append({"codigo": NOTA_SEM_PDF, "medicao_id": m["id"], "nota_id": n["id"], "numero": numero,
                            "mensagem": f"{titulo(m)}: a NF {numero} está ligada à medição e o PDF dela não vai no e-mail. "
                                        "Anexe o PDF no passo Notas"})
    return out


def pendencias(conn, p: dict, hoje: datetime.date) -> list[dict]:
    c = _contrato(conn, p["contrato_id"])
    familia, regras, o = _orgao(conn, c)
    e = _etapa(familia, p["etapa"])
    ms = _medicoes(conn, p["id"])
    out = []
    # issue #278: o aviso vem primeiro e acompanha o protocolo desde a montagem; enviado, a cobranca acabou
    if p["situacao"] != "enviado":
        out += faltas_de_apostilamento(apostilamentos(conn, familia, ms))
    if "notas" in e.partes or "notas" in e.soltos:
        from app import notas
        for m in ms:
            # a nota que a impressao mostra cancelada nao vai, e a nova ainda nao chegou; no consorcio, quem diz e' a FRC
            canceladas = [] if frc.de_consorcio(conn, m["id"]) else notas.canceladas_sem_a_nova(conn, m["id"])
            out += [{"codigo": "sem_nota", "mensagem": f"{titulo(m)}: a NF {str(n['numero']).lstrip('0')} está cancelada e "
                                                       "falta a nova"} for n in canceladas]
            if not canceladas and (m["estado"] in SEM_NOTA or not _docs_nota(conn, [m["id"]])):
                out.append({"codigo": "sem_nota", "mensagem": f"{titulo(m)}: nota fiscal não anexada"})
        if p["situacao"] != "enviado":
            out += notas_sem_leitura(conn, ms) + notas_sem_o_pdf(conn, ms) + notas_de_fora(conn, ms)
        # A-18 (testes de quebra 10/10/2026): onde medicao e reajuste vao juntos (D9: SINFRA, Pref. VG), a irma com
        # nota emitida que ficou fora do e-mail vira pendencia (confirmada no envio). Nao junta sozinho.
        # Depois do envio (issue #6) a cobranca acabou: o detalhe do protocolo enviado nao a repete.
        if p["situacao"] != "enviado" and junta_naturezas(regras, o, e):
            for irma in _irmas_fora(conn, p, ms):
                if irma["separado"]:
                    msg = (f"{titulo(irma)} (mesma competência) está em outro envio separado: na SINFRA e na Pref. VG "
                           "medição e reajuste vão no mesmo e-mail — junte as duas notas neste e-mail "
                           "(o outro rascunho é descartado) ou envie sem ela")
                else:
                    msg = (f"{titulo(irma)} (mesma competência) está com nota emitida e não vai neste e-mail: junte "
                           "as duas notas neste e-mail ou envie sem ela")
                out.append({"codigo": "irma_fora", "medicao_id": irma["id"], "mensagem": msg})
    if _com_certidoes(e) or "regularidade" in e.soltos:
        ck = checklist.pronto_para_protocolar(conn, c["id"], p["natureza"])
        for i in ck["itens"]:
            # issue #956: as certidoes do envio vem da escolha (`pendencias_certidoes`); aqui fica a regularidade
            if i["situacao"] == "pendente" and i["chave"] == "regularidade" and i["competencia"] and "regularidade" in e.soltos:
                # a folha de um mes anterior vai no e-mail: alerta, como a certidao vencida, e nao falta
                out.append({"codigo": CERTIDAO_VENCIDA, "mensagem": f"{i['entidade']}: {i['tipo']} de {documentos._mes_br(i['competencia'])} "
                                                                    f"no lugar da de {documentos._mes_br(i['esperada'])}"})
            elif i["situacao"] == "pendente" and (i["chave"] == "regularidade" or not _com_certidoes(e)):
                out.append({"codigo": "certidao", "mensagem": f"{i['entidade']}: {i['tipo']} sem validade hoje"})
        if _com_certidoes(e):
            out += pendencias_certidoes(conn, p, hoje)
    presentes = {x["tipo"] for x in _pecas(conn, p["id"])}
    # Na nota (sem carta) as pecas soltas sao opcionais (relatorios assinados): nao cobram as do orgao.
    usa_pecas = "pecas" in e.partes or "planilha" in e.soltos or ("pecas_soltas" in e.soltos and e.carta)
    # issue #462: na etapa `medicao` (o oficio da planilha/carta) a peca que vai dentro do oficio assinado nao cobra;
    # nas outras etapas (SES, prefeitura) o pacote e' outro documento e a peca exigida continua cobrando
    no_oficio = tipos_no_oficio(familia, regras, c) if e.chave == "medicao" else set()
    for cfg in _config_pecas(regras, p["natureza"]):
        if usa_pecas and cfg["exigida"] and cfg["tipo"] not in presentes and cfg["tipo"] not in no_oficio:
            out.append({"codigo": "peca", "mensagem": f"{cfg['rotulo']}: não anexada"})
    if ("notas" in e.partes or "notas" in e.soltos) and c.get("entidade_id"):
        for falta in faltas_consorcio(conn, c, ms):
            out.append({"codigo": "consorcio", "mensagem": falta})
        out += [{"codigo": "frc_sem_carimbo",
                 "mensagem": f"{titulo(m)}: a FRC não tem o carimbo do DocuSign e parece não assinada"}
                for m in ms if frc.sem_carimbo(conn, m["id"])]
        out += [{"codigo": "nota_reimpressa",
                 "mensagem": f"{titulo(m)}: a NF {n} chegou mais de uma vez: confira se ela não foi cancelada"}
                for m in ms for n in frc.situacao(conn, m["id"]).get("reimpressas", [])]
    if "cno" in e.soltos and not c.get("cno_arquivo"):
        out.append({"codigo": "cno", "mensagem": "Comprovante do CNO da obra não está no cadastro"})
    if e.carta:
        if p["situacao"] == "rascunho":
            out.append({"codigo": "nao_montado", "mensagem": "Pacote ainda não montado"})
        elif not p["assinado_arquivo"]:
            out.append({"codigo": "nao_assinado", "mensagem": "Pacote ainda não assinado"})
        else:
            # issue #956 (P20): a conferencia do assinado roda em segundo plano; o envio nao espera por ela, e a janela
            # de confirmacao lista o que ela apontou (a carta sem assinatura detectada), ou que ainda nao terminou
            out += conferencia_cartas.pendencias(p, None, codigo_aviso="conferencia")
        if p["situacao"] in ("montado", "assinado") and (ac_mudou := _ac_mudou(conn, p, familia, hoje)):
            out.append({"codigo": "carta_ac", "mensagem": ac_mudou})
        for numero in [x["numero_oficio"] for x in oficios_previstos(conn, p)] or [p["numero_oficio"]]:
            repetido = oficios.usos(conn, numero, ignorar=("protocolo", p["id"])) if numero else []
            if repetido:
                out.append({"codigo": "oficio_repetido",
                            "mensagem": f"Ofício {numero} já usado em {', '.join(repetido)}"})
    limite = regras.get("limite_mb_por_documento")
    rel = p["assinado_arquivo"] or p["montado_arquivo"]
    if limite and rel and arquivos.caminho_seguro(rel).stat().st_size > limite * 1024 * 1024:
        out.append({"codigo": "limite", "mensagem": f"PDF acima de {limite} MB, o limite por documento do órgão"})
    if e.marca_protocolada:
        for m in ms:
            if m["estado"] in ("protocolada", "nf_emitida"):
                out.append({"codigo": "ja_protocolada", "mensagem": f"{titulo(m)} já está protocolada"})
    return out


def faltas_consorcio(conn, c: dict, ms: list[dict]) -> list[str]:
    """Obra de consorcio: cada medicao leva a FRC ASSINADA (documento `fatura`; a FRC que a dashboard gera, sem
    assinatura, mora em `frcs` e nao conta) e a nota de cada saida esperada do espelho, casada pelo que o PDF
    traz (frc.checklist). Medicao sem espelho: a nota de cada consorciada do cadastro, como antes."""
    consorciadas = [r["nome"] for r in conn.execute(
        "SELECT e.nome FROM entidade_consorciadas ec JOIN entidades e ON e.id=ec.consorciada_id "
        "WHERE ec.consorcio_id=? ORDER BY e.id", (c["entidade_id"],))]
    if not consorciadas:
        return []
    out = []
    for m in ms:
        a = frc.assinada(conn, m["id"])
        if a["documento"] is None and not a["recusa"]:      # anexada que nao vale e' bloqueio (frc_recusadas)
            out.append(f"{titulo(m)}: FRC assinada não anexada")
        ck = frc.checklist(conn, m)
        if ck["itens"]:
            out += [f"{titulo(m)}: nota da {i['empresa']} ({i['municipio']}) não anexada"
                    for i in ck["itens"] if i["situacao"] == "falta"]
            continue
        tem = {r[0] for r in conn.execute("SELECT consorciada FROM medicao_documentos WHERE medicao_id=? "
                                          "AND tipo_doc IN ('nfs','nf') AND arquivo IS NOT NULL", (m["id"],))}
        out += [f"{titulo(m)}: nota da {nome} não anexada" for nome in consorciadas if nome not in tem]
    return out


PACOTE_FRC_VELHA = ("O pacote foi montado antes da FRC assinada que vale agora e leva a anterior: monte o pacote de "
                    "novo (e assine de novo, se já tinha assinado)")
PACOTE_SEM_FRC = ("O pacote foi montado sem a FRC assinada que vale agora: monte o pacote de novo (e assine de novo, se "
                  "já tinha assinado)")
PACOTE_SEM_A_FRC_VIGENTE = (PACOTE_FRC_VELHA, PACOTE_SEM_FRC)


def frc_recusadas(conn, p: dict) -> list[str]:
    """Issue #169: obra de consorcio cuja FRC assinada anexada nao e' a da FRC vigente (ou a vigente ficou
    desatualizada). Nao se justifica: sairia ao orgao a FRC com os valores velhos."""
    _, _, e, c = _contexto(conn, p)
    if not c.get("entidade_id") or not ("notas" in e.partes or "notas" in e.soltos):
        return []
    out, valem = [], []
    for m in _medicoes(conn, p["id"]):
        a = frc.assinada(conn, m["id"])
        if a["recusa"]:
            out.append(f"{titulo(m)}: {a['recusa']}")
        elif a["controla"] and a["documento"]:
            valem.append(a["documento"]["id"])
    # Revisor adversarial na rodada 3 da PR #179: com as notas DENTRO do pacote, o pacote montado antes da assinada que
    # vale agora (a da FRC gerada de novo) leva a velha; o envio espera montar de novo (migracao 041).
    no_pacote = set(json.loads(p.get("montado_frcs") or "[]"))
    if e.carta and "notas" in e.partes and p["montado_arquivo"] and not set(valem) <= no_pacote:
        out.append(PACOTE_FRC_VELHA if no_pacote else PACOTE_SEM_FRC)
    return out


PACOTE_NOTAS_MUDARAM = ("As notas que vão ao órgão mudaram depois que o pacote foi montado: monte o pacote de novo (e "
                        "assine de novo, se já tinha assinado)")


def notas_do_pacote_mudaram(conn, p: dict) -> str | None:
    """Um PDF que saiu da selecao nao pode continuar dentro do pacote ja montado (issue #873), e a nota que entrou nela tem de
    ir: senao a tela a lista e o PDF assinado sai sem ela. Na obra propria a nota se conhece pelo numero (`chave_nf`, como
    nas cartas): outra impressao da que ja' esta' no pacote nao pede nova assinatura. No consorcio conta cada PDF, que e' o
    que a FRC escolhe. A que entrou de empresa fora do contrato pode ser engano: o motivo a nomeia e diz onde tira-la."""
    if not p.get("montado_arquivo") or p["situacao"] in ("enviado", "descartado"):
        return None
    from app import notas      # import local: notas importa medicoes, que importa este modulo
    e = _contexto(conn, p)[2]
    if not (e.carta and "notas" in e.partes):
        return None
    ids = [m["id"] for m in _medicoes(conn, p["id"])]
    agora = {d["id"] for d in _docs_nota(conn, ids) if d["tipo_doc"] != "fatura"}
    if p.get("montado_notas") is None:
        # Antes da migracao 096, qualquer PDF do historico pode estar no pacote.
        antes = {r[0] for i in ids for r in conn.execute(
            "SELECT id FROM medicao_documentos WHERE medicao_id=? AND tipo_doc IN ('nf','nfs') "
            "AND arquivo IS NOT NULL", (i,))}
    else:
        antes = set(json.loads(p["montado_notas"]))

    def numeros(docs: set[int]) -> set[str]:
        return {chave_nf(dict(d)).strip().lstrip("0") for i in docs for d in conn.execute(
            "SELECT numero_nf, nome FROM medicao_documentos WHERE id=?", (i,))}
    # a via de antes que deu lugar a outra impressao da mesma nota (`_vias_de_antes`) tambem nao pede
    sairam = {i for i in antes - agora if numeros({i}) - numeros(agora)} if not any(frc.de_consorcio(conn, i) for i in ids) \
        else antes ^ agora
    if not sairam and not numeros(agora) - numeros(antes):
        return None
    de_fora = [d["nome"] for i in ids for d in notas.documentos_de_fora(conn, i) if d["documento_id"] in agora - antes]
    return PACOTE_NOTAS_MUDARAM + (f". Antes, veja {_e_lista(de_fora)}, de empresa fora deste contrato: se entrou por engano, "
                                   "tire-o no passo Notas" if de_fora else "")


def apostilamento_mudou(conn, p: dict) -> str | None:
    """Issue #278 (revisor e gate Sol, rodadas 1 e 2 da PR #435): o pacote montado cita o termo de apostilamento de
    quando foi montado (o mapa gravado na montagem, migracao 060). Na MT-PAR e na Prefeitura:
    - montado com a frase do termo: o termo que cobre o reajuste entrou, saiu ou foi corrigido depois, monta de novo;
    - montado sem a frase (antes da 060, ou com o texto da familia sem o campo): so' monta de novo se o texto da
      familia agora tem o campo e o oficio leva reajuste. Texto da familia sem o campo nao compara nem bloqueia: o
      oficio nao muda, e assinar de novo no DocuSign nao teria motivo."""
    if not p.get("montado_arquivo") or p["situacao"] in ("enviado", "descartado"):
        return None
    familia = _orgao(conn, _contrato(conn, p["contrato_id"]))[0]
    if familia not in FAMILIAS_OFICIO_REAJUSTE:
        return None
    agora = apostilamentos(conn, familia, _medicoes(conn, p["id"]))
    gravado = json.loads(p["montado_apostilamentos"]) if p.get("montado_apostilamentos") else None
    if gravado and gravado.get("cita"):
        # issue #448 (gate Sol, rodada 1): o que vale e' a frase do oficio; termo sem numero entrando ou trocando nao
        # muda o texto e nao pede nova assinatura
        mesma = frase_do_apostilamento(gravado.get("apostilamentos") or []) == frase_do_apostilamento(agora)
        return None if mesma else APOSTILAMENTO_MUDOU
    # issue #448: reajuste sem termo (frase vazia antes e depois) nao muda o oficio; nao pede nova assinatura
    cita_agora = bool(frase_do_apostilamento(agora)) and _familia_cita_o_termo(carta.config(conn)["familias"][familia], p)
    return APOSTILAMENTO_MUDOU if cita_agora else None


def motivos_bloqueio(conn, p: dict, hoje: datetime.date) -> list[str]:
    # issue #956 (docs/adr/0002, 07/12/2026): a certidao vencida saiu daqui; vai com alerta na confirmacao
    motivos = frc_recusadas(conn, p)
    if notas_mudaram := notas_do_pacote_mudaram(conn, p):
        motivos.append(notas_mudaram)
    if certidoes_mudaram := certidoes_do_pacote_mudaram(conn, p, hoje):
        motivos.append(certidoes_mudaram)
    if sem_arquivo := certidoes_sem_arquivo(conn, p, hoje):
        motivos.append(sem_arquivo)
    if mudou := apostilamento_mudou(conn, p):
        motivos.append(mudou)
    if sem_texto := texto_nao_guardado(conn, p):
        motivos.append(sem_texto)
    # issue #996: a nota que espera o "Validar" do passo Notas (ou que diverge no valor, tomador ou municipio) nao sai
    if p["etapa"] in ETAPAS_DA_NOTA and p["situacao"] not in ("enviado", "descartado"):
        from app import notas_envio      # import local: notas_envio importa este modulo
        # issue #1014: onde o orgao junta, tambem a nota da outra metade (o par sai junto)
        motivos += [x["mensagem"] for x in notas_a_validar(conn, notas_envio.com_a_outra_metade(
            conn, _medicoes(conn, p["id"])))]
    return motivos


def _texto_montado(conn, p: dict) -> str | None:
    """Issue #448: o texto da carta (com o marcador) da montagem do pacote `montado_sha256` da linha, da auditoria;
    nunca o da montagem mais recente, que pode nao ser a do PDF lido pelo envio (gate Sol, rodada 1)."""
    if not p.get("montado_sha256"):
        return None
    r = conn.execute("SELECT depois FROM audit_log WHERE acao='protocolo.montar' AND entidade='protocolo' "
                     "AND entidade_id=? AND json_extract(depois, '$.sha256')=? ORDER BY id DESC LIMIT 1",
                     (str(p["id"]), p["montado_sha256"])).fetchone()
    return json.loads(r["depois"]).get("corpo") if r and r["depois"] else None


def data_da_carta(conn, p: dict) -> str | None:
    """Issue #1090: a data (ISO) que a pessoa informou na ultima montagem (a de um envio que ja' aconteceu), para montar de
    novo nao a perder; None quando a carta saiu com a data do dia: montada de novo, sai com a de hoje e o fiscal de hoje."""
    montagem = _montagem(conn, p)
    return montagem[1].isoformat() if montagem and montagem[2] else None


# Issue #448 (revisor e gate Sol, rodada 1): o pacote montado antes desta versao nao guardou o texto da carta; enviado
# assim, o "Texto da carta" ficaria vazio para sempre. Montar de novo guarda o texto.
TEXTO_NAO_GUARDADO = ("O texto da carta deste pacote não ficou guardado (montado antes da versão de 07/11/2026): "
                      "monte o pacote de novo (e assine de novo, se já tinha assinado)")


def texto_nao_guardado(conn, p: dict) -> str | None:
    if not p.get("montado_arquivo") or p["situacao"] in ("enviado", "descartado") or p.get("corpo_carta"):
        return None
    if not _contexto(conn, p)[2].carta or _texto_montado(conn, p) is not None:
        return None
    return TEXTO_NAO_GUARDADO


# Issue #448: os motivos que montar o pacote de novo resolve (a FRC vigente, o termo de agora e o texto guardado)
# Issue #873: e as notas de agora
# Issue #956: e as certidoes escolhidas de agora
MOTIVOS_DE_MONTAR_DE_NOVO = (*PACOTE_SEM_A_FRC_VIGENTE, PACOTE_NOTAS_MUDARAM, APOSTILAMENTO_MUDOU, TEXTO_NAO_GUARDADO,
                             CERTIDOES_MUDARAM, CERTIDAO_FORA_DO_PACOTE)


def bloqueio(conn, p: dict, hoje: datetime.date) -> str | None:
    return " · ".join(motivos_bloqueio(conn, p, hoje)) or None


def detalhe(conn, protocolo_id: int, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, protocolo_id)
    c = _contrato(conn, p["contrato_id"])
    familia, _, _ = _orgao(conn, c)
    e = _etapa(familia, p["etapa"])
    # A6 (mapa de 2026-09-28): quando o protocolo foi enviado e quem enviou (o dono do envio no Outlook).
    envio = conn.execute("SELECT e.enviado_em, u.nome FROM envios e LEFT JOIN usuarios u ON u.id=e.usuario_id "
                         "WHERE e.id=?", (p["envio_id"],)).fetchone() if p["envio_id"] else None
    return {**p, "familia": familia, "etapa_rotulo": e.rotulo, "tem_carta": e.carta,
            "medicoes": [{**m, "titulo": titulo(m)} for m in _medicoes(conn, protocolo_id)],
            "pecas": _pecas(conn, protocolo_id),
            # issue #956: a conferencia do assinado como a tela a le (conferindo | terminou | nao_terminou)
            "conferencia": conferencia_cartas.ler(p["conferencia"]) if p["assinado_arquivo"] else None,
            "oficios": oficios_previstos(conn, p) if e.carta else [],
            "pendencias": pendencias(conn, p, hoje),
            "nome_arquivo": nome_arquivo(conn, p) if p["montado_arquivo"] else None,
            "enviado_em": envio["enviado_em"] if envio else None, "enviado_por": envio["nome"] if envio else None,
            "siga": siga.do_protocolo(conn, protocolo_id, hoje)}      # issue #328


def listar(conn, contrato_id: int, medicao_id: int | None = None) -> dict:
    """Os envios da obra, do mais novo ao mais antigo, e o que a tela precisa para criar outro. Com `medicao_id`, so' os
    que levam a medicao ou a outra metade dela (`medicoes.outra_metade`), os que a pagina de uma medicao mostra: quase
    todo o custo desta leitura e' conferir cada envio (notas, FRC, certidoes, apostilamento)."""
    c = _contrato(conn, contrato_id)
    familia, regras, _ = _orgao(conn, c)
    ms = [dict(r) for r in conn.execute(
        "SELECT * FROM medicoes WHERE contrato_id=? AND estado NOT IN ('cancelada','desistida','recebida','prevista') "
        "ORDER BY numero DESC, tipo", (contrato_id,))]
    dela, args = "", [contrato_id]
    if medicao_id is not None:
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        par = medicoes.outra_metade(conn, m) if m else None
        dela = "AND id IN (SELECT protocolo_id FROM protocolo_medicoes WHERE medicao_id IN (?,?)) "
        args += [medicao_id, par["id"] if par else medicao_id]
    ids = [r[0] for r in conn.execute("SELECT id FROM protocolos WHERE contrato_id=? AND situacao<>'descartado' "
                                      f"{dela}ORDER BY id DESC", args)]
    no_oficio = tipos_no_oficio(familia, regras, c)
    return {"familia": familia,
            "etapas": [{"chave": e.chave, "rotulo": e.rotulo, "carta": e.carta} for e in FAMILIAS[familia]],
            # no_oficio (issue #462): a marca efetiva (com a excecao do contrato); a tela so' a usa na etapa `medicao`
            "pecas": [{**x, "no_oficio": x["tipo"] in no_oficio} for x in _config_pecas(regras)],
            "medicoes": [{**m, "titulo": titulo(m)} for m in ms],
            "protocolos": [detalhe(conn, i) for i in ids]}


# --- assinado, previa, envio -----------------------------------------------------------------------

ASSINADO_SEM_TEXTO = ("O assinado não tem texto para conferir a FRC do pacote: anexe o PDF que o DocuSign entrega, "
                      "não uma digitalização")


def _recusar_frc_fora_do_assinado(conn, p: dict, paginas: list[str]) -> None:
    """Revisor adversarial na rodada 4 da PR #179: com as notas DENTRO do pacote, o assinado tem que trazer a FRC
    vigente de cada medicao (numero, valores e notas, como em frc.para_assinar) numa pagina da FRC (as notas e a carta
    repetem numeros e valores). A conferencia por semelhanca de pagina (assinatura.conferir) deixa passar o assinado
    do pacote anterior, que so' difere nos numeros da FRC. O pacote que ja' nao leva a assinada que vale pede montar
    de novo antes de tudo (assinar o mesmo pacote de novo nao resolve)."""
    _, _, e, c = _contexto(conn, p)
    if not (e.carta and "notas" in e.partes and c.get("entidade_id")):
        return
    if velho := [r for r in frc_recusadas(conn, p) if r in PACOTE_SEM_A_FRC_VIGENTE]:
        raise ValueError(velho[0])
    paginas_frc = assinatura.paginas_com(paginas, "FATURA DE RECEBIMENTO DE CONSÓRCIO")
    for m in _medicoes(conn, p["id"]):
        a = frc.assinada(conn, m["id"])
        vig = frc._vigente(conn, m["id"]) if a["controla"] and a["documento"] else None
        if vig is None or any(frc.no_texto(t, vig) for t in paginas_frc):
            continue
        if not any((t or "").strip() for t in paginas):
            raise ValueError(ASSINADO_SEM_TEXTO)
        raise ValueError(f"O assinado não traz a FRC nº {vig['numero']} vigente da {titulo(m)} (número, notas ou "
                         "valores não batem): assine no DocuSign o pacote montado agora e anexe o assinado dele")


_TERMO_NO_TEXTO = "TERMODEAPOSTILAMENTO"
ASSINADO_SEM_O_TERMO = ("O assinado não traz o termo de apostilamento do pacote montado agora (é o de uma montagem "
                        "anterior): assine no DocuSign o pacote montado agora e anexe o assinado dele")


def _linhas_da_borda(t: str) -> tuple[list[str], set[int]]:
    """As linhas da pagina e os indices das 4 primeiras e 4 ultimas com texto (sem contar o carimbo do DocuSign)."""
    ls = (t or "").split("\n")
    com = [i for i, x in enumerate(ls) if x.strip() and not assinatura._ENVELOPE.search(x)]
    return ls, set(com[:4] + com[-4:])


def _bordas_repetidas(montado: list[str]) -> set[str]:
    """Pacote montado antes do timbre gravado (gate Sol da PR #549): as linhas do topo e do pe' que se repetem em
    mais de uma pagina do montado sao o papel timbrado impresso na montagem, mesmo que o cadastro tenha mudado."""
    vistas: dict[str, int] = {}
    for t in montado:
        ls, borda = _linhas_da_borda(t)
        for x in {ls[i].strip() for i in borda}:
            vistas[x] = vistas.get(x, 0) + 1
    # linha que fala do termo nunca e' timbre: a contagem do termo e a frase ficam intactas (gate Sol, rodada 2)
    return {x for x, n in vistas.items()
            if n > 1 and len(assinatura._plano(x)) >= 8 and "APOSTIL" not in assinatura._plano(x)}


def _sem_bordas(t: str, bordas: set[str]) -> str:
    """Tira as bordas so' como linha inteira no topo e no pe' da pagina, nunca do meio do texto (revisor, rodada 2 da
    PR #549: "Competência 09/2026" repetido no cabecalho de um anexo nao pode sair da frase do termo)."""
    ls, borda = _linhas_da_borda(t)
    return "\n".join("" if i in borda and x.strip() in bordas else x for i, x in enumerate(ls))


def _plano_sem_timbre(conn, p: dict, paginas: list[str], montado: list[str] | None = None) -> str:
    """O texto plano da conferencia (sem acento, espaco, pontuacao e carimbo do DocuSign) de todas as paginas juntas,
    sem o cabecalho e o rodape do papel timbrado que o fpdf repete em toda pagina da carta: a frase partida na quebra
    de pagina volta a ficar inteira (gate Sol, rodada extra de 07/11/2026). Issue #519: sem o texto da assinatura do
    DocuSign ("DocuSigned by:", nome e codigo) e com o timbre da montagem (gravado com o mapa do termo): o emitente
    trocado no cadastro depois de montar nao deixa o timbre velho no meio da frase. Montado antes disso, o de agora."""
    gravado = json.loads(p["montado_apostilamentos"]) if p.get("montado_apostilamentos") else None
    timbre, bordas = (gravado or {}).get("timbre"), set()
    if timbre is None:
        c = _contrato(conn, p["contrato_id"])
        timbre = carta.textos_do_timbre(carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {})
        bordas = _bordas_repetidas(montado if montado is not None else paginas)
    fixos = sorted({f for x in timbre if (f := assinatura._plano(x))}, key=len, reverse=True)
    out = []
    for t in paginas:
        # o bloco do DocuSign sai antes: a janela do topo e do pe' e' contada sem ele (revisor, rodada 3)
        plano = assinatura._plano(_sem_bordas(assinatura.sem_bloco_de_assinatura(t), bordas))
        for f in fixos:
            plano = plano.replace(f, "")
        out.append(plano)
    return "".join(out)


def _recusar_termo_fora_do_assinado(conn, p: dict, montado: list[str], assinado: list[str]) -> None:
    """Rodada extra da PR #435 (revisor e gate Sol, rodada 3): na MT-PAR e na Prefeitura o oficio de reajuste cita o
    termo de apostilamento; o assinado do pacote anterior (termo velho, ou sem termo) passa pela semelhanca de 90% da
    conferencia, que so' avisa. Como na FRC (`_recusar_frc_fora_do_assinado`), o assinado tem que trazer a frase do
    termo que o pacote montado por ultimo cita (o mapa gravado na montagem: cada competencia e cada numero), com o
    texto em volta, e nenhuma citacao do termo a mais. So' as paginas do pacote contam: o certificado do DocuSign
    repete o assunto do envelope."""
    familia = _orgao(conn, _contrato(conn, p["contrato_id"]))[0]
    if familia not in FAMILIAS_OFICIO_REAJUSTE:
        return
    m_plano = _plano_sem_timbre(conn, p, montado)
    a_plano = _plano_sem_timbre(conn, p, assinado[:len(montado)], montado)
    gravado = json.loads(p["montado_apostilamentos"]) if p.get("montado_apostilamentos") else None
    frase = assinatura._plano(frase_do_apostilamento(gravado["apostilamentos"])) \
        if gravado and gravado.get("cita") else ""
    if frase:
        i = m_plano.find(frase)
        trecho = m_plano[max(0, i - 30):i + len(frase) + 30] if i >= 0 else frase
        if trecho not in a_plano:
            raise ValueError(ASSINADO_SEM_O_TERMO)
    if m_plano.count(_TERMO_NO_TEXTO) != a_plano.count(_TERMO_NO_TEXTO):
        raise ValueError(ASSINADO_SEM_O_TERMO)


def _recusar_nota_retirada(conn, p, assinado: list[str] | bytes) -> None:
    """Uma nova montagem nao impede que volte o PDF assinado da anterior.
    Recusar apenas a pagina identificavel de uma nota excluida do pacote
    atual. A avaliacao geral da assinatura continua em segundo plano."""
    if not p.get("montado_notas"):
        return
    atuais = set(json.loads(p["montado_notas"]))
    ids = [m["id"] for m in _medicoes(conn, p["id"])]
    # a nota tirada do passo Notas (`notas.tirar_documento_de_fora`) segue na medicao como documento do orgao, com o numero
    retiradas = [d for mid in ids for d in conn.execute(
        "SELECT id, arquivo FROM medicao_documentos WHERE medicao_id=? AND (tipo_doc IN ('nf','nfs') "
        "OR (tipo_doc='evidencia_orgao' AND numero_nf IS NOT NULL)) AND arquivo IS NOT NULL", (mid,)) if d["id"] not in atuais]
    if not retiradas:
        return

    def paginas(textos):
        return {assinatura._plano(assinatura.sem_bloco_de_assinatura(t)) for t in textos} - {""}

    if isinstance(assinado, bytes):
        assinado = assinatura.textos(assinado)
    diferentes = paginas(assinado) - paginas(assinatura.textos(_bytes(p["montado_arquivo"])))
    if not diferentes:
        return
    for doc in retiradas:
        try:
            antigas = paginas(assinatura.textos(_bytes(doc["arquivo"])))
        except (OSError, ValueError, leitura_pdf.TextoInadequado):
            continue
        if antigas & diferentes:
            raise ValueError("O assinado contém uma nota retirada do pacote. Anexe o assinado da montagem atual.")


# O numero, a peca ou a nota mudou depois da montagem: a carta que foi assinar e' a de antes, e o assinado dela nao entra.
CARTA_MUDOU = "A carta mudou depois de baixada: monte de novo e assine a de agora"
NUMERO_MUDOU = "O nº do ofício foi trocado enquanto a carta era montada: monte de novo, com o nº de agora"


def _exigir_montada(p: dict) -> None:
    if p["situacao"] not in ("montado", "assinado") or not p["montado_arquivo"]:
        raise ValueError(CARTA_MUDOU if p["montado_em"] else "Monte o pacote antes de anexar o assinado")


def remover_assinado(conn, usuario_id: int, protocolo_id: int, sha256: str) -> int:
    """A carta montada continua valendo. O evento guarda o PDF que a pessoa viu, mesmo depois de outra assinatura."""
    with db.mutacao(conn):
        p = _linha(conn, protocolo_id)
        _editavel(p, conn)
        if p["situacao"] != "assinado" or not p["assinado_arquivo"] or sha256 != p["assinado_sha256"]:
            raise ValueError("A carta assinada mudou. Confira o envio antes de remover.")
        _exigir_montada(p)
        antes = {k: p[k] for k in ("assinado_arquivo", "assinado_sha256", "assinado_em", "conferencia", "montado_sha256")}
        conn.execute("UPDATE protocolos SET situacao='montado', assinado_arquivo=NULL, assinado_sha256=NULL, "
                     "assinado_em=NULL, conferencia=NULL WHERE id=?", (protocolo_id,))
        auditoria.registrar(conn, usuario_id, "protocolo.assinado_removido", "protocolo", protocolo_id, antes,
                            {"situacao": "montado"})
        return conn.execute("SELECT last_insert_rowid()").fetchone()[0]


def assinado_removido(conn, protocolo_id: int, remocao_id: int, usuario: dict | None = None) -> dict:
    """Sem usuario, consulta do historico. Para desfazer, so' a ultima remocao, na mesma montagem."""
    from app import desfazer
    ev = conn.execute("SELECT usuario_id, criado_em, antes FROM audit_log WHERE id=? AND entidade='protocolo' "
                      "AND entidade_id=? AND acao='protocolo.assinado_removido'", (remocao_id, str(protocolo_id))).fetchone()
    if ev is None:
        raise LookupError("Carta removida não encontrada")
    if usuario is not None:
        desfazer.conferir(usuario, ev["usuario_id"], ev["criado_em"], desfazer.SO_QUEM_REMOVEU)
        if conn.execute("SELECT 1 FROM audit_log WHERE entidade='protocolo' AND entidade_id=? AND id>? "
                        "AND acao IN ('protocolo.assinado', 'protocolo.montar', 'protocolo.assinado_removido')",
                        (str(protocolo_id), remocao_id)).fetchone():
            raise desfazer.NaoDesfaz("A carta mudou depois da remoção. Confira o envio.")
    return json.loads(ev["antes"])


def restaurar_assinado(conn, usuario: dict, protocolo_id: int, remocao_id: int) -> None:
    antes = assinado_removido(conn, protocolo_id, remocao_id, usuario)
    pdf = _bytes(antes["assinado_arquivo"])
    if arquivos.sha_de(pdf) != antes["assinado_sha256"]:
        raise ValueError("O PDF guardado não confere com a carta removida.")
    # Mesmas recusas de um anexo novo, inclusive se a FRC ou as notas mudaram, e outra rodada de conferencia.
    receber_assinado(conn, usuario["id"], protocolo_id, pdf, restaurar=(usuario, remocao_id))


def receber_assinado(conn, usuario_id: int, protocolo_id: int, pdf: bytes, *,
                     restaurar: tuple[dict, int] | None = None) -> dict:
    """O pacote montado de volta do DocuSign. Recusa na hora so' o que nao pode sair (a FRC e o termo de
    apostilamento de outra montagem, o pacote de notas de antes). A conferencia do assinado (paginas, carimbo e a
    assinatura em cada ancora da diretoria) roda em segundo plano depois do commit (issue #956, P20): o envio nao
    espera por ela, e a janela de confirmacao lista o que ela apontou. Trocar o assinado e' anexar de novo."""
    p = _linha(conn, protocolo_id)
    _editavel(p, conn)
    _exigir_montada(p)
    assinado = assinatura.textos(pdf)
    _recusar_frc_fora_do_assinado(conn, p, assinado)         # antes de ler o montado: a recusa barata primeiro
    _recusar_nota_retirada(conn, p, assinado)
    if velho := notas_do_pacote_mudaram(conn, p):            # issue #873: assinar o pacote de antes nao resolve
        raise ValueError(velho)
    if _contexto(conn, p)[0] in FAMILIAS_OFICIO_REAJUSTE:    # so' o oficio que cita o termo le o montado aqui
        montado = assinatura.textos(_bytes(p["montado_arquivo"]))
        _recusar_termo_fora_do_assinado(conn, p, montado, assinado)     # o lock confere o mesmo montado (sha256)
    rel, sha = arquivos.gravar_bytes("protocolos", pdf, "pdf")
    with db.mutacao(conn):
        # rodada 5 da PR #179: de novo sob o lock; a FRC gerada de novo ou o pacote montado de novo no meio recusa
        agora = _linha(conn, protocolo_id)
        _editavel(agora, conn)
        _exigir_montada(agora)
        if restaurar:
            usuario, remocao_id = restaurar
            antes = assinado_removido(conn, protocolo_id, remocao_id, usuario)
            if agora["situacao"] != "montado" or agora["montado_sha256"] != antes["montado_sha256"]:
                raise ValueError("A carta mudou depois da remoção. Confira o envio.")
        if agora["montado_sha256"] != p["montado_sha256"]:
            raise ValueError("O pacote foi montado de novo enquanto o assinado era conferido: anexe o assinado do "
                             "pacote de agora")
        _recusar_frc_fora_do_assinado(conn, agora, assinado)
        if velho := notas_do_pacote_mudaram(conn, agora):
            raise ValueError(velho)
        marca, rodada = conferencia_cartas.marca(usuario_id)
        conn.execute("UPDATE protocolos SET assinado_arquivo=?, assinado_sha256=?, assinado_em=datetime('now'), "
                     "conferencia=?, situacao='assinado' WHERE id=?", (rel, sha, marca, protocolo_id))
        auditoria.registrar(conn, usuario_id, "protocolo.assinado", "protocolo", protocolo_id,
                            {"sha256": agora["assinado_sha256"]} if agora["assinado_sha256"] else None,
                            {"sha256": sha, **({"remocao_auditoria_id": remocao_id} if restaurar else {})})
    conferencia_cartas.disparar(protocolo_id, rodada, conferencia_cartas.PROTOCOLO)
    return detalhe(conn, protocolo_id)


def conferir_de_novo(conn, usuario_id: int, protocolo_id: int) -> dict:
    """"Tentar novamente" (issue #956, P20): so' quando a conferencia do assinado nao terminou, no protocolo que ainda
    se edita. A que terminou nao roda de novo: para conferir outro arquivo, troca-se o assinado."""
    with db.mutacao(conn):
        p = _linha(conn, protocolo_id)
        _editavel(p, conn)
        rodada = conferencia_cartas.tentar_de_novo(conn, usuario_id, None, protocolo_id, conferencia_cartas.PROTOCOLO)
    conferencia_cartas.disparar(protocolo_id, rodada, conferencia_cartas.PROTOCOLO)
    return detalhe(conn, protocolo_id)


def _contexto(conn, p: dict) -> tuple[str, dict, Etapa, dict]:
    c = _contrato(conn, p["contrato_id"])
    familia, regras, _ = _orgao(conn, c)
    return familia, regras, _etapa(familia, p["etapa"]), c


def _anexos_rotulados(conn, p: dict, hoje: datetime.date) -> list[tuple[str, bytes, str]]:
    """(nome, bytes, origem): 'pacote', 'planilha', 'pecas', 'nota', 'frc', 'certidoes', 'cno', 'regularidade'."""
    _, regras, e, c = _contexto(conn, p)
    out = []
    if e.carta and (p["assinado_arquivo"] or p["montado_arquivo"]):
        pacote = _bytes(p["assinado_arquivo"] or p["montado_arquivo"])
        if p["assinado_arquivo"] and "notas" in e.partes:
            _recusar_nota_retirada(conn, p, pacote)
        out.append((nome_arquivo(conn, p), pacote, "pacote"))
    pecas = _pecas(conn, p["id"])
    tipos_soltos = {x["tipo"] for x in _config_pecas(regras) if x["solto"]}
    ex = None
    for solto in e.soltos:
        if solto == "planilha":
            out += [(x["nome"], _bytes(x["arquivo"]), "planilha") for x in pecas if x["tipo"] == "planilha"]
        elif solto == "pecas_soltas":       # sem carta (nota SINFRA) toda peca anexada vai solta
            out += [(x["nome"], _bytes(x["arquivo"]), "pecas") for x in pecas
                    if x["tipo"] != ANEXO and (x["tipo"] in tipos_soltos or not e.carta)]
        elif solto == "notas":
            docs = _docs_nota(conn, [m["id"] for m in _medicoes(conn, p["id"])])
            out += [(d["nome"], _bytes(d["arquivo"]), "frc" if d["tipo_doc"] == "fatura" else "nota") for d in docs]
        elif solto == "certidoes_zip":
            # issue #956: so' as escolhidas, um ZIP por empresa; a vencida escolhida vai (alerta na confirmacao). A de PDF
            # fora da pasta nao entra: a previa abre, e o envio recusa (`certidoes_sem_arquivo`, no bloqueio)
            vao = [x for x in _oferecidas_hoje(conn, p, hoje) if x["marcada"] and not x["sem_arquivo"]]
            for eid in dict.fromkeys(x["entidade_id"] for x in vao):
                out.append((*documentos.zip_certidoes(conn, eid, [x["certidao_id"] for x in vao
                                                                  if x["entidade_id"] == eid], hoje.isoformat()),
                            "certidoes"))
        elif solto == "cno" and c.get("cno_arquivo"):
            out.append((f"CNO - {_obra(c)}.pdf", _bytes(c["cno_arquivo"]), "cno"))
        elif solto == "regularidade":
            ex = ex or documentos.exigidos(conn, p["contrato_id"], p["natureza"])
            r = documentos.regularidade_vigente(conn, ex["regularidade"]) if ex["regularidade"] else None
            if r:           # D4 (09/10/2026): "Regularidade mensal - Lotufo - 07-2026.pdf"
                ent = conn.execute("SELECT nome, nome_curto FROM entidades WHERE id=?", (r["entidade_id"],)).fetchone()
                nome = f"Regularidade mensal - {ent['nome_curto'] or ent['nome']} - " \
                       f"{r['competencia'][5:7]}-{r['competencia'][:4]}.pdf"
                out.append((nome, _bytes(r["arquivo"]), "regularidade"))
    out += [(x["nome"], _bytes(x["arquivo"]), "anexo") for x in pecas if x["tipo"] == ANEXO]
    return out


def _e_lista(itens: list[str]) -> str:
    return itens[0] if len(itens) == 1 else ", ".join(itens[:-1]) + " e " + itens[-1]


def lista_anexos(conn, ps: list[dict], anexos: list[tuple[str, bytes, str]]) -> str:
    """D2 (09/10/2026): "notas fiscais, certidões de regularidade e regularidade mensal" -- so' o que vai."""
    _, regras, e, _ = _contexto(conn, ps[0])
    origens = [o for _, _, o in anexos]
    docs = _docs_nota(conn, [m["id"] for p in ps for m in _medicoes(conn, p["id"])]) \
        if ("notas" in e.partes and "pacote" in origens) or "nota" in origens or "frc" in origens else []
    n_nf = len({chave_nf(d) for d in docs if d["tipo_doc"] != "fatura"})      # a NF, nao o PDF
    n_frc = sum(d["tipo_doc"] == "fatura" for d in docs)
    cartas = sum(len(oficios_previstos(conn, p)) for p in ps) if "pacote" in origens else 0
    itens = ["ofícios" if cartas > 1 else "ofício"] if "pacote" in origens else []     # issue #956: carta por NF
    if n_nf:
        itens.append("nota fiscal" if n_nf == 1 else "notas fiscais")
    if n_frc:
        itens.append("fatura de recebimento de consórcio" if n_frc == 1 else "faturas de recebimento de consórcio")
    # issue #956: o pacote sem nenhuma certidao escolhida nao fala delas
    if "certidoes" in origens or ("certidoes" in e.partes and "pacote" in origens
                                  and any(certidoes_que_vao(conn, p, tempo.hoje_local()) for p in ps)):
        itens.append("certidões" if n_frc else "certidões de regularidade")
    if "regularidade" in origens:
        itens.append("regularidade mensal")
    if "pecas" in origens:
        if e.carta:
            rotulos = {x["tipo"]: x["rotulo"] for x in _config_pecas(regras)}
            tipos = {x["tipo"] for p in ps for x in _pecas(conn, p["id"])}
            itens += [rotulos[t][:1].lower() + rotulos[t][1:] for t in rotulos if t in tipos and t != "planilha"]
        else:
            itens.append("relatórios assinados")
    if "planilha" in origens:
        itens.append("planilha editável")
    if "anexo" in origens:
        itens.append("documento complementar" if origens.count("anexo") == 1 else "documentos complementares")
    return _e_lista(itens) if itens else "arquivos"


def _destinatarios(conn, regras: dict, e: Etapa, c: dict, hoje: datetime.date) -> tuple[list, list]:
    chave = "protocolo_assinados_para" if e.chave == "nota" and regras.get("protocolo_assinados_para") \
        else "protocolo_para"
    para = [str(x).lower() for x in (regras.get(chave) or [])]
    # copia do orgao + a da obra (engenheiro da obra, 14/10/2026), sem repetir quem ja' esta' no Para
    copia = [str(x).lower() for x in (regras.get("protocolo_copia") or [])]
    copia = list(dict.fromkeys(copia + json.loads(c.get("copia_extras") or "[]")))
    if chave == "protocolo_assinados_para":     # nota da SINFRA (SUEF I/II, SUPU): so' o protocolo, sem fiscal
        return para, [x for x in copia if x not in para]
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    if f and f["email"] and f["email"] not in para:      # fiscal sem e-mail cadastrado e' so' A/C da carta
        para.append(f["email"])
    para += [x for x in json.loads(c.get("destinatarios_extras") or "[]") if x not in para]
    return para, [x for x in copia if x not in para]


def _pendencias_envio(conn, ps: list[dict], hoje: datetime.date) -> list[dict]:
    """As pendencias de um e-mail com estes protocolos (sem a do tamanho, que a previa soma a parte)."""
    # S1: a irma que esta' noutro protocolo DESTE MESMO e-mail ja' vai junto -- nao e' pendencia.
    juntas = {m["id"] for x in ps for m in _medicoes(conn, x["id"])}
    return [{"protocolo_id": x["id"], **q} for x in ps for q in pendencias(conn, x, hoje)
            if not (q["codigo"] == "irma_fora" and q["medicao_id"] in juntas)] + [
        {"protocolo_id": None, **q} for q in destinatarios.fiscal_sem_email(conn, *_do_cadastro(conn, ps[0], hoje))]


def _do_cadastro(conn, p: dict, hoje: datetime.date) -> tuple:
    """O que `destinatarios.com_o_ultimo` le para o e-mail deste protocolo: a sugestao do cadastro e os envios da etapa."""
    _, regras, e, c = _contexto(conn, p)
    return (_destinatarios(conn, regras, e, c, hoje), destinatarios.do_protocolo(conn, p["contrato_id"], p["etapa"]),
            p["contrato_id"], hoje)


def _conferir_confirmacao(pend: list[dict], confirmadas: list[str] | None, acao: str = "o envio") -> None:
    """Issue #213: a lista confirmada no aviso tem de ser a de agora (os mesmos itens, em qualquer ordem). Nada
    faltando agora passa, mesmo com uma confirmacao antiga: nao ha' o que confirmar (code-review da PR).
    `acao` (issue #230): o que a confirmacao libera, no texto da recusa ("o registro do envio", no registro por fora)."""
    faltam = [x["mensagem"] for x in pend]
    if not faltam or sorted(confirmadas or []) == sorted(faltam):
        return
    if not confirmadas:
        raise ConfirmarPendencias("ATENÇÃO: falta documento neste envio (" + "; ".join(faltam) + "). Confirme para "
                                  f"continuar com {acao}", pend)
    raise ConfirmarPendencias("A lista do que falta mudou depois da sua confirmação: confira e confirme de novo",
                              pend)


def exige_justificativa(pend: list[dict]) -> bool:
    """Issue #278: reajuste sem apostilamento que cubra a competencia so' sai com justificativa escrita. A nota
    divergente do espelho deixou de pedir motivo (issue #996): ela espera o "Validar" do passo Notas."""
    return any(x["codigo"] == SEM_APOSTILAMENTO for x in pend)


def _conferir_justificativa(pend: list[dict], justificativa: str | None) -> None:
    """Issue #278: o motivo escrito do reajuste sem apostilamento. O que falta e a certidao vencida nao pedem motivo
    (issue #956): a confirmacao da lista basta."""
    if not exige_justificativa(pend) or len((justificativa or "").strip()) >= MIN_JUSTIFICATIVA:
        return
    raise ValueError(JUSTIFICATIVA_SEM_APOSTILAMENTO)


def previa_envio(conn, protocolo_ids: list[int], remetente: str | None = None,
                 hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    ps = [_linha(conn, i) for i in protocolo_ids]
    if not ps:
        raise ValueError("Escolha ao menos um protocolo")
    familia, regras, e, c = _contexto(conn, ps[0])
    if any((x["contrato_id"], x["etapa"]) != (ps[0]["contrato_id"], ps[0]["etapa"]) for x in ps):
        raise ValueError("Só protocolos do mesmo contrato e da mesma etapa vão no mesmo e-mail")
    if len(ps) > 1 and not junta_naturezas(regras, _orgao(conn, c)[2], e):
        raise ValueError("Nesta família cada protocolo vai no seu e-mail")
    textos = carta.config(conn)["familias"][familia]
    todas = [m for x in ps for m in _medicoes(conn, x["id"])]
    campos = _campos(conn, ps[0], c, familia, regras, todas, frase_do_apostilamento(apostilamentos(conn, familia, todas)))
    # issue #956 (P39): as cartas por NF vao no mesmo e-mail; o assunto e o texto citam todos os numeros
    numeros = [x["numero_oficio"] for p in ps for x in oficios_previstos(conn, p)]
    if len(numeros) > 1:
        campos.update(oficio=_e_lista(numeros), oficio_barra=_e_lista([oficios.na_carta(n) for n in numeros]))
    k_assunto, k_corpo = ("nota_email_assunto", "nota_email_corpo") if e.chave == "nota" else \
        ("email_assunto", "email_corpo")
    # #993 (P37): com envio anterior do contrato nesta etapa, o Para e o Cc dele (mais o que o cadastro tem de novo)
    para, copia = destinatarios.com_o_ultimo(conn, *_do_cadastro(conn, ps[0], hoje))
    para, copia = destinatarios.sem_os_devolvidos(conn, ps[0]["contrato_id"], para, copia)
    if remetente:       # o e-mail de login e a conta do Outlook (podem ser diferentes: o dono)
        fora = {remetente.lower()} | correio.contas_do_usuario(conn, remetente)
        copia = [x for x in copia if x.lower() not in fora]
    anexos = [a for x in ps for a in _anexos_rotulados(conn, x, hoje)]
    campos["lista_anexos"] = lista_anexos(conn, ps, anexos)
    total = sum(len(b) for _, b, _ in anexos)
    bloqueios = [b for x in ps if (b := bloqueio(conn, x, hoje))]
    pend = _pendencias_envio(conn, ps, hoje)
    if total > correio.MAX_TOTAL:
        pend.append({"protocolo_id": None, "codigo": "tamanho",
                     "mensagem": f"Anexos somam {total // (1024 * 1024)} MB, acima do limite do e-mail "
                                 f"({correio.MAX_TOTAL // (1024 * 1024)} MB): troque o maior anexo por um link "
                                 f"do OneDrive em Documentos complementares, ou envie um protocolo por e-mail"})
    corpo = carta.preencher(textos.get(k_corpo, ""), campos).strip()
    por_link = [x for p in ps for x in links(conn, p["id"])]
    if por_link:        # antes da assinatura ("Atenciosamente,"), como o Outlook poe o link do OneDrive
        bloco = _bloco_dos_links(por_link)
        partes = corpo.rsplit("\n\n", 1)
        corpo = f"{partes[0]}\n\n{bloco}\n\n{partes[1]}" if len(partes) == 2 else f"{corpo}\n\n{bloco}"
    return {"para": para, "copia": copia, "assunto": carta.preencher(textos.get(k_assunto, ""), campos),
            "corpo": corpo, "links": por_link,
            "anexos": [{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest(), "origem": o}
                       for n, b, o in anexos], "total": total,
            "limite": correio.MAX_TOTAL, "pendencias": pend, "exige_justificativa": exige_justificativa(pend),
            # issue #956: as certidoes escolhidas de cada protocolo, que o envio confere (`certidoes_previa`)
            "certidoes": sorted(k for x in ps for k in marcadas(conn, x, hoje)),
            "bloqueio": " · ".join(dict.fromkeys(bloqueios)) or None}


_URL = re.compile(r"https://[^\s<>\"]+")


def _html(corpo: str) -> str:
    if html_email.eh_html(corpo):           # corpo formatado no editor (issue #191): so' a lista fechada passa
        return html_email.sanitizar(corpo, links=True)
    # link (OneDrive) clicavel: o texto ja' escapado so' tem &amp; no lugar de &, que o href aceita
    def par(texto: str) -> str:
        t = escape(texto)
        return _URL.sub(lambda m: f'<a href="{m.group(0)}">{m.group(0)}</a>', t).replace(chr(10), "<br>")
    return "".join(f"<p>{par(p)}</p>" for p in corpo.strip().split("\n\n"))


def _bloco_dos_links(por_link: list[dict]) -> str:
    return "Arquivos por link (OneDrive):\n" + "\n".join(f"{x['nome']}: {x['url']}" for x in por_link)


def _html_com_links(corpo: str, por_link: list[dict]) -> str:
    """O corpo que sai, com todos os links do envio: o que a pessoa apagou do texto volta no bloco, antes da despedida
    (ou no fim). O link so' chega ao orgao pelo texto, e a janela de confirmacao diz que ele vai."""
    pronto = _html(corpo)
    presentes = {unescape(x) for x in re.findall(r'<a href="([^"]*)"', pronto)}
    faltam = [x for x in por_link if x["url"] not in presentes]
    if not faltam:
        return pronto
    bloco, fim = _html(_bloco_dos_links(faltam)), pronto.rfind("Atenciosamente")
    inicio = pronto.rfind("<p>", 0, fim) if fim >= 0 else -1
    if inicio >= 0 and inicio + len("<p>") == fim:                  # o texto que ninguem formatou: um <p> por paragrafo
        return pronto[:inicio] + bloco + pronto[inicio:]
    if fim >= 0 and pronto[:fim].endswith("<br>"):                  # o do editor: uma linha por <br>
        return pronto[:fim] + bloco.removeprefix("<p>").removesuffix("</p>") + "<br><br>" + pronto[fim:]
    return pronto + bloco


def _oficio_da_medicao(conn, medicao_id: int) -> str | None:
    r = conn.execute("SELECT p.numero_oficio FROM protocolo_medicoes pm JOIN protocolos p ON p.id=pm.protocolo_id "
                     "WHERE pm.medicao_id=? AND p.situacao='enviado' AND p.numero_oficio IS NOT NULL "
                     "ORDER BY p.id DESC LIMIT 1", (medicao_id,)).fetchone()
    return r[0] if r else None


# a data no nome do .zip das certidoes (`documentos.zip_certidoes`): o dia em que ele se monta, e nao o que vai dentro
_DIA_DO_ZIP = re.compile(r" - \d{4}-\d\d-\d\d(?=\.zip$)")


def _conferir_anexos(conferidos: list[dict], atuais: list[dict]) -> None:
    """Issue #10: o e-mail leva os anexos que a pessoa conferiu (nome, tamanho e conteudo, como na planilha:
    `planilha_envio._conferir_anexos`); se mudaram, recusa e diz quais. O e-mail escrito num dia sai no outro: so' a data no
    nome do .zip das certidoes muda."""
    antes, agora = (sorted((a["nome"], a["tamanho"], a["sha256"]) for a in lista) for lista in (conferidos, atuais))
    sem_o_dia = [sorted((_DIA_DO_ZIP.sub("", nome), *resto) for nome, *resto in lista) for lista in (antes, agora)]
    if sem_o_dia[0] == sem_o_dia[1]:
        return
    nomes_antes, nomes_agora = {a[0] for a in antes}, {a[0] for a in agora}
    mudou = {a[0] for a in {*antes} ^ {*agora}} & nomes_antes & nomes_agora
    quais = "; ".join(f"{rotulo}: {', '.join(sorted(nomes))}" for rotulo, nomes in (
        ("mudou", mudou), ("entrou", nomes_agora - nomes_antes), ("saiu", nomes_antes - nomes_agora)) if nomes)
    raise AnexosMudaram(f"Os anexos mudaram depois da prévia{f' ({quais})' if quais else ''}: confira de novo o "
                        "que vai no e-mail antes de enviar")


def enviar(conn, usuario: dict, protocolo_ids: list[int], para: list[str], copia: list[str], assunto: str,
           corpo: str, justificativa: str | None = None, hoje: datetime.date | None = None,
           cco: list[str] | None = None, anexos_previa: list[dict] | None = None,
           confirmadas: list[str] | None = None, certidoes_previa: list[str] | None = None,
           links_previa: list[int] | None = None, sugeridos: dict | None = None) -> int:
    """`confirmadas` (issue #213): as pendencias que a pessoa viu e confirmou. Com pendencia na previa, o envio so' sai
    com elas iguais as de agora, conferidas de novo sob o lock da reserva; a confirmacao (quem, quando, a lista) entra
    na auditoria na mesma transacao da reserva, antes do e-mail. A justificativa escrita so' e' exigida no reajuste sem
    apostilamento (a nota divergente espera o "Validar" do passo Notas, issue #996); o que falta e a certidao vencida passam com a confirmacao (issue #956).
    `certidoes_previa` (issue #956): as certidoes escolhidas que a previa mostrou; outra escolha agora recusa
    (AnexosMudaram), antes da reserva e de novo depois dela. None nao confere (a rota antiga de protocolos).
    `links_previa`: os links do OneDrive (ids) que a previa mostrou, conferidos do mesmo jeito: o que um colega tirou
    continuaria no texto escrito, e o novo ficaria de fora.
    `sugeridos`: o Para e o Cc que a previa mostrou; a sugestao que mudou depois recusa
    (`destinatarios.mudou_desde_a_previa`)."""
    hoje = hoje or tempo.hoje_local()
    ps = [_linha(conn, i) for i in protocolo_ids]
    pv = previa_envio(conn, protocolo_ids, remetente=usuario.get("email"), hoje=hoje)
    _, _, e, _ = _contexto(conn, ps[0])
    # Tudo o que recusa vem ANTES do e-mail (que nao se desfaz).
    for x in ps:
        if x["situacao"] in ("enviado", "descartado"):
            raise ValueError(f"Protocolo {x['id']} já {x['situacao']}")
        if e.carta and not x["montado_arquivo"]:
            raise ValueError("Monte o pacote antes de enviar")
        if e.carta and (sem_dado := campos_sem_dado((x["corpo_carta"] or "").replace(MARCADOR_APOSTILAMENTO, ""))):
            raise ValueError(f"A carta montada tem campo sem dado: {', '.join(sem_dado)}. Corrija o texto e monte o "
                             "pacote de novo")
        for m in _medicoes(conn, x["id"]):
            if m["estado"] in ENCERRADAS:
                raise ValueError(f"{titulo(m)} está {m['estado']}")
    if sem_dado := campos_sem_dado(assunto, corpo):
        raise ValueError(f"O e-mail tem campo sem dado: {', '.join(sem_dado)}. Corrija o texto antes de enviar")
    para = [x.strip() for x in para if x.strip()]
    if not para:
        raise ValueError("Informe ao menos um destinatário")
    if pv["total"] > correio.MAX_TOTAL:
        raise ValueError("Anexos acima do limite do e-mail: envie um protocolo por e-mail")
    if pv["bloqueio"]:
        raise Bloqueio(pv["bloqueio"])
    # Issue #10: o e-mail leva os anexos que a pessoa conferiu na previa; documento anexado ou trocado depois dela
    # (na medicao ou no protocolo) recusa o envio em vez de sair sem ser visto.
    if anexos_previa is not None:
        _conferir_anexos(anexos_previa, pv["anexos"])
    if certidoes_previa is not None and sorted(certidoes_previa) != pv["certidoes"]:
        raise AnexosMudaram(SELECAO_MUDOU)
    if links_previa is not None and sorted(links_previa) != sorted(x["id"] for x in pv["links"]):
        raise AnexosMudaram(LINKS_MUDARAM)
    if mudou := destinatarios.mudou_desde_a_previa(sugeridos, pv, para, copia):
        raise AnexosMudaram(mudou)
    justificativa = (justificativa or "").strip() or None
    _conferir_confirmacao(pv["pendencias"], confirmadas)
    _conferir_justificativa(pv["pendencias"], justificativa)      # issue #278
    # Reserva atomica antes do e-mail (A-02, 10/10/2026): dois cliques simultaneos nao mandam dois e-mails.
    # Todos os protocolos do e-mail numa transacao so': se um ja' esta' em envio, nenhum fica reservado.
    with db.mutacao(conn):
        if e.chave in ("nota", "unico"):
            # Issue #188: onde o orgao junta medicao e reajuste, a metade pronta espera a outra. Conferido aqui, sob o
            # lock da reserva, para valer em toda rota de envio (Notas a enviar e a de protocolos).
            from app import notas_envio      # import local: notas_envio importa este modulo
            for x in ps:
                for m in _medicoes(conn, x["id"]):
                    if m["estado"] == "nota_emitida":
                        notas_envio.recusar_se_espera(conn, m)
        # Issue #213: a lista do que falta, de novo sob o lock; mudou desde o aviso, recusa e pede nova confirmacao
        # A lista lida aqui e' a que vale: e' ela que vai na auditoria e na ressalva (revisor adversarial da PR #227)
        no_lock = _pendencias_envio(conn, [_linha(conn, x["id"]) for x in ps], hoje)
        _conferir_confirmacao(no_lock, confirmadas)
        _conferir_justificativa(no_lock, justificativa)
        for x in ps:            # issue #278: o pacote cita o termo de apostilamento de agora (de novo, sob o lock)
            if mudou := apostilamento_mudou(conn, _linha(conn, x["id"])):
                raise Bloqueio(mudou)
        if e.chave in ETAPAS_DA_NOTA:       # issue #996: a nota que espera o "Validar", de novo sob o lock
            from app import notas_envio      # import local; issue #1014: tambem a outra metade, onde o orgao junta
            if a_validar := notas_a_validar(conn, notas_envio.com_a_outra_metade(
                    conn, [m for x in ps for m in _medicoes(conn, x["id"])])):
                raise Bloqueio(" · ".join(x["mensagem"] for x in a_validar))
        faltam = [q["mensagem"] for q in no_lock]
        vencidas = [q["mensagem"] for q in no_lock if q["codigo"] == CERTIDAO_VENCIDA]
        for x in ps:
            # issue #448 (gate Sol, rodada 2): descartado (ou enviado) por outra aba antes do lock nao sai
            if (sit := _linha(conn, x["id"])["situacao"]) in ("enviado", "descartado"):
                raise ValueError(f"Protocolo {x['id']} já {sit}")
            for m in _medicoes(conn, x["id"]):      # cancelada por outra pessoa entre a leitura e a reserva
                if m["estado"] in ENCERRADAS:
                    raise ValueError(f"{titulo(m)} está {m['estado']}")
            envio_reserva.reservar(conn, "protocolos", x["id"], usuario["id"], x["envio_id"])
            if faltam:      # quem confirmou e quando: o usuario e o carimbo da propria linha da auditoria
                # issue #562: o motivo escrito (nota divergente, reajuste sem termo) entra junto, antes do e-mail;
                # issue #956: a certidao que vai vencida tambem a parte (`vencidas`), sem motivo pedido
                auditoria.registrar(conn, usuario["id"], "protocolo.envio_confirmado", "protocolo", x["id"], None,
                                    {"pendencias": faltam, **({"vencidas": vencidas} if vencidas else {}),
                                     **({"justificativa": justificativa} if justificativa else {})})
    try:
        # Revisor adversarial na rodada 3 da PR #179: a FRC assinada pode ter mudado entre a previa e a reserva (FRC
        # gerada de novo, outra assinada anexada). Os anexos sao lidos primeiro e a FRC conferida DEPOIS da leitura:
        # o que mudar antes dela aparece na conferencia. A recusa cai no `except` abaixo, que destrava a reserva antes
        # de qualquer e-mail.
        agora_ps = [_linha(conn, x["id"]) for x in ps]
        rotulados = [a for x in agora_ps for a in _anexos_rotulados(conn, x, hoje)]
        agora = [r for x in agora_ps for r in frc_recusadas(conn, x)]
        # issue #278 (revisor, rodada 2 da PR #435): o termo pode ter mudado entre a reserva e a leitura dos anexos
        agora += [m for x in agora_ps if (m := apostilamento_mudou(conn, x))]
        # issue #873 (segunda revisao, rodada 2): nota trocada ou anexada entre a previa e a reserva; o anexo e' o
        # PDF do pacote, que nao muda, entao a conferencia dos anexos nao a veria
        agora += [m for x in agora_ps if (m := notas_do_pacote_mudaram(conn, x))]
        # issue #956: a escolha das certidoes mudou entre a previa e a reserva (o pacote montado nao muda com ela)
        agora += [m for x in agora_ps if (m := certidoes_do_pacote_mudaram(conn, x, hoje))]
        if agora:
            raise Bloqueio(" · ".join(dict.fromkeys(agora)))
        if certidoes_previa is not None and sorted(k for x in agora_ps for k in marcadas(conn, x, hoje)) != pv["certidoes"]:
            raise AnexosMudaram(SELECAO_MUDOU)
        por_link = [k for x in agora_ps for k in links(conn, x["id"])]
        if [x["id"] for x in por_link] != [x["id"] for x in pv["links"]]:
            raise AnexosMudaram(LINKS_MUDARAM)
        corpo_html = _html_com_links(corpo, por_link)
        # issue #956: as certidoes que vao (a escolha, com o id e a validade), para a auditoria do envio
        vao = {x["id"]: certidoes_que_vao(conn, x, hoje) for x in agora_ps}
        _conferir_anexos(pv["anexos"], [{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest()}
                                        for n, b, _ in rotulados])
        anexos = [(n, b) for n, b, _ in rotulados]
        # issue #448: lido antes do e-mail, do retrato de onde saiu o PDF (o mesmo montado_sha256)
        texto_enviado = {x["id"]: _texto_montado(conn, x) for x in agora_ps}
        # docs/adr/0029: a recusa da conta Microsoft deixa o protocolo no sino ("Protocolo nao enviado") ate' ele sair
        m0 = next(iter(_medicoes(conn, ps[0]["id"])), None)
        # Issue #213: a ressalva do envio confirmado e' a propria lista do que faltava, com a justificativa (se veio)
        # antes; justificativa curta nao a substitui (revisor adversarial da PR #227: viraria o texto "pendencia
        # surgida...")
        ressalva = "; ".join(x for x in (justificativa, CONFIRMADO_COM_FALTA + "; ".join(faltam)) if x) if faltam \
            else justificativa
        marca = {"hoje": hoje.isoformat(), "marca_protocolada": bool(e.marca_protocolada), "ressalva": ressalva,
                 "justificativa": justificativa, "pendencias": pv["pendencias"], "confirmadas": faltam,
                 "textos": {str(k): v for k, v in texto_enviado.items()},
                 "certidoes": {str(k): [{c: x[c] for c in ("chave", "certidao_id", "validade", "vencida")} for x in v]
                               for k, v in vao.items()},
                 # o texto que saiu (na auditoria do envio): por ele se sabe depois qual link o orgao recebeu
                 "corpo": corpo_html}
        falha = {"chave": "protocolo:" + ",".join(str(x["id"]) for x in ps), "objeto_id": ps[0]["id"],
                 "contrato_id": ps[0]["contrato_id"], "medicao_id": m0["id"] if m0 else None}
        envio_id = correio.enviar_e_registrar(conn, usuario, "protocolo", para,
                                              [x.strip() for x in copia if x.strip()], assunto, corpo_html,
                                              anexos, cco=cco, falha=falha,
                                              reserva=("protocolos", [x["id"] for x in ps]), marca=marca)
    except correio.EnvioNaoRegistrado:
        raise                                       # o e-mail saiu: a reserva fica e segura a repeticao
    except Exception:
        for x in ps:                                # nada saiu: destrava e sobe o erro original
            envio_reserva.liberar_com_retentativa(conn, "protocolos", x["id"])
        raise
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_enviado(conn, usuario["id"], envio_id, [x["id"] for x in ps], marca)
    return envio_id


def marcar_enviado(conn, usuario_id: int, envio_id: int, protocolo_ids: list[int], marca: dict) -> None:
    """A marca final do envio, dentro da mutacao de quem chama: `enviar`, logo depois do e-mail, ou a conclusao do envio
    cuja marca falhou (`envio_reserva.liberar_manual`). `marca`: o que `enviar` montou antes do e-mail.
    O e-mail ja' saiu: nada aqui pode recusar (gate Sol do bloco 5). Certidao que venceu entre a previa e o envio, ou
    medicao encerrada por outra pessoa no meio, nao desfazem o registro do envio: a medicao que nao pode ser marcada
    fica anotada na auditoria do protocolo."""
    ressalva = marca["ressalva"]
    for pid in protocolo_ids:
        x = _linha(conn, pid)
        envio_reserva.liberar(conn, "protocolos", pid)
        # issue #448: o texto da carta que foi ao orgao fica gravado (o padrao, da auditoria da montagem)
        conn.execute("UPDATE protocolos SET envio_id=?, situacao='enviado', justificativa=?, "
                     "corpo_carta=COALESCE(corpo_carta, ?) WHERE id=?",
                     (envio_id, ressalva, marca["textos"].get(str(pid)), pid))
        nao_marcadas = []
        for m in _medicoes(conn, pid):
            conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (envio_id, m["id"]))
            if marca["marca_protocolada"]:
                oficio = x["numero_oficio"] or _oficio_da_medicao(conn, m["id"])
                # Gate Sol S6: sem pendencia na previa a justificativa e' opcional e pode ser curta; a marcacao
                # exige o minimo e, depois do e-mail, nao pode recusar -- curta vira o texto padrao.
                longa = ressalva if len(ressalva or "") >= MIN_JUSTIFICATIVA else None
                try:
                    medicoes.registrar_protocolo(conn, usuario_id, m["id"], marca["hoje"], oficio, None, "manual",
                                                 apesar_das_pendencias=True,
                                                 justificativa=longa or JUSTIFICATIVA_POS_ENVIO, protocolo_id=pid)
                    conn.execute("UPDATE medicoes SET envio_origem='sistema' WHERE id=?", (m["id"],))
                    # issue #589: o reajuste negativo absorvido foi protocolado com a execucao: o envio e' dele
                    for r in (medicoes.absorvidas(conn, m["id"]) if m["tipo"] == "execucao" else []):
                        conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)",
                                     (envio_id, r["id"]))
                        conn.execute("UPDATE medicoes SET envio_origem='sistema' WHERE id=?", (r["id"],))
                except ValueError as erro:
                    nao_marcadas.append({"medicao_id": m["id"], "motivo": str(erro)})
        certidoes = marca["certidoes"].get(str(pid))
        auditoria.registrar(conn, usuario_id, "protocolo.enviar", "protocolo", pid, None,
                            {"envio_id": envio_id, "pendencias": marca["pendencias"],
                             "justificativa": marca["justificativa"],
                             **({"certidoes": certidoes} if certidoes else {}),
                             **({"confirmadas": marca["confirmadas"]} if marca["confirmadas"] else {}),
                             **({"nao_marcadas": nao_marcadas} if nao_marcadas else {})})


def registrar_numero_orgao(conn, usuario_id: int, protocolo_id: int, numero: str,
                           comprovante: bytes | None, link_siga: str | None = None) -> None:
    p = _linha(conn, protocolo_id)
    if p["situacao"] != "enviado":
        raise ValueError("Só protocolo enviado recebe o número do órgão")
    codigo = siga.extrair_codigo(link_siga)     # issue #328: link malformado ou de outro site recusa tudo, antes do comprovante
    # A-15 (testes de quebra 10/10/2026): vazio gravava NULL e apagava o numero sem aviso. A tela nao oferece
    # apagar; vazio e' erro, e o comprovante nao e' gravado antes da recusa. Gate Sol S1: vazio COM comprovante,
    # e o numero ja' gravado, e' "anexar so' o comprovante" -- o numero fica. Issue #328: vazio so' com um link NOVO
    # (codigo diferente do ja' gravado) tambem passa, e o numero (se houver) fica como esta; o mesmo link de novo
    # nao muda nada e o vazio continua recusado.
    digitado = (numero or "").strip()
    if not digitado:
        if not comprovante and (codigo is None or codigo == siga.codigo_do_protocolo(conn, protocolo_id)):
            raise ValueError(NUMERO_ORGAO_VAZIO)
        if comprovante and not p["numero_orgao"]:
            raise ValueError("Informe o número do protocolo junto com o comprovante")
    numero = digitado or p["numero_orgao"]
    rel = arquivos.gravar_bytes("protocolos", comprovante, "pdf")[0] if comprovante else p["comprovante_arquivo"]
    with db.mutacao(conn):
        if digitado or comprovante:
            conn.execute("UPDATE protocolos SET numero_orgao=?, comprovante_arquivo=? WHERE id=?",
                         (numero, rel, protocolo_id))
            auditoria.registrar(conn, usuario_id, "protocolo.numero_orgao", "protocolo", protocolo_id,
                                {"numero_orgao": p["numero_orgao"], "comprovante": p["comprovante_arquivo"]},
                                {"numero_orgao": numero, "comprovante": rel})
        if codigo:
            siga.registrar_link_protocolo(conn, usuario_id, protocolo_id, codigo, numero)


def descartar(conn, usuario_id: int, protocolo_id: int, motivo: str) -> None:
    p = _linha(conn, protocolo_id)
    if p["situacao"] == "enviado":
        raise ValueError("Protocolo enviado não se descarta")
    if not (motivo or "").strip():
        raise ValueError("Informe o motivo")
    with db.mutacao(conn):
        # issue #448 (gate Sol, rodada 2): sob o lock, a situacao e a reserva de agora (o envio pode ter terminado)
        agora = _linha(conn, protocolo_id)
        if agora["situacao"] == "enviado":
            raise ValueError("Protocolo enviado não se descarta")
        _editavel(agora, conn)
        conn.execute("UPDATE protocolos SET situacao='descartado' WHERE id=?", (protocolo_id,))
        auditoria.registrar(conn, usuario_id, "protocolo.descartar", "protocolo", protocolo_id,
                            # issue #536: a situacao anterior e' a relida sob o lock (outra aba pode ter montado)
                            {"situacao": agora["situacao"]}, {"situacao": "descartado", "motivo": motivo.strip()})

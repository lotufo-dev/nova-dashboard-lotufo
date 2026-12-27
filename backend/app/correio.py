"""Envio de e-mail pelo Microsoft Graph, pela conta de QUEM ENVIA (spec 2026-09-21 §5.1).

Cada pessoa conecta a propria conta uma vez (codigo de dispositivo). O refresh token fica num
arquivo por usuario na pasta de segredos (`DASH_GRAPH_TOKENS_DIR`), fora do repositorio e do
banco. `Mail.ReadWrite` e' o que o Graph exige para criar o rascunho e subir anexo acima de 3 MB.

Leitura (issue #644, regra decidida em 10/11/2026): o sistema le SO' a conversa que ele mesmo enviou. A unica
consulta que lista mensagem e' a de `consulta_da_conversa`, filtrada pelo identificador da conversa gravado no
envio (`envios.conversa_id`), com o token de quem enviou. Nenhuma funcao deste modulo lista a caixa de entrada,
busca por texto ou le mensagem de outra conversa; quem decide quais conversas ler e' `respostas_orgao.py`. Dos
anexos dessas mensagens, so' o conteudo da planilha .xlsx e' baixado (`planilhas_da_mensagem`, #954): ela pode virar a
proxima versao da planilha da medicao; e, na conversa do e-mail do espelho, o PDF da nota (`pdfs_da_mensagem`, #996).
"""
import base64
import datetime
import fnmatch
import hashlib
import html
import http.client
import json
import logging
import os
import re
import secrets
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from contextlib import ExitStack, contextmanager
from pathlib import Path

from app import andamento_envio, arquivos, auditoria, db, envio_reserva, falhas_envio, graph, instalacao

log = logging.getLogger("app.correio")

ESCOPOS = "offline_access User.Read Mail.Send Mail.ReadWrite"
# Sugestao de destinatarios como no Outlook (2026-09-25): pessoas com quem a conta fala e o diretorio da
# empresa. Nenhuma das duas exige consentimento de administrador. O ENVIO continua pedindo so' ESCOPOS: quem
# conectou antes delas envia normalmente e fica com as sugestoes do cadastro ate conectar de novo.
ESCOPOS_DIRETORIO = "People.Read User.ReadBasic.All"
ESCOPOS_LOGIN = f"{ESCOPOS} {ESCOPOS_DIRETORIO}"
# Assinatura de quem envia: imagem que a pessoa sobe em Minha conta (o Graph nao le a assinatura do Outlook).
ASSINATURA_MAX = 1024 * 1024
ASSINATURA_CID = "assinatura-remetente"
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
LIMITE_SIMPLES = 3 * 1024 * 1024       # acima disto o Graph exige sessao de upload
BLOCO = 3_276_800                      # multiplo de 320 KiB, como o Graph pede
# O Exchange Online recusa mensagem acima de ~35 MB JA' CODIFICADA; o Base64 incha o anexo
# em ~33%, entao o teto sobre os bytes crus e' 25 MB.
MAX_TOTAL = 25 * 1024 * 1024
_UPLOAD_HOSTS = ("https://outlook.office.com/", "https://outlook.office365.com/")
# #954: por que a planilha .xlsx da resposta do orgao nao foi baixada (vai para a tela como motivo)
PLANILHA_GRANDE = f"maior que {MAX_TOTAL // (1024 * 1024)} MB: não foi baixada"
PLANILHA_FALHOU = "o anexo não pôde ser baixado do e-mail"
PDF_GRANDE = f"maior que {arquivos.TETO_BYTES // (1024 * 1024)} MB: não foi baixado"     # issue #996
# issue #996 (segunda revisao): o PDF que nao veio como arquivo (link de nuvem, item anexado) fica com o motivo, para a
# busca nao repetir a chamada a cada leitura
PDF_NAO_ARQUIVO = "o anexo não veio como arquivo (link ou item anexado): não foi baixado"


def configuracao() -> dict:
    return {"tenant": os.environ.get("DASH_GRAPH_TENANT") or "organizations",
            "client_id": os.environ.get("DASH_GRAPH_CLIENT_ID"),
            "tokens_dir": os.environ.get("DASH_GRAPH_TOKENS_DIR"),
            "simulador": os.environ.get("DASH_GRAPH_SIMULADOR")}


def arquivo_token(usuario_id: int) -> Path:
    pasta = configuracao()["tokens_dir"]
    if not pasta:
        raise RuntimeError("DASH_GRAPH_TOKENS_DIR não definida: sem pasta para as contas Microsoft")
    return Path(pasta) / f"usuario-{int(usuario_id)}.txt"


def conectado(usuario_id: int) -> bool:
    try:
        return bool(arquivo_token(usuario_id).read_text(encoding="utf-8").strip())
    except (OSError, RuntimeError):
        return False


ARQUIVO_REDIRECIONAR = "email-redirecionar.txt"


class RedirecionamentoInvalido(graph.ErroGraph):
    """O redirecionamento de teste esta' ligado e o endereco nao se le: nada sai, para o e-mail nao ir ao destinatario
    de verdade por engano."""


def _fonte_do_redirecionamento() -> str | None:
    """O texto cru do redirecionamento: a variavel `DASH_EMAIL_REDIRECIONAR` ou a primeira linha de
    `<raiz>/segredos/email-redirecionar.txt` (a raiz e' a pasta acima de `dados`, como na instalacao). None = desligado."""
    bruto = os.environ.get("DASH_EMAIL_REDIRECIONAR")
    if bruto is not None and bruto.strip():
        return bruto.strip()
    try:
        arquivo = db.db_path().parent.parent / "segredos" / ARQUIVO_REDIRECIONAR
        if not arquivo.is_file():
            return None
        linhas = arquivo.read_text(encoding="utf-8-sig").strip().splitlines()
    except (OSError, UnicodeDecodeError, RuntimeError):
        return ""          # o arquivo existe e nao se le: ligado e invalido
    return linhas[0].strip() if linhas else ""


def redirecionamento_ativo() -> bool:
    """Ha' redirecionamento de teste configurado (valido ou nao)? E' o que a faixa da tela mostra."""
    return _fonte_do_redirecionamento() is not None


def redirecionamento() -> str | None:
    """Teste em producao (pedido do dono, 06/11/2026): com o redirecionamento ligado, TODO e-mail do sistema vai so'
    para este endereco, com "[TESTE]" no assunto e os destinatarios de verdade escritos no alto do corpo. Lido a cada
    envio: apagar o arquivo desliga, sem reiniciar. Ligado com endereco que nao se le, o envio e' recusado."""
    fonte = _fonte_do_redirecionamento()
    if fonte is None:
        return None
    if not _EMAIL.fullmatch(fonte):
        raise RedirecionamentoInvalido("Redirecionamento de e-mail de teste mal configurado: nada foi enviado")
    return fonte


# o envio de teste redirecionado (`envios` v) nao foi ao orgao: a conversa, os destinatarios e os anexos dele nao contam
NAO_REDIRECIONADO = ("NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.acao='correio.envio' AND a.entidade='envio' "
                     "AND a.entidade_id=CAST(v.id AS TEXT) AND json_extract(a.depois, '$.redirecionado_para') IS NOT NULL)")
# O que serve de base para uma resposta: o e-mail que saiu novo (sem `na_conversa` na auditoria, nada vai citado) ou a
# resposta que so' cita outro destes (com a `reserva`). A resposta sem `reserva` e' de antes desta regra e pode trazer
# outra mensagem citada, tambem com `na_conversa: false`: o Exchange pode te-la posto, ja' com a citacao, noutra conversa.
# Afirmativa de proposito: sem o evento na auditoria nao se sabe o que ele cita, e ele nao serve
SO_CITA_O_SISTEMA = ("EXISTS (SELECT 1 FROM audit_log a WHERE a.acao='correio.envio' AND a.entidade='envio' "
                     "AND a.entidade_id=CAST(v.id AS TEXT) AND (json_extract(a.depois, '$.na_conversa') IS NULL "
                     "OR json_extract(a.depois, '$.reserva') IS NOT NULL))")


def registrar_envio(conn, usuario_id: int, tipo: str, remetente: str, para: list[str],
                    copia: list[str], assunto: str, mensagem_id: str | None,
                    anexos: list[tuple[str, bytes]], cco: list[str] | None = None,
                    redirecionado_para: str | None = None, conversa_id: str | None = None,
                    falha_chave: str | None = None, na_conversa: bool | None = None,
                    reserva: tuple[str, list[int]] | None = None, marca: dict | None = None) -> int:
    """`conversa_id` (issue #644): a conversa do e-mail no Outlook de quem enviou; e' por ela, e so' por ela, que as
    respostas sao lidas depois. Na mesma transacao (docs/adr/0029): a conta que enviou nao esta' mais recusada pela
    Microsoft, e a falha aberta do mesmo objeto (`falha_chave`) fecha."""
    cco = list(cco or [])
    with db.mutacao(conn):
        conn.execute("DELETE FROM conta_microsoft_recusas WHERE usuario_id=?", (usuario_id,))
        if falha_chave:
            falhas_envio.resolver(conn, tipo, falha_chave)
        cur = conn.execute(
            "INSERT INTO envios (tipo, usuario_id, remetente, para, copia, cco, assunto, mensagem_id, conversa_id) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (tipo, usuario_id, remetente, json.dumps(para), json.dumps(copia), json.dumps(cco) if cco else None,
             assunto, mensagem_id, conversa_id or None))
        eid = cur.lastrowid
        resumo = []
        for nome, dados in anexos:
            h = hashlib.sha256(dados).hexdigest()
            conn.execute("INSERT INTO envio_anexos (envio_id, nome, tamanho, sha256) VALUES (?,?,?,?)",
                         (eid, nome, len(dados), h))
            resumo.append({"nome": nome, "tamanho": len(dados), "sha256": h})
        auditoria.registrar(conn, usuario_id, "correio.envio", "envio", eid, None,
                            {"tipo": tipo, "remetente": remetente, "para": para, "copia": copia, "cco": cco,
                             "assunto": assunto, "mensagem_id": mensagem_id, "anexos": resumo,
                             # #954: pedido como resposta na conversa anterior; False = saiu como e-mail novo
                             **({"na_conversa": na_conversa} if na_conversa is not None else {}),
                             # a reserva que este e-mail cumpriu e o que a marca final grava: se ela falhar,
                             # `envio_reserva.liberar_manual` sabe que saiu e conclui o registro
                             **({"reserva": {"tabela": reserva[0], "ids": list(reserva[1]), "marca": marca or {}}}
                                if reserva else {}),
                             # teste em producao: o e-mail NAO foi aos destinatarios acima, foi so' para este endereco
                             **({"redirecionado_para": redirecionado_para} if redirecionado_para else {})})
    return eid


class EnvioNaoRegistrado(RuntimeError):
    """O e-mail SAIU e o registro no banco falhou (testes de quebra de 10/10/2026, A-03). Quem repete manda outro
    e-mail ao orgao: main.py responde 500 dizendo isso, e nao o 503 "tente novamente" do banco ocupado."""

    def __init__(self, mensagem_id: str | None, assunto: str, para: list[str], envio_id: int | None = None):
        super().__init__(f"e-mail enviado e nao registrado: {assunto}")
        self.mensagem_id, self.assunto, self.para, self.envio_id = mensagem_id, assunto, para, envio_id
        self.saida: str | None = None       # o que faz quem achar o e-mail nos Enviados (`envio_reserva.saida`)


class EnvioIncerto(EnvioNaoRegistrado):
    """A conexao caiu no proprio /send (gate Sol S2, 10/10/2026): o Graph pode ter aceitado e a resposta se perdido.
    Como o EnvioNaoRegistrado, segura a reserva; main.py responde 500 mandando conferir os Enviados."""


@contextmanager
def depois_do_envio(assunto: str, para: list[str], envio_id: int):
    """Envolve a marcacao feita DEPOIS do e-mail (protocolo/espelho/pleito `enviado`): QUALQUER falha ali (lock,
    IntegrityError, auditoria, bug) vira EnvioNaoRegistrado -- o e-mail ja' saiu (gate Sol S3, 10/10/2026). A
    reserva do envio fica, de proposito, para segurar a repeticao."""
    try:
        yield
    except Exception as e:
        log.critical("E-mail ENVIADO (envio %s) e nao marcado (%r): %s para %s", envio_id, e, assunto, para)
        raise EnvioNaoRegistrado(None, assunto, para, envio_id) from e


# Quem assina o aviso do servidor de e-mail (nao entregue, atrasado, retransmitido): nao e' pessoa da empresa nem do
# orgao. No formato do LIKE, para a leitura (`aviso_automatico`) e as consultas (`sql_aviso_automatico`) usarem a mesma lista
REMETENTES_AUTOMATICOS = ("postmaster@%", "mailer-daemon@%", "microsoftexchange%@%")


def aviso_automatico(remetente: str | None) -> bool:
    de = (remetente or "").strip().lower()
    return any(fnmatch.fnmatchcase(de, padrao.replace("%", "*")) for padrao in REMETENTES_AUTOMATICOS)


_NAO_ENTREGUE = re.compile(r"^(?:n[aã]o entreg(?:ue|a)|undeliverable|delivery status notification \(failure\)|"
                           r"mail delivery failed|undelivered mail returned to sender)(?!\w)", re.I)


def assunto_de_nao_entrega(assunto: str | None) -> bool:
    return bool(_NAO_ENTREGUE.match((assunto or "").strip()))


def tipo_do_aviso(remetente: str | None, assunto: str | None) -> str | None:
    """"nao_entregue" (o e-mail voltou), "aviso" (atraso, retransmissao) ou None: quem escreveu foi uma pessoa."""
    if not aviso_automatico(remetente):
        return None
    return "nao_entregue" if assunto_de_nao_entrega(assunto) else "aviso"


def sql_aviso_automatico(coluna: str) -> str:
    """A mesma pergunta em SQL (`coluna` e' escrita no codigo, nunca vem de fora)."""
    return "(" + " OR ".join(f"LOWER({coluna}) LIKE '{p}'" for p in REMETENTES_AUTOMATICOS) + ")"


def contas_do_usuario(conn, email_login: str) -> set[str]:
    """Contas do Outlook de onde a pessoa ja' enviou (o login pode ser outro: alguem entra como
    fulano@exemplo.com.br e envia como fulano.tal@exemplo.com.br)."""
    return {r[0].lower() for r in conn.execute(
        "SELECT DISTINCT e.remetente FROM envios e JOIN usuarios u ON u.id=e.usuario_id WHERE lower(u.email)=?",
        ((email_login or "").lower(),)) if r[0]}


def _http(metodo: str, url: str, corpo: bytes | None = None, headers: dict | None = None,
          bearer: str | None = None, timeout: int = graph.TIMEOUT) -> dict:
    """Uma requisicao. O bearer so' vai ao host do Graph; a URL de upload ja' e' autenticada."""
    if bearer is not None and not url.startswith(graph.GRAPH + "/"):
        raise graph.ErroGraph("URL fora do Microsoft Graph recusada")
    if bearer is None and not url.startswith(_UPLOAD_HOSTS):
        raise graph.ErroGraph("URL de upload fora do Outlook recusada")
    h = {"Accept": "application/json", **(headers or {})}
    if bearer is not None:
        h["Authorization"] = "Bearer " + bearer
    req = urllib.request.Request(url, data=corpo, headers=h, method=metodo)
    try:
        # Sem seguir redirect: o urllib repetiria o Authorization no destino do 3xx.
        with graph._SEM_REDIRECT.open(req, timeout=timeout) as r:
            bruto = r.read()
    except urllib.error.HTTPError as e:
        raise graph.ErroGraph(f"Graph respondeu HTTP {e.code} ao enviar o e-mail", status=e.code) from None
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as e:
        # HTTPException: a resposta chegou cortada. Sem `status`, como a conexao que cai sem resposta nenhuma
        raise graph.ConexaoCaiu(f"Graph inacessível ({e.__class__.__name__})") from None
    return graph.json_da_resposta(bruto, "Graph") if bruto.strip() else {}


def _enderecos(lista: list[str]) -> list[dict]:
    return [{"emailAddress": {"address": e}} for e in lista]


def _conferir_tamanho(anexos: list[tuple[str, bytes]]) -> None:
    total = sum(len(d) for _, d in anexos)
    if total > MAX_TOTAL:
        raise graph.ErroGraph(f"Anexos somam {total // 1024 // 1024} MB; o limite do e-mail é "
                              f"{MAX_TOTAL // 1024 // 1024} MB. Divida o envio.")


# --- leitura: so' a conversa de um envio registrado (issue #644) ---------------------------------------------

# O que se pede de cada mensagem da conversa. O corpo vem em texto (cabecalho Prefer) so' para tirar o trecho
# inicial; ele nao e' gravado.
_CAMPOS_LEITURA = "id,internetMessageId,conversationId,from,receivedDateTime,subject,body,hasAttachments,isDraft"
_TOPO_LEITURA = 100
_CONVERSA_SIMULADA = re.compile(r"[A-Za-z0-9_=-]+")


def consulta_da_conversa(conversa_id: str | None) -> str:
    """A UNICA consulta do sistema que lista mensagens: as da conversa `conversa_id` na caixa de quem enviou, e nada
    mais (sem busca, sem pasta, sem pagina seguinte). Sem identificador, recusa: nunca vira listagem da caixa."""
    conversa_id = (conversa_id or "").strip()
    if not conversa_id:
        raise graph.ErroGraph("Envio sem conversa registrada: nada a ler")
    literal = conversa_id.replace("'", "''")        # aspa dobrada: o identificador nunca sai do literal do filtro
    return "/me/messages?" + urllib.parse.urlencode({
        "$filter": f"conversationId eq '{literal}'", "$select": _CAMPOS_LEITURA, "$top": str(_TOPO_LEITURA)})


class ClienteCorreio:
    conversa_do_ultimo_envio: str | None = None
    respondeu: bool = False         # #954: o ultimo envio saiu como resposta na conversa pedida
    # os e-mails que o sistema mandou na conversa (`envios.mensagem_id`): `responder` so' responde a um deles
    mensagens_do_sistema: frozenset[str] = frozenset()

    def __init__(self, token: graph.Token, timeout: int | None = None):
        self.token = token
        # o teto de cada pedido ao Graph; None = o padrao (`graph.TIMEOUT`). A conferencia de Minha conta usa um curto.
        self.timeout = timeout

    def mensagens_da_conversa(self, conversa_id: str) -> list[dict]:
        """As mensagens da conversa de um envio, menos os rascunhos. O que o Graph devolver com outra conversa e'
        descartado aqui (a consulta ja' filtra; isto e' a segunda trava)."""
        conversa_id = (conversa_id or "").strip()
        r = self._json("GET", consulta_da_conversa(conversa_id), headers={"Prefer": 'outlook.body-content-type="text"'})
        out = []
        for m in r.get("value") or []:
            if m.get("conversationId") != conversa_id or m.get("isDraft") or not m.get("id"):
                continue
            de = (m.get("from") or {}).get("emailAddress") or {}
            out.append({"id": m.get("internetMessageId") or m["id"], "de": (de.get("address") or "").lower(),
                        "nome": de.get("name") or None, "recebida_em": m.get("receivedDateTime") or "",
                        "assunto": m.get("subject") or "", "texto": (m.get("body") or {}).get("content") or "",
                        "_graph_id": m["id"], "_tem_anexos": bool(m.get("hasAttachments"))})
        return out

    def anexos_da_mensagem(self, mensagem: dict) -> list[str]:
        """So' os NOMES dos anexos de uma mensagem que `mensagens_da_conversa` devolveu (o conteudo nao e' pedido);
        imagem embutida no corpo (assinatura) nao conta. A lista fica na mensagem para `planilhas_da_mensagem`."""
        mensagem["_anexos_graph"] = []
        if not mensagem.get("_tem_anexos"):
            return []
        r = self._json("GET", f"/me/messages/{urllib.parse.quote(mensagem['_graph_id'], safe='')}/attachments?"
                       + urllib.parse.urlencode({"$select": "id,name,isInline,size"}))
        mensagem["_anexos_graph"] = [a for a in r.get("value") or [] if a.get("name") and not a.get("isInline")]
        return [a["name"] for a in mensagem["_anexos_graph"]]

    def planilhas_da_mensagem(self, mensagem: dict, teto_bytes: int) -> list[tuple[str, bytes | None, str | None]]:
        """Issue #954: o conteudo das planilhas .xlsx anexadas a uma mensagem da conversa (depois de
        `anexos_da_mensagem`, que listou os anexos). So' .xlsx: PDF, imagem e o resto continuam so' com o nome. Cada
        uma volta como (nome, conteudo, None), ou (nome, None, motivo) quando nao se baixa: `PLANILHA_GRANDE` (passa
        de `teto_bytes`; nada se baixa) ou `PLANILHA_FALHOU` (o Graph recusou ou devolveu conteudo invalido). A falha
        de um anexo nao impede a resposta de entrar (segunda revisao da #954)."""
        return self._baixar_anexos(mensagem, teto_bytes, ".xlsx", PLANILHA_GRANDE)

    def pdfs_da_mensagem(self, mensagem: dict, teto_bytes: int) -> list[tuple[str, bytes | None, str | None]]:
        """Issue #996: o conteudo dos PDFs anexados a uma mensagem da conversa do e-mail do espelho (a nota que o
        faturamento devolve), como `planilhas_da_mensagem`: (nome, conteudo, None), ou (nome, None, motivo) com
        `PDF_GRANDE` ou `PLANILHA_FALHOU`. Quem decide que conversa tem o PDF baixado e' `respostas_orgao`."""
        return self._baixar_anexos(mensagem, teto_bytes, ".pdf", PDF_GRANDE, PDF_NAO_ARQUIVO)

    def _baixar_anexos(self, mensagem: dict, teto_bytes: int, extensao: str, grande: str,
                       nao_arquivo: str | None = None) -> list[tuple[str, bytes | None, str | None]]:
        """`nao_arquivo`: o motivo do anexo que nao e' arquivo (sem ele, esse anexo nao volta, como na planilha)."""
        out: list[tuple[str, bytes | None, str | None]] = []
        mid = urllib.parse.quote(mensagem.get("_graph_id") or "", safe="")
        for a in mensagem.get("_anexos_graph") or []:
            nome = a["name"]
            if not nome.lower().endswith(extensao) or not a.get("id"):
                continue
            if int(a.get("size") or 0) > teto_bytes:
                out.append((nome, None, grande))
                continue
            try:
                r = self._json("GET", f"/me/messages/{mid}/attachments/{urllib.parse.quote(a['id'], safe='')}")
            except (graph.ErroGraph, ValueError, OSError) as e:
                log.info("anexo %s da mensagem nao foi baixado: %s", nome, e)
                out.append((nome, None, PLANILHA_FALHOU))
                continue
            if r.get("@odata.type") != "#microsoft.graph.fileAttachment" or not r.get("contentBytes"):
                if nao_arquivo:
                    out.append((nome, None, nao_arquivo))
                continue        # item anexado (outro e-mail) ou referencia a arquivo na nuvem: nao e' a planilha
            try:
                dados = base64.b64decode(r["contentBytes"], validate=True)
            except ValueError:
                out.append((nome, None, PLANILHA_FALHOU))
                continue
            out.append((nome, dados, None) if len(dados) <= teto_bytes else (nome, None, grande))
        return out

    def _json(self, metodo: str, caminho: str, corpo: dict | None = None, headers: dict | None = None) -> dict:
        dados = None if corpo is None else json.dumps(corpo).encode("utf-8")
        extra = {"timeout": self.timeout} if self.timeout else {}
        return _http(metodo, graph.GRAPH + caminho, dados, {"Content-Type": "application/json", **(headers or {})},
                     bearer=self.token.acesso(), **extra)

    def remetente(self) -> str:
        eu = self._json("GET", "/me")
        return (eu.get("mail") or eu.get("userPrincipalName") or "").lower()

    def enviar(self, para, copia, assunto, corpo_html, anexos, cco=(), inline=()) -> str | None:
        _conferir_tamanho([*anexos, *((n, d) for n, d, _ in inline)])
        rascunho = self._json("POST", "/me/messages", {
            "subject": assunto, "body": {"contentType": "HTML", "content": corpo_html},
            "toRecipients": _enderecos(para), "ccRecipients": _enderecos(copia), "bccRecipients": _enderecos(cco)})
        self.respondeu = False
        return self._anexar_e_enviar(rascunho, para, assunto, anexos, inline)

    def responder(self, conversa_id, para, copia, assunto, corpo_html, anexos, cco=(), inline=()) -> str | None:
        """Issue #954 (P14): o e-mail sai como resposta na conversa `conversa_id`, a do envio anterior da medicao, pela
        caixa de quem clica. A conversa e' achada pela mesma consulta unica da leitura (`consulta_da_conversa`); a
        resposta vai ao ultimo e-mail que o SISTEMA mandou nela (`mensagens_do_sistema`), citado abaixo do texto: e' o
        que o orgao ja' recebeu. A conversa na caixa da pessoa tambem guarda mensagem interna (o pedido encaminhado a
        um colega e a resposta dele), e essa nunca se cita. Destinatarios, assunto e texto sao os da janela, nao os da
        mensagem respondida. Sem o e-mail do sistema na caixa de quem clica (outra pessoa enviou e esta nao estava em
        copia), sai como e-mail novo: `respondeu` diz qual foi."""
        _conferir_tamanho([*anexos, *((n, d) for n, d, _ in inline)])
        mensagens = [m for m in self.mensagens_da_conversa(conversa_id) if m["id"] in self.mensagens_do_sistema]
        if not mensagens:
            return self.enviar(para, copia, assunto, corpo_html, anexos, cco=cco, inline=inline)
        alvo = max(mensagens, key=lambda x: x["recebida_em"])
        try:
            rascunho = self._json("POST", f"/me/messages/{urllib.parse.quote(alvo['_graph_id'], safe='')}/createReplyAll", {})
        except graph.ErroGraph as e:
            # recusa (4xx) de responder a' mensagem (aviso de nao entrega, item que nao aceita resposta): nada saiu
            # e nenhum rascunho ficou; o e-mail sai novo, como sem a conversa. Sem resposta ou 5xx, a falha sobe.
            # 429 (limite de requisicoes) e' falha passageira: a pessoa repete, e a resposta sai na conversa
            if e.status is None or not 400 <= e.status < 500 or e.status == 429:
                raise
            log.warning("resposta na conversa recusada (%s): sai como e-mail novo", e)
            return self.enviar(para, copia, assunto, corpo_html, anexos, cco=cco, inline=inline)
        mid = rascunho["id"]
        try:
            rascunho = self._json("PATCH", f"/me/messages/{mid}", {
                "subject": assunto, "body": {"contentType": "HTML", "content": _com_citacao(corpo_html, rascunho.get("body"))},
                "toRecipients": _enderecos(para), "ccRecipients": _enderecos(copia), "bccRecipients": _enderecos(cco)})
        except (graph.ErroGraph, ValueError):
            self._apagar_rascunho(mid)
            raise
        # o Exchange pode abrir conversa nova (assunto trocado): so' conta como resposta na conversa a que ficou nela
        self.respondeu = (rascunho.get("conversationId") or conversa_id) == conversa_id
        return self._anexar_e_enviar({**rascunho, "id": mid}, para, assunto, anexos, inline)

    def _anexar_e_enviar(self, rascunho: dict, para, assunto, anexos, inline) -> str | None:
        mid = rascunho["id"]
        self.conversa_do_ultimo_envio = rascunho.get("conversationId") or None
        try:
            for nome, dados, cid in inline:          # assinatura: imagem no corpo (cid), pequena
                self._json("POST", f"/me/messages/{mid}/attachments", {
                    "@odata.type": "#microsoft.graph.fileAttachment", "name": nome, "isInline": True,
                    "contentId": cid, "contentBytes": base64.b64encode(dados).decode("ascii")})
            # issue #1018: cada anexo e cada bloco viram andamento, que a tela mostra ("Subindo anexo 5 de 7")
            total, enviados = sum(len(d) for _, d in anexos), 0
            for i, (nome, dados) in enumerate(anexos, 1):
                andamento_envio.passo(andamento_envio.ANEXOS, i, len(anexos), nome, enviados, total)
                if len(dados) <= LIMITE_SIMPLES:
                    self._json("POST", f"/me/messages/{mid}/attachments", {
                        "@odata.type": "#microsoft.graph.fileAttachment", "name": nome,
                        "contentBytes": base64.b64encode(dados).decode("ascii")})
                    enviados += len(dados)
                    continue
                sessao = self._json("POST", f"/me/messages/{mid}/attachments/createUploadSession", {
                    "AttachmentItem": {"attachmentType": "file", "name": nome, "size": len(dados)}})
                for inicio in range(0, len(dados), BLOCO):
                    bloco = dados[inicio:inicio + BLOCO]
                    _http("PUT", sessao["uploadUrl"], bloco, {
                        "Content-Type": "application/octet-stream",
                        "Content-Range": f"bytes {inicio}-{inicio + len(bloco) - 1}/{len(dados)}"})
                    andamento_envio.passo(andamento_envio.ANEXOS, i, len(anexos), nome, enviados + inicio + len(bloco),
                                          total)
                enviados += len(dados)
            andamento_envio.passo(andamento_envio.ENVIANDO, len(anexos), len(anexos), None, total, total)
            self.token.acesso()          # token renovado AQUI: falha de login ainda e' antes do envio
        except graph.ErroGraph:
            self._apagar_rascunho(mid)
            raise
        # Ponto sem volta (gate Sol S2, 10/10/2026): so' o /send manda o e-mail. Recusa com 4xx e' certeza de que
        # nada saiu; qualquer outra falha (sem resposta, 5xx, resposta cortada ou ilegivel) o Graph pode ter aceitado
        # -- nao se apaga nada (a mensagem pode ja' estar em Enviados) e a reserva fica (EnvioIncerto).
        try:
            self._json("POST", f"/me/messages/{mid}/send")
        except graph.ErroGraph as e:
            if e.status is not None and 400 <= e.status < 500:
                self._apagar_rascunho(mid)
                raise
            log.critical("Envio INCERTO (%s): %s para %s", e, assunto, para)
            raise EnvioIncerto(None, assunto, para) from e
        except Exception as e:
            log.critical("Envio INCERTO (%r no /send): %s para %s", e, assunto, para)
            raise EnvioIncerto(None, assunto, para) from e
        return rascunho.get("internetMessageId")

    def _apagar_rascunho(self, mid: str) -> None:
        try:
            self._json("DELETE", f"/me/messages/{mid}")
        except graph.ErroGraph:
            log.warning("rascunho %s ficou na caixa apos falha de envio", mid)


_BODY = re.compile(r"<body\b[^>]*>", re.IGNORECASE)


def _com_citacao(corpo_html: str, citado: dict | None) -> str:
    """O texto novo acima do historico que o createReplyAll devolve: dentro do <body> dele quando e' um documento
    HTML; texto puro e' escapado com as quebras de linha."""
    conteudo = (citado or {}).get("content") or ""
    if (citado or {}).get("contentType", "").lower() != "html":
        return corpo_html + "<p>" + html.escape(conteudo).replace("\n", "<br>") + "</p>" if conteudo else corpo_html
    m = _BODY.search(conteudo)
    return conteudo[:m.end()] + corpo_html + conteudo[m.end():] if m else corpo_html + conteudo


class CorreioSimulado:
    """`DASH_GRAPH_SIMULADOR=<pasta>`: grava o que seria enviado, para dev e testes de API. Cada envio ganha uma
    conversa (`conversa` no arquivo gravado); a resposta simulada e' um `.json` em `<pasta>/respostas/<conversa>/`
    com `de`, `nome`, `recebida_em`, `assunto`, `texto` e `anexos` (nomes), lido em ordem alfabetica. O .xlsx anexado
    com o mesmo nome na pasta da conversa e' o conteudo do anexo (#954)."""
    conversa_do_ultimo_envio: str | None = None

    def __init__(self, pasta: Path, remetente: str):
        self.pasta, self._respostas, self._remetente = pasta / "enviados", pasta / "respostas", remetente

    def mensagens_da_conversa(self, conversa_id: str) -> list[dict]:
        conversa_id = (conversa_id or "").strip()
        if not _CONVERSA_SIMULADA.fullmatch(conversa_id):     # o nome vira pasta: nada de `..` nem barra
            return []
        out = []
        for arq in sorted((self._respostas / conversa_id).glob("*.json")):
            try:
                d = json.loads(arq.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(d, dict):
                continue
            out.append({"id": str(d.get("id") or f"<{conversa_id}-{arq.stem}@simulado>"),
                        "de": str(d.get("de") or "").lower(), "nome": d.get("nome") or None,
                        "recebida_em": str(d.get("recebida_em") or ""), "assunto": str(d.get("assunto") or ""),
                        "texto": str(d.get("texto") or ""), "_conversa": conversa_id,
                        "_anexos": [str(n) for n in d.get("anexos") or []]})
        return out

    def anexos_da_mensagem(self, mensagem: dict) -> list[str]:
        return list(mensagem.get("_anexos") or [])

    def planilhas_da_mensagem(self, mensagem: dict, teto_bytes: int) -> list[tuple[str, bytes | None, str | None]]:
        """O conteudo do .xlsx anexado e' o arquivo de mesmo nome na pasta da conversa simulada, quando existe."""
        return self._baixar_anexos(mensagem, teto_bytes, ".xlsx", PLANILHA_GRANDE)

    def pdfs_da_mensagem(self, mensagem: dict, teto_bytes: int) -> list[tuple[str, bytes | None, str | None]]:
        """Issue #996: o PDF anexado e' o arquivo de mesmo nome na pasta da conversa simulada, quando existe."""
        return self._baixar_anexos(mensagem, teto_bytes, ".pdf", PDF_GRANDE, PDF_NAO_ARQUIVO)

    def _baixar_anexos(self, mensagem: dict, teto_bytes: int, extensao: str, grande: str,
                       nao_arquivo: str | None = None) -> list[tuple[str, bytes | None, str | None]]:
        """O anexo listado sem arquivo de mesmo nome na pasta faz as vezes do anexo que nao e' arquivo."""
        out: list[tuple[str, bytes | None, str | None]] = []
        pasta = self._respostas / str(mensagem.get("_conversa") or "")
        for nome in mensagem.get("_anexos") or []:
            if not nome.lower().endswith(extensao) or "/" in nome or "\\" in nome or nome.startswith("."):
                continue
            arq = pasta / nome
            if arq.is_file():
                out.append((nome, arq.read_bytes(), None) if arq.stat().st_size <= teto_bytes else (nome, None, grande))
            elif nao_arquivo:
                out.append((nome, None, nao_arquivo))
        return out

    def remetente(self) -> str:
        return self._remetente

    respondeu: bool = False

    def responder(self, conversa_id, para, copia, assunto, corpo_html, anexos, cco=(), inline=()) -> str:
        """Responde na conversa do envio simulado anterior (#954), se ela existe na pasta; senao, e-mail novo."""
        conversa_id = (conversa_id or "").strip()
        existe = _CONVERSA_SIMULADA.fullmatch(conversa_id) and any(
            json.loads(a.read_text(encoding="utf-8")).get("conversa") == conversa_id
            for a in self.pasta.glob("*.json")) if self.pasta.is_dir() else False
        mid = self.enviar(para, copia, assunto, corpo_html, anexos, cco=cco, inline=inline,
                          _conversa=conversa_id if existe else None)
        self.respondeu = bool(existe)
        return mid

    def enviar(self, para, copia, assunto, corpo_html, anexos, cco=(), inline=(), _conversa=None) -> str:
        _conferir_tamanho([*anexos, *((n, d) for n, d, _ in inline)])
        total = sum(len(d) for _, d in anexos)      # issue #1018: o andamento tambem no envio simulado
        andamento_envio.passo(andamento_envio.ENVIANDO, len(anexos), len(anexos), None, total, total)
        self.respondeu = False
        self.pasta.mkdir(parents=True, exist_ok=True)
        # Nome unico (10/10/2026, N-02): contar os .json da pasta dava o MESMO nome a envios simultaneos, um
        # sobrescrevia o outro e o simulador subestimava os envios. Ordem alfabetica = ordem de envio.
        n = f"{datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')}-{secrets.token_hex(2)}"
        self.conversa_do_ultimo_envio = _conversa or f"conversa-{n}"
        (self.pasta / f"{n}.json").write_text(json.dumps({
            "conversa": self.conversa_do_ultimo_envio, "resposta": bool(_conversa), "remetente": self._remetente, "para": para, "copia": copia, "cco": list(cco), "assunto": assunto,
            "corpo": corpo_html, "inline": [{"nome": nome, "cid": cid, "tamanho": len(d)} for nome, d, cid in inline],
            "anexos": [{"nome": nome, "tamanho": len(d), "sha256": hashlib.sha256(d).hexdigest()}
                       for nome, d in anexos]}, ensure_ascii=False, indent=1), encoding="utf-8")
        return f"<simulado-{n}@dashboard>"


def cliente(usuario_id: int, email_usuario: str = ""):
    cfg = configuracao()
    if cfg["simulador"]:
        return CorreioSimulado(Path(cfg["simulador"]), email_usuario or f"usuario-{usuario_id}@simulador")
    if not cfg["client_id"]:
        raise graph.ErroGraph("Microsoft 365 não configurado neste servidor (DASH_GRAPH_CLIENT_ID)")
    if not conectado(usuario_id):
        raise graph.ErroGraph("Sua conta Microsoft não está conectada: conecte em Minha conta")
    return ClienteCorreio(graph.Token(cfg["tenant"], cfg["client_id"], arquivo_token(usuario_id), ESCOPOS))


def _falhou(conn, usuario: dict, tipo: str, assunto: str, falha: dict | None, erro: Exception) -> None:
    """O envio parou antes de sair (o e-mail com certeza nao saiu; docs/adr/0029). A recusa do token marca a conta
    ("Precisa reconectar"); o objeto (`falha`) fica registrado quando a causa e' essa recusa ou quando quem chama pede
    toda falha (`toda_falha`: o envio automatico, que ninguem ve na hora). Nada aqui encobre o erro original: falha
    ao registrar so' vai ao log."""
    recusado = isinstance(erro, graph.TokenRecusado)
    try:
        if recusado:
            falhas_envio.marcar_recusa(conn, usuario["id"], arquivo_token(usuario["id"]))
        if falha and (recusado or falha.get("toda_falha")):
            falhas_envio.registrar(conn, usuario["id"], tipo, falha["chave"], assunto,
                                   "reconectar" if recusado else "erro", str(erro), falha.get("contrato_id"),
                                   falha.get("medicao_id"), falha.get("objeto_id"))
    except Exception:
        log.exception("falha de envio nao registrada (%s, %s)", tipo, (falha or {}).get("chave"))


# Teto de cada pedido da conferencia ao abrir Minha conta (o token e o /me): sem resposta nesse tempo, "Nao conferida".
TETO_CONFERIR = 6


def conferir_conta(conn, usuario: dict) -> dict:
    """Pergunta a' Microsoft, agora, se ela ainda aceita a conexao salva da pessoa (Minha conta, decisao 1 do dono em
    03/12/2026). So' quando a pessoa abre Minha conta, nunca a cada abertura da moldura. `{resultado, conta}`:
    `ok` (com a conta que envia), `reconectar` (a Microsoft recusou o token: a recusa fica gravada, com a data, para o
    avatar, o sino e a Inicio), `sem_resposta` (sem resposta no teto ou erro do servidor: nada se afirma sobre a
    conta), `nao_conectada` ou `indisponivel` (o servidor sem Microsoft 365). O simulador responde `ok` com o e-mail
    de entrada. Nao le nem devolve token."""
    cfg = configuracao()
    if cfg["simulador"]:
        return {"resultado": "ok", "conta": cliente(usuario["id"], usuario.get("email", "")).remetente()}
    if not (cfg["client_id"] and cfg["tokens_dir"]):
        return {"resultado": "indisponivel", "conta": None}
    if not conectado(usuario["id"]):
        return {"resultado": "nao_conectada", "conta": None}
    token = graph.Token(cfg["tenant"], cfg["client_id"], arquivo_token(usuario["id"]), ESCOPOS, timeout=TETO_CONFERIR)
    try:
        conta = ClienteCorreio(token, timeout=TETO_CONFERIR).remetente()
    except graph.TokenRecusado:
        falhas_envio.marcar_recusa(conn, usuario["id"], arquivo_token(usuario["id"]))
        return {"resultado": "reconectar", "conta": None}
    except (graph.ErroGraph, ValueError):        # rede, servidor ou resposta que nao se le
        return {"resultado": "sem_resposta", "conta": None}
    falhas_envio.limpar_recusa(conn, usuario["id"])
    return {"resultado": "ok", "conta": conta or None}


def enviar_e_registrar(conn, usuario: dict, tipo: str, para: list[str], copia: list[str], assunto: str,
                       corpo_html: str, anexos: list[tuple[str, bytes]], cco: list[str] | None = None,
                       falha: dict | None = None, conversa: str | None = None,
                       reserva: tuple[str, list[int]] | None = None, marca: dict | None = None) -> int:
    """Envia e SO' ENTAO registra: falha de envio nao deixa rastro de envio. Com assinatura cadastrada, ela vai
    no fim do corpo como imagem (anexo embutido, como o Outlook faz). Instalacao nao autorizada (issue #417): recusa
    antes de tudo, inclusive no envio que nao passa pela reserva (teste de envio, cobranca de certidoes).

    `falha` (docs/adr/0029): o objeto do envio, `{chave, contrato_id?, medicao_id?, objeto_id?, toda_falha?}`. Se o
    envio parar antes de sair, a falha fica em `envios_falhos` (o sino e Minha conta a mostram); se sair, a falha
    aberta do mesmo objeto fecha na transacao do registro.

    `conversa` (issue #954, P14): o e-mail sai como resposta nessa conversa (`ClienteCorreio.responder`); o registro
    guarda, na auditoria, se saiu na conversa ou como e-mail novo (`na_conversa`).

    `reserva`: a tabela e as linhas reservadas para este e-mail (`envio_reserva.reservar`). Enquanto ele sai, o andamento
    delas fica vivo; registrado, a auditoria as guarda. E' por ai' que `envio_reserva.liberar_manual` recusa ou conclui o registro.
    `marca`: o que o `marcar_enviado` do modulo grava depois do e-mail e o banco nao guarda (o oficio, a justificativa, as
    pendencias confirmadas). Vai com a reserva na auditoria; o que nao vira JSON recusa aqui, antes do e-mail."""
    json.dumps(marca)
    instalacao.exigir_envio()
    cco = list(cco or [])
    tabela, ids = reserva or ("", [])
    saida = envio_reserva.saida(conn, tabela, ids[0]) if ids else None
    try:
        destino_teste = redirecionamento()      # antes de tudo: mal configurado, nada sai
        with ExitStack() as vivos:
            for id_ in reversed(ids):       # a primeira por ultimo: e' nela que o andamento dos anexos aparece
                vivos.enter_context(andamento_envio.acompanhar(tabela, id_))
            return _enviar_e_registrar(conn, usuario, tipo, para, copia, assunto, corpo_html, anexos, cco,
                                       destino_teste, (falha or {}).get("chave"), conversa, reserva, marca)
    except EnvioNaoRegistrado as e:     # saiu, ou pode ter saido: segura a reserva e nao e' "nao enviado"
        e.saida = saida
        raise
    except Exception as e:              # nao so' o Graph: o envio automatico parado por outro erro so' ficaria no log
        _falhou(conn, usuario, tipo, assunto, falha, e)
        raise


def _enviar_e_registrar(conn, usuario: dict, tipo: str, para: list[str], copia: list[str], assunto: str,
                        corpo_html: str, anexos: list[tuple[str, bytes]], cco: list[str], destino_teste: str | None,
                        falha_chave: str | None, conversa: str | None = None,
                        reserva: tuple[str, list[int]] | None = None, marca: dict | None = None) -> int:
    c = cliente(usuario["id"], usuario.get("email", ""))
    if conversa:
        c.mensagens_do_sistema = frozenset(r[0] for r in conn.execute(
            f"SELECT v.mensagem_id FROM envios v WHERE v.conversa_id=? AND v.mensagem_id IS NOT NULL "
            f"AND {NAO_REDIRECIONADO} AND {SO_CITA_O_SISTEMA}", (conversa,)))
    remetente = c.remetente()
    # Quem envia nao vai em copia de si mesmo: compara com a conta do Outlook, nao com o login (09/10/2026).
    copia = [x for x in copia if x.lower() != (remetente or "").lower()]
    cco = [x for x in cco if x.lower() != (remetente or "").lower()]
    inline = []
    a = assinatura(usuario["id"])
    if a is not None:
        dados, tipo_img = a
        # cid unico por envio (#954): a resposta cita o e-mail anterior, que ja' traz a assinatura de quem o enviou
        cid = f"{ASSINATURA_CID}-{secrets.token_hex(4)}"
        corpo_html += (f'<p>&nbsp;</p><p><img src="cid:{cid}" alt="Assinatura" '
                       f'style="max-width:600px"></p>')
        inline.append((f"assinatura.{'png' if tipo_img == 'image/png' else 'jpg'}", dados, cid))
    if destino_teste:
        # Redirecionamento de teste: vai SO' para o endereco de teste. O registro guarda os destinatarios de verdade
        # (sao eles que o proximo envio propoe) e a auditoria diz para onde o e-mail foi de fato.
        lista = lambda nome, xs: f"{nome}: {html.escape(', '.join(xs))}" if xs else None
        quem = "; ".join(filter(None, (lista("para", para), lista("cópia", copia), lista("cco", cco))))
        aviso = ('<p style="border:1px solid #B45309;background:#FFFBEB;padding:8px 12px">'
                 f"<strong>TESTE da Dashboard Lotufo: este e-mail foi redirecionado.</strong> Iria {quem or 'sem destinatário'}.</p>")
        if conversa:
            mensagem_id = c.responder(conversa, [destino_teste], [], f"[TESTE] {assunto}", aviso + corpo_html, anexos,
                                      cco=[], inline=inline)
        else:
            mensagem_id = c.enviar([destino_teste], [], f"[TESTE] {assunto}", aviso + corpo_html, anexos, cco=[],
                                   inline=inline)
    elif conversa:
        mensagem_id = c.responder(conversa, para, copia, assunto, corpo_html, anexos, cco=cco, inline=inline)
    else:
        mensagem_id = c.enviar(para, copia, assunto, corpo_html, anexos, cco=cco, inline=inline)
    andamento_envio.passo(andamento_envio.REGISTRANDO)            # issue #1018: o e-mail saiu
    conversa_id = getattr(c, "conversa_do_ultimo_envio", None)     # issue #644: por onde as respostas sao lidas
    na_conversa = bool(conversa) and bool(getattr(c, "respondeu", False))
    # O e-mail SAIU: daqui para baixo nenhuma falha pode virar "tente de novo" (A-03, 10/10/2026). Banco travado
    # alem do busy_timeout ganha mais duas chances; o que ainda falhar vira EnvioNaoRegistrado.
    for tentativa in range(3):
        if tentativa:
            time.sleep(1)
        try:
            return registrar_envio(conn, usuario["id"], tipo, remetente, para, copia, assunto, mensagem_id, anexos,
                                   cco=cco, redirecionado_para=destino_teste, conversa_id=conversa_id,
                                   falha_chave=falha_chave, na_conversa=na_conversa if conversa else None,
                                   reserva=reserva, marca=marca)
        except Exception as e:
            erro = e
            if not db.eh_lock(e):
                break
    log.critical("E-mail ENVIADO e nao registrado: %s para %s (%s)", assunto, para, mensagem_id)
    raise EnvioNaoRegistrado(mensagem_id, assunto, para) from erro


# --- assinatura de quem envia --------------------------------------------------------------------------------

def _arquivo_assinatura(usuario_id: int) -> Path:
    return arquivos.pasta("assinaturas") / f"usuario-{int(usuario_id)}"


def assinatura(usuario_id: int) -> tuple[bytes, str] | None:
    """(bytes, mime) da imagem da assinatura, ou None."""
    try:
        dados = _arquivo_assinatura(usuario_id).read_bytes()
    except OSError:
        return None
    return (dados, _mime_imagem(dados)) if dados and _mime_imagem(dados) else None


def _mime_imagem(dados: bytes) -> str | None:
    if dados.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if dados.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    return None


# Tipo de cor do PNG -> (amostras por pixel, profundidades validas): cinza, RGB, paleta, cinza+alfa, RGBA.
_PNG_CORES = {0: (1, (1, 2, 4, 8, 16)), 2: (3, (8, 16)), 3: (1, (1, 2, 4, 8)), 4: (2, (8, 16)), 6: (4, (8, 16))}
_ADAM7 = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
# Teto da imagem descomprimida (~4000 x 4000 RGBA): assinatura e' pequena, e um PNG de 1 MB que promete uma
# imagem enorme faria o servidor descomprimir gigabytes so' para conferir.
_PNG_MAX_PIXELS_BYTES = 64 * 1024 * 1024


def _png_integro(dados: bytes) -> bool:
    """Percorre os blocos (tamanho e CRC de cada um), exige IHDR no inicio, PLTE antes do IDAT se a imagem e' de
    paleta, IDAT seguidos e IEND no fim, e descomprime o IDAT conferindo que da' exatamente o tamanho que o IHDR
    promete, sem sobra. Arquivo cortado ou com byte trocado falha em algum desses pontos."""
    pos, idat, ihdr, plte, fim, idat_fechado = 8, [], None, False, False, False
    while pos < len(dados):
        if pos + 12 > len(dados):
            return False
        tamanho, tipo = struct.unpack(">I4s", dados[pos:pos + 8])
        corpo = dados[pos + 8:pos + 8 + tamanho]
        if len(corpo) != tamanho or pos + 12 + tamanho > len(dados):
            return False
        (crc,) = struct.unpack(">I", dados[pos + 8 + tamanho:pos + 12 + tamanho])
        if zlib.crc32(tipo + corpo) != crc:
            return False
        if ihdr is None and tipo != b"IHDR":
            return False
        if tipo == b"IHDR":
            if pos != 8:
                return False
            ihdr = corpo
        elif tipo == b"PLTE":
            plte = True
        elif tipo == b"IDAT":
            if idat_fechado:
                return False
            idat.append(corpo)
        elif tipo == b"IEND":
            if tamanho or pos + 12 != len(dados):      # IEND vazio e no fim do arquivo, sem nada depois
                return False
            fim = True
            break
        if idat and tipo != b"IDAT":
            idat_fechado = True
        pos += 12 + tamanho
    if not fim or ihdr is None or len(ihdr) != 13 or not idat:
        return False
    largura, altura, prof, cor, _, _, entrelacado = struct.unpack(">IIBBBBB", ihdr)
    if (not largura or not altura or cor not in _PNG_CORES or prof not in _PNG_CORES[cor][1]
            or entrelacado not in (0, 1) or (cor == 3 and not plte)):
        return False
    bits = _PNG_CORES[cor][0] * prof
    passos = _ADAM7 if entrelacado else ((0, 0, 1, 1),)
    esperado = 0
    for x0, y0, dx, dy in passos:
        w, h = (largura - x0 + dx - 1) // dx, (altura - y0 + dy - 1) // dy
        if w and h:
            esperado += h * (1 + (w * bits + 7) // 8)
    if esperado > _PNG_MAX_PIXELS_BYTES:
        raise ValueError("Imagem da assinatura grande demais: reduza as dimensões e suba de novo")
    d, total, entrada = zlib.decompressobj(), 0, b"".join(idat)
    try:
        while entrada and not d.eof and total <= esperado:   # em pedacos: so' conta, nada fica na memoria
            total += len(d.decompress(entrada, 1 << 20))
            entrada = d.unconsumed_tail
    except zlib.error:
        return False
    return d.eof and not d.unused_data and total == esperado


def _jpg_integro(dados: bytes) -> bool:
    """Percorre o arquivo inteiro ate' o marcador de fim (EOI): segmentos com tamanho, quadro (SOF) valido antes
    da primeira varredura (SOS), dados de cada varredura (com `FF 00`, RSTn e preenchimento) e os segmentos entre
    varreduras (JPG progressivo). So' vale o EOI que e' marcador de verdade, depois de tudo completo; JPG cortado
    para no meio de um segmento ou da varredura. Nao decodifica a imagem: byte trocado dentro dos dados da
    varredura nao e' detectado."""
    pos, n, quadro, varredura = 2, len(dados), False, False
    while pos < n:
        if dados[pos] != 0xFF:
            if not varredura:
                return False
            pos = dados.find(b"\xff", pos)             # dados da varredura: so' interessa o proximo FF
            if pos == -1:
                return False
            continue
        if pos + 1 >= n:
            return False
        marcador = dados[pos + 1]
        if marcador == 0xFF:                           # preenchimento
            pos += 1
            continue
        if marcador == 0xD9:                           # EOI
            return quadro and varredura
        if marcador == 0x00 or 0xD0 <= marcador <= 0xD7:   # FF 00 e RSTn: so' dentro da varredura
            if not varredura:
                return False
            pos += 2
            continue
        if marcador == 0x01 or (marcador == 0xD8 and not varredura):   # TEM e SOI: sem tamanho
            pos += 2
            continue
        if pos + 4 > n:
            return False
        (tamanho,) = struct.unpack(">H", dados[pos + 2:pos + 4])
        if tamanho < 2 or pos + 2 + tamanho > n:
            return False
        if 0xC0 <= marcador <= 0xCF and marcador not in (0xC4, 0xC8, 0xCC):
            corpo = dados[pos + 4:pos + 2 + tamanho]
            if len(corpo) < 6:
                return False
            precisao, altura, largura, componentes = struct.unpack(">BHHB", corpo[:6])
            if (tamanho != 8 + 3 * componentes or not precisao or not altura or not largura
                    or not componentes):
                return False
            quadro = True
        elif marcador == 0xDA:
            if not quadro:
                return False
            varredura = True
        pos += 2 + tamanho
    return False


def gravar_assinatura(conn, usuario_id: int, dados: bytes) -> None:
    mime = _mime_imagem(dados)
    if not mime:
        raise ValueError("A assinatura tem que ser uma imagem PNG ou JPG")
    if len(dados) > ASSINATURA_MAX:
        raise ValueError("Imagem da assinatura acima de 1 MB")
    if not (_png_integro(dados) if mime == "image/png" else _jpg_integro(dados)):
        raise ValueError("A imagem da assinatura está incompleta ou corrompida. Salve a imagem de novo e "
                         "suba outra vez.")
    # temporario + rename (#441): o backup le a pasta sem trava, e o nome nao e' o sha256 (nada confere o conteudo);
    # `write_bytes` direto truncaria a assinatura antes de escrever, e o backup poderia guardar a metade
    destino = _arquivo_assinatura(usuario_id)
    _limpar_temporarios_de_assinatura(destino.parent)
    tmp = destino.with_name(f"{destino.name}.{os.getpid()}-{secrets.token_hex(4)}.tmp")
    try:
        tmp.write_bytes(dados)
        _evento_com_retentativa(conn, usuario_id, {"tamanho": len(dados), "sha256": hashlib.sha256(dados).hexdigest()},
                                lambda: os.replace(tmp, destino), GRAVAR_ASSINATURA_OCUPADA)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


# `usuario-<id>.<pid>-<aleatorio>.tmp`: so' o temporario que `gravar_assinatura` cria
_TMP_ASSINATURA = re.compile(r"usuario-\d+\.\d+-[0-9a-f]{8}\.tmp")
_TMP_ASSINATURA_VELHO_SEG = 3600
GRAVAR_ASSINATURA_OCUPADA = "Não foi possível gravar a assinatura agora; tente de novo"
_TENTATIVAS_TROCA = (0.1, 0.2, 0.4, 0.8)    # ~1,5 s no total, so' com o arquivo ocupado


def _limpar_temporarios_de_assinatura(pasta: Path) -> None:
    """Sobra de gravacao interrompida (processo morto entre escrever e renomear): ninguem mais a renomeia."""
    agora = time.time()
    for sobra in pasta.glob("usuario-*.tmp"):
        try:
            if _TMP_ASSINATURA.fullmatch(sobra.name) and agora - sobra.stat().st_mtime > _TMP_ASSINATURA_VELHO_SEG:
                sobra.unlink(missing_ok=True)
        except OSError:
            pass                # aberto por outra gravacao (ou ja' saiu): nao e' sobra


REMOVER_ASSINATURA_OCUPADA = "Não foi possível tirar a assinatura agora; tente de novo"


def _evento_com_retentativa(conn, usuario_id: int, depois: dict, mexer, recusa: str) -> None:
    """Evento `correio.assinatura` e mudanca no arquivo (`mexer`) na mesma transacao. `os.replace`/`unlink` sobre a
    assinatura que o backup esta' lendo falha com PermissionError no Windows (arquivo aberto): a transacao inteira e'
    desfeita (o rollback solta a trava de escrita do banco) e so' entao se espera para tentar de novo (#479: dormir
    dentro dela seguraria todas as outras gravacoes). O que persiste vira ValueError em portugues (422)."""
    for espera in (*_TENTATIVAS_TROCA, None):
        try:
            with db.mutacao(conn):
                auditoria.registrar(conn, usuario_id, "correio.assinatura", "usuario", usuario_id, None, depois)
                mexer()
            return
        except PermissionError:
            if espera is None:
                raise ValueError(recusa) from None
            time.sleep(espera)


def remover_assinatura(conn, usuario_id: int) -> None:
    arquivo = _arquivo_assinatura(usuario_id)
    if not arquivo.exists():
        return
    # missing_ok: outra remocao simultanea ja' tirou, nao e' erro
    _evento_com_retentativa(conn, usuario_id, {"removida": True}, lambda: arquivo.unlink(missing_ok=True),
                            REMOVER_ASSINATURA_OCUPADA)


# --- contatos para os destinatarios --------------------------------------------------------------------------

def _contatos_locais(conn, usuario_id: int) -> dict[str, str | None]:
    """email -> nome, do que a dashboard ja' conhece: usuarios, fiscais, faturamento das entidades, enderecos dos
    orgaos e das obras, e quem ja' recebeu e-mail pelo sistema."""
    out: dict[str, str | None] = {}

    def por(email, nome=None):
        e = (email or "").strip().lower()
        if _EMAIL.fullmatch(e) and (e not in out or (nome and not out[e])):
            out[e] = nome or out.get(e)

    for r in conn.execute("SELECT nome, email FROM usuarios WHERE ativo=1"):
        por(r["email"], r["nome"])
    for r in conn.execute("SELECT nome, email FROM contrato_fiscais WHERE email IS NOT NULL"):
        por(r["email"], r["nome"])
    textos = [r[0] for r in conn.execute("SELECT regras FROM orgaos WHERE regras IS NOT NULL")]
    textos += [r[0] for r in conn.execute("SELECT emails_faturamento FROM entidades WHERE emails_faturamento IS NOT NULL")]
    textos += [r[0] for r in conn.execute("SELECT destinatarios_extras FROM contratos WHERE destinatarios_extras IS NOT NULL")]
    textos += [r[0] for r in conn.execute("SELECT copia_extras FROM contratos WHERE copia_extras IS NOT NULL")]
    textos += [x for r in conn.execute("SELECT para, copia FROM envios") for x in r if x]
    textos += [r[0] for r in conn.execute("SELECT cco FROM envios WHERE usuario_id=? AND cco IS NOT NULL",
                                          (usuario_id,))]          # copia oculta de outra pessoa nao vaza
    for t in textos:
        for e in _EMAIL.findall(t):
            por(e)
    return out


def _diretorio(usuario_id: int, q: str, todos: bool) -> list[dict]:
    """Pessoas (/me/people) e usuarios da empresa (/users) pelo Graph. Sem a permissao (conta conectada antes
    de 2026-09-25) ou fora do ar: lista vazia, e ficam as sugestoes do cadastro."""
    cfg = configuracao()
    if cfg["simulador"] or not cfg["client_id"] or not conectado(usuario_id):
        return []
    c = ClienteCorreio(graph.Token(cfg["tenant"], cfg["client_id"], arquivo_token(usuario_id), ESCOPOS_DIRETORIO))
    out = []
    try:
        if q:
            r = c._json("GET", "/me/people?" + urllib.parse.urlencode({"$search": f'"{q}"', "$top": "10"}))
            for p in r.get("value", []):
                for e in p.get("scoredEmailAddresses") or []:
                    out.append({"nome": p.get("displayName"), "email": (e.get("address") or "").lower()})
        filtro = {"$select": "displayName,mail", "$top": "200" if todos else "10", "$orderby": "displayName"}
        if q:
            filtro["$search"] = f'"displayName:{q}" OR "mail:{q}"'
        r = c._json("GET", "/users?" + urllib.parse.urlencode(filtro), headers={"ConsistencyLevel": "eventual"})
        out += [{"nome": u.get("displayName"), "email": (u.get("mail") or "").lower()} for u in r.get("value", [])]
    except graph.ErroGraph as e:
        log.info("diretorio Microsoft indisponivel para o usuario %s: %s", usuario_id, e)
    return [x for x in out if _EMAIL.fullmatch(x["email"] or "")]


def contatos(conn, usuario_id: int, q: str = "", todos: bool = False) -> list[dict]:
    """Sugestoes de destinatario: cadastro da dashboard e diretorio Microsoft, sem repetir e-mail."""
    q = (q or "").strip().lower()
    vistos: dict[str, dict] = {}
    for e, nome in _contatos_locais(conn, usuario_id).items():
        if not q or q in e or q in (nome or "").lower():
            vistos[e] = {"nome": nome, "email": e}
    for x in _diretorio(usuario_id, q, todos):
        if x["email"] not in vistos or not vistos[x["email"]]["nome"]:
            vistos[x["email"]] = x
    lista = sorted(vistos.values(), key=lambda x: ((x["nome"] or x["email"]).lower()))
    if q:   # quem comeca com o texto vem primeiro, como no Outlook
        lista.sort(key=lambda x: not ((x["nome"] or "").lower().startswith(q) or x["email"].startswith(q)))
    return lista[:200 if todos else 10]


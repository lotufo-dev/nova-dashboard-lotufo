"""Envio da planilha/carta ao protocolo do orgao (issue #282; spec 2026-10-20 §2.1, passo 2). Tudo o que recusa
vem do servico (`planilha_envio`); aqui so' validacao de entrada e HTTP, no molde de `api_pleitos`."""
import sqlite3
import urllib.parse

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import arquivos, envio_reserva, graph, medicao_planilhas, planilha_envio, resposta_pedido, respostas_orgao
from app.api_auth import conexao
from app.api_espelhos import _emails
from app.api_medicoes import ID, _centavos, _erro_do_cliente, _medicao_existe, peca_validada
from app.api_protocolos import Sugeridos
from app.permissoes import exigir

router = APIRouter()


class PreviaIn(BaseModel):
    # #953: com as cartas montadas no passo o numero vem delas, e o campo pode ir vazio
    numero_oficio: str = Field("", max_length=40)


class AnexoConferido(BaseModel):
    nome: str = Field(max_length=300)
    tamanho: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")      # o conteudo conferido (gate Sol S5), como a previa devolve


class EnvioIn(BaseModel):
    # #953: com as cartas montadas no passo, o numero e' o da carta e vem vazio; sem elas, `_oficio` o exige
    numero_oficio: str = Field("", max_length=40)
    para: list[str] = Field(max_length=30)
    copia: list[str] = Field(max_length=30)
    cco: list[str] = Field(default_factory=list, max_length=30)
    assunto: str = Field(min_length=1, max_length=300)
    corpo: str = Field(max_length=20000)
    justificativa: str | None = Field(default=None, max_length=2000)
    # os anexos que a pessoa conferiu na previa (nome, tamanho e sha256): obrigatorio, como no envio da nota; mudou depois
    # dela, o envio recusa
    anexos_previa: list[AnexoConferido] = Field(max_length=60)
    # o Para e o Cc que a previa sugeriu; outra sugestao agora recusa
    sugeridos: Sugeridos | None = None
    # #953 (parte C): as pendencias que a pessoa viu e justificou na previa (as mensagens). A conferencia do assinado
    # termina sozinha e muda a lista: diferente da de agora, o envio recusa como os anexos (a tela reabre a previa).
    # Obrigatorio, como `anexos_previa`: a aba aberta antes do deploy recebe 422 e recarrega
    pendencias_previa: list[str] = Field(max_length=60)


@router.get("/api/medicoes/{mid}/respostas-orgao")
def respostas_do_orgao(mid: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                       conn: sqlite3.Connection = Depends(conexao)):
    """Issue #644: as respostas ja' registradas da medicao (o passo "Análise do órgão"). So' le o banco; quem le o
    e-mail e' `POST /api/correio/respostas/ler`, de quem enviou."""
    _medicao_existe(conn, mid)
    return respostas_orgao.da_medicao(conn, mid)


@router.get("/api/medicoes/{mid}/respostas-orgao/planilhas/{anexo_id}")
def baixar_planilha_da_resposta(mid: ID, anexo_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                                conn: sqlite3.Connection = Depends(conexao)):
    """#954: a planilha .xlsx guardada de uma resposta do orgao, pela medicao dona dela."""
    a = respostas_orgao.planilha(conn, mid, anexo_id)
    if a is None:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type=arquivos.MIME_XLSX, filename=a["nome"],
                        headers={"X-Content-Type-Options": "nosniff"})


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/classificacao")
def classificar_resposta(mid: ID, rid: ID, classificacao: str = Form(..., max_length=40),
                         texto: str | None = Form(None, max_length=respostas_orgao.TEXTO_MAX + 100),
                         arquivo: UploadFile | None = File(None), sem_arquivo: bool = Form(False),
                         usuario: dict = Depends(exigir("editar_cadastros")),
                         conn: sqlite3.Connection = Depends(conexao)):
    """#957 (P13): a classificacao da resposta, com um clique. "Outros" leva texto e/ou um documento (PDF ou .xlsx);
    o pedido (documento ou revisao) poe a medicao com a Lotufo na fila ate' o proximo envio."""
    _medicao_existe(conn, mid)
    anexo = peca_validada(arquivo) if arquivo is not None and arquivo.filename else None
    try:
        return respostas_orgao.classificar(conn, usuario["id"], mid, rid, classificacao, texto, anexo, sem_arquivo)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


class LinkMantidoIn(BaseModel):
    link: str = Field(min_length=1, max_length=500)


@router.post("/api/medicoes/{mid}/siga-link-mantido")
def manter_o_link_do_siga(mid: ID, dados: LinkMantidoIn, usuario: dict = Depends(exigir("editar_cadastros")),
                          conn: sqlite3.Connection = Depends(conexao)):
    """O orgao mandou outro link do SIGA e a pessoa conferiu: o processo da medicao continua o de agora."""
    _medicao_existe(conn, mid)
    try:
        respostas_orgao.manter_o_link(conn, usuario["id"], mid, dados.link)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


class RespondiForaIn(BaseModel):
    dia: str = Field(min_length=10, max_length=10)


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/respondi-por-fora")
def respondi_por_fora(mid: ID, rid: ID, dados: RespondiForaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """#1017: o pedido respondido fora do sistema fecha com o dia e quem registrou, sem trocar a classificacao."""
    _medicao_existe(conn, mid)
    try:
        return respostas_orgao.respondi_por_fora(conn, usuario["id"], mid, rid, dados.dia)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/reabrir")
def reabrir_pedido(mid: ID, rid: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                   conn: sqlite3.Connection = Depends(conexao)):
    """#1017: o pedido fechado volta a contar daqui em diante (o "vou verificar" que fechou sem atender)."""
    _medicao_existe(conn, mid)
    try:
        return respostas_orgao.reabrir(conn, usuario["id"], mid, rid)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


def _resposta_existe(conn, mid: int, rid: int) -> None:
    _medicao_existe(conn, mid)
    try:
        resposta_pedido.recusa(conn, mid, rid)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None


@router.get("/api/medicoes/{mid}/respostas-orgao/{rid}/resposta")
def resposta_ao_pedido(mid: ID, rid: ID, usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
                       conn: sqlite3.Connection = Depends(conexao)):
    """#1017: o que a janela "Responder com documento" mostra antes de montar o e-mail."""
    _resposta_existe(conn, mid, rid)
    return resposta_pedido.situacao(conn, mid, rid)


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/arquivos")
def anexar_na_resposta(mid: ID, rid: ID, arquivo: UploadFile = File(...),
                       usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    _resposta_existe(conn, mid, rid)
    nome, dados, ext = peca_validada(arquivo)
    try:
        return resposta_pedido.anexar(conn, usuario["id"], mid, rid, nome, dados, ext)
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/arquivos/{aid}/tirar")
def tirar_da_resposta(mid: ID, rid: ID, aid: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    _resposta_existe(conn, mid, rid)
    try:
        return resposta_pedido.tirar(conn, usuario["id"], mid, rid, aid)
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except LookupError as e:
        raise HTTPException(404, str(e)) from None


class EscolhaIn(BaseModel):
    documentos: list[str] = Field(default_factory=list, max_length=40)


class RespostaPedidoIn(EscolhaIn):
    para: list[str] = Field(max_length=30)
    copia: list[str] = Field(max_length=30)
    cco: list[str] = Field(default_factory=list, max_length=30)
    assunto: str = Field(min_length=1, max_length=300)
    corpo: str = Field(max_length=20000)
    anexos_previa: list[AnexoConferido] = Field(max_length=60)


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/resposta/previa")
def previa_resposta_ao_pedido(mid: ID, rid: ID, dados: EscolhaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                              conn: sqlite3.Connection = Depends(conexao)):
    """#1017: o e-mail da resposta com documento, na conversa da nota."""
    _resposta_existe(conn, mid, rid)
    try:
        return resposta_pedido.previa(conn, mid, rid, dados.documentos, remetente=usuario.get("email"))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/respostas-orgao/{rid}/resposta")
def enviar_resposta_ao_pedido(mid: ID, rid: ID, dados: RespostaPedidoIn,
                              usuario: dict = Depends(exigir("editar_cadastros")),
                              conn: sqlite3.Connection = Depends(conexao)):
    _resposta_existe(conn, mid, rid)
    try:
        return resposta_pedido.enviar(
            conn, {"id": usuario["id"], "email": usuario["email"]}, mid, rid, dados.documentos, _emails(dados.para),
            _emails(dados.copia), dados.assunto.strip(), dados.corpo, [a.model_dump() for a in dados.anexos_previa],
            cco=_emails(dados.cco))
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except planilha_envio.AnexosMudaram as e:
        conn.rollback()
        raise HTTPException(422, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except (ValueError, graph.ErroGraph) as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None


@router.get("/api/medicoes/{mid}/respostas-orgao/arquivos/{arquivo_id}")
def baixar_arquivo_da_resposta(mid: ID, arquivo_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                               conn: sqlite3.Connection = Depends(conexao)):
    """#957: o documento anexado ao classificar a resposta como "Outros"."""
    a = respostas_orgao.arquivo_da_resposta(conn, mid, arquivo_id)
    if a is None:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    mime = arquivos.MIME_XLSX if a["arquivo"].endswith(".xlsx") else arquivos.MIME
    return FileResponse(caminho, media_type=mime, filename=a["nome"], headers={"X-Content-Type-Options": "nosniff"})


class UsarComoVersaoIn(BaseModel):
    # o total da medicao nesta planilha, que a pessoa conferiu (o leitor nao o achou)
    valor: str = Field(min_length=1, max_length=40)


@router.post("/api/medicoes/{mid}/respostas-orgao/planilhas/{anexo_id}/usar", status_code=201)
def usar_planilha_da_resposta(mid: ID, anexo_id: ID, dados: UsarComoVersaoIn,
                              usuario: dict = Depends(exigir("editar_cadastros")),
                              conn: sqlite3.Connection = Depends(conexao)):
    """#954: "Usar como versão" na planilha da resposta que o leitor nao leu: ela vira a proxima versao, com o total
    que a pessoa informa. A que o leitor leu ja' virou versao sozinha na leitura da resposta."""
    _medicao_existe(conn, mid)
    try:
        r = medicao_planilhas.usar_recebida(conn, usuario["id"], mid, anexo_id, _centavos(dados.valor))
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    medicao_planilhas.ler_grupos_da_recebida(conn, usuario["id"], r)     # depois do registro, como a revisao
    return r


@router.get("/api/medicoes/{mid}/envio-planilha/numero")
def numero_da_carta(mid: ID, usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
                    conn: sqlite3.Connection = Depends(conexao)):
    """O nº escrito na carta pronta e assinada, para a janela de envio nao pedir o que a carta ja' diz."""
    _medicao_existe(conn, mid)
    return {"na_carta": planilha_envio.numero_da_carta(conn, mid)}


@router.post("/api/medicoes/{mid}/envio-planilha/previa")
def previa(mid: ID, dados: PreviaIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    try:
        return planilha_envio.previa(conn, mid, dados.numero_oficio, remetente=usuario.get("email"))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.get("/api/medicoes/{mid}/envio-planilha/pacote")
def pacote(mid: ID, numero_oficio: str = Query("", max_length=40),
           usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """Issue #954: o pacote do orgao que recebe pelo portal (zip com as cartas, a planilha e os documentos). So' le."""
    _medicao_existe(conn, mid)
    try:
        nome, dados = planilha_envio.pacote(conn, mid, numero_oficio)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return Response(dados, media_type="application/zip", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(nome)}", "Cache-Control": "no-store"})


@router.post("/api/medicoes/{mid}/envio-planilha")
def enviar(mid: ID, dados: EnvioIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    try:
        eid = planilha_envio.enviar(
            conn, {"id": usuario["id"], "email": usuario["email"]}, mid, dados.numero_oficio, _emails(dados.para),
            _emails(dados.copia), dados.assunto.strip(), dados.corpo, [a.model_dump() for a in dados.anexos_previa],
            dados.justificativa, cco=_emails(dados.cco), pendencias_previa=dados.pendencias_previa,
            sugeridos=dados.sugeridos and dados.sugeridos.model_dump())
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except planilha_envio.AnexosMudaram as e:      # a tela reabre a previa pelo `codigo`, como no envio da nota
        conn.rollback()
        raise HTTPException(422, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except (ValueError, graph.ErroGraph) as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    # #954: a revisao respondida na conversa diz se ficou nela (None no primeiro envio)
    return {"envio_id": eid, "na_conversa": planilha_envio.na_conversa(conn, eid), **planilha_envio.situacao(conn, mid)}


class ComplementoIn(BaseModel):
    sugeridos: Sugeridos | None = None
    para: list[str] = Field(max_length=30)
    copia: list[str] = Field(max_length=30)
    cco: list[str] = Field(default_factory=list, max_length=30)
    assunto: str = Field(min_length=1, max_length=300)
    corpo: str = Field(max_length=20000)
    anexos_previa: list[AnexoConferido] = Field(max_length=60)


@router.post("/api/medicoes/{mid}/envio-planilha/complemento/previa")
def previa_complemento(mid: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                       conn: sqlite3.Connection = Depends(conexao)):
    """Issue #954 (P14): o e-mail dos documentos novos, em resposta na conversa da medicao."""
    _medicao_existe(conn, mid)
    try:
        return planilha_envio.previa_complemento(conn, mid, remetente=usuario.get("email"))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/envio-planilha/complemento")
def enviar_complemento(mid: ID, dados: ComplementoIn, usuario: dict = Depends(exigir("editar_cadastros")),
                       conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    try:
        r = planilha_envio.enviar_complemento(
            conn, {"id": usuario["id"], "email": usuario["email"]}, mid, _emails(dados.para), _emails(dados.copia),
            dados.assunto.strip(), dados.corpo, [a.model_dump() for a in dados.anexos_previa], cco=_emails(dados.cco),
            sugeridos=dados.sugeridos and dados.sugeridos.model_dump())
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except planilha_envio.AnexosMudaram as e:
        conn.rollback()
        raise HTTPException(422, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except (ValueError, graph.ErroGraph) as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    return {**r, **planilha_envio.situacao(conn, mid)}


@router.post("/api/medicoes/{mid}/envio-planilha/pecas")
def peca(mid: ID, tipo: str = Form(..., max_length=40), arquivo: UploadFile = File(...),
         usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    nome, dados, ext = peca_validada(arquivo)
    try:
        planilha_envio.adicionar_peca(conn, usuario["id"], mid, tipo, nome, dados, ext)
    except envio_reserva.EnvioEmAndamento as e:     # e-mail saindo (ou preso): as pecas nao mudam
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return planilha_envio.situacao(conn, mid)


@router.post("/api/medicoes/{mid}/envio-planilha/pecas/{peca_id}/remover")
def remover_peca(mid: ID, peca_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                 conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    try:
        planilha_envio.remover_peca(conn, usuario["id"], mid, peca_id)
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return planilha_envio.situacao(conn, mid)

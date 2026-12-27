"""As cartas da medicao escritas pelo sistema (issue #953). A regra e' do servico (`cartas_medicao`); aqui so' a
validacao de entrada e o HTTP: o bloco "Cartas" do passo, a previa, o PDF montado, o assinado, a carta pronta (obra sem
texto cadastrado) e os arquivos da planilha que entram nas cartas."""
import datetime
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import arquivos, cartas_medicao, conferencia_cartas, envio_reserva, pdfs
from app.api_auth import conexao
from app.api_medicoes import ID, TETO_PLANILHA_XLSX, _medicao_existe
from app.permissoes import exigir

router = APIRouter()
Linha = Field(min_length=1, max_length=cartas_medicao.TETO_LINHA)


class CartaIn(BaseModel):
    numero_oficio: str = Field(min_length=1, max_length=40)
    data: datetime.date | None = None
    destinatario: list[str] = Field(min_length=1, max_length=cartas_medicao.TETO_LINHAS)
    ac: list[str] = Field(default_factory=list, max_length=cartas_medicao.TETO_LINHAS)
    ac_sugerido: list[str] | None = Field(default=None, max_length=cartas_medicao.TETO_LINHAS)   # o de quando a janela abriu
    referencia: str = Field(min_length=1, max_length=cartas_medicao.TETO_REFERENCIA)
    assunto: str = Linha
    vocativo: str = Linha
    corpo: str = Field(min_length=1, max_length=cartas_medicao.TETO_CORPO)


def _linhas(lista: list[str], campo: str) -> list[str]:
    out = [x.strip() for x in lista if x.strip()]
    if any(len(x) > cartas_medicao.TETO_LINHA for x in out):
        raise HTTPException(422, f"{campo}: linha com mais de {cartas_medicao.TETO_LINHA} caracteres")
    return out


Papel = Literal["medicao", "reajuste", "medicao_reajuste"]


def _arquivo(rel: str | None, nome: str, mime: str = arquivos.MIME) -> FileResponse:
    if not rel:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(rel)
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type=mime, filename=nome, headers={"X-Content-Type-Options": "nosniff"})


def _campos(dados: "CartaIn") -> dict:
    campos = dados.model_dump()
    campos["data"] = dados.data.isoformat() if dados.data else None
    campos["destinatario"] = _linhas(dados.destinatario, "destinatario")
    campos["ac"] = _linhas(dados.ac, "ac")
    if dados.ac_sugerido is not None:
        campos["ac_sugerido"] = _linhas(dados.ac_sugerido, "ac_sugerido")
    if not campos["destinatario"]:
        raise HTTPException(422, "Informe o destinatário da carta")
    return campos


@router.get("/api/medicoes/{mid}/cartas")
def cartas(mid: ID, numero: str | None = Query(None, max_length=40),
           usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """O bloco "Cartas" do passo: as cartas da medicao com o texto a conferir, a situacao de cada uma e os arquivos da
    planilha que entram nelas. Com `numero` (o digitado para a primeira carta), cada carta vem com o seu numero: a
    segunda recebe o seguinte, e `usos` avisa o que ja' o usa."""
    _medicao_existe(conn, mid)
    try:
        r = cartas_medicao.estado(conn, mid)
        if numero and numero.strip() and r["cartas"]:
            for c, n in zip(r["cartas"], cartas_medicao.numeros(conn, mid, numero, len(r["cartas"])), strict=True):
                c.update(n)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return r


@router.get("/api/medicoes/{mid}/cartas/numero")
def numero(mid: ID, numero: str = Query(..., min_length=1, max_length=40), data: datetime.date | None = None,
           papel: Papel | None = None, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """Um numero de carta como sai nela e onde mais ja' foi usado (aviso, nao trava). O ano e' o da data da carta.
    `papel`: a carta que se numera, para avisar do numero igual ao da outra carta da medicao."""
    _medicao_existe(conn, mid)
    try:
        return cartas_medicao.numero(conn, mid, numero, data, papel)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/cartas/{papel}/previa")
def previa(mid: ID, papel: Papel, dados: CartaIn,
           usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """O PDF da carta com o que a pessoa conferiu e editou. So' para olhar: nao grava nem numera nada."""
    _medicao_existe(conn, mid)
    campos = _campos(dados)
    try:
        pdf = cartas_medicao.gerar(conn, mid, papel, campos)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return Response(pdf, media_type=arquivos.MIME, headers={
        "Content-Disposition": 'inline; filename="carta-previa.pdf"', "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"})


def _gravando(faz):
    """Os erros de quem grava: e-mail saindo (ou preso) trava a carta, que e' a que vai nele (409); o resto, 422."""
    try:
        return faz()
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/medicoes/{mid}/cartas/{papel}/montar")
def montar(mid: ID, papel: Papel, dados: CartaIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    """"Montar PDF": a carta com o texto conferido, o PDF da planilha e os documentos "vai no oficio", com as ancoras
    do DocuSign. Grava uma montagem nova; o assinado da anterior deixa de valer."""
    _medicao_existe(conn, mid)
    campos = _campos(dados)
    r = _gravando(lambda: cartas_medicao.montar(conn, usuario["id"], mid, papel, campos))
    return {**r, **cartas_medicao.estado(conn, mid)}


@router.get("/api/medicoes/{mid}/cartas/{carta_id}/{qual}")
def baixar(mid: ID, carta_id: ID, qual: Literal["montado", "assinado"],
           usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    a = cartas_medicao.carta_da_medicao(conn, mid, carta_id)
    if a is None:
        raise HTTPException(404, "Carta não encontrada")
    numero_ = a["numero_oficio"] or "carta"
    sufixo = "" if qual == "montado" else " - assinada"
    return _arquivo(a[f"{qual}_arquivo"], f"{numero_} - {cartas_medicao.ROTULO[a['papel']]}{sufixo}.pdf")


@router.post("/api/medicoes/{mid}/cartas/{papel}/assinada")
def assinada(mid: ID, papel: Papel, arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    """O PDF montado de volta do DocuSign."""
    _medicao_existe(conn, mid)
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE))
    arquivos.conferir_bytes_parseaveis(pdf, pacote=True)
    conferencia_cartas.disparar(*_gravando(lambda: cartas_medicao.receber_assinado(conn, usuario["id"], mid, papel, pdf)))
    return cartas_medicao.estado(conn, mid)


@router.post("/api/medicoes/{mid}/cartas/pronta")
def pronta(mid: ID, arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    """Obra sem texto da carta cadastrado (Q14): a carta pronta e assinada, anexada no passo."""
    _medicao_existe(conn, mid)
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE))
    arquivos.conferir_bytes_parseaveis(pdf, pacote=True)
    conferencia_cartas.disparar(*_gravando(lambda: cartas_medicao.anexar_pronta(conn, usuario["id"], mid, pdf)))
    return cartas_medicao.estado(conn, mid)


@router.post("/api/medicoes/{mid}/cartas/{carta_id}/conferir")
def conferir(mid: ID, carta_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    """"Tentar novamente" (Q6): so' quando a conferencia do assinado nao terminou, na carta vigente de medicao que se
    edita. A que terminou nao roda de novo: para conferir outro arquivo, troca-se o anexo (409)."""
    _medicao_existe(conn, mid)
    try:
        rodada = cartas_medicao.conferir_de_novo(conn, usuario["id"], mid, carta_id)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(409, str(e)) from None
    conferencia_cartas.disparar(carta_id, rodada)
    return cartas_medicao.estado(conn, mid)


def arquivo_validado(tipo: str, arquivo: UploadFile) -> tuple[str, bytes]:
    """Um arquivo da planilha (`cartas_medicao.ARQUIVOS`): (nome, bytes), conferido pelo tipo. Tambem na abertura."""
    if tipo not in cartas_medicao.ARQUIVOS:
        raise HTTPException(422, "Arquivo desconhecido: use o PDF da planilha, a planilha de reajuste ou o PDF dela")
    nome = (arquivo.filename or cartas_medicao.ARQUIVOS[tipo][0])[-200:]
    if cartas_medicao.ARQUIVOS[tipo][1] == "xlsx":
        return arquivos.anexo_que_abre(arquivo, TETO_PLANILHA_XLSX, "xlsx")
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE))
    arquivos.conferir_bytes_parseaveis(pdf, pacote=True)
    return nome, pdf


@router.post("/api/medicoes/{mid}/planilha-arquivos")
def anexar_arquivo(mid: ID, tipo: str = Form(..., max_length=40), arquivo: UploadFile = File(...),
                   usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """O PDF da planilha, a planilha de reajuste ou o PDF dela; anexar de novo troca o anterior."""
    _medicao_existe(conn, mid)
    nome, dados = arquivo_validado(tipo, arquivo)
    _gravando(lambda: cartas_medicao.anexar_arquivo(conn, usuario["id"], mid, tipo, nome, dados))
    return cartas_medicao.estado(conn, mid)


@router.post("/api/medicoes/{mid}/planilha-arquivos/{arquivo_id}/remover")
def remover_arquivo(mid: ID, arquivo_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                    conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    _gravando(lambda: cartas_medicao.remover_arquivo(conn, usuario["id"], mid, arquivo_id))
    return cartas_medicao.estado(conn, mid)


@router.get("/api/medicoes/{mid}/planilha-arquivos/{arquivo_id}")
def baixar_arquivo(mid: ID, arquivo_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, mid)
    a = cartas_medicao.arquivo(conn, mid, arquivo_id)
    if a is None:
        raise HTTPException(404, "Arquivo não encontrado")
    xlsx = cartas_medicao.ARQUIVOS[a["tipo"]][1] == "xlsx"
    return _arquivo(a["arquivo"], a["nome"], arquivos.MIME_XLSX if xlsx else arquivos.MIME)

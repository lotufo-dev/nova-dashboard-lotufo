"""Nota fiscal na medicao (spec §3 passo 3, §7.1): anexar PDF, digitar quando nao le, declarar completo,
vincular nota do RM e validar (issue #996)."""
import datetime
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import arquivos, desfazer, dinheiro, frc, leitura_pdf, medicoes, notas, notas_envio, sincronizacao_rm
from app.api_auth import conexao
from app.api_medicoes import ID, MAX_INT64, _erro_do_cliente, _medicao_existe
from app.permissoes import exigir

router = APIRouter()


class ManualIn(BaseModel):
    documento_id: int = Field(ge=1, le=MAX_INT64)
    numero: int = Field(ge=1, le=999_999_999)
    emissao: datetime.date
    valor: str = Field(min_length=1, max_length=40)
    emissor: Literal["lotufo", "outra"] | None = None       # obra de consorcio: quem emitiu a nota


class DocumentoIn(BaseModel):
    documento_id: int = Field(ge=1, le=MAX_INT64)


class JustificativaIn(BaseModel):
    justificativa: str = Field(min_length=1, max_length=1000)


def _bytes_validados(arquivo: UploadFile) -> bytes:
    """Tipo, `%PDF-` e teto de 10 MB (415/413, como o upload de certidao)."""
    return b"".join(arquivos.blocos_validados(arquivo))


@router.get("/api/medicoes/{medicao_id}/notas")
def listar(medicao_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    m = medicoes.detalhe(conn, medicao_id)
    # issue #996: a conferencia de cada nota com PDF contra o espelho vigente de AGORA (o espelho gerado de novo muda o
    # resultado sem novo anexo), as notas que esperam o "Validar" e de que resposta do faturamento veio cada PDF
    atuais = notas.conferencias_atuais(conn, medicao_id)
    da_resposta = {r[0] for r in conn.execute(
        "SELECT nota_id FROM medicao_resposta_notas WHERE medicao_id=? AND nota_id IS NOT NULL", (medicao_id,))}
    # a que a impressao mostra cancelada segue na lista ate' o RM: a tela diz que ela nao conta e se a nova ja' chegou
    canceladas = {n["id"]: n["falta_a_nova"] for n in notas.canceladas_ligadas(conn, medicao_id)}
    lista = [{**n, "conferencia": atuais.get(n["nota_id"], n["conferencia"]), "pela_resposta": n["nota_id"] in da_resposta,
              "cancelada": n["nota_id"] in canceladas, "falta_a_nova": canceladas.get(n["nota_id"], False)}
             for n in sincronizacao_rm.notas_da_medicao(conn, medicao_id)]
    de_outra = notas.documentos_de_outra_empresa(conn, medicao_id)
    return {"esperadas": notas.esperadas(conn, medicao_id),
            "notas": lista,
            "faltam": notas.faltam(conn, medicao_id),
            "anexar_de_novo": notas.pede_o_pdf_de_novo(conn, medicao_id),
            # em consorcio, o dito de outra empresa fica na lista sem pedir os dados
            "documentos_sem_nota": [{**d, "outra_empresa": d["documento_id"] in de_outra}
                                    for d in notas.documentos_sem_nota(conn, medicao_id)],
            "documentos_de_fora": notas.documentos_de_fora(conn, medicao_id),
            "consorcio": frc.de_consorcio(conn, medicao_id),        # a nota digitada precisa dizer quem a emitiu
            "pode_declarar": m["estado"] in medicoes.ESTADOS_ESPELHO,
            "a_validar": notas.a_validar(conn, medicao_id)}


@router.post("/api/medicoes/{medicao_id}/notas", status_code=201)
def anexar(medicao_id: ID, arquivo: UploadFile = File(...), tipo_doc: str = Form("nfs"),
           usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """Arrasta a nota (ou a FRC): o PDF e' lido em subprocesso com limite de tempo; PDF hostil vira 415."""
    _medicao_existe(conn, medicao_id)
    pdf = _bytes_validados(arquivo)
    try:
        # issue #1072: no par execucao + reajuste, a nota vai para a metade a que pertence
        return notas.anexar_no_par(conn, usuario, medicao_id, pdf, arquivo.filename or "nota.pdf", tipo_doc)
    except leitura_pdf.TextoInadequado as e:
        raise HTTPException(415, str(e)) from e
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


@router.post("/api/medicoes/{medicao_id}/notas/manual")
def manual(medicao_id: ID, dados: ManualIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        notas.conferir_emissor_da_digitada(conn, medicao_id, dados.emissor)
        valor = dinheiro.parse_brl(dados.valor)
        return notas.registrar_manual(conn, usuario, medicao_id, dados.documento_id, dados.numero,
                                      dados.emissao.isoformat(), valor)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)


@router.post("/api/medicoes/{medicao_id}/notas/documentos/{documento_id}/tirar")
def tirar_documento(medicao_id: ID, documento_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                    conn: sqlite3.Connection = Depends(conexao)):
    """O PDF de nota de empresa fora do contrato, solto por engano em Notas, sai do envio e fica como documento da medicao."""
    _medicao_existe(conn, medicao_id)
    try:
        notas.tirar_documento_de_fora(conn, usuario, medicao_id, documento_id)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


@router.post("/api/medicoes/{medicao_id}/notas/documentos/{documento_id}/desfazer-remocao")
def desfazer_remocao_documento(medicao_id: ID, documento_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                               conn: sqlite3.Connection = Depends(conexao)):
    """O Desfazer do "Tirar das notas": 403 de outro usuario, 409 do prazo passado, do ja' desfeito e da medicao que ja' foi ao
    orgao, 422 do resto."""
    _medicao_existe(conn, medicao_id)
    try:
        notas.desfazer_tirar_documento_de_fora(conn, usuario, medicao_id, documento_id)
    except desfazer.SemPermissao as e:
        conn.rollback()
        raise HTTPException(403, str(e)) from None
    except desfazer.NaoDesfaz as e:
        conn.rollback()
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


@router.post("/api/medicoes/{medicao_id}/notas/de-outra-empresa")
def de_outra_empresa(medicao_id: ID, dados: DocumentoIn, usuario: dict = Depends(exigir("editar_cadastros")),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Obra de consorcio: o PDF sem leitura e' de outra empresa e fica so' como arquivo."""
    _medicao_existe(conn, medicao_id)
    try:
        notas.dizer_de_outra_empresa(conn, usuario, medicao_id, dados.documento_id)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


@router.post("/api/medicoes/{medicao_id}/notas/completa")
def completa(medicao_id: ID, dados: JustificativaIn, usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        notas.declarar_completa(conn, usuario, medicao_id, dados.justificativa)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True, "estado": medicoes.detalhe(conn, medicao_id)["estado"]}


class DesfazerIn(BaseModel):
    motivo: str = Field(min_length=1, max_length=1000)


@router.post("/api/medicoes/{medicao_id}/notas/alocacoes/{alocacao_id}/desfazer")
def desfazer_vinculo(medicao_id: ID, alocacao_id: ID, dados: DesfazerIn, usuario: dict = Depends(exigir("administrar")),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Issue #71: so' o admin desfaz o vinculo de uma nota com a medicao, com motivo (auditado)."""
    _medicao_existe(conn, medicao_id)
    try:
        sincronizacao_rm.desalocar(conn, usuario["id"], medicao_id, alocacao_id, dados.motivo)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True, "estado": medicoes.detalhe(conn, medicao_id)["estado"]}


class LiberarIn(BaseModel):
    justificativa: str = Field(max_length=2000)


@router.get("/api/medicoes/{medicao_id}/par")
def par(medicao_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
        conn: sqlite3.Connection = Depends(conexao)):
    """Issue #188: a execucao e o reajuste da mesma competencia na pagina da medicao (notas, espera, liberacao)."""
    _medicao_existe(conn, medicao_id)
    return notas_envio.par(conn, medicao_id)


@router.post("/api/medicoes/{medicao_id}/envio-sem-a-outra")
def envio_sem_a_outra(medicao_id: ID, dados: LiberarIn, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #188: saida de emergencia, com justificativa; a metade pronta segue sem esperar a outra."""
    _medicao_existe(conn, medicao_id)
    try:
        notas_envio.liberar_sem_a_outra(conn, usuario["id"], medicao_id, dados.justificativa)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    return {"ok": True}


class FrcIn(BaseModel):
    numero: int = Field(ge=1, le=99_999)


@router.get("/api/medicoes/{medicao_id}/frc")
def frc_situacao(medicao_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                 conn: sqlite3.Connection = Depends(conexao)):
    """FRC da medicao de consorcio: notas esperadas (anexada ou falta), numero sugerido e a FRC gerada."""
    _medicao_existe(conn, medicao_id)
    return frc.situacao(conn, medicao_id)


@router.post("/api/medicoes/{medicao_id}/frc")
def frc_gerar(medicao_id: ID, dados: FrcIn, usuario: dict = Depends(exigir("editar_cadastros")),
              conn: sqlite3.Connection = Depends(conexao)):
    _medicao_existe(conn, medicao_id)
    try:
        r = frc.gerar(conn, usuario, medicao_id, dados.numero)
    except ValueError as e:
        raise _erro_do_cliente(conn, e)
    # `mantida`: a assinada vale para a mesma fatura, e nada foi gerado
    return {**frc.situacao(conn, medicao_id), "mantida": r["mantida"]}


@router.get("/api/medicoes/{medicao_id}/frc/{formato}")
def frc_baixar(medicao_id: ID, formato: str, _=Depends(exigir("ver_paineis", com_csrf=False)),
               conn: sqlite3.Connection = Depends(conexao)):
    if formato not in ("pdf", "xlsx"):
        raise HTTPException(404, "Arquivo não encontrado")
    _medicao_existe(conn, medicao_id)
    # issue #169: a FRC que ja' nao bate com as notas nao se baixa (seria assinada com os valores velhos)
    vigente = frc.situacao(conn, medicao_id).get("frc")
    if vigente and vigente["desatualizada"]:
        raise HTTPException(409, frc.DESATUALIZADA)
    try:
        caminho = frc.arquivo(conn, medicao_id, formato)
    except ValueError:
        caminho = None
    if caminho is None:
        raise HTTPException(404, "FRC ainda não gerada")
    tipo = arquivos.MIME if formato == "pdf" else arquivos.MIME_XLSX
    return FileResponse(caminho, media_type=tipo, filename=frc.nome_arquivo(conn, medicao_id, formato),
                        headers={"X-Content-Type-Options": "nosniff"})


class NotaVista(BaseModel):
    nota_id: int
    diferencas: list[dict]


class ValidarIn(BaseModel):
    confirmar: bool = False
    vistas: list[NotaVista] | None = None       # as notas e as diferencas que a tela mostrava


@router.post("/api/medicoes/{medicao_id}/notas/validar")
def validar(medicao_id: ID, dados: ValidarIn, usuario: dict = Depends(exigir("editar_cadastros")),
            conn: sqlite3.Connection = Depends(conexao)):
    """Issue #996: o "Validar" do passo Notas. 409 no grupo 3 (nao segue), no grupo 2 sem a confirmacao da janela e
    quando nada espera mais (o outro clique ao mesmo tempo ja' validou)."""
    _medicao_existe(conn, medicao_id)
    try:
        return notas.validar(conn, usuario, medicao_id, dados.confirmar,
                             None if dados.vistas is None else [v.model_dump() for v in dados.vistas])
    except (notas.NaoSegue, notas.ConfirmarDiferencas, medicoes.Mudou) as e:
        conn.rollback()
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        if str(e) == notas.NADA_A_VALIDAR:
            conn.rollback()
            raise HTTPException(409, str(e)) from None
        raise _erro_do_cliente(conn, e)

"""Pleitos de reajuste, prazo e conclusao (bloco 7; spec 2026-09-21 §5.2, §7.2 a §7.4). Tudo o que recusa
vem do servico (`pleitos`); aqui so' validacao de entrada e HTTP, no molde de `api_protocolos`."""
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, StrictInt

from app import arquivos, cartas_externas, envio_reserva, graph, leitura_planilha_reajuste, pdfs, pleitos, prazos, protocolo, reajuste, siga
from app.api_auth import conexao
from app.api_espelhos import _emails
from app.api_medicoes import ID, MAX_INT64, _contrato_existe
from app.api_planilha_envio import AnexoConferido
from app.permissoes import exigir

router = APIRouter()
TETO_PLANILHA = 25 * 1024 * 1024


class CriarIn(BaseModel):
    tipo: Literal["reajuste", "prazo", "conclusao"]
    numero_oficio: str = Field(min_length=1, max_length=40)
    data_base_mes: str | None = Field(default=None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")  # A-14: \d casa "٢٠٢٤"
    dias: int | None = Field(default=None, gt=0, le=3650)
    justificativa: str | None = Field(default=None, max_length=20000)


class ReemitirIn(BaseModel):
    reemissao: Literal["reiteracao", "cronograma"]
    numero_oficio: str = Field(min_length=1, max_length=40)


Sha = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class PedidoVistoIn(BaseModel):
    """O que a janela mostrava: todos obrigatorios, nulo quando nao havia."""
    numero_oficio: str | None = Field(max_length=40)
    dias: int | None
    justificativa: str | None = Field(max_length=20000)
    montado_sha256: str | None = Field(pattern=r"^[0-9a-f]{64}$")
    assinado_sha256: str | None = Field(pattern=r"^[0-9a-f]{64}$")


class CorrigirIn(BaseModel):
    numero_oficio: str = Field(min_length=1, max_length=40)
    dias: int | None = Field(default=None, gt=0, le=3650)
    justificativa: str | None = Field(default=None, max_length=20000)
    visto: PedidoVistoIn


class MontarIn(BaseModel):
    corpo: str | None = Field(default=None, max_length=20000)
    carta_vista: str | None = Sha       # o `montado_sha256` que a tela mostrava; nulo, nenhuma carta montada
    assinada_vista: str | None = Sha    # o `assinado_sha256`, conferido junto dela


class EnvioIn(BaseModel):
    para: list[str] = Field(max_length=30)
    copia: list[str] = Field(max_length=30)
    cco: list[str] = Field(default_factory=list, max_length=30)
    assunto: str = Field(min_length=1, max_length=300)
    corpo: str = Field(max_length=20000)
    justificativa: str | None = Field(default=None, max_length=2000)
    # o que a pessoa conferiu na previa: obrigatorio, como no envio da planilha/carta; mudou depois dela, o envio recusa
    anexos_previa: list[AnexoConferido] = Field(max_length=60)
    pendencias_previa: list[str] = Field(max_length=60)


class DescartarIn(BaseModel):
    motivo: str = Field(min_length=1, max_length=500)


class LinhaPrevisaoIn(BaseModel):
    competencia: str = Field(max_length=7)
    valor_centavos: StrictInt          # 1.5 nao vira 1: dinheiro chega em centavos inteiros ou nao chega


class PrevisaoDigitadaIn(BaseModel):
    # sem campo de origem: a digitada e' sempre 'manual'; a 'pleito' so' nasce da planilha relida no servidor
    linhas: list[LinhaPrevisaoIn] = Field(max_length=pleitos.MAX_COMPETENCIAS)


def _existe(conn, pid: int) -> None:
    if not 1 <= pid <= MAX_INT64 or conn.execute("SELECT 1 FROM pleitos WHERE id=?", (pid,)).fetchone() is None:
        raise HTTPException(404, "Pleito não encontrado")


def _detalhe(conn, pid: int) -> dict:
    d = pleitos.detalhe(conn, pid)
    if d["origem"] == "sistema" and d["situacao"] not in ("enviado", "descartado"):
        try:        # tambem com a carta montada: a tela oferece trazer o texto com os dados de agora
            d["corpo_padrao"] = pleitos.corpo_padrao(conn, pid)
        except ValueError as e:
            d["corpo_padrao"] = None
            if not d["corpo_carta"]:
                d["erro_carta"] = str(e)
    return d


def _arquivo(rel: str | None, nome: str) -> FileResponse:
    if not rel:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(rel)
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type=arquivos.MIME, filename=nome, headers={"X-Content-Type-Options": "nosniff"})


@router.get("/api/contratos/{contrato_id}/reajuste")
def reajuste_da_obra(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                     conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    # issue #275: os aditivos da linha do tempo de cada ciclo (so' a aba os le; os avisos e a diretoria nao pagam a conta)
    return {"ciclos": [{**k, "aditivos": reajuste.aditivos_do_ciclo(conn, contrato_id, k)}
                       for k in reajuste.ciclos(conn, contrato_id)],
            "competencias": reajuste.competencias_apostiladas(conn, contrato_id),
            "bases_dos_termos": reajuste.bases_dos_termos(conn, contrato_id),
            # issue #390: o termo aditivo de reajuste pelo mesmo criterio do ciclo, para o pleito dizer qual o atendeu
            "aditivos_de_reajuste": reajuste.aditivos_de_reajuste(conn, contrato_id),
            "pleitos": [_detalhe(conn, p["id"]) for p in pleitos.listar(conn, contrato_id, ("reajuste",))],
            "previsoes": reajuste.previsoes_vigentes(conn, contrato_id),
            # issue #273: estado e valor de cada fonte por competencia, por data-base e ciclo (issue #648: sem a
            # marca de diferenca)
            "competencias_por_ciclo": reajuste.competencias_da_aba(conn, contrato_id),
            # issue #275: termo e aditivos da linha do tempo de cada ciclo com pleito enviado (os anteriores tambem)
            "linhas_do_tempo": reajuste.linhas_do_tempo(conn, contrato_id)}


class JustificativaIn(BaseModel):
    data_base_mes: str = Field(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")
    ciclo: StrictInt = Field(ge=1900, le=9999)
    competencia: str = Field(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")
    texto: str = Field(max_length=2000)


@router.post("/api/contratos/{contrato_id}/reajuste/justificativas", status_code=201)
def justificar_reajuste(contrato_id: ID, dados: JustificativaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                        conn: sqlite3.Connection = Depends(conexao)):
    """Issue #274: a justificativa do pedido de reajuste fora da previsao de uma competencia (tira o aviso enquanto
    o pedido e o previsto nao mudarem)."""
    _contrato_existe(conn, contrato_id)
    try:
        jid = reajuste.justificar(conn, usuario["id"], contrato_id, dados.data_base_mes, dados.ciclo,
                                  dados.competencia, dados.texto)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": jid}


class RespostaIn(BaseModel):
    resultado: Literal["indeferido", "deferido_parcial", "sem_efeito"]
    data: str = Field(max_length=10)
    documento: str = Field(max_length=300)
    texto: str = Field(max_length=2000)


@router.post("/api/pleitos/{pid}/respostas", status_code=201)
def registrar_resposta(pid: ID, dados: RespostaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                       conn: sqlite3.Connection = Depends(conexao)):
    """Issue #586: a resposta formal do orgao ao pleito de reajuste enviado (o indeferimento fecha o ciclo)."""
    _existe(conn, pid)
    try:
        rid = reajuste.registrar_resposta(conn, usuario["id"], pid, dados.resultado, dados.data, dados.documento,
                                          dados.texto)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": rid}


class RespostaProrrogacaoIn(BaseModel):
    resultado: Literal["indeferido", "deferido", "sem_efeito"]
    data: str = Field(max_length=10)
    documento: str | None = Field(default=None, max_length=300)
    texto: str | None = Field(default=None, max_length=2000)


@router.post("/api/pleitos/{pid}/resposta-prorrogacao", status_code=201)
def registrar_resposta_prorrogacao(pid: ID, dados: RespostaProrrogacaoIn,
                                   usuario: dict = Depends(exigir("editar_cadastros")),
                                   conn: sqlite3.Connection = Depends(conexao)):
    """docs/adr/0027: a resposta do orgao ao pedido de prorrogacao enviado (indeferido encerra o pedido; deferido o
    mantem esperando o termo aditivo no cadastro)."""
    _existe(conn, pid)
    try:
        rid = prazos.registrar_resposta_prorrogacao(conn, usuario["id"], pid, dados.resultado, dados.data,
                                                    dados.documento, dados.texto)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": rid}


@router.post("/api/pleitos/{pid}/envio-externo")
def registrar_envio_externo(pid: ID, data: str = Form(..., max_length=10), meio: str = Form(..., max_length=20),
                            protocolo: str | None = Form(None, max_length=80), arquivo: UploadFile | None = File(None),
                            justificativa: str | None = Form(None, max_length=500),
                            usuario: dict = Depends(exigir("editar_cadastros")),
                            conn: sqlite3.Connection = Depends(conexao)):
    """Decisao 7 do dono na tela Obra (docs/adr/0027): a carta enviada fora do sistema (data, meio, nº do protocolo e
    o PDF opcional). O pleito passa a enviado; nenhum e-mail sai. Ja' enviado ou com e-mail saindo: 409. Data anterior
    a' criacao do oficio entra com a justificativa (issue #1082)."""
    _existe(conn, pid)
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE)) if arquivo else None
    try:
        return pleitos.registrar_envio_externo(conn, usuario["id"], pid, data, meio, protocolo, pdf or None,
                                                justificativa=justificativa)
    except pleitos.JaEnviado as e:
        raise HTTPException(409, str(e)) from None
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.get("/api/contratos/{contrato_id}/prazos")
def prazos_da_obra(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    # issue #292: os dias que a carta de prazo sugere pelo ritmo dos ultimos 6 meses (a pessoa confirma ou muda)
    return {"situacao": prazos.situacao(conn, contrato_id), "historico": prazos.historico_texto(conn, contrato_id),
            "sugestao": prazos.sugestao_dias(conn, contrato_id),
            "pleitos": [_detalhe(conn, p["id"]) for p in pleitos.listar(conn, contrato_id, ("prazo", "conclusao"))],
            # issue #398: pedidos de aditivo de valor do cadastro, com o aditivo que os atendeu (sem carta nem envio)
            "pedidos_valor": prazos.pedidos_de_valor(conn, contrato_id),
            # issue #1082: processos de aditivo no SIGA da obra que nenhuma carta registrada aqui cita
            "siga_sem_carta": siga.aditivos_sem_carta(conn, contrato_id),
            # issue #1082, item 7: as outras cartas enviadas por fora (reequilibrio, aditivo, termo aditivo, garantia)
            "cartas_externas": cartas_externas.listar(conn, contrato_id)}


class RemoverCartaIn(BaseModel):
    motivo: str = Field(max_length=500)


@router.post("/api/contratos/{contrato_id}/cartas-externas", status_code=201)
def registrar_carta_externa(contrato_id: ID, tipo: str = Form(..., max_length=20), data: str = Form(..., max_length=10),
                            meio: str = Form(..., max_length=20), numero_oficio: str | None = Form(None, max_length=40),
                            assunto: str | None = Form(None, max_length=200),
                            protocolo: str | None = Form(None, max_length=80), arquivo: UploadFile | None = File(None),
                            usuario: dict = Depends(exigir("editar_cadastros")),
                            conn: sqlite3.Connection = Depends(conexao)):
    """Issue #1082, item 7: a carta da obra que saiu por fora e nao e' pedido de prazo nem conclusao. So' registra:
    nada e' montado nem enviado."""
    _contrato_existe(conn, contrato_id)
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE)) if arquivo else None
    try:
        return cartas_externas.registrar(conn, usuario["id"], contrato_id, tipo, data, meio, numero_oficio, assunto,
                                         protocolo, pdf or None)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/cartas-externas/{carta_id}/remover", status_code=204)
def remover_carta_externa(carta_id: ID, dados: RemoverCartaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                          conn: sqlite3.Connection = Depends(conexao)):
    try:
        cartas_externas.remover(conn, usuario["id"], carta_id, dados.motivo)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/contratos/{contrato_id}/pleitos", status_code=201)
def criar(contrato_id: ID, dados: CriarIn, usuario: dict = Depends(exigir("editar_cadastros")),
          conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    try:
        pid = pleitos.criar(conn, usuario["id"], contrato_id, dados.tipo, dados.numero_oficio, dados.data_base_mes,
                            dados.dias, dados.justificativa)
    except pleitos.RascunhoAberto as e:
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.get("/api/contratos/{contrato_id}/numero-oficio")
def numero_oficio(contrato_id: ID, numero: str = Query(..., min_length=1, max_length=40), pleito: ID | None = None,
                  _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """O numero digitado como sai na carta e onde ja' foi usado, enquanto a pessoa digita (aviso, nao trava)."""
    _contrato_existe(conn, contrato_id)
    try:
        return pleitos.numero(conn, contrato_id, numero, pleito)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/pleitos/{pid}/corrigir")
def corrigir(pid: ID, dados: CorrigirIn, usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    """O nº do oficio, os dias e a justificativa, ate' o envio; a carta se monta de novo."""
    _existe(conn, pid)
    try:
        pleitos.corrigir(conn, usuario["id"], pid, dados.numero_oficio, dados.dias, dados.justificativa,
                         visto=dados.visto.model_dump())
    except pleitos.CartaMudou as e:
        raise HTTPException(409, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: a carta e' a que vai nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/reemitir", status_code=201)
def reemitir(pid: ID, dados: ReemitirIn, usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    """Reiteracao (familia B) ou reemissao do cronograma: pleito novo de reajuste ligado a este (issue #277)."""
    _existe(conn, pid)
    contrato_id = conn.execute("SELECT contrato_id FROM pleitos WHERE id=?", (pid,)).fetchone()[0]
    try:
        novo = pleitos.criar(conn, usuario["id"], contrato_id, "reajuste", dados.numero_oficio,
                             reemite_pleito_id=pid, reemissao=dados.reemissao)
    except pleitos.RascunhoAberto as e:
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, novo)


@router.get("/api/pleitos/{pid}")
def detalhe(pid: ID, _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/anexos")
def anexo(pid: ID, tipo: Literal[pleitos.TIPOS_ANEXO] = Form(...),
          arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
          conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    nome = (arquivo.filename or "anexo")[-200:]
    if nome.lower().endswith(".xlsx"):
        dados, ext = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=TETO_PLANILHA, tipo="xlsx")), "xlsx"
    else:
        dados, ext = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE)), "pdf"
    try:
        pleitos.adicionar_anexo(conn, usuario["id"], pid, tipo, nome, dados, ext)
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: os anexos sao os que vao nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/previsao/ler")
def ler_previsao(pid: ID, arquivo: UploadFile = File(...), _=Depends(exigir("editar_cadastros")),
                 conn: sqlite3.Connection = Depends(conexao)):
    """Le a planilha de previsao (modelo "Mem. e Cron. - Prev. de Reajuste") para a pessoa conferir. Nao grava:
    o aceite e' `POST /previsao/planilha`, com o `sha256` daqui. Fora do modelo, devolve a mensagem e a tabela
    vazia para digitar."""
    _existe(conn, pid)
    dados = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=TETO_PLANILHA, tipo="xlsx"))
    try:
        return {"reconhecida": True, "linhas": leitura_planilha_reajuste.ler(dados), "sha256": arquivos.sha_de(dados)}
    except leitura_planilha_reajuste.PlanilhaNaoReconhecida as e:
        return {"reconhecida": False, "mensagem": str(e), "motivo": e.motivo, "linhas": []}


def _gravar(conn, pid: int, gravar) -> dict:
    try:
        n = gravar()
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except leitura_planilha_reajuste.PlanilhaNaoReconhecida as e:
        raise HTTPException(422, f"{e} ({e.motivo})") from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    # quantas competencias o SERVIDOR gravou: e' o que a confirmacao da tela diz
    return {**_detalhe(conn, pid), "previsao_gravada": n}


@router.post("/api/pleitos/{pid}/previsao/planilha")
def aceitar_previsao_planilha(pid: ID, arquivo: UploadFile = File(...), sha256: str = Form(..., max_length=64),
                              usuario: dict = Depends(exigir("editar_cadastros")),
                              conn: sqlite3.Connection = Depends(conexao)):
    """Aceite da planilha conferida: o servidor rele o arquivo e grava o que leu, com origem 'pleito'. O `sha256`
    e' o que a leitura devolveu: arquivo diferente do conferido e' recusado."""
    _existe(conn, pid)
    dados = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=TETO_PLANILHA, tipo="xlsx"))
    return _gravar(conn, pid, lambda: pleitos.gravar_previsao_planilha(conn, usuario["id"], pid, dados, sha256))


@router.post("/api/pleitos/{pid}/previsao/digitada")
def gravar_previsao_digitada(pid: ID, dados: PrevisaoDigitadaIn, usuario: dict = Depends(exigir("editar_cadastros")),
                             conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    linhas = [x.model_dump() for x in dados.linhas]
    return _gravar(conn, pid, lambda: pleitos.gravar_previsao_digitada(conn, usuario["id"], pid, linhas))


@router.post("/api/pleitos/{pid}/anexos/{anexo_id}/remover")
def remover_anexo(pid: ID, anexo_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                  conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    try:
        pleitos.remover_anexo(conn, usuario["id"], pid, anexo_id)
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: os anexos sao os que vao nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)



@router.post("/api/pleitos/{pid}/anexos/{anexo_id}/desfazer-remocao")
def desfazer_remocao_anexo(pid: ID, anexo_id: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                           conn: sqlite3.Connection = Depends(conexao)):
    """O Desfazer da remocao (#1046): 403 de outro usuario, 409 do prazo passado, do ja' desfeito e do envio
    reservado, 422 do resto. Devolve o detalhe, como o remover."""
    from app import desfazer
    _existe(conn, pid)
    try:
        pleitos.desfazer_remocao_anexo(conn, usuario, pid, anexo_id)
    except envio_reserva.EnvioEmAndamento as e:     # antes do ValueError: e' um deles
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except desfazer.SemPermissao as e:
        conn.rollback()
        raise HTTPException(403, str(e)) from None
    except desfazer.NaoDesfaz as e:
        conn.rollback()
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/montar")
def montar(pid: ID, dados: MontarIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    try:
        pleitos.montar(conn, usuario["id"], pid, dados.corpo,
                       vista=dados.carta_vista if "carta_vista" in dados.model_fields_set else pleitos.NAO_DISSE,
                       assinada_vista=dados.assinada_vista)
    except pleitos.CartaMudou as e:
        raise HTTPException(409, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: a carta e' a que vai nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/curva-s")
def atualizar_curva_s(pid: ID, usuario: dict = Depends(exigir("editar_cadastros")),
                      conn: sqlite3.Connection = Depends(conexao)):
    """Issue #447: troca a curva S do pedido de prazo pela de agora sem montar a carta de novo (a assinada fica)."""
    _existe(conn, pid)
    try:
        pleitos.atualizar_curva_s(conn, usuario["id"], pid)
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: os anexos sao os que vao nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.get("/api/pleitos/{pid}/documento")
def documento(pid: ID, qual: Literal["montada", "assinada"] | None = None,
              vista: str | None = Query(None, pattern=r"^[0-9a-f]{64}$"),
              _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    """A carta `montada` (a que se baixa para assinar) ou a `assinada`; sem `qual`, a que vai (ou foi) ao orgao. `vista`: a
    montada que a tela mostrava; montada outra depois, recusa, para ninguem assinar um texto que nao viu."""
    d = pleitos.detalhe(conn, pid)
    if vista:
        try:
            pleitos.conferir_carta_vista(conn, d, vista)
        except pleitos.CartaMudou as e:
            raise HTTPException(409, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    nome = d["nome_documento"] or f"{d['numero_oficio'] or 'carta'}.pdf"
    if qual:        # a assinada leva o nome dela: as duas iguais na pasta de downloads se trocavam
        return _arquivo(d[f"{qual[:-1]}o_arquivo"], nome if qual == "montada" else f"{nome.removesuffix('.pdf')} - assinada.pdf")
    # a que saiu por fora e' o PDF que a pessoa anexou no registro: a montada aqui pode nao ser a que foi
    rel = d["envio_externo_arquivo"] if d["envio_externo_meio"] else d["assinado_arquivo"] or d["montado_arquivo"]
    return _arquivo(rel, nome)


@router.post("/api/pleitos/{pid}/assinado")
def assinado(pid: ID, arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
             conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    pdf = b"".join(arquivos.blocos_validados(arquivo, teto_bytes=pdfs.TETO_BYTES_PACOTE))
    try:
        pleitos.receber_assinado(conn, usuario["id"], pid, pdf)
    except envio_reserva.EnvioEmAndamento as e:         # e-mail saindo: a carta e' a que vai nele
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return _detalhe(conn, pid)


@router.post("/api/pleitos/{pid}/previa")
def previa(pid: ID, usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    try:
        return pleitos.previa_envio(conn, pid, remetente=usuario.get("email"))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/pleitos/{pid}/enviar")
def enviar(pid: ID, dados: EnvioIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    try:
        eid = pleitos.enviar(conn, {"id": usuario["id"], "email": usuario["email"]}, pid, _emails(dados.para),
                             _emails(dados.copia), dados.assunto.strip(), dados.corpo, dados.justificativa,
                             cco=_emails(dados.cco), anexos_previa=[x.model_dump() for x in dados.anexos_previa],
                             pendencias_previa=dados.pendencias_previa)
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except protocolo.AnexosMudaram as e:      # a tela fecha a previa pelo `codigo`, como nos outros envios
        conn.rollback()
        raise HTTPException(422, detail={"codigo": e.codigo, "mensagem": str(e)}) from None
    except (ValueError, graph.ErroGraph) as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    return {"envio_id": eid}


@router.post("/api/pleitos/{pid}/descartar")
def descartar(pid: ID, dados: DescartarIn, usuario: dict = Depends(exigir("editar_cadastros")),
              conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, pid)
    try:
        pleitos.descartar(conn, usuario["id"], pid, dados.motivo)
    except envio_reserva.EnvioEmAndamento as e:
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"ok": True}

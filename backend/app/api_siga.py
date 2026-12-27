"""Rotas do monitor do SIGA (issue #327).

Duas rotas de SERVICO, para o robo: `POST /api/siga/leituras` e `GET /api/siga/processos`. Nao usam sessao nem
CSRF; exigem `Authorization: Bearer <token>`, com o token lido do arquivo apontado por `DASH_SIGA_TOKEN_ARQUIVO`
(fora do repositorio; lido a cada pedido, entao trocar o token nao pede reinicio). Sem a variavel, 503.
Uma rota para as telas: `GET /api/siga`, com sessao e `ver_siga` (issue #829: a regra unica de quem le o SIGA, que
inclui a diretoria, so' para ler). E uma de escrita, `POST /api/siga/processos-avulsos`
(issue #339): link colado na tela SIGA, com sessao, CSRF e `editar_cadastros`. Issue #663: o formulario manda
categoria, obra, medicao e complemento (sem nome), e `POST /api/siga/processos/{id}/classificacao` corrige os tres.
Issue #342: `POST /api/siga/atualizar` (sessao, CSRF e, desde a #829, `editar_cadastros`: a diretoria le e nao pede
leitura) grava o pedido de leitura e manda o Windows iniciar o robo; o robo conversa pelas rotas de servico `POST /api/siga/rodadas` ("comecei"),
`POST /api/siga/rodadas/{id}/fim` ("terminei") e `POST /api/siga/rodadas/{id}/falha` ("cai"), com o mesmo token.
Issue #841: ligar o processo a' medicao (`.../vinculo`), desfazer o vinculo (`.../vinculo/desfazer`), encerrar a' mao
(`.../encerrar`, com motivo) e reabrir (`.../reabrir`), todas com sessao, CSRF e `editar_cadastros` (403 a' diretoria).
Telas aprovadas (04/12/2026), leituras com `ver_siga`: a pagina do processo (`GET /api/siga/processos/{id}`), as
medicoes da obra para vincular (`GET /api/siga/obras/{id}/medicoes`) e os processos de Medicoes sem medicao, para a
Inicio (`GET /api/siga/a-conferir`).
"""
import hmac
import logging
import os
import sqlite3
from pathlib import Path

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, Field

from app import siga
from app.api_auth import conexao
from app.api_medicoes import ID
from app.permissoes import VER_SIGA, exigir, tem

router = APIRouter()
log = logging.getLogger("app.siga")

# quem escreve no SIGA pela tela: colar link, corrigir a categoria e pedir leitura ao robo (issue #829)
ESCREVER_SIGA = "editar_cadastros"

MAX_INT64 = 9223372036854775807
NAO_CONFIGURADO = "Monitor do SIGA não configurado"
TOKEN_INVALIDO = "Token do monitor do SIGA inválido ou ausente"
TAREFA_NAO_CONFIGURADA = "Atualizar pelo SIGA não está disponível neste servidor"


def _token_esperado() -> bytes:
    caminho = os.environ.get("DASH_SIGA_TOKEN_ARQUIVO")
    if not caminho:
        raise HTTPException(503, NAO_CONFIGURADO)
    # utf-8-sig: o Set-Content -Encoding UTF8 do PowerShell 5.1 grava BOM, que viraria parte do token (401 eterno).
    # UTF-16 (o `>` do PowerShell 5.1) nao decodifica: 503 com log, nunca 500.
    try:
        token = Path(caminho).read_text(encoding="utf-8-sig").strip()
    except (OSError, UnicodeError):
        log.exception("arquivo do token do SIGA ilegivel")
        raise HTTPException(503, NAO_CONFIGURADO) from None
    if not token:
        log.error("arquivo do token do SIGA vazio")
        raise HTTPException(503, NAO_CONFIGURADO)
    return token.encode("utf-8")


def exigir_robo(authorization: str | None = Header(default=None)) -> None:
    esperado = _token_esperado()
    tipo, _, valor = (authorization or "").partition(" ")
    # compare_digest em bytes: tempo constante, e o cabecalho pode trazer nao-ASCII
    if tipo.lower() != "bearer" or not hmac.compare_digest(valor.strip().encode("utf-8"), esperado):
        raise HTTPException(401, TOKEN_INVALIDO, headers={"WWW-Authenticate": "Bearer"})


class MovimentacaoIn(BaseModel):
    data: str = Field(max_length=30)                      # DD/MM/AAAA HH:MM:SS (siga._data_iso confere)
    evento: str | None = Field(default=None, max_length=500)
    cad_lotacao: str | None = Field(default=None, max_length=300)
    cad_pessoa: str | None = Field(default=None, max_length=300)
    at_lotacao: str | None = Field(default=None, max_length=300)
    at_pessoa: str | None = Field(default=None, max_length=300)


class ProcessoIn(BaseModel):
    codigo: str | None = Field(default=None, max_length=100, pattern=r"^\s*[A-Za-z0-9]*\s*$")
    numero: str | None = Field(default=None, max_length=100)
    nome: str | None = Field(default=None, max_length=500)
    situacao: str | None = Field(default=None, max_length=2000)
    movimentacoes: list[MovimentacaoIn] = Field(default_factory=list, max_length=2000)


class LeituraIn(BaseModel):
    lido_em: AwareDatetime
    processos: list[ProcessoIn] = Field(max_length=1000)


@router.post("/api/siga/leituras", dependencies=[Depends(exigir_robo)], include_in_schema=False)
def receber_leituras(dados: LeituraIn, conn: sqlite3.Connection = Depends(conexao)):
    try:
        return siga.gravar_leitura(conn, dados.lido_em, [p.model_dump() for p in dados.processos])
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.get("/api/siga/processos", dependencies=[Depends(exigir_robo)], include_in_schema=False)
def processos_do_robo(conn: sqlite3.Connection = Depends(conexao)):
    return siga.processos_para_o_robo(conn)


@router.get("/api/siga")
def painel(obra: int | None = Query(default=None, ge=1, le=MAX_INT64), conn: sqlite3.Connection = Depends(conexao),
           usuario: dict = Depends(exigir(VER_SIGA, com_csrf=False))):
    """A tela SIGA, com a movimentacao mais recente de cada processo (o historico inteiro e' o da pagina do processo).
    `?obra=`: so' os processos que as paginas daquela obra mostram, sem o resto do painel (`siga.da_obra`)."""
    if obra is not None:
        return siga.da_obra(conn, obra)
    dados = siga.painel(conn)
    # `pode_atualizar` diz se a tela mostra "Pedir leitura": o robo configurado E quem pode pedir (a diretoria nao)
    return {**dados, "pode_atualizar": dados["pode_atualizar"] and tem(usuario["perfil"], ESCREVER_SIGA)}


@router.get("/api/siga/processos/{processo_id}")
def detalhe(processo_id: ID, conn: sqlite3.Connection = Depends(conexao),
            usuario: dict = Depends(exigir(VER_SIGA, com_csrf=False))):
    """A pagina do processo (`/siga/processos/:id`). Processo que nao existe: 404 com quantos a lista acompanha."""
    try:
        dados = siga.detalhe(conn, processo_id)
    except LookupError as e:
        raise HTTPException(404, {"mensagem": str(e), "acompanhados": siga.acompanhados(conn)}) from None
    return {**dados, "pode_atualizar": dados["pode_atualizar"] and tem(usuario["perfil"], ESCREVER_SIGA)}


@router.get("/api/siga/obras/{contrato_id}/medicoes")
def medicoes_da_obra(contrato_id: ID, processo: int | None = Query(default=None, ge=1, le=MAX_INT64), conn: sqlite3.Connection = Depends(conexao),
                     _usuario: dict = Depends(exigir(VER_SIGA, com_csrf=False))):
    """As medicoes da janela "Vincular" e de "Acompanhar processo": as em aberto da obra, com a competencia e o
    numero do processo vivo ja' ligado; com `processo`, mais a ligada a ele e a proposta."""
    try:
        return siga.medicoes_da_obra(conn, contrato_id, processo)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None


@router.get("/api/siga/a-conferir")
def processos_a_conferir(conn: sqlite3.Connection = Depends(conexao),
                         _usuario: dict = Depends(exigir(VER_SIGA, com_csrf=False))):
    """Processos vivos de Medicoes sem medicao ligada, para a Inicio."""
    return siga.processos_a_conferir(conn)


class AvulsoIn(BaseModel):
    link: str = Field(max_length=500)                 # link inteiro ou so' o codigo (siga.extrair_codigo)
    categoria: str = Field(max_length=20)             # uma das quatro (siga.CATEGORIAS confere, em portugues)
    numero: str | None = Field(default=None, max_length=100)
    contrato_id: int | None = Field(default=None, ge=1, le=MAX_INT64)
    medicao_id: int | None = Field(default=None, ge=1, le=MAX_INT64)       # so' na categoria Medicoes
    complemento: str | None = Field(default=None, max_length=siga.MAX_COMPLEMENTO)


@router.post("/api/siga/processos-avulsos")
def acompanhar_avulso(dados: AvulsoIn, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
                      conn: sqlite3.Connection = Depends(conexao)):
    try:
        pid = siga.acompanhar_avulso(conn, usuario["id"], dados.link, dados.numero, dados.categoria,
                                     dados.contrato_id, dados.medicao_id, dados.complemento)
    except siga.JaAcompanhado as e:
        # com o id do processo existente: a janela leva a ele ("Abrir o processo")
        raise HTTPException(409, {"mensagem": str(e), "id": e.processo_id}) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": pid}


class ClassificacaoIn(BaseModel):
    categoria: str = Field(max_length=20)
    contrato_id: int | None = Field(default=None, ge=1, le=MAX_INT64)
    medicao_id: int | None = Field(default=None, ge=1, le=MAX_INT64)
    complemento: str | None = Field(default=None, max_length=siga.MAX_COMPLEMENTO)


@router.post("/api/siga/processos/{processo_id}/classificacao")
def classificar(processo_id: ID, dados: ClassificacaoIn, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
                conn: sqlite3.Connection = Depends(conexao)):
    """Corrigir categoria, obra e complemento na pagina do historico (issue #663)."""
    try:
        siga.classificar(conn, usuario["id"], processo_id, dados.categoria, dados.contrato_id, dados.medicao_id,
                         dados.complemento)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": processo_id}


# --- vinculo com a medicao e encerramento a' mao (issue #841): escritas de quem escreve no SIGA ------------

class VinculoIn(BaseModel):
    medicao_id: int = Field(ge=1, le=MAX_INT64)


class EncerramentoIn(BaseModel):
    motivo: str = Field(max_length=2000)                  # siga.encerrar confere o tamanho, em portugues


def _escrita_do_processo(funcao, conn, *args) -> None:
    try:
        funcao(conn, *args)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except (siga.JaEncerrado, siga.NaoEncerradoAMao) as e:
        raise HTTPException(409, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/siga/processos/{processo_id}/vinculo")
def vincular_medicao(processo_id: ID, dados: VinculoIn, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Ligar o processo a' medicao (a proposta da tela ou outra): ligado a' medicao recebida, ele encerra."""
    _escrita_do_processo(siga.vincular_medicao, conn, usuario["id"], processo_id, dados.medicao_id)
    return {"id": processo_id}


@router.post("/api/siga/processos/{processo_id}/vinculo/desfazer")
def desfazer_vinculo(processo_id: ID, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
                     conn: sqlite3.Connection = Depends(conexao)):
    _escrita_do_processo(siga.desfazer_vinculo, conn, usuario["id"], processo_id)
    return {"id": processo_id}


@router.post("/api/siga/processos/{processo_id}/encerrar")
def encerrar(processo_id: ID, dados: EncerramentoIn, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
             conn: sqlite3.Connection = Depends(conexao)):
    _escrita_do_processo(siga.encerrar, conn, usuario["id"], processo_id, dados.motivo)
    return {"id": processo_id}


@router.post("/api/siga/processos/{processo_id}/reabrir")
def reabrir(processo_id: ID, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
            conn: sqlite3.Connection = Depends(conexao)):
    _escrita_do_processo(siga.reabrir, conn, usuario["id"], processo_id)
    return {"id": processo_id}


class LinkDaMedicaoIn(BaseModel):
    link: str = Field(max_length=500)                 # link inteiro ou so' o codigo (siga.extrair_codigo)


@router.post("/api/siga/medicoes/{medicao_id}/link")
def acompanhar_link_da_medicao(medicao_id: ID, dados: LinkDaMedicaoIn,
                               usuario: dict = Depends(exigir(ESCREVER_SIGA)),
                               conn: sqlite3.Connection = Depends(conexao)):
    """Link de acompanhamento colado no passo de analise da medicao (issue #668)."""
    try:
        pid = siga.acompanhar_link_da_medicao(conn, usuario["id"], medicao_id, dados.link)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": pid}


# --- pedido de leitura pela tela e rodadas do robo (issue #342) --------------------------------------------

class AtualizarIn(BaseModel):
    processo_id: int | None = Field(default=None, ge=1, le=MAX_INT64)     # sem processo = todos


@router.post("/api/siga/atualizar")
def atualizar(dados: AtualizarIn, usuario: dict = Depends(exigir(ESCREVER_SIGA)),
              conn: sqlite3.Connection = Depends(conexao)):
    """"Pedir leitura": grava o pedido e dispara o robo, entao e' de quem escreve no SIGA. Ate' a #829 bastava ver a
    tela; com a diretoria lendo o SIGA so' para ler (decisao do dono de 19/11/2026), o servidor nega a ela (403)."""
    tarefa = siga.tarefa_do_robo()
    if not tarefa:
        raise HTTPException(503, TAREFA_NAO_CONFIGURADA)
    try:
        return siga.pedir_leitura(conn, usuario["id"], dados.processo_id, tarefa)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


class RodadaIn(BaseModel):
    so_pedidos: bool = False                               # o robo fora do horario: sem rodada automatica (#347)


@router.post("/api/siga/rodadas", dependencies=[Depends(exigir_robo)], include_in_schema=False)
def iniciar_rodada(dados: RodadaIn | None = None, conn: sqlite3.Connection = Depends(conexao)):
    return siga.iniciar_rodada(conn, so_pedidos=bool(dados and dados.so_pedidos))


class NaoLidoIn(BaseModel):
    codigo: str | None = Field(default=None, max_length=100)
    numero: str | None = Field(default=None, max_length=100)
    motivo: str = Field(max_length=2000)                  # gravado cortado em 300 caracteres


class FimIn(BaseModel):
    nao_lidos: list[NaoLidoIn] = Field(default_factory=list, max_length=1000)


class FalhaIn(BaseModel):
    motivo: str = Field(max_length=2000)                  # gravado cortado em 300 caracteres


def _na_rodada(funcao, conn, rodada_id: int, *args) -> dict:
    if not 1 <= rodada_id <= MAX_INT64:
        raise HTTPException(404, siga.RODADA_INEXISTENTE)
    try:
        funcao(conn, rodada_id, *args)
    except siga.RodadaTerminada as e:
        raise HTTPException(409, str(e)) from None
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"rodada_id": rodada_id}


@router.post("/api/siga/rodadas/{rodada_id}/fim", dependencies=[Depends(exigir_robo)], include_in_schema=False)
def terminar_rodada(rodada_id: int, dados: FimIn, conn: sqlite3.Connection = Depends(conexao)):
    return _na_rodada(siga.terminar_rodada, conn, rodada_id, [n.model_dump() for n in dados.nao_lidos])


@router.post("/api/siga/rodadas/{rodada_id}/falha", dependencies=[Depends(exigir_robo)], include_in_schema=False)
def falhar_rodada(rodada_id: int, dados: FalhaIn, conn: sqlite3.Connection = Depends(conexao)):
    return _na_rodada(siga.falhar_rodada, conn, rodada_id, dados.motivo)

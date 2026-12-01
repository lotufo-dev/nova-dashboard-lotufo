"""Tela inicial e lista de medicoes em andamento (bloco 6; spec 2026-09-21 §10.1 e §10.2). So' leitura.

Registrado ANTES do router de medicoes: `/api/medicoes/andamento`, `/api/medicoes/resumo`, `/api/medicoes/fila` e
`/api/medicoes/lista` nao podem cair em
`/api/medicoes/{medicao_id}`."""
import sqlite3

from fastapi import APIRouter, Depends, Query

from app import avisos, fila_medicoes, inicio as pagina_inicio, medicoes
from app.api_auth import conexao
from app.api_medicoes import MAX_INT64
from app.permissoes import VER_SIGA, exigir, tem

router = APIRouter()


@router.get("/api/inicio")
def inicio(usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    publico = "diretoria" if usuario.get("perfil") == "diretoria" else "operacao"
    # #881: os avisos do SIGA (o processo parado, o protocolo novo, o monitor sem leitura) so' para quem tem `ver_siga`
    return {"avisos": avisos.listar(conn, publico=publico, com_siga=tem(usuario["perfil"], VER_SIGA)),
            "resumo": avisos.resumo_mes(conn)}


@router.get("/api/inicio/painel")
def painel(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Pagina Inicio (decisoes do dono de 30/11/2026): os numeros da competencia em trabalho, o medido e o protocolado
    em 12 meses e os proximos vencimentos (`inicio.painel`), os mesmos para todo perfil."""
    return pagina_inicio.painel(conn)


@router.get("/api/medicoes/andamento")
def andamento(contrato_id: int | None = Query(None, ge=1, le=MAX_INT64), estado: str | None = Query(None, max_length=30),
              _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    return medicoes.em_andamento(conn, contrato_id, estado)


@router.get("/api/medicoes/resumo")
def resumo(mes: str | None = Query(None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$"),
           usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """Medicoes (09/10/2026; redesenho 2026-11, #507): contagens, linhas em andamento (passo e com quem) e as obras
    ativas, com `sem_no_mes` para a competencia `mes` (AAAA-MM; padrao, o mes de hoje). #643: o `quadro` da
    competencia (uma linha por obra, um passo por coluna) e as medicoes abertas dos meses `anteriores`. #853: a
    posicao do processo no SIGA, em cada passo do quadro, so' para quem tem `ver_siga` (a regra unica do SIGA)."""
    return medicoes.resumo(conn, mes=mes, com_siga=tem(usuario["perfil"], VER_SIGA))


@router.get("/api/medicoes/fila")
def fila(mes: str | None = Query(None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$"),
         usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
         conn: sqlite3.Connection = Depends(conexao)):
    """Tela Medicoes como fila de trabalho (issue #805): a competencia `mes` (AAAA-MM; padrao, o mes de hoje) em tres
    vistas: a fila por quem tem de agir, o quadro do mes por contratante e os meses anteriores que pedem acao
    (`fila_medicoes.fila`). So' leitura, para todo perfil que ve os paineis; a posicao do processo no SIGA, no quadro,
    so' para quem tem `ver_siga` (#853)."""
    return fila_medicoes.fila(conn, mes=mes, com_siga=tem(usuario["perfil"], VER_SIGA))


@router.get("/api/medicoes/lista")
def lista(mes: str | None = Query(None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$"),
          _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Tela Medicoes na identidade TA (issue #923): a competencia `mes` (AAAA-MM; padrao, o mes de hoje) em tres
    situacoes (pendente, enviada, aprovada) numa lista so', e as competencias anteriores sem a nota enviada
    (`fila_medicoes.lista`, que guarda o contrato da resposta). So' leitura, igual para todo perfil que ve os paineis.
    A rota `/api/medicoes/fila` continua para o quadro do mes e para a aba Medicoes da pagina do contratante."""
    return fila_medicoes.lista(conn, mes=mes)

"""Rotas do cronograma versionado: so' leitura (a versao vigente e a lista das versoes).

O cronograma vem so' do cadastro, mantido pela Administracao (decisao 1 do dono na tela Obra, 03/12/2026): a rota
que publicava uma versao a mao pela pagina da obra saiu em 04/12/2026, junto com o editor de `Cronograma.tsx`. Nao
existe rota de editar nem de apagar versao: revisar o cronograma e' uma versao nova no cadastro (spec §5); apagar uma
reescreveria meses ja' decorridos.
"""
import sqlite3

from fastapi import APIRouter, Depends, HTTPException

from app import cronograma
from app.api_auth import conexao
from app.api_medicoes import ID
from app.permissoes import exigir

router = APIRouter(prefix="/api/contratos/{contrato_id}/cronograma")


def _contrato_existe(conn: sqlite3.Connection, contrato_id: int) -> None:
    """404 antes de tocar no repositorio (padrao das rotas da fase)."""
    if conn.execute("SELECT id FROM contratos WHERE id=?", (contrato_id,)).fetchone() is None:
        raise HTTPException(404, "Contrato não encontrado")


@router.get("")
def obter(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
          conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    return cronograma.vigente(conn, contrato_id)


@router.get("/versoes")
def listar_versoes(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    """Issue #256: uma linha por versao, na ordem da linha do tempo, com a data do documento quando veio do cadastro."""
    _contrato_existe(conn, contrato_id)
    return cronograma.versoes(conn, contrato_id)

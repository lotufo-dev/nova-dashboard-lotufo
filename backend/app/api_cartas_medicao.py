"""As cartas da medicao escritas pelo sistema (issue #953). A regra e' do servico (`cartas_medicao`); aqui so' a
validacao de entrada e o HTTP. Nada e' gravado: a carta sugerida, os numeros e o PDF de conferencia."""
import datetime
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from app import arquivos, cartas_medicao
from app.api_auth import conexao
from app.api_medicoes import ID, _medicao_existe
from app.permissoes import exigir

router = APIRouter()
Linha = Field(min_length=1, max_length=cartas_medicao.TETO_LINHA)


class CartaIn(BaseModel):
    numero_oficio: str = Field(min_length=1, max_length=40)
    data: datetime.date | None = None
    destinatario: list[str] = Field(min_length=1, max_length=cartas_medicao.TETO_LINHAS)
    ac: list[str] = Field(default_factory=list, max_length=cartas_medicao.TETO_LINHAS)
    referencia: str = Linha
    assunto: str = Linha
    vocativo: str = Linha
    corpo: str = Field(min_length=1, max_length=cartas_medicao.TETO_CORPO)


def _linhas(lista: list[str], campo: str) -> list[str]:
    out = [x.strip() for x in lista if x.strip()]
    if any(len(x) > cartas_medicao.TETO_LINHA for x in out):
        raise HTTPException(422, f"{campo}: linha com mais de {cartas_medicao.TETO_LINHA} caracteres")
    return out


@router.get("/api/medicoes/{mid}/cartas")
def cartas(mid: ID, numero: str | None = Query(None, max_length=40),
           usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """As cartas que a medicao tem, com o texto do cadastro do contrato ja' preenchido. Com `numero` (o digitado para
    a primeira carta), cada carta vem com o seu numero: a segunda recebe o seguinte, e `usos` avisa o que ja' o usa."""
    _medicao_existe(conn, mid)
    try:
        r = cartas_medicao.sugeridas(conn, mid)
        if numero and numero.strip() and r["cartas"]:
            for c, n in zip(r["cartas"], cartas_medicao.numeros(conn, mid, numero, len(r["cartas"])), strict=True):
                c.update(n)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return r


@router.post("/api/medicoes/{mid}/cartas/{papel}/previa")
def previa(mid: ID, papel: Literal["medicao", "reajuste", "medicao_reajuste"], dados: CartaIn,
           usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """O PDF da carta com o que a pessoa conferiu e editou. So' para olhar: nao grava nem numera nada."""
    _medicao_existe(conn, mid)
    campos = dados.model_dump()
    campos["data"] = dados.data.isoformat() if dados.data else None
    campos["destinatario"] = _linhas(dados.destinatario, "destinatario")
    campos["ac"] = _linhas(dados.ac, "ac")
    if not campos["destinatario"]:
        raise HTTPException(422, "Informe o destinatário da carta")
    try:
        pdf = cartas_medicao.gerar(conn, mid, papel, campos)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return Response(pdf, media_type=arquivos.MIME, headers={
        "Content-Disposition": 'inline; filename="carta-previa.pdf"', "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"})

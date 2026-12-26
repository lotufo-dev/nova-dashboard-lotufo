"""A reserva de envio presa (revisao do pacote 1, 10/10/2026). Regra em `envio_reserva`; aqui so' entrada e HTTP. Ela nao
expira sozinha: depois de a pessoa conferir a caixa de Enviados, sai por aqui, liberada com justificativa (o e-mail nao
saiu) ou encerrada (ele consta, e o envio nao tem registro por fora), ou pelo registro do envio externo. Com o e-mail que o
sistema sabe que saiu, o mesmo pedido conclui o registro do envio."""
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app import envio_reserva
from app.api_auth import conexao
from app.api_medicoes import MAX_INT64
from app.permissoes import exigir, tem

router = APIRouter()


class LiberarIn(BaseModel):
    tabela: Literal["protocolos", "espelhos", "pleitos", "medicao_planilha_envios", "medicao_assinados_envios",
                    "copia_dono_envios", "medicao_complemento_envios",
                    "medicao_resposta_pedido_envios"]
    id: int = Field(ge=1, le=MAX_INT64)
    justificativa: str = Field(max_length=2000)
    conferi_enviados: bool          # declaracao explicita (gate Sol S5): o e-mail NAO consta
    consta_nos_enviados: bool = False       # o e-mail consta: encerra o envio que nao tem registro por fora


@router.post("/api/envios/liberar")
def liberar(dados: LiberarIn, usuario: dict = Depends(exigir("editar_cadastros")),
            conn: sqlite3.Connection = Depends(conexao)):
    # issue #420: a copia do dono so' se envia como admin; a reserva dela, idem
    if dados.tabela == "copia_dono_envios" and not tem(usuario["perfil"], "administrar"):
        raise HTTPException(403, "Permissão necessária: administrar")
    try:
        concluido = envio_reserva.liberar_manual(conn, usuario["id"], dados.tabela, dados.id, dados.justificativa,
                                                 dados.conferi_enviados, dados.consta_nos_enviados)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    # o e-mail saiu: em vez de liberar, o registro do envio foi concluido ou o envio foi encerrado
    return {"ok": True, **({"concluido": concluido} if concluido else {})}

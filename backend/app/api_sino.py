"""O sino do topo: `GET /api/sino`. So' leitura, montada em `sino.itens` com o recorte do perfil.

Exige `editar_cadastros`: todo item do sino e' de quem envia ou administra. A diretoria, que so' consulta, recebe 403,
como nas outras rotas de quem envia (respostas nao vistas, remetente); a tela nao mostra o sino para ela."""
import sqlite3

from fastapi import APIRouter, Depends

from app import sino
from app.api_auth import conexao
from app.permissoes import exigir

router = APIRouter()


@router.get("/api/sino")
def itens_do_sino(usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
                  conn: sqlite3.Connection = Depends(conexao)):
    return {"itens": sino.itens(conn, usuario)}

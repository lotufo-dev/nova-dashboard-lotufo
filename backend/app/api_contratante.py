"""As abas da pagina do contratante (issue #818): `GET /api/contratantes/{chave}/medicoes` e `.../siga`, cada uma o
recorte de uma tela que ja' existe (`app/contratante.py`). So' leitura, com sessao. O Em aberto do contratante saiu
daqui (docs/adr/0022): e' o Em aberto do Financeiro filtrado por ele (`GET /api/a-receber`, `?contratante=` na tela).

Medicoes e' de quem ve os paineis (`ver_paineis`, os tres perfis), como a fila de Medicoes. Processos no SIGA e' de quem abre a tela SIGA (`ver_siga`, issue #829: os tres perfis, a diretoria so' para
ler); quem nao tem a permissao recebe 403. Chave que nenhuma obra tem: 404."""
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Path

from app import contratante
from app.api_auth import conexao
from app.permissoes import VER_SIGA, exigir

router = APIRouter()

# a chave da pagina do contratante, como o endereco a aceita (`ehChave` em rota.tsx)
CHAVE = Path(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")


def _recorte(ler, *args):
    """A aba do contratante; a chave que nenhuma obra tem e' 404 (`contratante.ContratanteDesconhecido`)."""
    try:
        return ler(*args)
    except contratante.ContratanteDesconhecido as e:
        raise HTTPException(404, str(e)) from None


@router.get("/api/contratantes/{chave}/medicoes")
def medicoes_do_contratante(chave: str = CHAVE, _=Depends(exigir("ver_paineis", com_csrf=False)),
                            conn: sqlite3.Connection = Depends(conexao)):
    """A fila de trabalho da competencia em trabalho, so' das obras do contratante."""
    return _recorte(contratante.medicoes, conn, chave)


@router.get("/api/contratantes/{chave}/siga")
def siga_do_contratante(chave: str = CHAVE, _=Depends(exigir(VER_SIGA, com_csrf=False)),
                        conn: sqlite3.Connection = Depends(conexao)):
    """Os processos vivos das obras do contratante, do mais parado para o menos. Sem `ver_siga`, 403."""
    return _recorte(contratante.processos_no_siga, conn, chave)

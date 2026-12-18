"""Numeros da diretoria (bloco 8; spec 2026-09-21 §10.5): o Resumo e o QDOP da lista de Obras, a exportacao do QDOP,
a pagina Fechamento (issue #748), a pagina Em aberto (issue #816) e a pagina Resumo das medicoes (issue #749). So'
leitura; a operacao tambem ve."""
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response

from app import a_receber, diretoria, fechamento, financeiro_csv, qdop, resumo_medicoes, tempo
from app.api_auth import conexao
from app.api_paineis import _csv, _texto_seguro
from app.dinheiro import format_brl
from app.permissoes import exigir

router = APIRouter()
MIME_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MES = r"^[0-9]{4}-(0[1-9]|1[0-2])$"


@router.get("/api/diretoria")
def painel(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    return diretoria.painel(conn)


@router.get("/api/fechamento")
def fechamento_mensal(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Issue #748: medido, aprovado, protocolado e recebido por mes de competencia, de 2025 ao ano corrente (`fechamento.anos`), na cota, com o em
    aberto nota a nota (`app/fechamento.py`). Issue #815: e os mesmos numeros de cada contratante no ano
    (`por_contratante`), que somam o total do ano. `baixas_rm`: quando as baixas do RM foram lidas, o mesmo do Em aberto
    (o cabecalho do Financeiro mostra nas duas abas)."""
    return {**fechamento.fechamento(conn), "baixas_rm": a_receber.baixas_do_rm(conn, tempo.agora_utc())}


# o filtro por obra do Em aberto do Financeiro: o id do contrato
OBRA = Query(None, ge=1, le=2**53)
# a chave do contratante (`diretoria.chave_do_contratante`), a de `?contratante=` na tela
CHAVE = Query(None, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
ANO = Query(None, pattern=r"^[0-9]{4}$")


def _em_aberto(conn, obra: int | None) -> dict:
    try:
        return a_receber.a_receber(conn, contrato_id=obra)
    except a_receber.ObraDesconhecida:
        raise HTTPException(404, "Obra não encontrada.")


@router.get("/api/a-receber")
def a_receber_nota_a_nota(obra: int | None = OBRA, _=Depends(exigir("ver_paineis", com_csrf=False)),
                          conn: sqlite3.Connection = Depends(conexao)):
    """O Em aberto do Financeiro (`app/a_receber.py`, docs/adr/0023): nota a nota, por contratante e pela data do
    protocolo, com o tempo parado, o processo e o que fica a' parte. `obra` recorta tudo para um contrato. Quem ve o
    Fechamento ve esta aba; com o total a receber nao liberado, so' a trava."""
    return _em_aberto(conn, obra)


@router.get("/api/a-receber.csv")
def a_receber_csv(obra: int | None = OBRA, contratante: str | None = CHAVE,
                  _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """O CSV do Em aberto com o recorte da tela (`app/financeiro_csv.py`): as notas no total e as de fora dele,
    marcadas. Sem o total a receber liberado, nada sai."""
    r = _em_aberto(conn, obra)
    if not r["total_a_receber_liberado"]:
        raise HTTPException(403, "O Em aberto ainda não está liberado no cadastro.")
    contratante = financeiro_csv.chave_da_resposta(r, contratante)
    linhas = [[*map(_texto_seguro, x[:8]), format_brl(x[8]), *x[9:]]
              for x in financeiro_csv.linhas_em_aberto(r, contratante)]
    return _csv(financeiro_csv.nome_em_aberto(r, contratante, tempo.hoje_local()), financeiro_csv.CABECALHO_EM_ABERTO, linhas)


@router.get("/api/fechamento.csv")
def fechamento_csv(ano: str | None = ANO, _=Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    """O CSV do Fechamento de `ano` (padrao, o mais novo da pagina), uma linha por medicao, com a trava da pagina."""
    f = fechamento.fechamento(conn)
    ano = ano or f["anos"][-1]
    if ano not in f["anos"]:
        raise HTTPException(422, "Ano fora do Fechamento.")
    brl = lambda v: "" if v is None else format_brl(v)
    linhas = [[*map(_texto_seguro, x[:5]), x[5], *map(brl, x[6:])]
              for x in financeiro_csv.linhas_fechamento(f, ano, financeiro_csv.contratantes_das_obras(conn))]
    return _csv(f"fechamento-{ano}.csv", financeiro_csv.CABECALHO_FECHAMENTO, linhas)


# issue #805: o filtro por contratante da pagina; a sigla que a propria resposta lista em `contratantes`
CONTRATANTE = Query(None, min_length=1, max_length=120)


@router.get("/api/resumo-medicoes")
def resumo_das_medicoes(mes: str | None = Query(None, pattern=MES), contratante: str | None = CONTRATANTE,
                        _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Issues #749 e #805: a etapa do ciclo da medicao de cada obra na competencia `mes` (AAAA-MM; sem ela, a
    competencia em trabalho), o medido do mes com as referencias, as obras sem medicao nela e as medicoes abertas de
    competencias anteriores (`app/resumo_medicoes.py`). `contratante` recorta tudo para as obras dele."""
    return resumo_medicoes.resumo(conn, mes=mes, contratante=contratante)


@router.get("/api/resumo-medicoes/matriz")
def resumo_das_medicoes_matriz(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Issue #659: a matriz obra por competencia, com a etapa da medicao de cada mes (`resumo_medicoes.matriz`). Ate'
    19/11/2026 vinha no painel da Inicio; a decisao do dono de 19/11/2026 (#805) a trouxe para o Resumo das medicoes,
    numa aba propria, lida so' quando a aba abre. O mesmo publico das duas paginas (`ver_paineis`)."""
    return resumo_medicoes.matriz(conn)


@router.get("/api/resumo-medicoes.csv")
def resumo_das_medicoes_csv(mes: str | None = Query(None, pattern=MES), contratante: str | None = CONTRATANTE,
                            _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """A relacao que a pagina mostra, na mesma ordem e com o mesmo recorte. Obra, contratante e medicao sao texto do
    cadastro: passam pelo `_texto_seguro` (formula em planilha)."""
    r = resumo_medicoes.resumo(conn, mes=mes, contratante=contratante)
    linhas = [[*(_texto_seguro(v) for v in linha[:4]), *linha[4:]] for linha in resumo_medicoes.linhas_csv(r, format_brl)]
    return _csv(f"resumo-das-medicoes-{r['mes']}.csv", resumo_medicoes.CABECALHO_CSV, linhas)


@router.get("/api/diretoria/qdop")
def qdop_linhas(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """As linhas do QDOP para a janela de conferencia da lista de Obras (tela aprovada em 03/12/2026): as mesmas do
    arquivo (`qdop.linhas`, na cota, todas as obras menos as rescindidas, sem os filtros da tela), em centavos."""
    hoje = tempo.hoje_local()
    linhas = qdop.linhas(conn, hoje)
    return {"hoje": hoje.isoformat(), "linhas": linhas, "versao": qdop.versao(hoje, linhas)}


@router.get("/api/diretoria/qdop.xlsx")
def qdop_xlsx(versao: str | None = None, _=Depends(exigir("ver_paineis", com_csrf=False)),
              conn: sqlite3.Connection = Depends(conexao)):
    hoje = tempo.hoje_local()
    try:
        dados = qdop.gerar_xlsx(conn, hoje, conferida=versao)
    except qdop.ConferenciaDesatualizada:
        raise HTTPException(409, "O QDOP mudou. Confira a nova posição antes de baixar.") from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    nome = f"GL.SGI.FRP.DE.250 - QDOP - {hoje.isoformat()}.xlsx"
    return Response(dados, media_type=MIME_XLSX, headers={
        "Content-Disposition": f'attachment; filename="{nome}"',
        "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

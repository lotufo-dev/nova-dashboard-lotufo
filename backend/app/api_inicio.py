"""Tela inicial e lista de medicoes em andamento (bloco 6; spec 2026-09-21 §10.1 e §10.2). So' leitura.

Registrado ANTES do router de medicoes: `/api/medicoes/andamento`, `/api/medicoes/resumo`, `/api/medicoes/fila`,
`/api/medicoes/lista`, `/api/medicoes/mes`, `/api/medicoes/mes.csv` e `/api/medicoes/12-meses` nao podem cair em
`/api/medicoes/{medicao_id}`."""
import sqlite3

import re

from fastapi import APIRouter, Depends, HTTPException, Query

from app import avisos, fila_medicoes, inicio as pagina_inicio, medicoes, medicoes_mes, tempo
from app.api_auth import conexao
from app.api_medicoes import MAX_INT64
from app.api_paineis import _csv, _texto_seguro
from app.dinheiro import format_brl
from app.permissoes import VER_SIGA, exigir, tem

router = APIRouter()


@router.get("/api/inicio")
def inicio(vencimentos: bool = Query(False), usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    """A fila de avisos do perfil, a mesma em toda tela que a le. `vencimentos=1` (a pagina Inicio, #947): junto, os
    proximos vencimentos, tirados da mesma leitura da fila (`inicio.avisos_e_vencimentos`); os avisos vem iguais."""
    publico = "diretoria" if usuario.get("perfil") == "diretoria" else "operacao"
    # #881: os avisos do SIGA (o processo parado, o protocolo novo, o monitor sem leitura) so' para quem tem `ver_siga`
    com_siga = tem(usuario["perfil"], VER_SIGA)
    if vencimentos:
        return {**pagina_inicio.avisos_e_vencimentos(conn, publico, com_siga), "resumo": avisos.resumo_mes(conn)}
    return {"avisos": avisos.listar(conn, publico=publico, com_siga=com_siga), "resumo": avisos.resumo_mes(conn)}


@router.get("/api/inicio/painel")
def painel(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Pagina Inicio (decisoes do dono de 30/11/2026): os numeros da competencia em trabalho e o medido e o protocolado
    em 12 meses (`inicio.painel`), os mesmos para todo perfil. Os proximos vencimentos saem com os avisos
    (`/api/inicio?vencimentos=1`, #947)."""
    return pagina_inicio.painel(conn)


@router.post("/api/inicio/janela-do-dia")
def janela_do_dia(usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """#957 (P18): o acesso de agora conta, e no primeiro acesso do dia vem o que entrou em "Ações pendentes" desde o
    acesso anterior (`janela_do_dia.abrir`). So' quem opera: a diretoria nao tem Acoes pendentes."""
    from app import janela_do_dia as janela
    return janela.abrir(conn, usuario["id"])


@router.get("/api/medicoes/andamento")
def andamento(contrato_id: int | None = Query(None, ge=1, le=MAX_INT64), estado: str | None = Query(None, max_length=30),
              _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    linhas = medicoes.em_andamento(conn, contrato_id, estado)
    if contrato_id is not None:
        # #925: a faixa do alto da pagina da medicao diz com quem esta' e ha' quantos dias uteis, pela leitura unica do
        # tempo parado (`fila_medicoes.paradas`, a mesma da lista de Medicoes)
        paradas = fila_medicoes.paradas(conn, tempo.hoje_local())
        com_pedido = fila_medicoes.pedidos(conn)
        # a medicao e o reajuste que a Fila junta numa linha: a nota de uma das metades que espera o "Validar" poe as
        # duas com a Lotufo, no passo Notas (a pagina do par e' uma so')
        todas = linhas if estado is None else medicoes.em_andamento(conn, contrato_id)
        com_nota = {i: x["passo"] for x in medicoes.linhas_em_andamento(conn, andamento=todas) if x["nota_a_validar"]
                    for i in x["medicao_ids"]}
        for x in linhas:
            pedido = x["id"] in com_pedido      # #957: pedido do orgao em aberto, com a Lotufo
            if x["id"] in com_nota:
                x.update(nota_a_validar=True, passo=com_nota[x["id"]], proximo_passo=com_nota[x["id"]]["nome"])
            x["com_quem"] = fila_medicoes.com_quem(x["passo"]["numero"], x["estado"], pedido, x["nota_a_validar"])
            x["parada"] = paradas.get(x["id"])
            # pagina da obra (04/12/2026): o ato da vez de quem opera ("Gerar espelho"), o mesmo da fila de Medicoes
            x["acao"] = fila_medicoes.acao(x["passo"]["numero"], x["estado"], pedido, x["nota_a_validar"])
    return linhas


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
def lista(usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """Tela Medicoes na identidade TA (issue #925): toda medicao em aberto, de qualquer competencia, agrupada por quem
    age, e as concluidas no mes (`fila_medicoes.lista`, que guarda o contrato da resposta). So' leitura, igual para todo
    perfil que ve os paineis, menos o SIGA da linha do orgao, so' para quem tem `ver_siga` (#829). A rota
    `/api/medicoes/fila` continua para o quadro do mes e para a aba Medicoes da pagina do contratante."""
    return fila_medicoes.lista(conn, com_siga=tem(usuario["perfil"], VER_SIGA))


COMPETENCIA = r"^[0-9]{4}-(0[1-9]|1[0-2])$"


def _mes(conn, competencia: str | None, com_siga: bool = False) -> dict:
    try:
        return medicoes_mes.mes(conn, competencia=competencia, com_siga=com_siga)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/api/medicoes/mes")
def mes(competencia: str | None = Query(None, pattern=COMPETENCIA),
        usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """A vista Mes da lista de Medicoes (issue #925): cada obra ativa na competencia, etapa por etapa, no valor cheio
    (`medicoes_mes.mes`, que guarda o contrato da resposta). Tambem a situacao de cada obra na competencia em trabalho
    para a janela "Nova medição". So' leitura, igual para todo perfil que ve os paineis, menos o SIGA da linha do
    orgao, so' para quem tem `ver_siga` (#829)."""
    return _mes(conn, competencia, com_siga=tem(usuario["perfil"], VER_SIGA))


@router.get("/api/medicoes/mes.csv")
def mes_csv(competencia: str | None = Query(None, pattern=COMPETENCIA),
            contratante: str | None = Query(None, max_length=80),
            etapa: str | None = Query(None, pattern="^(" + "|".join(medicoes_mes.ETAPAS) + ")$"),
            busca: str | None = Query(None, max_length=80),
            _=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """O CSV da vista Mes no valor cheio, com o recorte da tabela (contratante, etapa e busca)."""
    r = _mes(conn, competencia)
    linhas = medicoes_mes.linhas_csv(medicoes_mes.recorte(r, contratante, etapa, busca), r["competencia"], format_brl)
    linhas = [[*(_texto_seguro(v) for v in linha[:3]), *linha[3:]] for linha in linhas]
    partes = [r["competencia"], *(re.sub(r"[^a-z0-9]+", "-", medicoes_mes._sem_acento(x)).strip("-")
                                  for x in (contratante, etapa, busca) if x)]
    return _csv("medicoes-" + "-".join(p for p in partes if p) + ".csv", medicoes_mes.CABECALHO_CSV, linhas)


@router.get("/api/medicoes/12-meses")
def doze_meses(_=Depends(exigir("ver_paineis", com_csrf=False)), conn: sqlite3.Connection = Depends(conexao)):
    """A vista 12 meses da lista de Medicoes (issue #925): a situacao da medicao de cada obra ativa nas 12 ultimas
    competencias, sem atraso e com o inicio do contrato (`medicoes_mes.doze_meses`)."""
    return medicoes_mes.doze_meses(conn)

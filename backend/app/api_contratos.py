"""Leitura de contratos. Bloco 9: a escrita saiu; contrato entra pelo cadastro versionado."""
import json
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException

from app import (contratos, custo_obra, db, diretoria, fechamento, ficha_obra, medicoes, nome_obra, notas, paineis, prazos,
                 tempo)
from app.api_auth import conexao
from app.api_medicoes import ID
from app.permissoes import exigir

router = APIRouter(prefix="/api/contratos")


def _existe(conn: sqlite3.Connection, contrato_id: int) -> None:
    """404 antes de tocar no repositorio.

    As leituras de `contratos` assumem que o contrato existe (subscrito no fetchone)
    e estourariam TypeError com id inexistente -- a rota tem que barrar antes.
    """
    if conn.execute("SELECT id FROM contratos WHERE id=?", (contrato_id,)).fetchone() is None:
        raise HTTPException(404, "Contrato não encontrado")


def _espera_medicao(c: dict, prazo: dict, competencia: str) -> bool:
    """A obra que devia medir na competencia: ativa, sem encerramento iniciado, nao paralisada e com a execucao ja'
    comecada ate' o fim dela (sem inicio no cadastro, conta como comecada)."""
    inicio = c.get("execucao_inicio")
    return (c["estado"] == "ativo" and not c.get("encerramento_iniciado_em") and not prazo["paralisada_desde"]
            and (not inicio or inicio[:7] <= competencia))


@router.get("")
def listar(usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    # #1008: um retrato so' do banco; as medicoes do Fechamento (o Em aberto e o medido do mes) lidas uma vez
    with db.memo_de_leitura(conn):
        return _listar(conn)


def _listar(conn: sqlite3.Connection) -> list[dict]:
    # A9: os dias ate' o fim da execucao e da vigencia e o pedido de prorrogacao em curso, por obra.
    # Redesenho de Obras (#159): o medido (execucao e projeto, #742) e o saldo a executar, em valor cheio (a mesma
    # conta do saldo do cronograma da obra, `paineis.saldo`), para o % executado e para a soma por contratante.
    # O contratante e' o mesmo de Medicoes ("SINFRA" para toda a familia, com a superintendencia em `orgao_sub`).
    hoje = tempo.hoje_local()
    orgaos = {r["id"]: r for r in conn.execute(
        "SELECT c.id, c.orgao AS orgao_texto, o.familia, o.chave, o.nome FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id")}
    medido = paineis.medido_por_contrato(conn)       # uma consulta so', nao uma por obra
    # #645: a lista de Obras le `posicao`, na cota da Lotufo: vigente, medido e saldo pela conta do topo da pagina da
    # obra (`paineis.posicao_na_cota`). Tela Obras aprovada em 03/12/2026 (docs/adr/0023): o Em aberto de cada obra e' o
    # do Financeiro (`fechamento.em_aberto_por_obra`, a conta unica), nulo ate' o total a receber ser liberado
    # (`diretoria._liberado`, a trava de quem mostra), quando a tela mostra "—". O "a receber" antigo saiu da lista.
    em_aberto = fechamento.em_aberto_por_obra(conn) if diretoria._liberado(conn) else None
    # #805 (Obras por contratante), tudo na cota:
    # - `contratante_chave`: a chave estavel do contratante, para o endereco da pagina dele;
    # - `andamento`: o ritmo e o necessario por mes, pela conta do painel "Prazo" da pagina da obra
    #   (`prazos.ritmo_na_cota`), sobre o saldo de `posicao`, e a `leitura` pronta (#822: adiantada, atencao, devagar,
    #   ou o motivo de a obra ficar fora da regua), a mesma que `/ficha` devolve em `ritmo.leitura`;
    # - `medido_mes`: o medido da ultima competencia fechada e o da anterior a ela (a referencia da variacao), o
    #   mesmo numero que o Fechamento mostra para a obra naquele mes (`fechamento.medido_do_mes_fechado`).
    do_mes = fechamento.medido_do_mes_fechado(conn, hoje)
    saida = []
    for c in contratos.listar(conn):
        o = orgaos[c["id"]]
        contratante, orgao_sub = medicoes.contratante(o["familia"], o["chave"], o["nome"], o["orgao_texto"])
        feito = medido.get(c["id"], 0)
        posicao = paineis.posicao_na_cota(c["valor_vigente_execucao_centavos"], feito, c["percentual_direito_bp"])
        prazo = prazos.resumo(conn, c["id"], hoje)
        ritmo = prazos.ritmo_na_cota(conn, c["id"], hoje, c["percentual_direito_bp"], posicao["saldo_centavos"])
        saida.append({**c, **nome_obra.campos(c), **prazo, "contratante": contratante,
                      "orgao_sub": orgao_sub,
                      "contratante_chave": diretoria.chave_do_contratante(o["familia"], o["chave"]),
                      "medido_centavos": feito, "saldo_centavos": c["valor_vigente_execucao_centavos"] - feito,
                      "posicao": {**posicao,
                                  "em_aberto_centavos": None if em_aberto is None else em_aberto.get(c["id"], 0)},
                      "andamento": {"ritmo_centavos": ritmo["ritmo_centavos"], "necessario_centavos": ritmo["necessario_centavos"],
                                    "leitura": ritmo["leitura"]},
                      "medido_mes": {"competencia": do_mes["competencia"],
                                     "valor_centavos": do_mes["por_obra"].get(c["id"], 0),
                                     "referencia_competencia": do_mes["referencia_competencia"],
                                     "referencia_centavos": (do_mes["referencia_por_obra"].get(c["id"], 0)
                                                             if do_mes["referencia_competencia"] else None),
                                     # "N de M obras medidas" (tela Obras, decisao 1 de 03/12/2026): a obra tem medicao
                                     # na competencia (`medida`) e devia ter (`esperada`: ativa, sem encerramento
                                     # iniciado e nao paralisada); a variacao so' aparece quando todas mediram
                                     "medida": c["id"] in do_mes["por_obra"],
                                     "esperada": _espera_medicao(c, prazo, do_mes["competencia"])}})
    return saida


@router.get("/{contrato_id}")
def detalhe(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
            conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, contrato_id)
    return contratos.vigente(conn, contrato_id)


@router.get("/{contrato_id}/custo")
def custo(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
          conn: sqlite3.Connection = Depends(conexao)):
    """Issue #491 e #748: o custo lancado no RM por competencia da obra com cadastro de custo (a coluna "Custo lançado
    no RM" da aba Medicoes da obra). #804: a obra sem cadastro de custo responde 200, vazia e com o motivo
    (`sem_cadastro`), e a pagina nao mostra a coluna; o 404 virava erro de console em toda pagina de obra. 404 so' na
    obra inexistente."""
    _existe(conn, contrato_id)
    try:
        return custo_obra.custo_da_obra(conn, contrato_id)
    except custo_obra.SemCadastro as e:
        return {"contrato_id": contrato_id, "sem_cadastro": True, "motivo": str(e), "linhas": []}
    except custo_obra.RegraDesconhecida as e:
        raise HTTPException(422, str(e)) from None
    except custo_obra.CentroDisputado as e:
        raise HTTPException(409, str(e)) from None


@router.get("/{contrato_id}/cabecalho")
def cabecalho(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
              conn: sqlite3.Connection = Depends(conexao), x_dash_tela: Annotated[str | None, Header()] = None):
    """O nome, o contratante, os prazos e a situacao da obra: o que a pagina da obra, a da medicao e a Nova medicao
    escrevem primeiro. So' leitura barata, a mesma seja qual for o numero de medicoes (`test_velocidade_leitura`): a conta
    que percorre todas elas sai em rota propria, como o Em aberto, abaixo, para o nome nao esperar por ela.
    A aba aberta antes dessa mudanca nao manda `X-Dash-Tela` (api.ts) e ainda procura o Em aberto aqui: para ela, ele vai."""
    _existe(conn, contrato_id)
    # #805: o contratante e a chave da pagina dele, para o caminho "Obras > contratante > obra".
    c = {**contratos.cabecalho(conn, contrato_id), **diretoria.contratante_da_obra(conn, contrato_id)}
    return c if x_dash_tela else {**c, "em_aberto": em_aberto_da_obra(conn, contrato_id)}


@router.get("/{contrato_id}/em-aberto")
def em_aberto(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
              conn: sqlite3.Connection = Depends(conexao)):
    """O Em aberto do alto da pagina da obra (`em_aberto_da_obra`); nulo enquanto o total nao for liberado."""
    _existe(conn, contrato_id)
    return em_aberto_da_obra(conn, contrato_id)


def em_aberto_da_obra(conn: sqlite3.Connection, contrato_id: int) -> dict | None:
    """O Em aberto do alto da pagina da obra (docs/adr/0023, conta unica): a soma de `total` de
    `fechamento.em_aberto(contrato_id=...)`, o MESMO numero que o Financeiro > Em aberto mostra com `?obra=`. `linhas` e'
    quantas notas (ou medicoes protocoladas sem nota) o somam; `a_parte_centavos`, o que o Financeiro poe a' parte,
    fora do total (anterior a 2025, sem atualizacao do RM e nota sem medicao). Sem o total liberado (`diretoria._liberado`), nulo."""
    if not diretoria._liberado(conn):
        return None
    e = fechamento.em_aberto(conn, contrato_id)
    return {"valor_centavos": sum(x["valor_centavos"] for x in e["total"]), "linhas": len(e["total"]),
            "a_parte_centavos": sum(x["valor_centavos"] for k in ("anteriores", "sem_atualizacao", "notas_sem_medicao")
                                    for x in e[k])}


@router.get("/{contrato_id}/ficha")
def ficha(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
          conn: sqlite3.Connection = Depends(conexao)):
    """#510: contrato, ultima medicao, medicao em andamento e proximos vencimentos da ficha executiva da obra."""
    _existe(conn, contrato_id)
    return ficha_obra.da_obra(conn, contrato_id)


@router.get("/{contrato_id}/cadastro")
def cadastro(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
             conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, contrato_id)
    return contratos.cadastro_da_obra(conn, contrato_id)


@router.get("/{contrato_id}/custo-rm")
def custo_rm(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
             conn: sqlite3.Connection = Depends(conexao)):
    """#488: o custo por tarefa e a baixa de estoque do RM da obra, pelo centro de custo atual e pelos anteriores,
    na coligada da entidade do contrato; consorcio sem centro, pela coligada inteira so' se for a unica obra dela.
    Linhas como vieram do RM (o que nao e' custo a tela separa)."""
    _existe(conn, contrato_id)
    c = conn.execute("""SELECT c.centro_custo_rm, c.centros_custo_anteriores_rm, e.coligada_rm
                        FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1) WHERE c.id=?""",
                     (contrato_id,)).fetchone()
    if c is None or c["coligada_rm"] is None:
        return {"custo": [], "estoque": []}
    centros = [c["centro_custo_rm"], *json.loads(c["centros_custo_anteriores_rm"] or "[]")]
    centros = sorted({x.strip() for x in centros if x and x.strip()})
    if centros:
        filtro = f"coligada=? AND centro_custo IN ({','.join('?' * len(centros))})"
    elif c["coligada_rm"] != 1 and conn.execute(
            """SELECT COUNT(*) FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
               WHERE e.coligada_rm=?""", (c["coligada_rm"],)).fetchone()[0] == 1:
        # so' quando e' a unica obra da coligada: com duas, a coligada nao diz de qual obra e' o custo
        filtro = "coligada=?"
    else:
        return {"custo": [], "estoque": []}
    args = (c["coligada_rm"], *centros)
    custo = conn.execute(f"""SELECT centro_custo, projeto, tarefa, natureza, mes, qtd, valor_centavos
                             FROM rm_custo_tarefas WHERE {filtro}
                             ORDER BY mes, centro_custo, tarefa, natureza, id""", args)
    estoque = conn.execute(f"""SELECT centro_custo, tipo_movimento, mes, qtd, valor_centavos
                               FROM rm_estoque_baixas WHERE {filtro}
                               ORDER BY mes, centro_custo, tipo_movimento, id""", args)
    return {"custo": [dict(r) for r in custo], "estoque": [dict(r) for r in estoque]}


@router.get("/{contrato_id}/notas")
def notas_da_obra(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                  conn: sqlite3.Connection = Depends(conexao)):
    _existe(conn, contrato_id)
    return notas.do_contrato(conn, contrato_id)


@router.get("/{contrato_id}/custo-grupos")
def custo_grupos(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                 conn: sqlite3.Connection = Depends(conexao)):
    # Issue #489: grupos da planilha do orgao com as tarefas do RM; obra sem secao `custo:` devolve lista vazia.
    _existe(conn, contrato_id)
    return contratos.custo_grupos(conn, contrato_id)

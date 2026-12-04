"""Administracao > Conferencia com o RM (prototipo aprovado em 03/12/2026): o que a tela le de uma vez.

Os grupos de sempre (`sincronizacao_rm.reconciliacao`: medicoes sem nota do RM, divergencias de valor, vinculos
desfeitos, recebidas sem baixa, baixadas por valor menor) com a obra de cada linha no nome da tela
(`nome_obra.campos`) e, na medicao aberta, o "Parada ha'" da fila de trabalho (`fila_medicoes.paradas`, a leitura
unica do tempo parado). Dois grupos sao desta tela:

- Notas sem medicao: so' as notas de cobranca ao orgao que caem numa obra (a regra de `diretoria._notas_do_rm`, a
  mesma do faturado), ativas e sem vinculo vigente. A lista antiga (`nfs_sem_medicao` da reconciliacao) trazia toda
  nota ativa das coligadas, inclusive a que nao e' cobranca ao orgao: continua na rota do RM para quem a usa.
- Detectadas a conferir: a fila antiga da deteccao (`arquivo_sugestoes`, estado pendente), so' leitura, ate' o dono
  arquivar de uma vez (`arquivar_fila`, migracao 103). E' a unica leitura de tabela `arquivo_` no sistema
  (docs/adr/0026): a tabela nao muda; arquivar grava a linha nova e o grupo some.
"""
from __future__ import annotations

import datetime
import json
import sqlite3

from app import auditoria, db, diretoria, fila_medicoes, medicoes, monitoramento, nome_obra, sincronizacao_rm, tempo

DIAS_DESFEITAS = 30          # Vinculos desfeitos: os ultimos 30 dias (decisao do dono, prototipo de 03/12/2026)
TIPO_DETECTADA = "medicao_detectada"
TIPO_NOTA = "nf_ambigua"
JA_ARQUIVADA = "A fila antiga já foi arquivada."
FILA_VAZIA = "A fila antiga não tem nada pendente para arquivar."


def _obras(conn) -> dict[int, dict]:
    return {r["id"]: {"obra": r["obra"], "obra_numero": r["obra_numero"]}
            for r in conn.execute(f"SELECT c.id, {nome_obra.SQL} FROM contratos c")}


def _obra(obras: dict, contrato_id) -> dict:
    return obras.get(contrato_id) or {"obra": None, "obra_numero": None}


def notas_sem_medicao(conn, obras: dict | None = None) -> list[dict]:
    """As notas de cobranca ao orgao (`diretoria._notas_do_rm`), ativas, sem vinculo vigente com medicao nenhuma, da
    emissao mais recente para a mais antiga. `empresa` e' a entidade da coligada da nota (nome curto, senao o nome)."""
    obras = obras if obras is not None else _obras(conn)
    vinculadas = {r[0] for r in conn.execute("SELECT DISTINCT nota_id FROM nf_alocacoes WHERE desfeita_em IS NULL")}
    empresas = {r["coligada_rm"]: r["nome"] for r in conn.execute(
        "SELECT coligada_rm, COALESCE(NULLIF(nome_curto, ''), nome) AS nome FROM entidades "
        "WHERE coligada_rm IS NOT NULL ORDER BY id DESC")}
    out = []
    for n, c, _ in diretoria._notas_do_rm(conn):
        if n["situacao"] != "ativa" or n["id"] in vinculadas:
            continue
        extra = conn.execute("SELECT serie, campo_livre1 FROM notas_fiscais WHERE id=?", (n["id"],)).fetchone()
        out.append({"nota_id": n["id"], "numero": n["numero"], "serie": extra["serie"], "coligada": n["coligada"],
                    "empresa": empresas.get(n["coligada"]), "contrato_id": c["id"], **_obra(obras, c["id"]),
                    "emissao": (n["emissao"] or "")[:10] or None, "valor_centavos": n["valor_centavos"],
                    "campo_livre1": extra["campo_livre1"]})
    out.sort(key=lambda x: (x["emissao"] or "", x["nota_id"]), reverse=True)
    return out


def arquivamento(conn) -> dict | None:
    """O arquivamento da fila antiga, se ja' houve: quando, quem e quantas eram."""
    r = conn.execute("SELECT f.arquivada_em, f.usuario_id, u.nome, f.medicoes, f.notas FROM fila_antiga_arquivada f "
                     "LEFT JOIN usuarios u ON u.id=f.usuario_id WHERE f.id=1").fetchone()
    if r is None:
        return None
    return {"arquivada_em": tempo.iso_utc(r["arquivada_em"]), "usuario_id": r["usuario_id"], "usuario": r["nome"],
            "medicoes": r["medicoes"], "notas": r["notas"]}


def _pendentes(conn, tipo: str) -> list[sqlite3.Row]:
    return conn.execute("SELECT id, payload, criado_em FROM arquivo_sugestoes WHERE estado='pendente' AND tipo=? "
                        "ORDER BY criado_em DESC, id DESC", (tipo,)).fetchall()


def fila_antiga(conn, obras: dict | None = None) -> dict:
    """A fila antiga, so' leitura: as medicoes detectadas (`detectadas`) e quantas notas sugeridas (`notas`) estao
    pendentes. Arquivada, as duas vem vazias e `arquivada` diz quando e quem."""
    arquivada = arquivamento(conn)
    if arquivada is not None:
        return {"arquivada": arquivada, "detectadas": [], "notas": 0}
    obras = obras if obras is not None else _obras(conn)
    detectadas = []
    for r in _pendentes(conn, TIPO_DETECTADA):
        try:
            p = json.loads(r["payload"])
        except ValueError:
            p = {}
        p = p if isinstance(p, dict) else {}
        cid = p.get("contrato_id")
        detectadas.append({"id": r["id"], "contrato_id": cid, **_obra(obras, cid), "numero": p.get("numero"),
                           "tipo": p.get("tipo"), "competencia": p.get("competencia"),
                           "valor_centavos": p.get("valor_protocolado_centavos"),
                           "detectada_em": tempo.iso_utc(r["criado_em"])})
    return {"arquivada": None, "detectadas": detectadas, "notas": len(_pendentes(conn, TIPO_NOTA))}


def arquivar_fila(conn, usuario_id: int) -> dict:
    """"Arquivar a fila antiga": grava de uma vez quando, quem e quantas eram, e o evento na auditoria. Nada muda em
    `arquivo_sugestoes`. Ja' arquivada ou sem nada pendente: ValueError (a tela nao oferece o botao nesses casos)."""
    with db.mutacao(conn):
        if arquivamento(conn) is not None:
            raise ValueError(JA_ARQUIVADA)
        n_med, n_notas = len(_pendentes(conn, TIPO_DETECTADA)), len(_pendentes(conn, TIPO_NOTA))
        if n_med + n_notas == 0:
            raise ValueError(FILA_VAZIA)
        conn.execute("INSERT INTO fila_antiga_arquivada (id, usuario_id, medicoes, notas) VALUES (1, ?, ?, ?)",
                     (usuario_id, n_med, n_notas))
        auditoria.registrar(conn, usuario_id, "conferencia.fila_arquivada", "fila_antiga", 1,
                            depois={"medicoes": n_med, "notas": n_notas})
    return arquivamento(conn)


def conferencia(conn, hoje: datetime.date | None = None) -> dict:
    """Tudo o que a aba mostra, numa leitura. `desfeitas_desde`: o primeiro dia dos ultimos `DIAS_DESFEITAS`; o
    "Carregar mais" do grupo pede a pagina seguinte pela rota do RM (`/api/rm/reconciliacao`, `desfeitas_apos` com o
    id da ultima linha e o mesmo `desfeitas_desde`), sem sair da janela de dias."""
    hoje = hoje or tempo.hoje_local()
    desde = (hoje - datetime.timedelta(days=DIAS_DESFEITAS)).isoformat()
    obras = _obras(conn)
    rec = sincronizacao_rm.reconciliacao(conn, desfeitas_desde=desde)
    paradas = fila_medicoes.paradas(conn, hoje)
    vigentes = {r[0] for r in conn.execute("SELECT DISTINCT medicao_id FROM nf_alocacoes WHERE desfeita_em IS NULL")}
    desfeitas_de = {r[0] for r in conn.execute("SELECT DISTINCT medicao_id FROM nf_alocacoes WHERE desfeita_em IS NOT NULL")}

    def med(x: dict) -> dict:
        out = {**x, **_obra(obras, x.get("contrato_id"))}
        if x.get("medicao_id") is not None and x.get("numero") is not None:
            out["titulo"] = medicoes.titulo({"numero": x["numero"], "tipo": x.get("tipo")})
        return out

    sem_nf = [{**med(x), "rotulo_estado": medicoes.rotulo_estado(x["estado"]),
               "desvinculada": x["medicao_id"] in desfeitas_de, "parada": paradas.get(x["medicao_id"])}
              for x in rec["medicoes_sem_nf"]]
    # na desfeita, `numero` e' o da nota; o titulo e' o da medicao (`numero_medicao`, `tipo_medicao`)
    desfeitas = [{**x, **_obra(obras, x["contrato_id"]), "vinculada_agora": x["medicao_id"] in vigentes,
                  "titulo": medicoes.titulo({"numero": x["numero_medicao"], "tipo": x["tipo_medicao"]})}
                 for x in rec["alocacoes_desfeitas"]]
    return {"hoje": hoje.isoformat(), "desfeitas_desde": desde,
            "notas_sem_medicao": notas_sem_medicao(conn, obras),
            "medicoes_sem_nf": sem_nf,
            "divergencias": [med(x) for x in rec["divergencias"]],
            "alocacoes_desfeitas": desfeitas,
            "recebidas_sem_baixa": [med(x) for x in rec["recebidas_sem_baixa"]],
            "baixados_com_diferenca": [med(x) for x in rec["baixados_com_diferenca"]],
            "totais": {"alocacoes_desfeitas": rec["totais"]["alocacoes_desfeitas"]},
            "ha_mais": {"alocacoes_desfeitas": rec["ha_mais"]["alocacoes_desfeitas"]},
            "fila_antiga": fila_antiga(conn, obras),
            "rm": monitoramento.servico_rm(conn)}

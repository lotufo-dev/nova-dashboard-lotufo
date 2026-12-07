"""Issue #955 (P32, decisao do dono de 05/12/2026): a medicao que passou do passo "Planilha e carta" sem ele ser feito
pelo sistema (a criada por "Emitir espelho direto") mostra o passo como "não feito pelo sistema", aberto: quem quiser
anexa a carta ou a planilha depois, sem obrigacao. O anexo e' so' documento (migracao 114): nao vira versao da
planilha/carta, nao mexe no pedido nem no estado e nao vai em envio nenhum."""
import sqlite3

from app import arquivos, auditoria, db, medicoes

TIPOS = {"carta": "Carta", "planilha": "Planilha"}
# a carta e' PDF; a planilha, a .xlsx ou o PDF dela (revisao da #955: o rotulo confere com o arquivo)
EXTENSOES = {"carta": ("pdf",), "planilha": ("xlsx", "pdf")}
# o passo 1 so' esta' "não feito" depois dele: antes, a planilha/carta se registra pelo caminho de sempre
ESTADOS_ANTES = ("prevista", "planilha_gerada", "planilha_enviada")


def sem_planilha(conn, m) -> bool:
    """O passo "Planilha e carta" nao foi feito pelo sistema: nenhuma versao registrada e nenhum envio."""
    return not m["planilha_enviada_em"] and conn.execute(
        "SELECT 1 FROM medicao_planilhas WHERE medicao_id=? LIMIT 1", (m["id"],)).fetchone() is None


def nasceu_no_espelho(conn, medicao_id: int) -> bool:
    """A medicao foi criada pelo espelho (`medicoes.criar_para_espelho`, a que "Emitir espelho direto" usa): o evento
    de criacao ja' em `espelho_gerado`, ou a prevista que foi dali direto a ele. A medicao da planilha/carta e a da
    carga do historico nao entram."""
    # a prevista do cronograma levada ao espelho direto conta igual (revisao da #955): o evento e' a troca de estado
    return conn.execute(
        "SELECT 1 FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND json_extract(depois, '$.estado')="
        "'espelho_gerado' AND (acao='medicao.criar' OR (acao='medicao.estado' AND "
        "json_extract(antes, '$.estado')='prevista')) LIMIT 1", (str(medicao_id),)).fetchone() is not None


def passos_nao_feitos(conn, m) -> list[int]:
    """#955 (P32): os passos (1 = Planilha e carta, 2 = Analise do orgao) que a medicao do espelho direto passou sem
    eles serem feitos pelo sistema. A UNICA leitura disso: a aba e o corpo do passo usam esta lista."""
    if m["estado"] in (*ESTADOS_ANTES, "cancelada", "desistida") or not nasceu_no_espelho(conn, m["id"]):
        return []
    out = [1] if sem_planilha(conn, m) else []
    sem_boletim = m["valor_atestado_centavos"] is None and not m["atestado_em"] and conn.execute(
        "SELECT 1 FROM medicao_atestos WHERE medicao_id=? LIMIT 1", (m["id"],)).fetchone() is None
    return out + ([2] if sem_boletim else [])


def conferir(conn, medicao_id: int, tipo: str) -> dict:
    """Recusas (ValueError), sem gravar nada. Devolve a medicao."""
    if tipo not in TIPOS:
        raise ValueError("O anexo é a carta ou a planilha")
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    nome = medicoes.nome_medicao(m["numero"], m["tipo"])
    if m["estado"] in ("cancelada", "desistida"):
        raise ValueError(f"{nome} está {medicoes.rotulo_estado(m['estado'])}")
    if m["estado"] in ESTADOS_ANTES:
        raise ValueError(f"{nome} ainda está no passo Planilha e carta: registre a planilha e carta por ele")
    if 1 not in passos_nao_feitos(conn, m):
        raise ValueError(f"{nome} não tem o passo Planilha e carta em aberto para anexo")
    return dict(m)


def anexar(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, tipo: str, nome: str, dados: bytes,
           ext: str) -> int:
    conferir(conn, medicao_id, tipo)
    if ext not in EXTENSOES[tipo]:
        raise ValueError("A carta é um PDF" if tipo == "carta" else "A planilha é uma .xlsx ou um PDF")
    rel, sha = arquivos.gravar_bytes("anexos", dados, ext)
    with db.mutacao(conn):
        conferir(conn, medicao_id, tipo)        # de novo sob o lock: o estado pode ter mudado no meio
        ja = conn.execute("SELECT id FROM medicao_anexos_fora WHERE medicao_id=? AND tipo=? AND sha256=?",
                          (medicao_id, tipo, sha)).fetchone()
        if ja is not None:
            return ja["id"]
        aid = conn.execute(
            "INSERT INTO medicao_anexos_fora (medicao_id, tipo, nome, arquivo, sha256, tamanho, usuario_id) "
            "VALUES (?,?,?,?,?,?,?)", (medicao_id, tipo, nome, rel, sha, len(dados), usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.anexo_fora", "medicao", medicao_id, None,
                            {"anexo_id": aid, "tipo": tipo, "nome": nome, "sha256": sha, "tamanho": len(dados)})
    return aid


def da_medicao(conn, medicao_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT a.id, a.tipo, a.nome, a.tamanho, a.criado_em, u.nome AS usuario FROM medicao_anexos_fora a "
        "LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.medicao_id=? ORDER BY a.id", (medicao_id,))]

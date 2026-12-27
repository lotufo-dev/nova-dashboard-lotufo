"""Issue #1029: o espelho feito fora do sistema. A medicao com o boletim recebido cujo espelho (e as vezes as notas) ja'
saiu por fora ficava presa no passo Espelhos: so' o espelho gerado pelo sistema a levava adiante, e o passo Notas so'
aceita nota com o espelho feito (`notas.ESTADOS_DA_NOTA`). O registro guarda o dia, a justificativa, quem registrou e,
se houver, o PDF (migracao 121), e leva a medicao de `boletim_recebido` a `espelho_enviado`: o passo Notas, sem gerar
documento e sem envio. A outra metade do par (`medicoes.outra_metade`), tambem com o boletim recebido, vai junto, como
iria no espelho do sistema (um espelho por nº).

O registro nao se apaga nem se repete. O PDF (o errado, o que faltou) se troca (`trocar_arquivo`): o de antes continua
guardado, com a troca na auditoria e na linha do tempo.

Gerar o espelho pelo sistema depois continua possivel (`medicoes.criar_para_espelho` aceita `espelho_enviado`): o
registro fica como historia."""
import datetime
import json
import sqlite3

from app import arquivos, auditoria, db, medicoes, tempo

MIN_JUSTIFICATIVA = 10
TETO_JUSTIFICATIVA = 500
ACAO = "medicao.espelho_fora"
ACAO_ARQUIVO = "medicao.espelho_fora_arquivo"
ORIGEM = "espelho feito fora do sistema"
SEM_JUSTIFICATIVA = f"Informe a justificativa (ao menos {MIN_JUSTIFICATIVA} caracteres)"


def _dia(feito_em: str, competencia: str) -> str:
    """O dia (AAAA-MM-DD): obrigatorio, nao futuro e nao anterior ao primeiro dia da competencia."""
    try:
        dia = datetime.date.fromisoformat((feito_em or "").strip())
    except ValueError:
        raise ValueError("Informe a data em que o espelho foi feito (dd/mm/aaaa)") from None
    if dia > tempo.hoje_local():
        raise ValueError("A data do espelho não pode ser futura")
    inicio = datetime.date.fromisoformat(f"{competencia}-01")
    if dia < inicio:
        raise ValueError(f"A data do espelho ({dia:%d/%m/%Y}) é anterior à competência da medição "
                         f"({inicio:%m/%Y})")
    return dia.isoformat()


def _alcance(conn, m) -> list:
    """A medicao e a outra metade do par, quando ela tambem esta' com o boletim recebido."""
    par = medicoes.outra_metade(conn, m)
    return [m] + ([par] if par is not None and par["estado"] == "boletim_recebido" else [])


def conferir(conn, medicao_id: int, feito_em: str, justificativa: str) -> tuple[dict, str, str]:
    """Recusas (ValueError), sem gravar nada. Devolve (medicao, dia, justificativa limpa)."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    nome = medicoes.nome_medicao(m["numero"], m["tipo"])
    if conn.execute("SELECT 1 FROM medicao_espelhos_fora WHERE medicao_id=?", (medicao_id,)).fetchone():
        raise ValueError(f"{nome} já tem o espelho feito fora do sistema registrado")
    if m["estado"] != "boletim_recebido":
        raise ValueError(f"{nome} está {medicoes.rotulo_estado(m['estado'])}: o espelho feito fora do sistema se "
                         "registra na medição com o boletim recebido, ainda sem espelho")
    texto = (justificativa or "").strip()
    if len(texto) < MIN_JUSTIFICATIVA:
        raise ValueError(SEM_JUSTIFICATIVA)
    if len(texto) > TETO_JUSTIFICATIVA:
        raise ValueError(f"A justificativa passa de {TETO_JUSTIFICATIVA} caracteres")
    for x in _alcance(conn, m):
        # as travas da planilha/carta do espelho do sistema (segunda revisao): a revisao registrada e nao enviada, ou
        # o envio saindo pelo sistema, ficariam presos em `espelho_enviado`, onde nao saem mais
        medicoes.conferir_espelho_da_planilha(conn, dict(x), x["numero"], x["tipo"], x["competencia"])
        # o reajuste negativo e' abatido na nota da medicao pelo espelho do sistema (#589); sem ele, ficaria em Notas
        # esperando uma nota que nao vem
        valor = x["valor_atestado_centavos"] if x["valor_atestado_centavos"] is not None else x["valor_protocolado_centavos"]
        if x["tipo"] == "reajuste" and valor is not None and valor < 0:
            raise ValueError(f"{medicoes.nome_medicao(x['numero'], x['tipo'])} é negativo e é abatido pelo espelho do "
                             "sistema: gere o espelho pelo sistema")
    return dict(m), _dia(feito_em, m["competencia"]), texto


def registrar(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, feito_em: str, justificativa: str,
              anexo: tuple[str, bytes] | None = None) -> list[dict]:
    """Grava o registro e leva a medicao (e a outra metade do par com o boletim recebido) a `espelho_enviado`.
    `anexo` = (nome, bytes do PDF ja' validado). Devolve as medicoes que seguiram ({id, tipo, numero})."""
    conferir(conn, medicao_id, feito_em, justificativa)          # recusa antes de gravar o arquivo
    rel = sha = None
    if anexo is not None:
        rel, sha = arquivos.gravar_bytes("anexos", anexo[1], "pdf")
    with db.mutacao(conn):
        m, dia, texto = conferir(conn, medicao_id, feito_em, justificativa)    # de novo sob o lock
        seguiram = []
        for x in _alcance(conn, m):
            if conn.execute("SELECT 1 FROM medicao_espelhos_fora WHERE medicao_id=?", (x["id"],)).fetchone():
                continue
            cur = conn.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id=? AND estado='boletim_recebido'",
                               (x["id"],))
            db.exigir_uma_linha(cur, "A medição mudou enquanto o espelho era registrado: confira e tente de novo")
            rid = conn.execute(
                "INSERT INTO medicao_espelhos_fora (medicao_id, feito_em, justificativa, nome, arquivo, sha256, tamanho,"
                " usuario_id) VALUES (?,?,?,?,?,?,?,?)",
                (x["id"], dia, texto, anexo[0] if anexo else None, rel, sha, len(anexo[1]) if anexo else None,
                 usuario_id)).lastrowid
            auditoria.registrar(conn, usuario_id, "medicao.estado", "medicao", x["id"],
                                {"estado": "boletim_recebido"}, {"estado": "espelho_enviado", "origem": ORIGEM})
            auditoria.registrar(conn, usuario_id, ACAO, "medicao", x["id"], None,
                                {"registro_id": rid, "feito_em": dia, "justificativa": texto,
                                 "nome": anexo[0] if anexo else None, "sha256": sha,
                                 "tamanho": len(anexo[1]) if anexo else None})
            seguiram.append({"id": x["id"], "tipo": x["tipo"], "numero": x["numero"]})
    return seguiram


def trocar_arquivo(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, anexo: tuple[str, bytes]) -> bool:
    """Troca (ou anexa, no registro sem arquivo) o PDF do espelho feito fora: `anexo` = (nome, bytes ja' validados). A outra
    metade do par registrada junto, com o mesmo arquivo, troca tambem. O dia, a justificativa e quem registrou ficam.
    Devolve False quando o PDF ja' e' o do registro."""
    nome, dados = anexo
    rel, sha = arquivos.gravar_bytes("anexos", dados, "pdf")
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        registro = lambda mid: conn.execute("SELECT * FROM medicao_espelhos_fora WHERE medicao_id=?", (mid,)).fetchone()
        r = registro(medicao_id) if m is not None else None
        if r is None:
            raise ValueError("Esta medição não tem o espelho feito fora do sistema registrado")
        if r["sha256"] == sha:
            return False
        par = medicoes.outra_metade(conn, m)
        outro = registro(par["id"]) if par is not None else None
        junto = outro is not None and all(outro[k] == r[k] for k in ("sha256", "feito_em", "justificativa"))
        for x in (r, outro) if junto else (r,):
            conn.execute("UPDATE medicao_espelhos_fora SET nome=?, arquivo=?, sha256=?, tamanho=? WHERE id=?",
                         (nome, rel, sha, len(dados), x["id"]))
            auditoria.registrar(conn, usuario_id, ACAO_ARQUIVO, "medicao", x["medicao_id"],
                                {k: x[k] for k in ("nome", "arquivo", "sha256", "tamanho")},
                                {"nome": nome, "arquivo": rel, "sha256": sha, "tamanho": len(dados)})
    return True


def da_medicao(conn, medicao_id: int) -> dict | None:
    r = conn.execute(
        "SELECT f.id, f.feito_em, f.justificativa, f.nome, f.tamanho, f.criado_em, u.nome AS usuario "
        "FROM medicao_espelhos_fora f LEFT JOIN usuarios u ON u.id=f.usuario_id WHERE f.medicao_id=?",
        (medicao_id,)).fetchone()
    return dict(r) if r else None


def eventos(conn, medicao_ids: list[int], out: dict[int, list[dict]]) -> None:
    """Linha do tempo da medicao: o espelho feito fora do sistema, no dia informado, com a justificativa e quem
    registrou."""
    for i in range(0, len(medicao_ids), medicoes.LOTE_AUDITORIA):
        lote = medicao_ids[i:i + medicoes.LOTE_AUDITORIA]
        for r in conn.execute(
                "SELECT f.medicao_id, f.feito_em, f.justificativa, u.nome FROM medicao_espelhos_fora f "
                f"LEFT JOIN usuarios u ON u.id=f.usuario_id WHERE f.medicao_id IN ({','.join('?' * len(lote))})",
                lote):
            dia = datetime.date.fromisoformat(r["feito_em"])
            texto = f"Espelho feito fora do sistema em {dia:%d/%m/%Y}: {r['justificativa']}"
            out[r["medicao_id"]].append({"data": r["feito_em"],
                                         "texto": f"{texto}, registrado por {r['nome']}" if r["nome"]
                                         else f"{texto}, registrado pelo sistema"})
        for r in conn.execute(
                "SELECT a.entidade_id, a.criado_em, a.antes, a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u "
                "ON u.id=a.usuario_id WHERE a.acao=? AND a.entidade='medicao' AND a.entidade_id IN "
                f"({','.join('?' * len(lote))}) ORDER BY a.id", (ACAO_ARQUIVO, *(str(x) for x in lote))):
            antes, depois = json.loads(r["antes"] or "{}"), json.loads(r["depois"] or "{}")
            feito = (f"trocado: {depois.get('nome')} no lugar de {antes['nome']}" if antes.get("nome")
                     else f"anexado: {depois.get('nome')}")
            out[int(r["entidade_id"])].append({"data": r["criado_em"], "texto": (
                f"Arquivo do espelho feito fora do sistema {feito}, " + (f"por {r['nome']}" if r["nome"] else "pelo sistema"))})

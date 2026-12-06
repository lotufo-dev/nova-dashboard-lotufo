"""Conferencia do assinado das cartas da medicao, em segundo plano (issue #953, parte C; Q6 da rodada de 06/12/2026).

Roda sozinha ao anexar o assinado (a carta montada de volta do DocuSign ou a carta pronta da obra sem texto). O envio
nao espera por ela: a janela de confirmacao mostra o que ela apontou, ou que ainda nao terminou, como pendencia com
justificativa (Q7). Terminou: a tela mostra o resultado, sem botao. Nao terminou (tempo esgotado, fila de leitura
cheia ou servidor reiniciado no meio): botao "Tentar novamente". Para conferir outro arquivo, troca-se o anexo.

O que se confere (`assinatura.conferir_carta`, no subprocesso com limite de `leitura_pdf`, porque o PDF vem de fora):
- carta montada: as paginas do assinado batem com as do montado, todas com o carimbo do mesmo envelope, e cada pagina
  com ancora da diretoria ganhou a assinatura (uma imagem a mais por ancora);
- carta pronta (Q14): so' se passou pelo DocuSign.

A coluna `medicao_cartas.conferencia` (migracao 111) guarda o JSON da rodada: `{"situacao": "conferindo", "rodada",
"processo", "inicio"}` enquanto roda, e `{"situacao": "terminou", "ok", "avisos", ...}` ou `{"situacao":
"nao_terminou", "motivo"}` no fim. A rodada so' grava se a linha ainda e' a dela (mesma `rodada` e mesmo assinado):
trocar o anexo ou tentar de novo no meio descarta o resultado velho. A rodada de outro processo (o servidor
reiniciou) ou mais velha que o prazo aparece como "nao terminou".
"""
import datetime
import json
import logging
import threading
import time
import uuid

from app import arquivos, auditoria, db, leitura_pdf

log = logging.getLogger(__name__)

# Uma por processo: a rodada marcada por outro processo morreu com ele.
PROCESSO = uuid.uuid4().hex
# Prazo de ponta a ponta de uma rodada (espera pela vaga e leitura). Montado de ate' 600 paginas e o assinado dele:
# dois textos e duas contagens de imagens.
TEMPO_S = 300.0
# Depois disto a rodada "conferindo" e' dada como perdida, mesmo no mesmo processo (thread que morreu sem gravar).
FOLGA_S = 60.0
# Vaga propria: a conferencia de ate' 5 min nao segura as vagas de `leitura_pdf` (certidao, pacote, boletim).
_VAGA = threading.BoundedSemaphore(1)

NAO_TERMINOU = "A conferência não terminou"
JA_CONFERINDO = "A conferência desta carta já está rodando"
JA_TERMINOU = "A conferência desta carta já terminou: para conferir outro arquivo, troque o anexo"


def _agora() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def marca() -> tuple[str, str]:
    """O JSON de uma rodada nova e o id dela; quem grava o assinado o poe na mesma escrita."""
    rodada = uuid.uuid4().hex
    return json.dumps({"situacao": "conferindo", "rodada": rodada, "processo": PROCESSO,
                       "inicio": _agora().isoformat(timespec="seconds")}), rodada


def ler(conferencia: str | None) -> dict | None:
    """A conferencia como a tela e o envio a leem: `situacao` conferindo | terminou | nao_terminou."""
    if not conferencia:
        return None
    c = json.loads(conferencia)
    if c.get("situacao") == "conferindo":
        inicio = datetime.datetime.fromisoformat(c["inicio"])
        if c.get("processo") != PROCESSO or (_agora() - inicio).total_seconds() > TEMPO_S + FOLGA_S:
            return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
        return {"situacao": "conferindo"}
    if c.get("situacao") == "nao_terminou":
        return {"situacao": "nao_terminou", "motivo": c.get("motivo") or NAO_TERMINOU}
    return {"situacao": "terminou", "ok": bool(c.get("ok")), "avisos": c.get("avisos") or []}


def pendencias(a: dict, rotulo: str) -> list[dict]:
    """O que a conferencia do assinado `a` (linha de `medicao_cartas`) deixa para a janela de confirmacao: nada quando
    terminou sem aviso. Nao trava (Q7): vira pendencia com justificativa."""
    if not a.get("assinado_arquivo"):
        return []
    c = ler(a.get("conferencia"))
    if c is None or c["situacao"] == "nao_terminou":
        return [{"codigo": "carta_sem_conferencia", "mensagem": f"{rotulo}: a conferência da assinatura não terminou"}]
    if c["situacao"] == "conferindo":
        return [{"codigo": "carta_conferindo", "mensagem": f"{rotulo}: a conferência da assinatura ainda está rodando"}]
    return [{"codigo": "carta_conferencia", "mensagem": f"{rotulo}: {x['mensagem']}"} for x in c["avisos"]]


def _ancora() -> str:
    from app import ancoras_docusign
    return ancoras_docusign.PAPEIS["diretoria"][1]


def _conferir(a: dict) -> dict:
    """Le os PDFs do disco e confere no subprocesso. O resultado a gravar."""
    try:
        assinado = arquivos.caminho_seguro(a["assinado_arquivo"]).read_bytes()
        montado = arquivos.caminho_seguro(a["montado_arquivo"]).read_bytes() if a["origem"] == "montada" else None
    except OSError:
        log.exception("conferencia da carta %s: arquivo fora do disco", a["id"])
        return {"situacao": "nao_terminou", "motivo": "Um dos PDFs da carta não está no servidor"}
    try:
        r = leitura_pdf.com_limite(b"", "conferir_carta", TEMPO_S, {
            "assinado": assinado, "montado": montado, "ancora": _ancora()},
            ate=time.monotonic() + TEMPO_S, vagas=_VAGA)
    except leitura_pdf.TextoInadequado as e:      # prazo, fila cheia ou paginas demais: nao terminou
        return {"situacao": "nao_terminou", "motivo": str(e)}
    except ValueError as e:                         # o assinado nao abre: terminou, e e' o que ela diz
        return {"situacao": "terminou", "ok": False,
                "avisos": [{"codigo": "nao_abre", "mensagem": f"O PDF assinado não pôde ser lido ({e})"}]}
    return {"situacao": "terminou", **r}


def rodar(carta_id: int, rodada: str) -> None:
    """Corpo da rodada (na thread). Grava o resultado se a linha ainda e' desta rodada."""
    conn = db.get_conn()
    try:
        linha = conn.execute("SELECT * FROM medicao_cartas WHERE id=?", (carta_id,)).fetchone()
        if linha is None or json.loads(linha["conferencia"] or "{}").get("rodada") != rodada:
            return
        a = dict(linha)
        try:
            resultado = _conferir(a)
        except Exception:                             # nada aqui derruba o servidor nem deixa a rodada presa
            log.exception("conferencia da carta %s", carta_id)
            resultado = {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
        with db.mutacao(conn):
            agora = conn.execute("SELECT conferencia, assinado_sha256 FROM medicao_cartas WHERE id=?",
                                 (carta_id,)).fetchone()
            if (json.loads(agora["conferencia"] or "{}").get("rodada") != rodada
                    or agora["assinado_sha256"] != a["assinado_sha256"]):
                return
            conn.execute("UPDATE medicao_cartas SET conferencia=? WHERE id=?",
                         (json.dumps({**resultado, "rodada": rodada}, ensure_ascii=False), carta_id))
            auditoria.registrar(conn, a["assinado_por"], "medicao.carta_conferida", "medicao", a["medicao_id"], None, {
                "carta_id": carta_id, "sha256": a["assinado_sha256"], "situacao": resultado["situacao"],
                "ok": resultado.get("ok"), "avisos": [x["codigo"] for x in resultado.get("avisos", [])],
                "motivo": resultado.get("motivo")})
    finally:
        conn.close()


def _em_segundo_plano(carta_id: int, rodada: str) -> None:
    threading.Thread(target=rodar, args=(carta_id, rodada), name=f"conferencia-carta-{carta_id}", daemon=True).start()


def disparar(carta_id: int, rodada: str) -> None:
    """Depois do commit que gravou a marca: a rodada roda fora do pedido. Thread que nao sobe deixa a marca, que
    vira "nao terminou" pelo prazo."""
    try:
        _em_segundo_plano(carta_id, rodada)
    except Exception:
        log.exception("conferencia da carta %s: a thread nao subiu", carta_id)


def tentar_de_novo(conn, usuario_id: int, medicao_id: int, carta_id: int) -> str:
    """"Tentar novamente": so' quando a conferencia nao terminou. Grava a marca nova e devolve a rodada a disparar."""
    with db.mutacao(conn):
        r = conn.execute("SELECT * FROM medicao_cartas WHERE id=? AND medicao_id=?", (carta_id, medicao_id)).fetchone()
        if r is None or not r["assinado_arquivo"]:
            raise LookupError("Carta assinada não encontrada")
        situacao = (ler(r["conferencia"]) or {"situacao": "nao_terminou"})["situacao"]
        if situacao == "conferindo":
            raise ValueError(JA_CONFERINDO)
        if situacao == "terminou":
            raise ValueError(JA_TERMINOU)
        valor, rodada = marca()
        conn.execute("UPDATE medicao_cartas SET conferencia=? WHERE id=?", (valor, carta_id))
        auditoria.registrar(conn, usuario_id, "medicao.carta_conferir_de_novo", "medicao", medicao_id, None,
                            {"carta_id": carta_id, "sha256": r["assinado_sha256"]})
    return rodada

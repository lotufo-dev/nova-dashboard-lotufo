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
"processo", "inicio", "usuario"}` enquanto roda, e `{"situacao": "terminou", "ok", "avisos", ...}` ou `{"situacao":
"nao_terminou", "motivo"}` no fim. A rodada so' grava se a linha ainda e' a dela (mesma `rodada` e mesmo assinado):
trocar o anexo ou tentar de novo no meio descarta o resultado velho, e a rodada descartada que ainda espera a vaga
desiste dela. A rodada de outro processo (o servidor reiniciou) ou mais velha que o prazo aparece como "nao terminou".

O que e' do arquivo (PDF que nao abre, paginas demais) termina com aviso: tentar de novo daria o mesmo. O que e' do
servidor (fila, prazo, memoria, erro inesperado) nao termina, e a pessoa tenta de novo.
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
# Vaga propria: a conferencia de ate' 5 min nao segura as vagas de `leitura_pdf` (certidao, pacote, boletim). Quem
# espera por ela confere a cada `ESPERA_VAGA_S` se a rodada ainda vale.
_VAGA = threading.BoundedSemaphore(1)
ESPERA_VAGA_S = 2.0

NAO_TERMINOU = "A conferência não terminou"
JA_CONFERINDO = "A conferência desta carta já está rodando"
JA_TERMINOU = "A conferência desta carta já terminou: para conferir outro arquivo, troque o anexo"


def _agora() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def marca(usuario_id: int) -> tuple[str, str]:
    """O JSON de uma rodada nova e o id dela; quem grava o assinado (ou pede "Tentar novamente") o poe na mesma
    escrita. `usuario` e' quem a auditoria do resultado registra."""
    rodada = uuid.uuid4().hex
    return json.dumps({"situacao": "conferindo", "rodada": rodada, "processo": PROCESSO, "usuario": usuario_id,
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


def pendencias(a: dict, rotulo: str, desatualizada: bool = False) -> list[dict]:
    """O que a conferencia do assinado `a` (linha de `medicao_cartas`) deixa para a janela de confirmacao: nada quando
    terminou sem aviso. Nao trava (Q7): vira pendencia com justificativa. A carta desatualizada ja' pede montar e
    assinar de novo: a conferencia do assinado velho nao entra."""
    if not a.get("assinado_arquivo") or desatualizada:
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


def _da_rodada(conn, carta_id: int, rodada: str) -> dict | None:
    """A linha, se a conferencia gravada nela ainda e' a desta rodada."""
    linha = conn.execute("SELECT * FROM medicao_cartas WHERE id=?", (carta_id,)).fetchone()
    if linha is None or json.loads(linha["conferencia"] or "{}").get("rodada") != rodada:
        return None
    return dict(linha)


def _conferir(conn, a: dict, rodada: str) -> dict | None:
    """Le os PDFs do disco e confere no subprocesso. O resultado a gravar; None se a rodada foi descartada enquanto
    esperava a vaga (o anexo foi trocado ou a pessoa tentou de novo)."""
    try:
        assinado = arquivos.caminho_seguro(a["assinado_arquivo"]).read_bytes()
        montado = arquivos.caminho_seguro(a["montado_arquivo"]).read_bytes() if a["origem"] == "montada" else None
    except OSError:
        log.exception("conferencia da carta %s: arquivo fora do disco", a["id"])
        return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    ate = time.monotonic() + TEMPO_S
    while not _VAGA.acquire(timeout=ESPERA_VAGA_S):
        if _da_rodada(conn, a["id"], rodada) is None:
            return None
        if time.monotonic() >= ate:
            return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    try:
        if _da_rodada(conn, a["id"], rodada) is None:
            return None
        r = leitura_pdf.com_limite(b"", "conferir_carta", TEMPO_S, {
            "assinado": assinado, "montado": montado, "ancora": _ancora()},
            ate=ate, vagas=threading.BoundedSemaphore(1))      # a vaga da conferencia ja' e' desta rodada
    except leitura_pdf.TextoInadequado:     # do servidor (prazo, memoria): o que e' do arquivo volta como aviso
        log.warning("conferencia da carta %s nao terminou", a["id"], exc_info=True)
        return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    finally:
        _VAGA.release()
    return {"situacao": "terminou", **r}


def rodar(carta_id: int, rodada: str) -> None:
    """Corpo da rodada (na thread). Grava o resultado se a linha ainda e' desta rodada. Nenhuma excecao sai daqui:
    a que escapa deixa a marca, que vira "nao terminou" pelo prazo."""
    try:
        _rodar(carta_id, rodada)
    except Exception:
        log.exception("conferencia da carta %s", carta_id)


def _rodar(carta_id: int, rodada: str) -> None:
    conn = db.get_conn()
    try:
        a = _da_rodada(conn, carta_id, rodada)
        if a is None:
            return
        try:
            resultado = _conferir(conn, a, rodada)
        except Exception:                 # erro do filho (ValueError) ou nosso: nao terminou, e a pessoa tenta de novo
            log.exception("conferencia da carta %s", carta_id)
            resultado = {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
        if resultado is None:
            return
        quem = json.loads(a["conferencia"]).get("usuario") or a["assinado_por"]
        with db.mutacao(conn):
            agora = conn.execute("SELECT conferencia, assinado_sha256 FROM medicao_cartas WHERE id=?",
                                 (carta_id,)).fetchone()
            if (json.loads(agora["conferencia"] or "{}").get("rodada") != rodada
                    or agora["assinado_sha256"] != a["assinado_sha256"]):
                return
            conn.execute("UPDATE medicao_cartas SET conferencia=? WHERE id=?",
                         (json.dumps({**resultado, "rodada": rodada}, ensure_ascii=False), carta_id))
            auditoria.registrar(conn, quem, "medicao.carta_conferida", "medicao", a["medicao_id"], None, {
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
    """"Tentar novamente": so' quando a conferencia nao terminou. Grava a marca nova e devolve a rodada a disparar.
    Quem chama (`cartas_medicao.conferir_de_novo`) ja' conferiu que a carta e' a vigente e a medicao, editavel."""
    with db.mutacao(conn):
        r = conn.execute("SELECT * FROM medicao_cartas WHERE id=? AND medicao_id=?", (carta_id, medicao_id)).fetchone()
        if r is None or not r["assinado_arquivo"]:
            raise LookupError("Carta assinada não encontrada")
        situacao = (ler(r["conferencia"]) or {"situacao": "nao_terminou"})["situacao"]
        if situacao == "conferindo":
            raise ValueError(JA_CONFERINDO)
        if situacao == "terminou":
            raise ValueError(JA_TERMINOU)
        valor, rodada = marca(usuario_id)
        conn.execute("UPDATE medicao_cartas SET conferencia=? WHERE id=?", (valor, carta_id))
        auditoria.registrar(conn, usuario_id, "medicao.carta_conferir_de_novo", "medicao", medicao_id, None,
                            {"carta_id": carta_id, "sha256": r["assinado_sha256"]})
    return rodada

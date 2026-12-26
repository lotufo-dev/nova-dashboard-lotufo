"""Conferencia do assinado das cartas da medicao, em segundo plano (issue #953, parte C; Q6 da rodada de 06/12/2026).

Roda sozinha ao anexar o assinado (a carta montada de volta do DocuSign ou a carta pronta da obra sem texto). O envio
nao espera por ela: a janela de confirmacao mostra o que ela apontou, ou que ainda nao terminou, como pendencia com
justificativa (Q7). Terminou: a tela mostra o resultado, sem botao. Nao terminou (tempo esgotado, fila de leitura
cheia ou servidor reiniciado no meio): botao "Tentar novamente". Para conferir outro arquivo, troca-se o anexo.

O que se confere (`assinatura.conferir_carta`, no subprocesso com limite de `leitura_pdf`, porque o PDF vem de fora):
- carta montada: as paginas do assinado batem com as do montado, todas com o carimbo do mesmo envelope, e cada pagina
  com ancora da diretoria ganhou a assinatura (uma imagem a mais por ancora);
- carta pronta (Q14): so' se passou pelo DocuSign.

Issue #956 (P20): a carta das notas (o oficio do envio da nota, MTPAR, SES e prefeituras) passa pelo mesmo caminho.
O alvo da rodada (`CARTA` ou `PROTOCOLO`) diz a tabela, a auditoria e o que se le; o resto e' o mesmo. No protocolo, o
montado e' o pacote inteiro (cartas, notas e certidoes) e a ancora e' a da linha da assinatura de cada carta; o pacote
montado antes da ancora (antes da migracao 116, `montado_oficios` nulo) confere sem ela, como antes.

A coluna `medicao_cartas.conferencia` (migracao 111) ou `protocolos.conferencia` guarda o JSON da rodada: `{"situacao": "conferindo", "rodada",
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
from dataclasses import dataclass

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


@dataclass(frozen=True)
class Alvo:
    """Onde mora o assinado conferido: a tabela, a entidade da auditoria e as acoes dela."""
    tabela: str
    entidade: str
    conferida: str
    de_novo: str

    def entidade_id(self, linha: dict) -> int:
        return linha["medicao_id"] if self.tabela == "medicao_cartas" else linha["id"]

    def detalhe(self, linha: dict) -> dict:
        return {"carta_id": linha["id"]} if self.tabela == "medicao_cartas" else {}

    def com_montado(self, linha: dict) -> bool:
        return linha.get("origem", "montada") == "montada"

    def sem_campo(self, linha: dict) -> list[int]:
        """As paginas da carta da medicao com o nome da diretoria e sem a ancora (`cartas_medicao.montar`)."""
        return json.loads(linha["texto"] or "{}").get("sem_campo") or [] if self.tabela == "medicao_cartas" else []

    def com_ancora(self, linha: dict) -> bool:
        """A carta da medicao sempre tem a ancora; o pacote do protocolo, so' o montado desde a migracao 116."""
        return self.tabela == "medicao_cartas" or linha.get("montado_oficios") is not None


CARTA = Alvo("medicao_cartas", "medicao", "medicao.carta_conferida", "medicao.carta_conferir_de_novo")
PROTOCOLO = Alvo("protocolos", "protocolo", "protocolo.carta_conferida", "protocolo.carta_conferir_de_novo")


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


def pendencias(a: dict, rotulo: str | None, desatualizada: bool = False,
               codigo_aviso: str = "carta_conferencia") -> list[dict]:
    """O que a conferencia do assinado `a` (linha de `medicao_cartas` ou de `protocolos`) deixa para a janela de
    confirmacao: nada quando terminou sem aviso. Nao trava (Q7). A carta desatualizada ja' pede montar e assinar de
    novo: a conferencia do assinado velho nao entra. Sem `rotulo` (a carta do envio da nota, que a janela ja' agrupa
    em "Carta assinada"), a mensagem vem sem prefixo; `codigo_aviso` e' o codigo de cada aviso da que terminou."""
    if not a.get("assinado_arquivo") or desatualizada:
        return []
    antes = f"{rotulo}: a" if rotulo else "A"
    c = ler(a.get("conferencia"))
    if c is None or c["situacao"] == "nao_terminou":
        return [{"codigo": "carta_sem_conferencia", "mensagem": f"{antes} conferência da assinatura não terminou"}]
    if c["situacao"] == "conferindo":
        return [{"codigo": "carta_conferindo", "mensagem": f"{antes} conferência da assinatura ainda está rodando"}]
    return [{"codigo": codigo_aviso, "mensagem": f"{rotulo}: {x['mensagem']}" if rotulo else x["mensagem"]}
            for x in c["avisos"]]


def _ancora() -> str:
    from app import ancoras_docusign
    return ancoras_docusign.PAPEIS["diretoria"][1]


def _da_rodada(conn, carta_id: int, rodada: str, alvo: Alvo = CARTA) -> dict | None:
    """A linha, se a conferencia gravada nela ainda e' a desta rodada."""
    linha = conn.execute(f"SELECT * FROM {alvo.tabela} WHERE id=?", (carta_id,)).fetchone()
    if linha is None or json.loads(linha["conferencia"] or "{}").get("rodada") != rodada:
        return None
    return dict(linha)


def _conferir(conn, a: dict, rodada: str, alvo: Alvo = CARTA) -> dict | None:
    """Le os PDFs do disco e confere no subprocesso. O resultado a gravar; None se a rodada foi descartada enquanto
    esperava a vaga (o anexo foi trocado ou a pessoa tentou de novo)."""
    try:
        assinado = arquivos.caminho_seguro(a["assinado_arquivo"]).read_bytes()
        montado = arquivos.caminho_seguro(a["montado_arquivo"]).read_bytes() if alvo.com_montado(a) else None
    except OSError:
        log.exception("conferencia da carta %s: arquivo fora do disco", a["id"])
        return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    ate = time.monotonic() + TEMPO_S
    while not _VAGA.acquire(timeout=ESPERA_VAGA_S):
        if _da_rodada(conn, a["id"], rodada, alvo) is None:
            return None
        if time.monotonic() >= ate:
            return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    try:
        if _da_rodada(conn, a["id"], rodada, alvo) is None:
            return None
        r = leitura_pdf.com_limite(b"", "conferir_carta", TEMPO_S, {
            "assinado": assinado, "montado": montado, "ancora": _ancora() if alvo.com_ancora(a) else None,
            "sem_campo": alvo.sem_campo(a)},
            ate=ate, vagas=threading.BoundedSemaphore(1))      # a vaga da conferencia ja' e' desta rodada
    except leitura_pdf.TextoInadequado:     # do servidor (prazo, memoria): o que e' do arquivo volta como aviso
        log.warning("conferencia da carta %s nao terminou", a["id"], exc_info=True)
        return {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
    finally:
        _VAGA.release()
    return {"situacao": "terminou", **r}


def rodar(carta_id: int, rodada: str, alvo: Alvo = CARTA) -> None:
    """Corpo da rodada (na thread). Grava o resultado se a linha ainda e' desta rodada. Nenhuma excecao sai daqui:
    a que escapa deixa a marca, que vira "nao terminou" pelo prazo."""
    try:
        _rodar(carta_id, rodada, alvo)
    except Exception:
        log.exception("conferencia da carta %s", carta_id)


def _rodar(carta_id: int, rodada: str, alvo: Alvo = CARTA) -> None:
    conn = db.get_conn()
    try:
        a = _da_rodada(conn, carta_id, rodada, alvo)
        if a is None:
            return
        try:
            resultado = _conferir(conn, a, rodada, alvo)
        except Exception:                 # erro do filho (ValueError) ou nosso: nao terminou, e a pessoa tenta de novo
            log.exception("conferencia da carta %s", carta_id)
            resultado = {"situacao": "nao_terminou", "motivo": NAO_TERMINOU}
        if resultado is None:
            return
        quem = json.loads(a["conferencia"]).get("usuario") or a.get("assinado_por")
        with db.mutacao(conn):
            agora = conn.execute(f"SELECT conferencia, assinado_sha256 FROM {alvo.tabela} WHERE id=?",
                                 (carta_id,)).fetchone()
            if (json.loads(agora["conferencia"] or "{}").get("rodada") != rodada
                    or agora["assinado_sha256"] != a["assinado_sha256"]):
                return
            conn.execute(f"UPDATE {alvo.tabela} SET conferencia=? WHERE id=?",
                         (json.dumps({**resultado, "rodada": rodada}, ensure_ascii=False), carta_id))
            auditoria.registrar(conn, quem, alvo.conferida, alvo.entidade, alvo.entidade_id(a), None, {
                **alvo.detalhe(a), "sha256": a["assinado_sha256"], "situacao": resultado["situacao"],
                "ok": resultado.get("ok"), "avisos": [x["codigo"] for x in resultado.get("avisos", [])],
                "motivo": resultado.get("motivo")})
    finally:
        conn.close()


def _em_segundo_plano(carta_id: int, rodada: str, *alvo: Alvo) -> None:
    threading.Thread(target=rodar, args=(carta_id, rodada, *alvo), name=f"conferencia-carta-{carta_id}",
                     daemon=True).start()


def disparar(carta_id: int, rodada: str, alvo: Alvo = CARTA) -> None:
    """Depois do commit que gravou a marca: a rodada roda fora do pedido. Thread que nao sobe deixa a marca, que
    vira "nao terminou" pelo prazo. A carta da medicao chama como antes (dois argumentos); o protocolo diz o alvo."""
    try:
        if alvo is CARTA:
            _em_segundo_plano(carta_id, rodada)
        else:
            _em_segundo_plano(carta_id, rodada, alvo)
    except Exception:
        log.exception("conferencia da carta %s: a thread nao subiu", carta_id)


def tentar_de_novo(conn, usuario_id: int, medicao_id: int | None, carta_id: int, alvo: Alvo = CARTA) -> str:
    """"Tentar novamente": so' quando a conferencia nao terminou. Grava a marca nova e devolve a rodada a disparar.
    Quem chama (`cartas_medicao.conferir_de_novo`, `protocolo.conferir_de_novo`) ja' conferiu que a carta e' a vigente
    e que ainda se edita. No protocolo, `carta_id` e' o protocolo e `medicao_id` nao se usa."""
    with db.mutacao(conn):
        if alvo is CARTA:
            r = conn.execute("SELECT * FROM medicao_cartas WHERE id=? AND medicao_id=?",
                             (carta_id, medicao_id)).fetchone()
        else:
            r = conn.execute(f"SELECT * FROM {alvo.tabela} WHERE id=?", (carta_id,)).fetchone()
        if r is None or not r["assinado_arquivo"]:
            raise LookupError("Carta assinada não encontrada")
        situacao = (ler(r["conferencia"]) or {"situacao": "nao_terminou"})["situacao"]
        if situacao == "conferindo":
            raise ValueError(JA_CONFERINDO)
        if situacao == "terminou":
            raise ValueError(JA_TERMINOU)
        valor, rodada = marca(usuario_id)
        conn.execute(f"UPDATE {alvo.tabela} SET conferencia=? WHERE id=?", (valor, carta_id))
        auditoria.registrar(conn, usuario_id, alvo.de_novo, alvo.entidade, alvo.entidade_id(dict(r)), None,
                            {**alvo.detalhe(dict(r)), "sha256": r["assinado_sha256"]})
    return rodada

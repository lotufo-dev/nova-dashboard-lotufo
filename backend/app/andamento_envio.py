"""Andamento do envio pesado (issue #1018): o que o e-mail que esta' saindo faz agora, para a tela mostrar.

O envio da nota sobe cada anexo ao Microsoft Graph dentro do proprio pedido da tela; com um zip de 20 MB isso leva
minutos e, sem andamento, a pessoa nao sabe se pode recarregar. Este modulo guarda, na memoria do processo (a
producao roda um uvicorn so'), o passo do envio em curso: lendo os anexos, subindo o anexo N de M (bytes), enviando,
registrando. A tela le pelo `GET /api/notas/envio/{pid}/andamento` e pela lista de notas a enviar.

Nao e' trava nem registro: quem impede o segundo e-mail continua sendo a reserva (`envio_reserva`), gravada no banco
antes do Graph. O andamento so' existe enquanto o pedido que envia esta' vivo; o pedido segue no servidor mesmo que a
aba seja recarregada ou fechada. Reserva sem andamento e' o envio interrompido de sempre (processo reiniciado no
meio): o aviso de envio retido e o "Liberar" continuam valendo para ela.

O passo e' informado por `correio` sem saber de qual envio: o envio corrente fica numa ContextVar, posta por
`acompanhar` em volta do envio. Fora dele, `passo` nao faz nada.
"""
import contextvars
import logging
import threading
import time
from contextlib import contextmanager

log = logging.getLogger("app.andamento_envio")

_TRAVA = threading.Lock()
_ANDAMENTOS: dict[str, dict] = {}
_ATUAL: contextvars.ContextVar[str | None] = contextvars.ContextVar("andamento_envio_atual", default=None)

# fases, na ordem em que acontecem
LENDO, ANEXOS, ENVIANDO, REGISTRANDO = "lendo", "anexos", "enviando", "registrando"


def chave(tabela: str, id_: int) -> str:
    return f"{tabela}:{id_}"


@contextmanager
def acompanhar(tabela: str, id_: int):
    """Marca o envio de `tabela`/`id_` como em curso enquanto o bloco roda. Dois pedidos do mesmo envio (dois cliques)
    dividem o andamento: o que perde a reserva nao chega ao Graph, entao so' o outro escreve nele, e o andamento so'
    sai quando os dois acabam (segunda revisao: o que perdia apagava o andamento de quem enviava)."""
    k = chave(tabela, id_)
    with _TRAVA:
        if k not in _ANDAMENTOS:
            _ANDAMENTOS[k] = {"fase": LENDO, "anexo": 0, "anexos": 0, "nome": None, "enviados": 0, "total": 0,
                              "_inicio": time.monotonic(), "_medidas": {}, "_pedidos": 0}
        _ANDAMENTOS[k]["_pedidos"] += 1
    token = _ATUAL.set(k)
    try:
        yield
    finally:
        _ATUAL.reset(token)
        agora = time.monotonic()
        with _TRAVA:
            a = _ANDAMENTOS.get(k)
            if a is not None:
                a["_pedidos"] -= 1
                if a["_pedidos"] > 0:
                    a = None
                else:
                    del _ANDAMENTOS[k]
        if a and a["_medidas"]:
            a["_medidas"][a["fase"]] = a["_medidas"].get(a["fase"], 0.0) + agora - a.get("_desde", a["_inicio"])
            # a medida do envio (issue #1018): onde foi o tempo, para comparar antes e depois na producao
            log.info("envio %s: %s; total %.1f s", k, ", ".join(f"{f} {s:.1f} s" for f, s in a["_medidas"].items()),
                     agora - a["_inicio"])


def passo(fase: str, anexo: int = 0, anexos: int = 0, nome: str | None = None, enviados: int = 0,
          total: int = 0) -> None:
    """O envio corrente (o da ContextVar) chegou a `fase`. Sem envio acompanhado, nao faz nada. Nunca levanta: e' chamado
    no meio do envio, inclusive depois do /send, e o andamento nao pode derrubar o e-mail nem o registro dele."""
    try:
        _passo(fase, anexo, anexos, nome, enviados, total)
    except Exception:
        log.exception("andamento do envio nao atualizado")


def _passo(fase: str, anexo: int, anexos: int, nome: str | None, enviados: int, total: int) -> None:
    k = _ATUAL.get()
    if k is None:
        return
    agora = time.monotonic()
    with _TRAVA:
        a = _ANDAMENTOS.get(k)
        if a is None:
            return
        # o tempo da fase que termina vai para a medida
        medidas = a["_medidas"]
        anterior = a["fase"]
        medidas[anterior] = medidas.get(anterior, 0.0) + (agora - a.get("_desde", a["_inicio"]))
        a.update(fase=fase, anexo=anexo, anexos=anexos, nome=nome, enviados=enviados, total=total, _desde=agora)


def ler(tabela: str, id_: int) -> dict | None:
    """O andamento do envio, para a tela; None quando nenhum pedido vivo esta' enviando."""
    with _TRAVA:
        a = _ANDAMENTOS.get(chave(tabela, id_))
        if a is None:
            return None
        return {"fase": a["fase"], "anexo": a["anexo"], "anexos": a["anexos"], "nome": a["nome"],
                "enviados": a["enviados"], "total": a["total"],
                "segundos": int(time.monotonic() - a["_inicio"])}

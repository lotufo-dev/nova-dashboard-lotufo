"""O mesmo pedido que chega de novo recebe a resposta do primeiro, sem executar outra vez.

Quando a conexao cai no meio de um POST, o navegador o manda de novo sozinho, no mesmo clique. O servidor executava os dois, e a
pessoa lia a recusa do segundo ("Senha atual não confere", "já está registrado") pelo que o primeiro tinha gravado. A tela da' um
numero a cada clique que grava (`X-Pedido`, em frontend/src/api.ts): o mesmo numero, na mesma sessao e na mesma rota, espera o
primeiro acabar e leva a resposta dele. O primeiro que nao chegou inteiro nao conta: o segundo e' que vale. So' em memoria: o
servidor e' um processo so', e o reinicio esquece.
"""
import asyncio
import hashlib
import re
import time

from starlette.requests import cookie_parser

_NUMERO = re.compile(r"[0-9a-f-]{16,64}")
VALE_POR = 300          # segundos depois da resposta
TETO_RESPOSTA = 256 * 1024          # a maior (um arquivo que nasce de um POST) nao se guarda: ela le, e repetir nao faz mal
TETO_GUARDADOS = 1000


class _Pedido:
    def __init__(self):
        self.pronto = asyncio.Event()
        self.mensagens: list[dict] | None = []
        self.tamanho, self.inteira, self.em = 0, False, time.monotonic()

    def juntar(self, m: dict) -> None:
        if self.mensagens is None:
            return
        self.tamanho += len(m.get("body") or b"")
        if self.tamanho > TETO_RESPOSTA:
            self.mensagens = None
            return
        self.mensagens.append(m)
        self.inteira = m["type"] == "http.response.body" and not m.get("more_body")


def _chave(scope) -> str | None:
    if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS") or not scope["path"].startswith("/api/"):
        return None
    h = dict(scope["headers"])
    numero = h.get(b"x-pedido", b"").decode("latin-1")
    sessao = cookie_parser(h.get(b"cookie", b"").decode("latin-1")).get("sessao")
    if not sessao or not _NUMERO.fullmatch(numero):
        return None
    partes = (scope["method"], scope["path"], scope["query_string"].decode("latin-1"), sessao, numero)
    return hashlib.sha256("\n".join(partes).encode()).hexdigest()


class PedidoRepetido:
    def __init__(self, app):
        self.app, self.vistos = app, {}

    def _limpar(self) -> None:
        velhos = [k for k, p in self.vistos.items() if p.pronto.is_set() and time.monotonic() - p.em > VALE_POR]
        prontos = [k for k, p in self.vistos.items() if p.pronto.is_set()]
        for k in {*velhos, *prontos[:max(0, len(self.vistos) - TETO_GUARDADOS)]}:
            del self.vistos[k]

    async def __call__(self, scope, receive, send):
        if (chave := _chave(scope)) is None:
            await self.app(scope, receive, send)
            return
        while primeiro := self.vistos.get(chave):
            await primeiro.pronto.wait()
            if primeiro.inteira:
                while (await receive()).get("more_body"):       # o corpo repetido, que ninguem le
                    pass
                for m in primeiro.mensagens:
                    await send(m)
                return
        self._limpar()
        este = self.vistos[chave] = _Pedido()

        async def guardar(m):
            este.juntar(m)
            try:
                await send(m)
            except OSError:             # quem pediu ja' caiu: a resposta fica para a repeticao
                pass

        try:
            await self.app(scope, receive, guardar)
        finally:
            if not este.inteira:
                del self.vistos[chave]
            este.em = time.monotonic()
            este.pronto.set()

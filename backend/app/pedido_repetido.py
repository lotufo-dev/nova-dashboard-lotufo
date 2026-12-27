"""O mesmo pedido que chega de novo recebe a resposta do primeiro, sem executar outra vez.

Quando a conexao cai no meio de um POST, o navegador o manda de novo sozinho, no mesmo clique. O servidor executava os dois, e a
pessoa lia a recusa do segundo ("Senha atual não confere", "já está registrado") pelo que o primeiro tinha gravado. A tela da' um
numero a cada clique que grava (`X-Pedido`, em frontend/src/api.ts): o mesmo numero, na mesma sessao e na mesma rota, espera o
primeiro acabar e leva a resposta dele. "O primeiro" e' o que chegou inteiro: o cortado no meio do corpo (o arquivo que subia) nao
se guarda nem segura o seguinte, que passa a valer. So' em memoria: o servidor e' um processo so', e o reinicio esquece.
"""
import asyncio
import hashlib
import re
import time

from starlette.requests import cookie_parser
from starlette.responses import JSONResponse

_NUMERO = re.compile(r"[0-9a-f-]{16,64}")
VALE_POR = 300          # segundos depois da resposta
TETO_RESPOSTA = 256 * 1024          # a maior (um arquivo que nasce de um POST) nao se guarda: ela le, e repetir nao faz mal
TETO_GUARDADOS = 1000
COMECO = 64 * 1024          # o corpo ate' aqui se espera inteiro antes da rota (ha' rota que grava sem le'-lo); o arquivo maior a rota le' subindo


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

    async def _vez(self, chave) -> tuple[_Pedido | None, _Pedido | None]:
        """Com o corpo inteiro: o mesmo pedido ja' respondido, ou o lugar de primeiro para este."""
        while primeiro := self.vistos.get(chave):
            await primeiro.pronto.wait()
            if primeiro.inteira:
                return primeiro, None
        self._limpar()
        este = self.vistos[chave] = _Pedido()
        return None, este

    async def __call__(self, scope, receive, send):
        if (chave := _chave(scope)) is None:
            await self.app(scope, receive, send)
            return
        lidas, tamanho, inteiro = [], 0, False
        while not inteiro and tamanho < COMECO:
            m = await receive()
            if m["type"] != "http.request":
                await JSONResponse({"detail": "O pedido não chegou inteiro ao servidor"}, status_code=400)(scope, receive, send)
                return
            lidas.append(m)
            tamanho, inteiro = tamanho + len(m.get("body") or b""), not m.get("more_body")
        primeiro, este = await self._vez(chave) if inteiro else (None, None)

        async def receber():
            nonlocal primeiro, este, inteiro
            m = lidas.pop(0) if lidas else await receive()
            if not inteiro and m["type"] == "http.request" and not m.get("more_body"):
                inteiro = True
                primeiro, este = await self._vez(chave)
            return {"type": "http.disconnect"} if primeiro else m       # a rota larga este, que leva a resposta do primeiro

        async def guardar(m):
            if primeiro:
                return
            if este:
                este.juntar(m)
            try:
                await send(m)
            except OSError:             # quem pediu ja' caiu: a resposta fica para a repeticao
                pass

        if primeiro is None:
            try:
                await self.app(scope, receber, guardar)
            except Exception:
                if primeiro is None:
                    raise
            finally:
                if este:
                    if not este.inteira:
                        del self.vistos[chave]
                    este.em = time.monotonic()
                    este.pronto.set()
        if primeiro:
            for m in primeiro.mensagens:
                await send(m)

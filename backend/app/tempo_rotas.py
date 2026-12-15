"""Tempo de cada rota da API no log (issue #1008, etapa 1), sem servico de fora.

Cada pedido a `/api/` grava uma linha em `logs\\dashboard.log` (logger `app.tempo_rotas`) com o metodo, o MOLDE da rota
(`/api/contratos/{contrato_id}`, nao o id, para somar os pedidos da mesma tela), o status e os milissegundos; acima de
`DASH_ROTA_LENTA_MS` (padrao 1000) a linha sai como aviso. O tempo vai ate' a resposta COMECAR (`http.response.start`):
e' o trabalho do servidor; o download de um PDF grande numa rede lenta nao conta como rota lenta.

Para ler o resumo depois de uns dias de uso (as rotas mais lentas primeiro):
    .venv\\Scripts\\python -m app.tempo_rotas C:\\DashboardLotufo\\logs\\dashboard.log*
"""

import glob
import logging
import os
import re
import sys
import time
from collections import defaultdict

log = logging.getLogger("app.tempo_rotas")

LENTA_PADRAO_MS = 1000
_relogio = time.perf_counter   # trocado nos testes
PREFIXO = "/api/"


def limite_ms() -> int:
    try:
        return max(1, int(os.environ.get("DASH_ROTA_LENTA_MS", LENTA_PADRAO_MS)))
    except ValueError:
        return LENTA_PADRAO_MS


def _molde(scope) -> str:
    rota = scope.get("route")
    caminho = getattr(rota, "path", None)
    # sem rota casada (404, 405 antes do roteador): o caminho cru nao entra, para um id ou lixo de quem varre a
    # porta nao virar uma "rota" no resumo
    return caminho if isinstance(caminho, str) else "(sem rota)"


class TempoDasRotas:
    def __init__(self, app):
        self.app = app
        self.limite = limite_ms()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith(PREFIXO):
            await self.app(scope, receive, send)
            return
        inicio = _relogio()
        medido: dict = {}

        async def enviar(mensagem):
            if mensagem["type"] == "http.response.start" and "ms" not in medido:
                medido["ms"] = (_relogio() - inicio) * 1000
                medido["status"] = mensagem["status"]
            await send(mensagem)

        try:
            await self.app(scope, receive, enviar)
        finally:
            ms = medido.get("ms", (_relogio() - inicio) * 1000)
            status = medido.get("status", 500)   # a excecao que escapou vira 500 no servidor
            lenta = ms >= self.limite
            log.log(logging.WARNING if lenta else logging.INFO, "%s %s %s %s %d ms",
                    "rota lenta" if lenta else "rota", scope["method"], _molde(scope), status, round(ms))


_LINHA = re.compile(r"app\.tempo_rotas: rota(?: lenta)? (?P<metodo>[A-Z]+) (?P<rota>.+) (?P<status>\d{3}) (?P<ms>\d+) ms$")


def resumo(linhas) -> list[dict]:
    """Agrupa as linhas do log por metodo e rota: pedidos, mediana, p95 e maximo, as mais lentas (p95) primeiro."""
    tempos: dict[tuple[str, str], list[int]] = defaultdict(list)
    for linha in linhas:
        m = _LINHA.search(linha.rstrip("\r\n"))
        if m:
            tempos[(m["metodo"], m["rota"])].append(int(m["ms"]))
    saida = []
    for (metodo, rota), lista in tempos.items():
        lista.sort()
        n = len(lista)
        saida.append({"metodo": metodo, "rota": rota, "pedidos": n, "mediana_ms": lista[(n - 1) // 2],
                      "p95_ms": lista[min(n - 1, -(-95 * n // 100) - 1)], "max_ms": lista[-1]})
    saida.sort(key=lambda r: (-r["p95_ms"], -r["pedidos"]))
    return saida


def main(arquivos: list[str]) -> int:
    if not arquivos:
        print("uso: python -m app.tempo_rotas <dashboard.log> [mais arquivos]", file=sys.stderr)
        return 2
    linhas = []
    # o PowerShell nao expande `dashboard.log*`: o padrao chega cru e e' expandido aqui
    for arquivo in sorted({a for padrao in arquivos for a in (glob.glob(padrao) or [padrao])}):
        with open(arquivo, encoding="utf-8", errors="replace") as f:
            linhas.extend(f)
    print(f"{'p95 ms':>7} {'mediana':>8} {'max ms':>7} {'pedidos':>8}  rota")
    for r in resumo(linhas):
        print(f"{r['p95_ms']:>7} {r['mediana_ms']:>8} {r['max_ms']:>7} {r['pedidos']:>8}  {r['metodo']} {r['rota']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

"""Tempo de cada rota da API no log (issue #1008, etapa 1), sem servico de fora.

Cada pedido a `/api/` grava uma linha em `logs\\dashboard.log` (logger `app.tempo_rotas`) com o metodo, o MOLDE da rota
(`/api/contratos/{contrato_id}`, nao o id, para somar os pedidos da mesma tela), o status e os milissegundos; acima de
`DASH_ROTA_LENTA_MS` (padrao 1000) a linha sai como aviso. O tempo vai ate' a resposta COMECAR (`http.response.start`):
e' o trabalho do servidor; o download de um PDF grande numa rede lenta nao conta como rota lenta.

#1044: o navegador de quem usa mede o tempo de abertura de cada tela (frontend/src/velocidade.ts) e o manda para
`POST /api/velocidade`, que grava no mesmo log, pelo mesmo logger, uma linha `tela <nome> <entrada|navegacao> <perfil>
<ms> ms dados <ms> ms conteudo <ms|-> ms`; acima de `DASH_TELA_LENTA_MS` (padrao 3000) ela sai como aviso. O resumo
abaixo poe as telas (metodo `TELA`) junto das rotas, as mais lentas primeiro.
O `ms` da tela vai ate' ela servir e o `ms dados`, ate' a ultima resposta do servidor: na lista que abriu com a resposta
de antes (frontend/src/memoria.ts) o segundo passa do primeiro, porque o servidor ainda confere por tras.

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
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from app.api_auth import exigir_csrf
from app.logs import METODO_MAX

log = logging.getLogger("app.tempo_rotas")

LENTA_PADRAO_MS = 1000
TELA_LENTA_PADRAO_MS = 3000
TETO_MS = 600_000
ROTA_DA_MEDIDA = "/api/velocidade"   # a propria medida nao entra como rota (uma linha a mais por tela aberta)
_relogio = time.perf_counter   # trocado nos testes
PREFIXO = "/api/"


def _limite(variavel: str, padrao: int) -> int:
    try:
        return max(1, int(os.environ.get(variavel, padrao)))
    except ValueError:
        return padrao


def limite_ms() -> int:
    return _limite("DASH_ROTA_LENTA_MS", LENTA_PADRAO_MS)


def limite_tela_ms() -> int:
    return _limite("DASH_TELA_LENTA_MS", TELA_LENTA_PADRAO_MS)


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
        if scope["type"] != "http" or not scope["path"].startswith(PREFIXO) or scope["path"] == ROTA_DA_MEDIDA:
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
                    "rota lenta" if lenta else "rota", scope["method"][:METODO_MAX], _molde(scope), status, round(ms))


router = APIRouter(prefix="/api")


class MedidaDaTela(BaseModel):
    # o nome vem de `nomeDaTela` (velocidade.ts): a tela e a aba, nunca id nem chave; o molde barra o resto
    tela: str = Field(pattern=r"^[a-z0-9-]{1,40}(/[a-z0-9-]{1,40})?$")
    tipo: Literal["entrada", "navegacao"]
    abrir_ms: int = Field(ge=0, le=TETO_MS)
    dados_ms: int = Field(ge=0, le=TETO_MS)
    conteudo_ms: int | None = Field(default=None, ge=0, le=TETO_MS)


@router.post("/velocidade", status_code=204)
def gravar_medida(m: MedidaDaTela, usuario: dict = Depends(exigir_csrf)) -> Response:
    """O tempo de abertura de uma tela medido no navegador de quem usa (#1044): uma linha no log, ao lado das rotas."""
    lenta = m.abrir_ms >= limite_tela_ms()
    conteudo = "-" if m.conteudo_ms is None else str(m.conteudo_ms)
    log.log(logging.WARNING if lenta else logging.INFO, "%s %s %s %s %d ms dados %d ms conteudo %s ms",
            "tela lenta" if lenta else "tela", m.tela, m.tipo, usuario["perfil"], m.abrir_ms, m.dados_ms, conteudo)
    return Response(status_code=204)


_LINHA = re.compile(r"app\.tempo_rotas: rota(?: lenta)? (?P<metodo>[A-Z]+) (?P<rota>.+) (?P<status>\d{3}) (?P<ms>\d+) ms$")
_LINHA_TELA = re.compile(r"app\.tempo_rotas: tela(?: lenta)? (?P<tela>\S+) (?P<tipo>entrada|navegacao) \S+ (?P<ms>\d+) ms ")


def resumo(linhas) -> list[dict]:
    """Agrupa as linhas do log por metodo e rota (e as telas medidas no navegador, metodo `TELA`): pedidos, mediana, p95 e
    maximo, as mais lentas (p95) primeiro."""
    tempos: dict[tuple[str, str], list[int]] = defaultdict(list)
    for linha in linhas:
        m = _LINHA.search(linha.rstrip("\r\n"))
        if m:
            tempos[(m["metodo"], m["rota"])].append(int(m["ms"]))
            continue
        t = _LINHA_TELA.search(linha)
        if t:   # a tela medida no navegador, por tela e tipo de abertura (#1044)
            tempos[("TELA", f"{t['tela']} ({t['tipo']})")].append(int(t["ms"]))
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

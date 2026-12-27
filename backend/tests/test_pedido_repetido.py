"""O POST que o navegador repete sozinho quando a conexao cai: uma gravacao so', e a resposta e' a do primeiro."""
import asyncio
import json

import pytest

from app import auth, db, pedido_repetido
from app.pedido_repetido import PedidoRepetido
from tests.conftest import _png
from tests.test_api_pleitos import api as api_pleitos  # noqa: F401 (fixture)
from tests.test_cartas_medicao import _carta
from tests.test_cartas_montadas import api as api_cartas  # noqa: F401 (fixture)

NUMERO = "0123456789abcdef0123456789abcdef"


def _senha(client, numero, atual="senha-forte-123", nova="senha-mais-forte-456"):
    return client.post("/api/auth/senha", json={"senha_atual": atual, "senha_nova": nova}, headers={"X-Pedido": numero})


def test_troca_de_senha_repetida_pelo_navegador_responde_que_trocou_e_nao_conta_erro(client_admin):
    assert [_senha(client_admin, NUMERO).status_code for _ in range(7)] == [200] * 7
    c = db.get_conn()
    u = c.execute("SELECT id, tentativas_falhas, bloqueado_ate FROM usuarios WHERE email='admin@lotufo.com'").fetchone()
    assert (u["tentativas_falhas"], u["bloqueado_ate"]) == (0, None)
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='usuario.senha_trocada'").fetchone()[0] == 1
    assert auth.autenticar(c, "admin@lotufo.com", "senha-mais-forte-456") is not None
    # outro clique e' outro pedido: a senha atual digitada e' a antiga, e isso conta
    r = _senha(client_admin, "f" * 32)
    assert r.status_code == 422 and "não confere" in r.json()["detail"]
    c.close()


class _App:
    """Uma rota que grava devagar e conta quantas vezes gravou. `cai`: a primeira vez, o corpo nao chega inteiro."""

    def __init__(self, cai=False):
        self.feitos, self.cai = 0, cai

    async def __call__(self, scope, receive, send):
        await receive()
        await asyncio.sleep(0.02)
        if self.cai:
            self.cai = False
            raise ConnectionError("o corpo parou no meio")
        self.feitos += 1
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"vez %d" % self.feitos})


def _pedir(meio, *casos):
    """Os pedidos juntos: (caminho, sessao, numero[, conexao caida]). O que cada um recebeu, ou a excecao."""
    async def um(caminho, sessao, numero, caida=False):
        recebido = []

        async def receive():
            return {"type": "http.request", "body": b"{}", "more_body": False}

        async def send(m):
            if caida:
                raise OSError("quem pediu foi embora")
            recebido.append(m.get("body", b""))
        caminho, _, busca = caminho.partition("?")
        await meio({"type": "http", "method": "POST", "path": caminho, "query_string": busca.encode(),
                    "headers": [(b"cookie", f"sessao={sessao}".encode()), (b"x-pedido", numero.encode())]}, receive, send)
        return b"".join(recebido)

    async def rodar():
        return await asyncio.gather(*(um(*c) for c in casos), return_exceptions=True)
    return asyncio.run(rodar())


def test_dois_ao_mesmo_tempo_executam_uma_vez():
    app = _App()
    assert _pedir(PedidoRepetido(app), *[("/api/gravar", "s1", NUMERO)] * 2) == [b"vez 1", b"vez 1"]
    assert app.feitos == 1


def test_a_conexao_que_caiu_antes_da_resposta_nao_faz_gravar_de_novo():
    app = _App()
    meio = PedidoRepetido(app)
    assert _pedir(meio, ("/api/gravar", "s1", NUMERO, True)) == [b""]
    assert _pedir(meio, ("/api/gravar", "s1", NUMERO)) == [b"vez 1"]
    assert app.feitos == 1


def test_o_primeiro_que_quebrou_no_servidor_nao_conta():
    app = _App(cai=True)
    primeiro, segundo = _pedir(PedidoRepetido(app), *[("/api/gravar", "s1", NUMERO)] * 2)
    assert isinstance(primeiro, ConnectionError) and segundo == b"vez 1"


_BORDA = b"borda-do-formulario"
_IMAGEM = (b"--" + _BORDA + b'\r\nContent-Disposition: form-data; name="folga"\r\n\r\n' + b"x" * 200 * 1024        # sobe em varias partes
           + b"\r\n--" + _BORDA + b'\r\nContent-Disposition: form-data; name="arquivo"; filename="assinatura.png"\r\nContent-Type: image/png\r\n\r\n'
           + _png() + b"\r\n--" + _BORDA + b"--\r\n")
_SENHA = json.dumps({"senha_atual": "senha-forte-123", "senha_nova": "senha-mais-forte-456"}).encode()
_CASOS = {"formulario": ("/api/auth/senha", b"application/json", _SENHA, "usuario.senha_trocada"),
          "arquivo": ("/api/correio/assinatura", b"multipart/form-data; boundary=" + _BORDA, _IMAGEM, "correio.assinatura")}


@pytest.mark.parametrize("queda", ["o servidor soube", "o servidor ainda nao soube", "nenhuma, os dois sobem juntos"])
@pytest.mark.parametrize("caso", _CASOS)
def test_o_pedido_cortado_no_meio_do_corpo_nao_vale_pelo_que_o_navegador_repete(client_admin, caso, queda):
    """No sistema de verdade: a rede pisca com o corpo subindo, e o navegador manda de novo, inteiro. O segundo grava, sem esperar o
    cortado, que pode ficar aberto; o terceiro, igual, leva a resposta do segundo."""
    caminho, tipo, corpo, acao = _CASOS[caso]
    sessao = list(client_admin.cookies.jar)[-1].value
    cabecalhos = [(b"content-type", tipo), (b"content-length", b"%d" % len(corpo)), (b"x-pedido", NUMERO.encode()),
                  (b"cookie", f"sessao={sessao}".encode()), (b"x-csrf-token", client_admin.headers["X-CSRF-Token"].encode())]

    async def pedir(ate):
        partes = [corpo[i:min(i + 60_000, ate)] for i in range(0, ate, 60_000)]
        respostas = []

        async def receive():
            if partes:
                await asyncio.sleep(0)
                parte = partes.pop(0)
                return {"type": "http.request", "body": parte, "more_body": bool(partes) or ate < len(corpo)}
            if ate < len(corpo) and queda == "o servidor ainda nao soube":
                await asyncio.Event().wait()
            return {"type": "http.disconnect"}

        async def send(m):
            respostas.append(m)
        await client_admin.app({"type": "http", "http_version": "1.1", "method": "POST", "scheme": "http", "path": caminho, "raw_path": caminho.encode(),
                                "query_string": b"", "root_path": "", "headers": cabecalhos, "client": ("127.0.0.1", 1), "server": ("testserver", 80)},
                               receive, send)
        return respostas[0]["status"], b"".join(m.get("body", b"") for m in respostas[1:])

    async def rodar():
        cortado = asyncio.create_task(pedir(len(corpo) if "juntos" in queda else len(corpo) // 2))
        await asyncio.sleep(0 if "juntos" in queda else 0.05)
        repetidos = [await asyncio.wait_for(pedir(len(corpo)), 10) for _ in range(2)]
        if "juntos" in queda:
            repetidos.append(await cortado)
        cortado.cancel()
        return repetidos
    respostas = asyncio.run(rodar())
    assert respostas[0][0] == 200 and all(r == respostas[0] for r in respostas), respostas
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (acao,)).fetchone()[0] == 1
    c.close()


@pytest.mark.parametrize("outro", [("/api/gravar", "s2", NUMERO), ("/api/gravar?q=x", "s1", NUMERO), ("/api/gravar", "s1", "a" * 32),
                                   ("/api/gravar", "s1", "")])
def test_outra_sessao_outra_rota_ou_outro_clique_nao_leva_a_resposta_alheia(outro):
    app = _App()
    _pedir(PedidoRepetido(app), ("/api/gravar", "s1", NUMERO), outro)
    assert app.feitos == 2


def test_a_resposta_vale_por_pouco_tempo_e_a_grande_nao_se_guarda(monkeypatch):
    app = _App()
    meio = PedidoRepetido(app)
    monkeypatch.setattr(pedido_repetido, "VALE_POR", -1)
    _pedir(meio, ("/api/gravar", "s1", NUMERO))
    _pedir(meio, ("/api/gravar", "s1", "b" * 32))        # a passagem do seguinte limpa os vencidos
    _pedir(meio, ("/api/gravar", "s1", NUMERO))
    assert app.feitos == 3
    monkeypatch.undo()
    monkeypatch.setattr(pedido_repetido, "TETO_RESPOSTA", 2)
    for _ in range(2):
        _pedir(meio, ("/api/gravar", "s1", "c" * 32))
    assert app.feitos == 5


# as rotas que gravam uma linha nova a cada pedido: o clique repetido pelo navegador deixava duas
def test_carta_registrada_por_fora_repetida_pelo_navegador_fica_uma_vez(api_pleitos):
    cl, cid, _ = api_pleitos
    dados = {"tipo": "reequilibrio", "data": "2026-07-01", "meio": "email", "numero_oficio": "438"}
    r = [cl.post(f"/api/contratos/{cid}/cartas-externas", data=dados, headers={"X-Pedido": NUMERO}) for _ in range(2)]
    assert [x.status_code for x in r] == [201, 201] and r[0].json() == r[1].json()
    assert _quantas("cartas_externas") == 1


def test_oficio_montado_corrigido_e_enviado_com_cada_pedido_repetido(api_pleitos):
    """O segundo pedido leva a resposta do primeiro, e nao a recusa de quem ja' montou, corrigiu ou enviou."""
    from tests.test_api_pleitos import _corpo
    cl, cid, _ = api_pleitos

    def duas(numero, rota, corpo):
        r = [cl.post(rota, json=corpo, headers={"X-Pedido": numero * 32}) for _ in range(2)]
        assert r[0].status_code in (200, 201) and r[0].content == r[1].content, [x.text[:200] for x in r]
        return r[0].json()
    pid = duas("a", f"/api/contratos/{cid}/pleitos", {"tipo": "prazo", "numero_oficio": "122", "dias": 60, "justificativa": "Chuvas acima da média"})["id"]
    duas("b", f"/api/pleitos/{pid}/montar", {})
    visto = cl.get(f"/api/pleitos/{pid}").json()
    duas("c", f"/api/pleitos/{pid}/corrigir", {"numero_oficio": "123", "dias": 60, "justificativa": "Chuvas acima da média",
                                               "visto": {k: visto.get(k) for k in ("numero_oficio", "dias", "justificativa", "montado_sha256", "assinado_sha256")}})
    duas("d", f"/api/pleitos/{pid}/montar", {})
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    duas("e", f"/api/pleitos/{pid}/enviar", {**_corpo(pv), "justificativa": "o memorial segue depois"})
    assert (_quantas("pleitos"), _quantas("envios")) == (1, 1)


def test_carta_da_medicao_montada_duas_vezes_no_mesmo_clique_fica_uma(api_cartas):
    from tests.test_cartas_montadas import _estado, _medicao, _pdf, _texto
    cl, aplicar = api_cartas
    mid = _medicao(cl, aplicar(carta_medicao=_carta()))
    cl.post(f"/api/medicoes/{mid}/planilha-arquivos", data={"tipo": "planilha_pdf"}, files={"arquivo": _pdf("planilha", "planilha.pdf")})
    corpo = _texto(_estado(cl, mid)["cartas"][0], "404")
    r = [cl.post(f"/api/medicoes/{mid}/cartas/medicao/montar", json=corpo, headers={"X-Pedido": NUMERO}) for _ in range(2)]
    assert r[0].status_code == 200 and r[0].content == r[1].content, r[0].text
    assert _quantas("medicao_cartas") == 1


def _quantas(tabela: str) -> int:
    c = db.get_conn()
    try:
        return c.execute(f"SELECT COUNT(*) FROM {tabela}").fetchone()[0]
    finally:
        c.close()

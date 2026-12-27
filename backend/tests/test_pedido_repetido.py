"""O POST que o navegador repete sozinho quando a conexao cai: uma gravacao so', e a resposta e' a do primeiro."""
import asyncio

import pytest

from app import auth, db, pedido_repetido
from app.pedido_repetido import PedidoRepetido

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


def test_o_primeiro_que_nao_chegou_inteiro_nao_conta():
    app = _App(cai=True)
    primeiro, segundo = _pedir(PedidoRepetido(app), *[("/api/gravar", "s1", NUMERO)] * 2)
    assert isinstance(primeiro, ConnectionError) and segundo == b"vez 1"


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

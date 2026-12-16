"""Issue #1018: o andamento do envio pesado, guardado na memoria do processo enquanto o pedido que envia esta' vivo."""
import contextvars

from app import andamento_envio as a


def test_andamento_existe_so_dentro_do_envio_e_segue_os_passos():
    assert a.ler("protocolos", 1) is None
    a.passo(a.ANEXOS, 1, 7)                 # fora de um envio: nada
    assert a.ler("protocolos", 1) is None
    with a.acompanhar("protocolos", 1):
        assert a.ler("protocolos", 1)["fase"] == a.LENDO
        a.passo(a.ANEXOS, 5, 7, "assinados.zip", 1000, 20000)
        x = a.ler("protocolos", 1)
        assert {k: x[k] for k in ("fase", "anexo", "anexos", "nome", "enviados", "total")} == {
            "fase": "anexos", "anexo": 5, "anexos": 7, "nome": "assinados.zip", "enviados": 1000, "total": 20000}
        assert a.ler("protocolos", 2) is None
    assert a.ler("protocolos", 1) is None


def test_segundo_pedido_do_mesmo_envio_nao_reinicia_nem_apaga_o_andamento_de_quem_envia():
    """O segundo clique (que a reserva recusa) nao reinicia o andamento e, ao sair, nao o apaga: sai com o ultimo pedido.
    Vale nas duas ordens, inclusive quando o que entrou primeiro e' o que perde a reserva (segunda revisao)."""
    with a.acompanhar("protocolos", 3):
        a.passo(a.ANEXOS, 2, 7)
        with a.acompanhar("protocolos", 3):
            assert a.ler("protocolos", 3)["anexo"] == 2
        assert a.ler("protocolos", 3)["anexo"] == 2
    assert a.ler("protocolos", 3) is None
    # cada pedido roda no seu contexto (thread do servidor): o primeiro perdeu a reserva e sai; o segundo segue
    primeiro, segundo = a.acompanhar("protocolos", 5), a.acompanhar("protocolos", 5)
    c1, c2 = contextvars.copy_context(), contextvars.copy_context()
    c1.run(primeiro.__enter__)
    c2.run(segundo.__enter__)
    c1.run(primeiro.__exit__, None, None, None)
    c2.run(a.passo, a.ANEXOS, 4, 7)
    assert a.ler("protocolos", 5)["anexo"] == 4
    c2.run(segundo.__exit__, None, None, None)
    assert a.ler("protocolos", 5) is None


def test_passo_nunca_levanta(monkeypatch):
    with a.acompanhar("protocolos", 6):
        monkeypatch.setattr(a, "_passo", lambda *x: 1 / 0)
        a.passo(a.REGISTRANDO)              # depois do /send: o registro do e-mail que saiu nao pode cair aqui


def test_falha_no_meio_tira_o_andamento():
    try:
        with a.acompanhar("protocolos", 4):
            raise ValueError("Graph caiu")
    except ValueError:
        pass
    assert a.ler("protocolos", 4) is None

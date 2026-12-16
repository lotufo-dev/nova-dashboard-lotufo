"""Issue #1018: o andamento do envio pesado, guardado na memoria do processo enquanto o pedido que envia esta' vivo."""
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


def test_segundo_pedido_do_mesmo_envio_nao_toma_nem_apaga_o_andamento_do_primeiro():
    """O segundo clique (que a reserva vai recusar) nao reinicia nem some com o andamento de quem esta' enviando."""
    with a.acompanhar("protocolos", 3):
        a.passo(a.ANEXOS, 2, 7)
        with a.acompanhar("protocolos", 3):
            a.passo(a.ANEXOS, 1, 1)         # o do segundo pedido nao conta
            assert a.ler("protocolos", 3)["anexo"] == 2
        assert a.ler("protocolos", 3)["anexo"] == 2
    assert a.ler("protocolos", 3) is None


def test_falha_no_meio_tira_o_andamento():
    try:
        with a.acompanhar("protocolos", 4):
            raise ValueError("Graph caiu")
    except ValueError:
        pass
    assert a.ler("protocolos", 4) is None

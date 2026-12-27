"""O fiscal trocado no cadastro antes de se saber o e-mail do novo: o de antes sai do Para e do Cc do proximo e-mail da obra,
e a previa diz quem saiu e por que. Quem a pessoa puser de volta fica nos envios seguintes."""
import json

from app import cadastro_aplicar, db
from tests.test_api_planilha_envio import _cadastro, _corpo, _pronta, api  # noqa: F401
from tests.test_complemento_conversa import _complemento, _enviada, _foto

VELHO, NOVO, PROTOCOLO = "fiscal@exemplo.gov.br", "fiscal.nova@exemplo.gov.br", "protocolo@orgao-a.exemplo.com.br"
AVISO = ("Fiscal Nova, fiscal da obra agora, está sem e-mail no cadastro, e fiscal@exemplo.gov.br, do fiscal de antes, saiu do "
         "Para e do Cc: confira quem recebe")


def _trocar_fiscal(email=None):
    """A portaria nova no arquivo do contrato, pelo caminho de verdade (`cadastro aplicar`)."""
    c = db.get_conn()
    cad = _cadastro()
    for k in cad["contratos"]:
        k["fiscais"] = [*k["fiscais"], {"nome": "Fiscal Nova", "email": email, "desde": "2026-06-01"}]
    cadastro_aplicar.aplicar(c, 1, cad)
    c.commit(); c.close()


def _avisos(pv):
    return [p["mensagem"] for p in pv["pendencias"] if p["codigo"] == "fiscal_sem_email"]


def test_planilha_da_medicao_seguinte_sai_sem_o_fiscal_de_antes(api):  # noqa: F811
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert pv["para"] == [PROTOCOLO, VELHO]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    _trocar_fiscal()
    mid2, pv2 = _pronta(cl, cid, numero=2)
    assert pv2["para"] == [PROTOCOLO] and _avisos(pv2) == [AVISO]
    # o de antes ainda responde pela obra: a pessoa o poe de volta, e nos envios seguintes ele fica, sem aviso
    r = cl.post(f"/api/medicoes/{mid2}/envio-planilha", json=_corpo(pv2, para=[PROTOCOLO, VELHO]))
    assert r.status_code == 200, r.text
    mid3, pv3 = _pronta(cl, cid, numero=3)
    assert pv3["para"] == [PROTOCOLO, VELHO] and _avisos(pv3) == []
    assert cl.post(f"/api/medicoes/{mid3}/envio-planilha", json=_corpo(pv3)).status_code == 200
    # o e-mail do novo entra no cadastro: a troca de sempre
    _trocar_fiscal(NOVO)
    _, pv4 = _pronta(cl, cid, numero=4)
    assert pv4["para"] == [PROTOCOLO, NOVO] and _avisos(pv4) == []


def test_complemento_sai_sem_o_fiscal_de_antes(api):  # noqa: F811
    cl, cid, _ = api
    mid, _, _ = _enviada(cl, cid)
    _foto(cl, mid)
    _trocar_fiscal()
    pv, corpo = _complemento(cl, mid)
    assert pv["para"] == [PROTOCOLO] and _avisos(pv) == [AVISO]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/complemento", json=corpo).status_code == 200


def test_so_o_fiscal_de_antes_no_para_o_protocolo_volta(api):  # noqa: F811
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, para=[VELHO], copia=[])).status_code == 200
    _trocar_fiscal()
    _, pv2 = _pronta(cl, cid, numero=2)
    assert pv2["para"] == [PROTOCOLO]


def test_quem_o_cadastro_sugere_por_outro_motivo_fica(api):  # noqa: F811
    """O e-mail do fiscal de antes e' tambem o de um destinatario da obra no cadastro."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    _trocar_fiscal()
    c = db.get_conn()
    c.execute("UPDATE contratos SET destinatarios_extras=? WHERE id=?", (json.dumps([VELHO]), cid))
    c.commit(); c.close()
    _, pv2 = _pronta(cl, cid, numero=2)
    assert VELHO in pv2["para"] and _avisos(pv2) == []

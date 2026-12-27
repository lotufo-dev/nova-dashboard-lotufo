"""Data ou numero no fim do que o computador conta (31/12/9999, um id maior que o banco guarda, meio emoji): o pedido e' recusado
com a causa, e o que ja' esta' gravado assim nao derruba a tela. Antes, "Servidor indisponivel, tente de novo"."""
import datetime

import pytest

from app import avisos_medicao, db, documentos, espelho, medicao_planilhas
from tests.test_cartas_medicao import _carta
from tests.test_cartas_montadas import _medicao
from tests.test_cartas_montadas import api as api_cartas  # noqa: F401
from tests.test_notas_envio import api as api_notas  # noqa: F401
from tests.test_protocolo import _pdf

GRANDE = 2 ** 63
FORA = "Um dos valores está fora do limite aceito: confira as datas e os números"


def _cru(cl, caminho, corpo):
    return cl.post(caminho, content=corpo, headers={"Content-Type": "application/json"})


def test_auditoria_ate_o_fim_do_calendario_mostra_tudo_ate_hoje(client_admin):
    tudo = client_admin.get("/api/admin/auditoria").json()["total"]
    r = client_admin.get("/api/admin/auditoria?ate=9999-12-31")
    assert r.status_code == 200 and r.json()["total"] == tudo > 0


def test_nova_medicao_abre_na_obra_com_periodo_ou_competencia_no_ultimo_dia(api_cartas):  # noqa: F811
    cl, aplicar = api_cartas
    cid = aplicar(carta_medicao=_carta())
    mid = _medicao(cl, cid)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET periodo_fim='9999-12-31' WHERE id=?", (mid,)); c.commit()
    r = cl.get(f"/api/contratos/{cid}/planilhas/sugestao")
    assert r.status_code == 200 and r.json()["periodo_inicio"] == "2026-08-01", r.text
    c.execute("UPDATE medicoes SET competencia='9999-12' WHERE id=?", (mid,)); c.commit()
    assert cl.get(f"/api/contratos/{cid}/planilhas/sugestao").status_code == 200
    c.close()


@pytest.mark.parametrize("competencia", ["0026-12", "9999-12"])
def test_competencia_impossivel_e_recusada(api_cartas, competencia):  # noqa: F811
    cl, aplicar = api_cartas
    cid = aplicar(carta_medicao=_carta())
    r = cl.get(f"/api/contratos/{cid}/planilhas/sugestao?competencia={competencia}")
    assert r.status_code == 422 and r.json()["detail"][0]["loc"][-1] == "competencia", r.text


def test_contas_de_mes_no_primeiro_e_no_ultimo_ano():
    assert espelho.periodo_do_mes("0026-12") == ("0026-12-01", "0026-12-31")
    assert medicao_planilhas._mes_seguinte("0026-11") == "0026-12"
    assert medicao_planilhas._mes_seguinte("9999-12") == "9999-12"
    assert avisos_medicao._mes_seguinte("2026-12") == "2027-01"
    assert documentos._um_mes_depois(datetime.date(9999, 12, 31)) == datetime.date.max
    assert documentos._um_mes_depois(datetime.date(2026, 1, 31)) == datetime.date(2026, 2, 28)


def test_protocolo_no_ultimo_dia_do_calendario_nao_derruba_a_tela_documentos(api_notas):  # noqa: F811
    cl, c, ids = api_notas
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?,'9999-12-31','manual')", (ids["vg_exec"],))
    c.execute("UPDATE medicoes SET estado='protocolada' WHERE contrato_id=?", (ids["vg"],)); c.commit()
    assert documentos.proximos_protocolos(c)[ids["vg"]] == datetime.date.max
    assert cl.get("/api/documentos").status_code == 200


@pytest.mark.parametrize("rota, corpo", [
    ("/api/contratos/{c}/protocolos", {"etapa": "unico", "medicao_ids": [GRANDE]}),
    ("/api/notas/envio/iniciar", {"contrato_id": 1, "medicao_ids": [GRANDE]})])
def test_numero_de_medicao_maior_que_o_banco_e_recusado_na_entrada(api_notas, rota, corpo):  # noqa: F811
    cl, _, ids = api_notas
    r = cl.post(rota.format(c=ids["mtpar"]), json=corpo)
    assert r.status_code == 422 and "medicao_ids" in r.json()["detail"][0]["loc"], r.text


def test_tipo_de_documento_desconhecido_na_nota_e_recusado(api_notas):  # noqa: F811
    cl, c, ids = api_notas
    documentos_dela = "SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=?"
    antes = c.execute(documentos_dela, (ids["mtpar_exec"],)).fetchone()[0]
    r = cl.post(f"/api/medicoes/{ids['mtpar_exec']}/notas", data={"tipo_doc": "x"},
                files={"arquivo": ("nota.pdf", _pdf("NOTA"), "application/pdf")})
    assert r.status_code == 422 and "tipo_doc" in r.json()["detail"], r.text
    assert c.execute(documentos_dela, (ids["mtpar_exec"],)).fetchone()[0] == antes


def test_conta_que_estoura_em_qualquer_rota_diz_que_o_valor_esta_fora_do_limite(client_admin):
    @client_admin.app.get("/api/teste-estouro")
    def estouro():
        return datetime.date.max + datetime.timedelta(days=1)
    r = client_admin.get("/api/teste-estouro")
    assert r.status_code == 422 and r.json()["detail"] == FORA


def test_meio_emoji_e_recusado_e_nao_grava(client_admin):
    r = _cru(client_admin, "/api/admin/usuarios",
             '{"nome":"\\ud83d","email":"x@exemplo.com.br","senha":"SenhaDeProva#1","perfil":"engenharia"}')
    assert r.status_code == 422 and "caractere" in r.json()["detail"], r.text


def test_texto_so_com_o_caractere_nulo_conta_como_vazio(client_admin):
    from app import siga
    assert siga._texto("\x00") == "" and siga._texto(" pedido\x00 ") == "pedido"

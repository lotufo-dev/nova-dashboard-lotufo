"""Issue #954 (P10, P25): o orgao que recebe pelo portal. O sistema monta o pacote para baixar (as cartas, a planilha e
os documentos complementares) e nao manda e-mail; o envio se registra por fora, com o nº do protocolo opcional."""
import io
import urllib.parse
import zipfile

import pytest

from app import cadastro_aplicar, correio, db, envio_reserva, planilha_envio
from tests.test_api_medicoes import _arquivos_planilha
from tests.test_api_planilha_envio import _cadastro, _linha, _medicao, _peca, _planilha
from tests.test_envio_reserva import CorreioFalso


def _aplicar(canal: str | None):
    cad = _cadastro()
    if canal:
        cad["orgaos"][0]["regras"]["canal"] = canal
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()["id"]
    c.commit(); c.close()
    return cid


@pytest.fixture
def portal(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    return client_admin, _aplicar("portal"), falso


def _pacote(cl, mid, **q):
    return cl.get(f"/api/medicoes/{mid}/envio-planilha/pacote", params=q)


def test_orgao_pelo_portal_nao_manda_e_mail_e_oferece_o_pacote(portal):
    cl, cid, falso = portal
    mid = _planilha(cl, cid)
    s = _medicao(cl, mid)["envio_planilha"]
    assert (s["disponivel"], s["motivo"], s["pacote"]) == (False, None, True)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.NO_PORTAL
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json={
        "numero_oficio": "337", "para": ["protocolo@orgao-a.exemplo.com.br"], "copia": [], "assunto": "x",
        "corpo": "x", "anexos_previa": [], "pendencias_previa": []})
    assert r.status_code == 422 and falso.enviados == []
    # os documentos complementares continuam anexaveis: vao no pacote
    assert s["pecas_do_orgao"] and _peca(cl, mid).status_code == 200


def test_pacote_leva_carta_planilha_e_documentos_sem_zip_dentro_do_zip(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    assert _peca(cl, mid).status_code == 200
    r = _pacote(cl, mid, numero_oficio="337")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    nome = "Pacote - Obra SINFRA - 01ª Medição (07.2026).zip"
    assert r.headers["content-disposition"] == f"attachment; filename*=UTF-8''{urllib.parse.quote(nome)}"
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert z.namelist() == ["CT-337-LT-2026 - Obra SINFRA - 01ª Medição (07.2026).pdf",
                                "Planilha - Obra SINFRA - 01ª Medição (07.2026).xlsx", "boletim.pdf"]
        assert z.read("Planilha - Obra SINFRA - 01ª Medição (07.2026).xlsx") == \
            _arquivos_planilha("oficio 1")["planilha"][1]
    # baixar nao grava nada: a medicao continua gerada
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_gerada"}


def test_pacote_sem_numero_do_oficio_nomeia_a_carta_sem_numero(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    r = _pacote(cl, mid)
    assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert z.namelist()[0] == "Carta - Obra SINFRA - 01ª Medição (07.2026).pdf"


def test_pacote_se_baixa_de_novo_depois_do_envio_registrado_com_o_protocolo_opcional(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-08-03", "meio": "Portal"})
    assert r.status_code == 201, r.text
    [e] = _medicao(cl, mid)["envio_planilha"]["envios"]
    assert (e["origem"], e["meio"], e["numero_protocolo"]) == ("externo", "Portal", None)
    assert _pacote(cl, mid).status_code == 200
    # o nº que o orgao devolve depois entra pelo campo da Analise
    r = cl.post(f"/api/medicoes/{mid}/planilhas/numero-siga", json={"numero": "PROT-2026/00042"})
    assert r.status_code == 200, r.text
    assert _medicao(cl, mid)["planilha_siga"]["numero"] == "PROT-2026/00042"


def test_dois_documentos_de_mesmo_nome_nao_se_sobrescrevem_no_pacote(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    for tipo in ("boletim", "fotos"):
        r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": tipo},
                    files={"arquivo": ("anexo.pdf", b"%PDF-1.4 " + tipo.encode(), "application/pdf")})
        assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(_pacote(cl, mid, numero_oficio="337").content)) as z:
        assert z.namelist()[-2:] == ["anexo.pdf", "anexo (2).pdf"]


def test_orgao_por_e_mail_nao_tem_pacote(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cl, cid = client_admin, _aplicar(None)
    mid = _planilha(cl, cid)
    s = _medicao(cl, mid)["envio_planilha"]
    assert (s["disponivel"], s["pacote"]) == (True, False)
    r = _pacote(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.SEM_PACOTE


@pytest.mark.parametrize("momento", ["antes", "depois"])
def test_orgao_que_passa_ao_portal_antes_ou_depois_da_reserva_nao_manda_o_email(
        client_admin, tmp_path, monkeypatch, momento):
    from tests.test_api_planilha_envio import _corpo, _pronta
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cl, cid = client_admin, _aplicar(None)
    mid, pv = _pronta(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    if momento == "antes":
        previa = planilha_envio.previa

        def previa_e_cadastro(*a, **k):
            r = previa(*a, **k)
            _aplicar("portal")
            return r

        monkeypatch.setattr(planilha_envio, "previa", previa_e_cadastro)
    else:
        reservar = envio_reserva.reservar

        def reserva_e_cadastro(conn, *a, **k):
            r = reservar(conn, *a, **k)
            conn.execute("UPDATE orgaos SET regras=json_set(regras, '$.canal', 'portal') WHERE chave='sinfra'")
            return r

        monkeypatch.setattr(envio_reserva, "reservar", reserva_e_cadastro)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.NO_PORTAL
    assert falso.enviados == []
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_gerada"}
    # A recusa antecipada nao cria a linha. Depois de reservar, a recusa precisa destravar o envio.
    linha = _linha("SELECT envio_id, envio_reservado_em, envio_reservado_por "
                   "FROM medicao_planilha_envios WHERE medicao_id=?", mid)
    if momento == "antes":
        assert linha is None
    else:
        assert linha == {"envio_id": None, "envio_reservado_em": None, "envio_reservado_por": None}


def test_pacote_de_outra_medicao_ou_sem_planilha_recusa(portal):
    cl, cid, _ = portal
    assert _pacote(cl, 99999).status_code == 404


@pytest.mark.parametrize("bruto, limpo", [
    ("../../x.pdf", "x.pdf"), ("pasta\\sub\\nota.pdf", "nota.pdf"), ("a:b*c?.pdf", "a_b_c_.pdf"),
    (".oculto.pdf", "oculto.pdf"), ("..", "documento"), ("Memória (1ª).pdf", "Memória (1ª).pdf")])
def test_nome_do_documento_no_pacote_sem_caminho_nem_caractere_que_o_windows_recusa(bruto, limpo):
    assert planilha_envio._nome_no_zip(bruto) == limpo


def test_documento_com_caminho_no_nome_entra_no_pacote_so_com_o_nome(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "boletim"},
                files={"arquivo": ("../../fora.pdf", b"%PDF-1.4 x", "application/pdf")})
    assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(_pacote(cl, mid, numero_oficio="337").content)) as z:
        assert all("/" not in n and ".." not in n for n in z.namelist())


def test_portal_sem_carta_mostra_o_motivo_e_nao_oferece_o_pacote(portal):
    cl, cid, _ = portal
    c = db.get_conn()
    cad = _cadastro(passos_medicao=["espelhos", "notas", "pagamento"])
    cad["orgaos"][0]["regras"]["canal"] = "portal"
    cadastro_aplicar.aplicar(c, 1, cad)
    c.commit(); c.close()
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={"planilha": _arquivos_planilha("sem carta")["planilha"]},
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-31", "valor": "12.345,67"})
    assert r.status_code == 201, r.text
    mid = r.json()["medicao_id"]
    s = _medicao(cl, mid)["envio_planilha"]
    assert s["pacote"] is False and "não tem a carta assinada" in s["motivo"]
    assert _pacote(cl, mid).status_code == 422


def test_pacote_traz_ao_lado_o_que_falta_sem_impedir(portal):
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    s = _medicao(cl, mid)["envio_planilha"]
    assert s["pendencias_pacote"] == [{"codigo": "peca",
                                       "mensagem": "Falta a peça que o órgão exige: Memória de cálculo da medição"}]
    assert _pacote(cl, mid).status_code == 200
    assert _peca(cl, mid).status_code == 200
    assert _medicao(cl, mid)["envio_planilha"]["pendencias_pacote"] == []


def test_pacote_da_revisao_leva_o_rev_no_nome(portal):
    from tests.test_api_planilha_envio import _revisar
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo",
                   data={"enviado_em": "2026-08-03", "meio": "Portal"}).status_code == 201
    _revisar(cl, mid, "11.000,00")
    s = _medicao(cl, mid)["envio_planilha"]
    assert s["pacote"] is True and s["disponivel"] is False
    r = _pacote(cl, mid, numero_oficio="338")
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert "Planilha - Obra SINFRA - 01ª Medição (07.2026) - Rev01.xlsx" in z.namelist()


def test_mtpar_com_canal_portal_continua_sem_pacote(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cad = _cadastro()
    cad["orgaos"][1]["regras"]["canal"] = "portal"
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra MTPAR'").fetchone()["id"]
    c.commit(); c.close()
    mid = _planilha(client_admin, cid)
    assert _medicao(client_admin, mid)["envio_planilha"]["pacote"] is False
    r = _pacote(client_admin, mid)
    assert r.status_code == 422 and "MT-PAR" in r.json()["detail"]


def test_quem_so_consulta_nao_baixa_o_pacote(portal):
    from app import auth
    cl, cid, _ = portal
    mid = _planilha(cl, cid)
    conn = db.get_conn()
    auth.criar_usuario(conn, "D", "dir@lotufo.com", "senha-forte-123", "diretoria")
    conn.close()
    r = cl.post("/api/auth/login", json={"email": "dir@lotufo.com", "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    assert _pacote(cl, mid).status_code == 403


def test_nova_medicao_sabe_quanto_o_email_leva(client_admin):
    """A tela avisa ao anexar; no orgao pelo portal nao ha' e-mail, e na obra em que a carta e' a da nota (MT-PAR) a planilha
    nao sai neste passo."""
    def limite(cid):
        return client_admin.get(f"/api/contratos/{cid}/planilhas/sugestao").json()["limite_do_email"]
    sinfra = _aplicar(None)
    assert limite(sinfra) == 25 * 1024 * 1024
    assert limite(_linha("SELECT id FROM contratos WHERE nome_curto='Obra MTPAR'")["id"]) is None
    _aplicar("portal")
    assert limite(sinfra) is None

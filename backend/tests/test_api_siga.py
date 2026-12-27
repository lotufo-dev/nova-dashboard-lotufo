"""Rotas do monitor do SIGA (issue #327): token de servico no POST e na lista do robo, sessao na leitura da tela.

Processos e pessoas sao ficticios (repositorio publico)."""
import datetime
import subprocess
from types import SimpleNamespace

import pytest

from app import auth, db, permissoes, siga, tempo
from tests.test_api_protocolos import LINK_SIGA, _enviado, api  # noqa: F401  (a fixture `api` vem de la')

# Gera PDF (a carta, por protocolo.criar) com a fonte da producao (Arial no Windows): a CI roda este modulo nos dois
# jobs (marcador pdf).
pytestmark = pytest.mark.pdf

TOKEN = "token-de-teste-do-siga-0123456789"
UTC = datetime.timezone.utc
NOMES_FICTICIOS = {"Fulano", "Beltrano", "Sicrana", ""}

CORPO = {
    "lido_em": "2026-10-28T11:00:00-04:00",
    "processos": [
        {"codigo": "ABC123", "numero": "sinfra-pro-2026/00001", "nome": "Processo Alfa",
         "situacao": "2º Volume - Aguardando Andamento [COFIN, [X]]",
         "movimentacoes": [
             {"data": "01/10/2026 08:10:00", "evento": "Cadastro", "cad_lotacao": "PROTOC/ORGAO",
              "cad_pessoa": "Beltrano", "at_lotacao": "PROTOC/ORGAO", "at_pessoa": "Beltrano"},
             {"data": "19/10/2026 10:00:00", "evento": "Recebimento", "cad_lotacao": "PROTOC/ORGAO",
              "cad_pessoa": "Beltrano", "at_lotacao": "COFIN/ORGAO", "at_pessoa": "Fulano"}]},
        {"codigo": None, "numero": "ORGAO-PRO-2026/00011", "nome": "Processo Beta",
         "situacao": "1º Volume - Caixa de Entrada [GABIN, [X]]",
         "movimentacoes": [
             {"data": "20/10/2026 08:00:00", "evento": "Transferência", "cad_lotacao": "PROTOC/ORGAO",
              "cad_pessoa": "Sicrana", "at_lotacao": "GABIN/ORGAO", "at_pessoa": ""}]},
    ],
}


@pytest.fixture(autouse=True)
def relogio(monkeypatch):
    """Agora = 28/10/2026, 12h em Cuiaba, logo depois da leitura dos testes."""
    monkeypatch.setattr(tempo, "agora_utc", lambda: datetime.datetime(2026, 10, 28, 16, 0, tzinfo=UTC))


@pytest.fixture
def com_token(tmp_path, monkeypatch):
    arquivo = tmp_path / "siga-token.txt"
    arquivo.write_text(TOKEN + "\n", encoding="utf-8")
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(arquivo))


def _robo(token=TOKEN):
    return {"Authorization": f"Bearer {token}"}


def _conta_movimentacoes():
    conn = db.get_conn()
    try:
        return conn.execute("SELECT COUNT(*) FROM siga_movimentacoes").fetchone()[0]
    finally:
        conn.close()


def test_fixtures_so_tem_nomes_ficticios():
    pessoas = {m[k] for p in CORPO["processos"] for m in p["movimentacoes"] for k in ("cad_pessoa", "at_pessoa")}
    assert pessoas <= NOMES_FICTICIOS


def test_post_grava_e_repetir_nao_cria_nada(client, com_token):
    r = client.post("/api/siga/leituras", json=CORPO, headers=_robo())
    assert r.status_code == 200, r.text
    assert r.json() == {"gravados": 2, "novas_movimentacoes": 3}
    r = client.post("/api/siga/leituras", json=CORPO, headers=_robo())
    assert r.json() == {"gravados": 2, "novas_movimentacoes": 0}
    assert _conta_movimentacoes() == 3


@pytest.mark.parametrize("cabecalho", [{}, {"Authorization": "Bearer errado"}, {"Authorization": TOKEN},
                                       {"Authorization": "Basic " + TOKEN}])
def test_post_sem_token_ou_com_token_errado_e_401(client, com_token, cabecalho):
    r = client.post("/api/siga/leituras", json=CORPO, headers=cabecalho)
    assert r.status_code == 401
    assert r.json()["detail"] == "Token do monitor do SIGA inválido ou ausente"
    assert _conta_movimentacoes() == 0


def test_sem_a_variavel_os_endpoints_do_robo_respondem_503(client, monkeypatch):
    monkeypatch.delenv("DASH_SIGA_TOKEN_ARQUIVO", raising=False)
    for r in (client.post("/api/siga/leituras", json=CORPO, headers=_robo()),
              client.get("/api/siga/processos", headers=_robo())):
        assert r.status_code == 503 and r.json()["detail"] == "Monitor do SIGA não configurado"


def test_arquivo_do_token_ausente_ou_vazio_e_503(client, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(tmp_path / "nao-existe.txt"))
    assert client.get("/api/siga/processos", headers=_robo()).status_code == 503
    vazio = tmp_path / "vazio.txt"
    vazio.write_text("  \n", encoding="utf-8")
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(vazio))
    r = client.get("/api/siga/processos", headers={"Authorization": "Bearer "})
    assert r.status_code == 503


def test_post_sem_codigo_e_sem_numero_e_422_em_portugues(client, com_token):
    corpo = {"lido_em": CORPO["lido_em"], "processos": [{"codigo": None, "numero": None, "nome": "x",
                                                         "situacao": None, "movimentacoes": []}]}
    r = client.post("/api/siga/leituras", json=corpo, headers=_robo())
    assert r.status_code == 422 and r.json()["detail"] == "Processo sem o código ou o número do SIGA"


@pytest.mark.parametrize("conteudo,codificacao", [(TOKEN, "utf-8-sig"), (TOKEN + "\r\n", "utf-8-sig")])
def test_arquivo_do_token_com_bom_vale(client, tmp_path, monkeypatch, conteudo, codificacao):
    # Set-Content -Encoding UTF8 do PowerShell 5.1 grava com BOM
    arquivo = tmp_path / "siga-token.txt"
    arquivo.write_bytes(conteudo.encode(codificacao))
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(arquivo))
    assert client.get("/api/siga/processos", headers=_robo()).status_code == 200


def test_arquivo_do_token_em_utf16_e_503_e_nao_500(client, tmp_path, monkeypatch):
    # o `>` do PowerShell 5.1 grava UTF-16
    arquivo = tmp_path / "siga-token.txt"
    arquivo.write_bytes(TOKEN.encode("utf-16"))
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(arquivo))
    r = client.get("/api/siga/processos", headers=_robo())
    assert r.status_code == 503 and r.json()["detail"] == "Monitor do SIGA não configurado"


def test_data_da_movimentacao_com_espaco_no_fim_e_aceita(client, com_token):
    corpo = {"lido_em": CORPO["lido_em"], "processos": [{**CORPO["processos"][0], "movimentacoes": [
        {**CORPO["processos"][0]["movimentacoes"][0], "data": "01/10/2026 08:10:00 "}]}]}
    r = client.post("/api/siga/leituras", json=corpo, headers=_robo())
    assert r.status_code == 200, r.text
    assert r.json()["novas_movimentacoes"] == 1


def test_post_sem_fuso_no_lido_em_e_422(client, com_token):
    r = client.post("/api/siga/leituras", json={**CORPO, "lido_em": "2026-10-28T11:00:00"}, headers=_robo())
    assert r.status_code == 422


def test_post_com_leitura_no_futuro_e_422(client, com_token):
    r = client.post("/api/siga/leituras", json={**CORPO, "lido_em": "2026-10-28T13:00:00-04:00"}, headers=_robo())
    assert r.status_code == 422 and "no futuro" in r.json()["detail"]


def test_get_processos_com_token_devolve_os_recebidos(client, com_token):
    client.post("/api/siga/leituras", json=CORPO, headers=_robo())
    r = client.get("/api/siga/processos", headers=_robo())
    assert r.status_code == 200
    assert r.json() == [{"codigo": "ABC123", "numero": "sinfra-pro-2026/00001", "nome": "Processo Alfa"},
                        {"codigo": None, "numero": "ORGAO-PRO-2026/00011", "nome": "Processo Beta"}]
    assert client.get("/api/siga/processos", headers=_robo("errado")).status_code == 401


def test_rotas_do_robo_nao_aceitam_a_sessao(client_admin, com_token):
    assert client_admin.get("/api/siga/processos").status_code == 401
    assert client_admin.post("/api/siga/leituras", json=CORPO).status_code == 401


def test_get_siga_sem_sessao_e_401(client):
    assert client.get("/api/siga").status_code == 401


def test_get_siga_logado_traz_derivacoes_e_vinculo(client_admin, com_token, monkeypatch):
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, "Engenharia", "engenharia@exemplo.com.br", "senha-forte-123", "engenharia")
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (7, 'SINFRA', 'IC 1/2026', 'Obra', 100, 'Obra Alfa')")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (31, 7, 3, 'execucao', '2026-09', 'protocolada')")
    pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                       "VALUES (7, 'unico', 'execucao', ?, 'enviado', 'SINFRA-PRO-2026/00001')", (uid,)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 31)", (pid,))
    conn.commit(); conn.close()
    assert client_admin.post("/api/siga/leituras", json=CORPO, headers=_robo()).status_code == 200
    # quarta-feira, 28/10/2026, 11h10 em Cuiaba
    monkeypatch.setattr(tempo, "agora_utc", lambda: datetime.datetime(2026, 10, 28, 15, 10, tzinfo=UTC))
    r = client_admin.get("/api/siga")
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert corpo["lido_em"] == "2026-10-28T15:00:00+00:00" and corpo["atrasado"] is False
    alfa, beta = corpo["processos"]
    assert (alfa["setor"], alfa["com_quem"], alfa["dias_uteis"], alfa["caixa_entrada"]) == ("COFIN", "Fulano", 7,
                                                                                            False)
    assert (alfa["medicao_id"], alfa["protocolo_id"], alfa["contrato_id"]) == (31, pid, 7)
    assert alfa["medicao_titulo"] == "3ª Medição" and alfa["obra"] == "Obra Alfa"
    assert alfa["movimentacoes"][0]["data"] == "2026-10-19T10:00:00-04:00"
    assert alfa["desde"] == "2026-10-19T10:00:00-04:00"
    assert beta["medicao_id"] is None and beta["caixa_entrada"] is True


def test_link_gravado_na_etapa_4_aparece_na_lista_do_robo(api, com_token):
    # issue #328: o robo passa a acompanhar o processo sem ninguem editar arquivo no servidor
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    assert cl.get("/api/siga/processos", headers=_robo()).json() == []
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "MTPAR-PRO-2026/00001", "link_siga": LINK_SIGA})
    assert r.status_code == 200, r.text
    assert cl.get("/api/siga/processos", headers=_robo()).json() == [
        {"codigo": "AbCdEf1234", "numero": "MTPAR-PRO-2026/00001", "nome": "23ª Medição - Obra MTPAR"}]
    # a leitura seguinte do robo cai no mesmo processo (mesmo codigo) e o painel o mostra ligado ao protocolo e a' medicao
    cl.post("/api/siga/leituras", json={"lido_em": CORPO["lido_em"], "processos": [
        {"codigo": "AbCdEf1234", "numero": None, "nome": "Alfa", "situacao": None, "movimentacoes": []}]}, headers=_robo())
    alfa = cl.get("/api/siga").json()["processos"][0]
    assert (alfa["protocolo_id"], alfa["medicao_id"], alfa["nome"]) == (pid, mid, "23ª Medição - Obra MTPAR")


def test_get_siga_traz_o_link_so_com_codigo_e_modelo_configurado(client_admin, com_token, monkeypatch):
    assert client_admin.post("/api/siga/leituras", json=CORPO, headers=_robo()).status_code == 200
    monkeypatch.delenv("DASH_SIGA_LINK_MODELO", raising=False)
    sem_modelo = client_admin.get("/api/siga").json()["processos"]
    assert [p["link"] for p in sem_modelo] == [None, None]
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")
    alfa, beta = client_admin.get("/api/siga").json()["processos"]
    assert alfa["link"] == "https://siga.exemplo.com.br/acompanhar?n=ABC123"
    assert beta["link"] is None   # sem codigo, sem link
    # modelo fora de https ou sem o {codigo} nao vira link
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "http://siga.exemplo.com.br/acompanhar?n={codigo}")
    assert client_admin.get("/api/siga").json()["processos"][0]["link"] is None
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar")
    assert client_admin.get("/api/siga").json()["processos"][0]["link"] is None


# --- link colado na tela SIGA (issue #339) -----------------------------------------------------------------

def _diretoria(cl):
    conn = db.get_conn()
    auth.criar_usuario(conn, "Diretoria", "diretoria@exemplo.com.br", "senha-forte-123", "diretoria")
    conn.commit(); conn.close()
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": "diretoria@exemplo.com.br", "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_colar_link_na_tela_siga_grava_com_obra_e_aparece_para_o_robo_e_na_tela(api, com_token):
    # issue #663: sem campo Nome; o nome e' montado pelo sistema, "<obra> · <categoria no singular> <complemento>"
    cl, cid, _mid = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "aditivos", "contrato_id": cid,
                                                     "complemento": " de prazo ", "numero": "MTPAR-PRO-2026/ 00009"})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    # o contrato com o robo nao muda de formato: codigo, numero e nome
    assert cl.get("/api/siga/processos", headers=_robo()).json() == [
        {"codigo": "AbCdEf1234", "numero": "MTPAR-PRO-2026/00009", "nome": "Obra MTPAR · Aditivo de prazo"}]
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["id"], p["categoria"], p["complemento"], p["o_que_e"]) == (pid, "aditivos", "de prazo", "Aditivo de prazo")
    assert (p["contrato_id"], p["obra"], p["medicao_id"]) == (cid, "Obra MTPAR", None)
    assert p["link"] == LINK_SIGA and p["situacao"] is None and p["movimentacoes"] == []
    c = db.get_conn()
    reg = c.execute("SELECT entidade, entidade_id, depois FROM audit_log WHERE acao='protocolo.siga' "
                    "ORDER BY id DESC LIMIT 1").fetchone()
    c.close()
    assert (reg["entidade"], int(reg["entidade_id"])) == ("siga_processo", pid)
    assert "AbCdEf1234" in reg["depois"] and "aditivos" in reg["depois"]


def test_colar_so_o_codigo_em_outros_sem_obra_vale(api, com_token):
    cl, _cid, _mid = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": "AbCdEf1234", "categoria": "outros"})
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["codigo"], p["categoria"], p["complemento"], p["contrato_id"], p["obra"], p["numero"]) == (
        "AbCdEf1234", "outros", None, None, None, None)


def test_processo_criado_em_medicoes_fica_ligado_a_medicao_com_o_titulo_dela(api, com_token):
    cl, cid, mid = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "medicoes", "contrato_id": cid,
                                                     "medicao_id": mid})
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["categoria"], p["medicao_id"], p["protocolo_id"], p["o_que_e"]) == ("medicoes", mid, None, "23ª Medição")
    assert cl.get("/api/siga/processos", headers=_robo()).json()[0]["nome"] == "Obra MTPAR · 23ª Medição"


@pytest.mark.parametrize("corpo,detalhe", [
    ({"link": LINK_SIGA, "categoria": "contratos"}, "Escolha a categoria do processo"),
    ({"link": LINK_SIGA, "categoria": "aditivos"}, "Escolha a obra do processo"),
    ({"link": LINK_SIGA, "categoria": "indenizatorios"}, "Escolha a obra do processo"),
    ({"link": LINK_SIGA, "categoria": "medicoes", "contrato_id": "OBRA"}, "Escolha a medição do processo"),
    ({"link": LINK_SIGA, "categoria": "medicoes", "contrato_id": "OBRA", "medicao_id": 9999},
     "Medição não encontrada nesta obra"),
    ({"link": LINK_SIGA, "categoria": "aditivos", "contrato_id": "OBRA", "medicao_id": "MEDICAO"},
     "Medição só entra na categoria Medições"),
    ({"link": "https://siga.exemplo.com.br.evil.example/acompanhar?n=AbCdEf1234", "categoria": "outros"},
     "Link do SIGA inválido: cole o link que o órgão mandou"),
    ({"link": "", "categoria": "outros"}, "Link do SIGA inválido: cole o link que o órgão mandou"),
    ({"link": LINK_SIGA, "categoria": "outros", "contrato_id": 9999}, "Obra não encontrada"),
])
def test_formulario_invalido_e_422_em_portugues_e_nada_grava(api, com_token, corpo, detalhe):
    cl, cid, mid = api
    corpo = {k: {"OBRA": cid, "MEDICAO": mid}.get(v, v) if isinstance(v, str) else v for k, v in corpo.items()}
    r = cl.post("/api/siga/processos-avulsos", json=corpo)
    assert r.status_code == 422 and r.json()["detail"] == detalhe
    assert cl.get("/api/siga/processos", headers=_robo()).json() == []


def test_formulario_sem_categoria_e_422(api, com_token):
    cl, _cid, _mid = api
    assert cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "nome": "X"}).status_code == 422
    assert cl.get("/api/siga/processos", headers=_robo()).json() == []


def test_codigo_ja_acompanhado_e_409_com_o_nome_e_o_id_existentes(api, com_token):
    cl, cid, _mid = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "aditivos", "contrato_id": cid,
                                                     "complemento": "de prazo"})
    assert r.status_code == 200
    pid = r.json()["id"]
    r = cl.post("/api/siga/processos-avulsos", json={"link": "AbCdEf1234", "categoria": "outros"})
    assert r.status_code == 409
    # com o id do existente: a janela leva a ele ("Abrir o processo")
    assert r.json()["detail"] == {"mensagem": "Este processo do SIGA já está sendo acompanhado: "
                                              "Obra MTPAR · Aditivo de prazo", "id": pid}
    assert [p["nome"] for p in cl.get("/api/siga/processos", headers=_robo()).json()] == ["Obra MTPAR · Aditivo de prazo"]


def test_processo_que_o_robo_mandou_so_pelo_numero_ganha_codigo_categoria_e_obra(api, com_token):
    cl, cid, _mid = api
    cl.post("/api/siga/leituras", json={"lido_em": CORPO["lido_em"], "processos": [
        {"codigo": None, "numero": "MTPAR-PRO-2026/00009", "nome": "Nome do robô", "situacao": None,
         "movimentacoes": []}]}, headers=_robo())
    assert cl.get("/api/siga").json()["processos"][0]["categoria"] == "outros"
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "indenizatorios",
                                                     "contrato_id": cid, "numero": "MTPAR-PRO-2026/00009"})
    assert r.status_code == 200, r.text
    assert cl.get("/api/siga/processos", headers=_robo()).json() == [
        {"codigo": "AbCdEf1234", "numero": "MTPAR-PRO-2026/00009", "nome": "Obra MTPAR · Indenizatório"}]
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["contrato_id"], p["categoria"], p["o_que_e"]) == (cid, "indenizatorios", "Indenizatório")


def test_processo_ja_ligado_a_medicao_nao_e_reescrito_pela_tela_siga(api, com_token):
    # o robo mandou so' o numero igual ao "Nº do protocolo no órgão": a linha ficou ligada ao protocolo e a' medicao
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    assert cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "MTPAR-PRO-2026/00001"}).status_code == 200
    cl.post("/api/siga/leituras", json={"lido_em": CORPO["lido_em"], "processos": [
        {"codigo": None, "numero": "MTPAR-PRO-2026/00001", "nome": "Nome do robô", "situacao": None,
         "movimentacoes": []}]}, headers=_robo())
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["protocolo_id"], p["medicao_id"], p["categoria"], p["o_que_e"]) == (pid, mid, "medicoes", "23ª Medição")
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "outros",
                                                     "numero": "MTPAR-PRO-2026/00001"})
    assert r.status_code == 422
    assert r.json()["detail"] == "Este processo do SIGA já está ligado a outro protocolo ou a outra medição"
    assert cl.get("/api/siga/processos", headers=_robo()).json() == [
        {"codigo": None, "numero": "MTPAR-PRO-2026/00001", "nome": "Nome do robô"}]
    # ligado a protocolo enviado pelo sistema: a categoria e' Medicoes e nao se corrige pela tela
    r = cl.post(f"/api/siga/processos/{p['id']}/classificacao", json={"categoria": "aditivos", "contrato_id": cid})
    assert r.status_code == 422
    assert r.json()["detail"] == "Este processo está ligado a um protocolo enviado pelo sistema: a categoria dele é Medições"


def test_contrato_id_fora_do_inteiro_e_422_e_nao_500(api, com_token):
    cl, _cid, _mid = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "outros", "contrato_id": 2 ** 70})
    assert r.status_code == 422


def test_diretoria_nao_cola_link_nem_corrige_a_categoria_na_tela_siga(api, com_token):
    cl, _cid, _mid = api
    pid = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "outros"}).json()["id"]
    _diretoria(cl)
    assert cl.get("/api/siga").status_code == 200
    r = cl.post("/api/siga/processos-avulsos", json={"link": "XyZ98765", "categoria": "outros"})
    assert r.status_code == 403
    r = cl.post(f"/api/siga/processos/{pid}/classificacao", json={"categoria": "outros", "complemento": "X"})
    assert r.status_code == 403
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["codigo"], p["complemento"]) == ("AbCdEf1234", None)


# --- corrigir categoria, obra e complemento na pagina do historico (issue #663) ----------------------------

def test_trocar_a_categoria_de_um_processo_existente_grava_e_registra_na_auditoria(api, com_token):
    cl, cid, mid = api
    cl.post("/api/siga/leituras", json={"lido_em": CORPO["lido_em"], "processos": [
        {"codigo": None, "numero": "MTPAR-PRO-2026/00009", "nome": "Nome do robô", "situacao": None,
         "movimentacoes": []}]}, headers=_robo())
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["categoria"], p["obra"]) == ("outros", None)
    r = cl.post(f"/api/siga/processos/{p['id']}/classificacao",
                json={"categoria": "aditivos", "contrato_id": cid, "complemento": "de valor"})
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["categoria"], p["obra"], p["complemento"], p["o_que_e"]) == ("aditivos", "Obra MTPAR", "de valor",
                                                                           "Aditivo de valor")
    # passa a Medicoes ligando a' medicao da obra: e' assim que o processo antigo encerra quando a medicao e' recebida
    r = cl.post(f"/api/siga/processos/{p['id']}/classificacao",
                json={"categoria": "medicoes", "contrato_id": cid, "medicao_id": mid})
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["categoria"], p["medicao_id"], p["o_que_e"], p["encerrado"]) == ("medicoes", mid, "23ª Medição", None)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='recebida' WHERE id=?", (mid,)); c.commit()
    regs = c.execute("SELECT usuario_id, entidade, entidade_id, antes, depois FROM audit_log "
                     "WHERE acao='siga.classificacao' ORDER BY id").fetchall()
    c.close()
    assert cl.get("/api/siga").json()["processos"][0]["encerrado"] == "recebida"
    assert len(regs) == 2 and all(r["usuario_id"] is not None and r["entidade"] == "siga_processo" for r in regs)
    assert '"categoria": "outros"' in regs[0]["antes"] and '"categoria": "aditivos"' in regs[0]["depois"]
    assert '"categoria": "medicoes"' in regs[1]["depois"]
    # o robo continua recebendo codigo, numero e nome; o encerrado sai da lista
    assert cl.get("/api/siga/processos", headers=_robo()).json() == []


def test_classificacao_invalida_ou_de_processo_que_nao_existe(api, com_token):
    cl, cid, _mid = api
    pid = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "outros"}).json()["id"]
    r = cl.post(f"/api/siga/processos/{pid}/classificacao", json={"categoria": "aditivos"})
    assert r.status_code == 422 and r.json()["detail"] == "Escolha a obra do processo"
    r = cl.post(f"/api/siga/processos/{pid}/classificacao", json={"categoria": "medicoes", "contrato_id": cid})
    assert r.status_code == 422 and r.json()["detail"] == "Escolha a medição do processo"
    r = cl.post("/api/siga/processos/9999/classificacao", json={"categoria": "outros"})
    assert r.status_code == 404 and r.json()["detail"] == "Processo do SIGA não encontrado"
    # id acima de int64 e' recusado na entrada (422), antes de chegar ao banco
    assert cl.post(f"/api/siga/processos/{2 ** 70}/classificacao", json={"categoria": "outros"}).status_code == 422


# --- botao de atualizar e rodadas do robo (issue #342) -----------------------------------------------------

TAREFA = "Robo SIGA de teste"
SEM_INICIO = "O robô não começou. O usuário dele pode estar desconectado do servidor."


@pytest.fixture
def schtasks(monkeypatch):
    """`DASH_SIGA_TAREFA` definida e o `schtasks` trocado por um duble: sucesso, erro ou prazo estourado."""
    monkeypatch.setenv("DASH_SIGA_TAREFA", TAREFA)
    chamadas, resposta = [], {"codigo": 0, "saida": b"", "erro": b"", "estoura": False}

    def run(args, **kw):
        chamadas.append((args, kw))
        if resposta["estoura"]:
            raise subprocess.TimeoutExpired(args, kw.get("timeout"))
        return subprocess.CompletedProcess(args, resposta["codigo"], resposta["saida"], resposta["erro"])

    monkeypatch.setattr(siga.subprocess, "run", run)
    return SimpleNamespace(chamadas=chamadas, resposta=resposta)


@pytest.fixture
def relogio_movel(monkeypatch):
    """Comeca as 12h de Cuiaba de 28/10/2026 (16h UTC) e anda quando o teste manda."""
    agora = [datetime.datetime(2026, 10, 28, 16, 0, tzinfo=UTC)]
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora[0])

    def andar(minutos, segundos=0):
        agora[0] += datetime.timedelta(minutes=minutos, seconds=segundos)
    return andar


def _com_processos(cl):
    """Os dois processos do CORPO (Alfa e Beta), recebidos pelo robo. -> os ids."""
    assert cl.post("/api/siga/leituras", json=CORPO, headers=_robo()).status_code == 200
    return [p["id"] for p in cl.get("/api/siga").json()["processos"]]


def _robo_painel(cl):
    return cl.get("/api/siga").json()["robo"]


def _rodada(cl):
    r = cl.post("/api/siga/rodadas", headers=_robo())
    assert r.status_code == 200, r.text
    return r.json()


def _fim(cl, rodada_id, nao_lidos=()):
    return cl.post(f"/api/siga/rodadas/{rodada_id}/fim", json={"nao_lidos": list(nao_lidos)}, headers=_robo())


def _conta_rodadas():
    conn = db.get_conn()
    try:
        return conn.execute("SELECT COUNT(*) FROM siga_rodadas").fetchone()[0]
    finally:
        conn.close()


def test_atualizar_processo_grava_o_pedido_roda_o_schtasks_e_o_painel_mostra_na_fila(client_admin, com_token,
                                                                                    schtasks):
    alfa, _beta = _com_processos(client_admin)
    r = client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    assert r.status_code == 200, r.text
    pedido = r.json()
    assert (pedido["processo_id"], pedido["novo"], pedido["disparado"], pedido["erro_disparo"]) == (alfa, True, True,
                                                                                                   None)
    ((args, kw),) = schtasks.chamadas
    assert args[1:] == ["/Run", "/TN", TAREFA] and kw["timeout"] == 15 and not kw.get("shell")
    painel = client_admin.get("/api/siga").json()
    assert painel["pode_atualizar"] is True
    assert painel["robo"]["estado"] == "na_fila" and painel["robo"]["rodada"] is None
    assert painel["robo"]["pedidos"] == [{"id": pedido["id"], "processo_id": alfa, "usuario": "Admin",
                                          "pedido_em": "2026-10-28T16:00:00+00:00", "travado": False}]


def test_atualizar_todos_e_segundo_clique_igual_devolve_o_mesmo_pedido(client_admin, com_token, schtasks):
    _com_processos(client_admin)
    um = client_admin.post("/api/siga/atualizar", json={}).json()
    dois = client_admin.post("/api/siga/atualizar", json={}).json()
    assert um["processo_id"] is None and um["novo"] is True
    assert dois["id"] == um["id"] and dois["novo"] is False
    assert [p["processo_id"] for p in _robo_painel(client_admin)["pedidos"]] == [None]


def test_atualizar_processo_que_nao_existe_e_422(client_admin, com_token, schtasks):
    r = client_admin.post("/api/siga/atualizar", json={"processo_id": 999})
    assert r.status_code == 422 and r.json()["detail"] == "Processo do SIGA não encontrado"
    assert client_admin.post("/api/siga/atualizar", json={"processo_id": 2 ** 70}).status_code == 422
    assert schtasks.chamadas == []


def test_com_rodada_em_andamento_o_clique_grava_o_pedido_e_nao_roda_o_schtasks(client_admin, com_token, schtasks):
    alfa, _beta = _com_processos(client_admin)
    assert _rodada(client_admin)["tipo"] == "automatica"
    r = client_admin.post("/api/siga/atualizar", json={"processo_id": alfa}).json()
    assert (r["disparado"], r["erro_disparo"]) == (False, None) and schtasks.chamadas == []
    robo = _robo_painel(client_admin)
    assert robo["estado"] == "lendo" and [p["id"] for p in robo["pedidos"]] == [r["id"]]
    assert robo["rodada"]["tipo"] == "automatica" and robo["rodada"]["processos"] == [alfa, _beta]


@pytest.mark.parametrize("resposta,motivo", [
    ({"codigo": 1, "erro": "ERRO: acesso negado.\r\n".encode()}, "ERRO: acesso negado."),
    ({"estoura": True}, "sem resposta em 15 segundos"),
])
def test_windows_recusou_traz_erro_disparo_e_o_aviso_no_painel(client_admin, com_token, schtasks, resposta, motivo):
    alfa, _beta = _com_processos(client_admin)
    schtasks.resposta.update(resposta)
    r = client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    assert r.status_code == 200, r.text
    assert (r.json()["disparado"], r.json()["erro_disparo"]) == (False, motivo)
    assert {"tipo": "disparo", "processo_id": None,
            "texto": f"O Windows não iniciou o robô: {motivo}"} in _robo_painel(client_admin)["avisos"]


def test_sem_a_tarefa_o_clique_e_503_e_o_painel_nao_pode_atualizar(client_admin, com_token, schtasks, monkeypatch):
    monkeypatch.delenv("DASH_SIGA_TAREFA")
    alfa, _beta = _com_processos(client_admin)
    r = client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    assert r.status_code == 503 and r.json()["detail"] == "Atualizar pelo SIGA não está disponível neste servidor"
    painel = client_admin.get("/api/siga").json()
    assert painel["pode_atualizar"] is False and painel["robo"]["pedidos"] == [] and schtasks.chamadas == []


def test_rodadas_escolhe_o_que_ler(client_admin, com_token, schtasks, relogio_movel):
    _alfa, beta = _com_processos(client_admin)
    r = _rodada(client_admin)                      # nunca houve rodada completa: todos, automatica
    assert r["tipo"] == "automatica" and [p["nome"] for p in r["processos"]] == ["Processo Alfa", "Processo Beta"]
    assert _fim(client_admin, r["rodada_id"]).json() == {"rodada_id": r["rodada_id"]}
    relogio_movel(2)
    assert _rodada(client_admin) == {"rodada_id": None, "tipo": None, "processos": []}    # nada a ler
    assert _conta_rodadas() == 1
    client_admin.post("/api/siga/atualizar", json={"processo_id": beta})
    r = _rodada(client_admin)                      # pedido de um processo: so' ele
    assert r["tipo"] == "pedido" and r["processos"] == [
        {"codigo": None, "numero": "ORGAO-PRO-2026/00011", "nome": "Processo Beta"}]
    _fim(client_admin, r["rodada_id"])
    relogio_movel(1)
    client_admin.post("/api/siga/atualizar", json={})
    r = _rodada(client_admin)                      # pedido "todos": todos, do tipo pedido
    assert r["tipo"] == "pedido" and len(r["processos"]) == 2
    _fim(client_admin, r["rodada_id"])
    relogio_movel(58, 59)
    assert _rodada(client_admin)["rodada_id"] is None
    relogio_movel(0, 1)                            # 59 minutos depois da ultima completa: todos, automatica (#657)
    r = _rodada(client_admin)
    assert r["tipo"] == "automatica" and len(r["processos"]) == 2


def test_processo_colado_na_tela_vai_na_pergunta_seguinte_do_robo_sem_a_tarefa(client_admin, com_token, relogio_movel):
    # sem `DASH_SIGA_TAREFA` (o robo em outra maquina): o processo novo nao depende de botao nem de disparo
    _com_processos(client_admin)
    _fim(client_admin, _rodada(client_admin)["rodada_id"])
    relogio_movel(2)
    r = client_admin.post("/api/siga/processos-avulsos", json={"link": "AbCdEf1234", "categoria": "outros",
                                                               "complemento": "Pedido de paralisação"})
    assert r.status_code == 200, r.text
    r = client_admin.post("/api/siga/rodadas", json={"so_pedidos": True}, headers=_robo()).json()
    assert r["tipo"] == "pedido" and [p["codigo"] for p in r["processos"]] == ["AbCdEf1234"]
    _fim(client_admin, r["rodada_id"])
    assert _rodada(client_admin)["rodada_id"] is None


def test_rodadas_so_pedidos_atende_o_pedido_e_nao_abre_rodada_automatica(client_admin, com_token, schtasks):
    alfa, _beta = _com_processos(client_admin)
    so_pedidos = {"json": {"so_pedidos": True}, "headers": _robo()}
    r = client_admin.post("/api/siga/rodadas", **so_pedidos)
    assert r.status_code == 200 and r.json() == {"rodada_id": None, "tipo": None, "processos": []}
    assert _conta_rodadas() == 0
    client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    r = client_admin.post("/api/siga/rodadas", **so_pedidos).json()
    assert r["tipo"] == "pedido" and [p["nome"] for p in r["processos"]] == ["Processo Alfa"]
    _fim(client_admin, r["rodada_id"])
    # com so_pedidos falso: a rodada automatica de sempre (sem corpo: test_rodadas_escolhe_o_que_ler)
    r = client_admin.post("/api/siga/rodadas", json={"so_pedidos": False}, headers=_robo()).json()
    assert r["tipo"] == "automatica" and len(r["processos"]) == 2
    _fim(client_admin, r["rodada_id"])
    client_admin.post("/api/siga/atualizar", json={})
    r = client_admin.post("/api/siga/rodadas", **so_pedidos).json()      # pedido "todos": todos, do tipo pedido
    assert r["tipo"] == "pedido" and len(r["processos"]) == 2


def test_comecei_repetido_devolve_a_rodada_aberta_sem_gravar_outra(client_admin, com_token, schtasks):
    _com_processos(client_admin)
    um = _rodada(client_admin)
    assert _rodada(client_admin) == um and _conta_rodadas() == 1


def test_fim_com_nao_lidos_e_falha_aparecem_no_painel(client_admin, com_token, schtasks, relogio_movel):
    alfa, beta = _com_processos(client_admin)
    nao_lido = [{"codigo": None, "numero": "ORGAO-PRO-2026/00011", "motivo": "Processo sem código"}]
    r = _rodada(client_admin)
    assert _fim(client_admin, r["rodada_id"], nao_lido).status_code == 200
    # issue #657: lido ha' 1 hora (a leitura do CORPO e' das 11h), o processo ainda nao mostra "nao lido"
    assert _robo_painel(client_admin)["avisos"] == []
    relogio_movel(61)                              # 13h01: mais de 2 horas uteis sem leitura que deu certo
    r = _rodada(client_admin)
    assert _fim(client_admin, r["rodada_id"], nao_lido).status_code == 200
    assert _robo_painel(client_admin)["avisos"] == [
        {"tipo": "nao_lido", "processo_id": beta, "texto": "não lido às 13:01: Processo sem código"},
        {"tipo": "nao_lidos", "processo_id": None, "texto": "1 de 2 processos não foi lido"}]
    relogio_movel(1)
    client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    r = _rodada(client_admin)
    f = client_admin.post(f"/api/siga/rodadas/{r['rodada_id']}/falha", json={"motivo": "O SIGA não abriu"},
                          headers=_robo())
    assert f.status_code == 200, f.text
    assert _robo_painel(client_admin)["avisos"] == [
        {"tipo": "falha", "processo_id": None, "texto": "A rodada das 13:02 falhou: O SIGA não abriu"}]


def test_rodada_sem_fim_e_pedido_parado_avisam_no_painel(client_admin, com_token, schtasks, relogio_movel):
    alfa, _beta = _com_processos(client_admin)
    _rodada(client_admin)
    relogio_movel(12, 1)
    robo = _robo_painel(client_admin)
    assert robo["estado"] == "parado" and [a["texto"] for a in robo["avisos"]] == ["A rodada das 12:00 não terminou."]
    # a rodada morta nao segura o clique: o servidor dispara de novo
    client_admin.post("/api/siga/atualizar", json={"processo_id": alfa})
    assert len(schtasks.chamadas) == 1
    relogio_movel(2, 1)
    assert [a["texto"] for a in _robo_painel(client_admin)["avisos"]] == [SEM_INICIO,
                                                                         "A rodada das 12:00 não terminou."]


def test_fim_ou_falha_de_rodada_terminada_e_409_e_de_rodada_que_nao_existe_e_404(client_admin, com_token, schtasks):
    _com_processos(client_admin)
    rid = _rodada(client_admin)["rodada_id"]
    assert _fim(client_admin, rid).status_code == 200
    for r in (_fim(client_admin, rid),
              client_admin.post(f"/api/siga/rodadas/{rid}/falha", json={"motivo": "caiu"}, headers=_robo())):
        assert r.status_code == 409 and r.json()["detail"] == "Esta rodada do SIGA já terminou"
    assert _fim(client_admin, 999).status_code == 404
    assert _fim(client_admin, 2 ** 70).status_code == 404


def test_rotas_do_robo_recusam_sem_token(client_admin, com_token, schtasks):
    _com_processos(client_admin)
    rotas = (("/api/siga/rodadas", None), ("/api/siga/rodadas/1/fim", {"nao_lidos": []}),
             ("/api/siga/rodadas/1/falha", {"motivo": "caiu"}))
    for caminho, corpo in rotas:
        for cabecalho in ({}, {"Authorization": "Bearer errado"}):    # a sessao do admin tambem nao vale
            assert client_admin.post(caminho, json=corpo, headers=cabecalho).status_code == 401
    assert _conta_rodadas() == 0


def test_atualizar_recusa_sem_login_e_nega_a_diretoria(api, com_token, schtasks):
    """Issue #829 (decisao do dono de 19/11/2026): a diretoria le o SIGA e nao pede leitura ao robo. Ate' ali o pedido
    bastava ver a tela (#342); agora e' de quem escreve no SIGA, e a tela dela nao mostra o botao."""
    cl, _cid, _mid = api
    alfa, _beta = _com_processos(cl)
    assert cl.get("/api/siga").json()["pode_atualizar"] is True          # o admin, com o robo configurado
    cl.cookies.clear()
    assert cl.post("/api/siga/atualizar", json={"processo_id": alfa}).status_code == 401
    _diretoria(cl)
    for corpo in ({"processo_id": alfa}, {}):
        r = cl.post("/api/siga/atualizar", json=corpo)
        assert r.status_code == 403 and "editar_cadastros" in r.json()["detail"], r.text
    painel = cl.get("/api/siga").json()
    assert painel["pode_atualizar"] is False
    assert painel["robo"]["pedidos"] == [] and schtasks.chamadas == []        # nada gravado, robo nao disparado
    del cl.headers["X-CSRF-Token"]
    assert cl.post("/api/siga/atualizar", json={}).status_code == 403


def test_perfil_sem_ver_siga_nao_le_o_siga(api, com_token, monkeypatch):
    """Issue #829: a leitura do SIGA e' de quem tem `ver_siga`. Nenhum perfil fica sem ela hoje; o perfil sem a
    permissao e' simulado tirando-a da diretoria: 403, sem processo no corpo."""
    cl, _cid, _mid = api
    _com_processos(cl)
    _diretoria(cl)
    monkeypatch.setitem(permissoes.PERFIS, "diretoria", permissoes.PERFIS["diretoria"] - {permissoes.VER_SIGA})
    r = cl.get("/api/siga")
    assert r.status_code == 403 and "ver_siga" in r.json()["detail"] and "processos" not in r.json()


def _medicao_no_pagamento_com_processo_vivo(cid):
    """Medicao protocolada (passo Pagamento) na competencia 09/2026, com um processo do SIGA lido e parado no setor."""
    conn = db.get_conn()
    mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                       "VALUES (?, 41, 'execucao', '2026-09', 'protocolada', 12345)", (cid,)).lastrowid
    pid = conn.execute("INSERT INTO siga_processos (codigo, medicao_id, categoria) VALUES ('PoS853', ?, 'medicoes')",
                       (mid,)).lastrowid
    conn.execute("INSERT INTO siga_leituras (processo_id, lido_em, situacao) VALUES "
                 "(?, '2026-10-28 11:00:00', '1º Volume - Aguardando Andamento [COFIN, [X]]')", (pid,))
    conn.execute("INSERT INTO siga_movimentacoes (processo_id, data, evento, at_lotacao) "
                 "VALUES (?, '2026-10-19 10:00:00', 'Transferência', 'COFIN/ORGAO')", (pid,))
    conn.commit(); conn.close()
    return mid


def _sem_siga_nos_passos(corpo):
    """A resposta com o `siga` de todo passo do quadro anulado (o quadro de `resumo` e as linhas do de `fila`)."""
    linhas = corpo["quadro"] if corpo["quadro"] and "passos" in corpo["quadro"][0] else \
        [x for g in corpo["quadro"] for x in g["linhas"]]
    for x in linhas:
        for p in x["passos"]:
            p["siga"] = None
    return corpo


def test_posicao_do_siga_no_quadro_das_medicoes_so_para_quem_tem_ver_siga(api, monkeypatch):
    """Issue #853: a posicao do processo no SIGA (setor e tempo), no quadro de `/api/medicoes/resumo` e de
    `/api/medicoes/fila`, e' leitura do SIGA e segue `ver_siga`. Com a permissao, o passo traz o setor; sem ela (a
    diretoria sem `ver_siga`, simulada), o `siga` de todo passo vem nulo e o resto da resposta e' o mesmo, ao campo.
    `/api/medicoes/andamento` nao traz posicao do SIGA e nao muda."""
    cl, cid, _mid = api
    mid = _medicao_no_pagamento_com_processo_vivo(cid)
    _diretoria(cl)
    rotas = ("/api/medicoes/resumo?mes=2026-09", "/api/medicoes/fila?mes=2026-09", "/api/medicoes/andamento")
    com = {r: cl.get(r).json() for r in rotas}
    # a medicao nova divide a linha da obra com a do fixture (no Envio da nota): o Pagamento mostra o processo dela
    [linha] = [x for x in com[rotas[0]]["quadro"] if mid in {m["id"] for m in x["medicoes"]}]
    assert {p["numero"]: p["siga"]["setor"] for p in linha["passos"] if p["siga"]} == {6: "COFIN"}
    [linha] = [x for g in com[rotas[1]]["quadro"] for x in g["linhas"] if mid in {m["id"] for m in x["medicoes"]}]
    assert {p["numero"]: p["siga"]["setor"] for p in linha["passos"] if p["siga"]} == {6: "COFIN"}
    assert "siga" not in str(com[rotas[2]])

    monkeypatch.setitem(permissoes.PERFIS, "diretoria", permissoes.PERFIS["diretoria"] - {permissoes.VER_SIGA})
    sem = {r: cl.get(r) for r in rotas}
    assert all(r.status_code == 200 for r in sem.values())
    sem = {r: x.json() for r, x in sem.items()}
    assert "COFIN" not in str(sem[rotas[0]]) and "COFIN" not in str(sem[rotas[1]])
    assert sem[rotas[0]] == _sem_siga_nos_passos(com[rotas[0]])
    assert sem[rotas[1]] == _sem_siga_nos_passos(com[rotas[1]])
    assert sem[rotas[2]] == com[rotas[2]]


def test_diretoria_le_o_siga_e_toda_rota_que_grava_nega_ela(api, com_token, schtasks):
    """Issue #829: a diretoria abre a tela (200, com os processos) e cada rota de escrita do SIGA pela tela responde 403,
    sem gravar nada: colar link, corrigir a categoria, ligar o link a' medicao e pedir leitura."""
    cl, _cid, mid = api
    alfa, _beta = _com_processos(cl)
    antes = cl.get("/api/siga").json()["processos"]
    _diretoria(cl)
    r = cl.get("/api/siga")
    assert r.status_code == 200 and r.json()["processos"] == antes
    escritas = (("/api/siga/processos-avulsos", {"link": "XyZ98765", "categoria": "outros"}),
                (f"/api/siga/processos/{alfa}/classificacao", {"categoria": "outros", "complemento": "X"}),
                (f"/api/siga/medicoes/{mid}/link", {"link": "XyZ98765"}),
                ("/api/siga/atualizar", {"processo_id": alfa}))
    for caminho, corpo in escritas:
        r = cl.post(caminho, json=corpo)
        assert r.status_code == 403, (caminho, r.text)
    depois = cl.get("/api/siga").json()
    assert depois["processos"] == antes and depois["robo"]["pedidos"] == []


# --- processo encerrado (issue #657) ----------------------------------------------------------------------

def _medicao_ligada_ao_alfa(estado):
    """Contrato, medicao e protocolo enviado com o numero do Processo Alfa do CORPO (o robo liga pelo numero igual)."""
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, "Engenharia", "engenharia@exemplo.com.br", "senha-forte-123", "engenharia")
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (7, 'SINFRA', 'IC 1/2026', 'Obra', 100, 'Obra Alfa')")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (31, 7, 3, 'execucao', '2026-09', ?)", (estado,))
    pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                       "VALUES (7, 'unico', 'execucao', ?, 'enviado', 'SINFRA-PRO-2026/00001')", (uid,)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 31)", (pid,))
    conn.commit(); conn.close()


def test_processo_de_medicao_recebida_sai_da_lista_e_da_rodada_do_robo(client_admin, com_token, schtasks):
    _medicao_ligada_ao_alfa("recebida")
    _com_processos(client_admin)
    alfa, beta = client_admin.get("/api/siga").json()["processos"]
    assert (alfa["medicao_id"], alfa["encerrado"], beta["encerrado"]) == (31, "recebida", None)
    so_o_beta = [{"codigo": None, "numero": "ORGAO-PRO-2026/00011", "nome": "Processo Beta"}]
    assert client_admin.get("/api/siga/processos", headers=_robo()).json() == so_o_beta
    r = _rodada(client_admin)
    assert r["tipo"] == "automatica" and r["processos"] == so_o_beta


def test_processo_arquivado_sai_da_lista_do_robo(client_admin, com_token):
    corpo = {**CORPO, "processos": [{**CORPO["processos"][0], "situacao": "2º Volume - Aguardando Andamento [ARQUIVO, [X]]"},
                                    CORPO["processos"][1]]}
    assert client_admin.post("/api/siga/leituras", json=corpo, headers=_robo()).status_code == 200
    assert [p["encerrado"] for p in client_admin.get("/api/siga").json()["processos"]] == ["arquivado", None]
    assert [p["nome"] for p in client_admin.get("/api/siga/processos", headers=_robo()).json()] == ["Processo Beta"]


# --- link de acompanhamento colado no passo de analise da medicao (issue #668) -----------------------------

def _com_numero_da_planilha(mid, numero="ORGAO-PRO-2026/00077"):
    """A medicao com a planilha/carta enviada e o nº do SIGA digitado no passo de analise (etapa 'planilha')."""
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='planilha_enviada', planilha_enviada_em='2026-10-20' WHERE id=?", (mid,))
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, etapa) "
              "VALUES (?,'2026-10-20',?,'manual','planilha')", (mid, numero))
    c.commit(); c.close()


def _link_da_medicao(cl, mid, link=LINK_SIGA):
    return cl.post(f"/api/siga/medicoes/{mid}/link", json={"link": link})


def test_link_no_passo_de_analise_cria_o_processo_ligado_a_medicao_em_medicoes(api, com_token):
    cl, cid, mid = api
    _com_numero_da_planilha(mid)
    assert cl.get("/api/siga").json()["processos"] == []      # o numero digitado sozinho nao cria processo
    r = _link_da_medicao(cl, mid)
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert r.json() == {"id": p["id"]}
    assert (p["codigo"], p["numero"], p["link"]) == ("AbCdEf1234", "ORGAO-PRO-2026/00077", LINK_SIGA)
    assert (p["categoria"], p["contrato_id"], p["medicao_id"], p["protocolo_id"]) == ("medicoes", cid, mid, None)
    # o robo passa a ler o processo, e a leitura dele da' o setor e o tempo no setor do passo
    assert cl.get("/api/siga/processos", headers=_robo()).json() == [
        {"codigo": "AbCdEf1234", "numero": "ORGAO-PRO-2026/00077", "nome": "23ª Medição - Obra MTPAR"}]
    leitura = {**CORPO, "processos": [{**CORPO["processos"][0], "codigo": "AbCdEf1234", "numero": "ORGAO-PRO-2026/00077"}]}
    assert cl.post("/api/siga/leituras", json=leitura, headers=_robo()).status_code == 200
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["medicao_id"], p["setor"], p["com_quem"]) == (mid, "COFIN", "Fulano")
    assert p["desde"] and p["dias_uteis"] is not None
    c = db.get_conn()
    reg = c.execute("SELECT entidade, entidade_id, usuario_id, depois FROM audit_log WHERE acao='protocolo.siga' "
                    "ORDER BY id DESC LIMIT 1").fetchone()
    c.close()
    assert (reg["entidade"], int(reg["entidade_id"])) == ("medicao", mid)
    assert reg["usuario_id"] is not None and "AbCdEf1234" in reg["depois"]


def test_link_da_medicao_aceita_so_o_codigo_e_serve_sem_numero_digitado(api, com_token):
    # a funcao do servidor nao exige o numero: a #667 a chama quando a resposta do orgao traz o link
    cl, _cid, mid = api
    r = _link_da_medicao(cl, mid, " AbCdEf1234 ")
    assert r.status_code == 200, r.text
    (p,) = cl.get("/api/siga").json()["processos"]
    assert (p["codigo"], p["numero"], p["categoria"], p["medicao_id"]) == ("AbCdEf1234", None, "medicoes", mid)


@pytest.mark.parametrize("link", ["", "   ", "https://siga.exemplo.com.br.evil.example/acompanhar?n=AbCdEf1234",
                                  "https://siga.exemplo.com.br/acompanhar", "abc"])
def test_link_invalido_na_medicao_e_422_em_portugues_e_nada_grava(api, com_token, link):
    cl, _cid, mid = api
    _com_numero_da_planilha(mid)
    r = _link_da_medicao(cl, mid, link)
    assert r.status_code == 422
    assert r.json()["detail"] == "Link do SIGA inválido: cole o link que o órgão mandou"
    assert cl.get("/api/siga").json()["processos"] == []


def test_codigo_ja_acompanhado_em_outra_medicao_e_recusado_com_a_mensagem_existente(api, com_token):
    cl, cid, mid = api
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 24, 'execucao', '2026-10', 'planilha_enviada', 1000000)", (cid,))
    outra = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit(); c.close()
    assert _link_da_medicao(cl, outra).status_code == 200
    _com_numero_da_planilha(mid)
    r = _link_da_medicao(cl, mid)
    assert r.status_code == 422
    assert r.json()["detail"] == "Este processo do SIGA já está ligado a outra medição"
    (p,) = cl.get("/api/siga").json()["processos"]
    assert p["medicao_id"] == outra


def test_link_em_medicao_que_nao_existe_e_404(api, com_token):
    cl, _cid, _mid = api
    r = _link_da_medicao(cl, 9999)
    assert r.status_code == 404 and r.json()["detail"] == "Medição não encontrada"
    assert cl.get("/api/siga").json()["processos"] == []


def test_diretoria_nao_cola_o_link_na_medicao(api, com_token):
    cl, _cid, mid = api
    _com_numero_da_planilha(mid)
    _diretoria(cl)
    assert _link_da_medicao(cl, mid).status_code == 403
    assert cl.get("/api/siga").json()["processos"] == []


# --- criterio de encerramento (issue #841) -------------------------------------------------------------------

def _processo_da_23(cl, situacao="2º Volume - Aguardando Andamento [COFIN, [X]]"):
    """O robo manda um processo cujo nome diz a obra e a medicao da fixture `api`. -> o processo como a tela o le."""
    corpo = {"lido_em": CORPO["lido_em"], "processos": [
        {"codigo": "PRC2300", "numero": "MTPAR-PRO-2026/00023", "nome": "23ª Medição - Obra MTPAR (MTPAR-PRO-2026/00023)",
         "situacao": situacao, "movimentacoes": CORPO["processos"][0]["movimentacoes"]}]}
    assert cl.post("/api/siga/leituras", json=corpo, headers=_robo()).status_code == 200
    return next(p for p in cl.get("/api/siga").json()["processos"] if p["codigo"] == "PRC2300")


def test_vinculo_pela_tela_com_a_proposta_e_processo_de_medicao_recebida_encerra(api, com_token):
    """Criterio 2, pela rota que a tela chama: a proposta vem no painel; ligar grava quem e quando; a medicao
    recebida encerra o processo, que sai da lista do robo; desfazer devolve."""
    cl, cid, mid = api
    p = _processo_da_23(cl)
    assert p["medicao_proposta"]["id"] == mid and p["medicao_proposta"]["contrato_id"] == cid
    r = cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": p["medicao_proposta"]["id"]})
    assert r.status_code == 200, r.text
    p = next(x for x in cl.get("/api/siga").json()["processos"] if x["codigo"] == "PRC2300")
    assert (p["medicao_id"], p["o_que_e"], p["encerrado"], p["vinculo"]["por"]) == (mid, "23ª Medição", None, "Admin")
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='recebida' WHERE id=?", (mid,)); c.commit(); c.close()
    p = next(x for x in cl.get("/api/siga").json()["processos"] if x["codigo"] == "PRC2300")
    assert p["encerrado"] == "recebida"
    assert cl.get("/api/siga/processos", headers=_robo()).json() == []
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo/desfazer").status_code == 200
    p = next(x for x in cl.get("/api/siga").json()["processos"] if x["codigo"] == "PRC2300")
    assert (p["medicao_id"], p["encerrado"], p["categoria"]) == (None, None, "medicoes")


def test_encerrar_e_reabrir_pela_tela_e_os_codigos_de_cada_recusa(api, com_token):
    cl, _cid, mid = api
    p = _processo_da_23(cl)
    base = f"/api/siga/processos/{p['id']}"
    assert cl.post(f"{base}/encerrar", json={"motivo": "  "}).json()["detail"] == "Escreva o motivo do encerramento"
    assert cl.post(f"{base}/reabrir").status_code == 409
    r = cl.post(f"{base}/encerrar", json={"motivo": "pedido respondido"})
    assert r.status_code == 200, r.text
    p = next(x for x in cl.get("/api/siga").json()["processos"] if x["codigo"] == "PRC2300")
    assert p["encerrado"] == "manual" and p["encerramento"]["motivo"] == "pedido respondido"
    assert p["encerramento"]["por"] == "Admin" and p["encerramento"]["em"]
    r = cl.post(f"{base}/encerrar", json={"motivo": "outro"})
    assert (r.status_code, r.json()["detail"]) == (409, "Este processo já está encerrado")
    assert cl.post(f"{base}/reabrir").status_code == 200
    assert next(x for x in cl.get("/api/siga").json()["processos"] if x["codigo"] == "PRC2300")["encerrado"] is None
    assert cl.post("/api/siga/processos/9999/encerrar", json={"motivo": "x"}).status_code == 404
    assert cl.post("/api/siga/processos/9999/vinculo", json={"medicao_id": mid}).status_code == 404
    assert cl.post(f"{base}/vinculo", json={"medicao_id": 9999}).status_code == 422
    assert cl.post(f"{base}/vinculo/desfazer").status_code == 422          # sem vinculo


def test_diretoria_nao_liga_nao_desfaz_nao_encerra_nem_reabre(api, com_token):
    """Issue #841 (risco de auth): as quatro escritas novas sao de quem escreve no SIGA; a diretoria recebe 403 e
    nada muda."""
    cl, _cid, mid = api
    p = _processo_da_23(cl)
    base = f"/api/siga/processos/{p['id']}"
    assert cl.post(f"{base}/encerrar", json={"motivo": "aditivo publicado"}).status_code == 200
    antes = cl.get("/api/siga").json()["processos"]
    _diretoria(cl)
    for caminho, corpo in ((f"{base}/vinculo", {"medicao_id": mid}), (f"{base}/vinculo/desfazer", None),
                           (f"{base}/encerrar", {"motivo": "x"}), (f"{base}/reabrir", None)):
        r = cl.post(caminho, json=corpo)
        assert r.status_code == 403, (caminho, r.text)
    assert cl.get("/api/siga").json()["processos"] == antes


def test_medicao_com_o_processo_arquivado_pede_o_protocolo_novo(api, com_token):
    """Criterio 4: a medicao nao recebida cujo processo foi arquivado diz a pendencia no detalhe e na lista da obra."""
    cl, cid, mid = api
    p = _processo_da_23(cl)
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    assert cl.get(f"/api/medicoes/{mid}").json()["siga_protocolo_novo"] is False
    corpo = {"lido_em": "2026-10-28T11:30:00-04:00", "processos": [
        {"codigo": "PRC2300", "numero": "MTPAR-PRO-2026/00023", "nome": "x",
         "situacao": "2º Volume - Arquivado [PROTOC, [X]]", "movimentacoes": CORPO["processos"][0]["movimentacoes"]}]}
    assert cl.post("/api/siga/leituras", json=corpo, headers=_robo()).status_code == 200
    assert cl.get(f"/api/medicoes/{mid}").json()["siga_protocolo_novo"] is True
    lista = cl.get(f"/api/contratos/{cid}/medicoes").json()
    assert next(m for m in lista if m["id"] == mid)["siga_protocolo_novo"] is True


def test_protocolo_novo_aparece_em_avisos_so_para_quem_tem_ver_siga(api, monkeypatch):
    """Issue #881: a medicao cujo processo do SIGA foi arquivado ganha o aviso `siga_protocolo_novo` na fila da tela
    Avisos (`/api/inicio`) e nos alertas (`/api/paineis/alertas`), com a medicao para o clique; a pagina da medicao
    continua com a caixa. Sem `ver_siga` (simulado tirando-a do admin), nenhuma das duas rotas traz aviso do SIGA."""
    cl, cid, _mid = api
    mid = _medicao_no_pagamento_com_processo_vivo(cid)
    conn = db.get_conn()
    conn.execute("INSERT INTO siga_leituras (processo_id, lido_em, situacao) SELECT id, '2026-10-28 12:00:00', "
                 "'1º Volume - Arquivado [PROTOC, [X]]' FROM siga_processos WHERE medicao_id=?", (mid,))
    conn.commit(); conn.close()
    rotas = {"/api/inicio": lambda r: r["avisos"], "/api/paineis/alertas": lambda r: r}
    for rota, avisos_de in rotas.items():
        [aviso] = [a for a in avisos_de(cl.get(rota).json()) if a["tipo"] == "siga_protocolo_novo"]
        assert (aviso["medicao_id"], aviso["contrato_id"], aviso["destino"]) == (
            mid, cid, {"tela": "contrato", "id": cid, "aba": "medicao"}), rota
        assert aviso["mensagem"] == "41ª Medição: processo do SIGA arquivado, falta o protocolo novo"
    assert cl.get(f"/api/medicoes/{mid}").json()["siga_protocolo_novo"] is True
    monkeypatch.setitem(permissoes.PERFIS, "admin", permissoes.PERFIS["admin"] - {permissoes.VER_SIGA})
    for rota, avisos_de in rotas.items():
        r = cl.get(rota)
        assert r.status_code == 200, rota
        assert [a for a in avisos_de(r.json()) if a["tipo"].startswith("siga_")] == [], rota


# --- pagina do processo e o que a lista nova le (telas aprovadas, 04/12/2026) --------------------------------

def _segunda_leitura(cl, movimentacoes, situacao="2º Volume - Aguardando Andamento [COFIN, [X]]"):
    """Uma rodada depois da de `_processo_da_23`, so' com o processo da 23. As leituras anteriores ficam com o
    `criado_em` de antes, como numa rodada da hora anterior (no teste tudo cai no mesmo segundo)."""
    c = db.get_conn()
    c.execute("UPDATE siga_leituras SET criado_em='2026-10-28 15:00:00'")
    c.execute("UPDATE siga_movimentacoes SET criado_em='2026-10-28 15:00:00'")
    c.commit(); c.close()
    corpo = {"lido_em": "2026-10-28T11:30:00-04:00", "processos": [
        {"codigo": "PRC2300", "numero": "MTPAR-PRO-2026/00023", "nome": "x", "situacao": situacao,
         "movimentacoes": movimentacoes}]}
    assert cl.post("/api/siga/leituras", json=corpo, headers=_robo()).status_code == 200


def test_pagina_do_processo_traz_a_medicao_com_passo_acao_e_competencia(api, com_token):
    cl, cid, mid = api
    p = _processo_da_23(cl)
    r = cl.get(f"/api/siga/processos/{p['id']}")
    assert r.status_code == 200, r.text
    d = r.json()
    # antes do vinculo: a proposta, com a competencia; nenhuma medicao ligada
    assert d["processo"]["medicao_proposta"]["competencia"] == "2026-09" and d["processo"]["medicoes"] == []
    assert d["processo"]["lido_em"] == "2026-10-28T15:00:00+00:00" and d["processo"]["novas"] == 0
    assert d["lido_em"] == "2026-10-28T15:00:00+00:00" and d["atrasado"] is False and d["robo"]["estado"] == "parado"
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    (m,) = cl.get(f"/api/siga/processos/{p['id']}").json()["processo"]["medicoes"]
    assert (m["id"], m["contrato_id"], m["titulo"], m["estado"], m["competencia"]) == (
        mid, cid, "23ª Medição", "nota_emitida", "2026-09")
    assert (m["passo"], m["passo_nome"], m["com_quem"], m["acao"], m["outros_processos"]) == (
        5, "Envio da nota", "lotufo", "enviar_nota", [])
    # a linha da pagina e' a mesma da lista, que leva so' a movimentacao mais recente; a pagina tem o historico inteiro
    na_lista = next(x for x in cl.get("/api/siga").json()["processos"] if x["id"] == p["id"])
    pagina = cl.get(f"/api/siga/processos/{p['id']}").json()["processo"]
    historico = pagina["movimentacoes"]
    assert len(historico) == 2 and na_lista["movimentacoes"] == historico[:1]
    assert {k: v for k, v in pagina.items() if k in na_lista} == {**na_lista, "movimentacoes": historico}


def test_pagina_do_processo_que_nao_existe_e_404_com_quantos_a_lista_acompanha(api, com_token):
    cl, _cid, _mid = api
    _processo_da_23(cl)
    r = cl.get("/api/siga/processos/9999")
    assert r.status_code == 404
    assert r.json()["detail"] == {"mensagem": "Processo do SIGA não encontrado", "acompanhados": 1}


def test_diretoria_le_a_pagina_do_processo_sem_pedir_leitura(api, com_token, monkeypatch):
    cl, _cid, _mid = api
    monkeypatch.setenv("DASH_SIGA_TAREFA", "Monitor SIGA")
    p = _processo_da_23(cl)
    assert cl.get(f"/api/siga/processos/{p['id']}").json()["pode_atualizar"] is True
    _diretoria(cl)
    r = cl.get(f"/api/siga/processos/{p['id']}")
    assert r.status_code == 200 and r.json()["pode_atualizar"] is False


def test_perfil_sem_ver_siga_nao_le_a_pagina_nem_as_rotas_novas(api, com_token, monkeypatch):
    cl, cid, _mid = api
    p = _processo_da_23(cl)
    monkeypatch.setitem(permissoes.PERFIS, "admin", permissoes.PERFIS["admin"] - {permissoes.VER_SIGA})
    for rota in (f"/api/siga/processos/{p['id']}", f"/api/siga/obras/{cid}/medicoes", "/api/siga/a-conferir"):
        assert cl.get(rota).status_code == 403, rota


def test_movimentacao_nova_da_ultima_leitura_marca_o_processo_e_o_resumo(api, com_token):
    cl, _cid, _mid = api
    cl.post("/api/siga/leituras", json=CORPO, headers=_robo())          # o Alfa e o Beta, na primeira rodada
    p = _processo_da_23(cl)
    antes = cl.get("/api/siga").json()
    # a primeira leitura traz tudo e nada e' "nova"
    assert not any(m["nova"] for x in antes["processos"]
                   for m in cl.get(f"/api/siga/processos/{x['id']}").json()["processo"]["movimentacoes"])
    assert antes["resumo_leitura"]["andaram"] == 0
    nova = {"data": "28/10/2026 09:00:00", "evento": "Transferência", "cad_lotacao": "COFIN/ORGAO",
            "cad_pessoa": "Fulano", "at_lotacao": "GABIN/ORGAO", "at_pessoa": ""}
    _segunda_leitura(cl, [*CORPO["processos"][0]["movimentacoes"], nova])
    d = cl.get("/api/siga").json()
    da_23 = next(x for x in d["processos"] if x["id"] == p["id"])
    assert da_23["andou_na_ultima_leitura"] is True and da_23["lido_em"] == "2026-10-28T15:30:00+00:00"
    assert [m["nova"] for m in da_23["movimentacoes"]] == [True] and da_23["ultima"]["nova"] is True
    assert not any(x["andou_na_ultima_leitura"] for x in d["processos"] if x["id"] != p["id"])
    assert d["resumo_leitura"] == {"lido_em": "2026-10-28T15:30:00+00:00", "andaram": 1}
    pagina = cl.get(f"/api/siga/processos/{p['id']}").json()["processo"]
    assert pagina["novas"] == 1 and [m["nova"] for m in pagina["movimentacoes"]] == [True, False, False]


def test_siga_por_obra_so_com_a_hora_da_leitura_e_os_processos(api, com_token, monkeypatch):
    """`?obra=`, das paginas da obra e da medicao: a linha e' a da lista. O atraso, o robo, os numeros e o "Pedir
    leitura" ficam so' na tela SIGA, que os conta sobre todos os processos."""
    monkeypatch.setenv("DASH_SIGA_TAREFA", "Monitor SIGA")
    cl, cid, mid = api
    cl.post("/api/siga/leituras", json=CORPO, headers=_robo())          # o Alfa e o Beta, sem medicao
    p = _processo_da_23(cl)
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    inteiro, da_obra = cl.get("/api/siga").json(), cl.get("/api/siga", params={"obra": cid}).json()
    assert da_obra == {"lido_em": inteiro["lido_em"], "processos": inteiro["processos"]}
    assert len(da_obra["processos"]) == 3
    assert inteiro["pode_atualizar"] is True and all(len(x["movimentacoes"]) == 1 for x in inteiro["processos"])
    # outra obra: so' os sem medicao, que a pagina de uma medicao dela pode reconhecer pelo numero
    assert p["id"] not in [x["id"] for x in cl.get("/api/siga", params={"obra": cid + 1}).json()["processos"]]
    assert cl.get("/api/siga", params={"obra": 0}).status_code == 422
    monkeypatch.setitem(permissoes.PERFIS, "admin", permissoes.PERFIS["admin"] - {permissoes.VER_SIGA})
    assert cl.get("/api/siga", params={"obra": cid}).status_code == 403


def test_so_marcacao_nova_nao_conta_como_movimentado(api, com_token):
    cl, _cid, _mid = api
    p = _processo_da_23(cl)
    marcacao = {"data": "28/10/2026 09:00:00", "evento": "Marcação", "cad_lotacao": "COFIN/ORGAO",
                "cad_pessoa": "Fulano", "at_lotacao": "COFIN/ORGAO", "at_pessoa": "Fulano"}
    _segunda_leitura(cl, [*CORPO["processos"][0]["movimentacoes"], marcacao])
    d = cl.get("/api/siga").json()
    da_23 = next(x for x in d["processos"] if x["id"] == p["id"])
    assert da_23["movimentacoes"][0]["nova"] is True and da_23["andou_na_ultima_leitura"] is False
    assert d["resumo_leitura"]["andaram"] == 0


def test_medicoes_da_obra_tem_competencia_e_o_processo_vivo_ja_ligado(api, com_token):
    cl, cid, mid = api
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 22, 'execucao', '2026-08', 'recebida', 1000000)", (cid,))
    recebida = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit(); c.close()
    lista = cl.get(f"/api/siga/obras/{cid}/medicoes").json()
    # a recebida nao se oferece; a 23 (nota emitida) sim, com a competencia e sem processo ainda
    assert lista == [{"id": mid, "titulo": "23ª Medição", "competencia": "2026-09", "estado": "nota_emitida",
                      "processos": []}]
    p = _processo_da_23(cl)
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    (m,) = cl.get(f"/api/siga/obras/{cid}/medicoes").json()
    assert m["processos"] == [{"id": p["id"], "numero": "MTPAR-PRO-2026/00023"}]
    # pedido pelo proprio processo, o vinculo dele nao conta como "outro processo"
    (m,) = cl.get(f"/api/siga/obras/{cid}/medicoes", params={"processo": p["id"]}).json()
    assert m["processos"] == []
    # a ligada ao processo entra mesmo recebida
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": recebida}).status_code == 200
    ids = [x["id"] for x in cl.get(f"/api/siga/obras/{cid}/medicoes", params={"processo": p["id"]}).json()]
    assert ids == [mid, recebida]
    assert cl.get("/api/siga/obras/9999/medicoes").status_code == 404
    assert cl.get(f"/api/siga/obras/{cid}/medicoes", params={"processo": 9999}).status_code == 404


def test_processos_a_conferir_sao_os_de_medicoes_sem_medicao(api, com_token):
    cl, _cid, mid = api
    cl.post("/api/siga/leituras", json=CORPO, headers=_robo())          # Alfa e Beta: Outros, nao entram
    p = _processo_da_23(cl)
    (a,) = cl.get("/api/siga/a-conferir").json()
    assert (a["id"], a["medicao_proposta"]["id"], a["categoria_sugerida"], a["o_que_e"]) == (
        p["id"], mid, True, "23ª Medição")         # em Medicoes pela sugestao do nome
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    assert cl.get("/api/siga/a-conferir").json() == []
    c = db.get_conn()
    try:
        assert siga.processos_a_conferir(c) == []
    finally:
        c.close()
    _diretoria(cl)
    assert cl.get("/api/siga/a-conferir").status_code == 200


def test_pagina_do_processo_arquivado_diz_que_a_medicao_pede_o_protocolo_novo(api, com_token):
    cl, _cid, mid = api
    p = _processo_da_23(cl)
    assert cl.post(f"/api/siga/processos/{p['id']}/vinculo", json={"medicao_id": mid}).status_code == 200
    assert cl.get(f"/api/siga/processos/{p['id']}").json()["processo"]["protocolo_novo_pendente"] is False
    _segunda_leitura(cl, CORPO["processos"][0]["movimentacoes"], situacao="2º Volume - Arquivado [PROTOC, [X]]")
    d = cl.get(f"/api/siga/processos/{p['id']}").json()["processo"]
    assert d["encerrado"] == "arquivado" and d["protocolo_novo_pendente"] is True
    assert d["andou_na_ultima_leitura"] is False


# --- data impossivel: a mesma trava do radar (test_api_radar.test_data_fora_da_faixa...) --------------------------------

def _ler(cl, *movimentacoes, lido_em="2026-10-28T11:00:00-04:00", codigo="XYZ789"):
    """Uma leitura de um processo parado no setor desde 01/10/2026, com as movimentacoes dadas alem do Recebimento."""
    base = {"evento": "Despacho", "cad_lotacao": "COFIN/ORGAO", "cad_pessoa": "Fulano", "at_lotacao": "COFIN/ORGAO", "at_pessoa": "Fulano"}
    return cl.post("/api/siga/leituras", headers=_robo(), json={"lido_em": lido_em, "processos": [
        {"codigo": codigo, "situacao": "1º Volume - Aguardando Andamento [COFIN, [X]]", "movimentacoes": [
            {**base, "data": "01/10/2026 09:00:00", "evento": "Recebimento"}, *({**base, "data": d} for d in movimentacoes)]}]})


def _processo(cl, codigo="XYZ789"):
    return next(p for p in cl.get("/api/siga").json()["processos"] if p["codigo"] == codigo)


@pytest.mark.parametrize("data", ["01/01/0001 00:00:00", "31/12/1999 23:59:59", "30/10/2026 09:00:00", "20/12/2027 08:15:00",
                                  "31/12/9999 23:59:59"])
def test_movimentacao_de_data_impossivel_fica_de_fora_e_o_resto_entra(client_admin, com_token, data):
    assert _ler(client_admin).status_code == 200
    antes = _processo(client_admin)
    r = _ler(client_admin, data, "28/10/2026 08:00:00", codigo="OUTRO1")
    assert r.status_code == 200 and r.json() == {"gravados": 1, "novas_movimentacoes": 2, "movimentacoes_recusadas": [
        {"codigo": "OUTRO1", "numero": None, "data": data}]}
    assert _processo(client_admin, "OUTRO1")["hoje"] == 1
    # no processo parado, a data impossivel nao faz parecer em dia
    assert _ler(client_admin, data, lido_em="2026-10-28T11:30:00-04:00").status_code == 200
    depois = _processo(client_admin)
    assert len(depois["movimentacoes"]) == 1 and antes["dias_sem_movimentacao"] > 10
    assert {k: depois[k] for k in ("dias_sem_movimentacao", "desde")} == {k: antes[k] for k in ("dias_sem_movimentacao", "desde")}


def test_movimentacao_de_data_impossivel_gravada_antes_sai_da_conta_na_leitura_seguinte(client_admin, com_token):
    """Entrou quando a data no futuro ainda era aceita, e o processo parado parecia em dia ate' ela. O robo a manda de novo,
    a leitura a deixa de fora, e o que a leitura nao traz sai da conta (a linha fica no banco)."""
    assert _ler(client_admin).status_code == 200
    antes = _processo(client_admin)
    conn = db.get_conn()
    conn.execute("INSERT INTO siga_movimentacoes (processo_id, data, evento, cad_lotacao, cad_pessoa, at_lotacao, at_pessoa) "
                 "VALUES (?, '2027-12-20 08:15:00', 'Despacho', '', '', '', '')", (antes["id"],))
    conn.commit()
    assert _processo(client_admin)["dias_sem_movimentacao"] == 0
    assert _ler(client_admin, "20/12/2027 08:15:00", lido_em="2026-10-28T11:30:00-04:00").status_code == 200
    depois = _processo(client_admin)
    assert depois["dias_sem_movimentacao"] == antes["dias_sem_movimentacao"] > 10 and len(depois["movimentacoes"]) == 1
    assert conn.execute("SELECT COUNT(*) FROM siga_movimentacoes WHERE retirada_em IS NOT NULL").fetchone()[0] == 1
    conn.close()


def test_encerrar_encerra_mesmo_quando_o_siga_mandou_data_no_futuro(client_admin, com_token):
    _ler(client_admin, "20/12/2027 08:15:00")
    pid = _processo(client_admin)["id"]
    assert client_admin.post(f"/api/siga/processos/{pid}/encerrar", json={"motivo": "pedido respondido"}).status_code == 200
    assert _processo(client_admin)["encerrado"] == "manual"


def test_folga_do_relogio_do_orgao_e_hora_da_leitura_impossivel(client_admin, com_token):
    assert "movimentacoes_recusadas" not in _ler(client_admin, "29/10/2026 10:00:00").json()       # ate' um dia depois
    for lido in ("0001-01-01T00:00:00+00:00", "2019-12-31T12:00:00-04:00"):
        r = _ler(client_admin, lido_em=lido)
        assert r.status_code == 422 and "fora da faixa" in r.json()["detail"], r.text

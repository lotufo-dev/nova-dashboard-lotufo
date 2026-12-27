"""Minha conta (docs/adr/0029, migracao 108): a recusa da conta Microsoft, o envio que nao saiu, a conferencia ao abrir
a tela, o remetente da cobranca, a conta suspensa na troca de senha e a coluna Local. Pessoas pelo papel; dados
ficticios (`@exemplo.com.br`, faixa de rede privada)."""
import contextlib
import datetime
import io
import json
import os
import time
import urllib.request

import pytest

from app import auth, correio, db, falhas_envio, graph, seguranca, sino
from tests.conftest import novo_contrato

SENHA = "senha-forte-123"
UTC = datetime.timezone.utc
_POST_FORM, _HTTP = graph._post_form, correio._http        # os de verdade: a fixture abaixo os troca


@pytest.fixture(autouse=True)
def correio_real(tmp_path, monkeypatch):
    """O correio "de verdade" (sem simulador), com a pasta dos tokens da sessao; nenhuma rede: cada teste troca o que
    falaria com a Microsoft."""
    for v in ("DASH_GRAPH_SIMULADOR", "DASH_EMAIL_REDIRECIONAR", "DASH_REDE_ESCRITORIO"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    monkeypatch.setenv("DASH_GRAPH_CLIENT_ID", "cliente-teste")
    monkeypatch.setattr(graph, "_post_form", lambda *a, **k: pytest.fail("rede usada no teste"))
    monkeypatch.setattr(correio, "_http", lambda *a, **k: pytest.fail("rede usada no teste"))


def _usuario(conn, nome, perfil, email):
    return auth.criar_usuario(conn, nome, email, SENHA, perfil)


def _entrar(client, email):
    r = client.post("/api/auth/login", json={"email": email, "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]
    return client


def _conectar(uid, quando: float | None = None):
    arq = correio.arquivo_token(uid)
    arq.parent.mkdir(parents=True, exist_ok=True)
    arq.write_text("refresh-ficticio\n", encoding="utf-8")
    if quando is not None:
        os.utime(arq, (quando, quando))
    return arq


def _token_recusado(monkeypatch):
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: {"error": "invalid_grant"})


@pytest.fixture
def eng(client):
    conn = db.get_conn()
    uid = _usuario(conn, "Engenharia Exemplo", "engenharia", "engenharia@exemplo.com.br")
    conn.close()
    _conectar(uid, time.time() - 3600)
    _entrar(client, "engenharia@exemplo.com.br")
    return {"id": uid, "email": "engenharia@exemplo.com.br", "perfil": "engenharia", "nome": "Engenharia Exemplo"}


# --- graph: a recusa do token -------------------------------------------------------------------------------

@pytest.mark.parametrize("codigo", ["interaction_required", "login_required", "consent_required"])
def test_microsoft_que_pede_a_pessoa_de_novo_e_recusa_da_conta(client, eng, monkeypatch, codigo):
    """A TI liga a verificacao em duas etapas: nada sai ate' a pessoa entrar de novo. Minha conta diz "Precisa
    reconectar", com o botao, e nao "a Microsoft nao respondeu"."""
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: {"error": codigo})
    assert client.post("/api/correio/conferir").json()["conferencia"] == "reconectar"
    assert client.get("/api/correio/status").json()["recusa"]["recusada_em"]


def test_invalid_grant_vira_token_recusado_e_o_resto_continua_erro_comum(tmp_path, monkeypatch):
    arq = tmp_path / "t.txt"
    arq.write_text("x\n", encoding="utf-8")
    vistos = []
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: vistos.append(timeout) or {"error": "invalid_grant"})
    with pytest.raises(graph.TokenRecusado):
        graph.Token("org", "c", arq, "Mail.Send", timeout=6).acesso()
    assert vistos == [6]                                      # o teto curto chega ao pedido
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: {"error": "invalid_client"})
    with pytest.raises(graph.ErroGraph, match="conecte de novo em Minha conta") as e:
        graph.Token("org", "c", arq, "Mail.Send").acesso()
    assert not isinstance(e.value, graph.TokenRecusado)


@pytest.mark.parametrize("codigo", ["temporarily_unavailable", "server_error"])
def test_login_fora_do_ar_com_codigo_nao_manda_reconectar(tmp_path, monkeypatch, codigo):
    """A Microsoft esta' instavel e diz isso no corpo: nao e' recusa da conta, e quem clicou nao e' mandado reconectar."""
    arq = tmp_path / "t.txt"
    arq.write_text("x\n", encoding="utf-8")
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: {"error": codigo})
    with pytest.raises(graph.ErroGraph) as e:
        graph.Token("org", "c", arq, "Mail.Send").acesso()
    assert "inacessível" in str(e.value) and "Minha conta" not in str(e.value)


# --- conferencia ao abrir Minha conta ------------------------------------------------------------------------

def test_conferir_com_a_conexao_boa_devolve_a_conta_e_tira_a_recusa_velha(client, eng, monkeypatch):
    conn = db.get_conn()
    falhas_envio.marcar_recusa(conn, eng["id"])
    conn.close()
    monkeypatch.setattr(graph, "_post_form", lambda url, campos, timeout=60: {"access_token": "A", "expires_in": 3600})
    pedidos = []

    def http(metodo, url, corpo=None, headers=None, bearer=None, timeout=60):
        pedidos.append((metodo, url, timeout))
        return {"mail": "Engenharia@Exemplo.com.br"}
    monkeypatch.setattr(correio, "_http", http)
    r = client.post("/api/correio/conferir").json()
    assert r["conferencia"] == "ok" and r["conta"] == "engenharia@exemplo.com.br" and r["recusa"] is None
    assert pedidos == [("GET", graph.GRAPH + "/me", correio.TETO_CONFERIR)]
    conn = db.get_conn()
    assert conn.execute("SELECT COUNT(*) FROM conta_microsoft_recusas").fetchone()[0] == 0
    conn.close()


def test_conferir_com_a_microsoft_recusando_grava_a_recusa_para_avatar_sino_e_inicio(client, eng, monkeypatch):
    _token_recusado(monkeypatch)
    r = client.post("/api/correio/conferir").json()
    assert r["conferencia"] == "reconectar" and r["conta"] is None
    assert r["recusa"]["recusada_em"] and r["recusa"]["nao_enviados"] == 0
    # a moldura le o /status, sem chamar a Microsoft
    monkeypatch.setattr(graph, "_post_form", lambda *a, **k: pytest.fail("o status nao chama a Microsoft"))
    st = client.get("/api/correio/status").json()
    assert st["conectado"] is True and st["recusa"]["recusada_em"] == r["recusa"]["recusada_em"]
    # a primeira data fica: a segunda recusa nao a move
    conn = db.get_conn()
    antes = conn.execute("SELECT recusada_em FROM conta_microsoft_recusas").fetchone()[0]
    falhas_envio.marcar_recusa(conn, eng["id"])
    assert conn.execute("SELECT recusada_em FROM conta_microsoft_recusas").fetchone()[0] == antes
    conn.close()


def test_recusa_nova_depois_de_linha_velha_que_ficou_acende_de_novo(client, eng, tmp_path):
    """A linha da recusa que ficou para tras (o token foi regravado depois dela e a limpeza falhou) nao esconde a
    recusa nova: ela poe a data de agora (segunda revisao de 04/12/2026)."""
    conn = db.get_conn()
    token = tmp_path / "token.json"
    token.write_text("{}", encoding="utf-8")
    conn.execute("INSERT INTO conta_microsoft_recusas (usuario_id, recusada_em) VALUES (?, '2026-01-01 00:00:00')", (eng["id"],))
    conn.commit()
    assert falhas_envio.situacao(conn, eng["id"], token)["recusada_em"] is None     # o token novo desfez a velha
    falhas_envio.marcar_recusa(conn, eng["id"], token)
    os.utime(token, (0, 0))                     # nenhuma renovacao depois da recusa nova
    assert falhas_envio.situacao(conn, eng["id"], token)["recusada_em"] is not None
    assert conn.execute("SELECT recusada_em FROM conta_microsoft_recusas").fetchone()[0] != "2026-01-01 00:00:00"
    conn.close()


def test_conferir_sem_resposta_nao_afirma_nada_sobre_a_conta(client, eng, monkeypatch):
    def fora(url, campos, timeout=60):
        raise graph.ErroGraph("Login Microsoft inacessível (TimeoutError)")
    monkeypatch.setattr(graph, "_post_form", fora)
    r = client.post("/api/correio/conferir").json()
    assert r["conferencia"] == "sem_resposta" and r["recusa"] is None


def test_conferir_sem_conta_ou_sem_microsoft(client, eng, monkeypatch):
    correio.arquivo_token(eng["id"]).unlink()
    assert client.post("/api/correio/conferir").json()["conferencia"] == "nao_conectada"
    monkeypatch.delenv("DASH_GRAPH_CLIENT_ID")
    assert client.post("/api/correio/conferir").json()["conferencia"] == "indisponivel"


def test_conferir_e_de_quem_envia(client):
    conn = db.get_conn()
    _usuario(conn, "Diretoria Exemplo", "diretoria", "diretoria@exemplo.com.br")
    conn.close()
    _entrar(client, "diretoria@exemplo.com.br")
    assert client.post("/api/correio/conferir").status_code == 403
    assert client.get("/api/correio/status").status_code == 200


def test_conexao_nova_desfaz_a_recusa_mesmo_sem_apagar_a_linha(client, eng):
    conn = db.get_conn()
    falhas_envio.marcar_recusa(conn, eng["id"])
    conn.close()
    assert client.get("/api/correio/status").json()["recusa"] is not None
    _conectar(eng["id"], time.time() + 5)                    # o token regravado depois da recusa
    assert client.get("/api/correio/status").json()["recusa"] is None


# --- o envio que nao saiu -------------------------------------------------------------------------------------

def test_envio_recusado_marca_a_conta_e_a_falha_e_o_mesmo_objeto_que_sai_fecha_as_duas(client, eng, monkeypatch, tmp_path):
    _token_recusado(monkeypatch)
    conn = db.get_conn()
    u = {"id": eng["id"], "email": eng["email"]}
    for _ in range(2):
        with pytest.raises(graph.TokenRecusado):
            correio.enviar_e_registrar(conn, u, "protocolo", ["orgao@exemplo.com.br"], [], "Nota", "<p>x</p>", [],
                                       falha={"chave": "protocolo:7", "objeto_id": 7})
    f, = falhas_envio.abertas(conn)
    assert (f["tipo"], f["chave"], f["motivo"], f["tentativas"], f["usuario_id"]) == ("protocolo", "protocolo:7", "reconectar", 2, eng["id"])
    assert "refresh" not in (f["detalhe"] or "")               # so' a mensagem, nunca o token
    sit = falhas_envio.situacao_da_conta(conn, eng["id"])
    assert sit["nao_enviados"] == 1 and sit["cobrancas"] == 0 and sit["recusada_em"]
    # a mesma pessoa reconecta (simulador) e o protocolo sai: a falha fecha e a recusa sai, na transacao do registro
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    correio.enviar_e_registrar(conn, u, "protocolo", ["orgao@exemplo.com.br"], [], "Nota", "<p>x</p>", [],
                               falha={"chave": "protocolo:7", "objeto_id": 7})
    assert falhas_envio.abertas(conn) == []
    assert conn.execute("SELECT COUNT(*) FROM conta_microsoft_recusas").fetchone()[0] == 0
    conn.close()


def test_falha_que_nao_e_recusa_so_fica_quando_quem_chama_pede(client, eng, monkeypatch):
    def fora(url, campos, timeout=60):
        raise graph.ErroGraph("Login Microsoft inacessível (TimeoutError)")
    monkeypatch.setattr(graph, "_post_form", fora)
    conn = db.get_conn()
    u = {"id": eng["id"], "email": eng["email"]}
    with pytest.raises(graph.ErroGraph):
        correio.enviar_e_registrar(conn, u, "protocolo", ["o@exemplo.com.br"], [], "N", "<p>x</p>", [], falha={"chave": "protocolo:1"})
    assert falhas_envio.abertas(conn) == []
    with pytest.raises(graph.ErroGraph):
        correio.enviar_e_registrar(conn, u, "cobranca_certidoes", ["o@exemplo.com.br"], [], "C", "<p>x</p>", [],
                                   falha={"chave": "renovar 2026-12-02", "toda_falha": True})
    f, = falhas_envio.abertas(conn)
    assert f["motivo"] == "erro" and conn.execute("SELECT COUNT(*) FROM conta_microsoft_recusas").fetchone()[0] == 0
    conn.close()


def test_a_cobranca_que_sai_fecha_as_dos_dias_anteriores(client, eng):
    conn = db.get_conn()
    for dia in ("2026-11-27", "2026-11-30"):
        falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", f"renovar {dia}", "Certidões", "reconectar")
    falhas_envio.registrar(conn, eng["id"], "protocolo", "protocolo:3", "Nota", "reconectar")
    with db.mutacao(conn):
        falhas_envio.resolver(conn, "cobranca_certidoes", "renovar 2026-12-01")
    assert [f["tipo"] for f in falhas_envio.abertas(conn)] == ["protocolo"]
    # a falha fechada nao impede outra falha do mesmo objeto depois
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-11-27", "Certidões", "erro")
    assert len(falhas_envio.abertas(conn, "cobranca_certidoes")) == 1
    conn.close()


# --- o sino ---------------------------------------------------------------------------------------------------

def test_sino_com_a_conta_recusada_o_protocolo_e_a_cobranca(client, eng):
    cid = novo_contrato({"objeto": "Pavimentação", "valor_original": "1.000.000,00", "vigencia_fim": "2027-12-31",
                         "orgao": "SINFRA-MT", "numero_instrumento": "901/2025/00/00-SINFRA"})
    conn = db.get_conn()
    from app import medicoes
    mid = medicoes.criar(conn, None, {"contrato_id": cid, "numero": 12, "tipo": "execucao", "competencia": "2026-10"})
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?, 'nota', 'execucao', ?)",
                           (cid, eng["id"])).lastrowid
    adm = _usuario(conn, "Administracao Exemplo", "admin", "administracao@exemplo.com.br")
    falhas_envio.marcar_recusa(conn, eng["id"])
    falhas_envio.registrar(conn, eng["id"], "protocolo", f"protocolo:{pid}", "Nota", "reconectar",
                           contrato_id=cid, medicao_id=mid, objeto_id=pid)
    for dia in ("2026-11-30", "2026-12-01"):
        falhas_envio.registrar(conn, adm, "cobranca_certidoes", f"renovar {dia}", "Certidões", "erro")
    agora = datetime.datetime.now(UTC) + datetime.timedelta(minutes=1)
    itens_eng = sino.itens(conn, {"id": eng["id"], "perfil": "engenharia"}, agora)
    titulos = [i["titulo"] for i in itens_eng]
    assert titulos == ["Conta Microsoft: precisa reconectar", "Protocolo não enviado: recusado pela conta Microsoft"] \
        or sorted(titulos) == sorted(["Conta Microsoft: precisa reconectar", "Protocolo não enviado: recusado pela conta Microsoft"])
    conta = next(i for i in itens_eng if i["destino"] == {"tipo": "conta"})
    assert conta["objeto"] == "A Microsoft não aceita mais a conexão salva."
    proto = next(i for i in itens_eng if i["destino"]["tipo"] == "medicao")
    assert proto["destino"] == {"tipo": "medicao", "contrato_id": cid, "medicao_id": mid, "passo": "envio"}
    assert "Cobrança de certidões" not in " ".join(titulos)  # a cobranca e' so' da administracao
    itens_adm = sino.itens(conn, {"id": adm, "perfil": "admin"}, agora)
    cob = next(i for i in itens_adm if i["titulo"].startswith("Cobrança"))
    assert cob["titulo"] == "Cobrança de certidões: 2 e-mails não enviados" and cob["destino"] == {"tipo": "admin", "aba": "envios"}
    # o protocolo enviado por fora sai do sino
    with db.mutacao(conn):
        conn.execute("UPDATE protocolos SET situacao='enviado' WHERE id=?", (pid,))
    assert not any(i["titulo"].startswith("Protocolo") for i in sino.itens(conn, {"id": eng["id"], "perfil": "engenharia"}, agora))
    conn.close()


def test_cobranca_recusada_pela_microsoft_aparece_igual_no_sino_no_cartao_e_em_envios(client, eng, monkeypatch):
    """O relogio da cobranca de verdade, em dois dias uteis, com a Microsoft recusando a conta: o cartao, a lista de
    Envios e a coluna de Usuarios contam o mesmo que o sino. A rodada que sai limpa tudo."""
    from app import cobranca_certidoes, monitoramento, registro_envios
    _token_recusado(monkeypatch)
    conn = db.get_conn()
    adm = _usuario(conn, "Administracao Exemplo", "admin", "administracao@exemplo.com.br")
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                     (json.dumps({"para": ["resp@exemplo.com.br"], "enviada_por": [eng["email"]]}),))
    item = {"tipo_id": conn.execute("SELECT id FROM certidao_tipos LIMIT 1").fetchone()[0],
            "entidade_id": conn.execute("SELECT id FROM entidades LIMIT 1").fetchone()[0]}

    def emails():
        return next(s for s in monitoramento.situacao(conn)["servicos"] if s["chave"] == "emails")
    assert emails()["nivel"] == "ok"
    for dia in ("2026-11-30", "2026-12-01"):
        assert not cobranca_certidoes._enviar(conn, f"renovar {dia}", "Certidões a renovar", "<p>x</p>", [item])

    assert any(i["titulo"] == "Cobrança de certidões: 2 e-mails não enviados"
               for i in sino.itens(conn, {"id": adm, "perfil": "admin"}))
    e = emails()
    assert (e["nivel"], e["linhas"][0]["selo"], e["linhas"][0]["nao_enviados"]) == ("falha", "Precisa reconectar", 2)
    assert e["contas_conectadas"] == 0
    envios = registro_envios.listar(conn, "7")["envios"]
    assert [(x["tipo"], x["meio"], x["conta"], x["falha"]["motivo"]) for x in envios] == \
        [("certidao", "sistema", "Engenharia Exemplo", "reconectar")] * 2
    _entrar(client, "administracao@exemplo.com.br")
    conta = next(c for c in client.get("/api/admin/contas-microsoft").json() if c["usuario_id"] == eng["id"])
    assert conta["conectada"] and conta["recusada_em"]

    with db.mutacao(conn):
        falhas_envio.resolver(conn, "cobranca_certidoes", "renovar 2026-12-02")
    falhas_envio.limpar_recusa(conn, eng["id"])
    assert emails()["nivel"] == "ok" and registro_envios.listar(conn, "7")["envios"] == []
    conn.close()


def test_motivo_em_envios_so_manda_reconectar_enquanto_a_conta_precisa(client, eng):
    """O e-mail recusado continua na lista depois de a pessoa reconectar: o motivo fica no passado."""
    from app import registro_envios
    conn = db.get_conn()
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-12-01", "Certidões", "reconectar",
                           "Token Microsoft recusado (invalid_grant): conecte de novo em Minha conta")
    falhas_envio.marcar_recusa(conn, eng["id"])

    def texto():
        return registro_envios.listar(conn, "7")["envios"][0]["falha"]["texto"]
    precisa = "A Microsoft recusou a conta de quem envia: a pessoa precisa reconectar em Minha conta."
    assert texto() == precisa
    _conectar(eng["id"], time.time() + 5)                       # reconectou; o e-mail ainda nao saiu de novo
    assert texto() == "A Microsoft recusou a conta de quem envia."
    correio.arquivo_token(eng["id"]).unlink()                   # desconectou: precisa conectar de novo
    assert texto() == precisa
    conn.close()


@pytest.mark.parametrize("detalhe, texto", [
    ("Login Microsoft inacessível (URLError)", "O serviço de e-mail não respondeu."),
    ("Login Microsoft respondeu HTTP 503", "O serviço de e-mail não respondeu."),
    ("Login Microsoft respondeu HTTP 429", "O serviço de e-mail não respondeu."),
    ("Login Microsoft respondeu HTTP 403", "O serviço de e-mail não respondeu."),      # pagina de um filtro da rede
    ("Token Microsoft recusado (temporarily_unavailable): conecte de novo em Minha conta",
     "O serviço de e-mail não respondeu."),
    ("Token Microsoft recusado (server_error): conecte de novo em Minha conta", "O serviço de e-mail não respondeu."),
    ("Token Microsoft recusado (interaction_required): conecte de novo em Minha conta",
     "A Microsoft recusou a conta de quem envia."),
    ("Login Microsoft respondeu HTTP 400", "A Microsoft recusou a conta de quem envia."),
    ("Graph inacessível (TimeoutError)", "O serviço de e-mail não respondeu."),
    ("Graph respondeu HTTP 502 ao enviar o e-mail", "O serviço de e-mail não respondeu."),
    ("Graph respondeu HTTP 429 ao enviar o e-mail", "O serviço de e-mail recusou o envio."),
    ("Graph respondeu HTTP 403 ao enviar o e-mail", "A Microsoft recusou a conta de quem envia."),
    ("Sua conta Microsoft não está conectada: conecte em Minha conta", "A conta de quem envia não estava conectada."),
    ("Microsoft 365 não configurado neste servidor (DASH_GRAPH_CLIENT_ID)",
     "O envio de e-mail não está configurado neste servidor."),
    ("KeyError: 'id'", "O envio pelo serviço de e-mail falhou; o detalhe está no log do servidor."),
    (None, "O envio pelo serviço de e-mail falhou; o detalhe está no log do servidor.")])
def test_motivo_em_envios_sem_texto_tecnico(client, eng, detalhe, texto):
    """A falha gravada guarda o texto tecnico; a tela recebe a frase da pessoa, inclusive das falhas ja' gravadas."""
    from app import registro_envios
    conn = db.get_conn()
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-12-01", "Certidões", "erro", detalhe)
    assert registro_envios.listar(conn, "7")["envios"][0]["falha"]["texto"] == texto
    assert falhas_envio.abertas(conn)[0]["detalhe"] == detalhe
    conn.close()


def test_motivo_da_conta_que_nao_estava_conectada_diz_o_que_falta_so_enquanto_falta(client, eng):
    from app import registro_envios
    conn = db.get_conn()
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-12-01", "Certidões", "erro",
                           "Sua conta Microsoft não está conectada: conecte em Minha conta")
    correio.arquivo_token(eng["id"]).unlink()
    assert registro_envios.listar(conn, "7")["envios"][0]["falha"]["texto"] == \
        "A conta de quem envia não estava conectada: a pessoa precisa conectar em Minha conta."
    conn.close()


def test_dia_util_sem_nada_a_cobrar_fecha_as_cobrancas_que_nao_sairam(client, eng, monkeypatch):
    """As certidoes foram renovadas antes de a cobranca sair: a rodada do dia substitui as anteriores mesmo sem
    e-mail. Fora do dia util, antes das 8h ou com certidao a renovar, a falha continua aberta."""
    from app import cobranca_certidoes, monitoramento, registro_envios
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                     (json.dumps({"para": ["resp@exemplo.com.br"], "enviada_por": [eng["email"]]}),))
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-11-30", "Certidões", "erro")
    falhas_envio.registrar(conn, eng["id"], "protocolo", "protocolo:3", "Nota", "reconectar")
    a_renovar = [{"tipo_id": conn.execute("SELECT id FROM certidao_tipos LIMIT 1").fetchone()[0],
                  "entidade_id": conn.execute("SELECT id FROM entidades LIMIT 1").fetchone()[0], "entidade": "Empresa",
                  "tipo": "FGTS", "situacao": "faltando", "validade": None, "proximo_protocolo": None, "link_emissao": None}]
    monkeypatch.setattr(cobranca_certidoes.documentos, "renovar_agora", lambda conn, hoje: a_renovar)
    _token_recusado(monkeypatch)
    assert cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 1, 9)) == []
    assert len(falhas_envio.abertas(conn, "cobranca_certidoes")) == 2      # com certidao a renovar, segue aberta
    a_renovar.clear()
    for cedo in (datetime.datetime(2026, 12, 2, 7), datetime.datetime(2026, 12, 5, 9)):      # antes das 8h; sabado
        cobranca_certidoes.rodada(conn, cedo)
    assert len(falhas_envio.abertas(conn, "cobranca_certidoes")) == 2
    assert cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 2, 9)) == []
    assert [f["tipo"] for f in falhas_envio.abertas(conn)] == ["protocolo"]
    falhas_envio.limpar_recusa(conn, eng["id"])
    e = next(s for s in monitoramento.situacao(conn)["servicos"] if s["chave"] == "emails")
    assert (e["nivel"], e["linhas"][0]["nao_enviados"]) == ("ok", 0)
    assert not any(x["tipo"] == "certidao" for x in registro_envios.listar(conn, "7")["envios"])
    conn.close()


def test_cobranca_que_falha_com_a_conta_boa_tambem_marca_o_cartao(client, eng):
    from app import monitoramento
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                     (json.dumps({"para": ["resp@exemplo.com.br"], "enviada_por": [eng["email"]]}),))
    falhas_envio.registrar(conn, eng["id"], "cobranca_certidoes", "renovar 2026-12-01", "Certidões", "erro", "sem resposta")
    e = next(s for s in monitoramento.situacao(conn)["servicos"] if s["chave"] == "emails")
    assert (e["nivel"], e["linhas"][0]["selo"], e["contas_conectadas"]) == ("falha", "Não enviada", 1)
    conn.close()


# --- status: remetente da cobranca, envio desligado, redirecionamento ----------------------------------------

def _cobranca_no_cadastro(conn, email, monkeypatch):
    """Cobranca configurada e uma certidao a renovar."""
    from app import cobranca_certidoes
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                     (json.dumps({"para": ["resp@exemplo.com.br"], "enviada_por": [email]}),))
    item = {"tipo_id": conn.execute("SELECT id FROM certidao_tipos LIMIT 1").fetchone()[0],
            "entidade_id": conn.execute("SELECT id FROM entidades LIMIT 1").fetchone()[0], "entidade": "Empresa",
            "tipo": "FGTS", "situacao": "faltando", "validade": None, "proximo_protocolo": None, "link_emissao": None}
    monkeypatch.setattr(cobranca_certidoes.documentos, "renovar_agora", lambda conn, hoje: [item])


def _onde_aparece(conn, eng):
    from app import monitoramento, registro_envios
    e = next(s for s in monitoramento.situacao(conn)["servicos"] if s["chave"] == "emails")
    return (e["nivel"], e["linhas"][0]["selo"],
            [i["titulo"] for i in sino.itens(conn, {"id": eng["id"], "perfil": "admin"}) if "Cobrança" in i["titulo"]],
            [x["falha"]["texto"] for x in registro_envios.listar(conn, "7")["envios"] if x.get("falha")])


@pytest.mark.parametrize("pagina_em", ["login", "graph"])
def test_pagina_no_lugar_da_microsoft_e_cobranca_nao_enviada(client, eng, monkeypatch, pagina_em):
    """Um filtro da rede responde uma pagina (HTTP 200) no lugar da Microsoft: a cobranca nao saiu, e o cartao, o sino e
    Envios dizem isso; a rodada seguinte tenta de novo."""
    from app import cobranca_certidoes
    pagina, token = b"<html><body>Acesso bloqueado</body></html>", b'{"access_token": "A", "expires_in": 3600}'
    monkeypatch.setattr(graph, "_post_form", _POST_FORM)
    monkeypatch.setattr(correio, "_http", _HTTP)
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **k: contextlib.closing(
        io.BytesIO(pagina if pagina_em == "login" else token)))
    monkeypatch.setattr(graph._SEM_REDIRECT, "open", lambda *a, **k: contextlib.closing(io.BytesIO(pagina)))
    conn = db.get_conn()
    _cobranca_no_cadastro(conn, eng["email"], monkeypatch)
    for minuto in (0, 10):
        assert cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 1, 9, minuto)) == []
    assert falhas_envio.abertas(conn)[0]["tentativas"] == 2
    assert _onde_aparece(conn, eng) == ("falha", "Não enviada", ["Cobrança de certidões: 1 e-mail não enviado"],
                                        ["O serviço de e-mail não respondeu."])
    conn.close()


def test_cobranca_que_para_por_qualquer_erro_antes_do_envio_fica_registrada(client, eng, monkeypatch):
    """Ninguem ve este envio na hora: o erro que ninguem previu tambem vira e-mail nao enviado. O que pode ter saido
    nao: ele segura a reserva do dia."""
    from app import cobranca_certidoes
    conn = db.get_conn()
    _cobranca_no_cadastro(conn, eng["email"], monkeypatch)

    def quebra(erro):
        def cliente(*a, **k):
            raise erro
        monkeypatch.setattr(correio, "cliente", cliente)
    quebra(KeyError("id"))
    with pytest.raises(KeyError):                                # a rodada segue para o log, como antes
        cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 1, 9))
    assert _onde_aparece(conn, eng) == ("falha", "Não enviada", ["Cobrança de certidões: 1 e-mail não enviado"],
                                        ["O envio pelo serviço de e-mail falhou; o detalhe está no log do servidor."])
    quebra(correio.EnvioIncerto(None, "x", ["resp@exemplo.com.br"]))
    assert cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 2, 9)) == []
    assert len(falhas_envio.abertas(conn)) == 1
    conn.close()


def test_cobranca_com_o_redirecionamento_de_teste_mal_escrito_fica_registrada(client, eng, monkeypatch):
    """O desvio dos e-mails para teste ficou com um endereco que nao se le: nada sai, e o cartao, o sino e Envios dizem isso
    da cobranca, que ninguem ve na hora. Quem clica em enviar recebe a recusa na tela, e nada se registra."""
    from app import cobranca_certidoes
    monkeypatch.setenv("DASH_EMAIL_REDIRECIONAR", "endereco sem arroba")
    conn = db.get_conn()
    _cobranca_no_cadastro(conn, eng["email"], monkeypatch)
    assert cobranca_certidoes.rodada(conn, datetime.datetime(2026, 12, 1, 9)) == []
    assert _onde_aparece(conn, eng) == ("falha", "Não enviada", ["Cobrança de certidões: 1 e-mail não enviado"],
                                        ["O redirecionamento de teste está mal configurado: nada foi enviado."])
    with pytest.raises(correio.RedirecionamentoInvalido):
        correio.enviar_e_registrar(conn, {"id": eng["id"], "email": eng["email"]}, "protocolo", ["orgao@exemplo.com.br"], [],
                                   "Nota", "<p>x</p>", [], falha={"chave": "protocolo:1"})
    assert [f["tipo"] for f in falhas_envio.abertas(conn)] == ["cobranca_certidoes"]
    conn.close()


def test_status_diz_quem_envia_a_cobranca_e_o_envio_desligado(client, eng, monkeypatch):
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                     (json.dumps({"para": ["x@exemplo.com.br"], "enviada_por": ["ENGENHARIA@exemplo.com.br"]}),))
    conn.close()
    st = client.get("/api/correio/status").json()
    assert st["remetente_cobranca"] is True and st["envio_desligado"] is False and st["redirecionado_para"] is None
    monkeypatch.setenv("DASH_EMAIL_REDIRECIONAR", "homologacao@exemplo.com.br")
    from app import instalacao
    monkeypatch.setattr(instalacao, "ligada", lambda: False)
    st = client.get("/api/correio/status").json()
    assert st["envio_desligado"] is True and st["redirecionado_para"] == "homologacao@exemplo.com.br"


def test_teste_de_envio_diz_a_causa_pelo_codigo(client, eng, monkeypatch):
    from app import instalacao
    monkeypatch.setattr(instalacao, "exigir_envio", lambda: (_ for _ in ()).throw(instalacao.EnvioDesligado()))
    r = client.post("/api/correio/teste")
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "envio_desligado"
    monkeypatch.setattr(instalacao, "exigir_envio", lambda: None)
    _token_recusado(monkeypatch)
    r = client.post("/api/correio/teste")
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "reconectar"
    assert client.get("/api/correio/status").json()["recusa"] is not None


# --- senha: a conta suspensa ----------------------------------------------------------------------------------

def test_quinto_erro_da_senha_atual_diz_conta_suspensa_e_a_sessao_continua(client, eng):
    for _ in range(4):
        r = client.post("/api/auth/senha", json={"senha_atual": "errada-1234", "senha_nova": "outra-senha-forte"})
        assert r.status_code == 422 and r.json()["detail"] == "Senha atual não confere"
    r = client.post("/api/auth/senha", json={"senha_atual": "errada-1234", "senha_nova": "outra-senha-forte"})
    assert r.status_code == 422 and r.json()["detail"] == {"mensagem": "Conta temporariamente suspensa.", "codigo": "conta_suspensa"}
    # com a conta suspensa, mesmo a senha certa recusa com a mesma frase; a sessao segue valendo
    r = client.post("/api/auth/senha", json={"senha_atual": SENHA, "senha_nova": "outra-senha-forte"})
    assert r.json()["detail"]["codigo"] == "conta_suspensa"
    assert client.get("/api/auth/eu").status_code == 200


# --- ultimos acessos: a coluna Local --------------------------------------------------------------------------

def test_local_pela_faixa_do_escritorio_do_cadastro_e_da_variavel(client, monkeypatch):
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('rede_escritorio', ?)", (json.dumps(["172.16.10.0/24"]),))
    redes = seguranca.redes_do_escritorio(conn)
    assert seguranca.local_do_endereco(redes, "172.16.10.23") == "escritorio"
    assert seguranca.local_do_endereco(redes, "203.0.113.9") == "fora"
    assert seguranca.local_do_endereco(redes, None) is None
    assert seguranca.local_do_endereco(redes, "nao-e-ip") == "fora"
    monkeypatch.setenv("DASH_REDE_ESCRITORIO", "192.168.77.0/24, faixa-ruim")
    redes = seguranca.redes_do_escritorio(conn)
    assert seguranca.local_do_endereco(redes, "192.168.77.5") == "escritorio"
    assert seguranca.local_do_endereco(redes, "172.16.10.5") == "escritorio"
    conn.close()


def test_meus_acessos_trazem_o_local_e_nao_o_endereco(client, eng, monkeypatch):
    monkeypatch.setenv("DASH_REDE_ESCRITORIO", "127.0.0.0/8")
    a = client.get("/api/auth/acessos").json()
    assert a and "origem" not in a[0]
    assert {x["local"] for x in a} <= {"escritorio", "fora", None}


# --- a migracao ------------------------------------------------------------------------------------------------

def test_migracao_108_roda_de_novo_sem_perder_nada(client, eng):
    conn = db.get_conn()
    falhas_envio.registrar(conn, eng["id"], "protocolo", "protocolo:1", "Nota", "reconectar")
    sql = (db.MIGRATIONS_DIR / "108_falhas_de_envio.sql").read_text(encoding="utf-8")
    conn.executescript(sql)
    assert conn.execute("SELECT COUNT(*) FROM envios_falhos").fetchone()[0] == 1
    conn.close()

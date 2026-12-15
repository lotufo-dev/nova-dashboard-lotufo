"""Tempo de cada rota da API no log (issue #1008, etapa 1)."""
import logging

from app import tempo_rotas


def _linhas(caplog):
    return [r for r in caplog.records if r.name == "app.tempo_rotas"]


def test_cada_pedido_da_api_registra_o_molde_da_rota_o_status_e_o_tempo(client_admin, caplog):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    client_admin.get("/api/contratos/987654")
    linha = _linhas(caplog)[-1]
    texto = linha.getMessage()
    assert " GET /api/contratos/{" in texto and texto.endswith(" ms")
    assert "987654" not in texto   # o id nao entra: a rota soma os pedidos da mesma tela


def test_rota_acima_do_limite_sai_como_aviso(client_admin, caplog, monkeypatch):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    relogio = iter([0.0, 2.5])     # 2500 ms entre a chegada e o inicio da resposta
    monkeypatch.setattr(tempo_rotas, "_relogio", lambda: next(relogio, 2.5))
    client_admin.get("/api/health")
    linha = _linhas(caplog)[-1]
    assert linha.levelno == logging.WARNING
    assert linha.getMessage() == "rota lenta GET /api/health 200 2500 ms"


def test_caminho_sem_rota_nao_entra_cru_e_fora_da_api_nao_conta(client, caplog):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    client.get("/api/nao-existe/123")
    assert " GET (sem rota) 404 " in _linhas(caplog)[-1].getMessage()   # "rota" ou "rota lenta", conforme a maquina
    antes = len(_linhas(caplog))
    client.get("/nao-e-api")
    assert len(_linhas(caplog)) == antes


def test_limite_pela_variavel_e_valor_ruim_volta_ao_padrao(monkeypatch):
    monkeypatch.setenv("DASH_ROTA_LENTA_MS", "300")
    assert tempo_rotas.limite_ms() == 300
    monkeypatch.setenv("DASH_ROTA_LENTA_MS", "abc")
    assert tempo_rotas.limite_ms() == tempo_rotas.LENTA_PADRAO_MS


def test_resumo_do_log_poe_as_mais_lentas_primeiro(tmp_path, capsys):
    base = "2026-12-15 10:00:00,000 {nivel} app.tempo_rotas: {msg}\n"
    linhas = [base.format(nivel="INFO", msg=f"rota GET /api/inicio 200 {ms} ms") for ms in (10, 20, 30, 40)]
    linhas += [base.format(nivel="WARNING", msg="rota lenta GET /api/financeiro/fechamento 200 1800 ms"),
               base.format(nivel="INFO", msg="rota GET /api/financeiro/fechamento 200 900 ms"),
               "2026-12-15 10:00:01,000 INFO uvicorn.access: 127.0.0.1 - \"GET /api/inicio\" 200\n"]
    r = tempo_rotas.resumo(linhas)
    assert [x["rota"] for x in r] == ["/api/financeiro/fechamento", "/api/inicio"]
    assert r[0] == {"metodo": "GET", "rota": "/api/financeiro/fechamento", "pedidos": 2, "mediana_ms": 900,
                    "p95_ms": 1800, "max_ms": 1800}
    assert r[1]["mediana_ms"] == 20 and r[1]["p95_ms"] == 40 and r[1]["pedidos"] == 4

    (tmp_path / "dashboard.log").write_text("".join(linhas), encoding="utf-8")
    (tmp_path / "dashboard.log.2026-12-14").write_text(base.format(nivel="INFO", msg="rota GET /api/inicio 200 50 ms"),
                                                       encoding="utf-8")
    assert tempo_rotas.main([str(tmp_path / "dashboard.log*")]) == 0   # o padrao cru, como chega do PowerShell
    saida = capsys.readouterr().out.splitlines()
    assert saida[1].endswith("GET /api/financeiro/fechamento")
    assert "GET /api/inicio" in saida[2] and saida[2].split()[3] == "5"


# #1044: a abertura das telas medida no navegador de quem usa

def test_medida_da_tela_vai_para_o_log_com_o_perfil_e_sem_virar_rota(client_admin, caplog):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    r = client_admin.post("/api/velocidade", json={"tela": "medicao", "tipo": "entrada", "abrir_ms": 1234,
                                                   "dados_ms": 1100, "conteudo_ms": 800})
    assert r.status_code == 204
    linhas = [x.getMessage() for x in _linhas(caplog)]
    assert linhas == ["tela medicao entrada admin 1234 ms dados 1100 ms conteudo 800 ms"]   # sem "rota POST ..."


def test_tela_acima_do_limite_sai_como_aviso_e_sem_lcp_vai_traco(client_admin, caplog, monkeypatch):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    monkeypatch.setenv("DASH_TELA_LENTA_MS", "2000")
    client_admin.post("/api/velocidade", json={"tela": "obra/medicoes", "tipo": "navegacao", "abrir_ms": 2500,
                                               "dados_ms": 2400})
    linha = _linhas(caplog)[-1]
    assert linha.levelno == logging.WARNING
    assert linha.getMessage() == "tela lenta obra/medicoes navegacao admin 2500 ms dados 2400 ms conteudo - ms"


def test_medida_exige_sessao_e_csrf_e_recusa_nome_ou_tempo_fora_do_molde(client, client_admin, caplog):
    caplog.set_level(logging.INFO, logger="app.tempo_rotas")
    boa = {"tela": "inicio", "tipo": "entrada", "abrir_ms": 10, "dados_ms": 5}
    for ruim in ({"tela": "obra/7 x"}, {"tela": "Contratante/SINFRA"}, {"tipo": "outro"}, {"abrir_ms": -1},
                 {"dados_ms": 10_000_000}):
        assert client_admin.post("/api/velocidade", json={**boa, **ruim}).status_code == 422
    csrf = client_admin.headers.pop("X-CSRF-Token")
    assert client_admin.post("/api/velocidade", json=boa).status_code == 403
    client_admin.headers["X-CSRF-Token"] = csrf
    assert not any(x.getMessage().startswith("tela") for x in _linhas(caplog))


def test_resumo_poe_as_telas_ao_lado_das_rotas():
    base = "2026-12-15 10:00:00,000 {nivel} app.tempo_rotas: {msg}\n"
    linhas = [base.format(nivel="INFO", msg="rota GET /api/inicio 200 40 ms"),
              base.format(nivel="INFO", msg="tela inicio entrada engenharia 900 ms dados 700 ms conteudo 600 ms"),
              base.format(nivel="WARNING", msg="tela lenta inicio entrada diretoria 3500 ms dados 3300 ms conteudo - ms"),
              base.format(nivel="INFO", msg="tela inicio navegacao admin 300 ms dados 250 ms conteudo - ms")]
    r = tempo_rotas.resumo(linhas)
    assert r[0] == {"metodo": "TELA", "rota": "inicio (entrada)", "pedidos": 2, "mediana_ms": 900, "p95_ms": 3500,
                    "max_ms": 3500}
    assert [x["rota"] for x in r] == ["inicio (entrada)", "inicio (navegacao)", "/api/inicio"]

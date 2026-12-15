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

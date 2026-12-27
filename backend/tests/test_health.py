import errno
import io

import pytest


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    corpo = r.json()
    assert corpo["status"] == "ok" and corpo["banco"] == "ok"
    assert "ultimo_snapshot" in corpo["backup"]
    # issue #417: os testes rodam como dev (conftest)
    assert (corpo["instalacao"], corpo["instalacao_motivo"]) == ("dev", None)


def test_health_mostra_tls_pelo_esquema_do_pedido(client):
    # issue #425: a producao em HTTPS mostra `tls: true`; o que vale e' como o pedido chegou, nao a variavel
    from fastapi.testclient import TestClient
    assert client.get("/api/health").json()["tls"] is False
    assert TestClient(client.app, base_url="https://testserver").get("/api/health").json()["tls"] is True


def test_health_mostra_o_commit_de_7_caracteres(client, monkeypatch):
    from app import integridade
    monkeypatch.setattr(integridade, "_commit", "abc1234")
    monkeypatch.setattr(integridade, "_commit_lido", True)
    assert client.get("/api/health").json()["commit"] == "abc1234"


def test_commit_atual_le_o_head_do_clone(monkeypatch):
    from app import integridade
    monkeypatch.setattr(integridade, "_commit_lido", False)
    monkeypatch.setattr(integridade, "commit_do_clone", lambda clone: "0123456789abcdef")
    assert integridade.commit_atual() == "0123456"


def _app_de_verdade(tmp_path, monkeypatch, maquina="MAQUINA-TESTE"):
    """App fora do dev, com o banco em <raiz>/dados: a instalacao e' conferida de verdade na subida."""
    from fastapi.testclient import TestClient
    from app.main import create_app
    monkeypatch.delenv("DASH_DEV", raising=False)
    monkeypatch.delenv("DASH_INSTALACAO_ARQUIVO", raising=False)
    from app import instalacao
    monkeypatch.setattr(instalacao, "maquina_atual", lambda: maquina)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "dados" / "dashboard.db"))
    monkeypatch.setenv("DASH_SEM_JOBS", "1")
    monkeypatch.setenv("DASH_SEM_FRONTEND", "1")
    return TestClient(create_app())


def _assinar_para(tmp_path, monkeypatch, maquina):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from app import instalacao
    privada = Ed25519PrivateKey.generate()
    monkeypatch.setattr(instalacao, "CHAVE_PUBLICA", privada.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii"))
    arquivo = tmp_path / "segredos" / "instalacao.json"
    arquivo.parent.mkdir(parents=True)
    arquivo.write_bytes(instalacao.assinar(privada, maquina))


@pytest.mark.instalacao_real
def test_health_200_no_modo_copia_com_o_motivo_e_sem_caminho(tmp_path, monkeypatch):
    """O watchdog so' olha o 200: no modo copia ele nao pode reiniciar o servidor em laco."""
    with _app_de_verdade(tmp_path, monkeypatch) as c:
        r = c.get("/api/health")
    assert r.status_code == 200
    corpo = r.json()
    assert (corpo["status"], corpo["banco"]) == ("ok", "ok")
    assert (corpo["instalacao"], corpo["instalacao_motivo"]) == ("nao-autorizada", "ausente")
    assert str(tmp_path) not in r.text and "instalacao.json" not in r.text and "segredos" not in r.text


@pytest.mark.instalacao_real
@pytest.mark.parametrize("assinado_para, motivo", [("MAQUINA-TESTE", None), ("OUTRA-MAQUINA", "maquina")])
def test_health_com_o_arquivo_assinado(tmp_path, monkeypatch, assinado_para, motivo):
    _assinar_para(tmp_path, monkeypatch, assinado_para)
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "dados" / "dashboard.db"))
    from app import auth, db            # no servidor oficial, banco sem ninguem nao sobe (`backup.exigir_banco`)
    conn = db.get_conn()
    db.migrate(conn)
    auth.criar_usuario(conn, "Admin", "admin@lotufo.com", "senha-forte-123", "admin")
    conn.close()
    with _app_de_verdade(tmp_path, monkeypatch) as c:
        r = c.get("/api/health")
    assert r.status_code == 200
    assert (r.json()["instalacao"], r.json()["instalacao_motivo"]) == \
        ("autorizada" if motivo is None else "nao-autorizada", motivo)


def test_health_acusa_copia_dos_arquivos_que_nao_termina(client, monkeypatch):
    # issue #55 / S1: o prazo e' conferido na leitura do health, nao pelo worker travado
    import time
    from app import backup
    monkeypatch.setattr(backup, "_arquivos_fase", "local")
    monkeypatch.setattr(backup, "_arquivos_desde", time.monotonic() - 3 * 3600)
    corpo = client.get("/api/health").json()
    assert corpo["backup"]["ultima_copia_arquivos_erro"] == "a cópia está rodando há 3 horas sem terminar"


def test_health_503_quando_o_banco_nao_responde(client, monkeypatch):
    import sqlite3
    from app import db
    def quebrada():
        raise sqlite3.OperationalError("unable to open database file")
    monkeypatch.setattr(db, "get_conn", quebrada)
    r = client.get("/api/health")
    assert r.status_code == 503 and r.json()["status"] == "erro"


def test_logs_em_arquivo_quando_DASH_LOG_DIR(tmp_path, monkeypatch):
    import logging
    from app import logs
    monkeypatch.setenv("DASH_LOG_DIR", str(tmp_path / "logs"))
    arquivo = logs.configurar()
    logs.configurar()  # segunda chamada nao duplica handler
    try:
        logging.getLogger("uvicorn.error").info("subiu")
        logging.getLogger("app.backup").error("falhou")
        for h in logging.getLogger("uvicorn").handlers:
            h.flush()
        texto = arquivo.read_text(encoding="utf-8")
        assert texto.count("subiu") == 1 and "falhou" in texto
    finally:
        for nome in logs._LOGGERS:
            lg = logging.getLogger(nome)
            for h in [h for h in lg.handlers if h.get_name() == logs._NOME_HANDLER]:
                lg.removeHandler(h); h.close()
            if nome:
                lg.propagate = True


@pytest.fixture
def log_em_arquivo(tmp_path, monkeypatch):
    """O log em arquivo ligado, com teto pequeno; devolve o caminho e desliga no fim."""
    import logging
    from app import logs
    monkeypatch.setenv("DASH_LOG_DIR", str(tmp_path / "logs"))
    monkeypatch.setattr(logs, "TETO_DO_DIA", 20_000, raising=False)
    yield logs.configurar()
    for nome in logs._LOGGERS:
        lg = logging.getLogger(nome)
        for h in [h for h in lg.handlers if h.get_name() == logs._NOME_HANDLER]:
            lg.removeHandler(h); h.close()
        if nome:
            lg.propagate = True


def _acesso_uvicorn(caminho, metodo="GET"):
    import logging
    logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "10.0.0.9:50000", metodo, caminho, "1.1", 404)


def test_log_corta_o_endereco_longo_do_pedido(log_em_arquivo):
    _acesso_uvicorn("/api/" + "a" * 15_000)
    _acesso_uvicorn("/api/obras?busca=ponte")
    longa, curta = log_em_arquivo.read_text(encoding="utf-8").splitlines()
    assert len(longa) < 700 and '"GET /api/aaa' in longa and longa.endswith('... HTTP/1.1" 404')
    assert curta.endswith('10.0.0.9:50000 - "GET /api/obras?busca=ponte HTTP/1.1" 404')


def test_log_corta_o_metodo_longo_do_pedido(log_em_arquivo, client):
    """O servidor aceita qualquer palavra no lugar do metodo, e ela entra na linha de acesso e na do tempo da rota."""
    _acesso_uvicorn("/api/x", metodo="A" * 15_000)
    client.request("B" * 15_000, "/api/x")
    client.request("OPTIONS", "/api/x")
    linhas = log_em_arquivo.read_text(encoding="utf-8").splitlines()
    acesso = next(li for li in linhas if "uvicorn.access" in li)
    rotas = [li for li in linhas if "app.tempo_rotas" in li]
    assert len(acesso) < 200 and acesso.endswith('/api/x HTTP/1.1" 404')
    assert len(rotas) == 2 and len(rotas[0]) < 200 and "BBB" in rotas[0] and " OPTIONS " in rotas[1]


def test_log_do_dia_para_no_teto_avisa_uma_vez_e_guarda_lugar_para_os_erros(log_em_arquivo):
    import logging
    for _ in range(2_000):
        _acesso_uvicorn("/api/nada")
    cheio = log_em_arquivo.stat().st_size
    texto = log_em_arquivo.read_text(encoding="utf-8")
    assert cheio <= 20_000 + 300 and texto.count("teto do dia") == 1
    logging.getLogger("app.backup").error("copia falhou")
    assert "copia falhou" in log_em_arquivo.read_text(encoding="utf-8")
    for _ in range(2_000):
        logging.getLogger("app.backup").error("copia falhou de novo")
    assert log_em_arquivo.stat().st_size <= 40_000 + 300      # o lugar dos erros tambem tem fim


def test_log_volta_a_gravar_no_arquivo_do_dia_seguinte(log_em_arquivo):
    import logging
    for _ in range(2_000):
        _acesso_uvicorn("/api/nada")
    handler = next(h for h in logging.getLogger().handlers if h.get_name() == "dashboard-arquivo")
    handler.rolloverAt = 0  # passou da meia-noite
    _acesso_uvicorn("/api/amanheceu")
    texto = log_em_arquivo.read_text(encoding="utf-8")
    assert "/api/amanheceu" in texto and "/api/nada" not in texto
    assert len(list(log_em_arquivo.parent.glob("dashboard.log.*"))) == 1


class _DiscoQueEnche(io.FileIO):
    """O arquivo de log num disco que enche: com `cheio`, toda gravacao falha como no disco sem espaco."""
    cheio = False

    def write(self, dados):
        if self.cheio:
            raise OSError(errno.ENOSPC, "No space left on device")
        return super().write(dados)


def test_log_que_nao_consegue_gravar_nao_derruba_quem_chamou(log_em_arquivo, monkeypatch):
    import logging
    monkeypatch.setattr(logging, "raiseExceptions", False)   # so' cala o relato no stderr
    handler = next(h for h in logging.getLogger().handlers if h.get_name() == "dashboard-arquivo")
    handler.stream.close()
    disco = _DiscoQueEnche(log_em_arquivo, "a")
    handler.stream = io.TextIOWrapper(io.BufferedWriter(disco), encoding="utf-8")
    log = logging.getLogger("app.backup")
    log.info("antes")
    disco.cheio = True
    for i in range(500):
        log.info("sem espaco %d", i)       # nenhuma chamada pode levantar erro
        log.error("sem espaco %d", i)
    disco.cheio = False
    log.info("voltou o espaco")
    texto = log_em_arquivo.read_text(encoding="utf-8")
    assert "antes" in texto and "voltou o espaco" in texto


def test_log_sem_o_tamanho_do_arquivo_nao_derruba_quem_chamou(log_em_arquivo, monkeypatch):
    import logging
    from app import logs
    monkeypatch.setattr(logging, "raiseExceptions", False)

    def falha(*_):
        raise OSError(errno.EIO, "Input/output error")

    monkeypatch.setattr(logs.os, "fstat", falha)
    logging.getLogger("app.backup").info("linha de rotina")


def test_app_sobe_sem_modulo_de_robo(tmp_path, monkeypatch):
    """Spec §15.2: o robo das federais saiu. Nenhum atributo dele pode sobrar no app."""
    import importlib
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.setenv("DASH_SEM_JOBS", "1")
    monkeypatch.setenv("DASH_SEM_FRONTEND", "1")
    import app.main as m
    importlib.reload(m)
    assert not hasattr(m, "robo_mod")
    with pytest.raises(ModuleNotFoundError):
        importlib.import_module("app.robo_certidoes")

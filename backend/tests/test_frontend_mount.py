"""O mount do build React em "/" nao pode engolir a API.

Este teste roda com DASH_SEM_FRONTEND DESLIGADO (ao contrario da fixture `client`),
com um dist temporario, para fixar a ordem: routers primeiro, mount depois.
"""
from fastapi.testclient import TestClient

from app.main import create_app

INDEX = "<!doctype html><html><head><title>Dashboard Lotufo</title></head><body><div id=\"root\"></div></body></html>"

def _app_com_dist(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("DASH_SEM_JOBS", "1")
    monkeypatch.delenv("DASH_SEM_FRONTEND", raising=False)
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text(INDEX, encoding="utf-8")
    monkeypatch.setenv("DASH_DIST_PATH", str(dist))
    return create_app()

def test_api_vence_o_mount_e_raiz_serve_o_index(tmp_path, monkeypatch):
    with TestClient(_app_com_dist(tmp_path, monkeypatch)) as c:
        saude = c.get("/api/health")
        assert saude.status_code == 200
        assert saude.json()["status"] == "ok"

        raiz = c.get("/")
        assert raiz.status_code == 200
        assert "Dashboard Lotufo" in raiz.text
        assert raiz.headers["content-type"].startswith("text/html")

def test_caminho_desconhecido_continua_404(tmp_path, monkeypatch):
    # html=True serve o index so em caminho de diretorio ("/"): /api/* inexistente
    # continua 404 (nao vira index.html).
    with TestClient(_app_com_dist(tmp_path, monkeypatch)) as c:
        assert c.get("/api/nao-existe").status_code == 404

def test_caminho_de_tela_serve_o_index(tmp_path, monkeypatch):
    # Fase 3,5: o frontend tem URL por tela. F5 em "/contratos/7/protocolo" tem que
    # devolver o index (o roteador do React resolve o caminho); arquivo com extensao
    # inexistente continua 404 -- um index no lugar de um .js quebraria a pagina.
    with TestClient(_app_com_dist(tmp_path, monkeypatch)) as c:
        for caminho in ("/painel", "/contratos/7", "/contratos/7/protocolo", "/certidoes"):
            r = c.get(caminho)
            assert r.status_code == 200, caminho
            assert "Dashboard Lotufo" in r.text
        assert c.get("/assets/nao-existe.js").status_code == 404
        assert c.get("/api/nao-existe").status_code == 404
        assert c.get("/api").status_code == 404   # o namespace inteiro, inclusive a raiz dele


# --- issue #947: compressao e cache do que o servidor entrega -------------------------------------------------------

def _dist_com_arquivos(tmp_path, monkeypatch):
    app = _app_com_dist(tmp_path, monkeypatch)
    dist = tmp_path / "dist"
    (dist / "assets").mkdir()
    (dist / "assets" / "index-AbC123.js").write_text("const obra = 'Obra A';\n" * 400, encoding="utf-8")
    (dist / "favicon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    return app


def test_arquivo_com_hash_fica_no_navegador_e_o_index_e_conferido_a_cada_uso(tmp_path, monkeypatch):
    # o nome de tudo em assets/ leva o hash do conteudo: guarda por um ano. O index aponta para os arquivos da versao no
    # ar: se o navegador o guardasse, a tela velha continuaria depois do deploy
    with TestClient(_dist_com_arquivos(tmp_path, monkeypatch)) as c:
        js = c.get("/assets/index-AbC123.js")
        assert js.status_code == 200 and js.headers["cache-control"] == "public, max-age=31536000, immutable"
        for caminho in ("/", "/index.html", "/contratos/7/protocolo", "/assets/caminho-de-tela"):
            r = c.get(caminho)
            assert r.status_code == 200 and r.headers["cache-control"] == "no-cache", caminho
        # o que nao e' pagina nem tem hash no nome (o favicon, as fontes, o logo) fica um dia
        assert c.get("/favicon.svg").headers["cache-control"] == "public, max-age=86400"
        # conferido pelo ETag: sem mudanca, 304 sem corpo, ainda sem guardar
        igual = c.get("/", headers={"If-None-Match": c.get("/").headers["etag"]})
        assert igual.status_code == 304 and igual.headers["cache-control"] == "no-cache" and igual.content == b""
        # o erro nao leva a ordem de guardar: o .js que falta hoje pode existir na versao seguinte
        falta = c.get("/assets/nao-existe.js")
        assert falta.status_code == 404 and "cache-control" not in falta.headers
        # o que vem da API nao fica no navegador: ver test_o_navegador_nao_guarda_o_que_vem_da_api
        assert c.get("/api/health").headers["cache-control"] == "no-store"


def test_o_navegador_nao_guarda_o_que_vem_da_api(tmp_path, monkeypatch):
    """Sem a ordem, o navegador guardava o arquivo por um decimo da idade dele: a carta montada de novo vinha a velha, e
    depois de Sair o arquivo ainda abria. A rota que diz outra coisa fica com o que ela diz."""
    from starlette.responses import FileResponse, JSONResponse
    from starlette.routing import Route
    app = _app_com_dist(tmp_path, monkeypatch)
    pdf = tmp_path / "carta.pdf"
    pdf.write_bytes(b"%PDF-1.4 carta")
    app.router.routes.insert(0, Route("/api/prova/carta", lambda request: FileResponse(pdf)))
    app.router.routes.insert(0, Route("/api/prova/propria", lambda request: JSONResponse({}, headers={"Cache-Control": "private, max-age=60"})))
    with TestClient(app) as c:
        carta = c.get("/api/prova/carta")
        assert carta.status_code == 200 and carta.headers.get("cache-control") == "no-store"
        assert c.get("/api/prova/propria").headers["cache-control"] == "private, max-age=60"
        assert c.get("/api/nao-existe").headers.get("cache-control") == "no-store"


def test_texto_sai_comprimido_e_o_que_ja_e_comprimido_passa_como_esta(tmp_path, monkeypatch):
    from starlette.responses import JSONResponse, Response
    from starlette.routing import Route
    app = _app_com_dist(tmp_path, monkeypatch)
    dist = tmp_path / "dist"
    (dist / "assets").mkdir()
    texto = "const obra = 'Obra A';\n" * 400
    (dist / "assets" / "index-AbC123.js").write_text(texto, encoding="utf-8")
    corpo = b"%PDF-1.7 " + b"0123456789" * 500
    grande = {"linhas": [{"obra": "Obra A", "valor_centavos": 100_001 + n} for n in range(300)]}
    # rotas de prova, registradas antes do mount do frontend (que fica por ultimo e engole o que vier depois)
    app.router.routes.insert(0, Route("/api/prova/pdf", lambda request: Response(corpo, media_type="application/pdf")))
    app.router.routes.insert(0, Route("/api/prova/json", lambda request: JSONResponse(grande)))
    app.router.routes.insert(0, Route("/api/auth/prova", lambda request: JSONResponse({**grande, "csrf": "segredo"})))
    with TestClient(app) as c:
        js = c.get("/assets/index-AbC123.js")
        assert js.headers["content-encoding"] == "gzip" and js.text == texto
        assert int(js.headers["content-length"]) < len(texto) // 4
        assert "Accept-Encoding" in js.headers["vary"]
        j = c.get("/api/prova/json")
        assert j.headers["content-encoding"] == "gzip" and j.json() == grande
        # resposta pequena (o health) e arquivo ja' comprimido (o PDF) saem como estao
        assert "content-encoding" not in c.get("/api/health").headers
        pdf = c.get("/api/prova/pdf")
        assert "content-encoding" not in pdf.headers and pdf.content == corpo
        # a resposta que leva o codigo de CSRF (`/api/auth/`) nunca sai comprimida, por maior que seja (BREACH)
        auth = c.get("/api/auth/prova")
        assert "content-encoding" not in auth.headers and auth.json()["csrf"] == "segredo"
        # o navegador (ou o robo) que nao aceita gzip recebe o texto cru
        cru = c.get("/assets/index-AbC123.js", headers={"Accept-Encoding": "identity"})
        assert "content-encoding" not in cru.headers and cru.text == texto


def test_nenhuma_pagina_de_fora_poe_a_dashboard_numa_moldura(tmp_path, monkeypatch):
    # outra porta da mesma maquina conta como o mesmo site para o cookie: a pagina dela mostrava a dashboard ja' logada,
    # com os botoes de envio por baixo de um botao falso
    with TestClient(_app_com_dist(tmp_path, monkeypatch)) as c:
        for caminho, status in (("/", 200), ("/obras/7", 200), ("/api/health", 200), ("/api/auth/eu", 401), ("/api/nao-existe", 404)):
            r = c.get(caminho)
            assert r.status_code == status
            assert (r.headers.get("x-frame-options"), r.headers.get("content-security-policy"),
                    r.headers.get_list("x-content-type-options")) == ("DENY", "frame-ancestors 'none'", ["nosniff"]), caminho


def test_o_mapa_das_rotas_so_abre_em_desenvolvimento(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DEV", "1")
    with TestClient(_app_com_dist(tmp_path, monkeypatch)) as c:
        assert c.get("/openapi.json").status_code == 200
    monkeypatch.setenv("DASH_DEV", "0")
    outra = tmp_path / "producao"
    outra.mkdir()
    with TestClient(_app_com_dist(outra, monkeypatch)) as c:
        assert c.get("/openapi.json").status_code == 404
        for caminho in ("/docs", "/redoc"):                 # caem na tela, como qualquer endereco sem ponto
            assert "swagger" not in c.get(caminho).text.lower() and "redoc" not in c.get(caminho).text.lower()
        assert c.get("/api/health").json()["status"] == "ok"        # o vigia e o deploy continuam lendo sem entrar

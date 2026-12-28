"""Rotas do protocolo (bloco 5): fluxo pela API com o simulador do Graph, erros e permissao."""
import datetime
import json
import threading
import urllib.parse

import pytest

from app import arquivos, auditoria, auth, cadastro_aplicar, correio, db, graph, leitura_pdf, medicoes, protocolo
from tests.test_envio_reserva import CorreioFalso, sempre_travado
from tests.test_protocolo import CARTAS, _assinar, _contrato, _pdf

# Gera PDF com a fonte da producao (Arial no Windows): a CI roda este modulo nos dois jobs (marcador pdf).
pytestmark = pytest.mark.pdf


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")    # issue #328
    c = db.get_conn()
    cad = {"orgaos": [{"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
                       "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "documentos_medicao": [],
                                  "documentos_reajuste": []}}],
           "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                          "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
           "contratos": [_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR")], "avisos": [], "geral": {"cartas": CARTAS}}
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto='Obra MTPAR'").fetchone()[0]
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 23, 'execucao', '2026-09', 'nota_emitida', 1000000)", (cid,))
    mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit(); c.close()
    return client_admin, cid, mid


def _pdf_upload(dados, nome="assinado.pdf"):
    return {"arquivo": (nome, dados, "application/pdf")}


def test_tentar_novamente_pela_api_so_na_conferencia_que_nao_terminou(api, monkeypatch):
    """Issue #956 (P20): a conferencia do assinado roda em segundo plano; "Tentar novamente" so' na que nao terminou."""
    from app import conferencia_cartas
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200
    pac = cl.get(f"/api/protocolos/{pid}/pacote").content
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: rodadas.append(a))
    d = cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(pac))).json()
    assert d["conferencia"] == {"situacao": "conferindo"} and len(rodadas) == 1
    r = cl.post(f"/api/protocolos/{pid}/conferir", json={})
    assert r.status_code == 409 and "já está rodando" in r.json()["detail"]
    conferencia_cartas.rodar(*rodadas[0])
    assert cl.get(f"/api/protocolos/{pid}").json()["conferencia"]["ok"] is True
    r = cl.post(f"/api/protocolos/{pid}/conferir", json={})
    assert r.status_code == 409 and "já terminou" in r.json()["detail"]


def test_fluxo_completo_pela_api(api):
    cl, cid, mid = api
    r = cl.post(f"/api/contratos/{cid}/protocolos", json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["numero_oficio"] == "CT-301-LT-2026" and r.json()["corpo_padrao"]
    assert cl.get(f"/api/contratos/{cid}/protocolos").json()["protocolos"][0]["corpo_padrao"]   # a tela abre com o texto
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200
    pac = cl.get(f"/api/protocolos/{pid}/pacote")
    assert pac.status_code == 200 and pac.headers["content-type"] == "application/pdf"
    assert "CT-301-LT-2026 - Obra MTPAR - 23" in urllib.parse.unquote(pac.headers["content-disposition"])
    d = cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(pac.content))).json()
    assert d["conferencia"]["ok"] is True
    pv = cl.post("/api/protocolos/envio/previa", json={"protocolo_ids": [pid]}).json()
    r = cl.post("/api/protocolos/envio", json={"protocolo_ids": [pid], **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
                                              "confirmadas": [x["mensagem"] for x in pv["pendencias"]],
                                              # issue #925: o protocolo da nota com o que falta pede a justificativa
                                              **({"justificativa": "Assinado na mão pelo diretor"} if pv["pendencias"] else {})})
    assert r.status_code == 200, r.text
    assert cl.get(f"/api/protocolos/{pid}").json()["situacao"] == "enviado"


def test_numero_do_oficio_se_corrige_ate_o_envio_sem_perder_anexo_nem_certidoes(api, monkeypatch):
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "060"}).json()["id"]
    cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "anexo"}, files=_pdf_upload(_pdf("Croqui"), "croqui.pdf"))
    cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": []})
    cl.post(f"/api/protocolos/{pid}/montar", json={"corpo": "Encaminhamos pelo CT/060/LT/2026 a medição."})
    pac = cl.get(f"/api/protocolos/{pid}/pacote").content
    cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(pac)))

    r = cl.post(f"/api/protocolos/{pid}/numero-oficio", json={"numero_oficio": "080"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert (d["id"], d["numero_oficio"], d["situacao"]) == (pid, "CT-080-LT-2026", "rascunho")
    assert "CT/080/LT/2026" in d["corpo_carta"] and "060" not in d["corpo_carta"]
    det = cl.get(f"/api/notas/envio/{pid}").json()
    assert [x["nome"] for x in det["extras"]] == ["croqui.pdf"] and det["certidoes"] == []
    c = db.get_conn()
    try:
        antes, depois = c.execute("SELECT antes, depois FROM audit_log WHERE acao='protocolo.corrigir'").fetchone()
        antes = json.loads(antes)
        assert (antes["numero_oficio"], antes["situacao"]) == ("CT-060-LT-2026", "assinado") and antes["montado_sha256"] and antes["assinado_sha256"]
        assert json.loads(depois) == {"numero_oficio": "CT-080-LT-2026", "ano_digitado": False}
        # com o e-mail saindo, o numero nao muda por baixo dele
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now') WHERE id=?", (pid,)); c.commit()
    finally:
        c.close()
    r = cl.post(f"/api/protocolos/{pid}/numero-oficio", json={"numero_oficio": "081"})
    assert r.status_code == 409
    assert cl.get(f"/api/protocolos/{pid}").json()["numero_oficio"] == "CT-080-LT-2026"


def test_carta_assinada_com_o_numero_de_antes_nao_entra(api, monkeypatch):
    """O numero trocado enquanto a carta estava para assinar, ou enquanto ela era montada: a do numero antigo nao vai."""
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "060"}).json()["id"]
    cl.post(f"/api/protocolos/{pid}/montar", json={})
    velha = _assinar(cl.get(f"/api/protocolos/{pid}/pacote").content)
    assert cl.post(f"/api/protocolos/{pid}/numero-oficio", json={"numero_oficio": "080"}).status_code == 200
    r = cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(velha))
    assert (r.status_code, r.json()["detail"]) == (422, protocolo.CARTA_MUDOU)
    d = cl.get(f"/api/protocolos/{pid}").json()
    assert (d["situacao"], d["assinado_sha256"]) == ("rascunho", None)
    # nem a montada com ele vai no e-mail, mesmo com o que falta confirmado
    pv = cl.post("/api/protocolos/envio/previa", json={"protocolo_ids": [pid]}).json()
    r = cl.post("/api/protocolos/envio", json={"protocolo_ids": [pid], **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
                                               "confirmadas": [x["mensagem"] for x in pv["pendencias"]]})
    assert (r.status_code, r.json()["detail"]) == (422, "Monte o pacote antes de enviar") and pv["anexos"] == []
    assert cl.get(f"/api/protocolos/{pid}/pacote").status_code == 404

    # trocado entre a leitura do assinado e a gravacao dele
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200
    montada, gravar = _assinar(cl.get(f"/api/protocolos/{pid}/pacote").content), arquivos.gravar_bytes

    def troca_no_meio(*a):
        monkeypatch.setattr(arquivos, "gravar_bytes", gravar)
        assert cl.post(f"/api/protocolos/{pid}/numero-oficio", json={"numero_oficio": "081"}).status_code == 200
        return gravar(*a)
    monkeypatch.setattr(arquivos, "gravar_bytes", troca_no_meio)
    r = cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(montada))
    assert (r.status_code, r.json()["detail"]) == (422, protocolo.CARTA_MUDOU)

    # trocado enquanto a carta e' montada: o PDF do numero de antes nao fica no lugar da carta
    juntar = leitura_pdf.juntar_com_limite

    def troca_na_montagem(partes):
        monkeypatch.setattr(leitura_pdf, "juntar_com_limite", juntar)
        assert cl.post(f"/api/protocolos/{pid}/numero-oficio", json={"numero_oficio": "082"}).status_code == 200
        return juntar(partes)
    monkeypatch.setattr(leitura_pdf, "juntar_com_limite", troca_na_montagem)
    r = cl.post(f"/api/protocolos/{pid}/montar", json={})
    assert (r.status_code, r.json()["detail"]) == (422, protocolo.NUMERO_MUDOU)
    d = cl.get(f"/api/protocolos/{pid}").json()
    assert (d["numero_oficio"], d["situacao"]) == ("CT-082-LT-2026", "rascunho")


def test_numero_ja_usado_avisa_enquanto_se_digita(api):
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    q = {"contrato_id": cid, "numero": "301"}
    r = cl.get("/api/notas/envio/numero", params=q).json()
    assert r["na_carta"] == "CT/301/LT/2026" and len(r["usos"]) == 1 and "Obra MTPAR" in r["usos"][0]
    assert cl.get("/api/notas/envio/numero", params={**q, "protocolo_id": pid}).json()["usos"] == []      # o proprio
    assert cl.get("/api/notas/envio/numero", params={**q, "numero": "sem número"}).status_code == 422
    assert cl.get("/api/notas/envio/numero", params={**q, "contrato_id": 9999}).status_code == 404


def test_erros_de_entrada(api):
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos", json={"etapa": "unico", "medicao_ids": [mid],
                                                          "numero_oficio": "301"}).json()["id"]
    assert cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "video"},
                   files=_pdf_upload(_pdf("X"), "x.pdf")).status_code == 422
    assert cl.get("/api/protocolos/999999").status_code == 404
    cl.post(f"/api/protocolos/{pid}/montar", json={})
    r = cl.post("/api/protocolos/envio", json={"protocolo_ids": [pid], "para": [], "copia": [], "assunto": "A",
                                              "corpo": "x", "justificativa": "teste"})
    assert r.status_code == 422 and "destinatário" in r.json()["detail"]


def test_diretoria_nao_cria_protocolo(api):
    cl, cid, mid = api
    c = db.get_conn()
    auth.criar_usuario(c, "Dir", "dir@l.com", "senha-forte-123", "diretoria")
    c.close()
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": "dir@l.com", "senha": "senha-forte-123"})
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert cl.post(f"/api/contratos/{cid}/protocolos",
                   json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "1"}).status_code == 403


# --- envio unico e registrado (pacote 1 da fase 4, 10/10/2026) ---------------------------------------------

def _pronto(cl, cid, mid):
    """Protocolo montado e assinado + o corpo do POST de envio (com justificativa, que nao atrapalha, e o que falta
    confirmado, issue #213)."""
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    cl.post(f"/api/protocolos/{pid}/montar", json={})
    cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(cl.get(f"/api/protocolos/{pid}/pacote").content)))
    pv = cl.post("/api/protocolos/envio/previa", json={"protocolo_ids": [pid]}).json()
    return pid, {"protocolo_ids": [pid], **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
                 "justificativa": "teste do envio concorrente", "confirmadas": [x["mensagem"] for x in pv["pendencias"]]}


def _admin(c):
    return {"id": c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0],
            "email": "admin@lotufo.com"}


def _estado(pid):
    c = db.get_conn()
    try:
        p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
        return dict(p), c.execute("SELECT COUNT(*) FROM envios").fetchone()[0]
    finally:
        c.close()


def test_segundo_envio_durante_o_primeiro_e_recusado(api, monkeypatch):
    """A-02 deterministico: com o e-mail 'saindo', outra conexao tenta o mesmo protocolo."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    args = [corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa")]
    c = db.get_conn()
    u, erros = _admin(c), []

    def segundo():
        outra = db.get_conn()
        try:
            protocolo.enviar(outra, u, [pid], *args, confirmadas=corpo["confirmadas"])
        except Exception as e:
            erros.append(e)
        finally:
            outra.close()

    falso = CorreioFalso(no_meio=segundo)
    monkeypatch.setattr(correio, "cliente", falso)
    eid = protocolo.enviar(c, u, [pid], *args, confirmadas=corpo["confirmadas"])
    c.close()
    assert [type(e).__name__ for e in erros] == ["EnvioEmAndamento"]
    assert len(falso.enviados) == 1
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": eid, "envio_reservado_em": None}, 1)


def test_tres_envios_simultaneos_saem_uma_vez(api, monkeypatch):
    """A-02 com threads: um 200, os outros 409, um e-mail e uma linha em `envios`."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    largada, respostas = threading.Barrier(3), []

    def dispara():
        largada.wait()
        respostas.append(cl.post("/api/protocolos/envio", json=corpo))

    ts = [threading.Thread(target=dispara) for _ in range(3)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409, 409], [r.text for r in respostas]
    assert all("Enviados" in r.json()["detail"]["mensagem"] for r in respostas if r.status_code == 409)
    assert len(falso.enviados) == 1 and _estado(pid)[1] == 1


def test_reajuste_sem_apostilamento_sai_so_com_justificativa_e_uma_vez(api, monkeypatch):
    """Issue #278: o reajuste da MT-PAR sem apostilamento que cubra a competencia so' sai com justificativa (422 sem
    ela, antes da reserva); com ela, dois POST simultaneos dao um 200 e um 409."""
    cl, cid, _ = api
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 23, 'reajuste', '2026-09', 'nota_emitida', 100001)", (cid,))
    mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit(); c.close()
    pid, corpo = _pronto(cl, cid, mid)
    assert "Nenhum apostilamento cobre 09/2026; a nota de reajuste não pode sair antes dele." in corpo["confirmadas"]
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post("/api/protocolos/envio", json={**corpo, "justificativa": None})
    assert r.status_code == 422 and "justificativa" in r.json()["detail"], r.text
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(cl.post("/api/protocolos/envio", json=corpo))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert len(falso.enviados) == 1 and _estado(pid)[1] == 1


def test_envio_recusa_se_os_anexos_mudaram_depois_da_previa(api, monkeypatch):
    """Issue #10, revisor R3 (PR #92): a tela manda os anexos que a pessoa viu na previa; se o servidor monta
    outros na hora do envio (NF anexada a' medicao com a previa aberta, p. ex.), recusa antes do e-mail."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    vistos = [{k: a[k] for k in ("nome", "tamanho", "sha256")}
              for a in cl.post("/api/protocolos/envio/previa", json={"protocolo_ids": [pid]}).json()["anexos"]]
    assert vistos
    r = cl.post("/api/protocolos/envio", json={**corpo, "anexos": vistos[:-1]})
    assert r.status_code == 422 and f"anexos mudaram depois da prévia (entrou: {vistos[-1]['nome']})" in r.json()["detail"]
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)
    assert falso.enviados == []
    r = cl.post("/api/protocolos/envio", json={**corpo, "anexos": vistos})
    assert r.status_code == 200, r.text
    assert len(falso.enviados) == 1


def test_dois_envios_com_a_mesma_previa_conferida_saem_uma_vez(api, monkeypatch):
    """A conferencia do conteudo dos anexos vem antes e depois da reserva: dois POST simultaneos, um 200 e um 409; com o
    conteudo de outra previa, nenhum sai."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    d = cl.get(f"/api/notas/envio/{pid}").json()
    corpo = {**{k: corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa", "confirmadas")},
             "anexos": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in d["previa"]["anexos"]]}

    def dois(corpo):
        largada, respostas = threading.Barrier(2), []

        def dispara():
            largada.wait()
            respostas.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo))
        ts = [threading.Thread(target=dispara) for _ in range(2)]
        [t.start() for t in ts]; [t.join() for t in ts]
        return sorted(r.status_code for r in respostas)
    assert dois({**corpo, "anexos": [{**a, "sha256": "0" * 64} for a in corpo["anexos"]]}) == [422, 422]
    assert falso.enviados == [] and _estado(pid)[0]["envio_reservado_em"] is None
    assert dois(corpo) == [200, 409]
    assert len(falso.enviados) == 1 and _estado(pid)[1] == 1


def test_falha_antes_do_email_destrava_e_a_segunda_tentativa_vai(api, monkeypatch):
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.ErroGraph("Graph fora do ar")))
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 422 and "fora do ar" in r.json()["detail"]
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert cl.post("/api/protocolos/envio", json=corpo).status_code == 200


def test_registro_que_falha_depois_do_email_diz_que_saiu_e_trava_a_repeticao(api, monkeypatch):
    """A-03: o e-mail saiu e o banco nao gravou -> 500 dizendo a verdade (nao 503 'tente novamente')."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    original = correio.registrar_envio
    monkeypatch.setattr(correio, "registrar_envio", sempre_travado)
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 500, r.text
    assert "O e-mail SAIU" in r.json()["detail"] and corpo["assunto"] in r.json()["detail"]
    assert "tente novamente" not in r.json()["detail"].lower()
    assert _estado(pid)[0]["envio_reservado_em"] is not None
    monkeypatch.setattr(correio, "registrar_envio", original)          # o banco voltou: repetir continua travado
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 409 and "em andamento" in r.json()["detail"]["mensagem"]
    assert len(falso.enviados) == 1


def test_marcacao_final_travada_tambem_diz_que_saiu(api, monkeypatch):
    """O registro do envio gravou, mas marcar o protocolo `enviado` pegou o banco travado."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    monkeypatch.setattr(medicoes, "registrar_protocolo", sempre_travado)
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 500 and "O e-mail SAIU" in r.json()["detail"]
    p, envios = _estado(pid)
    assert p["situacao"] == "assinado" and p["envio_reservado_em"] is not None and envios == 1


def test_envio_de_nota_em_andamento_responde_409(api):
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now'), envio_reservado_por=? WHERE id=?",
                  (_admin(c)["id"], pid))
    c.close()
    vistos = [{k: a[k] for k in ("nome", "tamanho", "sha256")}
              for a in cl.get(f"/api/notas/envio/{pid}").json()["previa"]["anexos"]]
    r = cl.post(f"/api/notas/envio/{pid}/enviar",
                json={**{k: corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa", "confirmadas")},
                      "anexos": vistos})
    d = r.json()["detail"]
    assert r.status_code == 409 and d["codigo"] == "ENVIO_RESERVADO" and d["reservado_por_nome"] == "Admin"
    assert "em andamento" in d["mensagem"] and d["reservado_em"] and d["liberavel_a_partir_de"]


def _entrar(cl, email):
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": email, "senha": "senha-forte-123"})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_reserva_presa_so_sai_pela_liberacao_manual(api, monkeypatch):
    """Sem tomada automatica (10/10/2026): reserva presa da' 409 ate' alguem liberar, com justificativa."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now','-1 hours'), envio_reservado_por=? "
                  "WHERE id=?", (_admin(c)["id"], pid))
    auth.criar_usuario(c, "Dir", "dir@l.com", "senha-forte-123", "diretoria")
    auth.criar_usuario(c, "Eng", "eng@l.com", "senha-forte-123", "engenharia")
    c.close()
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    pedido = {"tabela": "protocolos", "id": pid, "justificativa": "conferi os Enviados: o e-mail não saiu",
              "conferi_enviados": True}
    _entrar(cl, "dir@l.com")
    assert cl.post("/api/envios/liberar", json=pedido).status_code == 403
    _entrar(cl, "eng@l.com")
    assert cl.post("/api/envios/liberar", json={**pedido, "tabela": "usuarios"}).status_code == 422
    r = cl.post("/api/envios/liberar", json={**pedido, "justificativa": "curta"})
    assert r.status_code == 422 and "10 caracteres" in r.json()["detail"]
    assert cl.post("/api/envios/liberar", json={k: v for k, v in pedido.items() if k != "conferi_enviados"}
                   ).status_code == 422                                        # S5: declaracao obrigatoria
    r = cl.post("/api/envios/liberar", json={**pedido, "conferi_enviados": False})
    assert r.status_code == 422 and "Confirme que conferiu" in r.json()["detail"]
    assert cl.post("/api/envios/liberar", json=pedido).status_code == 200
    assert _estado(pid)[0]["envio_reservado_em"] is None
    assert cl.post("/api/envios/liberar", json=pedido).status_code == 422          # nada mais reservado
    assert cl.post("/api/protocolos/envio", json=corpo).status_code == 200


def test_liberar_envio_recente_pela_rota_e_recusado(api):
    """Gate Sol S1: reserva de 1 minuto pode ser um envio ainda saindo."""
    cl, cid, mid = api
    pid, _ = _pronto(cl, cid, mid)
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now','-1 minutes'), envio_reservado_por=? "
                  "WHERE id=?", (_admin(c)["id"], pid))
    c.close()
    r = cl.post("/api/envios/liberar", json={"tabela": "protocolos", "id": pid, "conferi_enviados": True,
                                             "justificativa": "conferi os Enviados: o e-mail não saiu"})
    assert r.status_code == 422 and "aguarde até" in r.json()["detail"]
    assert _estado(pid)[0]["envio_reservado_em"] is not None


def test_envio_incerto_no_graph_segura_a_reserva(api, monkeypatch):
    """Gate Sol S2: a conexao caiu no /send; o e-mail pode ter saido."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, corpo["assunto"],
                                                                                     corpo["para"])))
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 500 and "Não deu para confirmar se o e-mail saiu" in r.json()["detail"], r.text
    assert "Daqui a 15 minutos, libere o envio se ele não saiu" in r.json()["detail"]
    p, envios = _estado(pid)
    assert p["envio_reservado_em"] is not None and p["situacao"] == "assinado" and envios == 0
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    assert cl.post("/api/protocolos/envio", json=corpo).status_code == 409


def test_qualquer_falha_na_marcacao_final_diz_que_o_email_saiu(api, monkeypatch):
    """Gate Sol S3: nao so' lock -- erro de auditoria, IntegrityError etc. depois do envio registrado."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    original = auditoria.registrar

    def quebra_no_protocolo(conn, usuario_id, acao, *a, **k):
        if acao == "protocolo.enviar":
            raise RuntimeError("cadeia de auditoria quebrada")
        return original(conn, usuario_id, acao, *a, **k)

    monkeypatch.setattr(auditoria, "registrar", quebra_no_protocolo)
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 500 and "O e-mail SAIU" in r.json()["detail"], r.text
    p, envios = _estado(pid)
    assert p["situacao"] == "assinado" and p["envio_reservado_em"] is not None and envios == 1


def test_justificativa_curta_sem_pendencia_na_previa_nao_impede_marcar_depois_do_email(api, monkeypatch):
    """Gate Sol S6 (10/10/2026): a justificativa do envio e' opcional sem pendencia na previa. Se uma certidao
    vencer entre a previa e o envio, a marcacao (depois do e-mail) nao pode cair pelo minimo de 10 caracteres."""
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    original, recebidas = medicoes.registrar_protocolo, []

    pendente = {"itens": [{"situacao": "pendente", "entidade_id": 1, "entidade": "Lotufo", "tipo": "CND Federal"}]}

    def espia(*a, **k):  # a certidao "vence" so' agora, depois da previa e do e-mail
        recebidas.append(k.get("justificativa"))
        with monkeypatch.context() as m:
            m.setattr(medicoes.checklist, "pronto_para_protocolar", lambda *x: pendente)
            return original(*a, **k)
    monkeypatch.setattr(medicoes, "registrar_protocolo", espia)
    # previa limpa (a nota da 23a fica de fora), tambem na conferencia sob o lock da reserva (issue #213)
    monkeypatch.setattr(protocolo, "_pendencias_envio", lambda *a, **k: [])
    r = cl.post("/api/protocolos/envio", json={**corpo, "justificativa": "ok", "confirmadas": None})
    assert r.status_code == 200, r.text
    assert len(recebidas) == 1 and len(recebidas[0]) >= protocolo.MIN_JUSTIFICATIVA
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "protocolada"


def test_corpo_formatado_do_protocolo_sai_sanitizado_e_com_link(api, tmp_path):
    """Issue #191: o HTML do editor passa pela lista fechada; o endereco https continua virando link."""
    from tests.test_html_email import LIMPO, PERIGOSO, corpo_enviado
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    html = PERIGOSO + "<div>Arquivo: https://arquivos.exemplo.com.br/a?b=1&c=2</div>"
    r = cl.post("/api/protocolos/envio", json={**corpo, "corpo": html})
    assert r.status_code == 200, r.text
    assert corpo_enviado(tmp_path / "sim") == (
        LIMPO + '<br>Arquivo: <a href="https://arquivos.exemplo.com.br/a?b=1&amp;c=2">'
                'https://arquivos.exemplo.com.br/a?b=1&amp;c=2</a>')


# --- issue #328: o link do SIGA na etapa 4 -----------------------------------------------------------------

LINK_SIGA = "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234"
MSG_LINK_INVALIDO = "Link do SIGA inválido: cole o link que o órgão mandou"


def _enviado(cl, cid, mid):
    pid, corpo = _pronto(cl, cid, mid)
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code == 200, r.text
    return pid


def _siga_processos(*campos):
    c = db.get_conn()
    try:
        return [tuple(r) for r in c.execute(f"SELECT {', '.join(campos)} FROM siga_processos ORDER BY id")]
    finally:
        c.close()


def _auditoria_siga():
    c = db.get_conn()
    try:
        return [dict(r) for r in c.execute("SELECT entidade, entidade_id, depois FROM audit_log "
                                           "WHERE acao='protocolo.siga' ORDER BY id")]
    finally:
        c.close()


def test_link_do_siga_valido_grava_o_processo_ligado_ao_protocolo_e_a_medicao(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    assert cl.get(f"/api/protocolos/{pid}").json()["siga"] is None
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "MTPAR-PRO-2026/00123", "link_siga": LINK_SIGA})
    assert r.status_code == 200, r.text
    assert r.json()["numero_orgao"] == "MTPAR-PRO-2026/00123"
    siga = r.json()["siga"]
    assert siga["codigo"] == "AbCdEf1234" and siga["link"] == LINK_SIGA
    assert (siga["setor"], siga["com_quem"], siga["dias_uteis"], siga["lido_em"]) == (None, None, None, None)
    assert siga["registrado_em"]
    assert _siga_processos("codigo", "numero", "nome", "contrato_id", "protocolo_id", "medicao_id") == [
        ("AbCdEf1234", "MTPAR-PRO-2026/00123", "23ª Medição - Obra MTPAR", cid, pid, mid)]
    a = _auditoria_siga()
    assert [(x["entidade"], x["entidade_id"]) for x in a] == [("protocolo", str(pid))]
    assert json.loads(a[0]["depois"])["codigo"] == "AbCdEf1234"
    assert cl.get(f"/api/contratos/{cid}/protocolos").json()["protocolos"][0]["siga"]["codigo"] == "AbCdEf1234"


def test_so_o_codigo_tambem_vale_e_repetir_nao_duplica(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    for _ in range(2):
        r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": " AbCdEf1234 "})
        assert r.status_code == 200, r.text
    assert r.json()["siga"]["link"] == LINK_SIGA
    assert _siga_processos("codigo") == [("AbCdEf1234",)]
    assert len(_auditoria_siga()) == 1


@pytest.mark.parametrize("link", [
    "https://siga.exemplo.com.br.evil.example/acompanhar?n=AbCdEf1234",
    "https://siga.exemplo.com.br@evil.example/x?n=AbCdEf1234",
    "https://evil.example/sigaex/public/app/processoautenticar?n=AbCdEf1234",
    "https://siga.exemplo.com.br/acompanhar",
    "https://siga.exemplo.com.br/acompanhar?n=curto",
    "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234&n=Outro12345",
    "https://siga.exemplo.com.br/x?n=" + "A" * 21,
    "ftp://siga.exemplo.com.br/x?n=AbCdEf1234",
    "https://[::1/x?n=AbCdEf1234",
    "não é um link",
])
def test_link_do_siga_de_outro_site_ou_malformado_e_422_e_nada_e_gravado(api, link):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": link})
    assert r.status_code == 422 and r.json()["detail"] == MSG_LINK_INVALIDO
    assert _siga_processos("codigo") == [] and _auditoria_siga() == []
    assert cl.get(f"/api/protocolos/{pid}").json()["numero_orgao"] is None      # nem o numero do mesmo envio


def test_sem_o_modelo_de_link_so_o_codigo_vale_e_nao_ha_link_no_detalhe(api, monkeypatch):
    monkeypatch.delenv("DASH_SIGA_LINK_MODELO")
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    assert r.status_code == 422 and r.json()["detail"] == MSG_LINK_INVALIDO       # sem o modelo nao ha' dominio a conferir
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": "AbCdEf1234"})
    assert r.status_code == 200, r.text
    assert (r.json()["siga"]["codigo"], r.json()["siga"]["link"]) == ("AbCdEf1234", None)


def test_link_do_siga_vazio_nao_apaga_o_que_esta_gravado(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-2", "link_siga": ""})
    assert r.status_code == 200 and r.json()["siga"]["codigo"] == "AbCdEf1234"
    assert _siga_processos("codigo", "protocolo_id") == [("AbCdEf1234", pid)]


def test_so_o_link_sem_numero_grava_o_link_e_nao_mexe_no_numero(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "", "link_siga": LINK_SIGA})
    assert r.status_code == 200, r.text
    assert r.json()["numero_orgao"] is None and r.json()["siga"]["codigo"] == "AbCdEf1234"
    assert _siga_processos("codigo", "numero", "protocolo_id") == [("AbCdEf1234", None, pid)]
    # sem numero, sem link e sem comprovante continua recusado
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "", "link_siga": ""})
    assert r.status_code == 422 and r.json()["detail"] == protocolo.NUMERO_ORGAO_VAZIO


def test_link_diferente_substitui_o_anterior_que_fica_gravado_sem_vinculo(api):
    # decisao da orquestradora em 28/10/2026, pela regra do nº do orgao: o link se corrige, o vazio nao apaga
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": "ZzYyXx9988"})
    assert r.status_code == 200, r.text
    assert r.json()["siga"]["codigo"] == "ZzYyXx9988"
    assert _siga_processos("codigo", "contrato_id", "protocolo_id", "medicao_id") == [
        ("AbCdEf1234", None, None, None), ("ZzYyXx9988", cid, pid, mid)]
    a = _auditoria_siga()
    assert len(a) == 2 and a[1]["entidade_id"] == str(pid)
    c = db.get_conn()
    antes = c.execute("SELECT antes FROM audit_log WHERE acao='protocolo.siga' ORDER BY id DESC LIMIT 1").fetchone()[0]
    c.close()
    assert json.loads(antes) == {"codigo": "AbCdEf1234"} and json.loads(a[1]["depois"])["codigo"] == "ZzYyXx9988"


def test_robo_nao_religa_pelo_numero_o_processo_que_um_link_novo_substituiu(api, tmp_path, monkeypatch):
    token = tmp_path / "siga-token.txt"
    token.write_text("token-de-teste-do-siga-0123456789", encoding="utf-8")
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(token))
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": "ZzYyXx9988"})
    leitura = {"lido_em": "2026-10-28T11:00:00-04:00", "processos": [
        {"codigo": "AbCdEf1234", "numero": "X-1", "nome": "Antigo", "situacao": None, "movimentacoes": []}]}
    r = cl.post("/api/siga/leituras", json=leitura, headers={"Authorization": "Bearer token-de-teste-do-siga-0123456789"})
    assert r.status_code == 200, r.text
    assert _siga_processos("codigo", "protocolo_id") == [("AbCdEf1234", None), ("ZzYyXx9988", pid)]


def test_numero_vazio_com_o_mesmo_link_continua_recusado_e_o_numero_fica(api):
    # o Salvar sem mexer em nada nao pode apagar o numero em silencio (A-15, 10/10/2026)
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "", "link_siga": LINK_SIGA})
    assert r.status_code == 422 and r.json()["detail"] == protocolo.NUMERO_ORGAO_VAZIO
    assert cl.get(f"/api/protocolos/{pid}").json()["numero_orgao"] == "X-1"
    assert len(_auditoria_siga()) == 1


def test_salvar_so_o_numero_nao_gera_auditoria_do_siga(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    assert cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"}).status_code == 200
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (codigo, numero, contrato_id, protocolo_id, medicao_id) VALUES "
              "('AbCdEf1234', 'X-1', ?, ?, ?)", (cid, pid, mid))       # o robo ja' ligou pelo numero
    c.commit(); c.close()
    assert cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-2"}).status_code == 200
    assert _auditoria_siga() == [] and cl.get(f"/api/protocolos/{pid}").json()["siga"]["registrado_em"] is None


def test_codigo_ja_ligado_a_outro_protocolo_e_recusado(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    c = db.get_conn()
    uid = c.execute("SELECT id FROM usuarios LIMIT 1").fetchone()[0]
    outro = c.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao) "
                      "VALUES (?, 'unico', 'execucao', ?, 'enviado')", (cid, uid)).lastrowid
    c.execute("INSERT INTO siga_processos (codigo, numero, contrato_id, protocolo_id) VALUES ('AbCdEf1234', 'Y-9', ?, ?)",
              (cid, outro))
    c.commit(); c.close()
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    assert r.status_code == 422 and r.json()["detail"] == "Este processo do SIGA já está ligado a outro protocolo ou a outra medição"
    assert _siga_processos("protocolo_id") == [(outro,)]


def test_processo_que_o_robo_ligou_pelo_numero_ganha_o_codigo_do_link(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "MTPAR-PRO-2026/00123"})
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (numero, contrato_id, protocolo_id, medicao_id) VALUES "
              "('MTPAR-PRO-2026/00123', ?, ?, ?)", (cid, pid, mid))
    c.commit(); c.close()
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "MTPAR-PRO-2026/00123", "link_siga": LINK_SIGA})
    assert r.status_code == 200, r.text
    assert _siga_processos("codigo", "numero", "protocolo_id") == [("AbCdEf1234", "MTPAR-PRO-2026/00123", pid)]


def test_processo_ja_ligado_pelo_robo_com_o_mesmo_codigo_ainda_registra_quem_colou_o_link(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (codigo, numero, contrato_id, protocolo_id, medicao_id) VALUES "
              "('AbCdEf1234', 'X-1', ?, ?, ?)", (cid, pid, mid))
    c.commit(); c.close()
    for _ in range(2):
        r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
        assert r.status_code == 200, r.text
    assert r.json()["siga"]["registrado_em"]            # a linha do tempo ganha o evento
    assert len(_auditoria_siga()) == 1 and len(_siga_processos("id")) == 1


def test_processo_que_o_robo_ligou_so_a_medicao_do_protocolo_passa_a_ser_dele(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (codigo, numero, contrato_id, medicao_id) VALUES ('AbCdEf1234', 'X-1', ?, ?)",
              (cid, mid))
    c.commit(); c.close()
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    assert r.status_code == 200, r.text
    assert _siga_processos("codigo", "protocolo_id", "medicao_id") == [("AbCdEf1234", pid, mid)]


def test_detalhe_traz_setor_com_quem_e_dias_uteis_depois_da_leitura_do_robo(api, tmp_path, monkeypatch):
    from app import tempo
    # quarta-feira, 28/10/2026, 12h em Cuiaba
    monkeypatch.setattr(tempo, "agora_utc", lambda: datetime.datetime(2026, 10, 28, 16, 0, tzinfo=datetime.timezone.utc))
    token = tmp_path / "siga-token.txt"
    token.write_text("token-de-teste-do-siga-0123456789", encoding="utf-8")
    monkeypatch.setenv("DASH_SIGA_TOKEN_ARQUIVO", str(token))
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    leitura = {"lido_em": "2026-10-28T11:00:00-04:00", "processos": [{
        "codigo": "AbCdEf1234", "numero": "X-1", "nome": "Processo Alfa",
        "situacao": "2º Volume - Aguardando Andamento [COFIN, [X]]",
        "movimentacoes": [{"data": "20/10/2026 10:00:00", "evento": "Recebimento", "cad_lotacao": "PROTOC/ORGAO",
                           "cad_pessoa": "Beltrano", "at_lotacao": "COFIN/ORGAO", "at_pessoa": "Fulano"}]}]}
    robo = {"Authorization": "Bearer token-de-teste-do-siga-0123456789"}
    r = cl.post("/api/siga/leituras", json=leitura, headers=robo)
    assert r.status_code == 200, r.text
    siga = cl.get(f"/api/protocolos/{pid}").json()["siga"]
    assert (siga["setor"], siga["com_quem"], siga["dias_uteis"]) == ("COFIN", "Fulano", 6)     # 20, 21, 22, 23, 26, 27
    assert siga["lido_em"] == "2026-10-28T15:00:00+00:00"


def test_diretoria_ve_o_siga_no_detalhe_mas_nao_grava(api):
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA})
    c = db.get_conn()
    auth.criar_usuario(c, "Dir", "dir@l.com", "senha-forte-123", "diretoria")
    c.close()
    cl.cookies.clear()
    r = cl.post("/api/auth/login", json={"email": "dir@l.com", "senha": "senha-forte-123"})
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert cl.get(f"/api/protocolos/{pid}").json()["siga"]["link"] == LINK_SIGA
    assert cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1", "link_siga": LINK_SIGA}).status_code == 403


def _fora(cl, mid, **extra):
    return cl.post(f"/api/medicoes/{mid}/protocolo", json={
        "data": "2026-10-20", "numero_processo": "MTPAR-PRO-2026/00123", "apesar_das_pendencias": True,
        "justificativa": "documentos em dia fora do sistema", **extra})


def test_protocolo_feito_fora_com_link_do_siga_liga_o_processo_a_medicao(api):
    cl, cid, mid = api
    r = _fora(cl, mid, link_siga=LINK_SIGA)
    assert r.status_code == 201, r.text
    assert _siga_processos("codigo", "numero", "nome", "contrato_id", "protocolo_id", "medicao_id") == [
        ("AbCdEf1234", "MTPAR-PRO-2026/00123", "23ª Medição - Obra MTPAR", cid, None, mid)]
    a = _auditoria_siga()
    assert [(x["entidade"], x["entidade_id"]) for x in a] == [("medicao", str(mid))]
    assert cl.get(f"/api/medicoes/{mid}").json()["siga_registrado_em"]
    assert cl.get(f"/api/contratos/{cid}/medicoes").json()[0]["siga_registrado_em"]


def test_protocolo_feito_fora_sem_link_nao_cria_processo_e_link_invalido_nao_protocola(api):
    cl, cid, mid = api
    r = _fora(cl, mid, link_siga="https://evil.example/x?n=AbCdEf1234")
    assert r.status_code == 422 and r.json()["detail"] == MSG_LINK_INVALIDO
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "nota_emitida" and _siga_processos("codigo") == []
    assert _fora(cl, mid).status_code == 201
    assert _siga_processos("codigo") == [] and cl.get(f"/api/medicoes/{mid}").json()["siga_registrado_em"] is None


def test_codigo_livre_vale_mesmo_com_o_processo_que_o_robo_ligou_so_pelo_numero(api):
    # (1) o link X foi colado por engano em outro protocolo e corrigido: X ficou gravado e livre; (2) o robo ligou a
    # este protocolo, pelo numero igual, um processo sem codigo; (3) colar X aqui nao e' "ligado a outro"
    cl, cid, mid = api
    pid = _enviado(cl, cid, mid)
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (codigo, numero) VALUES ('XxXxXx1111', 'N-1')")
    c.execute("INSERT INTO siga_processos (numero, contrato_id, protocolo_id, medicao_id) VALUES ('N-2', ?, ?, ?)",
              (cid, pid, mid))
    c.commit(); c.close()
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "N-2", "link_siga": "XxXxXx1111"})
    assert r.status_code == 200, r.text
    assert _siga_processos("codigo", "numero", "protocolo_id", "medicao_id") == [
        ("XxXxXx1111", "N-1", pid, mid), (None, "N-2", None, None)]       # o do numero continua gravado, sem vinculo
    assert r.json()["siga"]["codigo"] == "XxXxXx1111"


def test_codigo_livre_vale_no_registro_por_fora_mesmo_com_processo_ligado_so_pelo_numero(api):
    cl, cid, mid = api
    c = db.get_conn()
    c.execute("INSERT INTO siga_processos (codigo, numero) VALUES ('XxXxXx1111', 'N-1')")
    c.execute("INSERT INTO siga_processos (numero, contrato_id, medicao_id) VALUES ('MTPAR-PRO-2026/00123', ?, ?)",
              (cid, mid))
    c.commit(); c.close()
    r = _fora(cl, mid, link_siga="XxXxXx1111")
    assert r.status_code == 201, r.text
    assert _siga_processos("codigo", "protocolo_id", "medicao_id") == [("XxXxXx1111", None, mid), (None, None, None)]


def test_segundo_registro_por_fora_com_outro_link_substitui_o_da_medicao(api):
    # decisao da orquestradora em 28/10/2026: o registro nunca e' recusado por causa do link de outro registro
    cl, cid, mid = api
    assert _fora(cl, mid, link_siga=LINK_SIGA).status_code == 201
    r = _fora(cl, mid, data="2026-10-25", link_siga="ZzYyXx9988")
    assert r.status_code == 201, r.text
    assert _siga_processos("codigo", "contrato_id", "protocolo_id", "medicao_id") == [
        ("AbCdEf1234", None, None, None), ("ZzYyXx9988", cid, None, mid)]
    c = db.get_conn()
    antes = c.execute("SELECT antes FROM audit_log WHERE acao='protocolo.siga' ORDER BY id DESC LIMIT 1").fetchone()[0]
    c.close()
    assert json.loads(antes) == {"codigo": "AbCdEf1234"}
    assert _fora(cl, mid, data="2026-10-26", link_siga="ZzYyXx9988").status_code == 201      # o mesmo link: nada muda
    assert len(_auditoria_siga()) == 2


def test_registro_por_fora_com_codigo_de_outra_medicao_e_422_sem_falar_em_protocolo(api):
    cl, cid, mid = api
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 24, 'execucao', '2026-10', 'nota_emitida', 1000000)", (cid,))
    outra = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.execute("INSERT INTO siga_processos (codigo, numero, contrato_id, medicao_id) VALUES ('AbCdEf1234', 'Y-9', ?, ?)",
              (cid, outra))
    c.commit(); c.close()
    r = _fora(cl, mid, link_siga=LINK_SIGA)
    assert r.status_code == 422 and r.json()["detail"] == "Este processo do SIGA já está ligado a outra medição"
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "nota_emitida"      # nem o protocolo foi registrado
    assert _siga_processos("medicao_id") == [(outra,)]


def test_texto_da_carta_legivel_na_tela_e_guardado_depois_do_envio(api):
    """Issue #448 (itens 2 e 3): o "Texto da carta" nao mostra o marcador {apostilamento} cru (nem no oficio so' de
    execucao), a API converte o texto legivel de volta ao montar, e o texto fica a' vista depois do envio."""
    cl, cid, mid = api
    d = cl.post(f"/api/contratos/{cid}/protocolos", json={"etapa": "unico", "medicao_ids": [mid],
                                                        "numero_oficio": "301"}).json()
    pid = d["id"]
    assert "{apostilamento}" not in d["corpo_padrao"] and protocolo.MARCADOR_NA_TELA in d["corpo_padrao"]
    editado = d["corpo_padrao"].replace("Ficamos à disposição.", "Ficamos à disposição, sempre.")
    assert editado != d["corpo_padrao"]
    r = cl.post(f"/api/protocolos/{pid}/montar", json={"corpo": editado})
    assert r.status_code == 200, r.text
    c = db.get_conn()
    gravado = c.execute("SELECT corpo_carta FROM protocolos WHERE id=?", (pid,)).fetchone()[0]
    c.close()
    assert "{apostilamento}" in gravado and protocolo.MARCADOR_NA_TELA not in gravado and "sempre" in gravado
    pac = cl.get(f"/api/protocolos/{pid}/pacote").content
    cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(pac)))
    pv = cl.post("/api/protocolos/envio/previa", json={"protocolo_ids": [pid]}).json()
    r = cl.post("/api/protocolos/envio", json={"protocolo_ids": [pid], **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
                                              "confirmadas": [x["mensagem"] for x in pv["pendencias"]],
                                              # issue #925: o protocolo da nota com o que falta pede a justificativa
                                              **({"justificativa": "Assinado na mão pelo diretor"} if pv["pendencias"] else {})})
    assert r.status_code == 200, r.text
    d = cl.get(f"/api/protocolos/{pid}").json()
    # enviado, a tela mostra o texto que foi ao orgao: no oficio so' de execucao, sem o paragrafo do termo
    assert d["situacao"] == "enviado" and "sempre" in d["corpo_carta"]
    assert "{apostilamento}" not in d["corpo_carta"] and protocolo.MARCADOR_NA_TELA not in d["corpo_carta"]


def test_reserva_presa_responde_409_nas_rotas_de_edicao_do_protocolo(api, monkeypatch):
    """Issue #536: com a reserva presa, anexar e remover peca, montar de novo e descartar respondem 409 com o
    detalhe da reserva (a tela mostra "Liberar envio" pelo `codigo`), e nada muda."""
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    r = cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "outro"}, files=_pdf_upload(_pdf("Outro"), "outro.pdf"))
    assert r.status_code == 200, r.text
    peca_id = r.json()["pecas"][0]["id"]
    monkeypatch.setenv(protocolo.VARIAVEL_HOSTS_LINK, "lotufoengmt.sharepoint.com")
    link = {"nome": "Fotos", "url": "https://lotufoengmt.sharepoint.com/fotos"}
    r = cl.post(f"/api/protocolos/{pid}/links", json=link)
    assert r.status_code == 200, r.text
    c = db.get_conn()
    link_id = c.execute("SELECT id FROM protocolo_links WHERE protocolo_id=?", (pid,)).fetchone()[0]
    c.close()
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200
    assinado = _assinar(cl.get(f"/api/protocolos/{pid}/pacote").content)
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now','-1 hours'), envio_reservado_por=? "
                  "WHERE id=?", (_admin(c)["id"], pid))
    c.close()
    respostas = [
        cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "outro"}, files=_pdf_upload(_pdf("Mais"), "mais.pdf")),
        cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/remover"),
        cl.post(f"/api/protocolos/{pid}/montar", json={}),
        cl.post(f"/api/protocolos/{pid}/links", json={**link, "nome": "Outro"}),
        cl.post(f"/api/protocolos/{pid}/links/{link_id}/remover"),
        cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(assinado)),
        cl.post(f"/api/protocolos/{pid}/descartar", json={"motivo": "teste"}),
    ]
    for r in respostas:
        assert r.status_code == 409, r.text
        d = r.json()["detail"]
        assert d["codigo"] == "ENVIO_RESERVADO" and d["reservado_por_nome"] == "Admin" and d["liberavel_a_partir_de"]
    d = cl.get(f"/api/protocolos/{pid}").json()
    assert d["situacao"] == "montado" and len(d["pecas"]) == 1


# --- fiscal sem e-mail (migracao 094) ---------------------------------------------------------------------------------

def _tira_o_email_do_fiscal():
    c = db.get_conn()
    c.execute("UPDATE contrato_fiscais SET email=NULL"); c.commit(); c.close()


def test_fiscal_sem_email_dois_envios_simultaneos_saem_uma_vez_so_ao_orgao(api, monkeypatch):
    """O fiscal sem e-mail fica fora do Para; o envio continua unico: um 200, um 409, um e-mail."""
    cl, cid, mid = api
    _tira_o_email_do_fiscal()
    pid, corpo = _pronto(cl, cid, mid)
    assert corpo["para"] == ["protocolo@orgao-b.exemplo.com.br"]
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(cl.post("/api/protocolos/envio", json=corpo))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert len(falso.enviados) == 1 and _estado(pid)[1] == 1
    c = db.get_conn()
    para = c.execute("SELECT para FROM envios ORDER BY id DESC LIMIT 1").fetchone()[0]
    c.close()
    assert json.loads(para) == ["protocolo@orgao-b.exemplo.com.br"]


def test_obra_sem_destinatario_e_fiscal_sem_email_a_api_recusa_com_mensagem_clara(api, monkeypatch):
    cl, cid, mid = api
    _tira_o_email_do_fiscal()
    c = db.get_conn()
    regras = json.loads(c.execute("SELECT regras FROM orgaos WHERE chave='mtpar'").fetchone()[0])
    regras["protocolo_para"] = []
    c.execute("UPDATE orgaos SET regras=? WHERE chave='mtpar'", (json.dumps(regras),)); c.commit(); c.close()
    pid, corpo = _pronto(cl, cid, mid)
    assert corpo["para"] == []
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post("/api/protocolos/envio", json=corpo)
    assert r.status_code in (400, 422) and "Informe ao menos um destinatário" in r.text, r.text
    assert falso.enviados == []
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_dois_tentar_novamente_simultaneos_rodam_uma_conferencia(api, monkeypatch):
    """Regra do envio: dois POST simultaneos resultam em 1x200 e 1x409 (a segunda ve' a rodada da primeira)."""
    from app import conferencia_cartas
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    cl.post(f"/api/protocolos/{pid}/montar", json={})
    pac = cl.get(f"/api/protocolos/{pid}/pacote").content
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: rodadas.append(a))
    cl.post(f"/api/protocolos/{pid}/assinado", files=_pdf_upload(_assinar(pac)))
    c = db.get_conn()       # a rodada do anexo parou no meio (servidor reiniciou): a conferencia nao terminou
    c.execute("UPDATE protocolos SET conferencia=? WHERE id=?",
              ('{"situacao": "nao_terminou", "motivo": "parou"}', pid))
    c.commit(); c.close()
    largada, respostas = threading.Barrier(2, timeout=10), []

    def tentar():
        largada.wait()
        respostas.append(cl.post(f"/api/protocolos/{pid}/conferir", json={}))

    ts = [threading.Thread(target=tentar) for _ in range(2)]
    for x in ts:
        x.start()
    for x in ts:
        x.join()
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert len(rodadas) == 2        # a do anexo e uma so' do Tentar novamente


def test_remover_peca_tem_desfazer_no_prazo_e_so_de_quem_removeu(api):
    """Issue #1046 (filha da #1004): "Remover" age no primeiro clique e a tela oferece o Desfazer por 15 s. O servidor
    devolve a peca ate' `desfazer.JANELA` depois, de quem removeu (ou do administrador), com o protocolo editavel; a
    peca tecnica volta o montado a rascunho, como anexar. Ja' desfeita ou fora do prazo, 409."""
    from app import desfazer
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    r = cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "outro"}, files=_pdf_upload(_pdf("Outro"), "outro.pdf"))
    peca_id = r.json()["pecas"][0]["id"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200
    d = cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/remover").json()
    assert d["pecas"] == [] and d["situacao"] == "rascunho"
    assert cl.post(f"/api/protocolos/{pid}/montar", json={}).status_code == 200    # montado de novo, sem a peca
    r = cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/desfazer-remocao")
    assert r.status_code == 200, r.text
    d = r.json()
    assert [x["id"] for x in d["pecas"]] == [peca_id] and d["situacao"] == "rascunho"   # o montado nao a tinha
    c = db.get_conn()
    ev = c.execute("SELECT acao, antes, depois FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
    assert ev["acao"] == protocolo.PECA_RESTAURADA and json.loads(ev["antes"])["removida_em"]
    c.close()
    r = cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"] == desfazer.JA_DESFEITA
    # outro usuario, sem ser o administrador: 403; fora do prazo: 409
    cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/remover")
    c = db.get_conn()
    outro = {"id": _admin(c)["id"] + 1000, "perfil": "engenharia"}
    with pytest.raises(desfazer.SemPermissao):
        protocolo.desfazer_remocao_peca(c, outro, pid, peca_id)
    with db.mutacao(c):
        c.execute("UPDATE protocolo_pecas SET removida_em=datetime('now','-2 minutes') WHERE id=?", (peca_id,))
    c.close()
    r = cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"] == desfazer.PRAZO_PASSOU
    assert cl.get(f"/api/protocolos/{pid}").json()["pecas"] == []


def test_desfazer_remocao_com_o_envio_reservado_responde_409(api):
    """Issue #1046: com o e-mail saindo, a peca nao volta (o pacote ja' foi lido pelo envio)."""
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    r = cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "anexo"}, files=_pdf_upload(_pdf("Extra"), "extra.pdf"))
    peca_id = r.json()["pecas"][0]["id"]
    cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/remover")
    c = db.get_conn()
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now'), envio_reservado_por=? WHERE id=?",
                  (_admin(c)["id"], pid))
    c.close()
    r = cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    c = db.get_conn()
    assert c.execute("SELECT removida_em FROM protocolo_pecas WHERE id=?", (peca_id,)).fetchone()[0] is not None
    c.close()


def test_dois_desfazer_simultaneos_devolvem_a_peca_uma_vez(api):
    """Issue #1046 (regra de envio: 1x200 e 1x409): dois cliques no Desfazer ao mesmo tempo (duas abas) devolvem a
    peca uma vez; o segundo le a marca sob o lock e recebe "ja' desfeita". Um evento de restauracao so'."""
    from app import desfazer
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    r = cl.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "outro"}, files=_pdf_upload(_pdf("Outro"), "outro.pdf"))
    peca_id = r.json()["pecas"][0]["id"]
    cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/remover")
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(cl.post(f"/api/protocolos/{pid}/pecas/{peca_id}/desfazer-remocao"))
    ts = [threading.Thread(target=dispara) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(r.status_code for r in respostas) == [200, 409]
    assert [r for r in respostas if r.status_code == 409][0].json()["detail"] == desfazer.JA_DESFEITA
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (protocolo.PECA_RESTAURADA,)).fetchone()[0] == 1
    c.close()


def test_montar_com_a_data_da_carta_pela_api(api):
    """Issue #1090: o corpo do POST leva a data da carta; data futura volta 422 com a frase."""
    cl, cid, mid = api
    pid = cl.post(f"/api/contratos/{cid}/protocolos",
                  json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": "301"}).json()["id"]
    r = cl.post(f"/api/protocolos/{pid}/montar", json={"data": "2999-01-01"})
    assert r.status_code == 422 and r.json()["detail"] == "A data da carta não pode ser depois de hoje."
    r = cl.post(f"/api/protocolos/{pid}/montar", json={"data": "2026-08-31"})
    assert r.status_code == 422 and "antes de 01/09/2026" in r.json()["detail"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={"data": "2026-09-05"}).status_code == 200


# --- a lista dos envios da obra (velocidade, 26/12/2026) --------------------------------------------------------------

def _medicao_da_obra(cid, numero, tipo, competencia="2026-09", estado="nota_emitida"):
    c = db.get_conn()
    mid = c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                    "VALUES (?,?,?,?,?,100001)", (cid, numero, tipo, competencia, estado)).lastrowid
    c.commit(); c.close()
    return mid


def _envio_da(cl, cid, mid, oficio):
    r = cl.post(f"/api/contratos/{cid}/protocolos",
                json={"etapa": "unico", "medicao_ids": [mid], "numero_oficio": oficio})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_lista_dos_envios_confere_cada_um_uma_vez_so_e_igual_ao_detalhe(api, monkeypatch):
    """`protocolo.listar` ja' traz cada envio conferido, e a rota conferia todos de novo: metade do pedido."""
    cl, cid, mid = api
    montado = _envio_da(cl, cid, mid, "301")
    assert cl.post(f"/api/protocolos/{montado}/montar", json={"corpo": "Segue a nota."}).status_code == 200
    rascunho = _envio_da(cl, cid, _medicao_da_obra(cid, 24, "execucao", "2026-10"), "302")
    conferidos, detalhe = [], protocolo.detalhe
    monkeypatch.setattr(protocolo, "detalhe", lambda conn, pid, *a: conferidos.append(pid) or detalhe(conn, pid, *a))
    lista = cl.get(f"/api/contratos/{cid}/protocolos").json()["protocolos"]
    assert conferidos == [rascunho, montado]                       # uma vez cada um, do mais novo ao mais antigo
    assert lista == [cl.get(f"/api/protocolos/{pid}").json() for pid in (rascunho, montado)]
    assert lista[0]["corpo_padrao"] and lista[0]["corpo_carta"] is None             # sem texto gravado, o padrao
    assert lista[1]["corpo_carta"] == "Segue a nota." and "corpo_padrao" not in lista[1]


def test_envios_de_uma_medicao_sao_os_dela_e_os_da_outra_metade(api, monkeypatch):
    cl, cid, mid = api
    reajuste = _medicao_da_obra(cid, 23, "reajuste")
    # mesmo numero em outra competencia nao e' metade desta (`medicoes.outra_metade`)
    outro_mes = _medicao_da_obra(cid, 23, "reajuste", "2026-08")
    seguinte = _medicao_da_obra(cid, 24, "execucao", "2026-10")
    sem_envio = _medicao_da_obra(cid, 25, "execucao", "2026-11")
    da_execucao, do_reajuste, do_outro_mes, da_seguinte = (
        _envio_da(cl, cid, m, str(n)) for n, m in enumerate((mid, reajuste, outro_mes, seguinte), start=301))
    descartado = _envio_da(cl, cid, mid, "305")
    assert cl.post(f"/api/protocolos/{descartado}/descartar", json={"motivo": "errado"}).status_code == 200
    base = f"/api/contratos/{cid}/protocolos"
    todos = cl.get(base).json()
    assert [p["id"] for p in todos["protocolos"]] == [da_seguinte, do_outro_mes, do_reajuste, da_execucao]

    def da(medicao):
        r = cl.get(base, params={"medicao": medicao})
        assert r.status_code == 200, r.text
        # o recorte so' tira envios: o que fica e o resto da resposta sao os mesmos da lista inteira
        assert {**r.json(), "protocolos": None} == {**todos, "protocolos": None}
        assert [p for p in todos["protocolos"] if p in r.json()["protocolos"]] == r.json()["protocolos"]
        return [p["id"] for p in r.json()["protocolos"]]
    assert da(mid) == da(reajuste) == [do_reajuste, da_execucao]
    assert da(outro_mes) == [do_outro_mes] and da(seguinte) == [da_seguinte]
    assert da(sem_envio) == da(999_999) == []
    assert cl.get(base, params={"medicao": 0}).status_code == 422
    # so' os da medicao sao conferidos: e' o que a pagina dela deixa de esperar
    conferidos, detalhe = [], protocolo.detalhe
    monkeypatch.setattr(protocolo, "detalhe", lambda conn, pid, *a: conferidos.append(pid) or detalhe(conn, pid, *a))
    da(seguinte)
    assert conferidos == [da_seguinte]


def test_remover_assinado_preserva_montado_e_historico_e_desfaz_uma_vez(api, monkeypatch):
    from app import conferencia_cartas
    cl, cid, mid = api
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: rodadas.append(a))
    pid, corpo = _pronto(cl, cid, mid)
    url = f"/api/protocolos/{pid}"
    montado = cl.get(url + "/pacote").content
    pdf = cl.get(url + "/assinado").content
    visto = {"sha256": arquivos.sha_de(pdf)}
    assert cl.post(url + "/assinado/remover", json={"sha256": "0" * 64}).status_code == 409
    r = cl.post(url + "/assinado/remover", json=visto)
    assert r.status_code == 200, r.text
    evento = r.json()["remocao_id"]
    conferencia_cartas.rodar(*rodadas[0])  # a conferência que chegou tarde não volta
    d = cl.get(url).json()
    assert d["situacao"] == "montado"
    assert all(d[k] is None for k in ("assinado_arquivo", "assinado_sha256", "assinado_em", "conferencia"))
    assert cl.get(url + "/assinado").status_code == 404
    assert cl.get(url + "/pacote").content == montado
    assert cl.post("/api/protocolos/envio", json=corpo).status_code != 200
    with db.get_conn() as c:
        eventos = medicoes.edicoes_valor(c, [mid])[mid]
        assert any(e.get("remocao_id") == evento and e["carta_descartada_id"] == pid for e in eventos)
    voltar = url + f"/assinado/{evento}/desfazer-remocao"
    assert cl.post(voltar).status_code == 200
    assert cl.post(voltar).status_code == 409
    assert len(rodadas) == 2
    assert cl.get(url + "/assinado").content == pdf
    assert cl.post(url + "/assinado/remover", json=visto).status_code == 200
    assert cl.post(voltar).status_code == 409  # a remoção nova não é a do primeiro clique
    assert cl.get(url + f"/assinado?remocao={evento}").content == pdf


@pytest.mark.parametrize("estado", ["enviado", "externo", "reservado"])
def test_remover_assinado_recusa_envio_concluido_ou_reservado(api, estado):
    cl, cid, mid = api
    pid, corpo = _pronto(cl, cid, mid)
    url = f"/api/protocolos/{pid}/assinado"
    pdf = cl.get(url).content
    if estado == "enviado":
        assert cl.post("/api/protocolos/envio", json=corpo).status_code == 200
    else:
        c = db.get_conn()
        with db.mutacao(c):
            if estado == "externo":
                protocolo.descartar(c, _admin(c)["id"], pid, protocolo.POR_FORA)
            else:
                c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now'), envio_reservado_por=? WHERE id=?",
                          (_admin(c)["id"], pid))
        c.close()
    assert cl.post(url + "/remover", json={"sha256": arquivos.sha_de(pdf)}).status_code == 409
    assert cl.get(url).content == pdf


def test_remover_assinado_simultaneo_so_uma_vez(api):
    from concurrent.futures import ThreadPoolExecutor
    cl, cid, mid = api
    pid, _ = _pronto(cl, cid, mid)
    url = f"/api/protocolos/{pid}/assinado"
    visto = {"sha256": arquivos.sha_de(cl.get(url).content)}
    largada = threading.Barrier(2, timeout=10)

    def tirar():
        largada.wait()
        return cl.post(url + "/remover", json=visto).status_code

    with ThreadPoolExecutor(2) as pool:
        respostas = [pool.submit(tirar) for _ in range(2)]
        assert sorted(r.result() for r in respostas) == [200, 409]

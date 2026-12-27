"""Rotas dos pleitos e da medicao final (bloco 7): fluxo pela API com o simulador do Graph."""
import functools
import hashlib
import json
import re
import sqlite3
import threading

import pytest

from app import auditoria, cadastro_aplicar, correio, cronograma, db, envio_reserva, graph, pleitos, sino, tempo
from tests.test_envio_reserva import CEDO_PARA_REGISTRAR, CorreioFalso, concluir_o_registro, marca_final_falha
from tests.test_protocolo import CARTAS, _assinar, _contrato

# Gera PDF com a fonte da producao (Arial no Windows): a CI roda este modulo nos dois jobs (marcador pdf).
pytestmark = pytest.mark.pdf


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    c = db.get_conn()
    obra = {**_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), "datas_base": [{"mes": "2024-06", "indice": "INCC-DI"}]}
    cadastro_aplicar.aplicar(c, 1, {
        "orgaos": [{"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
                    "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "documentos_medicao": [],
                               "documentos_reajuste": []}}],
        "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
        "contratos": [obra], "avisos": [], "geral": {"cartas": CARTAS}})
    cid = c.execute("SELECT id FROM contratos").fetchone()[0]
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
              "VALUES (?, 30, 'execucao', '2026-08', 'protocolada')", (cid,))
    mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit(); c.close()
    return client_admin, cid, mid


def _arquivo(nome, dados, tipo):
    return {"arquivo": (nome, dados, tipo)}


def test_pleito_de_reajuste_pela_api(api):
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["corpo_padrao"] and r.json()["numero_oficio"] == "CT-122-LT-2026"
    cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "planilha_calculo"},
            files=_arquivo("memoria.xlsx", b"PK\x03\x04memoria",
                           "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
    cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "cronograma"},
            files=_arquivo("cronograma.pdf", b"%PDF-1.4 cronograma", "application/pdf"))
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    assert doc.status_code == 200 and doc.headers["content-type"] == "application/pdf"
    assert cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content),
                                                                  "application/pdf")).json()["conferencia"]["ok"]
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=_corpo(pv))
    assert r.status_code == 200, r.text
    ciclo = cl.get(f"/api/contratos/{cid}/reajuste").json()["ciclos"][0]
    assert ciclo["situacao"] == "apostilamento_pendente"


def test_reajuste_da_obra_traz_as_competencias_apostiladas_e_o_termo_do_pleito(api):
    """Issue #271: a aba Reajuste recebe as competencias apostiladas e o pleito com o termo que o atendeu."""
    cl, cid, _ = api
    assert cl.get(f"/api/contratos/{cid}/reajuste").json()["competencias"] == []
    c = db.get_conn()
    c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
              "enviado_em, instrumento_chave) VALUES (?, 'reajuste', 'cadastro', '2024-06', 2026, 'CT-1-LT-2026', "
              "'enviado', '2026-06-10', 'ap-1')", (cid,))
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados, data_base_mes) VALUES "
              "(?, 'ap-1', 'apostilamento_reajuste', '001/2026', '2026-09-15', ?, '2024-06')",
              (cid, '{"ciclo": 2026, "competencias": [{"competencia": "2026-07", "valor": "100,01", "medicao": 30}]}'))
    iid = c.execute("SELECT id FROM instrumentos").fetchone()[0]
    c.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, valor_previsto_centavos, "
              "origem, instrumento_id) VALUES (?, '2024-06', 2026, '2026-07', 10001, 'apostilamento', ?)", (cid, iid))
    c.commit(); c.close()
    r = cl.get(f"/api/contratos/{cid}/reajuste").json()
    assert [(x["competencia"], x["valor_centavos"], x["medicao"], x["instrumento_numero"]) for x in r["competencias"]] \
        == [("2026-07", 10001, 30, "001/2026")]
    assert r["pleitos"][0]["instrumento_chave"] == "ap-1"
    # a base de cada termo vem resolvida (rodada 3, PR #317): sem `data_base`, a guardada no termo quando foi
    # aplicado (migracao 055), mesmo depois que o contrato ganha a 2a data-base
    c = db.get_conn()
    c.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice) VALUES (?, '2024-04', 'SICRO')", (cid,))
    c.commit(); c.close()
    assert cl.get(f"/api/contratos/{cid}/reajuste").json()["bases_dos_termos"] == \
        [{"instrumento_id": iid, "data_base_mes": "2024-06"}]


def test_reajuste_da_obra_traz_so_os_aditivos_que_valem_como_termo(api):
    """Issue #390 (gate Sol, PR #407): a aba diz o termo aditivo que atendeu o pleito pelo mesmo criterio do ciclo;
    aditivo cancelado ou de execucao nao vem."""
    cl, cid, _ = api
    c = db.get_conn()
    for chave, natureza, cancelado in (("ta-01", "reajuste", None), ("ta-02", "execucao", None),
                                       ("ta-03", "reajuste", "2025-12-01 10:00:00")):
        c.execute("INSERT INTO aditivos (contrato_id, tipo, delta_valor_centavos, status, data_assinatura, numero, "
                  "chave_cadastro, natureza, cancelado_em) VALUES (?, 'valor', 100_01, 'assinado', '2025-07-10', ?, ?, ?, ?)",
                  (cid, chave.upper(), chave, natureza, cancelado))
    c.commit(); c.close()
    termos = cl.get(f"/api/contratos/{cid}/reajuste").json()["aditivos_de_reajuste"]
    assert [(t["chave"], t["tipo"], t["numero"], t["data"]) for t in termos] == \
        [("ta-01", "aditivo_valor", "TA-01", "2025-07-10")]


def test_reajuste_da_obra_nao_poe_o_aditivo_corrigido_em_ciclo_nenhum(api, monkeypatch):
    """Issue #409: TA2 corrige TA1 (que fechava 2026 pela data) para o ciclo 2025. Na resposta, so' o TA2 e' termo, e
    so' do 2025; o 2026, cujo pleito ainda esta' ligado ao TA1 ate' o proximo `aplicar`, espera o apostilamento."""
    import datetime

    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 10))     # ciclo 2026 da base 2024-06
    cl, cid, _ = api
    c = db.get_conn()
    for chave, assinado_em, ciclo, corrige in (("ta-01", "2026-07-10", None, None), ("ta-02", "2026-08-01", 2025, "ta-01")):
        c.execute("INSERT INTO aditivos (contrato_id, tipo, delta_valor_centavos, status, data_assinatura, numero, "
                  "chave_cadastro, natureza, data_base_mes, ciclo_reajuste, corrige_chave) "
                  "VALUES (?, 'valor', 100_01, 'assinado', ?, ?, ?, 'reajuste', '2024-06', ?, ?)",
                  (cid, assinado_em, chave.upper(), chave, ciclo, corrige))
    for ciclo, enviado_em, chave in ((2025, "2025-06-10", "ta-02"), (2026, "2026-06-10", "ta-01")):
        c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
                  "enviado_em, instrumento_chave) VALUES (?, 'reajuste', 'cadastro', '2024-06', ?, ?, 'enviado', ?, ?)",
                  (cid, ciclo, f"CT-1-LT-{ciclo}", enviado_em, chave))
    c.commit(); c.close()
    r = cl.get(f"/api/contratos/{cid}/reajuste").json()
    termos = {t["chave"] for t in r["aditivos_de_reajuste"]}
    assert termos == {"ta-02"}
    ciclos_do_termo: dict[str, set[int]] = {}
    for p in r["pleitos"]:
        if p["instrumento_chave"] in termos:
            ciclos_do_termo.setdefault(p["instrumento_chave"], set()).add(p["ciclo"])
    for k in r["ciclos"]:
        if k["apostilamento"]:
            ciclos_do_termo.setdefault(k["apostilamento"]["chave"], set()).add(k["ciclo"])
    assert ciclos_do_termo == {"ta-02": {2025}}
    k = r["ciclos"][0]
    assert (k["ciclo"], k["situacao"], k["apostilamento"]) == (2026, "apostilamento_pendente", None)


def test_reajuste_da_obra_traz_o_estado_de_cada_competencia_e_o_ciclo_a_reemitir(api, monkeypatch):
    """Issue #273: por data-base e ciclo, as competencias com o estado e o valor de cada fonte; aditivo de prazo
    assinado depois do pleito poe o ciclo em `reemitir`."""
    import datetime

    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 10))     # ciclo 2026 da base 2024-06
    cl, cid, _ = api
    assert cl.get(f"/api/contratos/{cid}/reajuste").json()["competencias_por_ciclo"] == []
    c = db.get_conn()
    c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
              "enviado_em) VALUES (?, 'reajuste', 'cadastro', '2024-06', 2026, 'CT-1-LT-2026', 'enviado', '2026-06-10')",
              (cid,))
    c.execute("INSERT INTO aditivos (contrato_id, tipo, status, data_assinatura) VALUES (?, 'prazo', 'assinado', "
              "'2026-08-01')", (cid,))
    c.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, valor_previsto_centavos, "
              "origem) VALUES (?, '2024-06', 2026, '2026-07', 10001, 'manual')", (cid,))
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 1, 'reajuste', '2026-07', 'planilha_enviada', 10003)", (cid,))
    c.commit(); c.close()
    r = cl.get(f"/api/contratos/{cid}/reajuste").json()
    assert r["ciclos"][0]["situacao"] == "reemitir"
    assert r["ciclos"][0]["aditivo"]["data_assinatura"] == "2026-08-01"
    [grupo] = r["competencias_por_ciclo"]
    assert (grupo["data_base_mes"], grupo["ciclo"]) == ("2024-06", 2026)
    [x] = grupo["competencias"]
    assert {k: x[k] for k in ("competencia", "estado", "previsto_centavos", "previsto_origem", "pedido_centavos",
                              "aprovado_centavos", "apostilada", "apostilado_centavos", "faturado_centavos",
                              "recebida_em", "medicao_numero")} == {
        "competencia": "2026-07", "estado": "pedida", "previsto_centavos": 10001, "previsto_origem": "manual",
        "pedido_centavos": 10003, "aprovado_centavos": None, "apostilada": False, "apostilado_centavos": None,
        "faturado_centavos": None, "recebida_em": None, "medicao_numero": 1}


def test_reajuste_da_obra_traz_a_marca_de_aviso_e_os_aditivos_da_linha_do_tempo(api, monkeypatch):
    """Issue #275: cada competencia diz o aviso que a marca na aba; cada ciclo traz os aditivos da linha do tempo."""
    import datetime

    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 10))
    cl, cid, _ = api
    assert cl.get(f"/api/contratos/{cid}/reajuste").json()["ciclos"][0]["aditivos"] == []
    c = db.get_conn()
    c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
              "enviado_em) VALUES (?, 'reajuste', 'cadastro', '2024-06', 2026, 'CT-1-LT-2026', 'enviado', '2026-06-10')",
              (cid,))
    c.execute("INSERT INTO aditivos (contrato_id, tipo, status, data_assinatura, numero) VALUES (?, 'prazo', 'assinado', "
              "'2026-08-01', '2º TA')", (cid,))
    c.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, valor_previsto_centavos, "
              "origem) VALUES (?, '2024-06', 2026, '2026-07', 10001, 'manual')", (cid,))
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 1, 'reajuste', '2026-07', 'planilha_enviada', 10102)", (cid,))
    c.commit(); c.close()
    r = cl.get(f"/api/contratos/{cid}/reajuste").json()
    assert [(a["numero"], a["tipo"], a["data_assinatura"]) for a in r["ciclos"][0]["aditivos"]] == \
        [("2º TA", "prazo", "2026-08-01")]
    [x] = r["competencias_por_ciclo"][0]["competencias"]
    # issue #648: R$ 1,01 acima do previsto, e a aba nao recebe a marca de diferenca; os valores continuam
    assert "avisos" not in x and (x["previsto_centavos"], x["pedido_centavos"]) == (10001, 10102)
    # rodada 1 da PR #438: a origem de cada soma e a linha do tempo de cada ciclo com pleito enviado
    assert (x["medicoes_pedido"], x["medicoes_aprovado"], x["medicoes_nota"]) == ([1], [], [])
    assert [(t["data_base_mes"], t["ciclo"], t["termo"], [a["numero"] for a in t["aditivos"]])
            for t in r["linhas_do_tempo"]] == [("2024-06", 2026, None, ["2º TA"])]


def test_pecas_do_orgao_entram_como_anexo_pela_api(api):
    """Issue #50: a API aceita as pecas que o orgao pede no pleito de reajuste (falencia, contrato social, ...)."""
    cl, cid, _ = api
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    for tipo in ("falencia", "contrato_social", "documento_representante", "balanco"):
        r = cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": tipo},
                    files=_arquivo(f"{tipo}.pdf", b"%PDF-1.4 " + tipo.encode(), "application/pdf"))
        assert r.status_code < 300, r.text
    assert cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "inventado"},
                   files=_arquivo("x.pdf", b"%PDF-1.4 x", "application/pdf")).status_code == 422


def test_medicao_final_pela_api_poe_o_contrato_em_encerramento(api):
    cl, cid, mid = api
    assert cl.post(f"/api/medicoes/{mid}/final", json={"data": "2026-09-10"}).json()["final"] == 1
    assert cl.get(f"/api/contratos/{cid}/prazos").json()["situacao"]["encerramento"]["desde"] == "2026-09-10"
    assert cl.post(f"/api/medicoes/{mid}/final/desmarcar", json={"motivo": ""}).status_code == 422
    assert cl.post(f"/api/medicoes/{mid}/final/desmarcar", json={"motivo": "engano"}).json()["final"] == 0
    assert cl.get("/api/pleitos/999999").status_code == 404


def test_prazos_da_obra_traz_a_sugestao_de_dias(api):
    """Issue #292: a aba Prazos recebe a conta da sugestao (saldo, ritmo, janela) junto com o historico."""
    cl, cid, _ = api
    s = cl.get(f"/api/contratos/{cid}/prazos").json()["sugestao"]
    assert {"saldo_centavos", "ritmo_centavos", "meses", "de", "ate", "dias", "novo_fim", "motivo"} <= set(s)
    assert s["meses"] == 6


# --- envio unico e registrado (pacote 1 da fase 4, 10/10/2026) ---------------------------------------------

def _pronto(cl, cid):
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    cl.post(f"/api/pleitos/{pid}/montar", json={})
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf"))
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    return pid, {**_corpo(pv), "justificativa": "teste do envio concorrente"}


def _corpo(pv: dict) -> dict:
    """O pedido de envio com o que a pessoa conferiu na previa, como a tela o manda."""
    return {**{k: pv[k] for k in ("para", "copia", "assunto", "corpo")}, "anexos_previa": pv["anexos"],
            "pendencias_previa": [x["mensagem"] for x in pv["pendencias"]]}


def _conferido_de_novo(cl, pid: int, corpo: dict) -> dict:
    """O mesmo e-mail, com a previa aberta de novo: os anexos e as pendencias de agora."""
    novo = _corpo(cl.post(f"/api/pleitos/{pid}/previa").json())
    return {**corpo, **{k: novo[k] for k in ("anexos_previa", "pendencias_previa")}}


def _estado(pid):
    c = db.get_conn()
    try:
        p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM pleitos WHERE id=?", (pid,)).fetchone()
        return dict(p), c.execute("SELECT COUNT(*) FROM envios").fetchone()[0]
    finally:
        c.close()


def test_segundo_envio_do_pleito_durante_o_primeiro_e_recusado(api, monkeypatch):
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    args = [corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa")]
    c = db.get_conn()
    u = {"id": c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0],
         "email": "admin@lotufo.com"}
    erros = []

    def segundo():
        outra = db.get_conn()
        try:
            pleitos.enviar(outra, u, pid, *args)
        except Exception as e:
            erros.append(e)
        finally:
            outra.close()

    falso = CorreioFalso(no_meio=segundo)
    monkeypatch.setattr(correio, "cliente", falso)
    eid = pleitos.enviar(c, u, pid, *args)
    c.close()
    assert [type(e).__name__ for e in erros] == ["EnvioEmAndamento"]
    assert len(falso.enviados) == 1
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": eid, "envio_reservado_em": None}, 1)


def test_oficio_recusado_pela_conta_microsoft_fica_no_sino_ate_sair_ou_ser_descartado(api, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    args = [corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa")]
    c = db.get_conn()
    u = {"id": c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0], "email": "admin@lotufo.com"}
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
    with pytest.raises(graph.TokenRecusado):
        pleitos.enviar(c, u, pid, *args)
    item, = sino._nao_enviados(c)
    assert item["titulo"] == "Ofício não enviado: recusado pela conta Microsoft" and "CT-122" in item["objeto"]
    assert item["destino"] == {"tipo": "prazos", "contrato_id": cid}
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    pleitos.enviar(c, u, pid, *args)
    assert sino._nao_enviados(c) == []
    c.close()


def test_pleito_registrado_pela_metade_diz_que_saiu_e_trava_a_repeticao(api, monkeypatch):
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    original = auditoria.registrar

    def trava_so_o_pleito(conn, usuario_id, acao, *a, **k):
        if acao == "pleito.enviar":
            raise sqlite3.OperationalError("database is locked")
        return original(conn, usuario_id, acao, *a, **k)

    monkeypatch.setattr(auditoria, "registrar", trava_so_o_pleito)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 500 and "O e-mail SAIU" in r.json()["detail"], r.text
    p, envios = _estado(pid)
    assert p["situacao"] != "enviado" and p["envio_reservado_em"] is not None and envios == 1
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 409 and len(falso.enviados) == 1


def test_data_base_com_digito_arabe_indico_da_422(api):
    r"""A-14 (testes de quebra 10/10/2026): o padrao de `data_base_mes` usava `\d`."""
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122",
                                                       "data_base_mes": "٢٠٢٤-06"})
    assert r.status_code == 422
    assert any(e["loc"][-1] == "data_base_mes" for e in r.json()["detail"]), r.text


def test_validacao_do_pleito_em_portugues(api):
    """B-12 (10/10/2026): "Input should be less than or equal to 3650" chegava cru na tela."""
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "999", "dias": 99999,
                                                      "justificativa": "teste de quebra"})
    assert r.status_code == 422
    erro = next(e for e in r.json()["detail"] if e["loc"][-1] == "dias")
    assert erro["msg"] == "no máximo 3650"
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"numero_oficio": "999"}, headers={"X-Dash-Tela": "2"})
    assert next(e for e in r.json()["detail"] if e["loc"][-1] == "tipo")["msg"] == "campo obrigatório"
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "999", "dias": "muitos"})
    assert next(e for e in r.json()["detail"] if e["loc"][-1] == "dias")["msg"] == "valor inválido"


def test_pagina_aberta_antes_da_atualizacao_manda_recarregar(api):
    """A pagina de antes nao manda o que a pessoa conferiu na previa do oficio."""
    cl, _, _ = api
    corpo = {"para": ["orgao@exemplo.com"], "copia": [], "assunto": "Ofício", "corpo": "Segue."}
    r = cl.post("/api/pleitos/1/enviar", json=corpo)
    assert r.status_code == 422
    assert r.json()["detail"] == ("Esta página foi aberta antes da atualização do sistema. Nada foi enviado nem gravado: copie "
                                  "o que escreveu, recarregue a página (F5) e repita.")
    r = cl.post("/api/pleitos/1/enviar", json=corpo, headers={"X-Dash-Tela": "2"})
    assert [e["loc"][-1] for e in r.json()["detail"]] == ["anexos_previa", "pendencias_previa"]


def test_json_truncado_diz_json_invalido(api):
    """Gate Sol S3 (10/10/2026): corpo JSON torto virava "valor inválido" com loc numerica (posicao do erro)."""
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/pleitos", content=b'{"x":', headers={"Content-Type": "application/json"})
    assert r.status_code == 422
    assert r.json()["detail"] == [{"type": "json_invalid", "loc": ["body"], "msg": "JSON inválido ou incompleto"}]


# --- um rascunho aberto por ciclo (issue #9) --------------------------------------------------------------

def test_segundo_pleito_do_mesmo_ciclo_da_409_ate_descartar_o_primeiro(api):
    cl, cid, _ = api
    primeiro = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"})
    assert primeiro.status_code == 201, primeiro.text
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "130"})
    assert r.status_code == 409, r.text
    assert "CT-122-LT-2026" in r.json()["detail"] and "em aberto" in r.json()["detail"]
    assert cl.post(f"/api/pleitos/{primeiro.json()['id']}/descartar", json={"motivo": "ofício errado"}).status_code == 200
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "130"})
    assert r.status_code == 201, r.text


def test_pleito_enviado_libera_criar_outro_no_mesmo_ciclo(api):
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "130"}).status_code == 409
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 200
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "130"})
    assert r.status_code == 201, r.text


def test_rascunho_aberto_trava_so_o_mesmo_tipo(api):
    cl, cid, _ = api
    prazo = {"tipo": "prazo", "numero_oficio": "310", "dias": 60, "justificativa": "interferências na via"}
    assert cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).status_code == 201
    assert cl.post(f"/api/contratos/{cid}/pleitos", json=prazo).status_code == 201
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={**prazo, "numero_oficio": "311"})
    assert r.status_code == 409 and "pedido de prorrogação" in r.json()["detail"], r.text


def test_dois_pleitos_simultaneos_do_mesmo_ciclo_criam_um_so(api):
    _, cid, _ = api
    c = db.get_conn()
    uid = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    c.close()
    largada, criados, erros = threading.Barrier(2, timeout=10), [], []

    def criar(numero):
        conn = db.get_conn()
        try:
            largada.wait()
            criados.append(pleitos.criar(conn, uid, cid, "reajuste", numero))
        except Exception as e:
            erros.append(e)
        finally:
            conn.close()

    ts = [threading.Thread(target=criar, args=(n,)) for n in ("122", "130")]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(criados) == 1 and [type(e).__name__ for e in erros] == ["RascunhoAberto"]


def test_pleito_com_envio_reservado_nao_se_descarta_e_segura_o_ciclo(api):
    """Revisor da PR #94 (R1): e-mail que saiu sem registro deixa a reserva presa; descartar e criar outro
    abriria caminho para o segundo oficio do mesmo ciclo."""
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    c = db.get_conn()
    uid = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    envio_reserva.reservar(c, "pleitos", pid, uid)
    c.close()
    r = cl.post(f"/api/pleitos/{pid}/descartar", json={"motivo": "ofício errado"})
    # a mesma recusa do envio: com o codigo, a tela oferece a liberacao (revisor da PR #94, R2)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
    assert "Enviados" in r.json()["detail"]["mensagem"] and r.json()["detail"]["liberavel_a_partir_de"]
    assert _estado(pid)[0]["situacao"] == "assinado"
    assert cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "130"}).status_code == 409


def test_pleito_descartado_durante_o_envio_nao_sai(api, monkeypatch):
    """Revisor da PR #94 (R1): outra aba descarta entre a leitura do envio e a reserva; o e-mail nao pode sair."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    original = pleitos.previa_envio

    def previa_e_descarte_na_outra_aba(conn, *a, **k):
        pv = original(conn, *a, **k)
        outra = db.get_conn()
        try:
            uid = outra.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
            pleitos.descartar(outra, uid, pid, "descartado na outra aba")
        finally:
            outra.close()
        return pv

    monkeypatch.setattr(pleitos, "previa_envio", previa_e_descarte_na_outra_aba)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and "descartado" in r.json()["detail"], r.text
    assert falso.enviados == []
    assert _estado(pid) == ({"situacao": "descartado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_envio_e_registro_por_fora_ao_mesmo_tempo_um_passa_e_o_outro_recebe_409(api, monkeypatch):
    """Dois pedidos de verdade: o envio ja' leu o oficio quando a outra pessoa o registra como protocolado no orgao. O
    registro passa, o envio recebe 409 e nenhum e-mail sai."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    lido, registrado = threading.Event(), threading.Event()
    reservar = envio_reserva.reservar

    def espera_o_registro(*a, **k):
        lido.set()
        assert registrado.wait(20)
        return reservar(*a, **k)

    monkeypatch.setattr(envio_reserva, "reservar", espera_o_registro)
    respostas = {}
    envio = threading.Thread(target=lambda: respostas.update(envio=cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)))
    envio.start()
    assert lido.wait(20)
    respostas["por_fora"] = cl.post(f"/api/pleitos/{pid}/envio-externo",
                                    data={"data": tempo.hoje_local().isoformat(), "meio": "protocolo", "protocolo": "123"})
    registrado.set()
    envio.join(30)
    assert {k: r.status_code for k, r in respostas.items()} == {"por_fora": 200, "envio": 409}, respostas["envio"].text
    detalhe = respostas["envio"].json()["detail"]
    assert detalhe["codigo"] == "ENVIO_CONCLUIDO_NO_MEIO" and "registrado como enviado por fora" in detalhe["mensagem"]
    assert falso.enviados == []
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_oficio_nao_sai_diferente_da_previa_que_a_pessoa_conferiu(api, monkeypatch):
    """Com a previa aberta, a carta e' montada de novo (perde a assinatura) ou um anexo e' trocado, na mesma tela ou por
    outra pessoa: o envio recusa, diz o que mudou, e a justificativa escrita para a lista de antes nao vale para a nova."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)

    def recusado(pedido, trecho):
        r = cl.post(f"/api/pleitos/{pid}/enviar", json=pedido)
        assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM", r.text
        assert trecho in r.json()["detail"]["mensagem"] and falso.enviados == []
        assert _estado(pid)[0]["envio_reservado_em"] is None

    assinado = cl.get(f"/api/pleitos/{pid}/documento").content
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    recusado(corpo, "Carta ainda não assinada")
    # a assinada de volta: as pendencias sao as de antes, e os anexos tambem; so' a troca do arquivo os muda
    assert cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", assinado, "application/pdf")).status_code == 200
    memoria = _anexar(cl, pid, "memoria.xlsx", b"PK\x03\x04memoria")
    corpo = _conferido_de_novo(cl, pid, corpo)
    assert cl.post(f"/api/pleitos/{pid}/anexos/{memoria}/remover").status_code == 200
    _anexar(cl, pid, "memoria.xlsx", b"PK\x03\x04MEMORIA")                # mesmo nome e mesmo tamanho
    recusado(corpo, "Os anexos mudaram depois da prévia")
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=_conferido_de_novo(cl, pid, corpo)).status_code == 200
    assert len(falso.enviados) == 1


def test_a_carta_para_assinar_e_a_assinada_se_baixam_separadas(api):
    """Com a assinada anexada, quem baixa para assinar recebe a montada; a assinada tem o proprio nome de arquivo."""
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    montada, assinada, padrao = (cl.get(f"/api/pleitos/{pid}/documento{q}") for q in ("?qual=montada", "?qual=assinada", ""))
    p = cl.get(f"/api/pleitos/{pid}").json()
    assert [hashlib.sha256(r.content).hexdigest() for r in (montada, assinada, padrao)] == \
        [p["montado_sha256"], p["assinado_sha256"], p["assinado_sha256"]]
    assert "assinada.pdf" in assinada.headers["content-disposition"]
    assert "assinada" not in montada.headers["content-disposition"]
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    assert cl.get(f"/api/pleitos/{pid}/documento?qual=assinada").status_code == 404      # a carta nova ainda nao tem


def test_simbolo_que_o_pdf_nao_desenha_aparece_no_que_falta_e_na_previa(api):
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    aviso = {"codigo": "letra", "mensagem": "O PDF da carta sai sem estes símbolos, que a letra dela não tem: ✓ ☑. Troque-os "
                                            "no texto e monte a carta de novo"}
    corpo = cl.get(f"/api/pleitos/{pid}").json()["corpo_carta"]
    assert aviso in cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": f"Itens: ✓ um, ☑ dois.\n\n{corpo}"}).json()["pendencias"]
    assert aviso in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]
    assert "letra" not in [x["codigo"] for x in cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": corpo}).json()["pendencias"]]


def test_montar_de_uma_tela_antiga_nao_apaga_a_carta_que_outra_pessoa_montou(api):
    """A tela diz qual carta montada mostrava. Com outra no servidor, montar e baixar recusam e dizem quem montou e quando;
    o texto e a assinada da outra pessoa ficam."""
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    antes = cl.get(f"/api/pleitos/{pid}").json()
    texto = antes["corpo_carta"]
    r = cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": f"{texto}\n\nParágrafo da colega.", "carta_vista": antes["montado_sha256"],
                                                     "assinada_vista": antes["assinado_sha256"]})
    assert r.status_code == 200
    da_colega = r.json()
    for r in (cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": f"{texto}\n\nMeu parágrafo.", "carta_vista": antes["montado_sha256"]}),
              cl.get(f"/api/pleitos/{pid}/documento?qual=montada&vista={antes['montado_sha256']}")):
        assert r.status_code == 409 and r.json()["detail"]["codigo"] == "CARTA_MUDOU", r.text
        assert re.fullmatch(r"Esta carta foi montada por .+ em \d\d/\d\d às \d\d:\d\d, depois que esta página foi aberta: confira o "
                            r"texto de agora", r.json()["detail"]["mensagem"])
    agora = cl.get(f"/api/pleitos/{pid}").json()
    assert "Parágrafo da colega." in agora["corpo_carta"] and agora["montado_sha256"] == da_colega["montado_sha256"]
    assert cl.get(f"/api/pleitos/{pid}/documento?qual=montada&vista={agora['montado_sha256']}").status_code == 200
    assert cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": texto, "carta_vista": agora["montado_sha256"]}).status_code == 200


def test_montar_de_uma_tela_de_antes_da_assinada_nao_a_joga_fora(api):
    """A carta montada segue a mesma quando a colega anexa a assinada: a tela diz tambem qual assinada mostrava. Recusa ate' a
    pessoa ver que ela existe; ai' montar por cima e' escolha dela."""
    cl, cid, _ = api
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    antes = cl.post(f"/api/pleitos/{pid}/montar", json={"carta_vista": None}).json()
    doc = cl.get(f"/api/pleitos/{pid}/documento?qual=montada")
    assinada = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf")).json()
    assert assinada["montado_sha256"] == antes["montado_sha256"]
    pedido = {"corpo": antes["corpo_carta"], "carta_vista": antes["montado_sha256"]}
    for visto in ({}, {"assinada_vista": None}, {"assinada_vista": "a" * 64}):
        r = cl.post(f"/api/pleitos/{pid}/montar", json={**pedido, **visto})
        assert r.status_code == 409 and r.json()["detail"]["codigo"] == "CARTA_MUDOU", r.text
        assert re.fullmatch(r"A carta assinada foi anexada por .+ em \d\d/\d\d às \d\d:\d\d, depois que esta página foi aberta: com "
                            r"a mudança, ela deixaria de valer", r.json()["detail"]["mensagem"])
    assert cl.get(f"/api/pleitos/{pid}").json()["assinado_sha256"] == assinada["assinado_sha256"]
    r = cl.post(f"/api/pleitos/{pid}/montar", json={**pedido, "assinada_vista": assinada["assinado_sha256"]})
    assert r.status_code == 200 and r.json()["assinado_sha256"] is None, r.text


def test_duas_montagens_da_mesma_tela_ao_mesmo_tempo_so_uma_vale(api):
    cl, cid, _ = api
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    largada, respostas = threading.Barrier(2, timeout=10), []

    def montar(texto):
        largada.wait()
        respostas.append(cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": texto, "carta_vista": None}))

    ts = [threading.Thread(target=montar, args=(f"Texto {n}.",)) for n in (1, 2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    valeu = next(r.json() for r in respostas if r.status_code == 200)
    assert cl.get(f"/api/pleitos/{pid}").json()["corpo_carta"] == valeu["corpo_carta"]


def _prazo_montado(cl, cid, dias=90) -> int:
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "070", "dias": dias,
                                                         "justificativa": "Interferências na via"}).json()["id"]
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf"))
    return pid


def _visto(p: dict) -> dict:
    return {k: p[k] for k in ("numero_oficio", "dias", "justificativa", "montado_sha256", "assinado_sha256")}


def _corrigir(cl, pid, pedido, tela=None):
    """A correcao pela janela, aberta na pagina `tela` (a de agora, se nao disser)."""
    return cl.post(f"/api/pleitos/{pid}/corrigir", json={**pedido, "visto": _visto(tela or cl.get(f"/api/pleitos/{pid}").json())})


def _prazo(cl, cid, **extra) -> dict:
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "070", "dias": 90,
                                                       "justificativa": "Interferências na via", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def test_corrigir_de_uma_pagina_antiga_nao_desfaz_a_correcao_nem_a_assinada_da_colega(api):
    cl, cid, _ = api
    da_tela = _prazo(cl, cid)
    pid, meu = da_tela["id"], {"numero_oficio": "071", "dias": 90, "justificativa": da_tela["justificativa"]}
    assert cl.post(f"/api/pleitos/{pid}/corrigir", json=meu).status_code == 422             # sem dizer o que via, nao entra

    def recusa(tela, frase):
        r = _corrigir(cl, pid, meu, tela)
        assert r.status_code == 409 and r.json()["detail"]["codigo"] == "CARTA_MUDOU", r.text
        assert re.fullmatch(frase.format(r"por .+ em \d\d/\d\d às \d\d:\d\d, depois que esta página foi aberta: .+"),
                            r.json()["detail"]["mensagem"]), r.text
    corrigido = _corrigir(cl, pid, {"numero_oficio": "070", "dias": 120, "justificativa": "Interferências na via, com o laudo"}).json()
    recusa(da_tela, "Este pedido foi corrigido {}")
    montado = cl.post(f"/api/pleitos/{pid}/montar", json={"carta_vista": None}).json()
    recusa(corrigido, "Esta carta foi montada {}")
    doc = cl.get(f"/api/pleitos/{pid}/documento?qual=montada")
    assinado = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf")).json()
    recusa(montado, "A carta assinada foi anexada {}")
    agora = cl.get(f"/api/pleitos/{pid}").json()
    assert _visto(agora) == _visto(assinado) and agora["dias"] == 120 and agora["situacao"] == "assinado"
    # quem ja' viu os dados de agora corrige: so' o numero muda
    r = _corrigir(cl, pid, {**meu, "dias": 120, "justificativa": agora["justificativa"]}, agora)
    assert r.status_code == 200 and (r.json()["numero_oficio"], r.json()["dias"]) == ("CT-071-LT-2026", 120), r.text


def test_duas_correcoes_da_mesma_pagina_ao_mesmo_tempo_so_uma_vale(api):
    cl, cid, _ = api
    p = _prazo(cl, cid)
    base = {k: p[k] for k in ("numero_oficio", "dias", "justificativa")}
    largada, respostas = threading.Barrier(2, timeout=10), []

    def corrigir(mais):
        largada.wait()
        respostas.append(_corrigir(cl, p["id"], {**base, **mais}, p))
    ts = [threading.Thread(target=corrigir, args=(mais,)) for mais in ({"numero_oficio": "071"}, {"dias": 120})]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    valeu = next(r.json() for r in respostas if r.status_code == 200)
    assert _visto(cl.get(f"/api/pleitos/{p['id']}").json()) == _visto(valeu)


def test_correcao_que_entra_enquanto_a_carta_se_monta_nao_deixa_o_pdf_com_o_numero_antigo(api, monkeypatch):
    from app import carta
    cl, cid, _ = api
    p = _prazo(cl, cid)
    gerar, no_meio = carta.gerar, []

    def corrige_e_gera(ct):
        if not no_meio:
            no_meio.append(_corrigir(cl, p["id"], {"numero_oficio": "071", "dias": 90, "justificativa": p["justificativa"]}, p).status_code)
        return gerar(ct)
    monkeypatch.setattr(carta, "gerar", corrige_e_gera)
    r = cl.post(f"/api/pleitos/{p['id']}/montar", json={"corpo": "Texto.", "carta_vista": None})
    assert no_meio == [200] and r.status_code == 409 and "Este pedido foi corrigido por" in r.json()["detail"]["mensagem"], r.text
    agora = cl.get(f"/api/pleitos/{p['id']}").json()
    assert (agora["numero_oficio"], agora["montado_sha256"], agora["situacao"]) == ("CT-071-LT-2026", None, "rascunho")


def test_numero_dias_e_justificativa_se_corrigem_ate_o_envio_e_a_carta_se_monta_de_novo(api):
    cl, cid, _ = api
    c = db.get_conn(); c.execute("UPDATE contratos SET execucao_fim='2026-10-20', vigencia_fim='2028-01-20'"); c.commit(); c.close()
    pid = _prazo_montado(cl, cid)
    novo = {"numero_oficio": "091", "dias": 120, "justificativa": "Interferências na via e chuva"}
    for errado, trecho in (({"dias": None}, "dias"), ({"justificativa": " "}, "justificativa"), ({"numero_oficio": "x"}, "número")):
        r = _corrigir(cl, pid, {**novo, **errado})
        assert r.status_code == 422 and trecho in r.text, r.text
    r = _corrigir(cl, pid, novo)
    assert r.status_code == 200, r.text
    p = r.json()
    assert (p["numero_oficio"], p["dias"], p["justificativa"], p["situacao"]) == ("CT-091-LT-2026", 120, novo["justificativa"], "rascunho")
    assert p["montado_arquivo"] is p["assinado_arquivo"] is p["conferencia"] is p["corpo_carta"] is None
    assert "Pedimos 120 dias" in p["corpo_padrao"] and "e chuva" in p["corpo_padrao"]
    assert "Carta ainda não montada" in [x["mensagem"] for x in p["pendencias"]]
    # o texto que a pessoa mexeu fica, e o aviso diz o que nele e' de antes
    texto = f"{p['corpo_padrao']}\n\nMeu parágrafo."
    assert "carta_dado_velho" not in [x["codigo"] for x in cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": texto}).json()["pendencias"]]
    r = _corrigir(cl, pid, {**novo, "dias": 60})
    assert r.json()["corpo_carta"] == texto
    velho = [x["mensagem"] for x in r.json()["pendencias"] if x["codigo"] == "carta_dado_velho"]
    assert velho and "dias pedidos 120 dias (agora 60 dias)" in velho[0], r.json()["pendencias"]
    c = db.get_conn()
    ev = [json.loads(x[0]) for x in c.execute("SELECT depois FROM audit_log WHERE acao='pleito.corrigir' ORDER BY id")]
    c.close()
    assert [(x["dias"], x["ano_digitado"]) for x in ev] == [(120, False), (60, False)]
    assert _corrigir(cl, pid, {**novo, "numero_oficio": "CT-091-LT-2026", "dias": 50}).status_code == 200
    assert _corrigir(cl, pid, {**novo, "numero_oficio": "CT-091-LT-2027", "dias": 50}).status_code == 200
    c = db.get_conn()
    anos = [x[0] for x in c.execute("SELECT json_extract(depois, '$.ano_digitado') FROM audit_log WHERE acao='pleito.corrigir' ORDER BY id")]
    c.close()
    assert anos == [0, 0, 0, 1]             # a janela manda o numero inteiro: so' o ano trocado e' escolha da pessoa
    # quem tinha a carta de antes na tela nao monta por cima da correcao
    r = cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": texto, "carta_vista": "a" * 64})
    assert r.status_code == 409 and "Este pedido foi corrigido por" in r.json()["detail"]["mensagem"], r.text


def test_correcao_do_oficio_nao_entra_com_o_email_saindo_nem_depois_do_envio(api):
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    c = db.get_conn(); envio_reserva.reservar(c, "pleitos", pid, _uid()); c.close()
    r = _corrigir(cl, pid, {"numero_oficio": "130"})
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
    c = db.get_conn(); envio_reserva.liberar(c, "pleitos", pid); c.close()
    assert _corrigir(cl, pid, {"numero_oficio": "122"}).json()["situacao"] == "assinado"     # nada mudou
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 200
    r = _corrigir(cl, pid, {"numero_oficio": "130"})
    assert r.status_code == 422 and "enviado" in r.json()["detail"], r.text


def test_carta_que_pede_outros_dias_avisa_antes_de_sair(api):
    """A pessoa troca 90 por 120 no texto e o pedido continua com 90: a lista da obra diria 90 dias pedidos."""
    cl, cid, _ = api
    c = db.get_conn(); c.execute("UPDATE contratos SET execucao_fim='2026-10-20', vigencia_fim='2028-01-20'"); c.commit(); c.close()
    pid = _prazo_montado(cl, cid)
    texto = cl.get(f"/api/pleitos/{pid}").json()["corpo_carta"]

    def avisos(corpo):
        r = cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": corpo})
        return [x["mensagem"] for x in r.json()["pendencias"] if x["codigo"] == "dias_do_texto"]
    aviso = ["A carta fala em 120 dias, e o pedido está com 90 dias: corrija o pedido ou o texto"]
    assert avisos(texto.replace("90 dias", "120 dias")) == aviso
    assert aviso[0] in [x["mensagem"] for x in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]]
    assert avisos(texto.replace("90 dias", "120 (cento e vinte) dias")) == aviso
    assert avisos(f"{texto}\n\nForam 18 dias parados.") == [] == avisos(texto)


@pytest.mark.parametrize("vigencia", ["2027-01-18", "2027-02-17"])       # a folga igual aos dias pedidos e aos escritos
def test_dias_da_folga_da_vigencia_nao_se_confundem_com_os_pedidos(api, vigencia):
    """A carta diz "mantida a folga de 90 dias": esse 90 nao responde pelo pedido, nem faz a carta certa parecer velha."""
    cl, cid, _ = api
    c = db.get_conn(); c.execute("UPDATE contratos SET execucao_fim='2026-10-20', vigencia_fim=?", (vigencia,)); c.commit(); c.close()
    p = _prazo(cl, cid)
    pid = p["id"]

    def avisos(corpo):
        r = cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": corpo})
        return [x["mensagem"] for x in r.json()["pendencias"] if x["codigo"] in ("dias_do_texto", "carta_dado_velho")]
    assert avisos(p["corpo_padrao"]) == []
    aviso = ["A carta fala em 120 dias, e o pedido está com 90 dias: corrija o pedido ou o texto"]
    for escrito in ("120", "120 (cento e vinte)", "cento e vinte (120)"):
        assert avisos(p["corpo_padrao"].replace("Pedimos 90 dias", f"Pedimos {escrito} dias")) == aviso, escrito
    agora = _corrigir(cl, pid, {"numero_oficio": "070", "dias": 120, "justificativa": p["justificativa"]}).json()["corpo_padrao"]
    assert "mantida a folga de" in agora
    for escrito in ("120", "120 (cento e vinte)", "cento e vinte (120)"):
        assert avisos(agora.replace("Pedimos 120 dias", f"Pedimos {escrito} dias")) == [], escrito
    assert len(avisos(agora.replace("Pedimos 120 dias", "Pedimos 90 dias"))) == 1


def test_justificativa_reescrita_na_carta_nao_parece_outro_pedido(api):
    """A justificativa tambem dizia 90 dias, e a pessoa a reescreve dentro da carta com outro numero: a carta segue pedindo
    90. Com a frase do pedido mudada, o aviso continua, reescrita a justificativa ou nao."""
    cl, cid, _ = api
    p = _prazo(cl, cid, justificativa="Foram 90 dias de interferência na via.")

    def avisos(corpo):
        r = cl.post(f"/api/pleitos/{p['id']}/montar", json={"corpo": corpo})
        return [x["mensagem"] for x in r.json()["pendencias"] if x["codigo"] == "dias_do_texto"]
    reescrita = p["corpo_padrao"].replace(p["justificativa"], "A concessionária levou três meses e pede mais 30 dias.")
    assert "Pedimos 90 dias" in reescrita and avisos(reescrita) == []
    assert avisos(p["corpo_padrao"].replace("Pedimos 90 dias", "Pedimos 120 dias")) == [
        "A carta fala em 120 dias, e o pedido está com 90 dias: corrija o pedido ou o texto"]
    assert len(avisos(reescrita.replace("Pedimos 90 dias", "Pedimos 120 dias"))) == 1


def test_numero_do_oficio_se_confere_enquanto_se_digita(api):
    cl, cid, _ = api
    pid = _prazo_montado(cl, cid)
    r = cl.get(f"/api/contratos/{cid}/numero-oficio", params={"numero": "70"})
    assert r.status_code == 200 and r.json()["na_carta"] == "CT/070/LT/2026"
    assert len(r.json()["usos"]) == 1 and "pleito de prazo" in r.json()["usos"][0]
    assert cl.get(f"/api/contratos/{cid}/numero-oficio", params={"numero": "70", "pleito": pid}).json()["usos"] == []
    assert cl.get(f"/api/contratos/{cid}/numero-oficio", params={"numero": "abc"}).status_code == 422


def test_corpo_formatado_do_pleito_sai_sanitizado(api, tmp_path):
    """Issue #191: o HTML do editor passa pela lista fechada antes de ir ao orgao."""
    from tests.test_html_email import LIMPO, PERIGOSO, corpo_enviado
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json={**corpo, "corpo": PERIGOSO})
    assert r.status_code == 200, r.text
    assert corpo_enviado(tmp_path / "sim") == LIMPO


# --- previsao de reajuste lida da planilha do pleito (issue #272; spec 2026-10-20 §2.2) ---------------------

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _previsoes(cid):
    c = db.get_conn()
    try:
        return [dict(r) for r in c.execute("SELECT competencia, valor_previsto_centavos AS valor, origem, pleito_id, "
                                           "data_base_mes, ciclo, usuario_id FROM reajuste_previsoes "
                                           "WHERE contrato_id=? ORDER BY id", (cid,))]
    finally:
        c.close()


def _novo_pleito(cl, cid):
    return cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]


def test_planilha_de_previsao_e_lida_para_conferir_sem_gravar(api):
    from tests.test_leitura_planilha_reajuste import planilha_modelo
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    r = cl.post(f"/api/pleitos/{pid}/previsao/ler", files=_arquivo("Mem. e Cron.xlsx", planilha_modelo(), XLSX))
    assert r.status_code == 200, r.text
    assert r.json()["reconhecida"] is True
    assert [(x["competencia"], x["valor_centavos"]) for x in r.json()["linhas"]] == [
        ("2026-03", 123456), ("2026-04", 200000), ("2026-05", 10)]
    assert _previsoes(cid) == []                       # ler so' mostra: quem grava e' o aceite


def test_planilha_fora_do_modelo_pede_a_digitacao(api):
    import io

    import openpyxl
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    wb = openpyxl.Workbook()
    buf = io.BytesIO()
    wb.save(buf)
    r = cl.post(f"/api/pleitos/{pid}/previsao/ler", files=_arquivo("outra.xlsx", buf.getvalue(), XLSX))
    assert r.status_code == 200, r.text
    assert r.json() == {"reconhecida": False, "mensagem": "Não reconheci a planilha; digite a previsão",
                        "motivo": "falta a aba Resumo", "linhas": []}
    # PDF no lugar da planilha: recusado na entrada, como os outros anexos .xlsx
    assert cl.post(f"/api/pleitos/{pid}/previsao/ler",
                   files=_arquivo("x.pdf", b"%PDF-1.4 x", "application/pdf")).status_code == 415


@functools.lru_cache(maxsize=None)
def _planilha(*linhas):
    """Planilha do modelo com (competencia 'AAAA-MM', reais) por linha. Os mesmos bytes para as mesmas linhas: o
    openpyxl grava a hora no arquivo, e a planilha aceita e a anexada (o mesmo sha256) nao podem depender de o
    segundo virar entre uma e outra."""
    from tests.test_leitura_planilha_reajuste import planilha_modelo
    return planilha_modelo([(f"{i + 1}ª Medição", f"01/{c[5:]}/{c[:4]} a 28/{c[5:]}/{c[:4]}", v)
                            for i, (c, v) in enumerate(linhas)])


def _aceitar(cl, pid, *linhas):
    """Como a tela faz: le, e aceita a mesma planilha com o sha256 que a leitura devolveu."""
    dados = _planilha(*linhas)
    lida = cl.post(f"/api/pleitos/{pid}/previsao/ler", files=_arquivo("prev.xlsx", dados, XLSX)).json()
    return cl.post(f"/api/pleitos/{pid}/previsao/planilha", data={"sha256": lida["sha256"]},
                   files=_arquivo("prev.xlsx", dados, XLSX))


def _digitar(cl, pid, linhas):
    return cl.post(f"/api/pleitos/{pid}/previsao/digitada", json={"linhas": linhas})


def test_aceitar_grava_previsoes_de_origem_pleito_e_aparecem_na_aba_reajuste(api):
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    r = _aceitar(cl, pid, ("2026-07", 1234.56), ("2026-08", -0.1))
    assert r.status_code == 200, r.text
    assert r.json()["previsao_gravada"] == 2           # a contagem que a tela confirma vem do servidor
    grav = _previsoes(cid)
    assert [(p["competencia"], p["valor"], p["origem"], p["pleito_id"], p["data_base_mes"], p["ciclo"]) for p in grav] \
        == [("2026-07", 123456, "pleito", pid, "2024-06", 2026), ("2026-08", -10, "pleito", pid, "2024-06", 2026)]
    assert all(p["usuario_id"] for p in grav)
    aba = cl.get(f"/api/contratos/{cid}/reajuste").json()
    assert [(p["competencia"], p["valor_previsto_centavos"], p["origem"]) for p in aba["previsoes"]] == [
        ("2026-07", 123456, "pleito"), ("2026-08", -10, "pleito")]
    # aceitar de novo e' evento novo: o anterior fica, a leitura escolhe o mais recente
    assert _aceitar(cl, pid, ("2026-07", 0.05), ("2026-08", -0.1)).status_code == 200
    assert len(_previsoes(cid)) == 4
    vig = {p["competencia"]: p["valor_previsto_centavos"]
           for p in cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"]}
    assert vig == {"2026-07": 5, "2026-08": -10}
    c = db.get_conn()
    try:
        depois = [json.loads(r[0]) for r in c.execute(
            "SELECT depois FROM audit_log WHERE acao='pleito.previsao' AND entidade='pleito' AND entidade_id=?",
            (str(pid),))]
    finally:
        c.close()
    # a auditoria guarda a impressao digital da planilha que o servidor leu
    assert len(depois) == 2 and all(len(d["planilha_sha256"]) == 64 for d in depois)


def test_origem_pleito_so_nasce_da_planilha_relida_no_servidor(api):
    """A tela nao escolhe a origem: sem planilha nao ha' 'pleito', e a digitada e' sempre 'manual'."""
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    linhas = [{"competencia": "2026-07", "valor_centavos": 999_99}]
    # a rota antiga, que aceitava a origem do corpo, nao existe mais
    assert cl.post(f"/api/pleitos/{pid}/previsao", json={"origem": "pleito", "linhas": linhas}).status_code in (404, 405)
    assert cl.post(f"/api/pleitos/{pid}/previsao/planilha").status_code == 422           # sem arquivo
    fora = _planilha_fora_do_modelo()
    r = cl.post(f"/api/pleitos/{pid}/previsao/planilha", data={"sha256": hashlib.sha256(fora).hexdigest()},
                files=_arquivo("outra.xlsx", fora, XLSX))
    assert r.status_code == 422 and "Não reconheci a planilha" in r.json()["detail"]
    # a planilha do aceite tem de ser a conferida: sem o sha256, ou com o de outra leitura, nao grava
    conferida, outra = _planilha(("2026-07", 1.0)), _planilha(("2026-07", 9.0))
    assert cl.post(f"/api/pleitos/{pid}/previsao/planilha",
                   files=_arquivo("p.xlsx", conferida, XLSX)).status_code == 422
    r = cl.post(f"/api/pleitos/{pid}/previsao/planilha", data={"sha256": hashlib.sha256(conferida).hexdigest()},
                files=_arquivo("p.xlsx", outra, XLSX))
    assert r.status_code == 422 and "não é a que foi conferida" in r.json()["detail"]
    assert _previsoes(cid) == []
    r = cl.post(f"/api/pleitos/{pid}/previsao/digitada", json={"origem": "pleito", "linhas": linhas})
    assert r.status_code == 200, r.text
    assert [(p["origem"], p["pleito_id"]) for p in _previsoes(cid)] == [("manual", pid)]


def _planilha_fora_do_modelo():
    import io

    import openpyxl
    buf = io.BytesIO()
    openpyxl.Workbook().save(buf)
    return buf.getvalue()


@pytest.mark.parametrize("linhas, trecho", [
    ([], None),
    ([{"competencia": "2026-13", "valor_centavos": 1}], None),
    ([{"competencia": "2026-07", "valor_centavos": 1.5}], None),
    ([{"competencia": "2026-07", "valor_centavos": 10**13}], None),
    ([{"competencia": "2026-07", "valor_centavos": 1}, {"competencia": "2026-07", "valor_centavos": 2}], "07/2026"),
])
def test_previsao_digitada_invalida_e_recusada_sem_gravar(api, linhas, trecho):
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    r = _digitar(cl, pid, linhas)
    assert r.status_code == 422, r.text
    if trecho:
        assert trecho in r.json()["detail"]
    assert _previsoes(cid) == []


def test_previsao_so_no_pleito_de_reajuste_que_vale(api):
    cl, cid, _ = api
    linhas = [{"competencia": "2026-07", "valor_centavos": 1}]
    prazo = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "200", "dias": 30,
                                                           "justificativa": "atraso na liberacao da area"}).json()["id"]
    r = _digitar(cl, prazo, linhas)
    assert r.status_code == 422 and "reajuste" in r.json()["detail"]
    pid = _novo_pleito(cl, cid)
    cl.post(f"/api/pleitos/{pid}/descartar", json={"motivo": "numero errado"})
    r = _aceitar(cl, pid, ("2026-07", 1.0))
    assert r.status_code == 422 and "descartado" in r.json()["detail"]
    assert _digitar(cl, 999999, linhas).status_code == 404
    assert _previsoes(cid) == []


def test_previsao_nao_entra_no_pleito_ja_enviado(api):
    """O pleito enviado levou a previsao dele ao orgao: gravar outra por cima mudaria o que foi pedido."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 200
    r = _aceitar(cl, pid, ("2026-07", 1.0))
    assert r.status_code == 422 and "enviado" in r.json()["detail"]
    assert _previsoes(cid) == []


def test_previsao_nao_entra_com_o_envio_do_pleito_em_andamento(api, monkeypatch):
    """Com o e-mail saindo (reserva gravada), a situacao ainda e' 'assinado': a guarda le a reserva DENTRO da
    transacao, como o descarte, e devolve a mesma recusa de envio reservado (409)."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    c = db.get_conn()
    u = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    respostas = []

    def no_meio():
        respostas.append(_aceitar(cl, pid, ("2026-07", 1.0)))

    monkeypatch.setattr(correio, "cliente", CorreioFalso(no_meio=no_meio))
    pleitos.enviar(c, {"id": u, "email": "admin@lotufo.com"}, pid,
                   *[corpo[k] for k in ("para", "copia", "assunto", "corpo", "justificativa")])
    c.close()
    assert [r.status_code for r in respostas] == [409]
    assert respostas[0].json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    assert _previsoes(cid) == []


def test_previsao_lida_e_relida_dentro_da_transacao(api, monkeypatch):
    """Descarte que entra entre a leitura do pleito e a gravacao: a guarda de dentro do BEGIN IMMEDIATE recusa."""
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    original = pleitos._linha
    chamadas = []

    def linha_e_descarta(conn, pleito_id):
        p = original(conn, pleito_id)
        chamadas.append(1)
        if len(chamadas) == 1:          # a primeira leitura (fora da transacao) ve o rascunho; depois, descartado
            outra = db.get_conn()
            outra.execute("UPDATE pleitos SET situacao='descartado' WHERE id=?", (pleito_id,))
            outra.commit(); outra.close()
        return p

    monkeypatch.setattr(pleitos, "_linha", linha_e_descarta)
    r = _digitar(cl, pid, [{"competencia": "2026-07", "valor_centavos": 1}])
    assert r.status_code == 422 and "descartado" in r.json()["detail"]
    assert _previsoes(cid) == []


def test_leva_nova_que_omite_competencia_ou_digitada_depois_da_lida_e_recusada(api):
    """Nada se apaga: competencia que a leva nova nao traz continuaria valendo, e a digitada perde da lida."""
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    assert _aceitar(cl, pid, ("2026-07", 0.01), ("2026-08", 0.02)).status_code == 200
    r = _aceitar(cl, pid, ("2026-08", 0.02))
    assert r.status_code == 422 and "07/2026" in r.json()["detail"]
    assert "reemit" not in r.json()["detail"]          # a reemissao e' da #277; a mensagem nao a promete
    r = _digitar(cl, pid, [{"competencia": "2026-07", "valor_centavos": 1}, {"competencia": "2026-08", "valor_centavos": 2}])
    assert r.status_code == 422 and "lida da planilha do pleito CT-122-LT-2026" in r.json()["detail"]
    assert len(_previsoes(cid)) == 2


def test_previsao_que_perderia_para_a_de_outro_pleito_do_ciclo_e_recusada(api):
    """Pleito A enviado com previsao lida; pleito B no mesmo ciclo digita: a de A continuaria vencendo, entao a
    tela nao pode dizer "Previsao gravada". Lida contra lida, a mais nova vale e grava."""
    cl, cid, _ = api
    a, corpo = _pronto(cl, cid)
    assert _aceitar(cl, a, ("2026-07", 1.0), ("2026-08", 2.0)).status_code == 200
    assert cl.post(f"/api/pleitos/{a}/enviar", json=_conferido_de_novo(cl, a, corpo)).status_code == 200
    b = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "123"}).json()["id"]
    r = _digitar(cl, b, [{"competencia": "2026-08", "valor_centavos": 7}])
    assert r.status_code == 422, r.text
    assert "08/2026 continuaria sendo a lida da planilha do pleito CT-122-LT-2026" in r.json()["detail"]
    assert len(_previsoes(cid)) == 2
    assert _aceitar(cl, b, ("2026-08", 3.0)).status_code == 200
    vig = {p["competencia"]: p["valor_previsto_centavos"]
           for p in cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"]}
    assert vig == {"2026-07": 100, "2026-08": 300}


def test_reemissao_aceita_previsao_digitada_mesmo_com_a_lida_do_pleito_que_ela_reemite(api):
    """Pleito B reemite A (A enviado com previsao lida). A digitada de B nao pode ser recusada por perder para a
    de A: a de A sai da conta quando B for enviado, e depois do envio B nao aceita mais previsao (sem saida)."""
    cl, cid, _ = api
    a, corpo = _pronto(cl, cid)
    assert _aceitar(cl, a, ("2026-07", 1.0), ("2026-08", 2.0)).status_code == 200
    assert cl.post(f"/api/pleitos/{a}/enviar", json=_conferido_de_novo(cl, a, corpo)).status_code == 200
    b = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "123"}).json()["id"]
    c = db.get_conn()          # a reemissao (#277) ainda nao tem tela: liga B a A direto no banco
    c.execute("UPDATE pleitos SET reemite_pleito_id=? WHERE id=?", (a, b)); c.commit(); c.close()
    r = _digitar(cl, b, [{"competencia": "2026-07", "valor_centavos": 7}, {"competencia": "2026-08", "valor_centavos": 9}])
    assert r.status_code == 200, r.text
    assert r.json()["previsao_gravada"] == 2
    assert [(p["origem"], p["pleito_id"]) for p in _previsoes(cid)][-2:] == [("manual", b), ("manual", b)]


def _ligar(pid, anterior, reemissao, situacao=None):
    """A reemissao montada direto no banco (o caminho pela tela pede envio e aditivo, fora do que se testa aqui)."""
    c = db.get_conn()
    c.execute("UPDATE pleitos SET reemite_pleito_id=?, reemissao=? WHERE id=?", (anterior, reemissao, pid))
    if situacao:
        c.execute("UPDATE pleitos SET situacao=? WHERE id=?", (situacao, pid))
    c.commit()
    c.close()


def test_digitada_da_reemissao_que_perderia_para_a_lida_de_outro_pleito_e_recusada(api):
    """D enviado com a lida de 07; A, depois, com a lida de 07 (mais nova, vale); B reemite A e digita 07. Quando B
    for enviado, a de A sai da conta e a lida de D volta a valer contra a digitada de B: B nunca valeria."""
    cl, cid, _ = api
    d, corpo = _pronto(cl, cid)
    assert _aceitar(cl, d, ("2026-07", 1.0)).status_code == 200
    assert cl.post(f"/api/pleitos/{d}/enviar", json=_conferido_de_novo(cl, d, corpo)).status_code == 200
    a = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "123"}).json()["id"]
    assert _aceitar(cl, a, ("2026-07", 2.0)).status_code == 200
    _ligar(a, None, None, "enviado")
    b = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "124"}).json()["id"]
    _ligar(b, a, "cronograma")
    r = _digitar(cl, b, [{"competencia": "2026-07", "valor_centavos": 7}])
    assert r.status_code == 422, r.text
    assert "07/2026 continuaria sendo a lida da planilha do pleito" in r.json()["detail"]
    assert len(_previsoes(cid)) == 2


def test_reiteracao_nao_grava_previsao_nem_lida_nem_digitada(api):
    """A reiteracao nao traz cronograma (#277): nem a planilha lida (que, mais nova, venceria a lida do pleito
    reiterado) nem a digitada entram nela."""
    cl, cid, _ = api
    a, corpo = _pronto(cl, cid)
    assert _aceitar(cl, a, ("2026-07", 1.0)).status_code == 200
    assert cl.post(f"/api/pleitos/{a}/enviar", json=_conferido_de_novo(cl, a, corpo)).status_code == 200
    b = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "123"}).json()["id"]
    _ligar(b, a, "reiteracao")
    for r in (_aceitar(cl, b, ("2026-07", 9.0)), _digitar(cl, b, [{"competencia": "2026-07", "valor_centavos": 7}])):
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == "Reiteração não traz previsão de reajuste: vale a do pleito reiterado"
    assert len(_previsoes(cid)) == 1
    vig = cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"]
    assert [(x["valor_previsto_centavos"], x["pleito_id"]) for x in vig] == [(100, a)]


def test_digitada_do_cronograma_novo_depois_da_reiteracao_vale_depois_do_envio(api):
    """A (lida) -> B reitera A -> C reemite o cronograma de B: enviado C, a de A sai da conta pela cadeia, entao a
    digitada de C e' aceita e passa a valer."""
    cl, cid, _ = api
    a, corpo = _pronto(cl, cid)
    assert _aceitar(cl, a, ("2026-07", 1.0)).status_code == 200
    assert cl.post(f"/api/pleitos/{a}/enviar", json=_conferido_de_novo(cl, a, corpo)).status_code == 200
    b = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "123"}).json()["id"]
    _ligar(b, a, "reiteracao", "enviado")
    c = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "124"}).json()["id"]
    _ligar(c, b, "cronograma")
    r = _digitar(cl, c, [{"competencia": "2026-07", "valor_centavos": 7}])
    assert r.status_code == 200, r.text
    _ligar(c, b, "cronograma", "enviado")
    vig = cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"]
    assert [(p["competencia"], p["valor_previsto_centavos"], p["pleito_id"]) for p in vig] == [("2026-07", 7, c)]


def _anexar(cl, pid, nome, dados, tipo="planilha_calculo"):
    r = cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": tipo}, files=_arquivo(nome, dados, XLSX))
    assert r.status_code == 200, r.text
    return [a for a in r.json()["anexos"] if a["nome"] == nome][-1]["id"]


def test_planilha_aceita_diferente_da_memoria_anexada_nao_sai(api):
    """Aceita a planilha B e anexa a A como memoria de calculo: o orgao receberia A com a dashboard mostrando B.
    A previa aponta e o envio e' recusado (nem com justificativa), antes do e-mail."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert _aceitar(cl, pid, ("2026-07", 2.0)).status_code == 200            # B
    a = _anexar(cl, pid, "memoria-A.xlsx", _planilha(("2026-07", 1.0)))      # A
    msg = "A memória de cálculo anexada não é a planilha da previsão aceita"
    assert msg in [x["mensagem"] for x in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]]
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=_conferido_de_novo(cl, pid, corpo))
    assert r.status_code == 422 and r.json()["detail"] == msg, r.text
    assert _estado(pid)[1] == 0                                              # nenhum e-mail saiu
    assert _estado(pid)[0]["envio_reservado_em"] is None                     # recusado antes de reservar
    # com a B anexada e a A ainda la', continua divergente; tirando a A, sai
    _anexar(cl, pid, "memoria-B.xlsx", _planilha(("2026-07", 2.0)))
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=_conferido_de_novo(cl, pid, corpo)).status_code == 422
    assert cl.post(f"/api/pleitos/{pid}/anexos/{a}/remover").status_code == 200
    assert msg not in [x["mensagem"] for x in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]]
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=_conferido_de_novo(cl, pid, corpo)).status_code == 200


def test_memoria_so_em_pdf_com_planilha_aceita_pede_justificativa(api):
    """Rodada 3 (achado 4): aceita a planilha B e anexa so' o PDF da memoria. Nao ha' como casar o PDF com a
    planilha: a previa aponta que a aceita nao esta' anexada e o envio sem justificativa e' recusado."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert _aceitar(cl, pid, ("2026-07", 2.0)).status_code == 200
    r = cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "planilha_calculo"},
                files=_arquivo("memoria-A.pdf", b"%PDF-1.4 memoria A", "application/pdf"))
    assert r.status_code == 200, r.text
    pend = cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]
    assert {"codigo": "memoria_ausente", "mensagem": "A planilha da previsão aceita não está anexada"} in pend
    corpo = _conferido_de_novo(cl, pid, corpo)
    sem = {k: v for k, v in corpo.items() if k != "justificativa"}
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=sem)
    assert r.status_code == 422 and "justificativa" in r.json()["detail"], r.text
    assert _estado(pid)[1] == 0
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 200      # com justificativa, sai


def _uid():
    c = db.get_conn()
    try:
        return c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    finally:
        c.close()


def test_anexo_nao_entra_nem_sai_com_o_envio_reservado(api):
    """Rodada 3 (achado 1): com o e-mail saindo, anexar ou remover pela outra aba e' recusado com a mesma
    recusa do envio (409 ENVIO_RESERVADO), e nada muda nos anexos."""
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    aid = _anexar(cl, pid, "memoria-B.xlsx", _planilha(("2026-07", 2.0)))
    c = db.get_conn()
    envio_reserva.reservar(c, "pleitos", pid, _uid())
    c.close()
    r = cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "planilha_calculo"},
                files=_arquivo("memoria-A.xlsx", _planilha(("2026-07", 1.0)), XLSX))
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
    r = cl.post(f"/api/pleitos/{pid}/anexos/{aid}/remover")
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
    assert [a["nome"] for a in cl.get(f"/api/pleitos/{pid}").json()["anexos"]] == ["memoria-B.xlsx"]


def test_planilha_anexada_na_outra_aba_durante_o_envio_nao_vai_no_email(api, monkeypatch):
    """Rodada 3 (achado 1): aceita e anexada a B; a outra aba anexa a A entre a conferencia depois da reserva e a
    leitura dos anexos do e-mail. A A e' recusada e o orgao recebe so' a B."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert _aceitar(cl, pid, ("2026-07", 2.0)).status_code == 200
    _anexar(cl, pid, "memoria-B.xlsx", _planilha(("2026-07", 2.0)))
    corpo = _conferido_de_novo(cl, pid, corpo)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    original, erros, levados = pleitos._memoria_da_previsao, [], []

    def confere_e_a_outra_aba_anexa(conn, p):
        estado = original(conn, p)
        if not erros and conn.execute("SELECT envio_reservado_em FROM pleitos WHERE id=?", (pid,)).fetchone()[0]:
            outra = db.get_conn()
            try:
                pleitos.adicionar_anexo(outra, _uid(), pid, "planilha_calculo", "memoria-A.xlsx",
                                        _planilha(("2026-07", 1.0)), "xlsx")
            except Exception as e:
                erros.append(e)
            finally:
                outra.close()
        return estado

    enviar_original = correio.enviar_e_registrar

    def registra_anexos(conn, usuario, tipo, para, copia, assunto, html, anexos, **k):
        levados.extend(n for n, _ in anexos)
        return enviar_original(conn, usuario, tipo, para, copia, assunto, html, anexos, **k)

    monkeypatch.setattr(pleitos, "_memoria_da_previsao", confere_e_a_outra_aba_anexa)
    monkeypatch.setattr(correio, "enviar_e_registrar", registra_anexos)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 200, r.text
    assert [type(e).__name__ for e in erros] == ["EnvioEmAndamento"]
    assert "memoria-A.xlsx" not in levados and "memoria-B.xlsx" in levados


def test_memoria_tirada_depois_da_reserva_sem_justificativa_nao_sai(api, monkeypatch):
    """Rodada 3 (achado 4): a previa nao tinha pendencia; entre ela e a reserva a planilha aceita sai da memoria.
    A conferencia depois da reserva recusa o envio sem justificativa e destrava."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    assert _aceitar(cl, pid, ("2026-07", 2.0)).status_code == 200
    aid = _anexar(cl, pid, "memoria-B.xlsx", _planilha(("2026-07", 2.0)))
    cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "cronograma"},
            files=_arquivo("cronograma.pdf", b"%PDF-1.4 cronograma", "application/pdf"))
    assert cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"] == []
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    reservar = envio_reserva.reservar
    corpo = _conferido_de_novo(cl, pid, corpo)
    sem = {k: v for k, v in corpo.items() if k != "justificativa"}

    def reserva_e_some_a_memoria(conn, *a, **k):
        reservar(conn, *a, **k)
        outra = db.get_conn()
        outra.execute("UPDATE pleito_anexos SET removido_em=datetime('now') WHERE id=?", (aid,))
        outra.commit()
        outra.close()

    monkeypatch.setattr(envio_reserva, "reservar", reserva_e_some_a_memoria)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=sem)
    assert r.status_code == 422 and "a prévia mudou enquanto se preparava o envio" in r.json()["detail"], r.text
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_cronograma_tirado_entre_a_previa_e_a_reserva_nao_sai(api, monkeypatch):
    """Rodada 4 (Sol): a previa sem pendencia; a outra aba tira o cronograma (anexo exigido) antes da reserva. As
    pendencias se recalculam depois da reserva: a nova recusa, destrava e nenhum e-mail sai sem o cronograma."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    _anexar(cl, pid, "memoria.xlsx", b"PK\x03\x04memoria")
    r = cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "cronograma"},
                files=_arquivo("cronograma.pdf", b"%PDF-1.4 cronograma", "application/pdf"))
    crono = [a for a in r.json()["anexos"] if a["tipo"] == "cronograma"][0]["id"]
    assert cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"] == []
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    reservar = envio_reserva.reservar
    corpo = _conferido_de_novo(cl, pid, corpo)
    sem = {k: v for k, v in corpo.items() if k != "justificativa"}

    def a_outra_aba_tira_e_reserva(conn, *a, **k):
        outra = db.get_conn()
        try:
            pleitos.remover_anexo(outra, _uid(), pid, crono)
        finally:
            outra.close()
        reservar(conn, *a, **k)

    monkeypatch.setattr(envio_reserva, "reservar", a_outra_aba_tira_e_reserva)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=sem)
    assert r.status_code == 422, r.text
    assert r.json()["detail"].startswith("Cronograma físico-financeiro: não anexado: a prévia mudou"), r.text
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_anexo_trocado_entre_a_conferencia_e_a_reserva_nao_sai(api, monkeypatch):
    """A outra aba troca a memoria por outra de mesmo nome e tamanho depois de o servidor conferir a previa e antes da
    reserva: nenhuma pendencia nova denuncia. Com a reserva feita os anexos se conferem de novo: recusa, destrava e nada sai."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    memoria = _anexar(cl, pid, "memoria.xlsx", b"PK\x03\x04memoria")
    corpo = _conferido_de_novo(cl, pid, corpo)
    reservar = envio_reserva.reservar

    def a_outra_aba_troca_e_reserva(conn, *a, **k):
        assert cl.post(f"/api/pleitos/{pid}/anexos/{memoria}/remover").status_code == 200
        _anexar(cl, pid, "memoria.xlsx", b"PK\x03\x04MEMORIA")
        reservar(conn, *a, **k)

    monkeypatch.setattr(envio_reserva, "reservar", a_outra_aba_troca_e_reserva)
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM", r.text
    assert falso.enviados == []
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_montar_que_atravessa_o_envio_nao_reabre_o_pleito(api, monkeypatch):
    """Rodada 4 (revisor, com prova): `montar` comeca na aba A, a aba B envia, e o `montar` gravava a carta nova e
    a situacao 'montado' por cima do enviado; assinada de novo, saia um segundo oficio. Agora o `montar` confere
    dentro da transacao e recusa: o pleito segue enviado e um e-mail so' saiu."""
    from app import carta
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    gerar, enviados = carta.gerar, []

    def gera_e_a_outra_aba_envia(c):
        pdf = gerar(c)
        if not enviados:
            enviados.append(cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code)
        return pdf

    monkeypatch.setattr(carta, "gerar", gera_e_a_outra_aba_envia)
    r = cl.post(f"/api/pleitos/{pid}/montar", json={})
    assert enviados == [200]
    assert r.status_code == 422 and "enviado" in r.json()["detail"], r.text
    estado, emails = _estado(pid)
    assert estado["situacao"] == "enviado" and emails == 1


def test_anexo_que_falha_na_leitura_depois_da_reserva_destrava(api, monkeypatch):
    """Rodada 5 (Sol): a previa refeita depois da reserva le os anexos do disco; se a leitura falha, nada sai e a
    reserva nao pode ficar presa (409 ate' a liberacao manual)."""
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    ler = pleitos._bytes

    def falha_com_a_reserva(rel):
        c = db.get_conn()
        try:
            reservado = c.execute("SELECT envio_reservado_em FROM pleitos WHERE id=?", (pid,)).fetchone()[0]
        finally:
            c.close()
        if reservado:
            raise OSError("anexo ilegível no disco")
        return ler(rel)

    monkeypatch.setattr(pleitos, "_bytes", falha_com_a_reserva)
    c = db.get_conn()
    try:
        with pytest.raises(ValueError, match="Não foi possível ler a carta assinada"):   # #441: 422, nao 500
            pleitos.enviar(c, {"id": _uid(), "email": "admin@lotufo.com"}, pid, corpo["para"], corpo["copia"],
                           corpo["assunto"], corpo["corpo"], corpo["justificativa"])
    finally:
        c.close()
    assert falso.enviados == []
    assert _estado(pid) == ({"situacao": "assinado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_assinado_que_atravessa_o_envio_nao_reabre_o_pleito(api, monkeypatch):
    """Sugestao do Sol (rodada 5): o envio sai enquanto o assinado se confere; o assinado e' recusado e o pleito
    segue enviado, com um e-mail so'."""
    from app import assinatura
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    doc = cl.get(f"/api/pleitos/{pid}/documento").content
    conferir, enviados = assinatura.conferir_pdfs, []

    def confere_e_a_outra_aba_envia(montado, assinado):
        conf = conferir(montado, assinado)
        if not enviados:
            enviados.append(cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code)
        return conf

    monkeypatch.setattr(assinatura, "conferir_pdfs", confere_e_a_outra_aba_envia)
    r = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc), "application/pdf"))
    assert enviados == [200]
    assert r.status_code == 422 and "enviado" in r.json()["detail"], r.text
    estado, emails = _estado(pid)
    assert estado["situacao"] == "enviado" and emails == 1


def test_montar_e_assinado_com_o_envio_reservado_recusam(api):
    """Rodada 4 (revisor): com o e-mail saindo, a carta e' a que vai nele: montar e anexar o assinado recusam com a
    mesma recusa do envio (409 ENVIO_RESERVADO) e nada muda."""
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    doc = cl.get(f"/api/pleitos/{pid}/documento").content
    antes = _estado(pid)[0]
    c = db.get_conn()
    envio_reserva.reservar(c, "pleitos", pid, _uid())
    c.close()
    for r in (cl.post(f"/api/pleitos/{pid}/montar", json={}),
              cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc), "application/pdf"))):
        assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
    assert _estado(pid)[0]["situacao"] == antes["situacao"] == "assinado"


def test_assinado_conferido_contra_carta_que_foi_remontada_e_recusado(api, monkeypatch):
    """Rodada 4 (revisor): o assinado se confere contra a carta montada lida antes da transacao; se a outra aba
    remonta a carta nesse meio, o assinado conferido e' o da carta velha e e' recusado."""
    from app import assinatura
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    doc = cl.get(f"/api/pleitos/{pid}/documento").content
    conferir, feito = assinatura.conferir_pdfs, []

    def confere_e_a_outra_aba_remonta(montado, assinado):
        conf = conferir(montado, assinado)
        if not feito:
            feito.append(1)
            outra = db.get_conn()
            try:
                pleitos.montar(outra, _uid(), pid, "Corpo novo da carta, montada na outra aba.")
            finally:
                outra.close()
        return conf

    monkeypatch.setattr(assinatura, "conferir_pdfs", confere_e_a_outra_aba_remonta)
    r = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc), "application/pdf"))
    assert r.status_code == 422 and r.json()["detail"] == pleitos.CARTA_REMONTADA, r.text
    assert _estado(pid)[0]["situacao"] == "montado"


def test_assinado_do_pedido_de_outra_montagem_vira_pendencia(api):
    """Um paragrafo tirado do texto: a carta de antes tem tudo o que a de agora tem, e so' o codigo da montagem acusa."""
    from app import assinatura
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    corpo = cl.get(f"/api/pleitos/{pid}").json()["corpo_carta"]

    def montar(texto: str) -> bytes:
        assert cl.post(f"/api/pleitos/{pid}/montar", json={"corpo": texto}).status_code == 200
        return _assinar(cl.get(f"/api/pleitos/{pid}/documento").content)
    velho, novo = montar(f"{corpo}\n\nValor de R$ 1,00."), montar(corpo)
    for pdf, avisos in ((velho, [assinatura.OUTRA_MONTAGEM]), (novo, [])):
        r = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", pdf, "application/pdf"))
        assert r.status_code == 200, r.text
        assert [p["mensagem"] for p in r.json()["pendencias"] if p["codigo"] == "conferencia"] == avisos


def test_carta_do_pedido_com_o_fiscal_que_o_cadastro_trocou_vira_pendencia(api):
    """O fiscal de outra obra saiu do cadastro com o pedido ja' assinado: a previa diz os dois nomes ate' montar de novo."""
    cl, cid, _ = api
    beatriz = _contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR")["fiscais"][0]
    errado = {"nome": "Fiscal de Outra Obra", "email": "outra.obra@exemplo.gov.br", "desde": "2026-02-01"}

    def aplicar(*fiscais):
        c = db.get_conn()
        orgao = c.execute("SELECT regras FROM orgaos").fetchone()[0]
        obra = {**_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), "fiscais": list(fiscais),
                "datas_base": [{"mes": "2024-06", "indice": "INCC-DI"}]}
        cadastro_aplicar.aplicar(c, 1, {
            "orgaos": [{"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None, "regras": json.loads(orgao)}],
            "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                           "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
            "contratos": [obra], "avisos": [], "geral": {"cartas": CARTAS}})
        c.commit(); c.close()

    def avisos():
        return [p["mensagem"] for p in cl.get(f"/api/pleitos/{pid}").json()["pendencias"] if p["codigo"] == "carta_ac"]
    aplicar(beatriz, errado)
    pid, _ = _pronto(cl, cid)
    assert avisos() == []
    aplicar(beatriz)
    assert avisos() == ["Carta diz A/C: Fiscal de Outra Obra, e o cadastro agora diz A/C: Beatriz Exemplo, Engenheira "
                        "Fiscal: confira e monte a carta de novo"]
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200 and avisos() == []


def test_digitada_e_descartada_some_da_aba(api):
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    assert _digitar(cl, pid, [{"competencia": "2026-09", "valor_centavos": 700}]).status_code == 200
    assert len(cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"]) == 1
    cl.post(f"/api/pleitos/{pid}/descartar", json={"motivo": "numero errado"})
    assert cl.get(f"/api/contratos/{cid}/reajuste").json()["previsoes"] == []


# --- reiteracao do pleito de reajuste (issue #277) ------------------------------------------------------------

def _reiteracao_pronta(cl, cid):
    """Pleito original enviado e a reiteracao dele montada, assinada e com a previa (fixture: MT-PAR)."""
    original, corpo = _pronto(cl, cid)
    assert cl.post(f"/api/pleitos/{original}/enviar", json=corpo).status_code == 200
    r = cl.post(f"/api/pleitos/{original}/reemitir", json={"reemissao": "reiteracao", "numero_oficio": "245"})
    assert r.status_code == 201, r.text
    p = r.json()
    assert (p["reemite_pleito_id"], p["reemissao"], p["anterior"]["id"]) == (original, "reiteracao", original)
    assert "reiteramos" in p["corpo_padrao"] and "CT/122/LT/" in p["corpo_padrao"]
    pid = p["id"]
    cl.post(f"/api/pleitos/{pid}/montar", json={})
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf"))
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    assert pv["pendencias"] == [], pv["pendencias"]                 # reiteracao nao exige cronograma nem memoria
    return original, pid, _corpo(pv)


def test_reiteracao_pela_api_liga_ao_anterior_e_segundo_clique_nao_reenvia(api):
    cl, cid, _ = api
    original, pid, corpo = _reiteracao_pronta(cl, cid)
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 200
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)              # segundo clique: nada sai de novo
    assert r.status_code == 422 and "já enviado" in r.json()["detail"], r.text
    assert _estado(pid)[1] == 2                                         # o original e a reiteracao, uma vez cada
    lista = {p["id"]: p for p in cl.get(f"/api/contratos/{cid}/reajuste").json()["pleitos"]}
    assert [x["id"] for x in lista[original]["reemissoes"]] == [pid] and lista[pid]["anterior"]["id"] == original
    # sem aditivo depois do pleito, so' a reiteracao (a reemissao do cronograma pede aditivo)
    assert lista[original]["reemissoes_possiveis"] == [] and lista[pid]["reemissoes_possiveis"] == ["reiteracao"]
    ciclo = cl.get(f"/api/contratos/{cid}/reajuste").json()["ciclos"][0]
    assert (ciclo["pleito"]["id"], ciclo["pedido"]["id"]) == (pid, original)
    # o anterior ja' foi reiterado: reiterar ele de novo e' recusado
    r = cl.post(f"/api/pleitos/{original}/reemitir", json={"reemissao": "reiteracao", "numero_oficio": "250"})
    assert r.status_code == 422 and "mais recente" in r.json()["detail"], r.text


def test_dois_envios_simultaneos_da_reiteracao_mandam_um_so(api, monkeypatch):
    cl, cid, _ = api
    _, pid, corpo = _reiteracao_pronta(cl, cid)
    args = [corpo[k] for k in ("para", "copia", "assunto", "corpo")]
    c = db.get_conn()
    u = {"id": c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0],
         "email": "admin@lotufo.com"}
    erros = []

    def segundo():
        outra = db.get_conn()
        try:
            pleitos.enviar(outra, u, pid, *args)
        except Exception as e:
            erros.append(e)
        finally:
            outra.close()

    falso = CorreioFalso(no_meio=segundo)
    monkeypatch.setattr(correio, "cliente", falso)
    eid = pleitos.enviar(c, u, pid, *args)
    c.close()
    assert [type(e).__name__ for e in erros] == ["EnvioEmAndamento"]
    assert len(falso.enviados) == 1
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": eid, "envio_reservado_em": None}, 2)


def test_carta_de_prazo_com_a_curva_s_sai_uma_vez_so_com_dois_envios_simultaneos(api, monkeypatch):
    """Issue #293: a curva S entra pelos anexos do pleito, entao o envio da carta de prazo continua unico (dois
    POST simultaneos: 1x200 e 1x409) e o e-mail registrado leva a carta e a curva."""
    cl, cid, _ = api
    c = db.get_conn()
    cronograma.nova_versao(c, 1, cid, [("2026-08", 100_00), ("2026-09", 100_00)], "manual", data_documento="2026-01-10")
    c.close()
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "310", "dias": 60,
                                                      "justificativa": "interferências na via"})
    assert r.status_code == 201 and "Curva S.xlsx" in [a["nome"] for a in r.json()["anexos"]], r.text
    pid = r.json()["id"]
    curva = [a for a in r.json()["anexos"] if a["gerado"]][0]["id"]
    recusa = cl.post(f"/api/pleitos/{pid}/anexos/{curva}/remover")     # rodada 1 da PR #436: a curva nao sai
    assert recusa.status_code == 422 and "não se remove" in recusa.json()["detail"], recusa.text
    cl.post(f"/api/pleitos/{pid}/montar", json={})
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf"))
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    assert "Curva S.xlsx" in [a["nome"] for a in pv["anexos"]]
    corpo = {**_corpo(pv), "justificativa": "cronograma vai depois"}
    falso = CorreioFalso(espera=0.3)
    monkeypatch.setattr(correio, "cliente", falso)
    respostas = []
    largada = threading.Barrier(2, timeout=10)

    def enviar():
        largada.wait()
        respostas.append(cl.post(f"/api/pleitos/{pid}/enviar", json=corpo))

    ts = [threading.Thread(target=enviar) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(x.status_code for x in respostas) == [200, 409], [x.text for x in respostas]
    assert len(falso.enviados) == 1
    p, envios = _estado(pid)
    assert p["situacao"] == "enviado" and envios == 1
    c = db.get_conn()
    try:
        nomes = [r[0] for r in c.execute("SELECT nome FROM envio_anexos WHERE envio_id=?", (p["envio_id"],))]
    finally:
        c.close()
    assert "Curva S.xlsx" in nomes and len(nomes) == 2


def test_reemitir_pela_api_valida_em_portugues(api):
    cl, cid, _ = api
    rascunho = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    r = cl.post(f"/api/pleitos/{rascunho}/reemitir", json={"reemissao": "reiteracao", "numero_oficio": "245"})
    assert r.status_code == 422 and "enviado" in r.json()["detail"], r.text
    assert cl.post("/api/pleitos/999999/reemitir", json={"reemissao": "reiteracao", "numero_oficio": "1"}
                   ).status_code == 404


# --- issue #398: pedido de aditivo de valor do cadastro ------------------------------------------------------

PEDIDO_VALOR = {"tipo": "valor", "oficio": "CT-001-LT-2026", "data": "2026-03-27", "data_base": None, "ciclo": None,
                "dias": None, "valor_centavos": 100000000, "objeto": "1ª RPFO"}
TA_VALOR = {"chave": "ta-01", "tipo": "aditivo_valor", "data": "2026-06-30", "numero": "099/2024/01/01",
            "objeto": "1ª RPFO", "corrige": None, "pdf": None, "delta_valor_centavos": 100000000,
            "nova_execucao_fim": None, "nova_vigencia_fim": None, "dados": {}, "natureza": "execucao"}


def _com_pedido_de_valor(instrumentos=()):
    c = db.get_conn()
    obra = {**_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), "datas_base": [{"mes": "2024-06", "indice": "INCC-DI"}],
            "pleitos_anteriores": [PEDIDO_VALOR], "instrumentos": list(instrumentos)}
    cadastro_aplicar.aplicar(c, 1, {
        "orgaos": [{"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
                    "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "documentos_medicao": [],
                               "documentos_reajuste": []}}],
        "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
        "contratos": [obra], "avisos": [], "geral": {"cartas": CARTAS}})
    pid = c.execute("SELECT id FROM pleitos WHERE tipo='valor'").fetchone()[0]
    c.commit(); c.close()
    return pid


def test_prazos_da_obra_traz_o_pedido_de_valor_sem_resposta(api):
    cl, cid, _ = api
    pid = _com_pedido_de_valor()
    d = cl.get(f"/api/contratos/{cid}/prazos").json()
    assert d["pedidos_valor"] == [{"id": pid, "numero_oficio": "CT-001-LT-2026", "enviado_em": "2026-03-27",
                                   "valor_centavos": 100000000, "objeto": "1ª RPFO", "atendido_por": None}]
    # nao entra nos oficios de prazo e conclusao (os que tem carta e envio)
    assert all(p["tipo"] != "valor" for p in d["pleitos"])


def test_prazos_da_obra_liga_o_pedido_de_valor_ao_aditivo_posterior(api):
    cl, cid, _ = api
    _com_pedido_de_valor([TA_VALOR])
    [p] = cl.get(f"/api/contratos/{cid}/prazos").json()["pedidos_valor"]
    assert p["atendido_por"] == {"numero": "099/2024/01/01", "data_assinatura": "2026-06-30", "rotulo": "1º TA"}


def test_pedido_de_valor_nao_e_ofertado_para_envio(api):
    cl, cid, _ = api
    pid = _com_pedido_de_valor()
    # nao se cria pela tela: nao ha' carta de aditivo de valor
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "valor", "numero_oficio": "301"})
    assert r.status_code == 422
    # o do cadastro se le, mas nao monta, nao tem previa e nao se envia
    d = cl.get(f"/api/pleitos/{pid}")
    assert d.status_code == 200 and d.json()["rotulo"] == "Pedido de valor"
    assert d.json()["reemissoes_possiveis"] == [] and d.json()["pendencias"] == []
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 422
    r = cl.post(f"/api/pleitos/{pid}/previa")
    assert r.status_code == 422 and "não se envia pela dashboard" in r.json()["detail"]
    assert cl.post(f"/api/pleitos/{pid}/enviar", json={"para": ["a@orgao-b.exemplo.com.br"], "copia": [],
                                                       "assunto": "x", "corpo": "x"}).status_code == 422
    assert db.get_conn().execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_atualizar_curva_s_pela_api_mantem_a_carta_assinada(api):
    """Issue #447: medicao protocolada depois do montar; "O que falta" mostra a curva que mudou, POST /curva-s troca a
    curva sem apagar o assinado e a pendencia sai."""
    cl, cid, mid = api
    c = db.get_conn()
    cronograma.nova_versao(c, 1, cid, [("2026-08", 100_00), ("2026-09", 100_00)], "manual", data_documento="2026-01-10")
    c.close()
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "310", "dias": 60,
                                                      "justificativa": "interferências na via"})
    pid = r.json()["id"]
    cl.post(f"/api/pleitos/{pid}/montar", json={})
    doc = cl.get(f"/api/pleitos/{pid}/documento")
    cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", _assinar(doc.content), "application/pdf"))
    c = db.get_conn()
    c.execute("UPDATE medicoes SET valor_protocolado_centavos=5000 WHERE id=?", (mid,)); c.commit(); c.close()
    p = cl.get(f"/api/pleitos/{pid}").json()
    assert pleitos.CURVA_S_MUDOU in [x["mensagem"] for x in p["pendencias"]]
    assert pleitos.CURVA_S_MUDOU in [x["mensagem"] for x in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]]
    r = cl.post(f"/api/pleitos/{pid}/curva-s")
    assert r.status_code == 200, r.text
    assert r.json()["situacao"] == "assinado" and r.json()["assinado_arquivo"] == p["assinado_arquivo"]
    assert "curva_s" not in [x["codigo"] for x in r.json()["pendencias"]]
    reajuste = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    recusa = cl.post(f"/api/pleitos/{reajuste}/curva-s")
    assert recusa.status_code == 422 and "pedido de prorrogação" in recusa.json()["detail"]


def test_previa_com_a_curva_s_sumida_lista_a_pendencia_e_nao_da_500(api):
    """Revisor na PR #455 (R1): o arquivo da curva sumiu de `curvas/`; POST /previa responde e lista a pendencia."""
    from app import arquivos
    cl, cid, _ = api
    c = db.get_conn()
    cronograma.nova_versao(c, 1, cid, [("2026-08", 100_00), ("2026-09", 100_00)], "manual", data_documento="2026-01-10")
    c.close()
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "310", "dias": 60,
                                                      "justificativa": "interferências na via"})
    pid = r.json()["id"]
    cl.post(f"/api/pleitos/{pid}/montar", json={})
    curva = [a for a in cl.get(f"/api/pleitos/{pid}").json()["anexos"] if a["gerado"]][0]
    arquivos.caminho_seguro(curva["arquivo"]).unlink()
    pv = cl.post(f"/api/pleitos/{pid}/previa")
    assert pv.status_code == 200, pv.text
    assert pleitos.CURVA_S_ILEGIVEL in [x["mensagem"] for x in pv.json()["pendencias"]]
    assert cl.post(f"/api/pleitos/{pid}/curva-s").status_code == 200
    assert "curva_s" not in [x["codigo"] for x in cl.post(f"/api/pleitos/{pid}/previa").json()["pendencias"]]


def test_previa_com_anexo_ou_carta_sumidos_do_disco_responde_em_portugues_e_nao_da_500(api):
    """Issue #441: restaurado um backup sem `pleitos/`, o anexo arrastado e a carta montada nao estao no disco.
    A previa e o envio respondem 422 com o que falta, nao 500, e o envio nao fica reservado."""
    from app import arquivos
    cl, cid, _ = api
    pid = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "reajuste", "numero_oficio": "122"}).json()["id"]
    cl.post(f"/api/pleitos/{pid}/anexos", data={"tipo": "cronograma"},
            files=_arquivo("cronograma.pdf", b"%PDF-1.4 cronograma", "application/pdf"))
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    d = cl.get(f"/api/pleitos/{pid}").json()
    pv = cl.post(f"/api/pleitos/{pid}/previa").json()
    corpo = {**_corpo(pv), "justificativa": "teste do anexo sumido"}

    arquivos.caminho_seguro([a for a in d["anexos"] if a["nome"] == "cronograma.pdf"][0]["arquivo"]).unlink()
    r = cl.post(f"/api/pleitos/{pid}/previa")
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == pleitos.ARQUIVO_SUMIDO.format(
        o_que='o anexo "cronograma.pdf"', acao="remova o anexo e anexe o arquivo de novo"), r.text
    r = cl.post(f"/api/pleitos/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and "cronograma.pdf" in r.json()["detail"], r.text

    arquivos.caminho_seguro(d["montado_arquivo"]).unlink()
    r = cl.post(f"/api/pleitos/{pid}/previa")
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == pleitos.ARQUIVO_SUMIDO.format(o_que="a carta montada",
                                                               acao="monte a carta de novo"), r.text
    assert _estado(pid) == ({"situacao": "montado", "envio_id": None, "envio_reservado_em": None}, 0)


def test_carta_assinada_sumida_do_disco_se_resolve_pelo_que_a_mensagem_manda(api):
    """Issue #441: so' a assinada sumiu -> subir a assinada de novo (remontar mudaria a carta e invalidaria a
    assinatura); sumiram as duas -> remontar, assinar e subir. Subir a assinada sem a montada responde 422, nao 500."""
    from app import arquivos
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    d = cl.get(f"/api/pleitos/{pid}").json()
    assinado = arquivos.caminho_seguro(d["assinado_arquivo"]).read_bytes()
    arquivos.caminho_seguro(d["assinado_arquivo"]).unlink()
    r = cl.post(f"/api/pleitos/{pid}/previa")
    assert r.status_code == 422 and r.json()["detail"] == pleitos.ARQUIVO_SUMIDO.format(
        o_que="a carta assinada", acao=pleitos.SUBA_A_ASSINADA), r.text
    assert cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", assinado, "application/pdf")).status_code == 200
    assert cl.post(f"/api/pleitos/{pid}/previa").status_code == 200        # a mesma assinada resolve

    arquivos.caminho_seguro(d["assinado_arquivo"]).unlink()
    arquivos.caminho_seguro(d["montado_arquivo"]).unlink()
    r = cl.post(f"/api/pleitos/{pid}/previa")
    assert r.status_code == 422 and r.json()["detail"] == pleitos.ARQUIVO_SUMIDO.format(
        o_que="a carta assinada", acao=pleitos.REMONTE_E_ASSINE), r.text
    r = cl.post(f"/api/pleitos/{pid}/assinado", files=_arquivo("a.pdf", assinado, "application/pdf"))
    assert r.status_code == 422 and r.json()["detail"] == pleitos.ARQUIVO_SUMIDO.format(
        o_que="a carta montada", acao=pleitos.REMONTE_E_ASSINE), r.text
    assert cl.post(f"/api/pleitos/{pid}/montar", json={}).status_code == 200
    assert cl.post(f"/api/pleitos/{pid}/previa").status_code == 200


def test_justificativa_do_reajuste_fora_da_previsao_pela_api(api):
    # issue #274: a operacao justifica na linha da competencia da aba Reajuste; o aviso sai e a linha mostra o texto
    cl, cid, _ = api
    c = db.get_conn()
    c.execute("INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, valor_previsto_centavos, "
              "origem) VALUES (?, '2024-06', 2026, '2026-08', 100_01, 'manual')", (cid,))
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, 1, 'reajuste', '2026-08', 'planilha_enviada', 150_03)", (cid,))
    c.commit(); c.close()
    url = f"/api/contratos/{cid}/reajuste/justificativas"
    corpo = {"data_base_mes": "2024-06", "ciclo": 2026, "competencia": "2026-08"}
    r = cl.post(url, json={**corpo, "texto": "curto"})
    assert r.status_code == 422 and "pelo menos 10 caracteres" in r.json()["detail"]
    assert cl.post(url, json={**corpo, "competencia": "2026-13", "texto": "Índice definitivo maior"}).status_code == 422
    r = cl.post(url, json={**corpo, "texto": "Índice definitivo maior"})
    assert r.status_code == 201, r.text
    [g] = cl.get(f"/api/contratos/{cid}/reajuste").json()["competencias_por_ciclo"]
    [x] = g["competencias"]
    assert ("avisos" in x, x["justificativa"]["texto"]) == (False, "Índice definitivo maior")
    r = cl.post(url, json={**corpo, "texto": "Índice definitivo maior"})       # ja' justificada: nada a justificar
    assert r.status_code == 422 and r.json()["detail"] == "O pedido desta competência não está fora da previsão"
    assert cl.post("/api/contratos/999999/reajuste/justificativas",
                   json={**corpo, "texto": "Índice definitivo maior"}).status_code == 404


def test_resposta_do_orgao_ao_pleito_pela_api(api, monkeypatch):
    """Issue #586: o indeferimento registrado pela aba fecha o ciclo e volta no ciclo e na linha do tempo."""
    import datetime

    from app import tempo
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 10))
    cl, cid, _ = api
    c = db.get_conn()
    c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
              "enviado_em) VALUES (?, 'reajuste', 'cadastro', '2024-06', 2026, 'CT-1-LT-2026', 'enviado', '2026-06-10')",
              (cid,))
    pid = c.execute("SELECT MAX(id) FROM pleitos").fetchone()[0]
    c.commit(); c.close()
    corpo = {"resultado": "indeferido", "data": "2026-09-01", "documento": "Ofício 77/2026 do órgão",
             "texto": "Índice não previsto no contrato"}
    r = cl.post(f"/api/pleitos/{pid}/respostas", json={**corpo, "data": "2026-06-01"})
    assert r.status_code == 422 and "anterior ao envio" in r.json()["detail"]
    r = cl.post(f"/api/pleitos/{pid}/respostas", json={**corpo, "resultado": "aceito"})
    assert r.status_code == 422
    assert cl.post("/api/pleitos/999999/respostas", json=corpo).status_code == 404
    r = cl.post(f"/api/pleitos/{pid}/respostas", json=corpo)
    assert r.status_code == 201, r.text
    aba = cl.get(f"/api/contratos/{cid}/reajuste").json()
    [k] = aba["ciclos"]
    assert (k["situacao"], k["resposta"]["documento"]) == ("indeferido", "Ofício 77/2026 do órgão")
    [t] = aba["linhas_do_tempo"]
    assert [(x["resultado"], x["data"]) for x in t["respostas"]] == [("indeferido", "2026-09-01")]
    # revisor-adversarial (rodada 1 da PR #599): o lancamento errado se desfaz pela rota, com "sem efeito"
    r = cl.post(f"/api/pleitos/{pid}/respostas", json={**corpo, "resultado": "sem_efeito", "data": "2026-09-02",
                                                       "documento": "Registro errado"})
    assert r.status_code == 201, r.text
    aba = cl.get(f"/api/contratos/{cid}/reajuste").json()
    assert (aba["ciclos"][0]["situacao"], aba["ciclos"][0]["resposta"]) == ("apostilamento_pendente", None)
    assert [x["resultado"] for x in aba["linhas_do_tempo"][0]["respostas"]] == ["indeferido", "sem_efeito"]


def test_remover_anexo_tem_desfazer_no_prazo_e_so_de_quem_removeu(api):
    """Issue #1046 (filha da #1004): o anexo removido volta pelo Desfazer ate' `desfazer.JANELA` depois, de quem
    removeu (ou do administrador); ja' desfeito, fora do prazo ou com o e-mail saindo, nao volta."""
    from app import desfazer
    cl, cid, _ = api
    pid = _novo_pleito(cl, cid)
    a = _anexar(cl, pid, "memoria.xlsx", _planilha(("2026-07", 1.0)))
    assert cl.post(f"/api/pleitos/{pid}/anexos/{a}/remover").status_code == 200
    r = cl.post(f"/api/pleitos/{pid}/anexos/{a}/desfazer-remocao")
    assert r.status_code == 200, r.text
    assert a in [x["id"] for x in r.json()["anexos"]]
    r = cl.post(f"/api/pleitos/{pid}/anexos/{a}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"] == desfazer.JA_DESFEITA
    cl.post(f"/api/pleitos/{pid}/anexos/{a}/remover")
    c = db.get_conn()
    with pytest.raises(desfazer.SemPermissao):
        pleitos.desfazer_remocao_anexo(c, {"id": _uid() + 1000, "perfil": "engenharia"}, pid, a)
    with db.mutacao(c):
        c.execute("UPDATE pleitos SET envio_reservado_em=datetime('now'), envio_reservado_por=? WHERE id=?",
                  (_uid(), pid))
    r = cl.post(f"/api/pleitos/{pid}/anexos/{a}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    with db.mutacao(c):
        c.execute("UPDATE pleitos SET envio_reservado_em=NULL, envio_reservado_por=NULL WHERE id=?", (pid,))
        c.execute("UPDATE pleito_anexos SET removido_em=datetime('now','-2 minutes') WHERE id=?", (a,))
    c.close()
    r = cl.post(f"/api/pleitos/{pid}/anexos/{a}/desfazer-remocao")
    assert r.status_code == 409 and r.json()["detail"] == desfazer.PRAZO_PASSOU
    assert a not in [x["id"] for x in cl.get(f"/api/pleitos/{pid}").json()["anexos"]]


# --- o e-mail que saiu com a marca final por gravar, e o que ficou sem confirmacao --------------------------------

def test_oficio_que_saiu_sem_a_marca_final_conclui_o_registro(api, monkeypatch):
    cl, cid, _ = api
    pid, corpo = _pronto(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    marca_final_falha(monkeypatch)
    assert cl.post(f"/api/pleitos/{pid}/enviar", json=corpo).status_code == 500
    reserva = cl.get(f"/api/pleitos/{pid}").json()["reserva"]                 # o que o aviso do cartao mostra
    assert (reserva["tabela"], reserva["id"]) == ("pleitos", pid) and reserva["ja_saiu"].startswith("Este e-mail já saiu")
    r = cl.post(f"/api/pleitos/{pid}/descartar", json={"motivo": "saiu"})
    assert r.status_code == 409 and r.json()["detail"]["ja_saiu"] is True
    concluir_o_registro(cl, "pleitos", pid)
    assert cl.get(f"/api/pleitos/{pid}").json()["reserva"] is None
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": 1, "envio_reservado_em": None}, 1)
    c = db.get_conn()
    d = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='pleito.enviar'").fetchone()[0])
    c.close()
    assert d["justificativa"] == corpo["justificativa"] and len(falso.enviados) == 1


def test_registro_por_fora_encerra_o_oficio_sem_confirmacao(api):
    cl, cid, _ = api
    pid, _ = _pronto(cl, cid)
    c = db.get_conn()
    for quando, espera in (("now", 0), ("-20 minutes", 1)):
        c.execute("UPDATE pleitos SET envio_reservado_em=datetime('now', ?), envio_reservado_por=1 WHERE id=?",
                  ("-0 minutes" if quando == "now" else quando, pid))
        c.commit()
        if espera:
            pleitos.registrar_envio_externo(c, 1, pid, tempo.hoje_local().isoformat(), "email", None)
        else:       # o e-mail ainda pode estar saindo
            with pytest.raises(envio_reserva.EnvioEmAndamento, match=CEDO_PARA_REGISTRAR):
                pleitos.registrar_envio_externo(c, 1, pid, tempo.hoje_local().isoformat(), "email", None)
    d = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='pleito.envio_externo'").fetchone()[0])
    c.close()
    assert d["reserva_encerrada"]["id"] == pid
    assert _estado(pid) == ({"situacao": "enviado", "envio_id": None, "envio_reservado_em": None}, 0)

"""Envio da planilha/carta ao protocolo do orgao e congelamento do pedido (issue #282; spec 2026-10-20 §2.1)."""
import datetime
import io
import json
import re
import threading
import zipfile

import pytest

from app import (arquivos, cadastro_aplicar, contratos, correio, db, envio_reserva, graph, medicao_planilhas, planilha_envio, sino,
                 protocolo, tempo)
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import XLSX, _arquivos_planilha
from tests.test_envio_reserva import (CEDO_PARA_REGISTRAR, CorreioFalso, concluir_o_registro, encerrar_o_envio,
                                      marca_final_falha, passar_minutos)
from tests.test_protocolo import CARTAS, _contrato

PECAS = [{"tipo": "boletim", "rotulo": "Memória de cálculo da medição", "exigida": True, "naturezas": ["execucao"]},
         {"tipo": "fotos", "rotulo": "Registro fotográfico", "naturezas": ["execucao"]},
         {"tipo": "outro", "rotulo": "Planilha de reajuste", "exigida": True, "naturezas": ["reajuste"]},
         {"tipo": "planilha", "rotulo": "Planilha editável", "exigida": True, "solto": True}]


def _cadastro(pecas=PECAS, **contrato_sinfra) -> dict:
    return {
        "orgaos": [{"chave": "sinfra", "nome": "SINFRA - SUEF II", "familia": "sinfra", "cnpj": None,
                    "regras": {"protocolo_para": ["protocolo@orgao-a.exemplo.com.br"],
                               "protocolo_copia": ["engenharia@lotufo.com"], "pecas": pecas,
                               "documentos_medicao": [], "documentos_reajuste": []}},
                   {"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
                    "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "documentos_medicao": [],
                               "documentos_reajuste": []}}],
        "entidades": [{"chave": "lotufo", "nome": "Construtora Exemplo Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Exemplo"}],
        "contratos": [{**_contrato("Obra SINFRA", "sinfra", "IC 082/2025"), **contrato_sinfra},
                      _contrato("Obra MTPAR", "mtpar", "099/2024")],
        "avisos": [], "geral": {"cartas": CARTAS}}


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, _cadastro())
    ids = {r["nome_curto"]: r["id"] for r in c.execute("SELECT id, nome_curto FROM contratos")}
    c.commit(); c.close()
    return client_admin, ids["Obra SINFRA"], ids["Obra MTPAR"]


def _planilha(cl, cid, numero=1, valor="12.345,67", **extra):
    r = cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha(f"oficio {numero}"),
                data={"numero": numero, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-31", "valor": valor, **extra})
    assert r.status_code == 201, r.text
    return r.json()["medicao_id"]


def _revisar(cl, mid, valor, motivo="supervisora devolveu"):
    r = cl.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha(f"revisao {valor}"),
                data={"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": valor, "motivo": motivo})
    assert r.status_code == 201, r.text


def _peca(cl, mid, tipo="boletim"):
    return cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": tipo},
                   files={"arquivo": (f"{tipo}.pdf", b"%PDF-1.4 " + tipo.encode(), "application/pdf")})


def _corpo(pv: dict, **extra) -> dict:
    return {"numero_oficio": "337", **{k: pv[k] for k in ("para", "copia", "assunto", "corpo")},
            "anexos_previa": [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]],
            "sugeridos": {k: pv[k] for k in ("para", "copia")},
            "pendencias_previa": [p["mensagem"] for p in pv["pendencias"]], **extra}


def _pronta(cl, cid, **kw):
    mid = _planilha(cl, cid, **kw)
    assert _peca(cl, mid).status_code == 200
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert pv.status_code == 200, pv.text
    return mid, pv.json()


def _linha(sql, *args):
    c = db.get_conn()
    try:
        r = c.execute(sql, args).fetchone()
        return dict(r) if r else None
    finally:
        c.close()


def _usuario():
    return {"id": _linha("SELECT id FROM usuarios WHERE email='admin@lotufo.com'")["id"], "email": "admin@lotufo.com"}


def test_previa_monta_o_email_de_protocolo_do_orgao(api):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert pv["assunto"] == "CT-337-LT-2026 - 1ª Medição (07_2026) - IC 082/2025 - Obra SINFRA"
    assert "versões editáveis para a supervisora e a fiscalização" in pv["corpo"]
    assert pv["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@exemplo.gov.br"]
    assert pv["copia"] == ["engenharia@lotufo.com"]
    assert [(a["nome"], a["origem"]) for a in pv["anexos"]] == [
        ("CT-337-LT-2026 - Obra SINFRA - 01ª Medição (07.2026).pdf", "oficio"),
        ("Planilha - Obra SINFRA - 01ª Medição (07.2026).zip", "planilha"),
        ("boletim.pdf", "pecas")]
    assert pv["pendencias"] == [] and pv["versao"] == 1


def test_previa_da_medicao_seguinte_parte_do_para_e_do_cc_do_ultimo_envio_do_contrato(api):
    """#993 (P37): o Para e o Cc que a pessoa trocou no envio anterior do contrato voltam na previa seguinte; a copia
    nova da obra no cadastro (nunca enviada) se junta; o endereco do cadastro que ja' foi e a pessoa tirou fica fora."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert pv["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@exemplo.gov.br"]
    corpo = _corpo(pv, para=pv["para"] + ["gabinete@orgao-a.exemplo.com.br"],
                   copia=["engenharia@lotufo.com", "obra@lotufo.com"])
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo).status_code == 200
    c = db.get_conn()
    c.execute("UPDATE contratos SET copia_extras=? WHERE id=?", (json.dumps(["eng@lotufo.com"]), cid))
    c.commit(); c.close()
    mid2, pv2 = _pronta(cl, cid, numero=2)
    assert pv2["para"] == ["protocolo@orgao-a.exemplo.com.br", "fiscal@exemplo.gov.br", "gabinete@orgao-a.exemplo.com.br"]
    assert pv2["copia"] == ["engenharia@lotufo.com", "obra@lotufo.com", "eng@lotufo.com"]
    # a pessoa tira o fiscal no 2o envio: no 3o ele continua fora
    corpo = _corpo(pv2, para=["protocolo@orgao-a.exemplo.com.br"])
    assert cl.post(f"/api/medicoes/{mid2}/envio-planilha", json=corpo).status_code == 200
    _, pv3 = _pronta(cl, cid, numero=3)
    assert pv3["para"] == ["protocolo@orgao-a.exemplo.com.br"]


def test_envio_poe_em_planilha_enviada_com_data_e_origem_e_registra_o_email(api):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    eid = r.json()["envio_id"]
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert (d["estado"], d["planilha_enviada_em"], d["planilha_envio_origem"]) == \
        ("planilha_enviada", tempo.hoje_local().isoformat(), "sistema")
    assert d["envio_planilha"]["disponivel"] is False
    assert [(e["versao"], e["numero_oficio"], e["envio_id"]) for e in d["envio_planilha"]["envios"]] == \
        [(1, "CT-337-LT-2026", eid)]
    envio = _linha("SELECT tipo, assunto, para FROM envios WHERE id=?", eid)
    assert envio["tipo"] == "planilha" and envio["assunto"] == pv["assunto"]
    assert json.loads(envio["para"]) == pv["para"]
    assert _linha("SELECT 1 AS ok FROM envio_medicoes WHERE envio_id=? AND medicao_id=?", eid, mid) == {"ok": 1}
    c = db.get_conn()
    nomes = [r[0] for r in c.execute("SELECT nome FROM envio_anexos WHERE envio_id=? ORDER BY id", (eid,))]
    c.close()
    assert nomes == [a["nome"] for a in pv["anexos"]]
    assert _linha("SELECT envio_reservado_em FROM medicao_planilha_envios WHERE envio_id=?", eid) == \
        {"envio_reservado_em": None}


def test_planilha_recusada_pela_conta_microsoft_fica_no_sino_ate_ir_por_outro_caminho(api, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code in (409, 422, 502)
    c = db.get_conn()
    item, = sino._nao_enviados(c)
    assert (item["titulo"], item["destino"]["passo"]) == ("Planilha não enviada: recusada pela conta Microsoft", "planilha")
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"versao": "1", "enviado_em": tempo.hoje_local().isoformat(), "meio": "Portal"})
    assert r.status_code in (200, 201), r.text
    assert sino._nao_enviados(c) == []
    c.close()


def test_planilha_recusada_sai_do_sino_quando_a_medicao_ja_passou_do_boletim(api, monkeypatch, tmp_path):
    """Quem mandou pelo Outlook sem registrar e seguiu com o boletim nao tem mais o que enviar: o aviso ficaria sem saida."""
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
    cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    c = db.get_conn()
    assert len(sino._nao_enviados(c)) == 1
    c.execute("UPDATE medicoes SET estado='boletim_recebido' WHERE id=?", (mid,))
    c.commit()
    assert sino._nao_enviados(c) == []
    c.close()


def test_linha_do_tempo_conta_a_geracao_e_o_envio_pelo_sistema(api):
    """#568: a planilha/carta gerada e o envio pelo sistema (data, quem e assunto) entram na linha do tempo."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    textos = [e["texto"] for e in cl.get(f"/api/medicoes/{mid}").json()["edicoes_valor"]]
    hoje = tempo.hoje_local().strftime("%d/%m/%Y")
    assert any(t.startswith("Planilha/carta gerada por ") for t in textos), textos
    assert any(t.startswith(f"Planilha/carta enviada pelo sistema em {hoje} (assunto: {pv['assunto']}) por ")
               for t in textos), textos


def test_zip_leva_a_planilha_da_versao(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    capturados = []

    class Captura(CorreioFalso):
        def enviar(self, para, copia, assunto, corpo_html, anexos, cco=(), inline=()):
            capturados.extend(anexos)
            return super().enviar(para, copia, assunto, corpo_html, anexos, cco, inline)

    monkeypatch.setattr(correio, "cliente", Captura())
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    nome, dados = capturados[1]
    with zipfile.ZipFile(io.BytesIO(dados)) as z:
        assert z.namelist() == ["Planilha - Obra SINFRA - 01ª Medição (07.2026).xlsx"]
        assert z.read(z.namelist()[0]) == _arquivos_planilha("oficio 1")["planilha"][1]


def test_dois_envios_simultaneos_mandam_um_email_so(api, monkeypatch):
    """1x200 e 1x409: o segundo POST chega com o e-mail do primeiro ainda saindo."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    respostas = []

    def segundo_clique():
        t = threading.Thread(target=lambda: respostas.append(
            cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))))
        t.start(); t.join()

    falso = CorreioFalso(no_meio=segundo_clique)
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    assert [x.status_code for x in respostas] == [409]
    assert respostas[0].json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    assert len(falso.enviados) == 1
    # o clique depois do envio concluido tambem nao manda outro
    depois = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert depois.status_code == 422 and "já foi enviada" in depois.json()["detail"]
    assert len(falso.enviados) == 1
    assert _linha("SELECT COUNT(*) AS n FROM envios")["n"] == 1


@pytest.mark.parametrize("metade, estado", [("execucao", "cancelada"), ("execucao", "desistida"), ("reajuste", "cancelada")])
def test_medicao_com_a_planilha_saindo_nao_se_encerra(api, monkeypatch, metade, estado):
    """Vale para a medicao e para o reajuste que vai na mesma planilha/carta."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    c = db.get_conn()
    rea = c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, valor_protocolado_centavos, "
                    "valor_protocolado_origem) SELECT contrato_id, numero, 'reajuste', competencia, 10001, 'manual' "
                    "FROM medicoes WHERE id=?", (mid,)).lastrowid
    c.commit(); c.close()
    alvo, respostas = {"execucao": mid, "reajuste": rea}[metade], []

    def outra_pessoa():
        t = threading.Thread(target=lambda: respostas.append(
            cl.post(f"/api/medicoes/{alvo}/estado", json={"estado": estado})))
        t.start(); t.join()
    monkeypatch.setattr(correio, "cliente", CorreioFalso(no_meio=outra_pessoa))
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    assert respostas[0].status_code == 422 and "a planilha/carta desta medição está saindo" in respostas[0].json()["detail"]
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_enviada"}
    assert _linha("SELECT estado FROM medicoes WHERE id=?", rea)["estado"] not in ("cancelada", "desistida")


def test_pedido_congela_no_envio_e_so_muda_por_revisao(api):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid, valor="1.000,01")
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    # o envio congela o PEDIDO (pelo estado), nao o valor original do contrato (revisor R3: `congelada` fica 0)
    assert _linha("SELECT congelada, valor_protocolado_centavos FROM medicoes WHERE id=?", mid) == \
        {"congelada": 0, "valor_protocolado_centavos": 1_000_01}
    c = db.get_conn()
    contratos.atualizar(c, _usuario()["id"], cid, {"valor_original_centavos": 200_000_001})
    c.close()
    r = cl.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": "999,99"})
    assert r.status_code == 422 and "revisão" in r.text
    _revisar(cl, mid, "1.234,57")
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] == 1_000_01
    assert [p["valor_pedido_centavos"] for p in d["planilhas"]] == [1_000_01, 1_234_57]
    # a revisao vai ao orgao como revisao, e o pedido congelado continua o da 1a versao enviada
    assert d["envio_planilha"]["disponivel"] is True
    pv2 = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "340"}).json()
    # #954 (decisao do dono, 06/12): o assunto e' o do envio anterior com "RE:"; o "Rev01" vai no nome do anexo
    assert pv2["versao"] == 2 and pv2["assunto"] == "RE: " + pv["assunto"]
    assert pv2["anexos"][0]["nome"] == "CT-340-LT-2026 - Obra SINFRA - 01ª Medição (07.2026) - Rev01.pdf"
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv2, numero_oficio="340")).status_code == 200
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["valor_protocolado_centavos"] == 1_000_01 and d["estado"] == "planilha_enviada"
    assert [e["versao"] for e in d["envio_planilha"]["envios"]] == [1, 2]


def _nomes_e_assunto(cl, mid) -> str:
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    return " | ".join([pv["assunto"], *(a["nome"] for a in pv["anexos"] if a["origem"] != "pecas")])


def test_planilha_corrigida_antes_de_sair_vai_ao_orgao_sem_rev(api):
    """O Rev conta o que o orgao ja' recebeu: a 3a versao que sai primeiro e' a primeira dele."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _peca(cl, mid).status_code == 200
    _revisar(cl, mid, "1.000,02"); _revisar(cl, mid, "1.000,03")
    assert "Rev" not in _nomes_e_assunto(cl, mid)
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert pv["versao"] == 3
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    _revisar(cl, mid, "1.000,04"); _revisar(cl, mid, "1.000,05")            # a 4a nao saiu: a 5a e' a Rev01 dele
    assert _nomes_e_assunto(cl, mid).count(" - Rev01") == 2


def test_rev_conta_a_versao_enviada_por_fora_e_nao_a_desfeita(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _peca(cl, mid).status_code == 200 and _fora(cl, mid).status_code == 201
    assert _desfazer(cl, mid).status_code == 200                             # nao tinha saido
    _revisar(cl, mid, "1.000,02")
    assert "Rev" not in _nomes_e_assunto(cl, mid)
    assert _fora(cl, mid).status_code == 201
    _revisar(cl, mid, "1.000,03")
    assert " - Rev01" in _nomes_e_assunto(cl, mid)


def test_revisao_registrada_durante_o_envio_nao_troca_o_pedido_enviado(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid, valor="500,01")

    def revisao_na_outra_aba():
        outra = db.get_conn()
        try:
            anexos = {"arquivo": None, "sha256": "x", "arquivo_planilha": None, "sha256_planilha": "y"}
            medicao_planilhas.revisar(outra, _usuario()["id"], mid, {"periodo_inicio": "2026-07-01",
                                      "periodo_fim": "2026-07-31", "valor_centavos": 777_77, "motivo": "corrigido"},
                                      anexos)
        finally:
            outra.close()

    monkeypatch.setattr(correio, "cliente", CorreioFalso(no_meio=revisao_na_outra_aba))
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    assert _linha("SELECT estado, valor_protocolado_centavos FROM medicoes WHERE id=?", mid) == \
        {"estado": "planilha_enviada", "valor_protocolado_centavos": 500_01}


def test_versao_revista_entre_a_previa_e_a_reserva_nao_sai(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    _revisar(cl, mid, "13.000,00")
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    c = db.get_conn()
    c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id) VALUES (?,?)", (mid, pv["planilha_id"]))
    rid = c.execute("SELECT MAX(id) FROM medicao_planilha_envios").fetchone()[0]
    c.commit()
    with pytest.raises(ValueError, match="foi revista"):
        envio_reserva.reservar(c, "medicao_planilha_envios", rid, _usuario()["id"], None)
    c.close()
    assert falso.enviados == []


def test_mtpar_nao_oferece_o_envio_da_planilha(api, monkeypatch):
    cl, _, cid_mtpar = api
    mid = _planilha(cl, cid_mtpar)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    situacao = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert situacao["disponivel"] is False and "MT-PAR" in situacao["motivo"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and "MT-PAR" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json={
        "numero_oficio": "337", "para": ["protocolo@orgao-b.exemplo.com.br"], "copia": [], "assunto": "x",
        "corpo": "x", "anexos_previa": [], "pendencias_previa": []})
    assert "MT-PAR" in r.json()["detail"]
    assert r.status_code == 422 and falso.enviados == []
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_gerada"}


def _api_familia(familia: str):
    """Um contrato de outra familia (SES ou prefeitura), com as pecas no cadastro do orgao, como a SINFRA (#463)."""
    cad = _cadastro()
    cad["orgaos"].append({"chave": familia, "nome": familia.upper(), "familia": familia, "cnpj": None,
                          "regras": {"protocolo_para": ["protocolo@orgao-c.exemplo.com.br"], "pecas": PECAS,
                                     "documentos_medicao": [], "documentos_reajuste": []}})
    cad["contratos"].append(_contrato(f"Obra {familia}", familia, "123/2025"))
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, cad)
    cid = c.execute("SELECT id FROM contratos WHERE nome_curto=?", (f"Obra {familia}",)).fetchone()["id"]
    c.commit(); c.close()
    return cid


@pytest.mark.parametrize("familia, motivo", [
    ("ses", "Na SES-MT não há envio da planilha/carta: a medição vai com a nota"),
    ("prefeitura", "Nas prefeituras não há envio da planilha/carta: a medição vai ao fiscal da obra")])
def test_ses_e_prefeitura_nao_oferecem_o_envio_da_planilha(api, monkeypatch, familia, motivo):
    cl, cid_sinfra, _ = api
    mid = _planilha(cl, _api_familia(familia))
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    situacao = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert situacao["disponivel"] is False and situacao["motivo"] == motivo
    assert situacao["pecas_do_orgao"] == []          # sem envio, sem pecas a anexar (o painel nao aparece)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and r.json()["detail"] == motivo
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json={
        "numero_oficio": "337", "para": ["protocolo@orgao-c.exemplo.com.br"], "copia": [], "assunto": "x",
        "corpo": "x", "anexos_previa": [], "pendencias_previa": []})
    assert r.status_code == 422 and r.json()["detail"] == motivo and falso.enviados == []
    r = _peca(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == motivo
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_gerada"}
    # a SINFRA continua com o envio, e a MT-PAR com a mensagem dela
    assert cl.get(f"/api/medicoes/{_planilha(cl, cid_sinfra)}").json()["envio_planilha"]["disponivel"] is True
    assert planilha_envio.SEM_ENVIO["mtpar"] == "Na MT-PAR não há envio da planilha/carta: o ofício vai com a nota"


def test_peca_exigida_faltando_sai_com_a_confirmacao_da_lista_sem_justificativa(api):
    """#993 (P28): a pendencia nao pede motivo escrito; a lista confirmada na janela vai junto e a auditoria a grava."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert [p["mensagem"] for p in pv["pendencias"]] == \
        ["Falta a peça que o órgão exige: Memória de cálculo da medição"]
    # sem a lista confirmada (a janela nao passou pela confirmacao), o envio recusa e nada sai
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, pendencias_previa=[]))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert _linha("SELECT COUNT(*) n FROM envios") == {"n": 0}
    # quem chama o servico sem a lista tambem nao manda (como protocolo._conferir_confirmacao)
    c = db.get_conn()
    try:
        with pytest.raises(protocolo.AnexosMudaram, match="Confirme a lista"):
            planilha_envio.enviar(c, _usuario(), mid, "337", pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                                  [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in pv["anexos"]])
    finally:
        c.close()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    assert _linha("SELECT justificativa FROM medicao_planilha_envios WHERE medicao_id=?", mid) == {"justificativa": None}
    depois = json.loads(_linha("SELECT depois FROM audit_log WHERE acao='medicao.planilha_envio' AND entidade_id=?",
                               mid)["depois"])
    assert [p["mensagem"] for p in depois["pendencias"]] == \
        ["Falta a peça que o órgão exige: Memória de cálculo da medição"]


def test_peca_que_o_orgao_nao_pede_e_recusada_e_remover_tira_do_email(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    r = _peca(cl, mid, "croqui")
    assert r.status_code == 422 and "não pede" in r.json()["detail"]
    s = _peca(cl, mid, "fotos").json()
    assert [p["tipo"] for p in s["pecas"]] == ["fotos"]
    s = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas/{s['pecas'][0]['id']}/remover").json()
    assert s["pecas"] == []
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert [a["origem"] for a in pv["anexos"]] == ["oficio", "planilha"]


def test_peca_anexada_depois_da_previa_recusa_o_envio_e_destrava(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert _peca(cl, mid, "fotos").status_code == 200
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert falso.enviados == []
    assert _linha("SELECT envio_reservado_em FROM medicao_planilha_envios WHERE medicao_id=?", mid) in \
        (None, {"envio_reservado_em": None})


def test_reserva_presa_da_planilha_se_libera_pela_rota_de_envios(api):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    c = db.get_conn()
    c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, envio_reservado_por) "
              "VALUES (?,?,datetime('now','-30 minutes'),?)", (mid, pv["planilha_id"], _usuario()["id"]))
    c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    # a tela acha a reserva presa na propria medicao (tabela e id para a liberacao)
    reserva = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["reserva"]
    assert reserva["tabela"] == "medicao_planilha_envios" and reserva["reservado_por"] == "Admin"
    rid = reserva["id"]
    r = cl.post("/api/envios/liberar", json={"tabela": "medicao_planilha_envios", "id": rid,
                                             "justificativa": "conferi os Enviados e não saiu",
                                             "conferi_enviados": True})
    assert r.status_code == 200, r.text
    # a auditoria aponta a medicao (com link na tela), nao a linha da reserva (revisor R2)
    assert _linha("SELECT entidade, entidade_id FROM audit_log WHERE acao='envio.liberar' ORDER BY id DESC LIMIT 1") \
        == {"entidade": "medicao", "entidade_id": str(mid)}
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200


def test_planilha_que_ainda_esta_saindo_nao_se_libera(api, monkeypatch):
    """O envio da planilha tambem diz ao servidor que esta' vivo, como o da nota."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    respostas = []

    def no_meio():
        c = db.get_conn()
        c.execute("UPDATE medicao_planilha_envios SET envio_reservado_em=datetime('now','-16 minutes')")
        c.commit(); c.close()
        rid = _linha("SELECT id FROM medicao_planilha_envios")["id"]
        respostas.append(cl.post("/api/envios/liberar", json={
            "tabela": "medicao_planilha_envios", "id": rid, "justificativa": "conferi os Enviados e não saiu",
            "conferi_enviados": True}))
    falso = CorreioFalso(no_meio=no_meio)
    monkeypatch.setattr(correio, "cliente", falso)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    assert respostas[0].status_code == 422 and "ainda está saindo" in respostas[0].json()["detail"]
    assert len(falso.enviados) == 1


def test_envio_registrado_some_e_nao_se_apaga(api):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    c = db.get_conn()
    try:
        with pytest.raises(Exception, match="não se apaga"):
            c.execute("DELETE FROM medicao_planilha_envios")
    finally:
        c.close()


def test_planilha_xlsx_nao_vira_peca_do_orgao(api):
    """A `planilha` das pecas do orgao e' a planilha editavel da versao: nao e' pedida de novo como peca."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert [p["tipo"] for p in s["pecas_do_orgao"]] == ["boletim", "fotos"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "planilha"},
                files={"arquivo": ("p.xlsx", b"PK\x03\x04planilha" + b"\x00" * 64, XLSX)})
    assert r.status_code == 422
    assert planilha_envio.TIPO_ENVIO == "planilha"


def test_envio_sem_a_conferencia_da_previa_e_recusado(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    corpo = _corpo(pv)
    del corpo["anexos_previa"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo).status_code == 422
    corpo = _corpo(pv)              # #953 (parte C): sem as pendencias vistas na previa, tambem nao sai
    del corpo["pendencias_previa"]
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=corpo).status_code == 422
    assert falso.enviados == []


def test_medicao_ja_enviada_fora_do_sistema_nao_reenvia_a_mesma_versao(api):
    """Carga do historico ou envio por fora: a medicao ja' esta' em planilha_enviada sem envio pelo sistema."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='planilha_enviada', planilha_envio_origem='externo', "
              "planilha_enviada_em='2026-08-03' WHERE id=?", (mid,))
    c.commit(); c.close()
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert s["disponivel"] is False and "já foi enviada" in s["motivo"]
    _revisar(cl, mid, "13.000,00")
    assert cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["disponivel"] is True


def test_obra_sem_nome_curto_nao_poe_barra_no_nome_do_anexo(api):
    cl, cid, _ = api
    c = db.get_conn()
    c.execute("UPDATE contratos SET nome_curto=NULL WHERE id=?", (cid,))
    c.commit(); c.close()
    mid, pv = _pronta(cl, cid)
    assert [a["nome"] for a in pv["anexos"][:2]] == ["CT-337-LT-2026 - IC 082-2025 - 01ª Medição (07.2026).pdf",
                                                    "Planilha - IC 082-2025 - 01ª Medição (07.2026).zip"]


def test_peca_de_3_mb_passa_pelo_limite_de_upload(api):
    """Revisor R1: a rota de pecas esta' em ROTAS_UPLOAD (sem isso o middleware corta em 2 MB com 413)."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    grande = b"%PDF-1.4 " + b"0" * (3 * 1024 * 1024)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("fotos.pdf", grande, "application/pdf")})
    assert r.status_code == 200, r.text


def test_peca_trocada_por_outra_de_mesmo_nome_e_tamanho_recusa_o_envio(api, monkeypatch):
    """Gate Sol S5: a conferencia da previa e' pelo conteudo (sha256), nao so' pelo nome e tamanho."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    s = _peca(cl, mid, "fotos").json()
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas/{s['pecas'][0]['id']}/remover")
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                   files={"arquivo": ("fotos.pdf", b"%PDF-1.4 FOTOS", "application/pdf")}).status_code == 200
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, justificativa="sem memória por enquanto"))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    assert falso.enviados == []


def test_pecas_nao_mudam_com_o_envio_reservado(api):
    """Gate Sol S5: com o e-mail saindo (ou preso), anexar ou remover peca da' 409."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    peca_id = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["pecas"][0]["id"]
    c = db.get_conn()
    c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, envio_reservado_por) "
              "VALUES (?,?,datetime('now'),?)", (mid, pv["planilha_id"], _usuario()["id"]))
    c.commit(); c.close()
    r = _peca(cl, mid, "fotos")
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO"
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas/{peca_id}/remover")
    assert r.status_code == 409
    assert [p["id"] for p in cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["pecas"]] == [peca_id]


def _por_fora(cl, mid, enviado_em):
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": enviado_em, "meio": "Balcão"})
    assert r.status_code == 201, r.text


def test_revisao_enviada_por_fora_nao_sai_de_novo_pelo_sistema(api):
    """Gate Sol (PR #382): Original e Rev01 enviadas por fora; a vigente (2) ja' foi enviada, entao o sistema nao
    oferece o envio nem abre a previa, e a lista de envios traz os dois, com a origem."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _por_fora(cl, mid, "2026-08-03")
    _revisar(cl, mid, "12.000,01")
    _por_fora(cl, mid, "2026-08-05")
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    assert s["disponivel"] is False and "versão 2" in s["motivo"]
    assert [(e["versao"], e["origem"], e["enviado_em"]) for e in s["envios"]] == [
        (1, "externo", "2026-08-03"), (2, "externo", "2026-08-05")]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and "versão 2" in r.json()["detail"]


# --- issue #590: o pedido do reajuste que nasceu com a planilha/carta congela no envio dela -------------------

def _valor(cl, mid, valor):
    return cl.put(f"/api/medicoes/{mid}/valor", json={"campo": "protocolado", "valor": valor})


def _medicao(cl, mid):
    return cl.get(f"/api/medicoes/{mid}").json()


def test_envio_pelo_sistema_congela_o_pedido_do_reajuste_de_mesmo_numero(api):
    """Issue #590 (spec 2026-10-20 §2.2, como na execucao): o envio da planilha/carta congela o pedido da medicao de
    reajuste de mesmo nº e competencia que nasceu com ela; a revisao da planilha/carta continua aceita e nao
    descongela nenhum dos dois pedidos (§2.1, "Revisão não descongela")."""
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/planilhas", files=_arquivos_planilha("oficio 1"),
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-31", "valor": "1.000,01", "reajuste_valor": "500,00"})
    assert r.status_code == 201, r.text
    mid, rid = r.json()["medicao_id"], r.json()["reajuste_medicao_id"]
    # antes do envio o pedido do reajuste ainda se corrige a mao
    assert _valor(cl, rid, "600,00").status_code == 200
    assert _peca(cl, mid).status_code == 200
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"}).json()
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 200
    d = _medicao(cl, rid)
    assert (d["estado"], d["valor_protocolado_centavos"], d["planilha_enviada_em"], d["planilha_envio_origem"]) == \
        ("prevista", 600_00, tempo.hoje_local().isoformat(), "sistema")
    # congela pelo envio, como a execucao (revisor R3): `congelada` e' do protocolo da nota
    assert _linha("SELECT congelada FROM medicoes WHERE id=?", rid) == {"congelada": 0}
    ev = _linha("SELECT depois FROM audit_log WHERE entidade='medicao' AND entidade_id=? AND acao=?",
                str(rid), medicao_planilhas.REAJUSTE_CONGELADO)
    assert json.loads(ev["depois"])["valor_protocolado_centavos"] == 600_00
    assert json.loads(ev["depois"])["medicao_execucao_id"] == mid
    r = _valor(cl, rid, "700,00")
    assert r.status_code == 422 and "congelou no envio da planilha/carta" in r.json()["detail"]
    _revisar(cl, mid, "1.234,57")
    assert _medicao(cl, rid)["valor_protocolado_centavos"] == 600_00
    assert _valor(cl, rid, "700,00").status_code == 422


def test_envio_por_fora_congela_o_pedido_do_reajuste_e_nao_toca_o_sem_pedido(api):
    """Issue #590: o envio por fora (#283) congela igual; a de reajuste prevista sem pedido e a de outra competencia
    nao sao tocadas pelo envio da planilha/carta do numero delas."""
    from app import medicoes
    cl, cid, _ = api
    c = db.get_conn()
    sem_pedido = medicoes.criar(c, _usuario()["id"], {"contrato_id": cid, "numero": 2, "tipo": "reajuste",
                                                      "competencia": "2026-07"})
    outra = medicoes.criar(c, _usuario()["id"], {"contrato_id": cid, "numero": 3, "tipo": "reajuste",
                                                 "competencia": "2026-06", "valor_centavos": 10_00})
    c.close()
    mid = _planilha(cl, cid, reajuste_valor="500,00")
    rid = _linha("SELECT id FROM medicoes WHERE contrato_id=? AND numero=1 AND tipo='reajuste'", cid)["id"]
    _por_fora(cl, mid, "2026-08-03")
    d = _medicao(cl, rid)
    assert (d["valor_protocolado_centavos"], d["planilha_enviada_em"], d["planilha_envio_origem"]) == \
        (500_00, "2026-08-03", "externo")
    assert _valor(cl, rid, "700,00").status_code == 422
    for numero in (2, 3):
        _por_fora(cl, _planilha(cl, cid, numero=numero), "2026-08-03")
    for x in (sem_pedido, outra):
        assert _medicao(cl, x)["planilha_enviada_em"] is None
        assert _valor(cl, x, "1,00").status_code == 200


# --- issue #462: peca que vai no oficio assinado ---------------------------------------------------

# a memoria (exigida) vai dentro do PDF assinado do oficio, como nas cartas da SINFRA ("conforme abaixo elencado")
PECAS_NO_OFICIO = [{**PECAS[0], "no_oficio": True}, *PECAS[1:]]


def _reaplicar(**kw):
    c = db.get_conn()
    try:
        cadastro_aplicar.aplicar(c, 1, _cadastro(**kw))
        c.commit()
    finally:
        c.close()


def _no_oficio(cl, mid) -> dict:
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]
    return {p["tipo"]: p["no_oficio"] for p in s["pecas_do_orgao"]}


def _pendencias(cl, mid) -> tuple[dict, list[str]]:
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert pv.status_code == 200, pv.text
    return pv.json(), [p["mensagem"] for p in pv.json()["pendencias"]]


def test_peca_no_oficio_exigida_nao_e_pendencia_e_o_envio_sai_sem_justificativa(api):
    cl, cid, _ = api
    _reaplicar(pecas=PECAS_NO_OFICIO)
    mid = _planilha(cl, cid)
    assert _no_oficio(cl, mid) == {"boletim": True, "fotos": False}
    pv, pend = _pendencias(cl, mid)
    assert pend == []
    # a lista de anexos continua dizendo so' o que vai: o oficio e a planilha
    assert [a["origem"] for a in pv["anexos"]] == ["oficio", "planilha"]
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    assert _linha("SELECT justificativa FROM medicao_planilha_envios WHERE medicao_id=?", mid) == {"justificativa": None}


def test_peca_no_oficio_nao_aceita_anexo_e_a_sem_marca_continua_anexavel(api):
    cl, cid, _ = api
    _reaplicar(pecas=PECAS_NO_OFICIO)
    mid = _planilha(cl, cid)
    r = _peca(cl, mid, "boletim")
    assert r.status_code == 422 and r.json()["detail"] == "Esta peça vai na carta de ofício assinada"
    assert _linha("SELECT COUNT(*) AS n FROM medicao_planilha_pecas WHERE medicao_id=?", mid) == {"n": 0}
    assert _peca(cl, mid, "fotos").status_code == 200


def test_peca_anexada_antes_da_marca_nao_vai_no_email(api):
    """Gate Sol (PR #473): o oficio assinado ja' leva a peca; o anexo antigo nao vai de novo nem pesa no total."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _peca(cl, mid, "boletim").status_code == 200
    assert _peca(cl, mid, "fotos").status_code == 200
    _reaplicar(pecas=PECAS_NO_OFICIO)
    pv, pend = _pendencias(cl, mid)
    assert pend == []
    assert [(a["nome"], a["origem"]) for a in pv["anexos"]][2:] == [("fotos.pdf", "pecas")]
    assert pv["total"] == sum(a["tamanho"] for a in pv["anexos"])
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    c = db.get_conn()
    nomes = [x[0] for x in c.execute("SELECT nome FROM envio_anexos WHERE envio_id=? ORDER BY id", (r.json()["envio_id"],))]
    c.close()
    assert "boletim.pdf" not in nomes and "fotos.pdf" in nomes


def test_marca_posta_entre_a_previa_e_o_envio_recusa_pelos_anexos(api):
    """A previa e' refeita no envio (planilha_envio.enviar) e a conferencia dos anexos recusa o que mudou."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)          # boletim anexado, sem a marca
    _reaplicar(pecas=PECAS_NO_OFICIO)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"


def test_marca_fora_da_sinfra_e_ignorada():
    pecas = {"pecas": [{"tipo": "boletim", "no_oficio": True}]}
    assert protocolo.tipos_no_oficio("sinfra", pecas, {}) == {"boletim"}
    for familia in ("ses", "prefeitura", "mtpar"):
        assert protocolo.tipos_no_oficio(familia, pecas, {"pecas_no_oficio": '["boletim"]'}) == set()


def test_sem_a_marca_a_peca_exigida_continua_cobrando(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _no_oficio(cl, mid) == {"boletim": False, "fotos": False}
    assert _pendencias(cl, mid)[1] == ["Falta a peça que o órgão exige: Memória de cálculo da medição"]


def test_excecao_do_contrato_substitui_as_pecas_no_oficio_do_orgao(api):
    cl, cid, _ = api
    _reaplicar(pecas=PECAS_NO_OFICIO, pecas_no_oficio=["fotos"])
    mid = _planilha(cl, cid)
    # so' o que o contrato diz vai no oficio: a memoria exigida volta a cobrar, como no orgao sem a marca
    assert _no_oficio(cl, mid) == {"boletim": False, "fotos": True}
    assert _pendencias(cl, mid)[1] == ["Falta a peça que o órgão exige: Memória de cálculo da medição"]
    assert _peca(cl, mid, "fotos").json()["detail"] == "Esta peça vai na carta de ofício assinada"
    assert _peca(cl, mid, "boletim").status_code == 200
    # lista vazia desliga todas
    _reaplicar(pecas=PECAS_NO_OFICIO, pecas_no_oficio=[])
    assert _linha("SELECT pecas_no_oficio FROM contratos WHERE id=?", cid) == {"pecas_no_oficio": "[]"}
    assert _no_oficio(cl, mid) == {"boletim": False, "fotos": False}
    # sem a chave no contrato, vale o orgao de novo
    _reaplicar(pecas=PECAS_NO_OFICIO)
    assert _no_oficio(cl, mid) == {"boletim": True, "fotos": False}


def test_pagina_da_obra_sabe_se_a_obra_tem_os_passos_da_planilha(api):
    """Issue #508: a pagina da obra em medicao so' mostra "Planilha e carta" e "Análise do órgão" onde a planilha/carta
    vai ao orgao; na MT-PAR (o oficio vai com a nota) a barra comeca em Espelhos."""
    cl, cid_sinfra, cid_mtpar = api
    _planilha(cl, cid_sinfra)
    _planilha(cl, cid_mtpar)
    assert [m["com_envio_planilha"] for m in cl.get(f"/api/contratos/{cid_sinfra}/medicoes").json()] == [True]
    assert [m["com_envio_planilha"] for m in cl.get(f"/api/contratos/{cid_mtpar}/medicoes").json()] == [False]


def test_pagina_da_medicao_recebe_os_passos_da_obra_pelo_cadastro(api):
    """Issue #660: `passos_medicao` do contrato diz os passos que a obra tem; sem a chave vale a familia do orgao."""
    cl, cid_sinfra, cid_mtpar = api
    _planilha(cl, cid_sinfra)
    _planilha(cl, cid_mtpar)

    def passos(cid):
        return [m["passos"] for m in cl.get(f"/api/contratos/{cid}/medicoes").json()]

    def cab(cid):
        d = cl.get(f"/api/contratos/{cid}/cabecalho").json()
        return d["passos_medicao"], d["sem_fluxo_medicao"]

    def gravar(cid, lista):
        c = db.get_conn()
        c.execute("UPDATE contratos SET passos_medicao=? WHERE id=?", (lista, cid))
        c.commit()
        c.close()
    # #753: a MT-PAR nao tem "Planilha e carta", mas tem o passo do boletim ("Análise do órgão")
    assert passos(cid_sinfra) == [[1, 2, 3, 4, 5, 6]] and passos(cid_mtpar) == [[2, 3, 4, 5, 6]]
    # o cabecalho diz os passos da medicao que a obra inicia: sem regra de espelho ativa, comeca em Espelhos
    assert cab(cid_sinfra) == ([3, 4, 5, 6], False) and cab(cid_mtpar) == ([2, 3, 4, 5, 6], False)
    gravar(cid_sinfra, '["espelhos", "notas", "pagamento"]')
    assert passos(cid_sinfra) == [[3, 4, 6]] and cab(cid_sinfra) == ([3, 4, 6], False)
    # lista vazia: a obra nao inicia medicao; a que ja' existe abre com os passos da familia do orgao
    gravar(cid_sinfra, "[]")
    assert passos(cid_sinfra) == [[1, 2, 3, 4, 5, 6]] and cab(cid_sinfra) == ([], True)


def test_orgao_que_vira_ses_entre_a_previa_e_a_reserva_nao_manda_o_email(api, monkeypatch):
    """Gate Sol (#463): a familia e' relida depois da reserva; cadastro aplicado no intervalo recusa e destrava."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    falso = CorreioFalso()
    monkeypatch.setattr(correio, "cliente", falso)
    original = envio_reserva.reservar

    def reservar_depois_do_cadastro(conn, *a, **kw):
        conn.execute("UPDATE orgaos SET familia='ses' WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (cid,))
        return original(conn, *a, **kw)
    monkeypatch.setattr(envio_reserva, "reservar", reservar_depois_do_cadastro)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and r.json()["detail"] == planilha_envio.SEM_ENVIO["ses"]
    assert falso.enviados == []
    assert _linha("SELECT estado FROM medicoes WHERE id=?", mid) == {"estado": "planilha_gerada"}
    assert _linha(f"SELECT COUNT(*) n FROM {planilha_envio.TABELA} WHERE medicao_id=? "
                  "AND envio_reservado_em IS NOT NULL", mid) == {"n": 0}


# --- respostas do orgao lidas da conversa do envio (issue #644) ----------------------------------------------

def _enviada(cl, cid, **kw):
    mid, pv = _pronta(cl, cid, **kw)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 200, r.text
    eid = r.json()["envio_id"]
    return mid, eid, _linha("SELECT conversa_id FROM envios WHERE id=?", eid)["conversa_id"]


def _resposta_simulada(tmp_path, conversa, nome="001", **campos):
    pasta = tmp_path / "sim" / "respostas" / conversa
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / f"{nome}.json").write_text(json.dumps({
        "de": "fiscal@orgao-a.exemplo.com.br", "nome": "Fiscal do contrato", "recebida_em": "2026-11-10T14:00:00Z",
        "assunto": "RES: medição", "texto": "Recebido. Segue em análise.", "anexos": [], **campos}), encoding="utf-8")


def test_envio_pelo_simulador_grava_a_conversa(api):
    cl, cid, _ = api
    _, _, conversa = _enviada(cl, cid)
    assert conversa.startswith("conversa-")


def test_resposta_simulada_e_registrada_uma_vez_e_aparece_na_medicao(api, tmp_path):
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, texto="Recebido.\n\n" + "x" * 600, anexos=["parecer.pdf"])
    _resposta_simulada(tmp_path, conversa, nome="002", de="ADMIN@lotufo.com", texto="minha tréplica")   # de quem enviou
    _resposta_simulada(tmp_path, "outra-conversa", texto="de outra conversa")
    r = cl.post("/api/correio/respostas/ler")
    assert r.status_code == 200, r.text
    assert [(x["medicao_id"], x["remetente"]) for x in r.json()["novas"]] == [(mid, "fiscal@orgao-a.exemplo.com.br")]
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}            # de novo: nada duplica
    lista = cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()
    assert len(lista) == 1
    x = lista[0]
    assert (x["remetente"], x["remetente_nome"], x["recebida_em"], x["assunto"], x["anexos"]) == \
        ("fiscal@orgao-a.exemplo.com.br", "Fiscal do contrato", "2026-11-10T14:00:00Z", "RES: medição", ["parecer.pdf"])
    assert len(x["trecho"]) == 500 and x["trecho"].startswith("Recebido.\n\nxxx")   # so' o trecho inicial, com as quebras
    assert _linha("SELECT COUNT(*) AS n FROM medicao_respostas_orgao")["n"] == 1    # a outra conversa nao entrou
    assert _linha("SELECT COUNT(*) AS n FROM audit_log WHERE acao='medicao.resposta_orgao' AND entidade_id=?",
                  str(mid))["n"] == 1


def test_resposta_aparece_so_com_o_que_a_pessoa_escreveu(api, tmp_path):
    """#1016: imagem da assinatura, endereco repetido e o e-mail citado saem; as quebras de linha ficam. O trecho
    gravado antes da limpeza tambem sai limpo na leitura, sem regravar o banco."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, texto=(
        "Bom dia,\r\n\r\nFavor enviar a certidão municipal.\r\n\r\n[https://exemplo.invalid/mail-sig/a.png]\r\n"
        "Fiscal fiscal@orgao-a.exemplo.com.br<mailto:fiscal@orgao-a.exemplo.com.br>\r\n\r\n"
        "De: Pessoa da Lotufo\r\nEnviado: terça-feira, 9 de dezembro de 2026 10:15\r\nSegue a planilha."))
    assert cl.post("/api/correio/respostas/ler").status_code == 200
    esperado = "Bom dia,\n\nFavor enviar a certidão municipal.\n\nFiscal fiscal@orgao-a.exemplo.com.br"
    assert [x["trecho"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()] == [esperado]
    assert _linha("SELECT trecho FROM medicao_respostas_orgao")["trecho"] == esperado
    antigo = ("Bom dia, Favor enviar. [https://exemplo.invalid/mail-sig/a.png] Fiscal x@orgao-a.exemplo.com.br<mailto:"
              "x@orgao-a.exemplo.com.br> Em ter., 9 de dez. de 2026 às 10:15, Pessoa escreveu: Segue a planilha.")
    c = db.get_conn()
    try:
        c.execute("UPDATE medicao_respostas_orgao SET trecho=?", (antigo,))
        c.commit()
    finally:
        c.close()
    assert [x["trecho"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()] == \
        ["Bom dia, Favor enviar. Fiscal x@orgao-a.exemplo.com.br"]
    assert _linha("SELECT trecho FROM medicao_respostas_orgao")["trecho"] == antigo         # o banco nao muda


def test_respostas_vem_da_mais_nova_para_a_mais_antiga(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, nome="001", recebida_em="2026-11-10T14:00:00Z", assunto="primeira")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-11T09:00:00Z", assunto="segunda")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 2
    assert [x["assunto"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()] == ["segunda", "primeira"]


def test_graph_fora_do_ar_na_leitura_responde_vazio_e_nao_insiste(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    _enviada(cl, cid)
    _enviada(cl, cid, numero=2)
    tentativas = []

    def sem_rede(self, conversa_id):
        tentativas.append(conversa_id)
        raise correio.graph.ErroGraph("Graph inacessível (TimeoutError)")
    monkeypatch.setattr(correio.CorreioSimulado, "mensagens_da_conversa", sem_rede)
    r = cl.post("/api/correio/respostas/ler")
    assert r.status_code == 200 and r.json() == {"novas": []}
    assert len(tentativas) == 1


def test_medicao_fechada_ou_envio_de_outra_pessoa_nao_e_lido(api, tmp_path):
    from app import auth
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (mid,)); c.commit()
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}
    # medicao aberta de novo, mas o envio e' de outra pessoa: quem esta' logado nao le a conversa dela
    outra = auth.criar_usuario(c, "Engenheira da obra", "engenheira@lotufo.com", "senha-forte-123", "engenharia")
    c.execute("UPDATE medicoes SET estado='planilha_enviada' WHERE id=?", (mid,))
    c.execute("UPDATE envios SET usuario_id=? WHERE id=?", (outra, eid))
    c.commit(); c.close()
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}
    assert _linha("SELECT COUNT(*) AS n FROM medicao_respostas_orgao")["n"] == 0


# --- aviso de resposta nao vista por quem enviou (issue #654) -------------------------------------------------

def _entrar(cl, email, senha="senha-forte-123"):
    r = cl.post("/api/auth/login", json={"email": email, "senha": senha})
    assert r.status_code == 200, r.text
    cl.cookies.set("sessao", r.cookies.get("sessao") or cl.cookies.get("sessao"))
    cl.headers["X-CSRF-Token"] = r.json()["csrf"]


def test_resposta_fica_nao_vista_para_quem_enviou_ate_ela_marcar(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    assert cl.get("/api/correio/respostas/nao-vistas").json() == []
    _resposta_simulada(tmp_path, conversa, nome="001", recebida_em="2026-11-10T14:00:00Z")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-11T09:00:00Z")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 2
    ids = [r["id"] for r in db.get_conn().execute("SELECT id FROM medicao_respostas_orgao ORDER BY id")]
    # uma linha por medicao (duas respostas da mesma conversa nao viram dois avisos), com o que o aviso escreve
    esperado = [{"medicao_id": mid, "contrato_id": cid, "orgao": "SINFRA", "obra": "Obra SINFRA", "obra_numero": None, "numero": 1,
                 "tipo": "execucao", "respostas": 2, "ate": ids[1], "ids": ids, "recebida_em": "2026-11-11T09:00:00Z",
                 "grupo": "resposta", "nao_entregue": False, "quem": "Fiscal do contrato",
                 "faturamento": False}]                    # #996: a resposta ao espelho leva ao passo Notas
    assert cl.get("/api/correio/respostas/nao-vistas").json() == esperado
    # a leitura seguinte nao traz nada novo, e a resposta continua nao vista (o aviso nao depende de `novas`)
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}
    assert cl.get("/api/correio/respostas/nao-vistas").json() == esperado
    # `ate`: so' o que a tela mostrou e' marcado; a resposta que chegou depois continua avisando
    r = cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": ids[0]})
    assert r.status_code == 200 and r.json() == {"marcadas": 1}
    assert [(x["respostas"], x["ate"]) for x in cl.get("/api/correio/respostas/nao-vistas").json()] == [(1, ids[1])]
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": ids[1]}).json() == {"marcadas": 1}
    assert cl.get("/api/correio/respostas/nao-vistas").json() == []
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": ids[1]}).json() == {"marcadas": 0}
    assert len(cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()) == 2      # a pagina da medicao continua mostrando


def test_resposta_avisa_todos_que_operam_e_o_visto_e_de_cada_um(api, tmp_path):
    """#957 (P26): a resposta aparece para todos que operam medicoes, nao so' para quem enviou; cada um marca a sua."""
    from app import auth
    cl, cid, _ = api
    c = db.get_conn()
    auth.criar_usuario(c, "Engenheira da obra", "engenheira@lotufo.com", "senha-forte-123", "engenharia")
    c.execute("UPDATE usuarios SET criado_em='2026-01-01 00:00:00'")
    c.commit(); c.close()
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa)
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    ate = _linha("SELECT MAX(id) AS n FROM medicao_respostas_orgao")["n"]
    _entrar(cl, "engenheira@lotufo.com")
    assert [x["medicao_id"] for x in cl.get("/api/correio/respostas/nao-vistas").json()] == [mid]
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": ate}).json() == {"marcadas": 1}
    assert cl.get("/api/correio/respostas/nao-vistas").json() == []
    assert len(cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()) == 1      # a resposta continua na medicao
    _entrar(cl, "admin@lotufo.com")       # quem enviou ainda nao viu: o visto da outra pessoa nao vale para ela
    assert [x["medicao_id"] for x in cl.get("/api/correio/respostas/nao-vistas").json()] == [mid]


def test_pessoa_cadastrada_depois_da_resposta_nao_recebe_o_aviso(api, tmp_path):
    from app import auth
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa)
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    c = db.get_conn()
    auth.criar_usuario(c, "Engenheira da obra", "engenheira@lotufo.com", "senha-forte-123", "engenharia")
    c.execute("UPDATE usuarios SET criado_em=datetime('now', '+1 minute') WHERE email='engenheira@lotufo.com'")
    c.commit(); c.close()
    _entrar(cl, "engenheira@lotufo.com")
    assert cl.get("/api/correio/respostas/nao-vistas").json() == []
    assert len(cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()) == 1      # ela ve a resposta na pagina da medicao


def test_nao_vistas_da_mais_nova_para_a_mais_antiga_entre_medicoes(api, tmp_path):
    cl, cid, _ = api
    m1, _, c1 = _enviada(cl, cid)
    m2, _, c2 = _enviada(cl, cid, numero=2)
    _resposta_simulada(tmp_path, c1, recebida_em="2026-11-11T09:00:00Z")
    _resposta_simulada(tmp_path, c2, recebida_em="2026-11-10T14:00:00Z")
    cl.post("/api/correio/respostas/ler")
    assert [x["medicao_id"] for x in cl.get("/api/correio/respostas/nao-vistas").json()] == [m1, m2]


# --- protocolo do SIGA achado na resposta do orgao (issue #667) ----------------------------------------------

MODELO_SIGA = "https://siga.exemplo.com.br/acompanhar?n={codigo}"
LINK_SIGA = "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234"


@pytest.fixture
def com_siga(monkeypatch):
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", MODELO_SIGA)


def _processos(cl):
    return cl.get("/api/siga").json()["processos"]


def test_resposta_com_o_link_do_siga_cria_o_processo_ligado_a_medicao(api, tmp_path, com_siga):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    # o link vem DEPOIS dos 500 caracteres do trecho: a busca e' no corpo inteiro, que nao e' gravado
    _resposta_simulada(tmp_path, conversa, texto="Prezados, " + "a" * 700 + f"\nAcompanhe em: {LINK_SIGA}.\nAtt.")
    (nova,) = cl.post("/api/correio/respostas/ler").json()["novas"]
    (p,) = _processos(cl)
    assert (p["codigo"], p["link"], p["categoria"], p["contrato_id"], p["medicao_id"], p["protocolo_id"]) == \
        ("AbCdEf1234", LINK_SIGA, "medicoes", cid, mid, None)
    assert nova["siga_processo_id"] == p["id"]
    (x,) = cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()
    assert x["siga_processo_id"] == p["id"] and LINK_SIGA not in x["trecho"] and len(x["trecho"]) == 500
    # a mesma resposta lida de novo nao cria outro processo
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}
    assert len(_processos(cl)) == 1


def test_resposta_sem_link_do_siga_nao_cria_processo(api, tmp_path, com_siga):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, texto="Veja https://outro.exemplo.com.br/acompanhar?n=AbCdEf1234 e o "
                       "código AbCdEf1234; https://siga.exemplo.com.br/acompanhar sem o código.")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    assert _processos(cl) == []
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["siga_processo_id"] is None


def test_link_de_processo_ligado_a_outra_medicao_nao_cria_e_a_resposta_entra(api, tmp_path, com_siga):
    cl, cid, _ = api
    outra, _, _ = _enviada(cl, cid, numero=1)
    assert cl.post(f"/api/siga/medicoes/{outra}/link", json={"link": LINK_SIGA}).status_code == 200
    mid, _, conversa = _enviada(cl, cid, numero=2)
    _resposta_simulada(tmp_path, conversa, texto=f"Protocolo: {LINK_SIGA}")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    (p,) = _processos(cl)
    assert p["medicao_id"] == outra
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["siga_processo_id"] is None


def test_processo_ja_acompanhado_sem_medicao_e_ligado_sem_duplicar(api, tmp_path, com_siga):
    cl, cid, _ = api
    r = cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, "categoria": "outros", "complemento": "Avulso"})
    assert r.status_code in (200, 201), r.text
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, texto=f"Protocolo: {LINK_SIGA}")
    cl.post("/api/correio/respostas/ler")
    (p,) = _processos(cl)
    assert (p["medicao_id"], p["categoria"]) == (mid, "medicoes")
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["siga_processo_id"] == p["id"]


def test_link_repetido_em_outra_resposta_nao_marca_de_novo_nem_troca_o_processo_da_medicao(api, tmp_path, com_siga):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, texto=f"Protocolo: {LINK_SIGA}", assunto="primeira")
    cl.post("/api/correio/respostas/ler")
    # a pessoa corrige o processo da medicao por outro link; a resposta seguinte cita o texto antigo, com o 1o link
    outro = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654")
    assert cl.post(f"/api/siga/medicoes/{mid}/link", json={"link": outro}).status_code == 200
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-11T09:00:00Z", assunto="segunda",
                       texto=f"Ciente.\n> Protocolo: {LINK_SIGA}")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    ligado = [p["codigo"] for p in _processos(cl) if p["medicao_id"] == mid]
    assert ligado == ["ZyXw987654"]                             # o que a pessoa gravou continua valendo
    segunda, primeira = cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()
    assert primeira["siga_processo_id"] is not None and segunda["siga_processo_id"] is None


def _codigos_da_medicao(cl, mid):
    return [p["codigo"] for p in _processos(cl) if p["medicao_id"] == mid]


def test_link_corrigido_noutra_leitura_nao_troca_sozinho_e_a_medicao_diz_ate_alguem_decidir(api, tmp_path, com_siga):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    da_medicao = lambda: next(m for m in cl.get(f"/api/contratos/{cid}/medicoes").json() if m["id"] == mid)["siga_outro_link"]
    codigo = lambda: [p["codigo"] for p in _processos(cl) if p["medicao_id"] == mid]
    ler = lambda: cl.post("/api/correio/respostas/ler").json()["novas"]
    _resposta_simulada(tmp_path, conversa, texto=f"Acompanhe em {LINK_SIGA}")
    ler()
    assert codigo() == ["AbCdEf1234"] and da_medicao() is None
    certo = LINK_SIGA.replace("AbCdEf1234", "ZzYyXx9876")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-11T09:00:00Z", texto=f"Desconsiderar, o certo é {certo}")
    (nova,) = ler()
    assert codigo() == ["AbCdEf1234"]                                       # o e-mail nao troca o processo
    assert da_medicao() == {"link": certo, "em": "2026-11-11T09:00:00Z", "resposta_id": nova["id"]}
    # a pessoa fica com o de agora: o aviso sai; outro link do orgao volta a avisar, e trocar por ele tambem o tira
    url = f"/api/medicoes/{mid}/siga-link-mantido"
    assert cl.post(url, json={"link": LINK_SIGA}).status_code == 422
    assert cl.post(url, json={"link": certo}).status_code == 200 and da_medicao() is None
    outro = LINK_SIGA.replace("AbCdEf1234", "QqWwEe5555")
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-12T09:00:00Z", texto=f"Agora sim: {outro}")
    ler()
    assert da_medicao()["link"] == outro
    assert cl.post(f"/api/siga/medicoes/{mid}/link", json={"link": outro}).status_code == 200
    assert codigo() == ["QqWwEe5555"] and da_medicao() is None


@pytest.mark.parametrize("juntas", [False, True])
@pytest.mark.parametrize("de", ["colega@lotufo.com", "financeiro@beta.exemplo.com.br"])
def test_link_citado_por_quem_nao_e_do_orgao_nao_se_oferece_no_lugar(api, tmp_path, com_siga, de, juntas):
    """O colega, ou a consorciada, cita o processo de outra obra: a medicao nao diz que o orgao mandou outro link, nem o liga
    no lugar do que o orgao mandou, lidas as duas mensagens juntas ou separadas. O que o orgao corrigir na mesma leitura avisa."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    outro = lambda: next(m for m in cl.get(f"/api/contratos/{cid}/medicoes").json() if m["id"] == mid)["siga_outro_link"]
    ler = lambda: cl.post("/api/correio/respostas/ler")
    de_outra, certo = LINK_SIGA.replace("AbCdEf1234", "ZzYyXx9876"), LINK_SIGA.replace("AbCdEf1234", "QqWwEe5555")
    _resposta_simulada(tmp_path, conversa, texto=f"Acompanhe em {LINK_SIGA}")
    if not juntas:
        ler()
    _resposta_simulada(tmp_path, conversa, nome="002", de=de, recebida_em="2026-11-11T09:00:00Z", texto=f"O da outra obra é {de_outra}")
    ler()
    assert _codigos_da_medicao(cl, mid) == ["AbCdEf1234"] and outro() is None
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-12T09:00:00Z", texto=f"Desconsiderar, o certo é {certo}")
    _resposta_simulada(tmp_path, conversa, nome="004", de=de, recebida_em="2026-11-12T10:00:00Z", texto=f"E o de outra: {de_outra.replace('Zz', 'Tt')}")
    ler()
    assert _codigos_da_medicao(cl, mid) == ["AbCdEf1234"] and outro()["link"] == certo


def test_link_do_siga_corrigido_pelo_orgao_na_mesma_leitura_vale_o_corrigido(api, tmp_path, com_siga):
    """Duas mensagens lidas juntas: vale o link da mais nova que traz um link novo. A que so' cita um link ja' escrito
    antes (a citacao embaixo de "Ciente", ou a resposta da propria empresa) nao o traz de volta."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    certo = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654")
    _resposta_simulada(tmp_path, conversa, nome="001", recebida_em="2026-11-10T14:10:00Z", assunto="terceira",
                       texto=f"Ciente.\n> Protocolo: {LINK_SIGA}")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-10T14:05:00Z", assunto="segunda",
                       texto=f"Desconsiderar {LINK_SIGA}, o protocolo certo é {certo}")
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-10T14:00:00Z", assunto="primeira",
                       texto=f"Protocolo: {LINK_SIGA}")
    _resposta_simulada(tmp_path, conversa, nome="004", recebida_em="2026-11-10T14:20:00Z", de="admin@lotufo.com",
                       texto=f"Obrigado.\n> Protocolo: {LINK_SIGA}")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 3
    assert _codigos_da_medicao(cl, mid) == ["ZyXw987654"]
    com_selo = [x["assunto"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json() if x["siga_processo_id"]]
    assert com_selo == ["segunda"]


@pytest.mark.parametrize("como", ["os anexos da correcao falharam", "a tela leu no meio"])
def test_link_corrigido_vale_mesmo_com_a_primeira_mensagem_ja_gravada(api, tmp_path, com_siga, monkeypatch, como):
    """A mensagem do link errado entrou por uma leitura, a correcao por outra, e a terceira so' cita o errado: ele nao volta."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    certo = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654")
    textos = [f"Protocolo: {LINK_SIGA}", f"Desconsiderar o anterior, o certo é {certo}", f"Ciente.\n> Protocolo: {LINK_SIGA}"]

    def escrever(n):
        _resposta_simulada(tmp_path, conversa, nome=f"00{n}", recebida_em=f"2026-11-10T14:0{n}:00Z", texto=textos[n - 1])
    for n in (1, 2) if como == "os anexos da correcao falharam" else (1, 2, 3):
        escrever(n)
    original, feito = correio.CorreioSimulado.anexos_da_mensagem, []

    def anexos(self, msg):
        if msg["id"].endswith("-002@simulado>") and not feito:
            feito.append(1)
            if como == "a tela leu no meio":
                cl.post("/api/correio/respostas/ler")
            else:
                raise graph.ErroGraph("recusado", 503)
        return original(self, msg)
    monkeypatch.setattr(correio.CorreioSimulado, "anexos_da_mensagem", anexos)
    cl.post("/api/correio/respostas/ler")
    escrever(3)
    cl.post("/api/correio/respostas/ler")
    assert feito and len(cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()) == 3
    assert _codigos_da_medicao(cl, mid) == ["ZyXw987654"]


def test_link_corrigido_que_e_de_outra_medicao_deixa_valer_o_anterior(api, tmp_path, com_siga):
    cl, cid, _ = api
    outra = _planilha(cl, cid, numero=2)
    de_outra = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654")
    assert cl.post(f"/api/siga/medicoes/{outra}/link", json={"link": de_outra}).status_code == 200
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, nome="001", recebida_em="2026-11-10T14:05:00Z", texto=f"A outra está em {de_outra}")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-10T14:00:00Z", texto=f"Protocolo: {LINK_SIGA}")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 2
    assert _codigos_da_medicao(cl, mid) == ["AbCdEf1234"] and _codigos_da_medicao(cl, outra) == ["ZyXw987654"]


@pytest.mark.parametrize("citando_a_conversa", [False, True])
def test_link_que_nao_pode_ser_ligado_da_primeira_vez_entra_quando_o_orgao_o_manda_de_novo(api, tmp_path, com_siga,
                                                                                         citando_a_conversa):
    """O link estava colado por engano em outra medicao. A pessoa conserta a outra e o orgao manda o mesmo link de novo: a
    medicao, ainda sem processo, fica com ele. Com a conversa inteira citada, vale o que o orgao escreveu por ultimo."""
    cl, cid, _ = api
    outra = _planilha(cl, cid, numero=1)
    mid, _, conversa = _enviada(cl, cid, numero=2)
    certo, da_outra = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654"), LINK_SIGA.replace("AbCdEf1234", "QqWw112233")
    assert cl.post(f"/api/siga/medicoes/{outra}/link", json={"link": certo}).status_code == 200
    velho = _planilha(cl, cid, numero=3)
    assert cl.post(f"/api/siga/medicoes/{velho}/link", json={"link": LINK_SIGA}).status_code == 200
    _resposta_simulada(tmp_path, conversa, nome="001", recebida_em="2026-11-10T14:00:00Z", texto=f"Protocolo: {LINK_SIGA}")
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-10T15:00:00Z",
                       texto=f"Desconsiderar o anterior, o certo é {certo}")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 2
    assert _codigos_da_medicao(cl, mid) == []                       # os dois eram de outras medicoes
    for m, novo in ((outra, da_outra), (velho, LINK_SIGA.replace("AbCdEf1234", "RrTt445566"))):
        assert cl.post(f"/api/siga/medicoes/{m}/link", json={"link": novo}).status_code == 200
    texto = f"Segue novamente o protocolo: {certo}" if not citando_a_conversa else f"Reitero.\n> Protocolo: {LINK_SIGA}\n> O certo é {certo}"
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-12T14:00:00Z", assunto="de novo", texto=texto)
    cl.post("/api/correio/respostas/ler")
    assert _codigos_da_medicao(cl, mid) == ["ZyXw987654"]
    assert [x["assunto"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json() if x["siga_processo_id"]] == ["de novo"]
    # com o processo ligado, a mensagem que cita o link velho nao o traz de volta
    _resposta_simulada(tmp_path, conversa, nome="004", recebida_em="2026-11-13T14:00:00Z", texto=f"Ciente.\n> {LINK_SIGA}")
    cl.post("/api/correio/respostas/ler")
    assert _codigos_da_medicao(cl, mid) == ["ZyXw987654"]


# --- pagina da medicao (04/12/2026): oficio, "Processo ou link do SIGA" e o desfazer do envio por fora ------------

def _fora(cl, mid, **extra):
    return cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo",
                   data={"enviado_em": "2026-08-03", "meio": "E-mail ao protocolo", **extra})


def _desfazer(cl, mid):
    return cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer")


def _acoes(mid) -> list[str]:
    c = db.get_conn()
    try:
        return [r[0] for r in c.execute("SELECT acao FROM audit_log WHERE entidade='medicao' AND entidade_id=? "
                                        "ORDER BY id", (str(mid),))]
    finally:
        c.close()


def test_envio_por_fora_grava_o_oficio_e_a_tela_le_na_lista_de_envios(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    r = _fora(cl, mid, numero_oficio="301", numero_protocolo="SINFRA-PRO-2026/00001")
    assert r.status_code == 201, r.text
    [e] = _medicao(cl, mid)["envio_planilha"]["envios"]
    assert (e["origem"], e["numero_oficio"], e["numero_protocolo"], e["link_siga"]) == \
        ("externo", "CT-301-LT-2026", "SINFRA-PRO-2026/00001", None)
    assert e["registrado_em"].endswith("+00:00")
    # o nº do processo continua virando o nº do SIGA da planilha/carta
    assert _medicao(cl, mid)["planilha_siga"]["numero"] == "SINFRA-PRO-2026/00001"
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao=? AND entidade_id=?",
                           medicao_planilhas.ENVIO, str(mid))["depois"])
    assert ev["numero_oficio"] == "CT-301-LT-2026"
    assert "ofício CT-301-LT-2026" in " ".join(x["texto"] for x in _medicao(cl, mid)["edicoes_valor"])


def test_envio_por_fora_com_o_link_do_siga_liga_o_processo_a_medicao(api, com_siga):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid, numero_protocolo="  " + LINK_SIGA + " ").status_code == 201
    [e] = _medicao(cl, mid)["envio_planilha"]["envios"]
    assert (e["numero_protocolo"], e["link_siga"]) == (None, LINK_SIGA)
    assert _medicao(cl, mid)["planilha_siga"] is None            # o link nao e' o nº do SIGA
    (p,) = _processos(cl)
    assert (p["codigo"], p["medicao_id"], p["categoria"]) == ("AbCdEf1234", mid, "medicoes")


def test_envio_por_fora_recusa_link_invalido_e_numero_longo(api, com_siga):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    r = _fora(cl, mid, numero_protocolo="https://outro.exemplo.com.br/acompanhar?n=AbCdEf1234")
    assert r.status_code == 422 and "Link do SIGA inválido" in r.json()["detail"]
    r = _fora(cl, mid, numero_protocolo="9" * 101)
    assert r.status_code == 422 and "Número do processo longo demais" in r.json()["detail"]
    r = _fora(cl, mid, numero_protocolo="https://siga.exemplo.com.br/acompanhar?n=" + "a" * 300)
    assert r.status_code == 422
    r = _fora(cl, mid, numero_oficio="sem número")
    assert r.status_code == 422 and "número do ofício" in r.json()["detail"]
    assert _medicao(cl, mid)["estado"] == "planilha_gerada"


def test_desfazer_o_envio_por_fora_volta_a_planilha_gerada_e_solta_o_pedido(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid, reajuste_valor="500,00")
    rid = _linha("SELECT id FROM medicoes WHERE contrato_id=? AND numero=1 AND tipo='reajuste'", cid)["id"]
    assert _fora(cl, mid, numero_protocolo="SINFRA-PRO-2026/00001", numero_oficio="301").status_code == 201
    assert _valor(cl, mid, "1,01").status_code == 422 and _valor(cl, rid, "700,00").status_code == 422
    r = _desfazer(cl, mid)
    assert r.status_code == 200 and r.json() == {"ok": True}, r.text
    d = _medicao(cl, mid)
    assert (d["estado"], d["planilha_enviada_em"], d["planilha_envio_origem"]) == ("planilha_gerada", None, None)
    assert d["envio_planilha"]["envios"] == [] and d["planilha_siga"] is None
    assert not any("enviada por fora" in x["texto"] for x in d["edicoes_valor"])
    assert _medicao(cl, rid)["planilha_enviada_em"] is None
    # o pedido solto: corrige de novo (a execucao pela revisao da planilha/carta; o reajuste a mao)
    assert _valor(cl, rid, "700,00").status_code == 200
    # nada se apaga da auditoria: o envio fica e o desfazer e' um evento novo, com o antes completo
    acoes = _acoes(mid)
    assert medicao_planilhas.ENVIO in acoes and acoes.count(medicao_planilhas.ENVIO_DESFEITO) == 1
    ev = _linha("SELECT antes, depois FROM audit_log WHERE acao=?", medicao_planilhas.ENVIO_DESFEITO)
    antes, depois = json.loads(ev["antes"]), json.loads(ev["depois"])
    assert antes["estado"] == "planilha_enviada" and antes["envio"]["numero_oficio"] == "CT-301-LT-2026"
    assert (depois["estado"], depois["reajuste_descongelado_id"], depois["numero_siga_desfeito"]) == \
        ("planilha_gerada", rid, "SINFRA-PRO-2026/00001")
    # o envio volta a ser registrado como se fosse o primeiro
    assert _fora(cl, mid).status_code == 201 and _medicao(cl, mid)["estado"] == "planilha_enviada"


def test_desfazer_o_envio_com_link_tira_o_processo_que_o_link_criou(api, com_siga):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid, numero_protocolo=LINK_SIGA).status_code == 201
    assert len(_processos(cl)) == 1
    assert _desfazer(cl, mid).status_code == 200
    assert _processos(cl) == [] and _medicao(cl, mid)["estado"] == "planilha_gerada"


def test_desfazer_duas_vezes_recusa(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid).status_code == 201
    assert _desfazer(cl, mid).status_code == 200
    r = _desfazer(cl, mid)
    assert r.status_code == 409 and "já foi desfeito" in r.json()["detail"]
    r = _desfazer(cl, _planilha(cl, cid, numero=2))
    assert r.status_code == 422 and "não tem envio por fora" in r.json()["detail"]


def test_desfazer_depois_de_60_segundos_recusa(api, monkeypatch):
    import datetime
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid).status_code == 201
    agora = tempo.agora_utc()
    monkeypatch.setattr(tempo, "agora_utc", lambda: agora + datetime.timedelta(seconds=62))
    r = _desfazer(cl, mid)
    assert r.status_code == 409 and "prazo para desfazer passou" in r.json()["detail"]
    assert _medicao(cl, mid)["estado"] == "planilha_enviada"


def test_desfazer_so_quem_registrou_ou_o_administrador(api):
    from app import auth
    from tests.test_api_medicoes import _entrar
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    c = db.get_conn()
    auth.criar_usuario(c, "Eng", "eng@lotufo.com", "senha-forte-123", "engenharia")
    auth.criar_usuario(c, "Eng 2", "eng2@lotufo.com", "senha-forte-123", "engenharia")
    c.close()
    _entrar(cl, "eng@lotufo.com")
    assert _fora(cl, mid).status_code == 201
    _entrar(cl, "eng2@lotufo.com")
    r = _desfazer(cl, mid)
    assert r.status_code == 403 and "Só quem registrou" in r.json()["detail"]
    assert _medicao(cl, mid)["estado"] == "planilha_enviada"
    _entrar(cl, "admin@lotufo.com")                       # o administrador desfaz o de outra pessoa
    assert _desfazer(cl, mid).status_code == 200


EML_FORA = (b"From: Engenharia <engenharia@exemplo.com.br>\r\nTo: protocolo@orgao-a.exemplo.com.br\r\n"
            b"Date: Mon, 03 Aug 2026 10:00:00 -0400\r\nSubject: Planilha da 1a medicao\r\n\r\ncorpo")


def _fora_com_eml(cl, mid, eml=EML_FORA):
    return cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo",
                   data={"enviado_em": "2026-08-03", "meio": "E-mail ao protocolo"},
                   files={"eml": ("envio.eml", eml, "message/rfc822")})


def _evidencias_de(mid) -> list[str]:
    c = db.get_conn()
    try:
        return [r[0] for r in c.execute("SELECT arquivo FROM medicao_documentos WHERE medicao_id=? "
                                        "AND tipo_doc='evidencia_orgao'", (mid,))]
    finally:
        c.close()


def test_desfazer_o_envio_tira_a_evidencia_eml_que_o_registro_gravou(api):
    from app import arquivos
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora_com_eml(cl, mid).status_code == 201
    [rel] = _evidencias_de(mid)
    assert arquivos.caminho_seguro(rel).exists()
    assert _desfazer(cl, mid).status_code == 200
    assert _evidencias_de(mid) == [] and not arquivos.caminho_seguro(rel).exists()
    ev = _linha("SELECT depois FROM audit_log WHERE acao=?", medicao_planilhas.ENVIO_DESFEITO)
    assert json.loads(ev["depois"])["eml_desfeito"] == rel


def test_desfazer_o_envio_deixa_o_eml_que_outra_medicao_cita(api):
    # o mesmo .eml (mesmo sha) ja' gravado por outra medicao: o desfazer tira so' a linha desta; o arquivo fica
    from app import arquivos
    cl, cid, _ = api
    primeira, segunda = _planilha(cl, cid), _planilha(cl, cid, numero=2)
    assert _fora_com_eml(cl, primeira).status_code == 201
    [rel] = _evidencias_de(primeira)
    assert _fora_com_eml(cl, segunda).status_code == 201
    assert _desfazer(cl, segunda).status_code == 200
    assert _evidencias_de(segunda) == [] and _evidencias_de(primeira) == [rel]
    assert arquivos.caminho_seguro(rel).exists()


def test_desfazer_o_envio_deixa_o_eml_que_o_envio_dos_assinados_cita(api):
    # o envio por fora dos assinados (`assinados_envio`) grava o .eml na mesma pasta, pelo mesmo sha: a linha dele
    # tambem guarda o arquivo
    from app import arquivos
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora_com_eml(cl, mid).status_code == 201
    [rel] = _evidencias_de(mid)
    c = db.get_conn()
    try:
        c.execute("INSERT INTO medicao_assinados_envios (medicao_id, origem, assinado_em, arquivo, sha256, nome, eml) "
                  "VALUES (?, 'externo', '2026-08-04', 'assinados/x.pdf', 'x', 'x.pdf', ?)", (mid, rel))
        c.commit()
    finally:
        c.close()
    assert _desfazer(cl, mid).status_code == 200
    assert _evidencias_de(mid) == [] and arquivos.caminho_seguro(rel).exists()


def test_desfazer_recebe_o_id_do_envio_e_recusa_outro(api):
    # dois envios reais (o da 1a versao e o da revisao): o Desfazer da tela do primeiro chega depois do segundo e recusa
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    r = _fora(cl, mid)
    assert r.status_code == 201
    primeiro = r.json()["envio_auditoria_id"]
    assert _linha("SELECT acao FROM audit_log WHERE id=?", primeiro)["acao"] == medicao_planilhas.ENVIO
    _revisar(cl, mid, "12.000,00")
    r = _fora(cl, mid)
    assert r.status_code == 201, r.text
    segundo = r.json()["envio_auditoria_id"]
    assert segundo > primeiro
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer", json={"envio_auditoria_id": primeiro})
    assert r.status_code == 409 and "Outro envio da planilha/carta" in r.json()["detail"]
    assert _acoes(mid).count(medicao_planilhas.ENVIO_DESFEITO) == 0
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo/desfazer", json={"envio_auditoria_id": segundo})
    assert r.status_code == 200, r.text
    assert _acoes(mid).count(medicao_planilhas.ENVIO_DESFEITO) == 1


def test_dois_desfazer_simultaneos_dao_um_200_e_um_409(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid).status_code == 201
    largada, respostas = threading.Barrier(2), []

    def dispara():
        largada.wait()
        respostas.append(_desfazer(cl, mid))

    ts = [threading.Thread(target=dispara) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert _acoes(mid).count(medicao_planilhas.ENVIO_DESFEITO) == 1
    assert _medicao(cl, mid)["estado"] == "planilha_gerada"


def test_desfazer_recusa_quando_algo_aconteceu_depois_do_envio(api):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    assert _fora(cl, mid, numero_protocolo="SINFRA-PRO-2026/00001").status_code == 201
    # o nº do SIGA corrigido depois do envio e' um evento que depende dele
    assert cl.post(f"/api/medicoes/{mid}/planilhas/numero-siga", json={"numero": "SINFRA-PRO-2026/00002"}).status_code == 200
    r = _desfazer(cl, mid)
    assert r.status_code == 409 and "Algo aconteceu" in r.json()["detail"]
    assert _medicao(cl, mid)["estado"] == "planilha_enviada"


def test_versao_sem_carta_nao_envia(api):
    """#953 (Q8): a obra de familia com envio que tirou o passo "Planilha e carta" registra a planilha sem carta; o
    envio pela API recusa em vez de quebrar com a versao sem arquivo."""
    cl, cid, _ = api
    c = db.get_conn()
    cadastro_aplicar.aplicar(c, 1, _cadastro(passos_medicao=["espelhos", "notas", "pagamento"]))
    c.commit(); c.close()
    arquivos = _arquivos_planilha("sem carta")
    r = cl.post(f"/api/contratos/{cid}/planilhas", files={"planilha": arquivos["planilha"]},
                data={"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
                      "periodo_fim": "2026-07-31", "valor": "12.345,67"})
    assert r.status_code == 201, r.text
    r = cl.post(f"/api/medicoes/{r.json()['medicao_id']}/envio-planilha/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and "não tem a carta assinada" in r.json()["detail"]


@pytest.mark.parametrize("rodape", [False, True])
def test_excel_divergente_bloqueia_previa_e_envio_mesmo_com_justificativa(api, monkeypatch, rodape):
    from tests.test_leitura_planilha_medicao import planilha, _trocar
    cl, cid, _ = api
    dados = _trocar(planilha(), "Resumo Medição", {(23, 12): 99876.54}) if rodape else planilha()
    motivo = "total da planilha" if rodape else "diferença"
    _arquivos_originais = _arquivos_planilha
    monkeypatch.setattr("tests.test_api_planilha_envio._arquivos_planilha",
                        lambda texto: {**_arquivos_originais(texto), "planilha": ("planilha.xlsx", dados, XLSX)})
    mid = _planilha(cl, cid, valor="20.693,10" if rodape else "10,01")
    assert _peca(cl, mid).status_code == 200
    url = f"/api/medicoes/{mid}/envio-planilha"
    r = cl.post(url + "/previa", json={"numero_oficio": "337"})
    assert r.status_code == 422 and motivo in r.text
    r = cl.post(url, json={"numero_oficio": "337", "para": ["orgao@exemplo.com.br"], "copia": [],
                           "assunto": "Medição", "corpo": "Documentos", "justificativa": "Pendências conferidas",
                           "anexos_previa": [], "pendencias_previa": []})
    assert r.status_code == 422 and motivo in r.text
    assert _linha("SELECT count(*) AS n FROM envios")["n"] == 0


def _devolucao(cl, cid, tmp_path, *, de="postmaster@exemplo.com.br", texto=None, copia=None, data=None,
                revisao=False):
    mid, pv = _pronta(cl, cid, valor="987,65", reajuste_valor="123,45")
    url = f"/api/medicoes/{mid}/envio-planilha"
    corpo = _corpo(pv, para=["destino@exemplo.com.br"], copia=copia or [])
    r = cl.post(url, json=corpo)
    assert r.status_code == 200, r.text
    eid = r.json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    if revisao:
        _revisar(cl, mid, "1.010,50")
    _resposta_simulada(tmp_path, conv["conversa_id"], de=de, recebida_em=data or conv["enviado_em"] + "Z",
                       assunto="Não entregue · CT-337", texto=texto or "Erro 550 5.1.1. destino@exemplo.com.br")
    leitura = cl.post("/api/correio/respostas/ler")
    assert leitura.status_code == 200 and len(leitura.json()["novas"]) == 1
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}
    return mid, url, corpo, eid


def test_entrega_recusada_reabre_para_corrigir_e_reenviar_uma_unica_vez(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    mid, url, antigo, eid = _devolucao(cl, cid, tmp_path)
    ajuste = "SELECT planilha_enviada_em FROM medicoes WHERE contrato_id=? AND tipo='reajuste'"
    assert _linha(ajuste, cid)["planilha_enviada_em"] is None
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "planilha_gerada" and not d["planilha_enviada_em"]
    assert d["envio_planilha"]["falha_entrega"] == "destino@exemplo.com.br"
    assert d["envio_planilha"]["disponivel"]
    assert "corrigir_reenviar" in cl.get("/api/medicoes/lista").text
    assert "corrigir_reenviar" in cl.get("/api/medicoes/mes?competencia=2026-07").text
    assert cl.post(url, json=antigo).status_code == 422
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert "destino@exemplo.com.br" not in pv["para"] + pv["copia"]
    novo = _corpo(pv, para=["correto@exemplo.com.br"], copia=[])
    respostas = []

    def segundo_clique():
        t = threading.Thread(target=lambda: respostas.append(cl.post(url, json=novo)))
        t.start(); t.join()

    falso = CorreioFalso(no_meio=segundo_clique)
    monkeypatch.setattr(correio, "cliente", falso)
    assert cl.post(url, json=novo).status_code == 200
    assert [r.status_code for r in respostas] == [409] and len(falso.enviados) == 1
    assert cl.post(url, json=novo).status_code == 422
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "planilha_enviada" and not d["envio_planilha"]["falha_entrega"]
    assert _linha(ajuste, cid)["planilha_enviada_em"] == d["planilha_enviada_em"]
    textos = [e["texto"] for e in d["edicoes_valor"]]
    assert sum(t.startswith("Planilha/carta não entregue a destino@exemplo.com.br") for t in textos) == 1
    assert sum(t.startswith("Planilha/carta enviada pelo sistema") for t in textos) == 1
    anterior, atual = d["envio_planilha"]["envios"]
    assert anterior["envio_id"] == eid and anterior["nao_entregue"] and atual["envio_id"] != eid
    assert "corrigir_reenviar" not in cl.get("/api/medicoes/lista").text
    assert _linha("SELECT COUNT(*) AS n FROM envios")["n"] == 2


def test_endereco_que_devolveu_nao_volta_nos_outros_emails_da_obra(api, tmp_path):
    """O cadastro segue com o endereco que nao existe: o complemento, os documentos assinados, o oficio da obra e a
    nota sugerem o que a pessoa pos no reenvio, no lugar dele."""
    from tests.test_api_assinados_envio import _previa as _previa_assinados
    from tests.test_api_medicoes import _registrar_boletim
    velho, novo = "protocolo@orgao-a.exemplo.com.br", "protocolo.novo@orgao-a.exemplo.com.br"
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    fiscal = [x for x in pv["para"] if x != velho]
    assert velho in pv["para"] and fiscal
    url = f"/api/medicoes/{mid}/envio-planilha"
    eid = cl.post(url, json=_corpo(pv, para=[velho], copia=[])).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], de="postmaster@orgao-a.exemplo.com.br", assunto="Não entregue",
                       recebida_em=conv["enviado_em"] + "Z", texto=f"550 5.1.1 {velho}")
    assert cl.post("/api/correio/respostas/ler").status_code == 200
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert velho not in pv["para"]                  # ainda sem o endereco certo, so' sai o errado
    assert cl.post(url, json=_corpo(pv, para=[novo, *fiscal])).status_code == 200

    assert _peca(cl, mid, tipo="fotos").status_code == 200
    complemento = cl.post(url + "/complemento/previa").json()
    assert novo in complemento["para"] and velho not in complemento["para"] + complemento["copia"]
    assert _registrar_boletim(cl, mid, data=tempo.hoje_local().isoformat()).status_code == 201
    assinados = _previa_assinados(cl, mid).json()
    assert novo in assinados["para"] and velho not in assinados["para"] + assinados["copia"]
    oficio = cl.post(f"/api/contratos/{cid}/pleitos", json={
        "tipo": "prazo", "numero_oficio": "500", "dias": 90, "justificativa": "Chuvas acima da média no trecho da obra."}).json()
    oficio = cl.post(f"/api/pleitos/{oficio['id']}/previa").json()
    assert novo in oficio["para"] and velho not in oficio["para"] + oficio["copia"]

    c = db.get_conn()                               # a medicao anda ate' a nota emitida, sem nota enviada antes na obra
    rel, sha = arquivos.gravar_bytes("notas", _pdf_com_texto("NFS-e 77"), "pdf")
    c.execute("UPDATE orgaos SET regras=json_set(regras, '$.protocolo_assinados_para', json(?)) WHERE chave='sinfra'",
              (json.dumps([velho]),))               # a nota vai so' ao protocolo: o fiscal do reenvio nao entra com o novo
    c.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-08-20' WHERE id=?", (mid,))
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, tamanho) "
              "VALUES (?,'operacao','nfs','NFS 77.pdf','77',?,?,?,9)", (mid, sha, rel, sha))
    c.commit(); c.close()
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": cid, "medicao_ids": [mid]}).json()["protocolo_id"]
    assert cl.get(f"/api/notas/envio/{pid}").json()["previa"]["para"] == [novo]


@pytest.mark.parametrize("caso", [
    {"de": "fiscal@exemplo.com.br"}, {"texto": "Aviso 450 4.2.0 destino@exemplo.com.br"},
    {"texto": "Erro 550 5.1.1 outro@exemplo.com.br"}, {"copia": ["fiscal@exemplo.com.br"]},
    {"data": "2020-01-01T00:00:00Z"}, {"revisao": True},
    {"texto": "Final-Recipient: rfc822; destino@exemplo.com.br\nAction: delayed\nStatus: 4.2.0\n"
              "-----Original Message-----\n550 5.1.1 destino@exemplo.com.br"},
    {"texto": "Final-Recipient: rfc822; destino@exemplo.com.br\nStatus: 4.2.0\n550 5.1.1"},
    {"texto": "destino@exemplo.com.br\n-----Mensagem original-----\n550 5.1.1"},
    {"texto": "550 5.1.1 outro@exemplo.com.br. Corrigir para destino@exemplo.com.br."},
    {"texto": "550 5.1.1 destino@exemplo.com.br\nFinal-Recipient: rfc822; outro@exemplo.com.br"},
])
def test_resposta_sem_falha_definitiva_do_unico_destinatario_nao_reabre(api, tmp_path, caso):
    cl, cid, _ = api
    mid, url, corpo, _ = _devolucao(cl, cid, tmp_path, **caso)
    d = cl.get(f"/api/medicoes/{mid}").json()
    assert d["estado"] == "planilha_enviada" and not d["envio_planilha"]["falha_entrega"]
    if not caso.get("revisao"):
        assert cl.post(url, json=corpo).status_code == 422


def test_registro_externo_entre_previa_e_reserva_impede_o_reenvio(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    mid, url, _, _ = _devolucao(cl, cid, tmp_path)
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    conferir = planilha_envio._conferir_anexos

    def registrar_fora(*args, **kwargs):
        conferir(*args, **kwargs)
        monkeypatch.setattr(planilha_envio, "_conferir_anexos", conferir)
        assert _fora(cl, mid).status_code == 201

    monkeypatch.setattr(planilha_envio, "_conferir_anexos", registrar_fora)
    assert cl.post(url, json=_corpo(pv, para=["novo@exemplo.com.br"], copia=[])).status_code in (409, 422)
    assert _linha("SELECT COUNT(*) AS n FROM envios")["n"] == 1


@pytest.mark.parametrize("aviso_primeiro", [True, False])
def test_protocolo_na_conversa_impede_devolucao_em_qualquer_ordem(api, tmp_path, monkeypatch, aviso_primeiro):
    from app import siga
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", MODELO_SIGA)
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    url = f"/api/medicoes/{mid}/envio-planilha"
    eid = cl.post(url, json=_corpo(pv, para=["destino@exemplo.com.br"], copia=[])).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    mensagens = [{"de": "postmaster@exemplo.com.br", "assunto": "Não entregue", "texto": "550 5.1.1 destino@exemplo.com.br"},
                 {"de": "destino@exemplo.com.br", "texto": "Protocolo " + siga.link_do_processo("ABC123")}]
    for i, msg in enumerate(mensagens if aviso_primeiro else reversed(mensagens)):
        _resposta_simulada(tmp_path, conv["conversa_id"], nome=str(i), recebida_em=conv["enviado_em"] + "Z", **msg)
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 2
    assert _linha("SELECT medicao_id FROM siga_processos WHERE codigo='ABC123'")["medicao_id"] == mid
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"


def test_reenvio_abre_email_limpo_e_nao_volta_a_sugerir_destino_recusado(api, tmp_path):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    destino = pv["para"][0]
    url = f"/api/medicoes/{mid}/envio-planilha"
    eid = cl.post(url, json=_corpo(pv, para=[destino], copia=[])).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], de="postmaster@" + destino.partition("@")[2],
                       recebida_em=conv["enviado_em"] + "Z", assunto="Não entregue", texto="550 5.1.1 " + destino)
    assert cl.post("/api/correio/respostas/ler").status_code == 200
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert pv["resposta"] is None and destino not in pv["para"]
    novo = cl.post(url, json=_corpo(pv, para=["novo@exemplo.com.br"], copia=[])).json()["envio_id"]
    assert _linha("SELECT conversa_id FROM envios WHERE id=?", novo)["conversa_id"] != conv["conversa_id"]
    _, proxima = _pronta(cl, cid, numero=2)
    assert "novo@exemplo.com.br" in proxima["para"] and destino not in proxima["para"] + proxima["copia"]


def test_duas_devolucoes_recusam_os_dois_destinos_ate_corrigir(api, tmp_path):
    cl, cid, _ = api
    mid, url, original, _ = _devolucao(cl, cid, tmp_path)
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    segundo = _corpo(pv, para=["outro@exemplo.com.br"], copia=[])
    eid = cl.post(url, json=segundo).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], nome="002", de="postmaster@exemplo.com.br",
                       recebida_em=conv["enviado_em"] + "Z", assunto="Delivery Status Notification (Failure)",
                       texto="Final-Recipient: rfc822; outro@exemplo.com.br\nAction: failed\nStatus: 5.1.1")
    assert cl.post("/api/correio/respostas/ler").status_code == 200
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_gerada"
    for tentativa in [original, segundo, {**segundo, "para": ["novo@exemplo.com.br"], "cco": original["para"]}]:
        assert cl.post(url, json=tentativa).status_code == 422
    assert _linha("SELECT COUNT(*) AS n FROM envios")["n"] == 2


def test_devolucao_posterior_nao_apaga_o_recebimento_ja_registrado(api, tmp_path):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    url = f"/api/medicoes/{mid}/envio-planilha"
    eid = cl.post(url, json=_corpo(pv, para=["destino@exemplo.com.br"], copia=[])).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], de="destino@exemplo.com.br", texto="Recebido.")
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    # O simulador entrega um novo lote sem a mensagem que o sistema ja registrou.
    _resposta_simulada(tmp_path, conv["conversa_id"], nome="002", de="postmaster@exemplo.com.br",
                       recebida_em=conv["enviado_em"] + "Z", assunto="Não entregue", texto="550 5.1.1 destino@exemplo.com.br")
    (tmp_path / "sim" / "respostas" / conv["conversa_id"] / "001.json").unlink()
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    assert cl.get(f"/api/medicoes/{mid}").json()["estado"] == "planilha_enviada"


# --- o e-mail que saiu com a marca final por gravar, e o que ficou sem confirmacao --------------------------------

def test_planilha_que_saiu_sem_a_marca_final_conclui_o_registro(api, monkeypatch, tmp_path):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    marca_final_falha(monkeypatch)
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv)).status_code == 500
    s = cl.get(f"/api/medicoes/{mid}").json()["envio_planilha"]["reserva"]
    assert s["ja_saiu"].startswith("Este e-mail já saiu em ") and "conclua o registro do envio" in s["ja_saiu"]
    # os outros atos dizem que saiu, em vez de mandar esperar ou liberar
    assert _fora(cl, mid).json()["detail"] == s["ja_saiu"]
    assert concluir_o_registro(cl, s["tabela"], s["id"])["reserva_id"] == s["id"]
    d = _medicao(cl, mid)
    assert (d["estado"], d["planilha_enviada_em"], d["envio_planilha"]["reserva"]) == \
        ("planilha_enviada", tempo.hoje_local().isoformat(), None)
    [e] = d["envio_planilha"]["envios"]
    assert (e["origem"], e["numero_oficio"]) == ("sistema", "CT-337-LT-2026")
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao='medicao.planilha_envio'")["depois"])
    assert ev["versao"] == 1 and ev["pendencias"] == pv["pendencias"]
    assert len(list((tmp_path / "sim" / "enviados").glob("*.json"))) == 1


def test_registro_por_fora_encerra_a_planilha_sem_confirmacao_e_nao_se_desfaz(api):
    """Desfeito, o envio pelo sistema reabriria sem a reserva, e o e-mail pode ter saido."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    c = db.get_conn()
    pid = c.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=?", (mid,)).fetchone()[0]
    c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, envio_reservado_por) "
              "VALUES (?,?,datetime('now','-20 minutes'),1)", (mid, pid))
    c.commit(); c.close()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 409 and "se saiu, registre o envio externo" in r.json()["detail"]["mensagem"]
    r = _fora(cl, mid)
    assert r.status_code == 201 and r.json()["desfaz"] is False, r.text     # a tela nao oferece o Desfazer
    assert _linha("SELECT envio_reservado_em FROM medicao_planilha_envios") == {"envio_reservado_em": None}
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao='medicao.planilha_envio'")["depois"])
    assert ev["reserva_encerrada"]["reservado_por"] == 1
    r = _desfazer(cl, mid)
    assert r.status_code == 409 and "encerrou o envio retido" in r.json()["detail"]


def _incerta_e_revista(cl, cid, monkeypatch) -> int:
    """A 1a versao fica sem confirmacao de envio, com o reajuste do mesmo numero, e outra aba registra a revisao."""
    mid, pv = _pronta(cl, cid)
    with monkeypatch.context() as mp:
        mp.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, "x", [])))
        r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 500 and "se saiu, registre o envio externo" in r.json()["detail"]
    assert "Daqui a 15 minutos, libere o envio se ele não saiu; se saiu, registre o envio externo." in r.json()["detail"]
    # quem acha o e-mail na hora e registra le ate' quando esperar
    r = _fora(cl, mid)
    assert r.status_code == 422 and re.match(CEDO_PARA_REGISTRAR, r.json()["detail"]), r.text
    assert _medicao(cl, mid)["envio_planilha"]["reserva"]["saida"] == "por_fora"
    _revisar(cl, mid, "13.000,00")
    return mid


def test_versao_retida_com_revisao_se_encerra_como_enviada_e_a_revisao_segue_pendente(api, monkeypatch):
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    d = _medicao(cl, mid)
    assert d["valor_protocolado_centavos"] == 13_000_00
    reserva = d["envio_planilha"]["reserva"]
    assert reserva["saida"] == "encerrar"               # o registro externo seria o da versao 2, que nao saiu
    r = _peca(cl, mid, "fotos")
    assert r.status_code == 409 and "se saiu, encerre o envio" in r.json()["detail"]["mensagem"]
    ev = encerrar_o_envio(cl, reserva["tabela"], reserva["id"])
    assert (ev["versao"], ev["consta_nos_enviados"]) == (1, True)
    d = _medicao(cl, mid)
    antes = json.loads(_linha("SELECT antes FROM audit_log WHERE acao='envio.encerrar'")["antes"])
    dia = tempo.para_local(datetime.datetime.fromisoformat(antes["reservado_em"])).date().isoformat()
    # como na conclusao do registro: o pedido e' o da 1a enviada, e a revisao fica a enviar
    assert (d["estado"], d["planilha_enviada_em"], d["valor_protocolado_centavos"]) == ("planilha_enviada", dia, 12_345_67)
    s = d["envio_planilha"]
    assert [(e["versao"], e["origem"], e["enviado_em"], e["meio"]) for e in s["envios"]] == [(1, "externo", dia, "E-mail")]
    assert (s["reserva"], s["disponivel"]) == (None, True)
    assert _desfazer(cl, mid).status_code == 409
    assert _peca(cl, mid, "fotos").status_code == 200
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    assert pv["versao"] == 2
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338"))
    assert r.status_code == 200, r.text
    assert [(e["versao"], e["origem"]) for e in r.json()["envios"]] == [(1, "externo"), (2, "sistema")]


def test_versao_retida_se_encerra_depois_de_a_revisao_sair_sem_mexer_no_pedido(api, monkeypatch):
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338"))
    assert r.status_code == 200 and r.json()["reserva"]["saida"] == "encerrar", r.text
    encerrar_o_envio(cl, "medicao_planilha_envios", r.json()["reserva"]["id"])
    d = _medicao(cl, mid)
    assert (d["estado"], d["planilha_envio_origem"], d["valor_protocolado_centavos"]) == ("planilha_enviada", "sistema", 13_000_00)
    assert [(e["versao"], e["origem"]) for e in d["envio_planilha"]["envios"]] == [(1, "externo"), (2, "sistema")]
    assert d["envio_planilha"]["reserva"] is None and d["envio_planilha"]["disponivel"] is False
    assert _peca(cl, mid, "fotos").status_code == 200


def test_versao_retida_com_revisao_ainda_se_libera_quando_o_email_nao_saiu(api, monkeypatch):
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    reserva = _medicao(cl, mid)["envio_planilha"]["reserva"]
    passar_minutos(reserva["tabela"])
    r = cl.post("/api/envios/liberar", json={"tabela": reserva["tabela"], "id": reserva["id"],
                                             "justificativa": "conferi os Enviados e nada saiu", "conferi_enviados": True})
    assert r.status_code == 200, r.text
    d = _medicao(cl, mid)
    assert (d["estado"], d["envio_planilha"]["envios"], d["valor_protocolado_centavos"]) == ("planilha_gerada", [], 13_000_00)


def test_registro_externo_da_revisao_espera_a_versao_anterior_retida(api, monkeypatch):
    """A pagina que ja' estava aberta quando um colega registrou a revisao segue a mensagem do envio sem confirmacao ("se
    saiu, registre o envio externo"): o registro seria o da versao 2, que nao saiu, e a trava da 1a ficaria. Resolvida a 1a
    no aviso dela, o da 2a entra."""
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    r = _fora(cl, mid)
    assert r.status_code == 422 and r.json()["detail"] == (
        "O envio da versão 1 não foi concluído: resolva-o no aviso do envio retido antes de registrar o da versão 2"), r.text
    d = _medicao(cl, mid)
    assert (d["estado"], d["envio_planilha"]["envios"]) == ("planilha_gerada", [])
    assert _linha("SELECT COUNT(*) AS n FROM audit_log WHERE acao='medicao.planilha_envio'") == {"n": 0}
    encerrar_o_envio(cl, "medicao_planilha_envios", d["envio_planilha"]["reserva"]["id"])
    r = _fora(cl, mid, enviado_em=tempo.hoje_local().isoformat())
    assert r.status_code == 201 and (r.json()["versao"], r.json()["desfaz"]) == (2, True), r.text
    assert [(e["versao"], e["origem"]) for e in _medicao(cl, mid)["envio_planilha"]["envios"]] == [(1, "externo"), (2, "externo")]


def test_a_tela_de_antes_registra_a_versao_retida_que_mostrava_e_a_revisao_segue_por_enviar(api, monkeypatch):
    """A mesma pagina aberta antes, que diz de qual versao e' o envio (`versao`): o registro e' o da 1a, encerra o envio
    retido dela, por isso nao se desfaz, e o pedido e' o dela."""
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    passar_minutos("medicao_planilha_envios")
    r = _fora(cl, mid, versao=1)
    assert r.status_code == 201, r.text
    assert [r.json()[k] for k in ("versao", "versao_por_enviar", "desfaz")] == [1, 2, False]
    d = _medicao(cl, mid)
    assert (d["estado"], d["valor_protocolado_centavos"], d["envio_planilha"]["reserva"]) == ("planilha_enviada", 12_345_67, None)
    assert [(e["versao"], e["origem"]) for e in d["envio_planilha"]["envios"]] == [(1, "externo")]


def test_o_envio_retido_da_revisao_nao_segura_o_registro_da_versao_anterior(api, monkeypatch):
    """A pessoa registra por fora a versao que via, a 1a, e a revisao que um colega mandou pelo sistema ficou sem
    confirmacao: a trava e' da 2a, e nao diz nada da 1a."""
    cl, cid, _ = api
    mid, _ = _pronta(cl, cid)
    _revisar(cl, mid, "13.000,00")
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    with monkeypatch.context() as mp:
        mp.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, "x", [])))
        assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338")).status_code == 500
    r = _fora(cl, mid, versao=1)
    assert r.status_code == 201 and (r.json()["versao"], r.json()["versao_por_enviar"]) == (1, 2), r.text
    d = _medicao(cl, mid)
    assert (d["estado"], d["valor_protocolado_centavos"]) == ("planilha_enviada", 12_345_67)
    assert d["envio_planilha"]["reserva"]["saida"] == "por_fora"            # a 2a segue com o aviso dela
    passar_minutos("medicao_planilha_envios")
    r = _fora(cl, mid, versao=2, enviado_em=tempo.hoje_local().isoformat())
    assert r.status_code == 201 and (r.json()["versao"], r.json()["desfaz"]) == (2, False), r.text


def test_registro_externo_encerra_a_versao_vigente_retida_mesmo_com_a_anterior_tambem_retida(api, monkeypatch):
    """As duas sairam pelo sistema sem confirmacao: o registro externo e' o da vigente, e a anterior segue com o aviso dela."""
    cl, cid, _ = api
    mid = _incerta_e_revista(cl, cid, monkeypatch)
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).json()
    with monkeypatch.context() as mp:
        mp.setattr(correio, "cliente", CorreioFalso(falha=correio.EnvioIncerto(None, "x", [])))
        assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="338")).status_code == 500
    passar_minutos("medicao_planilha_envios")
    r = _fora(cl, mid)
    assert r.status_code == 201 and (r.json()["versao"], r.json()["desfaz"]) == (2, False), r.text
    s = _medicao(cl, mid)["envio_planilha"]
    assert [(e["versao"], e["origem"]) for e in s["envios"]] == [(2, "externo")] and s["reserva"]["saida"] == "encerrar"


def test_anexos_acima_do_email_recusam_com_o_tamanho_e_a_saida(api, monkeypatch):
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    monkeypatch.setattr(correio, "MAX_TOTAL", 10)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv))
    assert r.status_code == 422 and r.json()["detail"].startswith("Os anexos somam 0,0 MB, e o e-mail leva até 0 MB: "), r.text
    assert r.json()["detail"].endswith("sem as abas de memória, ou envie por fora e registre o envio externo")
    assert _linha("SELECT count(*) AS n FROM envios")["n"] == 0


def _voltou(cl, cid, tmp_path, codigo, numero=1, assunto="Não entregue: CT-337", texto="A mensagem não foi entregue. 552 {codigo} {d}"):
    """A planilha foi so' ao protocolo do orgao, sem copia, e voltou com este codigo (ou este `texto`)."""
    mid, pv = _pronta(cl, cid, numero=numero)
    destino = pv["para"][0]
    url = f"/api/medicoes/{mid}/envio-planilha"
    corpo = _corpo(pv, para=[destino], copia=[])
    eid = cl.post(url, json=corpo).json()["envio_id"]
    conv = _linha("SELECT conversa_id, enviado_em FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], de="postmaster@" + destino.partition("@")[2],
                       recebida_em=conv["enviado_em"] + "Z", assunto=assunto, texto=texto.format(codigo=codigo, d=destino))
    assert len(cl.post("/api/correio/respostas/ler").json()["novas"]) == 1
    return mid, url, corpo, destino


@pytest.mark.parametrize("codigo, errado", [("5.2.2", False), ("5.3.4", False), ("5.7.1", False), ("5.1.8", False), ("5.1.7", False),
                                            ("5.1.1", True), ("5.2.1", True), ("5.4.1", True), ("5.4.310", True)])
def test_caixa_cheia_nao_tira_o_endereco_certo_da_obra(api, tmp_path, codigo, errado):
    """So' o codigo de endereco diz que ele esta' errado. Nos outros a medicao volta para reenviar, e o mesmo endereco vale e
    continua sugerido, nesta e nas proximas."""
    cl, cid, _ = api
    mid, url, corpo, destino = _voltou(cl, cid, tmp_path, codigo)
    s = _medicao(cl, mid)["envio_planilha"]
    assert (_medicao(cl, mid)["estado"], s["falha_entrega"], s["falha_endereco"]) == ("planilha_gerada", destino, errado)
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert (destino in pv["para"]) is not errado
    r = cl.post(url, json=_corpo(pv, para=[destino], copia=[]))
    assert r.status_code == (422 if errado else 200), r.text
    _, proxima = _pronta(cl, cid, numero=2)
    assert (destino in proxima["para"]) is not errado


@pytest.mark.parametrize("texto, errado, existe", [
    ("Remote server returned an error: 550 5.0.350 -> 550 No such user here. {d}", True, False),
    ("Final-Recipient: rfc822; {d}\nAction: failed\nStatus: 5.0.0\nDiagnostic-Code: smtp; 550 User unknown", True, False),
    ("Remote server returned an error: 550 5.0.350 -> 550 5.1.1 {d}", True, False),
    ("Final-Recipient: rfc822; {d}\nAction: failed\nStatus: 5.0.0\nDiagnostic-Code: smtp; 550-5.1.1.", True, False),
    ("550 5.7.1 {d}: a conta de e-mail não existe", True, False),
    # o que o servidor recusou foi quem enviou: o endereço do órgão continua valendo
    ("550 5.7.1 sua conta foi bloqueada por spam; registro SPF não encontrado. {d}", False, False),
    ("550 5.7.1 {d} recusado. A caixa do remetente não foi encontrada", False, False),
    ("550 5.7.1 {d}: sender address not found in the allowed list", False, False),
    ("550 5.0.0 recipient <{d}> unknown", True, False),
    ("Remote server returned an error: 550 5.0.350 -> 552 5.2.2 mailbox full. {d}", False, True),
    ("552 5.2.3 mensagem grande demais para a caixa {d}", False, True),
    ("Remote server returned an error: 550 5.4.300 Message expired. {d}", False, False),
    ("552 5.3.4 mensagem grande demais {d}", False, False),
    ("550 5.7.1 {d}: recipient recusado. Sender unknown", False, False),               # quem nao se conhece e' o remetente
    ("550 5.7.1 {d}: recusada por 5.1.1.20, versão 15.20.5.1.1", False, False),      # endereco de rede e versao nao sao codigo
])
def test_devolucao_com_codigo_generico_le_o_aviso_inteiro(api, tmp_path, texto, errado, existe):
    """O servidor do meio poe um codigo generico na frente do que o do orgao disse. Vale o que o aviso diz do endereco, e o
    sistema so' afirma que ele existe quando a caixa respondeu."""
    cl, cid, _ = api
    mid, url, _, destino = _voltou(cl, cid, tmp_path, None, texto=texto)
    s = _medicao(cl, mid)["envio_planilha"]
    assert (s["falha_entrega"], s["falha_endereco"], s.get("endereco_existe")) == (destino, errado, existe)
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert (destino in pv["para"]) is not errado


def test_endereco_posto_de_volta_num_envio_seguinte_volta_a_sugestao(api, tmp_path):
    cl, cid, _ = api
    _, url, _, destino = _voltou(cl, cid, tmp_path, "5.1.1")
    pv = cl.post(url + "/previa", json={"numero_oficio": "337"}).json()
    assert cl.post(url, json=_corpo(pv, para=["novo@exemplo.com.br"], copia=[])).status_code == 200
    mid2, pv2 = _pronta(cl, cid, numero=2)
    assert destino not in pv2["para"]
    assert cl.post(f"/api/medicoes/{mid2}/envio-planilha", json=_corpo(pv2, para=[destino], copia=[])).status_code == 200
    _, pv3 = _pronta(cl, cid, numero=3)
    assert destino in pv3["para"]


@pytest.mark.parametrize("assunto, volta", [("Não entregue: RES: CT-337", False), ("Undeliverable: RE: CT-337", False),
                                            ("Delivery Status Notification (Failure)", False), ("Não entregue: CT-337", True)])
def test_cobranca_que_volta_nao_desfaz_o_envio_que_chegou(api, tmp_path, assunto, volta):
    """A planilha chegou. No dia seguinte alguem cobra na mesma conversa, pelo Outlook, e a cobranca volta por caixa cheia."""
    cl, cid, _ = api
    mid, pv = _pronta(cl, cid)
    destino = "destino@exemplo.com.br"
    eid = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, para=[destino], copia=[])).json()["envio_id"]
    conv = _linha("SELECT conversa_id, remetente, strftime('%Y-%m-%dT%H:%M:%SZ', enviado_em, '+1 day') AS cobrou, "
                  "strftime('%Y-%m-%dT%H:%M:%SZ', enviado_em, '+1 day', '+1 minute') AS voltou FROM envios WHERE id=?", eid)
    _resposta_simulada(tmp_path, conv["conversa_id"], nome="001", de=conv["remetente"], recebida_em=conv["cobrou"],
                       assunto="RES: CT-337", texto="Prezados, alguma posição sobre a medição?")
    _resposta_simulada(tmp_path, conv["conversa_id"], nome="002", de="postmaster@exemplo.com.br", recebida_em=conv["voltou"],
                       assunto=assunto, texto=f"A mensagem para {destino} não foi entregue: caixa cheia. 552 5.2.2")
    cl.post("/api/correio/respostas/ler")
    d = _medicao(cl, mid)
    assert (d["estado"], bool(d["envio_planilha"]["falha_entrega"])) == (("planilha_gerada", True) if volta else ("planilha_enviada", False))


def test_numero_da_carta_pronta_se_sugere_e_o_digitado_diferente_ou_ja_usado_avisa(api):
    """A obra em que a carta vem pronta: o nº escrito nela e' o sugerido, e o envio com outro nº, ou com o da carta que ja'
    foi, entra nas pendencias da confirmacao (avisa, nao trava)."""
    from tests.conftest import _pdf_com_texto
    cl, cid, _ = api

    def com_carta(n, **campos):
        return {"files": {**_arquivos_planilha(f"versao {n}"), "oficio": ("carta.pdf", _pdf_com_texto(f"CT/{n}/LT/2026"), "application/pdf")},
                "data": {"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.345,67", **campos}}

    mid = cl.post(f"/api/contratos/{cid}/planilhas", **com_carta("071", numero=1, competencia="2026-07")).json()["medicao_id"]
    _peca(cl, mid)
    numero, previa = (f"/api/medicoes/{mid}/envio-planilha/{x}" for x in ("numero", "previa"))
    assert cl.get(numero).json() == {"na_carta": "CT/071/LT/2026"}
    pv = cl.post(previa, json={"numero_oficio": "071"}).json()
    assert pv["pendencias"] == []
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="071")).status_code == 200
    # a revisao traz outra carta: quem digita o nº da antiga fica sabendo antes de sair
    assert cl.post(f"/api/medicoes/{mid}/planilhas", **com_carta("090", motivo="supervisora devolveu")).status_code == 201
    assert cl.get(numero).json() == {"na_carta": "CT/090/LT/2026"}
    pv = cl.post(previa, json={"numero_oficio": "071"}).json()
    assert [p["mensagem"] for p in pv["pendencias"]] == [
        "A carta assinada traz o nº CT/090/LT/2026, e o envio está com o nº CT/071/LT/2026",
        "Nº CT/071/LT/2026 já usado: carta desta medição já enviada"]
    assert cl.post(previa, json={"numero_oficio": "CT/090/LT/2026"}).json()["pendencias"] == []
    # sem a lista confirmada, o e-mail com o nº trocado nao sai
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio="071", pendencias_previa=[]))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"


def test_mensagem_do_colega_e_ausencia_automatica_nao_viram_resposta_do_orgao(api, tmp_path):
    """Na conversa da planilha, o colega do mesmo dominio e a resposta automatica de quem esta' fora nao sao o orgao: o sino
    diz quem escreveu, e a ausencia nao avisa ninguem."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa, assunto="Resposta automática: medição", texto="Estou fora até segunda.")
    cl.post("/api/correio/respostas/ler")
    itens = lambda: [i for i in cl.get("/api/sino").json()["itens"] if i["tipo"] == "resposta"]
    assert itens() == []
    _resposta_simulada(tmp_path, conversa, nome="002", de="colega@lotufo.com", recebida_em="2026-11-11T09:00:00Z")
    cl.post("/api/correio/respostas/ler")
    (i,) = itens()
    assert (i["titulo"], i["grupo"]) == ("Fiscal do contrato escreveu na conversa com o órgão", "empresa")
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-11T10:00:00Z")
    cl.post("/api/correio/respostas/ler")
    do_orgao = next(i for i in itens() if i["grupo"] == "resposta")
    assert do_orgao["titulo"].endswith("respondeu") and len(itens()) == 2
    assert [(r["da_empresa"], r["ausencia"]) for r in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()] == [
        (False, False), (True, False), (False, True)]
    # o visto de um aviso nao apaga o outro
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": do_orgao["ate"], "grupo": "resposta"}).status_code == 200
    assert [x["grupo"] for x in itens()] == ["empresa"]

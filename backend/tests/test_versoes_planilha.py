"""Issue #954 (parte C, P31 e P35; decisao do dono em 06/12/2026): as versoes da planilha numa sequencia so', cada uma
com o fato que o sistema sabe dela; a planilha .xlsx anexada a' resposta do orgao vira a proxima versao sozinha quando
o leitor acha o total, ou fica na resposta com "Usar como versão"; e a comparacao entre duas versoes quaisquer traz os
totais do leitor sempre."""
import datetime
import json
import threading

import pytest

from app import db, medicao_planilhas, planilha_envio
from tests.test_api_planilha_envio import (  # noqa: F401
    _corpo, _enviada, _linha, _medicao, _peca, _planilha, _resposta_simulada, _revisar, api)
from tests.test_leitor_planilha import c, controle, reajuste, resumo, xlsx

V, RJ = 12_345.67, 617.29          # o total da medicao 1 e o do reajuste na planilha devolvida (centavo impar)


def _planilha_lida(v=V, rj=RJ) -> bytes:
    """Planilha da 1a medicao que o leitor le: o total em duas abas e o reajuste conferido pelo quadro de controle."""
    return xlsx([resumo(N=1, v=v), controle(N=1, v=v, rj=rj), reajuste(N=1, base=v, rj=rj)])


def _resposta_com_planilha(tmp_path, conversa, dados: bytes, nome="Planilha revisada.xlsx", **campos):
    _resposta_simulada(tmp_path, conversa, anexos=[nome, "parecer.pdf"], **campos)
    (tmp_path / "sim" / "respostas" / conversa / nome).write_bytes(dados)


def _ler(cl) -> list[dict]:
    r = cl.post("/api/correio/respostas/ler")
    assert r.status_code == 200, r.text
    return r.json()["novas"]


def _ultima_enviada(mid) -> int:
    conn = db.get_conn()
    try:
        return planilha_envio._ultima_enviada(conn, dict(conn.execute("SELECT * FROM medicoes WHERE id=?",
                                                                      (mid,)).fetchone()))
    finally:
        conn.close()


def test_versoes_numa_sequencia_so_com_o_fato_e_a_data(api):
    cl, cid, _ = api
    mid, eid, _ = _enviada(cl, cid)
    _revisar(cl, mid, "11.000,00")
    v1, v2 = _medicao(cl, mid)["planilhas"]
    enviado_em = _linha("SELECT enviado_em FROM envios WHERE id=?", eid)["enviado_em"]
    assert (v1["versao"], v1["fato"], v1["fato_em"]) == (1, "enviada", enviado_em.replace(" ", "T") + "+00:00")
    assert (v2["versao"], v2["fato"]) == (2, "anexada")
    assert v2["fato_em"].endswith("+00:00")


def test_planilha_lida_na_resposta_vira_a_proxima_versao_sozinha(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    dados = _planilha_lida()
    _resposta_com_planilha(tmp_path, conversa, dados, recebida_em="2026-11-10T02:30:00Z")   # 09/11 em Cuiaba
    [nova] = _ler(cl)
    assert [(p["nome"], p["versao"], p["valor_lido_centavos"]) for p in nova["planilhas"]] == \
        [("Planilha revisada.xlsx", 2, c(V))]
    assert nova["anexos"] == ["Planilha revisada.xlsx", "parecer.pdf"]      # o PDF continua so' com o nome
    d = _medicao(cl, mid)
    v2 = d["planilhas"][-1]
    assert (v2["versao"], v2["fato"], v2["fato_em"], v2["valor_pedido_centavos"], v2["origem"], v2["usuario"]) == \
        (2, "recebida", "2026-11-10T02:30:00Z", c(V), "detectado", None)
    assert v2["motivo"] == "Recebida na resposta do órgão de 09/11/2026 (Planilha revisada.xlsx)"
    assert v2["sha256"] is None                                             # o orgao mandou so' a planilha
    assert _linha("SELECT sha256_planilha FROM medicao_planilhas WHERE id=?", v2["id"])["sha256_planilha"] == \
        _linha("SELECT sha256 FROM medicao_resposta_planilhas")["sha256"]
    # o pedido congelado nao muda; a versao recebida ja' esta' com o orgao: nao vira revisao a enviar
    assert d["valor_protocolado_centavos"] == 12_345_67
    assert _ultima_enviada(mid) == 2
    assert cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": "338"}).status_code == 422
    assert any(e["texto"] == "Versão 2 da planilha/carta recebida na resposta do órgão" for e in d["edicoes_valor"])
    ev = json.loads(_linha("SELECT depois FROM audit_log WHERE acao='medicao.planilha' ORDER BY id DESC")["depois"])
    assert ev["versao"] == 2 and ev["recebida"]["nome"] == "Planilha revisada.xlsx"
    # a mesma resposta lida de novo nao cria outra versao
    assert _ler(cl) == []
    assert len(_medicao(cl, mid)["planilhas"]) == 2
    # a planilha guardada se baixa pela medicao dona dela
    aid = nova["planilhas"][0]["id"]
    r = cl.get(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{aid}")
    assert r.status_code == 200 and r.content == dados
    assert cl.get(f"/api/medicoes/{mid + 999}/respostas-orgao/planilhas/{aid}").status_code == 404


def test_planilha_nao_lida_fica_na_resposta_e_vira_versao_pelo_botao(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    sem_conferir = xlsx([resumo(N=1)])                  # so' uma aba diz o total: o leitor nao preenche
    _resposta_com_planilha(tmp_path, conversa, sem_conferir)
    [nova] = _ler(cl)
    [p] = nova["planilhas"]
    assert (p["versao"], p["valor_lido_centavos"], p["recusa"]) == (None, None, None)
    assert "falta outra aba para conferir" in p["motivo"]
    assert len(_medicao(cl, mid)["planilhas"]) == 1
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["planilhas"] == [p]
    url = f"/api/medicoes/{mid}/respostas-orgao/planilhas/{p['id']}/usar"
    assert cl.post(url, json={"valor": "-1,00"}).status_code == 422
    # dois cliques ao mesmo tempo: uma versao so'
    barreira, respostas = threading.Barrier(2), []

    def clicar():
        barreira.wait()
        respostas.append(cl.post(url, json={"valor": "12.000,01"}))

    ts = [threading.Thread(target=clicar) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(r.status_code for r in respostas) == [201, 422]
    assert next(r for r in respostas if r.status_code == 422).json()["detail"] == "Esta planilha já é a versão 2"
    v2 = _medicao(cl, mid)["planilhas"][-1]
    assert (v2["versao"], v2["fato"], v2["valor_pedido_centavos"], v2["origem"], v2["usuario"] is not None) == \
        (2, "recebida", 12_000_01, "aceito", True)
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["planilhas"][0]["versao"] == 2


def test_orgao_que_devolve_a_mesma_planilha_nao_cria_versao(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    v1 = _medicao(cl, mid)["planilhas"][0]
    enviada = _linha("SELECT arquivo_planilha FROM medicao_planilhas WHERE id=?", v1["id"])["arquivo_planilha"]
    from app import arquivos
    _resposta_com_planilha(tmp_path, conversa, arquivos.caminho_seguro(enviada).read_bytes())
    [nova] = _ler(cl)
    assert nova["planilhas"][0]["recusa"] == "É a mesma planilha da versão 1"
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{nova['planilhas'][0]['id']}/usar",
                json={"valor": "1,00"})
    assert r.status_code == 422 and r.json()["detail"] == "É a mesma planilha da versão 1"


def test_duas_planilhas_lidas_na_mesma_resposta_esperam_a_escolha(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    pasta = tmp_path / "sim" / "respostas" / conversa
    _resposta_simulada(tmp_path, conversa, anexos=["a.xlsx", "b.xlsx"])
    (pasta / "a.xlsx").write_bytes(_planilha_lida())
    (pasta / "b.xlsx").write_bytes(_planilha_lida(v=12_000.00))
    [nova] = _ler(cl)
    assert [(p["versao"], p["recusa"]) for p in nova["planilhas"]] == [(None, None), (None, None)]
    assert len(_medicao(cl, mid)["planilhas"]) == 1


def test_planilha_da_resposta_depois_do_boletim_fica_so_guardada(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    conn = db.get_conn()
    try:
        with db.mutacao(conn):      # o boletim chegou: a medicao saiu de planilha_enviada
            conn.execute("UPDATE medicoes SET estado='boletim_recebido' WHERE id=?", (mid,))
    finally:
        conn.close()
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    [nova] = _ler(cl)
    assert nova["planilhas"][0]["versao"] is None
    assert "a planilha só vira versão depois do envio e antes do boletim" in nova["planilhas"][0]["recusa"]
    assert len(_medicao(cl, mid)["planilhas"]) == 1


def test_complemento_continua_depois_da_versao_recebida(api, tmp_path):
    """A versao recebida veio pela propria conversa do sistema: o complemento segue nela (nao e' "enviada por fora")."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    _ler(cl)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("fotos.pdf", b"%PDF-1.4 fotos novas", "application/pdf")})
    assert r.status_code == 200, r.text
    assert _medicao(cl, mid)["envio_planilha"]["complemento"] == {"disponivel": True, "documentos": ["fotos.pdf"]}


def test_versao_recebida_conta_como_enviada_sem_tocar_na_revisao_seguinte(api, tmp_path):
    """Depois da versao recebida, a revisao registrada a' mao e' a 3 e sai como revisao."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    _ler(cl)
    _revisar(cl, mid, "11.000,00")
    assert [v["versao"] for v in _medicao(cl, mid)["planilhas"]] == [1, 2, 3]
    assert _ultima_enviada(mid) == 2
    conn = db.get_conn()
    try:
        assert medicao_planilhas.versao_recebida(conn, mid) == 2
    finally:
        conn.close()


# --- segunda revisao independente ---------------------------------------------------------------------------------

def test_revisao_ainda_nao_enviada_segura_a_planilha_da_resposta(api, tmp_path):
    """A revisao registrada (versao 2) e ainda nao enviada vai ao orgao antes: a planilha da resposta nao vira a
    versao 3 por cima dela (contaria como enviada, e a 2 nunca sairia)."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _revisar(cl, mid, "11.000,00")
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    [nova] = _ler(cl)
    recusa = "A versão 2 da planilha/carta ainda não foi enviada: a planilha da resposta só vira versão depois do envio dela"
    assert (nova["planilhas"][0]["versao"], nova["planilhas"][0]["recusa"]) == (None, recusa)
    assert [v["versao"] for v in _medicao(cl, mid)["planilhas"]] == [1, 2]
    assert _ultima_enviada(mid) == 1                                # a revisao continua pendente
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{nova['planilhas'][0]['id']}/usar",
                json={"valor": "1,00"})
    assert r.status_code == 422 and r.json()["detail"] == recusa


def test_versao_recebida_e_lida_por_grupo_como_a_revisao(api, tmp_path, monkeypatch):
    """A versao recebida (sozinha ou pelo botao) passa pela leitura por grupo depois do registro, como a revisao
    pela tela: sem ela, a medicao sairia do medido por grupo."""
    from app import medicao_grupos
    lidas = []
    monkeypatch.setattr(medicao_grupos, "ler_versao",
                        lambda conn, uid, mid, versao, dados: lidas.append((uid, mid, versao, dados)))
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    lidas.clear()                                   # a da versao 1, registrada pela tela
    dados = _planilha_lida()
    _resposta_com_planilha(tmp_path, conversa, dados)
    _ler(cl)
    assert lidas == [(None, mid, 2, dados)]
    # pelo botao: a planilha que o leitor nao leu, numa resposta seguinte
    outra = xlsx([resumo(N=1, v=11_000.00)])
    _resposta_com_planilha(tmp_path, conversa, outra, nome="Outra.xlsx")
    (tmp_path / "sim" / "respostas" / conversa / "001.json").rename(
        tmp_path / "sim" / "respostas" / conversa / "002.json")
    [nova] = _ler(cl)
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{nova['planilhas'][0]['id']}/usar",
                json={"valor": "11.000,00"})
    assert r.status_code == 201, r.text
    assert lidas[1][1:] == (mid, 3, outra) and lidas[1][0] is not None


def test_planilha_que_nao_se_baixa_fica_com_o_motivo_e_a_resposta_entra(api, tmp_path, monkeypatch):
    """Anexo grande demais ou recusado pelo Graph: a resposta entra (trecho, aviso, SIGA) e a planilha fica so' com o
    nome e o motivo, sem baixar e sem botao."""
    from app import correio, respostas_orgao
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    monkeypatch.setattr(respostas_orgao, "TETO_PLANILHA", 10)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    [nova] = _ler(cl)
    [p] = nova["planilhas"]
    assert (p["baixada"], p["versao"], p["motivo"], p["recusa"]) == \
        (False, None, correio.PLANILHA_GRANDE, "A planilha não foi baixada do e-mail")
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{p['id']}").status_code == 404
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{p['id']}/usar", json={"valor": "1,00"})
    assert r.status_code == 422
    assert len(_medicao(cl, mid)["planilhas"]) == 1


def _enviada_ao_orgao(cl, cid, numero, numero_orgao, **dados):
    """A medicao com outro numero no orgao, enviada: (medicao, conversa, o nome que a planilha levou)."""
    mid = _planilha(cl, cid, numero=numero, numero_orgao=numero_orgao, valor="10.000,00", **dados)
    assert _peca(cl, mid).status_code == 200
    pv = cl.post(f"/api/medicoes/{mid}/envio-planilha/previa", json={"numero_oficio": str(330 + numero)}).json()
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha", json=_corpo(pv, numero_oficio=str(330 + numero)))
    assert r.status_code == 200, r.text
    nome = next(a["nome"] for a in pv["anexos"] if a["origem"] == "planilha").replace(".zip", ".xlsx")
    assert f"{numero_orgao:02d}ª Medição" in nome
    return mid, _linha("SELECT conversa_id FROM envios WHERE id=?", r.json()["envio_id"])["conversa_id"], nome


def _na_nona_do_orgao(cl, cid):
    return _enviada_ao_orgao(cl, cid, 1, 9)


@pytest.mark.parametrize("por_dentro", [1, 9])
@pytest.mark.parametrize("nome", ["o que mandamos", "1ª Medição Rev.xlsx", "Planilha revisada.xlsx"])
def test_planilha_devolvida_vale_com_o_nosso_numero_ou_com_o_do_orgao(api, tmp_path, nome, por_dentro):
    """O orgao devolve o arquivo com o nome que o sistema deu (o nº dele), e por dentro ela diz o nosso ou o dele."""
    cl, cid, _ = api
    mid, conversa, enviado = _na_nona_do_orgao(cl, cid)
    dados = xlsx([resumo(N=por_dentro, v=V), controle(N=por_dentro, v=V, rj=RJ), reajuste(N=por_dentro, base=V, rj=RJ)])
    _resposta_com_planilha(tmp_path, conversa, dados, nome=enviado if nome == "o que mandamos" else nome,
                           recebida_em="2026-11-10T02:30:00Z")
    [nova] = _ler(cl)
    [p] = nova["planilhas"]
    assert (p["versao"], p["valor_lido_centavos"], p["motivo"]) == (2, c(V), None)
    lado = cl.get(f"/api/medicoes/{mid}/planilhas/comparacao").json()["para"]
    assert lado["medicao"] == {"valor_centavos": c(V), "motivo": None}


def test_planilha_de_outra_medicao_continua_fora_com_os_dois_numeros(api, tmp_path):
    cl, cid, _ = api
    _, conversa, enviado = _na_nona_do_orgao(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida(), nome=enviado.replace("09ª", "10ª"), recebida_em="2026-11-10T02:30:00Z")
    [p] = _ler(cl)[0]["planilhas"]
    assert (p["versao"], p["motivo"]) == (None, "o nome do arquivo diz 10ª medição, e a medição lançada é a 1ª (9ª no órgão)")


A_OUTRA = "a planilha diz 12ª medição, e no órgão esse número é o da nossa 11ª medição (06/2026): confira de qual das duas ela é"


@pytest.mark.parametrize("nome, por_dentro, motivo", [
    ("a da anterior, como a mandamos", 12, "o nome do arquivo diz 06/2026, e a medição lançada é a de 07/2026"),
    ("12ª Medição Rev.xlsx", 12, A_OUTRA), ("Planilha revisada.xlsx", 12, A_OUTRA),
    ("a desta, como a mandamos", 12, None), ("a desta, como a mandamos", 13, None), ("12ª Medição (07_2026).xlsx", 12, None),
    ("12ª Medição (07_2026).xlsx", 13, None), ("Planilha revisada.xlsx", 13, None)])
def test_planilha_da_medicao_anterior_devolvida_na_conversa_da_seguinte_espera_a_pessoa(api, tmp_path, nome, por_dentro, motivo):
    """A nossa 11ª e a 12ª sao a 12ª e a 13ª do orgao. Corrigida e devolvida na conversa errada, a planilha da 11ª diz 12ª, o
    nosso numero da seguinte: com o nome que o sistema deu, o mes separa as duas; sem ele, a pessoa confere."""
    cl, cid, _ = api
    _, _, anterior = _enviada_ao_orgao(cl, cid, 11, 12, competencia="2026-06", periodo_inicio="2026-06-01", periodo_fim="2026-06-30")
    mid, conversa, desta = _enviada_ao_orgao(cl, cid, 12, 13)
    assert "12ª Medição (06.2026)" in anterior and "13ª Medição (07.2026)" in desta
    nome = {"a da anterior, como a mandamos": anterior, "a desta, como a mandamos": desta}.get(nome, nome)
    dados = xlsx([resumo(N=por_dentro, v=V), controle(N=por_dentro, v=V, rj=RJ), reajuste(N=por_dentro, base=V, rj=RJ)])
    _resposta_com_planilha(tmp_path, conversa, dados, nome=nome, recebida_em="2026-11-10T02:30:00Z")
    [p] = _ler(cl)[0]["planilhas"]
    assert p["motivo"] == motivo
    if motivo is None:
        assert (p["versao"], p["valor_lido_centavos"]) == (2, c(V))
        return
    assert (p["versao"], p["valor_lido_centavos"], p["recusa"]) == (None, None, None)        # fica com "Usar como versão"
    m = _medicao(cl, mid)
    assert (len(m["planilhas"]), m["valor_protocolado_centavos"]) == (1, 1_000_000)
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{p['id']}/usar", json={"valor": "12.345,67"})
    assert (r.status_code, r.json()["versao"]) == (201, 2)


def test_planilha_mandada_por_colega_da_empresa_nao_vira_versao_sozinha(api, tmp_path):
    """Quem responde do mesmo dominio de quem enviou nao e' o orgao: a planilha fica com o botao."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    dominio = _linha("SELECT remetente FROM envios WHERE id=?", eid)["remetente"].rpartition("@")[2]
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida(), de=f"engenheira@{dominio}")
    [nova] = _ler(cl)
    assert (nova["planilhas"][0]["versao"], nova["planilhas"][0]["recusa"]) == (None, None)
    assert len(_medicao(cl, mid)["planilhas"]) == 1


def test_versao_recebida_nao_se_registra_como_enviada_por_fora(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida())
    _ler(cl)
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": "2026-11-11", "meio": "Balcão"})
    assert r.status_code == 422
    assert "veio do órgão na resposta do e-mail" in r.json()["detail"]


def test_comparacao_sobrevive_ao_leitor_que_falha(api, monkeypatch):
    from app import comparacao_planilhas, leitor_planilha
    cl, cid, _ = api
    mid = _versoes(cl, cid, _planilha_lida(), _planilha_lida(v=12_000.01))

    def quebra(*a, **k):
        raise RuntimeError("defeito")

    monkeypatch.setattr(leitor_planilha, "ler_conjunto", quebra)
    r = cl.get(f"/api/medicoes/{mid}/planilhas/comparacao", params={"de": 1, "para": 2})
    assert r.status_code == 200, r.text
    assert r.json()["de"]["medicao"] == {"valor_centavos": None, "motivo": comparacao_planilhas.FALHOU_LEITOR}


# --- a resposta entra na ordem em que foi escrita ----------------------------------------------------------------

def _anexar_resposta(tmp_path, conversa, arquivo, dados, nome, **campos):
    _resposta_simulada(tmp_path, conversa, nome=arquivo, anexos=[nome], **campos)
    (tmp_path / "sim" / "respostas" / conversa / nome).write_bytes(dados)


def _enviar_revisao(cl, mid, valor, enviada_em, oficio="340"):
    """A revisao registrada e enviada pelo sistema, com a hora do envio escolhida."""
    _revisar(cl, mid, valor)
    url = f"/api/medicoes/{mid}/envio-planilha"
    pv = cl.post(f"{url}/previa", json={"numero_oficio": oficio}).json()
    r = cl.post(url, json=_corpo(pv, numero_oficio=oficio))
    assert r.status_code == 200, r.text
    conn = db.get_conn()
    try:
        with db.mutacao(conn):
            conn.execute("UPDATE envios SET enviado_em=? WHERE id=?", (enviada_em, r.json()["envio_id"]))
    finally:
        conn.close()


def _versoes_da(cl, mid):
    return [(v["versao"], v["fato"], v["valor_pedido_centavos"]) for v in _medicao(cl, mid)["planilhas"]]


def test_duas_respostas_lidas_juntas_valem_na_ordem_em_que_foram_escritas(api, tmp_path):
    """A caixa devolve a mais nova primeiro: a correcao do orgao continua sendo a vigente."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Correta.xlsx",
                     recebida_em="2026-11-10T14:05:00Z", texto="Desconsiderar a anterior, segue a correta.")
    _anexar_resposta(tmp_path, conversa, "002", _planilha_lida(v=99_000.00, rj=4950.0), "Errada.xlsx",
                     recebida_em="2026-11-10T14:00:00Z")
    assert [n["planilhas"][0]["nome"] for n in _ler(cl)] == ["Errada.xlsx", "Correta.xlsx"]
    assert _versoes_da(cl, mid)[1:] == [(2, "recebida", 99_000_00), (3, "recebida", 11_000_00)]


def test_resposta_mais_antiga_lida_depois_nao_passa_por_cima_da_mais_nova(api, tmp_path):
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Correta.xlsx",
                     recebida_em="2026-11-10T14:05:00Z")
    _ler(cl)
    _anexar_resposta(tmp_path, conversa, "002", _planilha_lida(v=99_000.00, rj=4950.0), "Errada.xlsx",
                     recebida_em="2026-11-10T14:00:00Z")
    [nova] = _ler(cl)
    assert _versoes_da(cl, mid)[1:] == [(2, "recebida", 11_000_00)]
    assert (nova["planilhas"][0]["versao"], nova["planilhas"][0]["chegou_antes_da"]) == (None, 2)


def test_resposta_anterior_ao_envio_da_revisao_fica_guardada_com_o_botao(api, tmp_path):
    """A resposta escrita antes de a revisao sair e lida so' depois (conta desconectada, intervalo da leitura) nao passa
    por cima da revisao enviada; a que o orgao escreve depois da revisao vira versao como sempre."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _enviar_revisao(cl, mid, "11.500,00", "2026-11-10 15:00:00")
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Antiga.xlsx",
                     recebida_em="2026-11-10T14:00:00Z")
    [nova] = _ler(cl)
    [p] = nova["planilhas"]
    assert [v[0] for v in _versoes_da(cl, mid)] == [1, 2]
    assert (p["versao"], p["recusa"], p["chegou_antes_da"]) == (None, None, 2)
    _anexar_resposta(tmp_path, conversa, "002", _planilha_lida(v=11_400.00, rj=570.0), "Nova.xlsx",
                     recebida_em="2026-11-10T16:00:00Z")
    _ler(cl)
    assert _versoes_da(cl, mid)[-1] == (3, "recebida", 11_400_00)
    # quem opera ainda pode escolher a antiga
    r = cl.post(f"/api/medicoes/{mid}/respostas-orgao/planilhas/{p['id']}/usar", json={"valor": "11.000,00"})
    assert r.status_code == 201, r.text


def test_resposta_anterior_a_revisao_registrada_por_fora_nao_passa_por_cima(api, tmp_path):
    """O envio por fora so' tem o dia: a resposta do mesmo dia, de antes do registro, espera a escolha de quem opera."""
    from app import tempo
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _revisar(cl, mid, "11.500,00")
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo",
                data={"enviado_em": tempo.hoje_local().isoformat(), "meio": "Balcão"})
    assert r.status_code == 201, r.text
    registro = tempo.agora_utc()
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Antiga.xlsx",
                     recebida_em=(registro - datetime.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ"))
    [nova] = _ler(cl)
    assert [v[0] for v in _versoes_da(cl, mid)] == [1, 2]
    # o orgao pode ter respondido ja' com a revisao em maos: a tela nao diz que a resposta chegou antes dela
    p = nova["planilhas"][0]
    assert (p["versao"], p["chegou_antes_da"], p["mesmo_dia_da"]) == (None, None, 2)
    _anexar_resposta(tmp_path, conversa, "002", _planilha_lida(v=11_400.00, rj=570.0), "Nova.xlsx",
                     recebida_em=(registro + datetime.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ"))
    _ler(cl)
    assert _versoes_da(cl, mid)[-1] == (3, "recebida", 11_400_00)


def test_resposta_de_dia_anterior_ao_envio_por_fora_chegou_antes(api, tmp_path):
    from app import tempo
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _revisar(cl, mid, "11.500,00")
    hoje = tempo.hoje_local()
    r = cl.post(f"/api/medicoes/{mid}/planilhas/envio-externo", data={"enviado_em": hoje.isoformat(), "meio": "Balcão"})
    assert r.status_code == 201, r.text
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Antiga.xlsx",
                     recebida_em=f"{(hoje - datetime.timedelta(days=1)).isoformat()}T15:00:00Z")
    [nova] = _ler(cl)
    p = nova["planilhas"][0]
    assert (p["versao"], p["chegou_antes_da"], p["mesmo_dia_da"]) == (None, 2, None)


# --- comparacao entre duas versoes quaisquer (P35) ----------------------------------------------------------------

def _versoes(cl, cid, *planilhas):
    from tests.test_api_medicoes import _arquivos_planilha
    from tests.test_api_medicoes import XLSX as TIPO
    mid = None
    for n, dados in enumerate(planilhas):
        files = {**_arquivos_planilha(f"oficio versao {n}"), "planilha": ("planilha.xlsx", dados, TIPO)}
        base = {"periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": "12.345,67"}
        if mid is None:
            r = cl.post(f"/api/contratos/{cid}/planilhas", files=files,
                        data={**base, "numero": 1, "competencia": "2026-07"})
            mid = r.json()["medicao_id"]
        else:
            r = cl.post(f"/api/medicoes/{mid}/planilhas", files=files, data={**base, "motivo": f"versao {n + 1}"})
        assert r.status_code == 201, r.text
    return mid


def test_comparacao_traz_os_totais_lidos_e_o_nao_lido(api):
    cl, cid, _ = api
    mid = _versoes(cl, cid, _planilha_lida(), _planilha_lida(v=12_000.01, rj=600.01), xlsx([resumo(N=1)]))
    r = cl.get(f"/api/medicoes/{mid}/planilhas/comparacao", params={"de": 1, "para": 2})
    assert r.status_code == 200, r.text
    corpo = r.json()
    assert (corpo["de"]["medicao"], corpo["de"]["reajuste"]["valor_centavos"]) == \
        ({"valor_centavos": c(V), "motivo": None}, c(RJ))
    assert (corpo["para"]["medicao"]["valor_centavos"], corpo["para"]["reajuste"]["valor_centavos"]) == \
        (12_000_01, 600_01)
    # fora do modelo da SINFRA, com as abas do mesmo tamanho: sem item a item, com a mensagem de sempre
    assert (corpo["comparavel"], corpo["estrutura_mudou"]) == (False, False)
    # a versao 3 tem uma aba so': a estrutura mudou, e o total que o leitor nao conferiu volta sem valor, com o motivo
    corpo = cl.get(f"/api/medicoes/{mid}/planilhas/comparacao", params={"de": 1, "para": 3}).json()
    assert (corpo["comparavel"], corpo["estrutura_mudou"], corpo["mensagem"]) == \
        (False, True, "A estrutura mudou; compare no Excel")
    assert corpo["para"]["medicao"]["valor_centavos"] is None
    assert "falta outra aba para conferir" in corpo["para"]["medicao"]["motivo"]
    # a versao recebida compara como qualquer outra (a 3 com a 1, fora de ordem)
    assert cl.get(f"/api/medicoes/{mid}/planilhas/comparacao", params={"de": 3, "para": 1}).status_code == 200


def test_resposta_antiga_nao_vira_versao_depois_de_descartar_a_revisao(api, tmp_path):
    """A versao que repete a enviada, no lugar da revisao descartada, vale pelo envio da que ela repete: a planilha escrita
    antes dele continua esperando a pessoa."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _enviar_revisao(cl, mid, "11.500,00", "2026-11-10 15:00:00")
    _revisar(cl, mid, "99.000,00")
    assert cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": 3, "motivo": "a planilha era de outra obra"}).status_code == 201
    _anexar_resposta(tmp_path, conversa, "001", _planilha_lida(v=11_000.00, rj=550.0), "Antiga.xlsx", recebida_em="2026-11-10T14:00:00Z")
    [nova] = _ler(cl)
    assert (nova["planilhas"][0]["versao"], nova["planilhas"][0]["chegou_antes_da"]) == (None, 2)


def test_descartar_volta_a_ultima_que_foi_ao_orgao_mesmo_registrada_depois(client_admin):
    """A versao 2 se descartou, a 4 se registrou, e quem tinha mandado a 2 por fora registra o envio dela. Descartada a 4, a que o
    orgao tem e' a 2, e nao a 1 que a copia do primeiro descarte repetia."""
    from tests.test_api_medicoes import _arquivos_planilha, _contrato, _enviar_por_fora, _nova_planilha
    cl = client_admin
    mid = _nova_planilha(cl, _contrato(cl)).json()["medicao_id"]
    assert _enviar_por_fora(cl, mid).status_code == 201

    def revisar(n, valor):
        r = cl.post(f"/api/medicoes/{mid}/planilhas", files=_arquivos_planilha(n), data={
            "motivo": "fiscal pediu", "periodo_inicio": "2026-07-01", "periodo_fim": "2026-07-31", "valor": valor})
        assert r.status_code == 201, r.text

    def voltar(versao):
        r = cl.post(f"/api/medicoes/{mid}/planilhas/voltar", json={"versao": versao, "motivo": "achei que era engano"})
        assert r.status_code == 201, r.text
        return r.json()["enviada"]

    revisar("uma", "20.000,01")
    assert voltar(2) == 1
    revisar("outra", "30.000,01")
    r = _enviar_por_fora(cl, mid, enviado_em="2026-08-06", versao=2, descartada_vista="true")
    assert r.status_code == 201, r.text
    assert voltar(4) == 2
    versoes = {p["versao"]: (p["valor_pedido_centavos"], p["volta_a"]) for p in cl.get(f"/api/medicoes/{mid}").json()["planilhas"]}
    assert versoes[5] == (2_000_001, 2)

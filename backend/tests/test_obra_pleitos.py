"""Pagina da obra no kit (docs/adr/0027): a carta enviada fora do sistema, a resposta do orgao ao pedido de prorrogacao,
quem age em cada aviso e o Em aberto do alto pela conta unica (docs/adr/0023). Dado ficticio."""
import datetime
import sqlite3

import pytest

from app import avisos, db, prazos, tempo
from tests.conftest import novo_contrato

HOJE = tempo.hoje_local()  # a data do servidor (Sao Paulo), nao a da maquina: a CI roda em UTC


def _dia(n: int) -> str:
    return (HOJE + datetime.timedelta(days=n)).isoformat()


@pytest.fixture
def obra(client_admin):
    cid = novo_contrato({"orgao": "Prefeitura de Exemplo", "numero_instrumento": "001/2026", "objeto": "Obra de teste",
                         "valor_original": "1.000.000,00", "data_assinatura": _dia(-400),
                         "execucao_fim": _dia(-10), "vigencia_fim": _dia(80)})
    return client_admin, cid


def _pleito(cid, tipo="prazo", situacao="montado", origem="sistema", enviado_em=None, criado=-5, numero="CT-001-EX-2026",
            data_base=None, ciclo=None):
    c = db.get_conn()
    try:
        pid = c.execute("INSERT INTO pleitos (contrato_id, tipo, origem, numero_oficio, situacao, enviado_em, dias, "
                        "criado_em, data_base_mes, ciclo) VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (cid, tipo, origem, numero, situacao, enviado_em, 120 if tipo == "prazo" else None,
                         _dia(criado) + " 10:00:00", data_base, ciclo)).lastrowid
        c.commit()
        return pid
    finally:
        c.close()


def _linha(pid):
    c = db.get_conn()
    try:
        return dict(c.execute("SELECT * FROM pleitos WHERE id=?", (pid,)).fetchone())
    finally:
        c.close()


PDF = b"%PDF-1.4 carta protocolada de teste"


# --- envio externo -----------------------------------------------------------------------------------------------

def test_envio_externo_poe_o_pleito_em_enviado_com_a_data_informada(obra):
    cl, cid = obra
    pid = _pleito(cid)
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "protocolo",
                                                           "protocolo": "2026/0412"},
                files={"arquivo": ("carta.pdf", PDF, "application/pdf")})
    assert r.status_code == 200, r.text
    p = _linha(pid)
    assert (p["situacao"], p["enviado_em"], p["envio_externo_meio"], p["envio_externo_protocolo"]) == (
        "enviado", _dia(-1), "protocolo", "2026/0412")
    assert p["envio_id"] is None and p["envio_externo_sha256"] and p["envio_externo_arquivo"]
    assert p["envio_externo_por"] is not None and p["envio_externo_registrado_em"]
    # o pedido passa a correr: e' o pedido em curso da obra, contado da data do envio
    c = db.get_conn()
    try:
        assert prazos.situacao(c, cid)["pedido"]["id"] == pid
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='pleito.envio_externo' AND entidade='pleito' "
                         "AND entidade_id=?", (pid,)).fetchone()[0] == 1
    finally:
        c.close()


def test_carta_enviada_por_fora_se_baixa_e_e_o_pdf_que_a_pessoa_anexou(obra):
    """A carta que foi e' o PDF anexado no registro, e nao a que o sistema tinha montado; sem PDF, nao ha' o que baixar."""
    cl, cid = obra
    com, sem = _pleito(cid), _pleito(cid, tipo="conclusao", numero="CT-002-EX-2026")
    for pid, extra in ((com, {"files": {"arquivo": ("carta.pdf", PDF, "application/pdf")}}), (sem, {})):
        assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "protocolo"}, **extra).status_code == 200
    r = cl.get(f"/api/pleitos/{com}/documento")
    assert r.status_code == 200 and r.content == PDF and "CT-001-EX-2026" in r.headers["content-disposition"]
    assert cl.get(f"/api/pleitos/{sem}/documento").status_code == 404


def test_envio_externo_compara_a_data_com_a_criacao_no_dia_local(obra):
    """O ofício criado às 21h locais (01h do dia seguinte em UTC, como `criado_em` grava) e enviado no mesmo dia
    local é aceito; o envio no dia anterior a ele, não."""
    cl, cid = obra
    pid = _pleito(cid)
    c = db.get_conn()
    try:
        c.execute("UPDATE pleitos SET criado_em=? WHERE id=?", (_dia(-1) + " 01:00:00", pid))
        c.commit()
    finally:
        c.close()
    assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-3), "meio": "email"}).status_code == 422
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-2), "meio": "email"})
    assert r.status_code == 200, r.text


def test_envio_externo_anterior_a_criacao_entra_com_justificativa(obra):
    """Issue #1082, item 1: a carta de prazo protocolada antes de existir na dashboard e' lancada depois, com a data
    real do protocolo. Sem justificativa (ou curta), recusa; com ela, grava a data, a justificativa e a auditoria."""
    cl, cid = obra
    pid = _pleito(cid, criado=-1)
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-40), "meio": "siga_sei"})
    assert r.status_code == 422 and "justificativa" in r.json()["detail"]
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-40), "meio": "siga_sei", "justificativa": "curta"})
    assert r.status_code == 422 and _linha(pid)["situacao"] == "montado"
    motivo = "Protocolada no SIGA antes de a carta existir na dashboard"
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-40), "meio": "siga_sei",
                                                           "protocolo": "2026/0099", "justificativa": f"  {motivo} "})
    assert r.status_code == 200, r.text
    p = _linha(pid)
    assert (p["situacao"], p["enviado_em"], p["envio_justificativa"]) == ("enviado", _dia(-40), motivo)
    assert r.json()["envio_justificativa"] == motivo
    c = db.get_conn()
    try:
        assert motivo in c.execute("SELECT depois FROM audit_log WHERE acao='pleito.envio_externo' AND entidade_id=?",
                                   (pid,)).fetchone()[0]
        assert prazos.situacao(c, cid)["pedido"]["id"] == pid      # o pedido conta da data real do protocolo
    finally:
        c.close()


def test_envio_externo_sem_justificativa_no_dia_da_criacao_ou_depois(obra):
    """A justificativa so' e' pedida antes da criacao: no dia ou depois, o registro segue sem ela."""
    cl, cid = obra
    pid = _pleito(cid, criado=-3)
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-3), "meio": "email"})
    assert r.status_code == 200, r.text
    assert _linha(pid)["envio_justificativa"] is None


def test_envio_externo_sem_pdf_e_sem_protocolo(obra):
    cl, cid = obra
    pid = _pleito(cid, tipo="conclusao", numero="CT-002-EX-2026")
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(0), "meio": "email"})
    assert r.status_code == 200, r.text
    p = _linha(pid)
    assert (p["situacao"], p["envio_externo_protocolo"], p["envio_externo_arquivo"]) == ("enviado", None, None)


def test_envio_externo_duas_vezes_da_409_e_nao_muda_o_primeiro(obra):
    cl, cid = obra
    pid = _pleito(cid)
    assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-2), "meio": "email"}).status_code == 200
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "siga_sei"})
    assert r.status_code == 409
    assert (_linha(pid)["enviado_em"], _linha(pid)["envio_externo_meio"]) == (_dia(-2), "email")


def test_envio_externo_concorrente_um_passa_e_o_outro_recebe_409(obra, tmp_path):
    """Dois registros ao mesmo tempo: o UPDATE condicional deixa so' um gravar (1x200 e 1x409)."""
    import threading
    cl, cid = obra
    pid = _pleito(cid)
    barreira, codigos = threading.Barrier(2), []

    def registrar():
        barreira.wait()
        codigos.append(cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "email"}).status_code)
    ts = [threading.Thread(target=registrar) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(codigos) == [200, 409]


def test_envio_externo_recusa_data_futura_meio_invalido_e_pdf_falso(obra):
    cl, cid = obra
    pid = _pleito(cid)
    assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(1), "meio": "email"}).status_code == 422
    assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "fax"}).status_code == 422
    assert cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-30), "meio": "email"}).status_code == 422
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-1), "meio": "email"},
                files={"arquivo": ("carta.pdf", b"nao e pdf", "application/pdf")})
    assert r.status_code in (415, 422)
    assert _linha(pid)["situacao"] == "montado"


def test_envio_externo_recusa_pleito_do_cadastro_descartado_e_com_email_saindo(obra):
    cl, cid = obra
    cad = _pleito(cid, origem="cadastro", situacao="enviado", enviado_em=_dia(-50), numero="CT-009-EX-2026")
    assert cl.post(f"/api/pleitos/{cad}/envio-externo", data={"data": _dia(-1), "meio": "email"}).status_code == 422
    desc = _pleito(cid, situacao="descartado", numero="CT-008-EX-2026")
    assert cl.post(f"/api/pleitos/{desc}/envio-externo", data={"data": _dia(-1), "meio": "email"}).status_code == 422
    saindo = _pleito(cid, numero="CT-007-EX-2026")
    c = db.get_conn()
    c.execute("UPDATE pleitos SET envio_reservado_em=datetime('now'), envio_reservado_por=1 WHERE id=?", (saindo,))
    c.commit(); c.close()
    assert cl.post(f"/api/pleitos/{saindo}/envio-externo", data={"data": _dia(-1), "meio": "email"}).status_code == 409
    assert _linha(saindo)["situacao"] == "montado"


def test_envio_externo_exige_permissao_de_escrita(client):
    from app import auth
    c = db.get_conn()
    auth.criar_usuario(c, "Dir", "dir@lotufo.com", "senha-forte-123", "diretoria")
    c.close()
    r = client.post("/api/auth/login", json={"email": "dir@lotufo.com", "senha": "senha-forte-123"})
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]
    assert client.post("/api/pleitos/1/envio-externo", data={"data": _dia(-1), "meio": "email"}).status_code == 403


# --- resposta do orgao ao pedido de prorrogacao --------------------------------------------------------------------

def test_indeferido_encerra_o_pedido_e_volta_o_aviso_sem_pedido(obra):
    cl, cid = obra
    pid = _pleito(cid, situacao="enviado", enviado_em=_dia(-8))
    c = db.get_conn()
    try:
        [a] = [x for x in avisos.listar(c, publico="todos") if x["contrato_id"] == cid and x["tipo"] == "instrumento_pendente"]
        assert a["quem_age"] == "orgao" and "instrumento pendente" in a["mensagem"]
    finally:
        c.close()
    r = cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-1),
                                                                  "documento": "Ofício 518/2026"})
    assert r.status_code == 201, r.text
    c = db.get_conn()
    try:
        assert prazos.situacao(c, cid)["pedido"] is None
        [a] = [x for x in avisos.listar(c, publico="todos") if x["contrato_id"] == cid and x["tipo"] == "instrumento_pendente"]
        assert "sem pedido de prorrogação" in a["mensagem"] and a["quem_age"] == "lotufo"
    finally:
        c.close()
    assert cl.get(f"/api/contratos/{cid}/prazos").json()["pleitos"][0]["resposta_prorrogacao"]["resultado"] == "indeferido"


def test_deferido_mantem_o_pedido_esperando_o_aditivo(obra):
    cl, cid = obra
    pid = _pleito(cid, situacao="enviado", enviado_em=_dia(-8))
    r = cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "deferido", "data": _dia(-1)})
    assert r.status_code == 201, r.text
    c = db.get_conn()
    try:
        s = prazos.situacao(c, cid)
        assert s["pedido"]["id"] == pid and s["pedido"]["resposta"]["resultado"] == "deferido"
        [a] = [x for x in avisos.listar(c, publico="todos") if x["contrato_id"] == cid and x["tipo"] == "instrumento_pendente"]
        assert a["quem_age"] == "lotufo" and "termo aditivo pendente no cadastro" in a["mensagem"]
    finally:
        c.close()


def test_sem_efeito_anula_a_resposta_e_o_pedido_volta_a_esperar(obra):
    cl, cid = obra
    pid = _pleito(cid, situacao="enviado", enviado_em=_dia(-8))
    assert cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "sem_efeito", "data": _dia(-1)}).status_code == 422
    cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-2)})
    r = cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "sem_efeito", "data": _dia(-1)})
    assert r.status_code == 201
    c = db.get_conn()
    try:
        assert prazos.situacao(c, cid)["pedido"]["id"] == pid
        ids = [tuple(x) for x in c.execute("SELECT resultado, corrige_resposta_id IS NOT NULL FROM prorrogacao_respostas "
                                           "ORDER BY id")]
        assert ids == [("indeferido", 0), ("sem_efeito", 1)]
    finally:
        c.close()


def test_resposta_recusa_pedido_nao_enviado_reajuste_data_antes_do_envio_e_futura(obra):
    cl, cid = obra
    rasc = _pleito(cid)
    assert cl.post(f"/api/pleitos/{rasc}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-1)}).status_code == 422
    rj = _pleito(cid, tipo="reajuste", situacao="enviado", enviado_em=_dia(-8), data_base="2025-01", ciclo=2026,
                 numero="CT-003-EX-2026")
    assert cl.post(f"/api/pleitos/{rj}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-1)}).status_code == 422
    pid = _pleito(cid, situacao="enviado", enviado_em=_dia(-8), numero="CT-004-EX-2026")
    assert cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-9)}).status_code == 422
    assert cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(1)}).status_code == 422
    assert cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "talvez", "data": _dia(-1)}).status_code == 422


def test_resposta_so_no_pedido_mais_recente(obra):
    cl, cid = obra
    velho = _pleito(cid, situacao="enviado", enviado_em=_dia(-40), numero="CT-001-EX-2026")
    _pleito(cid, situacao="enviado", enviado_em=_dia(-8), numero="CT-005-EX-2026")
    r = cl.post(f"/api/pleitos/{velho}/resposta-prorrogacao", json={"resultado": "indeferido", "data": _dia(-1)})
    assert r.status_code == 422 and "CT-005-EX-2026" in r.json()["detail"]


def test_resposta_da_prorrogacao_e_evento(obra):
    cl, cid = obra
    pid = _pleito(cid, situacao="enviado", enviado_em=_dia(-8))
    cl.post(f"/api/pleitos/{pid}/resposta-prorrogacao", json={"resultado": "deferido", "data": _dia(-1)})
    c = db.get_conn()
    try:
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("UPDATE prorrogacao_respostas SET resultado='indeferido'")
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("DELETE FROM prorrogacao_respostas")
    finally:
        c.close()


# --- quem age ------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize(("tipo", "esperado"), [
    ("reajuste_sem_resposta", "orgao"), ("pedido_sem_boletim", "orgao"), ("siga_parado", "orgao"),
    ("reajuste_pleito", "lotufo"), ("vigencia_vencendo", "lotufo"), ("garantia_vencendo", "lotufo"),
    ("documentos_empresa", "lotufo"), ("planilha_nao_enviada", "lotufo")])
def test_quem_age_pelo_tipo(tipo, esperado):
    assert avisos.quem_age({"tipo": tipo}) == esperado


def test_quem_age_da_fonte_vale_sobre_o_tipo():
    assert avisos.quem_age({"tipo": "instrumento_pendente", "quem_age": "orgao"}) == "orgao"
    assert avisos.quem_age({"tipo": "siga_parado", "quem_age": "lotufo"}) == "lotufo"
    assert avisos.quem_age({"tipo": "siga_parado", "quem_age": "outro"}) == "orgao"


def test_inicio_devolve_quem_age_em_cada_aviso(obra):
    cl, cid = obra
    av = cl.get("/api/inicio").json()["avisos"]
    assert av and all(a["quem_age"] in avisos.QUEM_AGE for a in av)


# --- Em aberto do alto da obra = Financeiro > Em aberto com ?obra= ------------------------------------------------

def test_em_aberto_da_obra_e_o_do_financeiro_da_obra(obra, monkeypatch):
    from app import diretoria
    cl, cid = obra
    # centavo impar, protocolada sem nota: entra no total pelas duas rotas
    c = db.get_conn()
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "valor_atestado_centavos) VALUES (?,1,'execucao',?,'protocolada',123457,123457)", (cid, _dia(-40)[:7]))
    c.commit()
    c.close()
    monkeypatch.setattr(diretoria, "_liberado", lambda conn: True)
    ea = cl.get(f"/api/contratos/{cid}/em-aberto").json()
    fin = cl.get(f"/api/a-receber?obra={cid}").json()
    assert ea == {"valor_centavos": 123_457, "linhas": 1, "a_parte_centavos": 0}
    assert ea["valor_centavos"] == fin["em_aberto_centavos"]
    monkeypatch.setattr(diretoria, "_liberado", lambda conn: False)
    r = cl.get(f"/api/contratos/{cid}/em-aberto")
    assert r.status_code == 200 and r.json() is None


def test_cabecalho_da_obra_ainda_traz_o_em_aberto_para_a_tela_de_antes(obra, monkeypatch):
    """A aba aberta antes da troca de versao procura o Em aberto no cabecalho, e nao se anuncia; a de hoje o le a' parte."""
    from app import diretoria
    cl, cid = obra
    monkeypatch.setattr(diretoria, "_liberado", lambda conn: True)
    de_antes = cl.get(f"/api/contratos/{cid}/cabecalho").json()
    de_hoje = cl.get(f"/api/contratos/{cid}/cabecalho", headers={"X-Dash-Tela": "2"}).json()
    assert de_antes["em_aberto"] == cl.get(f"/api/contratos/{cid}/em-aberto").json() is not None
    assert "em_aberto" not in de_hoje
    assert {k: v for k, v in de_antes.items() if k != "em_aberto"} == de_hoje


def test_em_aberto_da_obra_poe_a_parte_o_mesmo_que_o_financeiro(obra, monkeypatch):
    """O "à parte" do alto da obra soma as três listas que o Financeiro mostra fora do total."""
    from app import diretoria, fechamento
    cl, cid = obra
    monkeypatch.setattr(diretoria, "_liberado", lambda conn: True)
    v = lambda n: {"valor_centavos": n}  # noqa: E731
    monkeypatch.setattr(fechamento, "em_aberto", lambda conn, contrato_id=None: {
        "total": [v(100), v(200)], "anteriores": [v(1)], "sem_atualizacao": [v(20)], "notas_sem_medicao": [v(300)]})
    ea = cl.get(f"/api/contratos/{cid}/em-aberto").json()
    assert ea == {"valor_centavos": 300, "linhas": 2, "a_parte_centavos": 321}


# --- issue #1082, item 2: a carta de prazo que so' esta' no SIGA ------------------------------------------------------

def _processo(cid, codigo, nome, categoria="aditivos", complemento=None, medicao_id=None):
    c = db.get_conn()
    try:
        pid = c.execute("INSERT INTO siga_processos (codigo, nome, contrato_id, categoria, complemento, medicao_id) "
                        "VALUES (?,?,?,?,?,?)", (codigo, nome, cid, categoria, complemento, medicao_id)).lastrowid
        c.commit()
        return pid
    finally:
        c.close()


def test_processo_de_aditivo_no_siga_aparece_em_pedidos_e_cartas_ate_a_carta_ser_registrada(obra):
    cl, cid = obra
    _processo(cid, "Abc123Prazo", "Obra de teste · Aditivo de prazo")
    _processo(cid, "Out123Nada", "Obra de teste · Certidão", categoria="outros")             # nao e' aditivo
    _processo(cid, "Out456Pror", "Obra de teste", categoria="outros", complemento="Prorrogação")  # o nome diz prazo
    sem = cl.get(f"/api/contratos/{cid}/prazos").json()["siga_sem_carta"]
    assert [p["codigo"] for p in sem] == ["Abc123Prazo", "Out456Pror"]
    c = db.get_conn()
    try:
        aviso = next(a for a in prazos.avisos(c) if a["contrato_id"] == cid and a["tipo"] == "instrumento_pendente")
    finally:
        c.close()
    assert "2 processos de aditivo no SIGA sem a carta em Pedidos e cartas" in aviso["mensagem"]
    # a carta registrada por fora com o codigo do processo no nº do protocolo tira o processo da lista
    pid = _pleito(cid, criado=-1)
    r = cl.post(f"/api/pleitos/{pid}/envio-externo", data={"data": _dia(-30), "meio": "siga_sei", "protocolo": "abc123prazo",
                                                           "justificativa": "Protocolada no SIGA antes da dashboard"})
    assert r.status_code == 200, r.text
    assert [p["codigo"] for p in cl.get(f"/api/contratos/{cid}/prazos").json()["siga_sem_carta"]] == ["Out456Pror"]


# --- issue #1082, item 7: as outras cartas enviadas por fora ------------------------------------------------------------

def test_outra_carta_registrada_por_fora_aparece_em_pedidos_e_cartas(obra):
    cl, cid = obra
    r = cl.post(f"/api/contratos/{cid}/cartas-externas",
                data={"tipo": "reequilibrio", "data": _dia(-20), "meio": "protocolo", "numero_oficio": "438",
                      "protocolo": "Abc123Prazo"}, files={"arquivo": ("carta.pdf", PDF, "application/pdf")})
    assert r.status_code == 201, r.text
    carta = r.json()
    assert (carta["rotulo"], carta["enviado_em"], carta["meio"], carta["protocolo"]) == (
        "Pedido de reequilíbrio", _dia(-20), "protocolo", "Abc123Prazo")
    assert "-438-" in carta["numero_oficio"] and carta["sha256"] and carta["arquivo"]
    dados = cl.get(f"/api/contratos/{cid}/prazos").json()
    assert [c["id"] for c in dados["cartas_externas"]] == [carta["id"]]
    # o mesmo numero numa segunda carta avisa (nao trava)
    r2 = cl.post(f"/api/contratos/{cid}/cartas-externas", data={"tipo": "garantia", "data": _dia(-1), "meio": "email",
                                                                 "numero_oficio": carta["numero_oficio"]})
    assert r2.status_code == 201 and r2.json()["oficio_repetido"]
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='carta_externa.registro'").fetchone()[0] == 2
    finally:
        c.close()


def test_outra_carta_recusa_data_futura_tipo_invalido_e_outra_sem_assunto(obra):
    cl, cid = obra
    url = f"/api/contratos/{cid}/cartas-externas"
    assert cl.post(url, data={"tipo": "aditivo", "data": _dia(1), "meio": "email"}).status_code == 422
    assert cl.post(url, data={"tipo": "pedido", "data": _dia(0), "meio": "email"}).status_code == 422
    r = cl.post(url, data={"tipo": "outro", "data": _dia(0), "meio": "email"})
    assert r.status_code == 422 and "assunto" in r.json()["detail"]
    r = cl.post(url, data={"tipo": "outro", "data": _dia(0), "meio": "email", "assunto": "Pedido de vistoria parcial"})
    assert r.status_code == 201 and r.json()["rotulo"] == "Outra carta"
    assert cl.post(url, data={"tipo": "aditivo", "data": _dia(0), "meio": "email",
                              "numero_oficio": "sem numero"}).status_code == 422


def test_outra_carta_removida_com_motivo_sai_da_lista_e_a_linha_fica(obra):
    cl, cid = obra
    carta = cl.post(f"/api/contratos/{cid}/cartas-externas", data={"tipo": "termo_aditivo", "data": _dia(-2),
                                                                    "meio": "siga_sei"}).json()
    r = cl.post(f"/api/cartas-externas/{carta['id']}/remover", json={"motivo": "curto"})
    assert r.status_code == 422
    r = cl.post(f"/api/cartas-externas/{carta['id']}/remover", json={"motivo": "Registrada na obra errada"})
    assert r.status_code == 204
    assert cl.get(f"/api/contratos/{cid}/prazos").json()["cartas_externas"] == []
    assert cl.post(f"/api/cartas-externas/{carta['id']}/remover", json={"motivo": "Registrada na obra errada"}).status_code == 422
    assert cl.post("/api/cartas-externas/999999/remover", json={"motivo": "Registrada na obra errada"}).status_code == 404
    c = db.get_conn()
    try:
        linha = c.execute("SELECT removida_em, removida_motivo FROM cartas_externas WHERE id=?", (carta["id"],)).fetchone()
        assert linha["removida_em"] and linha["removida_motivo"] == "Registrada na obra errada"
    finally:
        c.close()


def test_outra_carta_com_o_codigo_do_siga_tira_o_processo_de_so_no_siga(obra):
    cl, cid = obra
    _processo(cid, "Xyz789Reeq", "Obra de teste · Aditivo de reequilíbrio")
    assert [p["codigo"] for p in cl.get(f"/api/contratos/{cid}/prazos").json()["siga_sem_carta"]] == ["Xyz789Reeq"]
    cl.post(f"/api/contratos/{cid}/cartas-externas", data={"tipo": "reequilibrio", "data": _dia(-5), "meio": "siga_sei",
                                                           "protocolo": "Xyz789Reeq"})
    assert cl.get(f"/api/contratos/{cid}/prazos").json()["siga_sem_carta"] == []


def test_indenizatorio_com_prazo_no_nome_nao_e_carta_de_aditivo(obra):
    cl, cid = obra
    _processo(cid, "Ind123Praz", "Obra de teste · Indenizatório do prazo parado", categoria="indenizatorios")
    assert cl.get(f"/api/contratos/{cid}/prazos").json()["siga_sem_carta"] == []

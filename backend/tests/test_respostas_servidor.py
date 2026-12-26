"""Respostas lidas pelo servidor e nas conversas da nota e do espelho (issue #957, P11 e P26)."""
import datetime
from pathlib import Path

from app import correio, db, graph, janela_do_dia, respostas_orgao
from tests.test_api_planilha_envio import (  # noqa: F401
    LINK_SIGA, _enviada, _entrar, _linha, _planilha, _resposta_simulada, api, com_siga)


def _envio_da_medicao(tipo: str, conversa: str, *medicoes: int, usuario_id: int = 1) -> int:
    c = db.get_conn()
    try:
        eid = c.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, conversa_id) "
                        "VALUES (?,?,'admin@lotufo.com','[]','[]','Envio',?)", (tipo, usuario_id, conversa)).lastrowid
        for m in medicoes:
            c.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (eid, m))
        c.commit()
        return eid
    finally:
        c.close()


def _rodada() -> int:
    c = db.get_conn()
    try:
        return respostas_orgao.rodada(c)
    finally:
        c.close()


def _engenheira(criado_em="2026-01-01 00:00:00") -> int:
    from app import auth
    c = db.get_conn()
    try:
        uid = auth.criar_usuario(c, "Engenheira da obra", "engenheira@lotufo.com", "senha-forte-123", "engenharia")
        c.execute("UPDATE usuarios SET criado_em=?", (criado_em,))
        c.commit()
        return uid
    finally:
        c.close()


def test_servidor_le_a_conversa_de_quem_enviou_sem_ninguem_logado(api, tmp_path):
    cl, cid, _ = api
    _engenheira()
    mid, eid, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa)
    assert _rodada() == 1
    assert _rodada() == 0                                   # a mesma mensagem nao entra duas vezes
    r = _linha("SELECT medicao_id, envio_id, lida_por FROM medicao_respostas_orgao")
    assert r == {"medicao_id": mid, "envio_id": eid, "lida_por": 1}     # lida com a conta de quem enviou
    _entrar(cl, "engenheira@lotufo.com")                    # quem nao enviou recebe o aviso
    assert [x["medicao_id"] for x in cl.get("/api/correio/respostas/nao-vistas").json()] == [mid]


def test_servidor_le_a_conversa_de_outra_pessoa_com_a_conta_dela(api, tmp_path):
    cl, cid, _ = api
    uid = _engenheira()
    mid, eid, conversa = _enviada(cl, cid)
    c = db.get_conn()
    c.execute("UPDATE envios SET usuario_id=? WHERE id=?", (uid, eid)); c.commit(); c.close()
    _resposta_simulada(tmp_path, conversa)
    assert cl.post("/api/correio/respostas/ler").json() == {"novas": []}      # a tela do admin nao le a conversa dela
    assert _rodada() == 1
    assert _linha("SELECT lida_por FROM medicao_respostas_orgao")["lida_por"] == uid


def test_resposta_na_conversa_da_nota_que_levou_duas_medicoes_aparece_nas_duas(api, tmp_path):
    cl, cid, _ = api
    m1, m2 = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    eid = _envio_da_medicao("protocolo", "conversa-nota-1", m2, m1)
    _resposta_simulada(tmp_path, "conversa-nota-1", assunto="RES: nota fiscal", texto="Protocolado.")
    assert _rodada() == 1
    r = _linha("SELECT medicao_id, envio_id FROM medicao_respostas_orgao")
    assert r == {"medicao_id": min(m1, m2), "envio_id": eid}          # uma linha so', na medicao de menor id
    for m in (m1, m2):
        assert [x["assunto"] for x in cl.get(f"/api/medicoes/{m}/respostas-orgao").json()] == ["RES: nota fiscal"]
    (aviso,) = cl.get("/api/correio/respostas/nao-vistas").json()
    assert (aviso["medicao_id"], aviso["orgao"]) == (min(m1, m2), "SINFRA")
    # o aviso e' o da medicao em que a resposta foi gravada: marcar pela outra nao o apaga (segunda revisao da #957)
    ate = _linha("SELECT id FROM medicao_respostas_orgao")["id"]
    assert cl.post(f"/api/correio/respostas/vistas/{max(m1, m2)}", json={"ate": ate}).json() == {"marcadas": 0}
    assert cl.post(f"/api/correio/respostas/vistas/{min(m1, m2)}", json={"ate": ate}).json() == {"marcadas": 1}
    assert cl.get("/api/correio/respostas/nao-vistas").json() == []


def test_resposta_na_conversa_do_espelho_e_do_faturamento(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("espelho", "conversa-espelho-1", mid)
    _resposta_simulada(tmp_path, "conversa-espelho-1", de="faturamento@lotufo.com", nome="Faturamento",
                       texto="Nota emitida.")
    assert _rodada() == 1
    (aviso,) = cl.get("/api/correio/respostas/nao-vistas").json()
    assert (aviso["medicao_id"], aviso["orgao"]) == (mid, "Faturamento")


def test_envio_de_outro_tipo_ou_de_medicao_fechada_nao_e_lido(api, tmp_path):
    cl, cid, _ = api
    aberta, fechada = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='recebida' WHERE id=?", (fechada,)); c.commit(); c.close()
    _envio_da_medicao("cobranca_certidoes", "conversa-cobranca", aberta)
    _envio_da_medicao("protocolo", "conversa-fechada", fechada)
    for conversa in ("conversa-cobranca", "conversa-fechada"):
        _resposta_simulada(tmp_path, conversa)
    assert _rodada() == 0
    assert _linha("SELECT COUNT(*) AS n FROM medicao_respostas_orgao")["n"] == 0


def test_microsoft_recusa_a_conta_na_leitura_grava_a_recusa(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    _enviada(cl, cid)

    def recusado(self, conversa_id):
        raise graph.TokenRecusado("invalid_grant")
    monkeypatch.setattr(correio.CorreioSimulado, "mensagens_da_conversa", recusado)
    assert _rodada() == 0
    assert _linha("SELECT usuario_id FROM conta_microsoft_recusas") == {"usuario_id": 1}


def test_conta_recusada_ou_sem_conexao_fica_fora_da_rodada(api, monkeypatch):
    cl, cid, _ = api
    _enviada(cl, cid)
    c = db.get_conn()
    try:
        assert [u["id"] for u in respostas_orgao.quem_le(c)] == [1]
        monkeypatch.setattr(respostas_orgao.falhas_envio, "situacao_da_conta",
                            lambda conn, uid: {"recusada_em": "2026-12-07T10:00:00-04:00"})
        assert respostas_orgao.quem_le(c) == []
        monkeypatch.undo()
        monkeypatch.setattr(respostas_orgao, "_pode_ler", lambda uid: False)
        assert respostas_orgao.quem_le(c) == []
        c.execute("UPDATE usuarios SET ativo=0")
        monkeypatch.undo()
        assert respostas_orgao.quem_le(c) == []
    finally:
        c.close()


def test_falha_de_uma_pessoa_nao_impede_a_rodada(api, monkeypatch):
    cl, cid, _ = api
    _enviada(cl, cid)
    monkeypatch.setattr(respostas_orgao, "ler", lambda conn, u: (_ for _ in ()).throw(RuntimeError("quebrou")))
    assert _rodada() == 0


def test_migracao_117_respostas_antigas_vistas_por_todos_menos_a_que_quem_enviou_nao_viu(api, tmp_path):
    cl, cid, _ = api
    uid = _engenheira()
    m1, _, c1 = _enviada(cl, cid)
    m2, _, c2 = _enviada(cl, cid, numero=2)
    _resposta_simulada(tmp_path, c1)
    _resposta_simulada(tmp_path, c2)
    cl.post("/api/correio/respostas/ler")
    c = db.get_conn()
    try:
        c.execute("DELETE FROM medicao_respostas_vistas")
        c.execute("UPDATE medicao_respostas_orgao SET vista_em=datetime('now') WHERE medicao_id=?", (m1,))
        sql = (Path(db.MIGRATIONS_DIR) / "117_respostas_vistas_por_pessoa.sql").read_text(encoding="utf-8")
        c.executescript(sql)
        c.executescript(sql)        # idempotente
        vistas = {(r["medicao_id"], r["usuario_id"]) for r in c.execute(
            "SELECT r.medicao_id, v.usuario_id FROM medicao_respostas_vistas v "
            "JOIN medicao_respostas_orgao r ON r.id=v.resposta_id")}
    finally:
        c.close()
    assert vistas == {(m1, 1), (m1, uid), (m2, uid)}        # a m2, nao vista por quem enviou, continua avisando


def test_link_do_siga_e_planilha_na_conversa_da_nota_ou_do_espelho_nao_viram_processo_nem_versao(api, tmp_path, com_siga):
    """Segunda revisao da #957: na conversa da nota o link e' o do processo do pagamento, e o espelho e' do
    faturamento. So' a conversa da planilha liga o processo da analise e traz a planilha que vira versao."""
    cl, cid, _ = api
    m1, m2 = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    _envio_da_medicao("protocolo", "conversa-nota-siga", m1)
    _envio_da_medicao("espelho", "conversa-espelho-siga", m2)
    for conversa in ("conversa-nota-siga", "conversa-espelho-siga"):
        _resposta_simulada(tmp_path, conversa, texto=f"Protocolada. Acompanhe: {LINK_SIGA}", anexos=["planilha.xlsx"])
        (tmp_path / "sim" / "respostas" / conversa / "planilha.xlsx").write_bytes(b"PK nao importa")
    assert _rodada() == 2
    assert _linha("SELECT COUNT(*) AS n FROM siga_processos")["n"] == 0
    assert _linha("SELECT COUNT(*) AS n FROM medicao_resposta_planilhas")["n"] == 0
    assert _linha("SELECT COUNT(*) AS n FROM medicao_respostas_orgao WHERE siga_processo_id IS NOT NULL")["n"] == 0
    # o nome do anexo fica na resposta
    (x,) = cl.get(f"/api/medicoes/{m1}/respostas-orgao").json()
    assert x["anexos"] == ["planilha.xlsx"] and x["planilhas"] == []


def test_no_dia_do_envio_do_espelho_a_conversa_dele_e_lida_de_minuto_em_minuto(api, tmp_path):
    """Decisao do dono de 09/12/2026: entre duas rodadas inteiras (10 min), o passo de 1 minuto le so' a conversa do
    espelho enviado hoje, com medicao em que a nota ainda se valida; a de ontem e as outras esperam a rodada inteira."""
    cl, cid, _ = api
    hoje, ontem, outra = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2), _planilha(cl, cid, numero=3)
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id IN (?,?)", (hoje, ontem))
    c.commit(); c.close()
    e_hoje = _envio_da_medicao("espelho", "conversa-espelho-hoje", hoje)
    e_ontem = _envio_da_medicao("espelho", "conversa-espelho-ontem", ontem)
    _envio_da_medicao("protocolo", "conversa-nota-hoje", outra)
    c = db.get_conn()
    c.execute("UPDATE envios SET enviado_em=datetime('now','-30 hours') WHERE id=?", (e_ontem,))
    c.commit()
    try:
        assert respostas_orgao.espelhos_de_hoje(c) == {e_hoje}
        for conversa in ("conversa-espelho-hoje", "conversa-espelho-ontem", "conversa-nota-hoje"):
            _resposta_simulada(tmp_path, conversa, de="faturamento@lotufo.com", nome="Faturamento")
        assert respostas_orgao.passo(c, 60) == (1, False)            # no meio: so' a do espelho de hoje
        assert _linha("SELECT envio_id FROM medicao_respostas_orgao") == {"envio_id": e_hoje}
        assert respostas_orgao.passo(c, 120) == (0, False)           # a mesma mensagem nao entra de novo
        assert respostas_orgao.passo(c, 600) == (2, True)            # a rodada inteira le as outras
        # a medicao que ja' saiu do espelho e da nota emitida deixa de ser lida de minuto em minuto
        c.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (hoje,)); c.commit()
        assert respostas_orgao.espelhos_de_hoje(c) == set()
    finally:
        c.close()


def test_sem_espelho_enviado_hoje_o_passo_do_minuto_nao_le_nada(api, tmp_path, monkeypatch):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1")
    chamadas = []
    monkeypatch.setattr(respostas_orgao, "rodada", lambda conn, so=None: chamadas.append(so) or 0)
    c = db.get_conn()
    try:
        assert respostas_orgao.passo(c, 60) == (0, False) and chamadas == []
        assert respostas_orgao.passo(c, 600) == (0, True) and chamadas == [None]
    finally:
        c.close()


# --- o aviso automatico do servidor de e-mail nao e' resposta do orgao --------------------------------------------

def _titulos_do_sino(cl) -> list[str]:
    return [i["titulo"] for i in cl.get("/api/sino").json()["itens"]]


def test_email_da_nota_devolvido_aparece_como_nao_entregue_e_nao_como_resposta(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1", de="postmaster@orgao-a.exemplo.com.br", nome="Correio",
                       assunto="Não entregue: nota fiscal", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    assert _rodada() == 1
    assert _titulos_do_sino(cl) == ["E-mail não entregue: confira o endereço"]
    (x,) = cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()
    assert x["aviso_automatico"] == "nao_entregue"
    c = db.get_conn()
    try:        # a janela do primeiro acesso do dia tambem nao diz que o orgao respondeu
        assert janela_do_dia.novidades(c, datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)) == []
    finally:
        c.close()


def test_aviso_de_atraso_nao_diz_que_o_email_voltou(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1", de="postmaster@orgao-a.exemplo.com.br", assunto="Entrega atrasada: nota",
                       texto="A mensagem ainda não foi entregue. O servidor continua tentando.")
    _rodada()
    assert _titulos_do_sino(cl) == ["Aviso do servidor de e-mail: confira a entrega"]
    assert cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()[0]["aviso_automatico"] == "aviso"


def test_orgao_que_respondeu_e_outro_endereco_devolvido_num_aviso_so(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de="postmaster@orgao-a.exemplo.com.br",
                       assunto="Undeliverable: nota fiscal", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    assert _rodada() == 2
    assert _titulos_do_sino(cl) == ["SINFRA respondeu, e um e-mail não foi entregue"]
    assert {x["remetente"]: x["aviso_automatico"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()} == {
        "fiscal@orgao-a.exemplo.com.br": None, "postmaster@orgao-a.exemplo.com.br": "nao_entregue"}


def test_planilha_citada_no_aviso_automatico_nao_vira_versao(api, tmp_path):
    from tests.test_versoes_planilha import _medicao, _planilha_lida, _resposta_com_planilha
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida(), de="postmaster@orgao-a.exemplo.com.br",
                           assunto="Não entregue: medição")
    assert _rodada() == 1
    assert [v["versao"] for v in _medicao(cl, mid)["planilhas"]] == [1]

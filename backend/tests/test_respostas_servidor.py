"""Respostas lidas pelo servidor e nas conversas da nota e do espelho (issue #957, P11 e P26)."""
import contextlib
import datetime
import io
import json
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

from app import correio, db, graph, janela_do_dia, respostas_orgao
from tests.test_api_planilha_envio import (  # noqa: F401
    LINK_SIGA, _enviada, _entrar, _linha, _planilha, _resposta_simulada, api, com_siga)


def _envio_da_medicao(tipo: str, conversa: str, *medicoes: int, usuario_id: int = 1) -> int:
    c = db.get_conn()
    try:
        eid = correio.registrar_envio(c, usuario_id, tipo, "admin@lotufo.com", [], [], "Envio", None, [],
                                      conversa_id=conversa)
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


def test_orgao_que_respondeu_e_outro_endereco_devolvido_sao_dois_avisos(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de="postmaster@orgao-a.exemplo.com.br",
                       assunto="Undeliverable: nota fiscal", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    assert _rodada() == 2
    assert sorted(_titulos_do_sino(cl)) == ["E-mail não entregue: confira o endereço", "SINFRA respondeu"]
    assert {x["remetente"]: x["aviso_automatico"] for x in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()} == {
        "fiscal@orgao-a.exemplo.com.br": None, "postmaster@orgao-a.exemplo.com.br": "nao_entregue"}


def test_resposta_antiga_do_faturamento_nao_vira_resposta_do_orgao_quando_a_nota_volta(api, tmp_path):
    """A resposta ao espelho ainda nao vista e a nota devolvida: duas linhas, cada uma com quem escreveu, o passo onde
    aparece e o proprio visto."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _envio_da_medicao("espelho", "conversa-espelho-1", mid)
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-espelho-1", de="faturamento@lotufo.com", assunto="RES: espelho",
                       recebida_em="2026-11-10T14:00:00Z", texto="Segue a nota.")
    _resposta_simulada(tmp_path, "conversa-nota-1", de="postmaster@orgao-a.exemplo.com.br", recebida_em="2026-11-12T14:00:00Z",
                       assunto="Não entregue: nota fiscal", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    assert _rodada() == 2

    def linhas():
        return [(i["titulo"], i["destino"]["passo"]) for i in cl.get("/api/sino").json()["itens"]]
    devolvida, faturamento = ("E-mail não entregue: confira o endereço", "analise"), ("Faturamento respondeu", "notas")
    assert linhas() == [devolvida, faturamento]
    # dispensar o e-mail devolvido, mais novo, nao da' a resposta do faturamento como vista
    (i, _) = cl.get("/api/sino").json()["itens"]
    r = cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": i["ate"], "grupo": i["grupo"]})
    assert r.json() == {"marcadas": 1} and linhas() == [faturamento]


def test_espelho_devolvido_leva_ao_passo_notas(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    for conversa, tipo in (("conversa-espelho-1", "espelho"), ("conversa-nota-1", "protocolo")):
        _envio_da_medicao(tipo, conversa, mid)
        _resposta_simulada(tmp_path, conversa, de="postmaster@lotufo.com", assunto="Não entregue: envio", texto="550 5.1.1")
    assert _rodada() == 2
    assert sorted(i["destino"]["passo"] for i in cl.get("/api/sino").json()["itens"]) == ["analise", "notas"]


def test_planilha_citada_no_aviso_automatico_nao_vira_versao(api, tmp_path):
    from tests.test_versoes_planilha import _medicao, _planilha_lida, _resposta_com_planilha
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _resposta_com_planilha(tmp_path, conversa, _planilha_lida(), de="postmaster@orgao-a.exemplo.com.br",
                           assunto="Não entregue: medição")
    assert _rodada() == 1
    assert [v["versao"] for v in _medicao(cl, mid)["planilhas"]] == [1]


# --- a conversa que ninguem le: quem enviou foi desativado ou esta' sem a conta Microsoft -------------------------

def _enviada_pela_engenheira(cl, cid, uid, **kw):
    mid, eid, conversa = _enviada(cl, cid, **kw)
    c = db.get_conn()
    c.execute("UPDATE envios SET usuario_id=? WHERE id=?", (uid, eid)); c.commit(); c.close()
    return mid, conversa


def _sem_leitura(cl, cid) -> dict:
    return {m["id"]: m["respostas_sem_leitura"] for m in cl.get(f"/api/contratos/{cid}/medicoes").json()}


def test_desativar_quem_enviou_avisa_quem_opera_que_a_resposta_nao_entra(api, tmp_path):
    cl, cid, _ = api
    uid = _engenheira()
    mid, conversa = _enviada_pela_engenheira(cl, cid, uid)
    assert cl.get("/api/sino").json()["itens"] == []
    assert cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False}).status_code == 200
    _resposta_simulada(tmp_path, conversa, texto="Falta a certidão.")
    assert _rodada() == 0                                   # a conta de quem saiu nao e' usada
    assert _titulos_do_sino(cl) == ["1 medição com as respostas por e-mail sem leitura"]
    (item,) = cl.get("/api/sino").json()["itens"]
    assert item["tipo"] == "falha" and item["objeto"].startswith("Conta de Engenheira da obra desativada: ")
    assert item["destino"] == {"tipo": "medicao", "contrato_id": cid, "medicao_id": mid}
    assert _sem_leitura(cl, cid) == {mid: [{"nome": "Engenheira da obra", "motivo": "desativada", "de": "orgao"}]}
    # reativada, a resposta entra e o aviso some
    assert cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": True}).status_code == 200
    assert _rodada() == 1
    assert _titulos_do_sino(cl) == ["SINFRA respondeu"] and _sem_leitura(cl, cid) == {mid: None}


def test_outra_pessoa_que_escreveu_na_conversa_ou_depois_dela_mantem_a_leitura(api):
    """A conversa se le pela caixa de qualquer pessoa que mandou e-mail do sistema nela; e o e-mail mais novo, noutra
    conversa, e' o que o orgao responde."""
    cl, cid, _ = api
    uid = _engenheira()
    m1, conversa = _enviada_pela_engenheira(cl, cid, uid)
    m2, _ = _enviada_pela_engenheira(cl, cid, uid, numero=2)
    m3, _ = _enviada_pela_engenheira(cl, cid, uid, numero=3)
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    _envio_da_medicao("protocolo", conversa, m1)
    _envio_da_medicao("protocolo", "conversa-nova", m2)
    lidas = _sem_leitura(cl, cid)
    assert (lidas[m1], lidas[m2], lidas[m3][0]["motivo"]) == (None, None, "desativada")
    c = db.get_conn()                                       # a medicao encerrada nao espera resposta
    c.execute("UPDATE medicoes SET estado='recebida' WHERE id=?", (m3,)); c.commit(); c.close()
    assert _sem_leitura(cl, cid)[m3] is None and cl.get("/api/sino").json()["itens"] == []


def _complemento(conversa, mid):
    eid = _envio_da_medicao("planilha_complemento", conversa)
    c = db.get_conn()
    c.execute("INSERT INTO medicao_complemento_envios (medicao_id, envio_id) VALUES (?,?)", (mid, eid)); c.commit(); c.close()


def test_complemento_do_colega_noutra_conversa_nao_esconde_que_ninguem_le_a_da_planilha(api, tmp_path):
    """O complemento so' acrescenta documentos: o orgao ainda responde ao e-mail da planilha. Aprovada a medicao, ou com
    uma planilha nova mandada depois, a conversa antiga ja' nao espera resposta."""
    cl, cid, _ = api
    uid = _engenheira()
    url = f"/api/admin/usuarios/{uid}/respostas-esperadas"
    m1, conversa = _enviada_pela_engenheira(cl, cid, uid)
    m2, _ = _enviada_pela_engenheira(cl, cid, uid, numero=2)
    for m in (m1, m2):
        _complemento(f"conversa-complemento-{m}", m)
    assert cl.get(url).json()["medicoes"] == 2
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    _resposta_simulada(tmp_path, conversa, texto="Falta a memória de cálculo.")
    assert _rodada() == 0
    aviso = [{"nome": "Engenheira da obra", "motivo": "desativada", "de": "orgao"}]
    assert _sem_leitura(cl, cid) == {m1: aviso, m2: aviso}
    assert _titulos_do_sino(cl) == ["2 medições com as respostas por e-mail sem leitura"]
    _estado(m1, "boletim_recebido")
    assert _sem_leitura(cl, cid) == {m1: None, m2: aviso}
    c = db.get_conn()
    v1 = dict(c.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=?", (m2,)).fetchone())
    v2 = {**v1, "id": None, "versao": 2, "motivo": "Rev01"}
    v2 = c.execute(f"INSERT INTO medicao_planilhas ({','.join(v2)}) VALUES ({','.join('?' * len(v2))})", (*v2.values(),)).lastrowid
    c.commit(); c.close()
    eid = _envio_da_medicao("planilha", "conversa-da-revisao")
    c = db.get_conn()
    c.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_id) VALUES (?,?,?)",
              (m2, v2, eid))
    c.commit(); c.close()
    assert _sem_leitura(cl, cid) == {m1: None, m2: None}


def test_colega_ve_que_a_conta_microsoft_de_quem_enviou_parou_a_leitura(api, tmp_path, monkeypatch):
    from app import falhas_envio
    cl, cid, _ = api
    uid = _engenheira()
    mid, _ = _enviada_pela_engenheira(cl, cid, uid)
    tokens = tmp_path / "tokens"
    tokens.mkdir()
    monkeypatch.delenv("DASH_GRAPH_SIMULADOR")
    monkeypatch.setenv("DASH_GRAPH_CLIENT_ID", "00000000-0000-0000-0000-000000000000")
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tokens))
    (tokens / "usuario-1.txt").write_text("ficticio", encoding="utf-8")
    assert _titulos_do_sino(cl) == ["1 medição com as respostas por e-mail sem leitura"]
    assert _sem_leitura(cl, cid)[mid][0]["motivo"] == "desconectada"
    (tokens / f"usuario-{uid}.txt").write_text("ficticio", encoding="utf-8")
    assert _sem_leitura(cl, cid)[mid] is None
    c = db.get_conn()
    falhas_envio.marcar_recusa(c, uid, tokens / f"usuario-{uid}.txt"); c.close()
    assert _sem_leitura(cl, cid)[mid][0]["motivo"] == "recusada"
    _entrar(cl, "engenheira@lotufo.com")                    # ela mesma ja' tem o aviso da propria conta
    assert _titulos_do_sino(cl) == ["Conta Microsoft: precisa reconectar"]


def test_antes_de_desativar_a_administracao_ve_quantas_medicoes_dependem_da_pessoa(api):
    cl, cid, _ = api
    uid = _engenheira()
    url = f"/api/admin/usuarios/{uid}/respostas-esperadas"
    assert cl.get(url).json()["medicoes"] == 0
    _enviada_pela_engenheira(cl, cid, uid)
    _enviada_pela_engenheira(cl, cid, uid, numero=2)
    _enviada(cl, cid, numero=3)                             # a de outra pessoa nao depende dela
    assert cl.get(url).json()["medicoes"] == 2
    assert cl.get("/api/admin/usuarios/999/respostas-esperadas").status_code == 404
    _entrar(cl, "engenheira@lotufo.com")
    assert cl.get(url).status_code == 403


def test_antes_de_desativar_a_administracao_ve_os_emails_automaticos_que_param(api):
    cl, _, _ = api
    uid = _engenheira()
    c = db.get_conn()
    for chave, logins in (("cobranca_certidoes", ["engenheira@lotufo.com"]), ("copia_dono", ["admin@lotufo.com"]),
                          ("alertas_seguranca", ["engenheira@lotufo.com", "admin@lotufo.com"])):       # outra pessoa assume
        c.execute("INSERT OR REPLACE INTO cadastro_geral (chave, valor) VALUES (?,?)",
                  (chave, json.dumps({"para": ["alguem@exemplo.com.br"], "enviada_por": logins})))
    c.commit(); c.close()
    url = f"/api/admin/usuarios/{uid}/respostas-esperadas"
    assert cl.get(url).json() == {"medicoes": 0, "emails": ["Cobrança de certidões"]}
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    assert cl.get(url).json()["emails"] == []               # ja' parou


def _estado(mid, estado):
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado=? WHERE id=?", (estado, mid)); c.commit(); c.close()


def test_espelho_mandado_por_um_colega_nao_esconde_que_ninguem_le_a_conversa_do_orgao(api, tmp_path):
    """A conversa do orgao e a do faturamento sao duas: o espelho, mais novo e lido pela conta do colega, nao diz nada
    sobre a resposta do orgao na conversa da planilha."""
    cl, cid, _ = api
    uid = _engenheira()
    mid, conversa = _enviada_pela_engenheira(cl, cid, uid)
    _estado(mid, "espelho_enviado")
    _envio_da_medicao("espelho", "conversa-espelho-1", mid)
    assert cl.get(f"/api/admin/usuarios/{uid}/respostas-esperadas").json()["medicoes"] == 1
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    _resposta_simulada(tmp_path, conversa, texto="Falta a certidão até sexta.")
    assert _rodada() == 0
    assert _sem_leitura(cl, cid)[mid] == [{"nome": "Engenheira da obra", "motivo": "desativada", "de": "orgao"}]
    assert _titulos_do_sino(cl) == ["1 medição com as respostas por e-mail sem leitura"]


def test_quem_mandou_a_planilha_e_o_espelho_conta_uma_medicao_so(api):
    cl, cid, _ = api
    uid = _engenheira()
    mid, _ = _enviada_pela_engenheira(cl, cid, uid)
    _estado(mid, "espelho_enviado")
    _envio_da_medicao("espelho", "conversa-espelho-1", mid, usuario_id=uid)
    assert cl.get(f"/api/admin/usuarios/{uid}/respostas-esperadas").json()["medicoes"] == 1
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    assert [x["de"] for x in _sem_leitura(cl, cid)[mid]] == ["orgao", "faturamento"]
    assert _titulos_do_sino(cl) == ["1 medição com as respostas por e-mail sem leitura"]


def test_espelho_ja_respondido_nao_avisa_que_a_resposta_nao_entra(api, tmp_path):
    """O orgao escreve na conversa da planilha, lida; na do espelho ninguem espera mais nada: a nota ja' saiu."""
    cl, cid, _ = api
    uid = _engenheira()
    mid, _, conversa = _enviada(cl, cid)
    _envio_da_medicao("espelho", "conversa-espelho-1", mid, usuario_id=uid)
    _estado(mid, "espelho_enviado")
    url = f"/api/admin/usuarios/{uid}/respostas-esperadas"
    assert cl.get(url).json()["medicoes"] == 1            # a nota ainda nao chegou: a resposta dele se espera
    _estado(mid, "protocolada")
    assert cl.get(url).json()["medicoes"] == 0
    cl.put(f"/api/admin/usuarios/{uid}", json={"ativo": False})
    _resposta_simulada(tmp_path, conversa, texto="Falta o comprovante.")
    assert _rodada() == 1
    assert _sem_leitura(cl, cid)[mid] is None and _titulos_do_sino(cl) == ["SINFRA respondeu"]


# --- a pagina da medicao diz que o e-mail da nota voltou ----------------------------------------------------------

def _nota_devolvida(cl, cid, tmp_path, *medicoes, conversa="conversa-nota-1", para='["antigo@orgao-a.exemplo.com.br"]'):
    for m in medicoes:
        _estado(m, "protocolada")
    eid = _envio_da_medicao("protocolo", conversa, *medicoes)
    c = db.get_conn()
    c.execute("UPDATE envios SET para=? WHERE id=?", (para, eid)); c.commit(); c.close()
    _resposta_simulada(tmp_path, conversa, de="postmaster@orgao-a.exemplo.com.br", assunto="Não entregue: nota fiscal",
                       recebida_em="2026-11-10T14:00:00Z", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    _rodada()
    return eid


def _devolvidas(cl, cid) -> dict:
    return {m["id"]: m["nota_devolvida"] for m in cl.get(f"/api/contratos/{cid}/medicoes").json()}


def test_nota_devolvida_fica_na_pagina_depois_de_dispensar_o_sino(api, tmp_path):
    cl, cid, _ = api
    m1, m2, m3 = (_planilha(cl, cid, numero=n) for n in (1, 2, 3))
    eid = _nota_devolvida(cl, cid, tmp_path, m1, m2)        # o mesmo e-mail levou duas medicoes
    (i,) = cl.get("/api/sino").json()["itens"]
    cl.post(f"/api/correio/respostas/vistas/{i['medicao_id']}", json={"ate": i["ate"], "grupo": i["grupo"]})
    assert cl.get("/api/sino").json()["itens"] == []
    aviso = {"envio_id": eid, "para": "antigo@orgao-a.exemplo.com.br", "parcial": False}
    assert _devolvidas(cl, cid) == {m1: aviso, m2: aviso, m3: None}
    # a nota mandada de novo pelo sistema noutro e-mail: vale o ultimo
    _envio_da_medicao("protocolo", "conversa-nota-2", m1)
    assert _devolvidas(cl, cid) == {m1: None, m2: aviso, m3: None}
    _estado(m2, "recebida")
    assert _devolvidas(cl, cid)[m2] is None


def test_nota_devolvida_por_um_de_varios_destinatarios_e_parcial(api, tmp_path):
    """Conta quem e' de fora: a copia que ficou na empresa nao entrega a nota ao orgao."""
    cl, cid, _ = api
    m1, m2 = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    _nota_devolvida(cl, cid, tmp_path, m1, conversa="conversa-1",
                    para='["antigo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"]')
    _nota_devolvida(cl, cid, tmp_path, m2, conversa="conversa-2",
                    para='["antigo@orgao-a.exemplo.com.br", "engenharia@lotufo.com"]')
    assert {m: x["parcial"] for m, x in _devolvidas(cl, cid).items()} == {m1: True, m2: False}


def test_planilha_devolvida_por_um_de_varios_enderecos_fica_na_pagina_ate_sair_de_novo(api, tmp_path):
    """Com mais de um endereco a medicao nao volta sozinha a' planilha gerada: o alto da pagina diz quem nao recebeu."""
    cl, cid, _ = api
    mid, eid, conversa = _enviada(cl, cid)
    da_medicao = lambda: next(m for m in cl.get(f"/api/contratos/{cid}/medicoes").json() if m["id"] == mid)
    c = db.get_conn()
    c.execute("UPDATE envios SET para=?, copia='[]', enviado_em='2026-11-10 13:00:00' WHERE id=?",
              ('["antigo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"]', eid)); c.commit(); c.close()
    _resposta_simulada(tmp_path, conversa, de="postmaster@orgao-a.exemplo.com.br", assunto="Não entregue: planilha",
                       recebida_em="2026-11-10T14:00:00Z", texto="550 5.1.1 antigo@orgao-a.exemplo.com.br")
    _rodada()
    m = da_medicao()
    assert (m["estado"], m["planilha_devolvida"]) == (
        "planilha_enviada", {"envio_id": eid, "para": "antigo@orgao-a.exemplo.com.br", "parcial": True})
    assert m["nota_devolvida"] is None
    # encaminhada pelo Outlook, na mesma conversa
    _resposta_simulada(tmp_path, conversa, nome="002", de="admin@lotufo.com", recebida_em="2026-11-10T15:00:00Z")
    _rodada()
    assert da_medicao()["planilha_devolvida"] is None


def test_copia_da_empresa_devolvida_nao_diz_que_a_nota_voltou(api, tmp_path):
    """Quem voltou foi o endereco de um colega em copia: o orgao recebeu."""
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _estado(mid, "protocolada")
    eid = _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    c = db.get_conn()
    c.execute("UPDATE envios SET para=?, copia=? WHERE id=?",
              ('["fiscal@orgao-a.exemplo.com.br"]', '["Quem.Saiu@lotufo.com"]', eid)); c.commit(); c.close()
    _resposta_simulada(tmp_path, "conversa-nota-1", de="postmaster@lotufo.com", assunto="Não entregue: nota fiscal",
                       texto="A mensagem para quem.saiu@lotufo.com não foi entregue. 550 5.1.1")
    assert _rodada() == 1 and _devolvidas(cl, cid)[mid] is None


def test_nota_que_chegou_por_outro_caminho_deixa_de_avisar(api, tmp_path):
    """O orgao escreveu na conversa, a empresa mandou de novo por ela no Outlook, ou alguem registrou o novo envio."""
    cl, cid, _ = api
    m1, m2, m3, m4 = (_planilha(cl, cid, numero=n) for n in (1, 2, 3, 4))
    for m in (m1, m2, m3, m4):
        _nota_devolvida(cl, cid, tmp_path, m, conversa=f"conversa-{m}")
    # um colega comentar antes do aviso nao entrega a nota
    _resposta_simulada(tmp_path, f"conversa-{m4}", nome="002", de="colega@lotufo.com", recebida_em="2026-11-10T13:00:00Z")
    _resposta_simulada(tmp_path, f"conversa-{m1}", nome="002", de="fiscal@orgao-a.exemplo.com.br",
                       recebida_em="2026-11-10T13:30:00Z", texto="Recebido.")
    _resposta_simulada(tmp_path, f"conversa-{m2}", nome="002", de="admin@lotufo.com", recebida_em="2026-11-10T15:00:00Z")
    _rodada()
    c = db.get_conn()
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, etapa, criado_em) "
              "VALUES (?, '2026-11-11', 'manual', 'nota', '2026-11-11 12:00:00')", (m3,)); c.commit(); c.close()
    assert [m for m, x in _devolvidas(cl, cid).items() if x] == [m4]


def test_aviso_de_atraso_da_nota_nao_diz_que_ela_voltou(api, tmp_path):
    cl, cid, _ = api
    mid = _planilha(cl, cid)
    _estado(mid, "protocolada")
    _envio_da_medicao("protocolo", "conversa-nota-1", mid)
    _resposta_simulada(tmp_path, "conversa-nota-1", de="postmaster@orgao-a.exemplo.com.br", assunto="Entrega atrasada: nota")
    assert _rodada() == 1 and _devolvidas(cl, cid)[mid] is None


# --- quem voltou, e quem conta como o orgao ------------------------------------------------------------------------

PROTOCOLO, FISCAL = "protocolo@orgao-a.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"
CONSORCIADA = "engenharia@consorciada.exemplo.com.br"


def _nota_enviada(cl, cid, para, copia=(), numero=1, conversa="conversa-nota-1") -> int:
    mid = _planilha(cl, cid, numero=numero)
    _estado(mid, "protocolada")
    eid = _envio_da_medicao("protocolo", conversa, mid)
    c = db.get_conn()
    c.execute("UPDATE envios SET para=?, copia=? WHERE id=?", (json.dumps(para), json.dumps(list(copia)), eid))
    c.commit(); c.close()
    return mid


def _voltou(tmp_path, texto, nome="001", em="2026-11-10T14:00:00Z", conversa="conversa-nota-1"):
    _resposta_simulada(tmp_path, conversa, nome=nome, de="postmaster@lotufo.com", assunto="Não entregue: nota fiscal",
                       recebida_em=em, texto=texto)


def _quem_voltou(cl, cid, mid):
    x = _devolvidas(cl, cid)[mid]
    return x and (x["para"], x["parcial"])


def test_todos_os_enderecos_do_orgao_que_voltaram_aparecem_e_nao_e_parcial(api, tmp_path):
    """O orgao trocou o dominio: os dois avisos somam, e a copia da empresa ou da consorciada nao entrega a nota ao orgao."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO, FISCAL], ["engenharia@lotufo.com", CONSORCIADA])
    _voltou(tmp_path, f"Sua mensagem para {FISCAL} não pôde ser entregue. 550 5.1.1")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) == (FISCAL, True)
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1", nome="002", em="2026-11-10T14:00:05Z")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) == (f"{PROTOCOLO} e {FISCAL}", False)


def test_um_aviso_so_com_varios_enderecos_soma_todos_ate_os_do_fim_do_texto(api, tmp_path):
    """O colega vem primeiro no texto, o endereco do orgao pode vir depois do trecho guardado ou so' no link do nome; o
    cabecalho do e-mail original, embaixo, cita quem recebeu e nao conta."""
    cl, cid, _ = api
    m1 = _nota_enviada(cl, cid, [PROTOCOLO, FISCAL], ["quem.saiu@lotufo.com"])
    original = f"Cabeçalhos de mensagem originais:\nTo: {PROTOCOLO}, {FISCAL}"
    _voltou(tmp_path, f"Não foi entregue a: quem.saiu@lotufo.com\n{'O endereço não existe. ' * 30}\nProtocolo<mailto:{PROTOCOLO}>"
                      f"\n550 5.1.1\n{original}")
    m2 = _nota_enviada(cl, cid, [PROTOCOLO, FISCAL], numero=2, conversa="conversa-nota-2")
    _voltou(tmp_path, f"Não foi entregue a: {PROTOCOLO}; {FISCAL}. 550 5.4.310\n{original}", conversa="conversa-nota-2")
    m3 = _nota_enviada(cl, cid, [PROTOCOLO, FISCAL], numero=3, conversa="conversa-nota-3")
    _voltou(tmp_path, f"A mensagem não foi entregue. 550 5.1.1\n{original}", conversa="conversa-nota-3")
    assert _rodada() == 3
    assert _quem_voltou(cl, cid, m1) == (PROTOCOLO, True)
    assert _quem_voltou(cl, cid, m2) == (f"{PROTOCOLO} e {FISCAL}", False)
    assert _quem_voltou(cl, cid, m3) == (None, True)          # o texto nao diz quem voltou: a tela tambem nao


def test_o_endereco_que_voltou_antes_do_reenvio_nao_conta_no_aviso_novo(api, tmp_path):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO, FISCAL])
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de="admin@lotufo.com", recebida_em="2026-11-10T15:00:00Z")
    _rodada()
    assert _quem_voltou(cl, cid, mid) is None
    _voltou(tmp_path, f"Sua mensagem para {FISCAL} não pôde ser entregue. 550 5.1.1", nome="003", em="2026-11-10T15:00:30Z")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) == (FISCAL, True)

@pytest.mark.parametrize("de, assunto", [
    (FISCAL, "Resposta automática: Nota fiscal"), (FISCAL, "Automatic reply: Nota fiscal"),
    (FISCAL, "Fora do escritório: Nota fiscal"), (CONSORCIADA, "RES: Nota fiscal")])
def test_ausencia_automatica_ou_consorciada_em_copia_nao_diz_que_a_nota_chegou(api, tmp_path, de, assunto):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], [FISCAL, CONSORCIADA])
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de=de, assunto=assunto, recebida_em="2026-11-10T14:01:00Z")
    assert _rodada() == 2 and _quem_voltou(cl, cid, mid) == (PROTOCOLO, True)
    # quem escreve do orgao apaga o aviso, mesmo que o endereco devolvido fosse outro
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="003", de="chefe@orgao-a.exemplo.com.br", assunto="RES: Nota fiscal",
                       recebida_em="2026-11-10T16:00:00Z", texto="Recebido.")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) is None


def test_orgao_que_escreve_apaga_o_aviso_da_consorciada_que_voltou(api, tmp_path):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], [CONSORCIADA])
    _voltou(tmp_path, f"Sua mensagem para {CONSORCIADA} não pôde ser entregue. 550 5.1.1")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) == (CONSORCIADA, True)
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", recebida_em="2026-11-10T16:00:00Z", texto="Recebido.")
    assert _rodada() == 1 and _quem_voltou(cl, cid, mid) is None


def test_ausencia_automatica_de_colega_em_copia_nao_e_mensagem_da_empresa(api, tmp_path):
    """A caixa do colega respondeu sozinha depois da devolucao: ninguem mandou a nota de novo."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], ["faturamento@lotufo.com"])
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de="faturamento@lotufo.com",
                       assunto="Resposta automática: nota fiscal", recebida_em="2026-11-10T14:00:12Z")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (PROTOCOLO, False)
    # o colega que escreve de verdade, ainda que respondendo a ela, mandou a nota de novo
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="003", de="faturamento@lotufo.com",
                       assunto="ENC: Resposta automática: nota fiscal", recebida_em="2026-11-10T15:00:00Z")
    _rodada()
    assert _quem_voltou(cl, cid, mid) is None


# --- o que voltou foi outra mensagem da conversa, e a nota chegou ---------------------------------------------------

def _enviada_em(mid, em):
    c = db.get_conn()
    c.execute("UPDATE envios SET enviado_em=? WHERE id=(SELECT envio_id FROM envio_medicoes WHERE medicao_id=?)", (em, mid))
    c.commit(); c.close()


def _mandou_pelo_outlook(tmp_path, nome, em, assunto):
    _resposta_simulada(tmp_path, "conversa-nota-1", nome=nome, de="admin@lotufo.com", recebida_em=em, assunto=assunto)


def _aviso_do_servidor(tmp_path, nome, em, assunto, texto):
    _resposta_simulada(tmp_path, "conversa-nota-1", nome=nome, de="postmaster@lotufo.com", recebida_em=em, assunto=assunto,
                       texto=texto)


@pytest.mark.parametrize("prefixo, aviso, quem", [
    ("RES: ", "Não entregue: RES: nota fiscal", PROTOCOLO),                     # a cobranca do pagamento
    ("RES: ", "Undeliverable: RE: nota fiscal", "financeiro@orgao-a.exemplo.com.br"),   # a um endereco novo
    ("ENC: ", "Não entregue: ENC: nota fiscal", "quem.saiu@lotufo.com"),        # encaminhada a quem saiu da empresa
    ("RES: ", "Delivery Status Notification (Failure)", PROTOCOLO)])            # o servidor que nao repete o assunto
def test_mensagem_posterior_devolvida_nao_diz_que_a_nota_voltou(api, tmp_path, prefixo, aviso, quem):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], ["engenharia@lotufo.com"])
    _enviada_em(mid, "2026-10-16 13:00:00")
    _mandou_pelo_outlook(tmp_path, "001", "2026-12-10T14:00:00Z", f"{prefixo}nota fiscal")
    _aviso_do_servidor(tmp_path, "002", "2026-12-10T14:00:20Z", aviso,
                       f"Sua mensagem para {quem} não pôde ser entregue. 552 5.2.2")
    _rodada()
    assert _devolvidas(cl, cid)[mid] is None


def test_cobranca_devolvida_por_quem_recebeu_a_nota_nao_conta_mesmo_com_outra_devolucao(api, tmp_path):
    """So' a consorciada nao recebeu a nota. A cobranca que volta do orgao nao diz que ele nao recebeu."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], [CONSORCIADA])
    _voltou(tmp_path, f"Sua mensagem para {CONSORCIADA} não pôde ser entregue. 550 5.1.1")
    _mandou_pelo_outlook(tmp_path, "002", "2026-12-10T14:00:00Z", "RES: nota fiscal")
    _aviso_do_servidor(tmp_path, "003", "2026-12-10T14:00:20Z", "Não entregue: RES: nota fiscal",
                       f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 552 5.2.2")
    _rodada()
    assert _quem_voltou(cl, cid, mid) is None


def test_quem_saiu_de_uma_lista_da_empresa_em_copia_nao_diz_que_a_nota_voltou(api, tmp_path):
    """Volta o endereco da pessoa, que nao estava escrito no e-mail: a copia era a lista."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], ["engenharia@lotufo.com"])
    _voltou(tmp_path, "Sua mensagem para quem.saiu@lotufo.com não pôde ser entregue.\n"
                      "Endereço do Remetente: admin@lotufo.com\n550 5.1.10")
    _rodada()
    assert _devolvidas(cl, cid)[mid] is None
    # o aviso que so' cita quem mandou, ou o proprio servidor, nao diz quem voltou: avisa
    _voltou(tmp_path, "A mensagem de admin@lotufo.com não foi entregue. Dúvidas: postmaster@lotufo.com. 550 5.1.1",
            nome="002")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (None, False)


@pytest.mark.parametrize("aviso", ["Não entregue: ENC: nota fiscal", "Delivery Status Notification (Failure)"])
@pytest.mark.parametrize("quem, para", [(PROTOCOLO, PROTOCOLO), ("protocol@orgao-a.exemplo.com.br", None)])
def test_nota_que_voltou_foi_reenviada_e_voltou_de_novo_continua_avisando(api, tmp_path, aviso, quem, para):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO])
    _enviada_em(mid, "2026-11-10 13:59:00")
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _mandou_pelo_outlook(tmp_path, "002", "2026-11-20T15:00:00Z", "ENC: nota fiscal")
    _rodada()
    assert _devolvidas(cl, cid)[mid] is None
    _aviso_do_servidor(tmp_path, "003", "2026-11-20T15:00:30Z", aviso,
                       f"Sua mensagem para {quem} não pôde ser entregue. 550 5.1.1")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (para, False)


def test_cobranca_que_volta_depois_do_reenvio_que_chegou_nao_reacende_o_aviso(api, tmp_path):
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO])
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _mandou_pelo_outlook(tmp_path, "002", "2026-11-10T15:00:00Z", "ENC: nota fiscal")            # chegou
    _mandou_pelo_outlook(tmp_path, "003", "2026-12-10T14:00:00Z", "RES: ENC: nota fiscal")       # a cobranca
    _aviso_do_servidor(tmp_path, "004", "2026-12-10T14:00:20Z", "Não entregue: RES: ENC: nota fiscal",
                       f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 552 5.2.2")
    _rodada()
    assert _devolvidas(cl, cid)[mid] is None


# --- o reenvio que tambem voltou, e o "Registrar novo envio" do aviso ----------------------------------------------

def _registrou_novo_envio(mid, em):
    c = db.get_conn()
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, etapa, criado_em) VALUES (?, ?, 'manual', 'nota', ?)",
              (mid, em[:10], em))
    c.commit(); c.close()


def _lida_em(nome, em):
    """A hora em que o sistema leu a mensagem: ele le a cada 10 minutos, e a devolucao chega em segundos."""
    c = db.get_conn()
    lidas = c.execute("UPDATE medicao_respostas_orgao SET criado_em=? WHERE mensagem_id=?",
                      (em, f"<conversa-nota-1-{nome}@simulado>")).rowcount
    c.commit(); c.close()
    assert lidas == 1


def test_reenvio_que_voltou_antes_do_registro_do_novo_envio_continua_avisando(api, tmp_path):
    """A pessoa reenvia, o reenvio volta em segundos, e ela clica em "Registrar novo envio" antes de o sistema ler a devolucao."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO])
    _enviada_em(mid, "2026-11-10 13:00:00")
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1", em="2026-11-10T13:00:20Z")
    _rodada()
    _mandou_pelo_outlook(tmp_path, "002", "2026-11-10T14:00:00Z", "ENC: nota fiscal")
    _aviso_do_servidor(tmp_path, "003", "2026-11-10T14:00:15Z", "Não entregue: ENC: nota fiscal",
                       f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _registrou_novo_envio(mid, "2026-11-10 14:02:00")
    assert _devolvidas(cl, cid)[mid] is None                # ninguem viu ainda que o reenvio voltou
    _rodada()
    _lida_em("003", "2026-11-10 14:10:00")
    assert _quem_voltou(cl, cid, mid) == (PROTOCOLO, False)
    # quem registra o novo envio depois de ver o aviso (entregou no balcao) o apaga
    _registrou_novo_envio(mid, "2026-11-10 16:00:00")
    assert _devolvidas(cl, cid)[mid] is None


@pytest.mark.parametrize("reenviou", [False, True], ids=["num e-mail novo", "pela conversa"])
def test_devolucao_da_nota_lida_depois_do_registro_do_novo_envio_nao_avisa(api, tmp_path, reenviou):
    """A pessoa viu a devolucao no Outlook, mandou de novo e registrou, tudo antes de o sistema ler: o reenvio chegou."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO])
    _enviada_em(mid, "2026-11-10 13:00:00")
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1", em="2026-11-10T13:00:20Z")
    if reenviou:
        _mandou_pelo_outlook(tmp_path, "002", "2026-11-10T13:05:00Z", "ENC: nota fiscal")
    _registrou_novo_envio(mid, "2026-11-10 13:06:00")
    _rodada()
    _lida_em("001", "2026-11-10 13:10:00")
    assert _devolvidas(cl, cid)[mid] is None


def test_mensagem_de_colega_na_conversa_nao_conta_como_reenvio_da_nota(api, tmp_path):
    """O "ok" do colega em copia apaga o aviso, como qualquer mensagem da empresa, mas nao mandou a nota: a cobranca que um
    mes depois volta do mesmo endereco diz que ele nunca a recebeu."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO], ["faturamento@lotufo.com"])
    _enviada_em(mid, "2026-11-10 13:00:00")
    _voltou(tmp_path, f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1", em="2026-11-10T13:00:20Z")
    _resposta_simulada(tmp_path, "conversa-nota-1", nome="002", de="faturamento@lotufo.com", assunto="RES: nota fiscal",
                       recebida_em="2026-11-10T13:30:00Z", texto="Ok, obrigado.")
    _rodada()
    assert _devolvidas(cl, cid)[mid] is None
    _mandou_pelo_outlook(tmp_path, "003", "2026-12-10T14:00:00Z", "RES: nota fiscal")
    _aviso_do_servidor(tmp_path, "004", "2026-12-10T14:00:20Z", "Não entregue: RES: nota fiscal",
                       f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 552 5.2.2")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (PROTOCOLO, False)


def test_devolucao_de_alguem_de_uma_lista_do_orgao_nao_afirma_que_a_nota_voltou(api, tmp_path):
    """O Para e' o endereco de um grupo do orgao, e a caixa de uma pessoa dele esta' cheia: os outros podem ter recebido."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, ["medicoes@orgao-a.exemplo.com.br"])
    _enviada_em(mid, "2026-11-10 13:00:00")
    _voltou(tmp_path, "Sua mensagem para fulano@orgao-a.exemplo.com.br não pôde ser entregue. 554 5.2.2 mailbox full",
            em="2026-11-10T13:00:40Z")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (None, True)
    # o proprio endereco do grupo voltou: ninguem recebeu
    _voltou(tmp_path, "Sua mensagem para medicoes@orgao-a.exemplo.com.br não pôde ser entregue. 550 5.1.1", nome="002",
            em="2026-11-10T13:00:50Z")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (None, False)


def test_servidor_que_desiste_de_entregar_depois_de_cinco_dias_ainda_avisa(api, tmp_path):
    """O servidor do orgao tenta por 5 dias e so' depois devolve, com o assunto dele e nao o da nota."""
    cl, cid, _ = api
    mid = _nota_enviada(cl, cid, [PROTOCOLO])
    _enviada_em(mid, "2026-11-10 13:00:00")
    _resposta_simulada(tmp_path, "conversa-nota-1", de="mailer-daemon@mx.orgao-a.exemplo.com.br",
                       assunto="Undelivered Mail Returned to Sender", recebida_em="2026-11-15T13:40:00Z",
                       texto=f"<{PROTOCOLO}>: 452 4.2.2 Over quota (in reply to RCPT TO command)")
    _rodada()
    assert _quem_voltou(cl, cid, mid) == (PROTOCOLO, False)


def test_marca_do_orgao_no_assunto_nao_confunde_a_cobranca_com_a_nota(api, tmp_path):
    """O servidor do orgao poe "[EXTERNO]" na frente do que vem de fora, e o "RES:" da cobranca deixa de abrir o assunto."""
    cl, cid, _ = api
    chegou, voltou = (_nota_enviada(cl, cid, [PROTOCOLO], numero=n, conversa=f"conversa-nota-{n}") for n in (1, 2))
    for m in (chegou, voltou):
        _enviada_em(m, "2026-11-10 13:00:00")
    _mandou_pelo_outlook(tmp_path, "001", "2026-12-10T14:00:00Z", "RES: nota fiscal")
    _aviso_do_servidor(tmp_path, "002", "2026-12-10T14:00:20Z", "Não entregue: [EXTERNO] RES: nota fiscal",
                       f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 552 5.2.2")
    _resposta_simulada(tmp_path, "conversa-nota-2", de="postmaster@lotufo.com", assunto="Não entregue: [EXTERNO] nota fiscal",
                       recebida_em="2026-11-10T13:00:20Z", texto=f"Sua mensagem para {PROTOCOLO} não pôde ser entregue. 550 5.1.1")
    _rodada()
    assert _quem_voltou(cl, cid, chegou) is None                        # a cobranca, um mes depois
    assert _quem_voltou(cl, cid, voltou) == (PROTOCOLO, False)


# --- a conversa que nao se le ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("no_lugar_de, pedidas, lidas", [
    ("uma conversa", ["conversa-1", "conversa-2", "conversa-3"], 2),    # o filtro da rede trocou so' a resposta da 1a
    ("a conexao", ["conversa-1", "conversa-2", "conversa-3"], 2),       # so' a conversa da 1a cai, e cai sempre
    ("a rede", ["conversa-1", "conversa-2"], 0),                        # duas seguidas sem resposta: nao insiste
    ("o login", [], 0)])                                                # sem o login, nenhuma se le: nao repete o login
def test_pagina_no_lugar_de_uma_conversa_nao_para_a_leitura_das_seguintes(api, tmp_path, monkeypatch, no_lugar_de, pedidas,
                                                                          lidas):
    cl, cid, _ = api
    monkeypatch.setattr(respostas_orgao, "_SEM_RESPOSTA", set())
    medicoes = [_planilha(cl, cid, numero=n) for n in (1, 2, 3)]
    for n, m in enumerate(medicoes, 1):
        _envio_da_medicao("protocolo", f"conversa-{n}", m)
    (tmp_path / "token.txt").write_text("refresh", encoding="utf-8")
    pagina, vistas, logins = b"<html><body>Acesso bloqueado</body></html>", [], []

    def login(req, timeout=None):
        logins.append(req.full_url)
        return contextlib.closing(io.BytesIO(
            pagina if no_lugar_de == "o login" else b'{"access_token": "A", "expires_in": 3600}'))

    def conversa(req, timeout=None):
        qual = urllib.parse.parse_qs(urllib.parse.urlsplit(req.full_url).query)["$filter"][0].split("'")[1]
        vistas.append(qual)
        if no_lugar_de == "a rede" or qual == "conversa-1" and no_lugar_de == "a conexao":
            raise ConnectionResetError
        resposta = {"value": [{"id": qual, "conversationId": qual, "receivedDateTime": "2026-11-10T14:00:00Z",
                               "from": {"emailAddress": {"address": "fiscal@orgao-a.exemplo.com.br"}},
                               "subject": "RES: nota fiscal", "body": {"content": "Falta o termo."}}]}
        return contextlib.closing(io.BytesIO(
            pagina if qual == "conversa-1" and no_lugar_de == "uma conversa" else json.dumps(resposta).encode()))
    monkeypatch.setattr(urllib.request, "urlopen", login)
    monkeypatch.setattr(graph._SEM_REDIRECT, "open", conversa)
    monkeypatch.setattr(correio, "cliente", lambda uid, email="": correio.ClienteCorreio(
        graph.Token("org", "c", tmp_path / "token.txt", "Mail.Read")))
    assert _rodada() == lidas
    assert (vistas, len(logins)) == (pedidas, 1)
    c = db.get_conn()
    try:
        assert [r[0] for r in c.execute("SELECT medicao_id FROM medicao_respostas_orgao ORDER BY id")] == (
            medicoes[1:] if lidas else [])
    finally:
        c.close()


def test_duas_conversas_que_caem_sempre_nao_seguram_as_seguintes(api, tmp_path, monkeypatch):
    """A que ficou sem resposta vai para o fim na leitura seguinte: as outras se leem, e ela volta a ser tentada."""
    cl, cid, _ = api
    monkeypatch.setattr(respostas_orgao, "_SEM_RESPOSTA", set())
    medicoes = [_planilha(cl, cid, numero=n) for n in (1, 2, 3, 4)]
    for n, m in enumerate(medicoes, 1):
        _envio_da_medicao("protocolo", f"cai-sempre-{n}", m)
        _resposta_simulada(tmp_path, f"cai-sempre-{n}")
    caem = {"cai-sempre-1", "cai-sempre-2"}
    ler = correio.CorreioSimulado.mensagens_da_conversa

    def conversa(self, conversa_id):
        if conversa_id in caem:
            raise graph.ConexaoCaiu("Graph inacessível (ConnectionResetError)")
        return ler(self, conversa_id)
    monkeypatch.setattr(correio.CorreioSimulado, "mensagens_da_conversa", conversa)
    assert [_rodada(), _rodada()] == [0, 2]
    caem.clear()
    assert _rodada() == 2


@pytest.mark.parametrize("texto", ["Pode aguardar, está com o fiscal.\n\n> De: fiscal\n> O processo é " + LINK_SIGA,
                                   "Segue de novo o link: " + LINK_SIGA], ids=["cita o e-mail antigo", "repete o link"])
@pytest.mark.parametrize("correcao", ["desfaz o vinculo", "corrige a categoria", "acompanha antes do e-mail"])
def test_link_do_orgao_nao_refaz_a_ligacao_que_a_pessoa_corrigiu(api, tmp_path, com_siga, correcao, texto):
    """O processo que alguem tirou da medicao, ou disse que e' um aditivo, fica como a pessoa deixou: o link antigo vai
    citado em quase toda resposta do orgao. Um link que ninguem corrigiu ainda entra na medicao."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    aditivo = {"categoria": "aditivos", "contrato_id": cid, "complemento": "de prazo"}
    if correcao == "acompanha antes do e-mail":
        assert cl.post("/api/siga/processos-avulsos", json={"link": LINK_SIGA, **aditivo}).status_code == 200
    else:
        _resposta_simulada(tmp_path, conversa, texto="Recebido. O processo é " + LINK_SIGA)
        assert _rodada() == 1
        pid = _linha("SELECT id FROM siga_processos WHERE medicao_id=?", mid)["id"]
        r = cl.post(f"/api/siga/processos/{pid}/vinculo/desfazer", json={}) if correcao == "desfaz o vinculo" else \
            cl.post(f"/api/siga/processos/{pid}/classificacao", json={**aditivo, "medicao_id": None})
        assert r.status_code in (200, 204), r.text
    corrigido = _linha("SELECT categoria, complemento, medicao_id FROM siga_processos")
    assert corrigido["medicao_id"] is None
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-12T14:00:00Z", texto=texto)
    assert _rodada() == 1
    assert _linha("SELECT categoria, complemento, medicao_id FROM siga_processos") == corrigido
    certo = LINK_SIGA.replace("AbCdEf1234", "ZyXw987654")
    _resposta_simulada(tmp_path, conversa, nome="003", recebida_em="2026-11-13T14:00:00Z",
                       texto=f"O processo da medição é {certo}\n> {LINK_SIGA}")
    assert _rodada() == 1
    assert _linha("SELECT codigo FROM siga_processos WHERE medicao_id=?", mid)["codigo"] == "ZyXw987654"


def test_aviso_do_sino_diz_quais_mensagens_faltam_ver_e_separa_o_faturamento(api, tmp_path):
    """A do faturamento ao espelho aparece no passo Notas, e as do orgao, noutro: cada passo tem a linha dele, com as
    mensagens que a pessoa ainda nao viu."""
    cl, cid, _ = api
    mid, _, conversa = _enviada(cl, cid)
    _envio_da_medicao("espelho", "conversa-espelho-9", mid)
    _resposta_simulada(tmp_path, conversa)
    _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-11T14:00:00Z")
    _resposta_simulada(tmp_path, "conversa-espelho-9", nome="003", de="faturamento@lotufo.com", assunto="RES: espelho")
    assert _rodada() == 3
    ids = {r["assunto"]: r["id"] for r in cl.get(f"/api/medicoes/{mid}/respostas-orgao").json()}
    itens = {i["grupo"]: i for i in cl.get("/api/sino").json()["itens"] if i["tipo"] == "resposta"}
    assert {g: (i["destino"]["passo"], len(i["ids"]), max(i["ids"]) == i["ate"]) for g, i in itens.items()} == {
        "resposta": ("analise", 2, True), "faturamento": ("notas", 1, True)}
    assert itens["faturamento"]["ids"] == [ids["RES: espelho"]] and itens["faturamento"]["titulo"] == "Faturamento respondeu"
    assert cl.post(f"/api/correio/respostas/vistas/{mid}", json={"ate": 10**6, "grupo": "resposta"}).json() == {"marcadas": 2}
    assert [i["grupo"] for i in cl.get("/api/sino").json()["itens"] if i["tipo"] == "resposta"] == ["faturamento"]

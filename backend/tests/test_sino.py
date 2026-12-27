"""O sino do topo: GET /api/sino (`app/sino.py`). Obra e orgao ficticios ou publicos (docs/adr/0011); pessoas pelo papel."""
import datetime
import os

import pytest

from app import auth, backup, db, licitacoes, medicoes, monitoramento, seguranca, siga, sino
from tests.conftest import novo_contrato

SENHA = "senha-forte-123"
UTC = datetime.timezone.utc
# quarta-feira, 02/12/2026, 10:00 em Cuiaba
AGORA = datetime.datetime(2026, 12, 2, 14, 0, tzinfo=UTC)
BASE = {"objeto": "Pavimentação", "valor_original": "1.000.000,00", "vigencia_fim": "2027-12-31"}


@pytest.fixture(autouse=True)
def ambiente_limpo(monkeypatch):
    """Nada do terminal de quem roda a suite liga o RM, o correio ou a copia externa por engano."""
    for v in ("DASH_GRAPH_CLIENT_ID", "DASH_GRAPH_TOKENS_DIR", "DASH_GRAPH_SIMULADOR", "DASH_RM_SIMULADOR",
              "DASH_RM_URL", "DASH_RM_USUARIO", "DASH_BACKUP_EXTERNO"):
        monkeypatch.delenv(v, raising=False)


def _carimbo(dt: datetime.datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")


def _usuario(nome, perfil):
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, nome, f"{perfil}-{nome.split()[0].lower()}@exemplo.com.br", SENHA, perfil)
    conn.close()
    return {"id": uid, "perfil": perfil, "nome": nome}


def _entrar(client, usuario):
    conn = db.get_conn()
    email = conn.execute("SELECT email FROM usuarios WHERE id=?", (usuario["id"],)).fetchone()[0]
    conn.close()
    r = client.post("/api/auth/login", json={"email": email, "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]
    return client


def _itens(usuario, agora=AGORA):
    conn = db.get_conn()
    try:
        return sino.itens(conn, usuario, agora)
    finally:
        conn.close()


@pytest.fixture
def obra(client):
    cid = novo_contrato({**BASE, "orgao": "SINFRA-MT", "numero_instrumento": "900/2025/00/00-SINFRA"})
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE contratos SET nome_curto='MT-388' WHERE id=?", (cid,))
    m15 = medicoes.criar(conn, None, {"contrato_id": cid, "numero": 15, "tipo": "execucao", "competencia": "2026-10"})
    r15 = medicoes.criar(conn, None, {"contrato_id": cid, "numero": 15, "tipo": "reajuste", "competencia": "2026-10"})
    m16 = medicoes.criar(conn, None, {"contrato_id": cid, "numero": 16, "tipo": "execucao", "competencia": "2026-11"})
    conn.close()
    return {"cid": cid, "m15": m15, "r15": r15, "m16": m16}


def _protocolo(cid, medicao_ids, reservado_em, reservado_por, etapa="nota"):
    conn = db.get_conn()
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, envio_reservado_em, "
                           "envio_reservado_por) VALUES (?, ?, 'execucao', ?, ?, ?)",
                           (cid, etapa, reservado_por, _carimbo(reservado_em), reservado_por)).lastrowid
        for mid in medicao_ids:
            conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?,?)", (pid, mid))
    conn.close()
    return pid


def _resposta(usuario_id, medicao_id, recebida_em, mensagem):
    conn = db.get_conn()
    with db.mutacao(conn):
        eid = conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto) "
                           "VALUES ('planilha', ?, 'eng@exemplo.com.br', '[]', '[]', 'Planilha')", (usuario_id,)).lastrowid
        rid = conn.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em) "
                           "VALUES (?, ?, ?, 'fiscal@orgao-a.exemplo.com.br', ?)", (medicao_id, eid, mensagem, recebida_em)).lastrowid
    conn.close()
    return rid


def _snapshot(horas_antes: float, agora=AGORA):
    pasta = backup.pasta_local()
    pasta.mkdir(parents=True, exist_ok=True)
    arquivo = pasta / "dashboard-20261202-050000.db"
    arquivo.write_bytes(b"x")
    t = (agora - datetime.timedelta(hours=horas_antes)).timestamp()
    os.utime(arquivo, (t, t))


def _rodada(estado, iniciado, terminado=None):
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO rm_sincronizacoes (disparo, estado, iniciado_em, terminado_em) VALUES ('agendado',?,?,?)",
                     (estado, _carimbo(iniciado), _carimbo(terminado) if terminado else None))
    conn.close()


# --- a rota e o recorte por perfil -------------------------------------------------------------------------

def test_sem_login_nega(client):
    assert client.get("/api/sino").status_code == 401


def test_diretoria_nao_tem_sino(client):
    _entrar(client, _usuario("Diretor", "diretoria"))
    assert client.get("/api/sino").status_code == 403


def test_rota_devolve_os_itens_de_quem_envia(client, obra):
    eng = _usuario("Engenheira da obra", "engenharia")
    _resposta(eng["id"], obra["m15"], "2026-11-30T09:00:00Z", "m1")
    _entrar(client, eng)
    r = client.get("/api/sino")
    assert r.status_code == 200, r.text
    assert [i["id"] for i in r.json()["itens"]] == [i["id"] for i in _itens(eng, None)]
    assert len(r.json()["itens"]) == 1


def test_engenharia_nao_ve_as_falhas_da_administracao(client, monkeypatch):
    _snapshot(5)
    monkeypatch.setattr(seguranca, "_conferencia", [{"nivel": "critico", "mensagem": seguranca.CADEIA_QUEBRADA,
                                                     "data": "2026-12-02T12:00:00+00:00"}])
    admin = _usuario("Administração", "admin")
    eng = _usuario("Engenheira da obra", "engenharia")
    assert {i["nivel"] for i in _itens(admin)} == {0}
    assert _itens(eng) == []


# --- nivel 0 -----------------------------------------------------------------------------------------------

def test_backup_sem_copia_pelo_criterio_do_backup(client):
    admin = _usuario("Administração", "admin")
    _snapshot(1.5)
    assert _itens(admin) == []                       # 2 h ainda nao passaram
    _snapshot(5)
    [item] = _itens(admin)
    assert item["titulo"] == "Backup sem cópia há 5 h"
    assert item["objeto"] == "Última cópia válida hoje às 05:00"
    assert item["tipo"] == "falha" and item["nivel"] == 0 and item["destino"] == {"tipo": "admin", "aba": "monitoramento", "secao": "backup"}
    assert item["quando"] == "2026-12-02T05:00:00-04:00"
    _snapshot(30)
    [item] = _itens(admin)
    assert (item["titulo"], item["objeto"]) == ("Backup sem cópia há 30 h", "Última cópia válida em 01/12 às 04:00")


def test_backup_sem_nenhuma_copia_tambem_avisa(client, monkeypatch):
    """O pior caso: a pasta das copias vazia. Sem data de copia, a espera conta da subida do servidor; o aviso nao diz
    ha' quanto tempo nao ha' copia, porque elas podem ter existido e sumido."""
    admin = _usuario("Administração", "admin")
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(hours=1.5))
    assert _itens(admin) == []                       # a primeira copia ainda pode estar saindo
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(hours=24))
    [item] = _itens(admin)
    assert (item["titulo"], item["objeto"], item["destino"]["secao"]) == (
        "Backup sem nenhuma cópia válida", "Não há cópia na pasta de backups do servidor", "backup")


@pytest.mark.skipif(os.name == "nt", reason="a permissao da pasta se tira de outro jeito no Windows")
def test_pasta_dos_backups_sem_acesso_nao_diz_que_nunca_houve_copia(client, monkeypatch):
    """Dez dias no ar, a copia desta hora guardada, e alguem erra a permissao da pasta: o aviso diz so' o que se sabe."""
    admin = _usuario("Administração", "admin")
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(days=10))
    _snapshot(0.5)
    assert _itens(admin) == []
    pasta = backup.pasta_local()
    os.chmod(pasta, 0)
    try:
        [item] = _itens(admin)
        conn = db.get_conn()
        cartao = next(s for s in monitoramento.situacao(conn, AGORA)["servicos"] if s["chave"] == "backup")
        conn.close()
    finally:
        os.chmod(pasta, 0o755)
    assert (item["titulo"], item["objeto"], item["destino"]["secao"]) == (
        "Pasta de backups sem acesso", "Não foi possível conferir as cópias guardadas", "backup")
    assert cartao["nivel"] == "falha" and cartao["pasta_sem_acesso"] is True
    assert _itens(admin) == []                       # a permissao voltou: a copia continua la'


def test_copia_externa_com_erro(client, monkeypatch, tmp_path):
    admin = _usuario("Administração", "admin")
    _snapshot(1)
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa_erro", "2026-12-02T03:00:00-04:00: sem acesso")
    assert _itens(admin) == []                       # sem copia externa configurada, nada
    monkeypatch.setenv("DASH_BACKUP_EXTERNO", str(tmp_path / "externo"))
    [item] = _itens(admin)
    assert item["titulo"] == "Cópia externa do banco não feita"
    assert item["objeto"] == "Não foi possível fazer a cópia externa; o detalhe está no log do servidor"
    assert item["quando"] == "2026-12-02T03:00:00-04:00"


def test_rm_depois_de_3_horas_corridas(client, monkeypatch, tmp_path):
    admin = _usuario("Administração", "admin")
    _rodada("success", AGORA - datetime.timedelta(hours=4), AGORA - datetime.timedelta(hours=3, minutes=1))
    assert _itens(admin) == []                       # RM nao configurado
    monkeypatch.setenv("DASH_RM_SIMULADOR", str(tmp_path))
    [item] = _itens(admin)
    assert item["titulo"] == "RM sem sincronizar desde 06:59"
    assert item["objeto"] == "Sem rodada bem-sucedida há 3 h"
    assert item["destino"] == {"tipo": "admin", "aba": "monitoramento", "secao": "rm"}
    assert _itens(admin, AGORA - datetime.timedelta(minutes=2)) == []     # 2h59 ainda nao
    # a rodada que falhou depois nao muda o item: conta desde a ultima bem-sucedida (o texto do prototipo aprovado)
    _rodada("failed", AGORA - datetime.timedelta(hours=1), AGORA - datetime.timedelta(minutes=59))
    assert _itens(admin)[0]["titulo"] == "RM sem sincronizar desde 06:59"


def test_rm_conta_noite_e_fim_de_semana(client, monkeypatch, tmp_path):
    """Domingo de madrugada, a ultima rodada boa no sabado a' noite: as horas sao corridas, sem dia util."""
    admin = _usuario("Administração", "admin")
    monkeypatch.setenv("DASH_RM_SIMULADOR", str(tmp_path))
    domingo = datetime.datetime(2026, 11, 29, 7, 0, tzinfo=UTC)          # 03:00 em Cuiaba
    _rodada("success", domingo - datetime.timedelta(hours=4), domingo - datetime.timedelta(hours=3, minutes=30))
    [item] = _itens(admin, domingo)
    assert item["titulo"] == "RM sem sincronizar desde 28/11 às 23:30"
    assert item["objeto"] == "Sem rodada bem-sucedida há 3 h"


def test_siga_e_radar_sem_leitura(client, monkeypatch):
    admin = _usuario("Administração", "admin")
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T09:30:00+00:00", "atrasado": True,
                                                     "processos": 3})
    monkeypatch.setattr(licitacoes, "saude", lambda conn: {"lido_em": "2026-11-30T10:00:00+00:00", "atrasada": True,
                                                           "fontes_com_problema": 0, "situacao": "critico"})
    por_titulo = {i["titulo"]: i for i in _itens(admin)}
    assert por_titulo["SIGA sem leitura desde 05:30"]["objeto"] == "Sem leitura automática há 4 h"
    assert por_titulo["Radar de licitações sem leitura desde 30/11 às 06:00"]["objeto"] == "Sem leitura automática há 52 h"
    # o radar critico so' por fonte com problema, com a leitura em dia, nao e' "sem leitura"; o SIGA em dia, idem
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T09:30:00+00:00", "atrasado": False,
                                                     "processos": 3})
    monkeypatch.setattr(licitacoes, "saude", lambda conn: {"lido_em": "2026-12-02T10:00:00+00:00", "atrasada": False,
                                                           "fontes_com_problema": 2, "situacao": "critico"})
    assert _itens(admin) == []


def test_auditoria_adulterada_e_alerta_critico(client, monkeypatch):
    admin = _usuario("Administração", "admin")
    monkeypatch.setattr(seguranca, "_conferencia", [
        {"nivel": "critico", "mensagem": seguranca.CADEIA_QUEBRADA, "data": "2026-12-02T11:00:00+00:00"},
        {"nivel": "critico", "mensagem": seguranca.PROTECAO_REMOVIDA, "data": "2026-12-01T11:00:00+00:00"},
        {"nivel": "critico", "mensagem": seguranca.PROTECAO_SESSOES_REMOVIDA, "data": "2026-12-02T12:00:00+00:00"}])
    itens = _itens(admin)
    assert [(i["titulo"], i["objeto"]) for i in itens] == [
        ("Alerta crítico de segurança", seguranca.PROTECAO_SESSOES_REMOVIDA),       # o mais recente, so' um
        ("Registro da auditoria adulterado", "Um registro foi alterado ou apagado fora do sistema")]


# --- nivel 1: envio retido ---------------------------------------------------------------------------------

def test_envio_retido_so_depois_de_15_minutos(client, obra):
    eng = _usuario("Engenheira da obra", "engenharia")
    fat = _usuario("Faturamento", "engenharia")
    _protocolo(obra["cid"], [obra["m16"]], AGORA - datetime.timedelta(minutes=14, seconds=59), fat["id"])
    pid = _protocolo(obra["cid"], [obra["r15"], obra["m15"]], AGORA - datetime.timedelta(minutes=15, seconds=1),
                     fat["id"])
    _protocolo(obra["cid"], [obra["m16"]], AGORA - datetime.timedelta(hours=1), fat["id"], etapa="medicao")
    [item] = _itens(eng)
    assert item == {"id": f"envio-retido:{pid}:2026-12-02T09:44:59-04:00", "tipo": "falha", "nivel": 1,
                    "titulo": "Envio da nota retido: confira os Enviados de Faturamento",
                    "objeto": "15ª Medição · MT-388", "quando": "2026-12-02T09:44:59-04:00",
                    "destino": {"tipo": "medicao", "contrato_id": obra["cid"], "medicao_id": obra["m15"],
                                "passo": "envio"}}
    assert [i["nivel"] for i in _itens({**eng, "perfil": "admin"})] == [1]       # a administracao tambem envia


def test_item_diz_o_tipo_da_medicao_reajuste_nao_se_confunde_com_a_execucao(client, obra):
    """O envio so' do reajuste e a resposta ao reajuste dizem "Reajuste da 15ª Medição" (`medicoes.titulo`)."""
    eng = _usuario("Engenheira da obra", "engenharia")
    _protocolo(obra["cid"], [obra["r15"]], AGORA - datetime.timedelta(hours=1), eng["id"])
    _resposta(eng["id"], obra["r15"], "2026-12-01T10:00:00Z", "m1")
    assert [(i["tipo"], i["objeto"]) for i in _itens(eng)] == [
        ("falha", "Reajuste da 15ª Medição · MT-388"), ("resposta", "Reajuste da 15ª Medição · MT-388")]


# --- nivel 2: conta Microsoft ------------------------------------------------------------------------------

def test_conta_microsoft_desconectada(client, monkeypatch, tmp_path):
    eng = _usuario("Engenheira da obra", "engenharia")
    assert _itens(eng) == []                         # correio nao configurado
    monkeypatch.setenv("DASH_GRAPH_CLIENT_ID", "00000000-0000-0000-0000-000000000000")
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path))
    [item] = _itens(eng)
    assert {k: item[k] for k in ("id", "tipo", "nivel", "titulo", "objeto", "destino")} == {
        "id": "conta", "tipo": "falha", "nivel": 2, "titulo": "Conta Microsoft desconectada",
        "objeto": "Envio de e-mails pelo sistema suspenso", "destino": {"tipo": "conta"}}
    assert item["quando"] == "2026-12-02T10:00:00-04:00"           # sem registro de quando caiu: a hora do pedido
    (tmp_path / f"usuario-{eng['id']}.txt").write_text("token-de-teste\n", encoding="utf-8")
    assert _itens(eng) == []
    outra = _usuario("Controladoria", "engenharia")                 # a conta de outra pessoa nao conta
    assert [i["titulo"] for i in _itens(outra)] == ["Conta Microsoft desconectada"]
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "simulador"))
    assert _itens(outra) == []


# --- nivel 3: resposta do orgao ----------------------------------------------------------------------------

def test_resposta_nao_vista_uma_por_medicao_para_quem_opera(client, obra):
    eng = _usuario("Engenheira da obra", "engenharia")
    outra = _usuario("Controladoria", "engenharia")
    _resposta(eng["id"], obra["m15"], "2026-11-30T09:00:00Z", "m1")
    ate = _resposta(eng["id"], obra["m15"], "2026-11-30T10:00:00Z", "m2")
    _resposta(eng["id"], obra["m16"], "2026-12-01T10:00:00Z", "m3")
    itens = _itens(eng)
    assert [i["medicao_id"] for i in itens] == [obra["m16"], obra["m15"]]       # a mais nova primeiro
    item = itens[1]
    assert item["titulo"].endswith(" respondeu") and item["titulo"] != " respondeu"
    assert item["objeto"] == "15ª Medição · MT-388"
    assert item["tipo"] == "resposta" and item["nivel"] == 3 and item["ate"] == ate
    assert item["destino"] == {"tipo": "medicao", "contrato_id": obra["cid"], "medicao_id": obra["m15"],
                               "passo": "analise"}
    assert item["quando"] == "2026-11-30T06:00:00-04:00"
    # #957 (P26): a resposta avisa todos que operam medicoes, nao so' quem enviou
    assert [i["medicao_id"] for i in _itens(outra)] == [obra["m16"], obra["m15"]]


def test_resposta_marcada_como_vista_sai_do_sino(client, obra):
    eng = _usuario("Engenheira da obra", "engenharia")
    ate = _resposta(eng["id"], obra["m15"], "2026-11-30T09:00:00Z", "m1")
    _entrar(client, eng)
    [item] = client.get("/api/sino").json()["itens"]
    r = client.post(f"/api/correio/respostas/vistas/{item['medicao_id']}", json={"ate": item["ate"]})
    assert r.status_code == 200 and r.json() == {"marcadas": 1} and item["ate"] == ate
    assert client.get("/api/sino").json()["itens"] == []


# --- ordem -------------------------------------------------------------------------------------------------

def test_ordem_por_nivel_e_do_mais_novo_ao_mais_antigo(client, obra, monkeypatch, tmp_path):
    admin = _usuario("Administração", "admin")
    _snapshot(5)
    monkeypatch.setattr(seguranca, "_conferencia", [{"nivel": "critico", "mensagem": seguranca.CADEIA_QUEBRADA,
                                                     "data": "2026-12-02T13:00:00+00:00"}])
    monkeypatch.setenv("DASH_GRAPH_CLIENT_ID", "00000000-0000-0000-0000-000000000000")
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path))
    _resposta(admin["id"], obra["m15"], "2026-11-30T09:00:00Z", "m1")
    _resposta(admin["id"], obra["m16"], "2026-12-01T09:00:00Z", "m2")
    antigo = _protocolo(obra["cid"], [obra["m15"]], AGORA - datetime.timedelta(minutes=40), admin["id"])
    novo = _protocolo(obra["cid"], [obra["m16"]], AGORA - datetime.timedelta(minutes=20), admin["id"])
    itens = _itens(admin)
    assert [i["nivel"] for i in itens] == [0, 0, 1, 1, 2, 3, 3]
    assert [i["titulo"] for i in itens[:2]] == ["Registro da auditoria adulterado", "Backup sem cópia há 5 h"]
    assert [i["id"].split(":")[1] for i in itens[2:4]] == [str(novo), str(antigo)]
    assert [i["medicao_id"] for i in itens[5:]] == [obra["m16"], obra["m15"]]

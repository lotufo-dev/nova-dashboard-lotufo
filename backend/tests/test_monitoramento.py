"""A situacao de cada servico (`app/monitoramento.py`): a regra unica do cartao, da faixa, da aba e do sino. Pessoas
pelo papel, e-mails ficticios (@exemplo.com.br)."""
import datetime
import json
import os

import pytest

from app import auth, backup, db, licitacoes, monitoramento, seguranca, sentinela, siga, sino, tempo

UTC = datetime.timezone.utc
AGORA = datetime.datetime(2026, 12, 2, 14, 0, tzinfo=UTC)          # quarta, 10:00 em Cuiaba
SENHA = "senha-forte-123"


@pytest.fixture(autouse=True)
def ambiente_limpo(monkeypatch):
    for v in ("DASH_GRAPH_CLIENT_ID", "DASH_GRAPH_TOKENS_DIR", "DASH_GRAPH_SIMULADOR", "DASH_RM_SIMULADOR",
              "DASH_RM_URL", "DASH_RM_USUARIO", "DASH_BACKUP_EXTERNO", "DASH_SIGA_TAREFA"):
        monkeypatch.delenv(v, raising=False)
    # o estado do backup mora no modulo: o erro deixado por outro teste do mesmo processo nao vale aqui
    for chave in list(backup.ESTADO):
        monkeypatch.setitem(backup.ESTADO, chave, None)


def _carimbo(dt):
    return dt.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S")


def _situacao(agora=AGORA):
    conn = db.get_conn()
    try:
        return {s["chave"]: s for s in monitoramento.situacao(conn, agora)["servicos"]}
    finally:
        conn.close()


def _snapshot(horas_antes):
    pasta = backup.pasta_local()
    pasta.mkdir(parents=True, exist_ok=True)
    arquivo = pasta / "dashboard-20261202-050000.db"
    arquivo.write_bytes(b"x")
    t = (AGORA - datetime.timedelta(hours=horas_antes)).timestamp()
    os.utime(arquivo, (t, t))


def _rodada(estado, iniciado, terminado=None, **colunas):
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO rm_sincronizacoes (disparo, estado, iniciado_em, terminado_em, nfs, baixas, sugestoes, "
                     "erro) VALUES ('agendado',?,?,?,?,?,?,?)",
                     (estado, _carimbo(iniciado), _carimbo(terminado) if terminado else None, colunas.get("nfs", 0),
                      colunas.get("baixas", 0), colunas.get("sugestoes", 0), colunas.get("erro")))
    conn.close()


def _usuario(nome="Administração", perfil="admin"):
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, nome, f"{perfil}@exemplo.com.br", SENHA, perfil)
    conn.close()
    return uid


def _entrar(client, perfil):
    r = client.post("/api/auth/login", json={"email": f"{perfil}@exemplo.com.br", "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]


def _geral(chave, valor):
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET "
                     "valor=excluded.valor", (chave, json.dumps(valor)))
    conn.close()


def test_ordem_dos_cartoes_e_campos_comuns(client):
    conn = db.get_conn()
    s = monitoramento.situacao(conn, AGORA)
    conn.close()
    assert [x["chave"] for x in s["servicos"]] == ["rm", "siga", "radar", "backup", "externa", "copia_email", "emails",
                                                   "seguranca"]
    for x in s["servicos"]:
        assert x["nivel"] in monitoramento.NIVEIS
        assert {"nome", "ancora", "estado", "selo", "tom", "atencao", "sino"} <= set(x)
    assert s["conferido_em"] == "2026-12-02T10:00:00-04:00"
    assert s["responsavel_tecnico"] is None


def test_rm_nao_configurado_e_neutro(client):
    rm_ = _situacao()["rm"]
    assert (rm_["nivel"], rm_["estado"], rm_["selo"]) == ("neutro", "nao", "Não configurado")


def test_rm_em_dia_falha_atrasado_e_exclusao(client, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_RM_SIMULADOR", str(tmp_path))
    _rodada("success", AGORA - datetime.timedelta(hours=1, minutes=5), AGORA - datetime.timedelta(hours=1), nfs=600,
            baixas=900, sugestoes=3)
    rm_ = _situacao()["rm"]
    assert (rm_["nivel"], rm_["selo"]) == ("ok", "Em dia")
    assert rm_["lidas"] == {"notas": 600, "baixas": 900, "ambiguas": 3, "disparo": "agendado"}
    # a rodada mais recente falhou, com a boa ha' 1 h: falha no cartao, ainda fora do sino
    _rodada("failed", AGORA - datetime.timedelta(minutes=20), AGORA - datetime.timedelta(minutes=19),
            erro="o RM não respondeu em 30 segundos")
    rm_ = _situacao()["rm"]
    assert (rm_["nivel"], rm_["estado"], rm_["sino"]) == ("falha", "falhou", [])
    assert rm_["ultima_rodada"]["erro"] == "o RM não respondeu em 30 segundos"
    # 3 h corridas sem rodada boa: atrasado, com o item do sino
    rm_ = _situacao(AGORA + datetime.timedelta(hours=2, minutes=1))["rm"]
    assert (rm_["nivel"], rm_["estado"], rm_["selo"]) == ("falha", "atrasado", "Atrasado")
    assert rm_["sino"][0]["titulo"] == "RM sem sincronizar desde 09:00"
    assert rm_["sino"][0]["objeto"] == "Sem rodada bem-sucedida há 3 h"


def test_rm_exclusao_recusada_pede_atencao(client, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_RM_SIMULADOR", str(tmp_path))
    _rodada("success", AGORA - datetime.timedelta(minutes=30), AGORA - datetime.timedelta(minutes=29))
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE rm_sincronizacoes SET exclusao_aviso='412 notas deixaram de vir'")
    conn.close()
    rm_ = _situacao()["rm"]
    assert (rm_["nivel"], rm_["estado"], rm_["atencao"]) == ("atencao", "exclusao", "exclusão em massa recusada")


def test_siga_pedido_nao_tira_o_atraso(client, monkeypatch):
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T10:10:00+00:00", "atrasado": True,
                                                     "processos": 28})
    s = _situacao()["siga"]
    assert (s["nivel"], s["estado"], s["selo"]) == ("falha", "atrasado", "Atrasado")
    assert s["sino"][0]["titulo"] == "SIGA sem leitura desde 06:10"
    assert s["pode_pedir"] is False
    uid = _usuario()
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_pedidos (processo_id, usuario_id, pedido_em) VALUES (NULL, ?, ?)",
                     (uid, _carimbo(AGORA)))
    conn.close()
    s = _situacao()["siga"]
    assert (s["nivel"], s["estado"], s["selo"]) == ("falha", "pedida", "Atrasado")
    assert s["pedido_em"] == "2026-12-02T10:00:00-04:00"
    # em dia: o pedido em aberto e' "Em andamento", sem falha
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T13:50:00+00:00", "atrasado": False,
                                                     "processos": 28})
    s = _situacao()["siga"]
    assert (s["nivel"], s["estado"], s["selo"], s["tom"]) == ("ok", "pedida", "Em andamento", "info")


def _leitura_do_siga(lido):
    conn = db.get_conn()
    siga.gravar_leitura(conn, lido, [{"codigo": "ABC123", "nome": "Processo Alfa", "situacao": "1º Volume", "movimentacoes": []}])
    conn.close()


def test_siga_parado_continua_atrasado_fora_do_horario_ate_chegar_leitura(client, monkeypatch):
    """O robo parou na terca as 15h. O horario dele acaba as 17h30, e o cartao segue Atrasado de noite, de manha antes
    das 10h, no feriado e no sabado; a leitura que chega o devolve. A noite de um dia normal nao e' atraso."""
    def cuiaba(dia, hora, minuto=0, mes=12, ano=2026):
        return datetime.datetime(ano, mes, dia, hora, minuto, tzinfo=tempo._TZ).astimezone(UTC)

    def selo(agora):
        monkeypatch.setattr(tempo, "agora_utc", lambda: agora)
        s = _situacao(agora)["siga"]
        assert bool(s["sino"]) is (s["selo"] == "Atrasado")
        return s["selo"]
    monkeypatch.setattr(tempo, "agora_utc", lambda: cuiaba(29, 15))
    _leitura_do_siga(cuiaba(29, 15))
    assert selo(cuiaba(29, 16, 59)) == "Em dia"
    for agora in (cuiaba(29, 17, 20), cuiaba(29, 17, 31), cuiaba(30, 7), cuiaba(30, 8, 30), cuiaba(1, 11, mes=1, ano=2027),
                  cuiaba(2, 11, mes=1, ano=2027), cuiaba(4, 9, 30, mes=1, ano=2027)):
        assert selo(agora) == "Atrasado", agora
    monkeypatch.setattr(tempo, "agora_utc", lambda: cuiaba(4, 16, 10, mes=1, ano=2027))
    _leitura_do_siga(cuiaba(4, 16, 10, mes=1, ano=2027))
    assert [selo(cuiaba(d, h, mes=1, ano=2027)) for d, h in ((4, 17), (4, 23), (5, 9))] == ["Em dia"] * 3


def test_siga_nao_acionado_e_falha(client, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_TAREFA", "RoboSiga")
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T10:10:00+00:00", "atrasado": True,
                                                     "processos": 28})
    uid = _usuario()
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_pedidos (processo_id, usuario_id, pedido_em, disparado_em, erro_disparo) "
                     "VALUES (NULL, ?, ?, ?, 'o serviço não respondeu')", (uid, _carimbo(AGORA), _carimbo(AGORA)))
    conn.close()
    s = _situacao()["siga"]
    assert (s["nivel"], s["estado"], s["pode_pedir"]) == ("falha", "naoacionado", True)
    assert s["sino"][0]["objeto"] == "A leitura automática não foi acionada"


def test_siga_nao_acionado_antes_do_atraso_fica_em_atencao_sem_sino(client, monkeypatch):
    """A regra comum: o SIGA so' entra no sino com o atraso (4 h sem leitura em dia util). Antes, o pedido que nao foi
    acionado deixa o cartao em atencao, sem item no sino."""
    monkeypatch.setenv("DASH_SIGA_TAREFA", "RoboSiga")
    monkeypatch.setattr(siga, "saude", lambda conn: {"ultima_leitura": "2026-12-02T13:10:00+00:00", "atrasado": False,
                                                     "processos": 28})
    uid = _usuario()
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_pedidos (processo_id, usuario_id, pedido_em, disparado_em, erro_disparo) "
                     "VALUES (NULL, ?, ?, ?, 'o serviço não respondeu')", (uid, _carimbo(AGORA), _carimbo(AGORA)))
    conn.close()
    s = _situacao()["siga"]
    assert (s["nivel"], s["estado"], s["selo"], s["atencao"]) == ("atencao", "naoacionado", "Atenção",
                                                                  "leitura pedida não acionada")
    assert not s.get("sino")
    conn = db.get_conn()
    assert not [x for _, x in monitoramento.itens_do_sino(conn, AGORA) if x["titulo"].startswith("SIGA")]
    conn.close()


def test_radar_sem_leitura_neutro_e_fonte_com_problema_falha(client, monkeypatch):
    assert _situacao()["radar"]["nivel"] == "neutro"
    conn = db.get_conn()
    fontes = [{"fonte": "pncp", "nome": "PNCP", "lidos": 40, "hora": "06:00"},
              {"fonte": "mt", "nome": "Portal de Aquisições do Estado de MT", "lidos": 0, "hora": "06:02",
               "problema": "a página não respondeu"},
              {"fonte": "tce", "nome": "TCE", "lidos": None, "hora": None, "aguardando": "próxima janela"}]
    with db.mutacao(conn):
        conn.execute("INSERT INTO lic_leituras (lido_em, certames, fontes) VALUES (?, 3, ?)",
                     (_carimbo(AGORA - datetime.timedelta(hours=1)), json.dumps(fontes)))
    conn.close()
    monkeypatch.setattr(licitacoes, "saude", lambda conn: {"lido_em": "2026-12-02T13:00:00+00:00", "atrasada": False,
                                                           "fontes_com_problema": 1, "situacao": "critico"})
    r = _situacao()["radar"]
    assert (r["nivel"], r["selo"]) == ("falha", "Com problema")
    assert [f["situacao"] for f in r["fontes"]] == ["lida", "problema", "aguardando"]
    assert r["sino"][0]["titulo"] == "Radar de licitações: 1 fonte sem leitura"
    assert r["sino"][0]["objeto"] == "Portal de Aquisições do Estado de MT sem resposta desde 06:02"


def test_backup_falha_no_cartao_e_sino_so_depois_de_2_horas(client, monkeypatch):
    _snapshot(1)
    b = _situacao()["backup"]
    assert (b["nivel"], b["selo"], b["guardadas"]) == ("ok", "Em dia", 1)
    monkeypatch.setitem(backup.ESTADO, "ultimo_snapshot_erro", "2026-12-02T09:00:00-04:00: disco cheio")
    b = _situacao()["backup"]
    assert (b["nivel"], b["sino"]) == ("falha", [])
    assert b["erro"].startswith("não foi possível gravar o snapshot")
    _snapshot(5)
    assert _situacao()["backup"]["sino"][0]["titulo"] == "Backup sem cópia há 5 h"


def test_copia_externa_nao_configurada_nenhuma_e_falha(client, monkeypatch, tmp_path):
    _snapshot(1)
    assert _situacao()["externa"]["nivel"] == "neutro"
    monkeypatch.setenv("DASH_BACKUP_EXTERNO", str(tmp_path / "externo"))
    e = _situacao()["externa"]
    assert (e["nivel"], e["estado"], e["atencao"]) == ("atencao", "nenhuma", "nenhuma cópia ainda")
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa_arquivos_erro",
                        "2026-12-02T04:20:00-04:00: o destino externo recusou a senha")
    e = _situacao()["externa"]
    assert (e["nivel"], e["erro"]) == ("falha", "o destino externo recusou a senha")
    assert e["sino"][0]["titulo"] == "Cópia externa dos arquivos não feita"
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa_arquivos_erro", None)
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa_erro", "2026-12-02T04:20:00-04:00: sem acesso")
    assert _situacao()["externa"]["sino"][0]["titulo"] == "Cópia externa do banco não feita"


def test_copia_externa_sem_copia_nova_do_banco_ha_mais_de_26_horas_e_falha(client, monkeypatch, tmp_path):
    """A copia de fora e' uma por dia. Sem erro nenhum ela pode deixar de sair daqui: outra maquina copiou primeiro na
    mesma pasta, ou a copia ficou presa na rede."""
    _snapshot(1)
    monkeypatch.setenv("DASH_BACKUP_EXTERNO", str(tmp_path / "externo"))
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa_arquivos", "2026-12-02T09:10:00-04:00")
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa", "2026-12-01T08:10:00-04:00")     # ha' 25h50
    assert _situacao()["externa"]["nivel"] == "ok"
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa", "2026-12-01T07:50:00-04:00")
    e = _situacao()["externa"]
    assert (e["nivel"], e["selo"], e["erro"]) == \
        ("falha", "Atrasada", "nenhuma cópia nova saiu deste servidor desde 01/12 às 07:50")
    assert (e["erro_arquivos"], e["sino"][0]["titulo"]) == (False, "Cópia externa do banco não feita há 26 h")
    # depois de religar, a data da ultima se perde (mora na memoria): as 26 horas contam da subida
    monkeypatch.setitem(backup.ESTADO, "ultima_copia_externa", None)
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(hours=25))
    assert _situacao()["externa"]["nivel"] == "ok"
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(hours=27))
    e = _situacao()["externa"]
    assert (e["selo"], e["erro"]) == ("Atrasada", "nenhuma cópia nova saiu deste servidor desde 01/12 às 07:00")
    assert e["sino"][0]["quando"] == "2026-12-01T07:00:00-04:00"


def test_copia_por_email_nao_configurada_e_neutra(client):
    c = _situacao()["copia_email"]
    assert (c["nivel"], c["selo"], c["nome"]) == ("neutro", "Não configurada", "Cópia de segurança por e-mail")


def test_emails_automaticos_remetente_conectado_e_sem_remetente(client, monkeypatch, tmp_path):
    e = _situacao()["emails"]
    assert e["nivel"] == "neutro" and [x["situacao"] for x in e["linhas"]] == ["nao_configurado"] * 3
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, "Administração", "adm@exemplo.com.br", SENHA, "admin")
    conn.close()
    _geral("cobranca_certidoes", {"para": ["resp@exemplo.com.br"], "enviada_por": ["adm@exemplo.com.br"]})
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path))
    e = _situacao()["emails"]
    linha = e["linhas"][0]
    assert (linha["situacao"], linha["selo"], linha["remetente"]) == (
        "nao_conectada", "Não conectada", {"usuario_id": uid, "nome": "Administração"})
    assert e["nivel"] == "falha"
    (tmp_path / f"usuario-{uid}.txt").write_text("token", encoding="utf-8")
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, enviado_em) VALUES "
                     "('cobranca_certidoes', ?, 'adm@exemplo.com.br', '[]', '[]', 'x', '2026-12-02 12:01:00')", (uid,))
    conn.close()
    e = _situacao()["emails"]
    assert (e["nivel"], e["linhas"][0]["situacao"]) == ("ok", "conectada")
    assert e["linhas"][0]["ultimo_envio"] == "2026-12-02T08:01:00-04:00"
    assert (e["contas_conectadas"], e["usuarios_ativos"]) == (1, 1)
    _geral("alertas_seguranca", {"para": ["resp@exemplo.com.br"]})
    e = _situacao()["emails"]
    assert (e["nivel"], e["linhas"][1]["selo"]) == ("falha", "Sem remetente no cadastro")


@pytest.mark.parametrize("queda, motivo", [("fora", "o último envio falhou"), ("incerto", "pode não ter saído")])
def test_alerta_de_seguranca_que_nao_sai_pede_atencao_com_o_motivo(client, monkeypatch, tmp_path, queda, motivo):
    """A rodada dos alertas de verdade, com o envio falhando antes de sair e no proprio envio: o cartao nao diz
    "Em dia", e o motivo vai junto. Volta a "Em dia" quando um alerta sai."""
    from app import alertas_seguranca, correio, graph
    monkeypatch.setenv("DASH_GRAPH_CLIENT_ID", "cliente-teste")
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path))
    monkeypatch.setitem(alertas_seguranca.ESTADO, "erro", None)
    monkeypatch.setitem(alertas_seguranca.ESTADO, "falhou_em", None)
    monkeypatch.setattr(alertas_seguranca, "_INCERTOS", set())
    uid = _usuario()
    (tmp_path / f"usuario-{uid}.txt").write_text("token", encoding="utf-8")
    _geral("alertas_seguranca", {"para": ["resp@exemplo.com.br"], "enviada_por": ["admin@exemplo.com.br"]})
    assert _situacao()["emails"]["nivel"] == "ok"

    def cai(*a, **k):
        raise graph.ErroGraph("sem resposta") if queda == "fora" else correio.EnvioIncerto(None, "Resumo", ["resp@exemplo.com.br"])
    monkeypatch.setattr(correio, "enviar_e_registrar", cai)
    conn = db.get_conn()
    alertas_seguranca.rodada(conn, AGORA)                       # 10:00: o resumo do dia
    conn.close()
    e = _situacao()["emails"]
    assert (e["nivel"], e["selo"], e["atencao"]) == ("atencao", "Atenção", "problema no envio dos alertas de segurança")
    assert motivo in e["alertas_erro"]

    monkeypatch.setitem(alertas_seguranca.ESTADO, "erro", None)
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE alertas_seguranca_envios SET envio_reservado_em=NULL")
    conn.close()
    assert _situacao()["emails"]["nivel"] == "ok"


def test_alertas_de_seguranca_fora_do_cadastro_nao_pedem_atencao(client, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path))
    uid = _usuario()
    (tmp_path / f"usuario-{uid}.txt").write_text("token", encoding="utf-8")
    _geral("cobranca_certidoes", {"para": ["resp@exemplo.com.br"], "enviada_por": ["admin@exemplo.com.br"]})
    e = _situacao()["emails"]
    assert (e["nivel"], e["alertas_erro"]) == ("ok", None)


def test_seguranca_cadeia_critico_alertas_e_sentinela_parada(client, monkeypatch):
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["selo"], s["cadeia_integra"]) == ("ok", "Nenhum alerta", True)
    assert s["sentinela"]["roda"] is False
    # a sentinela roda e nao verificou ha' 16 min: atencao
    monkeypatch.setattr(sentinela, "ativo", lambda: True)
    conn = db.get_conn()
    with db.mutacao(conn):
        sentinela._gravar_verificacao(conn)
        conn.execute("UPDATE sentinela_verificacao SET verificado_em=?", (_carimbo(AGORA - datetime.timedelta(minutes=16)),))
    conn.close()
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["estado"], s["atencao"]) == ("atencao", "parada", "sentinela sem verificação")
    assert s["sentinela"]["parada"] is True
    assert _situacao(AGORA - datetime.timedelta(minutes=2))["seguranca"]["nivel"] == "ok"      # 14 min: ainda nao
    monkeypatch.setattr(seguranca, "_conferencia", [
        {"nivel": "critico", "mensagem": seguranca.CADEIA_QUEBRADA, "data": "2026-12-02T13:31:00+00:00"},
        {"nivel": "critico", "mensagem": seguranca.PROTECAO_REMOVIDA, "data": "2026-12-02T13:00:00+00:00"}])
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["estado"], s["cadeia_integra"]) == ("falha", "cadeia", False)
    assert [i["titulo"] for i in s["sino"]] == ["Alerta crítico de segurança", "Registro da auditoria adulterado"]


def test_cadeia_quebrada_fica_no_sino_e_no_cartao_com_mais_de_20_criticos_mais_novos(client, monkeypatch):
    """A cadeia, os criticos e a contagem saem da lista inteira de `seguranca.itens`; o corte em 20 (o `bloco`) e' so'
    da lista exibida. Antes, 20 criticos mais novos tiravam a cadeia quebrada do cartao e do sino."""
    cadeia = {"nivel": "critico", "mensagem": seguranca.CADEIA_QUEBRADA, "data": "2026-11-01T00:00:00+00:00"}
    outros = [{"nivel": "critico", "mensagem": f"Cópia de dados {i}", "data": f"2026-12-02T{i % 24:02d}:00:00+00:00"}
              for i in range(seguranca.ITENS_NA_TELA)]
    monkeypatch.setattr(seguranca, "itens", lambda c, a=None: sorted(outros, key=lambda i: i["data"], reverse=True)
                        + [cadeia])
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["estado"], s["cadeia_integra"]) == ("falha", "cadeia", False)
    assert "Registro da auditoria adulterado" in [i["titulo"] for i in s["sino"]]
    assert s["selo"] == f"{seguranca.ITENS_NA_TELA + 1} alertas"
    assert len(s["alertas"]) == seguranca.ITENS_NA_TELA and s["alertas_fora"] == 1


def test_sentinela_sem_verificacao_conta_da_subida_do_servidor(client, monkeypatch):
    """Logo depois do deploy, antes da primeira rodada da sentinela, o cartao nao fica em atencao: sem verificacao
    gravada, os 15 minutos contam da subida do servidor."""
    monkeypatch.setattr(sentinela, "ativo", lambda: True)
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(minutes=5))
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["sentinela"]["parada"], s["sentinela"]["verificada_em"]) == ("ok", False, None)
    monkeypatch.setattr(monitoramento, "SUBIDA", AGORA - datetime.timedelta(minutes=16))
    s = _situacao()["seguranca"]
    assert (s["nivel"], s["estado"], s["sentinela"]["parada"]) == ("atencao", "parada", True)


@pytest.mark.parametrize("nome", ["103_fila_antiga_arquivada.sql", "104_sentinela_verificacao.sql"])
def test_migracoes_103_e_104_reexecutadas_sobre_banco_com_dado(client, nome):
    """Reaplicar a migracao (estado parcial, reexecucao) sobre um banco com a fila arquivada e a verificacao gravada
    nao falha nem perde a linha."""
    from app import conferencia_rm
    uid = _usuario()
    conn = db.get_conn()
    try:
        with db.mutacao(conn):
            conn.execute("INSERT INTO arquivo_sugestoes (tipo, payload) VALUES ('medicao_detectada', '{}')")
        conferencia_rm.arquivar_fila(conn, uid)
        with db.mutacao(conn):
            sentinela._gravar_verificacao(conn)
        ler = lambda: ([tuple(r) for r in conn.execute("SELECT * FROM fila_antiga_arquivada")],  # noqa: E731
                       [tuple(r) for r in conn.execute("SELECT * FROM sentinela_verificacao")])
        antes = ler()
        assert antes[0] and antes[1]
        conn.executescript((db.MIGRATIONS_DIR / nome).read_text(encoding="utf-8"))
        conn.commit()
        db.migrate(conn)
        assert ler() == antes
    finally:
        conn.close()


def test_servico_que_nao_se_le_vira_erro_e_os_outros_seguem(client, monkeypatch):
    def quebra(*a, **k):
        raise OSError("sem disco")
    monkeypatch.setattr(backup, "situacao", quebra)
    s = _situacao()
    assert s["backup"]["nivel"] == "erro" and s["rm"]["nivel"] == "neutro"


def test_responsavel_tecnico_do_cadastro(client):
    _geral("responsavel_tecnico", {"nome": "Responsável Técnico", "email": "responsavel@exemplo.com.br"})
    conn = db.get_conn()
    assert monitoramento.situacao(conn, AGORA)["responsavel_tecnico"] == {
        "nome": "Responsável Técnico", "email": "responsavel@exemplo.com.br"}
    conn.close()


def test_sino_le_a_mesma_situacao(client, monkeypatch):
    """O sino da administracao e' a lista dos itens da situacao: o mesmo titulo, com destino ao cartao."""
    _snapshot(5)
    conn = db.get_conn()
    uid = auth.criar_usuario(conn, "Administração", "adm@exemplo.com.br", SENHA, "admin")
    itens = sino.itens(conn, {"id": uid, "perfil": "admin"}, AGORA)
    servicos = monitoramento.itens_do_sino(conn, AGORA)
    conn.close()
    assert [i["titulo"] for i in itens] == [s["titulo"] for _, s in servicos]
    assert itens[0]["destino"] == {"tipo": "admin", "aba": "monitoramento", "secao": "backup"}


def test_rota_do_monitoramento_so_para_a_administracao(client):
    _usuario("Engenharia", "engenharia")
    _usuario()
    _entrar(client, "engenharia")
    assert client.get("/api/admin/monitoramento").status_code == 403
    _entrar(client, "admin")
    r = client.get("/api/admin/monitoramento")
    assert r.status_code == 200, r.text
    assert len(r.json()["servicos"]) == 8


def test_rotas_novas_da_administracao_recusam_a_diretoria(client):
    """Monitoramento, Conferencia, Envios e o arquivar da fila antiga sao so' do admin: a diretoria recebe 403."""
    _usuario("Diretoria", "diretoria")
    _entrar(client, "diretoria")
    for rota in ("/api/admin/monitoramento", "/api/admin/conferencia", "/api/admin/envios"):
        assert client.get(rota).status_code == 403, rota
    assert client.post("/api/admin/fila-antiga/arquivar").status_code == 403

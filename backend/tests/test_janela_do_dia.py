"""A janela do primeiro acesso do dia (issue #957, P18)."""
import datetime

from app import auditoria, db, janela_do_dia, tempo
from tests.test_api_planilha_envio import _enviada, _entrar, _linha, _planilha, _resposta_simulada, api  # noqa: F401
from tests.test_api_medicoes import _registrar_boletim
from tests.test_respostas_servidor import _envio_da_medicao, _rodada

UTC = datetime.timezone.utc


def _acesso_anterior(dias: float, usuario_id: int = 1) -> None:
    antes = tempo.agora_utc() - datetime.timedelta(days=dias)
    c = db.get_conn()
    c.execute("INSERT OR REPLACE INTO janela_do_dia (usuario_id, ultimo_acesso_em) VALUES (?,?)",
              (usuario_id, antes.strftime("%Y-%m-%d %H:%M:%S")))
    c.commit(); c.close()


def _estado(mid: int, estado: str) -> None:
    c = db.get_conn()
    with db.mutacao(c):
        auditoria.registrar(c, 1, "medicao.estado", "medicao", mid, {"estado": "x"}, {"estado": estado})
    c.close()


def test_primeira_vez_so_grava_o_acesso(api):
    cl, _, _ = api
    r = cl.post("/api/inicio/janela-do-dia")
    assert r.status_code == 200 and r.json() == {"mostrar": False, "desde": None, "itens": []}
    assert _linha("SELECT COUNT(*) AS n FROM janela_do_dia")["n"] == 1


def test_primeiro_acesso_do_dia_mostra_o_que_entrou_desde_o_anterior(api, tmp_path):
    cl, cid, _ = api
    _acesso_anterior(2)
    mid, _, conversa = _enviada(cl, cid)
    _resposta_simulada(tmp_path, conversa)
    assert _rodada() == 1
    # a aprovada pelo caminho real: o boletim registrado (auditoria `medicao.valor_atestado`, segunda revisao)
    aprovada, _, _ = _enviada(cl, cid, numero=2)
    assert _registrar_boletim(cl, aprovada).status_code == 201
    emitida = _planilha(cl, cid, numero=3)
    _estado(emitida, "nota_emitida")
    _estado(emitida, "espelho_gerado")          # passagem que nao entra na janela
    c = db.get_conn()
    # o processo do SIGA que o robo criou antes e foi ligado a' medicao depois do acesso anterior
    with db.mutacao(c):
        c.execute("INSERT INTO siga_processos (codigo, criado_em) VALUES ('AbCdEf1234', '2026-01-01 00:00:00')")
        auditoria.registrar(c, 1, "siga.vinculo_medicao", "siga_processo", 1, None,
                            {"categoria": "medicoes", "contrato_id": cid, "medicao_id": mid})
    c.close()
    r = cl.post("/api/inicio/janela-do-dia").json()
    assert r["mostrar"] is True and r["desde"]
    assert sorted((x["tipo"], x["medicao_id"]) for x in r["itens"]) == sorted(
        [("resposta", mid), ("protocolo", mid), ("aprovada", aprovada), ("nota_emitida", emitida)])
    x = next(x for x in r["itens"] if x["tipo"] == "resposta")
    assert (x["titulo"], x["contrato_id"], x["medicao"], x["obra"]) == ("Órgão respondeu", cid, "1ª Medição", "Obra SINFRA")
    # o mesmo dia: nada mais aparece (o acesso de agora ja' contou)
    assert cl.post("/api/inicio/janela-do-dia").json()["mostrar"] is False


def test_acesso_anterior_no_mesmo_dia_nao_mostra(api, tmp_path):
    cl, cid, _ = api
    c = db.get_conn()
    agora = datetime.datetime(2026, 12, 7, 18, 0, tzinfo=UTC)     # 14h em Cuiaba
    c.execute("INSERT INTO janela_do_dia (usuario_id, ultimo_acesso_em) VALUES (1, '2026-12-07 12:00:00')")
    c.commit()
    assert janela_do_dia.abrir(c, 1, agora)["mostrar"] is False
    # o anterior foi ontem a' noite em Cuiaba (03h UTC de hoje): e' o primeiro acesso do dia, mas sem novidade
    c.execute("UPDATE janela_do_dia SET ultimo_acesso_em='2026-12-07 03:00:00'")
    c.commit()
    r = janela_do_dia.abrir(c, 1, agora)
    assert (r["mostrar"], r["desde"]) == (False, "2026-12-06T23:00:00-04:00")
    c.close()


def test_resposta_do_espelho_e_do_faturamento_e_medicao_fechada_nao_entra(api, tmp_path):
    cl, cid, _ = api
    _acesso_anterior(1.5)
    m1, m2 = _planilha(cl, cid, numero=1), _planilha(cl, cid, numero=2)
    _envio_da_medicao("espelho", "conversa-espelho-9", m1)
    _resposta_simulada(tmp_path, "conversa-espelho-9", de="faturamento@lotufo.com")
    assert _rodada() == 1
    _estado(m2, "boletim_recebido")
    c = db.get_conn()
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (m2,)); c.commit(); c.close()
    r = cl.post("/api/inicio/janela-do-dia").json()
    assert [(x["tipo"], x["titulo"], x["medicao_id"]) for x in r["itens"]] == [("resposta", "Faturamento respondeu", m1)]


def test_diretoria_nao_tem_janela(api):
    from app import auth
    cl, _, _ = api
    c = db.get_conn()
    auth.criar_usuario(c, "Diretoria", "diretoria@lotufo.com", "senha-forte-123", "diretoria")
    c.close()
    _entrar(cl, "diretoria@lotufo.com")
    assert cl.post("/api/inicio/janela-do-dia").status_code == 403


def test_glosa_no_boletim_ja_recebido_nao_e_medicao_aprovada(api):
    cl, cid, _ = api
    _acesso_anterior(1.5)
    mid = _planilha(cl, cid)
    c = db.get_conn()
    with db.mutacao(c):
        auditoria.registrar(c, 1, "medicao.valor_atestado", "medicao", mid, {"estado": "boletim_recebido"},
                            {"estado": "boletim_recebido", "valor_atestado_centavos": 100})
    c.close()
    assert cl.post("/api/inicio/janela-do-dia").json()["itens"] == []


def test_fatos_do_mesmo_segundo_saem_sempre_na_mesma_ordem(api):
    """A rodada do robo e a da caixa gravam varios fatos no mesmo segundo. A ordem entre eles nao depende do caminho que o
    banco escolhe para ler (com e sem os indices): a medicao, e nela o tipo e o titulo. O orgao e o faturamento tem cada um a sua linha."""
    cl, cid, _ = api
    m1, m2, m3 = (_planilha(cl, cid, numero=n) for n in (1, 2, 3))
    do_faturamento = _envio_da_medicao("espelho", "conversa-espelho", m1)
    do_orgao = _envio_da_medicao("planilha", "conversa-planilha", m1)
    quando, desde = "2026-12-07 15:00:00", datetime.datetime(2026, 12, 6, 12, 0, tzinfo=UTC)
    c = db.get_conn()
    with db.mutacao(c):
        for mensagem, envio in (("a", do_orgao), ("b", do_faturamento)):
            c.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em, criado_em) "
                      "VALUES (?,?,?,'fiscal@exemplo.com.br',?,?)", (m1, envio, mensagem, quando, quando))
        for n, (acao, mid, estado) in enumerate((("medicao.valor_atestado", m3, "boletim_recebido"),
                                                 ("medicao.valor_atestado", m1, "boletim_recebido"),
                                                 ("medicao.estado", m2, "nota_emitida"))):
            c.execute("INSERT INTO audit_log (acao, entidade, entidade_id, antes, depois, criado_em, hash_prev, hash) "
                      "VALUES (?,'medicao',?,NULL,?,?,?,?)", (acao, str(mid), f'{{"estado": "{estado}"}}', quando, f"p{n}", f"h{n}"))

    def janela():
        return [(x["medicao_id"], x["titulo"]) for x in janela_do_dia.novidades(c, desde)]
    certa = [(m1, "Medição aprovada"), (m1, "Faturamento respondeu"), (m1, "Órgão respondeu"), (m2, "Nota emitida"), (m3, "Medição aprovada")]
    com_indices = janela()
    for indice in ("ix_audit_log_acao", "ix_medicao_respostas_orgao_envio"):
        c.execute(f"DROP INDEX {indice}")
    sem_indices = janela()
    c.execute("PRAGMA reverse_unordered_selects=ON")          # o banco devolve ao contrario o que nao pede ordem
    ao_contrario = janela()
    c.close()
    assert (com_indices, sem_indices, ao_contrario) == (certa, certa, certa)


def test_colega_consorciada_e_ausencia_nao_sao_o_orgao_respondendo(api, tmp_path):
    """Como no sino: quem escreveu aparece pelo nome, a resposta automatica de quem esta' fora nao entra, e a mensagem do colega
    nao esconde a do orgao na mesma medicao."""
    cl, cid, _ = api
    _acesso_anterior(2)
    medicao = {}
    for numero, de in enumerate(("colega@lotufo.com", "financeiro@beta.exemplo.com.br", "fiscal@orgao-a.exemplo.com.br"), start=1):
        mid, _, conversa = _enviada(cl, cid, numero=numero)
        medicao[mid] = numero
        _resposta_simulada(tmp_path, conversa, de=de, **({"assunto": "Resposta automática: medição"} if numero == 3 else {}))
        if numero == 1:
            _resposta_simulada(tmp_path, conversa, nome="002", recebida_em="2026-11-09T14:00:00Z")
    _rodada()
    itens = cl.post("/api/inicio/janela-do-dia").json()["itens"]
    escreveu = "Fiscal do contrato escreveu na conversa com o órgão"
    assert sorted((medicao[x["medicao_id"]], x["titulo"]) for x in itens) == [(1, escreveu), (1, "Órgão respondeu"), (2, escreveu)]

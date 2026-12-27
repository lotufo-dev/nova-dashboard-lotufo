"""Administracao > Envios (`app/registro_envios.py`): tudo o que saiu em nome da empresa, pelo sistema ou registrado
como envio externo. Dados ficticios (@exemplo.com.br)."""
import datetime
import json

import pytest

from app import auditoria, auth, db, medicao_planilhas, registro_envios, tempo

SENHA = "senha-forte-123"


@pytest.fixture
def conn(client):
    c = db.get_conn()
    yield c
    c.close()


@pytest.fixture
def base(conn):
    uid = auth.criar_usuario(conn, "Engenharia", "engenharia@exemplo.com.br", SENHA, "engenharia")
    adm = auth.criar_usuario(conn, "Administração", "admin@exemplo.com.br", SENHA, "admin")
    with db.mutacao(conn):
        cid = conn.execute("INSERT INTO contratos (orgao, numero_instrumento, nome_curto, objeto, valor_original_centavos, "
                           "numero_curto, nome_exibicao) VALUES ('SINFRA', 'IC 82/2025', 'Obra A', 'obra', 100, "
                           "'082/2025', 'Rodovia MT-388')").lastrowid
        mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia) VALUES (?, 14, 'execucao', "
                           "'2026-10')", (cid,)).lastrowid
    return {"uid": uid, "adm": adm, "cid": cid, "mid": mid}


def _carimbo(dias_atras=0, hora="13:00:00"):
    return f"{(tempo.hoje_local() - datetime.timedelta(days=dias_atras)).isoformat()} {hora}"


def _envio(conn, uid, tipo, quando, para=("faturamento@exemplo.com.br",), assunto="Assunto", anexos=(), medicoes=()):
    eid = conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, enviado_em) "
                       "VALUES (?,?,?,?,?,?,?)", (tipo, uid, "eng@exemplo.com.br", json.dumps(list(para)),
                                                  json.dumps(["copia@exemplo.com.br"]), assunto, quando)).lastrowid
    for nome in anexos:
        conn.execute("INSERT INTO envio_anexos (envio_id, nome, tamanho, sha256) VALUES (?,?,10,'x')", (eid, nome))
    for m in medicoes:
        conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (eid, m))
    return eid


def test_envios_pelo_sistema_com_obra_medicao_anexos_e_tipo_da_tela(conn, base):
    with db.mutacao(conn):
        esp = _envio(conn, base["uid"], "espelho", _carimbo(1), anexos=("espelho.pdf", "espelho.xlsx"), medicoes=[base["mid"]])
        _envio(conn, base["uid"], "algo_novo", _carimbo(2))
        _envio(conn, base["uid"], "teste", _carimbo(40))                     # fora dos 30 dias
    r = registro_envios.listar(conn)
    assert r["periodo"] == "30" and r["desde"] == (tempo.hoje_local() - datetime.timedelta(days=30)).isoformat()
    assert [t["id"] for t in r["tipos"]][:3] == ["planilha", "espelho", "nota"]
    e, outro = r["envios"]
    assert (e["id"], e["tipo"], e["meio"], e["conta"], e["anexos"], e["obra_numero"]) == (
        f"s{esp}", "espelho", "sistema", "Engenharia", 2, "082/2025")
    assert e["para"] == ["faturamento@exemplo.com.br"] and e["copia"] == ["copia@exemplo.com.br"] and e["cco"] == []
    assert [m["titulo"] for m in e["medicoes"]] == ["14ª Medição"] and e["quando"].endswith("+00:00")
    assert outro["tipo"] == "outro"
    assert len(registro_envios.listar(conn, "todo")["envios"]) == 3
    assert [x["tipo"] for x in registro_envios.listar(conn, "7")["envios"]] == ["espelho", "outro"]


def test_email_de_teste_redirecionado_diz_para_onde_foi(conn, base):
    """O e-mail de teste (DASH_EMAIL_TESTE) nao foi a quem esta' em `para`: a linha diz para onde foi, lido da
    auditoria `correio.envio`."""
    from app import correio
    teste = correio.registrar_envio(conn, base["uid"], "espelho", "eng@exemplo.com.br", ["fiscal@exemplo.com.br"], [],
                                    "Espelho", None, [], redirecionado_para="teste@exemplo.com.br")
    normal = correio.registrar_envio(conn, base["uid"], "espelho", "eng@exemplo.com.br", ["fiscal@exemplo.com.br"], [],
                                     "Espelho", None, [])
    por_id = {e["envio_id"]: e for e in registro_envios.listar(conn)["envios"]}
    assert por_id[teste]["teste"] == "teste, foi para teste@exemplo.com.br"
    assert por_id[teste]["para"] == ["fiscal@exemplo.com.br"]
    assert "teste" not in por_id[normal]


def test_cobranca_conta_uma_vez_por_rodada_e_copia_junta_as_partes(conn, base):
    hoje = tempo.hoje_local()
    with db.mutacao(conn):
        ent = conn.execute("INSERT INTO entidades (nome, cnpj, papel, nome_curto) VALUES ('Consorciada Beta Ltda', "
                           "'31200202000100', 'consorciada', 'Beta')").lastrowid
        tipos = [r[0] for r in conn.execute("SELECT id FROM certidao_tipos ORDER BY id LIMIT 2")]
        for t in tipos:
            conn.execute("INSERT INTO cobranca_certidoes_envios (certidao_tipo, entidade_id, motivo) VALUES (?,?,?)",
                         (t, ent, f"renovar {hoje.isoformat()}"))
        _envio(conn, base["adm"], "cobranca_certidoes", _carimbo(0, "12:01:00"))
        for parte in (1, 2):
            eid = _envio(conn, base["adm"], "copia_dono", _carimbo(0, f"07:0{parte}:00"), anexos=(f"parte{parte}.age",))
            conn.execute("INSERT INTO copia_dono_envios (arquivo, sha256, tamanho, rodada, parte, partes, envio_id) "
                         "VALUES ('copia.age', 'x', 10, 1, ?, 2, ?)", (parte, eid))
    cob, dono = registro_envios.listar(conn)["envios"]
    assert (cob["tipo"], cob["rodada"], cob["certidoes"]) == ("certidao", True, 2)
    assert cob["empresas"][0]["empresa"] == "Beta" and len(cob["empresas"][0]["certidoes"]) == 2
    assert (dono["tipo"], dono["partes"], dono["partes_enviadas"], dono["anexos"]) == ("dono", 2, 2, 2)


def test_envios_externos_de_nota_planilha_e_espelho(conn, base):
    with db.mutacao(conn):
        auditoria.registrar(conn, base["uid"], "notas.envio_externo", "medicao", base["mid"], None,
                            {"medicoes": [base["mid"]], "enviado_em": "2026-11-28", "observacao": "Pelo SIGA",
                             "eml": "x.eml", "numero_oficio": "002/2025", "numero_processo": "ORGAO-PRO-2026/00020"})
        auditoria.registrar(conn, base["uid"], medicao_planilhas.ENVIO, "medicao", base["mid"], None,
                            {"origem": "externo", "versao": 1, "enviado_em": "2026-11-26", "meio": "SIGA",
                             "numero_protocolo": "003/2022"})
        auditoria.registrar(conn, base["uid"], medicao_planilhas.ENVIO, "medicao", base["mid"], None,
                            {"origem": "sistema", "versao": 2})                # o do sistema ja' esta' em `envios`
        esp = conn.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                           "regra_sha256, criado_por, envio_externo_em, envio_externo_observacao, envio_externo_por, "
                           "envio_externo_registrado_em) VALUES (?, 14, '2026-10', 1, 'vigente', '{}', '[]', 'x', ?, "
                           "'2026-11-20', 'Entregue em mãos', ?, ?)",
                           (base["cid"], base["uid"], base["uid"], _carimbo(1))).lastrowid
        conn.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id) VALUES (?,?)", (esp, base["mid"]))
    por_tipo = {e["tipo"]: e for e in registro_envios.listar(conn)["envios"]}
    assert set(por_tipo) == {"nota", "planilha", "espelho"}
    n = por_tipo["nota"]
    assert (n["meio"], n["quando"], n["so_dia"], n["numero_protocolo"], n["numero_oficio"], n["observacao"],
            n["arquivo"]) == ("externo", "2026-11-28", True, "ORGAO-PRO-2026/00020", "002/2025", "Pelo SIGA", True)
    assert n["obra_numero"] == "082/2025" and n["medicoes"][0]["titulo"] == "14ª Medição" and n["conta"] == "Engenharia"
    p = por_tipo["planilha"]
    assert (p["meio_externo"], p["numero_protocolo"], p["versao"]) == ("SIGA", "003/2022", 1)
    assert por_tipo["espelho"]["observacao"] == "Entregue em mãos" and por_tipo["espelho"]["contrato_id"] == base["cid"]
    # do mais novo ao mais antigo pela data informada
    assert [e["tipo"] for e in registro_envios.listar(conn)["envios"]] == ["nota", "planilha", "espelho"]


def test_envio_por_fora_desfeito_sai_da_lista(conn, base):
    """Errou a data, desfez e registrou de novo: a lista mostra um envio so', o que a pagina da medicao mostra."""
    def evento(acao, depois):
        with db.mutacao(conn):
            auditoria.registrar(conn, base["uid"], acao, "medicao", base["mid"], None, depois)
        return conn.execute("SELECT MAX(id) FROM audit_log").fetchone()[0]
    errado = evento(medicao_planilhas.ENVIO, {"origem": "externo", "versao": 1, "enviado_em": "2026-11-02"})
    evento(medicao_planilhas.ENVIO_DESFEITO, {"envio_auditoria_id": errado, "versao": 1})
    assert registro_envios.listar(conn)["envios"] == []
    certo = evento(medicao_planilhas.ENVIO, {"origem": "externo", "versao": 1, "enviado_em": "2026-11-22"})
    assert [(e["id"], e["quando"]) for e in registro_envios.listar(conn)["envios"]] == [(f"xp{certo}", "2026-11-22")]


def test_email_retido_achado_nos_enviados_aparece(conn, base):
    """O e-mail saiu e o sistema nao soube; a pessoa o achou nos Enviados e encerrou o envio (`envio.encerrar`): ele saiu em
    nome da empresa. A versao da planilha/carta ja' entra pelo evento do envio, e nao pode aparecer duas vezes."""
    from app import envio_reserva
    dia = tempo.hoje_local() - datetime.timedelta(days=2)
    preso = f"{dia.isoformat()} 14:00:00"
    with db.mutacao(conn):
        antigo = _envio(conn, base["uid"], "planilha", _carimbo(90), medicoes=[base["mid"]])      # fora do periodo da lista
        rid = conn.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em) "
                           "VALUES (?, ?, 'm1', 'fiscal@orgao.exemplo.com.br', ?)", (base["mid"], antigo, preso)).lastrowid
        esp = conn.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, regra_sha256, "
                           "criado_por, envio_externo_em, envio_externo_por, envio_externo_registrado_em, envio_reservado_em, "
                           "envio_reservado_por) VALUES (?, 14, '2026-10', 1, 'vigente', '{}', '[]', 'x', ?, '2026-01-05', ?, "
                           "'2026-01-05 12:00:00', ?, ?)", (base["cid"], base["uid"], base["uid"], preso, base["uid"])).lastrowid
        conn.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id) VALUES (?,?)", (esp, base["mid"]))
        # a versao 1 presa e a revisao ja' registrada: ela se encerra, em vez de se registrar por fora
        plan, _ = [conn.execute("INSERT INTO medicao_planilhas (medicao_id, versao, valor_pedido_centavos, "
                                "acumulado_anterior_centavos, origem, motivo) VALUES (?, ?, 100, 0, 'manual', 'revisão')",
                                (base["mid"], v)).lastrowid for v in (1, 2)]
        ids = {"espelhos": esp}
        for tabela, colunas in (("medicao_complemento_envios", {"medicao_id": base["mid"]}),
                                ("medicao_resposta_pedido_envios", {"medicao_id": base["mid"], "resposta_id": rid}),
                                ("copia_dono_envios", {"arquivo": "dono.tar.age", "sha256": "x", "tamanho": 1, "rodada": 1, "parte": 2,
                                                       "partes": 3}),
                                ("medicao_planilha_envios", {"medicao_id": base["mid"], "planilha_id": plan})):
            linha = {**colunas, "envio_reservado_em": preso, "envio_reservado_por": base["uid"]}
            ids[tabela] = conn.execute(f"INSERT INTO {tabela} ({', '.join(linha)}) VALUES ({', '.join('?' * len(linha))})",
                                       list(linha.values())).lastrowid
    for tabela, id_ in ids.items():
        assert envio_reserva.liberar_manual(conn, base["adm"], tabela, id_, "", False, consta_nos_enviados=True)
    envios = registro_envios.listar(conn)["envios"]
    assert sorted((e["tipo"], e["codigo"]) for e in envios) == [
        ("dono", "copia_dono"), ("espelho", "espelho"), ("planilha", "planilha"), ("planilha", "planilha_complemento"),
        ("resposta", "resposta_pedido")]
    assert len({e["id"] for e in envios}) == 5
    for e in envios:
        assert (e["meio"], e["quando"], e["conta"], e["meio_externo"]) == ("externo", dia.isoformat(), "Administração", "E-mail")
        if e["codigo"] == "planilha":
            continue
        assert e["observacao"] == "Consta nos Enviados de Engenharia"
        assert ([m["titulo"] for m in e["medicoes"]], e["obra_numero"], e["assunto"]) == (
            ([], None, "dono.tar.age, parte 2 de 3") if e["tipo"] == "dono" else (["14ª Medição"], "082/2025", None))


def test_cartas_registradas_por_fora_aparecem(conn, base):
    """O pedido de prorrogacao, a conclusao e as outras cartas da obra tambem sairam em nome da empresa. A removida por
    engano, nao."""
    from app import cartas_externas
    hoje = tempo.hoje_local()
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO pleitos (contrato_id, tipo, situacao, numero_oficio, enviado_em, envio_externo_meio, "
                           "envio_externo_protocolo, envio_externo_por, envio_externo_registrado_em) VALUES (?, 'prazo', "
                           "'enviado', 'CT-081-EX-2026', ?, 'siga_sei', 'ORGAO-PRO-2026/00031', ?, datetime('now'))",
                           (base["cid"], hoje.isoformat(), base["uid"])).lastrowid
    ontem = (hoje - datetime.timedelta(days=1)).isoformat()
    carta = cartas_externas.registrar(conn, base["uid"], base["cid"], "reequilibrio", ontem, "protocolo", "080/2026", hoje=hoje)
    outra = cartas_externas.registrar(conn, base["uid"], base["cid"], "garantia", ontem, "email", hoje=hoje)
    cartas_externas.remover(conn, base["uid"], outra["id"], "registrada na obra errada")
    p, c = registro_envios.listar(conn)["envios"]
    assert (p["id"], p["tipo"], p["meio"], p["assunto"], p["meio_externo"], p["numero_protocolo"], p["numero_oficio"]) == (
        f"xc{pid}", "carta", "externo", "Pedido de prorrogação", "SIGA/SEI", "ORGAO-PRO-2026/00031", "CT-081-EX-2026")
    assert (c["id"], c["tipo"], c["assunto"], c["meio_externo"], c["quando"], c["obra_numero"], c["conta"]) == (
        f"xo{carta['id']}", "carta", "Pedido de reequilíbrio", "protocolo no órgão", ontem, "082/2025", "Engenharia")


def test_complemento_e_resposta_ao_pedido_tem_nome(conn, base):
    with db.mutacao(conn):
        for tipo in ("planilha_complemento", "resposta_pedido"):
            _envio(conn, base["uid"], tipo, _carimbo(1), medicoes=[base["mid"]])
    r = registro_envios.listar(conn)
    nome = {t["id"]: t["nome"] for t in r["tipos"]}
    assert {e["codigo"]: nome[e["tipo"]] for e in r["envios"]} == {
        "planilha_complemento": "Planilha e carta", "resposta_pedido": "Resposta ao órgão"}


def test_o_que_nao_saiu_vem_primeiro_ate_se_resolver(conn, base):
    """O e-mail que nao saiu aparece com o motivo, no alto, fora do corte do periodo; o que saiu depois, o protocolo
    enviado por fora e o descartado nao aparecem."""
    from app import falhas_envio
    with db.mutacao(conn):
        _envio(conn, base["uid"], "espelho", _carimbo(0))
        pids = [conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao) VALUES "
                             "(?, 'nota', 'execucao', ?, ?)", (base["cid"], base["uid"], s)).lastrowid
                for s in ("rascunho", "enviado", "descartado")]
    for pid in pids:
        falhas_envio.registrar(conn, base["uid"], "protocolo", f"protocolo:{pid}", "Nota da 14ª", "reconectar",
                               "a Microsoft recusou", contrato_id=base["cid"], medicao_id=base["mid"], objeto_id=pid)
    falhas_envio.registrar(conn, base["uid"], "cobranca_certidoes", "renovar 2026-10-01", "Certidões", "erro",
                           "Graph inacessível (URLError)")
    with db.mutacao(conn):
        conn.execute("UPDATE envios_falhos SET ultima_em=? WHERE tipo='cobranca_certidoes'", (_carimbo(60),))
    nota, cobranca, saiu = registro_envios.listar(conn, "7")["envios"]
    assert (nota["tipo"], nota["codigo"], nota["obra_numero"], nota["para"]) == ("nota", "protocolo", "082/2025", [])
    assert [m["medicao_id"] for m in nota["medicoes"]] == [base["mid"]]
    assert (nota["falha"]["motivo"], nota["falha"]["tentativas"]) == ("reconectar", 1)
    assert (cobranca["tipo"], cobranca["assunto"], cobranca["falha"]["texto"]) == \
        ("certidao", "Certidões", "O serviço de e-mail não respondeu.")
    assert "rodada" not in cobranca and saiu["tipo"] == "espelho" and "falha" not in saiu


def test_nota_protocolada_a_mao_depois_da_falha_sai_dos_nao_enviados(conn, base):
    from app import falhas_envio
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES "
                           "(?, 'nota', 'execucao', ?)", (base["cid"], base["uid"])).lastrowid
    falhas_envio.registrar(conn, base["uid"], "protocolo", f"protocolo:{pid}", "Nota da 14ª", "reconectar",
                           contrato_id=base["cid"], medicao_id=base["mid"], objeto_id=pid)
    for estado, visiveis in (("nota_emitida", 1), ("protocolada", 0), ("recebida", 0), ("nota_emitida", 1)):
        with db.mutacao(conn):
            conn.execute("UPDATE medicoes SET estado=? WHERE id=?", (estado, base["mid"]))
        assert len(registro_envios.listar(conn, "7")["envios"]) == visiveis, estado


def test_rota_dos_envios_so_para_admin(client, conn, base):
    for perfil, status in (("engenharia", 403), ("admin", 200)):
        r = client.post("/api/auth/login", json={"email": f"{perfil}@exemplo.com.br", "senha": SENHA})
        client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
        assert client.get("/api/admin/envios").status_code == status
    assert client.get("/api/admin/envios?periodo=todo").json()["desde"] is None
    assert client.get("/api/admin/envios?periodo=15").status_code == 422

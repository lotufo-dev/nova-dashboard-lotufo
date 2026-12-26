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
                             "eml": "x.eml", "numero_oficio": "002/2025"})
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
    assert (n["meio"], n["quando"], n["so_dia"], n["numero_protocolo"], n["observacao"], n["arquivo"]) == (
        "externo", "2026-11-28", True, "002/2025", "Pelo SIGA", True)
    assert n["obra_numero"] == "082/2025" and n["medicoes"][0]["titulo"] == "14ª Medição" and n["conta"] == "Engenharia"
    p = por_tipo["planilha"]
    assert (p["meio_externo"], p["numero_protocolo"], p["versao"]) == ("SIGA", "003/2022", 1)
    assert por_tipo["espelho"]["observacao"] == "Entregue em mãos" and por_tipo["espelho"]["contrato_id"] == base["cid"]
    # do mais novo ao mais antigo pela data informada
    assert [e["tipo"] for e in registro_envios.listar(conn)["envios"]] == ["nota", "planilha", "espelho"]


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

"""Administracao > Conferencia com o RM (`app/conferencia_rm.py`): as notas sem medicao so' de cobranca ao orgao,
os grupos com a obra no nome da tela, os vinculos desfeitos dos ultimos 30 dias e a fila antiga, que o dono arquiva
de uma vez (migracao 103). Dados ficticios."""
import datetime
import json
import sqlite3

import pytest

from app import auditoria, auth, conferencia_rm, contratos, db, documentos, medicoes, rm, sincronizacao_rm, tempo

SENHA = "senha-forte-123"
CENTRO = "4.003.016"


def _simulador(tmp_path, nfs):
    pasta = tmp_path / "rm"
    pasta.mkdir(exist_ok=True)
    (pasta / f"{rm.CONSULTA_NF}.json").write_text(json.dumps(nfs), encoding="utf-8")
    (pasta / f"{rm.CONSULTA_BAIXA}.json").write_text("[]", encoding="utf-8")
    return rm.SimuladorRM(pasta)


def _nf(idmov, valor, centro=CENTRO, codtmv="2.2.01", status="F", campo=None, emissao="2026-11-10T00:00:00-04:00"):
    d = {"IDMOV": idmov, "CODCOLIGADA": 1, "NUMEROMOV": f"{idmov:06d}", "SERIE": "1", "DATAEMISSAO": emissao,
         "VALORBRUTO": valor, "CODTMV": codtmv, "STATUS": status}
    if centro:
        d["CODCCUSTO"] = centro
    if campo:
        d["CAMPOLIVRE1"] = campo
    return d


@pytest.fixture
def conn(client, monkeypatch):
    c = db.get_conn()
    # as certidoes e os documentos do orgao nao interessam aqui (como em test_rm.py)
    c.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0"); c.commit()
    monkeypatch.setattr(documentos, "exigidos",
                        lambda conn, cid, natureza: {"entidades": [], "tipos": [], "regularidade": None})
    auth.criar_usuario(c, "Administração", "admin@exemplo.com.br", SENHA, "admin")
    auth.criar_usuario(c, "Engenharia", "engenharia@exemplo.com.br", SENHA, "engenharia")
    yield c
    c.close()


@pytest.fixture
def cid(conn):
    cid = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 082/2025", "objeto": "Obra",
                                    "valor_original_centavos": 10_000_000_00})
    with db.mutacao(conn):
        conn.execute("UPDATE contratos SET centro_custo_rm=?, numero_curto='082/2025', nome_exibicao='Rodovia MT-388' "
                     "WHERE id=?", (CENTRO, cid))
    return cid


def _medicao(conn, cid, numero, valor, comp="2026-10"):
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": numero, "tipo": "execucao", "competencia": comp})
    medicoes.definir_valor(conn, 1, mid, "protocolado", valor, "manual")
    medicoes.registrar_protocolo(conn, 1, mid, f"{comp}-28", None, None, "manual")
    return mid


def _entrar(client, perfil):
    r = client.post("/api/auth/login", json={"email": f"{perfil}@exemplo.com.br", "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    client.headers["X-CSRF-Token"] = r.json()["csrf"]


def _sugestao(conn, tipo, payload, criado_em="2026-09-22 12:00:00"):
    with db.mutacao(conn):
        conn.execute("INSERT INTO arquivo_sugestoes (tipo, payload, criado_em) VALUES (?,?,?)",
                     (tipo, json.dumps(payload), criado_em))


def test_notas_sem_medicao_so_as_de_cobranca_ao_orgao_numa_obra(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 3, 500_00)
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [
        _nf(101, 1234.56, campo="MEDICAO 4"),                         # cobranca na obra, solta: entra
        _nf(102, 777.00, codtmv="1.2.01"),                            # outro tipo de movimento: nao e' cobranca
        _nf(103, 888.00, centro="9.999.999"),                         # centro sem obra cadastrada
        _nf(104, 500.00, emissao="2026-11-20T00:00:00-04:00"),        # cobranca na obra, ligada abaixo
    ]))
    nid = conn.execute("SELECT id FROM notas_fiscais WHERE idmov=104").fetchone()[0]
    if not medicoes.detalhe(conn, mid)["notas"]:
        sincronizacao_rm.alocar(conn, None, nid, mid, "detectado", 0.9, "centro_custo_soma_dia")
    notas = conferencia_rm.notas_sem_medicao(conn)
    assert [n["numero"] for n in notas] == ["000101"]
    n = notas[0]
    assert (n["contrato_id"], n["obra"], n["obra_numero"]) == (cid, "082/2025 · Rodovia MT-388", "082/2025")
    assert (n["valor_centavos"], n["emissao"], n["campo_livre1"], n["serie"]) == (123456, "2026-11-10", "MEDICAO 4", "1")
    assert n["empresa"]
    # a lista antiga da reconciliacao (toda nota ativa das coligadas) continua igual para quem a usa
    antigas = {x["numero"] for x in sincronizacao_rm.reconciliacao(conn)["nfs_sem_medicao"]}
    assert {"000101", "000102", "000103"} <= antigas


def test_conferencia_traz_a_obra_o_titulo_e_os_desfeitos_dos_ultimos_30_dias(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 12, 1000_00)
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [_nf(100, 1000.0)]))
    if not medicoes.detalhe(conn, mid)["notas"]:
        nid = conn.execute("SELECT id FROM notas_fiscais WHERE idmov=100").fetchone()[0]
        sincronizacao_rm.alocar(conn, None, nid, mid, "detectado", 0.9, "centro_custo_soma_dia")
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [_nf(100, 1000.0, status="C")]))
    r = conferencia_rm.conferencia(conn)
    hoje = tempo.hoje_local()
    assert r["desfeitas_desde"] == (hoje - datetime.timedelta(days=30)).isoformat()
    [d] = r["alocacoes_desfeitas"]
    assert (d["titulo"], d["numero"], d["obra_numero"], d["vinculada_agora"]) == ("12ª Medição", "000100", "082/2025", False)
    assert d["motivo_desfazer"] == "NF cancelada no RM"
    [s] = r["medicoes_sem_nf"]
    assert (s["medicao_id"], s["titulo"], s["desvinculada"], s["obra"]) == (mid, "12ª Medição", True, "082/2025 · Rodovia MT-388")
    assert s["rotulo_estado"] == medicoes.rotulo_estado(s["estado"])
    assert "parada" in s
    assert r["totais"]["alocacoes_desfeitas"] == 1 and r["rm"]["chave"] == "rm"
    # desfeito ha' mais de 30 dias sai do grupo (e do total)
    with db.mutacao(conn):
        conn.execute("UPDATE nf_alocacoes SET desfeita_em='2026-01-02 12:00:00' WHERE desfeita_em IS NOT NULL")
    r = conferencia_rm.conferencia(conn)
    assert r["alocacoes_desfeitas"] == [] and r["totais"]["alocacoes_desfeitas"] == 0


def test_fila_antiga_le_e_arquiva_de_uma_vez(conn, cid):
    _sugestao(conn, "medicao_detectada", {"contrato_id": cid, "numero": 7, "tipo": "execucao", "competencia": "2026-08",
                                          "valor_protocolado_centavos": 180000_00})
    _sugestao(conn, "medicao_detectada", {"contrato_id": 999, "numero": 8, "tipo": "execucao"}, "2026-09-23 12:00:00")
    _sugestao(conn, "nf_ambigua", {"nota_id": 1})
    _sugestao(conn, "nf_ambigua", {"nota_id": 2})
    with db.mutacao(conn):
        conn.execute("INSERT INTO arquivo_sugestoes (tipo, payload, estado) VALUES ('nf_ambigua', '{}', 'descartada')")
    f = conferencia_rm.fila_antiga(conn)
    assert f["arquivada"] is None and f["notas"] == 2
    assert [(d["numero"], d["obra_numero"]) for d in f["detectadas"]] == [(8, None), (7, "082/2025")]
    assert f["detectadas"][1]["valor_centavos"] == 180000_00 and f["detectadas"][1]["detectada_em"].startswith("2026-09-22")
    antes = conn.execute("SELECT * FROM arquivo_sugestoes ORDER BY id").fetchall()
    uid = conn.execute("SELECT id FROM usuarios WHERE perfil='admin'").fetchone()[0]
    a = conferencia_rm.arquivar_fila(conn, uid)
    assert (a["medicoes"], a["notas"], a["usuario"]) == (2, 2, "Administração")
    assert conferencia_rm.fila_antiga(conn) == {"arquivada": a, "detectadas": [], "notas": 0}
    assert [tuple(r) for r in conn.execute("SELECT * FROM arquivo_sugestoes ORDER BY id")] == [tuple(r) for r in antes]
    ev = conn.execute("SELECT acao, usuario_id, depois FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
    assert (ev["acao"], ev["usuario_id"], json.loads(ev["depois"])) == ("conferencia.fila_arquivada", uid,
                                                                       {"medicoes": 2, "notas": 2})
    assert auditoria.verificar_cadeia(conn)
    with pytest.raises(ValueError, match="já foi arquivada"):
        conferencia_rm.arquivar_fila(conn, uid)
    # a linha e' evento: nao se altera nem se apaga
    for sql in ("UPDATE fila_antiga_arquivada SET notas=0", "DELETE FROM fila_antiga_arquivada"):
        with pytest.raises(sqlite3.IntegrityError):
            with db.mutacao(conn):
                conn.execute(sql)


def test_fila_vazia_nao_se_arquiva(conn):
    uid = conn.execute("SELECT id FROM usuarios WHERE perfil='admin'").fetchone()[0]
    with pytest.raises(ValueError, match="nada pendente"):
        conferencia_rm.arquivar_fila(conn, uid)
    assert conferencia_rm.arquivamento(conn) is None


def test_rotas_da_conferencia_so_para_admin(client, conn, cid):
    _sugestao(conn, "medicao_detectada", {"contrato_id": cid, "numero": 7})
    _entrar(client, "engenharia")
    assert client.get("/api/admin/conferencia").status_code == 403
    assert client.post("/api/admin/fila-antiga/arquivar").status_code == 403
    _entrar(client, "admin")
    r = client.get("/api/admin/conferencia")
    assert r.status_code == 200, r.text
    assert len(r.json()["fila_antiga"]["detectadas"]) == 1
    r = client.post("/api/admin/fila-antiga/arquivar")
    assert r.status_code == 200 and r.json()["medicoes"] == 1
    r = client.post("/api/admin/fila-antiga/arquivar")
    assert r.status_code == 409 and r.json()["detail"] == conferencia_rm.JA_ARQUIVADA
    assert client.get("/api/admin/conferencia").json()["fila_antiga"]["arquivada"]["medicoes"] == 1
    # a rota do RM aceita o `desde` dos vinculos desfeitos
    assert client.get("/api/rm/reconciliacao?desfeitas_desde=2026-11-04").status_code == 200
    assert client.get("/api/rm/reconciliacao?desfeitas_desde=ontem").status_code == 422

import datetime
import io
import json
import pathlib
import zipfile

import pytest

from app import auth, certidoes, db, documentos, leitura_certidao, tempo

D = datetime.date
FIX = pathlib.Path(__file__).parent / "fixtures" / "certidoes"


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "admin")
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2026, 9, 23))
    yield c
    c.close()


# DML cru SEMPRE com commit: `db.mutacao` recusa transacao aberta fora dele.
def _orgao(conn, medicao, reajuste):
    conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('sinfra-x','SINFRA X','sinfra',?)",
                 (json.dumps({"documentos_medicao": medicao, "documentos_reajuste": reajuste}),))
    conn.commit()
    return conn.execute("SELECT id FROM orgaos WHERE chave='sinfra-x'").fetchone()[0]


def _consorcio(conn):
    conn.execute("UPDATE entidades SET nome_curto='Lotufo' WHERE id=1")
    conn.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
                 "(2, 'Consórcio Complexo Leblon', '31200404000152', 'consorcio', 'Complexo Leblon'), "
                 "(3, 'Rivoli', '31200606000102', 'consorciada', 'Rivoli')")
    conn.execute("INSERT INTO entidade_consorciadas VALUES (2, 1), (2, 3)")
    conn.commit()


def _contrato(conn, orgao_id, entidade_id=1, documentos_json=None):
    conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos, orgao_id, "
                 "entidade_id, documentos) VALUES ('SINFRA', ?, 'obra', 100, ?, ?, ?)",
                 (f"C-{orgao_id}-{entidade_id}-{documentos_json}", orgao_id, entidade_id, documentos_json))
    conn.commit()
    return conn.execute("SELECT MAX(id) FROM contratos").fetchone()[0]


def _cert(conn, ent, chave, emissao, validade):
    t = documentos.tipo_por_chave(conn, chave)
    return certidoes.registrar(conn, 1, ent, t["id"], emissao, validade, f"certidoes/{ent}{chave}.pdf",
                               "a" * 64, "upload", natureza="negativa", leitura="automatica")


def test_exigidos_consorcio_natureza_e_excecao(conn):
    _consorcio(conn)
    oid = _orgao(conn, ["federal", "fgts", "regularidade"], ["estadual"])
    cid = _contrato(conn, oid, entidade_id=2)
    ex = documentos.exigidos(conn, cid, "execucao")
    assert ex["entidades"] == [2, 1, 3]
    assert [t["chave"] for t in ex["tipos"]] == ["federal", "fgts"]
    assert ex["regularidade"] == 1                        # so' da Lotufo
    reaj = documentos.exigidos(conn, cid, "reajuste")
    assert [t["chave"] for t in reaj["tipos"]] == ["estadual"] and reaj["regularidade"] is None
    cid2 = _contrato(conn, oid, documentos_json=json.dumps({"reajuste": ["estadual", "municipal"]}))
    assert [t["chave"] for t in documentos.exigidos(conn, cid2, "reajuste")["tipos"]] == ["estadual", "municipal"]
    assert [t["chave"] for t in documentos.exigidos(conn, cid2, "projeto")["tipos"]] == ["federal", "fgts"]


def test_consorcio_com_folha_propria_manda_a_propria_regularidade(conn):
    _consorcio(conn)
    conn.execute("UPDATE entidades SET regularidade_propria=1 WHERE id=2")
    conn.commit()
    cid = _contrato(conn, _orgao(conn, ["fgts", "regularidade"], ["estadual"]), entidade_id=2)
    assert documentos.exigidos(conn, cid, "execucao")["regularidade"] == 2


def test_contrato_sem_orgao_usa_os_tipos_padrao(conn):
    cid = _contrato(conn, None)
    assert [t["chave"] for t in documentos.exigidos(conn, cid, "execucao")["tipos"]] == ["federal", "fgts", "trabalhista",
                                                                                     "estadual", "municipal"]   # 031


def test_situacao_limiar_pela_validade_da_propria_certidao(conn):
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-29")          # 29 dias de validade -> limiar 7
    _cert(conn, 1, "federal", "2026-06-24", "2026-10-05")       # longa -> limiar 15
    _cert(conn, 1, "municipal", "2026-06-24", "2026-07-24")     # vencida
    s = lambda ch: documentos.situacao(conn, 1, documentos.tipo_por_chave(conn, ch), D(2026, 9, 23))
    assert (s("fgts")["situacao"], s("fgts")["dias"]) == ("vencendo", 6)
    assert (s("federal")["situacao"], s("federal")["dias"]) == ("vencendo", 12)
    assert s("municipal")["situacao"] == "vencida"
    assert s("trabalhista")["situacao"] == "faltando"


def test_competencia_esperada_da_regularidade():
    assert documentos.competencia_esperada(D(2026, 6, 22)) == "2026-04"
    assert documentos.competencia_esperada(D(2026, 8, 3)) == "2026-05"     # antes do dia 10: mes - 3
    assert documentos.competencia_esperada(D(2026, 9, 16)) == "2026-07"
    assert documentos.competencia_esperada(D(2026, 1, 12)) == "2025-11"


def test_regularidade_vale_a_maior_competencia_e_repetida_e_recusada(conn):
    documentos.registrar_regularidade(conn, 1, 1, "2026-06", "regularidades/a.pdf", "a" * 64, 10, "062026 - LOTUFO.pdf")
    documentos.registrar_regularidade(conn, 1, 1, "2026-07", "regularidades/b.pdf", "b" * 64, 10, "072026 - LOTUFO.pdf")
    assert documentos.regularidade_vigente(conn, 1)["competencia"] == "2026-07"
    assert documentos.situacao_regularidade(conn, 1, D(2026, 9, 23))["situacao"] == "ok"
    assert documentos.situacao_regularidade(conn, 1, D(2026, 10, 10))["situacao"] == "atrasada"
    with pytest.raises(ValueError, match="já está anexad"):
        documentos.registrar_regularidade(conn, 1, 1, "2026-07", "regularidades/b.pdf", "b" * 64, 10, None)
    with pytest.raises(ValueError, match="competência"):
        documentos.registrar_regularidade(conn, 1, 1, "2026-12", "regularidades/c.pdf", "c" * 64, 10, None)


def _folha(conn, competencia, letra):
    return documentos.registrar_regularidade(conn, 1, 1, competencia, f"regularidades/{letra}.pdf", letra * 64, 10, None)


def _anexadas(conn):
    return [(x["id"], x["competencia"]) for x in documentos._regularidades_anexadas(conn, 1)]


def test_folha_certa_anexada_de_novo_volta_a_valer(conn):
    """A previa anexada por engano depois da folha final: anexar a final de novo a poe na frente, e nada se apaga."""
    _folha(conn, "2026-07", "a")
    previa = _folha(conn, "2026-07", "b")
    assert documentos.regularidade_vigente(conn, 1)["id"] == previa
    final = _folha(conn, "2026-07", "a")
    assert documentos.regularidade_vigente(conn, 1)["id"] == final
    assert _anexadas(conn) == [(final, "2026-07"), (previa, "2026-07")]
    assert conn.execute("SELECT COUNT(*) FROM regularidades").fetchone()[0] == 3
    with pytest.raises(ValueError, match="já está anexad"):      # a que ja' vale continua recusada
        _folha(conn, "2026-07", "a")


def test_folha_anexada_no_mes_certo_sai_do_mes_errado(conn):
    """O mes digitado errado: o mesmo arquivo anexado no mes certo deixa de valer no errado, que iria ao orgao."""
    _folha(conn, "2026-08", "a")                                # e' a folha de 06/2026
    certa = _folha(conn, "2026-06", "a")
    assert _anexadas(conn) == [(certa, "2026-06")]
    assert documentos.regularidade_vigente(conn, 1)["id"] == certa
    assert documentos.situacao_regularidade(conn, 1, D(2026, 9, 23))["situacao"] == "atrasada"
    julho = _folha(conn, "2026-07", "b")
    assert documentos.regularidade_vigente(conn, 1)["id"] == julho


def test_folha_anexada_na_empresa_certa_sai_da_errada(conn):
    """A folha salva na empresa errada: anexada na certa, deixa de valer na errada, que iria ao orgao com ela."""
    _consorcio(conn)

    def anexa(entidade, competencia, letra):
        return documentos.registrar_regularidade(conn, 1, entidade, competencia, f"regularidades/{letra}.pdf", letra * 64, 10, None)
    setembro, errada = anexa(2, "2026-06", "a"), anexa(2, "2026-07", "b")
    assert documentos.regularidade_vigente(conn, 2)["id"] == errada and documentos.saiu_de(conn, errada) is None
    certa = anexa(1, "2026-07", "b")
    assert documentos.regularidade_vigente(conn, 1)["id"] == certa
    assert documentos.regularidade_vigente(conn, 2)["id"] == setembro       # volta a valer a que a empresa tinha
    assert documentos.saiu_de(conn, certa) == {"competencia": "2026-07", "entidade": "Complexo Leblon"}
    assert conn.execute("SELECT COUNT(*) FROM regularidades").fetchone()[0] == 3


def test_mes_corrente_da_folha_so_com_o_cabecalho_do_pdf(conn, monkeypatch):
    monkeypatch.setattr(documentos.tempo, "hoje_local", lambda: D(2026, 9, 30))
    with pytest.raises(ValueError, match="09/2026 ainda não acabou"):
        documentos.conferir_regularidade(conn, 1, "2026-09")
    documentos.conferir_regularidade(conn, 1, "2026-09", lida_no_pdf=True)
    documentos.conferir_regularidade(conn, 1, "2026-08")
    with pytest.raises(ValueError, match="10/2026 ainda não aconteceu"):
        documentos.conferir_regularidade(conn, 1, "2026-10", lida_no_pdf=True)


def test_ler_resolve_empresa_e_recusa_cnpj_de_fora(conn):
    texto = (FIX / "federal-alfa.txt").read_text(encoding="utf-8")
    r = documentos.ler(conn, texto)
    assert (r["entidade_id"], r["tipo_id"], r["tipo"]) == (1, 1, "federal")
    with pytest.raises(leitura_certidao.Recusa) as e:
        documentos.ler(conn, (FIX / "federal-epsilon.txt").read_text(encoding="utf-8"))   # Oriundi nao cadastrado aqui
    assert e.value.motivo == "empresa-desconhecida"


def test_gravar_lida_e_repetida(conn):
    r = documentos.ler(conn, (FIX / "trabalhista-alfa.txt").read_text(encoding="utf-8"))
    cid = documentos.gravar_certidao(conn, 1, r, "certidoes/x.pdf", "c" * 64, "cndt.pdf", "automatica")
    linha = conn.execute("SELECT natureza, leitura, nome_original, numero FROM certidoes WHERE id=?", (cid,)).fetchone()
    assert tuple(linha) == ("negativa", "automatica", "cndt.pdf", "99100001/2026")
    with pytest.raises(ValueError, match="já está cadastrada"):
        documentos.gravar_certidao(conn, 1, r, "certidoes/x.pdf", "c" * 64, "cndt.pdf", "automatica")


def test_manual_da_falencia_calcula_a_validade(conn):
    d = documentos.dados_manuais(conn, 1, "falencia", "2026-08-03", None, "negativa", None)
    assert d["validade"] == "2026-09-14"
    with pytest.raises(ValueError, match="negativa"):
        documentos.dados_manuais(conn, 1, "fgts", "2026-08-03", "2026-09-01", "positiva", None)


def test_manual_confere_a_empresa_contra_o_cnpj_do_texto(conn):
    with pytest.raises(ValueError, match="CNPJ"):
        documentos.dados_manuais(conn, 1, "estadual", "2026-06-24", "2026-08-22", "negativa", None,
                                 cnpjs_do_texto=["31200202000100"])          # PDF da Guaxe, empresa Lotufo
    assert documentos.dados_manuais(conn, 1, "estadual", "2026-06-24", "2026-08-22", "negativa", None,
                                    cnpjs_do_texto=["31200101000130"])["entidade_id"] == 1


def test_avisos_uma_linha_por_empresa_e_regularidade_do_mes(conn):
    oid = _orgao(conn, ["fgts", "municipal", "regularidade"], ["estadual"])
    _contrato(conn, oid)
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-27")
    _cert(conn, 1, "municipal", "2026-06-20", "2026-09-20")
    av = documentos.avisos(conn, D(2026, 9, 23))
    doc = [a for a in av if a["tipo"] == "documentos_empresa"]
    assert len(doc) == 1 and doc[0]["entidade_id"] == 1 and doc[0]["nivel"] == "critico"   # D10
    assert doc[0]["mensagem"].startswith(f"{doc[0]['entidade']}: ")   # A11: o nome da empresa num campo
    assert "municipal vencida em 20/09/2026" in doc[0]["mensagem"] and "FGTS vence em 4 dias" in doc[0]["mensagem"]
    assert "estadual" in doc[0]["mensagem"]             # exigida no reajuste e nunca anexada
    assert doc[0]["data"] == "2026-09-20"               # A8: a validade que pesa primeiro (a vencida)
    # os Vencimentos da Inicio: cada certidao com a validade, fora da regua do aviso; a que falta (estadual) nao tem data
    datas = lambda hoje, ate: [(v["entidade_id"], v["rotulo"], v["data"]) for v in documentos.vencimentos(conn, hoje, ate)]
    assert datas(D(2026, 9, 23), 90) == [(1, "FGTS", "2026-09-27"), (1, "municipal", "2026-09-20")]
    assert datas(D(2026, 9, 1), 19) == [(1, "municipal", "2026-09-20")]
    reg =[a for a in av if a["tipo"] == "regularidade_mes"]
    assert len(reg) == 1 and "07/2026" in reg[0]["mensagem"]
    assert [a for a in documentos.avisos(conn, D(2026, 9, 9)) if a["tipo"] == "regularidade_mes"] == []


def test_painel_diz_as_obras_que_exigem_cada_empresa(conn):
    _consorcio(conn)                                    # A7: consórcio (2) com Lotufo (1) e Rivoli (3)
    oid = _orgao(conn, ["fgts"], [])
    c1 = _contrato(conn, oid, entidade_id=2)
    c2 = _contrato(conn, oid, entidade_id=1)
    conn.execute("UPDATE contratos SET nome_curto='Leblon' WHERE id=?", (c1,))
    conn.execute("UPDATE contratos SET nome_curto='Cavalaria' WHERE id=?", (c2,)); conn.commit()
    obras = {e["entidade_id"]: [o["obra"] for o in e["obras"]] for e in documentos.painel(conn)["empresas"]}
    assert obras == {1: ["Cavalaria", "Leblon"], 2: ["Leblon"], 3: ["Leblon"]}


def test_zip_das_vigentes_na_data(conn):
    pasta = db.db_path().parent / "certidoes"
    pasta.mkdir(exist_ok=True)
    (pasta / "1fgts.pdf").write_bytes(b"%PDF-1.4 fgts")
    conn.execute("UPDATE entidades SET nome_curto='Lotufo' WHERE id=1")
    conn.commit()
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-29")
    nome, dados = documentos.zip_vigentes(conn, 1, "2026-09-23")
    assert nome == "Certidoes - Lotufo - 2026-09-23.zip"
    assert zipfile.ZipFile(io.BytesIO(dados)).namelist() == ["Lotufo - FGTS - 2026-09-29.pdf"]
    with pytest.raises(ValueError, match="nenhuma certidão vigente"):
        documentos.zip_vigentes(conn, 1, "2026-10-15")


def test_orgao_que_so_exige_regularidade_gera_aviso(conn):
    # gate Sol, achado 5
    _contrato(conn, _orgao(conn, ["regularidade"], []))
    assert [a["tipo"] for a in documentos.avisos(conn, D(2026, 9, 23))] == ["regularidade_mes"]


def test_regularidade_de_entidade_desativada_e_recusada(conn):
    conn.execute("INSERT INTO entidades (id, nome, cnpj, papel, ativo) VALUES (9, 'X', '11444777000161', 'consorciada', 0)")
    conn.commit()
    with pytest.raises(ValueError, match="desativada"):
        documentos.registrar_regularidade(conn, 1, 9, "2026-07", "regularidades/x.pdf", "d" * 64, 10, None)


def test_zip_com_arquivo_ausente_e_erro_de_dominio(conn):
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-29")          # linha sem PDF na pasta
    with pytest.raises(ValueError, match="não está na pasta"):
        documentos.zip_vigentes(conn, 1, "2026-09-23")


def test_painel_diz_a_composicao_do_consorcio_o_dono_de_cada_obra_e_as_regularidades_anexadas(conn):
    # redesenho de Documentos (#161): a pagina da empresa precisa saber as consorciadas, de quem e' a garantia
    # de cada obra e o que ja' foi anexado da regularidade (so' leitura)
    _consorcio(conn)
    oid = _orgao(conn, ["fgts", "regularidade"], [])
    c_consorcio = _contrato(conn, oid, entidade_id=2)
    c_lotufo = _contrato(conn, oid, entidade_id=1)
    for comp in ("2026-06", "2026-07"):
        conn.execute("INSERT INTO regularidades (entidade_id, competencia, arquivo, sha256, tamanho) "
                     "VALUES (1, ?, ?, ?, 1)", (comp, f"regularidades/{comp}.pdf", comp[-2:] * 32))
    conn.commit()
    p = documentos.painel(conn)
    por_id = {e["entidade_id"]: e for e in p["empresas"]}
    assert por_id[2]["consorciadas"] == [1, 3] and por_id[2]["consorcios"] == []
    assert por_id[3]["consorcios"] == [2] and por_id[3]["consorciadas"] == []
    assert {o["contrato_id"]: o["entidade_id"] for o in p["contratos"]} == {c_consorcio: 2, c_lotufo: 1}
    anexadas = por_id[1]["regularidades_anexadas"]
    assert [a["competencia"] for a in anexadas] == ["2026-07", "2026-06"]
    assert set(anexadas[0]) == {"id", "competencia", "anexada_em"} and len(anexadas[0]["anexada_em"]) == 10
    assert por_id[3]["regularidades_anexadas"] == []


def test_empresa_contratada_entra_no_painel_mesmo_sem_certidao_exigida(conn):
    # revisor, rodada 1: o consorcio cujo orgao so' exige a regularidade ficava fora e a garantia dele sumia da tela
    _consorcio(conn)
    cid = _contrato(conn, _orgao(conn, ["regularidade"], []), entidade_id=2)
    p = documentos.painel(conn)
    assert 2 in {e["entidade_id"] for e in p["empresas"]}
    assert {o["contrato_id"]: o["entidade_id"] for o in p["contratos"]}[cid] == 2


def test_anexada_em_da_regularidade_e_o_dia_de_cuiaba(conn):
    # 01:30 UTC de 09/07 ainda e' 21:30 de 08/07 em Cuiaba
    conn.execute("INSERT INTO regularidades (entidade_id, competencia, arquivo, sha256, tamanho, criado_em) "
                 "VALUES (1, '2026-06', 'r.pdf', ?, 1, '2026-07-09 01:30:00')", ("a" * 64,))
    conn.commit()
    _contrato(conn, _orgao(conn, ["regularidade"], []))
    e = {x["entidade_id"]: x for x in documentos.painel(conn)["empresas"]}[1]
    assert e["regularidades_anexadas"][0]["anexada_em"] == "2026-07-08"


def test_aviso_de_garantia_leva_a_empresa_contratada(conn):
    from app import avisos
    _consorcio(conn)
    cid = _contrato(conn, _orgao(conn, ["fgts"], []), entidade_id=2)
    conn.execute("UPDATE contratos SET garantia_vigencia_fim='2026-09-30', garantia_apolice='A1' WHERE id=?", (cid,))
    conn.commit()
    g = [a for a in avisos.listar(conn, D(2026, 9, 23)) if a["tipo"] == "garantia_vencendo"]
    assert g and g[0]["entidade_id"] == 2


def test_painel_traz_orgao_cobertura_da_execucao_art_e_cno_de_cada_obra(conn):
    # issue #513: aba Garantias agrupa por orgao e diz se a garantia cobre o fim da execucao
    oid = _orgao(conn, ["fgts"], [])
    a = _contrato(conn, oid)
    b = _contrato(conn, oid, entidade_id=1, documentos_json="{}")
    sem = _contrato(conn, None)
    conn.execute("UPDATE contratos SET execucao_fim='2027-06-30', garantia_apolice='AP-1', "
                 "garantia_vigencia_fim='2027-12-31', cno='123', art='ART-9' WHERE id=?", (a,))
    conn.execute("UPDATE contratos SET execucao_fim='2027-06-30', garantia_apolice='AP-2', "
                 "garantia_vigencia_fim='2027-03-31' WHERE id=?", (b,))
    conn.commit()
    por = {o["contrato_id"]: o for o in documentos.painel(conn)["contratos"]}
    assert por[a]["orgao"] == "SINFRA" and por[a]["cobre_execucao"] == {"cobre": True, "ate": "2027-06-30"}
    assert (por[a]["cno"], por[a]["art"]) == ("123", "ART-9")
    assert por[b]["cobre_execucao"] == {"cobre": False, "ate": "2027-06-30"} and por[b]["cno"] is None
    assert por[sem]["cobre_execucao"]["cobre"] is None and por[sem]["orgao"] == "SINFRA"


def test_painel_diz_o_tipo_do_contratante_de_cada_obra(conn):
    # issue #651: contrato de contratante privado vai para o grupo "Privados" da aba Garantias
    conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('privado-x','Privado X','prefeitura',?)",
                 (json.dumps({"tipo_contratante": "PRIVADO"}),))
    conn.commit()
    privado = _contrato(conn, conn.execute("SELECT id FROM orgaos WHERE chave='privado-x'").fetchone()[0])
    publico = _contrato(conn, _orgao(conn, ["fgts"], []))
    sem_orgao = _contrato(conn, None)
    por = {o["contrato_id"]: o["tipo_contratante"] for o in documentos.painel(conn)["contratos"]}
    assert por == {privado: "PRIVADO", publico: "PÚBLICO", sem_orgao: "PÚBLICO"}


def test_painel_diz_a_primeira_competencia_anexada_da_empresa(conn):
    # issue #651: mes anterior ao primeiro PDF da empresa nao e' cobrado; a lista das anexadas tem teto, o minimo nao
    _consorcio(conn)
    _contrato(conn, _orgao(conn, ["regularidade"], []), entidade_id=2)
    for i in range(26):                                  # 26 competencias: passa do teto de 24 da lista
        comp = f"{2024 + i // 12}-{i % 12 + 1:02d}"
        conn.execute("INSERT INTO regularidades (entidade_id, competencia, arquivo, sha256, tamanho) "
                     "VALUES (1, ?, ?, ?, 1)", (comp, f"regularidades/{comp}.pdf", f"{i:02d}" * 32))
    conn.commit()
    por = {e["entidade_id"]: e for e in documentos.painel(conn)["empresas"]}
    assert por[1]["primeira_regularidade"] == "2024-01" and len(por[1]["regularidades_anexadas"]) == 24
    assert por[2]["primeira_regularidade"] is None


# --- issue #658: proximo protocolo previsto e "Renovar agora" ----------------------------------

def _medicao(conn, contrato_id, numero, estado, protocolos=()):
    mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) VALUES (?,?,'execucao',?,?)",
                       (contrato_id, numero, f"2026-{numero:02d}", estado)).lastrowid
    for data, etapa in protocolos:
        conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, etapa) VALUES (?, ?, 'manual', ?)",
                     (mid, data, etapa))
    conn.commit()
    return mid


def test_proximo_protocolo_previsto_nos_tres_casos(conn):
    hoje = D(2026, 9, 23)
    oid = _orgao(conn, ["fgts"], [])
    com_protocolo, com_nota, sem_nada, atrasada, encerrada = (
        _contrato(conn, oid, documentos_json=json.dumps({"n": i})) for i in range(5))
    conn.execute("UPDATE contratos SET estado='encerrado' WHERE id=?", (encerrada,))
    # um mes depois do ULTIMO protocolo de nota (o da planilha e o da medicao cancelada nao contam)
    _medicao(conn, com_protocolo, 1, "protocolada", [("2026-08-05", "nota")])
    _medicao(conn, com_protocolo, 2, "protocolada", [("2026-09-10", "nota"), ("2026-09-20", "planilha")])
    _medicao(conn, com_protocolo, 3, "cancelada", [("2026-09-22", "nota")])
    # nota emitida esperando protocolo: e' hoje, mesmo com protocolo anterior recente
    _medicao(conn, com_nota, 1, "protocolada", [("2026-09-15", "nota")])
    _medicao(conn, com_nota, 2, "nota_emitida")
    # o previsto que ja' passou nao fica no passado: e' hoje
    _medicao(conn, atrasada, 1, "protocolada", [("2026-05-31", "nota")])
    _medicao(conn, encerrada, 1, "protocolada", [("2026-09-10", "nota")])
    assert documentos.proximos_protocolos(conn, hoje) == {
        com_protocolo: D(2026, 10, 10), com_nota: hoje, sem_nada: None, atrasada: hoje}


def test_nota_emitida_de_obra_sem_envio_da_nota_nao_espera_protocolo(conn):
    """#743: na obra cujo cadastro nao tem o passo "Envio da nota", a nota emitida ja' espera o pagamento
    (`medicoes.recebe_sem_protocolo`, a decisao do dinheiro): nao ha' protocolo pela frente, e a certidao nao vira
    "a renovar agora" por causa dela."""
    hoje = D(2026, 9, 23)
    oid = _orgao(conn, ["fgts"], [])
    sem_envio, sem_envio_com_anterior, com_envio = (
        _contrato(conn, oid, documentos_json=json.dumps({"n": i})) for i in range(3))
    sem_passo = json.dumps(["notas", "pagamento"])
    conn.execute("UPDATE contratos SET passos_medicao=? WHERE id IN (?, ?)", (sem_passo, sem_envio, sem_envio_com_anterior))
    conn.execute("UPDATE contratos SET passos_medicao=? WHERE id=?", (json.dumps(["notas", "envio_nota", "pagamento"]), com_envio))
    _medicao(conn, sem_envio, 1, "nota_emitida")
    _medicao(conn, sem_envio_com_anterior, 1, "protocolada", [("2026-09-15", "nota")])
    _medicao(conn, sem_envio_com_anterior, 2, "nota_emitida")
    _medicao(conn, com_envio, 1, "nota_emitida")
    assert documentos.proximos_protocolos(conn, hoje) == {
        sem_envio: None, sem_envio_com_anterior: D(2026, 10, 15), com_envio: hoje}


def test_um_mes_depois_do_dia_31_cai_no_fim_do_mes_seguinte(conn):
    cid = _contrato(conn, _orgao(conn, ["fgts"], []))
    _medicao(conn, cid, 1, "protocolada", [("2027-01-31", "nota")])
    assert documentos.proximos_protocolos(conn, D(2027, 2, 1)) == {cid: D(2027, 2, 28)}


def test_renovar_agora_pela_data_do_proximo_protocolo(conn):
    hoje = D(2026, 9, 23)
    _consorcio(conn)
    oid = _orgao(conn, ["fgts", "federal", "municipal", "estadual"], [])
    cid = _contrato(conn, oid)
    _medicao(conn, cid, 1, "protocolada", [("2026-09-10", "nota")])       # proximo protocolo: 10/10/2026
    _cert(conn, 1, "fgts", "2026-09-06", "2026-10-05")          # vence antes do protocolo
    _cert(conn, 1, "federal", "2026-06-01", "2026-11-20")       # vence depois
    _cert(conn, 1, "municipal", "2026-08-20", "2026-09-20")     # vencida
    # estadual: nunca anexada
    lista = documentos.renovar_agora(conn, hoje)
    assert [(x["entidade_id"], x["chave"], x["situacao"], x["validade"], x["proximo_protocolo"]) for x in lista] == [
        (1, "municipal", "vencida", "2026-09-20", "2026-10-10"),
        (1, "estadual", "faltando", None, "2026-10-10"),
        (1, "fgts", "ok", "2026-10-05", "2026-10-10")]
    assert lista[0]["entidade"] == "Lotufo"
    assert lista[2]["link_emissao"] == documentos.tipo_por_chave(conn, "fgts")["link_emissao"]
    # o painel devolve a mesma lista e marca cada certidao
    p = documentos.painel(conn, hoje)
    assert p["renovar_agora"] == lista
    linhas = {x["chave"]: x for x in {e["entidade_id"]: e for e in p["empresas"]}[1]["certidoes"]}
    assert (linhas["fgts"]["renovar"], linhas["fgts"]["proximo_protocolo"]) == (True, "2026-10-10")
    assert (linhas["federal"]["renovar"], linhas["federal"]["proximo_protocolo"]) == (False, None)
    assert linhas["municipal"]["renovar"] is True and linhas["estadual"]["renovar"] is True
    assert linhas["trabalhista"]["renovar"] is False            # nao exigida


def test_certidao_que_vence_depois_do_protocolo_nao_entra_mesmo_a_menos_de_7_dias(conn):
    hoje = D(2026, 9, 23)
    cid = _contrato(conn, _orgao(conn, ["fgts"], []))
    _medicao(conn, cid, 1, "protocolada", [("2026-09-15", "nota")])
    _medicao(conn, cid, 2, "nota_emitida")                      # proximo protocolo: hoje
    _cert(conn, 1, "fgts", "2026-08-28", "2026-09-26")          # vence em 3 dias, depois do protocolo
    assert documentos.renovar_agora(conn, hoje) == []
    # a situacao que o Inicio, os avisos e o checklist leem nao muda
    assert documentos.situacao(conn, 1, documentos.tipo_por_chave(conn, "fgts"), hoje)["situacao"] == "vencendo"


def test_obra_sem_protocolo_anterior_vale_o_limite_de_7_dias(conn):
    hoje = D(2026, 9, 23)
    _contrato(conn, _orgao(conn, ["fgts", "federal"], []))
    _cert(conn, 1, "fgts", "2026-09-01", "2026-09-30")          # 7 dias: entra
    _cert(conn, 1, "federal", "2026-06-01", "2026-10-01")       # 8 dias: nao entra
    lista = documentos.renovar_agora(conn, hoje)
    assert [(x["chave"], x["proximo_protocolo"]) for x in lista] == [("fgts", None)]


def test_renovar_agora_olha_a_obra_que_protocola_mais_tarde_e_devolve_a_primeira_que_trava(conn):
    hoje = D(2026, 9, 23)
    oid = _orgao(conn, ["fgts"], [])
    a = _contrato(conn, oid, documentos_json=json.dumps({"n": 1}))
    b = _contrato(conn, oid, documentos_json=json.dumps({"n": 2}))
    _medicao(conn, a, 1, "protocolada", [("2026-08-28", "nota")])      # 28/09
    _medicao(conn, b, 1, "protocolada", [("2026-09-20", "nota")])      # 20/10
    _cert(conn, 1, "fgts", "2026-09-06", "2026-10-05")          # passa pela obra A, trava a B
    assert [x["proximo_protocolo"] for x in documentos.renovar_agora(conn, hoje)] == ["2026-10-20"]


def test_renovar_agora_fica_fora_da_empresa_desativada(conn):
    hoje = D(2026, 9, 23)
    _consorcio(conn)
    _contrato(conn, _orgao(conn, ["fgts"], []), entidade_id=2)
    conn.execute("UPDATE entidades SET ativo=0 WHERE id=3")
    conn.commit()
    assert {x["entidade_id"] for x in documentos.renovar_agora(conn, hoje)} == {1, 2}



# --- Documentos no kit (04/12/2026): ZIP de varias empresas, proximo protocolo, apolice e CNO, cobranca -------------

def _pdf_na_pasta(nome):
    pasta = db.db_path().parent / "certidoes"
    pasta.mkdir(exist_ok=True)
    (pasta / nome).write_bytes(b"%PDF-1.4 " + nome.encode())


def test_zip_de_varias_empresas_tem_uma_pasta_por_empresa_so_com_as_exigidas(conn):
    _consorcio(conn)
    _contrato(conn, _orgao(conn, ["fgts", "federal", "falencia"], []), entidade_id=2)
    for ent in (1, 2, 3):
        _pdf_na_pasta(f"{ent}fgts.pdf")
        _cert(conn, ent, "fgts", "2026-08-31", "2026-09-29")
    _pdf_na_pasta("1federal.pdf")
    _cert(conn, 1, "federal", "2026-07-01", "2026-12-28")
    _pdf_na_pasta("1falencia.pdf")
    _cert(conn, 1, "falencia", "2026-09-01", "2026-10-20")         # falencia nunca entra
    nome, dados, conteudo = documentos.zip_empresas(conn, [2, 1, 3], "2026-09-23")
    assert nome == "certidoes_2026-09-23.zip"
    assert sorted(zipfile.ZipFile(io.BytesIO(dados)).namelist()) == [
        "Complexo Leblon/Complexo Leblon - FGTS - 2026-09-29.pdf",
        "Lotufo/Lotufo - FEDERAL - 2026-12-28.pdf", "Lotufo/Lotufo - FGTS - 2026-09-29.pdf",
        "Rivoli/Rivoli - FGTS - 2026-09-29.pdf"]
    por = {c["entidade_id"]: c for c in conteudo}
    assert [c["entidade_id"] for c in conteudo] == [2, 1, 3]
    assert por[1] == {"entidade_id": 1, "entidade": "Lotufo", "vao": ["federal", "fgts"], "faltam": [], "total": 2,
                      "falha": None}
    assert por[2]["faltam"] == [{"chave": "federal", "motivo": "sem_registro", "validade": None}]


def test_zip_de_uma_empresa_leva_o_nome_dela_e_diz_por_que_cada_uma_ficou_fora(conn):
    _contrato(conn, _orgao(conn, ["fgts", "federal", "trabalhista"], []))
    conn.execute("UPDATE entidades SET nome_curto='Construtora Alfa' WHERE id=1"); conn.commit()
    _pdf_na_pasta("1fgts.pdf")
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-29")
    _cert(conn, 1, "federal", "2026-03-01", "2026-09-20")          # venceu antes de hoje (23/09)
    _cert(conn, 1, "trabalhista", "2026-09-25", "2027-03-20")      # emitida depois da data pedida
    nome, _, conteudo = documentos.zip_empresas(conn, [1], "2026-09-23")
    assert nome == "construtora-alfa_certidoes_2026-09-23.zip"
    assert conteudo[0]["faltam"] == [{"chave": "federal", "motivo": "vencida", "validade": "2026-09-20"},
                                     {"chave": "trabalhista", "motivo": "emitida_depois", "validade": None}]
    # numa data futura, a FGTS ainda valida hoje "vale somente ate'" antes da data
    previa = documentos.previa_zip(conn, [1], "2026-10-05")[0]
    assert {"chave": "fgts", "motivo": "valida_ate", "validade": "2026-09-29"} in previa["faltam"]
    assert previa["vao"] == ["trabalhista"] and previa["falha"] == {"motivo": "arquivo", "chave": "trabalhista"}
    assert "_arquivos" not in previa


def test_zip_com_arquivo_sumido_deixa_so_aquela_empresa_sem_pasta(conn):
    _consorcio(conn)
    _contrato(conn, _orgao(conn, ["fgts"], []), entidade_id=2)
    _pdf_na_pasta("1fgts.pdf")
    _cert(conn, 1, "fgts", "2026-08-31", "2026-09-29")
    _cert(conn, 3, "fgts", "2026-08-31", "2026-09-29")             # PDF nao esta' na pasta
    nome, dados, conteudo = documentos.zip_empresas(conn, [1, 3], "2026-09-23")
    assert zipfile.ZipFile(io.BytesIO(dados)).namelist() == ["Lotufo/Lotufo - FGTS - 2026-09-29.pdf"]
    assert nome == "lotufo_certidoes_2026-09-23.zip"
    assert {c["entidade_id"]: c["falha"] for c in conteudo} == {1: None, 3: {"motivo": "arquivo", "chave": "fgts"}}
    with pytest.raises(ValueError, match="Nenhuma das empresas"):
        documentos.zip_empresas(conn, [3], "2026-09-23")
    assert documentos.previa_zip(conn, [2], "2026-09-23")[0]["falha"] == {"motivo": "nenhuma_vigente"}


def test_zip_de_empresa_sem_exigencia_nao_gera_pasta(conn):
    previa = documentos.previa_zip(conn, [1], "2026-09-23")[0]
    assert (previa["vao"], previa["faltam"], previa["total"]) == ([], [], 0)
    assert previa["falha"] == {"motivo": "nenhuma_exigida"}


def test_painel_diz_o_proximo_protocolo_da_empresa_e_os_arquivos_da_apolice_e_do_cno(conn, monkeypatch):
    oid = _orgao(conn, ["fgts"], [])
    a = _contrato(conn, oid)
    b = _contrato(conn, oid, documentos_json="{}")
    monkeypatch.setattr(documentos, "proximos_protocolos",
                        lambda c, hoje=None: {a: D(2026, 10, 9), b: D(2026, 9, 30)})
    conn.execute("UPDATE contratos SET garantia_apolice=' AP-7 ', garantia_arquivo='anexos/a.pdf', "
                 "cno_arquivo='anexos/c.pdf' WHERE id=?", (a,))
    conn.commit()
    p = documentos.painel(conn)
    assert {e["entidade_id"]: e["proximo_protocolo"] for e in p["empresas"]} == {1: "2026-09-30"}
    por = {o["contrato_id"]: o for o in p["contratos"]}
    assert (por[a]["apolice"], por[a]["apolice_arquivo"], por[a]["cno_arquivo"]) == ("AP-7", True, True)
    assert por[a]["garantia"] is None                           # sem vigencia: a apolice aparece mesmo assim
    assert (por[b]["apolice"], por[b]["apolice_arquivo"], por[b]["cno_arquivo"]) == (None, False, False)


def test_situacao_da_cobranca_automatica(conn):
    from app import cobranca_certidoes as cc
    agora = datetime.datetime(2026, 9, 23, 10, 0)                  # quarta-feira, 10h
    assert cc.situacao(conn, agora, 3) is None                     # nunca houve cobranca nem destinatario
    conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('cobranca_certidoes', ?)",
                 (json.dumps({"para": ["engenharia@exemplo.com.br"], "enviada_por": ["u@l.com"]}),))
    conn.execute("INSERT INTO cobranca_certidoes_envios (certidao_tipo, entidade_id, enviado_em, motivo) VALUES "
                 "(1, 1, '2026-09-22 12:02:00', 'renovar 2026-09-22'), (2, 1, '2026-09-22 12:02:01', 'renovar 2026-09-22')")

    def saiu(em):
        conn.execute("INSERT INTO envios (tipo, para, copia, assunto, enviado_em, usuario_id, remetente) VALUES "
                     "('cobranca_certidoes', '[]', '[]', 'x', ?, (SELECT MIN(id) FROM usuarios), 'u@l.com')", (em,))
        conn.commit()
    saiu("2026-09-22 12:02:03")
    s = cc.situacao(conn, agora, 3)
    assert s == {"ultima": "2026-09-22T08:02", "certidoes": 2, "para": ["engenharia@exemplo.com.br"],
                 "nao_enviada_hoje": True, "nao_confirmada": None}
    assert cc.situacao(conn, agora.replace(hour=8, minute=30), 3)["nao_enviada_hoje"] is False   # ainda no horario
    assert cc.situacao(conn, agora, 0)["nao_enviada_hoje"] is False                               # nada a renovar
    assert cc.situacao(conn, datetime.datetime(2026, 9, 26, 15, 0), 3)["nao_enviada_hoje"] is False  # sabado
    conn.execute("INSERT INTO cobranca_certidoes_envios (certidao_tipo, entidade_id, enviado_em, motivo) VALUES "
                 "(1, 1, '2026-09-23 12:01:00', 'renovar 2026-09-23')")
    conn.commit()
    # o dia foi marcado e nenhum e-mail ficou registrado (o servidor caiu, ou a Microsoft nao respondeu)
    assert cc.situacao(conn, datetime.datetime(2026, 9, 23, 8, 10), 3)["nao_confirmada"] is None      # ainda pode estar saindo
    s = cc.situacao(conn, agora, 3)
    assert (s["ultima"], s["certidoes"], s["nao_enviada_hoje"], s["nao_confirmada"]) == (
        "2026-09-22T08:02", 2, False, "2026-09-23T08:01")
    assert cc.situacao(conn, datetime.datetime(2026, 9, 24, 8, 30), 3)["nao_confirmada"] == "2026-09-23T08:01"
    assert cc.situacao(conn, datetime.datetime(2026, 9, 24, 9, 30), 3)["nao_confirmada"] is None      # a lista ja' saiu de novo
    saiu("2026-09-23 12:01:02")
    s = cc.situacao(conn, agora, 3)
    assert s["nao_confirmada"] is None
    assert (s["ultima"], s["certidoes"], s["nao_enviada_hoje"]) == ("2026-09-23T08:01", 1, False)
    # sem destinatario no cadastro, a cobranca nao sai por desenho: a de amanha nao vira "nao saiu"
    conn.execute("DELETE FROM cadastro_geral WHERE chave='cobranca_certidoes'")
    conn.commit()
    s = cc.situacao(conn, datetime.datetime(2026, 9, 24, 10, 0), 3)
    assert (s["ultima"], s["para"], s["nao_enviada_hoje"]) == ("2026-09-23T08:01", [], False)

import datetime
import hashlib
import json
import re
import sqlite3
import zipfile

import pytest
from app import arquivos, auth, cadastro_aplicar, correio, db, dinheiro, espelhos, graph, medicoes, notas, sino
from tests.test_cadastro_aplicar import _cad_com_espelho
from tests.test_cadastro_arquivos import _modelo_completo
from tests.test_envio_reserva import CEDO_PARA_REGISTRAR, CorreioFalso


@pytest.fixture
def ambiente(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    conn = db.get_conn(); db.migrate(conn)
    uid = auth.criar_usuario(conn, "Maria", "maria@l.com", "senha-forte-123", "engenharia")
    conn.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0"); conn.commit()
    cad = _cad_com_espelho(tmp_path)
    m = tmp_path / "m.docx"; m.write_bytes(_modelo_completo())
    cad["espelho"][0]["modelos"]["medicao"] = {"caminho": m, "sha256": hashlib.sha256(m.read_bytes()).hexdigest()}
    cad["espelho"][0]["situacao"] = cad["espelho"][0]["regra"]["situacao"] = "ativa"
    cadastro_aplicar.aplicar(conn, uid, cad)
    cid = conn.execute("SELECT id FROM contratos").fetchone()[0]
    yield conn, {"id": uid, "email": "maria@l.com"}, cid
    conn.close()


def test_previa_uma_linha_por_nota_e_medicoes_a_criar(ambiente):
    conn, u, cid = ambiente
    p = espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 27850992})
    assert [s["chave"] for s in p["saidas"]] == ["medicao"]
    assert p["saidas"][0]["nome_arquivo"] == "ESPELHO - MT-402 - 23ª Medição (01.2026).docx"
    assert p["medicoes"] == [{"tipo": "execucao", "valor_centavos": 27850992, "existente": None, "sem_boletim": False}]
    assert p["travados"] == [] and p["entradas"] == {"medicao": 27850992}      # #284: nada vem da medicao


def test_gerar_cria_medicao_espelho_arquivo_e_documento(ambiente):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 27850992})
    d = espelhos.detalhe(conn, eid)
    assert d["versao"] == 1 and d["situacao"] == "vigente" and len(d["arquivos"]) == 1
    assert d["criado_por_nome"] == "Maria"
    mid = d["medicoes"][0]["id"]
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_gerado"
    doc = conn.execute("SELECT * FROM medicao_documentos WHERE medicao_id=?", (mid,)).fetchone()
    assert doc["tipo_doc"] == "espelho" and doc["arquivo"].startswith("espelhos/") and doc["espelho_id"] == eid
    with zipfile.ZipFile(arquivos.caminho_seguro(doc["arquivo"])) as z:
        assert "278.509,92" in z.read("word/document.xml").decode("utf-8")
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='espelho.gerar'").fetchone()[0] == 1


def test_gerar_de_novo_versiona_e_atualiza_o_valor(ambiente):
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="órgão corrigiu")
    d1, d2 = espelhos.detalhe(conn, e1), espelhos.detalhe(conn, e2)
    assert (d1["situacao"], d1["motivo"], d2["versao"], d2["situacao"]) == ("substituido", "órgão corrigiu", 2, "vigente")
    assert d1["medicoes"][0]["id"] == d2["medicoes"][0]["id"]
    assert medicoes.detalhe(conn, d2["medicoes"][0]["id"])["valor_protocolado_centavos"] == 200
    assert [x["versao"] for x in espelhos.listar(conn, cid)] == [2, 1]


def test_regra_em_prova_ou_ausente_recusa(ambiente):
    conn, u, cid = ambiente
    conn.execute("UPDATE espelho_regras SET situacao='prova'"); conn.commit()
    with pytest.raises(ValueError, match="fluxo antigo"):
        espelhos.previa(conn, cid, 1, "2026-01", {"medicao": 1})


def test_entrada_desconhecida_e_tudo_zero_recusam(ambiente):
    conn, u, cid = ambiente
    with pytest.raises(ValueError, match="entrada"):
        espelhos.previa(conn, cid, 1, "2026-01", {"reajuste": 1})
    with pytest.raises(ValueError, match="nenhuma nota"):
        espelhos.previa(conn, cid, 1, "2026-01", {"medicao": 0})


def test_medicao_protocolada_nao_ganha_espelho_novo(ambiente):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 5, "2026-01", {"medicao": 100})
    mid = espelhos.detalhe(conn, eid)["medicoes"][0]["id"]
    medicoes.registrar_protocolo(conn, u["id"], mid, "2026-02-01", "CT-1", None, "manual")
    with pytest.raises(ValueError, match="protocolada"):
        espelhos.previa(conn, cid, 5, "2026-01", {"medicao": 200})


# --- envio ao faturamento -----------------------------------------------------------------

def test_rotulo_da_medicao_no_assunto():
    s = lambda *n: [{"natureza": x} for x in n]
    assert espelhos.rotulo_medicao(10, s("medicao")) == "10ª Medição"
    assert espelhos.rotulo_medicao(10, s("medicao", "reajuste")) == "10ª Medição e Reajuste"
    assert espelhos.rotulo_medicao(14, s("medicao", "projeto")) == "14ª Medição e Projeto"
    assert espelhos.rotulo_medicao(3, s("medicao", "projeto", "reajuste")) == "3ª Medição, Projeto e Reajuste"
    assert espelhos.rotulo_medicao(3, s("reajuste")) == "3ª Reajuste"


def test_previa_do_envio_monta_destinatarios_assunto_e_anexos(ambiente):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 27850992})
    p = espelhos.previa_envio(conn, eid)
    assert p["para"] == ["f@x.com"] and p["assunto"] == "Emissão NF - 23ª Medição - MT-402"
    assert [a["nome"] for a in p["anexos"]] == ["ESPELHO - MT-402 - 23ª Medição (01.2026).docx"]
    assert p["corpo"] == "Bom dia." and p["avisos"] == []


def test_consorciada_emissora_entra_nos_destinatarios_e_remetente_sai_da_copia(ambiente):
    conn, u, cid = ambiente
    conn.execute("INSERT INTO entidades (nome, cnpj, papel, chave, emails_faturamento) "
                 "VALUES ('Rivoli','31201111000190','consorciada','rivoli',?)", (json.dumps(["adm@zeta.exemplo.com.br"]),))
    conn.execute("UPDATE cadastro_geral SET valor=? WHERE chave='faturamento'", (json.dumps(
        {"para": ["f@x.com"], "copia": ["maria@l.com", "leo@x.com"], "assunto": "{medicao} - {obra}", "corpo": "{saudacao}"}),))
    conn.commit()
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(
        [{**s, "emissor": "rivoli"} for s in espelhos.detalhe(conn, eid)["saidas"]]), eid)); conn.commit()
    p = espelhos.previa_envio(conn, eid, remetente="maria@l.com")
    assert p["para"] == ["f@x.com", "adm@zeta.exemplo.com.br"] and p["copia"] == ["leo@x.com"]
    assert p["corpo"] in ("Bom dia.", "Boa tarde.")


def test_previa_tira_da_copia_a_conta_do_outlook_diferente_do_login(ambiente):
    conn, u, cid = ambiente
    conn.execute("UPDATE cadastro_geral SET valor=? WHERE chave='faturamento'", (json.dumps(
        {"para": ["f@x.com"], "copia": ["leo.tal@x.com", "maria@l.com", "luana@l.com"], "assunto": "{medicao} - {obra}",
         "corpo": "{saudacao}"}),))
    conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto) "
                 "VALUES ('espelho', ?, 'leo.tal@x.com', '[]', '[]', 'antes')", (u["id"],))
    conn.commit()
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, eid, remetente=u["email"])
    assert p["copia"] == ["luana@l.com"]


def test_enviar_registra_liga_medicoes_e_avanca_o_estado(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 27850992})
    p = espelhos.previa_envio(conn, eid)
    envio_id = espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"] + "\nLink: x")
    d = espelhos.detalhe(conn, eid)
    assert d["envio_id"] == envio_id and d["envio"]["para"] == ["f@x.com"]
    assert medicoes.detalhe(conn, d["medicoes"][0]["id"])["estado"] == "espelho_enviado"
    assert conn.execute("SELECT COUNT(*) FROM envio_medicoes WHERE envio_id=?", (envio_id,)).fetchone()[0] == 1
    gravado = json.loads(sorted((tmp_path / "sim" / "enviados").glob("*.json"))[0].read_text(encoding="utf-8"))
    assert gravado["anexos"][0]["nome"].endswith(".docx") and "<p>Link: x</p>" in gravado["corpo"]


def test_falha_no_envio_nao_muda_nada(ambiente, monkeypatch):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})

    def quebra(*a, **k):
        raise graph.ErroGraph("Graph fora")
    monkeypatch.setattr(correio, "enviar_e_registrar", quebra)
    p = espelhos.previa_envio(conn, eid)
    with pytest.raises(graph.ErroGraph):
        espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    d = espelhos.detalhe(conn, eid)
    assert d["envio_id"] is None and medicoes.detalhe(conn, d["medicoes"][0]["id"])["estado"] == "espelho_gerado"
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_espelho_recusado_pela_conta_microsoft_fica_no_sino_ate_sair(ambiente, monkeypatch, tmp_path):
    monkeypatch.setenv("DASH_GRAPH_TOKENS_DIR", str(tmp_path / "tokens"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, eid)
    monkeypatch.setattr(correio, "cliente", CorreioFalso(falha=graph.TokenRecusado("a Microsoft recusou")))
    with pytest.raises(graph.TokenRecusado):
        espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    mid = espelhos.detalhe(conn, eid)["medicoes"][0]["id"]
    item, = sino._nao_enviados(conn)
    assert item["titulo"] == "Espelho não enviado: recusado pela conta Microsoft"
    assert item["destino"] == {"tipo": "medicao", "contrato_id": cid, "medicao_id": mid, "passo": "espelhos"}
    # a versao nova toma o lugar: o que falta enviar e' ela, e nao a que falhou
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200})
    assert sino._nao_enviados(conn) == []
    p = espelhos.previa_envio(conn, e2)
    with pytest.raises(graph.TokenRecusado):
        espelhos.enviar(conn, u, e2, p["para"], p["copia"], p["assunto"], p["corpo"])
    assert len(sino._nao_enviados(conn)) == 1
    monkeypatch.setattr(correio, "cliente", CorreioFalso())
    espelhos.enviar(conn, u, e2, p["para"], p["copia"], p["assunto"], p["corpo"])
    assert sino._nao_enviados(conn) == []


def test_versao_substituida_nao_se_envia_e_a_nova_volta_a_espelho_gerado(ambiente, tmp_path, monkeypatch):
    # issue #359 (decisao do dono de 03/11/2026): a versao nova da medicao com espelho enviado volta a
    # `espelho_gerado` ate' o envio dela ao faturamento (antes, desde a #208, ficava `espelho_enviado`)
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    mid = espelhos.detalhe(conn, e1)["medicoes"][0]["id"]
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_gerado"
    with pytest.raises(ValueError, match="substitu"):
        espelhos.previa_envio(conn, e1)
    p2 = espelhos.previa_envio(conn, e2)
    assert any("versão 1" in a for a in p2["avisos"])
    espelhos.enviar(conn, u, e2, p2["para"], p2["copia"], p2["assunto"], p2["corpo"])
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    volta = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='medicao.estado' AND entidade_id=? "
                         "ORDER BY id", (mid,)).fetchall()
    assert [(json.loads(a)["estado"], json.loads(d)["estado"]) for a, d in volta] == [
        ("espelho_gerado", "espelho_enviado"), ("espelho_enviado", "espelho_gerado"),
        ("espelho_gerado", "espelho_enviado")]


def test_envio_fecha_nota_emitida_quando_a_nota_ja_alocada_atende_o_espelho_novo(ambiente, tmp_path, monkeypatch):
    """Gate Sol, rodada 5 da PR #555: a versao nova do espelho pode ser atendida por nota ja' alocada (valor corrigido
    para o da nota); como o fechamento so' rodava ao alocar, a medicao ficava em `espelho_enviado` com `faltam` zero.
    O envio da versao nova fecha `nota_emitida` com a data da nota."""
    from app import sincronizacao_rm
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    mid = espelhos.detalhe(conn, e1)["medicoes"][0]["id"]
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 901, '901', 200, '2026-02-03')").lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, mid, "manual", None, "teste")
    assert (notas.faltam(conn, mid), medicoes.detalhe(conn, mid)["estado"]) == (1, "espelho_enviado")   # R$ 1,00 x R$ 2,00
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    assert (notas.faltam(conn, mid), medicoes.detalhe(conn, mid)["estado"]) == (0, "espelho_gerado")
    p2 = espelhos.previa_envio(conn, e2)
    espelhos.enviar(conn, u, e2, p2["para"], p2["copia"], p2["assunto"], p2["corpo"])
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["nota_emitida_em"]) == ("nota_emitida", "2026-02-03")


def test_mesmo_numero_com_outra_competencia_substitui_em_vez_de_duplicar(ambiente):
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 10, "2026-05", {"medicao": 100})
    e2 = espelhos.gerar(conn, u, cid, 10, "2026-06", {"medicao": 200})
    assert espelhos.detalhe(conn, e1)["situacao"] == "substituido"
    assert (espelhos.detalhe(conn, e2)["versao"], espelhos.detalhe(conn, e2)["situacao"]) == (2, "vigente")
    assert conn.execute("SELECT COUNT(*) FROM espelhos WHERE contrato_id=? AND numero=10 AND situacao='vigente'",
                        (cid,)).fetchone()[0] == 1


def test_enviar_recusa_medicao_cancelada_antes_de_mandar(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 11, "2026-05", {"medicao": 100})
    mid = espelhos.detalhe(conn, eid)["medicoes"][0]["id"]
    medicoes.mudar_estado(conn, u["id"], mid, "cancelada", "teste")
    p = espelhos.previa_envio(conn, eid)
    with pytest.raises(ValueError, match="cancelada"):
        espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    assert not (tmp_path / "sim").exists()


def test_gravar_bytes_regrava_arquivo_com_hash_que_nao_bate(ambiente):
    caminho, sha = arquivos.gravar_bytes("espelhos", b"conteudo bom", "bin")
    alvo = arquivos.caminho_seguro(caminho)
    alvo.write_bytes(b"truncado")
    arquivos.gravar_bytes("espelhos", b"conteudo bom", "bin")
    assert alvo.read_bytes() == b"conteudo bom"


def _periodo_da_planilha(conn, mid, versao, inicio, fim):
    conn.execute("INSERT INTO medicao_planilhas (medicao_id, versao, periodo_inicio, periodo_fim, valor_pedido_centavos, "
                 "acumulado_anterior_centavos, origem, motivo) VALUES (?,?,?,?,100,0,'manual','revisado')", (mid, versao, inicio, fim))


def test_previa_avisa_quando_o_periodo_do_espelho_nao_e_o_da_medicao(ambiente):
    """A medicao que cobre dois meses: o espelho so' do ultimo pediria a nota com o periodo errado."""
    conn, u, cid = ambiente
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, periodo_inicio, periodo_fim) "
                 "VALUES (?, 2, 'execucao', '2026-10', 'prevista', '2026-09-01', '2026-10-31')", (cid,))
    mid = conn.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    aviso = ("O período do espelho (01/10/2026 a 31/10/2026) é diferente do período da medição "
             "(01/09/2026 a 31/10/2026): confira")
    assert aviso in espelhos.previa(conn, cid, 2, "2026-10", {"medicao": 100})["avisos"]
    dois = espelhos.validar_periodo("2026-10", "2026-09-01", "2026-10-31")
    assert not any("período" in a for a in espelhos.previa(conn, cid, 2, "2026-10", {"medicao": 100}, dois)["avisos"])
    # a planilha vigente manda sobre o periodo gravado na medicao
    _periodo_da_planilha(conn, mid, 1, "2026-09-01", "2026-10-31"); _periodo_da_planilha(conn, mid, 2, "2026-10-01", "2026-10-31")
    assert not any("período" in a for a in espelhos.previa(conn, cid, 2, "2026-10", {"medicao": 100})["avisos"])
    assert any("período" in a for a in espelhos.previa(conn, cid, 2, "2026-10", {"medicao": 100}, dois)["avisos"])


def test_medicao_sem_periodo_gravado_nao_avisa(ambiente):
    conn, u, cid = ambiente
    espelhos.gerar(conn, u, cid, 1, "2026-08", {"medicao": 100}, periodo=("2026-07-01", "2026-08-31"))
    assert not any("período" in a for a in espelhos.previa(conn, cid, 1, "2026-08", {"medicao": 100})["avisos"])


def test_periodo_fora_do_mes_civil_vai_no_docx_e_fica_gravado(ambiente):
    # Terminais BRT 1a: 01/07 a 31/08/2026 na competencia 08; mes inteiro = NULL (nao grava o obvio)
    conn, u, cid = ambiente
    per = espelhos.validar_periodo("2026-08", "2026-07-01", "2026-08-31")
    assert espelhos.previa(conn, cid, 1, "2026-08", {"medicao": 100}, per)["periodo"] == "01/07/2026 A 31/08/2026"
    eid = espelhos.gerar(conn, u, cid, 1, "2026-08", {"medicao": 100}, periodo=per)
    d = espelhos.detalhe(conn, eid)
    assert (d["periodo_inicio"], d["periodo_fim"]) == ("2026-07-01", "2026-08-31")
    with zipfile.ZipFile(arquivos.caminho_seguro(conn.execute(
            "SELECT arquivo FROM medicao_documentos WHERE espelho_id=?", (eid,)).fetchone()[0])) as z:
        assert "01/07/2026 A 31/08/2026" in z.read("word/document.xml").decode("utf-8")
    assert espelhos.validar_periodo("2026-08", "2026-08-01", "2026-08-31") is None
    assert espelhos.validar_periodo("2026-08", None, None) is None
    for ini, fim in (("2026-08-10", None), ("2026-08-20", "2026-08-10"), ("2026-09-01", "2026-09-30"),
                     ("2025-01-01", "2026-08-31"), ("2026-02-30", "2026-08-31"), ("20260801", "2026-08-31"),
                     ("2026-W31-6", "2026-08-31")):
        with pytest.raises(ValueError, match="período"):
            espelhos.validar_periodo("2026-08", ini, fim)


# --- serie de Projeto com numeracao propria (#208) ------------------------------------------

@pytest.fixture
def ambiente_projeto(tmp_path, monkeypatch):
    """Obra com serie de Projeto: a regra tem entrada e nota de Projeto ao lado da de execucao."""
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    conn = db.get_conn(); db.migrate(conn)
    uid = auth.criar_usuario(conn, "Maria", "maria@l.com", "senha-forte-123", "engenharia")
    conn.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0"); conn.commit()
    cad = _cad_com_espelho(tmp_path)
    m = tmp_path / "m.docx"; m.write_bytes(_modelo_completo())
    modelo = {"caminho": m, "sha256": hashlib.sha256(m.read_bytes()).hexdigest()}
    esp = cad["espelho"][0]
    esp["modelos"] = {"medicao": modelo, "projeto": modelo, "reajuste": modelo}
    esp["situacao"] = esp["regra"]["situacao"] = "ativa"
    for nat in ("projeto", "reajuste"):
        esp["regra"]["entradas"].append({"chave": nat, "rotulo": nat[0], "natureza": nat})
        esp["regra"]["saidas"].append({**esp["regra"]["saidas"][0], "chave": nat, "natureza": nat,
                                       "valor": [nat], "modelo": f"{nat}.docx"})
    cadastro_aplicar.aplicar(conn, uid, cad)
    cid = conn.execute("SELECT id FROM contratos").fetchone()[0]
    yield conn, {"id": uid, "email": "maria@l.com"}, cid
    conn.close()


def test_auditoria_nomeia_o_espelho_pelas_medicoes_dele(ambiente_projeto):
    """A 23a de execucao e a 23a de Projeto tem cada uma o seu espelho: o numero sozinho daria o mesmo nome aos dois."""
    from app import auditoria_objeto
    conn, u, cid = ambiente_projeto
    execucao = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100_00, "reajuste": 5_00})
    projeto = espelhos.gerar(conn, u, cid, 23, "2026-01", {"projeto": 7_00})
    eventos = [dict(r) for r in conn.execute("SELECT * FROM audit_log WHERE entidade='espelho' ORDER BY id")]
    eventos.append({"entidade": "espelho", "entidade_id": "99999"})             # o que sumiu fica sem nome
    nomes = {e["entidade_id"]: e["objeto"] for e in auditoria_objeto.nomear(conn, eventos, True)}
    obra = nomes[str(projeto)].split(" · ", 1)[1]
    assert nomes == {str(execucao): f"Espelho da 23ª Medição e do Reajuste da 23ª Medição · {obra}",
                     str(projeto): f"Espelho da 23ª Medição de Projeto · {obra}", "99999": None}


def _estado_espelho(conn, eid):
    return tuple(conn.execute("SELECT situacao, versao, substituido_em, motivo FROM espelhos WHERE id=?",
                              (eid,)).fetchone())


def test_projeto_com_mesmo_numero_nao_substitui_espelho_da_execucao_protocolada(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e_exec = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100})
    mid = espelhos.detalhe(conn, e_exec)["medicoes"][0]["id"]
    medicoes.registrar_protocolo(conn, u["id"], mid, "2026-02-01", "CT-1", None, "manual")
    antes = _estado_espelho(conn, e_exec), medicoes.detalhe(conn, mid)["estado"]
    assert antes[0][0] == "vigente"
    p = espelhos.previa(conn, cid, 3, "2026-03", {"projeto": 500})
    assert p["medicoes"] == [{"tipo": "projeto", "valor_centavos": 500, "existente": None, "sem_boletim": False}]
    assert not any("já tem espelho" in a for a in p["avisos"])
    e_proj = espelhos.gerar(conn, u, cid, 3, "2026-03", {"projeto": 500})
    assert (_estado_espelho(conn, e_exec), medicoes.detalhe(conn, mid)["estado"]) == antes
    d = espelhos.detalhe(conn, e_proj)
    assert d["situacao"] == "vigente" and [m["tipo"] for m in d["medicoes"]] == ["projeto"]
    # o espelho vigente da execucao continua sendo o que o protocolo e as notas encontram
    assert [tuple(r) for r in conn.execute(
        "SELECT e.id FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "WHERE em.medicao_id=? AND e.situacao='vigente'", (mid,))] == [(e_exec,)]
    log = conn.execute("SELECT depois FROM audit_log WHERE acao='espelho.gerar' AND entidade_id=?",
                       (e_proj,)).fetchone()[0]
    assert json.loads(log)["substitui"] is None


def test_gerar_de_novo_a_execucao_substitui_so_o_espelho_da_execucao(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e_exec = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100})
    e_proj = espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 500})
    proj_antes = _estado_espelho(conn, e_proj)
    assert proj_antes[0] == "vigente" and _estado_espelho(conn, e_exec)[0] == "vigente"
    e_exec2 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 200}, motivo="órgão corrigiu")
    assert _estado_espelho(conn, e_exec)[0] == "substituido"
    assert _estado_espelho(conn, e_proj) == proj_antes
    assert espelhos.detalhe(conn, e_exec2)["situacao"] == "vigente"
    # gerar de novo o Projeto substitui so' o do Projeto
    e_proj2 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 600})
    assert _estado_espelho(conn, e_proj)[0] == "substituido"
    assert _estado_espelho(conn, e_exec2)[0] == "vigente"
    assert espelhos.detalhe(conn, e_proj2)["situacao"] == "vigente"


def test_espelho_com_execucao_e_projeto_juntos_nao_e_substituido_por_uma_serie_so(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    antes = _estado_espelho(conn, e)
    with pytest.raises(ValueError, match="Medição 3 de execução está no mesmo espelho"):
        espelhos.previa(conn, cid, 3, "2026-01", {"projeto": 600})
    with pytest.raises(ValueError, match="mesmo espelho"):
        espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 600})
    assert _estado_espelho(conn, e) == antes
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 1
    # as duas juntas substituem normalmente
    e2 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 600})
    assert _estado_espelho(conn, e)[0] == "substituido" and espelhos.detalhe(conn, e2)["situacao"] == "vigente"


def _mid(conn, eid, tipo):
    return next(m["id"] for m in espelhos.detalhe(conn, eid)["medicoes"] if m["tipo"] == tipo)


def test_espelho_misto_com_execucao_protocolada_fica_vigente_e_projeto_ganha_espelho_proprio(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    m_exec, m_proj = _mid(conn, e, "execucao"), _mid(conn, e, "projeto")
    medicoes.registrar_protocolo(conn, u["id"], m_exec, "2026-02-01", "CT-1", None, "manual")
    antes = _estado_espelho(conn, e)
    e2 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 600})
    assert _estado_espelho(conn, e) == antes and antes[0] == "vigente"
    assert notas._espelho_vigente(conn, m_exec)["id"] == e
    assert notas._espelho_vigente(conn, m_proj)["id"] == e2
    assert [m["tipo"] for m in espelhos.detalhe(conn, e2)["medicoes"]] == ["projeto"]


def test_reajuste_sozinho_nao_substitui_espelho_da_execucao_protocolada(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    # execucao sozinha no espelho
    e1 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100})
    m1 = _mid(conn, e1, "execucao")
    medicoes.registrar_protocolo(conn, u["id"], m1, "2026-02-01", "CT-1", None, "manual")
    antes = _estado_espelho(conn, e1)
    e_r = espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": 7})
    assert _estado_espelho(conn, e1) == antes and antes[0] == "vigente"
    assert notas._espelho_vigente(conn, m1)["id"] == e1
    assert espelhos.detalhe(conn, e_r)["situacao"] == "vigente"
    # execucao e reajuste no mesmo espelho: regenerar o reajuste deixa o da execucao protocolada intocado
    e4 = espelhos.gerar(conn, u, cid, 4, "2026-02", {"medicao": 100, "reajuste": 7})
    m4 = _mid(conn, e4, "execucao")
    medicoes.registrar_protocolo(conn, u["id"], m4, "2026-03-01", "CT-2", None, "manual")
    antes4 = _estado_espelho(conn, e4)
    e4r = espelhos.gerar(conn, u, cid, 4, "2026-02", {"reajuste": 9})
    assert _estado_espelho(conn, e4) == antes4 and antes4[0] == "vigente"
    assert notas._espelho_vigente(conn, m4)["id"] == e4
    assert notas._espelho_vigente(conn, _mid(conn, e4r, "reajuste"))["id"] == e4r


def test_reajuste_sozinho_com_execucao_editavel_no_mesmo_espelho_recusa(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "reajuste": 7})
    antes = _estado_espelho(conn, e)
    with pytest.raises(ValueError, match="Medição 3 de execução está no mesmo espelho"):
        espelhos.previa(conn, cid, 3, "2026-01", {"reajuste": 9})
    with pytest.raises(ValueError, match="gere junto"):
        espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": 9})
    assert _estado_espelho(conn, e) == antes
    assert notas._espelho_vigente(conn, _mid(conn, e, "execucao"))["id"] == e
    # execucao editavel em espelho proprio: o reajuste gerado depois nao a toca
    e5 = espelhos.gerar(conn, u, cid, 5, "2026-02", {"medicao": 100})
    e5r = espelhos.gerar(conn, u, cid, 5, "2026-02", {"reajuste": 7})
    assert _estado_espelho(conn, e5)[0] == "vigente" and _estado_espelho(conn, e5r)[0] == "vigente"


def test_aviso_de_envio_anterior_so_olha_as_mesmas_medicoes(ambiente_projeto, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    e_exec = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e_exec)
    espelhos.enviar(conn, u, e_exec, p["para"], p["copia"], p["assunto"], p["corpo"])
    e_proj = espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 500})
    assert not any("já foi enviada" in a for a in espelhos.previa_envio(conn, e_proj)["avisos"])
    e_exec2 = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 200})
    assert any("versão 1" in a for a in espelhos.previa_envio(conn, e_exec2)["avisos"])


def _misto_desmembrado(conn, u, cid, competencia_nova="2026-01"):
    """Espelho A: execucao 100 + Projeto 500; execucao protocolada; Projeto gerado de novo com 600 (B)."""
    a = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    medicoes.registrar_protocolo(conn, u["id"], _mid(conn, a, "execucao"), "2026-02-01", "CT-1", None, "manual")
    b = espelhos.gerar(conn, u, cid, 3, competencia_nova, {"projeto": 600})
    return a, b


def test_misto_com_medicao_de_espelho_mais_novo_nao_se_envia(ambiente_projeto, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    a, b = _misto_desmembrado(conn, u, cid)
    m_proj = _mid(conn, a, "projeto")
    assert {m["tipo"]: m["superado"] for m in espelhos.detalhe(conn, a)["medicoes"]} == \
        {"execucao": False, "projeto": True}
    assert [m["superado"] for m in espelhos.detalhe(conn, b)["medicoes"]] == [False]
    with pytest.raises(ValueError, match="Medição 3 de projeto tem espelho mais novo"):
        espelhos.previa_envio(conn, a)
    with pytest.raises(ValueError, match="espelho mais novo"):
        espelhos.enviar(conn, u, a, ["f@x.com"], [], "assunto", "corpo")
    assert espelhos.detalhe(conn, a)["envio_id"] is None
    assert medicoes.detalhe(conn, m_proj)["estado"] == "espelho_gerado"
    assert conn.execute("SELECT COUNT(*) FROM envio_medicoes").fetchone()[0] == 0
    # o mais novo do Projeto se envia normalmente
    p = espelhos.previa_envio(conn, b)
    espelhos.enviar(conn, u, b, p["para"], p["copia"], p["assunto"], p["corpo"])
    assert medicoes.detalhe(conn, m_proj)["estado"] == "espelho_enviado"


def test_listar_poe_a_versao_mais_nova_primeiro_mesmo_com_competencia_anterior(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    a = espelhos.gerar(conn, u, cid, 3, "2026-02", {"medicao": 100, "projeto": 500})
    medicoes.registrar_protocolo(conn, u["id"], _mid(conn, a, "execucao"), "2026-03-01", "CT-1", None, "manual")
    b = espelhos.gerar(conn, u, cid, 3, "2026-01", {"projeto": 600})
    assert [e["id"] for e in espelhos.listar(conn, cid)] == [b, a]


def test_recusa_com_duas_medicoes_abertas_no_plural(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "reajuste": 7, "projeto": 500})
    with pytest.raises(ValueError, match="Medição 3 de execução e Medição 3 de reajuste estão no mesmo espelho "
                                         "e ainda não foram protocoladas"):
        espelhos.previa(conn, cid, 3, "2026-01", {"projeto": 600})


# --- geracao x envio ao faturamento, em duas conexoes (#210) ------------------------------------

def _enviar_no_meio(monkeypatch, antes_de_reservar=None, durante_o_email=None):
    """Roda `antes_de_reservar` entre a leitura do espelho e a reserva, e `durante_o_email` com o e-mail
    'saindo' (reserva feita, envio ainda nao registrado): as duas janelas da corrida."""
    from app import envio_reserva
    reservar, registrar = envio_reserva.reservar, correio.enviar_e_registrar

    def reservar_atrasado(*a, **k):
        if antes_de_reservar:
            antes_de_reservar()
        return reservar(*a, **k)

    def registrar_atrasado(*a, **k):
        if durante_o_email:
            durante_o_email()
        return registrar(*a, **k)
    monkeypatch.setattr(envio_reserva, "reservar", reservar_atrasado)
    monkeypatch.setattr(correio, "enviar_e_registrar", registrar_atrasado)


def test_versao_nova_gerada_antes_da_reserva_barra_o_envio_da_antiga(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    outra = db.get_conn()
    novos = []
    try:
        _enviar_no_meio(monkeypatch, antes_de_reservar=lambda: novos.append(
            espelhos.gerar(outra, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")))
        with pytest.raises(ValueError, match="foi substituída; envie a versão vigente"):
            espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    finally:
        outra.close()
    assert not (tmp_path / "sim").exists()                  # nenhum e-mail saiu
    d1 = espelhos.detalhe(conn, e1)
    assert (d1["situacao"], d1["envio_id"], d1["envio_reservado_em"]) == ("substituido", None, None)
    assert medicoes.detalhe(conn, d1["medicoes"][0]["id"])["estado"] == "espelho_gerado"
    assert espelhos.detalhe(conn, novos[0])["situacao"] == "vigente"


def test_misto_superado_antes_da_reserva_nao_se_envia(ambiente_projeto, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    a = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    medicoes.registrar_protocolo(conn, u["id"], _mid(conn, a, "execucao"), "2026-02-01", "CT-1", None, "manual")
    p = espelhos.previa_envio(conn, a)
    outra = db.get_conn()
    try:
        _enviar_no_meio(monkeypatch, antes_de_reservar=lambda: espelhos.gerar(outra, u, cid, 3, "2026-01",
                                                                              {"projeto": 600}))
        with pytest.raises(ValueError, match="espelho mais novo"):
            espelhos.enviar(conn, u, a, p["para"], p["copia"], p["assunto"], p["corpo"])
    finally:
        outra.close()
    assert not (tmp_path / "sim").exists()
    d = espelhos.detalhe(conn, a)
    assert (d["envio_id"], d["envio_reservado_em"]) == (None, None)
    assert medicoes.detalhe(conn, _mid(conn, a, "projeto"))["estado"] == "espelho_gerado"


def test_reserva_direta_confere_vigente_e_superado(ambiente_projeto):
    from app import envio_reserva
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 2, "2026-01", {"medicao": 100})
    espelhos.gerar(conn, u, cid, 2, "2026-01", {"medicao": 200})
    with pytest.raises(ValueError, match="substituída"):
        envio_reserva.reservar(conn, "espelhos", e1, u["id"])
    a, _ = _misto_desmembrado(conn, u, cid)
    with pytest.raises(ValueError, match="espelho mais novo"):
        envio_reserva.reservar(conn, "espelhos", a, u["id"])
    assert conn.execute("SELECT COUNT(*) FROM espelhos WHERE envio_reservado_em IS NOT NULL").fetchone()[0] == 0


def test_gerar_durante_o_envio_recusa_e_o_envio_termina_com_a_versao_enviada(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    outra = db.get_conn()
    erros = []

    def gerar_na_outra():
        with pytest.raises(ValueError) as e:
            espelhos.gerar(outra, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
        erros.append(str(e.value))
    try:
        _enviar_no_meio(monkeypatch, durante_o_email=gerar_na_outra)
        envio_id = espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    finally:
        outra.close()
    assert len(erros) == 1 and erros[0].startswith("A versão 1 deste espelho está sendo enviada ao faturamento "
                                                   "(iniciado às ")
    assert "por Maria): aguarde o envio terminar" in erros[0]
    d1 = espelhos.detalhe(conn, e1)
    assert (d1["situacao"], d1["envio_id"]) == ("vigente", envio_id)
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 1
    assert medicoes.detalhe(conn, d1["medicoes"][0]["id"])["valor_protocolado_centavos"] == 100
    assert medicoes.detalhe(conn, d1["medicoes"][0]["id"])["estado"] == "espelho_enviado"
    # terminado o envio, a versao nova se gera normalmente
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    assert espelhos.detalhe(conn, e2)["situacao"] == "vigente"


def test_gerar_com_misto_reservado_recusa_mesmo_sem_substituir(ambiente_projeto):
    """O misto com a execucao protocolada fica vigente, mas a medicao de Projeto passaria a valer pela versao
    nova enquanto o e-mail leva a velha: tambem recusa."""
    from app import envio_reserva
    conn, u, cid = ambiente_projeto
    a = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    medicoes.registrar_protocolo(conn, u["id"], _mid(conn, a, "execucao"), "2026-02-01", "CT-1", None, "manual")
    envio_reserva.reservar(conn, "espelhos", a, u["id"])
    outra = db.get_conn()
    try:
        with pytest.raises(ValueError, match="está sendo enviada ao faturamento"):
            espelhos.gerar(outra, u, cid, 3, "2026-01", {"projeto": 600})
    finally:
        outra.close()
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 1
    # outra medicao do mesmo numero, fora do espelho reservado, nao e' barrada
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": 7})


# --- issue #284: o espelho usa o aprovado do boletim, senao o pedido; trava antes do boletim -------------------

JUSTIFICATIVA = "órgão manda a NF junto com o ofício"


def _antes_do_espelho(conn, cid, numero, estado, pedido=None):
    """Medicao que ja' existe antes do espelho (prevista, planilha/carta gerada ou enviada), com o pedido."""
    cur = conn.execute(
        "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
        "valor_protocolado_origem) VALUES (?,?,'execucao','2026-01',?,?,?)",
        (cid, numero, estado, pedido, None if pedido is None else "manual"))
    conn.commit()
    return cur.lastrowid


def _boletim(conn, u, mid, valor, data="2026-02-10", sha="a"):
    return medicoes.registrar_boletim(conn, u["id"], mid, {"valor_centavos": valor, "data": data,
                                                           "numero_orgao": f"SMO {sha}"},
                                      {"arquivo": f"boletins/{sha}.pdf", "sha256": sha * 64})


def _texto_docx(conn, eid):
    doc = conn.execute("SELECT arquivo FROM medicao_documentos WHERE espelho_id=?", (eid,)).fetchone()
    with zipfile.ZipFile(arquivos.caminho_seguro(doc["arquivo"])) as z:
        return z.read("word/document.xml").decode("utf-8")


def test_espelho_da_medicao_com_boletim_usa_o_aprovado_e_nao_sobrescreve_o_pedido(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    _boletim(conn, u, mid, 12_000_01)
    p = espelhos.previa(conn, cid, 23, "2026-01", {})
    assert p["medicoes"] == [{"tipo": "execucao", "valor_centavos": 12_000_01, "existente": "boletim_recebido",
                              "sem_boletim": False}]
    assert p["travados"] == [{"tipo": "execucao", "valor_centavos": 12_000_01, "fonte": "boletim",
                              "opcional": False, "sem_boletim": False, "diferenca_centavos": None}]
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {})
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_protocolado_origem"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_345_67, "manual", 12_000_01)
    assert espelhos.detalhe(conn, eid)["entradas"] == {"medicao": 12_000_01}
    assert "12.000,01" in _texto_docx(conn, eid)


def test_atestado_digitado_sem_boletim_trava_o_valor_com_a_fonte_atestado(ambiente):
    # decisao do dono de 03/11/2026: vale como aprovado; a trava do boletim continua (nao ha' PDF)
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    medicoes.definir_valor(conn, u["id"], mid, "atestado", 12_000_01, "manual", "2026-02-10")
    p = espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 12_000_01})
    assert p["travados"] == [{"tipo": "execucao", "valor_centavos": 12_000_01, "fonte": "atestado", "opcional": True,
                              "sem_boletim": True, "diferenca_centavos": None}]
    assert p["medicoes"][0]["sem_boletim"] is True


def test_digitado_diferente_do_aprovado_grava_e_mostra_a_diferenca(ambiente):
    # #955 (P16): sem trava e sem justificativa; o aprovado e o pedido da medicao ficam, a diferenca aparece
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    _boletim(conn, u, mid, 12_000_01)
    p = espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 12_345_67})
    assert p["travados"][0]["diferenca_centavos"] == 345_66
    assert espelhos.previa(conn, cid, 23, "2026-01", {})["travados"][0]["diferenca_centavos"] is None
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67})
    assert espelhos.detalhe(conn, eid)["entradas"] == {"medicao": 12_345_67}
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_345_67, 12_000_01)
    a = conn.execute("SELECT depois FROM audit_log WHERE acao='espelho.gerar' AND entidade_id=?",
                     (str(eid),)).fetchone()
    assert json.loads(a["depois"])["diferencas"] == {"execucao": {"centavos": 345_66, "fonte": "boletim"}}
    # revisao independente: a escolha de outro valor nao e' "o aprovado mudou depois do espelho"
    assert espelhos.desatualizadas(conn, mid) == []
    _boletim(conn, u, mid, 11_999_99, "2026-02-12", sha="b")     # glosa depois do espelho: o aviso vem
    assert [d["situacao"] for d in espelhos.desatualizadas(conn, mid)] == [espelhos.APROVADO_MUDOU]


def test_versao_nova_com_o_valor_da_anterior_continua_avisando_que_o_aprovado_mudou(ambiente):
    """Gerar de novo sem trocar o valor nao e' escolha: o aviso so' sai com o aprovado novo ou com um valor digitado."""
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=600_000_01)
    _boletim(conn, u, mid, 600_000_01)
    situacoes = lambda: [d["situacao"] for d in espelhos.desatualizadas(conn, mid)]
    espelhos.gerar(conn, u, cid, 23, "2026-01", {})
    _boletim(conn, u, mid, 550_000_03, "2026-02-12", sha="b")
    for _ in range(2):                                             # a segunda repeticao tambem nao cala
        espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 600_000_01})
        assert situacoes() == [espelhos.APROVADO_MUDOU]
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 560_000_01})      # digitado: escolha de quem gerou
    assert situacoes() == []
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 560_000_01}, motivo="corrige o período")   # a mesma escolha
    assert situacoes() == []
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 550_000_03})
    assert situacoes() == []


def test_glosa_vira_evento_novo_e_o_espelho_usa_o_ultimo(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    _boletim(conn, u, mid, 12_000_01)
    _boletim(conn, u, mid, 11_999_99, "2026-02-12", sha="b")
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {})
    assert espelhos.detalhe(conn, e1)["entradas"] == {"medicao": 11_999_99}
    # glosa depois do espelho: gerar de novo (sem justificativa nenhuma) usa o aprovado novo; o pedido fica. A
    # medicao que ja' tem espelho so' entra digitada (nada digitado = fora)
    _boletim(conn, u, mid, 11_500_03, "2026-02-15", sha="c")
    with pytest.raises(ValueError, match="nenhuma nota"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", {}, motivo="glosa do órgão")
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 11_500_03}, motivo="glosa do órgão")
    assert espelhos.detalhe(conn, e2)["entradas"] == {"medicao": 11_500_03}
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_345_67, 11_500_03)
    assert conn.execute("SELECT COUNT(*) FROM medicao_atestos WHERE medicao_id=?", (mid,)).fetchone()[0] == 3


def test_planilha_enviada_sem_boletim_exige_justificativa_e_usa_o_pedido(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    # sem boletim a medicao nao entra sozinha: nada digitado = fora deste espelho
    with pytest.raises(ValueError, match="nenhuma nota"):
        espelhos.previa(conn, cid, 23, "2026-01", {})
    pedido = {"medicao": 12_345_67}
    p = espelhos.previa(conn, cid, 23, "2026-01", pedido)      # a previa mostra, nao recusa
    assert p["medicoes"][0]["sem_boletim"] is True
    assert p["travados"] == [{"tipo": "execucao", "valor_centavos": 12_345_67, "fonte": "pedido", "opcional": True,
                              "sem_boletim": True, "diferenca_centavos": None}]
    with pytest.raises(ValueError, match="seguir sem boletim"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", pedido)
    with pytest.raises(ValueError, match="justificativa"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", pedido, justificativa_sem_boletim="curta")
    assert medicoes.detalhe(conn, mid)["estado"] == "planilha_enviada"
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", pedido, justificativa_sem_boletim=JUSTIFICATIVA)
    assert espelhos.detalhe(conn, eid)["entradas"] == {"medicao": 12_345_67}
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_345_67, None)
    a = conn.execute("SELECT depois FROM audit_log WHERE acao='medicao.sem_boletim' AND entidade_id=?",
                     (str(mid),)).fetchone()
    assert json.loads(a["depois"])["justificativa"] == JUSTIFICATIVA
    textos = [e["texto"] for e in medicoes.edicoes_valor(conn, [mid])[mid]]
    assert f"Espelho gerado sem boletim: {JUSTIFICATIVA} por Maria" in textos
    # gerar de novo um espelho ja' gerado nao pede nada
    espelhos.gerar(conn, u, cid, 23, "2026-01", pedido)


def test_prevista_sem_valor_exige_justificativa_e_o_valor_e_digitado(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "prevista")
    assert espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 500_01})["travados"] == []
    with pytest.raises(ValueError, match="seguir sem boletim"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 500_01})
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 500_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_protocolado_origem"]) == (
        "espelho_gerado", 500_01, "espelho")
    textos = [e["texto"] for e in medicoes.edicoes_valor(conn, [mid])[mid]]
    assert "Valor protocolado definido em R$ 500,01 por Maria" in textos


def test_prevista_com_boletim_nao_pede_justificativa(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "prevista")
    _boletim(conn, u, mid, 700_01)
    espelhos.gerar(conn, u, cid, 23, "2026-01", {})
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 700_01, 700_01)


def test_envio_da_v1_terminado_durante_a_geracao_da_v2_recusa_a_v2(ambiente, tmp_path, monkeypatch):
    # gate Sol (#284): A comeca a v2, B termina o envio da v1 enquanto o .docx e' montado; A nao grava por cima
    from app import espelho_docx
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    preencher, outra = espelho_docx.preencher, db.get_conn()

    def preencher_com_envio(*a, **k):
        if not conn.execute("SELECT envio_id FROM espelhos WHERE id=?", (e1,)).fetchone()[0]:
            espelhos.enviar(outra, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
        return preencher(*a, **k)
    monkeypatch.setattr(espelho_docx, "preencher", preencher_com_envio)
    try:
        with pytest.raises(ValueError, match="mudou enquanto o espelho era gerado"):
            espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    finally:
        outra.close()
    d1 = espelhos.detalhe(conn, e1)
    assert d1["situacao"] == "vigente" and d1["envio_id"] is not None
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 1


def _durante_a_montagem(monkeypatch, acao):
    """Roda `acao` uma vez, no meio da montagem do .docx (entre a conta e a gravacao)."""
    from app import espelho_docx
    preencher, feito = espelho_docx.preencher, []

    def preencher_com_acao(*a, **k):
        if not feito:
            feito.append(1)
            acao()
        return preencher(*a, **k)
    monkeypatch.setattr(espelho_docx, "preencher", preencher_com_acao)


def test_regra_trocada_durante_a_montagem_recusa_e_o_sha_e_o_capturado(ambiente, monkeypatch):
    from app import espelho_docx
    conn, u, cid = ambiente
    sha0 = conn.execute("SELECT sha256 FROM espelho_regras WHERE contrato_id=?", (cid,)).fetchone()[0]
    preencher, outra = espelho_docx.preencher, db.get_conn()

    def trocar_regra():
        outra.execute("UPDATE espelho_regras SET situacao='prova', sha256='outro' WHERE contrato_id=?", (cid,))
        outra.commit()
    try:
        _durante_a_montagem(monkeypatch, trocar_regra)
        with pytest.raises(ValueError, match="regra do espelho desta obra mudou"):
            espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    finally:
        outra.close()
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 0
    # sem troca, o sha gravado e' o da regra lida no inicio
    conn.execute("UPDATE espelho_regras SET situacao='ativa', sha256=? WHERE contrato_id=?", (sha0, cid)); conn.commit()
    monkeypatch.setattr(espelho_docx, "preencher", preencher)
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    assert espelhos.detalhe(conn, eid)["regra_sha256"] == sha0


def test_regra_trocada_e_desfeita_durante_a_geracao_usa_a_capturada(ambiente, monkeypatch):
    # gate Sol, rodada 3 (A->B->A): a regra muda logo depois da captura e volta antes do lock. O calculo tem de usar
    # a regra capturada (A), a mesma do sha gravado; relida do banco, ele sairia com B (aqui, em prova: recusa)
    conn, u, cid = ambiente
    sha0 = conn.execute("SELECT sha256 FROM espelho_regras WHERE contrato_id=?", (cid,)).fetchone()[0]
    outra, vigentes, feito = db.get_conn(), espelhos._vigentes, []

    def vigentes_trocando_a_regra(*a, **k):
        if not feito:           # 1a chamada: logo depois de `gerar` capturar a regra
            feito.append(1)
            outra.execute("UPDATE espelho_regras SET situacao='prova', sha256='b' WHERE contrato_id=?", (cid,))
            outra.commit()
        return vigentes(*a, **k)

    def desfazer():
        outra.execute("UPDATE espelho_regras SET situacao='ativa', sha256=? WHERE contrato_id=?", (sha0, cid))
        outra.commit()
    try:
        monkeypatch.setattr(espelhos, "_vigentes", vigentes_trocando_a_regra)
        _durante_a_montagem(monkeypatch, desfazer)
        eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    finally:
        outra.close()
    assert feito and espelhos.detalhe(conn, eid)["regra_sha256"] == sha0


def test_reenvio_da_v1_durante_a_geracao_da_v2_recusa(ambiente, tmp_path, monkeypatch):
    # so' o envio_id muda (a medicao ja' estava em espelho_enviado): a v2 nao substitui o reenvio sem ninguem ver
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    envio1 = espelhos.detalhe(conn, e1)["envio_id"]
    outra = db.get_conn()
    try:
        _durante_a_montagem(monkeypatch, lambda: espelhos.enviar(outra, u, e1, p["para"], p["copia"], p["assunto"],
                                                                 p["corpo"], reenviar=True))
        with pytest.raises(ValueError, match="mudou enquanto o espelho era gerado"):
            espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    finally:
        outra.close()
    d1 = espelhos.detalhe(conn, e1)
    assert d1["situacao"] == "vigente" and d1["envio_id"] != envio1


def test_reenvio_da_execucao_durante_a_geracao_so_do_projeto_nao_recusa(ambiente_projeto, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    outra = db.get_conn()
    try:
        _durante_a_montagem(monkeypatch, lambda: espelhos.enviar(outra, u, e1, p["para"], p["copia"], p["assunto"],
                                                                 p["corpo"], reenviar=True))
        e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"projeto": 500})
    finally:
        outra.close()
    assert [m["tipo"] for m in espelhos.detalhe(conn, e2)["medicoes"]] == ["projeto"]
    assert espelhos.detalhe(conn, e1)["situacao"] == "vigente"


def test_espelho_so_de_projeto_nao_puxa_a_execucao_ja_enviada(ambiente_projeto):
    # revisor (#284): a execucao com glosa depois do espelho enviado nao entra sozinha no espelho do projeto
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100_00})
    mid = espelhos.detalhe(conn, e1)["medicoes"][0]["id"]
    medicoes.marcar_espelho_enviado(conn, u["id"], mid)
    _boletim(conn, u, mid, 99_99)
    p = espelhos.previa(conn, cid, 23, "2026-01", {"projeto": 7_00})
    assert [m["tipo"] for m in p["medicoes"]] == ["projeto"]
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"projeto": 7_00})
    assert [m["tipo"] for m in espelhos.detalhe(conn, e2)["medicoes"]] == ["projeto"]
    assert espelhos.detalhe(conn, e1)["situacao"] == "vigente"
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"


def test_planilha_sendo_enviada_ao_orgao_nao_ganha_espelho(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_gerada", pedido=12_345_67)
    pid = conn.execute("INSERT INTO medicao_planilhas (medicao_id, versao, valor_pedido_centavos, "
                       "acumulado_anterior_centavos, origem) VALUES (?,1,1234567,0,'manual')", (mid,)).lastrowid
    conn.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, "
                 "envio_reservado_por) VALUES (?,?,datetime('now'),?)", (mid, pid, u["id"]))
    conn.commit()
    with pytest.raises(ValueError, match="sendo enviada ao órgão"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67}, justificativa_sem_boletim=JUSTIFICATIVA)
    assert medicoes.detalhe(conn, mid)["estado"] == "planilha_gerada"


# --- issue #460: a planilha/carta gerada (sem envio registrado) segue ao espelho sem boletim, em toda obra ---------

def _planilha_gerada(conn, cid, numero=23, pedidos=(12_345_67,)):
    """Medicao em `planilha_gerada` com uma versao por pedido (a ultima e' a vigente, o pedido da medicao)."""
    mid = _antes_do_espelho(conn, cid, numero, "planilha_gerada", pedido=pedidos[-1])
    for versao, valor in enumerate(pedidos, start=1):
        conn.execute("INSERT INTO medicao_planilhas (medicao_id, versao, valor_pedido_centavos, "
                     "acumulado_anterior_centavos, origem, motivo) VALUES (?,?,?,0,'manual',?)",
                     (mid, versao, valor, None if versao == 1 else f"Rev0{versao - 1}: fiscal pediu ajuste"))
    conn.commit()
    return mid


@pytest.mark.parametrize("familia", ["sinfra", "mtpar", "ses", "prefeitura"])
def test_planilha_gerada_segue_sem_boletim_com_justificativa_em_toda_familia(ambiente, familia):
    conn, u, cid = ambiente
    conn.execute("UPDATE orgaos SET familia=? WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (familia, cid))
    mid = _planilha_gerada(conn, cid, pedidos=(12_345_67, 12_000_01))
    pedido = {"medicao": 12_000_01}
    p = espelhos.previa(conn, cid, 23, "2026-01", pedido)
    assert p["medicoes"][0]["sem_boletim"] is True
    assert p["travados"] == [{"tipo": "execucao", "valor_centavos": 12_000_01, "fonte": "pedido", "opcional": True,
                              "sem_boletim": True, "diferenca_centavos": None}]
    with pytest.raises(ValueError, match="seguir sem boletim"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", pedido)
    with pytest.raises(ValueError, match="justificativa"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", pedido, justificativa_sem_boletim="curta")
    # a v1 nao vale mais: o pedido e' o da ultima (#955: o digitado diferente so' mostra a diferenca)
    assert espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 12_345_67})["travados"][0]["diferenca_centavos"] == 345_66
    assert medicoes.detalhe(conn, mid)["estado"] == "planilha_gerada"
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", pedido, justificativa_sem_boletim=JUSTIFICATIVA)
    assert espelhos.detalhe(conn, eid)["entradas"] == {"medicao": 12_000_01}
    assert "12.000,01" in _texto_docx(conn, eid)
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_000_01, None)
    a = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='medicao.sem_boletim' AND entidade_id=?",
                     (str(mid),)).fetchone()
    assert json.loads(a["antes"]) == {"estado": "planilha_gerada"}
    assert json.loads(a["depois"]) == {"justificativa": JUSTIFICATIVA, "espelho_id": eid,
                                       "envio_planilha_registrado": False}
    textos = [e["texto"] for e in medicoes.edicoes_valor(conn, [mid])[mid]]
    assert (f"Espelho gerado sem boletim e sem o envio da planilha/carta registrado: {JUSTIFICATIVA} por Maria"
            in textos)


def test_planilha_enviada_sem_boletim_nao_leva_a_marca_de_envio_nao_registrado(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67}, justificativa_sem_boletim=JUSTIFICATIVA)
    a = conn.execute("SELECT depois FROM audit_log WHERE acao='medicao.sem_boletim' AND entidade_id=?",
                     (str(mid),)).fetchone()
    assert "envio_planilha_registrado" not in json.loads(a["depois"])


def test_planilha_gerada_saindo_pelo_sistema_segura_tambem_a_previa(ambiente):
    conn, u, cid = ambiente
    mid = _planilha_gerada(conn, cid)
    pid = conn.execute("SELECT id FROM medicao_planilhas WHERE medicao_id=?", (mid,)).fetchone()[0]
    conn.execute("INSERT INTO medicao_planilha_envios (medicao_id, planilha_id, envio_reservado_em, "
                 "envio_reservado_por) VALUES (?,?,datetime('now'),?)", (mid, pid, u["id"]))
    conn.commit()
    with pytest.raises(ValueError, match="sendo enviada ao protocolo.*resolva o envio retido no passo Planilha e carta"):
        espelhos.previa(conn, cid, 23, "2026-01", {"medicao": 12_345_67})
    with pytest.raises(ValueError, match="sendo enviada"):
        espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67}, justificativa_sem_boletim=JUSTIFICATIVA)
    assert medicoes.detalhe(conn, mid)["estado"] == "planilha_gerada"


def test_planilha_gerada_so_ganha_espelho_na_competencia_dela(ambiente):
    conn, u, cid = ambiente
    mid = _planilha_gerada(conn, cid)
    with pytest.raises(ValueError, match="competência 01/2026"):
        espelhos.gerar(conn, u, cid, 23, "2026-02", {"medicao": 12_345_67}, justificativa_sem_boletim=JUSTIFICATIVA)
    assert medicoes.detalhe(conn, mid)["estado"] == "planilha_gerada"


def test_gerada_com_espelho_nao_regera_em_outra_competencia(ambiente):
    # revisor da PR #528: a medicao que veio da planilha/carta gerada nao tem `planilha_enviada_em`; a versao nova do
    # espelho continua presa a' competencia da planilha/carta
    conn, u, cid = ambiente
    mid = _planilha_gerada(conn, cid)
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67}, justificativa_sem_boletim=JUSTIFICATIVA)
    with pytest.raises(ValueError, match="competência 01/2026"):
        espelhos.gerar(conn, u, cid, 23, "2026-02", {"medicao": 12_345_67}, motivo="corrigido")
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["competencia"]) == ("espelho_gerado", "2026-01")
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67}, motivo="corrigido")    # a mesma, sim


# --- issue #359: a versao nova do espelho enviado volta a medicao a `espelho_gerado`---------------------------

def test_boletim_novo_depois_do_envio_e_v2_voltam_a_espelho_gerado_ate_o_novo_envio(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 23, "planilha_enviada", pedido=12_345_67)
    _boletim(conn, u, mid, 12_000_01)
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    _boletim(conn, u, mid, 11_999_99, "2026-02-12", sha="b")
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"     # o boletim novo nao muda o estado
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 11_999_99}, motivo="boletim novo do órgão")
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["valor_protocolado_centavos"], m["valor_atestado_centavos"]) == (
        "espelho_gerado", 12_345_67, 11_999_99)
    p2 = espelhos.previa_envio(conn, e2)
    espelhos.enviar(conn, u, e2, p2["para"], p2["copia"], p2["assunto"], p2["corpo"])
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"


def test_v2_so_do_projeto_nao_volta_a_execucao_enviada(ambiente_projeto, tmp_path, monkeypatch):
    # so' a medicao da versao nova volta; a do outro espelho continua enviada
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100_01})
    p = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, p["para"], p["copia"], p["assunto"], p["corpo"])
    exe = espelhos.detalhe(conn, e1)["medicoes"][0]["id"]
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"projeto": 7_01})
    p2 = espelhos.previa_envio(conn, e2)
    espelhos.enviar(conn, u, e2, p2["para"], p2["copia"], p2["assunto"], p2["corpo"])
    proj = espelhos.detalhe(conn, e2)["medicoes"][0]["id"]
    espelhos.gerar(conn, u, cid, 23, "2026-01", {"projeto": 7_03}, motivo="corrigido")
    assert medicoes.detalhe(conn, proj)["estado"] == "espelho_gerado"
    assert medicoes.detalhe(conn, exe)["estado"] == "espelho_enviado"


# --- issue #589: reajuste negativo sai dentro do espelho da execucao e avanca com ela ------------------------------

def _reajuste_negativo(conn, cid, numero=3, valor=-10_01):
    return medicoes.criar(conn, 1, {"contrato_id": cid, "numero": numero, "tipo": "reajuste",
                                    "competencia": "2026-01", "valor_centavos": valor})


def test_espelho_so_do_reajuste_negativo_e_recusado(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    rid = _reajuste_negativo(conn, cid)
    with pytest.raises(ValueError, match="A nota não sai com valor negativo; inclua a execução do mesmo número"):
        espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -10_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    assert medicoes.detalhe(conn, rid)["estado"] == "prevista"
    assert conn.execute("SELECT COUNT(*) FROM espelhos").fetchone()[0] == 0


def test_reajuste_negativo_abate_no_espelho_da_execucao_e_segue_os_marcos_dela(ambiente_projeto, tmp_path,
                                                                                 monkeypatch):
    """Decisao do dono de 08/11/2026: o espelho junta execucao (R$ 1.000,01) e reajuste (-R$ 10,01), soma com o sinal
    numa nota so' (R$ 990,00) e o reajuste avanca com a execucao: espelho enviado, nota emitida, protocolo e
    recebimento, com as mesmas datas. O a receber e o faturado da obra somam com o sinal (R$ 990,00, sem descontar
    duas vezes)."""
    from app import diretoria, sincronizacao_rm
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    rid = _reajuste_negativo(conn, cid)
    p = espelhos.previa(conn, cid, 3, "2026-01", {"medicao": 1_000_01, "reajuste": -10_01})
    assert [(s["chave"], s["valor"], s.get("reajuste_abatido")) for s in p["saidas"]] == [("medicao", 990_00, -10_01)]
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 1_000_01, "reajuste": -10_01},
                         justificativa_sem_boletim=JUSTIFICATIVA)
    xid = _mid(conn, eid, "execucao")
    r = medicoes.detalhe(conn, rid)
    assert (r["estado"], r["valor_protocolado_centavos"]) == ("espelho_gerado", -10_01)
    assert medicoes.detalhe(conn, xid)["valor_protocolado_centavos"] == 1_000_01
    assert tuple(conn.execute("SELECT valor_centavos, valor_com_sinal_centavos FROM espelho_medicoes WHERE medicao_id=?",
                        (rid,)).fetchone()) == (None, -10_01)
    assert tuple(conn.execute("SELECT valor_centavos, valor_com_sinal_centavos FROM espelho_medicoes WHERE medicao_id=?",
                        (xid,)).fetchone()) == (1_000_01, 1_000_01)
    docs = conn.execute("SELECT medicao_id FROM medicao_documentos WHERE espelho_id=?", (eid,)).fetchall()
    assert [d[0] for d in docs] == [xid]                         # o reajuste negativo nao tem nota propria
    assert medicoes.absorvidas(conn, xid) == [{"id": rid, "estado": "espelho_gerado"}]
    assert medicoes.absorvida(conn, rid) and not medicoes.absorvida(conn, xid)

    pv = espelhos.previa_envio(conn, eid)
    espelhos.enviar(conn, u, eid, pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert medicoes.detalhe(conn, rid)["estado"] == "espelho_enviado"

    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 901, '901', 99000, '2026-02-03')").lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, xid, "manual", None, "teste")
    for mid in (xid, rid):
        m = medicoes.detalhe(conn, mid)
        assert (m["estado"], m["nota_emitida_em"]) == ("nota_emitida", "2026-02-03")
    # sem nota propria, o reajuste absorvido nao e' a "irma fora" do envio da execucao (SINFRA e Pref. VG)
    from app import protocolo
    assert protocolo._irmas_fora(conn, {"etapa": "nota", "contrato_id": cid},
                                 [dict(medicoes.detalhe(conn, xid))]) == []

    pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?, 'nota', 'execucao', ?)",
                       (cid, u["id"])).lastrowid
    conn.commit()
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", "P-1", "manual", protocolo_id=pid)
    r = medicoes.detalhe(conn, rid)
    assert (r["estado"], r["congelada"]) == ("protocolada", 1)
    assert [(x["data"], x["numero_oficio"], x["numero_processo"], x["protocolo_id"]) for x in r["protocolos"]] == [
        ("2026-02-05", "CT-9", "P-1", pid)]
    # o envio pelo sistema que tambem lista o reajuste nao duplica o protocolo dele
    medicoes.registrar_protocolo(conn, u["id"], rid, "2026-02-05", "CT-9", None, "manual",
                                 apesar_das_pendencias=True, justificativa=JUSTIFICATIVA, protocolo_id=pid)
    assert len(medicoes.detalhe(conn, rid)["protocolos"]) == 1

    conn.execute("UPDATE cadastro_geral SET valor=? WHERE chave='diretoria'",
                 (json.dumps({"total_a_receber_liberado": True}),))
    if conn.execute("SELECT changes()").fetchone()[0] == 0:
        conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('diretoria', ?)",
                     (json.dumps({"total_a_receber_liberado": True}),))
    conn.commit()
    obra = diretoria.da_obra(conn, cid)
    assert (obra["faturado_centavos"], obra["a_receber_centavos"]) == (990_00, 990_00)

    medicoes.mudar_estado(conn, u["id"], xid, "recebida", None, "2026-03-10")
    r = medicoes.detalhe(conn, rid)
    assert (r["estado"], r["recebida_em"]) == ("recebida", "2026-03-10")
    assert diretoria.da_obra(conn, cid)["a_receber_centavos"] == 0
    motivo = conn.execute("SELECT depois FROM audit_log WHERE acao='medicao.estado' AND entidade_id=? "
                          "ORDER BY id DESC LIMIT 1", (str(rid),)).fetchone()[0]
    assert json.loads(motivo)["origem"] == medicoes.ACOMPANHA_A_EXECUCAO


@pytest.mark.parametrize("digitado", [{}, {"reajuste": -10_01}], ids=["em branco", "digitado"])
@pytest.mark.parametrize("estado", ["prevista", "planilha_gerada", "planilha_enviada"])
def test_reajuste_negativo_entra_no_espelho_da_medicao_sem_boletim_nem_justificativa(ambiente_projeto, estado, digitado):
    """Ele nunca recebe boletim: contado como "sem boletim", ficava fora com o campo em branco (a nota saia sem o desconto) e,
    digitado, pedia o boletim que o sistema recusa."""
    conn, u, cid = ambiente_projeto
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid)
    conn.execute("UPDATE medicoes SET estado=? WHERE id=?", (estado, rid)); conn.commit()
    p = espelhos.previa(conn, cid, 3, "2026-01", digitado)
    assert [(m["tipo"], m["valor_centavos"], m["sem_boletim"]) for m in p["medicoes"]] == [
        ("execucao", 1_000_01, False), ("reajuste", -10_01, False)]
    assert [s["valor"] for s in p["saidas"]] == [990_00]
    assert [(t["tipo"], t["opcional"], t["sem_boletim"], t["diferenca_centavos"]) for t in p["travados"]] == [
        ("execucao", False, False, None), ("reajuste", False, False, None)]
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", digitado)
    assert espelhos.detalhe(conn, eid)["entradas"] == {"medicao": 1_000_01, "reajuste": -10_01}
    assert {medicoes.detalhe(conn, x)["estado"] for x in (xid, rid)} == {"espelho_gerado"}


def test_aprovado_positivo_gravado_antes_num_reajuste_negativo_nao_vira_cobranca_no_espelho(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid)
    conn.execute("UPDATE medicoes SET valor_atestado_centavos=? WHERE id=?", (10_01, rid)); conn.commit()
    assert [s["valor"] for s in espelhos.previa(conn, cid, 3, "2026-01", {})["saidas"]] == [990_00]


def test_aprovado_gravado_sem_o_sinal_nao_segura_o_envio_do_espelho(ambiente_projeto, tmp_path, monkeypatch):
    """O espelho sai com o pedido, que tem o sinal. Comparado com o aprovado sem ele, o "aprovado mudou" nunca saia, e o envio
    ao faturamento pedia a confirmacao de um valor que nao mudou."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid)
    conn.execute("UPDATE medicoes SET valor_atestado_centavos=?, estado='boletim_recebido' WHERE id=?", (10_01, rid)); conn.commit()
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {})
    pv = espelhos.previa_envio(conn, eid)
    assert (espelhos.desatualizadas(conn), pv["aprovado_mudou"]) == ([], [])
    espelhos.enviar(conn, u, eid, pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert {medicoes.detalhe(conn, x)["estado"] for x in (xid, rid)} == {"espelho_enviado"}


def test_reajuste_positivo_aprovado_negativo_desconta_pelo_espelho_e_nao_cobra_boletim(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    conn.execute("UPDATE orgaos SET familia='mtpar' WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (cid,)); conn.commit()
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid, valor=10_01)
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -10_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    m = medicoes.detalhe(conn, rid)
    assert m["estado"] == "espelho_gerado" and medicoes.absorvida(conn, rid)
    assert not medicoes.boletim_pendente(conn, m, [2, 3, 4, 5, 6])


# (pedido do reajuste, aprovado gravado nele): o orgao aprovou negativo um pedido positivo, sem boletim; e o aprovado
# gravado antes de o sinal ser recusado, positivo num pedido negativo
@pytest.mark.parametrize("pedido, aprovado", [(-10_01, None), (10_01, None), (-10_01, 10_01)],
                         ids=["pedido negativo", "aprovado negativo", "aprovado sem o sinal"])
def test_reajuste_que_desconta_vale_o_descontado_no_sistema_inteiro_ate_a_nota_paga(ambiente_projeto, pedido, aprovado):
    """O espelho sai com R$ 990,00 (R$ 1.000,01 menos R$ 10,01), a nota tambem, e toda conta diz o mesmo: contado como
    cobranca, o reajuste deixava a medicao paga sem virar Recebida e o faturado da obra maior que as notas."""
    from app import (api_paineis, avisos_medicao, capa_smo, diretoria, fechamento, ficha_obra, fila_medicoes, inicio, medicoes_mes,
                     notas, notas_envio, paineis, protocolo, qdop, reajuste, sincronizacao_rm)
    conn, u, cid = ambiente_projeto
    conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES ('diretoria', ?) "
                 "ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor", (json.dumps({"total_a_receber_liberado": True}),))
    hoje = datetime.date(2026, 2, 20)
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid, valor=pedido)
    if aprovado is not None:
        conn.execute("UPDATE medicoes SET valor_atestado_centavos=?, estado='boletim_recebido' WHERE id=?", (aprovado, rid))
    conn.commit()
    # antes do espelho, o aprovado sem o sinal ja' vale o pedido, que o espelho usa; sem aprovado, nada se inventa
    assert medicoes.detalhe(conn, rid)["aprovado_com_sinal_centavos"] == (None if aprovado is None else pedido)
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -10_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    assert [s["valor"] for s in espelhos.detalhe(conn, eid)["saidas"]] == [990_00]
    # o espelho acabou de sair: nada "mudou depois dele", e o envio ao faturamento nao pede confirmacao
    assert espelhos.desatualizadas(conn) == [] and espelhos.previa_envio(conn, eid)["aprovado_mudou"] == []

    def confere(faturado, a_receber):
        de = {m["id"]: m for m in medicoes.listar(conn, cid)}
        assert [de[x]["aprovado_com_sinal_centavos"] for x in (xid, rid)] == [1_000_01, -10_01]
        assert de[rid]["valor_atestado_centavos"] == aprovado                     # o gravado nao muda
        assert diretoria.da_obra(conn, cid) == {"faturado_centavos": faturado, "a_receber_centavos": a_receber}
        assert sum(x["faturados"] + x["reajuste_recebido"] for x in qdop.linhas(conn, hoje) if x["contrato_id"] == cid) == faturado
        f = fechamento.fechamento(conn, hoje=hoje)
        mes, = [x for x in f["meses"] if x["competencia"] == "2026-01"]
        assert (mes["medido_centavos"], mes["aprovado_centavos"], mes["em_aberto_centavos"]) == (990_00, 990_00, a_receber)
        no_alto = inicio.painel(conn, hoje)
        assert (no_alto["medido"]["valor_centavos"], no_alto["protocolado"]["valor_centavos"]) == (990_00, mes["protocolado_centavos"])
        ponto, = [x for x in paineis.curva(conn, cid) if x["competencia"] == "2026-01"]
        assert (ponto["medido_execucao_centavos"], ponto["medido_reajuste_centavos"]) == (1_000_01, -10_01)
        do_mes, = [x for g in medicoes_mes.mes(conn, hoje, "2026-01")["grupos"] for x in g["linhas"] if x["contrato_id"] == cid]
        assert (do_mes["valor_centavos"], do_mes["aprovado_centavos"], do_mes["pedido_centavos"]) == (990_00, 990_00, 1_000_01 + pedido)
        comp, = [x for g in reajuste.competencias_por_ciclo(conn, cid) for x in g["competencias"] if x["competencia"] == "2026-01"]
        assert (comp["aprovado_centavos"], comp["medido_centavos"], comp["pedido_centavos"]) == (-10_01, -10_01, pedido)
        assert capa_smo._somas_ate(conn, cid, 3) == (1_000_01, -10_01)            # o acumulado que a capa do boletim traz
        planilha = [x.split(";") for x in api_paineis.medicoes_csv(cid, usuario={}, conn=conn).body.decode("utf-8-sig").splitlines()]
        coluna = planilha[0].index("Aprovado (R$)")
        assert {x[1]: x[coluna] for x in planilha[1:]} == {"Execução": "R$ 1.000,01", "Reajuste": "-R$ 10,01"}
        # Conferencia com o RM: a nota cobre a medicao, e nenhum aviso fala do par
        assert sincronizacao_rm._divergencias_de_valor(conn) == [] and notas.acima_da_medicao(conn, xid) == []
        assert sincronizacao_rm.recebidas_a_mao_sem_cobrir(conn) == [] and avisos_medicao._aprovados_abaixo(conn, hoje) == []

    confere(0, 0)
    linha, = [x for x in medicoes.linhas_em_andamento(conn, hoje) if x["contrato_id"] == cid]
    assert (linha["medicao_ids"], linha["valor_centavos"]) == ([xid, rid], 990_00)
    da_fila, = [x for g in fila_medicoes.lista(conn, hoje)["grupos"] for x in g["linhas"] if x["contrato_id"] == cid and x["medicao_id"]]
    assert (da_fila["aprovado_centavos"], da_fila["pedido_centavos"]) == (990_00, 1_000_01 + pedido)

    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 901, '901', 99000, '2026-02-03')").lastrowid
    conn.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id IN (?,?)", (xid, rid)); conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, xid, "manual", None, "teste")
    confere(990_00, 0)
    # a carta da nota ao orgao diz o valor da nota, com ou sem o reajuste no envio
    pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?, 'unico', 'execucao', ?)",
                       (cid, u["id"])).lastrowid
    for mid, linhas in ((xid, ["1. Nota Fiscal – R$ 990,00"]),
                        (rid, ["1. Nota Fiscal – R$ 990,00", "   Sendo: 3ª Medição – R$ 1.000,01",
                               "   Sendo: Reajuste da 3ª Medição – R$ -10,01"])):
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?,?)", (pid, mid))
        texto = protocolo._lista(conn, protocolo._linha(conn, pid), "ses", {}, protocolo._medicoes(conn, pid))
        assert texto.splitlines()[:len(linhas)] == linhas
    conn.execute("DELETE FROM protocolo_medicoes WHERE protocolo_id=?", (pid,)); conn.commit()

    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", "P-1", "manual", apesar_das_pendencias=True,
                                 justificativa=JUSTIFICATIVA)
    confere(990_00, 990_00)
    assert {x["medicao_id"]: x["valor_centavos"] for x in notas_envio.aguardando_pagamento(conn)} == {xid: 1_000_01, rid: -10_01}
    conn.execute("INSERT INTO baixas (coligada, idlan, nota_id, idmov, valor_original_centavos, valor_baixado_centavos, status_lan, "
                 "data_baixa) VALUES (1, 9011, ?, 901, 99000, 99000, 1, '2026-02-18')", (nid,)); conn.commit()
    sincronizacao_rm._recebimentos(conn)
    assert [(m["estado"], m["recebida_em"]) for m in (medicoes.detalhe(conn, x) for x in (xid, rid))] == [("recebida", "2026-02-18")] * 2
    confere(990_00, 0)
    ultima = ficha_obra.da_obra(conn, cid, hoje)["ultima_medicao"]
    assert (ultima["id"], ultima["valor_centavos"]) == (rid, -10_01)


def test_boletim_que_chega_depois_do_desconto_ainda_avisa_que_o_aprovado_mudou(ambiente_projeto):
    """A conta segue o espelho vigente, mas o aviso compara com o aprovado gravado: o orgao mandou o boletim do reajuste,
    positivo, com o espelho ja' descontando. Gerado de novo, ele volta a ser cobranca."""
    conn, u, cid = ambiente_projeto
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid, valor=10_01)
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -10_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    _boletim(conn, u, rid, 5_01, sha="b")
    assert [(x["id"], x["situacao"], x["aprovado_centavos"], x["espelho_centavos"]) for x in espelhos.desatualizadas(conn)] == [
        (rid, espelhos.APROVADO_MUDOU, 5_01, -10_01)]
    assert [x["medicao_id"] for x in espelhos.previa_envio(conn, eid)["aprovado_mudou"]] == [rid]
    assert medicoes.valor_do_par(conn, xid, 1_000_01) == 990_00
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 1_000_01, "reajuste": 5_01})
    assert espelhos.desatualizadas(conn) == [] and medicoes.valor_do_par(conn, xid, 1_000_01) == 1_000_01
    assert medicoes.detalhe(conn, rid)["aprovado_com_sinal_centavos"] == 5_01


def test_reajuste_que_desconta_tres_notas_com_residuo_e_a_cota_do_consorcio(ambiente_projeto):
    """Centavo impar e rateio com residuo: o liquido do par (R$ 1.000,00 menos R$ 0,01) dividido por tres notas, e a cota
    de um terco arredondada uma vez so', sobre o liquido."""
    from app import contratos, diretoria, fechamento, sincronizacao_rm
    conn, u, cid = ambiente_projeto
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_00)
    _boletim(conn, u, xid, 1_000_00)
    rid = _reajuste_negativo(conn, cid, valor=1)
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -1}, justificativa_sem_boletim=JUSTIFICATIVA)
    conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-02-03' WHERE id IN (?,?)", (xid, rid))
    for k, valor in enumerate(dinheiro.ratear_proporcional(999_99, [1, 1, 1])):
        nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) VALUES (1, ?, ?, ?, '2026-02-03')",
                           (950 + k, str(950 + k), valor)).lastrowid
        conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) VALUES (?,?,?,'manual','teste')",
                     (xid, nid, valor))
        conn.execute("INSERT INTO baixas (coligada, idlan, nota_id, idmov, valor_original_centavos, valor_baixado_centavos, status_lan, "
                     "data_baixa) VALUES (1, ?, ?, ?, ?, ?, 1, '2026-02-18')", (950 + k, nid, 950 + k, valor, valor))
    conn.commit()
    assert medicoes.valor_do_par(conn, xid, 1_000_00) == 999_99 == diretoria.da_obra(conn, cid)["faturado_centavos"]
    assert sincronizacao_rm._divergencias_de_valor(conn) == []
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", None, "manual", apesar_das_pendencias=True,
                                 justificativa=JUSTIFICATIVA)
    conn.execute("UPDATE contratos SET percentual_direito_bp=3333 WHERE id=?", (cid,)); conn.commit()
    linhas = {x["medicao_id"]: x for x in fechamento._linhas_das_medicoes(conn, None, cid)}
    assert linhas[xid]["protocolado_centavos"] == contratos.cota(999_99, 3333)
    sincronizacao_rm._recebimentos(conn)
    assert {medicoes.detalhe(conn, x)["estado"] for x in (xid, rid)} == {"recebida"}


def test_reajuste_que_desconta_na_obra_que_nao_envia_a_nota_a_inicio_diz_a_diferenca_pelo_liquido(ambiente_projeto):
    """A obra sem o passo "Envio da nota" conta no Financeiro e fica fora do cartao da Inicio, que avisa quanto (docs/backlog.md,
    30/11/2026): R$ 990,00, o valor da nota, e nao o do par sem o desconto."""
    from app import fechamento, inicio, sincronizacao_rm
    conn, u, cid = ambiente_projeto
    hoje = datetime.date(2026, 2, 20)
    conn.execute("UPDATE contratos SET passos_medicao='[\"planilha\",\"analise\",\"espelhos\",\"notas\",\"pagamento\"]' WHERE id=?", (cid,))
    xid = _antes_do_espelho(conn, cid, 3, "planilha_enviada", pedido=1_000_01)
    _boletim(conn, u, xid, 1_000_01)
    rid = _reajuste_negativo(conn, cid, valor=10_01)                 # o pedido foi positivo, e o orgao aprovou negativo
    espelhos.gerar(conn, u, cid, 3, "2026-01", {"reajuste": -10_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 901, '901', 99000, '2026-02-03')").lastrowid
    conn.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id IN (?,?)", (xid, rid)); conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, xid, "manual", None, "teste")
    assert medicoes.detalhe(conn, xid)["estado"] == "nota_emitida"
    no_alto = inicio.painel(conn, hoje)
    assert (no_alto["medido"]["valor_centavos"], no_alto["protocolado"]["valor_centavos"]) == (990_00, 0)
    assert no_alto["protocolado"]["sem_envio_centavos"] == 990_00 == fechamento.protocolado_das_competencias(conn, ["2026-01"])["2026-01"]


def test_execucao_negativa_no_espelho_e_recusada(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    with pytest.raises(ValueError, match="valor negativo só no reajuste"):
        espelhos.previa(conn, cid, 3, "2026-01", {"medicao": -1_00})


def _absorvido_com_nota(conn, u, cid):
    """Execucao 3 (R$ 1.000,01) e reajuste 3 (-R$ 10,01) no mesmo espelho, as duas com nota emitida."""
    from app import sincronizacao_rm
    rid = _reajuste_negativo(conn, cid)
    conn.execute("UPDATE medicoes SET motivo_represamento='aguardando apostilamento' WHERE id=?", (rid,))
    conn.commit()
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 1_000_01, "reajuste": -10_01},
                         justificativa_sem_boletim=JUSTIFICATIVA)
    xid = _mid(conn, eid, "execucao")
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 902, '902', 99000, '2026-02-03')").lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, xid, "manual", None, "teste")
    return xid, rid


def test_reajuste_absorvido_segue_o_novo_protocolo_sem_duplicar_e_guarda_o_motivo(ambiente_projeto):
    """Code-review da #589: o envio por fora que lista tambem o reajuste nao duplica o protocolo dele; o protocolo
    seguinte da execucao (novo oficio) vale para ele; o motivo de represamento dele nao e' trocado."""
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", None, "manual")
    medicoes.registrar_protocolo(conn, u["id"], rid, "2026-02-05", "CT-9", None, "manual",
                                 apesar_das_pendencias=True, justificativa=JUSTIFICATIVA)
    assert len(medicoes.detalhe(conn, rid)["protocolos"]) == 1
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-03-01", "CT-12", None, "manual")
    r = medicoes.detalhe(conn, rid)
    assert [(p["data"], p["numero_oficio"]) for p in r["protocolos"]] == [("2026-02-05", "CT-9"),
                                                                         ("2026-03-01", "CT-12")]
    assert (r["estado"], r["motivo_represamento"]) == ("protocolada", "aguardando apostilamento")


def test_cancelar_a_execucao_encerra_o_reajuste_absorvido(ambiente_projeto):
    """Code-review da #589: cancelada a execucao com nota emitida, o reajuste negativo absorvido (sem nota propria)
    nao fica sozinho em nota emitida, contando no faturado."""
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    medicoes.mudar_estado(conn, u["id"], xid, "cancelada", "nota cancelada pela prefeitura")
    assert medicoes.detalhe(conn, rid)["estado"] == "cancelada"


def test_reajuste_absorvido_recebe_com_a_execucao_na_obra_sem_envio_da_nota(ambiente_projeto):
    """Issue #743: na obra sem o passo "Envio da nota", a execucao com nota emitida recebida sem protocolo leva o
    reajuste negativo absorvido junto, na mesma data; so' ele continua recusado."""
    conn, u, cid = ambiente_projeto
    conn.execute("UPDATE contratos SET passos_medicao=? WHERE id=?", (json.dumps(["espelhos", "notas", "pagamento"]), cid))
    conn.commit()
    xid, rid = _absorvido_com_nota(conn, u, cid)
    assert (medicoes.detalhe(conn, xid)["estado"], medicoes.detalhe(conn, rid)["estado"]) == ("nota_emitida",) * 2
    with pytest.raises(ValueError, match="Este reajuste acompanha a execução"):
        medicoes.mudar_estado(conn, u["id"], rid, "recebida", "baixa conferida no extrato", "2026-03-10", "manual")
    medicoes.mudar_estado(conn, u["id"], xid, "recebida", "baixa conferida no extrato", "2026-03-10", "manual")
    r, x = medicoes.detalhe(conn, rid), medicoes.detalhe(conn, xid)
    assert (r["estado"], r["recebida_em"], r["congelada"]) == ("recebida", "2026-03-10", 1)
    assert x["congelada"] == 1


def test_reajuste_absorvido_recebe_com_a_execucao_quando_o_rm_corrige_a_data_da_nota(ambiente_projeto):
    """A data da nota corrigida no RM depois de emitida vale na execucao; o absorvido, que nao tem nota, vai junto."""
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-01", "CT-9", None, "manual")
    conn.execute("UPDATE notas_fiscais SET emissao='2026-02-01' WHERE idmov=902"); conn.commit()
    medicoes.mudar_estado(conn, u["id"], xid, "recebida", "baixa conferida no extrato", "2026-02-02", "manual")
    assert [medicoes.detalhe(conn, i)["recebida_em"] for i in (xid, rid)] == ["2026-02-02"] * 2


def test_reajuste_absorvido_nao_tem_marco_proprio(ambiente_projeto):
    """Revisor da PR #608 (critico 1): cancelar, desistir, receber ou protocolar so' o reajuste absorvido e' recusado;
    a execucao segue contando com ele (faturado R$ 990,00 = a nota), e a acao feita na execucao o leva junto."""
    from app import diretoria
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    msg = "Este reajuste acompanha a execução nº 3: faça a ação na execução"
    for estado in ("cancelada", "desistida"):
        with pytest.raises(ValueError, match=msg):
            medicoes.mudar_estado(conn, u["id"], rid, estado, "lançado errado")
    with pytest.raises(ValueError, match=msg):
        medicoes.registrar_protocolo(conn, u["id"], rid, "2026-02-05", "CT-9", None, "manual",
                                     apesar_das_pendencias=True, justificativa=JUSTIFICATIVA)
    assert medicoes.detalhe(conn, rid)["estado"] == "nota_emitida"
    assert diretoria.da_obra(conn, cid)["faturado_centavos"] == 990_00
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", None, "manual")
    with pytest.raises(ValueError, match=msg):
        medicoes.mudar_estado(conn, u["id"], rid, "recebida", None, "2026-03-10")
    medicoes.mudar_estado(conn, u["id"], xid, "recebida", None, "2026-03-10")
    assert medicoes.detalhe(conn, rid)["estado"] == "recebida"


def test_dois_oficios_da_execucao_no_mesmo_dia_vao_os_dois_para_o_reajuste(ambiente_projeto):
    """Revisor da PR #608 (rodada 2, sugestao): o segundo oficio da execucao no mesmo dia tambem vai ao reajuste
    absorvido (ultimo envio e' o vigente); repetir o mesmo oficio nao duplica."""
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-9", None, "manual")
    medicoes.registrar_protocolo(conn, u["id"], xid, "2026-02-05", "CT-10", None, "manual")
    assert [p["numero_oficio"] for p in medicoes.detalhe(conn, rid)["protocolos"]] == ["CT-9", "CT-10"]


def test_conferencias_com_o_rm_usam_o_valor_do_par(ambiente_projeto):
    """Revisor da PR #608 (rodada 2): a execucao que absorveu o reajuste e' conferida pelo valor do par (R$ 990,00):
    a nota de R$ 990,00 nao diverge na reconciliacao, a de R$ 995,00 fica acima da medicao, e o reajuste absorvido nao
    aparece como medicao sem nota."""
    from app import notas, sincronizacao_rm
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    assert medicoes.valor_do_par(conn, xid, 1_000_01) == 990_00 and medicoes.valor_do_par(conn, rid, -10_01) == -10_01
    rec = sincronizacao_rm._reconciliacao(conn, None, None)
    assert rid not in [x["medicao_id"] for x in rec["medicoes_sem_nf"]]
    assert xid not in [x["medicao_id"] for x in rec["divergencias"]]
    assert notas.acima_da_medicao(conn, xid) == []
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 903, '903', 99500, '2026-02-04')").lastrowid
    conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) "
                 "VALUES (?, ?, 99500, 'manual')", (xid, nid))
    conn.commit()
    assert [a["medicao_centavos"] for a in notas.acima_da_medicao(conn, xid)] == [990_00]


def test_aviso_nota_acima_da_medicao_usa_o_valor_do_par(ambiente_projeto):
    """#609: nota de R$ 995,00 entre o par (R$ 990,00) e o valor cheio (R$ 1.000,01) aparece nos Avisos."""
    from app import notas
    conn, u, cid = ambiente_projeto
    xid, rid = _absorvido_com_nota(conn, u, cid)
    assert [a for a in notas.avisos(conn) if a["tipo"] == "nota_acima_da_medicao"] == []
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 904, '904', 99500, '2026-02-04')").lastrowid
    conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) "
                 "VALUES (?, ?, 99500, 'manual')", (xid, nid))
    conn.commit()
    av = [a for a in notas.avisos(conn) if a["tipo"] == "nota_acima_da_medicao"]
    assert [(a["medicao_id"], a["nota_id"]) for a in av] == [(xid, nid)]


# --- issue #798: o envio ao faturamento feito por fora --------------------------------------------------------

def _externo(conn, eid):
    return tuple(conn.execute("SELECT envio_externo_em, envio_externo_observacao, envio_externo_por, envio_id, "
                              "envio_reservado_em FROM espelhos WHERE id=?", (eid,)).fetchone())


def _auditados(conn):
    return conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='espelho.envio_externo'").fetchone()[0]


def _por_fora_na_linha_do_tempo(conn, mid):
    return [e["texto"] for e in medicoes.edicoes_valor(conn, [mid])[mid] if "por fora" in e["texto"]]


def test_registro_por_fora_leva_a_espelho_enviado_sem_email_e_fica_na_linha_do_tempo(ambiente, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 12_345_67})
    mid = _mid(conn, eid, "execucao")
    r = espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10", "  pelo Outlook, ao faturamento  ")
    assert r == {"espelho_id": eid, "enviado_em": "2026-02-10", "envio_auditoria_id": r["envio_auditoria_id"], "desfaz": True}
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    assert _externo(conn, eid) == ("2026-02-10", "pelo Outlook, ao faturamento", u["id"], None, None)
    d = espelhos.detalhe(conn, eid)
    assert d["envio"] is None and d["envio_externo"]["enviado_em"] == "2026-02-10"
    assert d["envio_externo"]["registrado_por_nome"] == "Maria" and d["envio_externo"]["registrado_em"]
    # nenhum e-mail: nem linha em `envios`, nem elo de envio, nem arquivo no simulador
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM envio_medicoes").fetchone()[0] == 0
    assert not (tmp_path / "sim").exists()
    a = conn.execute("SELECT usuario_id, entidade, entidade_id, depois FROM audit_log "
                     "WHERE acao='espelho.envio_externo'").fetchall()
    assert len(a) == 1 and (a[0]["usuario_id"], a[0]["entidade"], a[0]["entidade_id"]) == (u["id"], "espelho", str(eid))
    # o estado de cada medicao antes e depois: o que o desfazer (pagina da medicao, 04/12/2026) volta
    assert json.loads(a[0]["depois"]) == {"envio_externo_em": "2026-02-10", "observacao": "pelo Outlook, ao faturamento",
                                         "versao": 1, "medicoes": [mid], "estados_antes": {str(mid): "espelho_gerado"},
                                         "estados_depois": {str(mid): "espelho_enviado"}}
    # #1079: a observacao vai na linha de baixo do evento (detalhe), e nao repetida entre parenteses no texto
    assert {"data": "2026-02-10", "texto": "Espelho enviado ao faturamento por fora em 10/02/2026, registrado por Maria",
            "detalhe": "pelo Outlook, ao faturamento"} in medicoes.edicoes_valor(conn, [mid])[mid]
    # o dia informado e' o marco de quem espera a nota e o dia do passo Espelhos
    linha = next(x for x in medicoes.linhas_em_andamento(conn) if x["medicao_id"] == mid)
    assert (linha["situacao"], linha["marco"]) == ("aguardando-nota", "2026-02-10")
    aberta = {**medicoes.detalhe(conn, mid), **next(m for m in medicoes.em_andamento(conn) if m["id"] == mid)}
    assert medicoes._datas_dos_passos(conn, aberta)[3].isoformat() == "2026-02-10"


def test_registro_por_fora_sem_observacao_vale_para_as_medicoes_do_espelho(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    eid = espelhos.gerar(conn, u, cid, 3, "2026-01", {"medicao": 100, "projeto": 500})
    espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-01-31")
    assert {m["tipo"]: m["estado"] for m in espelhos.detalhe(conn, eid)["medicoes"]} == {
        "execucao": "espelho_enviado", "projeto": "espelho_enviado"}
    assert espelhos.detalhe(conn, eid)["envio_externo"]["observacao"] is None
    for tipo in ("execucao", "projeto"):
        assert _por_fora_na_linha_do_tempo(conn, _mid(conn, eid, tipo)) == [
            "Espelho enviado ao faturamento por fora em 31/01/2026, registrado por Maria"]


@pytest.mark.parametrize("data, recusa", [
    ("", "Data do envio inválida"), ("10/02/2026", "Data do envio inválida"), ("20260210", "Data do envio inválida"),
    ("2026-02-30", "Data do envio inválida"),
    ("2025-12-31", r"anterior ao período do espelho \(início em 01/01/2026\)"),
])
def test_registro_por_fora_confere_a_data(ambiente, data, recusa):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    with pytest.raises(ValueError, match=recusa):
        espelhos.registrar_envio_externo(conn, u["id"], eid, data)
    assert _externo(conn, eid)[0] is None and _auditados(conn) == 0
    assert medicoes.detalhe(conn, _mid(conn, eid, "execucao"))["estado"] == "espelho_gerado"


def test_registro_por_fora_recusa_data_futura_e_aceita_hoje_e_o_inicio_do_periodo(ambiente):
    import datetime
    from app import tempo
    conn, u, cid = ambiente
    hoje = tempo.hoje_local()
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100}, periodo=("2025-12-20", "2026-01-19"))
    with pytest.raises(ValueError, match="não pode ser futura"):
        espelhos.registrar_envio_externo(conn, u["id"], eid, (hoje + datetime.timedelta(days=1)).isoformat())
    with pytest.raises(ValueError, match="início em 20/12/2025"):          # o periodo proprio do espelho manda
        espelhos.registrar_envio_externo(conn, u["id"], eid, "2025-12-19")
    espelhos.registrar_envio_externo(conn, u["id"], eid, "2025-12-20")
    e2 = espelhos.gerar(conn, u, cid, 24, "2026-02", {"medicao": 100})
    espelhos.registrar_envio_externo(conn, u["id"], e2, hoje.isoformat())
    assert (_externo(conn, eid)[0], _externo(conn, e2)[0]) == ("2025-12-20", hoje.isoformat())


def test_registro_por_fora_recusa_versao_substituida_superada_e_medicao_encerrada(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    with pytest.raises(ValueError, match="foi substituída; registre o envio da versão vigente"):
        espelhos.registrar_envio_externo(conn, u["id"], e1, "2026-02-10")
    a, b = _misto_desmembrado(conn, u, cid)
    with pytest.raises(ValueError, match=r"Medição 3 de projeto tem espelho mais novo \(versão 2\): registre o envio "
                                         "daquela versão"):
        espelhos.registrar_envio_externo(conn, u["id"], a, "2026-02-10")
    medicoes.mudar_estado(conn, u["id"], _mid(conn, e2, "execucao"), "cancelada", "lançada em duplicidade")
    with pytest.raises(ValueError, match="Medição 23 de execução está cancelada: o envio do espelho não pode ser "
                                         "registrado"):
        espelhos.registrar_envio_externo(conn, u["id"], e2, "2026-02-10")
    with pytest.raises(ValueError, match="Observação longa demais"):
        espelhos.registrar_envio_externo(conn, u["id"], b, "2026-02-10", "x" * 501)
    assert [_externo(conn, e)[0] for e in (e1, e2, a, b)] == [None] * 4 and _auditados(conn) == 0
    espelhos.registrar_envio_externo(conn, u["id"], b, "2026-02-10")      # a versao vigente do Projeto registra
    assert medicoes.detalhe(conn, _mid(conn, b, "projeto"))["estado"] == "espelho_enviado"


def test_espelho_ja_enviado_pelo_sistema_nao_recebe_registro_por_fora(ambiente, tmp_path, monkeypatch):
    from app import envio_reserva
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, eid)
    envio_id = espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    with pytest.raises(envio_reserva.EnvioEmAndamento, match="já foi enviada ao faturamento pelo sistema") as e:
        espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10")
    assert e.value.codigo == "ESPELHO_JA_ENVIADO"
    assert _externo(conn, eid) == (None, None, None, envio_id, None) and _auditados(conn) == 0


def test_registro_por_fora_repetido_nao_duplica(ambiente):
    from app import envio_reserva
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    mid = _mid(conn, eid, "execucao")
    espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10", "pelo Outlook")
    for data, obs in (("2026-02-10", "pelo Outlook"), ("2026-02-11", "outra")):     # identico ou nao: ja' registrado
        with pytest.raises(envio_reserva.EnvioEmAndamento, match=r"já está registrado \(em 10/02/2026, por Maria\)") as e:
            espelhos.registrar_envio_externo(conn, u["id"], eid, data, obs)
        assert e.value.codigo == "ESPELHO_ENVIO_EXTERNO_JA_REGISTRADO"
    assert _externo(conn, eid)[:2] == ("2026-02-10", "pelo Outlook") and _auditados(conn) == 1
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='medicao.estado' AND entidade_id=?",
                        (str(mid),)).fetchone()[0] == 1
    assert len(_por_fora_na_linha_do_tempo(conn, mid)) == 1


def test_registro_por_fora_com_o_email_do_sistema_saindo_e_recusado(ambiente, tmp_path, monkeypatch):
    """Envio pelo sistema reservado (o e-mail 'saindo'): o registro por fora, em outra conexao, e' recusado, e o
    envio termina."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, eid)
    outra = db.get_conn()
    erros = []

    def registrar_na_outra():
        with pytest.raises(ValueError) as e:
            espelhos.registrar_envio_externo(outra, u["id"], eid, "2026-02-10")
        erros.append(str(e.value))
    try:
        _enviar_no_meio(monkeypatch, durante_o_email=registrar_na_outra)
        envio_id = espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    finally:
        outra.close()
    assert len(erros) == 1 and re.match(CEDO_PARA_REGISTRAR, erros[0]) and "por Maria:" in erros[0]
    assert _externo(conn, eid) == (None, None, None, envio_id, None) and _auditados(conn) == 0
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 1


def test_envio_preso_do_sistema_segura_o_registro_por_fora_ate_a_liberacao(ambiente):
    """A reserva que ficou presa (o processo caiu, ou o e-mail saiu e o registro falhou) tambem recusa: quem decide
    e' a pessoa, pela liberacao."""
    from app import envio_reserva
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    envio_reserva.reservar(conn, "espelhos", eid, u["id"])
    with pytest.raises(ValueError, match=CEDO_PARA_REGISTRAR):
        espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10")
    assert _externo(conn, eid)[0] is None
    envio_reserva.liberar(conn, "espelhos", eid)
    espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10")
    assert _externo(conn, eid)[0] == "2026-02-10"


def test_registro_por_fora_entre_a_leitura_e_a_reserva_barra_o_email_do_sistema(ambiente, tmp_path, monkeypatch):
    """A outra janela da corrida: o envio pelo sistema leu o espelho sem registro, e o registro por fora entrou antes
    da reserva. O e-mail nao sai, a reserva e' solta e o registro fica."""
    from app import envio_reserva
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    p = espelhos.previa_envio(conn, eid)
    outra = db.get_conn()
    try:
        _enviar_no_meio(monkeypatch, antes_de_reservar=lambda: espelhos.registrar_envio_externo(
            outra, u["id"], eid, "2026-02-10"))
        with pytest.raises(envio_reserva.EnvioEmAndamento, match="já está registrado como feito por fora") as e:
            espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    finally:
        outra.close()
    assert e.value.codigo == "ESPELHO_JA_ENVIADO"
    assert not (tmp_path / "sim").exists()                  # nenhum e-mail saiu
    assert _externo(conn, eid) == ("2026-02-10", None, u["id"], None, None)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert medicoes.detalhe(conn, _mid(conn, eid, "execucao"))["estado"] == "espelho_enviado"


def test_depois_do_registro_por_fora_o_envio_pelo_sistema_so_sai_confirmado(ambiente, tmp_path, monkeypatch):
    from app import envio_reserva
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    espelhos.registrar_envio_externo(conn, u["id"], eid, "2026-02-10")
    p = espelhos.previa_envio(conn, eid)
    assert any("a versão 1 deste espelho já foi enviada ao faturamento" in a for a in p["avisos"])
    with pytest.raises(envio_reserva.EnvioEmAndamento,
                       match=r"feito por fora \(em 10/02/2026, registrado por Maria\). Para mandar pelo sistema, "
                             "confirme o reenvio.") as e:
        espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"])
    assert e.value.codigo == "ESPELHO_JA_ENVIADO" and e.value.reservado_por_nome == "Maria"
    assert not (tmp_path / "sim").exists() and _externo(conn, eid)[3:] == (None, None)
    envio_id = espelhos.enviar(conn, u, eid, p["para"], p["copia"], p["assunto"], p["corpo"], reenviar=True)
    assert _externo(conn, eid) == ("2026-02-10", None, u["id"], envio_id, None)     # o registro por fora fica


def test_versao_nova_depois_do_registro_por_fora_volta_a_pedir_o_envio(ambiente):
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 100})
    mid = _mid(conn, e1, "execucao")
    espelhos.registrar_envio_externo(conn, u["id"], e1, "2026-02-10")
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 200}, motivo="corrigido")
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_gerado"            # #359: volta a pedir o envio
    assert espelhos.detalhe(conn, e2)["envio_externo"] is None
    assert espelhos.detalhe(conn, e1)["envio_externo"]["enviado_em"] == "2026-02-10"     # o historico fica
    espelhos.registrar_envio_externo(conn, u["id"], e2, "2026-02-12")
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    assert _por_fora_na_linha_do_tempo(conn, mid) == [
        "Espelho enviado ao faturamento por fora em 10/02/2026, registrado por Maria",
        "Versão 2 do espelho enviada ao faturamento por fora em 12/02/2026, registrado por Maria"]


def test_registro_por_fora_fecha_nota_emitida_quando_a_nota_ja_alocada_atende_o_espelho_novo(ambiente):
    """Como no envio pelo sistema (gate Sol, rodada 5 da PR #555): a versao nova do espelho ja' atendida pela nota
    alocada fecha `nota_emitida` no registro, em vez de ficar esperando a nota que ja' chegou."""
    from app import sincronizacao_rm
    conn, u, cid = ambiente
    e1 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 1_000_01})
    mid = _mid(conn, e1, "execucao")
    espelhos.registrar_envio_externo(conn, u["id"], e1, "2026-02-01")
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) "
                       "VALUES (1, 901, '901', 100003, '2026-02-03')").lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, u["id"], nid, mid, "manual", None, "teste")
    assert (notas.faltam(conn, mid), medicoes.detalhe(conn, mid)["estado"]) == (1, "espelho_enviado")
    e2 = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 1_000_03}, motivo="corrigido")
    assert (notas.faltam(conn, mid), medicoes.detalhe(conn, mid)["estado"]) == (0, "espelho_gerado")
    r = espelhos.registrar_envio_externo(conn, u["id"], e2, "2026-02-05")
    assert r["desfaz"] is False       # a medicao ja' foi a' nota emitida: o Desfazer seria sempre recusado
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["nota_emitida_em"]) == ("nota_emitida", "2026-02-03")


# --- issue #955 (P32): o escape "Emitir espelho direto" e o passo "Planilha e carta" nao feito pelo sistema --------

def test_escape_deixa_a_planilha_e_carta_aberta_para_anexo_sem_mexer_no_valor(ambiente):
    from app import anexos_fora
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 40, "2026-01", {"medicao": 1_000_01})
    mid = espelhos.detalhe(conn, eid)["medicoes"][0]["id"]
    d = medicoes.detalhe(conn, mid)
    assert (d["estado"], d["anexos_fora"], d["pode_anexar_fora"], d["passos_nao_feitos"]) == (
        "espelho_gerado", [], True, [1, 2])
    with pytest.raises(ValueError, match="carta é um PDF"):
        anexos_fora.anexar(conn, u["id"], mid, "carta", "c.xlsx", b"PK", "xlsx")
    with pytest.raises(ValueError, match="carta ou a planilha"):
        anexos_fora.anexar(conn, u["id"], mid, "oficio", "x.pdf", b"%PDF-1", "pdf")
    a1 = anexos_fora.anexar(conn, u["id"], mid, "carta", "carta.pdf", b"%PDF-1 carta", "pdf")
    assert anexos_fora.anexar(conn, u["id"], mid, "carta", "carta.pdf", b"%PDF-1 carta", "pdf") == a1   # repetido
    anexos_fora.anexar(conn, u["id"], mid, "planilha", "p.xlsx", b"PK planilha", "xlsx")
    d2 = medicoes.detalhe(conn, mid)
    assert [(a["tipo"], a["nome"], a["usuario"]) for a in d2["anexos_fora"]] == [
        ("carta", "carta.pdf", "Maria"), ("planilha", "p.xlsx", "Maria")]
    # so' documento: estado, pedido e planilha/carta nao mudam
    assert (d2["estado"], d2["valor_protocolado_centavos"], d2["planilha_enviada_em"]) == (
        "espelho_gerado", 1_000_01, None)
    assert conn.execute("SELECT COUNT(*) FROM medicao_planilhas WHERE medicao_id=?", (mid,)).fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='medicao.anexo_fora' AND entidade_id=?",
                        (str(mid),)).fetchone()[0] == 2
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("DELETE FROM medicao_anexos_fora WHERE id=?", (a1,))
    conn.rollback()


def test_anexo_fora_recusa_antes_do_passo_e_na_medicao_com_planilha(ambiente):
    from app import anexos_fora
    conn, u, cid = ambiente
    antes = _antes_do_espelho(conn, cid, 41, "planilha_enviada", pedido=1_000_01)
    with pytest.raises(ValueError, match="ainda está no passo Planilha e carta"):
        anexos_fora.anexar(conn, u["id"], antes, "carta", "c.pdf", b"%PDF-1", "pdf")
    assert medicoes.detalhe(conn, antes)["pode_anexar_fora"] is False
    # a medicao com planilha/carta enviada (registrada por fora) e boletim: o passo foi feito
    conn.execute("UPDATE medicoes SET planilha_enviada_em='2026-01-20' WHERE id=?", (antes,)); conn.commit()
    _boletim(conn, u, antes, 1_000_01)
    with pytest.raises(ValueError, match="não tem o passo Planilha e carta em aberto"):
        anexos_fora.anexar(conn, u["id"], antes, "carta", "c.pdf", b"%PDF-1", "pdf")
    assert medicoes.detalhe(conn, antes)["pode_anexar_fora"] is False
    # a medicao que nao nasceu do espelho (historico, carga) nao ganha "não feito", mesmo sem planilha nem boletim
    velha = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                         "VALUES (?, 42, 'execucao', '2025-01', 'recebida', 100)", (cid,)).lastrowid
    conn.commit()
    assert medicoes.detalhe(conn, velha)["passos_nao_feitos"] == []


def test_escape_com_boletim_depois_deixa_so_a_planilha_nao_feita(ambiente):
    conn, u, cid = ambiente
    eid = espelhos.gerar(conn, u, cid, 43, "2026-01", {"medicao": 1_000_01})
    mid = espelhos.detalhe(conn, eid)["medicoes"][0]["id"]
    _boletim(conn, u, mid, 1_000_01)
    assert medicoes.detalhe(conn, mid)["passos_nao_feitos"] == [1]


def test_prevista_levada_ao_espelho_direto_tambem_fica_com_os_passos_nao_feitos(ambiente):
    conn, u, cid = ambiente
    mid = _antes_do_espelho(conn, cid, 44, "prevista")
    espelhos.gerar(conn, u, cid, 44, "2026-01", {"medicao": 1_000_01}, justificativa_sem_boletim=JUSTIFICATIVA)
    d = medicoes.detalhe(conn, mid)
    assert (d["estado"], d["passos_nao_feitos"], d["pode_anexar_fora"]) == ("espelho_gerado", [1, 2], True)


def test_gerar_de_novo_execucao_e_reajuste_em_outra_competencia_substitui(ambiente_projeto):
    """Issue #959 (segunda revisao): trocar a competencia ao gerar de novo o espelho da execucao com o reajuste e'
    correcao: o reajuste vai junto para a competencia nova e o espelho anterior e' substituido, sem reajuste novo."""
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 4, "2026-02", {"medicao": 100, "reajuste": 7})
    e2 = espelhos.gerar(conn, u, cid, 4, "2026-03", {"medicao": 100, "reajuste": 7})
    assert _estado_espelho(conn, e1)[0] == "substituido"
    assert [tuple(r) for r in conn.execute("SELECT tipo, competencia FROM medicoes ORDER BY id")] == [
        ("execucao", "2026-03"), ("reajuste", "2026-03")]
    assert sorted(m["tipo"] for m in espelhos.detalhe(conn, e2)["medicoes"]) == ["execucao", "reajuste"]


def test_reajuste_da_execucao_nao_mexe_no_espelho_do_reajuste_do_projeto_de_mesmo_numero(ambiente_projeto):
    """Issue #959: Projeto e Execucao em series proprias. O espelho do projeto nº 4 de 03/2026 com o reajuste dele,
    protocolados, fica vigente; o espelho da execucao nº 4 de 11/2026 com reajuste cria o reajuste nº 4 de 11/2026."""
    conn, u, cid = ambiente_projeto
    e_proj = espelhos.gerar(conn, u, cid, 4, "2026-03", {"projeto": 500, "reajuste": 5})
    for m in espelhos.detalhe(conn, e_proj)["medicoes"]:
        medicoes.registrar_protocolo(conn, u["id"], m["id"], "2026-04-01", "CT-1", None, "manual")
    antes = _estado_espelho(conn, e_proj)
    e_exec = espelhos.gerar(conn, u, cid, 4, "2026-11", {"medicao": 100, "reajuste": 7})
    assert _estado_espelho(conn, e_proj) == antes
    assert [tuple(r) for r in conn.execute("SELECT tipo, competencia, estado FROM medicoes ORDER BY id")] == [
        ("projeto", "2026-03", "protocolada"), ("reajuste", "2026-03", "protocolada"),
        ("execucao", "2026-11", "espelho_gerado"), ("reajuste", "2026-11", "espelho_gerado")]
    novas = {r[0] for r in conn.execute("SELECT id FROM medicoes WHERE competencia='2026-11'")}
    assert {m["id"] for m in espelhos.detalhe(conn, e_exec)["medicoes"]} == novas


@pytest.mark.parametrize("estado", ["espelho_gerado", "planilha_enviada"])
def test_espelho_direto_da_execucao_nao_pega_o_reajuste_do_projeto_ainda_aberto(ambiente_projeto, estado):
    """Issue #959 (segunda revisao, rodada 2): o projeto nº 4 de 03/2026 com o reajuste dele, ainda antes do protocolo;
    o espelho da execucao nº 4 de 11/2026 com reajuste nasce com o reajuste dela, sem tocar no do projeto."""
    conn, u, cid = ambiente_projeto
    for tipo in ("projeto", "reajuste"):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                     "valor_protocolado_origem, planilha_enviada_em) VALUES (?,4,?,'2026-03',?,500,'manual','2026-04-01')",
                     (cid, tipo, estado))
    conn.commit()
    antes = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    e = espelhos.gerar(conn, u, cid, 4, "2026-11", {"medicao": 100, "reajuste": 7})
    assert [tuple(r) for r in conn.execute("SELECT * FROM medicoes WHERE competencia='2026-03' ORDER BY id")] == antes
    assert {(m["tipo"]) for m in espelhos.detalhe(conn, e)["medicoes"]} == {"execucao", "reajuste"}
    assert conn.execute("SELECT COUNT(*) FROM medicoes WHERE competencia='2026-11'").fetchone()[0] == 2


def test_espelho_direto_do_projeto_nao_pega_o_reajuste_da_execucao_ja_enviado(ambiente_projeto, tmp_path, monkeypatch):
    """O contrario do de cima: a execucao nº 4 de 10/2026 com o reajuste dela, ja' no faturamento; o espelho do projeto
    nº 4 de 11/2026 com reajuste nasce com um reajuste novo, como a previa diz, sem tocar no da execucao."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    conn, u, cid = ambiente_projeto
    e1 = espelhos.gerar(conn, u, cid, 4, "2026-10", {"medicao": 900_000_03, "reajuste": 45_678_91})
    pv = espelhos.previa_envio(conn, e1)
    espelhos.enviar(conn, u, e1, pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    antes = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    assert len(antes) == 2
    entradas = {"projeto": 60_000_01, "reajuste": 1_234_57}
    assert [(m["tipo"], m["existente"]) for m in espelhos.previa(conn, cid, 4, "2026-11", entradas)["medicoes"]] == [
        ("projeto", None), ("reajuste", None)]
    e2 = espelhos.gerar(conn, u, cid, 4, "2026-11", entradas)
    assert [tuple(r) for r in conn.execute("SELECT * FROM medicoes WHERE competencia='2026-10' ORDER BY id")] == antes
    assert [tuple(r) for r in conn.execute("SELECT tipo, estado, valor_protocolado_centavos FROM medicoes "
                                           "WHERE competencia='2026-11' ORDER BY id")] == [
        ("projeto", "espelho_gerado", 60_000_01), ("reajuste", "espelho_gerado", 1_234_57)]
    assert _estado_espelho(conn, e1)[0] == _estado_espelho(conn, e2)[0] == "vigente"


@pytest.mark.parametrize("estado", ["prevista", "boletim_recebido"])
def test_espelho_so_do_reajuste_do_projeto_nao_pega_o_reajuste_da_execucao_de_outro_mes(ambiente_projeto, estado):
    """O projeto nº 4 de 03/2026 ja' foi recebido e so' o reajuste dele sai agora: o reajuste nº 4 de 10/2026, que
    acompanha a execucao de mesmo nº, fica como estava, e o de 03/2026 nasce."""
    conn, u, cid = ambiente_projeto
    for tipo, comp, est, valor in (("projeto", "2026-03", "recebida", 60_000_01), ("execucao", "2026-10", "prevista", 900_000_03),
                                   ("reajuste", "2026-10", estado, 45_678_91)):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                     "valor_protocolado_origem) VALUES (?,4,?,?,?,?,'manual')", (cid, tipo, comp, est, valor))
    conn.commit()
    antes = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    p = espelhos.previa(conn, cid, 4, "2026-03", {"reajuste": 1_234_57})
    assert [(m["tipo"], m["valor_centavos"], m["existente"]) for m in p["medicoes"]] == [("reajuste", 1_234_57, None)]
    espelhos.gerar(conn, u, cid, 4, "2026-03", {"reajuste": 1_234_57}, justificativa_sem_boletim=JUSTIFICATIVA)
    depois = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    assert depois[:3] == antes and len(depois) == 4


def test_projeto_no_mesmo_mes_da_execucao_nao_toma_o_reajuste_dela(ambiente_projeto):
    """Execucao e projeto nº 4 em 10/2026: o reajuste nº 4 desse mes e' o par da execucao. Digitado no espelho do
    projeto, e' recusado com a frase da planilha/carta, e nada muda."""
    conn, u, cid = ambiente_projeto
    for ent in ({"medicao": 900_000_03}, {"reajuste": 45_678_91}):
        espelhos.registrar_envio_externo(conn, u["id"], espelhos.gerar(conn, u, cid, 4, "2026-10", ent), "2026-11-03")
    def retrato():
        return ([tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")],
                [tuple(r) for r in conn.execute("SELECT id, versao, situacao FROM espelhos ORDER BY id")])
    antes, com_reajuste = retrato(), {"projeto": 60_000_01, "reajuste": 1_234_57}
    for ato in (lambda: espelhos.previa(conn, cid, 4, "2026-10", com_reajuste),
                lambda: espelhos.gerar(conn, u, cid, 4, "2026-10", com_reajuste)):
        with pytest.raises(ValueError, match="A medição 4 de reajuste acompanha a medição 4 de execução: deixe o "
                                             "reajuste em branco"):
            ato()
    assert retrato() == antes
    espelhos.gerar(conn, u, cid, 4, "2026-10", {"projeto": 60_000_01})
    assert retrato()[0][:2] == antes[0] and retrato()[1][:2] == antes[1]
    # os dois juntos, com a execucao no espelho, seguem como antes
    espelhos.previa(conn, cid, 5, "2026-10", {"medicao": 100_01, "projeto": 200_01, "reajuste": 3_01})


def test_projeto_no_mesmo_mes_nao_puxa_sozinho_o_reajuste_que_espera_a_execucao(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    for tipo, est, valor in (("execucao", "espelho_enviado", 900_000_03), ("reajuste", "boletim_recebido", 45_678_91)):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                     "valor_atestado_centavos, valor_protocolado_origem) VALUES (?,4,?,'2026-10',?,?,?,'manual')",
                     (cid, tipo, est, valor, valor))
    conn.commit()
    p = espelhos.previa(conn, cid, 4, "2026-10", {"projeto": 60_000_01})
    assert [m["tipo"] for m in p["medicoes"]] == ["projeto"] and p["entradas"] == {"projeto": 60_000_01}
    antes = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    espelhos.gerar(conn, u, cid, 4, "2026-10", {"projeto": 60_000_01})
    assert [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")][:2] == antes


# --- o projeto que ja' saiu com o reajuste, antes de nascer a execucao de mesmo nº e mes --------------------------------

@pytest.mark.parametrize("execucao", ["no espelho", "protocolada", "prevista"])
def test_espelho_do_projeto_com_o_reajuste_dele_se_gera_de_novo_depois_da_execucao(ambiente_projeto, execucao):
    conn, u, cid = ambiente_projeto
    v1 = espelhos.gerar(conn, u, cid, 4, "2026-10", {"projeto": 60_000_01, "reajuste": 1_234_57})
    if execucao == "prevista":
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                     "VALUES (?,4,'execucao','2026-10','prevista')", (cid,))
        conn.commit()
    else:
        espelhos.gerar(conn, u, cid, 4, "2026-10", {"medicao": 900_000_03})
    exe = conn.execute("SELECT id FROM medicoes WHERE tipo='execucao'").fetchone()[0]
    if execucao == "protocolada":
        medicoes.registrar_protocolo(conn, u["id"], exe, "2026-11-10", "CT-1", None, "manual")
    antes = tuple(conn.execute("SELECT * FROM medicoes WHERE id=?", (exe,)).fetchone())
    certo = {"projeto": 61_000_01, "reajuste": 1_234_57}
    assert [m["tipo"] for m in espelhos.previa(conn, cid, 4, "2026-10", certo)["medicoes"]] == ["projeto", "reajuste"]
    v2 = espelhos.gerar(conn, u, cid, 4, "2026-10", certo)
    assert conn.execute("SELECT situacao FROM espelhos WHERE id=?", (v1,)).fetchone()[0] == "substituido"
    assert {r[0] for r in conn.execute("SELECT m.tipo FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                                       "WHERE em.espelho_id=?", (v2,))} == {"projeto", "reajuste"}
    assert conn.execute("SELECT COUNT(*) FROM medicoes WHERE tipo='reajuste'").fetchone()[0] == 1
    assert tuple(conn.execute("SELECT * FROM medicoes WHERE id=?", (exe,)).fetchone()) == antes


def test_espelho_dos_tres_se_refaz_para_o_projeto_e_o_reajuste_depois_que_a_execucao_sai(ambiente_projeto):
    """Execucao, projeto e reajuste num espelho so'. Com a nota da execucao emitida, o projeto com valor errado se gera de
    novo com o reajuste, em espelho proprio, e o da execucao fica como estava. Antes disso, os tres se geram juntos."""
    conn, u, cid = ambiente_projeto
    v1 = espelhos.gerar(conn, u, cid, 4, "2026-10", {"medicao": 900_000_03, "projeto": 60_000_01, "reajuste": 1_234_57})
    certo = {"projeto": 61_000_01, "reajuste": 1_234_57}
    with pytest.raises(ValueError, match="acompanha a medição 4 de execução"):
        espelhos.previa(conn, cid, 4, "2026-10", certo)
    exe, proj, reaj = (_mid(conn, v1, t) for t in ("execucao", "projeto", "reajuste"))
    medicoes.registrar_protocolo(conn, u["id"], exe, "2026-11-10", "CT-1", None, "manual")
    antes = tuple(conn.execute("SELECT * FROM medicoes WHERE id=?", (exe,)).fetchone()), _estado_espelho(conn, v1)
    with pytest.raises(ValueError, match="Medição 4 de reajuste está no mesmo espelho.*gere junto"):
        espelhos.previa(conn, cid, 4, "2026-10", {"projeto": 61_000_01})
    assert [m["tipo"] for m in espelhos.previa(conn, cid, 4, "2026-10", certo)["medicoes"]] == ["projeto", "reajuste"]
    v2 = espelhos.gerar(conn, u, cid, 4, "2026-10", certo)
    assert (tuple(conn.execute("SELECT * FROM medicoes WHERE id=?", (exe,)).fetchone()), _estado_espelho(conn, v1)) == antes
    assert [notas._espelho_vigente(conn, m)["id"] for m in (exe, proj, reaj)] == [v1, v2, v2]
    assert [tuple(r) for r in conn.execute("SELECT id, valor_protocolado_centavos FROM medicoes ORDER BY id")] == sorted([
        (exe, 900_000_03), (proj, 61_000_01), (reaj, 1_234_57)])


def test_execucao_prevista_com_baixa_nao_toma_o_reajuste_do_projeto(ambiente_projeto):
    conn, u, cid = ambiente_projeto
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (?,4,'execucao','2026-10','prevista')", (cid,))
    conn.commit()
    com_reajuste = {"projeto": 60_000_01, "reajuste": 1_234_57}
    with pytest.raises(ValueError, match="acompanha a medição 4 de execução"):
        espelhos.previa(conn, cid, 4, "2026-10", com_reajuste)
    medicoes.dar_baixa(conn, u["id"], conn.execute("SELECT id FROM medicoes").fetchone()[0], "a obra não mediu no mês")
    espelhos.gerar(conn, u, cid, 4, "2026-10", com_reajuste)
    assert [tuple(r) for r in conn.execute("SELECT tipo, valor_protocolado_centavos FROM medicoes ORDER BY tipo")] == [
        ("execucao", None), ("projeto", 60_000_01), ("reajuste", 1_234_57)]


def test_projeto_no_mesmo_mes_nao_pede_para_dividir_o_reajuste_que_e_da_execucao(ambiente_projeto):
    """Regra com dois campos de reajuste (duas datas-base): o do nº e mes espera o espelho da execucao, e o espelho so' do
    projeto nem o pede nem manda dividi-lo."""
    conn, u, cid = ambiente_projeto
    r = json.loads(conn.execute("SELECT regra FROM espelho_regras WHERE contrato_id=?", (cid,)).fetchone()[0])
    r["entradas"].append({"chave": "reajuste_b", "rotulo": "reajuste B", "natureza": "reajuste"})
    next(x for x in r["saidas"] if x["chave"] == "reajuste")["valor"] = ["reajuste", "reajuste_b"]
    conn.execute("UPDATE espelho_regras SET regra=? WHERE contrato_id=?", (json.dumps(r), cid))
    for tipo, est, valor in (("execucao", "espelho_enviado", 900_000_03), ("reajuste", "boletim_recebido", 45_678_91)):
        conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                     "valor_atestado_centavos, valor_protocolado_origem) VALUES (?,4,?,'2026-10',?,?,?,'manual')",
                     (cid, tipo, est, valor, valor))
    conn.commit()
    antes = [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")]
    assert espelhos.previa(conn, cid, 4, "2026-10", {"projeto": 60_000_01})["entradas"] == {"projeto": 60_000_01}
    espelhos.gerar(conn, u, cid, 4, "2026-10", {"projeto": 60_000_01})
    assert [tuple(r) for r in conn.execute("SELECT * FROM medicoes ORDER BY id")][:2] == antes
    # com a execucao no espelho a divisao continua sendo da pessoa
    with pytest.raises(ValueError, match="Divida o valor de reajuste entre os campos"):
        espelhos.previa(conn, cid, 4, "2026-10", {"medicao": 900_000_03})


def test_espelho_diz_o_numero_que_a_medicao_tem_no_orgao(ambiente):
    """O nº do orgao e' o que vai na nota, no empenho e no pagamento: a nossa 23a e' a 50a dele."""
    conn, u, cid = ambiente
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, numero_orgao) "
                 "VALUES (?, 23, 'execucao', '2026-01', 'prevista', 27850992, 50)", (cid,))
    conn.commit()
    eid = espelhos.gerar(conn, u, cid, 23, "2026-01", {"medicao": 27850992}, justificativa_sem_boletim="pedido da diretoria")
    d = espelhos.detalhe(conn, eid)
    assert d["numero"] == 23 and medicoes.detalhe(conn, d["medicoes"][0]["id"])["numero"] == 23      # dentro, o nosso
    assert "50ª" in _texto_docx(conn, eid) and "23ª" not in _texto_docx(conn, eid)
    p = espelhos.previa_envio(conn, eid)
    assert p["assunto"] == "Emissão NF - 50ª Medição - MT-402"
    assert [a["nome"] for a in p["anexos"]] == ["ESPELHO - MT-402 - 50ª Medição (01.2026).docx"]

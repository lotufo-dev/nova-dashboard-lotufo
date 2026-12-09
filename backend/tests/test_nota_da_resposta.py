"""Issue #996: a nota (PDF) da resposta do faturamento ao e-mail do espelho, lida e conferida com o espelho, e o
"Validar" do passo Notas com a regra dos tres grupos (decisao do dono de 09/12/2026)."""
import json
import threading

import pytest

from app import (db, espelho, espelhos, leitura_nfse, medicoes, notas, notas_envio, protocolo, respostas_orgao,
                 sino, sincronizacao_rm)
from tests import ficticios
from tests.test_notas import PDF, _nota_como, _texto, conn, integra, usuario  # noqa: F401

U = {"id": 1, "email": "u@l.com"}


@pytest.fixture
def sim(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    return tmp_path / "sim" / "respostas"


def _envio_do_espelho(conn, mid, conversa="conversa-espelho-1", tipo="espelho") -> int:
    eid = conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto, conversa_id) "
                       "VALUES (?,1,'u@l.com','[]','[]','Espelho',?)", (tipo, conversa)).lastrowid
    conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (eid, mid))
    conn.commit()
    return eid


def _resposta(sim, conversa="conversa-espelho-1", anexos=("NFS 3102.pdf",), conteudo=PDF + b"%resposta", nome="001"):
    pasta = sim / conversa
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / f"{nome}.json").write_text(json.dumps({
        "de": "faturamento@exemplo.com.br", "nome": "Faturamento", "recebida_em": "2026-07-02T14:00:00Z",
        "assunto": "RES: espelho", "texto": "Segue a nota.", "anexos": list(anexos)}), encoding="utf-8")
    for a in anexos:
        if a.lower().endswith(".pdf") and conteudo is not None:
            (pasta / a).write_bytes(conteudo)


def _cba_anexada(conn, mid, saidas, _texto):
    """A nota de Cuiaba arrastada no passo (grupo 1): so' falta a de Varzea Grande."""
    _texto(_nota_como(saidas[0], 2224))
    notas.anexar_pdf(conn, U, mid, PDF, "NFS 2224.pdf")


def _vg(saidas, **troca):
    return {**saidas[1], **troca}


def _estado(conn, mid):
    return conn.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0]


# --- a resposta com o PDF ----------------------------------------------------------------------------------------

def test_resposta_com_pdf_lido_e_conferindo_espera_o_validar(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    (nova,) = respostas_orgao.ler(conn, U)
    (resp,) = respostas_orgao.da_medicao(conn, mid)
    (pdf,) = resp["notas"]
    assert (pdf["nome"], pdf["numero"], pdf["valor_centavos"], pdf["motivo"]) == \
        ("NFS 3102.pdf", 3102, saidas[1]["valor"], None)
    # lida, ligada e conferindo, mas o passo nao fecha sozinho: espera o "Validar"
    assert notas.faltam(conn, mid) == 0 and _estado(conn, mid) == "espelho_enviado"
    (x,) = notas.a_validar(conn, mid)
    assert (x["numero"], x["grupo"], x["pela_resposta"], x["diferencas"]) == (3102, 1, True, [])
    assert medicoes.detalhe(conn, mid)["notas_a_validar"] == 1
    r = notas.validar(conn, U, mid)
    assert r["estado"] == "nota_emitida" and notas.a_validar(conn, mid) == []
    # o PDF da resposta e' o documento que vai no envio da nota
    assert "NFS 3102.pdf" in [d["nome"] for d in protocolo._docs_nota(conn, [mid])]
    # a mesma mensagem lida de novo nao duplica nada
    assert respostas_orgao.ler(conn, U) == []
    assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3102").fetchone()[0] == 1


def test_resposta_do_faturamento_nao_se_classifica_e_o_sino_leva_ao_passo_notas(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    (nova,) = respostas_orgao.ler(conn, U)
    with pytest.raises(ValueError, match="faturamento"):
        respostas_orgao.classificar(conn, 1, mid, nova["id"], "aprovou", None, None)
    (item,) = [i for i in sino.itens(conn, {**U, "perfil": "engenharia"}) if i["tipo"] == "resposta"]
    assert item["titulo"] == "Faturamento respondeu" and item["destino"]["passo"] == "notas"


def test_so_a_conversa_do_espelho_tem_o_pdf_baixado(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid, conversa="conversa-nota-1", tipo="protocolo")
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim, conversa="conversa-nota-1")
    (nova,) = respostas_orgao.ler(conn, U)
    assert nova["anexos"] == ["NFS 3102.pdf"]
    assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3102").fetchone()[0] == 0


def test_pdf_nao_reconhecido_fica_na_resposta_com_o_motivo(conn, integra, _texto, sim):
    _, mid, _ = integra
    _envio_do_espelho(conn, mid)
    _texto("")                               # sem texto: nao e' nota que o leitor reconheca
    _resposta(sim, anexos=("scan.pdf",))
    (nova,) = respostas_orgao.ler(conn, U)   # a resposta entra de qualquer jeito
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["nota_id"] is None and pdf["documento_id"] is not None and pdf["motivo"] == "o PDF não tem texto"
    # segue o caminho de hoje: o PDF fica a' espera de numero, data e valor no passo Notas
    assert conn.execute("SELECT 1 FROM medicao_documentos WHERE id=? AND tipo_doc='nfs' AND leitura IS NOT NULL",
                        (pdf["documento_id"],)).fetchone()


def test_pdf_grande_ou_que_nao_e_pdf_fica_so_com_o_nome_e_o_motivo(conn, integra, _texto, sim, monkeypatch):
    _, mid, _ = integra
    _envio_do_espelho(conn, mid)
    monkeypatch.setattr(respostas_orgao, "TETO_PDF", 10)
    _resposta(sim, anexos=("grande.pdf",))
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["documento_id"], pdf["motivo"]) == (None, respostas_orgao.correio.PDF_GRANDE)


def test_nota_ja_vinculada_pelo_rm_recebe_o_pdf_sem_duplicar(conn, integra, _texto, sim):
    """O RM vinculou a nota (sem PDF) e fechou a medicao; o PDF da resposta chega depois: entra na mesma nota, que
    passa a esperar o "Validar" e trava o envio ate' la'."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    texto = _nota_como(saidas[1], 3102)
    lida = leitura_nfse.ler(texto)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (1, 7001, '000003102', 3102, ?, ?, 'rm')", (lida["emissao"], saidas[1]["valor"])).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, None, nid, mid, "manual", None, "teste")
    assert _estado(conn, mid) == "nota_emitida" and notas.a_validar(conn, mid) == []    # so' do RM: fecha como antes
    _envio_do_espelho(conn, mid)
    _texto(texto)
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3102").fetchone()[0] == 1
    n = conn.execute("SELECT documento_id, confirmacao FROM notas_fiscais WHERE id=?", (nid,)).fetchone()
    assert n["documento_id"] is not None and n["confirmacao"] == "confirmada"
    assert [x["nota_id"] for x in notas.a_validar(conn, mid)] == [nid]
    assert medicoes.detalhe(conn, mid)["notas_a_validar"] == 1


def test_a_ordem_rm_e_resposta_nao_muda_a_nota(conn, integra, _texto, sim):
    """Resposta primeiro, RM depois: a nota do RM confirma a do PDF (sem duplicar) e ela continua esperando."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    texto = _nota_como(saidas[1], 3102)
    _envio_do_espelho(conn, mid)
    _texto(texto)
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (x,) = notas.a_validar(conn, mid)
    # o RM traz a mesma nota (mesma coligada, numero e valor): a linha do PDF e' a que fica
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3102").fetchone()[0] == 1
    notas.fechar_se_completa(conn, None, mid)       # o que o RM chama ao alocar: nao fecha por cima do "Validar"
    assert _estado(conn, mid) == "espelho_enviado" and [y["nota_id"] for y in notas.a_validar(conn, mid)] == [x["nota_id"]]


def test_resposta_gravada_antes_tem_o_pdf_buscado_na_leitura(conn, integra, _texto, sim):
    """As respostas do faturamento ja' gravadas (antes da #996), de medicao aberta, tem o PDF buscado na proxima leitura,
    pela mesma consulta da conversa."""
    _, mid, saidas = integra
    eid = _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    conn.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em, assunto, "
                 "trecho, anexos) VALUES (?,?,'<conversa-espelho-1-001@simulado>','faturamento@exemplo.com.br',"
                 "'2026-07-02T14:00:00Z','RES: espelho','Segue a nota.','[\"NFS 3102.pdf\"]')", (mid, eid))
    conn.commit()
    assert respostas_orgao.ler(conn, U) == []           # nenhuma resposta nova...
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]     # ...mas o PDF da antiga foi buscado
    assert pdf["numero"] == 3102
    respostas_orgao.ler(conn, U)                         # uma vez so'
    assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 1


# --- a regra do Validar --------------------------------------------------------------------------------------------

def _pela_resposta(conn, mid, sim, _texto, texto):
    _envio_do_espelho(conn, mid)
    _texto(texto)
    _resposta(sim)
    respostas_orgao.ler(conn, U)


def test_grupo_1_arredondamento_segue_direto(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    vg = saidas[1]
    _pela_resposta(conn, mid, sim, _texto, _nota_como(vg, 3102).replace(
        "Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 1)))
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 1 and [d["grau"] for d in x["diferencas"]] == ["arredondamento"]
    assert notas.validar(conn, U, mid)["estado"] == "nota_emitida"


def test_grupo_2_retencao_acima_do_arredondamento_pede_confirmacao_e_audita(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    vg = saidas[1]
    _pela_resposta(conn, mid, sim, _texto, _nota_como(vg, 3102).replace(
        "Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 201)))
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 2
    with pytest.raises(notas.ConfirmarDiferencas):
        notas.validar(conn, U, mid)
    assert _estado(conn, mid) == "espelho_enviado"
    assert notas.validar(conn, U, mid, confirmar=True)["estado"] == "nota_emitida"
    (a,) = [r for r in conn.execute("SELECT usuario_id, depois FROM audit_log WHERE acao='nota.validacao'")]
    depois = json.loads(a["depois"])
    assert a["usuario_id"] == 1 and depois["confirmou_diferencas"] is True
    (n,) = depois["notas"]
    iss = next(d for d in n["diferencas"] if d["campo"] == "iss")
    assert (iss["espelho"], iss["nota"], iss["grau"]) == (vg["iss"], vg["iss"] + 201, "divergente")
    assert conn.execute("SELECT validada_por FROM notas_fiscais WHERE id=?", (n["nota_id"],)).fetchone()[0] == 1


@pytest.mark.parametrize("caso, campo", [("valor", "valor"), ("tomador", "tomador"), ("municipio", "municipio")])
def test_grupo_3_nao_segue_nem_por_declarar_e_trava_o_envio(conn, integra, _texto, sim, caso, campo):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    vg = saidas[1]
    if caso == "valor":         # um centavo a mais no bruto ja' e' grupo 3 (casa pelo municipio)
        texto = _nota_como(_vg(saidas, valor=vg["valor"] + 1), 3102)
    elif caso == "tomador":
        texto = _nota_como(vg, 3102).replace(ficticios.mascara(ficticios.ORGAO_A), ficticios.mascara(ficticios.ORGAO_C))
    else:                       # casa pelo valor; o ISS vai para outro municipio
        texto = _nota_como(_vg(saidas, municipio="Sinop"), 3102)
    _pela_resposta(conn, mid, sim, _texto, texto)
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 3 and campo in [d["campo"] for d in x["diferencas"] if d["grau"] == "divergente"]
    with pytest.raises(notas.NaoSegue, match="Reemita a nota"):
        notas.validar(conn, U, mid, confirmar=True)
    with pytest.raises(notas.NaoSegue):
        notas.declarar_completa(conn, U, mid, "a nota que falta nao vem")
    assert _estado(conn, mid) == "espelho_enviado"
    assert "Reemita a nota" in protocolo.notas_a_validar(conn, [medicoes.detalhe(conn, mid)])[0]["mensagem"]


def test_espelho_gerado_de_novo_que_bate_destrava_o_grupo_3_sem_novo_anexo(conn, integra, _texto, sim):
    cid, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    # as saidas de outro total (o espelho que o faturamento usou), geradas numa medicao a parte so' para ler os valores
    eid2 = espelhos.gerar(conn, U, cid, 40, "2026-06", {"medicao": 1000000107})
    novas = [s for s in espelhos.detalhe(conn, eid2)["saidas"] if s["emissor"] == "lotufo" and s["natureza"] == "medicao"]
    vg_novo = next(s for s in novas if s["municipio"] == "Várzea Grande")
    assert vg_novo["valor"] != saidas[1]["valor"]
    _pela_resposta(conn, mid, sim, _texto, _nota_como(vg_novo, 3102))
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 3
    # o espelho da medicao gerado de novo com o total certo: a mesma nota passa ao grupo 1 (a de Cuiaba, anexada com o
    # espelho antigo, e' que passa a divergir no valor)
    espelhos.gerar(conn, U, cid, 12, "2026-06", {"medicao": 1000000107})
    por_numero = {y["numero"]: y for y in notas.a_validar(conn, mid)}
    assert (por_numero[3102]["grupo"], por_numero[3102]["diferencas"]) == (1, [])
    assert por_numero[2224]["grupo"] == 3


def test_pdf_arrastado_grupo_1_fecha_e_grupo_2_espera(conn, integra, _texto):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    assert notas.a_validar(conn, mid) == []             # o arrastado que confere nao espera nada
    vg = saidas[1]
    _texto(_nota_como(vg, 3102).replace("Vl. IRRF: R$" + espelho._fmt(vg["irrf"]),
                                        "Vl. IRRF: R$" + espelho._fmt(vg["irrf"] + 500)))
    r = notas.anexar_pdf(conn, U, mid, PDF + b"%vg", "NFS 3102.pdf")
    assert r["estado"] == "espelho_enviado" and notas.faltam(conn, mid) == 0
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [2]
    notas.validar(conn, U, mid, confirmar=True)
    assert _estado(conn, mid) == "nota_emitida"


def test_validar_sem_nota_esperando_e_recusado(conn, integra):
    _, mid, _ = integra
    with pytest.raises(ValueError, match="Nenhuma nota"):
        notas.validar(conn, U, mid)


def test_dois_validar_ao_mesmo_tempo_valida_uma_vez(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _pela_resposta(conn, mid, sim, _texto, _nota_como(saidas[1], 3102))
    resultados = []
    barreira = threading.Barrier(2)

    def um():
        c = db.get_conn()
        try:
            barreira.wait()
            notas.validar(c, U, mid)
            resultados.append("ok")
        except ValueError:
            resultados.append("recusado")
        finally:
            c.close()
    ts = [threading.Thread(target=um) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(resultados) == ["ok", "recusado"]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='nota.validacao'").fetchone()[0] == 1


# --- o envio da nota ------------------------------------------------------------------------------------------------

def test_envio_da_nota_trava_antes_do_validar_e_leva_o_pdf_depois(conn, integra, _texto, sim):
    """O RM fechou a medicao; o PDF da resposta chega e espera o "Validar": o envio da nota trava. Validada, a nota
    vai anexada ao e-mail e o envio nao pede motivo escrito (o #562 saiu)."""
    cid, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    texto = _nota_como(saidas[1], 3102)
    lida = leitura_nfse.ler(texto)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (1, 7001, '000003102', 3102, ?, ?, 'rm')", (lida["emissao"], saidas[1]["valor"])).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, None, nid, mid, "manual", None, "teste")
    _pela_resposta(conn, mid, sim, _texto, texto)
    pid = notas_envio.iniciar(conn, 1, cid, [mid])
    pv = protocolo.previa_envio(conn, [pid])
    assert pv["bloqueio"] and "espera o Validar" in pv["bloqueio"]
    notas.validar(conn, U, mid)
    pv = protocolo.previa_envio(conn, [pid])
    assert pv["bloqueio"] is None or "Validar" not in pv["bloqueio"]
    assert [a["nome"] for a in pv["anexos"] if a["origem"] == "nota"] == ["NFS 2224.pdf", "NFS 3102.pdf"]
    assert not pv["exige_justificativa"]
    assert not [p for p in pv["pendencias"] if p["codigo"] in ("nota_divergente", protocolo.NOTA_A_VALIDAR)]

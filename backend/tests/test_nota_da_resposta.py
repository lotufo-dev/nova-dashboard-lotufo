"""Issue #996: a nota (PDF) da resposta do faturamento ao e-mail do espelho, lida e conferida com o espelho, e o
"Validar" do passo Notas com a regra dos tres grupos (decisao do dono de 09/12/2026)."""
import datetime
import json
import threading

import pytest

from app import (api_inicio, api_notas, arquivos, cadastro_aplicar, cadastro_arquivos, correio, db, espelho, espelhos, fila_medicoes,
                 frc, leitura_nfse, medicoes, medicoes_mes, notas, notas_envio, protocolo, respostas_orgao, siga, sino,
                 sincronizacao_rm)
from tests import ficticios
from tests.conftest import CADASTRO_EXEMPLO
from tests.test_notas import (CNPJ_PROPRIA, PDF, _fixture, _nota_como, _texto, conn, integra, par_integra,  # noqa: F401
                              usuario)  # noqa: F401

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

@pytest.mark.parametrize("nota", [True, False])
def test_pdf_da_resposta_que_estava_como_documento_do_orgao_so_vira_nota_se_for_lido_como_nota(conn, integra, _texto, sim, nota):
    """Sem ninguem pedir, a leitura automatica so' troca o que o leitor reconhece como nota: o boletim do orgao que volta na
    resposta do faturamento continua documento do orgao."""
    _, mid, saidas = integra
    sha = arquivos.gravar_bytes("evidencias", PDF + b"%resposta", "pdf")[1]
    did = conn.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256) VALUES "
                       "(?, 'operacao', 'evidencia_orgao', 'recebido.pdf', ?, ?, ?)", (mid, sha, f"evidencias/{sha}.pdf", sha)).lastrowid
    conn.commit()
    _cba_anexada(conn, mid, saidas, _texto)
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102) if nota else "BOLETIM DE MEDIÇÃO")
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    tipo, nome = conn.execute("SELECT tipo_doc, nome FROM medicao_documentos WHERE id=?", (did,)).fetchone()
    if nota:
        assert tipo == "nfs" and [x["numero"] for x in notas.a_validar(conn, mid)] == [3102]
        assert did in [d["id"] for d in protocolo._docs_nota(conn, [mid])]
        return
    assert (tipo, nome) == ("evidencia_orgao", "recebido.pdf") and notas.documentos_sem_nota(conn, mid) == []
    assert [tuple(x) for x in conn.execute("SELECT documento_id, nota_id, motivo FROM medicao_resposta_notas")] == [
        (did, None, respostas_orgao.JA_ANEXADA)]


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


def test_validar_nao_vale_para_a_nota_que_a_janela_nao_mostrou(conn, integra, _texto, sim):
    """A nota que chega (pela resposta do faturamento, sem ninguem clicar) com a janela aberta, e a que muda de conferencia,
    esperam a pessoa ler."""
    _, mid, saidas = integra
    _texto(_nota_como({**saidas[0], "iss": saidas[0]["iss"] + 3}, 2224))
    notas.anexar_pdf(conn, U, mid, PDF, "NFS 2224.pdf")
    vistas = [{"nota_id": x["nota_id"], "diferencas": x["diferencas"]} for x in notas.a_validar(conn, mid)]
    assert len(vistas) == 1 and vistas[0]["diferencas"]
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(_vg(saidas, inss=saidas[1]["inss"] - 300_000), 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    with pytest.raises(medicoes.Mudou, match="chegou a NF 3102"):
        notas.validar(conn, U, mid, True, vistas)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE validada_em IS NOT NULL").fetchone()[0] == 0
    agora = [{"nota_id": x["nota_id"], "diferencas": x["diferencas"]} for x in notas.a_validar(conn, mid)]
    with pytest.raises(medicoes.Mudou, match="mudou a conferência da NF 2224"):
        notas.validar(conn, U, mid, True, [{**agora[0], "diferencas": []}, *agora[1:]])
    assert len(notas.validar(conn, U, mid, True, agora)["validadas"]) == 2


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


# --- segunda revisao da #996 ----------------------------------------------------------------------------------------

def _tomador_errado(saida, numero):
    return _nota_como(saida, numero).replace(ficticios.mascara(ficticios.ORGAO_A), ficticios.mascara(ficticios.ORGAO_C))


@pytest.mark.parametrize("como", ["cancelada_no_rm", "desligada_e_desconsiderada"])
def test_nota_a_mais_trava_ate_a_antiga_sair_e_entao_pega_a_saida(conn, integra, _texto, sim, como):
    """A1: a antiga (tomador errado, grupo 3) ocupa a saida; a reemitida, certa, chega pela resposta e nao corresponde a
    nenhuma nota esperada: trava, com o texto do caso, ate' a antiga sair (cancelada no RM, ou desligada e desconsiderada
    pela correcao de cadastro). Entao a reemitida pega a saida e passa ao grupo 1, sem novo anexo."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _texto(_tomador_errado(saidas[1], 3102))
    notas.anexar_pdf(conn, U, mid, PDF + b"%antiga", "NFS 3102.pdf")
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3110))
    _resposta(sim, anexos=("NFS 3110.pdf",))
    respostas_orgao.ler(conn, U)
    por_numero = {x["numero"]: x for x in notas.a_validar(conn, mid)}
    assert por_numero[3102]["grupo"] == 3 and por_numero[3110]["grupo"] == 3
    (d,) = por_numero[3110]["diferencas"]
    assert (d["campo"], d["grau"], d["ocupada_por"]) == ("sem_saida", "divergente", 3102)
    texto = notas.motivo_da_trava(por_numero[3110], "espelho_enviado")
    assert texto.startswith("A NF 3110 não corresponde a nenhuma nota esperada pelo espelho (a nota esperada já está "
                            "com a NF 3102)") and "cancelada no RM" in texto and "valor" not in texto
    with pytest.raises(notas.NaoSegue, match="não corresponde"):
        notas.validar(conn, U, mid, confirmar=True)
    antiga = conn.execute("SELECT id FROM notas_fiscais WHERE numero_int=3102").fetchone()[0]
    if como == "cancelada_no_rm":
        conn.execute("UPDATE notas_fiscais SET situacao='cancelada' WHERE id=?", (antiga,))
    else:
        conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now') WHERE nota_id=?", (antiga,))
        conn.execute("UPDATE notas_fiscais SET situacao='cancelada', desconsiderada_em=datetime('now') WHERE id=?", (antiga,))
    conn.commit()
    (x,) = notas.a_validar(conn, mid)
    assert (x["numero"], x["grupo"], x["diferencas"]) == (3110, 1, [])
    assert notas.validar(conn, U, mid)["estado"] == "nota_emitida"


def _duas_medicoes(conn, integra, total2=1000000107):
    """A2: o mesmo e-mail do espelho levou a medicao da Obra Consorcio e outra (de outro espelho); devolve (mid, mid2)."""
    cid, mid, _ = integra
    eid2 = espelhos.gerar(conn, U, cid, 13, "2026-07", {"medicao": total2})
    mid2 = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                        "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid2,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid2)
    eid = _envio_do_espelho(conn, mid)
    conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (eid, mid2))
    conn.commit()
    return mid, mid2


def test_duas_medicoes_nota_que_nao_casa_nao_se_liga(conn, integra, _texto, sim):
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra)
    _texto(_nota_como(_vg(saidas, valor=saidas[1]["valor"] + 7), 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["nota_id"], pdf["documento_id"], pdf["motivo"]) == (None, None, respostas_orgao.NAO_CASA)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3102").fetchone()[0] == 0
    assert notas.a_validar(conn, mid) == notas.a_validar(conn, mid2) == []


def test_duas_medicoes_valor_exato_numa_so_liga_nela(conn, integra, _texto, sim):
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra)
    _texto(_nota_como(saidas[1], 3102))           # o valor exato da saida de VG da primeira medicao, nao da segunda
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    assert [x["numero"] for x in notas.a_validar(conn, mid)] == [3102] and notas.a_validar(conn, mid2) == []


def test_duas_medicoes_valor_exato_nas_duas_nao_liga(conn, integra, _texto, sim):
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra, total2=1000000007)     # o mesmo total: as mesmas saidas
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["nota_id"], pdf["motivo"]) == (None, respostas_orgao.NAO_CASA)
    assert notas.a_validar(conn, mid) == notas.a_validar(conn, mid2) == []


def test_medicao_que_ja_saiu_nao_baixa_o_pdf_nem_espera_o_validar(conn, integra, _texto, sim, monkeypatch):
    """A3 (1) e (2): protocolada, a resposta entra so' com os nomes (o PDF nao se baixa); e a nota que veio antes pela
    resposta deixa de esperar o Validar quando a medicao sai."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    assert [x["numero"] for x in notas.a_validar(conn, mid)] == [3102]
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (mid,)); conn.commit()
    assert notas.a_validar(conn, mid) == []
    baixou = []
    monkeypatch.setattr(respostas_orgao.correio.CorreioSimulado, "pdfs_da_mensagem",
                        lambda self, msg, teto: baixou.append(msg) or [])
    _resposta(sim, anexos=("NFS 3103.pdf",), nome="002")
    (nova,) = respostas_orgao.ler(conn, U)
    assert nova["anexos"] == ["NFS 3103.pdf"] and baixou == []
    assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 1


def test_pdf_ja_arrastado_nao_passa_a_vir_da_resposta(conn, integra, _texto, sim):
    """A3 (3): o PDF que a pessoa ja' tinha arrastado (mesmo conteudo) fica registrado na resposta sem nota: nao passa a
    exigir o Validar."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _texto(_nota_como(saidas[1], 3102))
    arrastado = PDF + b"%arrastado"
    notas.anexar_pdf(conn, U, mid, arrastado, "NFS 3102.pdf")
    assert _estado(conn, mid) == "nota_emitida" and notas.a_validar(conn, mid) == []
    _envio_do_espelho(conn, mid)
    _resposta(sim, conteudo=arrastado)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["nota_id"], pdf["motivo"]) == (None, respostas_orgao.JA_ANEXADA) and pdf["documento_id"] is not None
    assert notas.a_validar(conn, mid) == []


def test_o_texto_do_grupo_3_diz_so_o_que_e_possivel_no_estado(conn, integra, _texto, sim):
    """A4: no espelho, reemitir ou gerar o espelho de novo; na nota emitida (o espelho nao se gera mais), so' reemitir."""
    _, mid, saidas = integra
    x = {"numero": 3102, "diferencas": [{"campo": "valor", "espelho": 1, "nota": 2, "grau": "divergente"}]}
    assert "gere o espelho de novo" in notas.motivo_da_trava(x, "espelho_enviado")
    na_emitida = notas.motivo_da_trava(x, "nota_emitida")
    assert na_emitida.endswith("Reemita a nota com o valor, o tomador e o município do espelho")
    assert "espelho de novo" not in na_emitida
    # na medicao que o RM fechou, o envio diz o texto da nota emitida
    _cba_anexada(conn, mid, saidas, _texto)
    texto = _nota_como(_vg(saidas, valor=saidas[1]["valor"] + 1), 3102)
    lida = leitura_nfse.ler(texto)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (1, 7001, '000003102', 3102, ?, ?, 'rm')", (lida["emissao"], saidas[1]["valor"] + 1)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, None, nid, mid, "manual", None, "teste")
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,)); conn.commit()
    _pela_resposta(conn, mid, sim, _texto, texto)
    (msg,) = protocolo.notas_a_validar(conn, [medicoes.detalhe(conn, mid)])
    assert "Reemita a nota" in msg["mensagem"] and "espelho de novo" not in msg["mensagem"]


def test_frc_nao_se_gera_com_nota_esperando_e_o_validar_a_gera(conn, integra, _texto, sim, monkeypatch):
    """B2: a geracao sozinha da FRC espera o Validar."""
    _, mid, saidas = integra
    chamadas = []
    monkeypatch.setattr(notas.frc, "gerar_se_completa", lambda c, u, m: chamadas.append(m))
    _cba_anexada(conn, mid, saidas, _texto)
    assert chamadas == [mid]                       # grupo 1 arrastado: nada espera, a geracao e' tentada
    _pela_resposta(conn, mid, sim, _texto, _nota_como(saidas[1], 3102))
    assert chamadas == [mid]                       # a nota da resposta espera: nada
    notas.validar(conn, U, mid)
    assert chamadas == [mid, mid]


def test_chave_unica_por_resposta_e_nome(conn, integra, _texto, sim):
    """B3 (a)."""
    import sqlite3
    _, mid, saidas = integra
    _pela_resposta(conn, mid, sim, _texto, _nota_como(saidas[1], 3102))
    rid = conn.execute("SELECT resposta_id FROM medicao_resposta_notas").fetchone()[0]
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO medicao_resposta_notas (resposta_id, medicao_id, nome) VALUES (?,?,'NFS 3102.pdf')",
                     (rid, mid))
    conn.rollback()


def test_download_recusado_tenta_de_novo_e_desiste_com_o_motivo(conn, integra, _texto, sim, monkeypatch):
    """B3 (b): a recusa do Graph nao grava linha definitiva; a leitura seguinte busca de novo, ate' o limite."""
    _, mid, _ = integra
    _envio_do_espelho(conn, mid)
    _resposta(sim)
    monkeypatch.setattr(respostas_orgao.correio.CorreioSimulado, "pdfs_da_mensagem",
                        lambda self, msg, teto: [("NFS 3102.pdf", None, respostas_orgao.correio.PLANILHA_FALHOU)])
    respostas_orgao.ler(conn, U)
    assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 0
    for _ in range(respostas_orgao.TENTATIVAS_PDF - 1):
        respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["motivo"] == f"{respostas_orgao.correio.PLANILHA_FALHOU} ({respostas_orgao.TENTATIVAS_PDF} tentativas)"
    n = conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (respostas_orgao.TENTATIVA,)).fetchone()[0]
    respostas_orgao.ler(conn, U)                    # desistiu: nao busca mais
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (respostas_orgao.TENTATIVA,)).fetchone()[0] == n


def test_leitura_de_minuto_em_minuto_nao_gasta_as_tentativas_do_pdf(conn, integra, _texto, sim, monkeypatch):
    """09/12/2026: a leitura filtrada (o espelho do dia, a cada minuto) nao refaz o PDF pendente; a rodada inteira sim."""
    _, mid, _ = integra
    eid = _envio_do_espelho(conn, mid)
    eid = eid if isinstance(eid, int) else conn.execute("SELECT MAX(id) FROM envios").fetchone()[0]
    _resposta(sim)
    monkeypatch.setattr(respostas_orgao.correio.CorreioSimulado, "pdfs_da_mensagem",
                        lambda self, msg, teto: [("NFS 3102.pdf", None, respostas_orgao.correio.PLANILHA_FALHOU)])
    conta = lambda: conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao=?", (respostas_orgao.TENTATIVA,)).fetchone()[0]
    respostas_orgao.ler(conn, U, {eid})             # a resposta nova entra e conta a 1a tentativa
    n = conta()
    assert n == 1
    for _ in range(5):
        respostas_orgao.ler(conn, U, {eid})
    assert conta() == n and conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 0
    respostas_orgao.ler(conn, U)                    # a rodada inteira tenta de novo
    assert conta() == n + 1


def test_anexo_que_nao_e_arquivo_fica_com_o_motivo_e_nao_se_busca_de_novo(conn, integra, _texto, sim, monkeypatch):
    """B3 (c): no simulador, o anexo listado sem o arquivo faz as vezes do link de nuvem."""
    _, mid, _ = integra
    _envio_do_espelho(conn, mid)
    _resposta(sim, conteudo=None)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["documento_id"], pdf["motivo"]) == (None, respostas_orgao.correio.PDF_NAO_ARQUIVO)
    baixou = []
    monkeypatch.setattr(respostas_orgao.correio.CorreioSimulado, "pdfs_da_mensagem",
                        lambda self, msg, teto: baixou.append(msg) or [])
    respostas_orgao.ler(conn, U)
    assert baixou == []


def test_validada_que_volta_ao_grupo_3_volta_ao_aviso(conn, integra, _texto, sim):
    """B7: a nota validada (grupo 2) sai do aviso; o espelho gerado de novo a leva ao grupo 3, e ela volta."""
    cid, mid, saidas = integra
    vg = saidas[1]
    _pela_resposta(conn, mid, sim, _texto, _nota_como(vg, 3102).replace(
        "Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 201)))
    notas.validar(conn, U, mid, confirmar=True)
    assert _estado(conn, mid) == "espelho_enviado"          # falta a de Cuiaba
    assert [a["numero"] for a in notas.avisos(conn) if a["tipo"] == "nota_divergente"] == []
    espelhos.gerar(conn, U, cid, 12, "2026-06", {"medicao": 1000000107})
    (a,) = [a for a in notas.avisos(conn) if a["tipo"] == "nota_divergente"]
    assert a["numero"] == 3102 and "valor" in a["mensagem"]


# --- terceira revisao ----------------------------------------------------------------------------------------------

def test_nota_sem_municipio_e_valor_diferente_com_saida_livre_e_diferenca_de_valor(conn, integra, _texto, usuario):
    """Item 1: com a saida livre no espelho, a nota digitada a mao (sem municipio) de outro valor confere contra ela:
    diferenca de valor, grupo 3 com o texto de reemitir; nao e' a "nota a mais"."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _texto("")
    r = notas.anexar_pdf(conn, usuario, mid, PDF + b"%sem-texto", "sem-texto.pdf")
    notas.registrar_manual(conn, usuario, mid, r["documento_id"], 3102, "2026-07-15", saidas[1]["valor"] + 5)
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 3
    assert [(d["campo"], d["espelho"], d["nota"]) for d in x["diferencas"]] == [
        ("valor", saidas[1]["valor"], saidas[1]["valor"] + 5)]
    assert "Reemita a nota" in notas.motivo_da_trava(x, "espelho_enviado")


def test_email_com_duas_medicoes_e_uma_que_ja_saiu_so_liga_com_prova(conn, integra, _texto, sim):
    """Item 2: o e-mail levou duas medicoes e uma ja' saiu; a que sobra nao recebe o PDF sem prova (o numero ou o valor
    exato unico entre as que ainda aceitam nota)."""
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra)
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (mid2,)); conn.commit()
    _texto(_nota_como(_vg(saidas, valor=saidas[1]["valor"] + 7), 3102))     # a nota da outra, de outro valor
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["nota_id"], pdf["motivo"]) == (None, respostas_orgao.NAO_CASA) and notas.a_validar(conn, mid) == []
    _texto(_nota_como(saidas[1], 3103))                                    # o valor exato da que sobra: liga
    _resposta(sim, anexos=("NFS 3103.pdf",), nome="002", conteudo=PDF + b"%outra")
    respostas_orgao.ler(conn, U)
    assert [x["numero"] for x in notas.a_validar(conn, mid)] == [3103]


def test_numero_so_casa_na_coligada_do_emissor(conn, integra, _texto, sim):
    """Item 3: a nota de mesmo numero da outra coligada, na outra medicao do e-mail, nao atrai o PDF; ele vai pela regra
    do valor exato. Emissor nao reconhecido: o numero nao vale."""
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (2, 7301, '000003102', 3102, '2026-07-10', 123, 'rm')").lastrowid
    conn.execute("INSERT INTO nf_alocacoes (nota_id, medicao_id, valor_alocado_centavos, origem, regra) "
                 "VALUES (?,?,123,'manual','teste')", (nid, mid2))
    conn.commit()
    lida = {"ok": True, "numero": 3102, "valor_centavos": 999, "prestador_cnpj": None}
    assert respostas_orgao._medicao_do_pdf(conn, [mid, mid2], lida, 2) == (None, respostas_orgao.NAO_CASA)
    _texto(_nota_como(saidas[1], 3102))           # da Lotufo (coligada 1), no valor exato da saida de VG de `mid`
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    assert [x["numero"] for x in notas.a_validar(conn, mid)] == [3102] and notas.a_validar(conn, mid2) == []


def test_lista_de_anexos_recusada_conta_tentativa_e_para(conn, integra, _texto, sim, monkeypatch):
    """Item 4: na resposta ja' gravada, a recusa da lista de anexos conta no mesmo limite de tentativas e, no fim,
    grava a linha com o motivo: o Graph nao e' chamado para sempre."""
    from app import graph
    _, mid, _ = integra
    eid = _envio_do_espelho(conn, mid)
    _resposta(sim)
    conn.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em, assunto, "
                 "trecho, anexos) VALUES (?,?,'<conversa-espelho-1-001@simulado>','faturamento@exemplo.com.br',"
                 "'2026-07-02T14:00:00Z','RES: espelho','Segue a nota.','[\"NFS 3102.pdf\"]')", (mid, eid))
    conn.commit()
    chamadas = []

    def recusa(self, msg):
        chamadas.append(msg)
        raise graph.ErroGraph("recusado", 503)
    monkeypatch.setattr(respostas_orgao.correio.CorreioSimulado, "anexos_da_mensagem", recusa)
    for _ in range(respostas_orgao.TENTATIVAS_PDF):
        respostas_orgao.ler(conn, U)
    assert len(chamadas) == respostas_orgao.TENTATIVAS_PDF
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["motivo"] == f"{respostas_orgao.correio.PLANILHA_FALHOU} ({respostas_orgao.TENTATIVAS_PDF} tentativas)"
    respostas_orgao.ler(conn, U)
    assert len(chamadas) == respostas_orgao.TENTATIVAS_PDF


# --- a nota de consorciada na resposta (10/12/2026) ------------------------------------------------------------------

def _saida_beta(conn, mid, municipio="Várzea Grande") -> dict:
    return next(s for s in notas._espelho_vigente(conn, mid)["saidas"]
                if s["emissor"] == "beta" and s["natureza"] == "medicao" and s["municipio"] == municipio)


def _nota_beta(saida: dict, numero: int, valor: int | None = None) -> str:
    from tests.test_frc import BETA, _cuiaba
    return _cuiaba(BETA, numero, saida["municipio"], valor or saida["valor"], saida["inss"], saida["iss"], saida["irrf"])


def test_duas_medicoes_nota_da_consorciada_vai_a_unica_que_a_espera_na_frc(conn, integra, _texto, sim):
    """O e-mail do espelho levou duas medicoes e a consorciada respondeu com a nota dela: a saida dela nao esta' em
    `notas.esperadas` (so' as da Lotufo), e a nota ficava na resposta sem medicao. A prova e' a FRC: a unica medicao
    em que falta a nota dessa consorciada com esse valor exato."""
    mid, mid2 = _duas_medicoes(conn, integra)
    saida = _saida_beta(conn, mid)
    assert saida["valor"] != _saida_beta(conn, mid2)["valor"]
    _texto(_nota_beta(saida, 812))
    _resposta(sim, anexos=("NFS 812 BETA.pdf",))
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["medicao_id"], pdf["nota_id"], pdf["motivo"]) == (mid, None, respostas_orgao.DA_CONSORCIADA)
    doc = conn.execute("SELECT medicao_id, tipo_doc FROM medicao_documentos WHERE id=?", (pdf["documento_id"],)).fetchone()
    assert (doc["medicao_id"], doc["tipo_doc"]) == (mid, "nfs")
    item = next(i for i in frc.situacao(conn, mid)["itens"] if i["chave"] == saida["chave"])
    assert (item["situacao"], item["documento_id"]) == ("anexada", pdf["documento_id"])
    assert all(i["situacao"] == "falta" for i in frc.situacao(conn, mid2)["itens"])
    # nota de consorciada nao vira nota do RM nem espera o "Validar"
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=812").fetchone()[0] == 0
    assert notas.a_validar(conn, mid) == notas.a_validar(conn, mid2) == []
    assert _estado(conn, mid) == _estado(conn, mid2) == "espelho_enviado"


@pytest.mark.parametrize("ja_gravada", [False, True])
def test_dois_pdfs_de_mesmo_nome_no_email_sao_duas_notas(conn, integra, _texto, sim, monkeypatch, ja_gravada):
    """Os sistemas emissores dao a toda nota o mesmo nome de arquivo. A segunda, a da consorciada que falta na FRC, sumia sem
    linha nem motivo; a resposta gravada assim tem o segundo PDF buscado na leitura seguinte."""
    _, mid, saidas = integra
    beta = _saida_beta(conn, mid)
    textos = {PDF + b"%a": _nota_como(saidas[1], 3102), PDF + b"%b": _nota_beta(beta, 812)}
    _envio_do_espelho(conn, mid)
    _resposta(sim, anexos=("NFS-e.pdf", "NFS-e.pdf"), conteudo=None)
    baixados = [("NFS-e.pdf", dados, None) for dados in textos]
    monkeypatch.setattr(correio.CorreioSimulado, "pdfs_da_mensagem", lambda self, msg, teto: baixados)
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: textos[pdf])
    if ja_gravada:
        with monkeypatch.context() as antes:
            antes.setattr(respostas_orgao, "_sem_repetir", lambda nomes: nomes)
            respostas_orgao.ler(conn, U)
        assert conn.execute("SELECT COUNT(*) FROM medicao_resposta_notas").fetchone()[0] == 1
    respostas_orgao.ler(conn, U)
    (resp,) = respostas_orgao.da_medicao(conn, mid)
    assert resp["anexos"] == ["NFS-e.pdf", "NFS-e (2).pdf"]
    assert {(x["nome"], x["numero"], x["motivo"]) for x in resp["notas"]} == {
        ("NFS-e.pdf", 3102, None), ("NFS-e (2).pdf", None, respostas_orgao.DA_CONSORCIADA)}
    assert next(i for i in frc.situacao(conn, mid)["itens"] if i["chave"] == beta["chave"])["situacao"] == "anexada"


def test_pdf_com_duas_notas_fica_na_resposta_dizendo_por_que(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102) + _nota_como(saidas[1], 3103))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["nota_id"] is None and pdf["motivo"] == "o PDF traz mais de uma nota: anexe um PDF para cada uma"


def test_duas_medicoes_nota_da_consorciada_esperada_nas_duas_nao_se_liga(conn, integra, _texto, sim):
    mid, mid2 = _duas_medicoes(conn, integra, total2=1000000007)     # o mesmo total: as mesmas saidas
    _texto(_nota_beta(_saida_beta(conn, mid), 812))
    _resposta(sim, anexos=("NFS 812 BETA.pdf",))
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["documento_id"], pdf["motivo"]) == (None, respostas_orgao.NAO_CASA)
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE tipo_doc='nfs'").fetchone()[0] == 0


def test_duas_medicoes_nota_da_consorciada_de_outro_valor_nao_se_liga(conn, integra, _texto, sim):
    """Centavo impar: um centavo de diferenca da saida esperada nao e' prova; e o valor que so' bate com a saida da
    LOTUFO (a de Varzea Grande dela tem um centavo a mais) nao liga a nota da consorciada."""
    _, _, saidas = integra
    mid, mid2 = _duas_medicoes(conn, integra)
    saida = _saida_beta(conn, mid)
    assert saidas[1]["valor"] == saida["valor"] + 1
    _texto(_nota_beta(saida, 812, valor=saidas[1]["valor"]))
    _resposta(sim, anexos=("NFS 812 BETA.pdf",))
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert (pdf["documento_id"], pdf["motivo"]) == (None, respostas_orgao.NAO_CASA)
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE tipo_doc='nfs'").fetchone()[0] == 0


def test_uma_medicao_nota_da_consorciada_fica_com_o_motivo_da_frc(conn, integra, _texto, sim):
    _, mid, _ = integra
    _envio_do_espelho(conn, mid)
    _texto(_nota_beta(_saida_beta(conn, mid), 812))
    _resposta(sim, anexos=("NFS 812 BETA.pdf",))
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["documento_id"] is not None and pdf["motivo"] == respostas_orgao.DA_CONSORCIADA


def test_nota_cancelada_na_resposta_vai_a_medicao_que_guarda_outra_via(conn, integra, _texto, sim, monkeypatch):
    """O e-mail levou duas medicoes e o faturamento responde com a impressao da nota cancelada: ela encontra a medicao que
    ja' tem aquela nota, para tira-la do envio. A cancelada que nenhuma medicao tem fica so' na resposta."""
    from tests.test_frc import _cancelada
    mid, mid2 = _duas_medicoes(conn, integra)
    saida = _saida_beta(conn, mid)

    def cancelada(numero):
        return _cancelada(("beta", numero, saida["municipio"], saida["valor"], saida["inss"], saida["iss"], saida["irrf"]))
    _texto(_nota_beta(saida, 812))
    via = notas.anexar_pdf(conn, U, mid, PDF + b"%via", "NFS 812.pdf")["documento_id"]
    assert frc.atendida_por(conn, mid, via)
    textos = {PDF + b"%812": cancelada(812), PDF + b"%813": cancelada(813)}
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: textos[pdf])
    _resposta(sim, anexos=("812.pdf", "813.pdf"))
    for n in ("812", "813"):
        (sim / "conversa-espelho-1" / f"{n}.pdf").write_bytes(PDF + b"%" + n.encode())
    respostas_orgao.ler(conn, U)
    a, b = sorted(respostas_orgao.da_medicao(conn, mid)[0]["notas"], key=lambda x: x["nome"])
    assert (a["medicao_id"], a["motivo"], b["motivo"]) == (mid, respostas_orgao.CANCELADA, respostas_orgao.CANCELADA)
    assert a["documento_id"] is not None and b["documento_id"] is None
    assert notas.documentos_inativos(conn, mid) == {via, a["documento_id"]}
    assert all(i["situacao"] == "falta" for i in frc.situacao(conn, mid)["itens"])


def test_pdf_anexado_por_outra_leitura_no_meio_nao_vira_nao_casa(conn, integra, _texto, sim, monkeypatch):
    """Segunda revisao de 10/12/2026: duas leituras da mesma resposta. A primeira anexa a nota da consorciada entre a
    conferencia do conteudo e a decisao da segunda; para a segunda a nota ja' nao falta na FRC, e ela gravaria "nao
    casa" (sem documento) por cima de um PDF que esta' na medicao."""
    mid, _ = _duas_medicoes(conn, integra)
    _texto(_nota_beta(_saida_beta(conn, mid), 812))
    _resposta(sim, anexos=("NFS 812 BETA.pdf",))
    decidir = respostas_orgao._medicao_do_pdf

    def a_outra_leitura_chega_antes(c, ids, lida, total):
        notas.anexar_pdf(c, respostas_orgao._SISTEMA, mid, PDF + b"%resposta", "NFS 812 BETA.pdf", lida=lida)
        return decidir(c, ids, lida, total)
    monkeypatch.setattr(respostas_orgao, "_medicao_do_pdf", a_outra_leitura_chega_antes)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    (doc,) = conn.execute("SELECT id, medicao_id FROM medicao_documentos WHERE tipo_doc='nfs'").fetchall()
    assert (pdf["medicao_id"], pdf["documento_id"], pdf["motivo"]) == (mid, doc["id"], respostas_orgao.JA_ANEXADA)


# --- ate' quando se espera a resposta do faturamento -----------------------------------------------------------------

def _sem_leitura_do_espelho(conn, mid) -> bool:
    """Com a conta de quem mandou o espelho desativada: a medicao avisa que a resposta do faturamento nao entra?"""
    conn.execute("UPDATE usuarios SET ativo=0 WHERE id=1")
    conn.commit()
    try:
        return [p["de"] for p in respostas_orgao.sem_leitura(conn).get(mid, [])] == ["faturamento"]
    finally:
        conn.execute("UPDATE usuarios SET ativo=1 WHERE id=1")
        conn.commit()


def _duas_notas_da_lotufo(conn, mid, saidas, _texto, **troca):
    _cba_anexada(conn, mid, saidas, _texto)
    _texto(_nota_como(_vg(saidas, **troca), 3102))
    notas.anexar_pdf(conn, U, mid, PDF + b"%vg", "NFS 3102.pdf")


def test_resposta_ao_espelho_se_espera_ate_a_ultima_nota_a_da_consorciada_inclusive(conn, integra, _texto, sim):
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    assert _sem_leitura_do_espelho(conn, mid)
    _duas_notas_da_lotufo(conn, mid, saidas, _texto)
    assert notas.faltam(conn, mid) == 0 and frc.situacao(conn, mid)["completa"] is False
    assert _sem_leitura_do_espelho(conn, mid)               # a FRC ainda espera a nota da consorciada
    for i, s in enumerate([s for s in notas._espelho_vigente(conn, mid)["saidas"]
                           if s["natureza"] == "medicao" and s["emissor"] != notas.EMISSOR_LOTUFO]):
        assert s["emissor"] == "beta"
        _texto(_nota_beta(s, 812 + i))
        notas.anexar_pdf(conn, U, mid, PDF + b"%beta" + str(i).encode(), f"NFS {812 + i} BETA.pdf")
    assert frc.situacao(conn, mid)["frc"] is not None       # a ultima nota gerou a FRC: nada mais a esperar
    assert not _sem_leitura_do_espelho(conn, mid)


@pytest.mark.parametrize("a_mais, espera", [(0, False), (1, True)])
def test_resposta_ao_espelho_se_espera_quando_a_nota_tem_de_ser_reemitida(conn, integra, _texto, sim, monkeypatch,
                                                                          a_mais, espera):
    """Um centavo a mais no bruto: a nota nao segue, e o faturamento manda outra na mesma conversa."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    monkeypatch.setattr(respostas_orgao.frc, "falta_gerar", lambda c, m: False)
    _duas_notas_da_lotufo(conn, mid, saidas, _texto, valor=saidas[1]["valor"] + a_mais)
    assert notas.faltam(conn, mid) == 0 and _sem_leitura_do_espelho(conn, mid) is espera


def test_resposta_ao_espelho_nao_se_espera_depois_de_declarar_que_a_nota_nao_vem(conn, integra, _texto, sim, monkeypatch):
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    monkeypatch.setattr(respostas_orgao.frc, "falta_gerar", lambda c, m: False)
    _cba_anexada(conn, mid, saidas, _texto)
    assert _sem_leitura_do_espelho(conn, mid)
    notas.declarar_completa(conn, U, mid, "a nota que falta não vem")
    assert _estado(conn, mid) == "nota_emitida" and notas.faltam(conn, mid) == 1
    assert not _sem_leitura_do_espelho(conn, mid)


def test_resposta_ao_espelho_se_espera_de_novo_quando_a_nota_da_consorciada_e_cancelada(conn, integra, _texto, sim):
    """A FRC ja' estava gerada e nada mais se esperava. A impressao que chega diz que uma nota foi cancelada: a nova vem pela
    mesma conversa, e se ninguem a le, a medicao avisa ate' ela chegar."""
    from tests.test_frc import _cancelada, _danfse
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    _duas_notas_da_lotufo(conn, mid, saidas, _texto)
    das_betas = [("beta", 812 + i, s["municipio"], s["valor"], s["inss"], s["iss"], s["irrf"])
                 for i, s in enumerate(s for s in notas._espelho_vigente(conn, mid)["saidas"]
                                       if s["natureza"] == "medicao" and s["emissor"] == "beta")]
    for i, nota in enumerate(das_betas):
        _texto(_danfse(nota))
        notas.anexar_pdf(conn, U, mid, PDF + b"%beta" + str(i).encode(), f"NFS {nota[1]} BETA.pdf")
    assert frc.situacao(conn, mid)["frc"] is not None and not _sem_leitura_do_espelho(conn, mid)
    _texto(_cancelada(das_betas[0]))
    notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "NFS 812 cancelada.pdf")
    assert _estado(conn, mid) == "nota_emitida" and _sem_leitura_do_espelho(conn, mid)
    _texto(_danfse((das_betas[0][0], 900, *das_betas[0][2:])))
    notas.anexar_pdf(conn, U, mid, PDF + b"%nova", "NFS 900 BETA.pdf")
    assert not _sem_leitura_do_espelho(conn, mid)


# --- a nota de outra empresa na resposta (obra propria) --------------------------------------------------------------

@pytest.fixture
def propria(conn, usuario):
    """A obra propria do cadastro de exemplo, com o espelho da 27a medicao enviado ao faturamento."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 27, "2026-08", {"medicao": 71919072})
    mid = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid)
    return cid, mid


@pytest.mark.parametrize("emissor", [ficticios.ORGAO_C, ficticios.GUAXE], ids=["fora-do-cadastro", "consorciada"])
def test_obra_propria_nota_de_outra_empresa_fica_so_na_resposta(conn, propria, sim, monkeypatch, emissor):
    """O faturamento manda, junto com a nota da obra, a de um subempreiteiro "para controle": ela fica na resposta com o
    motivo e nao entra na medicao, no envio ao orgao nem na lista de notas a validar."""
    cid, mid = propria
    _envio_do_espelho(conn, mid)
    certa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    outra = _nota_como({"municipio": "Rondonópolis", "valor": 1234567, "iss": 0, "inss": 0, "irrf": 0}, 555).replace(
        CNPJ_PROPRIA, ficticios.mascara(emissor))
    textos = {PDF + b"%certa": certa, PDF + b"%outra": outra}
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: textos[pdf])
    _resposta(sim, anexos=("NF 3106.pdf", "NF 555.pdf"))
    (sim / "conversa-espelho-1" / "NF 3106.pdf").write_bytes(PDF + b"%certa")
    (sim / "conversa-espelho-1" / "NF 555.pdf").write_bytes(PDF + b"%outra")
    respostas_orgao.ler(conn, U)
    pdfs = {n["nome"]: (n["documento_id"] is not None, n["motivo"])
            for n in respostas_orgao.da_medicao(conn, mid)[0]["notas"]}
    assert pdfs == {"NF 3106.pdf": (True, None), "NF 555.pdf": (False, respostas_orgao.DE_OUTRA_EMPRESA)}
    assert notas.validar(conn, U, mid)["estado"] == "nota_emitida"
    pv = protocolo.previa_envio(conn, [notas_envio.iniciar(conn, 1, cid, [mid])])
    assert [(a["nome"], a["origem"]) for a in pv["anexos"]] == [("NF 3106.pdf", "nota")]
    respostas_orgao.ler(conn, U)            # a leitura seguinte nao a busca de novo
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                        (mid,)).fetchone()[0] == 1


def _anexos_da_propria(conn, cid, mid):
    pv = protocolo.previa_envio(conn, [notas_envio.iniciar(conn, 1, cid, [mid])])
    return [a["nome"] for a in pv["anexos"] if a["origem"] == "nota"]


def _resposta_com_a_de_outra(sim, monkeypatch, outra: str) -> dict:
    """A resposta com a nota da obra e a de outra empresa (o texto `outra`); devolve os textos por PDF."""
    textos = {PDF + b"%certa": _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis"), PDF + b"%outra": outra}
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: textos[pdf])
    _resposta(sim, anexos=("NF 3106.pdf", "NF 555.pdf"))
    (sim / "conversa-espelho-1" / "NF 3106.pdf").write_bytes(PDF + b"%certa")
    (sim / "conversa-espelho-1" / "NF 555.pdf").write_bytes(PDF + b"%outra")
    return textos


def _nota_de_outra() -> str:
    return _nota_como({"municipio": "Rondonópolis", "valor": 1234567, "iss": 0, "inss": 0, "irrf": 0}, 555).replace(
        CNPJ_PROPRIA, ficticios.mascara(ficticios.ORGAO_C))


def test_obra_propria_nota_de_outra_empresa_ja_guardada_nao_vai_ao_orgao(conn, propria, sim, monkeypatch):
    """A resposta lida antes de a regra existir guardou a nota de outra empresa na medicao: ela fica no historico e sai
    do envio."""
    cid, mid = propria
    _envio_do_espelho(conn, mid)
    _resposta_com_a_de_outra(sim, monkeypatch, _nota_de_outra())
    with monkeypatch.context() as antes:
        antes.setattr(respostas_orgao, "_de_outra_empresa", lambda *a: False)
        respostas_orgao.ler(conn, U)
    pdfs = {n["nome"]: (n["documento_id"] is not None, n["motivo"])
            for n in respostas_orgao.da_medicao(conn, mid)[0]["notas"]}
    assert pdfs["NF 555.pdf"] == (True, respostas_orgao.DE_OUTRA_EMPRESA)
    notas.validar(conn, U, mid)
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"]
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                        (mid,)).fetchone()[0] == 2


def test_nota_de_outra_empresa_que_ja_nao_vai_ao_orgao_nao_pede_para_ser_tirada(conn, propria, sim, monkeypatch):
    """O passo Notas lista, com "Tirar das notas", o PDF de empresa fora do contrato que iria ao orgao. O que a resposta do
    faturamento guardou nao vai, e listado ali parece que vai. O que a pessoa soltou por engano continua na lista."""
    _, mid = propria
    _envio_do_espelho(conn, mid)
    textos = _resposta_com_a_de_outra(sim, monkeypatch, _nota_de_outra())
    with monkeypatch.context() as antes:                    # a resposta lida antes de a regra existir
        antes.setattr(respostas_orgao, "_de_outra_empresa", lambda *a: False)
        respostas_orgao.ler(conn, U)
    assert notas.documentos_de_fora(conn, mid) == []
    textos[PDF + b"%solta"] = _nota_de_outra()
    notas.anexar_pdf(conn, U, mid, PDF + b"%solta", "NF 555 solta.pdf")
    assert [d["nome"] for d in notas.documentos_de_fora(conn, mid)] == ["NF 555 solta.pdf"]


def test_obra_propria_nota_de_outra_empresa_lida_depois_nao_vai_ao_orgao(conn, propria, sim, monkeypatch):
    """O leitor aprende o leiaute depois: a releitura descobre o emissor, e a nota de outra empresa continua fora."""
    cid, mid = propria
    _envio_do_espelho(conn, mid)
    textos = _resposta_com_a_de_outra(sim, monkeypatch, "NOTA FISCAL DE SERVIÇOS ELETRÔNICA\nleiaute novo")
    respostas_orgao.ler(conn, U)
    notas.validar(conn, U, mid)
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"]
    textos[PDF + b"%outra"] = _nota_de_outra()
    assert notas.reler_falhas(conn, U)["lidos"] == 1
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"]


def test_obra_propria_nota_arrastada_pela_pessoa_continua_no_envio(conn, propria, sim, monkeypatch):
    """O PDF que a pessoa anexou antes de a resposta chegar com ele e' escolha dela: continua como estava."""
    cid, mid = propria
    _envio_do_espelho(conn, mid)
    _resposta_com_a_de_outra(sim, monkeypatch, _nota_de_outra())
    notas.anexar_pdf(conn, U, mid, PDF + b"%outra", "NF 555.pdf")
    respostas_orgao.ler(conn, U)
    assert {n["nome"]: n["motivo"] for n in respostas_orgao.da_medicao(conn, mid)[0]["notas"]} \
        == {"NF 3106.pdf": None, "NF 555.pdf": respostas_orgao.JA_ANEXADA}
    notas.validar(conn, U, mid)
    assert sorted(_anexos_da_propria(conn, cid, mid)) == ["NF 3106.pdf", "NF 555.pdf"]


def _cancelada_no_portal(texto: str) -> str:
    assert texto.count("NFS-e gerada") == 1
    return texto.replace("NFS-e gerada", "NFS-e Cancelada por Substituição")


@pytest.mark.parametrize("como", ["solta", "pela-resposta"])
def test_impressao_cancelada_que_chega_noutra_medicao_tira_a_nota_do_envio_de_onde_ela_esta(  # noqa: F811
        conn, propria, usuario, sim, _texto, como):  # noqa: F811
    """A tela diz que a nota cancelada nao vai ao orgao: vale tambem quando a impressao cai na medicao seguinte, que ainda
    espera nota. Nada muda na que a recebeu, que continua esperando a dela."""
    cid, mid = propria
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    _texto(boa)
    nota_id = notas.anexar_pdf(conn, U, mid, PDF + b"%boa", "NF 3106.pdf")["nota_id"]
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"]
    eid = espelhos.gerar(conn, usuario, cid, 28, "2026-09", {"medicao": 50000003})
    seguinte = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, seguinte)
    _texto(_cancelada_no_portal(boa))
    if como == "solta":
        r = notas.anexar_no_par(conn, U, seguinte, PDF + b"%resposta", "NF 3106 cancelada.pdf")
        assert (r["medicao_id"], r["leitura"]["cancelada"], r["nota_id"]) == (seguinte, True, None)
    else:
        _envio_do_espelho(conn, seguinte)
        _resposta(sim, anexos=("NF 3106 cancelada.pdf",))
        respostas_orgao.ler(conn, U)
        assert [n["motivo"] for n in respostas_orgao.da_medicao(conn, seguinte)[0]["notas"]] == [respostas_orgao.CANCELADA]
    assert _anexos_da_propria(conn, cid, mid) == []
    assert (notas.faltam(conn, seguinte), _estado(conn, seguinte)) == (1, "espelho_enviado")
    # a nota continua ligada ate' o RM registrar o cancelamento, e a mesma nota de outra empresa nao e' esta
    assert [n["id"] for n in notas._alocadas(conn, mid)] == [nota_id]
    conn.execute("UPDATE medicao_documentos SET leitura=json_set(leitura, '$.prestador_cnpj', ?) WHERE medicao_id=? "
                 "AND nome='NF 3106 cancelada.pdf'", (ficticios.ORGAO_C, seguinte))
    conn.commit()
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"]


def test_cancelada_de_outra_medicao_com_o_mesmo_numero_e_outro_valor_e_outra_nota(conn, propria, usuario, _texto):
    """A prefeitura e o portal nacional numeram cada um as suas: o numero da nota cancelada num deles volta, um dia, noutra
    nota da mesma empresa, noutra medicao. O valor diz que nao e' a mesma, e a boa continua indo."""
    cid, mid = propria
    (saida,) = notas._espelho_vigente(conn, mid)["saidas"]
    _texto(_nota_como(saida, 3106))
    notas.anexar_pdf(conn, U, mid, PDF + b"%boa", "NF 3106.pdf")
    eid = espelhos.gerar(conn, usuario, cid, 28, "2026-09", {"medicao": 50000003})
    seguinte = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, seguinte)
    _texto(_cancelada_no_portal(_fixture("3106-mt402-danfse.txt").replace("719.190,72", "500.000,03")))
    r = notas.anexar_pdf(conn, U, seguinte, PDF + b"%cancelada", "3106 do portal, cancelada.pdf")
    assert (r["leitura"]["cancelada"], r["leitura"]["valor_centavos"]) == (True, 50000003)
    assert _anexos_da_propria(conn, cid, mid) == ["NF 3106.pdf"] and notas.canceladas_sem_a_nova(conn, mid) == []


def _item_das_notas(conn, mid) -> dict:
    (envio,) = [e for e in notas_envio.a_enviar(conn)["envios"] if mid in e["medicao_ids"]]
    return next(i for i in envio["itens"] if i["chave"] == "notas")


def _faltas_de_nota(conn, cid, mid) -> list[str]:
    pv = protocolo.previa_envio(conn, [notas_envio.iniciar(conn, 1, cid, [mid])])
    return [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == "sem_nota"]


@pytest.mark.parametrize("com_outra", [False, True], ids=["so-ela", "com-outra-nota"])
def test_nota_cancelada_pela_impressao_o_envio_diz_que_falta_a_nova(conn, propria, _texto, com_outra):
    """O RM ainda nao registrou o cancelamento e a nota segue ligada: o passo Envio pedia o PDF dela, que e' recusado, ou,
    com outra nota na medicao, nao dizia nada e o e-mail sairia com uma nota a menos."""
    cid, mid = propria
    esp = notas._espelho_vigente(conn, mid)
    (saida,) = esp["saidas"]
    if com_outra:
        segunda = {**saida, "chave": "segunda", "municipio": "Cuiabá", "valor": 1234567, "iss": 0, "inss": 0, "irrf": 0,
                   "liquido": 1234567}
        conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps([saida, segunda]), esp["id"]))
        conn.commit()
        _texto(_nota_como(segunda, 3107))
        notas.anexar_pdf(conn, U, mid, PDF + b"%segunda", "NF 3107.pdf")
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    _texto(boa)
    notas.anexar_pdf(conn, U, mid, PDF + b"%boa", "NF 3106.pdf")
    assert _estado(conn, mid) == "nota_emitida"
    assert (_item_das_notas(conn, mid)["sem_pdf"], _faltas_de_nota(conn, cid, mid)) == ([], [])
    _texto(_cancelada_no_portal(boa))
    notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "NF 3106 cancelada.pdf")
    item = _item_das_notas(conn, mid)
    assert item["estado"] == "falta" and item["sem_pdf"] == [
        {"natureza": "execucao", "medicao_id": mid, "numero": "3106", "valor_centavos": 71919072, "cancelada": True}]
    assert _faltas_de_nota(conn, cid, mid) == ["27ª Medição: a NF 3106 está cancelada e falta a nova"]
    # a nova chegou: ela trava ate' a antiga sair no RM (a nota a mais), e nao falta nenhuma
    _texto(boa.replace("NÚMERO DA NFS-E  3106", "NÚMERO DA NFS-E  3110"))
    notas.anexar_pdf(conn, U, mid, PDF + b"%nova", "NF 3110.pdf")
    assert (_item_das_notas(conn, mid)["sem_pdf"], _faltas_de_nota(conn, cid, mid)) == ([], [])


@pytest.mark.parametrize("falta_outra", [False, True], ids=["uma-nota", "duas-notas"])
def test_nota_nova_com_o_valor_certo_no_lugar_da_cancelada_nao_falta(conn, propria, _texto, falta_outra):
    """A nota saiu com o valor errado, por isso foi cancelada; a nova traz o do espelho e ocupa o lugar dela. A cancelada
    segue ligada ate' o RM, mas nao falta outra. A que falta por outro motivo continua sendo so' a que falta."""
    cid, mid = propria
    esp = notas._espelho_vigente(conn, mid)
    (saida,) = esp["saidas"]
    if falta_outra:
        segunda = {**saida, "chave": "segunda", "municipio": "Cuiabá", "valor": 1234567, "iss": 0, "inss": 0, "irrf": 0,
                   "liquido": 1234567}
        conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps([saida, segunda]), esp["id"]))
        conn.commit()
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    errada = boa.replace("719.190,72", "719.190,70")
    assert errada != boa
    _texto(errada)
    notas.anexar_pdf(conn, U, mid, PDF + b"%errada", "NF 3106.pdf")
    _texto(_cancelada_no_portal(errada))
    notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "NF 3106 cancelada.pdf")
    assert [n["numero_int"] for n in notas.canceladas_sem_a_nova(conn, mid)] == [3106]
    _texto(boa.replace("NÚMERO DA NFS-E  3106", "NÚMERO DA NFS-E  3110"))
    notas.anexar_pdf(conn, U, mid, PDF + b"%nova", "NF 3110.pdf")
    assert notas.canceladas_sem_a_nova(conn, mid) == []
    assert notas.faltam(conn, mid) == int(falta_outra)


def test_resposta_ao_espelho_se_espera_de_novo_quando_a_nota_da_empresa_e_cancelada(conn, propria, _texto):
    _, mid = propria
    _envio_do_espelho(conn, mid)
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    _texto(boa)
    notas.anexar_pdf(conn, U, mid, PDF + b"%boa", "NF 3106.pdf")
    assert _estado(conn, mid) == "nota_emitida" and not _sem_leitura_do_espelho(conn, mid)
    _texto(_cancelada_no_portal(boa))
    notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "NF 3106 cancelada.pdf")
    assert _estado(conn, mid) == "nota_emitida" and _sem_leitura_do_espelho(conn, mid)


def test_nota_nova_que_so_o_rm_trouxe_e_a_unica_que_pede_o_pdf(conn, propria, _texto):
    """O RM ja' tem a nova e ainda nao registrou o cancelamento da antiga: o passo Envio pede so' o PDF da nova. O da antiga
    seria recusado."""
    _, mid = propria
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    for texto, nome in ((boa, "NF 3106.pdf"), (_cancelada_no_portal(boa), "NF 3106 cancelada.pdf")):
        _texto(texto)
        notas.anexar_pdf(conn, U, mid, PDF + nome.encode(), nome)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (1, 7001, '000003110', 3110, '2026-09-20', 71919072, 'rm')").lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, None, nid, mid, "manual", None, "teste")
    assert _item_das_notas(conn, mid)["sem_pdf"] == [
        {"natureza": "execucao", "medicao_id": mid, "numero": "3110", "valor_centavos": 71919072}]


def test_nota_digitalizada_solta_de_novo_depois_de_cancelada_diz_que_ela_esta_cancelada(conn, propria, _texto):
    """O PDF digitalizado nao tem numero na leitura: a frase usa o que a pessoa digitou, em vez de erro do sistema."""
    _, mid = propria
    _texto("")
    doc = notas.anexar_pdf(conn, U, mid, PDF + b"%digitalizada", "3106 digitalizada.pdf")["documento_id"]
    notas.registrar_manual(conn, U, mid, doc, 3106, "2026-09-14", 71919072)
    _texto(_cancelada_no_portal(_fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")))
    notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "3106 cancelada.pdf")
    _texto("")
    with pytest.raises(ValueError, match="Nota fiscal 3106 está cancelada e não pode ser ligada a esta medição"):
        notas.anexar_pdf(conn, U, mid, PDF + b"%digitalizada", "3106 digitalizada.pdf")


def test_consorcio_nota_de_emissor_fora_do_cadastro_continua_anexada(conn, integra, _texto, sim):
    """Obra de consorcio (docs/adr/0017): enquanto falta nota esperada, a de CNPJ que o cadastro nao liga a' empresa pode
    ser a que falta, e continua na medicao."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    _texto(_nota_como(saidas[1], 3102).replace(CNPJ_PROPRIA, ficticios.mascara(ficticios.ORGAO_C)))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    (pdf,) = respostas_orgao.da_medicao(conn, mid)[0]["notas"]
    assert pdf["documento_id"] is not None and pdf["motivo"] == respostas_orgao.DE_OUTRA_EMPRESA


# --- a vez de quem age enquanto a nota espera o "Validar" -----------------------------------------------------------

HOJE = datetime.date(2026, 7, 14)        # terca-feira


def _da_vez(conn, mid, hoje=HOJE):
    """(passo, com quem, ato, parada desde) da medicao na Fila, na fila do quadro, no Mes e na pagina da medicao; a pagina
    do processo do SIGA ligado a ela diz os tres primeiros."""
    competencia = conn.execute("SELECT competencia FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
    por_vista = [fila_medicoes.lista(conn, hoje)["grupos"], fila_medicoes.fila(conn, hoje, competencia)["grupos"],
                 medicoes_mes.mes(conn, hoje, competencia)["grupos"]]
    linhas = [next(x for g in grupos for x in g["linhas"] if mid in (x["medicao_ids"] or [])) for grupos in por_vista]
    linhas += [x for x in api_inicio.andamento(linhas[0]["contrato_id"], None, None, conn) if x["id"] == mid]
    assert len(linhas) == 4
    # o "Anexar PDF da nota" da linha do faturamento parada e' so' da Fila e do Mes
    lidas = {(x["passo"]["nome"], x["com_quem"], x["acao"] if x["com_quem"] == "lotufo" else None, x["parada"]["desde"])
             for x in linhas}
    assert len(lidas) == 1, lidas       # as quatro telas dizem o mesmo
    lida = lidas.pop()
    obra = {r[0] for r in conn.execute("SELECT id FROM medicoes WHERE contrato_id=?", (linhas[0]["contrato_id"],))}
    todas = medicoes.voltas_de_passo(conn)
    assert medicoes.voltas_de_passo(conn, linhas[0]["contrato_id"]) == {i: v for i, v in todas.items() if i in obra}
    pid = conn.execute("INSERT INTO siga_processos (codigo, numero, medicao_id) SELECT 'P' || COUNT(*), 'PRO-' || COUNT(*), ? "
                       "FROM siga_processos", (mid,)).lastrowid
    conn.commit()
    (x,) = siga._medicoes_do_processo(conn, {"id": pid}, {})
    assert (x["passo_nome"], x["com_quem"], x["acao"]) == lida[:3]
    return lida


def test_nota_que_espera_o_validar_poe_a_medicao_com_a_lotufo(conn, integra, _texto, sim):
    """O espelho foi ao faturamento em 01/07 e as notas chegaram: falta o nosso "Validar", e nenhuma tela diz que a vez
    e' do faturamento. Conta do dia em que a nota chegou. Validada, segue para o Envio da nota."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-01")
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    # chegou as 01:00 UTC do dia 11: dia 10 em Cuiaba
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-11 01:00:00' WHERE nome='NFS 3102.pdf'")
    conn.commit()
    assert notas.faltam(conn, mid) == 0
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-10")
    notas.validar(conn, U, mid)
    assert _da_vez(conn, mid)[:3] == ("Envio da nota", "lotufo", "enviar_nota")


def test_nota_que_espera_o_validar_depois_da_nota_emitida_volta_ao_passo_notas(conn, integra, _texto, sim):
    """O RM fechou as notas e o PDF da resposta chegou depois: o envio esta' travado ate' o "Validar", e o ato das telas
    e' ele, no passo Notas, como na pagina da medicao."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    texto = _nota_como(saidas[1], 3102)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, origem) "
                       "VALUES (1, 7001, '000003102', 3102, ?, ?, 'rm')",
                       (leitura_nfse.ler(texto)["emissao"], saidas[1]["valor"])).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, None, nid, mid, "manual", None, "teste")
    assert _da_vez(conn, mid)[:3] == ("Envio da nota", "lotufo", "enviar_nota")
    _envio_do_espelho(conn, mid)
    _texto(texto)
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    assert _estado(conn, mid) == "nota_emitida"
    assert _da_vez(conn, mid)[:3] == ("Notas", "lotufo", "validar_nota")


def test_nota_que_chegou_so_do_reajuste_poe_as_duas_metades_com_a_lotufo(conn, par_integra, _texto, sim):
    """A medicao e o reajuste foram ao faturamento num espelho so' e chegou a nota de uma metade: o "Validar" espera na
    pagina do par, que e' uma so'. As duas metades dizem o mesmo que a linha da Fila, com a mesma data."""
    exe, reaj, _, s_reaj = par_integra
    _envio_do_espelho(conn, exe)
    conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) SELECT id, ? FROM envios", (reaj,))
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.commit()
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "faturamento", None, "2026-07-01")
    _texto(_nota_como(s_reaj[0], 4102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-10 14:00:00' WHERE nome='NFS 3102.pdf'")
    conn.commit()
    assert [len(notas.a_validar(conn, i)) for i in (exe, reaj)] == [0, 1]
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "lotufo", "validar_nota", "2026-07-10")
    cid = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (exe,)).fetchone()[0]
    assert [x["nota_a_validar"] for x in api_inicio.andamento(cid, None, None, conn)] == [True, True]
    # a consulta por estado diz o mesmo de cada metade
    assert {x["acao"] for x in api_inicio.andamento(cid, "espelho_enviado", None, conn)} == {"validar_nota"}
    # a metade com a nota ja' emitida acompanha a outra: o envio do par tambem espera o "Validar"
    conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-07-09' WHERE id IN (?, ?)", (exe, reaj))
    conn.commit()
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "lotufo", "validar_nota", "2026-07-10")


@pytest.mark.parametrize("caso", ["projeto", "boletim de uma so"])
def test_nota_de_uma_metade_vale_tambem_no_mes_que_mostra_as_duas_em_linhas_separadas(conn, par_integra, _texto, sim, caso):
    """O Mes poe em duas linhas o projeto e o reajuste dele e, com as notas emitidas, a medicao com boletim registrado e
    o reajuste sem. A nota que chegou so' de um dos dois espera o "Validar" nas duas linhas, como na Fila e na pagina;
    validada, nao segura nenhuma."""
    exe, reaj, _, s_reaj = par_integra
    if caso == "projeto":
        conn.execute("UPDATE medicoes SET tipo='projeto' WHERE id=?", (exe,))
    else:
        conn.execute("UPDATE medicoes SET valor_atestado_centavos=1000000007, atestado_em='2026-06-05', "
                     "planilha_enviada_em='2026-06-02' WHERE id=?", (exe,))
    _envio_do_espelho(conn, exe)
    conn.execute("INSERT INTO envio_medicoes (envio_id, medicao_id) SELECT id, ? FROM envios", (reaj,))
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.commit()

    def linhas_no_mes():
        return sorted(x["medicao_ids"] for g in medicoes_mes.mes(conn, HOJE, "2026-06")["grupos"] for x in g["linhas"]
                      if x["medicao_ids"])
    if caso == "projeto":
        assert linhas_no_mes() == [[exe], [reaj]]
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "faturamento", None, "2026-07-01")
    _texto(_nota_como(s_reaj[0], 4102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-10 14:00:00' WHERE nome='NFS 3102.pdf'")
    conn.commit()
    assert [len(notas.a_validar(conn, i)) for i in (exe, reaj)] == [0, 1]
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "lotufo", "validar_nota", "2026-07-10")
    # as duas ja' emitidas (o RM fechou): nenhuma das linhas oferece "Enviar a nota" antes do "Validar"
    conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-07-09' WHERE id IN (?, ?)", (exe, reaj))
    conn.commit()
    assert linhas_no_mes() == [[exe], [reaj]]
    assert _da_vez(conn, exe) == _da_vez(conn, reaj) == ("Notas", "lotufo", "validar_nota", "2026-07-10")
    conn.execute("UPDATE notas_fiscais SET validada_em='2026-07-13 12:00:00' WHERE documento_id IS NOT NULL")
    conn.commit()
    assert notas.a_validar(conn, reaj) == []
    assert _da_vez(conn, exe)[:3] == _da_vez(conn, reaj)[:3] == ("Envio da nota", "lotufo", "enviar_nota")


def _chegou(conn, nome, quando):
    """A nota da resposta chegou ao Outlook e foi lida em `quando`."""
    conn.execute("UPDATE medicao_documentos SET criado_em=? WHERE nome LIKE ?", (quando, nome))
    conn.execute("UPDATE medicao_respostas_orgao SET recebida_em=? WHERE id IN (SELECT rn.resposta_id FROM "
                 "medicao_resposta_notas rn JOIN medicao_documentos d ON d.id=rn.documento_id WHERE d.nome LIKE ?)", (quando, nome))


def _nossa(conn, sim, nome, quando):
    """Quem mandou o espelho escreve na conversa dele, pelo Outlook, e o sistema le a caixa."""
    pasta = sim / "conversa-espelho-1"
    pasta.mkdir(parents=True, exist_ok=True)
    (pasta / f"{nome}.json").write_text(json.dumps({
        "de": "u@l.com", "nome": "Engenharia", "recebida_em": quando, "assunto": "RES: espelho", "texto": "Mensagem.",
        "anexos": []}), encoding="utf-8")
    respostas_orgao.ler(conn, U)


def _chega(conn, sim, _texto, texto, numero, nome, dia, hora="14"):
    """A nota chega pela resposta na `hora` cheia (UTC) do `dia`; o sistema a le dez minutos depois."""
    _texto(texto)
    _resposta(sim, anexos=(f"NFS {numero}.pdf",), conteudo=PDF + nome.encode(), nome=nome)
    arq = sim / "conversa-espelho-1" / f"{nome}.json"
    arq.write_text(arq.read_text(encoding="utf-8").replace("2026-07-02T14:00", f"{dia}T{hora}:00"), encoding="utf-8")
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em=? WHERE nome=?", (f"{dia} {hora}:10:00", f"NFS {numero}.pdf"))
    conn.commit()


@pytest.mark.parametrize("saida", ["reenvio", "por fora em outro dia", "versao nova por fora no mesmo dia"])
def test_nota_que_nao_se_valida_volta_ao_faturamento_quando_o_espelho_sai_de_novo(conn, integra, _texto, sim, saida):
    """Uma das notas chegou com o valor errado (grupo 3) e o "Validar" recusa todas: a vez e' da Lotufo, do dia em que
    chegaram, ate' pedir outra. Com o espelho mandado de novo ao faturamento, quem age e' ele, desde o novo envio, ate'
    chegar outra nota. Sem nota errada, as que chegaram seguem com a Lotufo mesmo com o espelho mandado de novo."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    _texto(_nota_como(saidas[0], 2224))
    _resposta(sim, anexos=("NFS 2224.pdf",), nome="001")
    respostas_orgao.ler(conn, U)
    _texto(_nota_como(saidas[1], 3102))
    _resposta(sim, conteudo=PDF + b"%outra", nome="002")
    respostas_orgao.ler(conn, U)
    _chegou(conn, "NFS%", "2026-07-06 14:00:00")
    errada, certo = conn.execute("SELECT n.id, n.valor_pdf_centavos FROM notas_fiscais n JOIN medicao_documentos d "
                                 "ON d.id=n.documento_id WHERE d.nome='NFS 3102.pdf'").fetchone()
    conn.execute("UPDATE notas_fiscais SET valor_pdf_centavos=valor_pdf_centavos+900 WHERE id=?", (errada,))
    conn.commit()
    assert sorted(x["grupo"] for x in notas.a_validar(conn, mid)) == [1, 3]
    with pytest.raises(notas.NaoSegue):
        notas.validar(conn, U, mid)
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-06")
    desde = "2026-07-06" if saida == "versao nova por fora no mesmo dia" else "2026-07-08"
    if saida == "reenvio":
        eid = _envio_do_espelho(conn, mid)
        conn.execute("UPDATE envios SET enviado_em='2026-07-08 14:00:00' WHERE id=?", (eid,))
    else:
        conn.execute("UPDATE espelhos SET criado_em=?, envio_externo_em=?, envio_externo_registrado_em='2026-07-08 14:00:00', "
                     "envio_externo_por=1 WHERE situacao='vigente'",
                     ("2026-07-06 18:00:00" if desde == "2026-07-06" else "2026-07-01 13:00:00", desde))
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, desde)
    # chegou outra nota: a vez volta, do dia dela, ainda que a errada continue na medicao
    _chegou(conn, "NFS 2224.pdf", "2026-07-09 14:00:00")
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-09")
    _chegou(conn, "NFS 2224.pdf", "2026-07-06 14:00:00")
    conn.execute("UPDATE notas_fiscais SET valor_pdf_centavos=? WHERE id=?", (certo, errada))
    conn.commit()
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [1, 1]
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-06")


def test_nota_que_nao_se_valida_volta_ao_faturamento_quando_quem_enviou_o_espelho_responde_pelo_outlook(
        conn, integra, _texto, sim):
    """A nota chegou com o valor errado e quem mandou o espelho pediu outra na propria conversa, pelo Outlook: a vez e' do
    faturamento, desde o ultimo espelho enviado, ate' chegar outra nota. A mensagem anterior a' nota nao a pede de novo."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.commit()

    _nossa(conn, sim, "000", "2026-07-02T13:00:00Z")
    _texto(_nota_como(_vg(saidas, valor=saidas[1]["valor"] + 900), 3102))
    _resposta(sim)                           # chegou ao Outlook as 14:00 UTC; o sistema leu dez minutos depois
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-02 14:10:00' WHERE nome='NFS 3102.pdf'")
    conn.commit()
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [3]
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-02")
    # a resposta saiu antes de o sistema ler a nota: vale a hora em que ela chegou, e nao a da leitura
    _nossa(conn, sim, "002", "2026-07-02T14:05:00Z")
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-01")
    # a copia em Enviados de um e-mail do proprio sistema nao e' pedido de outra nota
    (mensagem,) = conn.execute("SELECT mensagem_id FROM medicao_mensagens_proprias WHERE enviada_em='2026-07-02 14:05:00'").fetchone()
    conn.execute("UPDATE envios SET mensagem_id=?", (mensagem,))
    conn.commit()
    assert _da_vez(conn, mid)[:3] == ("Notas", "lotufo", "validar_nota")
    conn.execute("UPDATE envios SET mensagem_id=NULL")
    conn.commit()
    # chegou outra nota: a vez volta, do dia dela, ainda que a errada continue na medicao
    _texto(_nota_como(saidas[1], 3103))
    _resposta(sim, anexos=("NFS 3103.pdf",), conteudo=PDF + b"%outra", nome="003")
    arq = sim / "conversa-espelho-1" / "003.json"
    arq.write_text(arq.read_text(encoding="utf-8").replace("2026-07-02T14:00", "2026-07-03T14:00"), encoding="utf-8")
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-03 14:10:00' WHERE nome='NFS 3103.pdf'")
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-03")
    # a certa chegou: a mensagem seguinte nao pede outra (pode ser o agradecimento), ainda que a errada espere o cancelamento no RM
    assert sorted((x["numero"], x["grupo"], [d["campo"] for d in x["diferencas"]]) for x in notas.a_validar(conn, mid)) == [
        (3102, 3, ["sem_saida"]), (3103, 1, [])]
    _nossa(conn, sim, "004", "2026-07-03T15:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-03")


@pytest.mark.parametrize("segunda", ["certa", "errada de novo"])
@pytest.mark.parametrize("outra_chegou", [True, False], ids=["a outra ja chegou", "falta a outra"])
@pytest.mark.parametrize("erro", ["valor", "municipio", "municipio da outra saida", "tomador"])
def test_mensagem_depois_da_nota_certa_nao_pede_outra_qualquer_que_seja_o_erro_da_primeira(
        conn, integra, _texto, sim, erro, outra_chegou, segunda):
    """O espelho pede duas notas. Uma delas chegou errada, outra foi pedida pelo Outlook e chegou. Se a segunda esta'
    certa, a mensagem seguinte pode ser um agradecimento: a vez continua da Lotufo, mesmo com a errada ainda na medicao
    (a do municipio ou do tomador errado segue no lugar da certa ate' o RM a cancelar) e mesmo com a nota do outro municipio
    por chegar. Se a segunda veio com o mesmo erro, a mensagem pede outra de novo."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    errada = _vg(saidas, **{"valor": {"valor": saidas[1]["valor"] + 900}, "municipio": {"municipio": "Sinop"},
                            "municipio da outra saida": {"municipio": saidas[0]["municipio"]}, "tomador": {}}[erro])

    def chega_errada(numero, nome, dia):
        texto = _tomador_errado(errada, numero) if erro == "tomador" else _nota_como(errada, numero)
        _chega(conn, sim, _texto, texto, numero, nome, dia)

    if outra_chegou:
        _chega(conn, sim, _texto, _nota_como(saidas[0], 2224), 2224, "001", "2026-07-06")
    chega_errada(3102, "002", "2026-07-06")
    _nossa(conn, sim, "0025", "2026-07-08T14:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-01")
    if segunda == "certa":
        _chega(conn, sim, _texto, _nota_como(saidas[1], 3103), 3103, "003", "2026-07-15")
    else:
        chega_errada(3103, "003", "2026-07-15")
    com_a_lotufo = ("Notas", "lotufo", "validar_nota", "2026-07-15")
    assert _da_vez(conn, mid) == com_a_lotufo
    _nossa(conn, sim, "0035", "2026-07-15T15:00:00Z")
    assert _da_vez(conn, mid) == (com_a_lotufo if segunda == "certa" else ("Notas", "faturamento", None, "2026-07-01"))


@pytest.mark.parametrize("ordem", ["a certa antes", "a certa depois, sem ninguem pedir", "as duas na mesma hora"])
def test_nota_com_o_valor_da_outra_saida_pede_outra_pelo_outlook(conn, integra, _texto, sim, ordem):
    """O espelho pede duas notas. A de um municipio chegou certa e a do outro veio com o valor dela: o municipio diz qual
    das duas esta' errada. A mensagem de quem mandou o espelho pede outra, em qualquer ordem de chegada, e a certa que ja'
    estava ali nao a dispensa. Chegada a que faltava, a mensagem seguinte nao pede mais."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    certa = (_nota_como(saidas[0], 2224), 2224)
    errada = (_nota_como(_vg(saidas, valor=saidas[0]["valor"]), 3102), 3102)
    primeira, segunda = (errada, certa) if ordem.startswith("a certa depois") else (certa, errada)
    _chega(conn, sim, _texto, *primeira, "001", "2026-07-06", "14" if ordem == "as duas na mesma hora" else "13")
    _chega(conn, sim, _texto, *segunda, "002", "2026-07-06")
    com_a_lotufo = ("Notas", "lotufo", "validar_nota")
    assert _da_vez(conn, mid) == (*com_a_lotufo, "2026-07-06")
    _nossa(conn, sim, "0025", "2026-07-08T14:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-01")
    _chega(conn, sim, _texto, _nota_como(saidas[1], 3103), 3103, "003", "2026-07-15")
    assert _da_vez(conn, mid) == (*com_a_lotufo, "2026-07-15")
    _nossa(conn, sim, "0035", "2026-07-15T15:00:00Z")
    assert _da_vez(conn, mid) == (*com_a_lotufo, "2026-07-15")


def test_saidas_de_mesmo_valor_a_nota_certa_de_uma_nao_responde_pelo_pedido_da_outra(conn, integra, _texto, sim):
    """As duas saidas do espelho tem o mesmo valor. A nota de um municipio chegou certa e a do outro com o municipio errado:
    a mensagem pede outra, e a certa que ja' estava ali nao a dispensa. Chegada a certa, a mensagem seguinte nao pede mais."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    valores = {c: saidas[0][c] for c in ("valor", "iss", "inss", "irrf", "ibs", "cbs", "liquido")}
    do_espelho = json.loads(conn.execute("SELECT saidas FROM espelhos WHERE situacao='vigente'").fetchone()[0])
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00', saidas=? WHERE situacao='vigente'",
                 (json.dumps([{**s, **valores} if s["chave"] == saidas[1]["chave"] else s for s in do_espelho]),))
    conn.commit()
    vg = _vg(saidas, **valores)
    _chega(conn, sim, _texto, _nota_como(saidas[0], 2224), 2224, "001", "2026-07-06")
    _chega(conn, sim, _texto, _nota_como({**vg, "municipio": "Sinop"}, 3102), 3102, "002", "2026-07-06")
    assert [(x["numero"], x["grupo"]) for x in notas.a_validar(conn, mid)] == [(2224, 1), (3102, 3)]
    _nossa(conn, sim, "0025", "2026-07-08T14:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-01")
    _chega(conn, sim, _texto, _nota_como(vg, 3103), 3103, "003", "2026-07-15")
    _nossa(conn, sim, "0035", "2026-07-15T15:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-15")


def test_nota_de_imposto_diferente_volta_ao_faturamento_so_quando_o_espelho_sai_de_novo(conn, integra, _texto, sim):
    """Uma das notas chegou com o ISS a mais (grupo 2): ela se valida com a confirmacao, e a vez e' da Lotufo. A mensagem
    pelo Outlook pode ser um "obrigada" e nao muda nada; o espelho mandado de novo pede outra, e a vez e' do faturamento,
    desde o novo envio, ate' chegar outra nota. A nota certa que chegou junto nao segura: o "Validar" e' das duas."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    _texto(_nota_como(saidas[0], 2224))
    _resposta(sim, anexos=("NFS 2224.pdf",), nome="001")
    respostas_orgao.ler(conn, U)
    vg = saidas[1]
    _texto(_nota_como(vg, 3102).replace("Vl. ISSQN: R$" + espelho._fmt(vg["iss"]),
                                        "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 201)))
    _resposta(sim, conteudo=PDF + b"%outra", nome="002")
    respostas_orgao.ler(conn, U)
    _chegou(conn, "NFS%", "2026-07-06 14:00:00")
    conn.commit()
    assert sorted(x["grupo"] for x in notas.a_validar(conn, mid)) == [1, 2]
    (sim / "conversa-espelho-1" / "003.json").write_text(json.dumps({
        "de": "u@l.com", "nome": "Engenharia", "recebida_em": "2026-07-07T14:00:00Z", "assunto": "RES: espelho",
        "texto": "Mensagem.", "anexos": []}), encoding="utf-8")
    respostas_orgao.ler(conn, U)
    assert conn.execute("SELECT COUNT(*) FROM medicao_mensagens_proprias").fetchone()[0] == 1
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-06")
    eid = _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-08 14:00:00' WHERE id=?", (eid,))
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-08")
    _chegou(conn, "NFS 3102.pdf", "2026-07-09 14:00:00")
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-09")


@pytest.mark.parametrize("como", ["solta", "pela-resposta"])
def test_nota_por_validar_que_a_impressao_mostra_cancelada_espera_a_nova_com_o_faturamento(conn, propria, sim, _texto, como):
    """A nota esperava o "Validar" quando chegou a impressao que a mostra cancelada: ela nao vai ao orgao, e quem emite a nova
    e' o faturamento, em todas as telas. A nova devolve a vez a' Lotufo, do dia em que chegou, e trava ate' a cancelada sair
    no RM."""
    cid, mid = propria
    hoje = datetime.date(2026, 9, 25)

    def chegou_em(nome, dia):
        _chegou(conn, nome, f"{dia} 14:00:00")
        conn.commit()

    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-09-10 14:00:00'")
    conn.commit()
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    _texto(boa)
    _resposta(sim, anexos=("NF 3106.pdf",), nome="001")
    respostas_orgao.ler(conn, U)
    chegou_em("NF 3106.pdf", "2026-09-14")
    assert _da_vez(conn, mid, hoje) == ("Notas", "lotufo", "validar_nota", "2026-09-14")
    _texto(_cancelada_no_portal(boa))
    if como == "solta":
        notas.anexar_pdf(conn, U, mid, PDF + b"%cancelada", "NF 3106 cancelada.pdf")
    else:
        _resposta(sim, anexos=("NF 3106 cancelada.pdf",), conteudo=PDF + b"%cancelada", nome="002")
        respostas_orgao.ler(conn, U)
    chegou_em("NF 3106 cancelada.pdf", "2026-09-16")
    assert _da_vez(conn, mid, hoje) == ("Notas", "faturamento", None, "2026-09-10")
    (lida,) = api_notas.listar(mid, None, conn)["notas"]
    assert (lida["numero"], lida["cancelada"], lida["falta_a_nova"]) == ("3106", True, True)
    with pytest.raises(ValueError, match="Nenhuma nota esperando validação"):
        notas.validar(conn, U, mid)
    assert _estado(conn, mid) == "espelho_enviado"
    # a nova chegou: as duas para uma saida travam, e a vez conta do dia dela
    _texto(boa.replace("NÚMERO DA NFS-E  3106", "NÚMERO DA NFS-E  3110"))
    _resposta(sim, anexos=("NF 3110.pdf",), conteudo=PDF + b"%nova", nome="003")
    respostas_orgao.ler(conn, U)
    chegou_em("NF 3110.pdf", "2026-09-18")
    assert _da_vez(conn, mid, hoje) == ("Notas", "lotufo", "validar_nota", "2026-09-18")
    assert {x["numero"]: (x["cancelada"], x["falta_a_nova"]) for x in api_notas.listar(mid, None, conn)["notas"]} == {
        "3106": (True, False), "3110": (False, False)}
    with pytest.raises(notas.NaoSegue):
        notas.validar(conn, U, mid)
    # o RM registrou o cancelamento
    nid = conn.execute("SELECT id FROM notas_fiscais WHERE numero_int=3106").fetchone()[0]
    with db.mutacao(conn):
        conn.execute("UPDATE notas_fiscais SET situacao='cancelada' WHERE id=?", (nid,))
        sincronizacao_rm._desfazer_alocacoes_de_nf_cancelada(conn, nid, "3106")
    assert _da_vez(conn, mid, hoje) == ("Notas", "lotufo", "validar_nota", "2026-09-18")
    assert notas.validar(conn, U, mid)["estado"] == "nota_emitida"


def test_passo_notas_nao_fecha_com_uma_nota_cancelada_no_lugar_da_que_falta(conn, propria, _texto):
    """De duas notas, a primeira foi cancelada pela impressao antes de a segunda chegar: a segunda nao fecha o passo, porque a
    medicao iria ao envio com uma nota a menos. Quem segue sem a nova declara as notas completas, com a justificativa."""
    _, mid = propria
    esp = notas._espelho_vigente(conn, mid)
    (saida,) = esp["saidas"]
    segunda = {**saida, "chave": "segunda", "municipio": "Cuiabá", "valor": 1234567, "iss": 0, "inss": 0, "irrf": 0,
               "liquido": 1234567}
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps([saida, segunda]), esp["id"]))
    conn.commit()
    boa = _fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis")
    for texto, nome in ((boa, "NF 3106.pdf"), (_cancelada_no_portal(boa), "NF 3106 cancelada.pdf"),
                        (_nota_como(segunda, 3107), "NF 3107.pdf")):
        _texto(texto)
        notas.anexar_pdf(conn, U, mid, PDF + nome.encode(), nome)
    assert (_estado(conn, mid), notas.faltam(conn, mid), notas.a_validar(conn, mid)) == ("espelho_enviado", 0, [])
    assert [n["numero_int"] for n in notas.canceladas_sem_a_nova(conn, mid)] == [3106]
    notas.declarar_completa(conn, U, mid, "a nova sai no mês que vem")
    assert _estado(conn, mid) == "nota_emitida"


@pytest.mark.parametrize("pedido", ["espelho", "outlook"])
def test_nota_errada_cancelada_no_rm_nao_leva_a_contagem_para_antes_do_pedido_de_outra(conn, integra, _texto, sim, pedido):
    """Chegaram uma nota certa e uma errada, outra foi pedida (com o espelho mandado de novo ou pelo Outlook) e chegou: a vez
    conta dela. Quando o RM cancela a errada, a contagem continua dali, e nao volta para o dia da primeira."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()

    _chega(conn, sim, _texto, _nota_como(saidas[0], 2224), 2224, "001", "2026-07-06")
    _chega(conn, sim, _texto, _nota_como(_vg(saidas, valor=saidas[1]["valor"] + 900), 3102), 3102, "002", "2026-07-06")
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-06")
    if pedido == "espelho":
        eid = _envio_do_espelho(conn, mid)
        conn.execute("UPDATE envios SET enviado_em='2026-07-08 14:00:00' WHERE id=?", (eid,))
        conn.commit()
    else:
        _nossa(conn, sim, "0025", "2026-07-08T14:00:00Z")
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-08" if pedido == "espelho" else "2026-07-01")
    _chega(conn, sim, _texto, _nota_como(saidas[1], 3103), 3103, "003", "2026-07-15")
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-15")
    conn.execute("UPDATE notas_fiscais SET situacao='cancelada' WHERE documento_id=(SELECT id FROM medicao_documentos "
                 "WHERE nome='NFS 3102.pdf')")
    conn.commit()
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [1, 1]
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-15")


def test_espelho_mandado_de_novo_para_cobrar_a_segunda_nota_nao_recomeca_a_contagem(conn, integra, _texto, sim):
    """So' notas certas. A primeira espera o "Validar" desde que chegou; o espelho mandado de novo cobra a que falta, e a vez
    nunca saiu da Lotufo: chegada a segunda, a contagem segue do dia da primeira."""
    _, mid, saidas = integra
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    da_primeira = ("Notas", "lotufo", "validar_nota", "2026-07-06")
    _chega(conn, sim, _texto, _nota_como(saidas[0], 2224), 2224, "001", "2026-07-06")
    eid = _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-08 14:00:00' WHERE id=?", (eid,))
    conn.commit()
    assert _da_vez(conn, mid) == da_primeira
    _chega(conn, sim, _texto, _nota_como(saidas[1], 3103), 3103, "002", "2026-07-15")
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [1, 1]
    assert _da_vez(conn, mid) == da_primeira


def test_espelho_mandado_de_novo_antes_de_o_sistema_ler_a_nota_errada_pede_outra(conn, integra, _texto, sim):
    """A nota errada chegou ao Outlook as 14:00 e quem a viu ali mandou o espelho de novo as 14:03; o sistema so' leu a
    caixa as 14:10. O reenvio pede outra nota: vale a hora em que ela chegou, e nao a da leitura."""
    _, mid, saidas = integra
    _cba_anexada(conn, mid, saidas, _texto)
    _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-01 14:00:00'")
    conn.execute("UPDATE espelhos SET criado_em='2026-07-01 13:00:00'")
    conn.commit()
    _texto(_nota_como(_vg(saidas, valor=saidas[1]["valor"] + 900), 3102))
    _resposta(sim)
    respostas_orgao.ler(conn, U)
    conn.execute("UPDATE medicao_documentos SET criado_em='2026-07-02 14:10:00' WHERE nome='NFS 3102.pdf'")
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "lotufo", "validar_nota", "2026-07-02")
    eid = _envio_do_espelho(conn, mid)
    conn.execute("UPDATE envios SET enviado_em='2026-07-02 14:03:00' WHERE id=?", (eid,))
    conn.commit()
    assert _da_vez(conn, mid) == ("Notas", "faturamento", None, "2026-07-02")

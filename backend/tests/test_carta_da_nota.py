"""Carta das notas (issue #956, parte B; P20 e P39 da issue #950): a carta do envio da nota (MTPAR, SES e prefeituras)
sai com a ancora da diretoria, o assinado volta do DocuSign e e' conferido em segundo plano, com o resultado gravado
(selos Conferindo, Conferida, Divergente e Nao conferida, e "Tentar novamente" so' na que nao terminou); o envio nao
espera a conferencia. Na MTPAR a carta e' uma por NF: com duas notas, carta 1 + NF 1, carta 2 + NF 2 e as certidoes no
fim, no mesmo e-mail, com os numeros em sequencia."""
import json

import pytest

from app import arquivos, assinatura, conferencia_cartas, db, notas_envio, \
    protocolo
from tests.test_protocolo import ANCORA, _assinar, _gravar, _montado, _pdf, _textos, cenario  # noqa: F401

pytestmark = pytest.mark.pdf

OFICIO_2 = "CT-302-LT-2026"


def _pendencias(c, pid, codigos):
    return [x for x in protocolo.detalhe(c, pid)["pendencias"] if x["codigo"] in codigos]


def _segunda_nf(c, mid, numero="9101"):
    """Uma segunda nota fiscal na medicao (numero inventado)."""
    rel, sha = _gravar("notas", _pdf(f"NFS-e {numero}"))
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, "
              "tamanho) VALUES (?,?,?,?,?,?,?,?,?)",
              (mid, "operacao", "nfs", f"NFS-e {numero}.pdf", numero, f"pdf:{sha}", rel, sha, 10))
    c.commit()


def _nf_de(c, mid) -> str:
    return c.execute("SELECT numero_nf FROM medicao_documentos WHERE medicao_id=? ORDER BY id LIMIT 1",
                     (mid,)).fetchone()[0]


# --- a ancora --------------------------------------------------------------------------------------

def test_carta_do_pacote_sai_com_a_ancora_da_diretoria(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    pdf = _montado(c, ids, pid)
    ancoras = [a for a, _ in assinatura._paginas_pdfium(pdf, ANCORA)]
    assert ancoras[0] == 1 and sum(ancoras) == 1              # so' a carta; a nota e as certidoes nao se assinam
    assert json.loads(protocolo._linha(c, pid)["montado_oficios"]) == [{"numero_oficio": "CT-301-LT-2026", "nf": None}]


# --- conferencia em segundo plano ------------------------------------------------------------------

def test_conferencia_roda_em_segundo_plano_e_o_envio_nao_espera(cenario, monkeypatch):
    c, ids = cenario
    rodadas = []
    monkeypatch.setattr(conferencia_cartas, "_em_segundo_plano", lambda *a: rodadas.append(a))
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    assert d["situacao"] == "assinado" and d["conferencia"] == {"situacao": "conferindo"}       # selo "Conferindo"
    assert rodadas and rodadas[0][2] is conferencia_cartas.PROTOCOLO
    pend = _pendencias(c, pid, ("carta_conferindo",))
    assert [x["mensagem"] for x in pend] == ["A conferência da assinatura ainda está rodando"]
    # o envio nao espera: a janela lista a conferencia que roda e "Confirmar" envia
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["bloqueio"] is None
    eid = protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                           confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert eid and protocolo._linha(c, pid)["situacao"] == "enviado"


def test_conferida_e_divergente_ficam_gravadas_e_vao_para_a_janela(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    montado = _montado(c, ids, pid)
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado))
    assert d["conferencia"]["situacao"] == "terminou" and d["conferencia"]["ok"]                 # "Conferida"
    assert not _pendencias(c, pid, ("conferencia", "carta_conferindo", "carta_sem_conferencia"))
    # a carta sem a assinatura na ancora: "Divergente", e a janela de confirmacao a lista
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado, sem_assinatura=(1,)))
    assert d["conferencia"]["situacao"] == "terminou" and not d["conferencia"]["ok"]
    assert [a["codigo"] for a in d["conferencia"]["avisos"]] == ["ancora_sem_assinatura"]
    # gravado no servidor: outra conexao (outra sessao) le o mesmo na janela do envio da nota
    outra = db.get_conn()
    try:
        det = notas_envio.detalhe_envio(outra, pid)
    finally:
        outra.close()
    assert det["carta"]["conferencia"]["ok"] is False
    assert {"codigo": "conferencia", "mensagem": "Página(s) 1 sem a assinatura na âncora da diretoria."} \
        in det["pendencias_itens"]
    acoes = [r[0] for r in c.execute("SELECT acao FROM audit_log WHERE entidade='protocolo' AND entidade_id=? "
                                     "ORDER BY id", (str(pid),))]
    assert acoes.count("protocolo.carta_conferida") == 2


def test_tentar_novamente_so_na_que_nao_terminou(cenario, monkeypatch):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    with pytest.raises(ValueError, match="já terminou"):
        protocolo.conferir_de_novo(c, ids["uid"], pid)
    # a rodada de um processo que ja' morreu (o servidor reiniciou no meio): "Nao conferida"
    c.execute("UPDATE protocolos SET conferencia=? WHERE id=?", (json.dumps(
        {"situacao": "conferindo", "rodada": "x", "processo": "outro", "usuario": ids["uid"],
         "inicio": "2026-09-16T10:00:00+00:00"}), pid))
    c.commit()
    assert protocolo.detalhe(c, pid)["conferencia"]["situacao"] == "nao_terminou"
    assert [x["mensagem"] for x in _pendencias(c, pid, ("carta_sem_conferencia",))] == \
        ["A conferência da assinatura não terminou"]
    d = protocolo.conferir_de_novo(c, ids["uid"], pid)
    assert d["conferencia"]["situacao"] == "terminou" and d["conferencia"]["ok"]


def test_pacote_montado_antes_da_ancora_confere_sem_ela(cenario):
    """Montado antes da migracao 116 (`montado_oficios` nulo): sem a ancora no PDF, a conferencia segue como antes
    (paginas e carimbo), sem acusar a ancora que o pacote nao tem."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    montado = _montado(c, ids, pid)
    c.execute("UPDATE protocolos SET montado_oficios=NULL WHERE id=?", (pid,)); c.commit()
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado, sem_assinatura=(1,)))
    assert d["conferencia"]["ok"]


# --- carta por NF na MTPAR -------------------------------------------------------------------------

def test_mtpar_com_duas_nfs_tem_uma_carta_por_nf_em_sequencia_e_na_ordem(cenario):
    c, ids = cenario
    mid = ids["mtpar_exec"]
    primeira = _nf_de(c, mid)
    _segunda_nf(c, mid)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [mid], "301")
    r = protocolo.montar(c, ids["uid"], pid)
    t = _textos(r["arquivo"])
    # carta 1 + NF 1, carta 2 + NF 2 e as certidoes no fim
    assert "CT/301/LT/2026" in t[0] and f"NF nº {primeira}" in t[0] and "9101" not in t[0]
    assert f"NFS-e {primeira}" in t[1]
    assert "CT/302/LT/2026" in t[2] and "NF nº 9101" in t[2] and primeira not in t[2]
    assert "NFS-e 9101" in t[3]
    assert "MUNICIPAL" in t[4] and "FGTS" in t[8] and len(t) == 9
    ancoras = [a for a, _ in assinatura._paginas_pdfium(arquivos.caminho_seguro(r["arquivo"]).read_bytes(), ANCORA)]
    assert ancoras == [1, 0, 1, 0, 0, 0, 0, 0, 0]
    assert json.loads(protocolo._linha(c, pid)["montado_oficios"]) == [
        {"numero_oficio": "CT-301-LT-2026", "nf": primeira}, {"numero_oficio": OFICIO_2, "nf": "9101"}]
    # o mesmo e-mail leva as duas cartas: o assunto cita os dois numeros, e a tela lista as paginas na ordem
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["assunto"].startswith("Protocolo CT/301/LT/2026 e CT/302/LT/2026: 23ª Medição")
    assert [a["origem"] for a in pv["anexos"]] == ["pacote"]
    det = notas_envio.detalhe_envio(c, pid)
    assert det["carta"]["paginas"][:4] == ["Ofício CT/301/LT/2026", f"NF {primeira}", "Ofício CT/302/LT/2026", "NF 9101"]
    assert [x["na_carta"] for x in det["carta"]["cartas"]] == ["CT/301/LT/2026", "CT/302/LT/2026"]
    assert det["carta"]["oficio"] == "CT/301/LT/2026 e CT/302/LT/2026"


def test_mtpar_com_duas_nfs_confere_a_assinatura_de_cada_carta(cenario):
    c, ids = cenario
    _segunda_nf(c, ids["mtpar_exec"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    montado = _montado(c, ids, pid)
    assert protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado))["conferencia"]["ok"]
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado, sem_assinatura=(3,)))
    assert [a["mensagem"] for a in d["conferencia"]["avisos"]] == ["Página(s) 3 sem a assinatura na âncora da diretoria."]


def test_numero_da_segunda_carta_ja_usado_avisa(cenario):
    c, ids = cenario
    _segunda_nf(c, ids["mtpar_exec"])
    outro = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.montar(c, ids["uid"], pid)
    assert [x["mensagem"] for x in _pendencias(c, pid, ("oficio_repetido",))] == \
        [f"Ofício {OFICIO_2} já usado em protocolo {outro} (Obra MTPAR)"]
    # e o protocolo de numero 302 ve o 302 da segunda carta do outro
    assert any(f"protocolo {pid}" in x["mensagem"] for x in _pendencias(c, outro, ("oficio_repetido",)))


def test_mtpar_com_uma_nf_segue_com_a_carta_unica(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    t = _textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])
    assert "CT/301/LT/2026" in t[0] and "NFS-e" in t[1] and "MUNICIPAL" in t[2] and len(t) == 7
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["assunto"] == "Protocolo CT/301/LT/2026: 23ª Medição, ref. 09/2026, Obra MTPAR"


def test_texto_editado_sem_a_lista_com_duas_nfs_e_recusado(cenario):
    c, ids = cenario
    _segunda_nf(c, ids["mtpar_exec"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    with pytest.raises(ValueError, match="cada carta leva só a sua"):
        protocolo.montar(c, ids["uid"], pid, corpo="Texto editado sem a lista das notas.")


# --- medicao e reajuste em cartas e e-mails separados ----------------------------------------------

def test_mtpar_medicao_e_reajuste_saem_em_cartas_e_emails_separados(cenario):
    c, ids = cenario
    envios = [e for e in notas_envio.a_enviar(c)["envios"] if e["contrato_id"] == ids["mtpar"]]
    assert sorted(e["medicao_ids"] for e in envios) == [[ids["mtpar_exec"]], [ids["mtpar_reaj"]]]
    with pytest.raises(ValueError, match="cada nota vai no seu e-mail"):
        notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"], ids["mtpar_reaj"]], "301")
    p1 = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "301")
    p2 = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_reaj"]], "302")
    assert p1 != p2
    for pid, oficio in ((p1, "CT/301/LT/2026"), (p2, "CT/302/LT/2026")):
        t = _textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])
        assert oficio in t[0]
    with pytest.raises(ValueError, match="cada protocolo vai no seu e-mail"):
        protocolo.previa_envio(c, [p1, p2])


@pytest.mark.parametrize("familia, chave, junta", [("mtpar", "mtpar", False), ("ses", "ses", False),
                                                   ("prefeitura", "pref-cuiaba", False),
                                                   ("prefeitura", "pref-vg", True)])
def test_onde_o_orgao_pede_cartas_separadas_o_envio_da_nota_separa(familia, chave, junta):
    """MTPAR, SES e prefeituras: um envio (e uma carta) por medicao; so' a Pref. VG junta medicao e reajuste (D9)."""
    e = protocolo._etapa(familia, notas_envio._etapa(familia))
    assert e.carta and protocolo.junta_naturezas({}, {"chave": chave}, e) is junta

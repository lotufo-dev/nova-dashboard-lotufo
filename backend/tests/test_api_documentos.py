"""Rotas dos documentos de protocolo (bloco 4): ler, gravar (lida ou digitada), regularidade, ZIP."""
import datetime
import io
import pathlib
import zipfile

import pytest

from app import db, leitura_pdf, tempo
from tests.conftest import _pdf_com_texto

FIX = pathlib.Path(__file__).parent / "fixtures" / "certidoes"


@pytest.fixture(autouse=True)
def hoje(monkeypatch):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 23))


_FIXTURES = {p.stem for p in FIX.glob("*.txt")}


def _texto(monkeypatch, nome_ou_texto):
    # o nome do fixture se reconhece pela lista: perguntar ao disco se o texto inteiro de uma certidao e' um arquivo
    # estoura o limite de caminho do macOS ("File name too long"); no Linux da CI a mesma pergunta so' devolve "nao"
    texto = (FIX / f"{nome_ou_texto}.txt").read_text(encoding="utf-8") if nome_ou_texto in _FIXTURES else nome_ou_texto
    monkeypatch.setattr(leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: texto)
    monkeypatch.setattr(leitura_pdf, "paginas_iniciais_com_limite", lambda pdf, quantas: [texto])


def _arq(nome="c.pdf"):
    return {"arquivo": (nome, _pdf_com_texto("x"), "application/pdf")}


def test_ler_e_gravar_automatico(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert r.status_code == 200 and r.json()["ok"] is True
    assert r.json()["leitura"]["tipo"] == "trabalhista" and r.json()["leitura"]["entidade_id"] == 1
    g = client_admin.post("/api/documentos/certidoes", files=_arq("cndt.pdf"),
                          data={"tipo": "federal", "validade": "2030-01-01"})      # ignorados: a leitura manda
    assert g.status_code == 201, g.text
    assert (g.json()["leitura"], g.json()["tipo"], g.json()["validade"]) == ("automatica", "trabalhista", "2026-12-21")
    assert client_admin.post("/api/documentos/certidoes", files=_arq("cndt.pdf")).status_code == 409


def test_positiva_e_recusada_mesmo_com_campos(client_admin, monkeypatch):
    _texto(monkeypatch, "estadual-beta-cpd")
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    # a natureza e' conferida antes da empresa: a Guaxe nem precisa estar no banco de teste
    assert (r.json()["ok"], r.json()["motivo"], r.json()["digitavel"]) == (False, "positiva", False)
    g = client_admin.post("/api/documentos/certidoes", files=_arq(),
                          data={"entidade_id": "1", "tipo": "estadual", "emissao": "2026-06-24",
                                "validade": "2026-08-22", "natureza": "negativa"})
    assert g.status_code == 422


def test_recusa_nao_deixa_pdf_no_disco(client_admin, monkeypatch):
    from app import arquivos
    _texto(monkeypatch, "estadual-beta-cpd")
    antes = set(arquivos.pasta_certidoes().glob("*.pdf"))
    assert client_admin.post("/api/documentos/certidoes", files=_arq()).status_code == 422
    assert set(arquivos.pasta_certidoes().glob("*.pdf")) == antes


def test_sem_texto_vira_digitacao(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert (r.json()["ok"], r.json()["motivo"], r.json()["digitavel"]) == (False, "sem-texto", True)
    assert client_admin.post("/api/documentos/certidoes", files=_arq()).status_code == 422   # sem campos
    g = client_admin.post("/api/documentos/certidoes", files=_arq(),
                          data={"entidade_id": "1", "tipo": "falencia", "emissao": "2026-08-03", "natureza": "negativa"})
    assert g.status_code == 201 and g.json()["leitura"] == "manual" and g.json()["validade"] == "2026-09-14"


def test_sem_texto_passa_pelo_ocr_e_grava_com_a_marca(client_admin, monkeypatch):
    from app import db
    _texto(monkeypatch, "")
    ocr = (FIX / "trabalhista-alfa.txt").read_text(encoding="utf-8")
    monkeypatch.setattr(leitura_pdf, "texto_por_ocr_com_limite", lambda pdf: ocr)
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert r.json()["ok"] is True and r.json()["leitura"]["ocr"] is True
    g = client_admin.post("/api/documentos/certidoes", files=_arq())
    assert g.status_code == 201 and (g.json()["leitura"], g.json()["ocr"]) == ("automatica", True)
    c = db.get_conn()
    assert c.execute("SELECT observacao FROM certidoes WHERE id=?", (g.json()["id"],)).fetchone()[0] == "lida por OCR"
    c.close()


def test_texto_so_de_nomes_de_glifo_passa_pelo_ocr(client_admin, monkeypatch):
    # CRF do FGTS do site da Caixa (fonte Type 3): a camada de texto e' "/0 /1 /2 ..."; antes recusava
    # `tipo-desconhecido` sem tentar o OCR
    _texto(monkeypatch, "/0 /1 /2 /3 /4 /5 /4 /6 /7 /8 /9 \u25a1 /8 /1 \u25a1 /11 /1 /12 /13\n" * 20)
    ocr = (FIX / "trabalhista-alfa.txt").read_text(encoding="utf-8")
    monkeypatch.setattr(leitura_pdf, "texto_por_ocr_com_limite", lambda pdf: ocr)
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert r.json()["ok"] is True and r.json()["leitura"]["ocr"] is True


def test_regularidade_usa_a_competencia_impressa_no_pdf(client_admin, monkeypatch):
    # cabecalho real da folha do Consorcio Integra (extrator cola o codigo da empresa na data)
    _texto(monkeypatch, "31.200.303/0001-81 Centro Custo:Todos Emissão: 1Seção:Comp: 31/08/2026 12:45:55 "
                        "Cx: V.12.1.2510.215CONSÓRCIO INTEGRA BRT 4.001.00108/2026 Per:0 Chapa - Nome")
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 10, 9))
    # o mes sugerido (antes do dia 10: 07/2026) nao bate com o PDF: recusa dizendo qual e' o certo
    r = client_admin.post("/api/documentos/regularidades", files=_arq("082026 - CONSÓRCIO INTEGRA BRT.pdf"),
                          data={"entidade_id": "1", "competencia": "2026-07"})
    assert r.status_code == 422 and "08/2026" in r.json()["detail"]
    # botao do envio (sem competencia): grava a do PDF
    r = client_admin.post("/api/documentos/regularidades", files=_arq("082026 - CONSÓRCIO INTEGRA BRT.pdf"),
                          data={"entidade_id": "1"})
    assert r.status_code == 201, r.text
    c = db.get_conn()
    assert c.execute("SELECT competencia FROM regularidades WHERE id=?", (r.json()["id"],)).fetchone()[0] == "2026-08"
    c.close()
    # PDF sem cabecalho e sem mes informado: pede o mes
    _texto(monkeypatch, "documento sem cabecalho")
    r = client_admin.post("/api/documentos/regularidades", files=_arq("y.pdf"), data={"entidade_id": "1"})
    assert r.status_code == 422 and "informe o mês" in r.json()["detail"]


def test_regularidade_e_zip(client_admin, monkeypatch):
    r = client_admin.post("/api/documentos/regularidades", files=_arq("072026 - LOTUFO ENGENHARIA.pdf"),
                          data={"entidade_id": "1", "competencia": "2026-07"})
    assert r.status_code == 201, r.text
    assert client_admin.get(f"/api/documentos/regularidades/{r.json()['id']}/arquivo").status_code == 200
    assert client_admin.post("/api/documentos/regularidades", files=_arq(),
                             data={"entidade_id": "1", "competencia": "07/2026"}).status_code == 422
    _texto(monkeypatch, "fgts-alfa")
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 8, 1))
    assert client_admin.post("/api/documentos/certidoes", files=_arq()).status_code == 201
    _contrato_que_exige(["fgts"])
    z = client_admin.get("/api/documentos/zip", params={"entidades": "1", "data": "2026-08-01"})
    assert z.status_code == 200 and z.headers["content-type"] == "application/zip"
    assert zipfile.ZipFile(io.BytesIO(z.content)).namelist()[0].endswith("FGTS - 2026-08-09.pdf")
    assert "_certidoes_2026-08-01.zip" in z.headers["content-disposition"]
    assert client_admin.get("/api/documentos/zip", params={"entidades": "1", "data": "2026-12-01"}).status_code == 422
    c = client_admin.get("/api/documentos/zip/conteudo", params={"entidades": "1", "data": "2026-12-01"})
    assert c.status_code == 200 and c.json()["empresas"][0]["faltam"][0]["motivo"] == "valida_ate"
    assert client_admin.get("/api/documentos/zip/conteudo", params={"entidades": ""}).status_code == 422
    assert client_admin.get("/api/documentos/zip/conteudo", params={"entidades": "1,x"}).status_code == 422
    assert client_admin.get("/api/documentos/zip/conteudo", params={"entidades": "999"}).status_code == 422


def test_folha_trocada_se_corrige_anexando_de_novo(client_admin, monkeypatch):
    """Folha sem o cabecalho lido (a pessoa digita o mes): o mes corrente e' recusado, e o arquivo anexado de novo, no
    mes certo ou depois de outro, e' o que vale."""
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 25))

    def anexa(texto, competencia):
        return client_admin.post("/api/documentos/regularidades", data={"entidade_id": "1", "competencia": competencia},
                                 files={"arquivo": ("folha.pdf", _pdf_com_texto(texto), "application/pdf")})

    def anexadas():
        e = next(x for x in client_admin.get("/api/documentos").json()["empresas"] if x["entidade_id"] == 1)
        assert e["primeira_regularidade"] == e["regularidades_anexadas"][-1]["competencia"]
        assert e["regularidade"]["regularidade"]["id"] == e["regularidades_anexadas"][0]["id"]      # a que vai ao orgao
        return [(x["id"], x["competencia"]) for x in e["regularidades_anexadas"]]
    r = anexa("outubro", "2026-12")
    assert r.status_code == 422 and "12/2026 ainda não acabou" in r.json()["detail"]
    errada = anexa("outubro", "2026-11").json()["id"]                    # digitou novembro na folha de outubro
    assert anexadas() == [(errada, "2026-11")]
    outubro = anexa("outubro", "2026-10").json()["id"]
    assert anexadas() == [(outubro, "2026-10")]
    final, previa = anexa("novembro", "2026-11").json()["id"], anexa("previa de novembro", "2026-11").json()["id"]
    assert anexadas() == [(previa, "2026-11"), (final, "2026-11"), (outubro, "2026-10")]
    de_novo = anexa("novembro", "2026-11")
    assert de_novo.status_code == 201
    assert anexadas()[0] == (de_novo.json()["id"], "2026-11")
    repetida = anexa("novembro", "2026-11")
    assert repetida.status_code == 422 and "já está anexado" in repetida.json()["detail"]


def test_folha_que_sai_do_mes_certo_diz_de_onde_saiu(client_admin, monkeypatch):
    """Outubro certo, o arquivo dele anexado como novembro por engano, e depois o de novembro: a resposta que tira a
    folha de outubro diz isso, porque o mes volta a faltar."""
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 25))

    def anexa(texto, competencia):
        r = client_admin.post("/api/documentos/regularidades", data={"entidade_id": "1", "competencia": competencia},
                              files={"arquivo": ("folha.pdf", _pdf_com_texto(texto), "application/pdf")})
        assert r.status_code == 201
        return r.json()["saiu_de"]
    assert anexa("outubro", "2026-10") is None
    assert anexa("outubro", "2026-11") == {"competencia": "2026-10", "entidade": None}
    assert anexa("novembro", "2026-11") is None
    assert anexa("outubro", "2026-10") == {"competencia": "2026-11", "entidade": None}
    assert anexa("novembro de novo", "2026-11") is None and anexa("novembro", "2026-11") is None    # o mesmo mes
    e = next(x for x in client_admin.get("/api/documentos").json()["empresas"] if x["entidade_id"] == 1)
    assert {x["competencia"] for x in e["regularidades_anexadas"]} == {"2026-10", "2026-11"}


def _contrato_que_exige(tipos: list[str]) -> int:
    import json
    conn = db.get_conn()
    try:
        conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('sinfra-x','SINFRA X','sinfra',?)",
                     (json.dumps({"documentos_medicao": tipos, "documentos_reajuste": []}),))
        oid = conn.execute("SELECT id FROM orgaos WHERE chave='sinfra-x'").fetchone()[0]
        conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos, orgao_id, "
                     "entidade_id) VALUES ('SINFRA', 'C-1', 'obra', 100, ?, 1)", (oid,))
        conn.commit()
        return conn.execute("SELECT MAX(id) FROM contratos").fetchone()[0]
    finally:
        conn.close()


def test_apolice_e_comprovante_do_cno_da_obra(client_admin):
    cid = _contrato_que_exige(["fgts"])
    assert client_admin.get(f"/api/documentos/obras/{cid}/apolice").status_code == 404     # sem arquivo no cadastro
    pasta = db.db_path().parent / "anexos"
    pasta.mkdir(exist_ok=True)
    (pasta / "apolice.pdf").write_bytes(_pdf_com_texto("apolice"))
    conn = db.get_conn()
    conn.execute("UPDATE contratos SET garantia_arquivo='anexos/apolice.pdf', cno_arquivo='anexos/sumiu.pdf' "
                 "WHERE id=?", (cid,))
    conn.commit(); conn.close()
    r = client_admin.get(f"/api/documentos/obras/{cid}/apolice")
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert client_admin.get(f"/api/documentos/obras/{cid}/cno").status_code == 404           # arquivo sumiu
    assert client_admin.get("/api/documentos/obras/999/cno").status_code == 404
    p = client_admin.get("/api/documentos").json()
    obra = next(o for o in p["contratos"] if o["contrato_id"] == cid)
    assert (obra["apolice_arquivo"], obra["cno_arquivo"]) == (True, True)
    assert "cobranca" in p and p["cobranca"] is None          # sem destinatario no cadastro nem envio


def test_painel_lista_a_empresa_com_documento(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    client_admin.post("/api/documentos/certidoes", files=_arq())
    p = client_admin.get("/api/documentos").json()
    lotufo = next(e for e in p["empresas"] if e["entidade_id"] == 1)
    trab = next(c for c in lotufo["certidoes"] if c["chave"] == "trabalhista")
    assert trab["situacao"] == "ok" and trab["link_emissao"].startswith("https://")


def test_rotas_antigas_de_leitura_e_upload_sairam(client_admin):
    assert client_admin.post("/api/certidoes/ler-pdf", files=_arq()).status_code in (404, 405)
    assert client_admin.post("/api/certidoes/upload", files=_arq()).status_code in (404, 405)


# --- testes de quebra 10/10/2026, A-19: certidao digitada com validade absurda ---

def _manual(client_admin, emissao, validade, tipo="municipal", **extra):
    return client_admin.post("/api/documentos/certidoes", files=_arq(), data={
        "entidade_id": "1", "tipo": tipo, "emissao": emissao, "validade": validade, "natureza": "negativa",
        **extra})


def test_digitada_com_validade_de_2099_e_recusada(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    r = _manual(client_admin, "2026-09-01", "2099-12-31")
    assert r.status_code == 422
    assert r.json()["detail"] == ("Validade de 26784 dias passa do máximo de 95 para certidão municipal: "
                                  "confira as datas no documento")
    conn = db.get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM certidoes WHERE validade='2099-12-31'").fetchone()[0] == 0
    finally:
        conn.close()


# Gate Sol S5 (10/10/2026): teto por tipo, pelos prazos reais das certidoes de producao mais uma folga.
def test_municipal_de_varzea_grande_grava_no_tipo_proprio(client_admin, monkeypatch):
    """Issue #1083: a municipal de Varzea Grande e' lida e gravada no tipo dela, sem tomar o lugar da de Cuiaba."""
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 11, 25))
    _texto(monkeypatch, "municipal-vg-alfa")
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert r.status_code == 200 and r.json()["ok"] is True, r.text
    assert r.json()["leitura"]["tipo"] == "municipal_vg"
    g = client_admin.post("/api/documentos/certidoes", files=_arq("vg.pdf"))
    assert g.status_code == 201, g.text
    assert (g.json()["leitura"], g.json()["tipo"], g.json()["validade"]) == ("automatica", "municipal_vg", "2026-12-23")
    conn = db.get_conn()
    tipos = {r[0] for r in conn.execute(
        "SELECT t.chave FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id WHERE c.estado='vigente'")}
    conn.close()
    assert "municipal_vg" in tipos and "municipal" not in tipos


TETOS = {"federal": (185, "federal"), "trabalhista": (185, "trabalhista"), "estadual": (65, "estadual"),
         "municipal": (95, "municipal"), "municipal_vg": (95, "municipal de Várzea Grande"), "fgts": (35, "FGTS"), "falencia": (60, "falência")}


@pytest.mark.parametrize("tipo", sorted(TETOS))
def test_digitada_no_teto_do_tipo_passa_e_um_dia_a_mais_nao(client_admin, monkeypatch, tipo):
    _texto(monkeypatch, "")
    teto, rotulo = TETOS[tipo]
    emissao = datetime.date(2026, 9, 1)
    r = _manual(client_admin, emissao.isoformat(), (emissao + datetime.timedelta(days=teto + 1)).isoformat(), tipo)
    assert r.status_code == 422
    assert r.json()["detail"] == (f"Validade de {teto + 1} dias passa do máximo de {teto} para certidão {rotulo}: "
                                  "confira as datas no documento")
    r = _manual(client_admin, emissao.isoformat(), (emissao + datetime.timedelta(days=teto)).isoformat(), tipo)
    assert r.status_code == 201, r.text
    assert r.json()["leitura"] == "manual"


def test_digitada_com_emissao_futura_e_recusada(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    r = _manual(client_admin, "2026-09-24", "2026-10-24")          # hoje e' 23/09
    assert r.status_code == 422 and "futura" in r.json()["detail"]


@pytest.mark.parametrize("tipo, validade", [("municipal", "0026-12-10"), ("falencia", "")])
def test_digitada_com_o_ano_curto_e_recusada(client_admin, monkeypatch, tipo, validade):
    """O campo do navegador le "26" como o ano 26: com as duas datas assim, gravava uma certidao vencida naquele ano."""
    _texto(monkeypatch, "")
    r = _manual(client_admin, "0026-09-10", validade, tipo)
    assert r.status_code == 422 and r.json()["detail"] == "A data de emissão está com o ano 26: confira o ano, com quatro números"
    conn = db.get_conn()
    assert conn.execute("SELECT COUNT(*) FROM certidoes WHERE emissao < '2000'").fetchone()[0] == 0
    conn.close()


def _cndt_com_validade(validade_br):
    return (FIX / "trabalhista-alfa.txt").read_text(encoding="utf-8").replace(
        "Validade: 21/12/2026", f"Validade: {validade_br}")


def test_lida_com_datas_implausiveis_vira_digitacao_pre_preenchida(client_admin, monkeypatch):
    """Gate Sol S6 (10/10/2026): OCR que le 2028 onde era 2026 nao instala uma vigente errada."""
    _texto(monkeypatch, _cndt_com_validade("21/12/2028"))
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq()).json()
    assert (r["ok"], r["motivo"], r["digitavel"]) == (False, "datas-implausiveis", True)
    assert r["mensagem"] == ("As datas lidas (emissão 24/06/2026, validade 21/12/2028) não batem com o prazo normal "
                             "desta certidão: confira no documento e digite")
    assert r["lidos"] == {"entidade_id": 1, "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2028-12-21",
                          "natureza": "negativa"}
    assert client_admin.post("/api/documentos/certidoes", files=_arq("cndt.pdf")).status_code == 422
    conn = db.get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM certidoes WHERE validade='2028-12-21'").fetchone()[0] == 0
    finally:
        conn.close()


def test_lida_com_emissao_futura_vira_digitacao(client_admin, monkeypatch):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 6, 1))     # antes da expedicao (24/06)
    _texto(monkeypatch, "trabalhista-alfa")
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq()).json()
    assert (r["ok"], r["motivo"]) == (False, "datas-implausiveis")


def test_digitada_com_validade_antes_da_emissao_e_recusada(client_admin, monkeypatch):
    """Gate Sol S4 (refutado, 10/10/2026): a rota ja' recusa validade <= emissao, logo depois de dados_manuais."""
    _texto(monkeypatch, "")
    r = _manual(client_admin, "2026-09-01", "2026-08-31")
    assert r.status_code == 422 and "posterior à emissão" in r.json()["detail"]


def test_regularidade_com_digito_arabe_indico_da_422(client_admin):
    r"""A-14 (testes de quebra 10/10/2026): o padrao da competencia usava `\d`, que casa "٢٠٢٦-08"."""
    r = client_admin.post("/api/documentos/regularidades", files=_arq("072026 - LOTUFO ENGENHARIA.pdf"),
                          data={"entidade_id": "1", "competencia": "٢٠٢٦-08"})
    assert r.status_code == 422
    assert any(e["loc"][-1] == "competencia" for e in r.json()["detail"]), r.text


def test_regularidade_com_o_ano_curto_e_recusada(client_admin):
    r = client_admin.post("/api/documentos/regularidades", files=_arq("folha.pdf"), data={"entidade_id": "1", "competencia": "0026-08"})
    assert r.status_code == 422 and r.json()["detail"] == "A competência 08/0026 está com o ano 26: confira o ano, com quatro números"


def test_pdf_corrompido_recusa_sem_o_nome_da_excecao(client_admin):
    """B-08 (10/10/2026): a recusa dizia "PDF inválido ou corrompido (ValueError)"."""
    r = client_admin.post("/api/documentos/certidoes/ler",
                          files={"arquivo": ("c.pdf", b"%PDF-1.4\n" + b"x" * 4096, "application/pdf")})
    assert r.status_code == 415
    assert r.json()["detail"] == leitura_pdf.PDF_CORROMPIDO


# --- "Anexar PDF" unico (issue #513) ----------------------------------------------------------------------

_FOLHA = "LOTUFO ENGENHARIA E CONSTRUÇÕES LTDA 4.001.00108/2026 Per:0 Chapa - Nome"


def test_anexar_distingue_certidao_de_regularidade_pelo_conteudo(client_admin, monkeypatch):
    # certidao: o mesmo caminho da leitura de hoje, marcada como certidao
    _texto(monkeypatch, "trabalhista-alfa")
    r = client_admin.post("/api/documentos/anexar/ler", files=_arq("qualquer.pdf")).json()
    assert r["ok"] is True and r["documento"] == "certidao" and r["leitura"]["tipo"] == "trabalhista"
    g = client_admin.post("/api/documentos/anexar", files=_arq("qualquer.pdf"))
    assert g.status_code == 201 and g.json()["documento"] == "certidao" and g.json()["tipo"] == "trabalhista"
    # folha do DP: o nome do arquivo nao importa, a competencia e a empresa vem do cabecalho
    _texto(monkeypatch, _FOLHA)
    r = client_admin.post("/api/documentos/anexar/ler", files=_arq("x.pdf")).json()
    assert r["ok"] is True and r["documento"] == "regularidade"
    assert (r["leitura"]["competencia"], r["leitura"]["entidade_id"]) == ("2026-08", 1)
    g = client_admin.post("/api/documentos/anexar", files=_arq("x.pdf"))
    assert g.status_code == 201, g.text
    assert (g.json()["documento"], g.json()["competencia"], g.json()["entidade_id"]) == ("regularidade", "2026-08", 1)
    c = db.get_conn()
    assert c.execute("SELECT entidade_id, competencia FROM regularidades").fetchall()[0][:] == (1, "2026-08")
    c.close()
    assert client_admin.post("/api/documentos/anexar", files=_arq("x.pdf")).status_code == 422   # mesmo arquivo


def test_anexar_folha_de_empresa_desconhecida_cai_na_fila_humana_sem_gravar(client_admin, monkeypatch):
    _texto(monkeypatch, "EMPRESA QUE NAO EXISTE LTDA 4.001.00108/2026 Per:0 Chapa - Nome")
    r = client_admin.post("/api/documentos/anexar/ler", files=_arq()).json()
    # janela do anexo (03/12/2026): a fila humana pede a empresa, com a competencia lida do cabecalho
    assert (r["ok"], r["motivo"], r["digitavel"]) == (False, "regularidade-sem-empresa", True)
    assert r["lidos"] == {"documento": "regularidade", "competencia": "2026-08", "candidatas": []}
    assert client_admin.post("/api/documentos/anexar", files=_arq()).status_code == 422
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM regularidades").fetchone()[0] == 0
    c.close()
    # a pessoa escolhe a empresa: grava pela rota da regularidade, que confere a competencia impressa
    errada = client_admin.post("/api/documentos/regularidades", files=_arq(),
                               data={"entidade_id": "1", "competencia": "2026-07"})
    assert errada.status_code == 422 and "08/2026" in errada.json()["detail"]
    g = client_admin.post("/api/documentos/regularidades", files=_arq(), data={"entidade_id": "1", "competencia": "2026-08"})
    assert g.status_code == 201, g.text


# --- Corrigir o que a leitura errou (decisao 7 do dono na tela Documentos, 03/12/2026) -----------------------------

def _corrigir(client_admin, rota="/api/documentos/anexar", **campos):
    dados = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-20",
             "natureza": "negativa", "corrigido": "1", **campos}
    return client_admin.post(rota, files=_arq("cndt.pdf"), data=dados)


def _auditoria_da_correcao(cid):
    c = db.get_conn()
    try:
        return c.execute("SELECT antes, depois FROM audit_log WHERE acao='certidao.correcao_manual' AND entidade_id=?",
                         (str(cid),)).fetchall()
    finally:
        c.close()


def _ocr(monkeypatch, nome_ou_texto):
    """PDF sem texto que o OCR local le: o digitado prevalece sobre a leitura (com a auditoria)."""
    _texto(monkeypatch, "")
    texto = (FIX / f"{nome_ou_texto}.txt").read_text(encoding="utf-8") if nome_ou_texto in _FIXTURES else nome_ou_texto
    monkeypatch.setattr(leitura_pdf, "texto_por_ocr_com_limite", lambda pdf: texto)


def test_corrigido_em_pdf_lido_por_ocr_o_digitado_prevalece_e_grava_manual(client_admin, monkeypatch):
    import json
    _ocr(monkeypatch, "trabalhista-alfa")            # o OCR le validade 21/12/2026
    r = _corrigir(client_admin)
    assert r.status_code == 201, r.text
    assert (r.json()["leitura"], r.json()["validade"], r.json()["corrigido"]) == ("manual", "2026-12-20", True)
    c = db.get_conn()
    assert c.execute("SELECT leitura, validade, observacao FROM certidoes WHERE id=?",
                     (r.json()["id"],)).fetchone()[:] == ("manual", "2026-12-20", None)
    c.close()
    [(antes, depois)] = _auditoria_da_correcao(r.json()["id"])
    antes, depois = json.loads(antes), json.loads(depois)
    assert (antes["validade"], antes["entidade_id"], antes["tipo"], antes["ocr"]) == ("2026-12-21", 1, "trabalhista", True)
    assert (depois["validade"], depois["entidade_id"], depois["natureza"]) == ("2026-12-20", 1, "negativa")


# Segunda revisao (04/12/2026): com texto legivel, o Corrigir liberava a trava do pacote.

def test_corrigido_com_texto_legivel_o_tipo_tem_de_ser_o_do_pdf(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, tipo="federal", validade="2026-12-21")
    assert r.status_code == 422
    assert r.json()["detail"] == "O PDF é a CNDT, não a CND Federal (RFB/PGFN): escolha o tipo certo"
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM certidoes").fetchone()[0] == 0
    c.close()


@pytest.mark.parametrize("campos, frase", [
    ({"validade": "2026-12-20"}, "A validade 20/12/2026 não aparece no PDF: confira a data no documento"),
    ({"emissao": "2026-06-23"}, "A emissão 23/06/2026 não aparece no PDF: confira a data no documento"),
])
def test_corrigido_com_texto_legivel_as_datas_tem_de_estar_no_pdf(client_admin, monkeypatch, campos, frase):
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, **campos)
    assert r.status_code == 422 and r.json()["detail"] == frase


def test_data_que_o_leitor_nao_achou_entra_digitada_com_a_auditoria(client_admin, monkeypatch):
    """Reconferencia do servidor (04/12/2026): "Validade: 21/12/ 2026" (o extrator quebrou a data) faz a leitura
    recusar com sem-validade; a data digitada nao e' conferida com o texto (o leitor nao a leu), como no OCR."""
    import json
    _texto(monkeypatch, _cndt_com_validade("21/12/ 2026"))
    lida = client_admin.post("/api/documentos/certidoes/ler", files=_arq()).json()
    assert (lida["ok"], lida["motivo"]) == (False, "sem-validade")
    r = _corrigir(client_admin, validade="2026-12-22")      # nem esta' no texto: aceita, com a auditoria
    assert r.status_code == 201, r.text
    assert (r.json()["leitura"], r.json()["validade"], r.json()["corrigido"]) == ("manual", "2026-12-22", True)
    [(antes, _depois)] = _auditoria_da_correcao(r.json()["id"])
    assert json.loads(antes)["recusa"] == "sem-validade"


def test_data_que_o_leitor_leu_e_a_pessoa_nao_trocou_nao_e_conferida(client_admin, monkeypatch):
    # so' a natureza muda: a validade e a emissao lidas seguem sem procurar de novo no texto
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, validade="2026-12-21", natureza="positiva_efeito_negativa")
    assert r.status_code == 201, r.text
    assert (r.json()["leitura"], r.json()["natureza"]) == ("manual", "positiva_efeito_negativa")


def test_digitacao_sem_corrigido_tambem_confere_o_texto_legivel(client_admin, monkeypatch):
    # sem o `corrigido=1`, a leitura implausivel cai na digitacao: a trava nao pode depender da bandeira
    _texto(monkeypatch, _cndt_com_validade("21/12/2028"))
    r = _corrigir(client_admin, corrigido="0", validade="2026-12-21")
    assert r.status_code == 422 and "21/12/2026 não aparece no PDF" in r.json()["detail"]


def test_corrigido_de_falencia_com_texto_legivel_confere_a_validade_calculada(client_admin, monkeypatch):
    _texto(monkeypatch, "falencia-alfa")
    lida = client_admin.post("/api/documentos/certidoes/ler", files=_arq()).json()["leitura"]
    r = _corrigir(client_admin, tipo="falencia", emissao=lida["emissao"], validade="2026-08-31")
    assert r.status_code == 422 and "calculada" in r.json()["detail"]


def test_corrigido_sem_mudar_nada_grava_automatica_sem_auditoria(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    lida = client_admin.post("/api/documentos/certidoes/ler", files=_arq()).json()["leitura"]
    r = _corrigir(client_admin, validade="2026-12-21")     # o numero nao vem: segue o lido
    assert r.status_code == 201, r.text
    assert (r.json()["leitura"], r.json()["corrigido"], r.json()["numero"]) == ("automatica", False, lida["numero"])
    assert _auditoria_da_correcao(r.json()["id"]) == []


def test_corrigido_do_mesmo_pdf_ja_salvo_revoga_o_anterior_na_mesma_transacao(client_admin, monkeypatch):
    _ocr(monkeypatch, "trabalhista-alfa")
    primeira = client_admin.post("/api/documentos/anexar", files=_arq("cndt.pdf"))
    assert primeira.status_code == 201 and primeira.json()["validade"] == "2026-12-21"
    r = _corrigir(client_admin)
    assert r.status_code == 201, r.text
    c = db.get_conn()
    try:
        estados = dict(c.execute("SELECT id, estado FROM certidoes").fetchall())
        assert estados == {primeira.json()["id"]: "revogada", r.json()["id"]: "vigente"}
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.marcar_estado' AND entidade_id=?",
                         (str(primeira.json()["id"]),)).fetchone()[0] == 1
    finally:
        c.close()


def _estados_e_revogadas(cid_nova):
    import json
    c = db.get_conn()
    try:
        estados = dict(c.execute("SELECT id, estado FROM certidoes").fetchall())
        antes = c.execute("SELECT antes FROM audit_log WHERE acao='certidao.correcao_manual' AND entidade_id=?",
                          (str(cid_nova),)).fetchone()
        return estados, json.loads(antes[0]) if antes else None
    finally:
        c.close()


def test_pdf_sem_texto_gravado_errado_se_corrige_e_revoga_o_anterior(client_admin, monkeypatch):
    """Reconferencia (04/12/2026): a certidao sem texto digitada errada ficava presa (409 "use Corrigir" sem saida).
    Com corrigido=1, o lido da auditoria e' a recusa e os ids revogados."""
    _texto(monkeypatch, "")
    errada = _manual(client_admin, "2026-09-01", "2026-10-01")
    assert errada.status_code == 201
    assert _manual(client_admin, "2026-09-01", "2026-10-02").status_code == 409
    r = client_admin.post("/api/documentos/certidoes", files=_arq(), data={
        "entidade_id": "1", "tipo": "municipal", "emissao": "2026-09-01", "validade": "2026-10-02",
        "natureza": "negativa", "corrigido": "1"})
    assert r.status_code == 201, r.text
    estados, antes = _estados_e_revogadas(r.json()["id"])
    assert estados == {errada.json()["id"]: "revogada", r.json()["id"]: "vigente"}
    assert (antes["recusa"], antes["revogadas"]) == ("sem-texto", [errada.json()["id"]])


def test_corrigido_revoga_o_mesmo_pdf_gravado_antes_em_outro_tipo(client_admin, monkeypatch):
    # o PDF sem texto entrou como municipal; era a trabalhista: a correcao acha o mesmo PDF em qualquer tipo
    _texto(monkeypatch, "")
    errada = _manual(client_admin, "2026-09-01", "2026-10-01", tipo="municipal")
    r = client_admin.post("/api/documentos/certidoes", files=_arq(), data={
        "entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-09-01", "validade": "2027-02-28",
        "natureza": "negativa", "corrigido": "1"})
    assert r.status_code == 201, r.text
    estados, antes = _estados_e_revogadas(r.json()["id"])
    assert estados == {errada.json()["id"]: "revogada", r.json()["id"]: "vigente"}
    assert antes["revogadas"] == [errada.json()["id"]]


def test_corrigir_so_a_natureza_da_certidao_ja_salva_revoga_antes_de_conferir_repetida(client_admin, monkeypatch):
    _ocr(monkeypatch, "trabalhista-alfa")
    salva = client_admin.post("/api/documentos/anexar", files=_arq("cndt.pdf"))
    assert salva.status_code == 201
    r = _corrigir(client_admin, validade="2026-12-21", natureza="positiva_efeito_negativa")
    assert r.status_code == 201, r.text
    estados, antes = _estados_e_revogadas(r.json()["id"])
    assert estados == {salva.json()["id"]: "revogada", r.json()["id"]: "vigente"}
    assert antes["revogadas"] == [salva.json()["id"]]


@pytest.mark.parametrize("leitor, errado, certo", [
    # o leitor le a CNDT negativa; alguem corrige errado para "positiva com efeito de negativa"
    (_texto, {"natureza": "positiva_efeito_negativa"}, {"natureza": "negativa"}),
    # PDF de OCR: a validade empurrada um dia
    (_ocr, {"validade": "2026-12-22"}, {}),
])
def test_corrigir_de_volta_ao_lido_depois_de_correcao_errada_revoga_e_audita(client_admin, monkeypatch, leitor, errado, certo):
    """Terceira conferencia do servidor (04/12/2026): o digitado igual ao lido zerava o `lido` mesmo com a linha vigente
    do PDF diferente; salvar o lido dava 409 e corrigir de volta dava 409 de novo: sem saida pela tela."""
    leitor(monkeypatch, "trabalhista-alfa")
    lido = {"validade": "2026-12-21", "natureza": "negativa"}
    errada = _corrigir(client_admin, **{**lido, **errado})
    assert errada.status_code == 201, errada.text
    assert client_admin.post("/api/documentos/anexar", files=_arq("cndt.pdf")).status_code == 409
    r = _corrigir(client_admin, **{**lido, **certo})
    assert r.status_code == 201, r.text
    assert (r.json()["corrigido"], r.json()["natureza"], r.json()["validade"]) == (True, "negativa", "2026-12-21")
    estados, antes = _estados_e_revogadas(r.json()["id"])
    assert estados == {errada.json()["id"]: "revogada", r.json()["id"]: "vigente"}
    assert antes["revogadas"] == [errada.json()["id"]]
    # o clique repetido identico continua 409, sem nova auditoria
    assert _corrigir(client_admin, **{**lido, **certo}).status_code == 409
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.correcao_manual'").fetchone()[0] == 2
    c.close()


def test_mesmo_pdf_digitado_de_novo_sem_corrigir_e_409(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01").status_code == 201
    r = _manual(client_admin, "2026-09-01", "2026-10-02")
    assert r.status_code == 409 and "use Corrigir" in r.json()["detail"]


def _beta():
    c = db.get_conn()
    c.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
              "(2, 'Construtora Beta Ltda', '31200202000100', 'lotufo', 'Beta')")
    c.commit(); c.close()


def _vigentes():
    c = db.get_conn()
    try:
        return [tuple(r) for r in c.execute("SELECT entidade_id, id FROM certidoes WHERE estado='vigente' ORDER BY id")]
    finally:
        c.close()


def test_mesmo_pdf_salvo_em_outra_empresa_avisa_e_corrigir_tira_de_la(client_admin, monkeypatch):
    """O PDF sem texto digitado na empresa errada: salvar na certa diz onde ele ja' esta', em vez de valer nas duas."""
    _beta()
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01", entidade_id="2").status_code == 201
    r = _manual(client_admin, "2026-09-01", "2026-10-01")
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "Este PDF já está cadastrado como certidão vigente de Beta (municipal). Se foi engano, use Corrigir para tirá-lo "
        "de lá; se ele traz as duas certidões, use Salvar nas duas")
    assert [e for e, _ in _vigentes()] == [2]
    r = _manual(client_admin, "2026-09-01", "2026-10-01", corrigido="1")
    assert r.status_code == 201, r.text
    assert _vigentes() == [(1, r.json()["id"])]                 # a da empresa errada saiu
    assert _estados_e_revogadas(r.json()["id"])[1]["recusa"] == "sem-texto"


def test_pdf_com_duas_certidoes_a_leitura_diz_o_que_ele_ja_guarda_e_corrigir_pode_manter_as_duas(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    ler = lambda: client_admin.post("/api/documentos/anexar/ler", files=_arq()).json()          # noqa: E731
    assert "salvo_como" not in ler()
    assert _manual(client_admin, "2026-09-01", "2026-10-01", tipo="fgts").status_code == 201
    salvo, = ler()["salvo_como"]
    assert (salvo["entidade_id"], salvo["tipo"]) == (1, "fgts") and "FGTS" in salvo["nome"]
    r = _manual(client_admin, "2026-09-01", "2026-12-01", tipo="federal", corrigido="1", nas_duas="1")
    assert r.status_code == 201, r.text
    assert len(_vigentes()) == 2 and [x["tipo"] for x in ler()["salvo_como"]] == ["fgts", "federal"]


def test_mesmo_pdf_salvo_em_outro_tipo_avisa_e_salvar_nas_duas_guarda_as_duas(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01").status_code == 201
    outra = {"tipo": "estadual"}
    r = _manual(client_admin, "2026-09-01", "2026-10-01", **outra)
    assert r.status_code == 409 and "(municipal). Se foi engano" in r.json()["detail"], r.text
    assert _manual(client_admin, "2026-09-01", "2026-10-01", **outra, nas_duas="1").status_code == 201
    assert len(_vigentes()) == 2
    # a repetida de verdade continua recusada, mesmo com `nas_duas`
    r = _manual(client_admin, "2026-09-01", "2026-10-01", **outra, nas_duas="1")
    assert r.status_code == 409 and "Esta certidão já está cadastrada" in r.json()["detail"]


def _onde_vale():
    """(empresa, tipo, validade) de cada certidao vigente."""
    c = db.get_conn()
    try:
        return sorted(tuple(r) for r in c.execute(
            "SELECT c.entidade_id, t.chave, c.validade FROM certidoes c JOIN certidao_tipos t ON t.id=c.tipo_id "
            "WHERE c.estado='vigente'"))
    finally:
        c.close()


def test_corrigir_uma_das_duas_certidoes_do_mesmo_pdf_nao_tira_a_outra(client_admin, monkeypatch):
    """Um PDF com a municipal e a estadual, salvas com Salvar nas duas: corrigir a validade da estadual muda so' ela."""
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01").status_code == 201
    assert _manual(client_admin, "2026-09-01", "2026-10-20", tipo="estadual", nas_duas="1").status_code == 201
    r = _manual(client_admin, "2026-09-01", "2026-10-25", tipo="estadual")
    assert r.status_code == 409 and r.json()["detail"].endswith(
        "para mudar os dados, use Corrigir. Ele também vale como certidão de Lotufo Engenharia e Construções Ltda "
        "(municipal), que continua como está"), r.text
    r = _manual(client_admin, "2026-09-01", "2026-10-25", tipo="estadual", corrigido="1")
    assert r.status_code == 201 and r.json()["tirada_de"] == [], r.text
    assert _onde_vale() == [(1, "estadual", "2026-10-25"), (1, "municipal", "2026-10-01")]


def test_corrigir_diz_de_todos_os_lugares_de_onde_o_pdf_sai(client_admin, monkeypatch):
    """O PDF esta' em dois lugares, nenhum deles o digitado: a recusa cita os dois e a resposta diz de onde ele saiu."""
    _beta()
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01", entidade_id="2").status_code == 201
    assert _manual(client_admin, "2026-09-01", "2026-10-20", entidade_id="2", tipo="estadual", nas_duas="1").status_code == 201
    r = _manual(client_admin, "2026-09-01", "2027-02-20", tipo="trabalhista")
    assert r.status_code == 409 and r.json()["detail"] == (
        "Este PDF já está cadastrado como certidão vigente de Beta (municipal) e Beta (estadual). Se foi engano, use "
        "Corrigir para tirá-lo de lá; se ele traz mesmo todas as certidões, use Salvar nas duas")
    r = _manual(client_admin, "2026-09-01", "2027-02-20", tipo="trabalhista", corrigido="1")
    assert r.status_code == 201 and r.json()["tirada_de"] == ["Beta (municipal)", "Beta (estadual)"], r.text
    assert _onde_vale() == [(1, "trabalhista", "2027-02-20")]


@pytest.mark.parametrize("onde_anexa", ["1", "2"], ids=["na_certa", "na_outra"])
def test_pdf_que_ja_vale_nas_duas_empresas_diz_onde_e_corrigir_deixa_so_a_digitada(client_admin, monkeypatch, onde_anexa):
    """O estado gravado antes do aviso, ou o Salvar nas duas clicado por engano: o mesmo PDF vale nas duas empresas."""
    _beta()
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-09-01", "2026-10-01").status_code == 201
    c = db.get_conn()
    c.execute("INSERT INTO certidoes (entidade_id, tipo_id, emissao, validade, arquivo, sha256, origem, estado, natureza, "
              "leitura) SELECT 2, tipo_id, emissao, validade, arquivo, sha256, origem, estado, natureza, leitura FROM certidoes")
    c.commit(); c.close()
    antes = dict(_vigentes())
    outra = "Beta" if onde_anexa == "1" else "Lotufo Engenharia e Construções Ltda"
    r = _manual(client_admin, "2026-09-01", "2026-10-01", entidade_id=onde_anexa)
    assert r.status_code == 409 and r.json()["detail"] == (
        f"Esta certidão já está cadastrada (válida até 01/10/2026). Este PDF também vale como certidão de {outra} "
        "(municipal): se lá foi engano, use Corrigir para tirá-lo de lá")
    r = _manual(client_admin, "2026-09-01", "2026-10-01", entidade_id=onde_anexa, corrigido="1")
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["tirada_de"]) == (antes[int(onde_anexa)], [f"{outra} (municipal)"])
    assert _vigentes() == [(int(onde_anexa), antes[int(onde_anexa)])]     # a certa segue a mesma linha
    assert _estados_e_revogadas(r.json()["id"])[1]["revogadas"] == [antes[3 - int(onde_anexa)]]
    r = _manual(client_admin, "2026-09-01", "2026-10-01", entidade_id=onde_anexa, corrigido="1")
    assert r.status_code == 409 and "também vale" not in r.json()["detail"]      # nada mais a tirar


def test_a_lida_que_vale_em_duas_empresas_continua_lida_depois_de_tirar_da_outra(client_admin, monkeypatch):
    _beta()
    _texto(monkeypatch, "")
    assert _manual(client_admin, "2026-06-24", "2026-12-21", entidade_id="2", tipo="trabalhista").status_code == 201
    _texto(monkeypatch, "trabalhista-alfa")
    lida = client_admin.post("/api/documentos/anexar", files=_arq(), data={"nas_duas": "1"})
    assert lida.status_code == 201, lida.text
    r = _corrigir(client_admin, validade="2026-12-21", natureza="negativa")
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["leitura"], r.json()["tirada_de"]) == (lida.json()["id"], "automatica", ["Beta (trabalhista)"])
    assert _vigentes() == [(1, lida.json()["id"])]


def _outro_pdf(client_admin, texto="outro", **extra):
    return client_admin.post("/api/documentos/anexar", files={"arquivo": ("certa.pdf", _pdf_com_texto(texto), "application/pdf")},
                             data=extra)


def test_certidao_salva_com_o_pdf_errado_troca_o_pdf(client_admin, monkeypatch):
    """O arquivo errado digitado com os dados da certidao: a certa, com os mesmos dados, troca o PDF; a de antes fica
    revogada, com a auditoria, e deixa de ir no ZIP."""
    _texto(monkeypatch, "")
    dados = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-21", "natureza": "negativa"}
    errada = client_admin.post("/api/documentos/anexar", files=_arq("contrato.pdf"), data=dados)
    assert errada.status_code == 201, errada.text
    _texto(monkeypatch, "trabalhista-alfa")                      # a certa se le: mesmos tipo, empresa e datas
    r = _outro_pdf(client_admin)
    assert r.status_code == 409 and r.json()["detail"] == (
        "Esta certidão já está cadastrada (válida até 21/12/2026) com outro arquivo (contrato.pdf). Para guardar este no "
        "lugar dele, use Trocar o PDF")
    assert _vigentes() == [(1, errada.json()["id"])]             # sem a escolha da pessoa, nada muda
    r = _outro_pdf(client_admin, trocar_pdf="1")
    assert r.status_code == 201 and r.json()["leitura"] == "automatica", r.text
    assert _vigentes() == [(1, r.json()["id"])]
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.marcar_estado' AND entidade_id=? AND depois "
                         "LIKE '%substituída por outro PDF%'", (str(errada.json()["id"]),)).fetchone()[0] == 1
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.correcao_manual'").fetchone()[0] == 0
    finally:
        c.close()
    from app import documentos
    c = db.get_conn()
    try:                                                         # o que o ZIP e o envio levam e' o PDF novo
        vigente = documentos.situacao(c, 1, documentos.tipo_por_chave(c, "trabalhista"), datetime.date(2026, 9, 23))["certidao"]
        assert (vigente["id"], vigente["nome_original"]) == (r.json()["id"], "certa.pdf")
    finally:
        c.close()
    de_novo = _outro_pdf(client_admin, trocar_pdf="1")           # o clique repetido e' a repetida de sempre
    assert de_novo.status_code == 409 and "outro arquivo" not in de_novo.json()["detail"]
    assert len(_vigentes()) == 1


def test_certidao_lida_do_pdf_nao_oferece_nem_aceita_trocar_o_pdf(client_admin, monkeypatch):
    """A salva foi lida do proprio PDF: nao ha' arquivo errado a trocar. Nem a mesma certidao baixada de novo, nem outro
    arquivo digitado com os dados dela, a tiram do lugar (a carta ja' assinada continua valendo)."""
    _texto(monkeypatch, "trabalhista-alfa")
    certa = client_admin.post("/api/documentos/anexar", files=_arq("certa.pdf"))
    assert certa.status_code == 201 and certa.json()["leitura"] == "automatica", certa.text
    recusa = "Esta certidão já está cadastrada (válida até 21/12/2026)"
    for extra in ({}, {"trocar_pdf": "1"}):
        r = _outro_pdf(client_admin, "baixada de novo", **extra)
        assert (r.status_code, r.json()["detail"]) == (409, recusa)
    _texto(monkeypatch, "")                                      # um arquivo qualquer, digitado com os dados da certa
    dados = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-21", "natureza": "negativa"}
    for extra in ({}, {"trocar_pdf": "1"}, {"corrigido": "1"}):
        r = _outro_pdf(client_admin, "contrato social", **dados, **extra)
        assert (r.status_code, r.json()["detail"]) == (409, recusa)
    assert _vigentes() == [(1, certa.json()["id"])]


def _sumir_com_os_pdfs():
    from app import arquivos
    for p in arquivos.pasta_certidoes().glob("*.pdf"):
        p.unlink()


@pytest.mark.parametrize("lida", [True, False])
def test_mesmo_pdf_de_certidao_cujo_arquivo_sumiu_volta_para_a_pasta(client_admin, monkeypatch, lida):
    """O envio mandava anexar de novo, e a janela recusava como ja' cadastrada."""
    from app import arquivos
    _texto(monkeypatch, "trabalhista-alfa" if lida else "")
    dados = {} if lida else {"entidade_id": "1", "tipo": "fgts", "emissao": "2026-09-01", "validade": "2026-10-01", "natureza": "negativa"}
    salva = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=dados)
    assert salva.status_code == 201, salva.text
    assert client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=dados).status_code == 409
    _sumir_com_os_pdfs()
    r = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=dados)
    assert (r.status_code, r.json().get("id")) == (201, salva.json()["id"]), r.text
    assert [p.read_bytes() for p in arquivos.pasta_certidoes().glob("*.pdf")] == [_pdf_com_texto("x")]
    assert _vigentes() == [(1, salva.json()["id"])]
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.arquivo_de_volta' AND entidade_id=?",
                         (str(salva.json()["id"]),)).fetchone()[0] == 1
    finally:
        c.close()
    assert client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=dados).status_code == 409   # com o arquivo la', repetida


@pytest.mark.parametrize("como", ["corrigida a mao", "digitada"])
def test_pdf_que_sumiu_volta_mesmo_quando_o_lido_agora_e_outro(client_admin, monkeypatch, como):
    """Alguem corrigiu a leitura, ou digitou outra data, e o arquivo sumiu da pasta: anexar o mesmo PDF era recusado como
    ja' cadastrado, e so' voltava quem repetisse os dados iguaizinhos. Ele volta para a certidao que ja' vale, com os dados
    dela, e a resposta diz isso."""
    from app import arquivos
    if como == "corrigida a mao":
        _texto(monkeypatch, "trabalhista-alfa")
        guardada = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-21",
                    "natureza": "positiva_efeito_negativa", "corrigido": "1"}
        agora = {}                                               # a leitura do PDF diz negativa
    else:
        _texto(monkeypatch, "")
        guardada = {"entidade_id": "1", "tipo": "fgts", "emissao": "2026-09-01", "validade": "2026-10-01", "natureza": "negativa"}
        agora = {**guardada, "validade": "2026-09-30"}
    salva = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=guardada)
    assert salva.status_code == 201, salva.text
    de_novo = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=agora)
    assert de_novo.status_code == 409 and "para mudar os dados, use Corrigir" in de_novo.json()["detail"]
    _sumir_com_os_pdfs()
    r = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=agora)
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["tipo"], r.json()["validade"], r.json()["natureza"], r.json()["leitura"]) == (
        salva.json()["id"], guardada["tipo"], guardada["validade"], guardada["natureza"], "manual")
    assert r.json()["arquivo_de_volta"] is True and salva.json()["arquivo_de_volta"] is False
    assert [p.read_bytes() for p in arquivos.pasta_certidoes().glob("*.pdf")] == [_pdf_com_texto("x")]
    assert _vigentes() == [(1, salva.json()["id"])]
    # com o arquivo la', volta a ser a repetida que oferece Corrigir
    assert client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=agora).status_code == 409


def test_pdf_que_sumiu_volta_para_a_outra_empresa_e_a_pergunta_continua(client_admin, monkeypatch):
    """O mesmo PDF vale em outra empresa: ele volta para la', e a pessoa ainda diz se foi engano ou se vale nas duas."""
    from app import arquivos
    _beta()
    _texto(monkeypatch, "")
    dados = {"entidade_id": "2", "tipo": "fgts", "emissao": "2026-09-01", "validade": "2026-10-01", "natureza": "negativa"}
    salva = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=dados)
    assert salva.status_code == 201, salva.text
    _sumir_com_os_pdfs()
    na_outra = {**dados, "entidade_id": "1"}
    r = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=na_outra)
    assert r.status_code == 409 and r.json()["detail"] == (
        "Este PDF já está cadastrado como certidão vigente de Beta (FGTS). Se foi engano, use Corrigir para tirá-lo de lá; se ele "
        "traz as duas certidões, use Salvar nas duas. O arquivo não estava mais na pasta do sistema e foi guardado de novo")
    assert len(list(arquivos.pasta_certidoes().glob("*.pdf"))) == 1
    assert _vigentes() == [(2, salva.json()["id"])]
    assert "guardado de novo" not in client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data=na_outra).json()["detail"]
    r = client_admin.post("/api/documentos/anexar", files=_arq("a.pdf"), data={**na_outra, "nas_duas": "1"})
    assert r.status_code == 201 and len(_vigentes()) == 2, r.text


def test_certidao_lida_cujo_arquivo_sumiu_aceita_trocar_por_outro_pdf(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    antiga = client_admin.post("/api/documentos/anexar", files=_arq("antiga.pdf")).json()["id"]
    _sumir_com_os_pdfs()
    r = _outro_pdf(client_admin)
    assert r.status_code == 409 and r.json()["detail"] == (
        "Esta certidão já está cadastrada (válida até 21/12/2026), mas o arquivo dela (antiga.pdf) não está mais na pasta do "
        "sistema. Para guardar este no lugar dele, use Trocar o PDF")
    r = _outro_pdf(client_admin, trocar_pdf="1")
    assert r.status_code == 201 and r.json()["id"] != antiga, r.text
    assert _vigentes() == [(1, r.json()["id"])]


def test_corrigir_para_a_certidao_ja_lida_de_outro_arquivo_so_tira_o_pdf_de_la(client_admin, monkeypatch):
    """O arquivo digitado na empresa errada e' a mesma certidao que a certa ja' tem, lida de outro arquivo: a recusa diz
    onde ele esta', e Corrigir o tira de la' sem mexer na que ja' vale."""
    _beta()
    _texto(monkeypatch, "trabalhista-alfa")
    certa = client_admin.post("/api/documentos/anexar", files=_arq("certa.pdf"))
    assert certa.status_code == 201, certa.text
    _texto(monkeypatch, "")
    dados = {"tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-21", "natureza": "negativa"}
    errada = _outro_pdf(client_admin, "foto", entidade_id="2", **dados)
    assert errada.status_code == 201, errada.text
    r = _outro_pdf(client_admin, "foto", entidade_id="1", **dados)
    assert r.status_code == 409 and r.json()["detail"] == (
        "Esta certidão já está cadastrada (válida até 21/12/2026). Este PDF também vale como certidão de Beta "
        "(trabalhista): se lá foi engano, use Corrigir para tirá-lo de lá")
    r = _outro_pdf(client_admin, "foto", entidade_id="1", corrigido="1", **dados)
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["leitura"], r.json()["tirada_de"]) == (certa.json()["id"], "automatica", ["Beta (trabalhista)"])
    assert r.json()["vale_outra"] is None                        # a que vale e' esta mesma certidao, nao outra
    assert _vigentes() == [(1, certa.json()["id"])]


def test_trocar_o_pdf_vale_na_digitada_e_na_corrigida(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    dados = {"entidade_id": "1", "tipo": "municipal", "emissao": "2026-09-01", "validade": "2026-10-01", "natureza": "negativa"}
    assert client_admin.post("/api/documentos/anexar", files=_arq(), data=dados).status_code == 201
    for extra in ({}, {"corrigido": "1"}):
        texto = f"novo {sorted(extra)}"
        r = _outro_pdf(client_admin, texto, **dados, **extra)
        assert r.status_code == 409 and "use Trocar o PDF" in r.json()["detail"], r.text
        r = _outro_pdf(client_admin, texto, **dados, **extra, trocar_pdf="1")
        assert r.status_code == 201, r.text
        assert _vigentes() == [(1, r.json()["id"])]


def _a_que_vai_no_pacote():
    from app import documentos
    c = db.get_conn()
    try:
        return documentos.situacao(c, 1, documentos.tipo_por_chave(c, "trabalhista"), datetime.date(2026, 9, 23),
                                   vencida_mais_recente=True)["certidao"]["id"]
    finally:
        c.close()


@pytest.mark.parametrize("emissao, validade, frase", [
    ("2026-06-25", "2026-12-21", "21/12/2026, emitida em 25/06/2026"),
    ("2026-06-24", "2026-12-22", "22/12/2026, emitida em 24/06/2026"),
], ids=["emissao_um_dia_a_mais", "validade_um_dia_a_mais"])
def test_pdf_errado_digitado_com_data_maior_a_ficha_diz_que_ele_ainda_vale_e_troca(client_admin, monkeypatch, emissao,
                                                                                  validade, frase):
    """O arquivo errado digitado com a data um dia maior: a certa entra, mas a que vale (e vai no pacote) continua sendo
    a outra. A ficha diz isso, ao salvar e ao anexar de novo, e Trocar o PDF tira a errada."""
    _texto(monkeypatch, "")
    errada = client_admin.post("/api/documentos/anexar", files=_arq("contrato.pdf"), data={
        "entidade_id": "1", "tipo": "trabalhista", "emissao": emissao, "validade": validade, "natureza": "negativa"})
    assert errada.status_code == 201 and errada.json()["vale_outra"] is None, errada.text
    _texto(monkeypatch, "trabalhista-alfa")          # a certa: emissao 24/06, validade 21/12
    certa = _outro_pdf(client_admin)
    aviso = (f"A que vale continua sendo a de {frase} (contrato.pdf). Se ela é esta certidão com o PDF errado, use "
             "Trocar o PDF")
    assert certa.status_code == 201 and certa.json()["vale_outra"] == aviso, certa.text
    assert _a_que_vai_no_pacote() == errada.json()["id"]         # a regra de valer a de maior validade nao muda
    r = _outro_pdf(client_admin)
    assert r.status_code == 409 and r.json()["detail"] == f"Esta certidão já está cadastrada (válida até 21/12/2026). {aviso}"
    r = _outro_pdf(client_admin, trocar_pdf="1")
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["vale_outra"], r.json()["leitura"]) == (certa.json()["id"], None, "automatica")
    assert _a_que_vai_no_pacote() == certa.json()["id"] and _vigentes() == [(1, certa.json()["id"])]
    c = db.get_conn()
    try:
        assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.marcar_estado' AND entidade_id=? AND depois "
                         "LIKE '%substituída por outro PDF%'", (str(errada.json()["id"]),)).fetchone()[0] == 1
    finally:
        c.close()
    r = _outro_pdf(client_admin, trocar_pdf="1")                 # o clique repetido
    assert r.status_code == 409 and "A que vale" not in r.json()["detail"]


@pytest.mark.parametrize("de_novo", ["baixada", "escaneada"])
def test_a_certa_ja_lida_anexada_de_outro_arquivo_diz_qual_vale_e_a_troca_tira_so_a_errada(client_admin, monkeypatch, de_novo):
    """A certa, lida do PDF, ja' esta' salva; o arquivo errado foi digitado depois, com a validade um dia maior, e vale no
    lugar dela. A certa anexada de novo, de outro arquivo (baixado outra vez ou escaneado e digitado), e' repetida, mas a
    ficha diz qual vale, e Trocar o PDF tira a errada sem mexer na certa (a carta assinada que a leva continua valendo)."""
    dados = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-06-24", "validade": "2026-12-21", "natureza": "negativa"}
    _texto(monkeypatch, "trabalhista-alfa")
    certa = client_admin.post("/api/documentos/anexar", files=_arq("certa.pdf"))
    assert certa.status_code == 201, certa.text
    _texto(monkeypatch, "")
    errada = client_admin.post("/api/documentos/anexar", files={"arquivo": ("contrato.pdf", _pdf_com_texto("contrato social"), "application/pdf")},
                               data={**dados, "validade": "2026-12-22"})
    assert errada.status_code == 201 and _a_que_vai_no_pacote() == errada.json()["id"], errada.text
    if de_novo == "baixada":
        _texto(monkeypatch, "trabalhista-alfa")
        dados = {}
    r = _outro_pdf(client_admin, de_novo, **dados)
    assert r.status_code == 409 and r.json()["detail"] == (
        "Esta certidão já está cadastrada (válida até 21/12/2026). A que vale continua sendo a de 22/12/2026, emitida em "
        "24/06/2026 (contrato.pdf). Se ela é esta certidão com o PDF errado, use Trocar o PDF")
    r = _outro_pdf(client_admin, de_novo, **dados, trocar_pdf="1")
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["leitura"], r.json()["vale_outra"]) == (certa.json()["id"], "automatica", None)
    assert _vigentes() == [(1, certa.json()["id"])]
    r = _outro_pdf(client_admin, de_novo, **dados, trocar_pdf="1")          # o clique repetido
    assert (r.status_code, r.json()["detail"]) == (409, "Esta certidão já está cadastrada (válida até 21/12/2026)")


def test_as_duas_vencidas_a_ficha_nao_diz_que_a_outra_vale(client_admin, monkeypatch):
    _texto(monkeypatch, "")
    dados = {"entidade_id": "1", "tipo": "municipal", "natureza": "negativa"}
    nova = {**dados, "emissao": "2026-08-01", "validade": "2026-09-10"}
    assert _outro_pdf(client_admin, "nova", **nova).status_code == 201
    r = _outro_pdf(client_admin, "antiga", **dados, emissao="2026-07-01", validade="2026-08-10")
    assert r.status_code == 201, r.text
    assert r.json()["vale_outra"].startswith("A mais recente continua sendo a de 10/09/2026, emitida em 01/08/2026")


def test_certidao_antiga_salva_depois_da_nova_lida_avisa_sem_oferecer_a_troca(client_admin, monkeypatch):
    """A que vale foi lida do PDF: nao ha' arquivo errado a trocar, e Trocar o PDF nao a revoga."""
    _texto(monkeypatch, "trabalhista-alfa")
    nova = client_admin.post("/api/documentos/anexar", files=_arq("nova.pdf"))
    assert nova.status_code == 201, nova.text
    _texto(monkeypatch, "")
    antiga = {"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-05-01", "validade": "2026-10-20", "natureza": "negativa"}
    r = _outro_pdf(client_admin, **antiga)
    assert r.status_code == 201, r.text
    assert r.json()["vale_outra"] == "A que vale continua sendo a de 21/12/2026, emitida em 24/06/2026 (nova.pdf)"
    assert _outro_pdf(client_admin, **antiga, trocar_pdf="1").status_code == 409
    assert _a_que_vai_no_pacote() == nova.json()["id"]


@pytest.mark.parametrize("ja_salva", [True, False], ids=["repetida", "nova"])
def test_a_que_ja_venceu_nao_oferece_tirar_a_renovada_que_vale(client_admin, monkeypatch, ja_salva):
    """A renovada, escaneada e digitada, vale; alguem anexa o arquivo da antiga, vencida. A renovada nao e' a antiga com o
    PDF errado: um clique em Trocar o PDF deixaria a empresa so' com a vencida."""
    _texto(monkeypatch, "trabalhista-alfa")                                 # vence em 21/12/2026
    if ja_salva:
        assert client_admin.post("/api/documentos/anexar", files=_arq("antiga.pdf")).status_code == 201
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 26))
    _texto(monkeypatch, "")
    renovada = client_admin.post("/api/documentos/anexar", files={"arquivo": ("renovada.pdf", _pdf_com_texto("renovada"), "application/pdf")},
                                 data={"entidade_id": "1", "tipo": "trabalhista", "emissao": "2026-12-20", "validade": "2027-06-18",
                                       "natureza": "negativa"})
    assert renovada.status_code == 201, renovada.text
    _texto(monkeypatch, "trabalhista-alfa")
    aviso = "A que vale continua sendo a de 18/06/2027, emitida em 20/12/2026 (renovada.pdf)"
    r = client_admin.post("/api/documentos/anexar", files=_arq("antiga.pdf"))
    if ja_salva:
        assert (r.status_code, r.json()["detail"]) == (409, f"Esta certidão já está cadastrada (válida até 21/12/2026). {aviso}")
    else:
        assert (r.status_code, r.json()["vale_outra"]) == (201, aviso)
    assert client_admin.post("/api/documentos/anexar", files=_arq("antiga.pdf"), data={"trocar_pdf": "1"}).status_code == 409
    assert renovada.json()["id"] in [cid for _, cid in _vigentes()]


def test_sem_corrigido_os_campos_continuam_ignorados_e_nao_ha_auditoria_de_correcao(client_admin, monkeypatch):
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, corrigido="0")
    assert r.status_code == 201 and (r.json()["leitura"], r.json()["validade"], r.json()["corrigido"]) == (
        "automatica", "2026-12-21", False)
    assert _auditoria_da_correcao(r.json()["id"]) == []


def test_corrigido_confere_o_cnpj_no_texto_do_pdf(client_admin, monkeypatch):
    c = db.get_conn()
    c.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
              "(2, 'Construtora Beta Ltda', '31200202000100', 'lotufo', 'Beta')")
    c.commit(); c.close()
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, entidade_id="2")
    assert r.status_code == 422 and "não aparece no documento" in r.json()["detail"]


@pytest.mark.parametrize("campos, trecho", [
    ({"validade": "2026-06-20"}, "posterior à emissão"),
    ({"emissao": "2026-09-30", "validade": "2026-12-30"}, "futura"),
    ({"validade": "2028-12-21"}, "passa do máximo"),
    ({"natureza": ""}, "negativa ou positiva"),
    ({"emissao": ""}, "Faltam empresa, tipo e emissão"),
])
def test_corrigido_recusa_datas_e_natureza_invalidas_sem_gravar(client_admin, monkeypatch, campos, trecho):
    _texto(monkeypatch, "trabalhista-alfa")
    r = _corrigir(client_admin, **campos)
    assert r.status_code == 422 and trecho in str(r.json()["detail"]), r.text
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM certidoes").fetchone()[0] == 0
    c.close()


def test_corrigido_nao_passa_por_cima_da_certidao_positiva(client_admin, monkeypatch):
    _texto(monkeypatch, "estadual-beta-cpd")
    r = _corrigir(client_admin, tipo="estadual", emissao="2026-06-24", validade="2026-08-22")
    assert r.status_code == 422 and "POSITIVA" in r.json()["detail"]
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM certidoes").fetchone()[0] == 0
    c.close()


def test_corrigido_nao_passa_por_cima_do_cnpj_fora_do_cadastro(client_admin, monkeypatch):
    _texto(monkeypatch, "federal-epsilon")
    r = _corrigir(client_admin, tipo="federal")
    assert r.status_code == 422 and "não é de nenhuma empresa do cadastro" in r.json()["detail"]
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM certidoes").fetchone()[0] == 0
    c.close()


def test_corrigido_sobre_leitura_implausivel_guarda_o_lido_e_a_recusa(client_admin, monkeypatch):
    import json
    _ocr(monkeypatch, _cndt_com_validade("21/12/2028"))
    r = _corrigir(client_admin, rota="/api/documentos/certidoes", validade="2026-12-21")
    assert r.status_code == 201 and r.json()["leitura"] == "manual", r.text
    [(antes, _depois)] = _auditoria_da_correcao(r.json()["id"])
    antes = json.loads(antes)
    assert (antes["recusa"], antes["validade"]) == ("datas-implausiveis", "2028-12-21")


def test_corrigido_repetida_e_409_sem_auditoria(client_admin, monkeypatch):
    _ocr(monkeypatch, "trabalhista-alfa")
    assert _corrigir(client_admin).status_code == 201
    r = _corrigir(client_admin)
    assert r.status_code == 409
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='certidao.correcao_manual'").fetchone()[0] == 1
    c.close()


def test_anexar_folha_que_cita_duas_empresas_nao_adivinha(client_admin, monkeypatch):
    # folha do consorcio com a lider no cabecalho: o nome mais longo nao decide, cai na fila humana
    c = db.get_conn()
    c.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
              "(2, 'Consórcio Integra BRT', '31200303000181', 'consorcio', 'Integra BRT')")
    c.commit(); c.close()
    _texto(monkeypatch, "CONSÓRCIO INTEGRA BRT LOTUFO ENGENHARIA E CONSTRUÇÕES LTDA 4.001.00108/2026 Per:0 Chapa - Nome")
    r = client_admin.post("/api/documentos/anexar/ler", files=_arq()).json()
    assert (r["ok"], r["motivo"]) == (False, "regularidade-sem-empresa")
    assert sorted(r["lidos"]["candidatas"]) == [1, 2]       # a escolha fica entre as que a folha cita
    assert client_admin.post("/api/documentos/anexar", files=_arq()).status_code == 422
    # Corrigir com uma das citadas grava; com outra do cadastro, nao (primeira revisao, 04/12/2026)
    c = db.get_conn()
    c.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
              "(3, 'Construtora Beta Ltda', '31200202000100', 'lotufo', 'Beta')")
    c.commit(); c.close()
    fora = client_admin.post("/api/documentos/regularidades", files=_arq(),
                             data={"entidade_id": "3", "competencia": "2026-08", "corrigido": "1"})
    assert fora.status_code == 422 and "não de Beta:" in fora.json()["detail"]
    g = client_admin.post("/api/documentos/regularidades", files=_arq(),
                          data={"entidade_id": "2", "competencia": "2026-08", "corrigido": "1"})
    assert g.status_code == 201 and g.json()["corrigido"] is True, g.text


# --- Corrigir a folha do DP (primeira e segunda revisoes da frente 0a, 04/12/2026) ---------------------------------

def _auditoria_da_folha(rid):
    import json
    c = db.get_conn()
    try:
        return [(json.loads(a), json.loads(d)) for a, d in c.execute(
            "SELECT antes, depois FROM audit_log WHERE acao='regularidade.correcao_manual' AND entidade_id=?",
            (str(rid),)).fetchall()]
    finally:
        c.close()


def _beta():
    c = db.get_conn()
    c.execute("INSERT INTO entidades (id, nome, cnpj, papel, nome_curto) VALUES "
              "(2, 'Construtora Beta Ltda', '31200202000100', 'lotufo', 'Beta')")
    c.commit(); c.close()


def test_folha_sem_empresa_corrigida_grava_com_a_auditoria_do_lido_e_do_escolhido(client_admin, monkeypatch):
    _texto(monkeypatch, "EMPRESA QUE NAO EXISTE LTDA 4.001.00108/2026 Per:0 Chapa - Nome")
    r = client_admin.post("/api/documentos/regularidades", files=_arq(),
                          data={"entidade_id": "1", "competencia": "2026-08", "corrigido": "1"})
    assert r.status_code == 201, r.text
    assert _auditoria_da_folha(r.json()["id"]) == [({"entidade_id": None, "competencia": "2026-08"},
                                                    {"entidade_id": 1, "competencia": "2026-08"})]


def test_folha_reconhecida_nao_vai_para_empresa_que_ela_nao_cita(client_admin, monkeypatch):
    _beta()
    _texto(monkeypatch, _FOLHA)                     # a folha e' da Lotufo
    r = client_admin.post("/api/documentos/regularidades", files=_arq(),
                          data={"entidade_id": "2", "competencia": "2026-08", "corrigido": "1"})
    assert r.status_code == 422
    assert r.json()["detail"] == ("A folha é de Lotufo Engenharia e Construções Ltda, não de Beta: "
                                  "confira o arquivo ou a empresa")
    # a mesma empresa que a leitura achou: grava sem auditoria de correcao
    g = client_admin.post("/api/documentos/regularidades", files=_arq(),
                          data={"entidade_id": "1", "competencia": "2026-08", "corrigido": "1"})
    assert g.status_code == 201 and g.json()["corrigido"] is False
    assert _auditoria_da_folha(g.json()["id"]) == []


def test_folha_que_so_traz_o_cnpj_tambem_confere_a_empresa(client_admin, monkeypatch):
    _beta()
    _texto(monkeypatch, "31.200.202/0001-00 Centro Custo:Todos 4.001.00108/2026 Per:0 Chapa - Nome")
    r = client_admin.post("/api/documentos/regularidades", files=_arq(), data={"entidade_id": "1"})
    assert r.status_code == 422 and "não de Lotufo" in r.json()["detail"]
    assert client_admin.post("/api/documentos/regularidades", files=_arq(), data={"entidade_id": "2"}).status_code == 201


def test_folha_que_cita_a_prefeitura_de_cuiaba_nao_e_recusada_como_certidao(client_admin, monkeypatch):
    # reconferencia: a secao de retencoes cita "PREFEITURA MUNICIPAL DE CUIABA", a assinatura da certidao municipal;
    # com o cabecalho da folha (a competencia), e' folha
    _texto(monkeypatch, _FOLHA + " Retenções: PREFEITURA MUNICIPAL DE CUIABÁ ISSQN")
    r = client_admin.post("/api/documentos/regularidades", files=_arq(), data={"entidade_id": "1", "competencia": "2026-08"})
    assert r.status_code == 201, r.text


def test_regularidade_recusa_pdf_que_e_certidao(client_admin, monkeypatch):
    # segunda revisao: a CNDT mandada como folha de 2026-10 dava 201
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 11, 20))
    _texto(monkeypatch, "trabalhista-alfa")
    r = client_admin.post("/api/documentos/regularidades", files=_arq(),
                          data={"entidade_id": "1", "competencia": "2026-10", "corrigido": "1"})
    assert r.status_code == 422
    assert r.json()["detail"] == "Este PDF é uma certidão (CNDT), não a folha do DP: anexe-o como certidão"
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM regularidades").fetchone()[0] == 0
    c.close()


# --- folha do DP que nao abre o PDF (issue #1071) -----------------------------------------------------------------
# O pacote do DP dos consorcios: pag. 1 o comprovante do CNO, a folha na 2a ou 3a, depois guias; 22 a 37 paginas.
# PDF de verdade (sem monkeypatch da leitura): o que se testa e' achar o cabecalho alem da 1a pagina.

def _pdf_de_paginas(textos):
    import pypdf
    w = pypdf.PdfWriter()
    for t in textos:
        w.append(pypdf.PdfReader(io.BytesIO(_pdf_com_texto(t))))
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


_PACOTE_DP = (["COMPROVANTE DE INSCRICAO NO CADASTRO NACIONAL DE OBRAS", "Resumo da folha - Centro Custo:Todos",
               "LOTUFO ENGENHARIA E CONSTRUCOES LTDA 4.001.00109/2026 Per:0 Chapa - Nome"]
              + ["GUIA DO FGTS DIGITAL"] * 19)


def test_folha_com_o_cabecalho_na_terceira_pagina_e_regularidade(client_admin, monkeypatch):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 16))
    pdf = _pdf_de_paginas(_PACOTE_DP)
    arq = {"arquivo": ("pacote do DP.pdf", pdf, "application/pdf")}
    r = client_admin.post("/api/documentos/anexar/ler", files=arq).json()
    assert r["ok"] is True and r["documento"] == "regularidade", r
    assert (r["leitura"]["competencia"], r["leitura"]["entidade_id"]) == ("2026-09", 1)
    g = client_admin.post("/api/documentos/anexar", files=arq)
    assert g.status_code == 201, g.text
    assert (g.json()["documento"], g.json()["competencia"], g.json()["entidade_id"]) == ("regularidade", "2026-09", 1)


def test_folha_com_o_cabecalho_na_segunda_pagina_e_reconhecida(client_admin):
    from app import documentos
    pdf = _pdf_de_paginas(["COMPROVANTE DE INSCRICAO NO CADASTRO NACIONAL DE OBRAS",
                           "LOTUFO ENGENHARIA E CONSTRUCOES LTDA 4.001.00110/2026 Per:0 Chapa - Nome"])
    c = db.get_conn()
    try:
        f = documentos.reconhecer_regularidade(c, pdf)
    finally:
        c.close()
    assert (f["competencia"], f["entidade_id"]) == ("2026-10", 1)


def test_cabecalho_alem_das_primeiras_paginas_nao_conta(client_admin):
    from app import documentos
    paginas = ["GUIA"] * documentos.PAGINAS_DA_FOLHA + ["LOTUFO 4.001.00110/2026 Per:0 Chapa - Nome"]
    assert documentos.competencia_do_pdf(_pdf_de_paginas(paginas)) is None


def test_pdf_longo_sem_folha_vira_regularidade_digitada(client_admin, monkeypatch):
    # sem o cabecalho e longo demais para certidao: a ficha pede empresa e competencia, em vez de so' "Descartar"
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 16))
    pdf = _pdf_de_paginas(["COMPROVANTE DE INSCRICAO NO CADASTRO NACIONAL DE OBRAS"] + ["GUIA DO FGTS DIGITAL"] * 21)
    arq = {"arquivo": ("pacote.pdf", pdf, "application/pdf")}
    r = client_admin.post("/api/documentos/anexar/ler", files=arq).json()
    assert (r["ok"], r["motivo"], r["digitavel"]) == (False, "pdf-longo", True)
    assert r["lidos"] == {"documento": "regularidade", "competencia": None, "candidatas": []}
    assert r["mensagem"].startswith("O PDF tem 22 páginas: não é uma certidão")
    assert "preencha manualmente" not in r["mensagem"]
    g = client_admin.post("/api/documentos/regularidades", files=arq, data={"entidade_id": "1", "competencia": "2026-10"})
    assert g.status_code == 201, g.text
    # a rota so' da certidao continua recusando (nao ha regularidade ali)
    assert client_admin.post("/api/documentos/certidoes/ler", files=arq).status_code == 422


# --- servidor ocupado lendo outros PDFs ---------------------------------------------------------------------------

class _Ocupadas:
    """As vagas de leitura ocupadas nas `vezes` primeiras tentativas; depois, livres."""
    def __init__(self, vezes):
        self.faltam = vezes

    def acquire(self, timeout):
        self.faltam -= 1
        return self.faltam < 0

    def release(self):
        pass


TENTE = "Há leituras de PDF demais em andamento — tente de novo em alguns segundos."


@pytest.mark.parametrize("vezes", [1, 2])
def test_servidor_ocupado_nao_deixa_entrar_a_folha_de_outra_empresa(client_admin, monkeypatch, vezes):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 16))
    _beta()
    arq = {"arquivo": ("folha.pdf", _pdf_de_paginas(_PACOTE_DP), "application/pdf")}
    monkeypatch.setattr(leitura_pdf, "_VAGAS", _Ocupadas(vezes))
    r = client_admin.post("/api/documentos/regularidades", files=arq, data={"entidade_id": "2"})
    assert (r.status_code, r.json()["detail"]) == (422, TENTE), r.text
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM regularidades").fetchone()[0] == 0
    c.close()
    monkeypatch.setattr(leitura_pdf, "_VAGAS", _Ocupadas(0))
    r = client_admin.post("/api/documentos/regularidades", files=arq, data={"entidade_id": "2"})
    assert r.status_code == 422 and r.json()["detail"].startswith("A folha é de ")


@pytest.mark.parametrize("rota", ["/api/documentos/anexar/ler", "/api/documentos/anexar"])
def test_servidor_ocupado_nao_recusa_a_folha_certa_como_outra_coisa(client_admin, monkeypatch, rota):
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 12, 16))
    arq = {"arquivo": ("folha.pdf", _pdf_de_paginas(_PACOTE_DP), "application/pdf")}
    monkeypatch.setattr(leitura_pdf, "_VAGAS", _Ocupadas(1))
    r = client_admin.post(rota, files=arq)
    assert (r.status_code, r.json()["detail"]) == (422, TENTE), r.text
    assert client_admin.post(rota, files=arq).json()["documento"] == "regularidade"


@pytest.mark.parametrize("ocupada", ["_VAGA_OCR", "_VAGAS"])
def test_servidor_ocupado_no_ocr_pede_para_tentar_de_novo(client_admin, monkeypatch, ocupada):
    monkeypatch.setattr(leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: "")
    monkeypatch.setattr(leitura_pdf, "paginas_iniciais_com_limite", lambda pdf, quantas: [""])
    monkeypatch.setattr(leitura_pdf, "configuracao_ocr", lambda: ("tesseract", "tessdata"))
    monkeypatch.setattr(leitura_pdf, ocupada, _Ocupadas(1))
    r = client_admin.post("/api/documentos/certidoes/ler", files=_arq())
    assert (r.status_code, r.json().get("detail")) == (422, TENTE), r.text
    # a capa do SMO, que e' uma conferencia a mais, segue sem o OCR
    monkeypatch.setattr(leitura_pdf, ocupada, _Ocupadas(1))
    assert leitura_pdf.paginas_por_ocr_com_limite(b"%PDF-") is None

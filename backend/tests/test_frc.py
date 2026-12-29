"""FRC gerada pela dashboard (2026-10-09): a FRC do consorcio do cadastro de exemplo (Obra Consorcio, 14a medicao
de execucao) reproduzida a partir das quatro notas, checklist que bloqueia, numeracao e a FRC assinada no envio.

As notas sao textos de fixture (uma da empresa propria pelo portal de Cuiaba, outra da consorciada Beta pelo
Centi) com numero, municipio, CNPJ e valores trocados pelos do espelho de exemplo (R$ 10.000.000,07 cheio:
Cuiaba 60% e Varzea Grande 40%, metade para cada empresa). INSS/ISS/IRRF seguem a regra do espelho (11% e 5%
sobre 40%, 1,2% sobre o total). O cadastro da FRC do consorcio de exemplo e' semeado pelo proprio teste: em
producao ele mora na migracao 032."""
import io
import json
import os

import openpyxl
import pypdf
import pytest

from app import (arquivos, cadastro_aplicar, cadastro_arquivos, db, espelho, espelhos, frc, leitura_pdf, medicoes, notas, notas_envio,
                 protocolo)
from tests import ficticios
from tests.conftest import CADASTRO_EXEMPLO, _pdf_com_texto
from tests.test_notas import (CNPJ_BETA, CNPJ_PROPRIA, _fixture, _texto, conn, integra, par_integra,  # noqa: F401  (fixtures)
                              usuario)

# Gera PDF com a fonte da lista de candidatas de app/carta.py (Liberation Sans no Linux da CI).
pytestmark = pytest.mark.pdf

LOTUFO, BETA = CNPJ_PROPRIA, CNPJ_BETA
CONSORCIO = "consorcio-exemplo"
ULTIMA = 40                      # a ultima FRC emitida antes do sistema: a primeira gerada sai 41
# (empresa, numero, municipio, bruto, inss, iss, irrf), em centavos. A ultima e' do leiaute de Cuiaba. O cheio
# (R$ 10.000.000,07) tem centavos: a metade de Varzea Grande cai em .5 e o ISS/INSS/IRRF truncam.
NOTAS_FRC = [
    ("beta", 20260000204, "Várzea Grande", 200000001, 8800000, 4000000, 2400000),
    ("beta", 20260000205, "Cuiabá", 300000002, 13200000, 6000000, 3600000),
    ("lotufo", 2284, "Cuiabá", 300000002, 13200000, 6000000, 3600000),
    ("lotufo", 2286, "Várzea Grande", 200000002, 8800000, 4000000, 2400000),
]
DADOS_FRC = {
    "logo": None,
    "prestador": {"razao_social": "CONSÓRCIO EXEMPLO", "endereco": "RUA DE EXEMPLO, 100, SALA 1, BAIRRO EXEMPLO,",
                  "municipio": "CUIABÁ - MT / BRASIL", "cep": "00000-000", "cnpj": "31.200.303/0001-81",
                  "inscricao_municipal": "123456", "telefone": "(00) 0000-0000", "email": "contato@exemplo.com.br"},
    "tomador": {"razao_social": "SECRETARIA DE EXEMPLO", "endereco": "AV. DE EXEMPLO", "municipio": "CUIABÁ - MT / BRASIL",
                "cep": "00000-001", "cnpj": "31.300.101/0001-01", "inscricao_municipal": "654321",
                "telefone": "(00) 0000-0001", "email": "contato@exemplo.gov.br"},
    "descricao": {
        "execucao": "{n}ª MEDIÇÃO DE CONTRATO - PERÍODO DE {inicio} A {fim} - OBRAS DE EXEMPLO, CONFORME IC 002/2025.",
        "reajuste": "REAJUSTE DA {n}ª MEDIÇÃO DE CONTRATO - PERÍODO DE {inicio} A {fim} - OBRAS DE EXEMPLO."},
    "rotulo_empresa": "RAZÃO SOCIAL",
    "consorciadas": [{"chave": "lotufo", "cnpj": "31.200.101/0001-30", "razao_social": "CONSTRUTORA EXEMPLO LTDA"},
                     {"chave": "beta", "cnpj": "31.200.202/0001-00", "razao_social": "ENGENHARIA BETA S.A."}],
}


def _semear_frc(conn, ultimo=ULTIMA, **dados):
    """O cadastro da FRC do Consorcio Exemplo (formulario A) gravado direto, sem logo, por cima do frc.yaml."""
    conn.execute("INSERT OR REPLACE INTO frc_consorcios (consorcio, formulario, ultimo_anterior, dados) "
                 "VALUES (?, 'A', ?, ?)", (CONSORCIO, ultimo, json.dumps({**DADOS_FRC, **dados}, ensure_ascii=False)))
    conn.commit()


def _cuiaba(cnpj, numero, municipio, bruto, inss, iss, irrf) -> str:
    f = espelho._fmt
    ret = inss + iss + irrf
    t = _fixture("3102-integra-vg.txt").replace(LOTUFO, cnpj)
    t = t.replace("Número da Nota Fiscal\n3102", f"Número da Nota Fiscal\n{numero}").replace("Várzea Grande", municipio)
    t = t.replace("12ª MEDIÇÃO", "14ª MEDIÇÃO").replace("PERÍODO DE 01/06/2026 A 30/06/2026", "PERÍODO DE 01/08/2026 A 31/08/2026")
    t = t.replace("R$846.788,31", "R$" + f(bruto)).replace("Vl. ISSQN: R$16.935,77", "Vl. ISSQN: R$" + f(iss))
    t = t.replace("Vl. IRRF: R$10.161,45", "Vl. IRRF: R$" + f(irrf)).replace("Vl. CP Retido: R$37.258,68", "Vl. CP Retido: R$" + f(inss))
    return t.replace("R$64.355,90 R$2.876,20 R$319,58 R$782.432,41 R$782.432,41",
                     f"R${f(ret)} R$2.876,20 R$319,58 R${f(bruto - ret)} R${f(bruto - ret)}")


def _centi(numero, municipio, bruto, inss, iss, irrf) -> str:
    f = espelho._fmt
    t = _fixture("2026812-integra-beta-vg.txt").replace("20260000812", str(numero))   # tambem na chave de acesso
    t = t.replace("VÁRZEA GRANDE - MT", municipio.upper() + " - MT").replace("11ª MEDIÇÃO", "14ª MEDIÇÃO")
    t = t.replace("PERÍODO DE 01/05/2026 A 31/05/2026", "PERÍODO DE 01/08/2026 A 31/08/2026")
    for de, para in (("914.477,97", bruto), ("40.237,02", inss), ("10.973,73", irrf), ("51.210,75", inss + irrf),
                     ("18.289,56", iss), ("844.977,66", bruto - inss - irrf - iss)):
        t = t.replace(de, f(para))
    return t


def _texto_da(nota) -> str:
    empresa, numero, municipio, *v = nota
    if empresa == "beta":
        return _centi(numero, municipio, *v)
    return _cuiaba(LOTUFO, numero, municipio, *v)


def _soma(i: int) -> int:
    return sum(n[i] for n in NOTAS_FRC)


@pytest.fixture
def consorcio14(conn, usuario):  # noqa: F811
    """Cadastro de exemplo, FRC do consorcio semeada, espelho da 14a com o cheio de R$ 10.000.000,07."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _semear_frc(conn)
    return _medicao14(conn, usuario)


def _medicao14(conn, usuario):  # noqa: F811
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 14, "2026-08", {"medicao": _soma(3)})
    mid = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                       "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid)
    return cid, mid


def _anexar(conn, usuario, mid, _texto, lista):  # noqa: F811
    out = []
    for i, nota in enumerate(lista):
        _texto(_texto_da(nota))
        out.append(notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {nota[1]}"), f"NFSE {i}.pdf"))
    return out


def test_frc_reproduzida_das_quatro_notas(conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    s = frc.situacao(conn, mid)
    assert s["disponivel"] and (s["ultima"], s["sugerido"]) == (ULTIMA, ULTIMA + 1) and s["frc"] is None
    assert [(i["empresa"], i["municipio"]) for i in s["itens"]] == [
        ("Exemplo", "Cuiabá"), ("Beta", "Cuiabá"), ("Exemplo", "Várzea Grande"), ("Beta", "Várzea Grande")]
    r = _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assert [x["frc_gerada"] for x in r] == [None] * 3 + [ULTIMA + 1]      # a ultima nota gera sozinha, com ultima + 1
    s = frc.situacao(conn, mid)
    assert s["completa"] and s["bloqueio"] is None and s["frc"]["numero"] == ULTIMA + 1 and s["ultima"] == ULTIMA + 1
    assert all(i["situacao"] == "anexada" for i in s["itens"])
    assert {i["numero"] for i in s["itens"] if i["empresa"] == "Beta"} == {"2026204", "2026205"}
    f = conn.execute("SELECT * FROM frcs WHERE medicao_id=?", (mid,)).fetchone()
    bruto, inss, iss, irrf = _soma(3), _soma(4), _soma(5), _soma(6)
    liquido = bruto - inss - iss - irrf
    assert (f["bruto_centavos"], f["inss_centavos"], f["irrf_centavos"], f["iss_centavos"], f["liquido_centavos"]) == (
        1000000007, 44000000, 12000000, 20000000, 924000007) == (bruto, inss, irrf, iss, liquido)
    linhas = json.loads(f["notas"])
    assert [x["numero"] for x in linhas] == ["2284", "2286", "2026204", "2026205"]      # por consorciada, depois pelo numero
    assert [(x["bruto"], x["retencoes"], x["liquido"]) for x in linhas][-2:] == [(200000001, 15200000, 184800001),
                                                                                (300000002, 22800000, 277200002)]
    texto = frc.arquivo(conn, mid, "pdf").read_bytes()
    t = pypdf.PdfReader(io.BytesIO(texto)).pages[0].extract_text()
    for trecho in ("FATURA DE RECEBIMENTO DE CONSÓRCIO", f"{ULTIMA + 1:05d}", "GL.SGI.FRP.300", "CONSÓRCIO EXEMPLO",
                   "31.200.303/0001-81", "14ª MEDIÇÃO DE CONTRATO - PERÍODO DE 01/08/2026 A 31/08/2026",
                   "10.000.000,07", "440.000,00", "120.000,00", "200.000,00", "9.240.000,07", "2026204",
                   "ENGENHARIA BETA S.A.", "contato@exemplo.gov.br"):
        assert trecho in t, trecho
    wb = openpyxl.load_workbook(frc.arquivo(conn, mid, "xlsx"))
    valores = [c.value for linha in wb.active.iter_rows() for c in linha if c.value is not None]
    assert 9240000.07 in valores and f"{ULTIMA + 1:05d}" in valores and "2026204" in valores
    assert frc.nome_arquivo(conn, mid, "pdf") == f"FRC {ULTIMA + 1} - CONSÓRCIO EXEMPLO (14ª MEDIÇÃO).pdf"


def test_frc_do_cadastro_sai_com_o_logo_e_o_tomador_do_cadastro(conn, usuario, _texto):  # noqa: F811
    """Issue #110: sem semente da migracao, a FRC vem do frc.yaml (cadastro-exemplo). O logo, copiado para a pasta
    de dados pelo `cadastro aplicar`, vai no PDF e na planilha; o e-mail do tomador e' o do cadastro."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _, mid = _medicao14(conn, usuario)
    assert _anexar(conn, usuario, mid, _texto, NOTAS_FRC)[-1]["frc_gerada"] == ULTIMA + 1
    pagina = pypdf.PdfReader(io.BytesIO(frc.arquivo(conn, mid, "pdf").read_bytes())).pages[0]
    assert len(pagina.images) == 2 and "fiscal@exemplo.gov.br" in pagina.extract_text()      # logo e QR (#1098)
    assert len(openpyxl.load_workbook(frc.arquivo(conn, mid, "xlsx")).active._images) == 2


def test_frc_tem_a_cara_da_do_consorcio(conn, usuario, _texto, monkeypatch):  # noqa: F811
    """Issue #1098: a FRC gerada comparada com a que o consorcio faz na planilha. A grade ocupa a largura toda da pagina,
    a tabela do servico nao tem a coluna vazia entre SEQ. e a descricao, o logo vai no canto de cima a' esquerda e o QR
    a' direita (os dois do cadastro), e o nome do consorcio vai sob a linha de assinatura do meio."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _, mid = _medicao14(conn, usuario)
    imagens, linhas, caixas = [], [], []
    image, line, rect = frc._Pdf.image, frc._Pdf.line, frc._Pdf.rect

    def espia_imagem(self, nome, x=None, y=None, w=0, h=0, **k):
        imagens.append((x, y, w, h))
        return image(self, nome, x=x, y=y, w=w, h=h, **k)

    def espia_linha(self, x1, y1, x2, y2):
        linhas.append((x1, y1, x2, y2))
        return line(self, x1, y1, x2, y2)

    def espia_caixa(self, x, y, w, h, *a, **k):
        caixas.append((x, y, w, h))
        return rect(self, x, y, w, h, *a, **k)
    monkeypatch.setattr(frc._Pdf, "image", espia_imagem)
    monkeypatch.setattr(frc._Pdf, "line", espia_linha)
    monkeypatch.setattr(frc._Pdf, "rect", espia_caixa)
    assert _anexar(conn, usuario, mid, _texto, NOTAS_FRC)[-1]["frc_gerada"] == ULTIMA + 1

    assert min(c[0] for c in caixas) <= 6.5 and max(c[0] + c[2] for c in caixas) >= 202       # A4 de 210 mm
    (lx, ly, lw, lh), (qx, qy, qw, qh) = imagens
    assert lx + lw <= frc.CAB_X[0] and qx >= frc.CAB_X[1] and abs(qw - qh) < 0.01       # logo a' esquerda, QR a' direita
    assert frc.CAB[0] <= min(ly, qy) and max(ly + lh, qy + qh) <= frc.CAB[1]
    no_servico = sorted(x1 for x1, y1, x2, y2 in linhas if x1 == x2 and y1 <= 100 <= y2 and x1 > frc.X0)
    assert no_servico == list(frc.COL_SERV[1:-1]) and no_servico[0] < 20 and no_servico[1] > 130  # SEQ. | descricao

    t = pypdf.PdfReader(io.BytesIO(frc.arquivo(conn, mid, "pdf").read_bytes())).pages[0].extract_text()
    assert t.rstrip().endswith("CONSÓRCIO EXEMPLO")          # o nome sob a linha do meio, por ultimo na pagina
    ws = openpyxl.load_workbook(frc.arquivo(conn, mid, "xlsx")).active
    cab = next(linha for linha in ws.iter_rows() if linha[0].value == "SEQ.")
    assert cab[1].value == "DESCRIÇÃO DOS SERVIÇOS" and [c.value for c in cab if c.value is not None] == [
        "SEQ.", "DESCRIÇÃO DOS SERVIÇOS", "U.M.", "QTDE.", "V. UNITÁRIO", "VALOR TOTAL"]
    assert sum(1 for linha in ws.iter_rows() for c in linha if c.value == "CONSÓRCIO EXEMPLO") == 1


def test_frc_com_logo_que_nao_esta_na_pasta_de_dados_e_recusada(conn, usuario, _texto):  # noqa: F811
    """Deploy sem `cadastro aplicar` (issue #110): a linha antiga aponta para o logo que saiu do app. A FRC nao sai
    sem o papel timbrado: a geracao automatica nao gera e a manual explica o que falta."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    dados = json.loads(conn.execute("SELECT dados FROM frc_consorcios").fetchone()[0])
    conn.execute("UPDATE frc_consorcios SET dados=?", (json.dumps({**dados, "logo": "frc-integra-brt.jpg"}),))
    conn.commit()
    _, mid = _medicao14(conn, usuario)
    assert _anexar(conn, usuario, mid, _texto, NOTAS_FRC)[-1]["frc_gerada"] is None
    with pytest.raises(ValueError, match="Logo da FRC não encontrado na pasta de dados: aplique o cadastro"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)
    assert conn.execute("SELECT COUNT(*) FROM frcs").fetchone()[0] == 0
    conn.execute("UPDATE frc_consorcios SET dados=?", (json.dumps({**dados, "qr": "frc-qr-que-saiu.png"}),))
    conn.commit()
    with pytest.raises(ValueError, match="QR da FRC não encontrado na pasta de dados: aplique o cadastro"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)


def test_natureza_sem_descricao_no_cadastro_recusa_com_mensagem(conn, usuario, _texto):  # noqa: F811
    """O frc.yaml pode trazer so' as naturezas que o consorcio usa (Complexo Leblon nao tem projeto): medicao de
    natureza sem descricao nao gera, com a mensagem, sem estourar."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _semear_frc(conn, descricao={"reajuste": "REAJUSTE DA {n}ª MEDIÇÃO - {inicio} A {fim}"})
    _, mid = _medicao14(conn, usuario)
    assert _anexar(conn, usuario, mid, _texto, NOTAS_FRC)[-1]["frc_gerada"] is None
    with pytest.raises(ValueError, match="Cadastro da FRC sem descrição para 14ª medição"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)


def test_checklist_com_nota_faltando_bloqueia(conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC[:3])
    s = frc.situacao(conn, mid)
    assert not s["completa"] and s["frc"] is None
    assert s["bloqueio"] == "Falta 1 nota: Exemplo · Várzea Grande"
    with pytest.raises(ValueError, match="Exemplo"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)


def test_o_botao_de_gerar_tambem_espera_o_validar(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A nota com o INSS menor que o do espelho espera o "Validar" (#996). A geracao automatica ja' esperava; o botao gerava a
    fatura com o valor que a tela dizia estar errado."""
    _, mid = consorcio14
    lista = [(*n[:4], n[4] - 500_000, *n[5:]) if n[0] == "lotufo" and n[2] == "Cuiabá" else n for n in NOTAS_FRC]
    errada = next(n for n in lista if n not in NOTAS_FRC)
    _anexar(conn, usuario, mid, _texto, lista)
    s = frc.situacao(conn, mid)
    assert (s["completa"], s["frc"]) == (True, None)
    assert s["bloqueio"] == f"A nota {errada[1]} espera o Validar: a FRC é gerada depois dele"
    with pytest.raises(ValueError, match="espera o Validar"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)
    assert conn.execute("SELECT COUNT(*) FROM frcs WHERE medicao_id=?", (mid,)).fetchone()[0] == 0
    assert notas.validar(conn, usuario, mid, True)["frc_gerada"] == ULTIMA + 1
    assert frc.situacao(conn, mid)["bloqueio"] is None


def test_nota_sem_leitura_confiavel_bloqueia_e_rascunho_nao_conta(conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC[:3])
    # rascunho da ultima nota: mesmo nome de arquivo, sem numero no conteudo -> nao atende a saida
    _texto(_texto_da(NOTAS_FRC[3]).replace("Número da Nota Fiscal\n2286", "Número da Nota Fiscal\n0"))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("rascunho"), "NFSE 2286.pdf")
    s = frc.situacao(conn, mid)
    assert [x["motivo"] for x in s["nao_lidas"]] == ["sem-numero"] and not s["completa"]
    # a nota de verdade, com o liquido impresso que nao fecha com bruto - retencoes
    _texto(_texto_da(NOTAS_FRC[3]).replace("R$1.848.000,02 R$1.848.000,02", "R$1.848.000,03 R$1.848.000,03"))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("2286 errada"), "NFSE 2286.pdf")
    assert r["frc_gerada"] is None
    s = frc.situacao(conn, mid)
    assert s["completa"] and s["frc"] is None
    assert s["bloqueio"].startswith("Nota sem leitura confiável — NF 2286 (Exemplo)")
    with pytest.raises(ValueError, match="sem leitura confiável"):
        frc.gerar(conn, usuario, mid, ULTIMA + 1)


def test_arrastar_de_novo_rele_a_nota_que_nao_tinha_sido_lida(conn, usuario, consorcio14, _texto):  # noqa: F811
    # 09/10/2026: as notas novas da consorciada chegaram antes do leitor conhecer o modelo; a pessoa arrasta o
    # MESMO PDF de novo depois da correcao e a nota passa a contar (e a FRC sai sozinha)
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC[:3])
    _texto("NOTA FISCAL DE SERVIÇOS ELETRÔNICA\nleiaute que o leitor ainda nao conhece")
    a = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 2286"), "NFSE 2286.pdf")
    assert not a["leitura"]["ok"] and a["frc_gerada"] is None and not frc.situacao(conn, mid)["completa"]
    _texto(_texto_da(NOTAS_FRC[3]))
    b = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 2286"), "NFSE 2286.pdf")
    assert b["repetido"] and b["documento_id"] == a["documento_id"]
    assert b["frc_gerada"] == ULTIMA + 1 and frc.situacao(conn, mid)["completa"]


def test_numero_sugerido_e_ultima_registrada(conn, usuario, consorcio14, _texto):  # noqa: F811
    cid, mid = consorcio14
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assert frc.ultima(conn, CONSORCIO) == n
    frc.gerar(conn, usuario, mid, n + 8)                  # numero digitado: gera de novo e a ultima acompanha
    s = frc.situacao(conn, mid)
    assert (s["frc"]["numero"], s["ultima"], s["sugerido"]) == (n + 8, n + 8, n + 8)
    assert conn.execute("SELECT COUNT(*) FROM frcs WHERE medicao_id=? AND substituida_em IS NOT NULL",
                        (mid,)).fetchone()[0] == 1
    frc.gerar(conn, usuario, mid, n)                      # volta ao n: a n + 8 foi substituida
    assert frc.ultima(conn, CONSORCIO) == n
    outra = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 15, "tipo": "execucao", "competencia": "2026-09"})
    assert frc.situacao(conn, outra)["sugerido"] == n + 1
    # o mesmo numero em outra medicao do consorcio e' recusado (aqui a outra nem tem as notas: o numero vem antes)
    conn.execute("INSERT INTO frcs (medicao_id, consorcio, numero, data_geracao, bruto_centavos, inss_centavos, "
                 "irrf_centavos, iss_centavos, liquido_centavos, notas, pdf, pdf_sha256, xlsx, xlsx_sha256) "
                 "VALUES (?, ?, ?, '2026-10-09', 0, 0, 0, 0, 0, '[]', 'x', 'x', 'x', 'x')", (outra, CONSORCIO, n + 1))
    conn.commit()
    with pytest.raises(ValueError, match=f"FRC nº {n + 1} já é a da 15ª Medição"):
        frc.gerar(conn, usuario, mid, n + 1)


def test_frc_gerada_nao_satisfaz_o_envio_e_a_assinada_sim(conn, usuario, consorcio14, _texto):  # noqa: F811
    cid, mid = consorcio14
    n = ULTIMA + 1
    c = protocolo._contrato(conn, cid)
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    # issue #148: sem FRC gerada, a etapa 4 manda gerar na etapa 3 e nao oferece baixar nada
    itens, _, _ = notas_envio._itens(conn, c, "sinfra", [m], __import__("datetime").date(2026, 10, 9))
    item = next(i for i in itens if i["chave"] == f"frc:{mid}")
    assert item["frc_gerada"] is None and item["detalhe"].startswith("Falta a FRC assinada: gere na etapa 3")
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assert frc.situacao(conn, mid)["frc"] is not None
    assert protocolo.faltas_consorcio(conn, c, [m]) == ["14ª Medição: FRC assinada não anexada"]
    itens, _, _ = notas_envio._itens(conn, c, "sinfra", [m], __import__("datetime").date(2026, 10, 9))
    item = next(i for i in itens if i["chave"] == f"frc:{mid}")
    assert (item["estado"], item["acao"]) == ("falta", "anexar_frc")
    # issue #148: a etapa 4 diz que falta a assinada e oferece baixar a gerada
    assert item["frc_gerada"] == n
    assert item["detalhe"] == "Falta a assinada: baixe a FRC gerada, assine no DocuSign e anexe aqui"
    assert next(i for i in itens if i["chave"] == "consorcio")["estado"] == "ok"
    # FRC desatualizada (as notas mudaram depois dela): nao se oferece para assinar, manda gerar de novo
    linhas = conn.execute("SELECT notas FROM frcs WHERE medicao_id=? AND substituida_em IS NULL", (mid,)).fetchone()[0]
    conn.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
    conn.commit()
    itens, _, _ = notas_envio._itens(conn, c, "sinfra", [m], __import__("datetime").date(2026, 10, 9))
    item = next(i for i in itens if i["chave"] == f"frc:{mid}")
    assert item["frc_gerada"] is None and "gere de novo na etapa 3" in item["detalhe"]
    conn.execute("UPDATE frcs SET notas=? WHERE medicao_id=? AND substituida_em IS NULL", (linhas, mid))
    conn.commit()
    _texto(_texto_da_frc(conn, mid))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("assinada"), f"FRC {n} assinada.pdf", tipo_doc="fatura")
    assert protocolo.faltas_consorcio(conn, c, [m]) == []
    itens, _, _ = notas_envio._itens(conn, c, "sinfra", [m], __import__("datetime").date(2026, 10, 9))
    item = next(i for i in itens if i["chave"] == f"frc:{mid}")
    assert (item["estado"], item["detalhe"]) == ("ok", f"Assinada anexada · FRC {n} assinada.pdf")
    assert frc.situacao(conn, mid)["assinada"] is True


def _item_frc(conn, cid, mid):
    c = protocolo._contrato(conn, cid)
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    itens, _, _ = notas_envio._itens(conn, c, "sinfra", [m], __import__("datetime").date(2026, 10, 9))
    return next(i for i in itens if i["chave"] == f"frc:{mid}"), protocolo.faltas_consorcio(conn, c, [m])


def _texto_da_frc(conn, mid) -> str:
    """O texto do PDF da FRC vigente, como o DocuSign o devolve assinado (o texto e' o mesmo)."""
    p = frc.arquivo(conn, mid, "pdf")
    return pypdf.PdfReader(io.BytesIO(p.read_bytes())).pages[0].extract_text() if p else "qualquer coisa"


CARIMBO = "Docusign Envelope ID: 1A2B3C4D-0000-4000-8000-00000000000A\n"


def _assinar(conn, usuario, mid, _texto, nome, texto=None):  # noqa: F811
    _texto(texto if texto is not None else CARIMBO + _texto_da_frc(conn, mid))
    return notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(nome), nome, tipo_doc="fatura")


def test_assinada_de_frc_substituida_nao_deixa_o_item_pronto(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #169: a assinada fica ligada a' FRC que ela assina; gerada de novo (mesmo numero), a anexada nao vale."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    primeira = conn.execute("SELECT id FROM frcs WHERE medicao_id=? AND substituida_em IS NULL", (mid,)).fetchone()[0]
    velha = _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")["documento_id"]
    assert conn.execute("SELECT frc_id FROM medicao_documentos WHERE id=?", (velha,)).fetchone()[0] == primeira
    assert _item_frc(conn, cid, mid)[0]["estado"] == "ok"
    conn.execute("UPDATE frcs SET notas='[]' WHERE id=?", (primeira,))
    conn.commit()
    frc.gerar(conn, usuario, mid, n)                       # notas trocadas, FRC gerada de novo: a assinada e' da velha
    item, faltas = _item_frc(conn, cid, mid)
    recusa = f"A FRC assinada anexada não é a da FRC nº {n} vigente: baixe a FRC gerada, assine no DocuSign e anexe aqui"
    assert (item["estado"], item["acao"], item["detalhe"], item["frc_gerada"]) == ("falta", "anexar_frc", recusa, n)
    assert faltas == []                                    # nao e' "nao anexada": e' bloqueio (protocolo.frc_recusadas)
    s = frc.situacao(conn, mid)
    assert (s["assinada"], s["assinada_recusa"]) == (False, recusa)
    a = frc.assinada(conn, mid)
    assert (a["controla"], a["documento"], a["recusa"], a["frc"]["numero"]) == (True, None, recusa, n)
    assert item["bloqueia"] is True
    assert protocolo._docs_nota(conn, [mid])[-1]["tipo_doc"] == "nfs"      # a velha nao vai no envio
    nova = _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada de novo.pdf")["documento_id"]
    item, faltas = _item_frc(conn, cid, mid)
    assert (item["estado"], item["detalhe"], faltas) == ("ok", f"Assinada anexada · FRC {n} assinada de novo.pdf", [])
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid]) if d["tipo_doc"] == "fatura"] == [nova]


def test_gerar_de_novo_sem_nada_mudar_mantem_a_assinada(conn, usuario, consorcio14, _texto, monkeypatch):  # noqa: F811
    """Um clique por engano em "Gerar novamente" fazia a diretoria assinar outra vez um documento igual. O que muda de verdade
    (o numero, o periodo, o cadastro) gera a nova; sem a assinada, gerar de novo segue como sempre."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    sem_assinada = frc.gerar(conn, usuario, mid, n)
    assert sem_assinada["mantida"] is False
    _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")
    amanha = frc.tempo.hoje_local() + __import__("datetime").timedelta(days=1)
    monkeypatch.setattr(frc.tempo, "hoje_local", lambda: amanha)            # a data de geracao nao conta como mudanca
    r = frc.gerar(conn, usuario, mid, n)
    assert (r["id"], r["mantida"]) == (sem_assinada["id"], True)
    assert frc.situacao(conn, mid)["assinada"] is True and _item_frc(conn, cid, mid)[0]["estado"] == "ok"
    monkeypatch.setattr(frc, "_periodo", lambda m, ck: ("2026-07-16", "2026-08-31"))
    assert frc.gerar(conn, usuario, mid, n)["mantida"] is False
    assert frc.situacao(conn, mid)["assinada"] is False


@pytest.mark.parametrize("imagem, outra", [("qr", "logo"), ("logo", "qr")])
def test_gerar_de_novo_com_a_imagem_do_consorcio_trocada_gera_a_nova(conn, usuario, _texto, imagem, outra):  # noqa: F811
    """O QR (ou o logo) trocado no cadastro nao muda nenhuma celula da planilha: "Gerar novamente" dizia que nada mudou, e a FRC
    assinada seguia com a imagem de antes."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _, mid = _medicao14(conn, usuario)
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")
    assert frc.gerar(conn, usuario, mid, n)["mantida"] is True
    dados = json.loads(conn.execute("SELECT dados FROM frc_consorcios").fetchone()[0])
    conn.execute("UPDATE frc_consorcios SET dados=?", (json.dumps({**dados, imagem: dados[outra]}),)); conn.commit()
    assert frc.gerar(conn, usuario, mid, n)["mantida"] is False
    assert frc.situacao(conn, mid)["assinada"] is False


# Issue #873: a consorciada Beta emite outra nota de Varzea Grande no lugar da primeira (mesmos valores, outro numero).
NOTA_TROCADA = ("beta", 20260000304, "Várzea Grande", 200000001, 8800000, 4000000, 2400000)
HOJE_873 = __import__("datetime").date(2026, 10, 9)


def _trocar_a_nota_da_beta(conn, usuario, mid, _texto):  # noqa: F811
    """As quatro notas, a FRC, a nota trocada, a FRC gerada de novo e a assinada dela. Devolve os ids dos documentos:
    (as quatro primeiras, a nova, a FRC assinada). O texto de cada PDF e' "nota <numero>", para achar no pacote."""
    n = ULTIMA + 1
    docs = []
    for nota in NOTAS_FRC:
        _texto(_texto_da(nota))
        docs.append(notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {nota[1]}"),
                                     f"NFSE {nota[1]}.pdf")["documento_id"])
    _texto(_texto_da(NOTA_TROCADA))
    nova = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {NOTA_TROCADA[1]}"),
                            f"NFSE {NOTA_TROCADA[1]}.pdf")["documento_id"]
    frc.gerar(conn, usuario, mid, n)
    assinada = _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")["documento_id"]
    return docs, nova, assinada


def test_nota_substituida_fica_na_medicao_e_nao_vai_ao_orgao(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #873: com duas notas da mesma empresa e municipio vale a ultima anexada, como na FRC. A antiga continua na
    medicao e nao sai nos anexos soltos do e-mail, na lista de numeros da carta nem no passo de envio da tela."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    docs, nova, assinada = _trocar_a_nota_da_beta(conn, usuario, mid, _texto)
    velha = docs[0]
    # a antiga nao se apaga: os cinco PDFs de nota continuam na medicao, e a FRC mostra a antiga como a que sobra
    guardados = [r[0] for r in conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs' "
                                            "AND arquivo IS NOT NULL ORDER BY id", (mid,))]
    assert guardados == [*docs, nova]
    assert [x["documento_id"] for x in frc.situacao(conn, mid)["sobras"]] == [velha]
    assert frc.fora_do_envio(conn, mid) == {velha}
    # a lista unica do envio: as quatro vigentes e a FRC assinada
    vao = protocolo._docs_nota(conn, [mid])
    assert [d["id"] for d in vao] == [*docs[1:], nova, assinada]
    # carta: a lista de numeros cita a nota nova e nao a antiga
    numeros = protocolo._numeros_nf(vao)
    assert "20260000304" in numeros and "20260000204" not in numeros
    # passo de envio da tela: quatro notas, sem a antiga
    c = protocolo._contrato(conn, cid)
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    itens, nfs, _ = notas_envio._itens(conn, c, "sinfra", [m], HOJE_873)
    item = next(i for i in itens if i["chave"] == "notas")
    assert item["rotulo"] == "Notas fiscais (4)" and "20260000204" not in item["detalhe"]
    assert sorted(x["numero"] for x in nfs) == ["20260000205", "20260000304", "2284", "2286"]
    assert next(i for i in itens if i["chave"] == "consorcio")["estado"] == "ok"
    # anexos soltos do e-mail (SINFRA): as quatro notas vigentes e a FRC assinada
    pid = protocolo.criar(conn, usuario["id"], cid, "nota", [mid], None)
    p = protocolo._linha(conn, pid)
    pv = protocolo.previa_envio(conn, [pid], hoje=HOJE_873)
    soltos = [a["nome"] for a in pv["anexos"] if a["origem"] in ("nota", "frc")]
    assert soltos == ["NFSE 20260000205.pdf", "NFSE 2284.pdf", "NFSE 2286.pdf", "NFSE 20260000304.pdf",
                      f"FRC {n} assinada.pdf"]
    assert pv["bloqueio"] is None and "notas fiscais" in pv["corpo"]
    assert protocolo.frc_recusadas(conn, p) == [] and not [
        x for x in protocolo.pendencias(conn, p, HOJE_873) if x["codigo"] in ("sem_nota", "consorcio")]


def _texto_do_pacote(conn, pid) -> str:
    p = protocolo._linha(conn, pid)
    return "\n".join(pg.extract_text() for pg in pypdf.PdfReader(str(arquivos.caminho_seguro(p["montado_arquivo"]))).pages)


def test_nota_substituida_nao_entra_no_pacote_nem_na_carta(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #873, no orgao em que as notas vao dentro do PDF unico (aqui, a familia prefeitura): o pacote montado e a
    carta levam a nota vigente. O pacote montado antes da troca fica bloqueado ate' montar de novo, e a nova montagem
    sai sem a nota antiga."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    conn.execute("UPDATE orgaos SET familia='prefeitura' WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (cid,))
    conn.commit()
    for nota in NOTAS_FRC:
        _texto(_texto_da(nota))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {nota[1]}"), f"NFSE {nota[1]}.pdf")
    _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")
    pid = protocolo.criar(conn, usuario["id"], cid, "unico", [mid], "7")
    protocolo.montar(conn, usuario["id"], pid, hoje=HOJE_873)
    assert "nota 20260000204" in _texto_do_pacote(conn, pid)
    # a Beta troca a nota de Varzea Grande: FRC gerada e assinada de novo
    _texto(_texto_da(NOTA_TROCADA))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {NOTA_TROCADA[1]}"), f"NFSE {NOTA_TROCADA[1]}.pdf")
    frc.gerar(conn, usuario, mid, n)
    assinada = _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada de novo.pdf")["documento_id"]
    # o pacote de antes leva a nota antiga e a FRC anterior: o envio espera montar de novo
    assert protocolo.frc_recusadas(conn, protocolo._linha(conn, pid)) == [protocolo.PACOTE_FRC_VELHA]
    assert protocolo.motivos_bloqueio(conn, protocolo._linha(conn, pid), HOJE_873) == [
        protocolo.PACOTE_FRC_VELHA, protocolo.PACOTE_NOTAS_MUDARAM]
    corpo = protocolo.corpo_padrao(conn, pid)
    assert "20260000304" in corpo and "20260000204" not in corpo
    protocolo.montar(conn, usuario["id"], pid, hoje=HOJE_873)
    texto = _texto_do_pacote(conn, pid)
    for numero in ("20260000205", "2284", "2286", "20260000304"):
        assert f"nota {numero}" in texto, numero
    assert "20260000204" not in texto
    p = protocolo._linha(conn, pid)
    assert json.loads(p["montado_frcs"]) == [assinada] and protocolo.frc_recusadas(conn, p) == []
    assert [x for x in notas_envio._paginas(conn, p, "prefeitura", {}, HOJE_873) if x.startswith("NF ")] == [
        "NF 20260000205", "NF 2284", "NF 2286", "NF 20260000304"]


def test_com_nota_esperada_em_falta_substituida_e_pdf_nao_identificado_ficam_fora(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A FRC ainda permite completar o que falta. O arquivo sem identificacao fiscal fica
    disponivel para conferencia, mas nao entra no pacote. A substituida tambem fica fora."""
    _, mid = consorcio14
    docs = [r["documento_id"] for r in _anexar(conn, usuario, mid, _texto, NOTAS_FRC[:3])]   # falta a 2286
    _texto("NOTA FISCAL DE SERVIÇOS ELETRÔNICA\nleiaute que o leitor ainda nao conhece")
    nao_lida = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("rascunho"), "rascunho.pdf")["documento_id"]
    # nota lida de CNPJ que o cadastro nao liga a nenhuma consorciada (a filial, por exemplo): pode ser a que falta
    _texto(_cuiaba(ficticios.mascara(ficticios.RIVOLI), 77, "Várzea Grande", 200000002, 8800000, 4000000, 2400000))
    estranha = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 77"), "NFSE 77.pdf")["documento_id"]
    assert [x["documento_id"] for x in frc.situacao(conn, mid)["sobras"]] == [estranha]
    assert frc.fora_do_envio(conn, mid) == set()
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid])] == [*docs, estranha]
    # a Beta troca a nota de Varzea Grande com a 2286 ainda em falta: a antiga ja' fica fora
    _texto(_texto_da(NOTA_TROCADA))
    nova = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 304"), "NFSE 304.pdf")["documento_id"]
    assert frc.fora_do_envio(conn, mid) == {docs[0]}
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid])] == [*docs[1:], estranha, nova]
    # a 2286 chega: as quatro esperadas atendidas, e o que sobra nao e' nota da FRC
    _texto(_texto_da(NOTAS_FRC[3]))
    ultima = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 2286"), "NFSE 2286.pdf")["documento_id"]
    assert frc.fora_do_envio(conn, mid) == {docs[0], nao_lida, estranha}
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid])] == [*docs[1:], nova, ultima]


def _pacote_da_prefeitura(conn, usuario, cid, mid, _texto, assinar: bool):  # noqa: F811
    """As quatro notas (a FRC sai sozinha), a assinada se pedida, e o pacote montado na familia prefeitura."""
    conn.execute("UPDATE orgaos SET familia='prefeitura' WHERE id=(SELECT orgao_id FROM contratos WHERE id=?)", (cid,))
    conn.commit()
    for nota in NOTAS_FRC:
        _texto(_texto_da(nota))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {nota[1]}"), f"NFSE {nota[1]}.pdf")
    if assinar:
        _assinar(conn, usuario, mid, _texto, f"FRC {ULTIMA + 1} assinada.pdf")
    pid = protocolo.criar(conn, usuario["id"], cid, "unico", [mid], "7")
    protocolo.montar(conn, usuario["id"], pid, hoje=HOJE_873)
    return pid


def test_pacote_montado_sem_a_assinada_bloqueia_quando_a_nota_e_trocada(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #873 (segunda revisao da PR): sem FRC assinada anexada, a regra da 041 nao segura o pacote velho. O pacote
    guarda as notas que levou (096): trocada a nota, o envio e o anexo do assinado esperam montar de novo, e a tela
    oferece o Montar de novo."""
    cid, mid = consorcio14
    pid = _pacote_da_prefeitura(conn, usuario, cid, mid, _texto, assinar=False)
    p = protocolo._linha(conn, pid)
    assert len(json.loads(p["montado_notas"])) == 4 and protocolo.notas_do_pacote_mudaram(conn, p) is None
    assert protocolo.bloqueio(conn, p, HOJE_873) is None
    _texto(_texto_da(NOTA_TROCADA))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {NOTA_TROCADA[1]}"), f"NFSE {NOTA_TROCADA[1]}.pdf")
    p = protocolo._linha(conn, pid)
    assert protocolo.motivos_bloqueio(conn, p, HOJE_873) == [protocolo.PACOTE_NOTAS_MUDARAM]
    with pytest.raises(ValueError, match="As notas que vão ao órgão mudaram"):
        protocolo.receber_assinado(conn, usuario["id"], pid, _pdf_com_texto("assinado do pacote de antes"))
    d = notas_envio.detalhe_envio(conn, pid, hoje=HOJE_873)
    assert d["bloqueio"] == protocolo.PACOTE_NOTAS_MUDARAM and d["remontar"] and d["remontar_liberado"]
    assert d["envio"]["situacao"] == "bloqueado" and "Pacote com as notas de antes: monte de novo" in d["envio"]["aviso"]
    protocolo.montar(conn, usuario["id"], pid, hoje=HOJE_873)
    texto = _texto_do_pacote(conn, pid)
    assert "nota 20260000304" in texto and "20260000204" not in texto
    assert protocolo.notas_do_pacote_mudaram(conn, protocolo._linha(conn, pid)) is None


def test_pacote_montado_antes_da_096_so_pede_montar_de_novo_com_nota_que_nao_vai(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #873: o pacote de antes da migracao 096 nao diz que notas levou. Sem nota sobrando na medicao ele segue
    valendo; com a nota trocada (o pacote pode ter a antiga dentro, mesmo com a FRC assinada vigente nele), o envio
    espera montar de novo."""
    cid, mid = consorcio14
    pid = _pacote_da_prefeitura(conn, usuario, cid, mid, _texto, assinar=True)
    conn.execute("UPDATE protocolos SET montado_notas=NULL WHERE id=?", (pid,))
    conn.commit()
    assert protocolo.motivos_bloqueio(conn, protocolo._linha(conn, pid), HOJE_873) == []
    # como ficou o pacote montado com a regra antiga: as cinco notas e a assinada da FRC vigente dentro
    _texto(_texto_da(NOTA_TROCADA))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {NOTA_TROCADA[1]}"), f"NFSE {NOTA_TROCADA[1]}.pdf")
    frc.gerar(conn, usuario, mid, ULTIMA + 1)
    assinada = _assinar(conn, usuario, mid, _texto, f"FRC {ULTIMA + 1} assinada de novo.pdf")["documento_id"]
    conn.execute("UPDATE protocolos SET montado_frcs=? WHERE id=?", (json.dumps([assinada]), pid))
    conn.commit()
    p = protocolo._linha(conn, pid)
    assert protocolo.frc_recusadas(conn, p) == []
    assert protocolo.motivos_bloqueio(conn, p, HOJE_873) == [protocolo.PACOTE_NOTAS_MUDARAM]


def test_obra_propria_e_medicao_sem_espelho_mandam_todas_as_notas(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #873: a regra da FRC so' vale onde ha' FRC. Medicao de consorcio sem espelho vigente e obra propria
    continuam mandando todos os PDFs de nota anexados."""
    cid, _ = consorcio14
    sem_espelho = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 50, "tipo": "execucao", "competencia": "2026-09"})
    propria = conn.execute("SELECT id FROM contratos WHERE entidade_id IS NULL OR entidade_id NOT IN "
                           "(SELECT consorcio_id FROM entidade_consorciadas) LIMIT 1").fetchone()[0]
    da_propria = medicoes.criar(conn, 1, {"contrato_id": propria, "numero": 50, "tipo": "execucao",
                                          "competencia": "2026-09"})
    for mid in (sem_espelho, da_propria):
        ids = []
        for k in (1, 2):
            rel, sha = arquivos.gravar_bytes("notas", _pdf_com_texto(f"nota {mid}-{k}"), "pdf")
            ids.append(conn.execute(
                "INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, "
                "tamanho, leitura) VALUES (?, 'operacao', 'nfs', ?, ?, ?, ?, ?, 10, ?)",
                (mid, f"NFSE {k}.pdf", str(k), sha, rel, sha,
                 json.dumps({"ok": True, "numero": k, "prestador_cnpj": BETA, "municipio": "Cuiabá"}))).lastrowid)
        conn.commit()
        assert frc.fora_do_envio(conn, mid) == set()
        assert [d["id"] for d in protocolo._docs_nota(conn, [mid])] == ids


def test_assinada_so_se_anexa_sobre_a_frc_vigente_atualizada(conn, usuario, consorcio14, _texto):  # noqa: F811
    cid, mid = consorcio14
    n = ULTIMA + 1
    with pytest.raises(ValueError, match="Gere a FRC na etapa 3"):
        _assinar(conn, usuario, mid, _texto, "FRC sem gerar.pdf")
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")
    # as notas mudaram depois da FRC: a assinada dela deixa de valer e outra nao se anexa ate' gerar de novo
    conn.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
    conn.commit()
    item, faltas = _item_frc(conn, cid, mid)
    assert (item["estado"], item["frc_gerada"], faltas) == ("falta", None, [])
    assert item["detalhe"] == (f"As notas mudaram depois da FRC nº {n}: gere de novo na etapa 3 (Nota fiscal), "
                               "assine no DocuSign e anexe aqui")
    with pytest.raises(ValueError, match=f"As notas mudaram depois da FRC nº {n}"):
        _assinar(conn, usuario, mid, _texto, "FRC outra.pdf")
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='fatura'",
                        (mid,)).fetchone()[0] == 1


def test_assinada_sem_vinculo_se_religa_ao_arrastar_de_novo_e_pdf_sem_texto_e_recusado(conn, usuario, consorcio14,
                                                                                         _texto):  # noqa: F811
    """Revisor adversarial na PR #179 (aviso 2): a assinada de antes da migracao 038 (sem vinculo) que assina a FRC
    vigente volta a valer quando o mesmo PDF e' arrastado de novo; PDF sem texto nao se confere e e' recusado."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    doc = _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")["documento_id"]
    conn.execute("UPDATE medicao_documentos SET frc_id=NULL WHERE id=?", (doc,))       # anexada antes da 038
    conn.commit()
    assert _item_frc(conn, cid, mid)[0]["estado"] == "falta"
    r = _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")                       # o mesmo arquivo
    assert (r["documento_id"], r["repetido"]) == (doc, True)
    assert _item_frc(conn, cid, mid)[0]["estado"] == "ok"
    with pytest.raises(ValueError, match="não tem texto para conferir"):
        _assinar(conn, usuario, mid, _texto, "FRC digitalizada.pdf", texto="")


def test_conferencia_da_assinada_por_palavra_inteira_e_falha_de_leitura_com_a_frase_dela(conn, usuario, consorcio14,
                                                                                          _texto, monkeypatch):  # noqa: F811
    """Revisor adversarial na PR #179 (rodada 2): o numero da nota dentro de outro numero (2284 em 122845) nao confere;
    leitor ocupado ou lento nao vira "digitalizacao": sobe a frase da leitura, que manda tentar de novo."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    assert "\n2284 " in certo
    with pytest.raises(ValueError, match="Este PDF não é a FRC nº"):
        _assinar(conn, usuario, mid, _texto, "FRC pedaco.pdf", texto=certo.replace("\n2284 ", "\n122845 "))
    def ocupado(pdf):
        raise leitura_pdf.TextoInadequado(leitura_pdf._LOTADO)
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", ocupado)
    with pytest.raises(leitura_pdf.TextoInadequado) as erro:
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("ocupado"), "FRC.pdf", tipo_doc="fatura")
    assert str(erro.value) == leitura_pdf._LOTADO and "não tem texto" not in str(erro.value)
    # quebras de linha do DocuSign no lugar dos espacos continuam conferindo
    assert _assinar(conn, usuario, mid, _texto, "FRC docusign.pdf", texto=certo.replace(" ", "\n"))["documento_id"]


def test_numero_e_valor_quebrados_pelo_docusign_conferem_sem_aceitar_pedaco(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Rodada 3 da PR #179 (S2): o DocuSign quebra numero e valor na coluna estreita ("10.000.\\n000,07", "22 84");
    a conferencia junta os pedacos, mas segue por palavra inteira: "122 84" nao e' a nota 2284."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    bruto = espelho._fmt(_soma(3))
    assert bruto == "10.000.000,07" and bruto in certo and "\n2284 " in certo and "00041" in certo
    quebrado = certo.replace(bruto, "10.000.\n000,0 7").replace("\n2284 ", "\n22 84 ").replace("00041", "000\n41")
    with pytest.raises(ValueError, match="Este PDF não é a FRC nº"):
        _assinar(conn, usuario, mid, _texto, "FRC pedaco.pdf", texto=quebrado.replace("\n22 84 ", "\n122 84 "))
    with pytest.raises(ValueError, match="Este PDF não é a FRC nº"):
        _assinar(conn, usuario, mid, _texto, "FRC colada.pdf", texto=quebrado.replace("\n22 84 ", "\n22 84,5 "))
    assert _assinar(conn, usuario, mid, _texto, "FRC docusign quebrada.pdf", texto=quebrado)["documento_id"]


def test_valor_colado_ao_rs_da_planilha_exportada_confere_sem_aceitar_pedaco(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #1027: a FRC feita na planilha e exportada para PDF traz o "R$" colado depois do valor ("10.000.000,07R$"),
    e o total bruto e o liquido nao eram achados. Colado ao "R$" confere; a palavra inteira continua valendo: o valor
    seguido de outro digito, de outra letra ou de ",5" nao confere."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    vig = frc._vigente(conn, mid)
    bruto, liquido = espelho._fmt(vig["bruto_centavos"]), espelho._fmt(vig["liquido_centavos"])
    assert bruto in certo and liquido in certo
    planilha = certo.replace(bruto, bruto + "R$").replace(liquido, liquido + "R$")
    assert not any(v + s in planilha for v in (bruto, liquido) for s in (" ", "\n"))
    for pedaco in (bruto + "9R$", bruto + "X", bruto + "R", bruto + ",5R$"):
        with pytest.raises(ValueError, match="Este PDF não é a FRC nº"):
            _assinar(conn, usuario, mid, _texto, "FRC pedaco.pdf", texto=planilha.replace(bruto + "R$", pedaco))
    assert _assinar(conn, usuario, mid, _texto, "FRC da planilha.pdf", texto=planilha)["documento_id"]


def _faturas(conn, mid) -> int:
    return conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='fatura'",
                        (mid,)).fetchone()[0]


def test_assinada_com_outro_numero_gera_de_novo_com_o_numero_dela_e_liga(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #1027, opcao A (decisao do dono de 16/12/2026): o consorcio numerou a FRC por fora e a assinada chega com
    outro numero que a gerada aqui, com as mesmas notas e os mesmos valores. O anexo gera de novo a FRC com o numero da
    assinada e liga a assinada a ela, numa acao so' e com a auditoria. Vale tambem com o numero quebrado pelo DocuSign
    e com o "R$" colado ao valor (planilha exportada para PDF)."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    velha = frc._vigente(conn, mid)
    assert velha["numero"] == ULTIMA + 1 and "00041" in certo
    bruto = espelho._fmt(velha["bruto_centavos"])
    por_fora = certo.replace("00041", "000\n43").replace(bruto, bruto + "R$")
    por_fora = por_fora.replace(frc._data_br(velha["data_geracao"]), "15/09/2026")
    r = _assinar(conn, usuario, mid, _texto, "FRC 43 assinada por fora.pdf", texto=por_fora)
    assert (r["frc_numero_anterior"], r["frc_renumerada"], r["frc_data_da_assinada"]) == (41, 43, True)
    nova = frc._vigente(conn, mid)
    assert nova["data_geracao"] == "2026-09-15"
    assert "15/09/2026" in _texto_da_frc(conn, mid)
    assert openpyxl.load_workbook(frc.arquivo(conn, mid, "xlsx")).active[frc.CELULA_DA_DATA].value == "15/09/2026"
    assert (nova["numero"], nova["bruto_centavos"], nova["liquido_centavos"]) \
        == (43, velha["bruto_centavos"], velha["liquido_centavos"])
    assert frc._mesmas_notas(json.loads(nova["notas"]), json.loads(velha["notas"]))
    assert conn.execute("SELECT substituida_em IS NOT NULL FROM frcs WHERE id=?", (velha["id"],)).fetchone()[0] == 1
    assert conn.execute("SELECT frc_id FROM medicao_documentos WHERE id=?", (r["documento_id"],)).fetchone()[0] == nova["id"]
    s = frc.situacao(conn, mid)
    assert (s["frc"]["numero"], s["assinada"], s["assinada_recusa"], s["frc"]["desatualizada"]) == (43, True, None, False)
    item, faltas = _item_frc(conn, cid, mid)
    assert (item["estado"], faltas) == ("ok", [])
    aud = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='frc.gerar' ORDER BY id DESC LIMIT 1").fetchone()
    assert json.loads(aud[0]) == {"numero": 41}
    depois = json.loads(aud[1])
    assert (depois["data_geracao"], depois["data_da_assinada"]) == ("2026-09-15", True)
    assert (depois["numero"], depois["pela_assinada"]) == (
        43, {"frc_id": velha["id"], "numero_gerado": 41, "documento": "FRC 43 assinada por fora.pdf"})
    # o numero seguinte sugerido parte da 43
    assert frc.ultima(conn, CONSORCIO) == 43


def test_data_da_assinada_so_com_rotulo_e_leitura_inequivoca():
    cab = "Número da Fatura Série Data de Geração\n00043 ÚNICA 15/09/2026"
    assert frc._data_da_assinada(cab + "\nData de Vencimento 22/10/2026").isoformat() == "2026-09-15"
    assert frc._data_da_assinada(cab.replace("00043", "000\n43") + "\nNatureza da Operação").isoformat() == "2026-09-15"
    for texto in ("Data de Vencimento 15/09/2026", "Data de Geração 31/02/2026", "Data de Geração 15/09/2100",
                  "Data de Geração 01/02/2025 ou 02/02/2025", "Data de Geração: 29/08/2026 a 10/09/2026",
                  cab + "\nData de Geração 16/09/2026", cab + " 16/09/2026", "Data de Geração 01/01/0026"):
        assert frc._data_da_assinada(texto) is None


def test_renumerada_sem_data_clara_mantem_a_data_de_hoje(conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    texto = _texto_da_frc(conn, mid).replace("00041", "00043") + "\nData de Geração 27/09/2025"
    r = _assinar(conn, usuario, mid, _texto, "FRC 43.pdf", texto=texto)
    assert r["frc_renumerada"] == 43 and r["frc_data_da_assinada"] is False
    assert frc._vigente(conn, mid)["data_geracao"] == frc.tempo.hoje_local().isoformat()


def test_assinada_com_outro_numero_so_passa_com_notas_e_valores_iguais(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Issue #1027: so' o numero pode diferir. Outro valor, outra nota, dois numeros de FRC no texto ou o numero
    que outra medicao ja' usa: recusa, e a FRC vigente fica como estava."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    vig = frc._vigente(conn, mid)
    bruto = espelho._fmt(vig["bruto_centavos"])
    outro = certo.replace("00041", "00043")
    for texto in (outro.replace(bruto, espelho._fmt(vig["bruto_centavos"] + 1)),     # outro valor
                  outro.replace("\n2284 ", "\n9999 "),                               # outra nota
                  outro + "\n00044"):                                              # dois numeros de FRC
        with pytest.raises(ValueError, match="Este PDF não é a FRC nº 41 vigente"):
            _assinar(conn, usuario, mid, _texto, "FRC por fora.pdf", texto=texto)
    # o numero 43 ja' e' a FRC de outra medicao do consorcio
    outra = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 15, "tipo": "execucao", "competencia": "2026-09"})
    conn.execute("INSERT INTO frcs (medicao_id, consorcio, numero, data_geracao, bruto_centavos, inss_centavos, "
                 "irrf_centavos, iss_centavos, liquido_centavos, notas, pdf, pdf_sha256, xlsx, xlsx_sha256) "
                 "VALUES (?, ?, 43, '2026-10-09', 0, 0, 0, 0, 0, '[]', 'x', 'x', 'x', 'x')", (outra, CONSORCIO))
    conn.commit()
    with pytest.raises(ValueError, match="Este PDF é a FRC nº 43, e a gerada pela dashboard é a nº 41: FRC nº 43 já é a "
                                         "da 15ª Medição"):
        _assinar(conn, usuario, mid, _texto, "FRC 43 por fora.pdf", texto=outro)
    assert (frc._vigente(conn, mid)["id"], _faturas(conn, mid)) == (vig["id"], 0)


def test_numero_da_assinada_so_conta_o_numero_com_zero_a_esquerda(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Segunda revisao (16/12/2026): telefone e inscricao de 5 digitos nao sao numero de FRC. A assinada com o numero
    em outro formato ("Nº 43") nao vira a FRC nº 98765; com "00043" e o mesmo telefone, vira a 43."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    certo = _texto_da_frc(conn, mid)
    resto = "\nCelular (65) 98765 4321 Insc. 12345"
    with pytest.raises(ValueError, match="Este PDF não é a FRC nº 41 vigente"):
        _assinar(conn, usuario, mid, _texto, "FRC por fora.pdf", texto=certo.replace("00041", "Nº 43") + resto)
    r = _assinar(conn, usuario, mid, _texto, "FRC 43.pdf", texto=certo.replace("00041", "00043") + resto)
    assert r["frc_renumerada"] == 43


def test_assinada_com_outro_numero_e_frc_gerada_de_novo_no_meio_e_recusada(conn, usuario, consorcio14, _texto,  # noqa: F811
                                                                             monkeypatch):
    """Issue #1027: a FRC e' gerada de novo por outra pessoa entre a leitura da assinada e a transacao do anexo; a
    troca de numero e' conferida sob o lock e recusa, sem deixar FRC nova nem assinada ligada."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    outro = _texto_da_frc(conn, mid).replace("00041", "00043")
    gravar = notas.arquivos.gravar_bytes

    def no_meio(pasta, *a, **k):          # o PDF da assinada vai ao disco depois do desenho da FRC nova
        if pasta == "notas":
            monkeypatch.setattr(notas.arquivos, "gravar_bytes", gravar)
            frc.gerar(conn, usuario, mid, 41)
        return gravar(pasta, *a, **k)
    monkeypatch.setattr(notas.arquivos, "gravar_bytes", no_meio)
    with pytest.raises(ValueError, match="A FRC mudou enquanto o PDF da assinada era lido"):
        _assinar(conn, usuario, mid, _texto, "FRC 43 por fora.pdf", texto=outro)
    assert (frc._vigente(conn, mid)["numero"], _faturas(conn, mid)) == (41, 0)
    assert conn.execute("SELECT COUNT(*) FROM frcs WHERE numero=43").fetchone()[0] == 0


def test_assinada_conferida_dentro_da_transacao_do_anexo(conn, usuario, consorcio14, _texto, monkeypatch):  # noqa: F811
    """Rodada 3 da PR #179 (S3): a FRC fica desatualizada entre a leitura do PDF e a gravacao (outra pessoa troca
    uma nota); a conferencia roda sob o BEGIN IMMEDIATE, depois disso, e recusa: nada fica ligado a' versao velha."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    gravar = notas.arquivos.gravar_bytes

    def no_meio(*a, **k):                  # roda entre a leitura do texto (fora) e a transacao do anexo
        conn.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
        conn.commit()
        return gravar(*a, **k)
    monkeypatch.setattr(notas.arquivos, "gravar_bytes", no_meio)
    with pytest.raises(ValueError, match="As notas mudaram depois da FRC nº"):
        _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='fatura'",
                        (mid,)).fetchone()[0] == 0


def test_pdf_corrompido_da_assinada_vira_frase_em_portugues(conn, usuario, consorcio14, _texto, monkeypatch):  # noqa: F811
    """Rodada 3 da PR #179 (aviso): PDF que o leitor nao abre nao mostra "PDF inválido (PdfReadError): ..."; a falha
    de fila (leitor ocupado) segue com a frase dela, que manda tentar de novo."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)

    def corrompido(pdf):                   # o que leitura_pdf.com_limite levanta quando o pypdf nao abre o arquivo
        raise ValueError("PDF inválido (PdfReadError): EOF marker not found")
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", corrompido)
    with pytest.raises(ValueError) as erro:
        notas.anexar_pdf(conn, usuario, mid, b"%PDF-1.4\nquebrado", "FRC quebrada.pdf", tipo_doc="fatura")
    assert str(erro.value) == frc.CORROMPIDO and not isinstance(erro.value, leitura_pdf.TextoInadequado)
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='fatura'",
                        (mid,)).fetchone()[0] == 0


def test_sem_espelho_a_assinada_feita_a_mao_e_recusada_e_o_envio_bloqueia(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Rodada 3 da PR #179 (S1, decisao de produto de 15/10/2026): medicao de consorcio sem espelho vigente nao gera FRC
    e a feita a' mao nao vale (a marca "sem formulario" nao existe no cadastro): o anexo e o envio ficam bloqueados."""
    cid, _ = consorcio14
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 50, "tipo": "execucao", "competencia": "2026-09"})
    assert frc.situacao(conn, mid)["bloqueio"] == "A medição não tem espelho vigente com as notas esperadas."
    with pytest.raises(ValueError, match="não tem espelho vigente com as notas esperadas: sem ele a dashboard não gera"):
        _assinar(conn, usuario, mid, _texto, "FRC 9 feita a mão.pdf", texto="FRC 00009 qualquer")
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='fatura'",
                        (mid,)).fetchone()[0] == 0
    a = frc.assinada(conn, mid)
    assert (a["controla"], a["documento"], a["recusa"]) == (True, None, frc.SEM_ESPELHO)
    item, faltas = _item_frc(conn, cid, mid)
    assert (item["estado"], item["bloqueia"], item["detalhe"]) == ("falta", True, frc.SEM_ESPELHO)
    assert not [f for f in faltas if "FRC" in f]           # nao e' pendencia justificavel: e' bloqueio
    c = protocolo._contrato(conn, cid)
    o = dict(conn.execute("SELECT * FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone())
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    env = notas_envio._envio(conn, c, "sinfra", o, [m], None, __import__("datetime").date(2026, 10, 9))
    assert env["situacao"] == "bloqueado" and "Sem espelho para a FRC" in env["aviso"]
    # anexada antes desta regra (sem vinculo) tambem nao vale nem vai no e-mail
    conn.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo) VALUES "
                 "(?, 'operacao', 'fatura', 'velha.pdf', 'velha', 'notas/velha.pdf')", (mid,))
    conn.commit()
    assert frc.assinada(conn, mid)["documento"] is None
    assert not [d for d in protocolo._docs_nota(conn, [mid]) if d["tipo_doc"] == "fatura"]
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    p = {"id": protocolo.criar(conn, 1, cid, "nota", [mid], None)}
    p = dict(conn.execute("SELECT * FROM protocolos WHERE id=?", (p["id"],)).fetchone())
    assert protocolo.frc_recusadas(conn, p) == [f"{medicoes.titulo(m)}: {frc.SEM_ESPELHO}"]


def test_baixar_frc_desatualizada_e_recusado(client_admin, _texto):  # noqa: F811
    """Issue #169: o download (botao da etapa 3 e link da etapa 4) nao entrega a FRC que ja' nao bate com as notas."""
    from app import db
    c = db.get_conn()
    try:
        cadastro_aplicar.aplicar(c, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
        _semear_frc(c)
        u = {"id": 1, "email": "admin@lotufo.com"}
        _, mid = _medicao14(c, u)
        _anexar(c, u, mid, _texto, NOTAS_FRC)
        for formato in ("pdf", "xlsx"):
            assert client_admin.get(f"/api/medicoes/{mid}/frc/{formato}").status_code == 200
        c.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
        c.commit()
        for formato in ("pdf", "xlsx"):
            r = client_admin.get(f"/api/medicoes/{mid}/frc/{formato}")
            assert r.status_code == 409 and r.json()["detail"] == (
                "As notas mudaram depois desta FRC: gere de novo na etapa 3 (Nota fiscal) antes de baixar")
    finally:
        c.close()


def test_consorcio_sem_formulario_e_obra_propria(conn, usuario):  # noqa: F811
    cad = cadastro_arquivos.preparar(CADASTRO_EXEMPLO)
    cadastro_aplicar.aplicar(conn, 1, {**cad, "frc": []}, ensaio=False)          # consorcio sem FRC no cadastro
    consorcio = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    mid = medicoes.criar(conn, 1, {"contrato_id": consorcio, "numero": 50, "tipo": "execucao", "competencia": "2026-09"})
    assert frc.situacao(conn, mid) == {"disponivel": False, "consorcio": "Consórcio Exemplo", "motivo": frc.INDISPONIVEL}
    with pytest.raises(ValueError, match="ainda não disponível"):
        frc.gerar(conn, usuario, mid, 1)
    # rodada 3 da PR #179 (S1): consorcio sem a FRC no cadastro nao aceita a feita a' mao e o envio bloqueia
    with pytest.raises(ValueError, match="A FRC deste consórcio não está no cadastro"):
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("assinada"), "FRC 9.pdf", tipo_doc="fatura")
    assert frc.assinada(conn, mid) == {"controla": True, "documento": None, "recusa": frc.SEM_CADASTRO, "frc": None}
    item, faltas = _item_frc(conn, consorcio, mid)
    assert (item["estado"], item["bloqueia"]) == ("falta", True) and not [f for f in faltas if "FRC" in f]
    c = protocolo._contrato(conn, consorcio)
    o = dict(conn.execute("SELECT * FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone())
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    env = notas_envio._envio(conn, c, "sinfra", o, [m], None, __import__("datetime").date(2026, 10, 9))
    assert env["situacao"] == "bloqueado" and "FRC fora do cadastro" in env["aviso"]
    propria = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    mid = medicoes.criar(conn, 1, {"contrato_id": propria, "numero": 50, "tipo": "execucao", "competencia": "2026-09"})
    assert frc.situacao(conn, mid)["disponivel"] is False and frc.situacao(conn, mid)["motivo"] is None
    # obra propria: a `fatura` entra como antes, sem vinculo e sem ler o PDF
    doc = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("fatura"), "Fatura.pdf", tipo_doc="fatura")["documento_id"]
    assert frc.assinada(conn, mid) == {"controla": False, "documento": {"id": doc, "nome": "Fatura.pdf"}, "recusa": None,
                                       "frc": None}


def test_rotas_da_frc(client_admin):
    """Obra propria: a FRC nao se aplica, baixar e' 404 e gerar e' 422 com o motivo."""
    from tests.conftest import novo_contrato
    cid = novo_contrato({"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra",
                         "valor_original": "100.000,00"})
    mid = client_admin.post(f"/api/contratos/{cid}/medicoes",
                            json={"numero": 1, "tipo": "execucao", "competencia": "2026-08"}).json()["id"]
    r = client_admin.get(f"/api/medicoes/{mid}/frc")
    assert r.status_code == 200 and r.json()["disponivel"] is False
    assert client_admin.get(f"/api/medicoes/{mid}/frc/pdf").status_code == 404
    assert client_admin.get(f"/api/medicoes/{mid}/frc/doc").status_code == 404
    r = client_admin.post(f"/api/medicoes/{mid}/frc", json={"numero": 22})
    assert r.status_code == 422 and "consórcio" in r.json()["detail"]
    assert client_admin.post(f"/api/medicoes/{mid}/frc", json={"numero": 0}).status_code == 422
    assert client_admin.get("/api/medicoes/99999/frc").status_code == 404


def test_numero_digitado_abaixo_da_semente_reproduz_a_frc_ja_emitida(conn, usuario, _texto):  # noqa: F811
    """Consorcio cuja ultima FRC antes do sistema e' alta (51) e cujo formulario tem outro rotulo e rodape: a
    gerada sozinha sai 52, e o numero digitado 50 (uma FRC emitida fora de ordem) a regera com o texto certo."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    _semear_frc(conn, ultimo=51, rotulo_empresa="EMPRESA CONSORCIADA",
                descricao={"execucao": "{n}° MEDIÇÃO DA OBRA DE EXEMPLO, PERÍODO {inicio} A {fim}. DADOS BANCÁRIOS: "
                                       "BANCO EXEMPLO AGENCIA: 0001-0 CONTA CORRENTE: 00000-0"})
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 28, "2026-08", {"medicao": _soma(3)})
    mid = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                       "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid)
    r = _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assert r[-1]["frc_gerada"] == 52
    frc.gerar(conn, usuario, mid, 50)
    f = conn.execute("SELECT * FROM frcs WHERE medicao_id=? AND substituida_em IS NULL", (mid,)).fetchone()
    assert (f["numero"], f["bruto_centavos"], f["liquido_centavos"]) == (50, 1000000007, 924000007)
    t = " ".join(pypdf.PdfReader(io.BytesIO(frc.arquivo(conn, mid, "pdf").read_bytes())).pages[0].extract_text().split())
    for trecho in ("00050", "CONSÓRCIO EXEMPLO", "EMPRESA CONSORCIADA", "ENGENHARIA BETA S.A.",
                   "28° MEDIÇÃO DA OBRA DE EXEMPLO, PERÍODO 01/08/2026 A 31/08/2026", "AGENCIA: 0001-0", "9.240.000,07"):
        assert trecho in t, trecho


def test_frc_usa_a_fonte_da_lista_e_cai_na_helvetica_sem_candidata(monkeypatch, tmp_path):
    from app import carta
    if carta.fonte_carta() is None:
        if os.environ.get("CI"):
            pytest.fail("CI sem fonte Unicode para a FRC: o job precisa da Liberation Sans (fonts-liberation)")
        pytest.skip("maquina sem Arial nem Liberation Sans")
    pdf = frc._Pdf()
    assert (pdf.fonte, pdf.unicode) == ("Frc", True)
    assert pdf.t("Obra – Medição") == "Obra – Medição"
    monkeypatch.setattr(carta, "_FONTES", ((tmp_path / "nao-existe.ttf", tmp_path / "nao-existe-negrito.ttf"),))
    monkeypatch.delenv("DASH_FONTE_CARTA", raising=False)
    monkeypatch.delenv("DASH_FONTE_CARTA_NEGRITO", raising=False)
    pdf = frc._Pdf()
    assert (pdf.fonte, pdf.unicode) == ("Helvetica", False)
    assert pdf.t("Obra – Medição") == "Obra - Medição"


def test_numero_tomado_durante_o_desenho_e_recusado_na_gravacao(conn, usuario, consorcio14, _texto, monkeypatch):  # noqa: F811
    """Segunda revisao de 10/12/2026: o numero e' conferido de novo sob o lock de escrita. Duas geracoes ao mesmo tempo
    (a FRC gerada sozinha por duas leituras de resposta, uma medicao cada) nao deixam duas FRCs vigentes com o mesmo
    numero: a que grava depois e' recusada e a FRC vigente da medicao fica como estava."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    n = frc.situacao(conn, mid)["frc"]["numero"]
    outra = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 15, "tipo": "execucao", "competencia": "2026-09"})
    desenhar = frc.desenhar_pdf

    def outra_gera_no_meio(doc):
        conn.execute("INSERT INTO frcs (medicao_id, consorcio, numero, data_geracao, bruto_centavos, inss_centavos, "
                     "irrf_centavos, iss_centavos, liquido_centavos, notas, pdf, pdf_sha256, xlsx, xlsx_sha256) "
                     "VALUES (?, ?, ?, '2026-10-09', 0, 0, 0, 0, 0, '[]', 'x', 'x', 'x', 'x')", (outra, CONSORCIO, n + 1))
        conn.commit()
        return desenhar(doc)
    monkeypatch.setattr(frc, "desenhar_pdf", outra_gera_no_meio)
    with pytest.raises(ValueError, match=f"FRC nº {n + 1} já é a da 15ª Medição"):
        frc.gerar(conn, usuario, mid, n + 1)
    assert frc.situacao(conn, mid)["frc"]["numero"] == n
    assert conn.execute("SELECT COUNT(*) FROM frcs WHERE numero=? AND substituida_em IS NULL", (n + 1,)).fetchone()[0] == 1


def test_frc_assinada_solta_primeiro_como_nota_passa_a_valer_como_fatura(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Sem marcar "É a fatura do consórcio", a assinada entra como nota sem leitura; solta de novo com a marca, conferida
    contra a FRC vigente, ela vale. A nota lida nao vira fatura, nem a fatura vira nota sem ser lida como nota."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    lida = conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs' ORDER BY id", (mid,)).fetchone()[0]
    pdf = _pdf_com_texto("frc assinada")
    _texto("FATURA DE RECEBIMENTO DE CONSORCIO\n" + "\n".join(frc.esperados(frc._vigente(conn, mid))))
    a = notas.anexar_pdf(conn, usuario, mid, pdf, "FRC assinada.pdf", "nfs")
    assert not frc.situacao(conn, mid)["assinada"]
    b = notas.anexar_pdf(conn, usuario, mid, pdf, "FRC assinada.pdf", "fatura")
    assert (b["documento_id"], b["repetido"]) == (a["documento_id"], False)
    assert frc.situacao(conn, mid)["assinada_documento"]["id"] == a["documento_id"]
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid]) if d["tipo_doc"] == "fatura"] == [a["documento_id"]]
    assert notas.anexar_pdf(conn, usuario, mid, pdf, "FRC assinada.pdf", "nfs")["repetido"]           # segue fatura
    assert frc.situacao(conn, mid)["assinada"]
    sha = conn.execute("SELECT item_id FROM medicao_documentos WHERE id=?", (lida,)).fetchone()[0]
    notas._gravar_documento(conn, usuario, mid, "notas/x.pdf", sha, 1, "x.pdf", "fatura", None)
    assert conn.execute("SELECT tipo_doc FROM medicao_documentos WHERE id=?", (lida,)).fetchone()[0] == "nfs"


def _cancelar_no_rm(conn, numero):
    from app import sincronizacao_rm
    nid = conn.execute("SELECT id FROM notas_fiscais WHERE numero=?", (str(numero),)).fetchone()[0]
    with db.mutacao(conn):
        conn.execute("UPDATE notas_fiscais SET situacao='cancelada', idmov=992 WHERE id=?", (nid,))
        sincronizacao_rm._desfazer_alocacoes_de_nf_cancelada(conn, nid, str(numero))


def test_cancelamento_retira_as_duas_impressoes_e_impede_reanexo(conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    _texto(_texto_da(NOTAS_FRC[2]))
    a, b = [notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(nome), nome + ".pdf")
            for nome in ("portal", "segunda via")]
    assert a["documento_id"] != b["documento_id"] and a["nota_id"] == b["nota_id"]
    _cancelar_no_rm(conn, 2284)
    assert protocolo._docs_nota(conn, [mid]) == []
    with pytest.raises(ValueError, match="cancelada"):
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("terceira via"), "terceira.pdf")
    assert conn.execute("SELECT count(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                        (mid,)).fetchone()[0] == 2


def test_cancelamento_invalida_a_frc_assinada_que_somava_a_nota(conn, usuario, consorcio14, _texto):  # noqa: F811
    cid, mid = consorcio14
    pid = _pacote_da_prefeitura(conn, usuario, cid, mid, _texto, assinar=True)
    assert frc.situacao(conn, mid)["assinada"]
    _cancelar_no_rm(conn, 2284)
    s = frc.situacao(conn, mid)
    assert not s["completa"] and s["frc"]["desatualizada"] and not s["assinada"]
    assert protocolo.notas_do_pacote_mudaram(conn, protocolo._linha(conn, pid))
    assert all(d["tipo_doc"] != "fatura" for d in protocolo._docs_nota(conn, [mid]))


@pytest.mark.parametrize("diferenca,status", [(0, "F"), (1, "F"), (0, "C")])
def test_pdf_da_mesma_nf_refeita_no_rm_exige_correspondencia_exata(conn, usuario, consorcio14, _texto, diferenca, status):  # noqa: F811
    _, mid = consorcio14
    anexo = _anexar(conn, usuario, mid, _texto, [NOTAS_FRC[2]])[0]
    from app import db, sincronizacao_rm
    with db.mutacao(conn):
        conn.execute("UPDATE notas_fiscais SET idmov=100, status_rm=?, situacao=? WHERE id=?",
                     (status, "cancelada" if status == "C" else "ativa", anexo["nota_id"]))
        nota = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (anexo["nota_id"],)).fetchone()
        sincronizacao_rm._marcar(conn, usuario["id"], None, [nota], [])
    assert conn.execute("SELECT situacao FROM notas_fiscais WHERE id=?", (anexo["nota_id"],)).fetchone()[0] == "cancelada"
    assert protocolo._docs_nota(conn, [mid]) == []
    novo = conn.execute("INSERT INTO notas_fiscais (coligada,idmov,numero,numero_int,emissao,valor_centavos,serie) "
                        "SELECT coligada,101,numero,numero_int,emissao,valor_centavos+?,serie FROM notas_fiscais WHERE id=?",
                        (diferenca, anexo["nota_id"])).lastrowid
    conn.commit()
    with db.mutacao(conn):
        notas.passar_pdf_ao_lancamento_novo(conn)       # a sincronizacao que trouxe o lancamento novo faz isto na mesma rodada
    vale = not diferenca        # cancelado ou apagado, o lancamento refeito igual e' a mesma nota (docs/adr/0015)
    assert [d["id"] for d in protocolo._docs_nota(conn, [mid])] == ([anexo["documento_id"]] if vale else [])
    if vale:
        _texto(_texto_da(NOTAS_FRC[2]))
        assert notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 2284"), "nota.pdf")["nota_id"] == novo


@pytest.mark.parametrize("manual_primeiro", [True, False])
def test_cancelamento_da_nota_manual_tambem_retira_a_via_lida(conn, usuario, consorcio14, _texto, manual_primeiro):  # noqa: F811
    from app import leitura_nfse
    _, mid = consorcio14
    conn.execute("UPDATE medicoes SET periodo_inicio='2026-07-01' WHERE id=?", (mid,))     # a nota de exemplo e' de julho
    conn.commit()
    nota = NOTAS_FRC[2]
    lida = leitura_nfse.ler(_texto_da(nota))
    # a nota do texto e' de julho, e a digitada nao pode ser anterior ao mes medido
    conn.execute("UPDATE medicoes SET competencia=? WHERE id=?", (lida["emissao"][:7], mid)); conn.commit()
    ids = []
    for manual in (manual_primeiro, not manual_primeiro):
        if manual:
            _texto("NOTA FISCAL DE SERVIÇOS ELETRÔNICA\nleiaute desconhecido")
            doc = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("via manual"), "manual.pdf")
            nf = notas.registrar_manual(conn, usuario, mid, doc["documento_id"], 2284, lida["emissao"], nota[3])
        else:
            nf = _anexar(conn, usuario, mid, _texto, [nota])[0]
        ids.append(nf["nota_id"])
    assert ids[0] == ids[1]
    _cancelar_no_rm(conn, 2284)
    assert not protocolo._docs_nota(conn, [mid])
    assert not any(i["situacao"] == "anexada" for i in frc.situacao(conn, mid)["itens"])


# --- a FRC sem assinatura solta no lugar da assinada --------------------------------------------------------------

GERADA = "sem assinatura"
NAO_VIGENTE = r"^Este PDF não é a FRC nº {} vigente .*: baixe a FRC gerada, assine no DocuSign"


def _frc_gerada(conn, mid) -> bytes:
    return frc.arquivo(conn, mid, "pdf").read_bytes()


def test_frc_gerada_solta_no_lugar_da_assinada_e_recusada(conn, usuario, consorcio14, _texto):  # noqa: F811
    """O PDF que "Baixar PDF" entrega traz o numero, os valores e as notas, e passava por assinado: agora e' recusado.
    O de uma FRC trocada manda baixar a vigente, e nada entra na medicao."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    primeira = _frc_gerada(conn, mid)
    _texto(_texto_da_frc(conn, mid))
    with pytest.raises(ValueError, match=GERADA):
        notas.anexar_no_par(conn, usuario, mid, primeira, f"FRC {n}.pdf", "fatura")
    frc.gerar(conn, usuario, mid, n + 1)            # gerada de novo com outro numero: a anterior nao renumera nada
    with pytest.raises(ValueError, match=NAO_VIGENTE.format(n + 1)):
        notas.anexar_pdf(conn, usuario, mid, primeira, f"FRC {n}.pdf", tipo_doc="fatura")
    assert (frc._vigente(conn, mid)["numero"], _faturas(conn, mid)) == (n + 1, 0)
    item, faltas = _item_frc(conn, cid, mid)
    assert item["estado"] == "falta" and faltas == ["14ª Medição: FRC assinada não anexada"]


def test_frc_gerada_antes_da_troca_da_nota_manda_baixar_a_vigente(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A FRC 41 gerada duas vezes, com a nota trocada no meio: quem solta o PDF velho nao e' mandado assina-lo; quem solta
    o de agora, sim."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    velha = _frc_gerada(conn, mid)
    _anexar(conn, usuario, mid, _texto, [NOTA_TROCADA])
    frc.gerar(conn, usuario, mid, ULTIMA + 1)
    for envia in (notas.anexar_no_par, notas.anexar_pdf):
        with pytest.raises(ValueError, match=NAO_VIGENTE.format(ULTIMA + 1)):
            envia(conn, usuario, mid, velha, "FRC 41.pdf", tipo_doc="fatura")
    with pytest.raises(ValueError, match=GERADA):
        notas.anexar_no_par(conn, usuario, mid, _frc_gerada(conn, mid), "FRC 41 (1).pdf", "fatura")
    assert _faturas(conn, mid) == 0


def test_frc_gerada_igual_a_vigente_manda_assinar(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Gerada de novo sem nada mudar: o PDF anterior imprime o mesmo que o vigente, e assina-lo serve."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    anterior = _frc_gerada(conn, mid) + b"\n%anterior"
    conn.execute("UPDATE frcs SET pdf_sha256=?", (arquivos.sha_de(anterior),))
    conn.commit()
    frc.gerar(conn, usuario, mid, ULTIMA + 1)
    with pytest.raises(ValueError, match=GERADA):
        notas.anexar_pdf(conn, usuario, mid, anterior, "FRC 41.pdf", tipo_doc="fatura")


def _medicao15_com_frc(conn, usuario, cid, _texto) -> int:  # noqa: F811
    eid = espelhos.gerar(conn, usuario, cid, 15, "2026-09", {"medicao": _soma(3)})
    mid = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                       "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid)
    _anexar(conn, usuario, mid, _texto, [(e, n + 1000, *v) for e, n, *v in NOTAS_FRC])
    assert frc._vigente(conn, mid)["numero"] == ULTIMA + 2
    return mid


def test_frc_gerada_de_outra_medicao_manda_baixar_a_desta(conn, usuario, consorcio14, _texto, monkeypatch):  # noqa: F811
    """A da 15a solta na 14a. So' quando a outra medicao e' a outra metade do par, que recebe a assinada pela mesma area,
    a gerada dela so' falta assinar."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    outra = _medicao15_com_frc(conn, usuario, cid, _texto)
    with pytest.raises(ValueError, match=NAO_VIGENTE.format(ULTIMA + 1)):
        notas.anexar_no_par(conn, usuario, mid, _frc_gerada(conn, outra), "FRC 42.pdf", "fatura")
    monkeypatch.setattr(medicoes, "outra_metade", lambda _conn, m: {"id": outra} if m["id"] == mid else None)
    with pytest.raises(ValueError, match=GERADA):
        notas.anexar_no_par(conn, usuario, mid, _frc_gerada(conn, outra), "FRC 42.pdf", "fatura")


def test_frc_gerada_ja_anexada_como_assinada_deixa_de_valer(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A que entrou antes da recusa nao vai ao orgao: o envio fica bloqueado com o motivo ate' chegar a assinada."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    vig = frc._vigente(conn, mid)
    conn.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256, frc_id) "
                 "VALUES (?, 'operacao', 'fatura', 'FRC 41.pdf', ?, ?, ?, ?)",
                 (mid, vig["pdf_sha256"], vig["pdf"], vig["pdf_sha256"], vig["id"]))
    conn.commit()
    item, _ = _item_frc(conn, cid, mid)
    assert (item["estado"], item["acao"], item["bloqueia"]) == ("falta", "anexar_frc", True) and GERADA in item["detalhe"]
    assert not [d for d in protocolo._docs_nota(conn, [mid]) if d["tipo_doc"] == "fatura"]
    pid = notas_envio.iniciar(conn, 1, cid, [mid])
    assert GERADA in protocolo.previa_envio(conn, [pid])["bloqueio"]
    _assinar(conn, usuario, mid, _texto, "FRC 41 assinada.pdf")
    assert _item_frc(conn, cid, mid)[0]["estado"] == "ok" and protocolo.previa_envio(conn, [pid])["bloqueio"] is None


@pytest.mark.parametrize("carimbo, avisa", [("", True), (CARIMBO, False)], ids=["sem", "com"])
def test_frc_sem_o_carimbo_do_docusign_aparece_na_confirmacao(conn, usuario, consorcio14, _texto, carimbo, avisa):  # noqa: F811
    """A gerada salva de novo por outro programa ja' nao e' o mesmo arquivo: a confirmacao do envio avisa."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, "FRC 41.pdf", texto=carimbo + _texto_da_frc(conn, mid))
    pid = notas_envio.iniciar(conn, 1, cid, [mid])
    pv = protocolo.previa_envio(conn, [pid])
    assert pv["bloqueio"] is None
    assert [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == "frc_sem_carimbo"] == (
        ["14ª Medição: a FRC não tem o carimbo do DocuSign e parece não assinada"] if avisa else [])


@pytest.mark.parametrize("antes", ["nfs", "documento do orgao"])
def test_frc_sem_o_carimbo_que_entrou_primeiro_no_lugar_errado_tambem_avisa(conn, usuario, consorcio14, _texto, antes):  # noqa: F811
    """O mesmo PDF, solto antes em Notas sem a marca de fatura, passa a valer como a FRC: a confirmacao tem de avisar que ele
    nao tem o carimbo, como avisa quando ele entra direto."""
    cid, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    pdf = _pdf_com_texto("a gerada salva de novo por outro programa")
    _texto(_texto_da_frc(conn, mid))
    doc = notas.anexar_pdf(conn, usuario, mid, pdf, "FRC 41.pdf", "nfs")["documento_id"]
    if antes != "nfs":
        with db.mutacao(conn):
            notas.passar_a_documento_do_orgao(conn, usuario, mid, doc)
    assert notas.anexar_pdf(conn, usuario, mid, pdf, "FRC 41.pdf", "fatura")["documento_id"] == doc
    assert frc.situacao(conn, mid)["assinada"] and frc.sem_carimbo(conn, mid)
    pv = protocolo.previa_envio(conn, [notas_envio.iniciar(conn, 1, cid, [mid])])
    assert [x["codigo"] for x in pv["pendencias"] if x["codigo"] == "frc_sem_carimbo"] == ["frc_sem_carimbo"]


# --- outra impressao da mesma nota ----------------------------------------------------------------------------------

@pytest.mark.parametrize("nota", NOTAS_FRC, ids=lambda n: f"{n[0]}-{n[2]}")
def test_outra_impressao_da_mesma_nota_nao_derruba_a_assinada(conn, usuario, consorcio14, _texto, nota):  # noqa: F811
    """A mesma nota (empresa, numero e valores) em outro arquivo: o que a FRC imprime nao muda, e a assinada continua
    valendo. So' uma das impressoes, a ultima, vai ao orgao."""
    cid, mid = consorcio14
    n = ULTIMA + 1
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assinada = _assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")["documento_id"]
    _texto(_texto_da(nota))
    outra = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra impressao"), "NFSE de novo.pdf")["documento_id"]
    s = frc.situacao(conn, mid)
    assert outra in {i["documento_id"] for i in s["itens"]} and [x["mesma_nota"] for x in s["sobras"]] == [True]
    assert (s["frc"]["desatualizada"], s["assinada"], s["assinada_recusa"]) == (False, True, None)
    assert _item_frc(conn, cid, mid)[0]["estado"] == "ok"
    vao = [d["id"] for d in protocolo._docs_nota(conn, [mid])]
    assert len(vao) == len(NOTAS_FRC) + 1 and outra in vao and assinada in vao


def _danfse(nota) -> str:
    """A nota da Beta na impressao do portal nacional: o mesmo CNPJ, numero, municipio e valores."""
    _, numero, municipio, bruto, inss, iss, irrf = nota
    f, so = espelho._fmt, lambda s: "".join(ch for ch in s if ch.isdigit())          # noqa: E731
    t = _fixture("3106-mt402-danfse.txt")
    i = t.index("51034031")                 # a chave: municipio(7) ambiente(1) inscricao(1) CNPJ(14) numero(13) ...
    t = t[:i + 9] + so(BETA) + f"{numero:013d}" + t[i + 36:]
    t = t.replace(LOTUFO, BETA).replace("NÚMERO DA NFS-E  3106", f"NÚMERO DA NFS-E  {numero}")
    t = t.replace("Local da Prestação / Sigla UF / País  Cuiabá", f"Local da Prestação / Sigla UF / País  {municipio}")
    for de, para in (("719.190,72", bruto), ("31.644,39", inss), ("8.630,29", irrf), ("14.383,81", iss),
                     ("54.658,49", inss + iss + irrf), ("664.532,23", bruto - inss - iss - irrf)):
        t = t.replace(de, f(para))
    return t


@pytest.mark.parametrize("primeira, segunda", [(_texto_da, _danfse), (_danfse, _texto_da)],
                         ids=["portal-depois", "portal-antes"])
def test_impressao_do_portal_nacional_nao_derruba_a_assinada(conn, usuario, consorcio14, _texto, primeira, segunda):  # noqa: F811
    """O sistema do municipio numera ano + 7 digitos e a FRC imprime o numero encurtado; no portal nacional o numero sai
    inteiro. E' a mesma nota."""
    cid, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    _anexar(conn, usuario, mid, _texto, [x for x in NOTAS_FRC if x != beta])
    _texto(primeira(beta))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("primeira impressao"), "NFSE.pdf")
    _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    _texto(segunda(beta))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("segunda impressao"), "NFSE de novo.pdf")
    assert (r["leitura"]["ok"], r["leitura"]["numero"]) == (True, beta[1])
    s = frc.situacao(conn, mid)
    assert r["documento_id"] in {i["documento_id"] for i in s["itens"]}
    assert (s["frc"]["desatualizada"], s["assinada"], s["assinada_recusa"]) == (False, True, None)
    # outra nota da mesma empresa, com os mesmos valores, continua pedindo a FRC de novo
    _texto(segunda((beta[0], beta[1] + 5, *beta[2:])))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra nota"), "NFSE outra.pdf")
    s = frc.situacao(conn, mid)
    assert s["frc"]["desatualizada"] is True and [x["mesma_nota"] for x in s["sobras"]] == [False, False]


def test_assinada_com_outro_numero_depois_da_impressao_do_portal_renumera(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A FRC gerada de novo pode imprimir a nota com o numero inteiro do portal: a assinada por fora, que tem o
    encurtado, serve."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    por_fora = CARIMBO + _texto_da_frc(conn, mid).replace("00041", "00043")
    _texto(_danfse(next(x for x in NOTAS_FRC if x[0] == "beta")))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("portal"), "NFSE do portal.pdf")
    assert _assinar(conn, usuario, mid, _texto, "FRC 43 por fora.pdf", texto=por_fora)["frc_renumerada"] == 43
    assert frc.situacao(conn, mid)["assinada"] is True


@pytest.mark.parametrize("primeira", [_danfse, _texto_da], ids=["portal", "municipio"])
@pytest.mark.parametrize("numero, renumerada", [("00041", None), ("00043", 43)])
def test_assinada_do_consorcio_escreve_a_nota_do_outro_jeito(conn, usuario, consorcio14, _texto, primeira, numero, renumerada):  # noqa: F811
    """A FRC gerada escreve a nota como a impressao que chegou, com o numero inteiro ou encurtado; a do consorcio traz o
    outro jeito. E' a mesma nota, e a assinada serve de primeira. Outra nota continua recusada."""
    _, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    _anexar(conn, usuario, mid, _texto, [x for x in NOTAS_FRC if x != beta])
    _texto(primeira(beta))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("a impressao que chegou"), "NFSE.pdf")
    inteiro, curto = str(beta[1]), frc._encurtado(beta[1])
    daqui, dela = (inteiro, curto) if primeira is _danfse else (curto, inteiro)
    gerada = CARIMBO + _texto_da_frc(conn, mid)
    assert daqui in gerada and dela not in gerada
    gerada = gerada.replace("00041", numero)
    with pytest.raises(ValueError, match=NAO_VIGENTE.format(41)):
        _assinar(conn, usuario, mid, _texto, "de outra nota.pdf", texto=gerada.replace(daqui, str(int(dela) + 5)))
    r = _assinar(conn, usuario, mid, _texto, "FRC do consorcio.pdf", texto=gerada.replace(daqui, dela))
    assert r["frc_renumerada"] == renumerada and frc.situacao(conn, mid)["assinada"] is True


def test_impressao_com_um_centavo_de_diferenca_derruba_a_assinada(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Mesmo numero com outro valor nao e' a mesma nota: um centavo no bruto ja' pede a FRC de novo."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    empresa, numero, municipio, bruto, *tributos = next(x for x in NOTAS_FRC if x[0] == "beta")
    _texto(_texto_da((empresa, numero, municipio, bruto + 1, *tributos)))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outro valor"), "NFSE outro valor.pdf")
    s = frc.situacao(conn, mid)
    assert (s["frc"]["desatualizada"], s["assinada"], [x["mesma_nota"] for x in s["sobras"]]) == (True, False, [False])


def test_assinada_com_outro_numero_depois_de_outra_impressao_renumera(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A renumeracao pela assinada compara as mesmas notas, e nao os arquivos delas."""
    _, mid = consorcio14
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _texto(_texto_da(NOTAS_FRC[0]))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra impressao"), "NFSE de novo.pdf")
    r = _assinar(conn, usuario, mid, _texto, "FRC 43 por fora.pdf", texto=_texto_da_frc(conn, mid).replace("00041", "00043"))
    assert r["frc_renumerada"] == 43 and frc.situacao(conn, mid)["assinada"] is True


def _cancelada(nota) -> str:
    """A impressao do portal nacional tirada depois do cancelamento."""
    t = _danfse(nota)
    assert t.count("NFS-e gerada") == 1
    return t.replace("NFS-e gerada", "NFS-e Cancelada por Substituição")


@pytest.mark.parametrize("ordem", [["cancelada"], ["nova", "cancelada"], ["cancelada", "nova"]], ids="+".join)
def test_impressao_da_nota_cancelada_tira_todas_as_vias_e_trava_a_assinada(conn, usuario, consorcio14, _texto, ordem):  # noqa: F811
    """A consorciada cancela a nota que a FRC assinada soma: a impressao que diz isso tira do envio todas as vias daquela
    nota, e so' a nota nova, quando chega, ocupa o lugar dela."""
    cid, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    nova = (beta[0], beta[1] + 5, *beta[2:])
    velha = _anexar(conn, usuario, mid, _texto, NOTAS_FRC)[NOTAS_FRC.index(beta)]["documento_id"]
    _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    chegou = {}
    for qual in ordem:
        _texto(_cancelada(beta) if qual == "cancelada" else _danfse(nova))
        chegou[qual] = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(qual), f"{qual}.pdf")
    assert (chegou["cancelada"]["leitura"]["cancelada"], chegou["cancelada"]["nota_id"]) == (True, None)
    s = frc.situacao(conn, mid)
    assert (s["frc"]["desatualizada"], s["assinada"]) == (True, False)
    vao = {d["id"] for d in protocolo._docs_nota(conn, [mid])}
    assert not vao & {velha, chegou["cancelada"]["documento_id"]}
    assert s["completa"] is ("nova" in ordem) and ("nova" not in ordem or chegou["nova"]["documento_id"] in vao)
    pid = notas_envio.iniciar(conn, 1, cid, [mid])
    assert "As notas mudaram depois da FRC" in protocolo.previa_envio(conn, [pid])["bloqueio"]
    with pytest.raises(ValueError, match="está cancelada"):         # outra via da cancelada nao a traz de volta
        _texto(_texto_da(beta))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra via"), "outra via.pdf")


def test_cancelada_solta_na_area_do_par_tira_a_nota_da_metade_em_que_ela_esta(conn, usuario, par_integra, _texto):  # noqa: F811
    """O espelho do reajuste mudou de valor depois da nota da consorciada: a impressao cancelada, solta na area unica da
    medicao e do reajuste, cai na execucao, e a nota sai do envio do reajuste do mesmo jeito."""
    exe, reaj = par_integra[:2]

    def saida_do_reajuste(valor):
        esp = notas._espelho_vigente(conn, exe)
        beta = next(s for s in esp["saidas"] if s["emissor"] == "beta")
        outras = [s for s in esp["saidas"] if s["chave"] != "reajuste-beta"]
        conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps([
            *outras, {**beta, "chave": "reajuste-beta", "natureza": "reajuste", "municipio": "Várzea Grande", "valor": valor}]), esp["id"]))
        conn.commit()
    saida_do_reajuste(777_777)
    nota = ("beta", 20260000300, "Várzea Grande", 777_777, 1_000, 1_000, 1_000)
    _texto(_danfse(nota))
    assert notas.anexar_no_par(conn, usuario, exe, _pdf_com_texto("boa"), "300.pdf")["medicao_id"] == reaj
    assert [d["nome"] for d in protocolo._docs_nota(conn, [reaj])] == ["300.pdf"]
    saida_do_reajuste(888_888)
    _texto(_cancelada(nota))
    assert notas.anexar_no_par(conn, usuario, exe, _pdf_com_texto("cancelada"), "300 cancelada.pdf")["medicao_id"] == exe
    assert protocolo._docs_nota(conn, [reaj]) == []


def test_impressao_da_nota_propria_cancelada_nao_vira_nota(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A nota da propria empresa cancelada, solta antes do RM saber: guardada sem virar nota da medicao."""
    _, mid = consorcio14
    lotufo = NOTAS_FRC[2]
    _texto(_cancelada(lotufo).replace(BETA, LOTUFO).replace("".join(c for c in BETA if c.isdigit()),
                                                           "".join(c for c in LOTUFO if c.isdigit())))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("cancelada"), "cancelada.pdf")
    assert (r["leitura"]["ok"], r["leitura"]["cancelada"], r["nota_id"]) == (True, True, None)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 0
    assert protocolo._docs_nota(conn, [mid]) == []


def test_impressao_cancelada_guardada_antes_da_leitura_da_situacao_se_acerta_soltando_de_novo(  # noqa: F811
        conn, usuario, consorcio14, _texto):  # noqa: F811
    _, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    _texto(_cancelada(beta))
    pdf = _pdf_com_texto("cancelada")
    doc = notas.anexar_pdf(conn, usuario, mid, pdf, "cancelada.pdf")["documento_id"]
    conn.execute("UPDATE medicao_documentos SET leitura=json_remove(leitura, '$.cancelada') WHERE id=?", (doc,))
    conn.commit()
    assert frc.situacao(conn, mid)["assinada"] is True
    assert notas.anexar_pdf(conn, usuario, mid, pdf, "cancelada.pdf")["repetido"] is True
    assert frc.situacao(conn, mid)["assinada"] is False


def _avisos_de_reimpressa(conn, cid, mid):
    pv = protocolo.previa_envio(conn, [notas_envio.iniciar(conn, 1, cid, [mid])])
    return [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == "nota_reimpressa"]


def test_nota_que_chega_mais_de_uma_vez_aparece_na_confirmacao(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Nem toda impressao diz que a nota foi cancelada: a assinada continua valendo e a confirmacao do envio avisa, uma
    vez por nota. A nota nova, quando chega por ultimo, ocupa o lugar e o aviso sai."""
    cid, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")
    assert _avisos_de_reimpressa(conn, cid, mid) == []
    for impressao, numero in ((_texto_da, frc._encurtado(beta[1])), (_danfse, str(beta[1]))):
        _texto(impressao(beta))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"de novo {numero}"), f"NFSE {numero} de novo.pdf")
        assert frc.situacao(conn, mid)["assinada"] is True
        assert _avisos_de_reimpressa(conn, cid, mid) == [
            f"14ª Medição: a NF {numero} chegou mais de uma vez: confira se ela não foi cancelada"]
    _texto(_texto_da((beta[0], beta[1] + 5, *beta[2:])))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nova"), "NFSE nova.pdf")
    assert _avisos_de_reimpressa(conn, cid, mid) == []


@pytest.mark.parametrize("caminho", ["assinada-41", "assinada-43", "gerada-de-novo", "nota-nova-no-meio", "antes-da-frc"])
def test_aviso_da_nota_que_chegou_mais_de_uma_vez_nao_sai_com_a_frc(conn, usuario, consorcio14, _texto, caminho):  # noqa: F811
    """O aviso olha as impressoes que chegaram, e nao a FRC: gerar de novo, ou anexar a assinada que o consorcio numerou
    por fora, nao o tira sem ninguem ter conferido a nota."""
    cid, mid = consorcio14
    beta = next(x for x in NOTAS_FRC if x[0] == "beta")
    chegam = [("de novo", beta)]
    if caminho == "antes-da-frc":
        _anexar(conn, usuario, mid, _texto, [beta])
        _texto(_texto_da(beta))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("de novo"), "NFSE de novo.pdf")
        chegam = []
        _anexar(conn, usuario, mid, _texto, [x for x in NOTAS_FRC if x != beta])
    else:
        _anexar(conn, usuario, mid, _texto, NOTAS_FRC)
    assinada = CARIMBO + _texto_da_frc(conn, mid)
    if caminho == "nota-nova-no-meio":
        chegam.insert(0, ("nova", (beta[0], beta[1] + 5, *beta[2:])))
    for nome, nota in chegam:
        _texto(_texto_da(nota))
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(nome), f"NFSE {nome}.pdf")
        if caminho in ("gerada-de-novo", "nota-nova-no-meio"):
            frc.gerar(conn, usuario, mid, ULTIMA + 1)
    if caminho.startswith("assinada"):
        n = int(caminho[-2:])
        _assinar(conn, usuario, mid, _texto, "FRC assinada.pdf", texto=assinada.replace("00041", f"{n:05d}"))
        assert (frc.situacao(conn, mid)["frc"]["numero"], frc.situacao(conn, mid)["assinada"]) == (n, True)
    assert frc.situacao(conn, mid)["frc"]["desatualizada"] is False
    assert len(_avisos_de_reimpressa(conn, cid, mid)) == 1

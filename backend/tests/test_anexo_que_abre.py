"""O anexo que vai ao orgao se abre antes de ser aceito: os primeiros bytes certos nao bastam."""
import io
import zipfile

import openpyxl
import pypdf
import pytest

from app import arquivos, db, leitura_pdf
from tests.conftest import _pdf_com_texto
from tests.test_api_medicoes import XLSX
from tests.test_api_planilha_envio import api  # noqa: F401 (fixture)

pytestmark = pytest.mark.abertura_real
PDF, ZIP = "application/pdf", "application/zip"


def _planilha_xlsx() -> bytes:
    buf = io.BytesIO()
    openpyxl.Workbook().save(buf)
    return buf.getvalue()


def _com_senha(senha: str, dono: str) -> bytes:
    w = pypdf.PdfWriter(clone_from=pypdf.PdfReader(io.BytesIO(_pdf_com_texto("fotos"))))
    w.encrypt(senha, dono, algorithm="AES-256")
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def _zip(nome="leia.txt") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(nome, "x" * 5000)
    return buf.getvalue()


BOM = _pdf_com_texto("fotos da medição")
RUINS = {"cortado.pdf": (BOM[:len(BOM) // 3], PDF), "so-o-comeco.pdf": (b"%PDF-1.4 lixo lixo", PDF),
         "com-senha.pdf": (_com_senha("segredo", "segredo"), PDF), "cortada.xlsx": (_planilha_xlsx()[:-400], XLSX),
         "documento-do-word.xlsx": (_zip("word/document.xml"), XLSX)}




def _medicao(cid) -> int:
    c = db.get_conn()
    try:
        mid = c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                        "VALUES (?, 1, 'execucao', '2026-07', 'planilha_gerada')", (cid,)).lastrowid
        c.commit()
        return mid
    finally:
        c.close()


@pytest.mark.parametrize("nome", RUINS)
def test_o_que_nao_abre_e_recusado_com_o_nome_e_nao_entra(api, nome):  # noqa: F811
    cl, cid, _ = api
    dados, mime = RUINS[nome]
    mid = _medicao(cid)
    tipo = "xlsx" if nome.endswith("xlsx") else "pdf"
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"}, files={"arquivo": (nome, dados, mime)})
    assert r.status_code == 415, r.text
    motivo = leitura_pdf.PDF_COM_SENHA if nome == "com-senha.pdf" else arquivos.NAO_ABRE[tipo]
    assert r.json()["detail"] == f"{nome}: {motivo}"
    c = db.get_conn()
    assert c.execute("SELECT COUNT(*) FROM medicao_planilha_pecas").fetchone()[0] == 0
    c.close()


@pytest.mark.parametrize("nome,dados,mime,gravado", [
    ("fotos.pdf", BOM, PDF, "fotos.pdf"),
    ("so-leitura.pdf", _com_senha("", "do dono"), PDF, "so-leitura.pdf"),       # abre sem senha; so' nao se edita
    ("memoria.xlsx", _planilha_xlsx(), XLSX, "memoria.xlsx"),
    ("C:\\Users\\alguem\\Registro fotográfico", BOM, PDF, "Registro fotográfico.pdf")],
    # sem `ids`, o nome do teste levaria os bytes do arquivo, que mudam a cada processo (pytest-xdist recusa)
    ids=["fotos", "so-leitura", "planilha", "caminho-do-windows"])
def test_o_que_abre_entra_com_o_nome_certo(api, nome, dados, mime, gravado):  # noqa: F811
    cl, cid, _ = api
    mid = _medicao(cid)
    r = cl.post(f"/api/medicoes/{mid}/envio-planilha/pecas", data={"tipo": "fotos"}, files={"arquivo": (nome, dados, mime)})
    assert r.status_code == 200, r.text
    assert [p["nome"] for p in r.json()["pecas"]] == [gravado]


def test_pdf_que_passa_dos_tetos_da_leitura_nao_e_recusado(api, monkeypatch):  # noqa: F811
    """O registro fotografico de mil paginas abriu: os tetos sao da leitura das certidoes, e nao defeito do arquivo."""
    def longo(pdf, pacote=False):
        raise leitura_pdf.PaginasDemais("O PDF tem páginas demais")
    monkeypatch.setattr(leitura_pdf, "paginas_com_limite", longo)
    cl, cid, _ = api
    r = cl.post(f"/api/medicoes/{_medicao(cid)}/envio-planilha/pecas", data={"tipo": "fotos"},
                files={"arquivo": ("fotos.pdf", BOM, PDF)})
    assert r.status_code == 200, r.text


def test_as_outras_portas_do_que_vai_ao_orgao_tambem_abrem_o_arquivo(api):  # noqa: F811
    cl, cid, _ = api
    c = db.get_conn()
    pid = c.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id) VALUES (?, 'nota', 'execucao', 1)",
                    (cid,)).lastrowid
    c.commit()
    r = cl.post(f"/api/contratos/{cid}/pleitos", json={"tipo": "prazo", "numero_oficio": "310", "dias": 30,
                                                       "justificativa": "Chuvas acima da média"})
    assert r.status_code == 201, r.text
    cortado, cortada = RUINS["cortado.pdf"], RUINS["cortada.xlsx"]
    portas = [(f"/api/protocolos/{pid}/pecas", {"tipo": "anexo"}, "arquivo", ("fotos.pdf", *cortado)),
              (f"/api/protocolos/{pid}/pecas", {"tipo": "anexo"}, "arquivo", ("relatorios.zip", _zip()[:-60], ZIP)),
              (f"/api/pleitos/{r.json()['id']}/anexos", {"tipo": "outro"}, "arquivo", ("cronograma.pdf", *cortado)),
              (f"/api/contratos/{cid}/planilhas", {"numero": 1, "competencia": "2026-07", "periodo_inicio": "2026-07-01",
               "periodo_fim": "2026-07-31", "valor": "12.345,67"}, "planilha", ("medicao.xlsx", *cortada))]
    for url, dados, campo, arquivo in portas:
        r = cl.post(url, data=dados, files={campo: arquivo})
        assert r.status_code == 415, (url, r.text)
        assert r.json()["detail"] == f"{arquivo[0]}: {arquivos.NAO_ABRE[arquivo[0].rsplit('.', 1)[-1]]}"
    assert c.execute("SELECT (SELECT COUNT(*) FROM protocolo_pecas) + (SELECT COUNT(*) FROM medicoes)").fetchone()[0] == 0
    c.close()
    assert cl.post(portas[1][0], data={"tipo": "anexo"}, files={"arquivo": ("relatorios.zip", _zip(), ZIP)}).status_code == 200

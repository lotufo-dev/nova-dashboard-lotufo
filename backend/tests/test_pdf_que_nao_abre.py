"""O arquivo que nao abre diz o motivo em portugues: o PDF e a planilha com senha pedem a copia sem senha, o cortado pede o
arquivo de novo, e nenhuma recusa mostra o nome do erro do leitor, codigo de formato ou fala de certidao fora de Documentos."""
import io

import pypdf
import pytest

from app import leitura_pdf
from tests.test_api_medicoes import XLSX
from tests.test_api_notas import medicao_qualquer  # noqa: F401 (fixture)

pytestmark = pytest.mark.abertura_real

SENHA = "O PDF pede senha para abrir: salve uma cópia sem senha e anexe de novo"
NAO_ABRE = "O PDF não abre: está incompleto ou estragado. Baixe ou salve o arquivo de novo e anexe outra vez"


def pdf(paginas: int = 1, senha: str | None = None, dono: str | None = None) -> bytes:
    w = pypdf.PdfWriter()
    for _ in range(paginas):
        w.add_blank_page(300, 300)
    if senha is not None:
        w.encrypt(senha, dono, algorithm="AES-256")
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def _nota(cl, mid, dados):
    r = cl.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("nota.pdf", dados, "application/pdf")})
    return r.status_code, r.json().get("detail")


def test_nota_com_senha_cortada_e_longa(client_admin, medicao_qualquer):  # noqa: F811
    mid = medicao_qualquer
    assert _nota(client_admin, mid, pdf(senha="segredo")) == (422, SENHA)
    assert _nota(client_admin, mid, pdf()[:200]) == (422, NAO_ABRE)
    assert _nota(client_admin, mid, pdf(30)) == (
        415, "O PDF tem 30 páginas, e a leitura vai até 20: confira se é o arquivo certo")


@pytest.mark.parametrize("modo", ["texto", "paginas", "paginas_pacote", "primeiras_paginas"])
def test_senha_e_reconhecida_em_toda_leitura(modo):
    with pytest.raises(leitura_pdf.PdfComSenha, match=SENHA):
        leitura_pdf.com_limite(pdf(senha="segredo"), modo)


def test_protegido_so_contra_edicao_abre_como_antes():
    assert leitura_pdf.paginas_com_limite(pdf(senha="", dono="segredo")) == 1


def test_certidao_e_folha_com_senha(client_admin):
    r = client_admin.post("/api/documentos/certidoes/ler",
                          files={"arquivo": ("c.pdf", pdf(senha="segredo"), "application/pdf")})
    assert (r.status_code, r.json()["detail"]) == (415, SENHA)


def test_anexo_que_vai_ao_orgao_com_senha():
    from fastapi import HTTPException, UploadFile
    from starlette.datastructures import Headers

    from app import arquivos

    def recusa(nome, dados, mime, tipo):
        with pytest.raises(HTTPException) as e:
            arquivos.anexo_que_abre(UploadFile(io.BytesIO(dados), filename=nome, headers=Headers({"content-type": mime})),
                                    arquivos.TETO_BYTES, tipo)
        return e.value.status_code, e.value.detail
    assert recusa("memoria.pdf", pdf(senha="segredo"), "application/pdf", "pdf") == (415, f"memoria.pdf: {SENHA}")
    assert recusa("memoria.pdf", pdf()[:200], "application/pdf", "pdf") == (415, f"memoria.pdf: {NAO_ABRE}")
    # o Excel guarda a planilha com senha no formato antigo, com o cabecalho do .xls
    assert recusa("med.xlsx", bytes.fromhex("D0CF11E0A1B11AE1") + bytes(600), XLSX, "xlsx") == (
        415, "med.xlsx: A planilha tem senha para abrir ou é do formato antigo do Excel (.xls): salve uma cópia sem senha, "
             "como .xlsx, e anexe de novo")


def test_arquivo_que_nao_e_pdf_nao_mostra_codigo(client_admin, medicao_qualquer):  # noqa: F811
    assert _nota(client_admin, medicao_qualquer, b"PK\x03\x04 outra coisa") == (
        415, "O arquivo não é um PDF: trocar o final do nome não converte o arquivo. Salve ou exporte como PDF e anexe de novo")

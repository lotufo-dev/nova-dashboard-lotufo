"""Issue #1016: o texto da resposta por e-mail limpo da conversao do Microsoft 365. Textos inventados."""
import pytest

from app.texto_resposta import limpar

ASSINATURA = "[https://exemplo.invalid/mail-sig/AbC123/assinatura.png]"


def test_resposta_do_relato_fica_em_duas_linhas():
    corpo = ("Bom dia,\r\n\r\nFavor enviar a certidão municipal atualizada.\r\n\r\n"
             f"{ASSINATURA}\r\nFiscal do contrato\r\nfiscal@orgao-a.exemplo.com.br<mailto:fiscal@orgao-a.exemplo.com.br>\r\n"
             "\r\nEm ter., 9 de dez. de 2026 às 10:15, Pessoa da Lotufo <pessoa@lotufo.com<mailto:"
             "pessoa@lotufo.com>> escreveu:\r\n> Segue a planilha da 31ª medição.\r\n")
    assert limpar(corpo).split("\n\n")[:2] == ["Bom dia,", "Favor enviar a certidão municipal atualizada."]
    assert "escreveu" not in limpar(corpo) and "Segue a planilha" not in limpar(corpo)


def test_imagem_da_assinatura_sai():
    assert limpar(f"Recebido.\n\n{ASSINATURA}\nAtenciosamente") == "Recebido.\n\nAtenciosamente"
    assert limpar("Ok [cid:image001.png@01DB0000.00000000] obrigado") == "Ok obrigado"


def test_link_repetido_fica_so_o_texto():
    assert limpar("Escreva para <x@orgao.exemplo.com.br<mailto:x@orgao.exemplo.com.br>>") == \
        "Escreva para <x@orgao.exemplo.com.br>"
    assert limpar("Veja o portal<https://portal.exemplo.invalid/p?a=1> hoje") == "Veja o portal hoje"
    assert limpar("O link: https://portal.exemplo.invalid/p") == "O link: https://portal.exemplo.invalid/p"


@pytest.mark.parametrize("citado", [
    "De: Pessoa da Lotufo <pessoa@lotufo.com>\nEnviado: terça-feira, 9 de dezembro de 2026 10:15\n"
    "Para: Fiscal\nAssunto: Medição\n\nSegue a planilha.",
    "________________________________\nDe: Pessoa da Lotufo\nEnviada em: terça-feira, 9 de dezembro de 2026 10:15\n"
    "Segue a planilha.",
    "From: Pessoa <pessoa@lotufo.com>\nSent: Tuesday, December 9, 2026 10:15 AM\nSegue a planilha.",
    "On Tue, Dec 9, 2026 at 10:15 AM Pessoa <pessoa@lotufo.com> wrote:\n> Segue a planilha.",
    "Em 09/12/2026 10:15, Pessoa da Lotufo escreveu:\n> Segue a planilha.",
    "-----Mensagem original-----\nSegue a planilha.",
    "---------- Mensagem encaminhada ---------\nDe: Pessoa <p@lotufo.com>\nDate: ter., 9 de dez. de 2026\nSegue.",
    "________________________________\nSegue a planilha.",
    "> Segue a planilha.",
])
def test_email_citado_e_cortado(citado):
    assert limpar("Recebido, obrigado.\n\n" + citado) == "Recebido, obrigado."


@pytest.mark.parametrize("texto", [
    "Em anexo segue o parecer. Em caso de dúvida, ligar às 14:00.\nO valor > 10 mil precisa de visto.",
    "Bom dia,\nEm reunião às 14:00 ficou decidido. Como o fiscal escreveu: aguardar.",
    "Assinatura: ______________ (fiscal)\nObrigado.",
])
def test_frase_comum_nao_corta(texto):
    assert limpar(texto) == texto


def test_espaco_invisivel_nao_esconde_o_citado():
    assert limpar("Ok.\n\u200bEm 10/12/2026 10:30, X escreveu:\n> antes") == "Ok."


@pytest.mark.parametrize("hostil", ["[http://a" * 200_000, "De: " * 300_000, "Em 1:11 " * 150_000,
                                    "<mailto:a" * 200_000, "x<mailto:" + "a" * 1_000_000],
                         ids=["imagem", "de", "em", "mailto", "link-longo"])
def test_corpo_hostil_nao_trava_a_leitura(hostil):
    import time
    inicio = time.monotonic()
    limpar(hostil)
    assert time.monotonic() - inicio < 2


def test_quebras_de_linha_ficam_e_espacos_sobrando_saem():
    assert limpar("  Bom dia,   \n\n\n\nPedido   aqui. \n Linha dois\n") == "Bom dia,\n\nPedido aqui.\nLinha dois"


def test_so_o_citado_fica_quando_nao_ha_texto_novo():
    assert limpar("De: Pessoa\nEnviado: hoje 10:00\nSegue.") == "De: Pessoa\nEnviado: hoje 10:00\nSegue."


def test_trecho_antigo_numa_linha_so_tambem_sai_limpo():
    """O trecho gravado antes da #1016 perdeu as quebras de linha: imagem, mailto e citado saem do mesmo jeito."""
    antigo = (f"Bom dia, Favor enviar a certidão. {ASSINATURA} Fiscal fiscal@orgao-a.exemplo.com.br<mailto:"
              "fiscal@orgao-a.exemplo.com.br> Em ter., 9 de dez. de 2026 às 10:15, Pessoa <p@lotufo.com"
              "<mailto:p@lotufo.com>> escreveu: Segue a planilha.")
    assert limpar(antigo) == "Bom dia, Favor enviar a certidão. Fiscal fiscal@orgao-a.exemplo.com.br"


@pytest.mark.parametrize("texto", ["", None, "Ok", "Bom dia,\n\nPedido.\n" + ASSINATURA + "\nDe: x\nEnviado: y"])
def test_limpar_duas_vezes_da_o_mesmo(texto):
    assert limpar(limpar(texto)) == limpar(texto)

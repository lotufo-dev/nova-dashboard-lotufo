"""Issue #1016: o texto da resposta por e-mail como a pessoa escreveu.

O corpo chega do Microsoft 365 ja' convertido em texto (`correio.mensagens_da_conversa`), e a conversao deixa sujeira:
a imagem da assinatura vira `[https://...]`, o link vira `texto<endereco>` (o e-mail aparece duas vezes, na forma
`<x@y<mailto:x@y>>`) e o e-mail anterior vem citado embaixo ("Em ..., fulano escreveu:", "De: ... Enviado em:").
`limpar` tira isso, de forma deterministica, e guarda as quebras de linha de quem escreveu.

Vale tambem para o trecho ja' gravado antes da #1016 (as quebras de linha dele se perderam na gravacao, mas a imagem, o
`mailto` e o citado saem na leitura, sem regravar o banco): por isso cada regra tambem funciona com o texto numa linha
so', e `limpar(limpar(x)) == limpar(x)`.
"""
from __future__ import annotations

import re

# So' o comeco do corpo interessa (gravam-se 500 caracteres) e o corpo vem de fora: o teto deixa cada regra linear e
# curta mesmo num e-mail feito para travar a leitura (segunda revisao da #1016).
TETO_ENTRADA = 20_000

# imagem (assinatura, logotipo) que a conversao trocou pelo endereco entre colchetes; sem "[" dentro e com teto, para o
# "[http" sem fechar nao fazer cada um varrer o resto do texto
_IMAGEM = re.compile(r"\[(?:cid:|https?://)[^\[\]\s]{0,2000}\]", re.IGNORECASE)
# `texto<endereco>`: o endereco repetido logo depois do texto do link sai, o texto fica
_LINK_REPETIDO = re.compile(r"(?<=\S)<(?:mailto:|https?://)[^<>\s]{0,2000}>", re.IGNORECASE)

# O comeco do e-mail citado. Cada cabecalho pede o que so' o cabecalho tem (a hora seguida de virgula, o "Enviado:"
# depois do "De:", o fio sozinho na linha), para uma frase comum ("Em reuniao as 14:00 ...") nao cortar a resposta.
_CITADO = re.compile(
    r"(?:^|(?<=\s))(?:"
    r"Em\s[^\n]{0,200}?\d{1,2}:\d{2}(?::\d{2})?,[\s\S]{0,200}?\sescreveu:"   # Gmail, iPhone, Thunderbird em portugues
    r"|On\s[^\n]{0,200}?\d{1,2}:\d{2}[\s\S]{0,200}?\swrote:"               # o mesmo em ingles
    r"|De:\s[\s\S]{1,300}?\s(?:Enviad[ao](?:\s+em)?|Data|Date|Sent):"     # Outlook; encaminhamento do Gmail
    r"|From:\s[\s\S]{1,300}?\s(?:Sent|Date):"
    r"|-{3,}\s*(?:Mensagem original|Original Message|Mensagem encaminhada|Forwarded message)"
    r"|_{10,}(?=\s*(?:De|From):)"                                         # o fio do Outlook, seguido do "De:"
    r")|^_{10,}[ \t]*$"                                                    # o fio sozinho na linha
    r"|^>",                                                                # linha citada com ">" (so' no comeco da linha)
    re.MULTILINE)

_ESPACOS = re.compile(r"[ \t\f\v\xa0]+")
_INVISIVEIS = re.compile(r"[\u200b\u200c\u200d\u2060\ufeff]")      # sem largura: somem antes de procurar o citado
_LINHAS_VAZIAS = re.compile(r"\n{3,}")


def limpar(texto: str | None) -> str:
    """O que a pessoa escreveu nesta resposta: sem imagem, sem endereco repetido, sem o e-mail citado, com as quebras
    de linha dela (no maximo uma linha em branco entre paragrafos). Quando so' houver o citado (encaminhamento sem
    texto), o citado fica: melhor que um cartao vazio."""
    t = (texto or "")[:TETO_ENTRADA].replace("\r\n", "\n").replace("\r", "\n")
    t = _LINK_REPETIDO.sub("", _IMAGEM.sub("", _INVISIVEIS.sub("", t)))
    m = _CITADO.search(t)
    if m and _arrumar(t[:m.start()]):
        t = t[:m.start()]
    return _arrumar(t)


def _arrumar(t: str) -> str:
    linhas = [_ESPACOS.sub(" ", linha).strip() for linha in t.split("\n")]
    return _LINHAS_VAZIAS.sub("\n\n", "\n".join(linhas)).strip()

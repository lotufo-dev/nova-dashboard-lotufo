"""Extracao de texto de PDF com tetos e em subprocesso (app/leitura_pdf.py).

Os testes do localizador/validador generico de certidao sairam no bloco 4 com o codigo; a leitura
das seis certidoes e' testada em test_leitura_certidao.py contra textos reais.
"""
import base64
import pathlib
import re
import subprocess
import sys
import zlib

import pytest

from app import leitura_certidao, leitura_pdf

# A configuracao REAL do OCR, guardada antes de o `sem_ocr` do conftest desliga-la em cada teste.
_CONFIGURACAO_OCR = leitura_pdf.configuracao_ocr


def test_ocr_le_o_fgts_sem_camada_de_texto(monkeypatch):
    """CRF real salvo do site da Caixa: as letras viraram curvas, nao ha texto. O OCR local le e o
    leitor do FGTS aceita. So' roda onde o Tesseract e o portugues estao instalados (DASH_TESSDATA)."""
    cfg = _CONFIGURACAO_OCR()
    if cfg is None:
        pytest.skip("Tesseract com português não instalado")
    monkeypatch.setattr(leitura_pdf, "configuracao_ocr", lambda: cfg)
    pdf = (pathlib.Path(__file__).parent / "fixtures" / "certidoes" / "fgts-sem-texto.pdf").read_bytes()
    assert leitura_pdf.texto_de_pdf_com_limite(pdf).strip() == ""
    lido = leitura_certidao.ler(leitura_pdf.texto_por_ocr_com_limite(pdf))
    assert (lido["tipo"], lido["cnpj"], lido["emissao"], lido["validade"]) == \
        ("fgts", "31200606000102", "2026-08-26", "2026-09-24")



































def test_texto_de_pdf_de_pagina_em_branco_e_vazio():
    import io
    from pypdf import PdfWriter
    w = PdfWriter(); w.add_blank_page(width=595, height=842)
    buf = io.BytesIO(); w.write(buf)
    assert leitura_pdf.texto_de_pdf(buf.getvalue()).strip() == ""


def _pdf_de_n_paginas(n: int) -> bytes:
    import io
    from pypdf import PdfWriter
    w = PdfWriter()
    for _ in range(n):
        w.add_blank_page(width=595, height=842)
    buf = io.BytesIO(); w.write(buf)
    return buf.getvalue()


def test_regexes_nao_explodem_com_espacos_ate_o_teto():
    # Orcamento de tempo, nao de perfil: com `\s*:?\s*` cada uma destas frases custava
    # dezenas de SEGUNDOS de CPU (backtracking quadratico) numa rota sincrona aberta a
    # quem edita cadastros. Com o `:` dentro de um grupo opcional, custa milissegundos.
    import time
    # Uma palavra-chave por regex de campo: o prefixo literal dela (ate o primeiro metacaractere),
    # para nenhuma falhar no primeiro caractere e escapar dos espacos. Sai de `_CAMPOS`, nao de lista fixa.
    # Regex sem prefixo literal (comeca por lookbehind, grupo etc.) nao da' palavra-chave: so' pode
    # ficar de fora se estiver aqui, de modo que uma regex nova sem prefixo derruba o teste.
    sem_prefixo_ok = {("municipal", "numero")}
    palavras, sem_prefixo = set(), set()
    for tipo, campos in leitura_certidao._CAMPOS.items():
        for campo, regex in campos.items():
            prefixo = re.match(r"(?:\\b)?([A-Z0-9 /,\-]*)", regex).group(1)
            if prefixo:
                palavras.add(prefixo)
            else:
                sem_prefixo.add((tipo, campo))
    assert sem_prefixo <= sem_prefixo_ok, f"regex sem prefixo literal, nao estressada: {sem_prefixo - sem_prefixo_ok}"
    assert len(palavras) >= 12, palavras
    for palavra in sorted(palavras):
        texto = palavra + " " * (leitura_pdf.TETO_CARACTERES - len(palavra) - 1) + "x"
        inicio = time.perf_counter()
        # `ler` normaliza os espacos antes de casar (`plano`) e recusa por "sem-texto" (o que sobra
        # fica abaixo de MIN_TEXTO): so exercita `plano`. O que estressa os padroes e' casar cada
        # regex de campo contra o texto CRU, com os espacos intactos.
        with pytest.raises(leitura_certidao.Recusa):
            leitura_certidao.ler(texto)
        for campos in leitura_certidao._CAMPOS.values():
            for regex in campos.values():
                re.search(regex, texto)
        # 3 s, e nao 1 s: a assercao e' "milissegundos contra dezenas de SEGUNDOS", e
        # nesta maquina compartilhada um orcamento apertado falha por carga alheia, nao
        # por regressao (M7 da revisao final).
        assert time.perf_counter() - inicio < 3.0, repr(palavra)


def test_pdf_com_paginas_demais_e_recusado_antes_de_extrair():
    with pytest.raises(leitura_pdf.TextoInadequado) as e:
        leitura_pdf.texto_de_pdf(_pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS + 1))
    assert "páginas" in str(e.value)


def test_pdf_no_limite_de_paginas_ainda_e_lido():
    assert leitura_pdf.texto_de_pdf(_pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS)).strip() == ""


def test_pdf_com_texto_acima_do_teto_para_a_extracao():
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("a" * (leitura_pdf.TETO_CARACTERES + 10))
    with pytest.raises(leitura_pdf.TextoInadequado) as e:
        leitura_pdf.texto_de_pdf(pdf)
    assert "texto demais" in str(e.value)


def test_bomba_de_descompressao_cai_antes_do_pypdf():
    """Achado 1 do gate 3. UMA pagina, poucos KB em disco, MB inflando no `extract_text`:
    o teto de paginas nao ve, o de 10 MB nao ve, e o de caracteres so' valeria DEPOIS de
    a memoria ja ter sido alocada. O tempo e' parte da assercao -- a defesa nao pode ser
    "inflar tudo e medir no fim"."""
    import time
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("0" * (leitura_pdf.TETO_STREAM_BYTES + 1_000_000), comprimir=True)
    assert len(pdf) < 100_000, "a bomba tem que ser pequena EM DISCO"
    inicio = time.perf_counter()
    with pytest.raises(leitura_pdf.TextoInadequado) as e:
        leitura_pdf.texto_de_pdf(pdf)
    assert time.perf_counter() - inicio < 5.0     # "rapido", nao "instantaneo" (M7)
    assert "ocupa memória demais ao abrir" in str(e.value)


def test_paginas_com_tetos_do_pacote_aceita_trecho_acima_do_teto_da_certidao():
    """Oficio da medicao assinado no DocuSign (CT-408 BRT, 8a medicao): trecho de 4,9 MB a 240:1 recusado pelo
    teto da certidao no anexo da planilha/carta. Com `pacote` vale o teto do pacote; sem, a recusa continua."""
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("0" * (leitura_pdf.TETO_STREAM_BYTES + 1_000_000), comprimir=True)
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.paginas_com_limite(pdf)
    assert leitura_pdf.paginas_com_limite(pdf, pacote=True) == 1


def _zlib_com_marcador(carga: bytes, marcador: bytes) -> bytes:
    """Stream zlib que CONTEM `marcador` literalmente nos bytes comprimidos.

    Um bloco 'stored' do deflate escreve os bytes crus e termina alinhado, entao da'
    para emenda-lo na frente do corpo comprimido de verdade -- e' assim que um atacante
    poe um `endstream` falso logo no comeco do stream sem estragar a descompressao.
    """
    bloco = (b"\x00" + len(marcador).to_bytes(2, "little")
             + (len(marcador) ^ 0xFFFF).to_bytes(2, "little") + marcador)
    co = zlib.compressobj(9, zlib.DEFLATED, -15)     # deflate cru, sem cabecalho zlib
    return (b"\x78\x9c" + bloco + co.compress(carga) + co.flush()
            + zlib.adler32(marcador + carga).to_bytes(4, "big"))


def test_endstream_falso_dentro_do_stream_nao_engana_a_pre_checagem():
    """Delimitar pelo primeiro `endstream` deixava a bomba passar: a pre-checagem
    inflava so' o pedaco antes do marcador falso e o pypdf, que le `/Length` bytes,
    inflava tudo. Com `/Length` direto e plausivel, os dois olham o mesmo trecho."""
    dados = _zlib_com_marcador(b"0" * (leitura_pdf.TETO_STREAM_BYTES + 1_000_000),
                               b"\nendstream\n     ")
    assert b"endstream" in dados[:64], "o marcador falso tem que estar no comeco"
    pdf = (b"%PDF-1.4\n1 0 obj\n<< /Length " + str(len(dados)).encode()
           + b" /Filter /FlateDecode >>\nstream\n" + dados + b"\nendstream\nendobj\n")
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.conferir_streams(pdf)


def _objeto(dicionario: bytes, dados: bytes) -> bytes:
    """Um objeto de stream solto, para exercitar `conferir_streams` (que le bytes crus,
    antes de qualquer parser -- nao precisa de xref)."""
    return (b"%PDF-1.4\n1 0 obj\n" + dicionario + b"\nstream\n" + dados
            + b"\nendstream\nendobj\n")


def _bomba() -> bytes:
    return zlib.compress(b"0" * (leitura_pdf.TETO_STREAM_BYTES + 1_000_000))


def test_enchimento_no_dicionario_nao_esconde_a_bomba():
    """Achado do round 3. Com janela fixa de bytes, 3 KB de chave inútil entre
    `/FlateDecode` e `stream` punham o objeto fora do alcance: a pré-checagem dava o
    stream por não-Flate e o pypdf inflava a bomba (12 s a partir de 8,7 KB)."""
    import time
    dados = _bomba()
    pdf = _objeto(b"<< /Filter /FlateDecode /Xx " + b"a" * 3000 + b" /Length "
                  + str(len(dados)).encode() + b" >>", dados)
    inicio = time.perf_counter()
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.conferir_streams(pdf)
    assert time.perf_counter() - inicio < 1.0     # "rapido", nao "instantaneo" (M7)


def test_bomba_com_filtros_em_cadeia_e_recusada():
    """`/Filter [/ASCII85Decode /FlateDecode]` é PDF válido: os bytes crus não são zlib,
    o stream ficava sem medir -- e o pypdf desfazia os dois filtros e inflava tudo."""
    a85 = base64.a85encode(_bomba(), adobe=True)
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.conferir_streams(_objeto(
            b"<< /Filter [/ASCII85Decode /FlateDecode] /Length "
            + str(len(a85)).encode() + b" >>", a85))
    hexa = _bomba().hex().encode() + b">"
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.conferir_streams(_objeto(
            b"<< /Filter [/ASCIIHexDecode /FlateDecode] /Length "
            + str(len(hexa)).encode() + b" >>", hexa))


def test_cadeia_legitima_continua_passando():
    """A mesma cadeia com conteúdo de certidão não pode ser recusada."""
    pequeno = base64.a85encode(zlib.compress(b"BT (Valida ate 29/01/2027) Tj ET"),
                               adobe=True)
    leitura_pdf.conferir_streams(_objeto(
        b"<< /Filter [/ASCII85Decode /FlateDecode] /Length "
        + str(len(pequeno)).encode() + b" >>", pequeno))


def test_filtro_que_nao_sabemos_desfazer_fica_com_o_subprocesso():
    """Ruling R28 (revoga R25). O que a pré-checagem não mede ela IGNORA -- recusar
    virava falso positivo em PDF legítimo, e um leitor de bytes crus nunca ficou
    estanque. Quem segura o arquivo é o limite de tempo do subprocesso: o caminho
    completo termina em 422 ou 200 dentro do tempo, sem travar o processo."""
    import time
    dados = _bomba()
    pdf = _objeto(b"<< /Filter [/LZWDecode /FlateDecode] /Length "
                  + str(len(dados)).encode() + b" >>", dados)
    leitura_pdf.conferir_streams(pdf)            # não recusa mais
    inicio = time.perf_counter()
    try:
        leitura_pdf.com_limite(pdf, "texto")     # 200
    except ValueError:                           # TextoInadequado ou pypdf: 422
        pass
    # folga larga: com a CPU freada (13% sob carga) so' abrir o subprocesso leva segundos;
    # o que o teste prova e' que termina, nao que termina rapido (issue #19)
    assert time.perf_counter() - inicio < leitura_pdf.TEMPO_LIMITE_S + 20


def test_com_limite_devolve_o_mesmo_que_a_leitura_no_processo():
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Valida ate 29/01/2027", comprimir=True)
    assert leitura_pdf.texto_de_pdf_com_limite(pdf) == leitura_pdf.texto_de_pdf(pdf)
    assert leitura_pdf.paginas_com_limite(pdf) == 1


def test_com_limite_mata_o_filho_que_estoura_o_tempo(monkeypatch):
    """Ruling R28. A garantia e' TEMPO DE PAREDE: estourou, o filho morre e o chamador
    recebe a recusa -- e nenhum processo fica para tras."""
    import multiprocessing
    import time
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 1.0)
    inicio = time.perf_counter()
    with pytest.raises(leitura_pdf.TextoInadequado) as e:
        leitura_pdf.com_limite(b"%PDF-1.4", "dormir")
    assert "demorou mais de 1 s" in str(e.value)
    assert time.perf_counter() - inicio < 4.0
    assert multiprocessing.active_children() == []


def test_contagem_de_paginas_do_pacote_usa_o_prazo_do_pacote(monkeypatch):
    """#1021: o oficio assinado real (116 paginas, DocuSign) levou 5,7 s so' para contar as paginas; com o prazo da
    certidao (10 s) a producao sob carga o recusava. O pacote conta com `TEMPO_PACOTE_S`; a certidao segue no seu."""
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Oficio assinado", comprimir=True)
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 0.001)       # nem o `spawn` cabe: so' o prazo do pacote passa
    with pytest.raises(leitura_pdf.LeituraDemorou):
        leitura_pdf.paginas_com_limite(pdf)
    assert leitura_pdf.paginas_com_limite(pdf, pacote=True) == 1


def test_leitura_sem_vaga_e_recusada_dentro_do_orcamento(monkeypatch):
    """Ruling R30. O limite de tempo protege UMA requisicao; sem teto de concorrencia,
    N uploads hostis simultaneos viram N pypdf inflando memoria ao mesmo tempo. Com as
    duas vagas ocupadas, a terceira espera o orcamento e vira recusa de fila -- nao
    fica pendurada nem abre um processo a mais."""
    import time
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 0.5)
    assert leitura_pdf._VAGAS.acquire(timeout=5)
    assert leitura_pdf._VAGAS.acquire(timeout=5)
    try:
        inicio = time.perf_counter()
        with pytest.raises(leitura_pdf.TextoInadequado) as e:
            leitura_pdf.com_limite(b"%PDF-1.4", "dormir")
        gasto = time.perf_counter() - inicio
    finally:
        leitura_pdf._VAGAS.release()
        leitura_pdf._VAGAS.release()
    assert "demais em andamento" in str(e.value)
    assert 0.4 <= gasto < 3.0, gasto      # esperou o orcamento, e so' ele


def test_filho_que_morre_sem_responder_nao_deixa_handle_nem_vaga(monkeypatch):
    """Dívida da fase 3: o filho morto sem resposta vira recusa, o cano e o processo são fechados
    (proc.close) e a vaga volta -- senão cada morte vazaria um handle e, em duas, travaria a fila."""
    import multiprocessing
    fechados = []
    real = multiprocessing.get_context("spawn")

    class Rastreado:
        """Embrulha o Process real (que o spawn precisa picklar inteiro) so' para ver o close."""
        def __init__(self, **kw):
            self._p = real.Process(**kw)
        def close(self):
            fechados.append(self._p.pid)
            self._p.close()
        def __getattr__(self, nome):
            return getattr(self._p, nome)

    class Contexto:
        Pipe = staticmethod(real.Pipe)
        Process = Rastreado

    monkeypatch.setattr(leitura_pdf.multiprocessing, "get_context", lambda _: Contexto())
    for _ in range(3):
        with pytest.raises(leitura_pdf.TextoInadequado) as e:
            leitura_pdf.com_limite(b"%PDF-1.4", "morrer")
        assert "falhou" in str(e.value)
    assert len(fechados) == 3
    assert multiprocessing.active_children() == []
    assert leitura_pdf._VAGAS.acquire(timeout=1) and leitura_pdf._VAGAS.acquire(timeout=1)
    leitura_pdf._VAGAS.release()
    leitura_pdf._VAGAS.release()


def test_spawn_que_falha_fecha_as_duas_pontas_do_cano_e_devolve_a_vaga(monkeypatch):
    pontas = []

    class Cano:
        def __init__(self):
            self.fechado = False
        def close(self):
            self.fechado = True

    class Contexto:
        def Pipe(self, duplex=False):
            par = (Cano(), Cano())
            pontas.extend(par)
            return par
        def Process(self, **_):
            raise OSError("sem handle")

    monkeypatch.setattr(leitura_pdf.multiprocessing, "get_context", lambda _: Contexto())
    with pytest.raises(OSError):
        leitura_pdf.com_limite(b"%PDF-1.4", "texto")
    assert len(pontas) == 2 and all(p.fechado for p in pontas)
    assert leitura_pdf._VAGAS.acquire(timeout=1) and leitura_pdf._VAGAS.acquire(timeout=1)
    leitura_pdf._VAGAS.release()
    leitura_pdf._VAGAS.release()


def test_erro_do_pypdf_no_filho_vira_valueerror_no_pai():
    with pytest.raises(ValueError) as e:
        leitura_pdf.com_limite(b"%PDF-1.4 lixo", "texto")
    assert type(e.value) is ValueError and str(e.value) == leitura_pdf.PDF_CORROMPIDO      # sem o nome do erro


def test_stream_grande_e_honesto_passa_e_imagem_sem_flate_nao_e_tocada():
    """Ruling R26. Certidão digitalizada em 300 dpi tem imagem Flate de 8 a 9 MB com
    razão de 2 a 4 para 1: o teto de bytes sozinho recusava documento legítimo. O que
    condena é a RAZÃO de expansão."""
    import os
    bruto = os.urandom(6 * 1024 * 1024).translate(bytes(range(16)) * 16)
    scan = zlib.compress(bruto, 1)
    assert len(bruto) / len(scan) < leitura_pdf.RAZAO_BOMBA
    leitura_pdf.conferir_streams(_objeto(
        b"<< /Filter /FlateDecode /Length " + str(len(scan)).encode() + b" >>", scan))
    # imagem sem Flate nenhum (JPEG dentro do PDF) nao entra na conta
    leitura_pdf.conferir_streams(_objeto(b"<< /Filter /DCTDecode /Length 64 >>",
                                         os.urandom(64)) + b"/FlateDecode\n")


def test_pdf_com_flate_legitimo_continua_sendo_lido():
    """A pre-checagem nao pode recusar o caso normal: quase todo PDF real comprime o
    content stream."""
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Valida ate 29/01/2027", comprimir=True)
    assert "29/01/2027" in leitura_pdf.texto_de_pdf(pdf)


def test_primeiras_paginas_le_so_duas_e_nao_tem_o_teto_da_certidao():
    """Capa do SMO (#285): o envelope do DocuSign tem centenas de paginas e a capa vem na p. 1 ou 2."""
    pdf = _pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS + 5)
    assert leitura_pdf.primeiras_paginas_com_limite(pdf) == ["", ""]


def test_ocr_do_pacote_nao_tem_o_teto_de_paginas_da_certidao(monkeypatch):
    import types
    chamadas = []

    def tesseract(cmd, input, **k):
        chamadas.append(cmd[0])
        return types.SimpleNamespace(returncode=0, stdout="página".encode())
    monkeypatch.setattr(leitura_pdf.subprocess, "run", tesseract)
    pdf = _pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS + 5)
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.texto_por_ocr(pdf, "tesseract", "tessdata")
    assert leitura_pdf.paginas_por_ocr(pdf, "tesseract", "tessdata", pacote=True) == ["página", "página"]
    assert chamadas == ["tesseract", "tesseract"]       # so' as primeiras `OCR_PAGINAS`


def test_ocr_do_pacote_vai_ao_subprocesso_no_modo_do_pacote_e_com_o_prazo_do_pacote(monkeypatch):
    """Se a chamada voltar ao modo "ocr" (teto de 20 paginas da certidao), o envelope do DocuSign e' recusado. O
    prazo do pacote e' de ponta a ponta: a espera pela vaga do OCR sai dele."""
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    monkeypatch.setattr(leitura_pdf, "configuracao_ocr", lambda: ("tesseract", "tessdata"))

    class Vaga:
        def acquire(self, timeout):
            esperas.append(timeout)
            relogio[0] += 8.0          # oito segundos na fila do OCR
            return True

        def release(self):
            pass
    esperas, pedidos = [], []
    monkeypatch.setattr(leitura_pdf, "_VAGA_OCR", Vaga())

    def com_limite(pdf, modo, limite=None, opcoes=None, ate=None):
        pedidos.append((modo, limite, opcoes, ate))
        return ["capa", ""]
    monkeypatch.setattr(leitura_pdf, "com_limite", com_limite)
    prazo = max(leitura_pdf.OCR_TEMPO_LIMITE_S, leitura_pdf.TEMPO_PACOTE_S)
    assert leitura_pdf.paginas_por_ocr_com_limite(b"%PDF-") == ["capa", ""]
    assert pedidos == [("ocr_pacote", None, ("tesseract", "tessdata"), 1000.0 + prazo)]
    assert esperas == [leitura_pdf.TEMPO_LIMITE_S]
    # e o OCR da certidao continua como era: prazo do filho, sem prazo de ponta a ponta
    leitura_pdf.texto_por_ocr_com_limite(b"%PDF-")
    assert pedidos[1] == ("ocr", leitura_pdf.OCR_TEMPO_LIMITE_S, ("tesseract", "tessdata"), None)


def test_com_limite_com_prazo_de_ponta_a_ponta_desconta_a_espera_pela_vaga(monkeypatch):
    import time
    esperas = []

    class Lotada:
        def acquire(self, timeout):
            esperas.append(timeout)
            return False
    monkeypatch.setattr(leitura_pdf, "_VAGAS", Lotada())
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.com_limite(b"", "paginas", ate=time.monotonic() + 3.0)
    assert 2.0 < esperas[0] <= 3.0               # nao os `TEMPO_LIMITE_S` fixos de antes
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.com_limite(b"", "paginas")
    assert esperas[1] == leitura_pdf.TEMPO_LIMITE_S


def test_com_limite_com_prazo_de_ponta_a_ponta_mata_o_filho_no_que_sobra():
    import time
    inicio = time.monotonic()
    with pytest.raises(leitura_pdf.TextoInadequado):
        # o `ate` manda, nao os 60 s; com a folga de `_matar` reservada, o filho ainda e' criado e morto
        leitura_pdf.com_limite(b"", "dormir", limite=60.0, ate=inicio + leitura_pdf._FOLGA_MATAR_S + 1.5)
    assert time.monotonic() - inicio < leitura_pdf._FOLGA_MATAR_S + 1.5 + 1.0


def _filho_falso(monkeypatch, relogio, responde_em=None, spawn_s=5.0, erro_recv=None, eventos=None,
                 recolhe_so_sem_teto=False):
    """`spawn` que leva `spawn_s` no relogio falso; o filho responde depois de `responde_em` s (None: nunca), nao
    sai sozinho e ignora o `terminate`, entao todo `join` gasta o que pede e so' o `kill` o derruba -- e o `kill` e'
    assincrono, como no sistema: o filho so' fica recolhido (`exitcode`) depois de um `join` com espera depois dele.
    `recolhe_so_sem_teto`: o filho morto so' e' recolhido por um `join()` sem teto (o `kill` demorou mais que ele).
    `erro_recv`: excecao que o `recv` levanta. Devolve a lista de `get_context` chamados; `eventos` recebe "kill" e "close"."""
    contextos = []
    eventos = [] if eventos is None else eventos

    class Recebe:
        def poll(self, t):
            if responde_em is None or responde_em > t:
                relogio[0] += t
                return False
            relogio[0] += responde_em
            return True

        def recv(self):
            if erro_recv is not None:
                raise erro_recv
            return ("ok", 3)

        def close(self):
            pass

    class Envia:
        def close(self):
            pass

    class Proc:
        exitcode = None

        def start(self):
            relogio[0] += spawn_s

        morto = False

        def join(self, t=None):
            if t is None:
                eventos.append("join-sem-teto")
                relogio[0] += 1.0
                if self.morto:
                    self.exitcode = -9
                return
            relogio[0] += t
            if self.morto and t > 0 and not recolhe_so_sem_teto:
                self.exitcode = -9

        def is_alive(self):
            return self.exitcode is None

        def terminate(self):
            pass

        def kill(self):
            eventos.append("kill")
            self.morto = True

        def close(self):
            eventos.append("close")

    class Ctx:
        def Pipe(self, duplex):
            return Recebe(), Envia()

        def Process(self, **k):
            return Proc()

    def get_context(modo):
        contextos.append(modo)
        return Ctx()
    monkeypatch.setattr(leitura_pdf.multiprocessing, "get_context", get_context)
    return contextos


def test_com_limite_com_prazo_conta_o_spawn_e_o_encerramento_do_filho(monkeypatch):
    """Gate Sol, rodada 3: o tempo do filho era calculado antes do `spawn` (0,3 a 1 s no Windows, mais sob carga) e
    o `_matar` (ate' 4 s) vinha por fora; o prazo de ponta a ponta estourava."""
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    _filho_falso(monkeypatch, relogio)                      # filho que nunca responde
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.com_limite(b"", "paginas", ate=1060.0)
    assert relogio[0] <= 1060.0


def test_com_limite_com_prazo_filho_que_responde_e_nao_sai_cabe_no_prazo(monkeypatch):
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    _filho_falso(monkeypatch, relogio, responde_em=50.0)
    assert leitura_pdf.com_limite(b"", "paginas", ate=1060.0) == 3
    assert relogio[0] <= 1060.0


def test_com_limite_sem_prazo_para_o_filho_nem_o_cria(monkeypatch):
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])

    class VagaDemorada:
        def acquire(self, timeout):
            relogio[0] += 58.0
            return True

        def release(self):
            pass
    monkeypatch.setattr(leitura_pdf, "_VAGAS", VagaDemorada())
    contextos = _filho_falso(monkeypatch, relogio)
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.com_limite(b"", "paginas", ate=1060.0)
    assert contextos == [] and relogio[0] <= 1060.0


def test_com_limite_com_prazo_spawn_que_come_a_folga_de_matar_nao_passa_do_prazo(monkeypatch):
    """Gate Sol, rodada 3 da correcao: com `ate` = inicio + 6 s, a pre-checagem passa (sobram 2 s alem da folga), o
    `spawn` de 5 s come a folga e o `_matar` de 4 s fixos chegava a inicio + 9 s."""
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    eventos = []

    class Vaga:
        def acquire(self, timeout):
            return True

        def release(self):
            eventos.append("release")
    monkeypatch.setattr(leitura_pdf, "_VAGAS", Vaga())
    _filho_falso(monkeypatch, relogio, eventos=eventos)
    with pytest.raises(leitura_pdf.TextoInadequado):
        leitura_pdf.com_limite(b"", "paginas", ate=1006.0)
    # o `terminate` espera so' o que sobra do prazo; depois do `kill`, o filho e' sempre recolhido (`close`) antes
    # de soltar a vaga, mesmo passando do prazo ate' o teto do recolhimento (ultima passada da rodada 3)
    assert eventos == ["kill", "close", "release"]
    assert relogio[0] <= 1006.0 + leitura_pdf._TETO_RECOLHER_S


def test_com_limite_erro_inesperado_depois_do_spawn_mata_o_filho_antes_de_soltar_a_vaga(monkeypatch):
    """Gate Sol, rodada 3 da correcao: `recv` levantando OSError (ou MemoryError) soltava a vaga com o filho vivo,
    furando o teto de duas leituras simultaneas."""
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    eventos = []

    class Vaga:
        def acquire(self, timeout):
            return True

        def release(self):
            eventos.append("release")
    monkeypatch.setattr(leitura_pdf, "_VAGAS", Vaga())
    for erro in (OSError("cano quebrado"), MemoryError()):
        eventos.clear()
        _filho_falso(monkeypatch, relogio, responde_em=1.0, erro_recv=erro, eventos=eventos)
        with pytest.raises(type(erro)):
            leitura_pdf.com_limite(b"", "paginas")
        assert eventos == ["kill", "close", "release"], erro


def test_com_limite_filho_que_nao_morre_no_teto_e_esperado_antes_de_soltar_a_vaga(monkeypatch):
    """Gate Sol, rodada extra de 03/11: se o `join` com teto depois do `kill` vencia com o filho vivo, o `close` era
    pulado e a vaga solta com o filho vivo. A vaga so' sai depois de o filho morrer de fato."""
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    eventos = []

    class Vaga:
        def acquire(self, timeout):
            return True

        def release(self):
            eventos.append("release")
    monkeypatch.setattr(leitura_pdf, "_VAGAS", Vaga())
    for ate in (None, 1006.0):
        eventos.clear()
        _filho_falso(monkeypatch, relogio, eventos=eventos, recolhe_so_sem_teto=True)
        with pytest.raises(leitura_pdf.TextoInadequado):
            leitura_pdf.com_limite(b"", "paginas", limite=1.0, ate=ate if ate is None else relogio[0] + 6.0)
        assert eventos == ["kill", "join-sem-teto", "close", "release"], ate


# --- o mesmo PDF nao se le duas vezes -------------------------------------------------

@pytest.fixture
def programas(monkeypatch):
    """Os programas de leitura abertos no teste, pelo nome da linha de trabalho que abriu cada um. Contado na fonte (o
    `spawn` do Python), e nao em `com_limite`, que tambem responde sem abrir programa."""
    import threading
    from multiprocessing import context
    abertos = []
    abrir = context.SpawnProcess._Popen

    def contar(processo):
        abertos.append(threading.current_thread().name)
        return abrir(processo)
    monkeypatch.setattr(context.SpawnProcess, "_Popen", staticmethod(contar))
    return abertos


def test_o_mesmo_pdf_lido_do_mesmo_jeito_abre_um_programa_so(programas):
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Valida ate 29/01/2027")
    texto = leitura_pdf.texto_de_pdf_com_limite(pdf)
    assert "29/01/2027" in texto and len(programas) == 1
    assert leitura_pdf.texto_de_pdf_com_limite(bytes(bytearray(pdf))) == texto      # outro pedido, os mesmos bytes
    assert len(programas) == 1
    # outro modo, outras opcoes e outro arquivo sao outras leituras
    assert leitura_pdf.paginas_com_limite(pdf) == 1 and len(programas) == 2
    assert leitura_pdf.paginas_com_limite(pdf, pacote=True) == 1 and len(programas) == 3
    assert leitura_pdf.paginas_iniciais_com_limite(pdf, 1) == leitura_pdf.paginas_iniciais_com_limite(pdf, 1) == [texto]
    assert len(programas) == 4
    assert leitura_pdf.paginas_iniciais_com_limite(pdf, 5) == [texto] and len(programas) == 5
    assert "outro" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("outro arquivo")) and len(programas) == 6


def test_ler_e_gravar_a_certidao_abrem_metade_dos_programas(client_admin, monkeypatch, programas):
    """O gesto inteiro do "Anexar PDF", pelas rotas: eram quatro programas (duas leituras para mostrar e as mesmas duas
    para gravar). Gravar continua decidindo pelos bytes do proprio pedido: outro arquivo e' lido de novo."""
    import datetime
    import unicodedata
    from app import tempo
    from tests.conftest import _pdf_com_texto
    monkeypatch.setattr(tempo, "hoje_local", lambda: datetime.date(2026, 9, 23))
    texto = (pathlib.Path(__file__).parent / "fixtures" / "certidoes" / "trabalhista-alfa.txt").read_text(encoding="utf-8")
    pdf = _pdf_com_texto(unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode())

    def arquivo(dados):
        return {"arquivo": ("cndt.pdf", dados, "application/pdf")}
    lida = client_admin.post("/api/documentos/anexar/ler", files=arquivo(pdf)).json()
    assert lida["ok"] is True and lida["leitura"]["validade"] == "2026-12-21" and len(programas) == 2
    gravada = client_admin.post("/api/documentos/anexar", files=arquivo(pdf))
    assert gravada.status_code == 201, gravada.text
    assert gravada.json()["leitura"] == "automatica" and len(programas) == 2
    trocado = client_admin.post("/api/documentos/anexar", files=arquivo(_pdf_com_texto("Oficio qualquer")))
    assert trocado.status_code == 422 and len(programas) == 4


def test_recusa_estouro_e_os_outros_modos_nao_ficam_guardados(monkeypatch, programas):
    from tests.conftest import _pdf_com_texto
    longo = _pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS + 1)
    for _ in range(2):
        with pytest.raises(leitura_pdf.PaginasDemais):
            leitura_pdf.texto_de_pdf_com_limite(longo)
    assert len(programas) == 2                     # a recusa se refaz
    pdf = _pdf_com_texto("Valida ate 29/01/2027")
    with monkeypatch.context() as m:
        m.setattr(leitura_pdf, "TEMPO_LIMITE_S", 0.001)
        with pytest.raises(leitura_pdf.LeituraDemorou):
            leitura_pdf.texto_de_pdf_com_limite(pdf)
    assert "29/01/2027" in leitura_pdf.texto_de_pdf_com_limite(pdf)     # o estouro nao condena o arquivo
    assert len(programas) == 4
    for _ in range(2):
        assert leitura_pdf.juntar_com_limite([pdf, pdf])[1] == 2
    assert len(programas) == 6
    assert leitura_pdf.MODOS_GUARDADOS.isdisjoint({"ocr", "ocr_pacote", "juntar", "ancoras", "conferir_carta"})


def test_leitura_guardada_vence_no_prazo(monkeypatch):
    relogio = [1000.0]
    monkeypatch.setattr(leitura_pdf.time, "monotonic", lambda: relogio[0])
    guardadas = leitura_pdf._LeiturasGuardadas()
    guardadas.guardar(("a",), "primeira")
    relogio[0] += leitura_pdf.GUARDA_S - 1
    guardadas.guardar(("b",), 3)
    assert guardadas.pegar(("a",)) == ("primeira",)
    relogio[0] += 1
    assert guardadas.pegar(("a",)) is None and guardadas.pegar(("b",)) == (3,)      # conta da leitura, nao do uso
    relogio[0] += leitura_pdf.GUARDA_S
    assert guardadas.pegar(("b",)) is None and guardadas.bytes == 0


def test_leituras_guardadas_nao_passam_do_teto():
    """O teto e' de tamanho: 32 pacotes de 400 paginas seriam 256 MB de texto."""
    import sys
    pagina = "x" * leitura_pdf.TETO_CARACTERES_PAGINA
    pacote = [pagina + str(i) for i in range(400)]
    peso = sum(sys.getsizeof(p) for p in pacote)
    assert 7_500_000 < peso < 9_000_000                  # o pacote de 400 paginas cheias, medido
    guardadas = leitura_pdf._LeiturasGuardadas()
    for n in range(8):
        guardadas.guardar((n,), pacote)
        assert guardadas.bytes <= leitura_pdf.GUARDA_TETO_BYTES
    assert [n for n in range(8) if guardadas.pegar((n,))] == [6, 7]      # ficam as mais novas
    guardadas.guardar(("enorme",), pacote * 3)                          # sozinho passa do teto: nem entra nem expulsa
    assert guardadas.pegar(("enorme",)) is None and guardadas.pegar((7,)) is not None
    for n in range(40_000):                                             # so' numeros: cada um tambem pesa
        guardadas.guardar(("paginas", n), 1)
    assert guardadas.bytes <= leitura_pdf.GUARDA_TETO_BYTES and len(guardadas._itens) < 20_000
    guardadas.guardar(("paginas", 39_999), 2)                           # a mesma leitura de novo nao conta em dobro
    assert guardadas.pegar(("paginas", 39_999)) == (2,)
    assert guardadas.bytes == sum(item[1] for item in guardadas._itens.values())


def test_mudar_a_lista_devolvida_nao_muda_a_guardada():
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Valida ate 29/01/2027")
    primeira = leitura_pdf.paginas_iniciais_com_limite(pdf, 5)
    certo = list(primeira)
    primeira.append("rabisco")
    segunda = leitura_pdf.paginas_iniciais_com_limite(pdf, 5)
    assert segunda == certo
    segunda.clear()
    assert leitura_pdf.paginas_iniciais_com_limite(pdf, 5) == certo


def test_leituras_guardadas_por_varias_linhas_de_trabalho_ao_mesmo_tempo():
    """As rotas rodam em linhas de trabalho: a conta dos bytes e a ordem nao podem se perder com todas mexendo juntas."""
    import threading
    guardadas = leitura_pdf._LeiturasGuardadas()
    falhas = []

    def mexer(semente):
        try:
            for i in range(300):
                chave = ("pdf", (semente * 7 + i) % 40)
                guardadas.guardar(chave, ["y" * 100_000] * (1 + i % 9))
                lida = guardadas.pegar(chave)
                assert lida is None or set(lida[0]) == {"y" * 100_000}
        except Exception as e:
            falhas.append(e)
    linhas = [threading.Thread(target=mexer, args=(n,)) for n in range(8)]
    for t in linhas:
        t.start()
    for t in linhas:
        t.join(60)
    assert not falhas and not any(t.is_alive() for t in linhas)
    assert guardadas.bytes == sum(item[1] for item in guardadas._itens.values()) <= leitura_pdf.GUARDA_TETO_BYTES


# --- leitor ja' aberto ----------------------------------------------------------------

def _esperar_prontos():
    import time
    fim = time.monotonic() + 60
    while len(leitura_pdf._PRONTOS) < leitura_pdf.LEITORES_PRONTOS:
        assert time.monotonic() < fim, "o leitor nao nasceu"
        time.sleep(0.02)


@pytest.fixture
def leitores():
    """Os dois leitores a' espera, como no servidor; no fim do teste nenhum programa fica para tras."""
    import multiprocessing
    leitura_pdf.ligar_leitores()
    _esperar_prontos()
    yield leitura_pdf._PRONTOS
    leitura_pdf.desligar_leitores()
    assert multiprocessing.active_children() == []
    assert leitura_pdf._VAGAS.acquire(timeout=1) and leitura_pdf._VAGAS.acquire(timeout=1)
    leitura_pdf._VAGAS.release()
    leitura_pdf._VAGAS.release()


def _na_hora(programas) -> int:
    """Quantos programas abriram com a pessoa esperando (e nao na linha que repoe os leitores)."""
    return sum(linha != "leitores-prontos" for linha in programas)


def test_com_leitor_pronto_nenhum_programa_abre_na_hora(programas, leitores):
    from tests.conftest import _pdf_com_texto
    pdf = _pdf_com_texto("Valida ate 29/01/2027", comprimir=True)
    texto = leitura_pdf.texto_de_pdf(pdf)
    for ler, certo in ((leitura_pdf.texto_de_pdf_com_limite, texto),
                       (leitura_pdf.paginas_com_limite, 1),
                       (lambda x: leitura_pdf.paginas_com_limite(x, pacote=True), 1),
                       (leitura_pdf.primeiras_paginas_com_limite, [texto]),
                       (lambda x: leitura_pdf.paginas_iniciais_com_limite(x, 5), [texto]),
                       (leitura_pdf.textos_por_pagina_com_limite, [texto])):
        assert ler(pdf) == ler(pdf) == certo                     # a segunda vez volta da memoria
        _esperar_prontos()
    assert _na_hora(programas) == 0 and len(programas) == 2 + 6      # cada um le' um PDF so', e outro nasce no lugar
    # sem nenhum pronto, o programa abre na hora, como sempre
    leitura_pdf.desligar_leitores()
    assert "outro" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("outro arquivo")) and _na_hora(programas) == 1


def test_recusa_do_leitor_pronto_e_a_mesma_de_sempre(leitores):
    with pytest.raises(leitura_pdf.PaginasDemais) as e:
        leitura_pdf.texto_de_pdf_com_limite(_pdf_de_n_paginas(leitura_pdf.TETO_PAGINAS + 1))
    assert "páginas" in str(e.value)
    with pytest.raises(ValueError) as e:
        leitura_pdf.texto_de_pdf_com_limite(b"%PDF-1.4 lixo")
    assert type(e.value) is ValueError and str(e.value) == leitura_pdf.PDF_CORROMPIDO


def test_pdf_que_demora_e_morto_no_prazo_com_o_leitor_pronto_e_devolve_a_vaga(monkeypatch, programas, leitores):
    import time
    from tests.conftest import _pdf_com_texto
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 1.0)
    time.sleep(1.1)              # esperar pelo PDF nao gasta o prazo: ele conta da entrega
    leitor = leitores._fila[0][0]
    inicio = time.perf_counter()
    with pytest.raises(leitura_pdf.LeituraDemorou) as e:
        leitura_pdf.com_limite(b"%PDF-1.4", "dormir")
    assert "demorou mais de 1 s" in str(e.value)
    assert 1.0 <= time.perf_counter() - inicio < 4.0
    with pytest.raises(ValueError, match="closed"):
        leitor.is_alive()        # morto, recolhido e fechado
    assert _na_hora(programas) == 0
    assert leitura_pdf._VAGAS.acquire(timeout=0) and leitura_pdf._VAGAS.acquire(timeout=0)      # as duas vagas voltaram
    leitura_pdf._VAGAS.release()
    leitura_pdf._VAGAS.release()
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 10.0)
    assert "29/01/2027" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("Valida ate 29/01/2027"))


def test_leitor_pronto_nao_fura_o_teto_de_duas_leituras(monkeypatch, programas, leitores):
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 0.3)
    assert leitura_pdf._VAGAS.acquire(timeout=5) and leitura_pdf._VAGAS.acquire(timeout=5)
    try:
        with pytest.raises(leitura_pdf.LeituraOcupada) as e:
            leitura_pdf.com_limite(b"%PDF-1.4", "dormir")
    finally:
        leitura_pdf._VAGAS.release()
        leitura_pdf._VAGAS.release()
    assert "demais em andamento" in str(e.value) and len(leitores) == 2 and len(programas) == 2


def test_leitor_morto_na_espera_e_trocado_sem_erro(monkeypatch, programas, leitores):
    from tests.conftest import _pdf_com_texto

    def matar(quantos):
        for proc, _, _ in list(leitores._fila)[:quantos]:
            proc.kill()
            proc.join(10)
    matar(1)
    assert "primeiro" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("primeiro"))
    assert _na_hora(programas) == 0              # o outro leitor assumiu
    _esperar_prontos()                           # e os dois lugares se preencheram
    assert all(proc.is_alive() for proc, _, _ in leitores._fila)
    monkeypatch.setattr(leitura_pdf._LeitoresProntos, "_nascer", lambda self, parar: None)
    matar(2)
    assert "segundo" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("segundo"))
    assert _na_hora(programas) == 1              # os dois mortos e nenhum no lugar: o programa abriu na hora


@pytest.mark.skipif(sys.platform == "win32", reason="SIGSTOP nao existe no Windows")
def test_leitor_parado_pelo_sistema_nao_segura_a_leitura(monkeypatch, programas, leitores):
    """Vivo mas sem responder: a chamada antes da entrega tem prazo proprio, e o PDF vai para um programa novo."""
    import os
    import signal
    import time
    from tests.conftest import _pdf_com_texto
    monkeypatch.setattr(leitura_pdf, "_CHAMADA_S", 0.3)
    for proc, _, _ in leitores._fila:
        os.kill(proc.pid, signal.SIGSTOP)
    inicio = time.perf_counter()
    assert "29/01/2027" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("Valida ate 29/01/2027"))
    assert _na_hora(programas) == 1 and time.perf_counter() - inicio < 15


def test_leitor_que_morre_com_o_pdf_na_mao_vira_recusa_e_o_pdf_nao_vai_a_outro(programas, leitores):
    """Crash nativo no meio da leitura (o que um PDF hostil pode causar): e' do arquivo, nao da espera."""
    with pytest.raises(leitura_pdf.TextoInadequado) as e:
        leitura_pdf.com_limite(b"%PDF-1.4", "morrer")
    assert "falhou" in str(e.value)
    _esperar_prontos()
    assert _na_hora(programas) == 0 and len(programas) == 2 + 1       # so' um leitor se perdeu


@pytest.mark.parametrize("pronto", [True, False])
def test_programa_que_ja_morreu_quando_o_servidor_olha_vira_recusa(monkeypatch, request, pronto):
    """No Windows o cano que o outro lado ja' fechou faz o `poll` levantar BrokenPipeError (PeekNamedPipe), em vez de deixar
    o fim do cano para o `recv`. Com o leitor ja' aberto a morte pode vir antes da olhada: e' a mesma recusa, nao um 500."""
    import multiprocessing
    if pronto:
        request.getfixturevalue("leitores")
    canos = multiprocessing.get_context("spawn").Pipe(duplex=False)
    olhar = type(canos[0]).poll
    for cano in canos:
        cano.close()

    def como_no_windows(cano, prazo=0.0):
        if prazo != leitura_pdf.TEMPO_LIMITE_S:        # a chamada ao leitor e a espera de ele nascer
            return olhar(cano, prazo)
        olhar(cano, prazo)
        raise BrokenPipeError(109, "The pipe has been ended")
    monkeypatch.setattr(type(canos[0]), "poll", como_no_windows)
    with pytest.raises(leitura_pdf.TextoInadequado, match="falhou"):
        leitura_pdf.com_limite(b"%PDF-1.4", "morrer")


def test_leituras_ao_mesmo_tempo_recebem_cada_uma_a_sua_resposta(monkeypatch, leitores):
    import threading
    from tests.conftest import _pdf_com_texto
    monkeypatch.setattr(leitura_pdf, "TEMPO_LIMITE_S", 60.0)      # quem espera a vaga nao pode cair pela carga da maquina
    respostas, juntas = {}, threading.Barrier(6)

    def ler(n):
        juntas.wait(30)
        for volta in range(2):
            respostas[n, volta] = leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto(f"arquivo {n} volta {volta}"))
    linhas = [threading.Thread(target=ler, args=(n,)) for n in range(6)]
    for t in linhas:
        t.start()
    for t in linhas:
        t.join(120)
    assert respostas == {(n, volta): f"arquivo {n} volta {volta}" for n in range(6) for volta in range(2)}


def test_ocr_montagem_ancoras_e_conferencia_abrem_o_seu_programa(programas, leitores):
    from tests.conftest import _pdf_com_texto
    assert leitura_pdf.juntar_com_limite([_pdf_com_texto("a"), _pdf_com_texto("b")])[1] == 2
    assert _na_hora(programas) == 1 and len(leitores) == 2
    assert leitura_pdf.MODOS_DO_PRONTO.isdisjoint({"ocr", "ocr_pacote", "juntar", "ancoras", "conferir_carta"})


def test_leitor_que_nao_nasce_fecha_os_canos_e_as_leituras_seguem(monkeypatch, caplog):
    import threading
    pontas = []

    class Cano:
        fechado = False

        def close(self):
            self.fechado = True

    class Contexto:
        def Pipe(self, duplex=False):
            par = (Cano(), Cano())
            pontas.extend(par)
            return par

        def Process(self, **_):
            raise OSError("sem memoria")
    with monkeypatch.context() as m:
        m.setattr(leitura_pdf.multiprocessing, "get_context", lambda _: Contexto())
        assert leitura_pdf._LeitoresProntos()._nascer(threading.Event()) is None
    assert len(pontas) == 4 and all(p.fechado for p in pontas) and "nao nasceu" in caplog.text
    from tests.conftest import _pdf_com_texto
    monkeypatch.setattr(leitura_pdf._LeitoresProntos, "_nascer", lambda self, parar: None)
    leitura_pdf.ligar_leitores()
    try:
        assert "29/01/2027" in leitura_pdf.texto_de_pdf_com_limite(_pdf_com_texto("Valida ate 29/01/2027"))
    finally:
        leitura_pdf.desligar_leitores()


def _vivos(pids) -> list[int]:
    """Os que ainda rodam (o morto que ninguem recolheu, `Z`, nao conta)."""
    if sys.platform == "win32":
        def vivo(pid):
            r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True)
            return str(pid) in r.stdout
    else:
        def vivo(pid):
            estado = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
            return estado != "" and not estado.startswith("Z")
    return [pid for pid in pids if vivo(pid)]


def test_servidor_morto_a_forca_leva_os_leitores_junto():
    """No deploy a tarefa que para nao leva o servidor, que e' morto pela porta: programa nenhum fica, nem os dois leitores
    a' espera, nem o leitor no meio de um PDF, nem o programa que abriu na hora."""
    import time
    servidor = subprocess.Popen([sys.executable, "-c", """
import multiprocessing, threading, time
from app import leitura_pdf as L
def prontos():
    while len(L._PRONTOS) < L.LEITORES_PRONTOS:
        time.sleep(0.02)
L.ligar_leitores()
prontos()
threading.Thread(target=L.com_limite, args=(b"%PDF-1.4", "dormir", 50.0), daemon=True).start()
while len(L._PRONTOS) == L.LEITORES_PRONTOS:
    time.sleep(0.02)
prontos()
threading.Thread(target=L.com_limite, args=(b"%PDF-1.4", "dormir"), kwargs={"ate": time.monotonic() + 50.0}, daemon=True).start()
while len(multiprocessing.active_children()) < 4:
    time.sleep(0.02)
print(*[p.pid for p in multiprocessing.active_children()], flush=True)
time.sleep(60)
"""], stdout=subprocess.PIPE, text=True, cwd=pathlib.Path(__file__).resolve().parents[1])
    try:
        pids = [int(x) for x in servidor.stdout.readline().split()]
        assert len(pids) == 4 and _vivos(pids) == pids
    finally:
        servidor.kill()
        servidor.wait(30)
        servidor.stdout.close()
    fim = time.monotonic() + 10          # leva menos de 1 s; a folga e' da maquina carregada
    while _vivos(pids) and time.monotonic() < fim:
        time.sleep(0.05)
    assert _vivos(pids) == []


def test_servidor_no_ar_le_com_o_codigo_da_versao_anterior_no_disco(tmp_path):
    """O deploy troca os arquivos com o servidor no ar e so' depois reinicia: na volta de versao, o programa que o servidor
    novo abre importa o codigo anterior. O que ele chama e' o que os dois tem: `_trabalho`, com os mesmos argumentos."""
    modulo = tmp_path / "app" / "leitura_pdf.py"
    modulo.parent.mkdir()
    (tmp_path / "app" / "__init__.py").touch()
    modulo.write_text(pathlib.Path(leitura_pdf.__file__).read_text(encoding="utf-8"), encoding="utf-8")
    r = subprocess.run([sys.executable, "-B", "-c", """
import pathlib, sys
from app import leitura_pdf as L
pathlib.Path(L.__file__).write_text(sys.argv[1], encoding="utf-8")
print(L.texto_de_pdf_com_limite(b"%PDF-1.4"))
""", "def _trabalho(pdf, modo, envia, opcoes=None):\n    envia.send(('ok', f'versao anterior leu {modo}'))\n    envia.close()\n"],
                       capture_output=True, text=True, cwd=tmp_path, timeout=60)
    assert r.stdout.strip() == "versao anterior leu texto", r.stderr


def test_so_o_servidor_no_ar_liga_os_leitores(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import create_app
    feitos = []
    monkeypatch.setattr(leitura_pdf, "ligar_leitores", lambda: feitos.append("ligar"))
    monkeypatch.setattr(leitura_pdf, "desligar_leitores", lambda: feitos.append("desligar"))
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("DASH_SEM_JOBS", "1")
    monkeypatch.setenv("DASH_SEM_FRONTEND", "1")
    with TestClient(create_app()):               # a chave esta' ligada na suite inteira (conftest)
        pass
    assert feitos == []
    monkeypatch.delenv("DASH_SEM_LEITOR_PRONTO")
    app = create_app()
    assert feitos == []                          # montar o app nao e' estar no ar
    with TestClient(app) as c:
        assert feitos == ["ligar"] and c.get("/api/health").status_code == 200
    assert feitos == ["ligar", "desligar"]


# --- de quem e' o CNPJ (achado 3 do gate 3) -------------------------------------------
#
# Certidao estadual/municipal imprime o CNPJ DO ORGAO no timbre, acima do contribuinte.
# "O primeiro com DV valido" pendurava a certidao no orgao emissor -- e o CNPJ e' a
# chave que liga o documento a entidade.

ORGAO = "12345678000195"         # CNPJ SINTETICO com DV valido; nenhum orgao real
MUNICIPAL = """PREFEITURA MUNICIPAL DE CUIABÁ
SECRETARIA MUNICIPAL DE FAZENDA — CNPJ 12.345.678/0001-95
CERTIDÃO NEGATIVA DE DÉBITOS MUNICIPAIS
Contribuinte: LOTUFO ENGENHARIA LTDA
CNPJ: 31.200.101/0001-30
Emitida em: 17/08/2026
Válida até: 15/11/2026
"""











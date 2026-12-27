"""Protocolo de medicao feito pelo sistema (bloco 5): familias, pecas, carta, pacote, assinado, envio."""
import datetime
import io
import json
import pathlib
import random
import re
import time

import pypdf
import pytest
import yaml
from fpdf import FPDF

from app import (arquivos, auditoria, auth, cadastro_aplicar, carta, certidoes, correio, db, destinatarios, documentos, envio_reserva, graph,
                 leitura_pdf, protocolo, tempo)
from app import assinatura as assinatura_pdf

# Gera PDF com a fonte da producao (Arial no Windows): a CI roda este modulo nos dois jobs (marcador pdf).
pytestmark = pytest.mark.pdf

D = datetime.date
HOJE = D(2026, 9, 16)             # o dia de `tempo.hoje_local` no cenario
CARTAS = yaml.safe_load((pathlib.Path(__file__).parents[2] / "cadastro-exemplo" / "cartas.yaml").read_text(encoding="utf-8"))
CINCO = ["federal", "fgts", "trabalhista", "estadual", "municipal"]


def _contrato(nome, orgao, numero):
    return {"nome_curto": nome, "numero_instrumento": numero, "orgao": orgao, "entidade": "lotufo",
            "objeto": nome, "objeto_completo": f"EXECUÇÃO DA OBRA {nome.upper()}", "municipio": "Cuiabá",
            "lei": "14.133", "cno": None, "numero_processo": None, "centro_custo_rm": None,
            "valor_original_centavos": 100_000_000, "percentual_direito_bp": 10000, "execucao_inicio": "2025-01-01",
            "execucao_fim": "2027-01-01", "vigencia_inicio": None, "vigencia_fim": "2027-04-01", "status": "ativo",
            "status_desde": None, "sem_reajuste": False, "datas_base": [],
            "fiscais": [{"nome": "Beatriz Exemplo", "email": "fiscal@exemplo.gov.br", "desde": "2026-01-01",
                         "cargo": "Engenheira Fiscal", "tratamento": "Senhora", "portaria": None}],
            "destinatarios_extras": [], "instrumentos": [], "cno_caminho": None}


def _pdf(texto: str) -> bytes:
    return carta.pagina_titulo([texto])


def _gravar(pasta, dados, ext="pdf"):
    return arquivos.gravar_bytes(pasta, dados, ext)


@pytest.fixture
def cenario(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2026, 9, 16))
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "Maria", "maria@l.com", "senha-forte-123", "admin")
    cad = {"orgaos": [
        {"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
         "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "protocolo_copia": ["maria@l.com", "leo@l.com"],
                    "carta_destinatario": ["A MT PARTICIPAÇÕES E PROJETOS S.A – MT-PAR"],
                    "ordem_certidoes": ["municipal", "trabalhista", "estadual", "federal", "fgts"],
                    "documentos_medicao": CINCO, "documentos_reajuste": CINCO}},
        {"chave": "sinfra-x", "nome": "SINFRA - X", "familia": "sinfra", "cnpj": None,
         "regras": {"protocolo_para": ["sinfra@orgao-a.exemplo.com.br"], "protocolo_copia": ["leo@l.com"],
                    "limite_mb_por_documento": 25,
                    "pecas": [{"tipo": "boletim", "rotulo": "Boletim de medição", "exigida": True},
                              {"tipo": "planilha", "rotulo": "Planilha editável", "exigida": True, "solto": True}],
                    "documentos_medicao": CINCO + ["regularidade"], "documentos_reajuste": CINCO}}],
        "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
        "contratos": [_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), _contrato("Obra SINFRA", "sinfra-x", "IC 1/2026")],
        "avisos": [], "geral": {"cartas": CARTAS}}
    cadastro_aplicar.aplicar(c, uid, cad)
    ids = {"uid": uid, "usuario": {"id": uid, "email": "maria@l.com"},
           "mtpar": c.execute("SELECT id FROM contratos WHERE nome_curto='Obra MTPAR'").fetchone()[0],
           "sinfra": c.execute("SELECT id FROM contratos WHERE nome_curto='Obra SINFRA'").fetchone()[0]}
    for chave in CINCO:
        rel, sha = _gravar("certidoes", _pdf(f"CERTIDAO {chave.upper()}"))
        certidoes.registrar(c, uid, 1, documentos.tipo_por_chave(c, chave)["id"], "2026-09-01", "2026-12-31", rel, sha,
                            "upload", natureza="negativa", leitura="automatica")
    rel, sha = _gravar("regularidades", _pdf("REGULARIDADE 07/2026"))
    documentos.registrar_regularidade(c, uid, 1, "2026-07", rel, sha, 100, "072026 - LOTUFO.pdf")
    for obra in ("mtpar", "sinfra"):
        for tipo in ("execucao", "reajuste"):
            c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                      "VALUES (?, 23, ?, '2026-09', 'nota_emitida', 1000000)", (ids[obra], tipo))
            mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
            ids[f"{obra}_{'exec' if tipo == 'execucao' else 'reaj'}"] = mid
            rel, sha = _gravar("notas", _pdf(f"NFS-e 23{mid:02d}"))
            c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, "
                      "sha256, tamanho) VALUES (?,?,?,?,?,?,?,?,?)",
                      (mid, "operacao", "nfs", f"NFS-e 23{mid:02d}.pdf", f"23{mid:02d}", f"pdf:{sha}", rel, sha, 10))
    c.commit()
    yield c, ids
    c.close()


def _textos(rel: str) -> list[str]:
    return leitura_pdf.textos_por_pagina_com_limite(arquivos.caminho_seguro(rel).read_bytes())


# --- parte 1: familias, criar, pecas, carta, montagem, pendencias ----------------------------------

def test_etapas_por_familia(cenario):
    c, ids = cenario
    assert [e.chave for e in protocolo.etapas_do_contrato(c, ids["mtpar"])] == ["unico"]
    assert [e.chave for e in protocolo.etapas_do_contrato(c, ids["sinfra"])] == ["medicao", "nota"]


def test_criar_normaliza_o_oficio_e_recusa_medicao_encerrada(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    assert protocolo.detalhe(c, pid)["numero_oficio"] == "CT-301-LT-2026"
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (ids["mtpar_reaj"],)); c.commit()
    with pytest.raises(ValueError, match="cancelada"):
        protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")


def test_mtpar_nao_junta_execucao_e_reajuste(cenario):
    c, ids = cenario
    with pytest.raises(ValueError, match="separad"):
        protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"], ids["mtpar_reaj"]], "301")


def test_montar_mtpar_carta_notas_e_certidoes_na_ordem_do_orgao(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    r = protocolo.montar(c, ids["uid"], pid)
    textos = _textos(r["arquivo"])
    assert "CT/301/LT/2026" in textos[0] and "A/C: Beatriz Exemplo" in textos[0] and "Ref.: 23ª medição (01/09/2026" in textos[0]   # #1090: minúscula no assunto
    assert "Prezada Senhora" in textos[0] and "EXECUÇÃO DA OBRA OBRA MTPAR" in textos[0]
    assert "NFS-e" in textos[1]
    assert "MUNICIPAL" in textos[2] and "FGTS" in textos[6]            # ordem_certidoes do orgao
    assert r["nome"] == "CT-301-LT-2026 - Obra MTPAR - 23ª Medição (09.2026).pdf"
    assert protocolo.detalhe(c, pid)["situacao"] == "montado"


def test_carta_da_nota_leva_o_periodo_da_medicao_e_sem_ele_o_do_espelho(cenario):
    """A medicao que cobre dois meses: a carta ao orgao diz o periodo dela, tambem quando o espelho saiu so' com o
    ultimo mes (depois que a nota chega, o espelho nao se gera mais)."""
    c, ids = cenario
    mid = ids["mtpar_exec"]
    c.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, regra_sha256, "
              "criado_por, periodo_inicio, periodo_fim) VALUES (?,23,'2026-09',1,'vigente','{}','[]','x',?,'2026-08-15','2026-09-30')",
              (ids["mtpar"], ids["uid"]))
    c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id) VALUES (last_insert_rowid(), ?)", (mid,)); c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [mid], "301")
    def carta_montada():
        return _textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])[0]
    assert "Ref.: 23ª medição (15/08/2026 a 30/09/2026" in " ".join(carta_montada().split())        # so' o espelho tem
    c.execute("UPDATE medicoes SET periodo_inicio='2026-08-01', periodo_fim='2026-09-30' WHERE id=?", (mid,)); c.commit()
    assert "Ref.: 23ª medição (01/08/2026 a 30/09/2026" in " ".join(carta_montada().split())
    # o reajuste registrado com a planilha da medicao nao tem periodo proprio: a carta separada dele diz o da medicao
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    assert "(01/08/2026 a 30/09/2026" in " ".join(carta_montada().split())


def test_obra_propria_pede_montar_de_novo_quando_entra_nota_que_o_pacote_nao_levou(cenario):
    """O pacote guarda as notas que levou (#873, migracao 096). A nota que passa a ir ao orgao depois da montagem pede montar
    de novo em qualquer obra: sem isso a tela lista a nota e o PDF assinado sai sem ela. Outra impressao de uma nota que ja'
    esta' na carta nao exige nova assinatura."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.montar(c, ids["uid"], pid)
    nota, numero = c.execute("SELECT id, numero_nf FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                             (ids["mtpar_exec"],)).fetchone()
    assert json.loads(protocolo._linha(c, pid)["montado_notas"]) == [nota]

    def anexar(numero_nf, texto):
        rel, sha = _gravar("notas", _pdf(texto))
        c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, "
                  "tamanho) VALUES (?, 'operacao', 'nfs', ?, ?, ?, ?, ?, 10)",
                  (ids["mtpar_exec"], f"{texto}.pdf", numero_nf, f"pdf:{sha}", rel, sha))
        c.commit()
        return protocolo.motivos_bloqueio(c, protocolo._linha(c, pid), D(2026, 9, 16))
    assert protocolo.PACOTE_NOTAS_MUDARAM not in anexar(f"000{numero}", "segunda via")
    assert protocolo.PACOTE_NOTAS_MUDARAM in anexar("2399", "NFS-e 2399")
    # montado de novo (na MT-PAR, uma carta por nota), leva a que entrou e solta o envio
    texto = " ".join(_textos(protocolo.montar(c, ids["uid"], pid)["arquivo"]))
    assert "NFS-e 2399" in texto
    assert protocolo.PACOTE_NOTAS_MUDARAM not in protocolo.motivos_bloqueio(c, protocolo._linha(c, pid), D(2026, 9, 16))


def test_objeto_carta_vence_o_do_qdop_no_ref_e_no_corpo(cenario):
    c, ids = cenario
    c.execute("UPDATE contratos SET objeto_carta='Complexo Cultural da Praça da família' WHERE id=?", (ids["mtpar"],))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    assert "responsável pela obra Complexo Cultural da Praça da família, envia" in protocolo.corpo_padrao(c, pid)
    texto = " ".join(_textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])[0].split())
    assert "099/2024/MTPAR – Complexo Cultural da Praça da família" in texto
    assert "EXECUÇÃO DA OBRA" not in texto and "relativos ao Reajuste da 23ª Medição" in texto


def test_corpo_editado_vai_para_a_carta_e_fica_gravado(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    corpo = protocolo.corpo_padrao(c, pid) + "\n\nSegue também o link: https://exemplo"
    r = protocolo.montar(c, ids["uid"], pid, corpo=corpo)
    assert "https://exemplo" in _textos(r["arquivo"])[0]
    assert protocolo.detalhe(c, pid)["corpo_carta"] == corpo.strip()
    r = protocolo.montar(c, ids["uid"], pid, corpo="   ")              # vazio nao apaga a carta
    assert "https://exemplo" in _textos(r["arquivo"])[0]


def test_sinfra_medicao_leva_carta_e_boletim_e_pendencia_de_planilha(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_exec"]], "310")
    protocolo.adicionar_peca(c, ids["uid"], pid, "boletim", "boletim.pdf", _pdf("BOLETIM 23"), "pdf")
    codigos = [x["codigo"] for x in protocolo.detalhe(c, pid)["pendencias"]]
    assert "peca" in codigos and "sem_nota" not in codigos       # etapa da medicao nao cobra nota
    r = protocolo.montar(c, ids["uid"], pid)
    assert "BOLETIM 23" in _textos(r["arquivo"])[-1]


def test_sinfra_lista_em_romanos_e_reajuste_com_carta_e_pecas_proprias(cenario):
    c, ids = cenario
    regras = {"pecas": [{"tipo": "diagrama", "rotulo": "Diagrama Linear dos serviços", "exigida": True,
                         "naturezas": ["execucao"]},
                        {"tipo": "croqui", "rotulo": "Croqui de localização", "exigida": True, "naturezas": ["execucao"]},
                        {"tipo": "outro", "rotulo": "Planilha de reajustamento", "exigida": True,
                         "naturezas": ["reajuste"]}]}
    c.execute("UPDATE orgaos SET regras=json_patch(regras, ?) WHERE chave='sinfra-x'", (json.dumps(regras),))
    c.commit()
    p1 = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_exec"]], "310")
    corpo = protocolo.corpo_padrao(c, p1)
    assert "I - Diagrama Linear dos serviços;\nII - Croqui de localização." in corpo
    assert "reajustamento" not in corpo
    p2 = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_reaj"]], "311")
    assert protocolo.corpo_padrao(c, p2).startswith("Enviamos a planilha de reajuste "
                                                    "da 23ª (vigésima terceira) medição da obra")
    faltam = [x["mensagem"] for x in protocolo.detalhe(c, p2)["pendencias"] if x["codigo"] == "peca"]
    assert faltam == ["Planilha de reajustamento: não anexada"]           # diagrama e croqui nao valem no reajuste


def test_peca_exigida_no_oficio_nao_e_pendencia_na_etapa_da_medicao(cenario):
    """Issue #462: a peca que vai dentro do oficio assinado nao cobra; a sem a marca continua cobrando."""
    c, ids = cenario
    regras = {"pecas": [{"tipo": "boletim", "rotulo": "Boletim de medição", "exigida": True, "no_oficio": True},
                        {"tipo": "planilha", "rotulo": "Planilha editável", "exigida": True, "solto": True}]}
    c.execute("UPDATE orgaos SET regras=json_patch(regras, ?) WHERE chave='sinfra-x'", (json.dumps(regras),))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_exec"]], "310")

    def faltam():
        return [x["mensagem"] for x in protocolo.detalhe(c, pid)["pendencias"] if x["codigo"] == "peca"]

    assert faltam() == ["Planilha editável: não anexada"]
    # a tela recebe a marca efetiva; o anexo da peca marcada e' recusado (gate Sol, PR #473)
    assert {x["tipo"]: x["no_oficio"] for x in protocolo.listar(c, ids["sinfra"])["pecas"]} == \
        {"boletim": True, "planilha": False}
    with pytest.raises(ValueError, match="^Esta peça vai na carta de ofício assinada$"):
        protocolo.adicionar_peca(c, ids["uid"], pid, "boletim", "boletim.pdf", _pdf("BOLETIM 23"), "pdf")
    assert protocolo.detalhe(c, pid)["pecas"] == []
    # a lista do contrato (vazia aqui) substitui a marca do orgao: o boletim volta a cobrar
    c.execute("UPDATE contratos SET pecas_no_oficio='[]' WHERE id=?", (ids["sinfra"],))
    c.commit()
    assert faltam() == ["Boletim de medição: não anexada", "Planilha editável: não anexada"]
    assert {x["tipo"]: x["no_oficio"] for x in protocolo.listar(c, ids["sinfra"])["pecas"]}["boletim"] is False
    protocolo.adicionar_peca(c, ids["uid"], pid, "boletim", "boletim.pdf", _pdf("BOLETIM 23"), "pdf")


def test_peca_no_oficio_continua_cobrando_fora_da_etapa_da_medicao(cenario):
    """Issue #462 (/code-review): o pacote da prefeitura (e da SES) e' outro documento, sem o oficio da planilha/carta."""
    c, ids = cenario
    regras = {"pecas": [{"tipo": "boletim", "rotulo": "Boletim de medição", "exigida": True, "no_oficio": True}]}
    c.execute("UPDATE orgaos SET familia='prefeitura', regras=json_patch(regras, ?) WHERE chave='mtpar'",
              (json.dumps(regras),))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    assert [x["mensagem"] for x in protocolo.detalhe(c, pid)["pendencias"] if x["codigo"] == "peca"] == \
        ["Boletim de medição: não anexada"]


def test_pendencias_de_certidao_e_nota(cenario):
    c, ids = cenario
    c.execute("DELETE FROM medicao_documentos WHERE medicao_id=?", (ids["mtpar_exec"],))
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='fgts')")
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    codigos = [x["codigo"] for x in protocolo.detalhe(c, pid)["pendencias"]]
    assert "sem_nota" in codigos and "certidao" in codigos


# --- parte 2: assinado, previa, envio --------------------------------------------------------------

ASSINATURAS = {"DocuSigned by:": "4C6B1A2D3E4F4A5B...", "Assinado por:": "E1F2A3B4C5D64E7F..."}
ANCORA = "#ass-diretoria#"


def _assinar(pdf_montado: bytes, guid="7E965481-0A1B-4C2D-8E9F-0123456789AB", assinatura: str | None = None,
             no_comeco: bool = True, sem_assinatura=()) -> bytes:
    """Assinado de mentira: as mesmas paginas, cada uma com o carimbo do DocuSign como texto a mais e, em cada ancora
    da diretoria (issue #956), a assinatura como imagem, menos nas paginas de `sem_assinatura` (1, 2...). Com
    `assinatura` (um rotulo de `ASSINATURAS`), a pagina 2 traz tambem o bloco de texto que a assinatura do DocuSign poe
    ("DocuSigned by:", o nome e o codigo), no comeco do conteudo da pagina (`no_comeco`) ou no fim (issue #519)."""
    from PIL import Image
    png = io.BytesIO()
    Image.new("RGB", (40, 12), (20, 20, 120)).save(png, format="PNG")
    ancoras = [a for a, _ in assinatura_pdf._paginas_pdfium(pdf_montado, ANCORA)]
    r, w = pypdf.PdfReader(io.BytesIO(pdf_montado)), pypdf.PdfWriter()
    for i, pagina in enumerate(r.pages):
        f = FPDF(format="A4"); f.add_page(); f.set_font("Helvetica", size=6)
        f.text(5, 5, f"Docusign Envelope ID: {guid}")
        if i + 1 not in sem_assinatura:
            for k in range(ancoras[i]):
                f.image(io.BytesIO(png.getvalue()), x=20 + 15 * k, y=150, w=12, h=4)
        carimbo = pypdf.PdfReader(io.BytesIO(bytes(f.output()))).pages[0]
        if assinatura and i == 1:
            b = FPDF(format="A4"); b.add_page(); b.set_font("Helvetica", size=8)
            for k, linha in enumerate((assinatura, "Assinante Exemplo", ASSINATURAS[assinatura])):
                b.text(120, 250 + 4 * k, linha)
            bloco = pypdf.PdfReader(io.BytesIO(bytes(b.output()))).pages[0]
            if no_comeco:                      # o bloco antes do texto da pagina na extracao
                w.add_page(bloco)
                w.pages[-1].merge_page(pagina)
            else:
                w.add_page(pagina)
                w.pages[-1].merge_page(bloco)
        else:
            w.add_page(pagina)
        w.pages[-1].merge_page(carimbo)
    buf = io.BytesIO(); w.write(buf)
    return buf.getvalue()


def _montado(c, ids, pid) -> bytes:
    return arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid)["arquivo"]).read_bytes()


def test_assinado_conferido_e_nao_assinado_vira_pendencia(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    montado = _montado(c, ids, pid)
    d = protocolo.receber_assinado(c, ids["uid"], pid, montado)          # o mesmo PDF, sem carimbo
    assert d["situacao"] == "assinado" and any(x["codigo"] == "conferencia" for x in d["pendencias"])
    d = protocolo.receber_assinado(c, ids["uid"], pid, _assinar(montado))
    assert d["conferencia"]["ok"] and not [x for x in d["pendencias"] if x["codigo"] == "conferencia"]


def test_assinado_com_a_certidao_de_antes_da_renovacao_vira_pendencia(cenario):
    """A diretoria assinou o pacote com a certidao vencida; ela foi renovada, o pacote montado de novo, e o assinado que
    volta e' o antigo. A janela aponta a pagina e a validade; a pagina das duas emissoes e' quase igual."""
    c, ids = cenario
    tipo = documentos.tipo_por_chave(c, "federal")["id"]
    c.execute("DELETE FROM certidoes WHERE tipo_id=?", (tipo,)); c.commit()
    miolo = ("CERTIDAO NEGATIVA DE DEBITOS RELATIVOS AOS TRIBUTOS FEDERAIS. Ressalvado o direito de a Fazenda cobrar e "
             "inscrever quaisquer dividas que vierem a ser apuradas, e certificado que nao constam pendencias em nome da "
             "empresa. Esta certidao vale para a matriz e as filiais. ") * 4

    def certidao(emissao: str, validade: str) -> None:
        d = FPDF(); d.add_page(); d.set_font("Helvetica", size=10)
        br = [datetime.date.fromisoformat(x).strftime("%d/%m/%Y") for x in (emissao, validade)]
        d.multi_cell(0, 6, f"{miolo}Emitida em {br[0]}. Valida ate {br[1]}.")
        rel, sha = _gravar("certidoes", bytes(d.output()))
        certidoes.registrar(c, ids["uid"], 1, tipo, emissao, validade, rel, sha, "upload", natureza="negativa",
                            leitura="automatica")
    certidao("2026-03-01", "2026-08-28")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    antigo = _assinar(_montado(c, ids, pid))
    certidao("2026-09-15", "2027-03-14")
    novo = _montado(c, ids, pid)
    protocolo.receber_assinado(c, ids["uid"], pid, antigo)
    montagem, aviso = [x["mensagem"] for x in
                       protocolo.previa_envio(c, [pid], hoje=datetime.date(2026, 9, 16))["pendencias"]]
    assert montagem == assinatura_pdf.OUTRA_MONTAGEM
    assert "não bate com o pacote montado" in aviso and "(data 01/03/2026 no assinado; 15/09/2026 no montado)" in aviso
    assert protocolo.receber_assinado(c, ids["uid"], pid, _assinar(novo))["conferencia"]["ok"]


def _digitalizada(*linhas: str) -> bytes:
    """Uma pagina so' de imagem, como a que sai do scanner: o leitor nao acha texto nela."""
    from PIL import Image, ImageDraw
    im, buf = Image.new("RGB", (620, 877), "white"), io.BytesIO()
    for i, t in enumerate(linhas):
        ImageDraw.Draw(im).text((50, 60 + 20 * i), t, fill="black")
    im.save(buf, format="PNG")
    d = FPDF(); d.add_page(); d.image(io.BytesIO(buf.getvalue()), x=0, y=0, w=210)
    return bytes(d.output())


def test_assinado_com_a_certidao_digitalizada_vencida_vira_pendencia(cenario):
    """A certidao digitalizada nao tem texto para comparar: quem acusa o assinado do pacote de antes e' o codigo
    invisivel da montagem. O pacote montado de novo igual tem o mesmo codigo, e o assinado dele continua valendo."""
    c, ids = cenario
    tipo = documentos.tipo_por_chave(c, "federal")["id"]
    c.execute("DELETE FROM certidoes WHERE tipo_id=?", (tipo,)); c.commit()

    def certidao(emissao: str, validade: str) -> None:
        rel, sha = _gravar("certidoes", _digitalizada("CERTIDAO NEGATIVA", f"Valida ate {validade}"))
        certidoes.registrar(c, ids["uid"], 1, tipo, emissao, validade, rel, sha, "upload", natureza="negativa",
                            leitura="automatica")
    certidao("2026-03-01", "2026-08-28")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    antigo = _assinar(_montado(c, ids, pid))
    _montado(c, ids, pid)
    assert protocolo.receber_assinado(c, ids["uid"], pid, antigo)["conferencia"]["ok"]
    certidao("2026-09-15", "2027-03-14")
    novo = _montado(c, ids, pid)
    protocolo.receber_assinado(c, ids["uid"], pid, antigo)
    pend = protocolo.previa_envio(c, [pid], hoje=D(2026, 9, 16))["pendencias"]
    assert [x["mensagem"] for x in pend] == [assinatura_pdf.OUTRA_MONTAGEM]
    assert protocolo.receber_assinado(c, ids["uid"], pid, _assinar(novo))["conferencia"]["ok"]


FISCAL_CERTO = _contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR")["fiscais"][0]


def _aplicar_fiscais(c, ids, *fiscais):
    """O `cadastro aplicar` da obra MTPAR do cenario com estes fiscais no arquivo."""
    contrato = {**_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), "fiscais": list(fiscais)}
    orgao = dict(c.execute("SELECT o.* FROM orgaos o JOIN contratos k ON k.orgao_id=o.id WHERE k.id=?",
                           (ids["mtpar"],)).fetchone())
    cadastro_aplicar.aplicar(c, ids["uid"], {
        "orgaos": [{"chave": "mtpar", "nome": orgao["nome"], "familia": "mtpar", "cnpj": None,
                    "regras": json.loads(orgao["regras"])}],
        "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
        "contratos": [contrato], "avisos": [], "geral": {"cartas": CARTAS}})


def _botao_de_montar(c, pid) -> tuple[bool, bool]:
    from app import notas_envio
    d = notas_envio.detalhe_envio(c, pid)
    return d["remontar"], d["remontar_liberado"]


def test_carta_da_nota_com_o_fiscal_que_o_cadastro_trocou_e_apontada(cenario):
    """A carta foi montada e assinada com o fiscal posto na obra errada. Corrigido o cadastro, a janela diz os dois nomes;
    montada de novo, o aviso some. A carta com a data de um envio passado segue o fiscal daquele dia."""
    c, ids = cenario
    errado = {"nome": "Fiscal de Outra Obra", "email": "outra.obra@exemplo.gov.br", "desde": "2026-09-10"}

    def avisos(pid):
        return [x["mensagem"] for x in protocolo.previa_envio(c, [pid], hoje=D(2026, 9, 16))["pendencias"]
                if x["codigo"] == "carta_ac"]
    _aplicar_fiscais(c, ids, FISCAL_CERTO, errado)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    assert avisos(pid) == []
    _aplicar_fiscais(c, ids, FISCAL_CERTO)
    assert avisos(pid) == ["Carta diz A/C: Fiscal de Outra Obra, e o cadastro agora diz A/C: Beatriz Exemplo: "
                           "confira e monte a carta de novo"]
    # a tela do envio da nota so' mostra "Montar novamente" com `remontar`: o que o aviso manda fazer tem o botao
    assert _botao_de_montar(c, pid) == (True, True)
    _montado(c, ids, pid)
    assert avisos(pid) == [] and _botao_de_montar(c, pid) == (False, False)
    protocolo.montar(c, ids["uid"], pid, data_carta=D(2026, 9, 5))
    _aplicar_fiscais(c, ids, FISCAL_CERTO, errado)
    assert avisos(pid) == []


@pytest.mark.parametrize("tipo", ["exec", "reaj"])
def test_carta_e_email_da_nota_dizem_o_numero_da_medicao_no_orgao(cenario, tipo):
    """O nº do orgao fica na medicao de execucao; o reajuste dela usa o mesmo."""
    c, ids = cenario
    c.execute("UPDATE medicoes SET numero_orgao=50 WHERE id=?", (ids["mtpar_exec"],))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids[f"mtpar_{tipo}"]], "301")
    r = protocolo.montar(c, ids["uid"], pid)
    carta, pv = " ".join(_textos(r["arquivo"])[0].split()), protocolo.previa_envio(c, [pid])
    assert "50ª" in carta and "23ª" not in carta
    assert "50ª Medição" in pv["assunto"] and "23ª" not in pv["assunto"] + pv["corpo"]
    assert "50ª" in pv["anexos"][0]["nome"] and "23ª" not in pv["anexos"][0]["nome"]
    assert "23ª" in protocolo.detalhe(c, pid)["medicoes"][0]["titulo"]            # dentro do sistema segue o nosso


def test_numero_da_carta_da_nota_segue_o_ano_da_data_dela(cenario, monkeypatch):
    """Em janeiro, a carta do envio de dezembro: o numero digitado sem o ano levava o do ano novo."""
    c, ids = cenario
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2027, 1, 5))
    outra = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "480/2026")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "480")
    assert protocolo.detalhe(c, pid)["numero_oficio"] == "CT-480-LT-2027"
    corpo = protocolo.corpo_padrao(c, pid) + "\n\nEste ofício é o CT/480/LT/2027."
    r = protocolo.montar(c, ids["uid"], pid, corpo, data_carta=D(2026, 12, 30))
    texto = " ".join(_textos(r["arquivo"])[0].split())
    assert "CT/480/LT/2026" in texto and "30 de dezembro de 2026" in texto and "LT/2027" not in texto
    assert r["numero_mudou"] and r["nome"].startswith("CT-480-LT-2026")
    d = protocolo.detalhe(c, pid)
    assert d["numero_oficio"] == "CT-480-LT-2026"
    # o numero do ano da carta ja' e' de outro oficio: avisa, antes de assinar
    (repetido,) = [x["mensagem"] for x in d["pendencias"] if x["codigo"] == "oficio_repetido"]
    assert repetido.startswith(f"Ofício CT-480-LT-2026 já usado em protocolo {outra} ")
    # montada de novo com a data de janeiro, volta ao ano dela
    assert protocolo.montar(c, ids["uid"], pid)["numero_mudou"]
    assert protocolo.detalhe(c, pid)["numero_oficio"] == "CT-480-LT-2027"
    # o ano que a pessoa digitou fica
    assert not protocolo.montar(c, ids["uid"], outra)["numero_mudou"]
    assert protocolo.detalhe(c, outra)["numero_oficio"] == "CT-480-LT-2026"


def test_troca_de_fiscal_depois_do_envio_nao_pede_a_carta_da_nota_de_novo(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    _montado(c, ids, pid)
    c.execute("UPDATE protocolos SET situacao='enviado' WHERE id=?", (pid,)); c.commit()
    _aplicar_fiscais(c, ids, {"nome": "Carlos Exemplo", "email": "fiscal2@exemplo.gov.br", "desde": "2026-09-10"})
    assert _botao_de_montar(c, pid) == (False, False)


@pytest.mark.parametrize("antiga", [False, True])
@pytest.mark.parametrize("trocado", [False, True], ids=["acrescentado", "bloco_trocado"])
def test_carta_da_nota_montada_de_novo_em_outro_dia_sai_com_o_fiscal_de_agora(cenario, monkeypatch, trocado, antiga):
    """A data que o sistema pos sozinho na carta nao volta como escolha da pessoa: montada de novo dias depois da troca de
    fiscal, a carta sai com a data e o fiscal de hoje. `antiga`: as montagens de antes de a auditoria dizer se a data foi
    informada, quando a tela repetia sozinha a data da primeira."""
    from app import notas_envio
    c, ids = cenario
    novo = {"nome": "Carlos Exemplo", "email": "fiscal2@exemplo.gov.br", "desde": "2026-09-18", "cargo": "Engenheiro",
            "tratamento": "Senhor"}
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")

    def montar(dia, data=None) -> str:
        monkeypatch.setattr(tempo, "hoje_local", lambda: dia)
        texto = _textos(protocolo.montar(c, ids["uid"], pid, refazer_texto=True, data_carta=data)["arquivo"])[0]
        c.execute("UPDATE audit_log SET criado_em=? WHERE id=(SELECT MAX(id) FROM audit_log WHERE acao='protocolo.montar')",
                  (f"{dia} 15:00:00",))
        if antiga:
            c.execute("UPDATE audit_log SET depois=json_remove(depois, '$.data_informada') WHERE acao='protocolo.montar'")
        c.commit()
        return texto
    montar(D(2026, 9, 16))
    if antiga:
        montar(D(2026, 9, 17), D(2026, 9, 16))
    _aplicar_fiscais(c, ids, *([] if trocado else [FISCAL_CERTO]), novo)
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2026, 9, 21))
    d = notas_envio.detalhe_envio(c, pid)
    assert "carta_ac" in [x["codigo"] for x in d["pendencias_itens"]] and d["carta"]["data"] is None
    texto = montar(D(2026, 9, 21))
    assert "A/C: Carlos Exemplo" in texto and "Prezado Senhor," in texto and "21 de setembro de 2026" in texto
    assert "carta_ac" not in [x["codigo"] for x in notas_envio.detalhe_envio(c, pid)["pendencias_itens"]]
    # a data que a pessoa escolheu (a de um envio que ja' aconteceu) se repete ao montar de novo
    montar(D(2026, 9, 21), D(2026, 9, 19))
    assert notas_envio.detalhe_envio(c, pid)["carta"]["data"] == "2026-09-19"


def test_carta_da_nota_com_data_informada_sem_fiscal_no_cadastro_naquele_dia_e_apontada(cenario):
    """O fiscal daquele dia deu lugar ao novo no arquivo: montar de novo tiraria o "A/C" sem dizer nada."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    avisos = lambda: [x["mensagem"] for x in protocolo.previa_envio(c, [pid], hoje=HOJE)["pendencias"]     # noqa: E731
                      if x["codigo"] == "carta_ac"]
    protocolo.montar(c, ids["uid"], pid, data_carta=D(2026, 9, 5))
    assert avisos() == []
    _aplicar_fiscais(c, ids, {"nome": "Carlos Exemplo", "email": "fiscal2@exemplo.gov.br", "desde": "2026-09-10"})
    fim = "e o cadastro não tem fiscal em 05/09/2026: confira a data da carta"
    assert avisos() == [f"Carta diz A/C: Beatriz Exemplo, Fiscal de Obra, {fim}"]
    protocolo.montar(c, ids["uid"], pid, data_carta=D(2026, 9, 5))
    assert avisos() == [f"Carta sem A/C, {fim}"]
    _montado(c, ids, pid)
    assert avisos() == []


def test_enviar_mtpar_marca_protocolada_e_liga_o_envio(cenario):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["assunto"] == "Protocolo CT/301/LT/2026: 23ª Medição, ref. 09/2026, Obra MTPAR" and pv["pendencias"] == []   # D1
    assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"] and pv["copia"] == ["leo@l.com"]
    envio = protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "protocolada"
    mp = c.execute("SELECT protocolo_id, numero_oficio FROM medicao_protocolos WHERE medicao_id=?",
                   (ids["mtpar_exec"],)).fetchone()
    assert (mp["protocolo_id"], mp["numero_oficio"]) == (pid, "CT-301-LT-2026")
    d = protocolo.detalhe(c, pid)
    assert d["envio_id"] == envio
    assert d["enviado_por"] == "Maria" and d["enviado_em"]              # A6: quando e quem enviou


def test_enviar_com_pendencia_exige_a_confirmacao_da_lista_e_nada_muda_antes(cenario):
    """Issue #213: a justificativa escrita deu lugar a' confirmacao do aviso "ATENÇÃO"; sem ela, ou com outra lista,
    nada sai. A justificativa, se vier, continua gravada."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.montar(c, ids["uid"], pid)                                  # sem assinar: pendencia
    pv = protocolo.previa_envio(c, [pid])
    faltam = [x["mensagem"] for x in pv["pendencias"]]
    assert faltam == ["Pacote ainda não assinado"]
    with pytest.raises(protocolo.ConfirmarPendencias, match="^ATENÇÃO: falta documento") as e:
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         justificativa="assinado fisicamente pelo diretor")       # justificativa nao substitui
    assert e.value.pendencias == faltam
    with pytest.raises(protocolo.ConfirmarPendencias, match="mudou"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[*faltam, "Lotufo: CND Federal sem validade hoje"])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0] == 0
    protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                     justificativa="assinado fisicamente pelo diretor", confirmadas=faltam)
    depois = c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0]
    assert json.loads(depois)["justificativa"] == "assinado fisicamente pelo diretor"
    conf = c.execute("SELECT usuario_id, entidade_id, depois FROM audit_log "
                     "WHERE acao='protocolo.envio_confirmado'").fetchone()
    # a justificativa que vem (opcional desde a issue #956) fica junto da confirmacao, antes do e-mail
    assert (conf["usuario_id"], conf["entidade_id"], json.loads(conf["depois"])) == (
        ids["uid"], str(pid), {"pendencias": faltam, "justificativa": "assinado fisicamente pelo diretor"})


def test_bloqueio_recusa_o_protocolo_mesmo_confirmado(cenario):
    """Issue #213: bloqueio nao vira aviso; a confirmacao nao o contorna. Issue #956: a escolha das certidoes mudada
    depois da montagem e' bloqueio (o pacote leva as de antes): monta de novo. Voltar a' escolha de antes solta."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    antes = protocolo.marcadas(c, protocolo._linha(c, pid), HOJE)
    federal = next(k for k in antes if k.endswith(":federal"))
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in antes if k != federal], hoje=HOJE)
    pv = protocolo.previa_envio(c, [pid], hoje=HOJE)
    assert pv["bloqueio"] == protocolo.CERTIDOES_MUDARAM
    with pytest.raises(protocolo.Bloqueio):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"], hoje=HOJE,
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    protocolo.escolher_certidoes(c, ids["uid"], pid, antes, hoje=HOJE)
    assert protocolo.previa_envio(c, [pid], hoje=HOJE)["bloqueio"] is None
    assert protocolo.detalhe(c, pid)["situacao"] == "assinado"


def test_certidao_que_vence_depois_da_montagem_vai_com_alerta_pelo_que_o_pacote_levou(cenario):
    """Issue #956 (docs/adr/0002, emenda de 07/12/2026): a certidao do pacote que venceu depois da montagem nao
    bloqueia; a pendencia `certidao_vencida` diz qual vai vencida, pela validade que o pacote levou, e a confirmacao
    envia sem motivo."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    levou = json.loads(protocolo._linha(c, pid)["montado_certidoes"])
    federal = next(x for x in levou if x["chave"].endswith(":federal"))
    depois = datetime.date.fromisoformat(federal["validade"]) + datetime.timedelta(days=1)
    pv = protocolo.previa_envio(c, [pid], hoje=depois)
    assert pv["bloqueio"] is None
    vencidas = [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == protocolo.CERTIDAO_VENCIDA]
    assert len(vencidas) == len([x for x in levou if x["validade"] == federal["validade"]])
    assert f"{federal['entidade']}: {federal['rotulo']} vencida em {D.fromisoformat(federal['validade']):%d/%m/%Y}" in vencidas
    protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"], hoje=depois,
                     confirmadas=[x["mensagem"] for x in pv["pendencias"]], certidoes_previa=pv["certidoes"])
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert conf["vencidas"] == vencidas and "justificativa" not in conf


# --- issue #278: o oficio de reajuste da MT-PAR e da Prefeitura cita o apostilamento que cobre a competencia -------

SEM_APOSTILAMENTO = "Nenhum apostilamento cobre 09/2026; a nota de reajuste não pode sair antes dele."


def _termo(c, cid, chave="ap-reaj-01", numero="001/2025/03/02", de="2026-09", ate="2027-08", data="2026-09-01",
           corrige=None):
    """Percentual apostilado da MT-PAR (data-base 09/2025, ciclo 2026) com o periodo de `de` a `ate`."""
    dados = {"data_base": "2025-09", "ciclo": 2026, "percentual": "4,15", "periodo": {"de": de, "ate": ate},
             **({"corrige": corrige} if corrige else {})}
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados) "
              "VALUES (?, ?, 'apostilamento_reajuste', ?, ?, ?)", (cid, chave, numero, data, json.dumps(dados)))
    c.commit()


def _data_base_e_termo(c, cid, termo=True):
    """Data-base 09/2025 (a competencia 09/2026 abre o ciclo 2026) e, com `termo`, o percentual apostilado da MT-PAR
    com o periodo que a cobre."""
    c.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice) VALUES (?, '2025-09', 'INCC-DI')", (cid,))
    c.commit()
    if termo:
        _termo(c, cid)


def _reajuste(c, cid, numero, competencia):
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
              "VALUES (?, ?, 'reajuste', ?, 'nota_emitida', 1000001)", (cid, numero, competencia))
    c.commit()
    return c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]


def _corrido(texto: str) -> str:
    return " ".join(texto.split())


def _carta_montada(c, ids, pid, **kw) -> str:
    """O texto corrido da 1a pagina (a carta) do pacote montado agora."""
    return _corrido(_textos(protocolo.montar(c, ids["uid"], pid, **kw)["arquivo"])[0])


FRASE = "O reajuste da competência 09/2026 está apostilado no Termo de Apostilamento nº 001/2025/03/02."


def test_oficio_de_reajuste_mtpar_cita_o_apostilamento_e_a_competencia(cenario):
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    # rodada 2 da PR #435: o texto que a tela mostra e edita guarda o marcador, nunca a frase do termo
    corpo = protocolo.corpo_padrao(c, pid)
    assert "{apostilamento}" in corpo and "Termo de Apostilamento" not in corpo
    texto = _carta_montada(c, ids, pid)
    assert FRASE in texto and "{" not in texto
    assert "sem_apostilamento" not in [x["codigo"] for x in protocolo.detalhe(c, pid)["pendencias"]]
    assert protocolo.previa_envio(c, [pid])["exige_justificativa"] is False
    p_exec = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    texto = _carta_montada(c, ids, p_exec)                                  # o oficio da execucao nao muda
    assert "Apostilamento" not in texto and "{" not in texto


def test_oficio_com_um_reajuste_sem_termo_cita_so_a_competencia_coberta(cenario):
    # code-review da PR: com dois reajustes no mesmo oficio e so' um coberto, a carta nao diz que os dois sao do termo
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    m24 = _reajuste(c, ids["mtpar"], 24, "2027-09")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"], m24], "303")
    texto = _carta_montada(c, ids, pid)
    # a frase do termo so' cita a coberta; o periodo da carta diz os dois meses
    assert FRASE in texto and "competência 09/2027" not in texto and "01/09/2027 a 30/09/2027" in texto and "{" not in texto
    assert [x["mensagem"] for x in protocolo.detalhe(c, pid)["pendencias"] if x["codigo"] == "sem_apostilamento"] == [
        "Nenhum apostilamento cobre 09/2027; a nota de reajuste não pode sair antes dele."]


def test_dois_reajustes_de_competencias_diferentes_citam_cada_termo(cenario):
    # gate Sol e revisor (rodada 1 da PR #435): a competencia e o termo vao em par, nao so' os da primeira medicao
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    _termo(c, ids["mtpar"], "ap-a", "001/2025/03/02", "2026-09", "2026-09")
    _termo(c, ids["mtpar"], "ap-b", "001/2025/03/05", "2026-10", "2026-10", data="2026-10-01")
    m24 = _reajuste(c, ids["mtpar"], 24, "2026-10")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"], m24], "303")
    assert ("O reajuste da competência 09/2026 está apostilado no Termo de Apostilamento nº 001/2025/03/02; o da "
            "competência 10/2026, no Termo de Apostilamento nº 001/2025/03/05.") in _carta_montada(c, ids, pid)
    m25 = _reajuste(c, ids["mtpar"], 25, "2026-11")
    _termo(c, ids["mtpar"], "ap-c", "001/2025/03/06", "2026-10", "2026-11", data="2026-11-01")     # vale o mais novo
    p2 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [m24, m25], "304")
    assert ("O reajuste das competências 10/2026 e 11/2026 está apostilado no Termo de Apostilamento nº 001/2025/03/06."
            in _carta_montada(c, ids, p2))


def test_sem_termo_o_oficio_sai_sem_a_frase_e_nunca_com_campo_sem_dado(cenario):
    # (a) gate Sol e revisor (rodadas 1 e 2 da PR #435): sem termo, a frase some; campo sem dado nao monta, inclusive
    # com acento, maiuscula ou numero no nome
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    corpo = protocolo.corpo_padrao(c, pid)
    texto = _corrido(" ".join(_textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])))
    assert "Apostilamento" not in texto and "{" not in texto
    for campo in ("{período}", "{Obra}", "{municipio2}", "{data_base}"):
        with pytest.raises(ValueError, match="campo sem dado: " + re.escape(campo)):
            protocolo.montar(c, ids["uid"], pid, corpo=f"{corpo}\n\nVer {campo}.")
    assert protocolo.campos_sem_dado("Sem campo: { espaço } nem {}") == []


def test_termo_aplicado_depois_da_montagem_bloqueia_ate_montar_de_novo(cenario):
    # (b) o pacote montado sem o termo nao sai depois que o termo chega; montar de novo refaz o texto padrao
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    _termo(c, ids["mtpar"])
    pv = protocolo.previa_envio(c, [pid])
    assert pv["bloqueio"] == protocolo.APOSTILAMENTO_MUDOU and pv["exige_justificativa"] is False
    with pytest.raises(protocolo.Bloqueio, match="monte o pacote de novo"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    r = protocolo.montar(c, ids["uid"], pid)                               # como a tela de envio: corpo vazio
    assert "Termo de Apostilamento nº 001/2025/03/02" in _corrido(_textos(r["arquivo"])[0])
    d = protocolo.detalhe(c, pid)
    assert d["corpo_carta"] is None and protocolo.previa_envio(c, [pid])["bloqueio"] is None


def test_termo_corrigido_depois_da_montagem_bloqueia_e_a_nova_montagem_cita_o_novo(cenario):
    # (c) o termo que o pacote cita foi corrigido por outro: o pacote nao sai com o termo velho
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    assert protocolo.previa_envio(c, [pid])["bloqueio"] == protocolo.APOSTILAMENTO_MUDOU
    texto = _corrido(_textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])[0])
    assert "nº 001/2025/03/09" in texto and "001/2025/03/02" not in texto
    assert protocolo.previa_envio(c, [pid])["bloqueio"] is None


def test_assinado_do_pacote_anterior_nao_entra_depois_de_montar_com_o_termo_novo(cenario):
    # Rodada extra da PR #435 (revisor e gate Sol, rodada 3): o assinado do pacote anterior passa pela semelhanca de
    # 90% da conferencia; o oficio nao pode sair com o termo velho (ou sem o termo) depois de montar de novo
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    velho = _assinar(_montado(c, ids, pid))
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    novo = _assinar(_montado(c, ids, pid))
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)
    assert protocolo._linha(c, pid)["situacao"] == "montado"
    assert protocolo.receber_assinado(c, ids["uid"], pid, novo)["situacao"] == "assinado"


def test_assinado_sem_o_termo_nao_entra_depois_que_o_termo_chega(cenario):
    # o pacote montado antes do termo nao citava nada; montado de novo cita, e o assinado de antes nao serve
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    sem_termo = _assinar(_montado(c, ids, pid))
    _termo(c, ids["mtpar"])
    protocolo.montar(c, ids["uid"], pid)
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, sem_termo)


def test_assinado_com_o_termo_nao_entra_no_pacote_que_ja_nao_o_cita(cenario):
    # o termo saiu do cadastro (corrigido para outro periodo): o pacote novo nao cita termo e o assinado velho cita
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    com_termo = _assinar(_montado(c, ids, pid))
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", de="2027-09", ate="2028-08", data="2026-09-10",
           corrige="ap-reaj-01")
    assert "Apostilamento" not in _corrido(" ".join(_textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])))
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, com_termo)


def _corpo_com_o_termo_na_quebra(c, ids, pid):
    """O corpo padrao com linhas antes do campo {apostilamento}, ate' o fpdf quebrar a pagina dentro da frase do termo
    ("... no Termo de" no pe' da pagina 1, o cabecalho do papel timbrado e "Apostilamento nº ..." na 2). Procura so'
    com a carta (`carta.gerar`), que e' a primeira parte do pacote."""
    p, padrao = protocolo._linha(c, pid), protocolo.corpo_padrao(c, pid)
    frase = protocolo.frase_do_apostilamento(protocolo.apostilamentos(c, "mtpar", protocolo._medicoes(c, pid)))
    hoje = tempo.hoje_local()

    def paginas(corpo):
        pdf = carta.gerar(protocolo._carta(c, p, protocolo._renderizar(corpo, frase), hoje, frase))
        return [_corrido(t) for t in leitura_pdf.textos_por_pagina_com_limite(pdf, 50)]

    def corpo(linhas, prefixo):
        return padrao.replace("{apostilamento}", "\n".join(["Linha de enchimento."] * linhas)
                              + "\n\n" + "x " * prefixo + "{apostilamento}")

    # a primeira altura em que o numero do termo ja' nao cabe na pagina 1; dali, o prefixo move a quebra na frase
    linhas = next(n for n in range(10, 80) if "nº 001/2025/03/02" not in paginas(corpo(n, 0))[0])
    for n in (linhas, linhas - 1):
        for prefixo in range(0, 40):
            pags = paginas(corpo(n, prefixo))
            if len(pags) > 1 and pags[0].endswith("Termo de") and pags[1].find("Apostilamento nº") > 0:
                return corpo(n, prefixo)
    raise AssertionError("a frase do termo nao caiu na quebra de pagina")


def test_termo_quebrado_na_pagina_com_cabecalho_tambem_e_conferido(cenario):
    # Gate Sol, rodada extra (07/11/2026), Critico 1: o papel timbrado repete o cabecalho de texto em toda pagina; com
    # a frase do termo partida na quebra, o assinado do termo velho nao pode passar
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    corpo = _corpo_com_o_termo_na_quebra(c, ids, pid)
    velho = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    novo = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)
    assert protocolo.receber_assinado(c, ids["uid"], pid, novo)["situacao"] == "assinado"


@pytest.mark.parametrize("rotulo", list(ASSINATURAS))
@pytest.mark.parametrize("no_comeco", [True, False])
def test_assinatura_do_docusign_na_pagina_2_com_o_termo_partido_nao_recusa(cenario, rotulo, no_comeco):
    # Issue #519, Aviso 1: o texto da assinatura do DocuSign ("DocuSigned by:"/"Assinado por:", nome e codigo) na
    # pagina 2, com a frase do termo partida entre as paginas 1 e 2: o assinado certo entra, o do termo velho nao
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    corpo = _corpo_com_o_termo_na_quebra(c, ids, pid)
    velho = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes(),
                     assinatura=rotulo, no_comeco=no_comeco)
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    montado = arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes()
    novo = _assinar(montado, assinatura=rotulo, no_comeco=no_comeco)
    pagina2 = leitura_pdf.textos_por_pagina_com_limite(novo, 50)[1]
    assert rotulo in pagina2 and (pagina2.find(rotulo) < pagina2.find("Apostilamento")) == no_comeco
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)
    assert protocolo.receber_assinado(c, ids["uid"], pid, novo)["situacao"] == "assinado"


def test_emitente_mudando_entre_a_montagem_e_o_anexo_nao_recusa_o_assinado(cenario, monkeypatch):
    # Issue #519, Sugestao 2: o timbre tirado das paginas e' o da montagem (gravado com o mapa do termo), nao o do
    # cadastro de agora; o assinado do pacote montado entra mesmo com o emitente trocado no meio
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    corpo = _corpo_com_o_termo_na_quebra(c, ids, pid)
    velho = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    novo = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    gravado = json.loads(protocolo._linha(c, pid)["montado_apostilamentos"])
    original = carta.emitente
    monkeypatch.setattr(carta, "emitente", lambda conn, eid: {**original(conn, eid), "razao_social": "CONSTRUTORA "
                        "BETA LTDA", "endereco": "Rua Nova, 1 - Cuiabá/MT", "contato": "Tel.: (65) 3999-0000"})
    eid = protocolo._contrato(c, protocolo._linha(c, pid)["contrato_id"])["entidade_id"]
    assert carta.textos_do_timbre(carta.emitente(c, eid)) != gravado.get("timbre")
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)
    assert protocolo.receber_assinado(c, ids["uid"], pid, novo)["situacao"] == "assinado"


def test_pacote_sem_timbre_gravado_usa_o_timbre_impresso_no_montado(cenario, monkeypatch):
    # Gate Sol da PR #549, Aviso 2: pacote montado antes do timbre gravado (sem a chave) e emitente trocado depois; o
    # timbre sai pelas linhas repetidas no topo e no pe' das paginas do montado
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    corpo = _corpo_com_o_termo_na_quebra(c, ids, pid)
    velho = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    novo = _assinar(arquivos.caminho_seguro(protocolo.montar(c, ids["uid"], pid, corpo=corpo)["arquivo"]).read_bytes())
    mapa = json.loads(protocolo._linha(c, pid)["montado_apostilamentos"])
    mapa.pop("timbre")
    c.execute("UPDATE protocolos SET montado_apostilamentos=? WHERE id=?", (json.dumps(mapa), pid))
    c.commit()
    original = carta.emitente
    monkeypatch.setattr(carta, "emitente", lambda conn, eid: {**original(conn, eid), "razao_social": "CONSTRUTORA "
                        "BETA LTDA", "endereco": "Rua Nova, 1 - Cuiabá/MT", "contato": "Tel.: (65) 3999-0000"})
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)
    assert protocolo.receber_assinado(c, ids["uid"], pid, novo)["situacao"] == "assinado"


def test_cabecalho_repetido_de_anexo_nao_sai_do_meio_da_frase_do_termo(cenario):
    # Revisor, rodada 2 da PR #549: pacote antigo (sem o timbre gravado) com anexo que repete "Competência 09/2026" no
    # cabecalho; a borda sai so' como linha inteira no topo e no pe', nunca de dentro da frase do termo
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    p = {**protocolo._linha(c, pid), "montado_apostilamentos": json.dumps({"cita": True, "apostilamentos": []})}
    oficio = "Ofício nº 302\nSenhor fiscal,\nO reajuste da Competência 09/2026 está apostilado no Termo nº 1.\nFim"
    anexo = "Competência 09/2026\nPlanilha\nItem 1\nItem 2\nItem 3\nItem 4\nItem 5\nItem 6\nCompetência 09/2026"
    plano = protocolo._plano_sem_timbre(c, p, [oficio, anexo, anexo])
    assert "REAJUSTEDACOMPETENCIA092026ESTAAPOSTILADO" in plano
    assert plano.count("COMPETENCIA092026") == 1


def test_cabecalho_do_termo_repetido_no_anexo_nao_vira_timbre(cenario):
    # Gate Sol, rodada 2 da PR #549: pacote antigo sem o timbre gravado e sem citar o termo, com anexo que repete
    # "Termo de Apostilamento" no cabecalho; o assinado anterior que cita o termo na carta continua recusado
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    mapa = json.dumps({"cita": False, "apostilamentos": []})
    c.execute("UPDATE protocolos SET montado_apostilamentos=? WHERE id=?", (mapa, pid))
    c.commit()
    p = protocolo._linha(c, pid)
    anexo = "Termo de Apostilamento nº 7\nPlanilha\nItem 1\nItem 2\nItem 3\nItem 4\nItem 5\nItem 6\nFim do anexo"
    montado = ["Termo de Apostilamento nº 7\nOfício nº 302\nSenhor fiscal,\nTexto.\nFim", anexo, anexo]
    assinado = [montado[0].replace("Texto.", "Termo de Apostilamento nº 7"), anexo, anexo]
    assert not any("Apostilamento" in x for x in protocolo._bordas_repetidas(montado))
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo._recusar_termo_fora_do_assinado(c, p, montado, assinado)


def test_bloco_do_docusign_no_fim_da_carta_nao_empurra_o_rodape_para_fora_da_borda(cenario):
    # Revisor, rodada 3 da PR #549: pacote antigo (sem o timbre gravado) que cita o termo, com rodape repetido logo
    # depois da frase; o assinado e' o mesmo pacote com o bloco da assinatura no fim da pagina da carta, e entra
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    aps = [{"medicao_id": 1, "competencia": "09/2026", "chave": "ap", "numero": "1"}]
    c.execute("UPDATE protocolos SET montado_apostilamentos=? WHERE id=?",
              (json.dumps({"cita": True, "apostilamentos": aps}), pid))
    c.commit()
    p = protocolo._linha(c, pid)
    rodape = "Rua Antiga, 123 - Cuiabá/MT\nTel.: (65) 3000-0001 contato@exemplo.com.br"
    carta_ = ("Ofício nº 302\nAo órgão\nSenhor fiscal,\nSegue a medição.\nCom o reajuste.\n"
              + protocolo.frase_do_apostilamento(aps)
              + "\n" + rodape)
    anexo = "Planilha\nItem 1\nItem 2\nItem 3\nItem 4\nItem 5\nItem 6\n" + rodape
    montado = [carta_, anexo, anexo]
    assinado = [carta_ + "\nDocuSigned by:\nAssinante Exemplo\n4C6B1A2D3E4F4A5B...", anexo, anexo]
    protocolo._recusar_termo_fora_do_assinado(c, p, montado, assinado)       # nao recusa


def test_competencia_acrescentada_ao_mesmo_termo_tambem_e_conferida(cenario):
    # Critico 2: a correcao acrescenta uma competencia no comeco da lista do mesmo termo (numero igual)
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    _termo(c, ids["mtpar"], "ap-a", "001/2025/03/05", "2026-10", "2027-08", data="2026-10-01")
    m24 = _reajuste(c, ids["mtpar"], 24, "2026-10")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"], m24], "303")
    velho = _assinar(_montado(c, ids, pid))
    _termo(c, ids["mtpar"], "ap-b", "001/2025/03/05", "2026-09", "2027-08", data="2026-10-02", corrige="ap-a")
    assert "das competências 09/2026 e 10/2026" in _carta_montada(c, ids, pid)
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)


def test_numero_longo_do_termo_e_conferido_inteiro(cenario):
    # Critico 2: o numero do termo nao tem limite; a diferenca no fim de um numero longo tambem recusa o assinado
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    longo = "001/2025/03 do processo administrativo 2025.00.000000000000000000000000000000000001"
    _termo(c, ids["mtpar"], "ap-a", longo)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    velho = _assinar(_montado(c, ids, pid))
    _termo(c, ids["mtpar"], "ap-b", longo[:-1] + "2", data="2026-09-10", corrige="ap-a")
    _montado(c, ids, pid)
    with pytest.raises(ValueError, match="não traz o termo de apostilamento do pacote montado agora"):
        protocolo.receber_assinado(c, ids["uid"], pid, velho)


def test_certificado_do_docusign_que_cita_o_termo_nao_recusa_o_assinado(cenario):
    # Aviso: as paginas do certificado repetem o assunto do envelope, que pode citar o termo
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    assinado = pypdf.PdfWriter(clone_from=io.BytesIO(_assinar(_montado(c, ids, pid))))
    assinado.append(io.BytesIO(_pdf("Certificado de Conclusao - Oficio - Termo de Apostilamento nº 001/2026")))
    buf = io.BytesIO(); assinado.write(buf)
    assert protocolo.receber_assinado(c, ids["uid"], pid, buf.getvalue())["situacao"] == "assinado"


def test_texto_sem_o_campo_do_termo_nao_monta(cenario):
    """Revisor e gate Sol (rodada 2 da PR #435): o texto da carta guarda o marcador {apostilamento}, nunca a frase. O
    que chega sem ele, quando o texto da familia o tem, nao monta: (A) o texto da tela de antes do termo, (B) o texto
    com a frase de um termo que foi corrigido, (C) a edicao a' mao sem o campo e (F) o texto gravado antes desta
    versao. So' a tela de envio, que nao mostra o texto, troca o gravado velho pelo padrao (`refazer_texto`)."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    marcado = protocolo.corpo_padrao(c, pid)
    antes_do_termo = protocolo._sem_linhas_vazias(marcado.replace("{apostilamento}", ""))         # (A) e (F)
    _termo(c, ids["mtpar"])
    frase_velha = marcado.replace("{apostilamento}", FRASE)                                      # (B)
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    editado = marcado.replace("{apostilamento}", "Conforme o termo do reajuste.")                 # (C)
    for corpo in (antes_do_termo, frase_velha, editado):
        for refazer in (False, True):           # texto que veio da tela nunca e' trocado em silencio
            with pytest.raises(ValueError, match="não cita o termo de apostilamento de agora"):
                protocolo.montar(c, ids["uid"], pid, corpo=corpo, refazer_texto=refazer)
    assert protocolo.detalhe(c, pid)["situacao"] == "rascunho"
    c.execute("UPDATE protocolos SET corpo_carta=? WHERE id=?", (antes_do_termo, pid))            # (F)
    c.commit()
    with pytest.raises(ValueError, match="não cita o termo de apostilamento de agora"):
        protocolo.montar(c, ids["uid"], pid)
    texto = _carta_montada(c, ids, pid, refazer_texto=True)
    assert "Termo de Apostilamento nº 001/2025/03/09" in texto and "001/2025/03/02" not in texto
    assert protocolo.detalhe(c, pid)["corpo_carta"] is None
    # o editado com o campo vale, e fica gravado com o marcador, nunca com a frase
    texto = _carta_montada(c, ids, pid, corpo=marcado.replace("Ficamos à disposição.", "Ficamos à disposição, sempre."))
    assert "Termo de Apostilamento nº 001/2025/03/09" in texto and "sempre" in texto
    gravado = protocolo.detalhe(c, pid)["corpo_carta"]
    assert "{apostilamento}" in gravado and "Termo de Apostilamento" not in gravado


def _cartas(c, cfg):
    c.execute("UPDATE cadastro_geral SET valor=? WHERE chave='cartas'", (json.dumps(cfg),))
    c.commit()


def test_mapa_do_pacote_so_compara_quando_o_texto_cita_o_termo(cenario):
    """Gate Sol (S3) e revisor (rodada 2 da PR #435): com o texto da familia sem o campo (a producao de hoje), o termo
    que chega depois nao bloqueia, porque o oficio nao muda. Com o campo, o pacote montado sem a frase (antes da 060,
    mapa nulo, ou com o texto de antes) pede montar de novo quando o oficio leva reajuste; so' de execucao, nao."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    com_campo = carta.config(c)
    sem_campo = json.loads(json.dumps(com_campo))
    sem_campo["familias"]["mtpar"]["carta_corpo"] = com_campo["familias"]["mtpar"]["carta_corpo"].replace(
        "{apostilamento}", "")
    _cartas(c, sem_campo)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    mapa = json.loads(protocolo._linha(c, pid)["montado_apostilamentos"])
    assert {k: mapa[k] for k in ("cita", "apostilamentos")} == {"cita": False, "apostilamentos": []} and mapa["timbre"]
    _termo(c, ids["mtpar"])
    assert protocolo.previa_envio(c, [pid])["bloqueio"] is None                     # (D) nada muda no oficio
    _cartas(c, com_campo)                                                             # o dono poe o campo no texto
    assert protocolo.previa_envio(c, [pid])["bloqueio"] == protocolo.APOSTILAMENTO_MUDOU
    assert FRASE in _carta_montada(c, ids, pid)
    assert protocolo.previa_envio(c, [pid])["bloqueio"] is None
    c.execute("UPDATE protocolos SET montado_apostilamentos=NULL WHERE id=?", (pid,))   # montado antes da 060
    c.commit()
    assert protocolo.previa_envio(c, [pid])["bloqueio"] == protocolo.APOSTILAMENTO_MUDOU
    p_exec = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.montar(c, ids["uid"], p_exec)
    c.execute("UPDATE protocolos SET montado_apostilamentos=NULL WHERE id=?", (p_exec,))
    c.commit()
    assert protocolo.previa_envio(c, [p_exec])["bloqueio"] is None


def test_apostilamento_sem_mes_final_dispensa_a_justificativa_do_pacote_ja_assinado(cenario):
    """Decisao do dono de 23/12/2026: o termo da MT-PAR nao diz ate' que mes vale e o envio pedia justificativa em todo
    reajuste. Cobre por um ano, ate' o proximo reajuste, e o oficio ja' assinado (texto da familia sem o campo do
    termo, como na producao) sai sem montar nem assinar de novo. Depois do ano, a justificativa volta."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    cfg = json.loads(json.dumps(carta.config(c)))
    cfg["familias"]["mtpar"]["carta_corpo"] = cfg["familias"]["mtpar"]["carta_corpo"].replace("{apostilamento}", "")
    _cartas(c, cfg)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    assert protocolo.previa_envio(c, [pid])["exige_justificativa"] is True                      # ainda sem termo
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados) VALUES (?, 'ap-reaj-01', "
              "'apostilamento_reajuste', '1º Termo de Apostilamento', '2026-09-10', ?)",
              (ids["mtpar"], json.dumps({"data_base": "2025-09", "ciclo": 2026, "percentual": "4,10",
                                         "eficacia": "2026-09-01"})))
    c.commit()
    pv = protocolo.previa_envio(c, [pid])
    assert (pv["exige_justificativa"], pv["pendencias"], pv["bloqueio"]) == (False, [], None)
    m35 = _reajuste(c, ids["mtpar"], 35, "2027-08")
    m36 = _reajuste(c, ids["mtpar"], 36, "2027-09")
    assert [(x["competencia"], x["chave"]) for x in protocolo.apostilamentos(
        c, "mtpar", [dict(c.execute("SELECT * FROM medicoes WHERE id=?", (m,)).fetchone()) for m in (m35, m36)])] == [
        ("08/2027", "ap-reaj-01"), ("09/2027", None)]
    protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert protocolo._linha(c, pid)["situacao"] == "enviado"


def test_montar_leva_a_certidao_vencida_escolhida_e_guarda_o_que_levou(cenario):
    """Issue #956: a certidao vencida escolhida entra no pacote (antes a montagem recusava); o retrato do que entrou
    (`montado_certidoes`) e' de onde o envio tira o alerta. Desmarcada, fica fora e vira o que falta."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    c.execute("UPDATE certidoes SET validade='2026-09-10' WHERE tipo_id=?", (documentos.tipo_por_chave(c, "municipal")["id"],))
    c.commit()
    hoje = datetime.date(2026, 9, 16)
    com = protocolo.montar(c, ids["uid"], pid, hoje=hoje)
    levou = json.loads(protocolo._linha(c, pid)["montado_certidoes"])
    municipal = next(x["chave"] for x in levou if x["chave"].endswith(":municipal"))
    pend = protocolo.pendencias(c, protocolo._linha(c, pid), hoje)
    assert [x["codigo"] for x in pend if x["codigo"].startswith("certidao")] == [protocolo.CERTIDAO_VENCIDA]
    protocolo.escolher_certidoes(c, ids["uid"], pid, [x["chave"] for x in levou if x["chave"] != municipal], hoje=hoje)
    sem = protocolo.montar(c, ids["uid"], pid, hoje=hoje)
    assert sem["paginas"] < com["paginas"]
    assert municipal not in [x["chave"] for x in json.loads(protocolo._linha(c, pid)["montado_certidoes"])]
    pend = protocolo.pendencias(c, protocolo._linha(c, pid), hoje)
    assert [x["mensagem"].endswith("fora do envio") for x in pend if x["codigo"].startswith("certidao")] == [True]


def test_termo_mudando_entre_a_reserva_e_o_envio_nao_sai(cenario, monkeypatch):
    # revisor (rodada 2 da PR #435): depois da reserva, a leitura dos anexos confere de novo o termo, como a FRC
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    assert pv["pendencias"] == [] and pv["bloqueio"] is None
    original = protocolo._anexos_rotulados

    def termo_corrigido_depois_da_reserva(conn, p, hoje):
        if p.get("envio_reservado_em") and not conn.execute(
                "SELECT 1 FROM instrumentos WHERE chave='ap-reaj-02'").fetchone():
            _termo(conn, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
        return original(conn, p, hoje)

    monkeypatch.setattr(protocolo, "_anexos_rotulados", termo_corrigido_depois_da_reserva)
    with pytest.raises(protocolo.Bloqueio, match="monte o pacote de novo"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    p = protocolo._linha(c, pid)
    assert (p["situacao"], p["envio_reservado_em"]) == ("assinado", None)


def test_termo_sem_numero_vira_pendencia_e_pede_justificativa(cenario):
    # gate Sol (rodada 1 da PR #435): o termo sem numero nao se cita; o envio avisa e pede justificativa
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    _termo(c, ids["mtpar"], numero=None)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    assert "Apostilamento" not in protocolo.corpo_padrao(c, pid)
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    assert [x["mensagem"] for x in pv["pendencias"]] == [
        "O apostilamento que cobre 09/2026 está sem número no cadastro; o ofício sai sem citá-lo."]
    assert pv["exige_justificativa"] is True
    with pytest.raises(ValueError, match="justificativa"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])


def test_justificativa_e_conferida_de_novo_sob_o_lock(cenario, monkeypatch):
    # revisor (rodada 1 da PR #435): o termo some entre a previa e a reserva; a confirmacao do aviso nao basta
    from app import notas_envio
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    assert pv["pendencias"] == [] and pv["bloqueio"] is None
    original = notas_envio.recusar_se_espera

    def termo_corrigido_no_meio(conn, m, *a, **k):        # ja' sob o lock: o termo novo nao cobre 09/2026
        conn.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados) VALUES (?, 'ap-ret', "
                     "'apostilamento_reajuste', '001/2025/03/09', '2026-09-10', ?)",
                     (ids["mtpar"], json.dumps({"data_base": "2025-09", "ciclo": 2026, "percentual": "4,15",
                                                "corrige": "ap-reaj-01", "periodo": {"de": "2027-01", "ate": "2027-08"}})))
        return original(conn, m, *a, **k)

    monkeypatch.setattr(notas_envio, "recusar_se_espera", termo_corrigido_no_meio)
    with pytest.raises(ValueError, match="justificativa"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[SEM_APOSTILAMENTO])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM instrumentos WHERE chave='ap-ret'").fetchone()[0] == 0     # desfeito


def test_reajuste_sem_apostilamento_avisa_na_montagem_e_o_envio_exige_justificativa(cenario):
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    avisos = [x["mensagem"] for x in protocolo.detalhe(c, pid)["pendencias"] if x["codigo"] == "sem_apostilamento"]
    assert avisos == [SEM_APOSTILAMENTO]                                   # antes de montar
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    faltam = [x["mensagem"] for x in pv["pendencias"]]
    assert pv["exige_justificativa"] is True and faltam == [SEM_APOSTILAMENTO]
    args = (c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    with pytest.raises(protocolo.ConfirmarPendencias):                      # a confirmacao continua valendo
        protocolo.enviar(*args, justificativa="o órgão pediu a nota antes do termo")
    for curta in (None, "", "   curta  "):
        with pytest.raises(ValueError, match="justificativa"):
            protocolo.enviar(*args, justificativa=curta, confirmadas=faltam)
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert protocolo.detalhe(c, pid)["situacao"] == "assinado"
    protocolo.enviar(*args, justificativa="o órgão pediu a nota antes do termo", confirmadas=faltam)
    d = protocolo.detalhe(c, pid)
    assert d["situacao"] == "enviado" and d["justificativa"].startswith("o órgão pediu a nota antes do termo; ")
    assert SEM_APOSTILAMENTO in d["justificativa"]
    # a execucao da mesma competencia e o reajuste da SINFRA (aba do caderno, feito por fora) nao ganham o aviso
    p_exec = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    p_sinfra = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_reaj"]], "311")
    for p in (p_exec, p_sinfra):
        assert "sem_apostilamento" not in [x["codigo"] for x in protocolo.detalhe(c, p)["pendencias"]]
        assert protocolo.previa_envio(c, [p])["exige_justificativa"] is False


def test_sinfra_medicao_nao_protocola_e_nota_protocola_com_o_oficio_da_medicao(cenario):
    c, ids = cenario
    p1 = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_exec"]], "310")
    protocolo.adicionar_peca(c, ids["uid"], p1, "boletim", "b.pdf", _pdf("B"), "pdf")
    protocolo.adicionar_peca(c, ids["uid"], p1, "planilha", "planilha.xlsx", b"PK\x03\x04planilha", "xlsx")
    protocolo.receber_assinado(c, ids["uid"], p1, _assinar(_montado(c, ids, p1)))
    pv = protocolo.previa_envio(c, [p1])
    assert "planilha.xlsx" in {a["nome"] for a in pv["anexos"]}
    protocolo.enviar(c, ids["usuario"], [p1], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "nota_emitida"
    p2 = protocolo.criar(c, ids["uid"], ids["sinfra"], "nota", [ids["sinfra_exec"]], None)
    pv2 = protocolo.previa_envio(c, [p2])
    nomes = [a["nome"] for a in pv2["anexos"]]
    assert any(n.startswith("Certidoes - Lotufo") for n in nomes) and "Regularidade mensal - Lotufo - 07-2026.pdf" in nomes
    # D5: a nota nao leva mais a ficha do CNO; A-18 (10/10/2026): o reajuste irmao ficou fora do e-mail
    assert [x["codigo"] for x in pv2["pendencias"]] == ["irma_fora"]
    # issue #956: a nota com o que falta sai com a confirmacao da lista, sem justificativa
    protocolo.enviar(c, ids["usuario"], [p2], pv2["para"], pv2["copia"], pv2["assunto"], pv2["corpo"],
                     confirmadas=[x["mensagem"] for x in pv2["pendencias"]])
    mp = c.execute("SELECT numero_oficio, protocolo_id FROM medicao_protocolos WHERE medicao_id=?",
                   (ids["sinfra_exec"],)).fetchone()
    assert (mp["numero_oficio"], mp["protocolo_id"]) == ("CT-310-LT-2026", p2)


def test_falha_do_graph_nao_muda_estado(cenario, monkeypatch):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])

    def falha(*a, **k):
        raise graph.ErroGraph("fora do ar")

    monkeypatch.setattr(correio, "enviar_e_registrar", falha)
    with pytest.raises(graph.ErroGraph):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert protocolo.detalhe(c, pid)["situacao"] == "assinado"
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "nota_emitida"


def test_medicao_cancelada_durante_o_envio_nao_desfaz_o_registro(cenario, monkeypatch):
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    original = correio.enviar_e_registrar

    def cancela_no_meio(*a, **k):                  # outra pessoa cancela enquanto o Graph responde
        eid = original(*a, **k)
        c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (ids["mtpar_exec"],)); c.commit()
        return eid

    monkeypatch.setattr(correio, "enviar_e_registrar", cancela_no_meio)
    eid = protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert protocolo.detalhe(c, pid)["situacao"] == "enviado" and protocolo.detalhe(c, pid)["envio_id"] == eid
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "cancelada"
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0])
    assert depois["nao_marcadas"][0]["medicao_id"] == ids["mtpar_exec"]


# --- issue #118: hosts do link (OneDrive/SharePoint) vem de DASH_SHAREPOINT_HOSTS, nao do codigo ------------------

def test_link_aceita_so_os_hosts_da_variavel(cenario, monkeypatch):
    c, ids = cenario
    monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", " Exemplo-my.SharePoint.com , exemplo.sharepoint.com,, ")
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    for url in ("https://outro-my.sharepoint.com/:b:/g/abc", "https://exemplo-my.sharepoint.com.evil.test/abcdef",
                "https://sub.exemplo.sharepoint.com/abcdef",
                "https://evil.test\\@exemplo.sharepoint.com/abcdef",       # navegador le "\" como "/": abre evil.test
                "https://evil.test@exemplo.sharepoint.com/abcdef",         # userinfo
                "https://exemplo.sharepoint.com:8443/abcdef",              # porta
                "https://exemplo.sharepoint.com%2f.evil.test/abcdef",
                "https://exemplo.sharepoint.com?arquivo=1", "https://exemplo.sharepoint.com#trecho",
                "https://exemplo.sharepoint.com",                          # gate Sol: exige a primeira barra
                "https://exemplo.sharepoint.com／evil.test/abc", "https://[exemplo/abcdef"):   # urlparse daria erro em ingles
        with pytest.raises(ValueError, match=r"exemplo-my\.sharepoint\.com ou exemplo\.sharepoint\.com"):
            protocolo.adicionar_link(c, ids["uid"], pid, "Planilha", url)
    assert protocolo.adicionar_link(c, ids["uid"], pid, "Planilha", "https://exemplo-my.sharepoint.com/:b:/g/abc")
    assert protocolo.adicionar_link(c, ids["uid"], pid, "Planilha 2", "https://EXEMPLO.sharepoint.com/sites/x/abc")
    assert [x["nome"] for x in protocolo.links(c, pid)] == ["Planilha", "Planilha 2"]


@pytest.mark.parametrize("valor", [None, "", " , "])
def test_link_sem_a_variavel_recusa_qualquer_host(cenario, monkeypatch, valor):
    c, ids = cenario
    if valor is None:
        monkeypatch.delenv("DASH_SHAREPOINT_HOSTS", raising=False)
    else:
        monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", valor)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    for url in ("https://exemplo-my.sharepoint.com/:b:/g/abc", "https://qualquer.test/abcdef"):
        with pytest.raises(ValueError, match="não estão liberados neste servidor"):
            protocolo.adicionar_link(c, ids["uid"], pid, "Planilha", url)
    assert protocolo.links(c, pid) == []


def test_peca_art_do_protocolo_continua_aceita_no_orgao():
    """#239: a ART saiu do contrato, mas segue como peca do pacote (SES-MT pede a copia das ARTs)."""
    from app import api_protocolos, cadastro_arquivos
    assert "art" in cadastro_arquivos.TIPOS_PECA
    assert "art" in api_protocolos.TipoPeca.__args__


def test_carta_da_ses_le_o_aprovado_senao_o_pedido(tmp_path, monkeypatch):
    """#284 (decisao do dono de 03/11/2026): o pedido fica congelado; a nota sai pelo aprovado do boletim, e a carta
    da SES ("Nota Fiscal – R$" e as linhas "Sendo") mostra o valor da nota: aprovado, senao pedido."""
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn()
    db.migrate(c)
    da_medicao = {"contrato_id": 1, "competencia": "2026-05", "numero_orgao": None}
    ms = [{**da_medicao, "id": 999_001, "numero": 41, "tipo": "execucao", "valor_protocolado_centavos": 12_345_67,
           "valor_atestado_centavos": 12_000_01},
          {**da_medicao, "id": 999_002, "numero": 41, "tipo": "reajuste", "valor_protocolado_centavos": 1_000_00,
           "valor_atestado_centavos": None}]
    texto = protocolo._lista(c, {"id": 999_999, "etapa": "unico", "natureza": "execucao"}, "ses", {}, ms)
    c.close()
    linhas = texto.splitlines()
    assert linhas[0] == "1. Nota Fiscal – R$ 13.000,01"
    assert linhas[1:3] == ["   Sendo: 41ª Medição – R$ 12.000,01", "   Sendo: Reajuste da 41ª Medição – R$ 1.000,00"]


# --- issue #448: texto da carta legivel e guardado, sem troca silenciosa da edicao -----------------------------------

def test_texto_editado_a_mao_nunca_e_trocado_pelo_padrao_sem_aviso(cenario):
    """Issue #448 (item 1): com o campo {apostilamento} posto no texto da familia depois, a tela de envio da nota
    (`refazer_texto`) so' troca o gravado que e' o padrao sem o campo; o editado a' mao recusa e diz como por o campo."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    marcado = protocolo.corpo_padrao(c, pid)
    editado = protocolo._sem_linhas_vazias(marcado.replace("{apostilamento}", "Em complemento ao Ofício 777/2026."))
    c.execute("UPDATE protocolos SET corpo_carta=? WHERE id=?", (editado, pid))
    c.commit()
    with pytest.raises(ValueError, match=re.escape(protocolo.MARCADOR_NA_TELA)) as erro:
        protocolo.montar(c, ids["uid"], pid, refazer_texto=True)
    assert "seção Protocolo" in str(erro.value) and "recarregue" not in str(erro.value)
    p = protocolo._linha(c, pid)
    assert (p["corpo_carta"], p["situacao"]) == (editado, "rascunho")
    # a edicao com o campo (como a tela o mostra, convertido de volta) monta e guarda a frase "777/2026"
    texto = _carta_montada(c, ids, pid, corpo=protocolo.da_tela(protocolo.para_tela(
        editado.replace("Em complemento ao Ofício 777/2026.",
                        f"Em complemento ao Ofício 777/2026.\n\n{protocolo.MARCADOR_NA_TELA}"))))
    assert "777/2026" in texto and FRASE in texto


def test_texto_enviado_com_o_padrao_fica_guardado_em_toda_familia(cenario):
    """Issue #448 (itens 2 e 3): o protocolo enviado com o texto padrao guarda o texto que foi ao orgao (com o
    marcador; antes do envio o padrao se refaz com os dados de agora), e a tela o mostra com a frase do termo enviada,
    nunca vazio nem com o marcador."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"])
    for mid, oficio, frase in ((ids["mtpar_reaj"], "302", FRASE), (ids["mtpar_exec"], "301", None)):
        pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [mid], oficio)
        padrao = protocolo.corpo_padrao(c, pid)
        protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
        assert protocolo._linha(c, pid)["corpo_carta"] is None
        pv = protocolo.previa_envio(c, [pid])
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
        p = protocolo._linha(c, pid)
        assert (p["situacao"], p["corpo_carta"]) == ("enviado", padrao)
        tela = protocolo.texto_da_tela(p)
        assert tela and "{" not in tela and protocolo.MARCADOR_NA_TELA not in tela
        assert (frase in _corrido(tela)) if frase else "Apostilamento" not in tela


def test_citacao_do_termo_escrita_diferente_nao_monta(cenario):
    """Issue #448 (code-review): o marcador legivel escrito errado nao vira campo; nao pode sair cru no oficio."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    corpo = protocolo.corpo_padrao(c, pid).replace("{apostilamento}", "[citacao do termo de apostilamento]")
    with pytest.raises(ValueError, match="escrita diferente"):
        protocolo.montar(c, ids["uid"], pid, corpo=corpo)
    assert protocolo._linha(c, pid)["situacao"] == "rascunho"


def test_reajuste_sem_termo_nao_pede_nova_assinatura(cenario):
    """Issue #448 (item 5): montado sem o mapa (antes da 060), o reajuste sem termo antes e depois nao muda o oficio
    (a frase fica vazia): o envio nao pede montar e assinar de novo."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    c.execute("UPDATE protocolos SET montado_apostilamentos=NULL WHERE id=?", (pid,))
    c.commit()
    assert protocolo.apostilamento_mudou(c, protocolo._linha(c, pid)) is None
    assert protocolo.previa_envio(c, [pid])["bloqueio"] is None


def test_guid_entre_chaves_do_link_do_sharepoint_nao_e_campo_sem_dado(cenario):
    """Issue #448 (item 6): o link do SharePoint traz o GUID entre chaves (sourcedoc={6C5B...}); nao e' campo."""
    c, ids = cenario
    link = ("https://lotufo.sharepoint.com/:x:/r/sites/x/_layouts/15/Doc.aspx?sourcedoc={6C5B1A2E-0F3D-4C1B-9A8E-"
            "1234567890AB}&file=Planilha.xlsx e {ABCDEF12-0F3D-4C1B-9A8E-1234567890AB}")
    assert protocolo.campos_sem_dado(f"Planilha: {link}") == []
    assert protocolo.campos_sem_dado("Ver {período}, {obra2}, {oficio-barra} e {data.base}") == [
        "{data.base}", "{obra2}", "{oficio-barra}", "{período}"]
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.montar(c, ids["uid"], pid, corpo=f"{protocolo.corpo_padrao(c, pid)}\n\nPlanilha: {link}")
    assert protocolo._linha(c, pid)["situacao"] == "montado"


def test_com_a_reserva_de_envio_o_protocolo_nao_muda_e_o_texto_gravado_e_o_do_pdf(cenario, monkeypatch):
    """Issue #448 (gate Sol e revisor, rodada 1): com a reserva do envio, o PDF ja' foi lido; montar de novo (outra
    aba) com outro texto, anexar peca ou descartar recusam, e o texto gravado no envio e' o da montagem do PDF."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    padrao = protocolo.corpo_padrao(c, pid)
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    original = protocolo._anexos_rotulados
    recusas = []

    def outra_aba_no_meio(conn, p, hoje):
        if p.get("envio_reservado_em") and not recusas:
            for mudar in (lambda: protocolo.montar(conn, ids["uid"], pid, corpo=padrao + "\n\nTexto da outra aba."),
                          lambda: protocolo.adicionar_peca(conn, ids["uid"], pid, "anexo", "x.pdf", _pdf("X"), "pdf"),
                          lambda: protocolo.descartar(conn, ids["uid"], pid, "outra aba")):
                with pytest.raises(envio_reserva.EnvioEmAndamento, match="Confira a caixa de Enviados") as erro:
                    mudar()
                recusas.append(str(erro.value))
        return original(conn, p, hoje)

    monkeypatch.setattr(protocolo, "_anexos_rotulados", outra_aba_no_meio)
    protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                     confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert len(recusas) == 3
    p = protocolo._linha(c, pid)
    assert (p["situacao"], p["corpo_carta"]) == ("enviado", padrao)


def test_texto_do_envio_e_o_da_montagem_do_pacote_nao_o_da_mais_recente(cenario):
    """Issue #448 (gate Sol, rodada 1): o texto sai da auditoria da montagem cujo sha256 e' o do pacote lido."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    padrao = protocolo.corpo_padrao(c, pid)
    sha1 = protocolo.montar(c, ids["uid"], pid)["sha256"]
    protocolo.montar(c, ids["uid"], pid, corpo=padrao + "\n\nSegunda montagem.")
    assert protocolo._texto_montado(c, {"id": pid, "montado_sha256": sha1}) == padrao
    assert "Segunda montagem." in protocolo._texto_montado(c, protocolo._linha(c, pid))


def test_pacote_montado_sem_o_texto_guardado_pede_montar_de_novo(cenario):
    """Issue #448 (revisor e gate Sol, rodada 1): o pacote montado antes desta versao (auditoria sem o texto) nao sai,
    porque o "Texto da carta" ficaria vazio depois do envio; montar de novo guarda o texto e destrava."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    c.execute("UPDATE audit_log SET depois=json_remove(depois, '$.corpo') WHERE acao='protocolo.montar'")
    c.commit()
    pv = protocolo.previa_envio(c, [pid])
    assert pv["bloqueio"] == protocolo.TEXTO_NAO_GUARDADO
    with pytest.raises(protocolo.Bloqueio, match="não ficou guardado"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    protocolo.montar(c, ids["uid"], pid)
    assert protocolo.previa_envio(c, [pid])["bloqueio"] is None


def test_termo_sem_numero_entrando_depois_nao_pede_nova_assinatura(cenario):
    """Issue #448 (gate Sol, rodada 1): montado com o campo e o mapa (cita), um termo sem numero que passa a cobrir a
    competencia muda a chave mas nao a frase do oficio: nao pede montar e assinar de novo."""
    c, ids = cenario
    _data_base_e_termo(c, ids["mtpar"], termo=False)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    assert json.loads(protocolo._linha(c, pid)["montado_apostilamentos"])["cita"] is True
    _termo(c, ids["mtpar"], numero=None)
    assert protocolo.apostilamento_mudou(c, protocolo._linha(c, pid)) is None
    _termo(c, ids["mtpar"], "ap-reaj-02", "001/2025/03/09", data="2026-09-10", corrige="ap-reaj-01")
    assert protocolo.apostilamento_mudou(c, protocolo._linha(c, pid)) == protocolo.APOSTILAMENTO_MUDOU


def test_qualquer_citacao_torta_entre_colchetes_nao_monta(cenario):
    """Issue #448 (gate Sol, rodada 1): marcador com erro de digitacao ou abreviado nao sai literal no oficio."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    padrao = protocolo.corpo_padrao(c, pid)
    for torto in ("[citação do termo de apostilamnto]", "[citação do apostil.]", "[Citacao]", "[termo de apostilam. 3]"):
        with pytest.raises(ValueError, match=re.escape(protocolo.MARCADOR_NA_TELA)):
            protocolo.montar(c, ids["uid"], pid, corpo=padrao.replace("{apostilamento}", torto))
    # rodada 2: colchete que nao e' a citacao do termo (outro termo, anexo) nao recusa
    protocolo.montar(c, ids["uid"], pid, corpo=padrao + "\n\nVer [anexo 1] e o [Termo de Recebimento Provisório].")


# --- issue #448, rodada 2: reserva e situacao conferidas sob o lock ---------------------------------------------------

def test_reserva_feita_no_meio_da_montagem_recusa_sob_o_lock(cenario, monkeypatch):
    """Issue #448 (revisor, rodada 2): a reserva do envio chega enquanto o pacote e' juntado (depois da conferencia de
    fora do lock); a montagem recusa sob o lock, dizendo quem iniciou e mandando conferir os Enviados."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    antes = protocolo._linha(c, pid)
    original = leitura_pdf.juntar_com_limite

    def reserva_no_meio(partes):
        envio_reserva.reservar(c, "protocolos", pid, ids["uid"], None)
        return original(partes)

    monkeypatch.setattr(leitura_pdf, "juntar_com_limite", reserva_no_meio)
    with pytest.raises(envio_reserva.EnvioEmAndamento, match="Confira a caixa de Enviados.*libere o envio"):
        protocolo.montar(c, ids["uid"], pid, corpo=protocolo.corpo_padrao(c, pid) + "\n\nOutra aba.")
    p = protocolo._linha(c, pid)
    assert (p["situacao"], p["montado_sha256"], p["corpo_carta"]) == ("assinado", antes["montado_sha256"], None)


def test_reserva_feita_no_meio_da_peca_recusa_sob_o_lock(cenario, monkeypatch):
    """Issue #448 (revisor, rodada 2): a reserva chega enquanto o arquivo da peca e' gravado; a peca nao entra."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    original = arquivos.gravar_bytes

    def reserva_no_meio(*a, **k):
        envio_reserva.reservar(c, "protocolos", pid, ids["uid"], None)
        return original(*a, **k)

    monkeypatch.setattr(arquivos, "gravar_bytes", reserva_no_meio)
    with pytest.raises(envio_reserva.EnvioEmAndamento, match="Confira a caixa de Enviados"):
        protocolo.adicionar_peca(c, ids["uid"], pid, "boletim", "b.pdf", _pdf("BOLETIM"), "pdf")
    assert protocolo._pecas(c, pid) == []


def test_peca_anexada_enquanto_outro_montava_invalida_o_pacote(cenario, monkeypatch):
    """Issue #448 (gate Sol, rodada 2): a peca comecou com o protocolo em rascunho; no meio, outra requisicao montou e
    anexou o assinado. A peca entra e o pacote (e o assinado) deixam de valer, pelo retrato de agora."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    original = arquivos.gravar_bytes
    feito = []

    def outro_monta_no_meio(*a, **k):
        if not feito:
            feito.append(1)
            protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
        return original(*a, **k)

    monkeypatch.setattr(arquivos, "gravar_bytes", outro_monta_no_meio)
    protocolo.adicionar_peca(c, ids["uid"], pid, "boletim", "b.pdf", _pdf("BOLETIM"), "pdf")
    p = protocolo._linha(c, pid)
    assert (p["situacao"], p["assinado_arquivo"]) == ("rascunho", None)


def test_protocolo_descartado_antes_do_lock_nao_sai(cenario, monkeypatch):
    """Issue #448 (gate Sol, rodada 2): o envio validou o protocolo ativo; outra aba o descartou antes do lock. Sob o
    lock a situacao e' lida de novo: nada e' reservado e nenhum e-mail sai."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid])
    original = protocolo._pendencias_envio

    def descartado_por_outra_aba(conn, ps, hoje):
        if db.em_mutacao(conn):                    # ja' sob o lock da reserva
            conn.execute("UPDATE protocolos SET situacao='descartado' WHERE id=?", (pid,))
        return original(conn, ps, hoje)

    monkeypatch.setattr(protocolo, "_pendencias_envio", descartado_por_outra_aba)
    with pytest.raises(ValueError, match="já descartado"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert protocolo._linha(c, pid)["envio_reservado_em"] is None


def test_descarte_nao_sobrescreve_o_envio_que_terminou_no_meio(cenario, monkeypatch):
    """Issue #448 (gate Sol, rodada 2): o descarte leu o protocolo assinado; o envio terminou e gravou `enviado`
    antes do lock do descarte. Sob o lock a situacao de agora recusa o descarte."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    original = protocolo._linha
    chamadas = []

    def envio_termina_depois_da_leitura(conn, i):
        linha = original(conn, i)
        if not chamadas:
            chamadas.append(1)
            conn.execute("UPDATE protocolos SET situacao='enviado' WHERE id=?", (i,))
            conn.commit()
        return linha

    monkeypatch.setattr(protocolo, "_linha", envio_termina_depois_da_leitura)
    with pytest.raises(ValueError, match="enviado não se descarta"):
        protocolo.descartar(c, ids["uid"], pid, "outra aba")
    assert original(c, pid)["situacao"] == "enviado"


def test_auditoria_do_descarte_grava_a_situacao_lida_sob_o_lock(cenario, monkeypatch):
    """Issue #536: a aba A le o protocolo em rascunho; a aba B monta antes do lock do descarte. O valor anterior da
    auditoria e' o `montado` relido sob o lock, nao o `rascunho` da primeira leitura."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    original = protocolo._linha
    chamadas = []

    def montado_depois_da_leitura(conn, i):
        linha = original(conn, i)
        if not chamadas:
            chamadas.append(1)
            conn.execute("UPDATE protocolos SET situacao='montado' WHERE id=?", (i,))
            conn.commit()
        return linha

    monkeypatch.setattr(protocolo, "_linha", montado_depois_da_leitura)
    protocolo.descartar(c, ids["uid"], pid, "outra aba montou")
    antes = c.execute("SELECT antes FROM audit_log WHERE acao='protocolo.descartar' AND entidade_id=? "
                      "ORDER BY id DESC LIMIT 1", (str(pid),)).fetchone()[0]
    assert json.loads(antes) == {"situacao": "montado"}


def test_enviar_execucao_leva_o_reajuste_negativo_absorvido_no_protocolo_e_no_envio(cenario):
    """Issue #589: o reajuste negativo absorvido pelo espelho da execucao (sem nota propria) e' protocolado com ela, no
    mesmo envio: uma linha de protocolo so', com o protocolo do sistema, e o envio ligado a ele."""
    c, ids = cenario
    ex, rj = ids["mtpar_exec"], ids["mtpar_reaj"]
    c.execute("UPDATE medicoes SET valor_protocolado_centavos=-1001 WHERE id=?", (rj,))
    eid = c.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                    "regra_sha256, criado_por) VALUES (?, 23, '2026-09', 1, 'vigente', '{}', '[]', 'x', ?)",
                    (ids["mtpar"], ids["uid"])).lastrowid
    c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos, valor_com_sinal_centavos) "
              "VALUES (?,?,1000000,1000000), (?,?,NULL,-1001)", (eid, ex, eid, rj))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ex], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    envio = protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    r = c.execute("SELECT estado, envio_origem FROM medicoes WHERE id=?", (rj,)).fetchone()
    assert tuple(r) == ("protocolada", "sistema")
    assert [tuple(x) for x in c.execute("SELECT protocolo_id, numero_oficio FROM medicao_protocolos WHERE medicao_id=?",
                                        (rj,))] == [(pid, "CT-301-LT-2026")]
    assert c.execute("SELECT 1 FROM envio_medicoes WHERE envio_id=? AND medicao_id=?", (envio, rj)).fetchone()


# --- fiscal sem e-mail (migracao 094): A/C da carta, nunca destinatario --------------------------------------------

def _fiscal_sem_email(c):
    c.execute("UPDATE contrato_fiscais SET email=NULL"); c.commit()


def test_carta_com_a_data_escolhida_e_nunca_depois_de_hoje(cenario):
    """Issue #1090: quem monta a carta de um envio que ja' aconteceu escolhe a data impressa; a auditoria a guarda."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    with pytest.raises(ValueError, match="depois de hoje"):
        protocolo.montar(c, ids["uid"], pid, data_carta=HOJE + datetime.timedelta(days=1))
    texto = _textos(protocolo.montar(c, ids["uid"], pid, data_carta=D(2026, 9, 2))["arquivo"])[0]
    assert "Cuiabá/MT, 2 de setembro de 2026." in texto and "16 de setembro" not in texto
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.montar' ORDER BY id DESC LIMIT 1")
                        .fetchone()[0])
    assert depois["data_carta"] == "2026-09-02"
    assert protocolo.data_da_carta(c, protocolo._linha(c, pid)) == "2026-09-02"
    with pytest.raises(ValueError, match="antes de 01/09/2026"):
        protocolo.montar(c, ids["uid"], pid, data_carta=D(2026, 8, 31))


def test_assunto_da_carta_mtpar_em_minuscula_e_o_reajuste_como_no_word(cenario):
    """Issue #1090: "Reajuste 23ª medição" no assunto da carta da MT-PAR; o assunto do e-mail nao muda."""
    c, ids = cenario
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    assert protocolo._medicao_no_assunto({"numero": 23, "tipo": "reajuste"}) == "Reajuste 23ª medição"
    assert protocolo._medicao_no_assunto({"numero": 4, "tipo": "projeto"}) == "4ª medição de projeto"
    texto = _textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])[0]
    assert "Reajuste 23ª medição (" in texto


def test_fiscal_sem_email_continua_no_ac_da_carta(cenario):
    c, ids = cenario
    _fiscal_sem_email(c)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    texto = _textos(protocolo.montar(c, ids["uid"], pid)["arquivo"])[0]
    assert "A/C: Beatriz Exemplo" in texto and "Fiscal de Obra" in texto
    assert "Prezada Senhora" in texto and "None" not in texto


def test_fiscal_sem_email_fica_fora_dos_destinatarios_e_dos_contatos(cenario):
    c, ids = cenario
    _fiscal_sem_email(c)
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br"] and pv["copia"] == ["leo@l.com"]
    locais = correio._contatos_locais(c, ids["uid"])
    assert "Beatriz Exemplo" not in locais.values() and None not in locais and "none" not in locais
    assert all("beatriz" not in (x["nome"] or "").lower() for x in correio.contatos(c, ids["uid"], "beatriz"))


def test_envio_com_fiscal_sem_email_sai_para_os_destinatarios_do_orgao_e_os_extras(cenario):
    c, ids = cenario
    _fiscal_sem_email(c)
    c.execute("UPDATE contratos SET destinatarios_extras=? WHERE id=?",
              (json.dumps(["gabinete@orgao-b.exemplo.com.br"]), ids["mtpar"]))
    c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br", "gabinete@orgao-b.exemplo.com.br"]
    envio = protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    e = c.execute("SELECT para, copia FROM envios WHERE id=?", (envio,)).fetchone()
    assert json.loads(e["para"]) == ["protocolo@orgao-b.exemplo.com.br", "gabinete@orgao-b.exemplo.com.br"]
    assert "None" not in e["para"] + e["copia"] and "null" not in e["para"] + e["copia"]


def test_obra_cujo_unico_contato_era_o_fiscal_sem_email_nao_envia(cenario):
    """O orgao sem endereco de protocolo e a obra sem extras: a previa vem sem destinatario e o envio e' recusado
    pela trava de sempre, antes da reserva; nada sai e a medicao nao muda."""
    c, ids = cenario
    _fiscal_sem_email(c)
    regras = json.loads(c.execute("SELECT regras FROM orgaos WHERE chave='mtpar'").fetchone()[0])
    regras["protocolo_para"] = []
    c.execute("UPDATE orgaos SET regras=? WHERE chave='mtpar'", (json.dumps(regras),)); c.commit()
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    assert pv["para"] == []
    antes = c.execute("SELECT COUNT(*) FROM envios").fetchone()[0]
    with pytest.raises(ValueError, match="Informe ao menos um destinatário"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == antes
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "nota_emitida"
    assert protocolo.detalhe(c, pid)["envio_id"] is None


def _enviar_editado(c, ids, pid, para, copia):
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(_montado(c, ids, pid)))
    pv = protocolo.previa_envio(c, [pid], remetente="maria@l.com")
    return protocolo.enviar(c, ids["usuario"], [pid], para, copia, pv["assunto"], pv["corpo"],
                            confirmadas=[x["mensagem"] for x in pv["pendencias"]] or None)


def test_previa_parte_do_para_e_do_cc_do_ultimo_envio_do_contrato_na_mesma_etapa(cenario):
    """#993 (P37): o que a pessoa trocou no e-mail anterior vale para o proximo do mesmo contrato e etapa."""
    c, ids = cenario
    p1 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    _enviar_editado(c, ids, p1, ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br",
                                 "gabinete@orgao-b.exemplo.com.br"], ["obra@l.com"])
    p2 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    pv = protocolo.previa_envio(c, [p2], remetente="maria@l.com")
    # o gabinete e a obra que a pessoa pos continuam; o leo do cadastro, que ela tirou no 1o envio, volta (ADR 0002)
    assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br", "gabinete@orgao-b.exemplo.com.br"]
    assert pv["copia"] == ["obra@l.com", "leo@l.com"]
    # outro contrato nao herda nada: o cadastro, como antes
    p3 = protocolo.criar(c, ids["uid"], ids["sinfra"], "medicao", [ids["sinfra_exec"]], "310")
    assert protocolo.previa_envio(c, [p3])["para"] == ["sinfra@orgao-a.exemplo.com.br", "fiscal@exemplo.gov.br"]


@pytest.mark.parametrize("como", ["nova_linha_retroativa", "nova_linha_depois", "email_corrigido"])
def test_cadastro_novo_depois_do_ultimo_envio_entra_e_o_fiscal_trocado_sai(cenario, como):
    """#993: o endereco que o cadastro ganhou depois do ultimo envio se junta a' lista; o fiscal trocado da' lugar ao
    novo, decidido pelo que foi enviado e nao pela data `desde` (a da portaria costuma ser anterior ao cadastro;
    segunda revisao). docs/adr/0002, emenda de 16/12/2026."""
    c, ids = cenario
    p1 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    eid = _enviar_editado(c, ids, p1, ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"], ["leo@l.com"])
    c.execute("UPDATE envios SET enviado_em='2026-09-10 15:00:00' WHERE id=?", (eid,))
    if como == "email_corrigido":
        c.execute("UPDATE contrato_fiscais SET email='fiscal2@exemplo.gov.br' WHERE contrato_id=?", (ids["mtpar"],))
    else:
        c.execute("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde) VALUES (?,?,?,?)",
                  (ids["mtpar"], "Carlos Exemplo", "fiscal2@exemplo.gov.br",
                   "2026-09-01" if como == "nova_linha_retroativa" else "2026-09-15"))
    c.execute("UPDATE contratos SET copia_extras=? WHERE id=?", (json.dumps(["eng@l.com"]), ids["mtpar"]))
    c.commit()
    p2 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    pv = protocolo.previa_envio(c, [p2], remetente="maria@l.com")
    if como == "email_corrigido":       # o e-mail velho saiu do cadastro sem deixar linha: fica ate' a pessoa tirar
        assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br", "fiscal2@exemplo.gov.br"]
    else:
        assert pv["para"] == ["protocolo@orgao-b.exemplo.com.br", "fiscal2@exemplo.gov.br"]
    assert pv["copia"] == ["leo@l.com", "eng@l.com"]


def test_fiscal_tirado_do_cadastro_sai_do_email_da_nota_mesmo_depois_de_um_envio_a_ele(cenario):
    """O fiscal posto na obra errada recebeu a nota anterior. Tirado do cadastro, sai do Para, e o da obra volta mesmo ja'
    tendo ido num envio. O endereco que o cadastro sugere por outro motivo (o protocolo do orgao) fica."""
    c, ids = cenario
    p1 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    _enviar_editado(c, ids, p1, ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"], ["leo@l.com"])
    primeiro = c.execute("SELECT MAX(id) FROM envios").fetchone()[0]
    c.executemany("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde, fora_do_cadastro_em) VALUES (?,?,?,?,?)", [
        (ids["mtpar"], "Fiscal de Outra Obra", "outra.obra@exemplo.gov.br", "2026-06-01", "2026-09-16 10:00:00"),
        (ids["mtpar"], "Protocolo", "protocolo@orgao-b.exemplo.com.br", "2026-02-01", "2026-09-16 10:00:00")])
    # o segundo e-mail, com o fiscal errado no lugar do certo
    envio = {**dict(c.execute("SELECT * FROM envios WHERE id=?", (primeiro,)).fetchone()), "id": primeiro + 1,
             "para": json.dumps(["protocolo@orgao-b.exemplo.com.br", "outra.obra@exemplo.gov.br"]), "copia": "[]"}
    ultimos = [envio, dict(c.execute("SELECT * FROM envios WHERE id=?", (primeiro,)).fetchone())]
    sugestao = (["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"], ["leo@l.com"])
    para, copia = destinatarios.com_o_ultimo(c, sugestao, ultimos, ids["mtpar"], D(2026, 9, 16))
    assert para == ["protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"] and copia == []
    # so' o fiscal errado no Para: ele sai, e o Para nao fica vazio
    ultimos[0]["para"] = json.dumps(["outra.obra@exemplo.gov.br"])
    assert destinatarios.com_o_ultimo(c, sugestao, ultimos, ids["mtpar"], D(2026, 9, 16))[0] == [
        "protocolo@orgao-b.exemplo.com.br", "fiscal@exemplo.gov.br"]


@pytest.mark.parametrize("situacao", ["cancelada", "substituida"])
def test_pacote_e_anexos_sem_a_nota_antiga_ou_pdf_nao_identificado(cenario, situacao):
    c, ids = cenario
    mid = ids["mtpar_exec"]
    antiga = protocolo._docs_nota(c, [mid])[0]
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [mid], "301")
    assinado_antigo = _assinar(_montado(c, ids, pid))
    c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, situacao, documento_id) "
              "VALUES (1, 88, ?, 1000001, ?, ?)", (antiga["numero_nf"], situacao, antiga["id"]))
    for numero in (None, "2398"):
        rel, sha = _gravar("notas", _pdf(f"Documento {numero}"))
        c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, "
                  "sha256, tamanho) VALUES (?, 'operacao', 'nfs', 'doc.pdf', ?, ?, ?, ?, 10)",
                  (mid, numero, sha, rel, sha))
    c.commit()
    assert [d["numero_nf"] for d in protocolo._docs_nota(c, [mid])] == ["2398"]
    p = protocolo._linha(c, pid)
    assert protocolo.PACOTE_NOTAS_MUDARAM in protocolo.motivos_bloqueio(c, p, D(2026, 9, 16))
    protocolo.montar(c, ids["uid"], pid)
    novo = protocolo._linha(c, pid)
    texto = " ".join(_textos(novo["montado_arquivo"]))
    assert "Documento 2398" in texto and "Documento None" not in texto and antiga["numero_nf"] not in texto
    with pytest.raises(ValueError, match="nota retirada"):
        protocolo.receber_assinado(c, ids["uid"], pid, assinado_antigo)
    protocolo.receber_assinado(c, ids["uid"], pid, _assinar(protocolo._bytes(novo["montado_arquivo"])))
    assert c.execute("SELECT count(*) FROM medicao_documentos WHERE medicao_id=?", (mid,)).fetchone()[0] == 3


# --- a citacao do termo escrita diferente: a mesma trava, sem travar o servidor --------------------------------------

@pytest.mark.parametrize("texto", ["[apostil" * 2500, "[citação" * 2500, "[termo de " * 2500, "[" * 20_000, "[" + " " * 20_000,
                                   "[\n" * 10_000, "[termo" + " " * 20_000, "apostil\n" * 2500, "]" * 20_000,
                                   ("Encaminhamos o termo de apostilamento, conforme o [anexo 1 e a planilha. " * 280)[:20_000]])
def test_texto_de_carta_no_teto_da_tela_se_confere_na_hora(texto):
    """A tela aceita 20.000 letras: com "[" sem fechar repetido, a busca segurava o servidor inteiro por mais de um minuto."""
    inicio = time.process_time()
    assert protocolo.marcador_torto(texto) is False
    assert time.process_time() - inicio < 1
    assert protocolo.marcador_torto(texto + " [citação do termo [nº 3] de apostilamento]") is True


def test_trava_da_citacao_recusa_o_mesmo_de_antes():
    antes = re.compile(r"\[\s*(?:cita[cç][aã]o|[^\]\n]*(?:termo\s+de\s+apost|apostil))[^\]\n]*\]", re.IGNORECASE)
    pecas = ["[", "]", " ", "\n", "citação", "Citacao", "termo", "de", "apost", "apostilamento", "x", "termo de apost", "termo\nde apost"]
    sorteio = random.Random(1)
    textos = ["".join(sorteio.choices(pecas, k=sorteio.randint(1, 14))) for _ in range(40_000)]
    assert [t for t in textos if bool(antes.search(t)) != protocolo.marcador_torto(t)] == []
    assert 1000 < sum(protocolo.marcador_torto(t) for t in textos) < 39_000


def test_fiscal_novo_sem_email_tira_o_de_antes_do_email_da_nota(cenario):
    """A carta vai aos cuidados do fiscal novo, e o e-mail nao vai ao de antes sem a pessoa ver (ADR 0002, 16/12/2026)."""
    c, ids = cenario
    p1 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    _enviar_editado(c, ids, p1, ["protocolo@orgao-b.exemplo.com.br"], ["fiscal@exemplo.gov.br", "leo@l.com"])
    with db.mutacao(c):
        c.execute("INSERT INTO contrato_fiscais (contrato_id, nome, desde) VALUES (?, 'Carlos Exemplo', '2026-09-01')", (ids["mtpar"],))
        auditoria.registrar(c, None, "cadastro.fiscal", "contrato", ids["mtpar"], None,
                            {"nome": "Carlos Exemplo", "email": None, "desde": "2026-09-01"})
    p2 = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_reaj"]], "302")
    pv = protocolo.previa_envio(c, [p2], remetente="maria@l.com", hoje=D(2026, 9, 21))
    assert (pv["para"], pv["copia"]) == (["protocolo@orgao-b.exemplo.com.br"], ["leo@l.com"])
    assert [x["mensagem"] for x in pv["pendencias"] if x["codigo"] == "fiscal_sem_email"] == [
        "Carlos Exemplo, fiscal da obra agora, está sem e-mail no cadastro, e fiscal@exemplo.gov.br, do fiscal de antes, saiu do "
        "Para e do Cc: confira quem recebe"]


def test_notas_de_dois_meses_no_mesmo_envio_dizem_os_dois(cenario):
    """O botao "Juntar" serve para a nota de outro mes: a carta, o assunto e o nome do PDF dizem o de cada medicao, e nao so' o
    da primeira. A medicao e o reajuste do mesmo mes seguem com um periodo so'."""
    c, ids = cenario
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) VALUES (?, 24, 'execucao', '2026-10', "
              "'nota_emitida')", (ids["mtpar"],))
    outra = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit()
    k = dict(c.execute("SELECT * FROM contratos WHERE id=?", (ids["mtpar"],)).fetchone())
    pid = protocolo.criar(c, ids["uid"], ids["mtpar"], "unico", [ids["mtpar_exec"], outra], "301")
    p = protocolo._linha(c, pid)

    def campos(quais):
        ms = [dict(c.execute("SELECT * FROM medicoes WHERE id=?", (m,)).fetchone()) for m in quais]
        r = protocolo._campos(c, p, k, "mtpar", {}, ms, "")
        return r["competencia"], r["periodo"]
    assert campos([ids["mtpar_exec"], outra]) == ("09/2026 e 10/2026", "01/09/2026 a 30/09/2026 e 01/10/2026 a 31/10/2026")
    assert campos([ids["mtpar_exec"], ids["mtpar_reaj"]]) == ("09/2026", "01/09/2026 a 30/09/2026")
    assert protocolo.nome_arquivo(c, p) == "CT-301-LT-2026 - Obra MTPAR - 23ª e 24ª Medição (09.2026 e 10.2026).pdf"

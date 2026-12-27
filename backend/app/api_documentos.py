"""Rotas dos documentos de protocolo (bloco 4, spec 2026-09-21 §9 e §10.4).

Gravar RELE o PDF no servidor: o que a tela mostrou e' conferencia, nao fonte (decisao 5 do plano).
Os campos do formulario valem quando o leitor nao consegue (motivo em DIGITAVEIS) ou quando a pessoa corrige o que
ele leu (`corrigido=1`, decisao 7 do dono na tela Documentos, 03/12/2026): ai' o digitado prevalece, passa pelas
mesmas conferencias da digitacao (CNPJ no texto do PDF, datas, natureza; com texto legivel, tipo e datas batem com o
PDF, ADR 0002), grava com `leitura='manual'` e a auditoria guarda o lido e o corrigido. O PDF so' vai para o disco depois de decidido gravar: recusa nao deixa arquivo orfao na
pasta de dados.
"""
import datetime
import hashlib
import sqlite3
import urllib.parse
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response

from app import arquivos, checklist, cobranca_certidoes, documentos, entidades, leitura_certidao, leitura_pdf, tempo
from app.api_auth import conexao
from app.api_medicoes import ID
from app.permissoes import exigir

router = APIRouter()
MAX_INT64 = 9223372036854775807
ARQUIVO_DE_VOLTA = "O arquivo não estava mais na pasta do sistema e foi guardado de novo"


class _PdfLongo(HTTPException):
    """Recusa por paginas demais (`leitura_pdf.PaginasDemais`): o "Anexar PDF" a troca pela digitacao (#1071)."""


def _texto(pdf: bytes, status_inadequado: int = 422) -> str:
    """Texto do PDF em subprocesso. Recusa nossa (bomba, paginas ou texto demais, tempo) vira
    `status_inadequado`: 422 na leitura (a tela so' mostra), 415 na gravacao (mesma guarda de
    `arquivos.conferir_parseavel`, que o upload antigo usava)."""
    try:
        return leitura_pdf.texto_de_pdf_com_limite(pdf)
    except leitura_pdf.PaginasDemais as e:
        raise _PdfLongo(status_inadequado, str(e))
    except leitura_pdf.TextoInadequado as e:
        raise HTTPException(status_inadequado, str(e))
    except leitura_pdf.PdfComSenha as e:
        raise HTTPException(415, str(e))
    except Exception:      # pypdf no filho: corrompido, truncado
        raise HTTPException(415, leitura_pdf.PDF_CORROMPIDO)


@router.get("/api/documentos")
def painel(usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    p = documentos.painel(conn)
    # Documentos no kit (04/12/2026): o numero "Cobranca automatica" (a ultima e se a de hoje nao saiu)
    p["cobranca"] = cobranca_certidoes.situacao(conn, tempo.para_local(tempo.agora_utc()), len(p["renovar_agora"]))
    return p


@router.post("/api/documentos/certidoes/ler")
def ler(arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
        conn: sqlite3.Connection = Depends(conexao)):
    """PDF -> leitura para a pessoa conferir. NAO grava nada. PDF sem texto passa pelo OCR local."""
    pdf = b"".join(arquivos.blocos_validados(arquivo))
    texto, ocr = documentos.texto_para_leitura(pdf, _texto(pdf))
    salvo = {"salvo_como": x} if (x := documentos.salvo_como(conn, hashlib.sha256(pdf).hexdigest())) else {}
    try:
        dados = documentos.ler(conn, texto)
        outras = {"outras": x} if (x := leitura_certidao.outras_no_texto(texto, dados["tipo"])) else {}
        return {"ok": True, "leitura": {**dados, "ocr": ocr, **outras}, **salvo}
    except leitura_certidao.Recusa as e:
        return {"ok": False, **salvo, "motivo": e.motivo, "mensagem": str(e),
                "digitavel": e.motivo in leitura_certidao.DIGITAVEIS, **({"lidos": e.lidos} if e.lidos else {})}


@router.post("/api/documentos/certidoes", status_code=201)
def gravar(arquivo: UploadFile = File(...),
           entidade_id: int | None = Form(default=None, ge=1, le=MAX_INT64),
           tipo: Literal["federal", "fgts", "trabalhista", "estadual", "municipal", "municipal_vg", "falencia"] | None = Form(default=None),
           emissao: datetime.date | None = Form(default=None),
           validade: datetime.date | None = Form(default=None),
           natureza: Literal["negativa", "positiva_efeito_negativa"] | None = Form(default=None),
           numero: str | None = Form(default=None, max_length=100),
           corrigido: bool = Form(default=False),
           nas_duas: bool = Form(default=False),      # o PDF ja' salvo em outra empresa ou tipo traz as duas certidoes
           trocar_pdf: bool = Form(default=False),    # a mesma certidao ja' salva com outro arquivo: este entra no lugar
           usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    # Guarda barata ANTES dos bytes e do subprocesso (como no upload da fase 3): entidade que nao
    # existe e' 404, desativada e' 422.
    if entidade_id is not None:
        e = entidades.detalhe(conn, entidade_id)
        if e is None:
            raise HTTPException(404, f"Entidade {entidade_id} não encontrada")
        if not e["ativo"]:
            raise HTTPException(422, f"Entidade '{e['nome']}' está desativada e não aceita novas certidões")
    # Em memoria (teto de 10 MB em blocos); a extracao em subprocesso prova que o PDF abre.
    pdf = b"".join(arquivos.blocos_validados(arquivo))
    texto, ocr = documentos.texto_para_leitura(pdf, _texto(pdf, 415))
    # Texto legivel (pypdf, nao OCR): o digitado tem de bater com o PDF -- tipo e datas (ADR 0002, 04/12/2026)
    legivel = not ocr and not leitura_certidao.sem_texto(texto)
    lido = None             # o que o leitor propos, quando a pessoa corrige (vai para a auditoria)
    da_leitura = None       # a leitura automatica que deu certo, para saber se a correcao mudou alguma coisa
    do_leitor: dict = {}    # as datas que o leitor achou (leitura que deu certo ou `lidos` da recusa digitavel)
    try:
        dados, leitura = documentos.ler(conn, texto), "automatica"
        da_leitura = do_leitor = dados
        if corrigido:
            lido = {**documentos.resumo_da_leitura(dados), "ocr": ocr}
    except leitura_certidao.Recusa as e:
        # Corrigir nao passa por cima de recusa que nao e' de digitacao (positiva, CNPJ fora do cadastro): a certidao
        # positiva nao vira negativa porque alguem trocou a natureza no formulario.
        if e.motivo not in leitura_certidao.DIGITAVEIS:
            raise HTTPException(422, str(e))
        if entidade_id is None or tipo is None or emissao is None:
            raise HTTPException(422, f"{e} Faltam empresa, tipo e emissão.")
        dados = None
        do_leitor = e.lidos or {}
        if corrigido:
            lido = {**(e.lidos or {}), "recusa": e.motivo, "ocr": ocr}
    if dados is None or corrigido:
        if entidade_id is None or tipo is None or emissao is None:
            raise HTTPException(422, "Faltam empresa, tipo e emissão.")
        if da_leitura is not None and not (numero or "").strip():
            numero = da_leitura.get("numero")       # o numero lido segue quando a correcao nao o traz
        try:
            manuais = documentos.dados_manuais(conn, entidade_id, tipo, emissao.isoformat(),
                                               validade.isoformat() if validade else None, natureza, numero,
                                               cnpjs_do_texto=leitura_certidao.cnpjs_no_texto(texto))
        except ValueError as v:
            raise HTTPException(422, str(v))
        if manuais["validade"] <= manuais["emissao"]:
            raise HTTPException(422, f"A validade ({manuais['validade']}) precisa ser posterior à emissão "
                                     f"({manuais['emissao']})")
        if legivel:
            try:
                # a data so' e' conferida com o texto quando o leitor a leu e a pessoa a trocou (ADR 0002)
                documentos.conferir_com_o_texto(conn, texto, manuais, do_leitor)
            except ValueError as v:
                raise HTTPException(422, str(v))
        if (da_leitura is not None and documentos.resumo_da_leitura(manuais) == documentos.resumo_da_leitura(da_leitura)
                and not documentos.mesmo_pdf_diferente(conn, manuais, arquivos.sha_de(pdf))):
            # Corrigir sem mudar nada: continua a leitura automatica, sem auditoria de correcao. Com uma linha vigente
            # deste PDF diferente (alguem corrigiu errado), voltar ao lido e' correcao: revoga e audita
            lido = None
        else:
            dados, leitura, ocr = manuais, "manual", False
    # Tudo o que recusa vem ANTES de o PDF ir para o disco (gate Sol, achado 7); a conferencia de
    # repetida se refaz dentro da transacao em `gravar_certidao`. Na correcao, as linhas do mesmo PDF que vao ser
    # revogadas nao contam como repetida (corrigir so' a natureza ou o numero).
    sha = arquivos.sha_de(pdf)
    try:
        revogar = documentos.conferir_repetida(conn, dados, sha, lido is not None, nas_duas, trocar_pdf)
        # de onde a correcao tira o PDF (outra empresa ou outro tipo), para a ficha dizer
        em_outro = documentos.mesmo_pdf_em_outro_lugar(conn, dados, sha)
        tirada_de = documentos.lugares(conn, [i for i in revogar if i in em_outro])
    except ValueError as v:
        recebeu = documentos.devolver_arquivo(conn, usuario["id"], dados, sha, pdf)
        if recebeu is None:
            raise HTTPException(409, str(v))
        # em outra empresa ou outro tipo, a pergunta continua: foi engano la', ou o PDF vale nas duas?
        if (recebeu["entidade_id"], recebeu["tipo_id"]) != (dados["entidade_id"], dados["tipo_id"]):
            raise HTTPException(409, f"{v}. {ARQUIVO_DE_VOLTA}")
        cid = recebeu.pop("id")
        return {**_salva(conn, cid, recebeu, sha, ocr, False, []), "arquivo_de_volta": True}
    _, sha = arquivos.gravar_bytes("certidoes", pdf, "pdf")
    try:
        cid = documentos.gravar_certidao(conn, usuario["id"], dados, f"certidoes/{sha}.pdf", sha,
                                         arquivo.filename, leitura, ocr=ocr, lido=lido, nas_duas=nas_duas,
                                         trocar_pdf=trocar_pdf)
    except ValueError as v:
        raise HTTPException(409 if "já está cadastrad" in str(v) else 422, str(v))
    return _salva(conn, cid, dados, sha, ocr, lido is not None, tirada_de)


def _salva(conn, cid: int, dados: dict, sha: str, ocr: bool, corrigido: bool, tirada_de: list[str]) -> dict:
    # a que ja' estava gravada igual (a correcao ou a troca so' tirou outra) segue com a leitura dela
    leitura = conn.execute("SELECT leitura FROM certidoes WHERE id=?", (cid,)).fetchone()[0]
    return {"id": cid, "leitura": leitura, "ocr": ocr, "corrigido": corrigido, "tirada_de": tirada_de,
            "vale_outra": documentos.aviso_na_frente(conn, dados, sha),
            # a certidao ja' estava salva, sem o arquivo na pasta: o PDF voltou para ela, e os dados sao os dela
            "arquivo_de_volta": False,
            **{k: v for k, v in dados.items() if k != "evidencia"}}


@router.post("/api/documentos/regularidades", status_code=201)
def regularidade(arquivo: UploadFile = File(...),
                 entidade_id: int = Form(..., ge=1, le=MAX_INT64),
                 competencia: str | None = Form(None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$"),  # A-14: \d casa "٢٠٢٦"
                 corrigido: bool = Form(default=False),
                 usuario: dict = Depends(exigir("editar_cadastros")),
                 conn: sqlite3.Connection = Depends(conexao)):
    # A competencia que vale e' a impressa no PDF (09/10/2026): sem `competencia` (botao do envio) usa a do PDF;
    # com ela (formulario de Documentos), se nao bater com a do PDF, recusa dizendo qual e' a certa.
    inicio = arquivo.file.read(arquivos.TETO_BYTES + 1)
    arquivo.file.seek(0)
    cabe = len(inicio) <= arquivos.TETO_BYTES
    # A folha vai no pacote do protocolo (ADR 0002, 04/12/2026): certidao mandada como folha e empresa que a folha
    # nao cita (quando cita outra) param aqui, antes de o PDF ir para o disco.
    if cabe:
        try:
            documentos.conferir_empresa_da_folha(conn, entidade_id, inicio)
        except ValueError as v:
            raise HTTPException(422, str(v))
    # `corrigido=1` (janela do anexo): a pessoa escolheu a empresa no lugar da leitura; a auditoria guarda as duas
    lido = None
    if corrigido and cabe:
        f = documentos.reconhecer_regularidade(conn, inicio) or {}
        lido = {"entidade_id": f.get("entidade_id"), "competencia": f.get("competencia")}
        if lido["entidade_id"] == entidade_id:
            lido = None         # a mesma empresa que a leitura achou: nada foi corrigido
    do_pdf = documentos.competencia_do_pdf(inicio) if cabe else None
    if competencia and do_pdf and competencia != do_pdf:
        raise HTTPException(422, f"O PDF é da competência {do_pdf[5:]}/{do_pdf[:4]} (cabeçalho da folha), mas foi "
                                 f"informada {competencia[5:]}/{competencia[:4]}. Confira o arquivo ou o mês.")
    competencia = competencia or do_pdf
    if not competencia:
        raise HTTPException(422, "Não foi possível ler a competência no PDF: informe o mês em Documentos")
    # Guardas de dominio ANTES de gravar o PDF (gate Sol, achado 6): recusa nao deixa arquivo orfao.
    try:
        documentos.conferir_regularidade(conn, entidade_id, competencia, lida_no_pdf=do_pdf is not None)
    except ValueError as v:
        raise HTTPException(422, str(v))
    pasta = arquivos.pasta("regularidades")
    sha = arquivos.receber_pdf(arquivo, pasta)
    try:
        rid = documentos.registrar_regularidade(conn, usuario["id"], entidade_id, competencia,
                                                f"regularidades/{sha}.pdf", sha,
                                                (pasta / f"{sha}.pdf").stat().st_size, arquivo.filename, lido=lido,
                                                lida_no_pdf=do_pdf is not None)
    except ValueError as v:
        raise HTTPException(422, str(v))
    return {"id": rid, "corrigido": lido is not None, "saiu_de": documentos.saiu_de(conn, rid)}


@router.get("/api/documentos/regularidades/{rid}/arquivo")
def baixar_regularidade(rid: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                        conn: sqlite3.Connection = Depends(conexao)):
    if not 1 <= rid <= MAX_INT64:
        raise HTTPException(404, "Regularidade não encontrada")
    r = conn.execute("SELECT * FROM regularidades WHERE id=?", (rid,)).fetchone()
    if r is None:
        raise HTTPException(404, "Regularidade não encontrada")
    try:
        caminho = arquivos.caminho_seguro(r["arquivo"])
    except Exception:
        raise HTTPException(404, "Arquivo da regularidade não encontrado")
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo da regularidade não encontrado")
    return FileResponse(caminho, media_type=arquivos.MIME, filename=f"regularidade-{r['competencia']}.pdf",
                        headers={"X-Content-Type-Options": "nosniff"})


def _ids(entidades_csv: str) -> list[int]:
    try:
        ids = [int(x) for x in entidades_csv.split(",") if x.strip()]
    except ValueError:
        raise HTTPException(422, "Empresas inválidas")
    if not ids or len(ids) > 200 or any(not 1 <= i <= MAX_INT64 for i in ids):
        raise HTTPException(422, "Marque ao menos uma empresa.")
    return ids


@router.get("/api/documentos/zip/conteudo")
def zip_conteudo(entidades: str = Query(max_length=4000), data: datetime.date | None = None,
                 usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                 conn: sqlite3.Connection = Depends(conexao)):
    """O que cada empresa marcada leva no ZIP na data (previa da janela e conferencia do resultado)."""
    na_data = (data or tempo.hoje_local()).isoformat()
    try:
        return {"data": na_data, "empresas": documentos.previa_zip(conn, _ids(entidades), na_data)}
    except ValueError as v:
        raise HTTPException(422, str(v))


@router.get("/api/documentos/zip")
def zip_vigentes(entidades: str = Query(max_length=4000), data: datetime.date | None = None,
                 usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                 conn: sqlite3.Connection = Depends(conexao)):
    """Um ZIP so', com uma pasta por empresa marcada (`entidades=1,2,3`)."""
    na_data = (data or tempo.hoje_local()).isoformat()
    try:
        nome, dados, _ = documentos.zip_empresas(conn, _ids(entidades), na_data)
    except ValueError as v:
        raise HTTPException(422, str(v))
    return Response(dados, media_type="application/zip",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(nome)}"})


def _arquivo_da_obra(conn, contrato_id: int, coluna: str, rotulo: str, nome: str):
    if not 1 <= contrato_id <= MAX_INT64:
        raise HTTPException(404, f"{rotulo} não encontrado")
    r = conn.execute(f"SELECT {coluna} FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if r is None or not r[0]:
        raise HTTPException(404, f"{rotulo} não encontrado")
    try:
        caminho = arquivos.caminho_seguro(r[0])
    except Exception:
        raise HTTPException(404, f"{rotulo} não encontrado")
    if not caminho.is_file():
        raise HTTPException(404, f"{rotulo} não encontrado")
    return FileResponse(caminho, media_type=arquivos.MIME, filename=f"{nome}-{contrato_id}.pdf",
                        headers={"X-Content-Type-Options": "nosniff"})


@router.get("/api/documentos/obras/{contrato_id}/apolice")
def baixar_apolice(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                   conn: sqlite3.Connection = Depends(conexao)):
    """O PDF da apolice da garantia que o cadastro da obra trouxe ("Ver apolice")."""
    return _arquivo_da_obra(conn, contrato_id, "garantia_arquivo", "Arquivo da apólice", "apolice")


@router.get("/api/documentos/obras/{contrato_id}/cno")
def baixar_cno(contrato_id: ID, usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
               conn: sqlite3.Connection = Depends(conexao)):
    """O comprovante do CNO da obra ("Ver comprovante")."""
    return _arquivo_da_obra(conn, contrato_id, "cno_arquivo", "Comprovante do CNO", "cno")


# --- checklist do protocolo (era de api_certidoes ate' o bloco 9; mesmo caminho) -------------

@router.get("/api/contratos/{contrato_id}/checklist-protocolo")
def checklist_protocolo(contrato_id: ID,
                        natureza: Literal["execucao", "projeto", "reajuste"] = "execucao",
                        usuario: dict = Depends(exigir("ver_paineis", com_csrf=False)),
                        conn: sqlite3.Connection = Depends(conexao)):
    """"Posso protocolar este contrato hoje?" -- certidoes da entidade DELE.

    Mora neste modulo, e nao em api_contratos.py, porque o assunto e' certidao: o
    contrato so' diz de qual CNPJ a pergunta e'. O caminho segue o do contrato
    (`/api/contratos/{id}/...`, como a curva em api_paineis.py) porque e' assim que a
    tela chega ate' aqui -- da pagina do contrato.

    Leitura pura: `ver_paineis` sem CSRF (o header so' faz sentido em escrita) e nada
    de auditoria. O 404 vem ANTES do repositorio, que assume contrato existente.
    """
    if not 1 <= contrato_id <= MAX_INT64 or conn.execute(
            "SELECT id FROM contratos WHERE id=?", (contrato_id,)).fetchone() is None:
        raise HTTPException(404, "Contrato não encontrado")
    return checklist.pronto_para_protocolar(conn, contrato_id, natureza)


# --- "Anexar PDF" unico (issue #513): o conteudo decide se e' certidao ou regularidade mensal ---------------

def _folha(conn, arquivo: UploadFile) -> dict | None:
    """Le o PDF recebido (sem gravar) e diz se e' a folha do DP; devolve o ponteiro do arquivo ao inicio."""
    pdf = arquivo.file.read(arquivos.TETO_BYTES + 1)
    arquivo.file.seek(0)
    if len(pdf) > arquivos.TETO_BYTES:
        return None          # o teto e' recusado adiante, pelo mesmo caminho da certidao
    return documentos.reconhecer_regularidade(conn, pdf)


@router.post("/api/documentos/anexar/ler")
def anexar_ler(arquivo: UploadFile = File(...), usuario: dict = Depends(exigir("editar_cadastros")),
               conn: sqlite3.Connection = Depends(conexao)):
    """Um ponto de entrada para qualquer PDF: folha do DP vira regularidade mensal; o resto segue a leitura da
    certidao. NAO grava nada. Folha cuja empresa nao se reconhece cai na fila humana (recusada, com o motivo)."""
    f = _folha(conn, arquivo)
    if f is None:
        try:
            r = ler(arquivo, usuario, conn)
        except _PdfLongo as e:
            # Longo demais para certidao e sem o cabecalho da folha nas primeiras paginas (#1071): o que resta na tela
            # e' a regularidade digitada (empresa e competencia); a rota da regularidade confere o resto.
            return {"ok": False, "motivo": "pdf-longo", "digitavel": True,
                    "lidos": {"documento": "regularidade", "competencia": None, "candidatas": []},
                    "mensagem": f"{e.detail.split(',')[0]}: não é uma certidão, e o cabeçalho da folha do DP não "
                                f"apareceu nas primeiras {documentos.PAGINAS_DA_FOLHA}. Se for a regularidade mensal, "
                                "informe a empresa e a competência."}
        return {**r, "documento": "certidao"} if r.get("ok") else r
    if f["entidade_id"] is None:
        # Fila humana: a pessoa escolhe a empresa e grava pela rota da regularidade, que confere a competencia do PDF.
        return {"ok": False, "motivo": "regularidade-sem-empresa", "digitavel": True,
                "lidos": {"documento": "regularidade", "competencia": f["competencia"], "candidatas": f["candidatas"]},
                "mensagem": f"Folha do DP de {f['competencia'][5:]}/{f['competencia'][:4]}: empresa não identificada no cadastro."}
    return {"ok": True, "documento": "regularidade", "leitura": {"documento": "regularidade", **f}}


@router.post("/api/documentos/anexar", status_code=201)
def anexar(arquivo: UploadFile = File(...),
           entidade_id: int | None = Form(default=None, ge=1, le=MAX_INT64),
           tipo: Literal["federal", "fgts", "trabalhista", "estadual", "municipal", "municipal_vg", "falencia"] | None = Form(default=None),
           emissao: datetime.date | None = Form(default=None),
           validade: datetime.date | None = Form(default=None),
           natureza: Literal["negativa", "positiva_efeito_negativa"] | None = Form(default=None),
           numero: str | None = Form(default=None, max_length=100),
           corrigido: bool = Form(default=False),
           nas_duas: bool = Form(default=False),      # o PDF ja' salvo em outra empresa ou tipo traz as duas certidoes
           trocar_pdf: bool = Form(default=False),    # a mesma certidao ja' salva com outro arquivo: este entra no lugar
           usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    f = _folha(conn, arquivo)
    if f is None:
        g = gravar(arquivo, entidade_id, tipo, emissao, validade, natureza, numero, corrigido, nas_duas, trocar_pdf,
                   usuario, conn)
        return {**g, "documento": "certidao"}
    if f["entidade_id"] is None:
        raise HTTPException(422, "Folha do DP: empresa não identificada no cadastro")
    r = regularidade(arquivo, f["entidade_id"], f["competencia"], corrigido=False, usuario=usuario, conn=conn)
    return {**r, "documento": "regularidade", "entidade_id": f["entidade_id"], "entidade": f["entidade"],
            "competencia": f["competencia"]}

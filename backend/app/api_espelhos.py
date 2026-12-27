"""Espelho de NF: previa, geracao, download dos .docx e envio ao faturamento (spec §3 passos 1-2)."""
import sqlite3

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import (anexos_fora, arquivos, espelho_fora, auditoria, db, dinheiro, envio_reserva, espelho, espelhos, graph,
                 leitura_pdf, medicao_planilhas, medicoes, notas)
from app.api_auth import conexao
from app.api_medicoes import (COMPETENCIA, ID, MAX_INT64, DesfazerEnvioIn, _contrato_existe, _medicao_existe, _pdf_validado,
                              peca_validada)
from app.permissoes import exigir

router = APIRouter()
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


class EspelhoVisto(BaseModel):
    id: int
    versao: int
    enviado: bool


class ConferidoIn(BaseModel):
    """O `conferido` da previa, devolvido como veio (`espelhos._conferido`)."""
    medicoes: dict[str, int | None] = Field(max_length=5)
    valores: dict[str, int | None] = Field(max_length=5)
    espelhos: list[EspelhoVisto] = Field(max_length=50)


class EspelhoIn(BaseModel):
    numero: int = Field(ge=1, le=999)
    competencia: str = Field(pattern=COMPETENCIA)
    # chave da entrada (regra da obra) -> valor em BRL ("278.509,92"); vazio = zero
    entradas: dict[str, str] = Field(max_length=10)
    motivo: str | None = Field(default=None, max_length=500)
    # periodo do texto do espelho quando nao e' o mes civil da competencia (ISO); vazio = mes inteiro
    periodo_inicio: str | None = Field(default=None, max_length=10)
    periodo_fim: str | None = Field(default=None, max_length=10)
    # issue #284: "seguir sem boletim" na medicao que ja' existia antes do espelho (vai para a auditoria)
    justificativa_sem_boletim: str | None = Field(default=None, max_length=500)
    # so' na geracao: diferente do de agora, 409 `CONFERENCIA_MUDOU`
    conferido: ConferidoIn | None = None


class EnvioIn(BaseModel):
    para: list[str] = Field(max_length=30)
    copia: list[str] = Field(max_length=30)
    cco: list[str] = Field(default_factory=list, max_length=30)
    assunto: str = Field(min_length=1, max_length=300)
    corpo: str = Field(max_length=20000)
    reenviar: bool = False          # versao ja' enviada: so' manda de novo confirmado (S8, 10/10/2026)
    # {medicao: aprovado} confirmado para o espelho com o valor de antes (409 `APROVADO_MUDOU`)
    aprovado_visto: dict[int, int] | None = Field(default=None, max_length=5)


def _centavos(entradas: dict[str, str]) -> dict[str, int]:
    out = {}
    for k, v in entradas.items():
        if len(k) > 40 or len(v) > 40:
            raise HTTPException(422, "entrada ou valor longo demais")
        try:
            # issue #589: o reajuste negativo entra com o sinal; quem recusa o sinal fora do reajuste e' o motor
            out[k] = dinheiro.parse_brl_com_sinal(v) if v.strip() else 0
        except ValueError as e:
            raise HTTPException(422, f"{k}: {e}") from None
        if abs(out[k]) > espelho.TETO_CENTAVOS:
            raise HTTPException(422, f"{k}: valor acima do limite")
    return out


def _emails(lista: list[str]) -> list[str]:
    limpos = []
    for e in lista:
        e = e.strip().lower()
        if not e:
            continue
        if len(e) > 200 or "@" not in e:
            raise HTTPException(422, f"e-mail inválido: {e}")
        limpos.append(e)
    return list(dict.fromkeys(limpos))


@router.get("/api/contratos/{contrato_id}/espelho")
def regra_e_espelhos(contrato_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                     conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    r = espelhos.regra_do_contrato(conn, contrato_id)
    regra = None if r is None else {"situacao": r["situacao"], "entradas": r["regra"]["entradas"],
                                    "saidas": len(r["regra"]["saidas"])}
    ids = [r[0] for r in conn.execute("SELECT id FROM medicoes WHERE contrato_id=?", (contrato_id,))]
    # o periodo de cada medicao, com que o formulario do espelho abre; e o aprovado de agora das que ainda se geram de novo
    # e tem espelho com o de antes: "Gerar novamente" parte dele
    mudou = {x["id"]: {"aprovado_centavos": x["aprovado_centavos"], "espelho_centavos": x["espelho_centavos"]}
             for x in espelhos.desatualizadas(conn) if x["contrato_id"] == contrato_id and x["situacao"] != espelhos.NOTA_EMITIDA}
    return {"regra": regra, "espelhos": espelhos.listar(conn, contrato_id), "periodos": medicao_planilhas.periodos(conn, ids),
            "aprovado_mudou": mudou}


@router.post("/api/contratos/{contrato_id}/espelho/previa")
def previa(contrato_id: ID, dados: EspelhoIn, _=Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    try:
        return espelhos.previa(conn, contrato_id, dados.numero, dados.competencia, _centavos(dados.entradas),
                               espelhos.validar_periodo(dados.competencia, dados.periodo_inicio, dados.periodo_fim))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/contratos/{contrato_id}/espelho", status_code=201)
def gerar(contrato_id: ID, dados: EspelhoIn, usuario: dict = Depends(exigir("editar_cadastros")),
          conn: sqlite3.Connection = Depends(conexao)):
    _contrato_existe(conn, contrato_id)
    try:
        eid = espelhos.gerar(conn, usuario, contrato_id, dados.numero, dados.competencia,
                             _centavos(dados.entradas), dados.motivo,
                             espelhos.validar_periodo(dados.competencia, dados.periodo_inicio, dados.periodo_fim),
                             justificativa_sem_boletim=dados.justificativa_sem_boletim,
                             conferido=dados.conferido.model_dump() if dados.conferido else None)
    except espelhos.ConferenciaMudou as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    return {"espelho_id": eid}


def _espelho(conn, espelho_id) -> dict:
    if not 1 <= espelho_id <= MAX_INT64:
        raise HTTPException(404, "Espelho não encontrado")
    d = espelhos.detalhe(conn, espelho_id)
    if d is None:
        raise HTTPException(404, "Espelho não encontrado")
    return d


@router.get("/api/espelhos/{espelho_id}")
def detalhe(espelho_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
            conn: sqlite3.Connection = Depends(conexao)):
    return _espelho(conn, espelho_id)


@router.get("/api/espelhos/{espelho_id}/arquivos/{documento_id}")
def baixar(espelho_id: ID, documento_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
           conn: sqlite3.Connection = Depends(conexao)):
    if not (1 <= espelho_id <= MAX_INT64 and 1 <= documento_id <= MAX_INT64):
        raise HTTPException(404, "Arquivo não encontrado")
    doc = conn.execute("SELECT nome, arquivo FROM medicao_documentos WHERE id=? AND espelho_id=?",
                       (documento_id, espelho_id)).fetchone()
    if doc is None or not doc["arquivo"]:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(doc["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type=DOCX, filename=doc["nome"])


@router.get("/api/espelhos/{espelho_id}/envio")
def previa_envio(espelho_id: ID, usuario: dict = Depends(exigir("editar_cadastros", com_csrf=False)),
                 conn: sqlite3.Connection = Depends(conexao)):
    _espelho(conn, espelho_id)
    try:
        return espelhos.previa_envio(conn, espelho_id, remetente=usuario.get("email"))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.post("/api/espelhos/{espelho_id}/enviar")
def enviar(espelho_id: ID, dados: EnvioIn, usuario: dict = Depends(exigir("editar_cadastros")),
           conn: sqlite3.Connection = Depends(conexao)):
    _espelho(conn, espelho_id)
    try:
        eid = espelhos.enviar(conn, {"id": usuario["id"], "email": usuario["email"]}, espelho_id,
                              _emails(dados.para), _emails(dados.copia), dados.assunto.strip(), dados.corpo,
                              cco=_emails(dados.cco), reenviar=dados.reenviar,
                              aprovado_visto=dados.aprovado_visto)
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except (ValueError, graph.ErroGraph) as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None
    return {"envio_id": eid}


class EnvioExternoIn(BaseModel):
    enviado_em: str = Field(max_length=10)          # AAAA-MM-DD; a regra da data mora no repositorio
    observacao: str | None = Field(default=None, max_length=espelhos.TETO_OBSERVACAO_EXTERNO)


@router.post("/api/espelhos/{espelho_id}/envio-externo")
def envio_externo(espelho_id: ID, dados: EnvioExternoIn, usuario: dict = Depends(exigir("editar_cadastros")),
                  conn: sqlite3.Connection = Depends(conexao)):
    """"Já enviei por fora" (issue #798): registra o envio do espelho ao faturamento feito fora do sistema. Nenhum
    e-mail sai. A mesma permissao do envio; o repetido e o que perde a corrida respondem 409."""
    _espelho(conn, espelho_id)
    try:
        return espelhos.registrar_envio_externo(conn, usuario["id"], espelho_id, dados.enviado_em, dados.observacao)
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        raise HTTPException(409, detail=e.detalhe()) from None
    except ValueError as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None


@router.post("/api/espelhos/{espelho_id}/envio-externo/desfazer")
def desfazer_envio_externo(espelho_id: ID, dados: DesfazerEnvioIn | None = None,
                           usuario: dict = Depends(exigir("editar_cadastros")),
                           conn: sqlite3.Connection = Depends(conexao)):
    """O "Desfazer" (15 s na tela) do "Já enviei por fora": ate' 60 s, de quem registrou ou do administrador, sem nada
    depois (`espelhos.desfazer_envio_externo`). 403 de outro usuario, 409 do que nao se desfaz mais, 422 do resto."""
    from app.api_medicoes import desfazer_http
    _espelho(conn, espelho_id)
    envio_id = dados.envio_auditoria_id if dados else None
    return desfazer_http(conn, lambda: espelhos.desfazer_envio_externo(conn, usuario, espelho_id, envio_id))


# --- documentos locais da medicao (evidencia do orgao, spec §3 passo 1) ----------------------

PDF = "application/pdf"


@router.post("/api/medicoes/{medicao_id}/documentos", status_code=201)
def anexar_documento(medicao_id: ID, arquivo: UploadFile = File(...), tipo_doc: str = Form("evidencia_orgao"),
                     usuario: dict = Depends(exigir("editar_cadastros")),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Arrasta o que o orgao mandou (PDF): fica como evidencia 'informado pelo orgao' da medicao.
    Mesmas guardas do upload de certidao (app/arquivos.py): tipo, %PDF-, 10 MB, abre no leitor."""
    if not 1 <= medicao_id <= MAX_INT64:
        raise HTTPException(404, "Medição não encontrada")
    _medicao_existe(conn, medicao_id)
    if tipo_doc != "evidencia_orgao":
        raise HTTPException(422, "tipo_doc: só evidencia_orgao é aceito aqui")
    sha = arquivos.receber_pdf(arquivo, arquivos.pasta("evidencias"))
    caminho = f"evidencias/{sha}.pdf"
    nome = (arquivo.filename or "documento.pdf")[-200:]
    tamanho = arquivos.caminho_seguro(caminho).stat().st_size
    with db.mutacao(conn):
        # o PDF solto por engano em Notas (sem leitura nem dados digitados, ou de empresa fora do contrato) volta a ser
        # documento do orgao. No par, a area de Notas pode te-lo gravado na outra metade: sai de la' tambem.
        par = medicoes.outra_metade(conn, conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone())
        voltou = False
        for mid in (medicao_id, *([par["id"]] if par is not None else [])):
            saem = {d["documento_id"] for d in notas.documentos_sem_nota(conn, mid) + notas.documentos_de_fora(conn, mid)}
            d = conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND item_id=?", (mid, sha)).fetchone()
            if d is not None and d["id"] in saem:
                notas.passar_a_documento_do_orgao(conn, usuario, mid, d["id"], nome, caminho)
                voltou = True
        ja = conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND item_id=?", (medicao_id, sha)).fetchone()
        if ja is not None:
            return {"documento_id": ja["id"], "repetido": not voltou}
        cur = conn.execute(
            "INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256, tamanho) "
            "VALUES (?,'operacao','evidencia_orgao',?,?,?,?,?)", (medicao_id, nome, sha, caminho, sha, tamanho))
        auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id, None,
                            {"documento_id": cur.lastrowid, "tipo_doc": "evidencia_orgao", "nome": nome,
                             "sha256": sha, "tamanho": tamanho})
    return {"documento_id": cur.lastrowid, "repetido": False}


@router.post("/api/medicoes/{medicao_id}/anexos-fora", status_code=201)
def anexar_fora(medicao_id: ID, tipo: str = Form(..., max_length=20), arquivo: UploadFile = File(...),
                usuario: dict = Depends(exigir("editar_cadastros")), conn: sqlite3.Connection = Depends(conexao)):
    """#955 (P32): a carta ou a planilha anexada depois, na medicao cujo passo "Planilha e carta" nao foi feito pelo
    sistema (a criada por "Emitir espelho direto"). So' documento: nao mexe em valor, estado nem envio."""
    _medicao_existe(conn, medicao_id)
    try:
        anexos_fora.conferir(conn, medicao_id, tipo)      # recusa antes de ler o arquivo
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    nome, dados, ext = peca_validada(arquivo)
    try:
        aid = anexos_fora.anexar(conn, usuario["id"], medicao_id, tipo, nome, dados, ext)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": aid, "anexos_fora": anexos_fora.da_medicao(conn, medicao_id)}


def _pdf_do_espelho_fora(arquivo: UploadFile) -> bytes:
    """O PDF aberto num leitor de verdade; a recusa nao fala do orgao: este arquivo e' da empresa."""
    try:
        return _pdf_validado(arquivo)
    except HTTPException as e:
        if leitura_pdf.PDF_CORROMPIDO in str(e.detail):
            raise HTTPException(e.status_code, f"{arquivo.filename or 'O PDF'} não abre: está corrompido ou protegido por "
                                "senha. Envie outra cópia") from e
        raise


@router.post("/api/medicoes/{medicao_id}/espelho-fora", status_code=201)
def registrar_espelho_fora(medicao_id: ID, feito_em: str = Form(..., max_length=10),
                           justificativa: str = Form(..., max_length=espelho_fora.TETO_JUSTIFICATIVA),
                           arquivo: UploadFile | None = File(None),
                           usuario: dict = Depends(exigir("editar_cadastros")),
                           conn: sqlite3.Connection = Depends(conexao)):
    """Issue #1029: "Espelho feito fora do sistema" no passo Espelhos. A medicao com o boletim recebido (e a outra
    metade do par, tambem com ele) vai ao passo Notas, sem gerar documento e sem envio. O PDF e' opcional."""
    _medicao_existe(conn, medicao_id)
    try:
        espelho_fora.conferir(conn, medicao_id, feito_em, justificativa)    # recusa antes de ler o arquivo
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    anexo = None
    if arquivo is not None and arquivo.filename:
        nome = arquivo.filename[-200:]
        anexo = (nome, _pdf_do_espelho_fora(arquivo))            # abre num leitor de verdade: o que nao abre nao entra
    try:
        seguiram = espelho_fora.registrar(conn, usuario["id"], medicao_id, feito_em, justificativa, anexo)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"medicoes": seguiram, "espelho_fora": espelho_fora.da_medicao(conn, medicao_id)}


@router.post("/api/medicoes/{medicao_id}/espelho-fora/arquivo")
def trocar_arquivo_do_espelho_fora(medicao_id: ID, arquivo: UploadFile = File(...),
                                   usuario: dict = Depends(exigir("editar_cadastros")),
                                   conn: sqlite3.Connection = Depends(conexao)):
    """O PDF errado (ou o que faltou) no registro do espelho feito fora: o de antes fica guardado, na historia."""
    _medicao_existe(conn, medicao_id)
    if espelho_fora.da_medicao(conn, medicao_id) is None:               # recusa antes de ler o arquivo
        raise HTTPException(422, "Esta medição não tem o espelho feito fora do sistema registrado")
    dados = _pdf_do_espelho_fora(arquivo)
    try:
        trocou = espelho_fora.trocar_arquivo(conn, usuario["id"], medicao_id, ((arquivo.filename or "espelho.pdf")[-200:], dados))
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"repetido": not trocou, "espelho_fora": espelho_fora.da_medicao(conn, medicao_id)}


@router.get("/api/medicoes/{medicao_id}/espelho-fora/arquivo")
def baixar_espelho_fora(medicao_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                        conn: sqlite3.Connection = Depends(conexao)):
    a = conn.execute("SELECT nome, arquivo FROM medicao_espelhos_fora WHERE medicao_id=? AND arquivo IS NOT NULL",
                     (medicao_id,)).fetchone()
    if a is None:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, media_type="application/pdf", filename=a["nome"])


@router.get("/api/medicoes/{medicao_id}/anexos-fora/{anexo_id}")
def baixar_anexo_fora(medicao_id: ID, anexo_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                      conn: sqlite3.Connection = Depends(conexao)):
    a = conn.execute("SELECT nome, arquivo FROM medicao_anexos_fora WHERE id=? AND medicao_id=?",
                     (anexo_id, medicao_id)).fetchone()
    if a is None:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(a["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(caminho, filename=a["nome"])


@router.get("/api/medicoes/{medicao_id}/documentos/{documento_id}")
def baixar_documento(medicao_id: ID, documento_id: ID, _=Depends(exigir("ver_paineis", com_csrf=False)),
                     conn: sqlite3.Connection = Depends(conexao)):
    if not (1 <= medicao_id <= MAX_INT64 and 1 <= documento_id <= MAX_INT64):
        raise HTTPException(404, "Arquivo não encontrado")
    doc = conn.execute("SELECT nome, arquivo FROM medicao_documentos WHERE id=? AND medicao_id=?",
                       (documento_id, medicao_id)).fetchone()
    if doc is None or not doc["arquivo"]:
        raise HTTPException(404, "Arquivo não encontrado")
    try:
        caminho = arquivos.caminho_seguro(doc["arquivo"])
    except ValueError:
        raise HTTPException(404, "Arquivo não encontrado") from None
    if not caminho.is_file():
        raise HTTPException(404, "Arquivo não encontrado")
    tipo = PDF if caminho.suffix.lower() == ".pdf" else DOCX
    return FileResponse(caminho, media_type=tipo, filename=doc["nome"])

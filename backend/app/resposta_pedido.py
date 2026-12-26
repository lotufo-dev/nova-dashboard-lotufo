"""Responder com documento ao pedido do orgao na conversa da nota (issue #1017).

Depois da nota enviada, o orgao responde no mesmo e-mail pedindo um documento que nao tinha ido (a CNO, uma certidao).
Quem opera classifica a resposta como "Pediu documento" (#957) e, no cartao dela, responde pelo sistema: anexa o
arquivo ou escolhe entre os que a obra ja' tem (comprovante do CNO, certidoes vigentes, regularidade mensal), confere o
e-mail e envia. O e-mail sai como resposta na mesma conversa (`ClienteCorreio.responder`), pela conta de quem clica,
para o Para e o Cc do ultimo e-mail do sistema nessa conversa, com quem pediu no Para. O envio liga as medicoes do
e-mail da nota (`envio_medicoes`), e isso fecha o pedido (`respostas_orgao.pedidos_abertos`) sem trocar a
classificacao.

O caminho e' o do complemento (#954, `planilha_envio.enviar_complemento`): reserva atomica antes do e-mail, uma linha
em aberto por resposta (`medicao_resposta_pedido_envios`), o que vai relido sob a reserva e conferido com a previa. O
tipo do envio e' outro (`resposta_pedido`) porque o complemento responde sempre na conversa da planilha: com o mesmo
tipo, o proximo complemento sairia na conversa da nota. O pedido que chega na conversa da planilha continua pelo
complemento.
"""
import datetime
import hashlib
import json

from app import arquivos, auditoria, certidoes, contratos, correio, db, documentos, envio_reserva, espelhos, medicoes, tempo
from app import nome_obra
from app import respostas_orgao as ro
from app.planilha_envio import _conferir_anexos, assunto_de_resposta, sem_prefixo_de_resposta
from app.pleitos import _html
from app.protocolo import AnexosMudaram  # noqa: F401 (a rota trata a mesma recusa, com `codigo`)

TIPO_ENVIO = "resposta_pedido"
TABELA = "medicao_resposta_pedido_envios"
ACAO = "medicao.resposta_pedido_envio"
CORPO = "{saudacao}\n\nEm atenção à solicitação, encaminho {lista_anexos}.\n\nAtenciosamente,"
PASTA = "respostas"

_NAO_REDIRECIONADO = correio.NAO_REDIRECIONADO


def _resposta(conn, medicao_id: int, resposta_id: int):
    return ro._pedido_desta_medicao(conn, medicao_id, resposta_id)


def recusa(conn, medicao_id: int, resposta_id: int) -> str | None:
    """Por que a resposta com documento nao sai pelo sistema (None: sai). LookupError: a resposta nao e' desta
    medicao."""
    r = _resposta(conn, medicao_id, resposta_id)
    if r["classificacao"] != "pediu_documento":
        return "Só o pedido de documento se responde pelo sistema"
    if r["envio_tipo"] not in ro.CONVERSA_DA_NOTA:
        return "O pedido na conversa da planilha/carta sai pelo complemento, no passo Planilha e carta"
    if not ro.pedido_aberto(conn, medicao_id, resposta_id):
        return "Este pedido já foi atendido"
    if _ultimo_envio(conn, r["conversa_id"]) is None:
        return "O e-mail da nota não tem conversa registrada: responda pelo Outlook"
    return None


def _ultimo_envio(conn, conversa_id: str | None):
    """O e-mail do sistema mais recente na conversa: a resposta vai a ele e aos destinatarios dele."""
    if not conversa_id:
        return None
    return conn.execute(f"SELECT v.id, v.para, v.copia, v.assunto, v.enviado_em, v.conversa_id FROM envios v "
                        f"WHERE v.conversa_id=? AND {_NAO_REDIRECIONADO} ORDER BY v.id DESC LIMIT 1",
                        (conversa_id,)).fetchone()


# --- documentos da obra --------------------------------------------------------------------------------------------

def _contrato(conn, medicao_id: int) -> dict:
    return dict(conn.execute("SELECT c.* FROM contratos c JOIN medicoes m ON m.contrato_id=c.id WHERE m.id=?",
                             (medicao_id,)).fetchone())


def _dona_da_regularidade(conn, c: dict) -> int | None:
    ent = contratos.entidade_de(c)
    propria = conn.execute("SELECT regularidade_propria FROM entidades WHERE id=?", (ent,)).fetchone()
    if propria and propria[0]:
        return ent
    lotufo = conn.execute("SELECT id FROM entidades WHERE papel='lotufo' ORDER BY id LIMIT 1").fetchone()
    return lotufo[0] if lotufo else None


def documentos_da_obra(conn, medicao_id: int, hoje: datetime.date | None = None) -> list[dict]:
    """O que a obra ja' tem e pode ir na resposta: o comprovante do CNO, as certidoes vigentes hoje de cada empresa da
    obra (a do contrato e, em consorcio, as consorciadas) e a regularidade mensal mais recente. Cada um com a `chave`
    que a tela devolve na escolha; so' os que tem o PDF na pasta de dados."""
    hoje = hoje or tempo.hoje_local()
    c = _contrato(conn, medicao_id)
    m = conn.execute("SELECT tipo FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    obra = nome_obra.curto(c)
    out = []

    def tem(rel: str | None) -> int | None:
        try:
            p = arquivos.caminho_seguro(rel) if rel else None
        except ValueError:
            return None
        return p.stat().st_size if p is not None and p.is_file() else None

    if (t := tem(c.get("cno_arquivo"))) is not None:
        out.append({"chave": "cno", "grupo": "Obra", "nome": f"Comprovante do CNO - {obra}.pdf", "detalhe": None,
                    "tamanho": t, "_arquivo": c["cno_arquivo"]})
    ents = documentos.exigidos(conn, c["id"], "reajuste" if m["tipo"] == "reajuste" else "medicao")["entidades"]
    tipos = [dict(r) for r in conn.execute("SELECT * FROM certidao_tipos ORDER BY id")
             if r["chave"] in documentos.TIPOS]
    for eid in ents:
        e = conn.execute("SELECT nome, nome_curto FROM entidades WHERE id=?", (eid,)).fetchone()
        empresa = (e["nome_curto"] or e["nome"]) if e else str(eid)
        for t in sorted(tipos, key=lambda x: documentos.TIPOS.index(x["chave"])):
            cert = certidoes.vigente(conn, eid, t["id"], hoje.isoformat())
            if cert is None or (tam := tem(cert.get("arquivo"))) is None:
                continue
            out.append({"chave": f"certidao:{cert['id']}", "grupo": empresa,
                        "nome": f"Certidão {documentos.ROTULO[t['chave']]} - {empresa}.pdf",
                        "detalhe": f"válida até {datetime.date.fromisoformat(cert['validade']):%d/%m/%Y}",
                        "tamanho": tam, "_arquivo": cert["arquivo"]})
    if (dona := _dona_da_regularidade(conn, c)) is not None:
        reg = documentos.regularidade_vigente(conn, dona)
        if reg is not None and (tam := tem(reg.get("arquivo"))) is not None:
            e = conn.execute("SELECT nome, nome_curto FROM entidades WHERE id=?", (dona,)).fetchone()
            empresa = (e["nome_curto"] or e["nome"]) if e else str(dona)
            ano, mes = reg["competencia"].split("-")
            out.append({"chave": f"regularidade:{reg['id']}", "grupo": empresa,
                        "nome": f"Regularidade {mes}-{ano} - {empresa}.pdf", "detalhe": f"competência {mes}/{ano}",
                        "tamanho": tam, "_arquivo": reg["arquivo"]})
    return out


def _publico(d: dict) -> dict:
    return {k: v for k, v in d.items() if not k.startswith("_")}


# --- arquivos anexados para a resposta -----------------------------------------------------------------------------

def arquivos_anexados(conn, resposta_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id, nome, arquivo, sha256, tamanho FROM medicao_resposta_pedido_arquivos "
        "WHERE resposta_id=? AND envio_id IS NULL ORDER BY id", (resposta_id,))]


def _reservada(conn, resposta_id: int) -> None:
    """Com o e-mail saindo (ou preso), o que vai nao muda."""
    r = conn.execute(f"SELECT id FROM {TABELA} WHERE resposta_id=? "
                     "AND envio_id IS NULL AND envio_reservado_em IS NOT NULL", (resposta_id,)).fetchone()
    if r is not None:
        raise envio_reserva.reservado(conn, TABELA, r["id"])


def anexar(conn, usuario_id: int, medicao_id: int, resposta_id: int, nome: str, dados: bytes, ext: str) -> dict:
    """O documento pedido, anexado para ir na resposta (fica ate' sair ou ate' "Tirar")."""
    motivo = recusa(conn, medicao_id, resposta_id)
    if motivo:
        raise ValueError(motivo)
    nome = nome[:200]
    rel, sha = arquivos.gravar_bytes(PASTA, dados, ext)
    with db.mutacao(conn):
        # O pedido pode ter sido atendido enquanto o arquivo era gravado fora da transação.
        motivo = recusa(conn, medicao_id, resposta_id)
        if motivo:
            raise ValueError(motivo)
        _reservada(conn, resposta_id)
        # A confirmação pode se perder depois do commit. A repetição devolve a mesma lista.
        if conn.execute("SELECT 1 FROM medicao_resposta_pedido_arquivos WHERE resposta_id=? AND envio_id IS NULL "
                        "AND nome=? AND sha256=?", (resposta_id, nome, sha)).fetchone():
            return situacao(conn, medicao_id, resposta_id)
        aid = conn.execute("INSERT INTO medicao_resposta_pedido_arquivos (resposta_id, nome, arquivo, sha256, tamanho, "
                           "usuario_id) VALUES (?,?,?,?,?,?)",
                           (resposta_id, nome, rel, sha, len(dados), usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.resposta_pedido_anexo", "medicao", medicao_id, None,
                            {"resposta_id": resposta_id, "arquivo_id": aid, "nome": nome, "sha256": sha})
    return situacao(conn, medicao_id, resposta_id)


def tirar(conn, usuario_id: int, medicao_id: int, resposta_id: int, arquivo_id: int) -> dict:
    _resposta(conn, medicao_id, resposta_id)
    with db.mutacao(conn):
        _reservada(conn, resposta_id)
        a = conn.execute("SELECT nome, sha256 FROM medicao_resposta_pedido_arquivos WHERE id=? AND resposta_id=? "
                         "AND envio_id IS NULL", (arquivo_id, resposta_id)).fetchone()
        if a is None:
            raise LookupError("Arquivo não encontrado")
        conn.execute("DELETE FROM medicao_resposta_pedido_arquivos WHERE id=?", (arquivo_id,))
        auditoria.registrar(conn, usuario_id, "medicao.resposta_pedido_anexo_tirado", "medicao", medicao_id,
                            {"resposta_id": resposta_id, "arquivo_id": arquivo_id, "nome": a["nome"],
                             "sha256": a["sha256"]}, None)
    return situacao(conn, medicao_id, resposta_id)


def situacao(conn, medicao_id: int, resposta_id: int, hoje: datetime.date | None = None) -> dict:
    """O que a janela mostra antes de montar o e-mail: a recusa (se houver), os arquivos anexados e os documentos da
    obra para escolher."""
    motivo = recusa(conn, medicao_id, resposta_id)
    r = conn.execute(f"SELECT id FROM {TABELA} WHERE resposta_id=? AND envio_id IS NULL "
                     "AND envio_reservado_em IS NOT NULL", (resposta_id,)).fetchone()
    return {"recusa": motivo, "reserva": envio_reserva.leitura(conn, TABELA, r["id"]) if r else None,
            "arquivos": [{k: a[k] for k in ("id", "nome", "tamanho")} for a in arquivos_anexados(conn, resposta_id)],
            "documentos_da_obra": [_publico(d) for d in documentos_da_obra(conn, medicao_id, hoje)]}


# --- previa e envio ------------------------------------------------------------------------------------------------

def _anexos(conn, medicao_id: int, resposta_id: int, escolhidos: list[str],
            hoje: datetime.date | None) -> list[tuple[str, bytes, str]]:
    """(nome, bytes, origem): os arquivos anexados, na ordem, e os documentos da obra escolhidos, na ordem da lista."""
    obra = {d["chave"]: d for d in documentos_da_obra(conn, medicao_id, hoje)}
    if desconhecidos := [k for k in escolhidos if k not in obra]:
        raise ValueError(f"Documento da obra indisponível: {', '.join(desconhecidos)}. Abra a janela de novo")
    out = [(a["nome"], arquivos.caminho_seguro(a["arquivo"]).read_bytes(), "anexado")
           for a in arquivos_anexados(conn, resposta_id)]
    out += [(obra[k]["nome"], arquivos.caminho_seguro(obra[k]["_arquivo"]).read_bytes(), "obra")
            for k in dict.fromkeys(escolhidos) if k in obra]
    if not out:
        raise ValueError("Anexe o documento pedido ou escolha um dos documentos da obra")
    return out


def _lista_anexos(anexos: list[tuple[str, bytes, str]]) -> str:
    nomes = [n.rsplit(".", 1)[0] for n, _, _ in anexos]
    if len(nomes) == 1:
        return f"o documento {nomes[0]}"
    return "os documentos " + ", ".join(nomes[:-1]) + " e " + nomes[-1]


def previa(conn, medicao_id: int, resposta_id: int, escolhidos: list[str], remetente: str | None = None,
           hoje: datetime.date | None = None) -> dict:
    """O e-mail da resposta: em resposta ao ultimo e-mail do sistema na conversa, para os destinatarios dele e quem
    pediu (no Para, se nao estava), com os documentos. A pessoa confere e pode editar antes de enviar."""
    motivo = recusa(conn, medicao_id, resposta_id)
    if motivo:
        raise ValueError(motivo)
    r = _resposta(conn, medicao_id, resposta_id)
    ultimo = _ultimo_envio(conn, r["conversa_id"])
    anexos = _anexos(conn, medicao_id, resposta_id, escolhidos, hoje)
    para, copia = [str(x) for x in json.loads(ultimo["para"] or "[]")], [str(x) for x in json.loads(ultimo["copia"] or "[]")]
    if r["remetente"] and r["remetente"].lower() not in {x.lower() for x in para + copia}:
        para.append(r["remetente"].lower())
    if remetente:
        fora = {remetente.lower()} | correio.contas_do_usuario(conn, remetente)
        para = [x for x in para if x.lower() not in fora]
        copia = [x for x in copia if x.lower() not in fora]
    total = sum(len(b) for _, b, _ in anexos)
    pend = []
    if total > correio.MAX_TOTAL:
        pend.append({"codigo": "tamanho", "mensagem": f"Anexos somam {total // (1024 * 1024)} MB, acima do limite "
                                                      f"do e-mail ({correio.MAX_TOTAL // (1024 * 1024)} MB)"})
    corpo = CORPO.format(saudacao=espelhos.saudacao(), lista_anexos=_lista_anexos(anexos))
    return {"medicao_id": medicao_id, "resposta_id": resposta_id, "para": para, "copia": copia,
            "assunto": assunto_de_resposta(sem_prefixo_de_resposta(ultimo["assunto"])), "corpo": corpo,
            "anexos": [{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest(), "origem": o}
                       for n, b, o in anexos], "total": total, "limite": correio.MAX_TOTAL, "pendencias": pend,
            "resposta": {"assunto": ultimo["assunto"], "enviado_em": tempo.iso_utc(ultimo["enviado_em"])}}


def enviar(conn, usuario: dict, medicao_id: int, resposta_id: int, escolhidos: list[str], para: list[str],
           copia: list[str], assunto: str, corpo: str, anexos_previa: list[dict], cco: list[str] | None = None,
           hoje: datetime.date | None = None) -> dict:
    """Envia a resposta na conversa da nota. Reserva antes do e-mail (uma linha em aberto por resposta: dois cliques
    disputam a mesma); o que vai e' relido sob a reserva e conferido com a previa. -> {envio_id, na_conversa}."""
    pv = previa(conn, medicao_id, resposta_id, escolhidos, hoje=hoje)
    para = [x.strip() for x in para if x.strip()]
    if not para:
        raise ValueError("Informe ao menos um destinatário")
    if pv["total"] > correio.MAX_TOTAL:
        raise ValueError("Anexos acima do limite do e-mail")
    _conferir_anexos(anexos_previa, pv["anexos"])
    with db.mutacao(conn):
        conn.execute(f"INSERT INTO {TABELA} (resposta_id, medicao_id) SELECT ?, ? WHERE NOT EXISTS "
                     f"(SELECT 1 FROM {TABELA} WHERE resposta_id=? AND envio_id IS NULL)",
                     (resposta_id, medicao_id, resposta_id))
        linha = conn.execute(f"SELECT id FROM {TABELA} WHERE resposta_id=? AND envio_id IS NULL",
                             (resposta_id,)).fetchone()
        envio_reserva.reservar(conn, TABELA, linha["id"], usuario["id"], None)
    rid = linha["id"]
    try:
        motivo = recusa(conn, medicao_id, resposta_id)        # relido sob a reserva: outro envio fechou o pedido
        if motivo:
            raise ValueError(motivo)
        enviados = arquivos_anexados(conn, resposta_id)
        anexos = _anexos(conn, medicao_id, resposta_id, escolhidos, hoje)
        _conferir_anexos([{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest()} for n, b, _ in anexos],
                         pv["anexos"])
        r = _resposta(conn, medicao_id, resposta_id)
        ultimo = _ultimo_envio(conn, r["conversa_id"])
        falha = {"chave": f"resposta_pedido:{resposta_id}", "medicao_id": medicao_id, "objeto_id": resposta_id}
        marca = {"documentos": [n for n, _, _ in anexos], "arquivos": [a["id"] for a in enviados]}
        envio_id = correio.enviar_e_registrar(conn, usuario, TIPO_ENVIO, para, [x.strip() for x in copia if x.strip()],
                                              assunto, _html(corpo), [(n, b) for n, b, _ in anexos], cco=cco,
                                              falha=falha, conversa=ultimo["conversa_id"], reserva=(TABELA, [rid]),
                                              marca=marca)
    except correio.EnvioNaoRegistrado:
        raise                                       # o e-mail saiu: a reserva fica e segura a repeticao
    except Exception:
        envio_reserva.liberar_com_retentativa(conn, TABELA, rid)
        raise
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_enviado(conn, usuario["id"], envio_id, [rid], marca)
    from app import planilha_envio
    return {"envio_id": envio_id, "na_conversa": bool(planilha_envio.na_conversa(conn, envio_id))}


def marcar_enviado(conn, usuario_id: int, envio_id: int, ids: list[int], marca: dict) -> None:
    """A marca final da resposta ao pedido, dentro da mutacao de quem chama (como `protocolo.marcar_enviado`)."""
    from app import planilha_envio
    for rid in ids:
        linha = conn.execute(f"SELECT resposta_id, medicao_id FROM {TABELA} WHERE id=?", (rid,)).fetchone()
        resposta_id, medicao_id = linha["resposta_id"], linha["medicao_id"]
        envio_reserva.liberar(conn, TABELA, rid)
        conn.execute(f"UPDATE {TABELA} SET envio_id=? WHERE id=?", (envio_id, rid))
        # as medicoes do e-mail da nota (medicao e reajuste juntos): o envio fecha o pedido em todas
        abertas = [x for x in ro._medicoes_da_resposta(conn, resposta_id) if conn.execute(
            "SELECT 1 FROM medicoes WHERE id=? AND estado NOT IN (?,?,?)", (x, *ro.ESTADOS_FECHADOS)).fetchone()]
        for x in abertas or [medicao_id]:
            conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (envio_id, x))
        if marca["arquivos"]:
            conn.execute(f"UPDATE medicao_resposta_pedido_arquivos SET envio_id=? WHERE id IN "
                         f"({','.join('?' * len(marca['arquivos']))})", (envio_id, *marca["arquivos"]))
        auditoria.registrar(conn, usuario_id, ACAO, "medicao", medicao_id, None,
                            {"envio_id": envio_id, "resposta_id": resposta_id, "medicoes": abertas or [medicao_id],
                             "documentos": marca["documentos"],
                             "na_conversa": bool(planilha_envio.na_conversa(conn, envio_id))})


def encerrar(conn, usuario_id: int, rid: int) -> dict:
    """A resposta que a pessoa achou nos Enviados (`envio_reserva.liberar_manual`): o pedido fecha como no "Respondi por
    fora", no dia em que o envio comecou."""
    r = conn.execute(f"SELECT resposta_id, medicao_id, envio_reservado_em FROM {TABELA} WHERE id=?", (rid,)).fetchone()
    if ro.pedido_aberto(conn, r["medicao_id"], r["resposta_id"]):
        dia = tempo.para_local(datetime.datetime.fromisoformat(r["envio_reservado_em"])).date()
        ro.respondi_por_fora(conn, usuario_id, r["medicao_id"], r["resposta_id"], dia.isoformat())
    return {"resposta_id": r["resposta_id"]}


def eventos(conn, medicao_ids: list[int], out: dict) -> None:
    """Linha do tempo: a resposta ao pedido enviada pelo sistema, em cada medicao do e-mail, na hora do e-mail."""
    lote = set(medicao_ids)
    for r in conn.execute("SELECT a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                          "WHERE a.entidade='medicao' AND a.acao=? ORDER BY a.id", (ACAO,)):
        d = medicoes._json_dict(r["depois"]) or {}
        alvo = [int(x) for x in d.get("medicoes") or [] if int(x) in lote]
        if not alvo:
            continue
        e = conn.execute("SELECT enviado_em FROM envios WHERE id=?", (d.get("envio_id"),)).fetchone()
        if e is None:
            continue
        dia = tempo.para_local(datetime.datetime.fromisoformat(e["enviado_em"])).date()
        docs = ", ".join(d.get("documentos") or [])
        onde = "na mesma conversa" if d.get("na_conversa") else "em e-mail novo"
        texto = f"Resposta ao pedido do órgão enviada {onde} em {dia:%d/%m/%Y}" + (f" ({docs})" if docs else "")
        for mid in alvo:
            out[mid].append({"data": tempo.iso_utc(e["enviado_em"]),
                             "texto": f"{texto} por {r['nome']}" if r["nome"] else texto})

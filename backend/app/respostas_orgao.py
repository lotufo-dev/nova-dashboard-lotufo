"""Respostas do orgao lidas da conversa da planilha/carta enviada (issue #644, regra decidida em 10/11/2026).

O sistema le SO' a conversa que ele mesmo enviou. Aqui se decide QUAIS conversas: as dos envios da planilha/carta
(`medicao_planilha_envios`) feitos pela propria pessoa logada, com a conversa gravada (`envios.conversa_id`), de
medicoes ainda abertas. A leitura usa a conta Microsoft dela (`correio.cliente`) e so' acontece quando a tela dela
chama (ao entrar e a cada 5 minutos): nao ha' job, nao ha' conta de servico e nada e' lido para quem nao envia.
Como o Graph e' consultado mora em `correio.py` (`consulta_da_conversa`).

Cada mensagem da conversa que nao e' de quem enviou vira uma linha em `medicao_respostas_orgao`: remetente, data e
hora, assunto, trecho inicial (ate' 500 caracteres) e nomes dos anexos. O corpo inteiro nao e' gravado; dos anexos,
so' a planilha .xlsx (#954, decisao do dono em 06/12/2026): ela vai para `medicao_resposta_planilhas` e, quando o
leitor (`leitor_planilha`) acha nela o total da medicao, vira a proxima versao sozinha (`medicao_planilhas.usar_recebida`).
"""
import json
import logging

from app import nome_obra
from app import arquivos, auditoria, correio, db, graph, leitor_planilha, medicao_planilhas, siga

log = logging.getLogger("app.respostas_orgao")

TRECHO_MAX = 500
ESTADOS_FECHADOS = ("recebida", "cancelada", "desistida")
_CAMPOS = ("id, medicao_id, envio_id, remetente, remetente_nome, recebida_em, assunto, trecho, anexos, criado_em, "
           "siga_processo_id")


def _linha(r) -> dict:
    d = dict(r)
    try:
        d["anexos"] = [str(x) for x in json.loads(d["anexos"] or "[]")]
    except ValueError:
        d["anexos"] = []
    return d


TETO_PLANILHA = correio.MAX_TOTAL      # o mesmo da planilha anexada a' mao (api_medicoes.TETO_PLANILHA)


def _planilhas(conn, medicao_id: int) -> dict[int, list[dict]]:
    """As planilhas .xlsx guardadas das respostas da medicao, por resposta: a versao que viraram, ou por que nao
    viraram (`motivo` do leitor) e se ainda podem virar (`recusa` None)."""
    por_resposta: dict[int, list[dict]] = {}
    for r in conn.execute("SELECT rp.*, p.versao FROM medicao_resposta_planilhas rp LEFT JOIN medicao_planilhas p "
                          "ON p.id=rp.planilha_id WHERE rp.medicao_id=? ORDER BY rp.id", (medicao_id,)):
        a = dict(r)
        recusa = None if a["versao"] else medicao_planilhas.recusa_da_recebida(conn, medicao_id, a)
        por_resposta.setdefault(a["resposta_id"], []).append({
            "id": a["id"], "nome": a["nome"], "tamanho": a["tamanho"], "versao": a["versao"],
            "baixada": a["arquivo"] is not None,
            "valor_lido_centavos": a["valor_lido_centavos"], "motivo": a["motivo"], "recusa": recusa})
    return por_resposta


def da_medicao(conn, medicao_id: int) -> list[dict]:
    """As respostas registradas da medicao, da mais nova para a mais antiga, com as planilhas .xlsx guardadas (#954)."""
    planilhas = _planilhas(conn, medicao_id)
    return [{**_linha(r), "planilhas": planilhas.get(r["id"], [])} for r in conn.execute(
        f"SELECT {_CAMPOS} FROM medicao_respostas_orgao WHERE medicao_id=? ORDER BY recebida_em DESC, id DESC",
        (medicao_id,))]


def planilha(conn, medicao_id: int, anexo_id: int) -> dict | None:
    """A planilha guardada de uma resposta, so' se for da medicao pedida (para baixar: o caminho nunca sai)."""
    r = conn.execute("SELECT nome, arquivo FROM medicao_resposta_planilhas WHERE id=? AND medicao_id=? "
                     "AND arquivo IS NOT NULL", (anexo_id, medicao_id)).fetchone()
    return dict(r) if r else None


def _ler_planilhas(c, msg: dict, numero: int) -> list[dict]:
    """Baixa as .xlsx da mensagem (fora da transacao) e le o total da medicao `numero` em cada uma. Grava o arquivo
    pelo hash; a linha so' entra junto com a resposta. A que nao se baixa (grande demais, anexo recusado) ou nao se
    grava fica so' com o nome e o motivo: a resposta entra de qualquer jeito (segunda revisao da #954)."""
    saida, vistos = [], set()
    for nome, dados, falha in c.planilhas_da_mensagem(msg, TETO_PLANILHA):
        if dados is not None:
            try:
                rel, sha = arquivos.gravar_bytes("planilhas", dados, "xlsx")
            except OSError:
                log.exception("planilha %s da resposta nao foi gravada", nome)
                dados, falha = None, "a planilha não pôde ser guardada"
        if dados is None:
            saida.append({"nome": nome[:200], "arquivo": None, "sha256": None, "tamanho": 0,
                          "valor_lido_centavos": None, "motivo": falha})
            continue
        if sha in vistos:
            continue
        vistos.add(sha)
        try:
            lido = leitor_planilha.ler_arquivos([(nome, dados)], numero)["medicao"]
            valor, motivo = lido["valor_centavos"], lido["motivo"]
        except Exception as e:      # o leitor nunca derruba a leitura das respostas: fica sem valor, com o motivo
            log.exception("leitor da planilha %s da resposta", nome)
            valor, motivo = None, f"a planilha não pôde ser lida ({e.__class__.__name__})"
        saida.append({"nome": nome[:200], "arquivo": rel, "sha256": sha, "tamanho": len(dados),
                      "valor_lido_centavos": valor, "motivo": None if valor is not None else (motivo or "")[:500]})
    return saida


def _versao_sozinha(conn, medicao_id: int, ids: list[int], de_fora: bool) -> dict | None:
    """A planilha lida vira a proxima versao sozinha (#954); devolve a versao criada. Duas planilhas lidas na mesma
    resposta: nenhuma vira (a pessoa escolhe pelo botao). Remetente do mesmo dominio de quem enviou (`de_fora`
    False: um colega que respondeu so' para quem enviou) tambem nao: a planilha dele nao e' a do orgao, e a
    versao recebida conta como entregue (segunda revisao). A recusa (fora do estado, revisao pendente, igual a uma
    versao) so' fica registrada no log; a planilha fica na resposta com o botao."""
    lidas = [i for i in ids if conn.execute("SELECT valor_lido_centavos FROM medicao_resposta_planilhas WHERE id=?",
                                            (i,)).fetchone()[0] is not None]
    if len(lidas) != 1 or not de_fora:
        return None
    try:
        return medicao_planilhas.usar_recebida(conn, None, medicao_id, lidas[0])
    except (ValueError, LookupError) as e:
        log.info("planilha %s da resposta nao virou versao da medicao %s: %s", lidas[0], medicao_id, e)
        return None


def _dominio(email: str) -> str:
    return (email or "").lower().rpartition("@")[2]


def nao_vistas(conn, usuario_id: int) -> list[dict]:
    """Issue #654: as respostas que quem ENVIOU ainda nao viu, uma linha por medicao (duas respostas da mesma medicao
    sao um aviso so'), da resposta mais nova para a mais antiga. `ate` e' a ultima resposta da linha: a tela devolve
    esse numero ao marcar, e a resposta que chegar depois continua avisando. Envio de outra pessoa nao entra."""
    from app import medicoes
    saida = []
    for r in conn.execute(
            f"SELECT r.medicao_id, m.contrato_id, m.numero, m.tipo, {nome_obra.COLUNAS}, c.orgao AS orgao_texto, "
            "o.familia, o.chave, o.nome, COUNT(*) AS respostas, MAX(r.id) AS ate, MAX(r.recebida_em) AS recebida_em "
            "FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id JOIN medicoes m ON m.id=r.medicao_id "
            "JOIN contratos c ON c.id=m.contrato_id LEFT JOIN orgaos o ON o.id=c.orgao_id "
            "WHERE e.usuario_id=? AND r.vista_em IS NULL GROUP BY r.medicao_id "
            "ORDER BY MAX(r.recebida_em) DESC, MAX(r.id) DESC", (usuario_id,)):
        orgao, _ = medicoes.contratante(r["familia"], r["chave"], r["nome"], r["orgao_texto"])
        saida.append({"medicao_id": r["medicao_id"], "contrato_id": r["contrato_id"], "orgao": orgao,
                      **nome_obra.campos(r), "numero": r["numero"], "tipo": r["tipo"], "respostas": r["respostas"],
                      "ate": r["ate"], "recebida_em": r["recebida_em"]})
    return saida


def marcar_vistas(conn, usuario_id: int, medicao_id: int, ate: int) -> int:
    """Marca como vistas as respostas da medicao (ate' a de numero `ate`) dos envios da PROPRIA pessoa; devolve
    quantas marcou. A resposta continua na pagina da medicao; so' o aviso flutuante deixa de aparecer."""
    with db.mutacao(conn):
        return conn.execute(
            "UPDATE medicao_respostas_orgao SET vista_em=datetime('now') WHERE medicao_id=? AND id<=? "
            "AND vista_em IS NULL AND envio_id IN (SELECT id FROM envios WHERE usuario_id=?)",
            (medicao_id, ate, usuario_id)).rowcount


def conversas_a_ler(conn, usuario_id: int) -> list[dict]:
    """Os envios cuja conversa a pessoa logada pode ler: os DELA, da planilha/carta, com conversa gravada, de medicao
    que nao foi recebida, cancelada nem desistida."""
    marcas = ",".join("?" * len(ESTADOS_FECHADOS))
    # #954: o complemento sai na mesma conversa; quem o enviou (outra pessoa) le a conversa pela propria caixa
    return [dict(r) for r in conn.execute(
        "SELECT envio_id, conversa_id, remetente, medicao_id, m.numero FROM ("
        "SELECT e.id AS envio_id, e.conversa_id, e.remetente, pe.medicao_id, e.usuario_id FROM medicao_planilha_envios pe "
        "JOIN envios e ON e.id=pe.envio_id UNION ALL "
        "SELECT e.id, e.conversa_id, e.remetente, ce.medicao_id, e.usuario_id FROM medicao_complemento_envios ce "
        "JOIN envios e ON e.id=ce.envio_id) x JOIN medicoes m ON m.id=x.medicao_id "
        "WHERE x.usuario_id=? AND x.conversa_id IS NOT NULL AND x.conversa_id<>'' "
        f"AND m.estado NOT IN ({marcas}) ORDER BY x.envio_id", (usuario_id, *ESTADOS_FECHADOS))]


def _pode_ler(usuario_id: int) -> bool:
    cfg = correio.configuracao()
    return bool(cfg["simulador"]) or bool(cfg["client_id"] and correio.conectado(usuario_id))


def _protocolo_siga(conn, medicao_id: int, texto: str) -> int | None:
    """Issue #667: o link de acompanhamento do SIGA no corpo da resposta cria (ou liga) o processo da medicao, pelo
    caminho do link colado no passo de analise (`siga.acompanhar_link_da_medicao`, sem usuario: ninguem colou). -> id
    do processo, ou None quando a resposta nao e' o protocolo: sem link valido, codigo ligado a outra medicao, ou a
    medicao ja' tem OUTRO processo com codigo (o que foi gravado antes nao e' trocado por um e-mail: a resposta que
    cita um texto antigo traria o link antigo de volta). Nunca levanta: a resposta entra de qualquer jeito."""
    try:
        link = siga.link_no_texto(texto)
        if not link:
            return None
        codigo = siga.extrair_codigo(link)
        if conn.execute("SELECT 1 FROM siga_processos WHERE medicao_id=? AND protocolo_id IS NULL "
                        "AND codigo IS NOT NULL AND codigo<>?", (medicao_id, codigo)).fetchone():
            return None
        return siga.acompanhar_link_da_medicao(conn, None, medicao_id, link)
    except (ValueError, LookupError) as e:
        log.info("link do SIGA na resposta da medicao %s nao virou processo: %s", medicao_id, e)
        return None


def ler(conn, usuario: dict) -> list[dict]:
    """Le as conversas de `conversas_a_ler` e registra as respostas novas; devolve as registradas agora. Sem conta
    Microsoft conectada, sem envio a ler ou com o Graph fora do ar: lista vazia, sem erro (a tela chama sozinha)."""
    if not _pode_ler(usuario["id"]):
        return []
    envios = conversas_a_ler(conn, usuario["id"])
    if not envios:
        return []
    try:
        c = correio.cliente(usuario["id"], usuario.get("email", ""))
    except graph.ErroGraph as e:
        log.info("leitura das respostas indisponivel para o usuario %s: %s", usuario["id"], e)
        return []
    proprias = {(usuario.get("email") or "").lower()} | correio.contas_do_usuario(conn, usuario.get("email") or "")
    novas = []
    lidas: set[str] = set()
    for envio in envios:
        # #954: a revisao e o complemento saem na mesma conversa; ela e' lida uma vez so', pelo primeiro envio
        if envio["conversa_id"] in lidas:
            continue
        lidas.add(envio["conversa_id"])
        try:
            mensagens = c.mensagens_da_conversa(envio["conversa_id"])
        except (graph.ErroGraph, ValueError) as e:
            log.info("conversa do envio %s nao foi lida: %s", envio["envio_id"], e)
            if isinstance(e, graph.ErroGraph) and e.status is None:
                break       # sem resposta do Graph (rede, token): nao insiste nas outras conversas; a tela chama de novo
            continue
        # #954: quem mandou a revisao ou o complemento na mesma conversa (outra pessoa da empresa) nao e' o orgao
        do_sistema = {(r[0] or "").lower() for r in conn.execute(
            "SELECT DISTINCT remetente FROM envios WHERE conversa_id=?", (envio["conversa_id"],))}
        for msg in mensagens:
            de = msg["de"]
            if (not msg["id"] or not de or not msg["recebida_em"] or de in proprias
                    or de == (envio["remetente"] or "").lower() or de in do_sistema):
                continue
            if conn.execute("SELECT 1 FROM medicao_respostas_orgao WHERE mensagem_id=?", (msg["id"],)).fetchone():
                continue
            try:
                anexos = c.anexos_da_mensagem(msg)
            except (graph.ErroGraph, ValueError) as e:      # fica para a proxima leitura, com os nomes
                log.info("anexos da resposta do envio %s nao foram lidos: %s", envio["envio_id"], e)
                continue
            planilhas = _ler_planilhas(c, msg, envio["numero"])
            trecho = " ".join(msg["texto"].split())[:TRECHO_MAX]
            with db.mutacao(conn):
                cur = conn.execute(
                    "INSERT OR IGNORE INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, "
                    "remetente_nome, recebida_em, assunto, trecho, anexos, lida_por) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (envio["medicao_id"], envio["envio_id"], msg["id"], de, msg["nome"], msg["recebida_em"],
                     msg["assunto"][:300], trecho, json.dumps(anexos, ensure_ascii=False), usuario["id"]))
                if not cur.rowcount:        # outra leitura registrou no meio: a mesma mensagem nao entra duas vezes
                    continue
                auditoria.registrar(conn, usuario["id"], "medicao.resposta_orgao", "medicao", envio["medicao_id"],
                                    None, {"resposta_id": cur.lastrowid, "envio_id": envio["envio_id"],
                                           "mensagem_id": msg["id"], "remetente": de,
                                           "recebida_em": msg["recebida_em"], "assunto": msg["assunto"][:300],
                                           "anexos": anexos})
                rid = cur.lastrowid
                ids = [conn.execute(
                    "INSERT INTO medicao_resposta_planilhas (resposta_id, medicao_id, nome, arquivo, sha256, tamanho, "
                    "valor_lido_centavos, motivo) VALUES (?,?,?,?,?,?,?,?)",
                    (rid, envio["medicao_id"], p["nome"], p["arquivo"], p["sha256"], p["tamanho"],
                     p["valor_lido_centavos"], p["motivo"])).lastrowid for p in planilhas]
                # issue #667: o link e' procurado no corpo INTEIRO (pode vir depois do trecho), que nao e' gravado.
                # So' a primeira resposta com o processo leva a marca (a que cita o mesmo link depois, nao)
                pid = _protocolo_siga(conn, envio["medicao_id"], msg["texto"])
                if pid is not None and not conn.execute(
                        "SELECT 1 FROM medicao_respostas_orgao WHERE medicao_id=? AND siga_processo_id=?",
                        (envio["medicao_id"], pid)).fetchone():
                    conn.execute("UPDATE medicao_respostas_orgao SET siga_processo_id=? WHERE id=?", (pid, rid))
                versao = _versao_sozinha(conn, envio["medicao_id"], ids,
                                         _dominio(de) != _dominio(envio["remetente"]))
            if versao is not None:      # a leitura por grupo, como a da revisao pela tela: depois do registro
                medicao_planilhas.ler_grupos_da_recebida(conn, None, versao)
            novas.append({**_linha(conn.execute(f"SELECT {_CAMPOS} FROM medicao_respostas_orgao WHERE id=?",
                                                (rid,)).fetchone()),
                          "planilhas": _planilhas(conn, envio["medicao_id"]).get(rid, [])})
    return novas

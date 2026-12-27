"""Envio da planilha/carta ao protocolo do orgao (issue #282; spec 2026-10-20 §2.1, passo 2, "E-mail" e "O que
congela"; E3 e D11, decididas em 20/10/2026).

A operacao clica "Enviar para protocolo": o e-mail sai da conta dela (tipo `planilha`), com o oficio assinado, a
planilha zipada e as pecas que o orgao pede na medicao (`orgaos.pecas`, pela natureza), para os enderecos de
protocolo do orgao com as copias do cadastro. Reserva atomica antes do e-mail (`envio_reserva`, tabela
`medicao_planilha_envios` da migracao 053: uma linha por versao enviada). A 1a versao enviada poe a medicao em
`planilha_enviada` (data e origem `sistema`) e congela o pedido no valor DELA; revisao depois do envio e' versao
nova (`medicao_planilhas.revisar`, com motivo), enviada de novo por aqui sem mudar o pedido congelado.
Na MT-PAR, na SES e nas prefeituras nao ha' esse passo (#463, decisao de 05/11/2026): a planilha/carta e' so'
registrada, e o envio por fora continua.

Modulo proprio, ao lado de `medicao_planilhas` (registro e revisao, #281) e de `pleitos` (de onde vem o desenho do
envio). O texto do e-mail e' do cadastro (`cartas.yaml`, chave `planilha`).
"""
import datetime
import hashlib
import io
import json
import re
import zipfile

from app import (arquivos, auditoria, carta, cartas_medicao, correio, db, destinatarios, envio_reserva, espelhos, medicoes,
                 oficios, pleitos, tempo)
from app.protocolo import AnexosMudaram     # a mesma recusa (com `codigo`) do envio da nota e do protocolo
# issue #462: a mesma regra cobra (ou nao) a peca na etapa `medicao` do protocolo
from app.protocolo import PECA_NO_OFICIO, tipos_no_oficio

REAJUSTE_DESATUALIZADO = "A planilha de reajuste anexada é de outra versão: não vai no e-mail da versão {versao}"
PECA_NA_PLANILHA = "Este documento é a planilha impressa: vai no PDF da planilha"
CAMPOS_DA_PECA = ("tipo", "rotulo", "exigida", "no_oficio", "na_planilha")

TABELA = "medicao_planilha_envios"
TIPO_ENVIO = "planilha"
# issue #954 (P14): o complemento (documentos anexados depois do envio) sai num e-mail proprio, em resposta na conversa
TABELA_COMPLEMENTO = "medicao_complemento_envios"
TIPO_COMPLEMENTO = "planilha_complemento"
COMPLEMENTO = "medicao.planilha_complemento"
ASSUNTO_COMPLEMENTO = "RE: {assunto_anterior}"
_PREFIXO_RESPOSTA = re.compile(r"^\s*(?:(?:re|res|enc|fw|fwd)\s*:\s*)+", re.IGNORECASE)


def sem_prefixo_de_resposta(assunto: str) -> str:
    """"RE: RES: Protocolo 337" -> "Protocolo 337": a resposta leva um "RE:" so', como o Outlook."""
    return _PREFIXO_RESPOSTA.sub("", assunto or "").strip()


def assunto_de_resposta(assunto: str) -> str:
    """O assunto da revisao e do complemento (decisao do dono, 06/12/2026, #954): o do e-mail anterior com "RE:", para
    o Outlook e o Gmail do orgao manterem a mesma conversa (assunto trocado abre conversa nova). O "Rev02" e o oficio
    novo vao nos nomes dos anexos e no texto."""
    return f"RE: {sem_prefixo_de_resposta(assunto)}"
CORPO_COMPLEMENTO = "{saudacao}\n\nEncaminho, em complemento, {lista_anexos}.\n\nAtenciosamente,"
ESTADOS_ENVIO = ("planilha_gerada", "planilha_enviada")
# a recusa diz o orgao de verdade (#463): a MT-PAR manda o oficio com a nota, a SES manda a medicao com a nota e nas
# prefeituras a medicao vai ao fiscal da obra
SEM_ENVIO = {"mtpar": "Na MT-PAR não há envio da planilha/carta: o ofício vai com a nota",
             "ses": "Na SES-MT não há envio da planilha/carta: a medição vai com a nota",
             "prefeitura": "Nas prefeituras não há envio da planilha/carta: a medição vai ao fiscal da obra"}
FAMILIAS_SEM_ENVIO = tuple(SEM_ENVIO)
# issue #954 (P10, P25): o canal do orgao fica no cadastro (`orgaos.yaml`, chave `canal`). Por e-mail, o sistema envia;
# pelo portal, monta o pacote (cartas, planilha e documentos) para baixar, e o envio se registra por fora, com o nº do
# protocolo opcional. Sem a chave, e-mail (o que valia antes).
CANAIS = ("email", "portal")
NO_PORTAL = "Este órgão recebe pelo portal: baixe o pacote e registre o envio"
SEM_PACOTE = "Este órgão recebe por e-mail: o pacote é só do envio pelo portal"
EXTENSOES_PECA = ("pdf", "xlsx")
ROTULO_NATUREZA = {"execucao": "Medição", "projeto": "Projeto", "reajuste": "Reajuste"}
# data fixa dentro do zip: o mesmo arquivo da o mesmo zip (e o mesmo tamanho) na previa e no envio
_DATA_ZIP = (1980, 1, 1, 0, 0, 0)


# --- leitura ---------------------------------------------------------------------------------------

def _medicao(conn, medicao_id: int) -> dict:
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    return dict(m)


def _contexto(conn, m: dict) -> tuple[dict, str, dict]:
    """(contrato, familia do orgao, regras do orgao)."""
    c = dict(conn.execute("SELECT * FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone())
    if not c.get("orgao_id"):
        raise ValueError("Contrato sem órgão no cadastro: não há para quem mandar a planilha/carta")
    familia, regras, _ = pleitos._orgao(conn, c)
    return c, familia, regras


def _vigente(conn, medicao_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM medicao_planilhas WHERE medicao_id=? ORDER BY versao DESC LIMIT 1",
                     (medicao_id,)).fetchone()
    if r is None:
        return None
    # o reajuste com planilha propria acompanha o periodo corrigido na principal (`medicao_planilhas.periodos`)
    from app import medicao_planilhas
    inicio, fim = medicao_planilhas.periodos(conn, [medicao_id]).get(medicao_id, (r["periodo_inicio"], r["periodo_fim"]))
    return {**dict(r), "periodo_inicio": inicio, "periodo_fim": fim}


def _ultima_enviada(conn, m: dict) -> int:
    """A maior versao ja' enviada. Medicao em `planilha_enviada` sem envio pelo sistema (carga do historico, envio
    por fora) tem ao menos a 1a enviada: so' a revisao sai daqui, nunca a mesma planilha/carta de novo."""
    from app import medicao_planilhas
    r = conn.execute(f"SELECT MAX(p.versao) FROM {TABELA} e JOIN medicao_planilhas p ON p.id=e.planilha_id "
                     "WHERE e.medicao_id=? AND e.envio_id IS NOT NULL", (m["id"],)).fetchone()[0] or 0
    # os envios por fora tambem contam, por versao (gate Sol, PR #382): a Rev01 registrada por fora nao sai de novo
    r = max(r, medicao_planilhas._versao_enviada(conn, m["id"]))
    # #954: a versao recebida na resposta do orgao ja' esta' com ele: nao se envia de volta
    r = max(r, medicao_planilhas.versao_recebida(conn, m["id"]))
    # a que repete a enviada, no lugar da revisao registrada por engano: nao ha' o que mandar
    r = max(r, *medicao_planilhas.versoes_de_volta(conn, m["id"]), 0)
    return max(r, 1) if m["estado"] == "planilha_enviada" else r


def revisoes_a_enviar(conn, contrato_id: int | None = None) -> dict[int, str]:
    """As medicoes com a planilha/carta ja' no orgao e uma versao mais nova registrada e ainda nao enviada (a
    `revisaoPendente` da pagina da medicao), cada uma com o `criado_em` da primeira versao por enviar: o evento que
    devolveu a vez ao passo "Planilha e carta". Com `contrato_id`, so' as da obra."""
    out = {}
    for m in conn.execute("SELECT id, estado FROM medicoes m WHERE estado='planilha_enviada' AND (? IS NULL OR m.contrato_id=?) "
                          "AND EXISTS (SELECT 1 FROM medicao_planilhas p WHERE p.medicao_id=m.id AND p.versao > 1)",
                          (contrato_id, contrato_id)).fetchall():
        desde = conn.execute("SELECT criado_em FROM medicao_planilhas WHERE medicao_id=? AND versao > ? "
                             "ORDER BY versao LIMIT 1", (m["id"], _ultima_enviada(conn, dict(m)))).fetchone()
        if desde is not None:
            out[m["id"]] = desde[0]
    return out


def versoes_enviadas(conn, m: dict) -> set[int]:
    """As versoes que ja' foram ao orgao, pelo sistema ou por fora. A `planilha_enviada` do historico, sem envio
    registrado, teve ao menos a 1a. A que so' foi registrada aqui, corrigida antes de sair, nao conta."""
    from app import medicao_planilhas
    enviadas = medicao_planilhas.versoes_enviadas(conn, m["id"]) | {r[0] for r in conn.execute(
        f"SELECT p.versao FROM {TABELA} e JOIN medicao_planilhas p ON p.id=e.planilha_id "
        "WHERE e.medicao_id=? AND e.envio_id IS NOT NULL", (m["id"],))}
    return enviadas or ({1} if m["estado"] == "planilha_enviada" else set())


def canal(regras: dict) -> str:
    return "portal" if regras.get("canal") == "portal" else "email"


def _recusa(conn, m: dict, pacote: bool = False) -> str | None:
    """Por que esta medicao nao envia a planilha/carta agora (None: envia). A ordem e' a do que a tela explica.
    `pacote` (#954): a mesma pergunta para o pacote do portal, que se baixa de novo depois do envio registrado."""
    try:
        _, familia, regras = _contexto(conn, m)
    except ValueError as e:
        return str(e)
    if familia in FAMILIAS_SEM_ENVIO:
        return SEM_ENVIO[familia]
    if (canal(regras) == "portal") != pacote:
        return SEM_PACOTE if pacote else NO_PORTAL
    nome = medicoes.nome_medicao(m["numero"], m["tipo"])
    if m["estado"] not in ESTADOS_ENVIO:
        if m["estado"] == "prevista":
            return f"{nome} ainda não tem planilha/carta registrada"
        return (f"{nome} está {medicoes.rotulo_estado(m['estado'])}: a planilha/carta só se envia antes do boletim "
                "do órgão")
    v = _vigente(conn, m["id"])
    if v is None:
        return f"{nome} não tem planilha/carta registrada"
    if not pacote and v["versao"] <= _ultima_enviada(conn, m):
        return f"A versão {v['versao']} da planilha/carta já foi enviada: para enviar de novo, registre uma revisão"
    # issue #953: a carta vem da montagem no passo (contrato com texto), da carta pronta anexada no passo ou da versao;
    # sem nenhuma, o e-mail nao sai
    return cartas_medicao.do_envio(conn, m, v)["recusa"]


def limite_do_email(conn, contrato_id: int) -> int | None:
    """Quantos bytes de anexo o e-mail da planilha/carta leva nesta obra; None onde ela nao sai por e-mail (o orgao pelo
    portal, a obra sem este passo). A Nova medicao avisa ao anexar, antes de a carta ser assinada."""
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None or not c["orgao_id"] or carta_opcional(conn, contrato_id):
        return None
    return None if canal(pleitos._orgao(conn, dict(c))[1]) == "portal" else correio.MAX_TOTAL


def _passou_do_email(total: int, saida: str) -> str:
    mb = 1024 * 1024
    return (f"Os anexos somam {total / mb:.1f}".replace(".", ",") + f" MB, e o e-mail leva até {correio.MAX_TOTAL // mb} MB: "
            f"{saida}")


def carta_opcional(conn, contrato_id: int) -> bool:
    """Issue #953 (Q8, decisao do dono de 06/12/2026): na obra cuja medicao nao tem o passo "Planilha e carta" (MT-PAR,
    SES, prefeituras, ou o passo tirado em `passos_medicao`) a carta e' a da nota e so' existe depois dela: o registro
    da planilha nao a pede. A mesma regra que mostra na tela o cartao "Registrar planilha" (`passos_medicao` da obra)."""
    r = conn.execute("SELECT o.familia FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                     (contrato_id,)).fetchone()
    if r is None:
        return False
    if r["familia"] in FAMILIAS_SEM_ENVIO:
        return True
    lista = medicoes.passos_do_cadastro(conn).get(contrato_id)
    return bool(lista) and 1 not in lista


def _falha_entrega(conn, mid: int) -> dict:
    """O endereco devolvido (`falha_entrega`), se o motivo foi ele estar errado (`falha_endereco`) e se o aviso prova que ele
    existe (`endereco_existe`), apenas enquanto faltar reenviar a medicao."""
    r = conn.execute(
        "SELECT d.destinatario, d.codigo FROM medicao_planilha_devolucoes d "
        "JOIN medicao_planilhas p ON p.id=d.planilha_id JOIN medicoes m ON m.id=p.medicao_id "
        "WHERE m.id=? AND m.estado='planilha_gerada' ORDER BY d.envio_id DESC LIMIT 1", (mid,)).fetchone()
    return {"falha_entrega": r["destinatario"] if r else None,
            "falha_endereco": bool(r and destinatarios.endereco_errado(r["codigo"])),
            "endereco_existe": bool(r and destinatarios.endereco_existe(r["codigo"]))}


def a_reenviar(conn) -> set[int]:
    return {r[0] for r in conn.execute(
        "SELECT DISTINCT m.id FROM medicao_planilha_devolucoes d JOIN medicao_planilhas p ON p.id=d.planilha_id "
        "JOIN medicoes m ON m.id=p.medicao_id WHERE m.estado='planilha_gerada'")}


def _voltou_o_envio(conn, conversa_id: str, envio, assunto: str | None) -> bool:
    """A devolucao e' do proprio envio, e nao de uma cobranca ou de um encaminhamento posterior na mesma conversa (a
    distincao de `respostas_orgao._devolucoes_da_nota`). O aviso que nao repete o assunto nao diz qual voltou: com mensagem de
    quem enviou, pelo Outlook, no meio, fica como aviso e o envio nao se desfaz."""
    from app import respostas_orgao
    if not respostas_orgao._devolucoes_da_nota([(envio["voltou_em"], assunto, None)], [], envio, json.loads(envio["para"])):
        return False
    return bool(respostas_orgao._ASSUNTO_DEVOLVIDO.match(assunto or "")) or conn.execute(
        f"SELECT 1 FROM medicao_mensagens_proprias p WHERE p.conversa_id=? AND p.remetente=? AND {respostas_orgao._DE_FORA_DO_SISTEMA} "
        "AND julianday(p.enviada_em) BETWEEN ? AND ?",
        (conversa_id, envio["remetente"].lower(), envio["enviado"], envio["voltou_em"])).fetchone() is None


def registrar_devolucao(conn, usuario_id, envio, msg, resposta_id, mensagens) -> bool:
    """Dentro da gravacao da resposta. So o envio inicial ao unico destinatario,
    com devolucao definitiva do endereco na propria conversa, volta ao primeiro passo.
    Nunca extrair um endereco novo da mensagem nem disparar outra tentativa."""
    if envio["envio_tipo"] != TIPO_ENVIO:
        return False
    de = msg["de"].strip().lower()
    local, _, dominio = de.partition("@")
    if local not in {"postmaster", "mailer-daemon"} or not dominio:
        return False
    if not correio.assunto_de_nao_entrega(msg["assunto"]):
        return False
    # So o diagnostico atual importa. Um erro permanente citado na mensagem
    # original nao transforma um atraso ou uma falha temporaria em devolucao.
    texto = re.split(r"(?im)^[ \t]*(?:>|\-+\s*(?:original message|mensagem original)|"
                     r"(?:from|de|original message headers|cabeçalhos de mensagem originais):)",
                     msg["texto"] or "", maxsplit=1)[0]
    codigo = None
    acoes = re.findall(r"(?im)^[ \t]*action:[ \t]*(\S+)", texto)
    status = re.findall(r"(?im)^[ \t]*status:[ \t]*(\S+)", texto)
    if acoes and [a.lower() for a in acoes] != ["failed"]:
        return False
    if status:
        if len(status) != 1 or not re.fullmatch(r"5\.\d{1,3}\.\d{1,3}", status[0]):
            return False
        codigo = status[0]
    elif smtp := re.search(r"\b5\d\d[ -]+(5\.\d{1,3}\.\d{1,3})\b", texto):
        codigo = smtp[1]
    else:
        return False
    codigo = destinatarios.codigo_da_devolucao(texto, codigo)
    mid = envio["medicao_id"]
    r = conn.execute(
        "SELECT e.id, e.planilha_id, e.numero_oficio, e.justificativa, v.para, v.copia, v.cco, v.remetente, v.assunto, "
        "julianday(v.enviado_em) AS enviado, julianday(?) AS voltou_em, m.planilha_enviada_em FROM medicao_planilha_envios e JOIN envios v ON v.id=e.envio_id "
        "JOIN medicoes m ON m.id=e.medicao_id WHERE e.medicao_id=? AND v.id=? AND v.conversa_id=? "
        "AND m.estado='planilha_enviada' AND m.planilha_envio_origem='sistema' AND e.envio_reservado_em IS NULL "
        "AND julianday(?)>=julianday(v.enviado_em) "
        "AND NOT EXISTS (SELECT 1 FROM medicao_planilha_envios a WHERE a.medicao_id=m.id AND a.id<>e.id "
        "                AND (a.envio_id IS NOT NULL OR a.envio_reservado_em IS NOT NULL)) "
        "AND NOT EXISTS (SELECT 1 FROM medicao_protocolos WHERE medicao_id=m.id) "
        "AND NOT EXISTS (SELECT 1 FROM siga_processos WHERE medicao_id=m.id) "
        "AND NOT EXISTS (SELECT 1 FROM medicao_respostas_orgao WHERE medicao_id=m.id AND siga_processo_id IS NOT NULL) "
        "AND NOT EXISTS (SELECT 1 FROM medicao_complemento_envios WHERE medicao_id=m.id "
        "                AND (envio_id IS NOT NULL OR envio_reservado_em IS NOT NULL)) "
        f"AND NOT EXISTS (SELECT 1 FROM audit_log WHERE acao='{envio_reserva.ACAO_ENCERRAR}' AND entidade='medicao' "
        "                AND entidade_id=CAST(m.id AS TEXT)) "
        f"AND {_NAO_REDIRECIONADO}", (msg["recebida_em"], mid, envio["envio_id"], envio["conversa_id"],
                                      msg["recebida_em"])).fetchone()
    if not r or json.loads(r["copia"]) or json.loads(r["cco"] or "[]"):
        return False
    if not _voltou_o_envio(conn, envio["conversa_id"], r, msg["assunto"]):
        return False
    para = json.loads(r["para"])
    if len(para) != 1:
        return False
    endereco = para[0].strip().lower()
    # O Graph pode nao trazer nesta leitura a resposta que ja foi gravada.
    if conn.execute("SELECT 1 FROM medicao_respostas_orgao WHERE envio_id=? AND LOWER(TRIM(remetente))=?",
                    (envio["envio_id"], endereco)).fetchone():
        return False
    # O lote pode vir em qualquer ordem. Uma resposta do destinatario ou protocolo
    # na mesma conversa e' evidencia de entrega, mesmo antes da gravacao do SIGA.
    from app import siga
    if any((outra.get("de") or "").lower() == endereco or
           (outra.get("id") != msg["id"] and siga.link_no_texto(outra.get("texto") or ""))
           for outra in mensagens):
        return False
    if dominio not in {endereco.rpartition("@")[2], r["remetente"].lower().rpartition("@")[2]}:
        return False
    # Uma mensagem atrasada pode citar o endereco novo no corpo. Vale o destino
    # do aviso (campo da notificacao ou primeiro endereco), nunca um citado depois.
    destinos = re.findall(r"^Final-Recipient:\s*rfc822;\s*<?([^>\s]+)", texto, re.I | re.M)
    if not destinos:
        destinos = re.findall(r"[\w.%+-]+@[\w.-]+\.[\w-]+", texto)[:1]
    if [x.lower() for x in destinos] != [endereco]:
        return False
    # Somente o primeiro envio efetivo, da versao vigente. O registro de uma
    # revisao apos uma entrega por fora nao pode descongelar o pedido original.
    evento = conn.execute("SELECT id, depois FROM audit_log WHERE entidade='medicao' AND entidade_id=? "
                          "AND acao='medicao.planilha_envio' ORDER BY id DESC LIMIT 1", (str(mid),)).fetchone()
    dados = medicoes._json_dict(evento["depois"]) if evento else None
    vigente = _vigente(conn, mid)
    if (not dados or dados.get("envio_id") != envio["envio_id"] or dados.get("estado") != "planilha_enviada"
            or not vigente or vigente["id"] != r["planilha_id"]):
        return False
    from app import medicao_planilhas
    if not medicao_planilhas.liberar_reajuste_devolvido(conn, usuario_id, mid, evento["id"]):
        return False
    # A tentativa fica no historico com o envio original e o aviso. A linha da versao volta
    # a aceitar uma unica reserva, sob o mesmo lock. O proximo clique precisa corrigir o destino.
    conn.execute("INSERT INTO medicao_planilha_devolucoes "
                 "(envio_id, planilha_id, resposta_id, numero_oficio, justificativa, destinatario, codigo) VALUES (?,?,?,?,?,?,?)",
                 (envio["envio_id"], r["planilha_id"], resposta_id, r["numero_oficio"], r["justificativa"], endereco, codigo))
    conn.execute("UPDATE medicao_planilha_envios SET envio_id=NULL, numero_oficio=NULL, justificativa=NULL WHERE id=?",
                 (r["id"],))
    conn.execute("UPDATE medicoes SET estado='planilha_gerada', planilha_enviada_em=NULL, planilha_envio_origem=NULL "
                 "WHERE id=?", (mid,))
    auditoria.registrar(conn, usuario_id, "medicao.planilha_devolvida", "medicao", mid,
                        {"estado": "planilha_enviada", "planilha_enviada_em": r["planilha_enviada_em"]},
                        {"estado": "planilha_gerada", "envio_id": envio["envio_id"], "resposta_id": resposta_id,
                         "planilha_id": r["planilha_id"], "destinatario": endereco})
    return True


def envios(conn, medicao_id: int) -> list[dict]:
    """As versoes ja' enviadas, da 1a a ultima (a linha do tempo da medicao): pelo sistema (`origem` sistema,
    `enviado_em` instante UTC) e por fora (`origem` externo, `enviado_em` a data informada, sem hora). O por fora leva
    o oficio (`numero_oficio`, pagina da medicao, 04/12/2026), o nº do processo ou o link do SIGA (`link_siga`) e o
    instante do registro (`registrado_em`, ISO UTC); o desfeito (`medicao_planilhas.desfazer_envio_externo`) nao entra."""
    from app import medicao_planilhas
    lista = [{**dict(r), "origem": "sistema"} for r in conn.execute(
        f"SELECT e.planilha_id, p.versao, e.numero_oficio, e.envio_id, v.enviado_em, u.nome AS usuario "
        f"FROM {TABELA} e JOIN medicao_planilhas p ON p.id=e.planilha_id JOIN envios v ON v.id=e.envio_id "
        "LEFT JOIN usuarios u ON u.id=v.usuario_id WHERE e.medicao_id=? ORDER BY p.versao", (medicao_id,))]
    lista.extend({**dict(r), "origem": "sistema", "nao_entregue": True} for r in conn.execute(
        "SELECT d.planilha_id, p.versao, d.numero_oficio, d.envio_id, v.enviado_em, u.nome AS usuario "
        "FROM medicao_planilha_devolucoes d JOIN medicao_planilhas p ON p.id=d.planilha_id "
        "JOIN envios v ON v.id=d.envio_id LEFT JOIN usuarios u ON u.id=v.usuario_id WHERE p.medicao_id=?",
        (medicao_id,)))
    desfeitos = medicao_planilhas.envios_desfeitos(conn, [medicao_id])
    for r in conn.execute("SELECT a.id, a.depois, a.criado_em, u.nome FROM audit_log a "
                          "LEFT JOIN usuarios u ON u.id=a.usuario_id "
                          "WHERE a.entidade='medicao' AND a.entidade_id=? AND a.acao=? ORDER BY a.id",
                          (str(medicao_id), medicao_planilhas.ENVIO)):
        d = medicoes._json_dict(r["depois"]) or {}
        if d.get("origem") == "externo" and isinstance(d.get("versao"), int) and r["id"] not in desfeitos:
            lista.append({"planilha_id": d.get("planilha_id"), "versao": d["versao"],
                          "numero_oficio": d.get("numero_oficio"),
                          "envio_id": None, "enviado_em": d.get("enviado_em"), "usuario": r["nome"],
                          "origem": "externo", "meio": d.get("meio"), "numero_protocolo": d.get("numero_protocolo"),
                          "link_siga": d.get("link_siga"), "registrado_em": tempo.iso_utc(r["criado_em"])})
    return sorted(lista, key=lambda x: (x["versao"], not x.get("nao_entregue"), x.get("envio_id") or 0))


def _reserva(conn, medicao_id: int) -> dict | None:
    """Envio reservado e nao concluido (em andamento, ou preso depois de uma falha): a tela precisa do id para
    oferecer a liberacao (`POST /api/envios/liberar`), como no protocolo e no pleito."""
    for tabela in (TABELA, TABELA_COMPLEMENTO):     # #954: o complemento preso tambem se libera pela mesma tela
        r = conn.execute(f"SELECT id FROM {tabela} WHERE medicao_id=? AND envio_id IS NULL "
                         "AND envio_reservado_em IS NOT NULL ORDER BY id DESC LIMIT 1", (medicao_id,)).fetchone()
        if r:
            return envio_reserva.leitura(conn, tabela, r["id"])
    return None


def situacao(conn, medicao_id: int) -> dict:
    """O que a tela precisa para oferecer (ou nao) o botao "Enviar para protocolo"."""
    m = _medicao(conn, medicao_id)
    motivo = _recusa(conn, m)
    no_portal = motivo == NO_PORTAL
    try:
        c, familia, regras = _contexto(conn, m)
        # sem envio da planilha/carta, nao ha' peca a anexar (#463): o painel "Peças do órgão" nao aparece
        pedidas = ([] if familia in FAMILIAS_SEM_ENVIO
                   else _config_pecas(regras, m["tipo"], tipos_no_oficio(familia, regras, c)))
    except ValueError:
        pedidas = []
    # #954: no orgao pelo portal, o botao e' "Baixar pacote" (sem frase: o botao no lugar do envio basta); o que impede
    # o pacote (a carta que falta) aparece como o motivo, e o que falta nele, como pendencia (nao impede)
    sem_pacote = _recusa(conn, m, pacote=True)
    return {"disponivel": motivo is None, "motivo": sem_pacote if no_portal else motivo,
            "pacote": sem_pacote is None,
            "pendencias_pacote": _pendencias(conn, m)["lista"] if no_portal and sem_pacote is None else [],
            "envios": envios(conn, medicao_id), **_falha_entrega(conn, medicao_id),
            "reserva": _reserva(conn, medicao_id), "pecas": pecas(conn, medicao_id),
            "pecas_do_orgao": [{k: x[k] for k in CAMPOS_DA_PECA} for x in _ordem(pedidas)],
            # #953: onde o sistema monta a carta, o que vai no oficio se anexa em PDF e entra no PDF montado
            "carta_montada": _tem_carta_montada(conn, m),
            # #954: o e-mail anterior da medicao, a que a revisao e o complemento respondem, e o complemento pendente
            "conversa": _conversa_publica(conn, medicao_id),
            "complemento": {"disponivel": _recusa_complemento(conn, m) is None,
                            "documentos": [p["nome"] for p in _pecas_nao_enviadas(conn, m)]}}


def _tem_carta_montada(conn, m: dict) -> bool:
    r = conn.execute("SELECT carta_medicao FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()
    return (bool(r) and cartas_medicao.tem_carta(conn, m) and carta_montada(dict(r))
            and cartas_medicao.cadastro_da_medicao(conn, m, dict(r)) is not None)


# --- pecas do orgao --------------------------------------------------------------------------------

def _config_pecas(regras: dict, natureza: str, no_oficio: set[str] = frozenset()) -> list[dict]:
    """As pecas do orgao para esta natureza, sem a `planilha` (a planilha editavel ja' e' a da versao). `no_oficio`
    (issue #462): a peca vai dentro do PDF assinado do oficio, nao cobra nem se anexa."""
    # na_planilha (#953): a peca e' a propria planilha impressa; onde o sistema monta a carta, o PDF da planilha a leva
    out = [{"exigida": False, **x, "no_oficio": x["tipo"] in no_oficio, "na_planilha": x.get("na_planilha") is True}
           for x in (regras.get("pecas") or [])]
    return [x for x in out if x["tipo"] != "planilha" and (not x.get("naturezas") or natureza in x["naturezas"])]


def _ordem(pedidas: list[dict]) -> list[dict]:
    """A lista do cadastro, com o que vai dentro do oficio sempre no fim (decisao do dono de 05/12/2026, #952)."""
    return sorted(pedidas, key=lambda x: x["no_oficio"])


# --- documentos complementares na abertura da medicao (#952) ------------------------------------------

MAX_DOCUMENTOS_NA_ABERTURA = 20


def documentos_da_abertura(conn, contrato_id: int, natureza: str) -> list[dict]:
    """Os documentos complementares (as pecas do orgao) que a Nova medicao oferece: os da natureza, sem a planilha, o
    que vai no oficio por ultimo. So' na obra com o passo "Planilha e carta" (a familia que recebe a planilha/carta,
    com a regra de espelho ativa e sem o passo tirado no cadastro); nas outras, nenhum."""
    if 1 not in medicoes.passos_da_obra(conn, contrato_id):
        return []
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None or not c["orgao_id"]:
        return []
    c = dict(c)
    familia, regras, _ = pleitos._orgao(conn, c)
    if familia in FAMILIAS_SEM_ENVIO:
        return []
    pedidas = _config_pecas(regras, natureza, tipos_no_oficio(familia, regras, c))
    return [{k: x[k] for k in CAMPOS_DA_PECA} for x in _ordem(pedidas)]


def _contrato(conn, contrato_id: int) -> dict:
    return dict(conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone())


def carta_montada(c: dict) -> bool:
    """Issue #953 (Q10): na obra com o texto da carta cadastrado, o sistema monta o PDF da carta e poe nele os
    documentos "vai no oficio"; a pessoa os anexa em PDF como os outros. Nas outras, eles ja' vem na carta assinada."""
    return cartas_medicao.do_contrato(c) is not None


def anexavel_no_oficio(c: dict, peca: dict) -> bool:
    """A peca "vai no oficio" que a pessoa anexa: so' onde o sistema monta a carta, e nao a que e' a propria planilha
    impressa (#953, decisao do dono de 06/12/2026: a memoria de calculo da SINFRA sai no PDF da planilha)."""
    return carta_montada(c) and not peca["na_planilha"]


def _no_oficio_recusado(c: dict, peca: dict, ext: str) -> str | None:
    if not carta_montada(c):
        return PECA_NO_OFICIO
    if peca["na_planilha"]:
        return PECA_NA_PLANILHA
    return None if ext == "pdf" else "O documento que vai na carta de ofício é um PDF"


def conferir_documentos_da_abertura(conn, contrato_id: int, natureza: str, tipos: list[str]) -> list[dict]:
    """Recusa antes de gravar qualquer arquivo: documento que o orgao nao pede, o que vai no oficio (fora da obra em
    que o sistema monta a carta), dois arquivos para o mesmo documento. Devolve a lista oferecida (para o registro do
    que faltou)."""
    pedidos = documentos_da_abertura(conn, contrato_id, natureza)
    if not tipos:
        return pedidos
    if len(tipos) > MAX_DOCUMENTOS_NA_ABERTURA:
        raise ValueError(f"No máximo {MAX_DOCUMENTOS_NA_ABERTURA} documentos complementares por medição")
    if not pedidos:
        raise ValueError("Esta obra não recebe documentos complementares na abertura da medição")
    if len(tipos) != len(set(tipos)):
        raise ValueError("Um arquivo por documento complementar")
    por_tipo = {x["tipo"]: x for x in pedidos}
    for t in tipos:
        if t not in por_tipo:
            anexaveis = [x["rotulo"] for x in pedidos if not x["no_oficio"]]
            raise ValueError("O órgão não pede este documento nesta medição" +
                             (f": use {', '.join(anexaveis)}" if anexaveis else ""))
        if por_tipo[t]["no_oficio"] and not anexavel_no_oficio(c := _contrato(conn, contrato_id), por_tipo[t]):
            raise ValueError(_no_oficio_recusado(c, por_tipo[t], "pdf"))
    return pedidos


def gravar_documentos_da_abertura(conn, usuario_id: int, medicao_id: int, contrato_id: int, natureza: str,
                                  documentos: list[dict]) -> None:
    """Dentro da transacao do registro da Nova medicao (`medicao_planilhas.registrar_com_envio`): os documentos ja'
    gravados no disco (tipo, nome, arquivo, sha256, tamanho, ext) viram pecas da medicao, e o historico grava o que
    foi e o que faltou (nenhum envio pede motivo, issue #950). Sem documentos oferecidos, nada."""
    pedidos = conferir_documentos_da_abertura(conn, contrato_id, natureza, [d["tipo"] for d in documentos])
    if not pedidos:
        return
    c = _contrato(conn, contrato_id)
    no_oficio = {x["tipo"]: x for x in pedidos if x["no_oficio"]}
    for d in documentos:
        if d["tipo"] in no_oficio and (motivo := _no_oficio_recusado(c, no_oficio[d["tipo"]], d["ext"])):
            raise ValueError(motivo)
        peca_id = conn.execute(
            "INSERT INTO medicao_planilha_pecas (medicao_id, tipo, nome, arquivo, sha256, tamanho, ext, usuario_id) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (medicao_id, d["tipo"], d["nome"], d["arquivo"], d["sha256"], d["tamanho"], d["ext"], usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.planilha_peca", "medicao", medicao_id, None,
                            {"peca_id": peca_id, "tipo": d["tipo"], "nome": d["nome"], "sha256": d["sha256"]})
    anexados = {d["tipo"] for d in documentos}
    auditoria.registrar(conn, usuario_id, "medicao.documentos_abertura", "medicao", medicao_id, None,
                        {"anexados": sorted(anexados),
                         "faltando": [{"tipo": x["tipo"], "rotulo": x["rotulo"], "exigida": bool(x["exigida"])}
                                      for x in pedidos if x["tipo"] not in anexados
                                      and (not x["no_oficio"] or anexavel_no_oficio(c, x))]})


def pecas(conn, medicao_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id, tipo, nome, tamanho, ext, sha256, criado_em FROM medicao_planilha_pecas "
        "WHERE medicao_id=? AND removida_em IS NULL ORDER BY id", (medicao_id,))]


def _pecas_com_arquivo(conn, medicao_id: int, no_oficio: set[str]) -> list[dict]:
    """As pecas anexadas que vao no e-mail. A de um tipo que vai no oficio assinado (anexada antes de receber a
    marca) nao vai: o oficio ja' a leva (issue #462, gate Sol)."""
    return [dict(r) for r in conn.execute(
        "SELECT * FROM medicao_planilha_pecas WHERE medicao_id=? AND removida_em IS NULL ORDER BY id", (medicao_id,))
        if r["tipo"] not in no_oficio]


def _editavel(conn, m: dict) -> tuple[dict, str, dict]:
    """(contrato, familia, regras do orgao). As pecas so' mudam enquanto a planilha/carta pode ser enviada (fora da
    MT-PAR, da SES e das prefeituras, antes do boletim)."""
    c, familia, regras = _contexto(conn, m)
    if familia in FAMILIAS_SEM_ENVIO:
        raise ValueError(SEM_ENVIO[familia])
    if m["estado"] not in ESTADOS_ENVIO:
        raise ValueError(f"{medicoes.nome_medicao(m['numero'], m['tipo'])} está "
                         f"{medicoes.rotulo_estado(m['estado'])}: as peças da planilha/carta não mudam mais")
    # com o e-mail saindo (ou preso), as pecas nao mudam: o que vai e' o que foi lido sob a reserva (gate Sol S5);
    # vale tambem para o complemento (#954)
    for tabela in (TABELA, TABELA_COMPLEMENTO):
        r = conn.execute(f"SELECT id FROM {tabela} WHERE medicao_id=? AND envio_id IS NULL "
                         "AND envio_reservado_em IS NOT NULL LIMIT 1", (m["id"],)).fetchone()
        if r is not None:
            raise envio_reserva.reservado(conn, tabela, r["id"])
    return c, familia, regras


def adicionar_peca(conn, usuario_id: int, medicao_id: int, tipo: str, nome: str, dados: bytes, ext: str) -> int:
    if ext not in EXTENSOES_PECA:
        raise ValueError("A peça é um PDF ou uma planilha .xlsx")
    m = _medicao(conn, medicao_id)
    c, familia, regras = _editavel(conn, m)
    no_oficio = tipos_no_oficio(familia, regras, c)
    pedidas = {x["tipo"]: x for x in _config_pecas(regras, m["tipo"], no_oficio)}
    if tipo not in pedidas:
        anexaveis = [x["rotulo"] for t, x in pedidas.items() if t not in no_oficio]
        raise ValueError("O órgão não pede esta peça nesta medição" +
                         (f": use {', '.join(anexaveis)}" if anexaveis else ""))
    if tipo in no_oficio and (motivo := _no_oficio_recusado(c, pedidas[tipo], ext)):
        raise ValueError(motivo)
    rel, sha = arquivos.gravar_bytes("planilhas", dados, ext)
    with db.mutacao(conn):
        _editavel(conn, _medicao(conn, medicao_id))       # de novo sob o lock: o estado pode ter mudado no meio
        peca_id = conn.execute(
            "INSERT INTO medicao_planilha_pecas (medicao_id, tipo, nome, arquivo, sha256, tamanho, ext, usuario_id) "
            "VALUES (?,?,?,?,?,?,?,?)", (medicao_id, tipo, nome, rel, sha, len(dados), ext, usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.planilha_peca", "medicao", medicao_id, None,
                            {"peca_id": peca_id, "tipo": tipo, "nome": nome, "sha256": sha})
    return peca_id


def remover_peca(conn, usuario_id: int, medicao_id: int, peca_id: int) -> None:
    with db.mutacao(conn):
        _editavel(conn, _medicao(conn, medicao_id))
        p = conn.execute("SELECT tipo, nome, sha256 FROM medicao_planilha_pecas WHERE id=? AND medicao_id=? "
                         "AND removida_em IS NULL", (peca_id, medicao_id)).fetchone()
        if p is None:
            raise ValueError("Peça não encontrada")
        conn.execute("UPDATE medicao_planilha_pecas SET removida_em=datetime('now') WHERE id=?", (peca_id,))
        auditoria.registrar(conn, usuario_id, "medicao.planilha_peca", "medicao", medicao_id, dict(p),
                            {"peca_id": peca_id, "removida": True})


# --- previa ----------------------------------------------------------------------------------------

def _oficio(conn, c: dict, numero_oficio: str, hoje: datetime.date) -> str:
    """O numero do oficio CT, digitado (o contador da empresa vive fora do sistema), normalizado como no protocolo."""
    sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?",
                         (c["entidade_id"],)).fetchone()["sigla_oficio"] if c.get("entidade_id") else "LT"
    return oficios.canonico(numero_oficio or "", sigla, hoje.year)


def _revisao(conn, m: dict, versao: int) -> str:
    """O " - Rev01" do assunto e dos nomes conta o que o orgao ja' tem: as versoes anteriores que foram a ele e a que
    ele mesmo devolveu (`medicao_resposta_planilhas`). Corrigida duas vezes antes de sair, a planilha sai sem Rev."""
    com_ele = versoes_enviadas(conn, m) | {r[0] for r in conn.execute(
        "SELECT p.versao FROM medicao_resposta_planilhas rp JOIN medicao_planilhas p ON p.id=rp.planilha_id "
        "WHERE rp.medicao_id=?", (m["id"],))}
    n = sum(v < versao for v in com_ele)
    return f" - Rev{n:02d}" if n else ""


def _base(c: dict, m: dict, revisao: str) -> str:
    """`{obra} - {nº}ª Medição ({MM.AAAA})`, o mesmo miolo do nome do pacote do protocolo (spec 2026-09-21 §4.4)."""
    comp = f"{m['competencia'][5:7]}.{m['competencia'][:4]}"
    # obra sem nome curto cai no nº do instrumento ("045/2025"): a barra viraria pasta dentro do zip
    obra = pleitos._obra(c).replace("/", "-").replace("\\", "-")
    if m["tipo"] == "reajuste":       # #966: o reajuste atrasado, no seu proprio e-mail
        return f"{obra} - Reajuste da {m['numero']:02d}ª Medição ({comp}){revisao}"
    return f"{obra} - {m['numero']:02d}ª {ROTULO_NATUREZA[m['tipo']]} ({comp}){revisao}"


def _zip(nome: str, dados: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        info = zipfile.ZipInfo(nome, date_time=_DATA_ZIP)
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, dados)
    return buf.getvalue()


def _reajuste_anexado(conn, m: dict) -> dict | None:
    """A planilha de reajuste anexada (#953, Q9), so' na medicao que tem o reajuste de mesmo nº."""
    r = cartas_medicao.arquivos_da_planilha(conn, m["id"]).get("reajuste_xlsx")
    if r and m["tipo"] in cartas_medicao.COM_CARTA and cartas_medicao.reajuste_da_medicao(conn, m):
        return r
    return None


def _reajuste_da_versao(conn, m: dict, v: dict) -> dict | None:
    """A planilha de reajuste que vai no e-mail: so' a anexada para a versao que sai. A de uma versao anterior nao vai
    na revisao (a tela a mostra desatualizada e a previa avisa)."""
    r = _reajuste_anexado(conn, m)
    return r if r and r["planilha_id"] == v["id"] else None


def _anexos(conn, c: dict, m: dict, v: dict, oficio: str, no_oficio: set[str],
            cartas: dict, zipar: bool = True) -> list[tuple[str, bytes, str]]:
    """(nome, bytes, origem): a carta (ou as duas cartas, #953: a de medicao e a do reajuste, cada uma com o seu
    numero), a planilha zipada, a planilha de reajuste zipada (#953, Q9) e as pecas anexadas, nessa ordem (sem as que
    vao dentro do PDF da carta, `no_oficio`). `cartas` e' `cartas_medicao.do_envio`. Sem `zipar` (o pacote do portal,
    #954, que ja' e' um zip), as planilhas vao como estao."""
    base = _base(c, medicoes.no_orgao(conn, m), _revisao(conn, m, v["versao"]))
    ext = v["arquivo_planilha"].rsplit(".", 1)[-1]

    def planilha(rotulo: str, extensao: str, rel: str) -> tuple[str, bytes, str]:
        dados = arquivos.caminho_seguro(rel).read_bytes()
        if rel == v["arquivo_planilha"] and m["tipo"] == "execucao" and v["valor_pedido_centavos"] is not None:
            # A leitura gravada nao guarda o total escrito no rodape. Conferir
            # os bytes da remessa, inclusive no portal e apos a reserva.
            from app import medicao_grupos, leitura_planilha_medicao
            grupos = medicao_grupos.cadastro_de_custo(conn, m["contrato_id"])
            try:
                lida = leitura_planilha_medicao.ler(dados, grupos)
            except leitura_planilha_medicao.PlanilhaRecusada:
                pass  # sem leitura conclusiva, permanece o aviso para conferencia manual
            else:
                leitura_planilha_medicao.conferir_soma(lida)
                leitura_planilha_medicao.conferir_total(lida["total_centavos"], v["valor_pedido_centavos"])
        nome = f"{rotulo} - {base}.{extensao}"
        return (f"{rotulo} - {base}.zip", _zip(nome, dados), "planilha") if zipar else (nome, dados, "planilha")

    so_reajuste = m["tipo"] == "reajuste"      # #966: o nome do arquivo ja' diz que e' o reajuste
    out = [(f"{k['numero_oficio'] or oficio} - {base}"
            f"{' - Reajuste' if k['papel'] == 'reajuste' and not so_reajuste else ''}.pdf",
            arquivos.caminho_seguro(k["arquivo"]).read_bytes(), "oficio") for k in cartas["cartas"]]
    out.append(planilha("Planilha de reajuste" if so_reajuste else "Planilha", ext, v["arquivo_planilha"]))
    reajuste = _reajuste_da_versao(conn, m, v)
    if reajuste:
        out.append(planilha("Planilha de reajuste", "xlsx", reajuste["arquivo"]))
    out += [(p["nome"], arquivos.caminho_seguro(p["arquivo"]).read_bytes(), "pecas")
            for p in _pecas_com_arquivo(conn, m["id"], no_oficio)]
    return out


def _lista_anexos(regras: dict, m: dict, anexos: list[tuple[str, bytes, str]], tipos: set[str]) -> str:
    """"ofício, planilha editável e memória de cálculo da medição": so' o que vai (regra do envio ao orgao)."""
    quantos = {o: sum(1 for _, _, x in anexos if x == o) for o in ("oficio", "planilha")}
    itens = [(um if quantos[o] == 1 else varios) for o, um, varios in (
        ("oficio", "ofício", "ofícios"), ("planilha", "planilha editável", "planilhas editáveis")) if quantos[o]]
    itens += [x["rotulo"][:1].lower() + x["rotulo"][1:] for x in _config_pecas(regras, m["tipo"]) if x["tipo"] in tipos]
    if not itens:           # a peca cujo tipo saiu do cadastro (o complemento so' leva pecas)
        return "documentos complementares"
    return itens[0] if len(itens) == 1 else ", ".join(itens[:-1]) + " e " + itens[-1]


def _textos(conn, familia: str) -> dict:
    t = carta.config(conn).get("planilha")
    if not t:
        raise ValueError("Textos do e-mail da planilha/carta não carregados: inclua `planilha` em cartas.yaml e rode "
                         "`cadastro aplicar`")
    return {k: t.get(f"{k}_{familia}") or t.get(k) or "" for k in ("email_assunto", "email_corpo")}


def _campos(c: dict, m: dict, v: dict, oficio: str, lista_anexos: str, revisao: str) -> dict:
    ini, fim = (datetime.date.fromisoformat(x) for x in (v["periodo_inicio"], v["periodo_fim"]))
    mes, ano = m["competencia"][5:7], m["competencia"][:4]
    return {"oficio": oficio, "medicao": medicoes.titulo(m), "numero": f"{m['numero']}ª",
            "competencia": f"{mes}/{ano}", "competencia_sublinhada": f"{mes}_{ano}",
            "periodo": f"{ini:%d/%m/%Y} a {fim:%d/%m/%Y}", "instrumento": c.get("numero_instrumento") or "",
            "obra": pleitos._obra(c), "saudacao": espelhos.saudacao(), "revisao": revisao,
            "lista_anexos": lista_anexos}


def _pendencias(conn, m: dict, contexto: tuple | None = None, v: dict | None = None, cartas: dict | None = None) -> dict:
    """O que falta no que vai ao orgao, sem impedir: a carta (sem assinatura, desatualizada), a peca exigida e a
    planilha de reajuste de outra versao. A mesma lista na previa do e-mail e ao lado do pacote do portal (#954)."""
    c, familia, regras = contexto or _contexto(conn, m)
    v = v or _vigente(conn, m["id"])
    cartas = cartas or cartas_medicao.do_envio(conn, m, v)
    no_oficio = tipos_no_oficio(familia, regras, c)
    presentes = {p["tipo"] for p in pecas(conn, m["id"])} - no_oficio
    pend = cartas["pendencias"] + [{"codigo": "peca", "mensagem": f"Falta a peça que o órgão exige: {x['rotulo']}"}
                                   for x in _config_pecas(regras, m["tipo"], no_oficio)
                                   if x["exigida"] and not x["no_oficio"] and x["tipo"] not in presentes]
    if _reajuste_anexado(conn, m) and not _reajuste_da_versao(conn, m, v):
        pend.append({"codigo": "reajuste_desatualizado", "mensagem": REAJUSTE_DESATUALIZADO.format(versao=v["versao"])})
    return {"lista": pend}


# --- a mesma conversa (#954, P14) -----------------------------------------------------------------------------

_NAO_REDIRECIONADO = correio.NAO_REDIRECIONADO


def _conversa(conn, medicao_id: int) -> dict | None:
    """O ultimo e-mail da medicao que o sistema mandou ao orgao (a planilha/carta, a revisao ou o complemento) com a
    conversa gravada: a revisao e o complemento saem como resposta nele."""
    r = conn.execute("SELECT v.id, v.conversa_id, v.assunto, v.enviado_em FROM envios v "
                     "JOIN envio_medicoes em ON em.envio_id=v.id WHERE em.medicao_id=? AND v.tipo IN (?,?) "
                     "AND v.conversa_id IS NOT NULL AND v.conversa_id<>'' "
                     # Nao citar o aviso de devolucao em uma mensagem para o novo destinatario.
                     "AND NOT EXISTS (SELECT 1 FROM medicao_planilha_devolucoes d WHERE d.envio_id=v.id) "
                     # o envio de teste redirecionado nao foi ao orgao: responder nele citaria o "[TESTE]"
                     f"AND {_NAO_REDIRECIONADO} ORDER BY v.id DESC LIMIT 1",
                     (medicao_id, TIPO_ENVIO, TIPO_COMPLEMENTO)).fetchone()
    return dict(r) if r else None


def _conversa_publica(conn, medicao_id: int) -> dict | None:
    c = _conversa(conn, medicao_id)
    return {"assunto": c["assunto"], "enviado_em": tempo.iso_utc(c["enviado_em"])} if c else None


def _de_fora_da_carta_enviada(conn, m: dict, c: dict, familia: str, regras: dict, enviados: set[str]) -> list[dict]:
    """Os documentos "vai no oficio" que a carta montada que ja' foi ao orgao nao levou, pelo conteudo (`levou`, gravado
    na montagem; na carta de antes disso, os que ja' estavam anexados na hora dela). A carta nao se monta de novo depois do envio, entao eles saem no complemento. Vazio quando
    nenhum e-mail levou carta montada pelo sistema: da carta pronta nao se sabe o que tem dentro. No reajuste lancado depois,
    a carta e' a do reajuste, a unica que ele tem."""
    papeis = ("reajuste",) if m["tipo"] == "reajuste" else ("medicao", "medicao_reajuste")
    r = conn.execute(
        "SELECT mc.criado_em, mc.texto FROM medicao_cartas mc WHERE mc.medicao_id=? "
        f"AND mc.origem='montada' AND mc.papel IN ({','.join('?' * len(papeis))}) AND COALESCE(mc.assinado_sha256, "
        f"mc.montado_sha256) IN ({','.join('?' * len(enviados))}) ORDER BY mc.id DESC LIMIT 1",
        (m["id"], *papeis, *enviados)).fetchone()
    if r is None:
        return []
    no_oficio = tipos_no_oficio(familia, regras, c)
    tipos = {x["tipo"] for x in _config_pecas(regras, m["tipo"], no_oficio) if x["no_oficio"] and anexavel_no_oficio(c, x)}
    todas = [dict(x) for x in conn.execute("SELECT * FROM medicao_planilha_pecas WHERE medicao_id=? ORDER BY id", (m["id"],))]
    levou = json.loads(r["texto"]).get("levou")
    na_carta = set(levou) if levou is not None else {
        p["sha256"] for p in todas if p["criado_em"] <= r["criado_em"]
        and (p["removida_em"] is None or p["removida_em"] > r["criado_em"])}
    return [p for p in todas if p["removida_em"] is None and p["tipo"] in tipos and p["sha256"] not in na_carta]


def _pecas_nao_enviadas(conn, m: dict) -> list[dict]:
    """Os documentos complementares anexados que nenhum e-mail da medicao levou ainda (pelo conteudo: o mesmo arquivo
    anexado de novo nao conta como novo), soltos ou dentro da carta."""
    try:
        c, familia, regras = _contexto(conn, m)
    except ValueError:
        return []
    enviados = {r[0] for r in conn.execute(
        "SELECT a.sha256 FROM envio_anexos a JOIN envio_medicoes em ON em.envio_id=a.envio_id "
        f"JOIN envios v ON v.id=a.envio_id WHERE em.medicao_id=? AND v.tipo IN (?,?) AND {_NAO_REDIRECIONADO} "
        "AND NOT EXISTS (SELECT 1 FROM medicao_planilha_devolucoes d WHERE d.envio_id=v.id)",
        (m["id"], TIPO_ENVIO, TIPO_COMPLEMENTO))} | {r[0] for r in conn.execute(    # o do complemento encerrado tambem foi
            "SELECT json_extract(d.value, '$.sha256') FROM audit_log a, json_each(a.depois, '$.documentos') d "
            "WHERE a.acao=? AND a.entidade='medicao' AND a.entidade_id=? AND json_extract(a.depois, '$.tabela')=?",
            (envio_reserva.ACAO_ENCERRAR, str(m["id"]), TABELA_COMPLEMENTO))}
    return [p for p in _pecas_com_arquivo(conn, m["id"], tipos_no_oficio(familia, regras, c))
            + _de_fora_da_carta_enviada(conn, m, c, familia, regras, enviados) if p["sha256"] not in enviados]


def _recusa_complemento(conn, m: dict) -> str | None:
    """Por que o complemento nao sai agora (None: sai). So' depois da planilha/carta enviada pelo sistema (antes, os
    documentos vao com ela), sem revisao pendente (a revisao leva os documentos novos) e com documento novo."""
    try:
        _, familia, regras = _contexto(conn, m)
    except ValueError as e:
        return str(e)
    if familia in FAMILIAS_SEM_ENVIO:
        return SEM_ENVIO[familia]
    if canal(regras) == "portal":
        return NO_PORTAL
    if m["estado"] != "planilha_enviada":
        return "O complemento sai depois do envio da planilha/carta: antes, os documentos vão com ela"
    v = _vigente(conn, m["id"])
    if v is not None and v["versao"] > _ultima_enviada(conn, m):
        return f"A versão {v['versao']} ainda não foi enviada: os documentos novos vão com ela"
    if _conversa(conn, m["id"]) is None:
        return "A planilha/carta não foi enviada pelo sistema: não há e-mail para responder"
    # a ultima versao saiu por fora: os documentos anexados desde o envio do sistema podem ter ido com ela, e a
    # conversa do sistema e' a de uma versao antiga
    pelo_sistema = conn.execute(f"SELECT MAX(p.versao) FROM {TABELA} e JOIN medicao_planilhas p ON p.id=e.planilha_id "
                                "WHERE e.medicao_id=? AND e.envio_id IS NOT NULL", (m["id"],)).fetchone()[0] or 0
    from app import medicao_planilhas
    # a versao recebida na resposta do orgao (#954) veio pela propria conversa do sistema: nao conta aqui
    if pelo_sistema < medicao_planilhas._versao_enviada(conn, m["id"]):
        return "A última versão foi enviada por fora do sistema: os documentos novos vão pelo mesmo caminho"
    if not _pecas_nao_enviadas(conn, m):
        return "Nenhum documento novo para enviar"
    return None


def previa_complemento(conn, medicao_id: int, remetente: str | None = None, hoje: datetime.date | None = None) -> dict:
    """O e-mail do complemento: os documentos novos, em resposta ao ultimo e-mail da medicao, para os mesmos
    destinatarios do envio ao protocolo. Os textos podem vir do cadastro (`cartas.yaml`, `planilha`,
    `complemento_assunto` e `complemento_corpo`); sem eles, "RE:" e o assunto anterior."""
    hoje = hoje or tempo.hoje_local()
    m = _medicao(conn, medicao_id)
    motivo = _recusa_complemento(conn, m)
    if motivo:
        raise ValueError(motivo)
    c, familia, regras = _contexto(conn, m)
    conversa = _conversa(conn, medicao_id)
    v = _vigente(conn, medicao_id)
    novas = _pecas_nao_enviadas(conn, m)
    anexos = [(p["nome"], arquivos.caminho_seguro(p["arquivo"]).read_bytes(), "pecas") for p in novas]
    r = conn.execute(f"SELECT numero_oficio FROM {TABELA} WHERE medicao_id=? AND envio_id IS NOT NULL "
                     "ORDER BY id DESC LIMIT 1", (medicao_id,)).fetchone()
    campos = {**_campos(c, medicoes.no_orgao(conn, m), v, (r and r["numero_oficio"]) or "", _lista_anexos(regras, m, anexos,
                                                                              {p["tipo"] for p in novas}),
                         _revisao(conn, m, v["versao"])),
              "assunto_anterior": sem_prefixo_de_resposta(conversa["assunto"])}
    t = carta.config(conn).get("planilha") or {}
    textos = {k: t.get(f"complemento_{k}_{familia}") or t.get(f"complemento_{k}") or padrao
              for k, padrao in (("assunto", ASSUNTO_COMPLEMENTO), ("corpo", CORPO_COMPLEMENTO))}
    do_cadastro = pleitos._destinatarios(conn, regras, c, hoje), destinatarios.da_planilha(conn, c["id"]), c["id"], hoje
    para, copia = destinatarios.com_o_ultimo(conn, *do_cadastro)
    para, copia = destinatarios.sem_os_devolvidos(conn, c["id"], para, copia)
    if remetente:
        fora = {remetente.lower()} | correio.contas_do_usuario(conn, remetente)
        copia = [x for x in copia if x.lower() not in fora]
    total = sum(len(b) for _, b, _ in anexos)
    pend = destinatarios.fiscal_sem_email(conn, *do_cadastro)
    if total > correio.MAX_TOTAL:
        pend.append({"codigo": "tamanho", "mensagem": f"Anexos somam {total // (1024 * 1024)} MB, acima do limite "
                                                      f"do e-mail ({correio.MAX_TOTAL // (1024 * 1024)} MB)"})
    return {"medicao_id": medicao_id, "versao": v["versao"] if v else None, "numero_oficio": campos["oficio"],
            "para": para, "copia": copia, "assunto": carta.preencher(textos["assunto"], campos).strip(),
            "corpo": carta.preencher(textos["corpo"], campos).strip(),
            "anexos": [{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest(), "origem": o}
                       for n, b, o in anexos], "total": total, "limite": correio.MAX_TOTAL, "pendencias": pend,
            "resposta": _conversa_publica(conn, medicao_id)}


def enviar_complemento(conn, usuario: dict, medicao_id: int, para: list[str], copia: list[str], assunto: str,
                       corpo: str, anexos_previa: list[dict], cco: list[str] | None = None,
                       hoje: datetime.date | None = None, sugeridos: dict | None = None) -> dict:
    """Envia o complemento em resposta na conversa da medicao. Reserva antes do e-mail (uma linha em aberto por
    medicao: dois cliques disputam a mesma); o que vai e' relido sob a reserva e conferido com a previa.
    -> {envio_id, na_conversa}."""
    hoje = hoje or tempo.hoje_local()
    pv = previa_complemento(conn, medicao_id, remetente=usuario.get("email"), hoje=hoje)
    para = [x.strip() for x in para if x.strip()]
    if not para:
        raise ValueError("Informe ao menos um destinatário")
    if pv["total"] > correio.MAX_TOTAL:
        raise ValueError(_passou_do_email(pv["total"], "tire um documento ou anexe uma versão mais leve dele"))
    _conferir_anexos(anexos_previa, pv["anexos"])
    if mudou := destinatarios.mudou_desde_a_previa(sugeridos, pv, para, copia):
        raise AnexosMudaram(mudou)
    with db.mutacao(conn):
        conn.execute(f"INSERT OR IGNORE INTO {TABELA_COMPLEMENTO} (medicao_id) VALUES (?)", (medicao_id,))
        linha = conn.execute(f"SELECT id FROM {TABELA_COMPLEMENTO} WHERE medicao_id=? AND envio_id IS NULL",
                             (medicao_id,)).fetchone()
        envio_reserva.reservar(conn, TABELA_COMPLEMENTO, linha["id"], usuario["id"], None)
    rid = linha["id"]
    try:
        m = _medicao(conn, medicao_id)
        motivo = _recusa_complemento(conn, m)       # relido sob a reserva: o cadastro ou a medicao mudou no meio
        if motivo:
            raise ValueError(motivo)
        novas = _pecas_nao_enviadas(conn, m)
        anexos = [(p["nome"], arquivos.caminho_seguro(p["arquivo"]).read_bytes()) for p in novas]
        _conferir_anexos([{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest()} for n, b in anexos],
                         pv["anexos"])
        conversa = _conversa(conn, medicao_id)
        marca = {"documentos": [p["nome"] for p in novas]}
        envio_id = correio.enviar_e_registrar(conn, usuario, TIPO_COMPLEMENTO, para,
                                              [x.strip() for x in copia if x.strip()], assunto, pleitos._html(corpo),
                                              anexos, cco=cco, conversa=conversa["conversa_id"],
                                              reserva=(TABELA_COMPLEMENTO, [rid]), marca=marca,
                                              falha={"chave": f"complemento:{medicao_id}", "medicao_id": medicao_id})
    except correio.EnvioNaoRegistrado:
        raise
    except Exception:
        envio_reserva.liberar_com_retentativa(conn, TABELA_COMPLEMENTO, rid)
        raise
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_complemento_enviado(conn, usuario["id"], envio_id, [rid], marca)
    return {"envio_id": envio_id, "na_conversa": _na_conversa(conn, envio_id)}


def marcar_complemento_enviado(conn, usuario_id: int, envio_id: int, ids: list[int], marca: dict) -> None:
    """A marca final do complemento, dentro da mutacao de quem chama (como `protocolo.marcar_enviado`)."""
    for rid in ids:
        medicao_id = conn.execute(f"SELECT medicao_id FROM {TABELA_COMPLEMENTO} WHERE id=?", (rid,)).fetchone()[0]
        envio_reserva.liberar(conn, TABELA_COMPLEMENTO, rid)
        conn.execute(f"UPDATE {TABELA_COMPLEMENTO} SET envio_id=? WHERE id=?", (envio_id, rid))
        conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (envio_id, medicao_id))
        auditoria.registrar(conn, usuario_id, COMPLEMENTO, "medicao", medicao_id, None,
                            {"envio_id": envio_id, "documentos": marca["documentos"],
                             "na_conversa": _na_conversa(conn, envio_id)})


def encerrar_complemento(conn, usuario_id: int, rid: int) -> dict:
    """O complemento que a pessoa achou nos Enviados (`envio_reserva.liberar_manual`): os documentos que ele levou, para a
    auditoria. Com a reserva as pecas nao mudam (`_editavel`), entao sao os que nenhum e-mail registrado levou."""
    medicao_id = conn.execute(f"SELECT medicao_id FROM {TABELA_COMPLEMENTO} WHERE id=?", (rid,)).fetchone()[0]
    return {"documentos": [{"nome": p["nome"], "sha256": p["sha256"]}
                           for p in _pecas_nao_enviadas(conn, _medicao(conn, medicao_id))]}


def na_conversa(conn, envio_id: int) -> bool | None:
    """Se o e-mail saiu como resposta na conversa (a auditoria do correio guarda); None quando nao havia conversa a
    responder (o primeiro envio)."""
    r = conn.execute("SELECT depois FROM audit_log WHERE acao='correio.envio' AND entidade='envio' AND entidade_id=? "
                     "ORDER BY id DESC LIMIT 1", (str(envio_id),)).fetchone()
    v = (medicoes._json_dict(r["depois"]) or {}).get("na_conversa") if r else None
    return None if v is None else bool(v)


def _na_conversa(conn, envio_id: int) -> bool:
    return bool(na_conversa(conn, envio_id))


def eventos_complemento(conn, medicao_ids: list[int], out: dict) -> None:
    """Linha do tempo: um evento por complemento enviado, na hora do e-mail (o encerrado, na hora em que o envio comecou)."""
    for i in range(0, len(medicao_ids), 500):
        lote = [str(x) for x in medicao_ids[i:i + 500]]
        for r in conn.execute(
                "SELECT a.entidade_id, a.antes, a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE a.entidade='medicao' AND a.acao=? AND a.entidade_id IN ({','.join('?' * len(lote))}) "
                "AND json_extract(a.depois, '$.tabela')=? ORDER BY a.id", (envio_reserva.ACAO_ENCERRAR, *lote,
                                                                           TABELA_COMPLEMENTO)):
            em = medicoes._json_dict(r["antes"])["reservado_em"]
            dia = tempo.para_local(datetime.datetime.fromisoformat(em)).date()
            docs = ", ".join(d["nome"] for d in medicoes._json_dict(r["depois"])["documentos"])
            out[int(r["entidade_id"])].append({
                "data": tempo.iso_utc(em), "texto": f"Complemento enviado em {dia:%d/%m/%Y}" + (f" ({docs})" if docs else "")
                + f", conferido nos Enviados por {r['nome']}"})
        for r in conn.execute(
                "SELECT a.entidade_id, a.depois, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                f"WHERE a.entidade='medicao' AND a.acao=? AND a.entidade_id IN ({','.join('?' * len(lote))}) "
                "ORDER BY a.id", (COMPLEMENTO, *lote)):
            d = medicoes._json_dict(r["depois"]) or {}
            e = conn.execute("SELECT enviado_em FROM envios WHERE id=?", (d.get("envio_id"),)).fetchone()
            if e is None:
                continue
            dia = tempo.para_local(datetime.datetime.fromisoformat(e["enviado_em"])).date()
            docs = ", ".join(d.get("documentos") or [])
            onde = "na mesma conversa" if d.get("na_conversa") else "em e-mail novo"
            texto = f"Complemento enviado {onde} em {dia:%d/%m/%Y}" + (f" ({docs})" if docs else "")
            out[int(r["entidade_id"])].append({"data": tempo.iso_utc(e["enviado_em"]),
                                               "texto": f"{texto} por {r['nome']}" if r["nome"] else texto})


_IMPRESSOS: dict[str, str] = {}        # o nº lido de cada carta, pelo conteudo: a previa e o envio a leem de novo


def _numero_impresso(conn, c: dict, cartas: list[dict]) -> str | None:
    """O nº escrito na carta que vem pronta e assinada (a montada aqui ja' tem o dela); None quando nao se le."""
    from app import medicao_planilhas
    a = next((k for k in cartas if not k["numero_oficio"]), None)
    if a is None:
        return None
    if a["sha256"] not in _IMPRESSOS:
        try:
            lido = medicao_planilhas.oficio_da_carta(arquivos.caminho_seguro(a["arquivo"]).read_bytes())
        except (OSError, ValueError):
            lido = None
        if lido is None:
            return None
        _IMPRESSOS[a["sha256"]] = lido
    return _oficio(conn, c, _IMPRESSOS[a["sha256"]], tempo.hoje_local())


def numero_da_carta(conn, medicao_id: int) -> str | None:
    """O nº da carta pronta da versao vigente, como sai nela: o que a janela de envio sugere."""
    m, v = _medicao(conn, medicao_id), _vigente(conn, medicao_id)
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()
    canon = _numero_impresso(conn, dict(c), cartas_medicao.do_envio(conn, m, v)["cartas"]) if v else None
    return oficios.na_carta(canon) if canon else None


def _pendencias_do_numero(conn, c: dict, medicao_id: int, oficio: str, cartas: list[dict]) -> list[dict]:
    """O nº digitado no envio da carta pronta: diferente do que a carta traz, ou ja' usado em outro documento."""
    out, impresso = [], _numero_impresso(conn, c, cartas)
    if impresso and impresso != oficio:
        out.append({"codigo": "oficio_diferente", "mensagem": f"A carta assinada traz o nº {oficios.na_carta(impresso)}, e o "
                                                              f"envio está com o nº {oficios.na_carta(oficio)}"})
    if usos := cartas_medicao._usos(conn, oficio, medicao_id):
        out.append({"codigo": "oficio_repetido", "mensagem": f"Nº {oficios.na_carta(oficio)} já usado: {'; '.join(usos)}"})
    return out


def previa(conn, medicao_id: int, numero_oficio: str, remetente: str | None = None,
           hoje: datetime.date | None = None) -> dict:
    """Destinatarios, assunto, corpo e anexos sugeridos (a pessoa confere e pode editar o texto antes de enviar)."""
    hoje = hoje or tempo.hoje_local()
    m = _medicao(conn, medicao_id)
    motivo = _recusa(conn, m)
    if motivo:
        raise ValueError(motivo)
    c, familia, regras = _contexto(conn, m)
    textos = _textos(conn, familia)
    v = _vigente(conn, medicao_id)
    cartas = cartas_medicao.do_envio(conn, m, v)
    # #953: com as cartas montadas no passo, o numero e' o da (primeira) carta; sem elas, o digitado aqui
    da_carta = next((k["numero_oficio"] for k in cartas["cartas"] if k["numero_oficio"]), None)
    oficio = da_carta or _oficio(conn, c, numero_oficio, hoje)
    no_oficio = tipos_no_oficio(familia, regras, c)
    anexos = _anexos(conn, c, m, v, oficio, no_oficio, cartas)
    presentes = {p["tipo"] for p in pecas(conn, medicao_id)} - no_oficio     # so' o que vai (lista do corpo)
    campos = _campos(c, medicoes.no_orgao(conn, m), v, oficio, _lista_anexos(regras, m, anexos, presentes),
                     _revisao(conn, m, v["versao"]))
    # protocolo do orgao, fiscal e as copias; #993 (P37): com envio anterior do contrato, o Para e o Cc dele
    do_cadastro = pleitos._destinatarios(conn, regras, c, hoje), destinatarios.da_planilha(conn, c["id"]), c["id"], hoje
    para, copia = destinatarios.com_o_ultimo(conn, *do_cadastro)
    # O cadastro pode continuar sugerindo o endereco recusado na proxima medicao.
    para, copia = destinatarios.sem_os_devolvidos(conn, c["id"], para, copia)
    if remetente:       # o e-mail de login e a conta do Outlook (podem ser diferentes), como no protocolo
        fora = {remetente.lower()} | correio.contas_do_usuario(conn, remetente)
        copia = [x for x in copia if x.lower() not in fora]
    total = sum(len(b) for _, b, _ in anexos)
    pend = _pendencias(conn, m, (c, familia, regras), v, cartas)["lista"] + destinatarios.fiscal_sem_email(conn, *do_cadastro)
    if da_carta is None:
        pend += _pendencias_do_numero(conn, c, medicao_id, oficio, cartas["cartas"])
    if total > correio.MAX_TOTAL:
        pend.append({"codigo": "tamanho", "mensagem": f"Anexos somam {total // (1024 * 1024)} MB, acima do limite "
                                                      f"do e-mail ({correio.MAX_TOTAL // (1024 * 1024)} MB)"})
    # #954: com e-mail anterior do sistema (a revisao), o assunto e' o dele com "RE:", para ficar na mesma conversa
    conversa = _conversa(conn, medicao_id)
    assunto = (assunto_de_resposta(conversa["assunto"]) if conversa
               else carta.preencher(textos["email_assunto"], campos).strip())
    return {"medicao_id": medicao_id, "planilha_id": v["id"], "versao": v["versao"], "numero_oficio": oficio,
            "oficio_da_carta": da_carta is not None,
            "para": para, "copia": copia, "assunto": assunto,
            "corpo": carta.preencher(textos["email_corpo"], campos).strip(),
            "anexos": [{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest(), "origem": o}
                       for n, b, o in anexos], "total": total,
            "limite": correio.MAX_TOTAL, "pendencias": pend,
            # #954: a revisao sai como resposta no ultimo e-mail da medicao
            "resposta": ({"assunto": conversa["assunto"], "enviado_em": tempo.iso_utc(conversa["enviado_em"])}
                         if conversa else None)}


_PROIBIDOS_NO_NOME = re.compile(r'[\x00-\x1f/\\:*?"<>|]')


def _nome_no_zip(nome: str) -> str:
    """O nome do documento como entrada do zip, sem caminho e sem o que o Windows (onde a equipe abre) recusa: o nome
    do documento complementar vem de quem anexou (#954, segunda revisao)."""
    final = _PROIBIDOS_NO_NOME.sub("_", nome.replace("\\", "/").rsplit("/", 1)[-1]).strip().lstrip(".").strip()
    return final or "documento"


def pacote(conn, medicao_id: int, numero_oficio: str = "", hoje: datetime.date | None = None) -> tuple[str, bytes]:
    """Issue #954 (P10): o pacote do orgao que recebe pelo portal, um zip com o que iria no e-mail (as cartas, a
    planilha, a planilha de reajuste e os documentos complementares), com os mesmos nomes. Nao grava nada: o envio se
    registra por fora ("Registrar envio externo"), com o nº do protocolo opcional. Baixa-se de novo a qualquer momento
    antes do boletim; o que falta nao impede (a pessoa ve na tela)."""
    hoje = hoje or tempo.hoje_local()
    m = _medicao(conn, medicao_id)
    motivo = _recusa(conn, m, pacote=True)
    if motivo:
        raise ValueError(motivo)
    c, familia, regras = _contexto(conn, m)
    v = cartas_medicao._como_saiu(conn, _vigente(conn, medicao_id))
    cartas = cartas_medicao.do_envio(conn, m, v)
    da_carta = next((k["numero_oficio"] for k in cartas["cartas"] if k["numero_oficio"]), None)
    oficio = da_carta or (_oficio(conn, c, numero_oficio, hoje) if (numero_oficio or "").strip() else "Carta")
    anexos = _anexos(conn, c, m, v, oficio, tipos_no_oficio(familia, regras, c), cartas, zipar=False)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        usados: set[str] = set()
        for bruto, dados, _ in anexos:
            nome = _nome_no_zip(bruto)
            final, n = nome, 2
            while final.lower() in usados:      # dois documentos de mesmo nome nao se sobrescrevem no zip
                raiz, _, ext = nome.rpartition(".")
                final, n = f"{raiz} ({n}).{ext}" if raiz else f"{nome} ({n})", n + 1
            usados.add(final.lower())
            info = zipfile.ZipInfo(final, date_time=_DATA_ZIP)
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, dados)
    return f"Pacote - {_base(c, medicoes.no_orgao(conn, m), _revisao(conn, m, v['versao']))}.zip", buf.getvalue()


def _conferir_anexos(conferidos: list[dict], atuais: list[dict],
                     e_agora: str = "abra a prévia de novo para conferir o que vai no e-mail") -> None:
    """Nome, tamanho e conteudo (sha256): a peca trocada por outra de mesmo nome e tamanho tambem recusa (gate Sol S5)."""
    def chave(lista):
        return sorted((a["nome"], a["tamanho"], a["sha256"]) for a in lista)
    if chave(conferidos) != chave(atuais):
        raise AnexosMudaram(f"Os anexos mudaram depois da prévia: {e_agora}")


# --- envio -----------------------------------------------------------------------------------------

def enviar(conn, usuario: dict, medicao_id: int, numero_oficio: str, para: list[str], copia: list[str], assunto: str,
           corpo: str, anexos_previa: list[dict], justificativa: str | None = None, cco: list[str] | None = None,
           hoje: datetime.date | None = None, pendencias_previa: list[str] | None = None,
           sugeridos: dict | None = None) -> int:
    """`anexos_previa` (nome, tamanho e sha256) e' obrigatorio, como no envio da nota (gate Sol S1, PR #141): o e-mail leva
    o que a pessoa conferiu na previa, e nada sai sem essa conferencia. `sugeridos`: o Para e o Cc que ela mostrou
    (`destinatarios.mudou_desde_a_previa`)."""
    hoje = hoje or tempo.hoje_local()
    # Tudo o que recusa vem ANTES do e-mail (que nao se desfaz).
    pv = previa(conn, medicao_id, numero_oficio, remetente=usuario.get("email"), hoje=hoje)
    para = [x.strip() for x in para if x.strip()]
    if not para:
        raise ValueError("Informe ao menos um destinatário")
    if pv["total"] > correio.MAX_TOTAL:
        raise ValueError(_passou_do_email(pv["total"], "registre uma revisão com a planilha mais leve, sem as abas de "
                                                       "memória, ou envie por fora e registre o envio externo"))
    _conferir_anexos(anexos_previa, pv["anexos"])
    if mudou := destinatarios.mudou_desde_a_previa(sugeridos, pv, para, copia):
        raise AnexosMudaram(mudou)
    if pv["pendencias"] and pendencias_previa is None:
        # #993: sem a lista confirmada na janela, o envio com pendencia nao sai (como protocolo._conferir_confirmacao)
        raise AnexosMudaram("Confirme a lista das pendências antes de enviar")
    if pendencias_previa is not None and sorted(pendencias_previa) != sorted(p["mensagem"] for p in pv["pendencias"]):
        # #953 (parte C): a conferencia do assinado terminou depois da previa; a confirmacao foi de outra lista
        raise AnexosMudaram("As pendências mudaram depois da prévia: confira a prévia de novo antes de enviar")
    # #993 (P28, docs/adr/0002, emendas de 07/12 e 16/12/2026): nenhum envio pede motivo. A pendencia sai com a confirmacao da
    # lista na janela (`pendencias_previa`, conferida acima); a auditoria grava a lista. A justificativa escrita, se vier
    # (aba aberta antes do deploy), fica gravada sem ser exigida
    justificativa = (justificativa or "").strip() or None
    # Reserva atomica antes do e-mail: dois cliques simultaneos mandam um e-mail so'. A condicao da reserva
    # (envio_reserva._CONDICAO) confere, no mesmo UPDATE, que a versao ainda e' a vigente e a medicao ainda envia.
    with db.mutacao(conn):
        # Uma confirmacao por fora entre a previa e a reserva tambem conta como envio.
        motivo = _recusa(conn, _medicao(conn, medicao_id))
        if motivo:
            raise ValueError(motivo)
        if _falha_entrega(conn, medicao_id)["falha_entrega"]:
            recusados = {r[0] for r in conn.execute(
                "SELECT d.destinatario, d.codigo FROM medicao_planilha_devolucoes d "
                "JOIN medicao_planilhas p ON p.id=d.planilha_id WHERE p.medicao_id=?", (medicao_id,))
                if destinatarios.endereco_errado(r["codigo"])}
            if recusados.intersection(x.strip().lower() for x in [*para, *copia, *(cco or [])]):
                raise ValueError("A entrega falhou nesse endereço. Corrija o destinatário antes de reenviar.")
        conn.execute(f"INSERT OR IGNORE INTO {TABELA} (medicao_id, planilha_id) VALUES (?,?)",
                     (medicao_id, pv["planilha_id"]))
        linha = conn.execute(f"SELECT id FROM {TABELA} WHERE planilha_id=?", (pv["planilha_id"],)).fetchone()
        envio_reserva.reservar(conn, TABELA, linha["id"], usuario["id"], None)
    rid = linha["id"]
    try:
        # o que vai e' lido de novo depois da reserva: peca anexada ou removida desde a previa recusa aqui
        m = _medicao(conn, medicao_id)
        c, familia, regras = _contexto(conn, m)
        # a familia do orgao tambem e' relida (gate Sol, #463): cadastro aplicado desde a previa nao manda o e-mail
        if familia in FAMILIAS_SEM_ENVIO:
            raise ValueError(SEM_ENVIO[familia])
        if canal(regras) == "portal":             # #954: o orgao passou a receber pelo portal desde a previa
            raise ValueError(NO_PORTAL)
        v = conn.execute("SELECT * FROM medicao_planilhas WHERE id=?", (pv["planilha_id"],)).fetchone()
        # a marca do cadastro e' lida de novo: mudou desde a previa, os anexos mudam e a conferencia recusa
        rotulados = _anexos(conn, c, m, dict(v), pv["numero_oficio"], tipos_no_oficio(familia, regras, c),
                            cartas_medicao.do_envio(conn, m, dict(v)))
        _conferir_anexos([{"nome": n, "tamanho": len(b), "sha256": hashlib.sha256(b).hexdigest()}
                          for n, b, _ in rotulados], pv["anexos"])
        # #954 (P14): a revisao sai como resposta no ultimo e-mail da medicao (a 1a versao abre a conversa)
        conversa = _conversa(conn, medicao_id)
        marca = {"hoje": hoje.isoformat(), "numero_oficio": pv["numero_oficio"], "pendencias": pv["pendencias"],
                 "justificativa": justificativa, "em_conversa": bool(conversa)}
        envio_id = correio.enviar_e_registrar(conn, usuario, TIPO_ENVIO, para, [x.strip() for x in copia if x.strip()],
                                              assunto, pleitos._html(corpo), [(n, b) for n, b, _ in rotulados],
                                              cco=cco, conversa=conversa["conversa_id"] if conversa else None,
                                              reserva=(TABELA, [rid]), marca=marca,
                                              falha={"chave": f"planilha:{medicao_id}", "medicao_id": medicao_id})
    except correio.EnvioNaoRegistrado:
        raise                                       # o e-mail saiu: a reserva fica e segura a repeticao
    except Exception:
        envio_reserva.liberar_com_retentativa(conn, TABELA, rid)    # nada saiu: destrava e sobe o erro
        raise
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_enviado(conn, usuario["id"], envio_id, [rid], marca)
    return envio_id


_MUDA_NO_ENVIO = ("estado", "valor_protocolado_centavos", "periodo_inicio", "periodo_fim", "planilha_enviada_em",
                  "planilha_envio_origem")


def _primeira_enviada(conn, v, dia: str, origem: str) -> dict:
    """A 1a versao enviada poe a medicao em `planilha_enviada`; devolve o que mudou, vazio quando ela ja' saiu do estado de
    antes do envio. O pedido congela no valor DESTA versao (a revisao registrada durante o e-mail nao entra). Congela pelo
    estado (medicoes.definir_valor recusa o pedido em planilha/carta), nao por `congelada`: esse marcador tambem congela o
    valor original do contrato, e a spec 2026-10-20 §2.1 so' congela o PEDIDO (revisor R3)."""
    cur = conn.execute(
        "UPDATE medicoes SET estado='planilha_enviada', planilha_enviada_em=?, planilha_envio_origem=?, "
        "valor_protocolado_centavos=?, valor_protocolado_origem='manual', periodo_inicio=?, "
        "periodo_fim=? WHERE id=? AND estado='planilha_gerada'",
        (dia, origem, v["valor_pedido_centavos"], v["periodo_inicio"], v["periodo_fim"], v["medicao_id"]))
    return {"estado": "planilha_enviada", "planilha_enviada_em": dia, "planilha_envio_origem": origem,
            "valor_protocolado_centavos": v["valor_pedido_centavos"], "periodo_inicio": v["periodo_inicio"],
            "periodo_fim": v["periodo_fim"]} if cur.rowcount else {}


def encerrar_versao(conn, usuario_id: int, rid: int) -> dict:
    """A versao da planilha/carta que a pessoa achou nos Enviados com a revisao ja' registrada
    (`envio_reserva.liberar_manual`): conta como enviada por fora no dia em que o envio comecou, com o mesmo efeito da
    conclusao do registro (`marcar_enviado`), e a revisao segue pendente. A versao vigente nao passa por aqui: tem o
    registro do envio por fora."""
    from app import medicao_planilhas
    linha = conn.execute(f"SELECT medicao_id, planilha_id, envio_reservado_em, envio_reservado_por FROM {TABELA} WHERE id=?",
                         (rid,)).fetchone()
    v = conn.execute("SELECT * FROM medicao_planilhas WHERE id=?", (linha["planilha_id"],)).fetchone()
    dia = tempo.para_local(datetime.datetime.fromisoformat(linha["envio_reservado_em"])).date().isoformat()
    m = _medicao(conn, linha["medicao_id"])
    primeira = _primeira_enviada(conn, v, dia, "externo")
    auditoria.registrar(conn, usuario_id, medicao_planilhas.ENVIO, "medicao", m["id"], {k: m[k] for k in _MUDA_NO_ENVIO}, {
        "origem": "externo", "versao": v["versao"], "planilha_id": v["id"], "enviado_em": dia, "meio": "E-mail",
        "reserva_encerrada": {"tabela": TABELA, "id": rid, "reservado_em": linha["envio_reservado_em"],
                              "reservado_por": linha["envio_reservado_por"]}, **primeira})
    if primeira:        # issue #590: o pedido do reajuste que nasceu com esta planilha/carta congela junto
        medicao_planilhas.congelar_reajuste_do_envio(conn, usuario_id, m, dia, "externo")
    return {"versao": v["versao"], "planilha_id": v["id"]}


def marcar_enviado(conn, usuario_id: int, envio_id: int, ids: list[int], marca: dict) -> None:
    """A marca final do envio da planilha/carta, dentro da mutacao de quem chama (como `protocolo.marcar_enviado`). O
    e-mail ja' saiu: nada aqui recusa. Medicao que mudou de estado no meio (cancelada por outra pessoa) nao desfaz o
    registro do envio: fica anotada na auditoria."""
    from app import medicao_planilhas
    for rid in ids:
        linha = conn.execute(f"SELECT medicao_id, planilha_id FROM {TABELA} WHERE id=?", (rid,)).fetchone()
        medicao_id = linha["medicao_id"]
        v = conn.execute("SELECT * FROM medicao_planilhas WHERE id=?", (linha["planilha_id"],)).fetchone()
        envio_reserva.liberar(conn, TABELA, rid)
        conn.execute(f"UPDATE {TABELA} SET envio_id=?, numero_oficio=?, justificativa=? WHERE id=?",
                     (envio_id, marca["numero_oficio"], marca["justificativa"], rid))
        conn.execute("INSERT OR IGNORE INTO envio_medicoes (envio_id, medicao_id) VALUES (?,?)", (envio_id, medicao_id))
        m = _medicao(conn, medicao_id)
        antes = {k: m[k] for k in _MUDA_NO_ENVIO}
        primeira = _primeira_enviada(conn, v, marca["hoje"], "sistema")
        depois = {"envio_id": envio_id, "versao": v["versao"], "planilha_id": v["id"],
                  "numero_oficio": marca["numero_oficio"], "pendencias": marca["pendencias"],
                  "justificativa": marca["justificativa"]}
        if marca["em_conversa"]:
            depois["na_conversa"] = _na_conversa(conn, envio_id)
        if primeira:
            depois |= primeira
        elif m["estado"] != "planilha_enviada":
            depois["nao_marcada"] = f"medição {medicoes.rotulo_estado(m['estado'])} durante o envio"
        auditoria.registrar(conn, usuario_id, "medicao.planilha_envio", "medicao", medicao_id, antes, depois)
        if primeira:
            # issue #590: o pedido do reajuste que nasceu com esta planilha/carta congela junto
            medicao_planilhas.congelar_reajuste_do_envio(conn, usuario_id, m, marca["hoje"], "sistema")

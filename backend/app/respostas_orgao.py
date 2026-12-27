"""Respostas do orgao lidas da conversa da planilha/carta enviada (issue #644, regra decidida em 10/11/2026).

O sistema le SO' a conversa que ele mesmo enviou. Aqui se decide QUAIS conversas: as dos envios da planilha/carta
(`medicao_planilha_envios`), do complemento (`medicao_complemento_envios`) e, desde a #957 (P11), da nota (envio
`protocolo`) e do espelho (`espelho`), ligados a' medicao por `envio_medicoes`; com a conversa gravada
(`envios.conversa_id`), de medicao ainda aberta. Cada conversa e' lida com a conta Microsoft de QUEM ENVIOU
(`correio.cliente`), nunca com conta de servico. Desde a #957 (P26, decisao do dono de 05/12/2026) o servidor le
sozinho, a cada `INTERVALO_SEG` (`rodada`, `agendar`), as conversas de todas as pessoas com conta conectada; a tela
continua chamando a leitura da propria pessoa ao entrar (`ler`). Como o Graph e' consultado mora em `correio.py`
(`consulta_da_conversa`).

A resposta avisa todos que operam medicoes, nao so' quem enviou: o visto e' de cada pessoa
(`medicao_respostas_vistas`, migracao 117). O e-mail que levou mais de uma medicao (nota ou espelho de Projeto e
Execucao) tem a resposta numa linha so', gravada na medicao de menor id, e ela aparece em todas as medicoes dele
(`envio_medicoes`).

Cada mensagem da conversa que nao e' de quem enviou vira uma linha em `medicao_respostas_orgao`: remetente, data e
hora, assunto, trecho inicial (ate' 500 caracteres, limpo pela #1016) e nomes dos anexos. O corpo inteiro nao e' gravado; dos anexos,
so' a planilha .xlsx (#954, decisao do dono em 06/12/2026): ela vai para `medicao_resposta_planilhas` e, quando o
leitor (`leitor_planilha`) acha nela o total da medicao, vira a proxima versao sozinha (`medicao_planilhas.usar_recebida`).
Na conversa do e-mail do espelho, que vai ao faturamento, o PDF anexado (a nota fiscal) tambem e' baixado (#996, decisao
do dono de 09/12/2026): passa pelo caminho do PDF arrastado no passo Notas (`notas.anexar_pdf`) e a nota fica lida,
conferida com o espelho, esperando o "Validar" (`notas.a_validar`); cada PDF vira uma linha em `medicao_resposta_notas`.
"""
import datetime
import json
import logging
import re
import threading
import time

from app import nome_obra
from app import (arquivos, auditoria, correio, db, envio_reserva, falhas_envio, frc, graph, leitor_planilha,
                 leitura_nfse, leitura_pdf, medicao_planilhas, notas, siga, tempo, texto_resposta)

log = logging.getLogger("app.respostas_orgao")

TRECHO_MAX = 500
INTERVALO_SEG = 600         # P26: o servidor le as conversas a cada 10 minutos
# Decisao do dono de 09/12/2026: no dia em que um espelho e' enviado, a conversa dele e' lida de minuto em minuto (a
# nota do faturamento costuma chegar no mesmo dia e o envio ao orgao espera por ela); as outras seguem a cada 10
INTERVALO_ESPELHO_SEG = 60
# P11: envios ligados a' medicao por `envio_medicoes`; #1017: a resposta ao pedido sai na conversa da nota, pela caixa de
# quem clica, e e' lida tambem com a conta dela
TIPOS_DA_MEDICAO = ("protocolo", "espelho", "resposta_pedido")
# Os envios ao orgao que so' juntam documentos ao anterior: a conversa dele continua esperando resposta (`sem_leitura`)
ACRESCENTAM = ("planilha_complemento", "resposta_pedido")
EM_ANALISE = ("planilha_gerada", "planilha_enviada")
ESTADOS_FECHADOS = ("recebida", "cancelada", "desistida")
# #1017: o pedido que chega na conversa da nota (ou na da resposta a ele) se responde pelo sistema nela; o da conversa
# da planilha continua pelo complemento (#954)
CONVERSA_DA_NOTA = ("protocolo", "resposta_pedido")
ENVIOS_DO_PEDIDO = "medicao_resposta_pedido_envios"     # #1017: uma linha por e-mail de `resposta_pedido`
_CAMPOS = ("id, medicao_id, envio_id, remetente, remetente_nome, recebida_em, assunto, trecho, anexos, criado_em, "
           "siga_processo_id, classificacao, classificacao_texto, classificada_em")


def _sem_repetir(nomes: list[str]) -> list[str]:
    """Dois PDFs de mesmo nome no mesmo e-mail sao dois arquivos: o segundo ganha "(2)", na lista dos anexos e na linha da
    nota dele, para nenhum sumir atras do outro. O nome que ja' existe no e-mail nao se toma."""
    out, usados = [], set()
    for nome in nomes:
        novo, n = nome, 1
        raiz, ponto, ext = nome.rpartition(".")
        while nome.lower().endswith(".pdf") and (novo in usados or (n > 1 and novo in nomes)):
            n += 1
            novo = f"{raiz} ({n}){ponto}{ext}"
        usados.add(novo)
        out.append(novo)
    return out


def _linha(r) -> dict:
    d = dict(r)
    # #1016: o trecho gravado antes da limpeza tambem sai limpo, na leitura, sem regravar o que foi lido
    d["trecho"] = texto_resposta.limpar(d.get("trecho"))
    try:
        d["anexos"] = _sem_repetir([str(x) for x in json.loads(d["anexos"] or "[]")])
    except ValueError:
        d["anexos"] = []
    # quem escreveu foi o servidor de e-mail, nao o orgao: a tela diz o que ele avisou, sem pedir classificacao
    d["aviso_automatico"] = correio.tipo_do_aviso(d.get("remetente"), d.get("assunto"))
    d["ausencia"] = bool(_AUSENCIA.match(d.get("assunto") or ""))
    return d


# As conversas em que a conexao caiu na ultima vez: vao para o fim da leitura seguinte, para a que cai sempre nao segurar as
# outras. So' na memoria: depois de religar o servidor, a ordem recomeca do zero
_SEM_RESPOSTA: set[str] = set()

TETO_PLANILHA = correio.MAX_TOTAL      # o mesmo da planilha anexada a' mao (api_medicoes.TETO_PLANILHA)
PRAZO_DA_PLANILHA_S = 120.0        # ninguem espera na tela: a fila cabe no prazo, para o motivo nao ser o servidor ocupado
TETO_PDF = arquivos.TETO_BYTES          # #996: o mesmo do PDF de nota arrastado (api_notas._bytes_validados)
ENVIO_DO_FATURAMENTO = "espelho"        # #996: a conversa do e-mail do espelho, respondida pelo faturamento
# o "quem fez" da nota que chegou pela resposta: ninguem clicou; a auditoria grava "pelo sistema"
_SISTEMA = {"id": None, "perfil": ""}
# segunda revisao da #996: com mais de uma medicao no e-mail, a nota so' se liga com prova (ADR 0005)
NAO_CASA = "a nota não casa com nenhuma medição deste e-mail: anexe na medição certa"
NAO_LIDA_VARIAS = "a nota não foi lida e o e-mail levou mais de uma medição: anexe na medição certa"
JA_ANEXADA = "o PDF já estava anexado à medição"
# a nota de consorciada nao vira linha de `notas_fiscais` (so' a Lotufo tem coligada no RM): fica o PDF, que a FRC soma
DA_CONSORCIADA = "nota de consorciada: anexada para a FRC"
DE_OUTRA_EMPRESA = "o emissor da nota não é a Lotufo"
CANCELADA = "a nota está cancelada"
TENTATIVAS_PDF = 3      # o download que o Graph recusa tenta de novo nas leituras seguintes, ate' este numero
TENTATIVA = "medicao.resposta_nota_tentativa"
_MOTIVO_DA_LEITURA = {"sem-texto": "o PDF não tem texto", "leiaute-desconhecido": "o leiaute da nota ainda não é reconhecido",
                      "sem-numero": "a nota está sem número", "fatura": "não é nota fiscal"}


def _motivo_da_leitura(motivo: str) -> str:
    if leitura_nfse.MAIS_DE_UMA.search(motivo):
        return "o PDF traz mais de uma nota: anexe um PDF para cada uma"
    return _MOTIVO_DA_LEITURA.get(motivo, "a nota não foi lida")


def _planilhas(conn, resposta_ids: list[int]) -> dict[int, list[dict]]:
    """As planilhas .xlsx guardadas das respostas, por resposta: a versao que viraram, ou por que nao viraram
    (`motivo` do leitor) e se ainda podem virar (`recusa` None). A recusa e' a da medicao em que a planilha foi
    guardada (a da resposta)."""
    por_resposta: dict[int, list[dict]] = {}
    if not resposta_ids:
        return por_resposta
    marcas = ",".join("?" * len(resposta_ids))
    for r in conn.execute("SELECT rp.*, p.versao, r.recebida_em FROM medicao_resposta_planilhas rp "
                          "JOIN medicao_respostas_orgao r ON r.id=rp.resposta_id LEFT JOIN medicao_planilhas p "
                          f"ON p.id=rp.planilha_id WHERE rp.resposta_id IN ({marcas}) ORDER BY rp.id", resposta_ids):
        a = dict(r)
        recusa = None if a["versao"] else medicao_planilhas.recusa_da_recebida(conn, a["medicao_id"], a)
        # a planilha que se pode usar, mas e' de uma resposta anterior a' versao vigente, ou do mesmo dia do envio dela por
        # fora: a tela diz qual versao e' e em qual dos dois casos esta'
        nova = medicao_planilhas.mais_nova_que_a_resposta(conn, a["medicao_id"], a["recebida_em"]) \
            if a["versao"] is None and recusa is None else None
        mesmo_dia = nova is not None and medicao_planilhas.mesmo_dia_do_envio_por_fora(conn, a["medicao_id"], a["recebida_em"])
        por_resposta.setdefault(a["resposta_id"], []).append({
            "id": a["id"], "nome": a["nome"], "tamanho": a["tamanho"], "versao": a["versao"],
            "baixada": a["arquivo"] is not None,
            "valor_lido_centavos": a["valor_lido_centavos"], "motivo": a["motivo"], "recusa": recusa,
            "chegou_antes_da": None if mesmo_dia else nova, "mesmo_dia_da": nova if mesmo_dia else None})
    return por_resposta


# As respostas que aparecem numa medicao: as gravadas nela e as dos e-mails que a levaram junto com outra (#957)
_DA_MEDICAO = ("(r.medicao_id=? OR r.envio_id IN (SELECT envio_id FROM envio_medicoes WHERE medicao_id=?))")


def da_medicao(conn, medicao_id: int) -> list[dict]:
    """As respostas da medicao, da mais nova para a mais antiga, com as planilhas .xlsx guardadas (#954). Entram as do
    e-mail que levou esta medicao junto com outra (#957)."""
    linhas = [_linha(r) for r in conn.execute(
        f"SELECT {', '.join('r.' + c.strip() for c in _CAMPOS.split(','))}, e.tipo AS envio_tipo, "
        f"u.nome AS classificada_por, e.tipo<>'{ENVIO_DO_FATURAMENTO}' AND {_DA_EMPRESA} AS da_empresa FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id "
        "LEFT JOIN usuarios u ON u.id=r.classificada_por "
        f"WHERE {_DA_MEDICAO} ORDER BY r.recebida_em DESC, r.id DESC", (medicao_id, medicao_id))]
    ids = [x["id"] for x in linhas]
    planilhas = _planilhas(conn, ids)
    anexados: dict[int, list[dict]] = {}
    if ids:
        # so' os da classificacao vigente: trocar de "Outros" e voltar nao traz de volta os documentos de antes
        # (eles ficam gravados e na auditoria)
        for a in conn.execute("SELECT a.id, a.resposta_id, a.nome, a.tamanho FROM medicao_resposta_arquivos a "
                              "JOIN medicao_respostas_orgao r ON r.id=a.resposta_id "
                              f"WHERE a.resposta_id IN ({','.join('?' * len(ids))}) AND r.classificacao='outros' "
                              "AND a.id=r.classificacao_arquivo_id ORDER BY a.id", ids):
            anexados.setdefault(a["resposta_id"], []).append({"id": a["id"], "nome": a["nome"],
                                                              "tamanho": a["tamanho"]})
    abertos = {r["resposta_id"] for r in _pedidos_em_aberto(conn) if r["medicao_id"] == medicao_id}
    notas_lidas = _notas_das_respostas(conn, ids)
    retidos = envios_retidos(conn, ids)
    out = []
    for x in linhas:
        aberto = x["id"] in abertos
        out.append({**x, "da_empresa": bool(x["da_empresa"]), "planilhas": planilhas.get(x["id"], []), "arquivos": anexados.get(x["id"], []),
                    "notas": notas_lidas.get(x["id"], []), "pedido_aberto": aberto,
                    # #1017: como o pedido fechou (sem trocar a classificacao) e se ele se responde pelo sistema
                    "atendimento": None if aberto else atendimento(conn, medicao_id, x["id"]),
                    "responde_pelo_sistema": aberto and x["classificacao"] == "pediu_documento"
                    and x["envio_tipo"] in CONVERSA_DA_NOTA,
                    "reserva": retidos.get(x["id"])})
    return out


def envios_retidos(conn, resposta_ids: list[int]) -> dict[int, dict]:
    """#1017: a resposta com documento reservada e nao concluida de cada pedido (`envio_reserva.leitura`), para o cartao
    mostrar o aviso sem abrir a janela."""
    if not resposta_ids:
        return {}
    linhas = conn.execute(f"SELECT id, resposta_id FROM {ENVIOS_DO_PEDIDO} WHERE envio_id IS NULL "
                          "AND envio_reservado_em IS NOT NULL "
                          f"AND resposta_id IN ({','.join('?' * len(resposta_ids))})", resposta_ids).fetchall()
    return {r["resposta_id"]: envio_reserva.leitura(conn, ENVIOS_DO_PEDIDO, r["id"]) for r in linhas}


def _notas_das_respostas(conn, resposta_ids: list[int]) -> dict[int, list[dict]]:
    """#996: os PDFs da resposta do faturamento, por resposta: a nota que cada um virou (e em que medicao), ou o motivo
    de nao ter virado."""
    por_resposta: dict[int, list[dict]] = {}
    if not resposta_ids:
        return por_resposta
    for r in conn.execute(
            "SELECT rn.id, rn.resposta_id, rn.medicao_id, rn.nome, rn.documento_id, rn.nota_id, rn.motivo, "
            "n.numero_int AS numero, n.emissao, COALESCE(n.valor_pdf_centavos, n.valor_centavos) AS valor_centavos "
            "FROM medicao_resposta_notas rn LEFT JOIN notas_fiscais n ON n.id=rn.nota_id "
            f"WHERE rn.resposta_id IN ({','.join('?' * len(resposta_ids))}) ORDER BY rn.id", resposta_ids):
        por_resposta.setdefault(r["resposta_id"], []).append(dict(r))
    return por_resposta


def planilha(conn, medicao_id: int, anexo_id: int) -> dict | None:
    """A planilha guardada de uma resposta, so' se for da medicao pedida (para baixar: o caminho nunca sai)."""
    r = conn.execute("SELECT rp.nome, rp.arquivo FROM medicao_resposta_planilhas rp JOIN medicao_respostas_orgao r "
                     f"ON r.id=rp.resposta_id WHERE rp.id=? AND {_DA_MEDICAO} AND rp.arquivo IS NOT NULL",
                     (anexo_id, medicao_id, medicao_id)).fetchone()
    return dict(r) if r else None


def _para_o_leitor(conn, medicao_id: int) -> dict:
    """`medicao_planilhas.para_o_leitor`, com o nº que o e-mail ao orgao leva, tambem no nome da planilha."""
    from app import medicoes
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    return medicao_planilhas.para_o_leitor(conn, m["contrato_id"], m["numero"], medicoes.no_orgao(conn, m)["numero"], m["competencia"])


def _ler_planilhas(c, msg: dict, numero: int, tipo: str = "execucao", para_o_leitor: dict | None = None) -> list[dict]:
    """Baixa as .xlsx da mensagem (fora da transacao) e le o total da medicao `numero` em cada uma. Grava o arquivo
    pelo hash; a linha so' entra junto com a resposta. A que nao se baixa (grande demais, anexo recusado) ou nao se
    grava fica so' com o nome e o motivo: a resposta entra de qualquer jeito (segunda revisao da #954). Na conversa do
    reajuste atrasado (#966), a planilha e' a de reajuste: le-se o total do reajuste, nao o da medicao. `para_o_leitor`: o nº
    dela no orgao, que o nome do arquivo que mandamos leva, e o que a separa da de outra medicao."""
    chave = "reajuste" if tipo == "reajuste" else "medicao"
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
            lido = leitor_planilha.ler_com_limite([(nome, dados)], numero, prazo=PRAZO_DA_PLANILHA_S, **(para_o_leitor or {}))[chave]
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
    versao, resposta anterior a' vigente) so' fica registrada no log; a planilha fica na resposta com o botao."""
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


# As linhas do sino de uma medicao: o que pessoas escreveram e o que o servidor de e-mail avisou (nao entregue, atraso)
# do e-mail ao orgao e do espelho. Cada uma tem o seu passo e o seu visto. A de um colega, do dominio de quem enviou, nao e'
# do orgao ('empresa'), nem a de outra pessoa de fora (a consorciada em copia: 'terceiro'), e a resposta automatica de quem
# esta' fora nao e' de ninguem ('ausencia'). A do faturamento ao espelho aparece noutro passo, e tem a linha dela
_DOMINIO = "lower(substr({0}, instr({0}, '@')+1))"
_DA_EMPRESA = f"{_DOMINIO.format('r.remetente')}={_DOMINIO.format('e.remetente')}"
_GRUPO = (f"CASE WHEN {correio.sql_aviso_automatico('r.remetente')} THEN "
          f"CASE WHEN e.tipo='{ENVIO_DO_FATURAMENTO}' THEN 'devolucao_espelho' ELSE 'devolucao' END "
          "WHEN ausencia(r.assunto) THEN 'ausencia' "
          f"WHEN e.tipo='{ENVIO_DO_FATURAMENTO}' THEN 'faturamento' WHEN {_DA_EMPRESA} THEN 'empresa' "
          f"WHEN NOT do_orgao(r.remetente, e.remetente, e.para, e.copia, e.cco) THEN 'terceiro' "
          "ELSE 'resposta' END")


def _dominios_do_orgao(remetente: str, para: str | None, *copias: str | None) -> set[str]:
    """Os dominios do orgao no e-mail: os de fora da empresa que estao no Para (a consorciada vai em copia); sem nenhum
    ali, os das copias."""
    empresa = _dominio(remetente)
    return ({_dominio(x) for x in _destinos(para)} - {empresa}) or ({_dominio(x) for x in _destinos(*copias)} - {empresa})


def _do_orgao(de: str, remetente: str, para: str | None, *copias: str | None) -> bool:
    """Quem escreveu na conversa, `de`, e' do orgao: do dominio de um dos enderecos do Para, ou de outro orgao publico."""
    dominio, orgao = _dominio(de), _dominios_do_orgao(remetente, para, *copias)
    return dominio != _dominio(remetente) and (not orgao or dominio in orgao or dominio.endswith(".gov.br"))


def com_grupo(conn):
    """As funcoes de `_GRUPO`: `ausencia`, o assunto da resposta automatica de quem esta' fora, e `do_orgao`."""
    conn.create_function("ausencia", 1, lambda assunto: bool(_AUSENCIA.match(assunto or "")), deterministic=True)
    conn.create_function("do_orgao", 5, _do_orgao, deterministic=True)
    return conn


def nao_vistas(conn, usuario_id: int) -> list[dict]:
    """As respostas que a pessoa ainda nao viu, de qualquer envio (#957, P26: a resposta avisa todos que operam
    medicoes), uma linha por medicao e grupo (`_GRUPO`; duas respostas da mesma medicao sao um aviso so', e o e-mail
    devolvido nao entra na conta de quem respondeu), da resposta mais nova para a mais antiga. `ate` e' a ultima resposta da linha: a tela devolve esse numero ao marcar, e a resposta que chegar
    depois continua avisando. Resposta registrada antes do cadastro da pessoa nao avisa (migracao 117)."""
    from app import medicoes
    saida = []
    for r in com_grupo(conn).execute(
            f"SELECT r.medicao_id, m.contrato_id, m.numero, m.tipo, {nome_obra.COLUNAS}, c.orgao AS orgao_texto, "
            "o.familia, o.chave, o.nome, COUNT(*) AS respostas, MAX(r.id) AS ate, MAX(r.recebida_em) AS recebida_em, "
            f"MIN(e.tipo='espelho') AS so_faturamento, {_GRUPO} AS grupo, "
            "GROUP_CONCAT(r.assunto, char(10)) AS assuntos, GROUP_CONCAT(r.id) AS ids "
            "FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id JOIN medicoes m ON m.id=r.medicao_id "
            "JOIN contratos c ON c.id=m.contrato_id LEFT JOIN orgaos o ON o.id=c.orgao_id "
            "JOIN usuarios u ON u.id=? "
            "WHERE r.criado_em >= u.criado_em AND NOT EXISTS (SELECT 1 FROM medicao_respostas_vistas v "
            "WHERE v.resposta_id=r.id AND v.usuario_id=u.id) GROUP BY r.medicao_id, grupo HAVING grupo<>'ausencia' "
            "ORDER BY MAX(r.recebida_em) DESC, MAX(r.id) DESC", (usuario_id,)):
        orgao, _ = medicoes.contratante(r["familia"], r["chave"], r["nome"], r["orgao_texto"])
        # o espelho vai ao faturamento (#957, P11): quem responde ali e' ele, nao o orgao
        # #996: a do faturamento leva ao passo Notas, onde a nota que ela trouxe espera o "Validar"
        saida.append({"medicao_id": r["medicao_id"], "contrato_id": r["contrato_id"],
                      "orgao": "Faturamento" if r["so_faturamento"] else orgao,
                      "faturamento": bool(r["so_faturamento"]),
                      **nome_obra.campos(r), "numero": r["numero"], "tipo": r["tipo"], "respostas": r["respostas"],
                      # `ids`: as que a pessoa ainda nao viu; o aviso so' sai sozinho quando todas passaram pela tela dela
                      "ate": r["ate"], "ids": sorted(int(x) for x in r["ids"].split(",")), "recebida_em": r["recebida_em"],
                      # `nao_entregue`: ao menos um endereco voltou (o aviso pode ser so' de atraso)
                      "grupo": r["grupo"],
                      # a mensagem do colega diz quem escreveu
                      "quem": conn.execute("SELECT COALESCE(NULLIF(remetente_nome, ''), remetente) FROM medicao_respostas_orgao "
                                           "WHERE id=?", (r["ate"],)).fetchone()[0],
                      "nao_entregue": r["grupo"].startswith("devolucao") and any(
                          map(correio.assunto_de_nao_entrega, (r["assuntos"] or "").split("\n")))})
    return saida


def marcar_vistas(conn, usuario_id: int, medicao_id: int, ate: int, grupo: str | None = None) -> int:
    """Marca como vistas PELA PESSOA as respostas gravadas na medicao (ate' a de numero `ate`), as mesmas que o aviso
    dela no sino junta (`nao_vistas` agrupa por `r.medicao_id` e `grupo`; sem grupo, todas); devolve quantas marcou. A resposta do e-mail que levou
    esta medicao junto com outra, gravada na outra, segue com o aviso da outra. A resposta continua na pagina da medicao e continua
    avisando as outras pessoas que ainda nao a viram."""
    com_grupo(conn)
    with db.mutacao(conn):
        return conn.execute(
            "INSERT OR IGNORE INTO medicao_respostas_vistas (resposta_id, usuario_id) "
            "SELECT r.id, ? FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id "
            f"WHERE r.medicao_id=? AND r.id<=? AND (? IS NULL OR {_GRUPO}=?)",
            (usuario_id, medicao_id, ate, grupo, grupo)).rowcount


def conversas_a_ler(conn, usuario_id: int) -> list[dict]:
    """Os envios cuja conversa a pessoa pode ler: os DELA, com conversa gravada, de medicao que nao foi recebida,
    cancelada nem desistida: planilha/carta, complemento e, desde a #957 (P11), nota e espelho. O e-mail da nota ou
    do espelho que levou mais de uma medicao vem uma vez so', com a medicao aberta de menor id. `da_analise`: a conversa
    da planilha (a carta e o complemento), a unica em que a resposta liga o processo do SIGA da analise e traz a
    planilha que vira versao sozinha; na da nota o link e' o do pagamento, e o espelho e' do faturamento."""
    return _conversas_abertas(conn, usuario_id)


def _conversas_abertas(conn, usuario_id: int | None = None) -> list[dict]:
    """As de `conversas_a_ler`; sem pessoa, as de todo mundo, com o `usuario_id` de quem enviou cada uma."""
    marcas = ",".join("?" * len(ESTADOS_FECHADOS))
    tipos = ",".join("?" * len(TIPOS_DA_MEDICAO))
    # #954: o complemento sai na mesma conversa; quem o enviou (outra pessoa) le a conversa pela propria caixa
    return [dict(r) for r in conn.execute(
        "SELECT envio_id, x.conversa_id, x.remetente, v.para, v.copia, v.cco, medicao_id, m.numero, m.tipo, x.da_analise, x.envio_tipo, x.usuario_id FROM ("
        "SELECT e.id AS envio_id, e.conversa_id, e.remetente, pe.medicao_id, e.usuario_id, 1 AS da_analise, "
        "e.tipo AS envio_tipo FROM medicao_planilha_envios pe JOIN envios e ON e.id=pe.envio_id UNION ALL "
        "SELECT e.id, e.conversa_id, e.remetente, ce.medicao_id, e.usuario_id, 1, e.tipo "
        "FROM medicao_complemento_envios ce JOIN envios e ON e.id=ce.envio_id UNION ALL "
        "SELECT e.id, e.conversa_id, e.remetente, MIN(em.medicao_id), e.usuario_id, 0, e.tipo FROM envio_medicoes em "
        "JOIN envios e ON e.id=em.envio_id JOIN medicoes mm ON mm.id=em.medicao_id "
        f"WHERE e.tipo IN ({tipos}) AND mm.estado NOT IN ({marcas}) GROUP BY e.id) x "
        "JOIN medicoes m ON m.id=x.medicao_id JOIN envios v ON v.id=x.envio_id "
        "WHERE (? IS NULL OR x.usuario_id=?) AND x.conversa_id IS NOT NULL AND x.conversa_id<>'' "
        f"AND m.estado NOT IN ({marcas}) ORDER BY x.envio_id",
        (*TIPOS_DA_MEDICAO, *ESTADOS_FECHADOS, usuario_id, usuario_id, *ESTADOS_FECHADOS))]


def _pode_ler(usuario_id: int) -> bool:
    cfg = correio.configuracao()
    return bool(cfg["simulador"]) or bool(cfg["client_id"] and correio.conectado(usuario_id))


OUTRO_LINK, LINK_MANTIDO = "medicao.siga_outro_link", "medicao.siga_link_mantido"


def outros_links(conn, contrato_id: int) -> dict[int, dict]:
    """As medicoes da obra em que o orgao mandou, numa resposta, outro link do SIGA, diferente do processo que ja' estava
    ligado: {medicao_id: {link, em, resposta_id}}. O sistema nao troca sozinho (o e-mail pode citar um processo antigo): a
    pagina diz e a pessoa troca, ou mantem o de agora (`manter_o_link`). Vale o ultimo; trocado, mantido ou com a medicao
    encerrada, sai."""
    out = {}
    for r in conn.execute(
            "SELECT m.id, a.id AS evento, json_extract(a.depois, '$.link') AS link, json_extract(a.depois, '$.codigo') AS codigo, "
            "json_extract(a.depois, '$.recebida_em') AS em, json_extract(a.depois, '$.resposta_id') AS resposta_id FROM medicoes m "
            "JOIN audit_log a ON a.id=(SELECT MAX(x.id) FROM audit_log x WHERE x.entidade='medicao' "
            "AND x.entidade_id=CAST(m.id AS TEXT) AND x.acao=?) "
            f"WHERE m.contrato_id=? AND m.estado NOT IN ({','.join('?' * len(ESTADOS_FECHADOS))}) "
            "AND NOT EXISTS (SELECT 1 FROM audit_log y WHERE y.entidade='medicao' AND y.entidade_id=CAST(m.id AS TEXT) AND y.acao=? "
            "AND y.id>a.id)", (OUTRO_LINK, contrato_id, *ESTADOS_FECHADOS, LINK_MANTIDO)):
        # o que ja' e' o da medicao, ou que entretanto foi para outra, nao se oferece
        if conn.execute("SELECT 1 FROM siga_processos WHERE medicao_id=? AND codigo=?", (r["id"], r["codigo"])).fetchone() is None \
                and siga.link_livre(conn, r["id"], r["link"]):
            out[r["id"]] = {"link": r["link"], "em": r["em"], "resposta_id": r["resposta_id"]}
    return out


def manter_o_link(conn, usuario_id: int, medicao_id: int, link: str) -> None:
    """A pessoa conferiu o outro link do SIGA (`outros_links`) e fica com o processo de agora."""
    with db.mutacao(conn):
        contrato = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
        outro = outros_links(conn, contrato).get(medicao_id)
        if outro is None or outro["link"] != link:
            raise ValueError("O link do SIGA desta medição mudou enquanto a página estava aberta: confira de novo")
        auditoria.registrar(conn, usuario_id, LINK_MANTIDO, "medicao", medicao_id, None, {"link": link})


def _outro_link(conn, medicao_id: int, link: str) -> str | None:
    """O codigo do link, quando a medicao ja' tem outro processo do SIGA e este poderia ser o dela."""
    try:
        codigo = siga.extrair_codigo(link)
    except ValueError:
        return None
    tem = {r[0] for r in conn.execute("SELECT codigo FROM siga_processos WHERE medicao_id=? AND protocolo_id IS NULL "
                                      "AND codigo IS NOT NULL", (medicao_id,))}
    return codigo if codigo and tem and codigo not in tem and siga.link_livre(conn, medicao_id, link) else None


def _protocolo_siga(conn, medicao_id: int, link: str) -> int | None:
    """Issue #667: o link de acompanhamento do SIGA no corpo da resposta cria (ou liga) o processo da medicao, pelo
    caminho do link colado no passo de analise (`siga.acompanhar_link_da_medicao`, sem usuario: ninguem colou). -> id
    do processo, ou None quando a resposta nao e' o protocolo: codigo ligado a outra medicao, ou a
    medicao ja' tem OUTRO processo com codigo (o que foi gravado antes nao e' trocado por um e-mail: a resposta que
    cita um texto antigo traria o link antigo de volta). Nunca levanta: a resposta entra de qualquer jeito."""
    try:
        codigo = siga.extrair_codigo(link)
        if conn.execute("SELECT 1 FROM siga_processos WHERE medicao_id=? AND protocolo_id IS NULL "
                        "AND codigo IS NOT NULL AND codigo<>?", (medicao_id, codigo)).fetchone():
            return None
        return siga.acompanhar_link_da_medicao(conn, None, medicao_id, link)
    except (ValueError, LookupError) as e:
        log.info("link do SIGA na resposta da medicao %s nao virou processo: %s", medicao_id, e)
        return None


def _link_da_leitura(conn, medicao_id: int, mensagens: list[dict]) -> tuple[str | None, str | None]:
    """(id da mensagem, link do SIGA) que vale entre as respostas novas da conversa: o da mais nova que traz um link ainda
    nao escrito antes ("desconsiderar o anterior, o certo e' este"). `mensagens`: a conversa inteira, na ordem em que foi
    escrita: a que so' cita um link de antes nao o traz de volta, nem quando a de antes ja' foi gravada por outra leitura.
    O link ligado a outra medicao, ou que a pessoa corrigiu, nao conta (`siga.link_livre`). Quando o da outra se solta e o
    orgao o repete, a medicao ainda sem processo fica com ele: vale a nova mais recente e, dos links dela, o que o orgao
    escreveu por ultimo. (None, None): nenhuma nova traz."""
    vale, repetido, escritos = (None, None), (None, None), {}
    for msg in mensagens:
        links = {siga.extrair_codigo(x): x for x in siga.links_no_texto(msg["texto"])}
        livres = [codigo for codigo, x in links.items() if siga.link_livre(conn, medicao_id, x)]
        inedito = next((codigo for codigo in livres if codigo not in escritos), None)
        for codigo in links:
            escritos.setdefault(codigo, len(escritos))          # a ordem em que cada um apareceu na conversa
        if not livres or conn.execute("SELECT 1 FROM medicao_respostas_orgao WHERE mensagem_id=?", (msg["id"],)).fetchone():
            continue
        repetido = (msg["id"], links[max(livres, key=escritos.get)])
        if inedito:
            vale = (msg["id"], links[inedito])
    com_processo = conn.execute("SELECT 1 FROM siga_processos WHERE medicao_id=? AND protocolo_id IS NULL AND codigo IS NOT "
                                "NULL", (medicao_id,)).fetchone()
    return vale if vale[0] or com_processo else repetido


def ler(conn, usuario: dict, so_envios: set[int] | None = None) -> list[dict]:
    """Le as conversas de `conversas_a_ler` e registra as respostas novas; devolve as registradas agora. Sem conta
    Microsoft conectada, sem envio a ler ou com o Graph fora do ar: lista vazia, sem erro (a tela chama sozinha).
    `so_envios`: so' as conversas desses envios (a leitura de minuto em minuto do espelho do dia)."""
    if not _pode_ler(usuario["id"]):
        return []
    envios = conversas_a_ler(conn, usuario["id"])
    if so_envios is not None:
        envios = [e for e in envios if e["envio_id"] in so_envios]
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
    sem_resposta = 0
    for envio in sorted(envios, key=lambda e: e["conversa_id"] in _SEM_RESPOSTA):
        # #954: a revisao e o complemento saem na mesma conversa; ela e' lida uma vez so', pelo primeiro envio
        if envio["conversa_id"] in lidas:
            continue
        lidas.add(envio["conversa_id"])
        try:
            # na ordem em que foram escritas: a caixa devolve em qualquer ordem, e a ultima planilha do orgao e' a que vale
            mensagens = sorted(c.mensagens_da_conversa(envio["conversa_id"]), key=lambda m: m["recebida_em"] or "")
        except (graph.ErroGraph, ValueError) as e:
            log.info("conversa do envio %s nao foi lida: %s", envio["envio_id"], e)
            if isinstance(e, graph.TokenRecusado):      # P26: "precisa reconectar" no sino e no avatar (ADR 0029)
                _marcar_recusa(conn, usuario["id"])
            if isinstance(e, graph.ConexaoCaiu):        # so' a segunda seguida diz que a rede caiu
                _SEM_RESPOSTA.add(envio["conversa_id"])
                sem_resposta += 1
                if sem_resposta < 2:
                    continue
            if isinstance(e, graph.ErroGraph) and e.status is None and not isinstance(e, graph.RespostaIlegivel):
                break       # sem resposta do Graph (rede, token): nao insiste nas outras conversas; a tela chama de novo
            sem_resposta = 0
            continue
        sem_resposta = 0
        _SEM_RESPOSTA.discard(envio["conversa_id"])
        # #954: quem mandou a revisao ou o complemento na mesma conversa (outra pessoa da empresa) nao e' o orgao
        do_sistema = {(r[0] or "").lower() for r in conn.execute(
            "SELECT DISTINCT remetente FROM envios WHERE conversa_id=?", (envio["conversa_id"],))}
        # #1017 (decisao do dono de 16/12/2026): a mensagem da propria empresa na conversa, mandada pelo Outlook, fecha o
        # pedido do orgao que chegou antes dela. Grava-se so' quem e quando, nunca o corpo. Conta tambem o colega do
        # dominio de quem enviou (em copia, responde pela caixa dele); a mensagem dele continua entrando como resposta,
        # como antes. Na conversa do espelho, nao: la' quem responde e' o faturamento, da mesma empresa (#996).
        # O aviso do servidor de e-mail (nao entregue) e a ausencia automatica nao sao mensagem de ninguem, mesmo no
        # dominio da empresa
        empresa = _dominio(envio["remetente"])
        nossas = [msg for msg in mensagens if msg["id"] and msg["de"] and msg["recebida_em"]
                  and not correio.aviso_automatico(msg["de"]) and not _AUSENCIA.match(msg["assunto"] or "")
                  and (msg["de"] in proprias or msg["de"] == (envio["remetente"] or "").lower() or msg["de"] in do_sistema
                       or (empresa and _dominio(msg["de"]) == empresa and envio["envio_tipo"] != ENVIO_DO_FATURAMENTO))]
        if nossas:      # so' as que ainda nao estao gravadas: a leitura de minuto em minuto nao abre escrita a toa
            ja = {r[0] for r in conn.execute(
                "SELECT mensagem_id FROM medicao_mensagens_proprias WHERE conversa_id=?", (envio["conversa_id"],))}
            nossas = [m for m in nossas if m["id"] not in ja]
        if nossas:
            with db.mutacao(conn):
                conn.executemany(
                    "INSERT OR IGNORE INTO medicao_mensagens_proprias (conversa_id, mensagem_id, remetente, enviada_em, "
                    "lida_por) VALUES (?,?,?,datetime(?),?)",
                    [(envio["conversa_id"], m["id"], m["de"], m["recebida_em"], usuario["id"]) for m in nossas])
        recebidas = [m for m in mensagens if m["id"] and m["de"] and m["recebida_em"] and m["de"] not in proprias
                     and m["de"] != (envio["remetente"] or "").lower() and m["de"] not in do_sistema]
        # Na conversa da nota e do espelho, nao (#957, segunda revisao): la' o link seria o do pagamento
        # O do orgao ganha do que um colega ou a consorciada cita: o deles pode ser de outra obra, e so' serve a' medicao que
        # ainda nao tem processo
        de_gente = [m for m in recebidas if not correio.aviso_automatico(m["de"])] if envio["da_analise"] else []
        do_orgao = [m for m in de_gente if _do_orgao(m["de"], envio["remetente"], envio["para"], envio["copia"], envio["cco"])]
        com_link, link = _link_da_leitura(conn, envio["medicao_id"], do_orgao)
        link_do_orgao = com_link is not None
        if not link_do_orgao:
            com_link, link = _link_da_leitura(conn, envio["medicao_id"], de_gente)
        for msg in recebidas:
            de = msg["de"]
            # #996: so' na conversa do espelho e com medicao em que a nota ainda se valida (espelho ou nota emitida)
            # o aviso automatico fica registrado (o e-mail pode nao ter chegado), mas os anexos dele nao sao do orgao nem
            # do faturamento: nada vira versao, nota ou processo
            automatico = correio.aviso_automatico(de)
            da_nota = (_medicoes_da_nota(conn, envio)
                       if envio["envio_tipo"] == ENVIO_DO_FATURAMENTO and not automatico else [])
            faturamento = bool(da_nota)
            ja = conn.execute("SELECT id, anexos FROM medicao_respostas_orgao WHERE mensagem_id=?", (msg["id"],)).fetchone()
            if ja is not None:
                # #996: a resposta do faturamento gravada antes do PDF ser baixado (ou cuja busca nao terminou) tem o
                # PDF buscado agora, nesta mesma consulta; so' enquanto a medicao estiver aberta (`conversas_a_ler`)
                # a leitura de minuto em minuto (`so_envios`) nao refaz o PDF pendente: as 3 tentativas ficam com a
                # rodada inteira e com a tela, espalhadas no tempo (segunda revisao, 09/12/2026)
                pendentes = _pdfs_a_buscar(conn, ja["id"], ja["anexos"]) if faturamento and so_envios is None else []
                if pendentes:
                    try:
                        c.anexos_da_mensagem(msg)
                    except (graph.ErroGraph, ValueError) as e:
                        # a recusa da lista de anexos conta como a do download, no mesmo limite de tentativas: sem
                        # isso a mesma mensagem seria pedida ao Graph para sempre (terceira revisao da #996)
                        log.info("PDF da resposta %s nao foi buscado: %s", ja["id"], e)
                        _ligar_notas(conn, envio, ja["id"], [(n, None, correio.PLANILHA_FALHOU) for n in pendentes],
                                     da_nota)
                    else:
                        _ligar_notas(conn, envio, ja["id"], c.pdfs_da_mensagem(msg, TETO_PDF), da_nota)
                continue
            try:
                anexos = c.anexos_da_mensagem(msg)
            except (graph.ErroGraph, ValueError) as e:      # fica para a proxima leitura, com os nomes
                log.info("anexos da resposta do envio %s nao foram lidos: %s", envio["envio_id"], e)
                continue
            # a planilha que vira versao so' vem da conversa da analise: na da nota e do espelho fica so' o nome do
            # anexo (a planilha ja' foi aprovada, e a resposta de um e-mail com varias medicoes nao e' de uma so')
            planilhas = (_ler_planilhas(c, msg, envio["numero"], envio["tipo"], _para_o_leitor(conn, envio["medicao_id"]))
                         if envio["da_analise"] and not automatico else [])
            # #996: na conversa do espelho, o PDF da nota (baixado fora da transacao, como a planilha)
            pdfs = c.pdfs_da_mensagem(msg, TETO_PDF) if faturamento else []
            # #1016: so' o que a pessoa escreveu (sem imagem, link repetido e citado), com as quebras de linha dela
            trecho = texto_resposta.limpar(msg["texto"])[:TRECHO_MAX]
            if correio.tipo_do_aviso(de, msg["assunto"]) == "nao_entregue":
                trecho = _trecho_do_aviso(conn, envio["conversa_id"], msg["texto"], trecho)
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
                from app import planilha_envio
                planilha_envio.registrar_devolucao(conn, usuario["id"], envio, msg, rid, mensagens)
                ids = [conn.execute(
                    "INSERT INTO medicao_resposta_planilhas (resposta_id, medicao_id, nome, arquivo, sha256, tamanho, "
                    "valor_lido_centavos, motivo) VALUES (?,?,?,?,?,?,?,?)",
                    (rid, envio["medicao_id"], p["nome"], p["arquivo"], p["sha256"], p["tamanho"],
                     p["valor_lido_centavos"], p["motivo"])).lastrowid for p in planilhas]
                # issue #667: o link e' procurado no corpo INTEIRO (pode vir depois do trecho), que nao e' gravado.
                # So' a primeira resposta com o processo leva a marca (a que cita o mesmo link depois, nao)
                if msg["id"] == com_link and link_do_orgao and (outro := _outro_link(conn, envio["medicao_id"], link)):
                    auditoria.registrar(conn, usuario["id"], OUTRO_LINK, "medicao", envio["medicao_id"], None,
                                        {"link": link, "codigo": outro, "resposta_id": rid, "recebida_em": msg["recebida_em"]})
                pid = _protocolo_siga(conn, envio["medicao_id"], link) if msg["id"] == com_link else None
                if pid is not None and not conn.execute(
                        "SELECT 1 FROM medicao_respostas_orgao WHERE medicao_id=? AND siga_processo_id=?",
                        (envio["medicao_id"], pid)).fetchone():
                    conn.execute("UPDATE medicao_respostas_orgao SET siga_processo_id=? WHERE id=?", (pid, rid))
                versao = _versao_sozinha(conn, envio["medicao_id"], ids,
                                         _dominio(de) != _dominio(envio["remetente"])) if envio["da_analise"] else None
            if versao is not None:      # a leitura por grupo, como a da revisao pela tela: depois do registro
                medicao_planilhas.ler_grupos_da_recebida(conn, None, versao)
            if faturamento:             # #996: depois do registro: a resposta entra mesmo que a nota nao
                _ligar_notas(conn, envio, rid, pdfs, da_nota)
            novas.append({**_linha(conn.execute(f"SELECT {_CAMPOS} FROM medicao_respostas_orgao WHERE id=?",
                                                (rid,)).fetchone()),
                          "planilhas": _planilhas(conn, [rid]).get(rid, [])})
    return novas


def _pdfs_a_buscar(conn, resposta_id: int, anexos: str | None) -> list[str]:
    """#996: os PDFs entre os anexos da resposta do faturamento ainda sem linha em `medicao_resposta_notas` (gravada
    antes da #996, ou cujo download o Graph recusou e ainda tem tentativa)."""
    try:
        nomes = _sem_repetir([str(x)[:200] for x in json.loads(anexos or "[]")])
    except ValueError:
        return []
    feitos = {r[0] for r in conn.execute("SELECT nome FROM medicao_resposta_notas WHERE resposta_id=?", (resposta_id,))}
    return [n for n in nomes if n.lower().endswith(".pdf") and n not in feitos]


def _medicoes_da_nota(conn, envio: dict) -> list[int]:
    """#996 (segunda revisao): as medicoes do e-mail em que a nota ainda se valida (`notas.ESTADOS_DA_NOTA`). Fora
    delas (protocolada, enviada...) o PDF nao se baixa: a resposta entra como as outras, so' com os nomes."""
    marcas = ",".join("?" * len(notas.ESTADOS_DA_NOTA))
    ids = [r[0] for r in conn.execute(
        "SELECT em.medicao_id FROM envio_medicoes em JOIN medicoes m ON m.id=em.medicao_id WHERE em.envio_id=? "
        f"AND m.estado IN ({marcas}) ORDER BY em.medicao_id", (envio["envio_id"], *notas.ESTADOS_DA_NOTA))]
    if not ids and conn.execute(f"SELECT 1 FROM medicoes WHERE id=? AND estado IN ({marcas})",
                                (envio["medicao_id"], *notas.ESTADOS_DA_NOTA)).fetchone():
        ids = [envio["medicao_id"]]
    return ids


def _de_outra_empresa(conn, medicao_id: int, lida: dict) -> bool:
    """Obra propria: a nota lida e' de quem nao tem coligada no RM (fora do cadastro, ou consorciada de outra obra), a que
    `anexar_pdf` guardaria sem ligar a' medicao e o envio levaria ao orgao. Na obra de consorcio quem decide o que vai e'
    a FRC (docs/adr/0017): la' o CNPJ que o cadastro nao conhece pode ser o da nota que falta."""
    if not lida.get("ok") or not lida.get("prestador_cnpj") or frc.de_consorcio(conn, medicao_id):
        return False
    ent = notas._entidade_por_cnpj(conn, lida["prestador_cnpj"])
    return ent is None or (ent["coligada_rm"] is None and ent["papel"] != "lotufo")


def guardadas_de_outra_empresa(conn, medicao_id: int) -> set[int]:
    """Os PDFs (ids de `medicao_documentos`) que a resposta do faturamento deixou na medicao de obra propria e cuja
    leitura guardada e' de outra empresa: a resposta lida antes de `_medicao_do_pdf` recusa-los, ou o leiaute que o
    leitor aprendeu depois (`notas.reler_falhas`). O PDF que a pessoa ja' tinha anexado (`JA_ANEXADA`) nao entra."""
    return {r["id"] for r in conn.execute(
        "SELECT DISTINCT d.id, d.leitura FROM medicao_resposta_notas rn JOIN medicao_documentos d ON d.id=rn.documento_id "
        "WHERE d.medicao_id=? AND d.tipo_doc='nfs' AND d.leitura IS NOT NULL AND rn.nota_id IS NULL "
        "AND rn.motivo IS NOT ?", (medicao_id, JA_ANEXADA))
        if _de_outra_empresa(conn, medicao_id, json.loads(r["leitura"]))}


def _medicao_do_pdf(conn, ids: list[int], lida: dict, total: int) -> tuple[int | None, str | None]:
    """A medicao da nota no e-mail do espelho (decisao da segunda revisao da #996, ADR 0005), entre `ids` (as que ainda
    aceitam nota). Com uma medicao so' no e-mail (`total`, todas as que ele levou), ela. Com mais de uma (projeto e
    execucao), so' com prova, mesmo que so' uma ainda aceite nota: a que ja' tem a nota de mesmo numero e da coligada
    do emissor lido, ou a UNICA que espera uma nota desse valor exato. Fora disso, nenhuma: (None, motivo), e o PDF
    fica na resposta. A nota de consorciada (emissor do cadastro que nao e' a Lotufo) nao esta' em `notas.esperadas`:
    a prova dela e' a FRC, a UNICA medicao em que ainda falta a nota dessa consorciada com esse valor exato. Na obra
    propria, a nota de outra empresa (a do subempreiteiro, mandada para controle) nao vai a medicao nenhuma."""
    proprias = [mid for mid in ids if not _de_outra_empresa(conn, mid, lida)]
    if ids and not proprias:
        return None, DE_OUTRA_EMPRESA
    ids = proprias
    if total <= 1 and len(ids) == 1:
        return ids[0], None
    if not lida.get("ok"):
        return None, NAO_LIDA_VARIAS
    # o numero so' prova na coligada do emissor (a mesma que `anexar_pdf` usa); emissor nao reconhecido, nao vale
    ent = notas._entidade_por_cnpj(conn, lida.get("prestador_cnpj"))
    coligada = ent["coligada_rm"] if ent else None
    for mid in ids if coligada is not None else []:
        if conn.execute("SELECT 1 FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id WHERE a.medicao_id=? "
                        "AND a.desfeita_em IS NULL AND n.coligada=? AND n.numero_int=?",
                        (mid, coligada, lida["numero"])).fetchone():
            return mid, None
    if lida.get("cancelada"):       # nao e' a nota que falta: vai 'a medicao que guarda outra via dela, para tira-la do envio
        com_via = next((mid for mid in ids if notas.vias_da_nota(conn, mid, lida["prestador_cnpj"], lida["numero"])), None)
        return com_via, None if com_via is not None else CANCELADA
    if ent and ent["chave"] and ent["chave"] != notas.EMISSOR_LOTUFO:
        candidatas = [mid for mid in ids if frc.falta_da_consorciada(conn, mid, ent["chave"], lida["valor_centavos"])]
    else:
        candidatas = [mid for mid in ids if any(e["nota_id"] is None and e["valor"] == lida["valor_centavos"]
                                                for e in notas.esperadas(conn, mid))]
    return (candidatas[0], None) if len(candidatas) == 1 else (None, NAO_CASA)


def _ja_anexado(conn, sha: str, ids: list[int], do_orgao: bool = False):
    """O PDF de mesmo conteudo ja' anexado como nota (ou fatura) a uma das medicoes `ids`, ou None. O que esta' como
    documento do orgao (`do_orgao`) so' segue o caminho da nota, que o troca (`notas._gravar_documento`), se for lido
    como nota: aqui ninguem pediu a troca."""
    if not ids:
        return None
    return conn.execute(f"SELECT id, medicao_id FROM medicao_documentos WHERE item_id=? AND tipo_doc{'=' if do_orgao else '<>'}'evidencia_orgao' "
                        f"AND medicao_id IN ({','.join('?' * len(ids))}) ORDER BY id LIMIT 1", (sha, *ids)).fetchone()


def _tentativas(conn, resposta_id: int, nome: str) -> int:
    return conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao=? AND json_extract(depois, '$.resposta_id')=? "
                        "AND json_extract(depois, '$.nome')=?", (TENTATIVA, resposta_id, nome)).fetchone()[0]


def _ligar_notas(conn, envio: dict, resposta_id: int, pdfs: list[tuple[str, bytes | None, str | None]],
                 ids: list[int]) -> None:
    """#996: cada PDF da resposta do faturamento passa pelo caminho do PDF arrastado (`notas.anexar_pdf`): lido,
    conferido com o espelho e ligado a' medicao (`_medicao_do_pdf`, entre `ids`). O que nao se baixa, nao e' PDF, nao se
    le ou nao casa fica na resposta com o nome e o motivo; o PDF guardado sem leitura segue o caminho de hoje no passo
    Notas (informar numero, data e valor). O PDF que ja' estava anexado a' medicao (mesmo conteudo) fica registrado
    sem nota: nao passa a contar como vindo da resposta. O download que o Graph recusou nao grava linha: volta a ser
    buscado ate' `TENTATIVAS_PDF`. Nunca levanta: a resposta ja' entrou."""
    # quantas medicoes o e-mail levou (nao so' as que ainda aceitam nota): "uma so'" se decide por elas
    total = conn.execute("SELECT COUNT(*) FROM envio_medicoes WHERE envio_id=?", (envio["envio_id"],)).fetchone()[0]
    nomes = _sem_repetir([nome[:200] for nome, _, _ in pdfs])
    for nome, (_, dados, falha) in zip(nomes, pdfs, strict=True):
        if conn.execute("SELECT 1 FROM medicao_resposta_notas WHERE resposta_id=? AND nome=?",
                        (resposta_id, nome)).fetchone():
            continue        # outra leitura ja' tratou este PDF
        medicao_id, documento_id, nota_id, motivo = envio["medicao_id"], None, None, falha
        if falha == correio.PLANILHA_FALHOU:
            tentativas = _tentativas(conn, resposta_id, nome) + 1
            if tentativas < TENTATIVAS_PDF:
                with db.mutacao(conn):
                    auditoria.registrar(conn, None, TENTATIVA, "medicao", medicao_id, None,
                                        {"resposta_id": resposta_id, "nome": nome, "tentativa": tentativas,
                                         "motivo": falha})
                continue
            motivo = f"{falha} ({tentativas} tentativas)"
        elif dados is not None and not dados.startswith(b"%PDF-"):
            motivo = "o anexo não é um PDF"
        elif dados is not None:
            sha = arquivos.sha_de(dados)
            antes = _ja_anexado(conn, sha, ids)
            if antes is not None:
                medicao_id, documento_id, motivo = antes["medicao_id"], antes["id"], JA_ANEXADA
            else:
                try:
                    lida = leitura_nfse.ler(leitura_pdf.texto_de_pdf_com_limite(dados))
                except ValueError:  # sem texto legivel ou acima do teto: o PDF fica, a espera de numero, data e valor
                    lida = {"ok": False, "motivo": "sem-texto", "leiaute": None}
                try:
                    do_orgao = None if lida.get("ok") else _ja_anexado(conn, sha, ids, do_orgao=True)
                    escolhida, motivo = (None, None) if do_orgao else _medicao_do_pdf(conn, ids, lida, total)
                    # segunda revisao de 10/12/2026: outra leitura pode ter anexado este PDF depois da conferencia
                    # acima. A nota de consorciada deixa de estar em falta na FRC com o proprio anexo, e esta leitura
                    # gravaria "nao casa" por cima de um PDF que esta' na medicao
                    antes = do_orgao or (_ja_anexado(conn, sha, ids) if escolhida is None else None)
                    if antes is not None:
                        medicao_id, documento_id, motivo = antes["medicao_id"], antes["id"], JA_ANEXADA
                    elif escolhida is not None:
                        medicao_id = escolhida
                        r = notas.anexar_pdf(conn, _SISTEMA, medicao_id, dados, nome, "nfs", lida=lida,
                                             resposta_id=resposta_id)
                        documento_id, nota_id = r["documento_id"], r["nota_id"]
                        motivo = (None if nota_id else _motivo_da_leitura(lida.get("motivo") or "")
                                  if not lida.get("ok") else CANCELADA if lida.get("cancelada") else DA_CONSORCIADA
                                  if frc.atendida_por(conn, medicao_id, documento_id)
                                  else DE_OUTRA_EMPRESA)
                except ValueError as e:
                    motivo = str(e)[:500]
                except Exception as e:  # a leitura das respostas nunca cai por causa de um anexo
                    log.exception("PDF %s da resposta %s", nome, resposta_id)
                    motivo = f"a nota não pôde ser lida ({e.__class__.__name__})"
        with db.mutacao(conn):
            if nota_id is None:     # a nota lida ja' entrou na linha dentro de `anexar_pdf`, antes de vincular
                cur = conn.execute("INSERT OR IGNORE INTO medicao_resposta_notas (resposta_id, medicao_id, nome, "
                                   "documento_id, nota_id, motivo) VALUES (?,?,?,?,?,?)",
                                   (resposta_id, medicao_id, nome, documento_id, None, motivo))
                if not cur.rowcount:
                    continue        # outra leitura gravou no meio
            auditoria.registrar(conn, None, "medicao.resposta_nota", "medicao", medicao_id, None,
                                {"resposta_id": resposta_id, "nome": nome, "documento_id": documento_id,
                                 "nota_id": nota_id, "motivo": motivo})


def _marcar_recusa(conn, usuario_id: int) -> None:
    try:
        try:
            arquivo = correio.arquivo_token(usuario_id)
        except RuntimeError:        # sem pasta de contas (o simulador): a recusa vale sem conferir o arquivo
            arquivo = None
        falhas_envio.marcar_recusa(conn, usuario_id, arquivo)
    except Exception:
        log.exception("recusa da conta Microsoft nao registrada na leitura (usuario %s)", usuario_id)


def quem_le(conn) -> list[dict]:
    """As pessoas cujas conversas o servidor le na rodada: ativas, com envio a ler e com a conta Microsoft conectada
    (ou o simulador). A conta que a Microsoft recusou fica de fora ate' a pessoa reconectar: insistir a cada 10
    minutos so' repetiria a recusa; o sino dela ja' diz "precisa reconectar"."""
    out = []
    for u in conn.execute("SELECT id, email FROM usuarios WHERE ativo=1 ORDER BY id"):
        if not _pode_ler(u["id"]) or not conversas_a_ler(conn, u["id"]):
            continue
        if falhas_envio.situacao_da_conta(conn, u["id"])["recusada_em"]:
            continue
        out.append({"id": u["id"], "email": u["email"]})
    return out


def _por_que_nao_le(conn, usuario_id: int) -> str | None:
    """Por que `quem_le` deixa a pessoa de fora: "desativada" (a conta no sistema), "desconectada" ou "recusada" (a conta
    Microsoft); None: le. Sem Microsoft 365 no servidor ninguem le, e nao ha' o que avisar sobre uma pessoa."""
    if not conn.execute("SELECT ativo FROM usuarios WHERE id=?", (usuario_id,)).fetchone()["ativo"]:
        return "desativada"
    cfg = correio.configuracao()
    if cfg["simulador"] or not (cfg["client_id"] and cfg["tokens_dir"]):
        return None
    if not correio.conectado(usuario_id):
        return "desconectada"
    return "recusada" if falhas_envio.situacao_da_conta(conn, usuario_id)["recusada_em"] else None


def _espera_o_faturamento(conn, medicao_id: int, estado: str) -> bool:
    """Ainda se espera a resposta ao espelho: falta nota (a da Lotufo, ou a de consorciada para a FRC), a que chegou nao
    segue e tem de ser reemitida, ou uma delas foi cancelada e a nova nao chegou. Na nota emitida, a que falta foi declarada
    (`notas.declarar_completa`) e nao vem. Depois disso ninguem espera nada na conversa do espelho, e nao ha' o que avisar."""
    if estado not in notas.ESTADOS_DA_NOTA:
        return False
    return ((estado != "nota_emitida" and notas.faltam(conn, medicao_id) > 0) or frc.falta_gerar(conn, medicao_id)
            or any(n["grupo"] == 3 for n in notas.a_validar(conn, medicao_id))
            or bool(notas.canceladas_sem_a_nova(conn, medicao_id)) or frc.falta_a_nova(conn, medicao_id))


def sem_leitura(conn, desativando: int | None = None) -> dict[int, list[dict]]:
    """As medicoes abertas cuja resposta por e-mail nao entra no sistema, porque ninguem le a conversa: {medicao_id:
    [{de, usuario_id, nome, motivo, contrato_id, dependem}]}. A conversa e' lida com a conta de quem enviou (ADR 0003):
    a pessoa desativada, ou com a conta Microsoft desconectada ou recusada, deixa de le-la, e quem opera precisa saber.
    `de`: "orgao" ou "faturamento" (o espelho). Sao duas conversas, e cada uma se confere: a do e-mail mais novo mandado
    a cada um, que e' a que ele responde; a do faturamento, so' enquanto se espera a nota. Ela segue lida se outra pessoa que mandou e-mail do sistema nela ainda le.
    O complemento e a resposta ao pedido (`ACRESCENTAM`) saidos noutra conversa nao tiram do orgao o e-mail que eles
    completam: a conversa dele tambem se confere (a da planilha, enquanto a medicao esta' em analise).
    `nome` e `motivo` sao os de quem mandou o mais novo. `desativando`: como ficaria sem essa pessoa (a janela de
    desativar)."""
    conversas = _conversas_abertas(conn)
    if not conversas:
        return {}
    outras: dict[int, list[int]] = {}
    marcas = ",".join("?" * len(ESTADOS_FECHADOS))
    for r in conn.execute("SELECT em.envio_id, em.medicao_id FROM envio_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                          f"WHERE m.estado NOT IN ({marcas})", ESTADOS_FECHADOS):
        outras.setdefault(r["envio_id"], []).append(r["medicao_id"])
    de_quem: dict[str, set[int]] = {}
    esperam: dict[tuple[int, str], list[dict]] = {}
    for c in conversas:                     # em ordem de envio
        de_quem.setdefault(c["conversa_id"], set()).add(c["usuario_id"])
        for mid in {c["medicao_id"], *outras.get(c["envio_id"], [])}:
            fila = esperam.setdefault((mid, "faturamento" if c["envio_tipo"] == ENVIO_DO_FATURAMENTO else "orgao"), [])
            if c["envio_tipo"] not in ACRESCENTAM:
                fila.clear()                # a planilha nova, a nota ou o espelho novo ficam no lugar do que saiu antes
            fila.append(c)
    motivos = {u: "desativada" if u == desativando else _por_que_nao_le(conn, u) for us in de_quem.values() for u in us}
    paradas: dict[int, list[dict]] = {}
    for (mid, de), fila in sorted(esperam.items(), key=lambda x: (x[0][0], x[0][1] != "orgao")):
        for c in {c["conversa_id"]: c for c in fila}.values():
            pessoas = de_quem[c["conversa_id"]]
            if not all(motivos[u] for u in pessoas):
                continue
            r = conn.execute("SELECT (SELECT nome FROM usuarios WHERE id=?) AS nome, contrato_id, estado FROM medicoes "
                             "WHERE id=?", (c["usuario_id"], mid)).fetchone()
            if de == "faturamento" and not _espera_o_faturamento(conn, mid, r["estado"]):
                continue
            if c["da_analise"] and c["conversa_id"] != fila[-1]["conversa_id"] and r["estado"] not in EM_ANALISE:
                continue                    # aprovada a medicao, so' a conversa mais nova continua esperando
            paradas.setdefault(mid, []).append(
                {"de": de, "usuario_id": c["usuario_id"], "nome": r["nome"], "motivo": motivos[c["usuario_id"]],
                 "contrato_id": r["contrato_id"], "dependem": sorted(pessoas)})
    return paradas


def aviso_sem_leitura(paradas: list[dict] | None) -> list[dict] | None:
    """O que a pagina da medicao precisa para o aviso (`sem_leitura`)."""
    return [{k: p[k] for k in ("nome", "motivo", "de")} for p in paradas] if paradas else None


_ENDERECO = re.compile(r"(?<![\w.%+-])[\w.%+-]+@[\w.-]+\.[\w-]+")
# Daqui para baixo o aviso repete o e-mail que voltou, com todos os destinatarios dele (o mesmo corte de
# `planilha_envio.registrar_devolucao`)
_EMAIL_ORIGINAL = re.compile(r"(?im)^[ \t]*(?:>|-+\s*(?:original message|mensagem original)|"
                             r"(?:from|de|original message headers|cabeçalhos de mensagem originais):)")


def _destinos(*campos: str | None) -> list[str]:
    """Os enderecos dos campos do envio (`para`, `copia`, `cco`, em JSON), sem repetir, na ordem."""
    return list(dict.fromkeys(x.strip().lower() for c in campos for x in json.loads(c or "[]")))


def _citados(texto: str | None) -> set[str]:
    """Os enderecos do diagnostico do aviso (acima do e-mail que ele repete)."""
    diagnostico = _EMAIL_ORIGINAL.split((texto or "")[:texto_resposta.TETO_ENTRADA], maxsplit=1)[0]
    return {x.lower() for x in _ENDERECO.findall(diagnostico)}


def _quem_voltou(texto: str | None, destinos: list[str]) -> list[str]:
    """Os destinatarios de que o aviso fala: os enderecos do diagnostico que estavam no e-mail (os outros sao do servidor)."""
    citados = _citados(texto)
    return [x for x in destinos if x in citados]


def _trecho_do_aviso(conn, conversa_id: str, texto: str, trecho: str) -> str:
    """O trecho do e-mail devolvido, com os enderecos que voltaram na frente quando a limpeza ou o corte tirou algum (o
    aviso com varios enderecos passa dos 500 caracteres, e o que so' esta' no link do nome sai na limpeza)."""
    destinos = _destinos(*(c for r in conn.execute("SELECT para, copia, cco FROM envios WHERE conversa_id=?", (conversa_id,))
                           for c in r))
    voltaram = _quem_voltou(texto, destinos)
    return trecho if _quem_voltou(trecho, destinos) == voltaram else f"{', '.join(voltaram)}\n{trecho}"[:TRECHO_MAX]


# A resposta automatica de quem esta' fora: o servidor respondeu, e ninguem viu a nota
_AUSENCIA = re.compile(r"\s*(?:resposta autom[aá]tica|automatic reply|auto[- ]?reply|out of (?:the )?office|"
                       r"fora do escrit[oó]rio|aus[eê]ncia tempor[aá]ria)\b", re.I)


# O aviso do Exchange repete o assunto do que voltou: "Não entregue: RES: Envio..." e' de uma resposta na conversa
_ASSUNTO_DEVOLVIDO = re.compile(r"\s*(?:n[aã]o entreg(?:ue|a)|undeliverable)\s*[:·-]\s*(.+)", re.I | re.S)
PRAZO_DA_DEVOLUCAO = 7.0        # dias: o servidor costuma tentar por ate' 5 (RFC 5321, 4.5.4.1), e devolve depois deles


def _devolucoes_da_nota(avisos: list[tuple], saidas: list[float], envio, externos: list[str]) -> list[tuple]:
    """Dos avisos de nao entregue da conversa, [(quando, assunto, enderecos)] em ordem, os que falam da nota: [(quando,
    enderecos)]. Os outros sao de mensagem posterior (cobranca, encaminhamento), e a nota chegou. Fala da nota o que
    volta no prazo do envio repetindo o assunto dela, ou sem dizer assunto nenhum. Depois que ela voltou, a primeira das
    `saidas` seguintes (mensagem de quem enviou a nota, ou o novo envio registrado por fora) e' o reenvio: o que volta no
    prazo dele, de quem ainda nao recebeu, tambem conta."""
    from app.planilha_envio import _PREFIXO_RESPOSTA
    sem_a_nota: set[str] = set()
    da_nota: list[tuple] = []
    for em, assunto, voltou in avisos:
        reenvio = next((s for s in saidas if da_nota and da_nota[-1][0] < s <= em), None)
        no_prazo = em <= (reenvio or envio["enviado"]) + PRAZO_DA_DEVOLUCAO
        devolvido = _ASSUNTO_DEVOLVIDO.match(assunto or "")
        posterior = (devolvido and _PREFIXO_RESPOSTA.match(devolvido[1])
                     and not _PREFIXO_RESPOSTA.match(envio["assunto"] or ""))
        if not posterior and no_prazo and (devolvido or reenvio is None):
            sem_a_nota |= set(voltou or externos)
        elif not sem_a_nota or not no_prazo:
            continue
        elif voltou:
            voltou = [x for x in voltou if x in sem_a_nota]
            if not voltou:
                continue
        da_nota.append((em, voltou))
    return da_nota


def _devolvida(conn, e, por_fora: list[float]) -> dict | None:
    """O e-mail ao orgao `e` (nota ou planilha/carta) voltou como nao entregue, e nada diz que ele chegou ou saiu de novo?
    {envio_id, para, parcial}, como em `notas_devolvidas`. `por_fora`: os envios registrados por fora (dias julianos)."""
    empresa = _dominio(e["remetente"])
    destinos = _destinos(e["para"], e["copia"], e["cco"])
    externos = [x for x in destinos if _dominio(x) != empresa]
    # a consorciada vai em copia, e ela receber nao entrega a nota ao orgao
    orgao = _dominios_do_orgao(e["remetente"], e["para"], e["copia"], e["cco"])
    respostas = conn.execute(
        "SELECT r.remetente, r.assunto, r.trecho, julianday(datetime(r.recebida_em)) AS em, "
        "julianday(r.criado_em) AS lida FROM medicao_respostas_orgao r "
        "JOIN envios x ON x.id=r.envio_id WHERE x.conversa_id=? ORDER BY em, r.id",
        (e["conversa_id"],)).fetchall()
    na_conversa = conn.execute(
        "SELECT julianday(p.enviada_em) AS em, p.remetente FROM medicao_mensagens_proprias p WHERE p.conversa_id=? "
        f"AND {_DE_FORA_DO_SISTEMA} AND julianday(p.enviada_em) IS NOT NULL", (e["conversa_id"],)).fetchall()
    # a devolucao que esta' na caixa de quem enviou a nota so' pode ser de mensagem dela: a de um colega nao e' o reenvio
    saidas = sorted([*(r["em"] for r in na_conversa if r["remetente"] == (e["remetente"] or "").lower()), *por_fora])
    avisos, de_outro = [], set()
    for r in respostas:
        if correio.tipo_do_aviso(r["remetente"], r["assunto"]) != "nao_entregue":
            continue
        voltou = _quem_voltou(r["trecho"], destinos)
        # sem destinatario do e-mail, os outros enderecos: so' gente da empresa e' alguem de uma lista em copia
        quem = voltou or [x for x in _citados(r["trecho"])
                          if x != (e["remetente"] or "").lower() and not correio.aviso_automatico(x)]
        if not quem or any(_dominio(x) != empresa for x in quem):
            avisos.append((r["em"] or 0.0, r["assunto"], voltou))
            if quem and not voltou:     # alguem de uma lista do orgao, ou redirecionamento: os outros podem ter recebido
                de_outro.add(r["em"] or 0.0)
    # saiu de novo: so' contam os avisos de depois. O registro do novo envio feito entre o reenvio pela conversa e a
    # leitura da devolucao dele e' o desse reenvio: a devolucao, que ninguem tinha visto, ainda conta
    da_nota = _devolucoes_da_nota(avisos, saidas, e, externos)
    ultima, registro = max((r["em"] for r in na_conversa), default=0.0), max(por_fora, default=0.0)
    nao_vistas = {r["em"] for r in respostas if (r["lida"] or 0.0) > registro} if da_nota and da_nota[0][0] < ultima else set()
    voltas = [v for em, v in da_nota if em >= ultima and (em >= registro or em in nao_vistas)]
    if not voltas or any(_dominio(r["remetente"]) in orgao and not correio.aviso_automatico(r["remetente"])
                         and not _AUSENCIA.match(r["assunto"] or "") for r in respostas):
        return None
    voltaram = [x for x in externos if any(x in v for v in voltas)] if all(voltas) else []
    return {
        "envio_id": e["id"], "para": " e ".join(filter(None, [", ".join(voltaram[:-1]), *voltaram[-1:]])) or None,
        "parcial": any(_dominio(x) in orgao and x not in voltaram for x in externos) if voltaram
        else len(externos) > 1 or all(em in de_outro for em, _ in da_nota)}


def notas_devolvidas(conn, contrato_id: int) -> dict[int, dict]:
    """As medicoes protocoladas da obra cujo ultimo e-mail da nota voltou como nao entregue: {medicao_id: {envio_id, para,
    parcial}}. `para`: os enderecos de fora da empresa que voltaram, somados todos os avisos (None: algum aviso nao diz
    qual); nao contam a copia da propria empresa nem a devolucao de outra mensagem (`_devolucoes_da_nota`). `parcial`:
    algum endereco do orgao pode ter recebido (tambem quando so' voltou o de alguem que nao estava no e-mail: a caixa cheia
    de uma pessoa da lista do orgao).
    O sino e' de cada pessoa e some no clique; este aviso fica na pagina ate' haver sinal de que a nota chegou ou saiu de
    novo: mensagem de alguem do orgao na conversa (a ausencia automatica e a consorciada em copia nao dizem que ele
    recebeu), mensagem da empresa nela depois do aviso (como no pedido do orgao, #1017), novo envio registrado por fora, ou
    o processo que o orgao deu ao protocolo."""
    saida = {}
    for e in conn.execute(
            "SELECT m.id AS medicao_id, e.id, e.conversa_id, e.remetente, e.para, e.copia, e.cco, e.assunto, "
            "julianday(e.enviado_em) AS enviado FROM medicoes m "
            "JOIN envios e ON e.id=(SELECT MAX(x.id) FROM envio_medicoes em JOIN envios x ON x.id=em.envio_id "
            "WHERE em.medicao_id=m.id AND x.tipo='protocolo') "
            "WHERE m.contrato_id=? AND m.estado='protocolada' AND COALESCE(e.conversa_id,'')<>'' "
            "AND NOT EXISTS (SELECT 1 FROM protocolos p WHERE p.envio_id=e.id AND (p.numero_orgao IS NOT NULL "
            "OR EXISTS (SELECT 1 FROM siga_processos s WHERE s.protocolo_id=p.id)))", (contrato_id,)).fetchall():
        por_fora = [r[0] for r in conn.execute(
            "SELECT julianday(criado_em) FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' AND protocolo_id IS NULL "
            "AND desfeita_em IS NULL AND julianday(criado_em) IS NOT NULL", (e["medicao_id"],))]
        if volta := _devolvida(conn, e, por_fora):
            saida[e["medicao_id"]] = volta
    return saida


def planilhas_devolvidas(conn, contrato_id: int) -> dict[int, dict]:
    """O mesmo de `notas_devolvidas` para o ultimo e-mail da planilha/carta, na medicao que esta' com o orgao. So' o e-mail a um
    destinatario, sem copia, volta sozinho a "planilha gerada" (`planilha_envio.registrar_devolucao`); com mais gente nele,
    alguem pode ter recebido, a medicao fica onde esta' e este aviso diz quem nao recebeu. O processo do SIGA ligado a' medicao
    mostra que o orgao recebeu."""
    from app import planilha_envio
    saida = {}
    for e in conn.execute(
            "SELECT m.id AS medicao_id, e.id, e.conversa_id, e.remetente, e.para, e.copia, e.cco, e.assunto, "
            "julianday(e.enviado_em) AS enviado FROM medicoes m "
            "JOIN envios e ON e.id=(SELECT MAX(pe.envio_id) FROM medicao_planilha_envios pe WHERE pe.medicao_id=m.id) "
            "WHERE m.contrato_id=? AND m.estado='planilha_enviada' AND COALESCE(e.conversa_id,'')<>'' "
            "AND NOT EXISTS (SELECT 1 FROM siga_processos s WHERE s.medicao_id=m.id AND s.protocolo_id IS NULL)",
            (contrato_id,)).fetchall():
        por_fora = [r[0] for x in planilha_envio.envios(conn, e["medicao_id"]) if x["origem"] == "externo"
                    for r in conn.execute("SELECT julianday(?)", (x["registrado_em"],)) if r[0] is not None]
        por_fora += [r[0] for r in conn.execute(      # o complemento que saiu depois, na mesma conversa
            "SELECT julianday(v.enviado_em) FROM medicao_complemento_envios c JOIN envios v ON v.id=c.envio_id "
            "WHERE c.medicao_id=? AND v.enviado_em>(SELECT enviado_em FROM envios WHERE id=?)", (e["medicao_id"], e["id"]))]
        if volta := _devolvida(conn, e, por_fora):
            saida[e["medicao_id"]] = volta
    return saida


def espelhos_de_hoje(conn, agora: datetime.datetime | None = None) -> set[int]:
    """Os envios de espelho feitos HOJE (dia de Cuiaba), com conversa gravada e com medicao em que a nota ainda se
    valida (`notas.ESTADOS_DA_NOTA`): as conversas lidas de minuto em minuto (decisao do dono de 09/12/2026)."""
    hoje = tempo.para_local(agora or tempo.agora_utc()).date()
    marcas = ",".join("?" * len(notas.ESTADOS_DA_NOTA))
    return {r["id"] for r in conn.execute(
        "SELECT DISTINCT e.id, e.enviado_em FROM envios e JOIN envio_medicoes em ON em.envio_id=e.id "
        "JOIN medicoes m ON m.id=em.medicao_id WHERE e.tipo=? AND e.conversa_id IS NOT NULL AND e.conversa_id<>'' "
        f"AND e.enviado_em>=datetime('now','-2 days') AND m.estado IN ({marcas})",
        (ENVIO_DO_FATURAMENTO, *notas.ESTADOS_DA_NOTA))
            if tempo.para_local(datetime.datetime.fromisoformat(r["enviado_em"])).date() == hoje}


def rodada(conn, so_envios: set[int] | None = None) -> int:
    """Uma leitura do servidor (P26): as conversas de cada pessoa de `quem_le`, com a conta dela. Devolve quantas
    respostas novas entraram. A falha de uma pessoa nao impede a das outras. `so_envios`: so' essas conversas."""
    novas = 0
    for u in quem_le(conn):
        try:
            novas += len(ler(conn, u, so_envios))
        except Exception:
            log.exception("leitura das respostas do usuario %s falhou", u["id"])
    return novas


def passo(conn, desde_a_inteira: float, intervalo_seg: int = INTERVALO_SEG) -> tuple[int, bool]:
    """Um passo do agendador, a cada `INTERVALO_ESPELHO_SEG`: a rodada inteira quando ja' passou `intervalo_seg` desde
    a ultima; no meio, so' as conversas dos espelhos enviados hoje (`espelhos_de_hoje`), e nada quando nao ha' nenhuma.
    -> (respostas novas, foi a rodada inteira)."""
    if desde_a_inteira >= intervalo_seg:
        return rodada(conn), True
    do_dia = espelhos_de_hoje(conn)
    return (rodada(conn, do_dia) if do_dia else 0), False


def agendar(intervalo_seg: int = INTERVALO_SEG) -> threading.Thread:
    """O servidor le as respostas sozinho, a cada `intervalo_seg` (P26), e de minuto em minuto a conversa do espelho
    enviado no dia (`passo`). Sobe so' fora da copia e com os jobs ligados (`main.py`)."""
    def loop():
        ultima = None       # a primeira volta e' a rodada inteira
        while True:
            try:
                conn = db.get_conn()
                try:
                    agora = time.monotonic()
                    desde = intervalo_seg if ultima is None else agora - ultima
                    if desde >= intervalo_seg:
                        ultima = agora      # antes de rodar: a rodada inteira que falha nao se repete a cada minuto
                    n, _ = passo(conn, desde, intervalo_seg)
                    if n:
                        log.info("leitura das respostas do orgao: %s nova(s)", n)
                finally:
                    conn.close()
            except Exception:
                log.exception("rodada da leitura das respostas do orgao falhou")
            time.sleep(min(intervalo_seg, INTERVALO_ESPELHO_SEG))

    t = threading.Thread(target=loop, name="respostas-orgao", daemon=True)
    t.start()
    return t


# --- classificacao da resposta (#957, P13) ------------------------------------------------------------------------

# A escolha de quem opera, com um clique: o sistema nao adivinha o sentido da resposta (decisao do dono de 05/12/2026)
CLASSIFICACOES = {"pediu_documento": "Pediu documento", "pediu_revisao": "Pediu revisão", "aprovou": "Aprovou",
                  "informou_protocolo": "Informou protocolo", "nada_a_fazer": "Nada a fazer", "outros": "Outros"}
PEDIDOS = ("pediu_documento", "pediu_revisao")
TEXTO_MAX = 2000

# Os envios do sistema que levaram a medicao: planilha/carta, complemento, nota e espelho
# Os envios AO ORGAO de cada medicao: planilha (carta e revisao), complemento e nota. O espelho vai ao faturamento,
# dentro da empresa, e nao atende pedido do orgao (segunda revisao da #957)
_ENVIOS_DA_MEDICAO = ("SELECT envio_id, medicao_id FROM medicao_planilha_envios UNION "
                      "SELECT envio_id, medicao_id FROM medicao_complemento_envios UNION "
                      "SELECT em.envio_id, em.medicao_id FROM envio_medicoes em JOIN envios ee ON ee.id=em.envio_id "
                      "WHERE ee.tipo<>'espelho'")


def _medicoes_da_resposta(conn, resposta_id: int) -> list[int]:
    """A medicao da resposta e as outras do e-mail que a levou junto (nota ou espelho de mais de uma medicao)."""
    return [r[0] for r in conn.execute(
        "SELECT medicao_id FROM medicao_respostas_orgao WHERE id=? UNION "
        "SELECT em.medicao_id FROM envio_medicoes em JOIN medicao_respostas_orgao r ON r.envio_id=em.envio_id "
        "WHERE r.id=? ORDER BY 1", (resposta_id, resposta_id))]


def pedidos_abertos(conn) -> dict[int, dict]:
    """As medicoes com pedido do orgao em aberto, cada uma com o pedido mais recente: {medicao_id: {resposta_id,
    classificacao, recebida_em}}. O pedido (documento ou revisao) fica aberto ate' a troca da classificacao ou ate' o
    primeiro destes, depois da resposta (ou do "Reabrir", #1017): o envio do sistema ao orgao naquela medicao (revisao,
    complemento, nota ou a resposta ao pedido; o espelho, que e' interno, nao), a mensagem da propria empresa na
    conversa, mandada pelo Outlook, ou o "Respondi por fora". Medicao recebida, cancelada ou desistida nao tem pedido
    aberto: acabou. A fila poe a medicao com pedido aberto "com a Lotufo" (`fila_medicoes.com_quem`)."""
    abertos: dict[int, dict] = {}
    for r in _pedidos_em_aberto(conn):
        abertos[r["medicao_id"]] = {"resposta_id": r["resposta_id"], "classificacao": r["classificacao"],
                                    "recebida_em": r["recebida_em"]}
    return abertos


# #1017: desde quando o pedido conta (o "Reabrir" recomeca a conta) e o que o fecha depois disso
_DESDE = "COALESCE(r.reaberta_em, datetime(r.recebida_em))"
_POR_ENVIO = (f"SELECT e.id, e.enviado_em AS em FROM ({_ENVIOS_DA_MEDICAO}) d JOIN envios e ON e.id=d.envio_id "
              f"WHERE d.medicao_id=x.medicao_id AND e.enviado_em > {_DESDE}")
# a copia em Enviados do e-mail que o proprio sistema mandou tambem aparece na conversa: ela nao e' "pelo Outlook"
# e o aviso do servidor de e-mail gravado antes como mensagem da empresa tambem nao conta
_DE_FORA_DO_SISTEMA = ("NOT EXISTS (SELECT 1 FROM envios es WHERE es.mensagem_id=p.mensagem_id) "
                       f"AND NOT {correio.sql_aviso_automatico('p.remetente')}")
_POR_OUTLOOK = ("SELECT p.id, p.enviada_em AS em FROM medicao_mensagens_proprias p JOIN envios ev ON ev.id=r.envio_id "
                f"WHERE p.conversa_id=ev.conversa_id AND p.enviada_em > {_DESDE} AND {_DE_FORA_DO_SISTEMA}")
_POR_FORA = f"SELECT f.id, f.criado_em AS em FROM medicao_pedidos_fora f WHERE f.resposta_id=r.id AND f.criado_em > {_DESDE}"


def por_classificar(conn) -> dict[int, str]:
    """As medicoes em que o orgao respondeu e ninguem classificou, com o instante da resposta mais nova: {medicao_id:
    recebida_em}. Vale mesmo com o aviso do sino dispensado, ate' alguem classificar ou a empresa responder (os mesmos sinais
    que fecham o pedido, `pedidos_abertos`). O colega na conversa, a ausencia automatica, o aviso do servidor de e-mail e o
    faturamento nao sao o orgao (`_GRUPO`), nem a consorciada (`terceiros_por_classificar`)."""
    return {r["medicao_id"]: r["recebida_em"] for r in _sem_classificacao(conn, "resposta")}


def terceiros_por_classificar(conn) -> dict[int, dict]:
    """As de `por_classificar` escritas por outra pessoa de fora, que nao e' do orgao (a consorciada em copia, ou alguem dele
    por um endereco que nao se reconhece): {medicao_id: {quem, em}}. A pagina diz o nome de quem escreveu."""
    return {r["medicao_id"]: {"quem": r["quem"], "em": r["recebida_em"]} for r in _sem_classificacao(conn, "terceiro")}


def _sem_classificacao(conn, grupo: str) -> list:
    marcas = ",".join("?" * len(ESTADOS_FECHADOS))
    return com_grupo(conn).execute(
        "SELECT x.medicao_id, r.recebida_em, COALESCE(NULLIF(r.remetente_nome, ''), r.remetente) AS quem FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id "
        "JOIN (SELECT id AS resposta_id, medicao_id FROM medicao_respostas_orgao UNION "
        "SELECT r2.id, em.medicao_id FROM medicao_respostas_orgao r2 JOIN envio_medicoes em "
        "ON em.envio_id=r2.envio_id) x ON x.resposta_id=r.id JOIN medicoes m ON m.id=x.medicao_id "
        f"WHERE r.classificacao IS NULL AND e.tipo<>'{ENVIO_DO_FATURAMENTO}' AND {_GRUPO}=? "
        f"AND m.estado NOT IN ({marcas}) AND NOT EXISTS ({_POR_ENVIO}) AND NOT EXISTS ({_POR_OUTLOOK}) "
        "ORDER BY r.recebida_em, r.id", (grupo, *ESTADOS_FECHADOS)).fetchall()


def _pedidos_em_aberto(conn) -> list:
    """(medicao_id, resposta_id, classificacao, recebida_em) de cada pedido aberto, do mais antigo ao mais novo."""
    marcas = ",".join("?" * len(PEDIDOS))
    fechados = ",".join("?" * len(ESTADOS_FECHADOS))
    return conn.execute(
            "SELECT x.medicao_id, r.id AS resposta_id, r.classificacao, r.recebida_em FROM medicao_respostas_orgao r "
            "JOIN (SELECT id AS resposta_id, medicao_id FROM medicao_respostas_orgao UNION "
            "SELECT r2.id, em.medicao_id FROM medicao_respostas_orgao r2 JOIN envio_medicoes em "
            "ON em.envio_id=r2.envio_id) x ON x.resposta_id=r.id JOIN medicoes m ON m.id=x.medicao_id "
            f"WHERE r.classificacao IN ({marcas}) AND m.estado NOT IN ({fechados}) "
            f"AND NOT EXISTS ({_POR_ENVIO}) AND NOT EXISTS ({_POR_OUTLOOK}) AND NOT EXISTS ({_POR_FORA}) "
            "ORDER BY r.recebida_em, r.id", (*PEDIDOS, *ESTADOS_FECHADOS)).fetchall()


def atendimento(conn, medicao_id: int, resposta_id: int) -> dict | None:
    """Como o pedido desta resposta foi atendido nesta medicao (#1017): o primeiro que o fechou depois de ele contar,
    {como: "sistema" | "outlook" | "fora", em, por, dia?}. None: nao e' pedido ou ainda esta' aberto."""
    r = conn.execute("SELECT id, envio_id, classificacao, recebida_em, reaberta_em FROM medicao_respostas_orgao r "
                     "WHERE id=?", (resposta_id,)).fetchone()
    if r is None or r["classificacao"] not in PEDIDOS:
        return None
    achados = []
    for como in ("sistema", "outlook", "fora"):
        if como == "sistema":
            linha = conn.execute(
                "SELECT e.id, e.enviado_em AS em, e.tipo, u.nome FROM envios e JOIN "
                f"({_ENVIOS_DA_MEDICAO}) d ON d.envio_id=e.id JOIN medicao_respostas_orgao r ON r.id=? "
                "LEFT JOIN usuarios u ON u.id=e.usuario_id "
                f"WHERE d.medicao_id=? AND e.enviado_em > {_DESDE} ORDER BY e.enviado_em, e.id LIMIT 1",
                (resposta_id, medicao_id)).fetchone()
        elif como == "outlook":
            linha = conn.execute(
                "SELECT p.id, p.enviada_em AS em, p.remetente AS nome FROM medicao_respostas_orgao r "
                "JOIN envios ev ON ev.id=r.envio_id JOIN medicao_mensagens_proprias p ON p.conversa_id=ev.conversa_id "
                f"WHERE r.id=? AND p.enviada_em > {_DESDE} AND {_DE_FORA_DO_SISTEMA} ORDER BY p.enviada_em, p.id LIMIT 1", (resposta_id,)).fetchone()
        else:
            linha = conn.execute(
                "SELECT f.id, f.criado_em AS em, f.respondido_em AS dia, u.nome FROM medicao_respostas_orgao r "
                "JOIN medicao_pedidos_fora f ON f.resposta_id=r.id LEFT JOIN usuarios u ON u.id=f.usuario_id "
                f"WHERE r.id=? AND f.criado_em > {_DESDE} ORDER BY f.criado_em, f.id LIMIT 1", (resposta_id,)).fetchone()
        if linha is not None:
            achados.append({"como": como, "em": linha["em"], "por": linha["nome"],
                            **({"dia": linha["dia"]} if como == "fora" else {}),
                            **({"tipo": linha["tipo"]} if como == "sistema" else {})})
    if not achados:
        return None
    a = min(achados, key=lambda x: x["em"])
    return {**a, "em": tempo.iso_utc(a["em"])}


def _pedido_desta_medicao(conn, medicao_id: int, resposta_id: int):
    """A resposta, se aparece nesta medicao. LookupError se nao."""
    r = conn.execute(f"SELECT r.*, e.tipo AS envio_tipo, e.conversa_id FROM medicao_respostas_orgao r "
                     f"JOIN envios e ON e.id=r.envio_id WHERE r.id=? AND {_DA_MEDICAO}",
                     (resposta_id, medicao_id, medicao_id)).fetchone()
    if r is None:
        raise LookupError("Resposta não encontrada nesta medição")
    return r


def pedido_aberto(conn, medicao_id: int, resposta_id: int) -> bool:
    return any(x["resposta_id"] == resposta_id and x["medicao_id"] == medicao_id for x in _pedidos_em_aberto(conn))


def respondi_por_fora(conn, usuario_id: int, medicao_id: int, resposta_id: int, dia: str,
                      hoje: datetime.date | None = None) -> dict:
    """#1017: a pessoa respondeu o pedido por fora do sistema (Outlook de outra caixa, telefone, portal): fecha o pedido
    com o dia e quem registrou, sem trocar a classificacao. O mesmo desenho do protocolo registrado por fora.
    LookupError: a resposta nao aparece nesta medicao. ValueError: nao ha' pedido aberto, ou o dia nao serve."""
    hoje = hoje or tempo.hoje_local()
    try:
        d = datetime.date.fromisoformat(dia)
    except (TypeError, ValueError):
        raise ValueError("Informe o dia em que respondeu") from None
    with db.mutacao(conn):
        r = _pedido_desta_medicao(conn, medicao_id, resposta_id)
        if r["classificacao"] not in PEDIDOS or not pedido_aberto(conn, medicao_id, resposta_id):
            raise ValueError("Esta resposta não tem pedido aberto")
        recebida = tempo.para_local(_instante(r["recebida_em"])).date()
        if d > hoje:
            raise ValueError("O dia da resposta não pode ser depois de hoje")
        if d < recebida:
            raise ValueError(f"O dia da resposta não pode ser antes do pedido ({recebida:%d/%m/%Y})")
        fid = conn.execute("INSERT INTO medicao_pedidos_fora (resposta_id, respondido_em, usuario_id) VALUES (?,?,?)",
                           (resposta_id, d.isoformat(), usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.pedido_respondido_fora", "medicao", medicao_id, None,
                            {"resposta_id": resposta_id, "registro_id": fid, "dia": d.isoformat(),
                             "classificacao": r["classificacao"], "medicoes": _medicoes_da_resposta(conn, resposta_id)})
    return next(x for x in da_medicao(conn, medicao_id) if x["id"] == resposta_id)


def reabrir(conn, usuario_id: int, medicao_id: int, resposta_id: int) -> dict:
    """#1017: o pedido fechado (pelo sistema, pelo Outlook ou por fora) volta a contar a partir de agora: so' o que vier
    depois fecha de novo. Para o "vou verificar" que fechou o pedido sem atende-lo."""
    with db.mutacao(conn):
        r = _pedido_desta_medicao(conn, medicao_id, resposta_id)
        if r["classificacao"] not in PEDIDOS:
            raise ValueError("Esta resposta não é um pedido do órgão")
        m = conn.execute("SELECT estado FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m["estado"] in ESTADOS_FECHADOS:
            raise ValueError("A medição já foi encerrada: o pedido não se reabre")
        if pedido_aberto(conn, medicao_id, resposta_id):
            raise ValueError("O pedido já está aberto")
        antes = atendimento(conn, medicao_id, resposta_id)
        conn.execute("UPDATE medicao_respostas_orgao SET reaberta_em=datetime('now'), reaberta_por=? WHERE id=?",
                     (usuario_id, resposta_id))
        auditoria.registrar(conn, usuario_id, "medicao.pedido_reaberto", "medicao", medicao_id,
                            {"atendimento": antes}, {"resposta_id": resposta_id,
                                                     "medicoes": _medicoes_da_resposta(conn, resposta_id)})
    return next(x for x in da_medicao(conn, medicao_id) if x["id"] == resposta_id)


def _instante(texto: str) -> datetime.datetime:
    """A data e hora do Graph ("...Z") ou do banco (UTC sem fuso) -> datetime em UTC."""
    d = datetime.datetime.fromisoformat(texto.replace("Z", "+00:00"))
    return (d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)).astimezone(datetime.timezone.utc)


_ROTULO_PEDIDO = {"pediu_documento": "pediu documento", "pediu_revisao": "pediu revisão"}


def eventos(conn, medicao_ids: list[int], out: dict) -> None:
    """Linha do tempo (#1017): a resposta do orgao e o pedido dele (na data da resposta), o atendimento (pelo sistema, pelo
    Outlook ou por fora) e cada "Reabrir"."""
    com_grupo(conn)
    for mid in medicao_ids:
        for r in conn.execute(f"SELECT r.recebida_em, r.remetente_nome, r.remetente, {_GRUPO} AS grupo FROM medicao_respostas_orgao r "
                              f"JOIN envios e ON e.id=r.envio_id WHERE {_DA_MEDICAO} AND e.tipo<>'{ENVIO_DO_FATURAMENTO}' "
                              f"AND {_GRUPO} IN ('resposta','terceiro') AND COALESCE(r.classificacao, '') NOT IN (?,?)", (mid, mid, *PEDIDOS)):
            dia, quem = tempo.para_local(_instante(r["recebida_em"])), r["remetente_nome"] or r["remetente"]
            out[mid].append({"data": _instante(r["recebida_em"]).isoformat(),
                             "texto": f"Órgão respondeu por e-mail em {dia:%d/%m/%Y} ({quem})" if r["grupo"] == "resposta"
                             else f"{quem} escreveu na conversa com o órgão em {dia:%d/%m/%Y}"})
        for r in conn.execute(f"SELECT r.id, r.classificacao, r.recebida_em, r.remetente_nome, r.remetente "
                              f"FROM medicao_respostas_orgao r WHERE {_DA_MEDICAO} AND r.classificacao IN (?,?) "
                              "ORDER BY r.recebida_em", (mid, mid, *PEDIDOS)):
            dia = tempo.para_local(_instante(r["recebida_em"]))
            out[mid].append({"data": _instante(r["recebida_em"]).isoformat(),
                             "texto": f"Órgão {_ROTULO_PEDIDO[r['classificacao']]} por e-mail em {dia:%d/%m/%Y}"
                                      + (f" ({r['remetente_nome'] or r['remetente']})" if r["remetente"] else "")})
            a = atendimento(conn, mid, r["id"])
            if a is None or a["como"] == "sistema":     # o envio do sistema ja' tem o evento dele
                continue
            quando = tempo.para_local(_instante(a["em"]))
            if a["como"] == "outlook":
                texto = f"Pedido do órgão atendido por e-mail enviado pelo Outlook em {quando:%d/%m/%Y} ({a['por']})"
            else:
                texto = (f"Pedido do órgão respondido por fora em {datetime.date.fromisoformat(a['dia']):%d/%m/%Y}"
                         + (f", registrado por {a['por']}" if a["por"] else ""))
            out[mid].append({"data": a["em"], "texto": texto})
    for i in range(0, len(medicao_ids), 500):
        lote = [str(x) for x in medicao_ids[i:i + 500]]
        for r in conn.execute(
                "SELECT a.entidade_id, a.depois, a.criado_em, u.nome FROM audit_log a "
                "LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.entidade='medicao' AND a.acao=? "
                f"AND a.entidade_id IN ({','.join('?' * len(lote))}) ORDER BY a.id", ("medicao.pedido_reaberto", *lote)):
            texto = "Pedido do órgão reaberto"
            out[int(r["entidade_id"])].append({"data": tempo.iso_utc(r["criado_em"]),
                                               "texto": f"{texto} por {r['nome']}" if r["nome"] else texto})


def arquivo_da_resposta(conn, medicao_id: int, arquivo_id: int) -> dict | None:
    """O arquivo que a pessoa anexou ao classificar como "Outros", so' se a resposta aparece na medicao pedida."""
    r = conn.execute("SELECT a.nome, a.arquivo FROM medicao_resposta_arquivos a JOIN medicao_respostas_orgao r "
                     f"ON r.id=a.resposta_id WHERE a.id=? AND {_DA_MEDICAO}",
                     (arquivo_id, medicao_id, medicao_id)).fetchone()
    return dict(r) if r else None


def classificar(conn, usuario_id: int, medicao_id: int, resposta_id: int, classificacao: str, texto: str | None,
                arquivo: tuple[str, bytes, str] | None, sem_arquivo: bool = False) -> dict:
    """Grava a classificacao da resposta (a ultima vale; cada troca fica na auditoria). "Outros" pede texto ou
    arquivo e guarda os dois; nas outras escolhas texto e arquivo sao recusados (o clique e' a classificacao).
    Corrigir o proprio "Outros" sem arquivo novo mantem o documento que ele tem; `sem_arquivo`: a pessoa o tirou.
    LookupError: a resposta nao aparece nesta medicao. ValueError: escolha ou texto invalido."""
    if classificacao not in CLASSIFICACOES:
        raise ValueError("classificação desconhecida")
    texto = (texto or "").strip() or None
    if texto and len(texto) > TEXTO_MAX:
        raise ValueError(f"o texto passa de {TEXTO_MAX} caracteres")
    if classificacao != "outros" and (texto or arquivo is not None):
        raise ValueError("texto e arquivo só em Outros")
    gravado = arquivos.gravar_bytes("respostas", arquivo[1], arquivo[2]) if arquivo is not None else None
    with db.mutacao(conn):
        antes = conn.execute(f"SELECT r.id, r.classificacao, r.classificacao_texto, r.classificacao_arquivo_id, e.tipo AS envio_tipo "
                             "FROM medicao_respostas_orgao r JOIN envios e ON e.id=r.envio_id "
                             f"WHERE r.id=? AND {_DA_MEDICAO}", (resposta_id, medicao_id, medicao_id)).fetchone()
        if antes is None:
            raise LookupError("Resposta não encontrada nesta medição")
        if antes["envio_tipo"] == ENVIO_DO_FATURAMENTO:     # #996: a resposta do faturamento fica no passo Notas
            raise ValueError("A resposta do faturamento não se classifica: a nota dela é validada no passo Notas")
        arquivo_id = (antes["classificacao_arquivo_id"] if classificacao == antes["classificacao"] == "outros" and not sem_arquivo
                      else None)
        if classificacao == "outros" and not texto and gravado is None and arquivo_id is None:
            raise ValueError("em Outros, escreva o que o órgão disse ou anexe o documento")
        if gravado is not None:
            arquivo_id = conn.execute(
                "INSERT INTO medicao_resposta_arquivos (resposta_id, nome, arquivo, sha256, tamanho, usuario_id) "
                "VALUES (?,?,?,?,?,?)", (resposta_id, arquivo[0][:200], gravado[0], gravado[1], len(arquivo[1]),
                                          usuario_id)).lastrowid
        conn.execute("UPDATE medicao_respostas_orgao SET classificacao=?, classificacao_texto=?, classificada_por=?, "
                     "classificada_em=datetime('now'), classificacao_arquivo_id=? WHERE id=?",
                     (classificacao, texto, usuario_id, arquivo_id, resposta_id))
        auditoria.registrar(conn, usuario_id, "medicao.resposta_classificada", "medicao", medicao_id,
                            {"classificacao": antes["classificacao"], "texto": antes["classificacao_texto"],
                             "arquivo_id": antes["classificacao_arquivo_id"]},
                            {"resposta_id": resposta_id, "classificacao": classificacao, "texto": texto, "arquivo_id": arquivo_id,
                             "medicoes": _medicoes_da_resposta(conn, resposta_id),
                             **({"arquivo": {"id": arquivo_id, "nome": arquivo[0][:200], "sha256": gravado[1]}}
                                if gravado else {})})
    return next(x for x in da_medicao(conn, medicao_id) if x["id"] == resposta_id)

"""Pleitos: oficio de reajuste, pedido de prorrogacao de prazo e comunicacao de conclusao (bloco 7; spec
2026-09-21 §5.2, §7.2 a §7.4).

Mesmo caminho do protocolo (bloco 5), com um documento so': carta gerada -> anexos arrastados -> baixar ->
assinar no DocuSign -> arrastar o assinado (mesma conferencia) -> previa -> enviar. O instrumento que
atende o pleito (apostilamento, aditivo de prazo) e' calculado em `reajuste` e `prazos`, nao gravado aqui.
Pleito enviado antes do sistema entra pelo cadastro (`pleitos_anteriores`, origem 'cadastro').
"""
import datetime
import json
import re
from collections import Counter
from html import escape

from app import nome_obra
from app import (ac_da_carta, arquivos, assinatura, auditoria, carta, correio, db, destinatarios, dinheiro, envio_reserva,
                 espelhos, leitura_planilha_reajuste, medicoes, oficios, paineis, pdfs, prazos, reajuste, tempo, texto)
from app import html_email

TIPOS = ("reajuste", "prazo", "conclusao")
# Pecas que o orgao pode pedir no pleito de reajuste, alem das da IN (cadastro: `pecas_pleito_reajuste`; issue #50,
# apostilamento do reajuste anual da Prefeitura de Cuiaba). Mesmos valores do CHECK da migracao 037.
PECAS_ORGAO = ("falencia", "contrato_social", "documento_representante", "balanco")
TIPOS_ANEXO = ("planilha_calculo", "cronograma", "outro") + PECAS_ORGAO
# IN 001/2024 art. 21 §1º: o pleito de reajuste leva memoria de calculo e cronograma; o de prazo, o cronograma.
EXIGIDOS = {"reajuste": ("planilha_calculo", "cronograma"), "prazo": ("cronograma",), "conclusao": (), "valor": ()}
# issue #398: 'valor' (pedido de aditivo de valor) so' entra pelo cadastro; fora de TIPOS, nao tem carta nem envio
ROTULO = {"reajuste": "Pleito de reajuste", "prazo": "Pedido de prorrogação", "conclusao": "Comunicação de conclusão",
          "valor": "Pedido de valor"}
ROTULO_ANEXO = {"planilha_calculo": "Memória de cálculo do reajuste", "cronograma": "Cronograma físico-financeiro",
                "outro": "Outro anexo", "falencia": "Certidão de falência", "contrato_social": "Contrato social",
                "documento_representante": "Documento do representante legal", "balanco": "Balanço patrimonial"}
TIPO_ENVIO = {"reajuste": "pleito_reajuste", "prazo": "carta_prazo", "conclusao": "conclusao"}
CHAVE_TEXTOS = {"reajuste": "pleito_reajuste", "prazo": "prazo", "conclusao": "conclusao"}
# Pleito de reajuste que reemite o anterior (issue #277; spec 2026-10-20 §2.2, migracoes 043 e 050): a reiteracao
# (familia B, so' MT-PAR e Prefeitura) cobra o apostilamento sem cronograma novo; a reemissao do cronograma (apos
# aditivo) e' o pleito da familia A de novo, com os mesmos anexos.
REEMISSOES = ("reiteracao", "cronograma")
FAMILIAS_REITERACAO = ("mtpar", "prefeitura")
ROTULO_REEMISSAO = {"reiteracao": "Reiteração do pleito de reajuste", "cronograma": "Reemissão do pleito de reajuste"}
MIN_JUSTIFICATIVA = 10
_CHUVA = re.compile(r"\bchuv", re.IGNORECASE)
_MESES = carta.MESES


class RascunhoAberto(ValueError):
    """Ja' ha' pleito do sistema, nem enviado nem descartado, do mesmo contrato, tipo e ciclo (a API devolve 409)."""


def _linha(conn, pleito_id: int) -> dict:
    r = conn.execute("SELECT * FROM pleitos WHERE id=?", (pleito_id,)).fetchone()
    if r is None:
        raise ValueError(f"Pleito {pleito_id} não encontrado")
    return dict(r)


def _contrato(conn, contrato_id: int) -> dict:
    c = conn.execute("SELECT * FROM contratos WHERE id=?", (contrato_id,)).fetchone()
    if c is None:
        raise ValueError(f"Contrato {contrato_id} não encontrado")
    return dict(c)


def _orgao(conn, c: dict) -> tuple[str, dict, dict]:
    if not c.get("orgao_id"):
        raise ValueError("Contrato sem órgão no cadastro: não há para quem mandar o ofício")
    o = conn.execute("SELECT * FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
    return o["familia"], json.loads(o["regras"] or "{}"), dict(o)


def _obra(c: dict) -> str:
    return nome_obra.curto(c)


def _br(iso: str | None) -> str:
    return f"{iso[8:10]}/{iso[5:7]}/{iso[:4]}" if iso else ""


def _reiteracao(p: dict) -> bool:
    return p.get("reemissao") == "reiteracao"


def _rotulo(p: dict) -> str:
    if not p.get("reemite_pleito_id"):
        return ROTULO[p["tipo"]]
    return ROTULO_REEMISSAO[p.get("reemissao") or "cronograma"]        # sem `reemissao` (antes da 050): cronograma


def _tipo_envio(p: dict) -> str:
    return "pleito_reiteracao" if _reiteracao(p) else TIPO_ENVIO[p["tipo"]]


def _editavel(p: dict) -> None:
    if p["situacao"] in ("enviado", "descartado"):
        raise ValueError(f"Pleito {p['situacao']}: não pode ser alterado")


def _anexos_de(conn, pleito_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT * FROM pleito_anexos WHERE pleito_id=? AND removido_em IS NULL ORDER BY id", (pleito_id,))]


def _bytes(rel: str) -> bytes:
    return arquivos.caminho_seguro(rel).read_bytes()


def _exigidos(conn, p: dict) -> tuple[str, ...]:
    """Anexos que o pleito cobra: os da IN e, no reajuste, as pecas que o orgao declara no cadastro."""
    if p["tipo"] != "reajuste":
        return EXIGIDOS[p["tipo"]]
    if _reiteracao(p):              # a reiteracao so' cobra o apostilamento: o cronograma e' o do pleito anterior
        return ()
    # sem _orgao(): pleito do cadastro pode ser de contrato sem orgao, e o detalhe nao pode quebrar por isso
    o = conn.execute("SELECT o.regras FROM contratos c JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                     (p["contrato_id"],)).fetchone()
    regras = json.loads(o["regras"] or "{}") if o else {}
    return EXIGIDOS["reajuste"] + tuple(t for t in (regras.get("pecas_pleito_reajuste") or []) if t in PECAS_ORGAO)


def _medicao_final(conn, contrato_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND final=1 ORDER BY final_em DESC, id DESC LIMIT 1",
                     (contrato_id,)).fetchone()
    return dict(r) if r else None


# --- criar e anexos --------------------------------------------------------------------------------

def _aberto(conn, contrato_id: int, tipo: str, data_base_mes: str | None, ciclo: int | None):
    """Pleito do sistema, nem enviado nem descartado, do mesmo contrato, tipo e ciclo (o que trava abrir outro)."""
    return conn.execute("SELECT numero_oficio FROM pleitos WHERE contrato_id=? AND tipo=? AND origem='sistema' "
                        "AND data_base_mes IS ? AND ciclo IS ? AND situacao NOT IN ('enviado','descartado') "
                        "LIMIT 1", (contrato_id, tipo, data_base_mes, ciclo)).fetchone()


def _original(conn, p: dict) -> dict:
    """O pedido que a reiteracao cobra: sobe pelas reiteracoes ate' o pleito que nao e' reiteracao."""
    a = _linha(conn, p["reemite_pleito_id"])
    vistos = {p["id"]}
    while _reiteracao(a) and a["reemite_pleito_id"] and a["id"] not in vistos:
        vistos.add(a["id"])
        a = _linha(conn, a["reemite_pleito_id"])
    return a


def _textos_reiteracao(conn) -> bool:
    try:
        return bool(carta.config(conn).get("pleito_reiteracao"))
    except ValueError:
        return False


def _vigente(conn, p: dict) -> dict | None:
    """O pleito enviado mais recente do ciclo do pleito: o unico que se reitera ou se reemite."""
    return reajuste._pleito(conn, p["contrato_id"], p["data_base_mes"], p["ciclo"])


def _apostilado(conn, p: dict) -> bool:
    unica = conn.execute("SELECT COUNT(*) FROM contrato_datas_base WHERE contrato_id=?",
                         (p["contrato_id"],)).fetchone()[0] == 1
    # o mesmo criterio da aba e dos avisos (reajuste.apostilamento_do_ciclo): termo do ciclo que nao atendeu o
    # pleito vigente nao fecha o ciclo (revisor R2 e gate Sol S1, PR #317)
    return reajuste.apostilamento_do_ciclo(conn, p["contrato_id"], p["data_base_mes"], p["ciclo"], unica) is not None


def _recusa_reemissao(conn, anterior: dict, reemissao: str, familia: str | None) -> str | None:
    """Por que `anterior` nao pode ser reiterado/reemitido agora (None: pode). Fora do BEGIN, para a tela; dentro,
    de novo, para a gravacao."""
    if anterior["tipo"] != "reajuste" or not anterior["data_base_mes"] or anterior["ciclo"] is None:
        return "Só o pleito de reajuste se reitera ou se reemite"
    if anterior["situacao"] != "enviado":
        return "Só se reitera ou reemite pleito enviado"
    vig = _vigente(conn, anterior)
    if vig and vig["id"] != anterior["id"]:
        return (f"Este pleito já foi seguido pelo {vig['numero_oficio'] or 'ofício sem número'}: reitere ou "
                "reemita o mais recente")
    if reemissao == "reiteracao":
        if familia not in FAMILIAS_REITERACAO:
            return "A reiteração é da MT-PAR e da Prefeitura; nos outros órgãos, reemita o cronograma"
        if not _textos_reiteracao(conn):        # sem eles a carta nao monta e o rascunho travaria o ciclo
            return "O texto da carta de reiteração ainda não está no cadastro"
    elif reemissao == "cronograma":
        # spec 2026-10-20 §2.2, estado `reemitir`: aditivo de prazo ou valor assinado depois do ultimo pleito
        # enviado (o ultimo pedido: a reiteracao nao traz cronograma)
        pedido = reajuste._pleito(conn, anterior["contrato_id"], anterior["data_base_mes"], anterior["ciclo"],
                                  sem_reiteracao=True) or anterior
        if not reajuste.aditivo_depois(conn, anterior["contrato_id"], pedido["enviado_em"]):
            return ("Não há aditivo de prazo ou valor assinado depois do último pleito: o cronograma de reajuste "
                    "só se reemite depois de um aditivo")
    # o apostilamento fecha o ciclo (spec 2026-09-21 §7.2): como o antigo "Reenviar pleito", nada se reemite depois
    if _apostilado(conn, anterior):
        return "O ciclo já está apostilado: não há o que reiterar nem reemitir"
    return None


def reemissoes_possiveis(conn, p: dict) -> list[str]:
    """O que a tela oferece no pleito: reiterar e/ou reemitir o cronograma (vazio quando nada cabe ou ja' ha'
    pleito em aberto no ciclo, que se continua em vez de abrir outro)."""
    if p["tipo"] != "reajuste" or p["situacao"] != "enviado" or not p["data_base_mes"]:
        return []
    if _aberto(conn, p["contrato_id"], "reajuste", p["data_base_mes"], p["ciclo"]):
        return []
    o = conn.execute("SELECT o.familia FROM contratos c JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                     (p["contrato_id"],)).fetchone()
    if o is None:
        return []
    return [r for r in REEMISSOES if _recusa_reemissao(conn, p, r, o["familia"]) is None]


def _canonico(conn, c: dict, numero: str | None, hoje: datetime.date) -> str:
    sigla = conn.execute("SELECT sigla_oficio FROM entidades WHERE id=?",
                         (c["entidade_id"],)).fetchone()["sigla_oficio"] if c.get("entidade_id") else "LT"
    return oficios.canonico(numero or "", sigla, hoje.year)


def _conferir_prazo(dias: int | None, justificativa: str | None) -> None:
    if not isinstance(dias, int) or dias <= 0:
        raise ValueError("Informe quantos dias de prorrogação pedir")
    if not justificativa:
        raise ValueError("Informe a justificativa do pedido de prazo")


def numero(conn, contrato_id: int, digitado: str, pleito_id: int | None = None) -> dict:
    """O numero digitado como sai na carta e onde mais ele ja' foi usado (aviso, nao trava), antes de criar ou corrigir."""
    canon = _canonico(conn, _contrato(conn, contrato_id), digitado, tempo.hoje_local())
    return {"numero_oficio": canon, "na_carta": oficios.na_carta(canon),
            "usos": oficios.usos(conn, canon, ignorar=("pleito", pleito_id) if pleito_id else None)}


def criar(conn, usuario_id: int, contrato_id: int, tipo: str, numero_oficio: str, data_base_mes: str | None = None,
          dias: int | None = None, justificativa: str | None = None, hoje: datetime.date | None = None,
          reemite_pleito_id: int | None = None, reemissao: str | None = None) -> int:
    hoje = hoje or tempo.hoje_local()
    if tipo not in TIPOS:
        raise ValueError(f"Tipo de pleito inválido: {tipo!r}")
    c = _contrato(conn, contrato_id)
    familia = _orgao(conn, c)[0]
    canon = _canonico(conn, c, numero_oficio, hoje)
    ciclo = None
    justificativa = (justificativa or "").strip() or None
    anterior = None
    if reemite_pleito_id is not None or reemissao is not None:
        if tipo != "reajuste":
            raise ValueError("Só o pleito de reajuste se reitera ou se reemite")
        if reemissao not in REEMISSOES or reemite_pleito_id is None:
            raise ValueError("Diga qual pleito se reitera ou se reemite, e se é reiteração ou cronograma")
        anterior = _linha(conn, reemite_pleito_id)
        if anterior["contrato_id"] != contrato_id:
            raise ValueError("O pleito anterior é de outro contrato")
        if (motivo := _recusa_reemissao(conn, anterior, reemissao, familia)):
            raise ValueError(motivo)
    if anterior:
        # o mesmo ciclo do anterior (que pode ser um ciclo que ainda espera o apostilamento)
        data_base_mes, ciclo, dias = anterior["data_base_mes"], anterior["ciclo"], None
    elif tipo == "reajuste":
        ciclos = {k["data_base_mes"]: k for k in reajuste.ciclos(conn, contrato_id, hoje)}
        if data_base_mes is None and len(ciclos) == 1:
            data_base_mes = next(iter(ciclos))
        if data_base_mes not in ciclos:
            raise ValueError(f"Data-base {data_base_mes!r} não é do contrato (ou o contrato não tem reajuste)")
        ciclo = ciclos[data_base_mes]["ciclo"]
        dias = None
    elif tipo == "prazo":
        _conferir_prazo(dias, justificativa)
        data_base_mes = None
    else:
        if not c.get("encerramento_iniciado_em"):
            raise ValueError("Comunicação de conclusão só para contrato em encerramento (marque a medição final)")
        data_base_mes, dias = None, None
    with db.mutacao(conn):
        # dentro do BEGIN IMMEDIATE: dois cliques simultaneos nao abrem dois oficios do mesmo ciclo (issue #9)
        aberto = _aberto(conn, contrato_id, tipo, data_base_mes, ciclo)
        if aberto:
            onde = "para este ciclo" if ciclo else "deste tipo"
            raise RascunhoAberto(f"Já há um pleito em aberto {onde} ({ROTULO[tipo].lower()} "
                                 f"{aberto['numero_oficio'] or 'sem número'}): continue nele ou descarte-o antes "
                                 "de criar outro")
        # de novo dentro do BEGIN: outra aba pode ter enviado outro pleito do ciclo entre a leitura e aqui
        if anterior and (motivo := _recusa_reemissao(conn, _linha(conn, anterior["id"]), reemissao, familia)):
            raise ValueError(motivo)
        pid = conn.execute("INSERT INTO pleitos (contrato_id, tipo, data_base_mes, ciclo, dias, justificativa, "
                           "numero_oficio, usuario_id, reemite_pleito_id, reemissao) VALUES (?,?,?,?,?,?,?,?,?,?)",
                           (contrato_id, tipo, data_base_mes, ciclo, dias, justificativa, canon, usuario_id,
                            reemite_pleito_id if anterior else None, reemissao if anterior else None)).lastrowid
        auditoria.registrar(conn, usuario_id, "pleito.criar", "pleito", pid, None,
                            {"tipo": tipo, "numero_oficio": canon, "ano_digitado": oficios.digitou_o_ano(numero_oficio),
                             "data_base_mes": data_base_mes, "ciclo": ciclo, "dias": dias,
                             "fatos": _fatos(conn, _linha(conn, pid), hoje), **({"reemite_pleito_id": anterior["id"], "reemissao": reemissao}
                                              if anterior else {})})
        _trocar_curva_s(conn, usuario_id, tipo, contrato_id, pid)
    return pid


_CORRIGIVEIS = ("numero_oficio", "dias", "justificativa")


def corrigir(conn, usuario_id: int, pleito_id: int, numero_oficio: str, dias: int | None = None,
             justificativa: str | None = None, hoje: datetime.date | None = None, visto: dict | None = None) -> None:
    """O numero do oficio e, no pedido de prazo, os dias e a justificativa se corrigem ate' o envio, sem descartar o oficio
    nem os anexos. A carta montada e a assinada deixam de valer: monta-se de novo. O texto padrao se refaz; o que a pessoa
    mexeu fica, e `_dado_velho` diz o que nele e' de antes. `visto`: o pedido, a carta montada e a assinada que a janela
    mostrava (a rota os exige); com outros no servidor, recusa (`CartaMudou`), para nao desfazer a correcao da outra pessoa."""
    p = _linha(conn, pleito_id)
    _editavel(p)
    hoje = hoje or tempo.hoje_local()
    novo = {"numero_oficio": _canonico(conn, _contrato(conn, p["contrato_id"]), numero_oficio, hoje)}
    if p["tipo"] == "prazo":
        justificativa = (justificativa or "").strip()
        _conferir_prazo(dias, justificativa)
        novo |= {"dias": dias, "justificativa": justificativa}
    with db.mutacao(conn):
        agora = _anexos_mudaveis(conn, pleito_id)
        antes = {k: agora[k] for k in novo}
        if antes == novo:
            return
        if visto is not None:
            if any(agora[k] != visto[k] for k in _CORRIGIVEIS):
                raise _mudou_depois(conn, pleito_id, ("pleito.corrigir",), "confira os dados de agora")
            conferir_carta_vista(conn, agora, visto["montado_sha256"])
            conferir_assinada_vista(conn, agora, visto["assinado_sha256"])
        try:
            mexido = (agora["corpo_carta"] or "") != corpo_padrao(conn, pleito_id, hoje)
        except ValueError:          # sem os textos no cadastro nao ha' padrao: o texto da carta fica
            mexido = True
        conn.execute(f"UPDATE pleitos SET {', '.join(f'{k}=?' for k in novo)}, corpo_carta=?, montado_arquivo=NULL, "
                     "montado_sha256=NULL, montado_paginas=NULL, assinado_arquivo=NULL, assinado_sha256=NULL, conferencia=NULL, "
                     "situacao='rascunho' WHERE id=?", (*novo.values(), agora["corpo_carta"] if mexido else None, pleito_id))
        auditoria.registrar(conn, usuario_id, "pleito.corrigir", "pleito", pleito_id, antes,
                            {**novo, "ano_digitado": _ano_digitado(conn, agora, numero_oficio, novo["numero_oficio"])})


def _ano_digitado(conn, p: dict, digitado: str, canon: str) -> bool | None:
    """Se o ano do numero corrigido foi escolha da pessoa, como a criacao guarda. A janela traz o numero inteiro: o ano que
    ela nao mudou continua valendo como antes."""
    if not oficios.digitou_o_ano(digitado):
        return False
    return canon[-4:] != (p["numero_oficio"] or "")[-4:] or oficios.ano_digitado(conn, "pleito", p["id"])


# A curva S gerada mora numa pasta so' dela: o `arquivo` "curvas/<sha>.xlsx" e' o que a distingue de um anexo
# arrastado (sempre "pleitos/<sha>.<ext>", mesmo com o nome "Curva S.xlsx"), sem coluna nova na tabela -- a
# migracao 037 reconstroi `pleito_anexos` com as colunas dela e perderia qualquer coluna acrescentada depois.
PASTA_CURVA_S = "curvas"


CURVA_S_OBRIGATORIA = ("A curva S vai com o pedido de prazo e não se remove: para trocá-la pela dos dados de agora, "
                       "use Atualizar curva S")
CURVA_S_FALTA = "Curva S não anexada: atualize a curva S"
CURVA_S_MUDOU = "A curva S mudou desde a carta montada: atualize a curva S"
CURVA_S_ILEGIVEL = "O arquivo da curva S anexada sumiu ou está corrompido: atualize a curva S"
ARQUIVO_SUMIDO = "Não foi possível ler {o_que} no disco do servidor: {acao}"     # issue #441
# O que fazer quando a carta nao se le do disco. Remontar muda a carta (a data, por exemplo) e invalida a assinada:
# so' se manda remontar quando a montada tambem sumiu; com a montada no disco, basta subir a assinada de novo.
SUBA_A_ASSINADA = "suba a carta assinada de novo"
REMONTE_E_ASSINE = "monte a carta de novo, baixe, assine e suba a assinada"
NOME_RESERVADO = f"O nome {carta.NOME_CURVA_S} é o da curva S gerada pelo sistema: renomeie o arquivo para anexá-lo"


def _gerada(a: dict) -> bool:
    """O anexo e' a curva S que o sistema gerou (pasta `curvas/`), nao um arrastado."""
    return (a.get("arquivo") or "").startswith(f"{PASTA_CURVA_S}/")


def _linhas_curva_s(conn, tipo: str, contrato_id: int) -> list[dict]:
    """Issue #293 (spec 2026-10-20 §4 item 3): as linhas da curva S do pedido de prazo, gerada do cronograma vigente,
    do anterior a ultima repactuacao (D9) e do medido. Vazia fora do pedido de prazo e sem previsto vigente: so' o
    medido, com o previsto zerado em todas as linhas, nao e' a curva do cronograma e nao vai ao orgao."""
    if tipo != "prazo":
        return []
    linhas = paineis.curva_s(conn, contrato_id)
    return linhas if any(x["previsto_vigente_centavos"] > 0 for x in linhas) else []


def _curvas_em_vigor(conn, pleito_id: int) -> list[dict]:
    """As curvas geradas em vigor do pleito (id, arquivo e sha256; o normal e' uma so', ou nenhuma)."""
    return [dict(r) for r in conn.execute("SELECT id, arquivo, sha256 FROM pleito_anexos WHERE pleito_id=? AND "
                                          "arquivo LIKE ? AND removido_em IS NULL ORDER BY id",
                                          (pleito_id, f"{PASTA_CURVA_S}/%"))]


def _bytes_ou_nada(rel: str) -> bytes | None:
    """Os bytes do arquivo, ou None se ele sumiu do disco (backup sem `curvas/`, #441)."""
    try:
        return _bytes(rel)
    except (OSError, ValueError):
        return None


def _conteudo_anexado(a: dict, dados: bytes | None) -> list[tuple] | None:
    """Issue #447: o conteudo da curva anexada, sobre os bytes `dados` ja' lidos do arquivo (o mesmo buffer que vai
    no e-mail); None se o arquivo sumiu, nao bate com o sha256 gravado ou nao se le como curva S."""
    if dados is None:
        return None
    if arquivos.sha_de(dados) != a["sha256"]:
        return None
    try:
        return carta.ler_curva_s(dados)
    except ValueError:
        return None


def _trocar_curva_s(conn, usuario_id: int, tipo: str, contrato_id: int, pleito_id: int) -> None:
    """Dentro do BEGIN IMMEDIATE de `criar`, `montar` e `atualizar_curva_s`: a curva sai da mesma leitura que decide a
    troca (medicao cancelada ou versao nova do cronograma no meio nao misturam dois retratos). O xlsx e' gravado
    pelo sha256 antes da linha do banco; a gerada antes fica marcada como removida (nunca apagada) e a do dia entra
    nos anexos (`pleito.curva_s`). Mesmo conteudo com o arquivo integro: nada muda (issue #447: compara as celulas,
    nao os bytes). Arquivo sumido ou corrompido: a curva e' regravada. Sem curva a gerar, a que estava em vigor sai e
    nenhuma entra (`pleito.curva_s_removida`)."""
    if tipo != "prazo":
        return
    linhas = _linhas_curva_s(conn, tipo, contrato_id)
    agora = carta.conteudo_curva_s(linhas) if linhas else None
    em_vigor = _curvas_em_vigor(conn, pleito_id)
    if agora is None and not em_vigor:
        return
    if agora is not None and len(em_vigor) == 1 and \
            _conteudo_anexado(em_vigor[0], _bytes_ou_nada(em_vigor[0]["arquivo"])) == agora:
        return
    removidas = [x["id"] for x in em_vigor]
    conn.executemany("UPDATE pleito_anexos SET removido_em=datetime('now') WHERE id=?", [(x,) for x in removidas])
    antes = {"anexos_removidos": removidas} if removidas else None
    if agora is None:
        auditoria.registrar(conn, usuario_id, "pleito.curva_s_removida", "pleito", pleito_id, antes, None)
        return
    dados = carta.curva_s_xlsx(linhas)
    rel, sha = arquivos.gravar_bytes(PASTA_CURVA_S, dados, "xlsx")
    aid = conn.execute("INSERT INTO pleito_anexos (pleito_id, tipo, nome, arquivo, sha256, tamanho, ext) "
                       "VALUES (?, 'outro', ?, ?, ?, ?, 'xlsx')",
                       (pleito_id, carta.NOME_CURVA_S, rel, sha, len(dados))).lastrowid
    auditoria.registrar(conn, usuario_id, "pleito.curva_s", "pleito", pleito_id, antes,
                        {"anexo_id": aid, "nome": carta.NOME_CURVA_S, "sha256": sha})


def _problema_curva_s(conn, p: dict, lidas: dict[int, bytes | None] | None = None) -> str | None:
    """Rodada 2 da PR #436 (a regra do termo no oficio, PR #435): a curva anexada tem de ser a dos dados de agora.
    Com curva a gerar, exatamente uma gerada em vigor, com o arquivo integro e as mesmas celulas (issue #447: o
    conteudo, nao os bytes do zip); sem curva a gerar, nenhuma em vigor. Fora disso o envio recusa e a justificativa
    nao libera: cronograma novo, medicao mudada ou cancelada, versoes superadas, arquivo sumido ou o pedido montado
    antes da curva existir pedem "Atualizar curva S" (`atualizar_curva_s`), que nao mexe na carta assinada.

    `lidas` (id do anexo -> bytes, de `_ler_anexos`): confere sobre esse buffer, o mesmo que vai no e-mail, sem ler
    o disco de novo (gate Sol na PR #455: o arquivo trocado depois da conferencia nao sai sem ser conferido)."""
    if p["tipo"] != "prazo":
        return None
    linhas = _linhas_curva_s(conn, p["tipo"], p["contrato_id"])
    em_vigor = _curvas_em_vigor(conn, p["id"])
    if not linhas:
        return CURVA_S_MUDOU if em_vigor else None
    if not em_vigor:
        return CURVA_S_FALTA
    if len(em_vigor) != 1:
        return CURVA_S_MUDOU
    a = em_vigor[0]
    if lidas is not None and a["id"] not in lidas:
        return CURVA_S_MUDOU
    conteudo = _conteudo_anexado(a, lidas[a["id"]] if lidas is not None else _bytes_ou_nada(a["arquivo"]))
    if conteudo is None:
        return CURVA_S_ILEGIVEL
    return None if conteudo == carta.conteudo_curva_s(linhas) else CURVA_S_MUDOU


def atualizar_curva_s(conn, usuario_id: int, pleito_id: int) -> None:
    """Issue #447: troca a curva S do pedido de prazo pela dos dados de agora sem montar a carta de novo. O texto da
    carta nao cita valor da curva, entao a carta montada e a assinada ficam (montar apagaria a assinatura do
    DocuSign a cada medicao protocolada entre o montar e o envio)."""
    p = _linha(conn, pleito_id)
    _editavel(p)
    if p["tipo"] != "prazo":
        raise ValueError("Só o pedido de prorrogação leva a curva S")
    with db.mutacao(conn):
        _anexos_mudaveis(conn, pleito_id)
        _trocar_curva_s(conn, usuario_id, p["tipo"], p["contrato_id"], pleito_id)


def _anexos_mudaveis(conn, pleito_id: int) -> dict:
    """Dentro do BEGIN IMMEDIATE (como em `_gravar_previsao`): com o e-mail saindo, a carta e os anexos sao os que
    foram conferidos depois da reserva e vao no e-mail; trocar um ali mandaria ao orgao o que nao se conferiu. E
    enviado (ou descartado) enquanto se montava ou conferia, nao volta a ser editavel. Devolve a linha relida."""
    agora = _linha(conn, pleito_id)
    _editavel(agora)
    if agora["envio_reservado_em"]:
        raise envio_reserva.reservado(conn, "pleitos", agora["id"])
    return agora


def adicionar_anexo(conn, usuario_id: int, pleito_id: int, tipo: str, nome: str, dados: bytes, ext: str) -> int:
    if tipo not in TIPOS_ANEXO:
        raise ValueError(f"Tipo de anexo inválido: {tipo!r}")
    if ext not in ("pdf", "xlsx"):
        raise ValueError("O anexo é um PDF ou uma planilha .xlsx")
    p = _linha(conn, pleito_id)
    _editavel(p)
    # so' no prazo, o unico que gera a curva: o orgao receberia duas "Curva S" (nos outros, `_nome_unico` basta)
    if p["tipo"] == "prazo" and (nome or "").strip().casefold() == carta.NOME_CURVA_S.casefold():
        raise ValueError(NOME_RESERVADO)
    rel, sha = arquivos.gravar_bytes("pleitos", dados, ext)
    with db.mutacao(conn):
        _anexos_mudaveis(conn, pleito_id)
        aid = conn.execute("INSERT INTO pleito_anexos (pleito_id, tipo, nome, arquivo, sha256, tamanho, ext) "
                           "VALUES (?,?,?,?,?,?,?)", (pleito_id, tipo, nome, rel, sha, len(dados), ext)).lastrowid
        auditoria.registrar(conn, usuario_id, "pleito.anexo", "pleito", pleito_id, None,
                            {"anexo_id": aid, "tipo": tipo, "nome": nome, "sha256": sha})
    return aid


def remover_anexo(conn, usuario_id: int, pleito_id: int, anexo_id: int) -> None:
    p = _linha(conn, pleito_id)
    _editavel(p)
    with db.mutacao(conn):
        _anexos_mudaveis(conn, pleito_id)
        a = conn.execute("SELECT arquivo FROM pleito_anexos WHERE id=? AND pleito_id=?", (anexo_id, pleito_id)).fetchone()
        if a is not None and _gerada(dict(a)):        # decisao da rodada 1 da PR #436: a curva S do prazo e' obrigatoria
            raise ValueError(CURVA_S_OBRIGATORIA)
        n = conn.execute("UPDATE pleito_anexos SET removido_em=datetime('now') "
                         "WHERE id=? AND pleito_id=? AND removido_em IS NULL", (anexo_id, pleito_id)).rowcount
        if n != 1:
            raise ValueError("Anexo não encontrado")
        auditoria.registrar(conn, usuario_id, "pleito.anexo_removido", "pleito", pleito_id, None, {"anexo_id": anexo_id})


ANEXO_RESTAURADO = "pleito.anexo_restaurado"


def desfazer_remocao_anexo(conn, usuario: dict, pleito_id: int, anexo_id: int) -> None:
    """O Desfazer (15 s na tela) do "Remover" do anexo (#1046; regras comuns em `desfazer.remocao`): o anexo volta
    como se fosse anexado de novo, com o pleito editavel e sem o e-mail saindo (`_anexos_mudaveis`). Recusas:
    `desfazer.NaoDesfaz` (409), `desfazer.SemPermissao` (403), `EnvioEmAndamento` (409), ValueError (422)."""
    from app import desfazer
    _editavel(_linha(conn, pleito_id))
    with db.mutacao(conn):
        _anexos_mudaveis(conn, pleito_id)
        a = conn.execute("SELECT removido_em FROM pleito_anexos WHERE id=? AND pleito_id=?",
                         (anexo_id, pleito_id)).fetchone()
        if a is None:
            raise ValueError("Anexo não encontrado")
        ev = desfazer.remocao(conn, usuario, "pleito", pleito_id, "pleito.anexo_removido", "anexo_id", anexo_id,
                              a["removido_em"])
        cur = conn.execute("UPDATE pleito_anexos SET removido_em=NULL WHERE id=? AND removido_em IS NOT NULL",
                           (anexo_id,))
        db.exigir_uma_linha(cur, "O anexo mudou enquanto a remoção era desfeita: confira e tente de novo")
        auditoria.registrar(conn, usuario["id"], ANEXO_RESTAURADO, "pleito", pleito_id,
                            {"anexo_id": anexo_id, "removido_em": a["removido_em"]},
                            {"anexo_id": anexo_id, "removido_em": None, "remocao_auditoria_id": ev})

# --- previsao de reajuste (issue #272; spec 2026-10-20 §2.2) -----------------------------------------

MAX_COMPETENCIAS = leitura_planilha_reajuste.MAX_COMPETENCIAS
PREVISAO_NA_REITERACAO = "Reiteração não traz previsão de reajuste: vale a do pleito reiterado"
MEMORIA_DIVERGENTE = "A memória de cálculo anexada não é a planilha da previsão aceita"
MEMORIA_AUSENTE = "A planilha da previsão aceita não está anexada"
CARTA_REMONTADA = "A carta foi montada de novo enquanto se conferia o assinado; baixe a carta nova e assine de novo"
_COMPETENCIA = re.compile(r"[0-9]{4}-(0[1-9]|1[0-2])")


def gravar_previsao_planilha(conn, usuario_id: int, pleito_id: int, dados: bytes, sha256_conferido: str) -> int:
    """Aceite da planilha conferida: o servidor rele o arquivo e grava o que ELE leu, com origem 'pleito' (a tela
    nao escolhe a origem nem os valores). `sha256_conferido` e' o da leitura que a pessoa viu: outro arquivo no
    aceite e' recusado. Fora do modelo levanta `PlanilhaNaoReconhecida` (um ValueError)."""
    sha = arquivos.sha_de(dados)
    if sha != (sha256_conferido or "").lower():
        raise ValueError("A planilha do aceite não é a que foi conferida; anexe e confira de novo")
    linhas = leitura_planilha_reajuste.ler(dados)
    return _gravar_previsao(conn, usuario_id, pleito_id, "pleito", linhas, {"planilha_sha256": sha})


def gravar_previsao_digitada(conn, usuario_id: int, pleito_id: int, linhas: list[dict]) -> int:
    """Previsao digitada pela pessoa (planilha fora do modelo, fila humana): sempre origem 'manual'."""
    return _gravar_previsao(conn, usuario_id, pleito_id, "manual", linhas, {})


def _planilha_aceita(conn, pleito_id: int) -> str | None:
    """sha256 da ultima planilha aceita (origem 'pleito') neste pleito. Vem da auditoria da gravacao, que entra no
    mesmo commit das previsoes e e' append-only (indice `ix_audit_log_entidade`, migracao 036)."""
    for r in conn.execute("SELECT depois FROM audit_log WHERE entidade='pleito' AND entidade_id=? "
                          "AND acao='pleito.previsao' ORDER BY id DESC", (str(pleito_id),)):
        d = json.loads(r["depois"] or "{}")
        if d.get("origem") == "pleito":
            return d.get("planilha_sha256")
    return None


def _memoria_da_previsao(conn, p: dict) -> str | None:
    """Com previsao lida da planilha, toda planilha .xlsx anexada como memoria de calculo tem de ser a aceita:
    senao o orgao recebe uma planilha e a dashboard mostra outra ('divergente', o envio e' recusado). Sem nenhuma
    .xlsx na memoria (so' PDF, ou nada) a aceita nao esta' la' ('ausente'): pendencia que a justificativa libera,
    porque o PDF pode ser a mesma planilha impressa e nao ha' como casar um com o outro. None: nada a apontar."""
    sha = _planilha_aceita(conn, p["id"]) if p["tipo"] == "reajuste" else None
    if not sha:
        return None
    memorias = {a["sha256"] for a in _anexos_de(conn, p["id"]) if a["tipo"] == "planilha_calculo" and a["ext"] == "xlsx"}
    if not memorias:
        return "ausente"
    return "divergente" if memorias != {sha} else None


def _memoria_divergente(conn, p: dict) -> bool:
    return _memoria_da_previsao(conn, p) == "divergente"


def _fonte(conn, r) -> str:
    if r["origem"] == "apostilamento":
        return "a do apostilamento"
    num = conn.execute("SELECT numero_oficio FROM pleitos WHERE id=?", (r["pleito_id"],)).fetchone()
    lida = "lida da planilha" if r["origem"] == "pleito" else "digitada"
    return f"a {lida} do pleito {(num and num[0]) or 'sem número'}"


def _gravar_previsao(conn, usuario_id: int, pleito_id: int, origem: str, linhas: list[dict], extra: dict) -> int:
    """Uma linha de `reajuste_previsoes` por competencia (evento; aceitar de novo grava outra leva e a leitura
    escolhe a mais recente). Devolve quantas gravou.

    Como nada se apaga, a leitura (`reajuste.previsoes_vigentes`) tem de dar, depois da gravacao, exatamente o que a
    pessoa conferiu: a leva nova do mesmo pleito traz todas as competencias das anteriores (senao a que saiu
    continuaria valendo), e nenhuma competencia gravada pode continuar perdendo para outra previsao mais forte
    (a lida de outro pleito do ciclo, a lida deste pleito contra a digitada, o apostilamento)."""
    p = _linha(conn, pleito_id)
    if p["tipo"] != "reajuste":
        raise ValueError("Previsão de reajuste só no pleito de reajuste")
    if _reiteracao(p):               # a reiteracao nao traz cronograma (#277): a previsao e' a do pleito reiterado
        raise ValueError(PREVISAO_NA_REITERACAO)
    if not p["data_base_mes"] or not p["ciclo"]:
        raise ValueError("Pleito sem data-base e ciclo: a previsão não tem a que se ligar")
    if not linhas:
        raise ValueError("Informe ao menos uma competência com o valor previsto")
    if len(linhas) > MAX_COMPETENCIAS:
        raise ValueError(f"No máximo {MAX_COMPETENCIAS} competências por previsão")
    vistas: set[str] = set()
    for x in linhas:
        comp, valor = x.get("competencia"), x.get("valor_centavos")
        if not isinstance(comp, str) or not _COMPETENCIA.fullmatch(comp):
            raise ValueError("Competência inválida: use mês e ano")
        if comp in vistas:
            raise ValueError(f"A competência {comp[5:]}/{comp[:4]} aparece duas vezes")
        vistas.add(comp)
        # bool e' int no Python: True nao e' um centavo
        if not isinstance(valor, int) or isinstance(valor, bool) or abs(valor) > dinheiro.TETO_CENTAVOS:
            raise ValueError(f"Valor previsto inválido em {comp[5:]}/{comp[:4]}")
    ordenadas = sorted(linhas, key=lambda x: x["competencia"])
    with db.mutacao(conn):
        # dentro do BEGIN IMMEDIATE (como em `descartar`): situacao e reserva de envio lidas aqui sao as que valem;
        # com o e-mail saindo ou ja' enviado, a previsao do pleito e' a que foi com ele
        agora = _linha(conn, pleito_id)
        if agora["situacao"] in ("descartado", "enviado"):
            raise ValueError(f"Pleito {agora['situacao']}: a previsão não pode ser gravada (correção é pleito novo)")
        if agora["envio_reservado_em"]:
            raise envio_reserva.reservado(conn, "pleitos", agora["id"])
        anteriores = {r[0] for r in conn.execute("SELECT competencia FROM reajuste_previsoes WHERE pleito_id=?",
                                                 (pleito_id,))}
        faltam = sorted(anteriores - vistas)
        if faltam:
            lista = ", ".join(f"{c[5:]}/{c[:4]}" for c in faltam)
            raise ValueError(f"A previsão nova não traz {lista}, que a anterior deste pleito tinha; inclua a "
                             "competência")
        novas = set()
        for x in ordenadas:
            novas.add(conn.execute(
                "INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, "
                "valor_previsto_centavos, origem, pleito_id, usuario_id) VALUES (?,?,?,?,?,?,?,?)",
                (p["contrato_id"], p["data_base_mes"], p["ciclo"], x["competencia"], x["valor_centavos"],
                 origem, pleito_id, usuario_id)).lastrowid)
        # a gravada tem de ser a que vale; se outra previsao mais forte continua vencendo, a mutacao desfaz tudo.
        # A conta e' a de depois do envio deste pleito (`como_enviado`): a reemissao derruba o que reemite (e a
        # cadeia de reiteracoes acima), a reiteracao nao derruba nada; o resto do ciclo segue na conta
        for r in reajuste.previsoes_vigentes(conn, p["contrato_id"], p["data_base_mes"], como_enviado=pleito_id):
            if r["ciclo"] == p["ciclo"] and r["competencia"] in vistas and r["id"] not in novas:
                c = r["competencia"]
                raise ValueError(f"A previsão de {c[5:]}/{c[:4]} continuaria sendo {_fonte(conn, r)}, que vale "
                                 "mais que esta; esta não seria usada")
        auditoria.registrar(conn, usuario_id, "pleito.previsao", "pleito", pleito_id, None,
                            {"origem": origem, "data_base_mes": p["data_base_mes"], "ciclo": p["ciclo"],
                             "competencias": {x["competencia"]: x["valor_centavos"] for x in ordenadas}, **extra})
    return len(ordenadas)


# --- carta -----------------------------------------------------------------------------------------

def _textos(conn, p: dict) -> dict:
    chave = "pleito_reiteracao" if _reiteracao(p) else CHAVE_TEXTOS[p["tipo"]]     # familia B: textos proprios
    t = carta.config(conn).get(chave)
    if not t:
        raise ValueError(f"Textos de {chave} não carregados: rode `cadastro aplicar`")
    return t


def _campos(conn, p: dict, c: dict, hoje: datetime.date) -> dict:
    em = carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {}
    campos = {"razao_social": em.get("razao_social", ""), "cnpj": em.get("cnpj", ""), "oficio": p["numero_oficio"] or "",
              "obra": _obra(c), "instrumento": c.get("numero_instrumento") or "",
              "objeto": carta.objeto_na_frase(carta.objeto_do_contrato(c)),
              "municipio": c.get("municipio") or "Cuiabá",
              "saudacao": espelhos.saudacao()}
    if p["tipo"] == "reajuste" and p["data_base_mes"]:
        b = conn.execute("SELECT indice FROM contrato_datas_base WHERE contrato_id=? AND mes=?",
                         (c["id"], p["data_base_mes"])).fetchone()
        aniv = reajuste.aniversario(p["data_base_mes"], p["ciclo"])
        mes = _MESES[aniv.month - 1].upper()
        campos |= {"data_base": f"{p['data_base_mes'][5:7]}/{p['data_base_mes'][:4]}",
                   "data_base_extenso": f"{mes}/{p['data_base_mes'][:4]}",      # "MARÇO/2023", como no CT-122
                   "indice": (b["indice"] if b else None) or "índice do contrato",
                   "mes_aniversario": mes, "aniversario": aniv.strftime("%d/%m/%Y")}
        if _reiteracao(p) and p.get("reemite_pleito_id"):
            # a reiteracao cita o pedido original (subindo pelas reiteracoes anteriores) e ha' quanto tempo ele
            # espera; a reemissao do cronograma e' a carta da familia A de novo e nao usa estes campos
            a = _original(conn, p)
            enviado = a["enviado_em"][:10] if a["enviado_em"] else None
            campos |= {"oficio_anterior": oficios.na_carta(a["numero_oficio"]) if a["numero_oficio"] else "",
                       "data_oficio_anterior": _br(enviado),
                       "dias_sem_resposta": str((hoje - datetime.date.fromisoformat(enviado)).days) if enviado else ""}
    elif p["tipo"] == "prazo":
        s = prazos.situacao(conn, c["id"], hoje)
        fim = s["execucao_fim"]
        novo = (datetime.date.fromisoformat(fim) + datetime.timedelta(days=p["dias"])).isoformat() if fim else None
        campos |= {"historico": prazos.historico_texto(conn, c["id"]), "justificativa": p["justificativa"] or "",
                   "dias": str(p["dias"]), "fim_execucao": _br(fim), "novo_fim_execucao": _br(novo),
                   "pedido_vigencia": pedido_de_vigencia(novo, s["vigencia_fim"], s["folga"]["real"])}
    elif p["tipo"] == "conclusao":
        m = _medicao_final(conn, c["id"])
        campos |= {"medicao_final": medicoes.titulo(medicoes.no_orgao(conn, m)) if m else "medição final",
                   "data_final": _br(m["final_em"]) if m and m.get("final_em") else ""}
    return campos


def pedido_de_vigencia(novo_fim: str | None, vigencia_fim: str | None, folga: int | None) -> str:
    """Decisao 5 do dono na tela Obra (03/12/2026): se a nova data final da execucao chega ao fim da vigencia ou passa
    dele, a carta pede tambem a vigencia, mantida a folga de hoje entre os dois fins. O campo {pedido_vigencia} da
    carta de prazo; vazio quando a vigencia cobre a nova data (ou falta uma das datas)."""
    if not novo_fim or not vigencia_fim or novo_fim < vigencia_fim:
        return ""
    dias = max(folga or 0, 0)
    nova = (datetime.date.fromisoformat(novo_fim) + datetime.timedelta(days=dias)).isoformat()
    return (f"Pedimos também a prorrogação da vigência, de {_br(vigencia_fim)} para {_br(nova)}, mantida a folga de "
            f"{dias} {'dia' if dias == 1 else 'dias'} entre o fim da execução e o da vigência.")


def _texto(conn, p: dict, c: dict, chave: str) -> str:
    """Texto do tipo; `<chave>_<familia>` vence o comum (o pleito de reajuste da SINFRA cita a IN 001/2024)."""
    textos = _textos(conn, p)
    return textos.get(f"{chave}_{_orgao(conn, c)[0]}") or textos[chave]


def corpo_padrao(conn, pleito_id: int, hoje: datetime.date | None = None) -> str:
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, pleito_id)
    c = _contrato(conn, p["contrato_id"])
    return carta.preencher(_texto(conn, p, c, "carta_corpo"), _campos(conn, p, c, hoje)).strip()


# O que a carta escreve e pode mudar depois dela: (campo do texto, o nome dele no aviso, se o valor cabe no aviso)
_FATOS = (("historico", "histórico do contrato", False), ("fim_execucao", "fim da execução", True),
          ("novo_fim_execucao", "novo fim da execução", True), ("pedido_vigencia", "pedido de vigência", False),
          ("medicao_final", "medição final", True), ("data_final", "data da medição final", True),
          ("oficio_anterior", "ofício cobrado", True), ("data_oficio_anterior", "data do ofício cobrado", True),
          ("dias_sem_resposta", "dias sem resposta", True), ("oficio", "nº do ofício", True), ("dias", "dias pedidos", True),
          ("justificativa", "justificativa", False))
DADO_VELHO = ("A carta traz dado antigo: {quais}. Traga o texto padrão de agora ou corrija o texto, e monte a carta de "
              "novo")


def _fatos(conn, p: dict, hoje: datetime.date) -> dict:
    """Os valores que o texto da carta usa agora; vao na auditoria ao criar e ao montar, para `_dado_velho` comparar."""
    campos = _campos(conn, p, _contrato(conn, p["contrato_id"]), hoje)
    if p["tipo"] == "prazo":        # "90 dias", e nao o "90" que o texto pode trazer noutra conta
        campos["dias"] = texto.contar(p["dias"], "dia", "dias")
    return {k: campos[k] for k, _, _ in _FATOS if campos.get(k)}


# "90 dias", "90 (noventa) dias" e "noventa (90) dias"
_DIAS = re.compile(r"(?<![0-9.,/])([0-9]{1,4})(?:\)|\s*\([^)]{1,80}\))?\s*dias?\b", re.IGNORECASE)


def _cita(corpo: str, campo: str, valor: str) -> bool:
    """O texto traz o valor inteiro: "45" nao e' o de "145" nem o de "45/2026"."""
    if campo == "dias":
        return valor.split()[0] in _DIAS.findall(corpo)
    return re.search(rf"(?<![0-9]){re.escape(valor)}(?![0-9]|[/.,][0-9])", corpo) is not None


def _dado_velho(conn, p: dict, hoje: datetime.date) -> str | None:
    """O aviso da carta montada cujo texto ainda diz o que valia antes (entrou um aditivo, a medicao final mudou) e nao diz
    o de agora. O valor que a pessoa tirou ou corrigiu a' mao nao e' acusado; montar de novo com o mesmo texto nao basta. A
    carta de antes de a auditoria guardar os valores fica sem aviso. A espera sem resposta conta ate' a data da carta."""
    guardados = [f for r in conn.execute(
        "SELECT depois FROM audit_log WHERE entidade='pleito' AND entidade_id=? AND acao IN ('pleito.criar','pleito.montar') "
        "ORDER BY id DESC", (str(p["id"]),)) if (f := json.loads(r["depois"] or "{}").get("fatos"))]
    if not guardados:
        return None
    corpo, agora, quais = p["corpo_carta"] or "", _fatos(conn, p, hoje), []
    if "dias_sem_resposta" in guardados[0]:
        agora["dias_sem_resposta"] = guardados[0]["dias_sem_resposta"]
    for campo, nome, curto in _FATOS:
        novo = agora.get(campo)
        if novo and _cita(corpo, campo, novo):
            continue
        velho = next((f[campo] for f in guardados if f.get(campo) and f[campo] != novo and _cita(corpo, campo, f[campo])), None)
        if velho:
            quais.append(f"{nome} {velho}" + (f" (agora {novo})" if novo else "") if curto else nome)
    return DADO_VELHO.format(quais="; ".join(quais)) if quais else None


def _dias_do_texto(conn, p: dict, hoje: datetime.date) -> str | None:
    """A carta que pede outros dias que nao os do pedido: a pessoa trocou o numero so' no texto, e a lista da obra seguiria
    com o antigo. Conta as vezes, porque o mesmo numero pode estar noutra frase (a folga de 90 dias da vigencia, a justificativa):
    acusa quando os do pedido aparecem menos que no texto padrao e outro numero aparece mais. Com as frases do pedido
    inteiras na carta, a justificativa que a pessoa reescreveu dentro dela nao conta."""
    if p["tipo"] != "prazo" or not p["corpo_carta"]:
        return None
    try:
        modelo = corpo_padrao(conn, p["id"], hoje)
    except ValueError:
        return None
    pedidos = str(p["dias"])
    do_pedido = [f for f in re.split(r"(?<=[.;:])\s+|\n", modelo.replace(p["justificativa"] or "\0", "\n")) if pedidos in _DIAS.findall(f)]
    if do_pedido and all(f in p["corpo_carta"] for f in do_pedido):
        return None
    padrao, na_carta = Counter(_DIAS.findall(modelo)), Counter(_DIAS.findall(p["corpo_carta"]))
    outros = list(na_carta - padrao)
    if na_carta[pedidos] >= padrao[pedidos] or not outros:
        return None
    return (f"A carta fala em {texto.contar(int(outros[0]), 'dia', 'dias')}, e o pedido está com "
            f"{texto.contar(p['dias'], 'dia', 'dias')}: corrija o pedido ou o texto")


OBRA_VOLTOU = "A carta diz que a obra terminou, e o contrato não está mais em encerramento: confira antes de enviar"


def _fato_mudou(conn, p: dict) -> str | None:
    """O que se confere ao criar o oficio (`criar`) e pode ter mudado ate' o envio: a obra que voltou e, na reiteracao ou
    reemissao, o ciclo apostilado ou o pleito que ja' foi seguido por outro."""
    c = _contrato(conn, p["contrato_id"])
    if p["tipo"] == "conclusao":
        return None if c.get("encerramento_iniciado_em") else OBRA_VOLTOU
    if not p.get("reemite_pleito_id"):
        return None
    return _recusa_reemissao(conn, _linha(conn, p["reemite_pleito_id"]), p.get("reemissao") or "cronograma", _orgao(conn, c)[0])


def _ac(f: dict | None) -> list[str]:
    """O "A/C" da carta: o fiscal do cadastro."""
    if not f or not (f["nome"] or f["email"]):      # o e-mail e' opcional (migracao 094): sem ele, o nome e' obrigatorio
        return []
    return [f"A/C: {f['nome'] or f['email']}", *[x for x in (f.get("cargo"), f.get("portaria")) if x]]


def _ac_mudou(conn, p: dict, hoje: datetime.date) -> str | None:
    """O aviso da carta montada (ou ja' assinada) com um "A/C" que o cadastro trocou depois dela."""
    quando = ac_da_carta.marco(conn, "pleito.montar", "pleito", p["id"])
    if quando is None:
        return None
    antes = _ac(ac_da_carta.fiscal(conn, p["contrato_id"], *quando[:2]))
    agora = _ac(carta.fiscal_vigente(conn, p["contrato_id"], hoje.isoformat()))
    return ac_da_carta.mudou("Carta", antes, agora) if antes != agora else None


def _carta(conn, p: dict, corpo: str, hoje: datetime.date) -> carta.Carta:
    c = _contrato(conn, p["contrato_id"])
    _, regras, o = _orgao(conn, c)
    campos = _campos(conn, p, c, hoje)
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    ac = _ac(f)
    vocativo = {"Senhor": "Prezado Senhor,", "Senhora": "Prezada Senhora,"}.get((f or {}).get("tratamento"),
                                                                              "Prezados Senhores,")
    objeto = carta.objeto_do_contrato(c)
    ref =f"Ref.: Contrato n.º {campos['instrumento']}" + (f" – {objeto}" if objeto else "")
    from app import cartas_medicao      # import local: ela tambem importa este modulo
    local, assinatura_ = cartas_medicao._local(conn, c, campos)     # a do contrato (o consorcio) antes da familia
    return carta.Carta(numero=oficios.na_carta(p["numero_oficio"]), local_data=f"{local}, {carta.data_extenso(hoje)}.",
                       destinatario=regras.get("carta_destinatario") or [o["nome"]], ac=ac, referencia=ref,
                       assunto=carta.preencher(_texto(conn, p, c, "carta_assunto"), campos), vocativo=vocativo,
                       corpo=corpo, assinatura=assinatura_,
                       emitente=carta.emitente(conn, c["entidade_id"]) if c.get("entidade_id") else {})


def nome_documento(conn, p: dict) -> str:
    c = _contrato(conn, p["contrato_id"])
    return f"{p['numero_oficio']} - {_obra(c)} - {_rotulo(p)}.pdf"


class CartaMudou(ValueError):
    """A carta montada de agora nao e' a que a tela mostrava (duas pessoas, ou duas abas, no mesmo oficio): 409."""
    codigo = "CARTA_MUDOU"


NAO_DISSE = object()        # a chamada que nao diz qual carta via (a interna; a tela sem carta montada diz None)


def conferir_carta_vista(conn, p: dict, vista: str | None) -> None:
    """`vista`: o sha256 da carta montada que a tela mostrava. Com outra no lugar, diz quem a montou e quando."""
    if p["montado_sha256"] != vista:
        raise _mudou_depois(conn, p["id"], ("pleito.montar", "pleito.corrigir"), "confira o texto de agora")


def conferir_assinada_vista(conn, p: dict, vista: str | None) -> None:
    """`vista`: o sha256 da carta assinada que a tela mostrava. Quem monta ou corrige joga a assinada fora: com uma que a tela
    nao mostrava (a carta montada segue a mesma), recusa e diz quem a anexou e quando."""
    if p["assinado_sha256"] and p["assinado_sha256"] != vista:
        raise _mudou_depois(conn, p["id"], ("pleito.assinado",), "com a mudança, ela deixaria de valer")


_O_QUE_MUDOU = {"pleito.montar": "Esta carta foi montada", "pleito.corrigir": "Este pedido foi corrigido",
                "pleito.assinado": "A carta assinada foi anexada"}


def _mudou_depois(conn, pleito_id: int, acoes: tuple[str, ...], e_agora: str) -> CartaMudou:
    r = conn.execute(f"SELECT usuario_id, criado_em, acao FROM audit_log WHERE entidade='pleito' AND entidade_id=? AND acao IN "
                     f"({','.join('?' * len(acoes))}) ORDER BY id DESC LIMIT 1", (str(pleito_id), *acoes)).fetchone()
    quem = f" por {envio_reserva._nome(conn, r['usuario_id'])} em {envio_reserva._local(r['criado_em']):%d/%m às %H:%M}" if r else ""
    return CartaMudou(f"{_O_QUE_MUDOU[r['acao'] if r else acoes[0]]}{quem}, depois que esta página foi aberta: {e_agora}")


def montar(conn, usuario_id: int, pleito_id: int, corpo: str | None = None, hoje: datetime.date | None = None,
           vista=NAO_DISSE, assinada_vista: str | None = None) -> dict:
    """`vista` e `assinada_vista`: a carta montada e a assinada que a tela mostrava."""
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, pleito_id)
    _editavel(p)
    # sem texto no pedido, o da ultima montagem; a caixa vazia pede o texto padrao, com os dados de agora
    corpo = (p["corpo_carta"] or "" if corpo is None else corpo).strip() or corpo_padrao(conn, pleito_id, hoje)
    # o ano do numero e' o da data da carta, que e' a da montagem: o oficio criado em dezembro e montado em janeiro
    antigo, numero = p["numero_oficio"], oficios.na_data(conn, "pleito", pleito_id, p["numero_oficio"], hoje)
    corpo = oficios.renumerar(corpo, antigo, numero)
    lido, p = p, {**p, "numero_oficio": numero}
    ct = _carta(conn, p, corpo, hoje)
    ct.marca = carta.marca_da_montagem([ct])
    pdf = carta.gerar(ct)           # PDF gerado pelo sistema: um documento so'
    n = pdfs.paginas(pdf)
    rel, sha = arquivos.gravar_bytes("pleitos", pdf, "pdf")
    with db.mutacao(conn):
        agora = _anexos_mudaveis(conn, pleito_id)
        if any(agora[k] != lido[k] for k in _CORRIGIVEIS):      # corrigido enquanto o PDF se gerava: ele traz os de antes
            raise _mudou_depois(conn, pleito_id, ("pleito.corrigir",), "confira o texto de agora")
        if vista is not NAO_DISSE:          # sob o lock: quem monta por ultimo apagaria o texto e a assinada do outro
            conferir_carta_vista(conn, agora, vista)
            conferir_assinada_vista(conn, agora, assinada_vista)
        conn.execute("UPDATE pleitos SET corpo_carta=?, montado_arquivo=?, montado_sha256=?, montado_paginas=?, "
                     "assinado_arquivo=NULL, assinado_sha256=NULL, conferencia=NULL, situacao='montado', numero_oficio=? WHERE id=?",
                     (corpo, rel, sha, n, numero, pleito_id))
        auditoria.registrar(conn, usuario_id, "pleito.montar", "pleito", pleito_id, None,
                            {"sha256": sha, "paginas": n, "tamanho": len(pdf), "fatos": _fatos(conn, p, hoje),
                             **({"numero_oficio": numero, "numero_antes": antigo} if antigo != numero else {})})
        _trocar_curva_s(conn, usuario_id, p["tipo"], p["contrato_id"], pleito_id)
    return {"arquivo": rel, "sha256": sha, "paginas": n, "tamanho": len(pdf), "nome": nome_documento(conn, p),
            "numero_mudou": antigo != numero}


def receber_assinado(conn, usuario_id: int, pleito_id: int, pdf: bytes) -> dict:
    p = _linha(conn, pleito_id)
    _editavel(p)
    if not p["montado_arquivo"]:
        raise ValueError("Monte a carta antes de anexar o assinado")
    conf = assinatura.conferir_pdfs(_bytes_do_disco(p["montado_arquivo"], "a carta montada", REMONTE_E_ASSINE), pdf)
    rel, sha = arquivos.gravar_bytes("pleitos", pdf, "pdf")
    with db.mutacao(conn):
        if _anexos_mudaveis(conn, pleito_id)["montado_sha256"] != p["montado_sha256"]:
            raise ValueError(CARTA_REMONTADA)
        conn.execute("UPDATE pleitos SET assinado_arquivo=?, assinado_sha256=?, conferencia=?, situacao='assinado' "
                     "WHERE id=?", (rel, sha, json.dumps(conf), pleito_id))
        auditoria.registrar(conn, usuario_id, "pleito.assinado", "pleito", pleito_id, None,
                            {"sha256": sha, "conferencia": conf})
    return detalhe(conn, pleito_id)


# --- pendencias, detalhe e lista -------------------------------------------------------------------

def pendencias(conn, p: dict, hoje: datetime.date, curvas_lidas: dict[int, bytes | None] | None = None) -> list[dict]:
    if p["origem"] == "cadastro":
        return []
    out = []
    presentes = {a["tipo"] for a in _anexos_de(conn, p["id"])}
    for t in _exigidos(conn, p):
        if t not in presentes:
            out.append({"codigo": "anexo", "mensagem": f"{ROTULO_ANEXO[t]}: não anexado"})
    if p["tipo"] == "prazo" and _CHUVA.search(p["justificativa"] or "") and not conn.execute(
            "SELECT 1 FROM instrumentos WHERE contrato_id=? AND tipo='paralisacao' LIMIT 1", (p["contrato_id"],)).fetchone():
        out.append({"codigo": "chuva", "mensagem": "O contrato veda alegar só chuva; cite a ordem de paralisação do órgão"})
    memoria = _memoria_da_previsao(conn, p)
    if memoria == "divergente":
        out.append({"codigo": "memoria_divergente", "mensagem": MEMORIA_DIVERGENTE})
    elif memoria == "ausente":
        out.append({"codigo": "memoria_ausente", "mensagem": MEMORIA_AUSENTE})
    # issue #447: a curva S fora dos dados de agora aparece no "O que falta" e na previa (o envio recusa e a
    # justificativa nao libera; "Atualizar curva S" resolve)
    if p["situacao"] not in ("enviado", "descartado") and (curva := _problema_curva_s(conn, p, curvas_lidas)):
        out.append({"codigo": "curva_s", "mensagem": curva})
    if p["situacao"] == "rascunho":
        out.append({"codigo": "nao_montado", "mensagem": "Carta ainda não montada"})
    elif not p["assinado_arquivo"]:
        out.append({"codigo": "nao_assinado", "mensagem": "Carta ainda não assinada"})
    else:
        for a in (json.loads(p["conferencia"] or "{}").get("avisos") or []):
            out.append({"codigo": "conferencia", "mensagem": a["mensagem"]})
    if p["situacao"] in ("montado", "assinado") and (ac_mudou := _ac_mudou(conn, p, hoje)):
        out.append({"codigo": "carta_ac", "mensagem": ac_mudou})
    if p["situacao"] in ("montado", "assinado") and (mudou := _fato_mudou(conn, p)):
        out.append({"codigo": "fato_mudou", "mensagem": mudou})
    elif p["situacao"] not in ("enviado", "descartado") and p["corpo_carta"]:
        if velho := _dado_velho(conn, p, hoje):         # tambem no pedido corrigido, antes de montar de novo
            out.append({"codigo": "carta_dado_velho", "mensagem": velho})
        elif outros := _dias_do_texto(conn, p, hoje):
            out.append({"codigo": "dias_do_texto", "mensagem": outros})
    if p["situacao"] in ("montado", "assinado") and (some := carta.aviso_sem_desenho([p["corpo_carta"]])):
        out.append({"codigo": "letra", "mensagem": some})
    repetido = oficios.usos(conn, p["numero_oficio"], ignorar=("pleito", p["id"])) if p["numero_oficio"] else []
    if repetido:
        out.append({"codigo": "oficio_repetido", "mensagem": f"Ofício {p['numero_oficio']} já usado em {', '.join(repetido)}"})
    return out


def detalhe(conn, pleito_id: int, hoje: datetime.date | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, pleito_id)
    # a cadeia (original -> reiteracoes/reemissoes): o anterior e os que reemitem este (sem os descartados)
    a = conn.execute("SELECT id, numero_oficio, situacao, enviado_em, reemissao FROM pleitos WHERE id=?",
                     (p["reemite_pleito_id"],)).fetchone() if p["reemite_pleito_id"] else None
    seguintes = [dict(r) for r in conn.execute(
        "SELECT id, numero_oficio, situacao, enviado_em, COALESCE(reemissao, 'cronograma') AS reemissao FROM pleitos "
        "WHERE reemite_pleito_id=? AND situacao<>'descartado' ORDER BY id", (pleito_id,))]
    return {**p, "rotulo": _rotulo(p), "anterior": dict(a) if a else None, "reemissoes": seguintes,
            "reemissoes_possiveis": reemissoes_possiveis(conn, p),
            "anexos": [{**x, "gerado": _gerada(x)} for x in _anexos_de(conn, pleito_id)],
            "exigidos": [{"tipo": t, "rotulo": ROTULO_ANEXO[t]} for t in _exigidos(conn, p)],
            "conferencia": json.loads(p["conferencia"] or "null"), "pendencias": pendencias(conn, p, hoje),
            # docs/adr/0027: a resposta do orgao ao pedido de prorrogacao (indeferido encerra; deferido espera o aditivo)
            "resposta_prorrogacao": prazos.resposta_da_prorrogacao(conn, p["id"]) if p["tipo"] == "prazo" else None,
            "reserva": envio_reserva.leitura(conn, "pleitos", p["id"]),     # o envio retido: o cartao avisa e o resolve
            "nome_documento": nome_documento(conn, p) if p["montado_arquivo"] else None}


def listar(conn, contrato_id: int, tipos: tuple[str, ...] | None = None) -> list[dict]:
    sql, args = "SELECT id FROM pleitos WHERE contrato_id=? AND situacao<>'descartado'", [contrato_id]
    if tipos:
        sql += f" AND tipo IN ({','.join('?' * len(tipos))})"
        args += list(tipos)
    return [detalhe(conn, r[0]) for r in conn.execute(sql + " ORDER BY COALESCE(enviado_em, criado_em) DESC, id DESC",
                                                       args)]


# --- previa e envio --------------------------------------------------------------------------------

def _destinatarios(conn, regras: dict, c: dict, hoje: datetime.date) -> tuple[list, list]:
    para = [str(x).lower() for x in (regras.get("protocolo_para") or [])]
    f = carta.fiscal_vigente(conn, c["id"], hoje.isoformat())
    if f and f["email"] and f["email"] not in para:
        para.append(f["email"])
    para += [x for x in json.loads(c.get("destinatarios_extras") or "[]") if x not in para]
    copia = [str(x).lower() for x in (regras.get("protocolo_copia") or [])]
    copia = list(dict.fromkeys(copia + json.loads(c.get("copia_extras") or "[]")))     # a da obra (14/10/2026)
    return para, [x for x in copia if x not in para]


def _nome_unico(nome: str, usados: set[str]) -> str:
    """`nome`, ou "base (2).ext", "base (3).ext"... se ja' vai outro anexo com ele (sem diferenciar maiusculas)."""
    i = nome.rfind(".")
    base, ext = (nome[:i], nome[i:]) if i > 0 else (nome, "")
    final, k = nome, 2
    while final.casefold() in usados:
        final, k = f"{base} ({k}){ext}", k + 1
    usados.add(final.casefold())
    return final


def _ler_anexos(conn, p: dict) -> list[tuple[str, bytes | None, dict | None]]:
    """A carta e os anexos, lidos do disco uma vez so', com nomes unicos no e-mail: a carta e a curva S gerada guardam
    os delas, e um arrastado com nome repetido ganha " (2)" (o orgao nao recebe dois arquivos com o mesmo nome). A
    curva gerada que sumiu do disco vem com bytes None (a pendencia da curva diz o que fazer; a previa nao quebra)."""
    out, usados = [], set()
    if p["assinado_arquivo"]:
        acao = SUBA_A_ASSINADA if _no_disco(p["montado_arquivo"]) else REMONTE_E_ASSINE
        out.append((_nome_unico(nome_documento(conn, p), usados),
                    _bytes_do_disco(p["assinado_arquivo"], "a carta assinada", acao), None))
    elif p["montado_arquivo"]:
        out.append((_nome_unico(nome_documento(conn, p), usados),
                    _bytes_do_disco(p["montado_arquivo"], "a carta montada", "monte a carta de novo"), None))
    anexos = _anexos_de(conn, p["id"])
    nomes = {a["id"]: _nome_unico(a["nome"], usados) for a in sorted(anexos, key=lambda a: not _gerada(a))}
    out += [(nomes[a["id"]], _bytes_ou_nada(a["arquivo"]) if _gerada(a) else
             _bytes_do_disco(a["arquivo"], f'o anexo "{a["nome"]}"', "remova o anexo e anexe o arquivo de novo"), a)
            for a in anexos]
    return out


def _no_disco(rel: str | None) -> bool:
    try:
        return bool(rel) and arquivos.caminho_seguro(rel).is_file()
    except (OSError, ValueError):
        return False


def _bytes_do_disco(rel: str, o_que: str, acao: str) -> bytes:
    """Os bytes, ou ValueError em portugues se o arquivo nao se le (sumiu numa restauracao sem a pasta, #441): a
    previa e o envio respondem 422 com o que falta, nao 500."""
    try:
        return _bytes(rel)
    except (OSError, ValueError):
        raise ValueError(ARQUIVO_SUMIDO.format(o_que=o_que, acao=acao)) from None


def _curvas_lidas(lidos: list[tuple[str, bytes | None, dict | None]]) -> dict[int, bytes | None]:
    return {a["id"]: b for _, b, a in lidos if a is not None and _gerada(a)}


def previa_envio(conn, pleito_id: int, remetente: str | None = None, hoje: datetime.date | None = None,
                 lidos: list[tuple[str, bytes | None, dict | None]] | None = None) -> dict:
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, pleito_id)
    if p["tipo"] not in TIPOS:
        raise ValueError(f"{ROTULO.get(p['tipo'], 'Este pleito')} não se envia pela dashboard")
    c = _contrato(conn, p["contrato_id"])
    _, regras, _ = _orgao(conn, c)
    textos, campos = _textos(conn, p), _campos(conn, p, c, hoje)
    para, copia = destinatarios.sem_os_devolvidos(conn, c["id"], *_destinatarios(conn, regras, c, hoje))
    if remetente:       # o e-mail de login e a conta do Outlook (podem ser diferentes), como no protocolo
        fora = {remetente.lower()} | correio.contas_do_usuario(conn, remetente)
        copia = [x for x in copia if x.lower() not in fora]
    lidos = _ler_anexos(conn, p) if lidos is None else lidos
    # o sha256: o envio confere que os anexos sao os que a pessoa viu aqui, e nao outros de mesmo nome e tamanho
    anexos = [{"nome": n, "tamanho": len(b) if b is not None else a["tamanho"],
               "sha256": arquivos.sha_de(b) if b is not None else a["sha256"]} for n, b, a in lidos]
    total = sum(x["tamanho"] for x in anexos)
    pend = pendencias(conn, p, hoje, _curvas_lidas(lidos))
    if total > correio.MAX_TOTAL:
        pend.append({"codigo": "tamanho", "mensagem": f"Anexos somam {total // (1024 * 1024)} MB, acima do limite "
                                                      f"do e-mail ({correio.MAX_TOTAL // (1024 * 1024)} MB)"})
    return {"para": para, "copia": copia, "assunto": carta.preencher(textos.get("email_assunto", ""), campos),
            "corpo": carta.preencher(textos.get("email_corpo", ""), campos).strip(),
            "carta": p["montado_sha256"], "anexos": anexos, "total": total,
            "limite": correio.MAX_TOTAL, "pendencias": pend}


def _html(corpo: str) -> str:
    if html_email.eh_html(corpo):           # corpo formatado no editor (issue #191): so' a lista fechada passa
        return html_email.sanitizar(corpo)
    return "".join(f"<p>{escape(par).replace(chr(10), '<br>')}</p>" for par in corpo.strip().split("\n\n"))


CONFIRA_A_PREVIA = "confira a prévia de agora antes de enviar"         # a tela a rele no lugar, com o e-mail escrito


def _conferir_pendencias(vistas: list[str], atuais: list[dict]) -> None:
    """A lista de agora tem de ser a que a pessoa viu na previa e, se for o caso, justificou."""
    from app.protocolo import AnexosMudaram
    agora = [x["mensagem"] for x in atuais]
    if sorted(vistas) == sorted(agora):
        return
    novas = [m for m in agora if m not in vistas]
    raise AnexosMudaram(f"O que falta neste ofício mudou depois da prévia{f' ({novas[0]})' if novas else ''}: {CONFIRA_A_PREVIA}")


def enviar(conn, usuario: dict, pleito_id: int, para: list[str], copia: list[str], assunto: str, corpo: str,
           justificativa: str | None = None, hoje: datetime.date | None = None, cco: list[str] | None = None,
           anexos_previa: list[dict] | None = None, pendencias_previa: list[str] | None = None) -> int:
    """`anexos_previa` (nome, tamanho e sha256) e `pendencias_previa` (as mensagens): o que a pessoa conferiu na previa,
    como no envio da planilha/carta. A rota os exige; None nao confere (chamada interna)."""
    from app import planilha_envio
    hoje = hoje or tempo.hoje_local()
    p = _linha(conn, pleito_id)
    # Tudo o que recusa vem ANTES do e-mail (que nao se desfaz).
    if p["situacao"] in ("enviado", "descartado"):
        raise ValueError(f"Pleito já {p['situacao']}")
    if not p["montado_arquivo"]:
        raise ValueError("Monte a carta antes de enviar")
    if (curva := _problema_curva_s(conn, p)):   # a curva S do prazo e' a dos dados de agora (PR #436); antes da
        raise ValueError(curva)                 # previa, que le os anexos do disco (curva sumida: issue #447)
    pv = previa_envio(conn, pleito_id, hoje=hoje)
    para = [x.strip() for x in para if x.strip()]
    if not para:
        raise ValueError("Informe ao menos um destinatário")
    if pv["total"] > correio.MAX_TOTAL:
        raise ValueError("Anexos acima do limite do e-mail")
    if _memoria_divergente(conn, p):            # a justificativa nao libera: o orgao receberia outra planilha
        raise ValueError(MEMORIA_DIVERGENTE)
    # antes da justificativa: a que a pessoa escreveu e' a da lista que ela viu (a carta remontada perdeu a assinatura)
    if pendencias_previa is not None:
        _conferir_pendencias(pendencias_previa, pv["pendencias"])
    if anexos_previa is not None:
        planilha_envio._conferir_anexos(anexos_previa, pv["anexos"], CONFIRA_A_PREVIA)
    justificativa = (justificativa or "").strip() or None
    if pv["pendencias"] and len(justificativa or "") < MIN_JUSTIFICATIVA:
        raise ValueError(f"{texto.contar(len(pv['pendencias']), 'pendência', 'pendências')} na prévia: informe a justificativa "
                         f"(ao menos {MIN_JUSTIFICATIVA} caracteres) para enviar assim")
    # Reserva atomica antes do e-mail (10/10/2026): dois cliques simultaneos nao mandam duas cartas ao orgao.
    envio_reserva.reservar(conn, "pleitos", pleito_id, usuario["id"], p["envio_id"])
    # Da reserva ao e-mail, tudo dentro do mesmo `try`: qualquer recusa ou erro (anexo que nao se le do disco,
    # orgao que saiu do contrato) destrava e sobe; so' o e-mail que saiu sem registro segura a reserva
    try:
        # descartado entre a leitura acima e a reserva (outra aba): nada sai (com a reserva, `descartar` ja' recusa)
        atual = _linha(conn, pleito_id)
        if atual["situacao"] == "descartado":
            raise ValueError("Pleito descartado enquanto se preparava o envio: nada foi enviado")
        # registrado por fora no meio (o registro que chega com a reserva feita ja' e' recusado por ela): 409, como dois envios
        if atual["situacao"] == "enviado":
            raise envio_reserva.EnvioEmAndamento("Este ofício foi registrado como enviado por fora enquanto se preparava o "
                                                 "envio: nada foi enviado pelo sistema", "ENVIO_CONCLUIDO_NO_MEIO")
        # Ja' com a reserva, a carta e os anexos nao mudam ate' o e-mail (`_anexos_mudaveis` recusa): confere tudo
        # de novo sobre a linha relida e manda exatamente isso. Memoria divergente, anexos acima do limite ou
        # pendencia que a pessoa nao viu na previa (cronograma tirado na outra aba, carta remontada) param aqui
        # Os anexos sao lidos do disco uma vez so' (gate Sol na PR #455): a curva e' conferida sobre esses bytes, e
        # sao eles que vao ao Graph e ao registro do envio (o arquivo trocado depois nao sai sem conferencia)
        lidos = _ler_anexos(conn, atual)
        if (curva := _problema_curva_s(conn, atual, _curvas_lidas(lidos))):    # medicao ou cronograma no meio
            raise ValueError(curva)
        if any(b is None for _, b, _ in lidos):
            raise ValueError(CURVA_S_ILEGIVEL)
        pv_reservado = previa_envio(conn, pleito_id, hoje=hoje, lidos=lidos)
        vistas = {x["mensagem"] for x in pv["pendencias"]}
        novas = [x["mensagem"] for x in pv_reservado["pendencias"] if x["mensagem"] not in vistas]
        if _memoria_divergente(conn, atual):
            raise ValueError(MEMORIA_DIVERGENTE)
        if pv_reservado["total"] > correio.MAX_TOTAL:
            raise ValueError("Anexos acima do limite do e-mail")
        if novas:
            raise ValueError(f"{novas[0]}: a prévia mudou enquanto se preparava o envio e nada foi enviado; "
                             "confira de novo")
        # trocado antes da reserva, na outra aba
        planilha_envio._conferir_anexos(pv["anexos"], pv_reservado["anexos"], CONFIRA_A_PREVIA)
        pv = pv_reservado                       # a auditoria registra as pendencias do que de fato saiu
        marca = {"hoje": hoje.isoformat(), "pendencias": pv["pendencias"], "justificativa": justificativa}
        envio_id = correio.enviar_e_registrar(conn, usuario, _tipo_envio(atual), para,
                                              [x.strip() for x in copia if x.strip()], assunto, _html(corpo),
                                              [(n, b) for n, b, _ in lidos], cco=cco,
                                              reserva=("pleitos", [pleito_id]), marca=marca,
                                              falha={"chave": f"pleito:{pleito_id}", "objeto_id": pleito_id,
                                                     "contrato_id": atual["contrato_id"]})
    except correio.EnvioNaoRegistrado:
        raise                                       # o e-mail saiu: a reserva fica e segura a repeticao
    except Exception:
        envio_reserva.liberar_com_retentativa(conn, "pleitos", pleito_id)      # nada saiu: destrava e sobe o erro
        raise
    # O e-mail ja' saiu: o registro abaixo nao recusa nada.
    with correio.depois_do_envio(assunto, para, envio_id), db.mutacao(conn):
        marcar_enviado(conn, usuario["id"], envio_id, [pleito_id], marca)
    return envio_id


def marcar_enviado(conn, usuario_id: int, envio_id: int, ids: list[int], marca: dict) -> None:
    """A marca final do envio do oficio, dentro da mutacao de quem chama (como `protocolo.marcar_enviado`)."""
    for pleito_id in ids:
        envio_reserva.liberar(conn, "pleitos", pleito_id)
        conn.execute("UPDATE pleitos SET situacao='enviado', enviado_em=?, envio_id=?, envio_justificativa=? WHERE id=?",
                     (marca["hoje"], envio_id, marca["justificativa"], pleito_id))
        auditoria.registrar(conn, usuario_id, "pleito.enviar", "pleito", pleito_id, None,
                            {"envio_id": envio_id, "pendencias": marca["pendencias"],
                             "justificativa": marca["justificativa"]})


def descartar(conn, usuario_id: int, pleito_id: int, motivo: str) -> None:
    p = _linha(conn, pleito_id)
    if p["situacao"] == "enviado":
        raise ValueError("Pleito enviado não se descarta")
    if not (motivo or "").strip():
        raise ValueError("Informe o motivo")
    with db.mutacao(conn):
        # envio reservado = e-mail saindo, ou que saiu sem registro: descartar liberaria outro oficio do ciclo
        if not conn.execute("UPDATE pleitos SET situacao='descartado' WHERE id=? AND situacao<>'enviado' "
                            "AND envio_reservado_em IS NULL", (pleito_id,)).rowcount:
            agora = _linha(conn, pleito_id)
            if agora["situacao"] == "enviado":
                raise ValueError("Pleito enviado não se descarta")
            # a mesma recusa do envio (409 ENVIO_RESERVADO): a tela oferece ali mesmo a liberacao
            raise envio_reserva.reservado(conn, "pleitos", agora["id"])
        auditoria.registrar(conn, usuario_id, "pleito.descartar", "pleito", pleito_id,
                            {"situacao": p["situacao"]}, {"situacao": "descartado", "motivo": motivo.strip()})


# --- envio fora do sistema (decisao 7 do dono na tela Obra, 03/12/2026; docs/adr/0027) ----------------------------

MEIOS_ENVIO_EXTERNO = ("email", "protocolo", "siga_sei")
ROTULO_MEIO = {"email": "e-mail", "protocolo": "protocolo no órgão", "siga_sei": "SIGA/SEI"}


class JaEnviado(ValueError):
    """O pleito ja' esta' enviado (pelo sistema ou registrado por fora): a API devolve 409."""


def registrar_envio_externo(conn, usuario_id: int, pleito_id: int, data: str, meio: str, protocolo: str | None,
                            pdf: bytes | None = None, hoje: datetime.date | None = None,
                            justificativa: str | None = None) -> dict:
    """A carta (prorrogacao, conclusao ou reajuste) que saiu fora do sistema: o pleito passa a 'enviado' com
    `enviado_em` = a data informada, de onde o desfecho conta, como no envio pelo sistema. Grava o meio, o numero do
    protocolo e o PDF opcional; nenhum e-mail sai (`envio_id` fica nulo). Recusa o pleito do cadastro, o descartado, o
    ja' enviado (JaEnviado, 409) e o que tem e-mail saindo pelo sistema (a reserva do envio, 409).
    A data anterior a' criacao do oficio no sistema (a carta protocolada antes de existir aqui, lancada depois) entra
    com a justificativa (`envio_justificativa`, ao menos MIN_JUSTIFICATIVA caracteres), como os outros registros
    feitos por fora (issue #1082, item 1); sem ela, recusa."""
    hoje = hoje or tempo.hoje_local()
    if meio not in MEIOS_ENVIO_EXTERNO:
        raise ValueError("Meio de envio inválido: e-mail, protocolo no órgão ou SIGA/SEI")
    try:
        dia = datetime.date.fromisoformat(data) if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", data or "") else None
    except ValueError:
        dia = None
    if dia is None:
        raise ValueError("Data do envio inválida: use AAAA-MM-DD")
    tempo.conferir_data_digitada(dia, "A data do envio", hoje=hoje)
    protocolo = (protocolo or "").strip() or None
    if protocolo and len(protocolo) > 80:
        raise ValueError("Nº do protocolo longo demais")
    if pdf is not None and not pdf.startswith(b"%PDF"):
        raise ValueError("O arquivo da carta não é um PDF")
    p = _linha(conn, pleito_id)
    if p["origem"] != "sistema":
        raise ValueError("Pleito do cadastro já tem o envio registrado no cadastro")
    if p["situacao"] == "enviado":
        raise JaEnviado("Pleito já enviado")
    if p["situacao"] == "descartado":
        raise ValueError("Pleito descartado: não se registra o envio")
    # a justificativa cobre a carta de antes da dashboard, e nao o ano digitado errado: pedido de antes do contrato nao ha'
    inicio = conn.execute("SELECT vigencia_inicio FROM contratos WHERE id=?", (p["contrato_id"],)).fetchone()[0]
    if inicio:
        tempo.conferir_data_digitada(dia, "A data do envio", desde=(inicio, "ao início da vigência do contrato"), hoje=hoje)
    # `criado_em` e' gravado em UTC (datetime('now')); a data do envio e' a do calendario local
    criado = tempo.para_local(datetime.datetime.fromisoformat(str(p["criado_em"]))).date().isoformat()
    justificativa = (justificativa or "").strip() or None
    if justificativa and len(justificativa) > 500:
        raise ValueError("Justificativa longa demais")
    if dia.isoformat() < criado and len(justificativa or "") < MIN_JUSTIFICATIVA:
        raise ValueError(f"Data do envio anterior à criação do ofício na dashboard ({_br(criado)}): informe a "
                         f"justificativa (ao menos {MIN_JUSTIFICATIVA} caracteres) para registrar assim")
    rel, sha = arquivos.gravar_bytes("pleitos", pdf, "pdf") if pdf is not None else (None, None)
    with db.mutacao(conn):
        # envio reservado = e-mail saindo pelo sistema agora: registrar por fora mandaria a carta duas vezes. A reserva
        # presa, que o sistema nao sabe se saiu, este registro encerra
        encerrada = envio_reserva.encerrar_por_fora(conn, "pleitos", pleito_id)
        if not conn.execute(
                "UPDATE pleitos SET situacao='enviado', enviado_em=?, envio_externo_meio=?, envio_externo_protocolo=?, "
                "envio_externo_arquivo=?, envio_externo_sha256=?, envio_externo_por=?, "
                "envio_externo_registrado_em=datetime('now'), envio_justificativa=? "
                "WHERE id=? AND situacao NOT IN ('enviado','descartado') AND envio_reservado_em IS NULL",
                (dia.isoformat(), meio, protocolo, rel, sha, usuario_id, justificativa, pleito_id)).rowcount:
            agora = _linha(conn, pleito_id)
            if agora["situacao"] == "enviado":
                raise JaEnviado("Pleito já enviado")
            if agora["situacao"] == "descartado":
                raise ValueError("Pleito descartado: não se registra o envio")
            raise envio_reserva.reservado(conn, "pleitos", agora["id"])
        auditoria.registrar(conn, usuario_id, "pleito.envio_externo", "pleito", pleito_id,
                            {"situacao": p["situacao"]},
                            {"situacao": "enviado", "enviado_em": dia.isoformat(), "meio": meio,
                             "protocolo": protocolo, "sha256": sha, "contrato_id": p["contrato_id"],
                             **({"reserva_encerrada": encerrada} if encerrada else {}),
                             **({"justificativa": justificativa} if justificativa else {})})
    return detalhe(conn, pleito_id)

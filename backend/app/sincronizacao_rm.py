"""Sincronizacao RM -> dashboard (fase 5): NFs, baixas, casamento e recebimentos.

Uma rodada (`sincronizar`) faz, nesta ordem:

1. Busca as duas consultas (rede) ANTES de abrir a transacao -- o lock de escrita do
   SQLite nunca espera o RM.
2. UPSERT idempotente de NFs (`notas_fiscais`) e baixas (`baixas`) pela chave externa
   estavel (coligada + IDMOV / IDLAN). Rodar duas vezes nao muda nada.
3. NF que ficou cancelada no RM tem a alocacao DESFEITA (marcada, auditada); a medicao
   nao volta de estado sozinha -- aparece na reconciliacao para um humano decidir.
   Bloco 3: NF que ja' entrou pelo PDF (mesma coligada e numero, emissao ou valor iguais)
   nao vira linha nova -- a linha do PDF e' preenchida e CONFIRMADA (ou marcada divergente).
   Issue #71: o admin desfaz a' mao um vinculo errado (`desalocar`, com motivo); essa NF nao casa mais sozinha.
4. Casamento NF -> medicao (spec §4 e §7.1), do mais forte para o mais fraco, entre as
   medicoes em andamento que ainda faltam nota e NAO sao legado (nascidas do espelho ou de
   competencia >= COMPETENCIA_CORTE_RM); a nota que nenhuma delas quis e' tentada, so' por valor exato,
   nas medicoes recebidas a' mao que ainda faltam nota (issue #713):
   a. (saiu na issue #708, docs/adr/0005: o `CAMPOLIVRE1` nao e' mais chave; o campo continua guardado na nota.)
   b. valor EXATO de uma saida esperada do espelho vigente, unica entre as candidatas, na obra do centro de custo
      da nota -> auto-aplica `saida_espelho` (0.95).
   O CODCCUSTO da NF estreita as candidatas a' obra certa (o contrato com aquele centro,
   quando ha' exatamente um na coligada). COM esse alvo:
   c. valor exato unico dentro da obra -> auto-aplica `centro_custo_valor` (0.9).
   d. par de NFs do mesmo centro e dia que soma o valor de UMA medicao (padrao MT-388:
      cada medicao sai em duas notas) -> auto-aplica as DUAS, `centro_custo_soma_dia` (0.9).
   e. candidatos proximos (ate' 5%) DENTRO da obra -> sem alocacao, so' log (bloco 9: a fila de sugestoes saiu;
      quem resolve e' o PDF da nota anexado na medicao).
   SEM alvo: se a coligada cadastra centros (Lotufo) e o desta NF nao aponta obra, silencio -- nenhuma regra de
   valor vale, nem a da saida do espelho, que ate' 17/11/2026 era procurada na carteira inteira (docs/adr/0005:
   nunca valor fora da obra). A NF da Lotufo em obra de consorcio aponta a obra quando o contrato declara o centro
   de custo da empresa (`centro_custo_empresa_rm`): ai' valem (b) e, sem espelho, (c) e (d) pela COTA da medicao;
   sem a declaracao, ela entra pelo PDF. Coligada
   sem centro cadastrado (consorcio de uma obra so', ja' isolada 1:1): exato unico -> 0.8
   `valor_exato`; proximos ate' 5% -> log, sem alocacao. Sem candidato -> so' reconciliacao.
   Duas travas em TODAS as regras de valor (issue #708; na medicao sem espelho desde 17/11/2026):
   - de data: a medicao so' recebe a nota emitida no dia do pedido dela ou depois (`_dia_do_pedido`: o primeiro
     envio do espelho ao faturamento, pelo sistema ou registrado como feito por fora (issue #798); sem espelho, o
     boletim do orgao e, sem ele, o envio da planilha/carta). Nota mais antiga, nota sem data, espelho sem envio
     registrado ou medicao sem data nenhuma: nao liga por valor;
   - de nota repetida: havendo mais notas ativas e livres daquele valor, candidatas a' mesma medicao, do que vagas
     para aquele valor (saidas esperando nota; uma, sem espelho; as do proprio par, na soma do dia), nenhuma liga
     sozinha e todas contam como ambiguas na rodada.
   Alocar nao muda o estado de `protocolada`; em medicao nascida do espelho fecha `nota_emitida`
   quando nao falta nota. A medicao recebida a' mao que ainda falta nota tambem e' candidata (issue #713):
   a nota liga e o estado e a data do recebimento ficam; so' a nota emitida ate' cinco dias depois do recebimento
   (`_ate_o_recebimento`, docs/adr/0006).
5. Recebimentos: medicao `protocolada` (ou com nota emitida na obra sem o passo "Envio da nota", issue #743)
   cujas NFs alocadas DA COLIGADA DA ENTIDADE DO CONTRATO cobrem o valor dela (issue #714) e ja' tem baixa (status 1, 3 ou 4) cobrindo o titulo vira
   `recebida`, com a maior data de baixa. Issue #35: titulo pago ate' R$ 1,00 a menos tambem fecha, com a diferenca auditada em
   `medicao.recebida_com_diferenca`. Parcial fica visivel no detalhe da medicao (recebido por NF), sem mudar de estado.
   Issue #842: a medicao que ja' estava recebida SEM a data do recebimento (o corte, a correcao de cadastro, a carga do
   historico), com nota ligada e todos os titulos dessas notas baixados, ganha a data da ultima baixa
   (`datar_recebidas`); o estado nao muda, e a sem nota ligada fica sem data.

6. Excluidos no RM (issue #755, docs/adr/0006): a nota e o titulo que o RM deixou de devolver sao MARCADOS
   (`excluida_rm_em`; nada se apaga) e saem de toda soma; voltando a vir, a marca e' limpa (`_marcar_excluidos`,
   entre o passo 2 e o 3).

Toda decisao (alocar, desfazer, mudar estado, marcar excluido) e' auditada com usuario NULL = sistema.
As linhas de NF/baixa nao entram na cadeia (espelho de outro sistema, ver migracao 012).
"""
import datetime
import itertools
import json
import logging
import sqlite3
import threading
import time
from collections import Counter
from decimal import Decimal, InvalidOperation

from app import nome_obra
from app import auditoria, cobranca_orgao, contratos, db, dinheiro, medicoes, rm, tempo

log = logging.getLogger("app.rm")

# Baixas que contam como recebido (RM: 1 baixado, 3 por acordo, 4 parcial). 0 aberto e
# 2 cancelado ficam fora.
STATUS_RECEBIDO = (1, 3, 4)
STATUS_BAIXA_TOTAL = 1
# Tolerancia para propor candidato (nao para auto-aplicar): 5% do valor da NF.
TOLERANCIA_CANDIDATO = 0.05
INTERVALO_SEG = 3600
# Uma rodada `running` mais nova que isto bloqueia outra (thread agendada x disparo
# manual x segundo processo). Mais velha que isto e' rodada morta (crash) e e' expirada.
PRAZO_RODADA_SEG = 30 * 60

# Ultima rodada, para o health e para o carimbo de frescor das telas.
ESTADO: dict = {"configurado": False, "ultima_sincronizacao": None, "ultimo_erro": None,
                "em_andamento": False}

# ------------------------------------------------------------------ upserts

def _numero_int(numero) -> int | None:
    """'000002260' -> 2260; texto com letra ou vazio -> None (nunca casa por numero)."""
    s = str(numero or "").strip()
    return int(s) if s.isdigit() else None


def _obras_e_centros(conn, coligada: int) -> list[tuple[int, str, set[str]]]:
    """(contrato_id, nome, centros de custo) de cada obra na coligada: o centro atual e os anteriores do contrato, na coligada
    dele, e o da empresa em obra de consorcio, na coligada da empresa."""
    from app import notas    # import local: notas importa este modulo
    empresa = notas._coligada_lotufo(conn)
    out = []
    for c in conn.execute(
            "SELECT c.id, COALESCE(c.nome_curto, c.numero_instrumento) AS nome, c.centro_custo_rm, c.centros_custo_anteriores_rm, c.centro_custo_empresa_rm, e.coligada_rm "
            "FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)"):
        centros = [c["centro_custo_rm"], *json.loads(c["centros_custo_anteriores_rm"] or "[]")] if c["coligada_rm"] == coligada else []
        if coligada == empresa:
            centros.append(c["centro_custo_empresa_rm"])
        out.append((c["id"], c["nome"], {x.strip() for x in centros if (x or "").strip()}))
    return out


def digitada_de_outra_obra(conn, digitada, do_rm, contrato_id: int) -> str | None:
    """O nome da obra do lancamento `do_rm`, pelo centro de custo, quando ela nao e' a da nota `digitada` com o numero dele: um
    algarismo trocado cai na nota vizinha, de outra obra, emitida no mesmo dia. So' o numero lido do PDF, ou a data e o
    valor digitados iguais aos dois do RM, provam que e' a mesma nota; nos outros casos as duas ficam separadas, e
    `notas._fora_da_medicao` pede para conferir o numero. O centro que o cadastro nao conhece (o RM traz notas de obras que
    nao estao aqui) tambem separa, se o cadastro diz os centros desta obra e o valor digitado nao e' o do RM; a nota sem centro liga."""
    if digitada["leitura"] != "manual" or (digitada["emissao"] == do_rm["emissao"]
                                           and digitada["valor_centavos"] == do_rm["valor_centavos"]):
        return None
    centro = (do_rm["centro_custo"] or "").strip()
    obras = _obras_e_centros(conn, do_rm["coligada"]) if centro else []
    daqui = next((centros for cid, _, centros in obras if cid == contrato_id), set())
    if centro in daqui:
        return None
    outras = sorted(nome for _, nome, centros in obras if centro in centros)
    if not outras and daqui and digitada["valor_centavos"] != do_rm["valor_centavos"]:
        return f"outra obra (centro de custo {centro})"
    return " ou ".join(outras) or None


def _confirmar_nota_do_pdf(conn, coligada: int, idmov: int, numero_int, emissao, valor: int, linha: dict,
                           situacao: str) -> int | None:
    """A nota ja' entrou pelo PDF (idmov NULL, mesma coligada e numero, emissao OU valor iguais): preenche com
    o RM e confirma (bloco 3, decisao 1). Devolve o id, ou None quando nao ha' linha do PDF para esta NF.
    A emissao lida do PDF (data do portal) nao e' sobrescrita: nos pares reais e' a mesma do RM."""
    if numero_int is None:
        return None
    cands = conn.execute("""SELECT n.id, n.valor_pdf_centavos, n.leitura, n.emissao, n.valor_centavos,
                                   (SELECT m.contrato_id FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id
                                    WHERE a.nota_id=n.id AND a.desfeita_em IS NULL ORDER BY a.id LIMIT 1) AS contrato_id
                            FROM notas_fiscais n WHERE n.coligada=? AND n.idmov IS NULL
                            AND n.numero_int=? AND (n.emissao=? OR n.valor_centavos=?)""",
                         (coligada, numero_int, emissao, valor)).fetchall()
    if len(cands) != 1:
        return None
    r = cands[0]
    do_rm = {"coligada": coligada, "emissao": emissao, "valor_centavos": valor, "centro_custo": linha.get("CODCCUSTO")}
    if r["contrato_id"] is not None and digitada_de_outra_obra(conn, r, do_rm, r["contrato_id"]):
        return None
    conf = "confirmada" if r["valor_pdf_centavos"] == valor else "divergente"
    conn.execute("""UPDATE notas_fiscais SET idmov=?, numero=?, serie=?, emissao=COALESCE(emissao, ?), valor_centavos=?,
                    codtmv=?, status_rm=?, campo_livre1=?, centro_custo=?, tomador=?,
                    situacao=CASE WHEN desconsiderada_em IS NOT NULL THEN 'cancelada' ELSE ? END,
                    confirmacao=?, confirmada_em=datetime('now'), ultimo_visto_em=datetime('now') WHERE id=?""",
                 (idmov, str(linha.get("NUMEROMOV") or ""), linha.get("SERIE"), emissao, valor, linha.get("CODTMV"),
                  linha.get("STATUS"), linha.get("CAMPOLIVRE1"), linha.get("CODCCUSTO"), linha.get("TOMADOR"),
                  situacao, conf, r["id"]))
    auditoria.registrar(conn, None, "nota.confirmacao", "nota_fiscal", r["id"], None,
                        {"origem": "RM depois do PDF", "idmov": idmov, "confirmacao": conf, "valor_rm": valor,
                         "valor_pdf": r["valor_pdf_centavos"]})
    return r["id"]


def _upsert_nf(conn, linha: dict, refeitos: list | None = None) -> int:
    """Issue #638: a nota desconsiderada pela correcao de cadastro (`desconsiderada_em`) continua vindo ativa do RM e
    fica 'cancelada' aqui; o que o RM diz dela segue em `status_rm`, e e' ele que vale se a marca for retirada.
    Issue #755: a nota marcada como excluida no RM que volta a vir perde a marca, volta a' situacao que o RM diz e
    recupera o vinculo que a exclusao desfez (`_refazer_vinculo_da_que_voltou`; a medicao entra em `refeitos`)."""
    coligada, idmov = int(linha["CODCOLIGADA"]), int(linha["IDMOV"])
    situacao = "cancelada" if str(linha.get("STATUS", "")).upper() == "C" else "ativa"
    numero = str(linha.get("NUMEROMOV") or "")
    ja = conn.execute("SELECT id, excluida_rm_em FROM notas_fiscais WHERE coligada=? AND idmov=?",
                      (coligada, idmov)).fetchone()
    voltou = ja is not None and ja["excluida_rm_em"] is not None
    if voltou:
        # issue #755: a nota marcada como excluida voltou a vir: a marca sai abaixo e ela volta a contar
        auditoria.registrar(conn, None, "rm.nota_voltou", "nota_fiscal", ja["id"],
                            {"excluida_rm_em": ja["excluida_rm_em"]}, {"coligada": coligada, "idmov": idmov})
    if ja is None:
        nid = _confirmar_nota_do_pdf(conn, coligada, idmov, _numero_int(numero), rm.data(linha.get("DATAEMISSAO")),
                                     rm.centavos(linha.get("VALORBRUTO")), linha, situacao)
        if nid is not None:
            return nid
    conn.execute("""
        INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, serie, emissao, valor_centavos, codtmv,
                                   status_rm, campo_livre1, centro_custo, tomador, situacao)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (coligada, idmov) WHERE idmov IS NOT NULL DO UPDATE SET
            numero=excluded.numero, numero_int=excluded.numero_int, serie=excluded.serie, emissao=excluded.emissao,
            valor_centavos=excluded.valor_centavos, codtmv=excluded.codtmv,
            status_rm=excluded.status_rm, campo_livre1=excluded.campo_livre1,
            centro_custo=excluded.centro_custo, tomador=excluded.tomador,
            situacao=CASE WHEN notas_fiscais.desconsiderada_em IS NOT NULL THEN 'cancelada' ELSE excluded.situacao END,
            confirmacao=CASE WHEN notas_fiscais.valor_pdf_centavos IS NULL THEN notas_fiscais.confirmacao
                             WHEN notas_fiscais.valor_pdf_centavos=excluded.valor_centavos THEN 'confirmada'
                             ELSE 'divergente' END,
            excluida_rm_em=NULL, ultimo_visto_em=datetime('now')""",
        (coligada, idmov, numero, _numero_int(numero), linha.get("SERIE"),
         rm.data(linha.get("DATAEMISSAO")), rm.centavos(linha.get("VALORBRUTO")),
         linha.get("CODTMV"), linha.get("STATUS"), linha.get("CAMPOLIVRE1"),
         linha.get("CODCCUSTO"), linha.get("TOMADOR"), situacao))
    nid = conn.execute("SELECT id FROM notas_fiscais WHERE coligada=? AND idmov=?", (coligada, idmov)).fetchone()[0]
    if voltou:
        medicao_id = _refazer_vinculo_da_que_voltou(conn, nid)
        if medicao_id is not None and refeitos is not None:
            refeitos.append(medicao_id)
    return nid


def _upsert_baixa(conn, linha: dict) -> None:
    coligada, idlan = int(linha["CODCOLIGADA"]), int(linha["IDLAN"])
    idmov = linha.get("IDMOV")
    nota_id = None
    if idmov is not None:
        r = conn.execute("SELECT id FROM notas_fiscais WHERE coligada=? AND idmov=?",
                         (coligada, int(idmov))).fetchone()
        nota_id = r["id"] if r else None
    bruta = linha.get("DATABAIXA")
    ja = conn.execute("SELECT id, excluida_rm_em FROM baixas WHERE coligada=? AND idlan=? AND excluida_rm_em IS NOT NULL",
                      (coligada, idlan)).fetchone()
    if ja is not None:
        # issue #755: o titulo marcado como excluido voltou a vir: a marca sai abaixo e ele volta a contar
        auditoria.registrar(conn, None, "rm.titulo_voltou", "baixa", ja["id"],
                            {"excluida_rm_em": ja["excluida_rm_em"]}, {"coligada": coligada, "idlan": idlan})
    conn.execute("""
        INSERT INTO baixas (coligada, idlan, nota_id, idmov, numero_documento, valor_original_centavos,
                            valor_baixado_centavos, status_lan, data_baixa, data_baixa_bruta)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (coligada, idlan) DO UPDATE SET
            nota_id=excluded.nota_id, idmov=excluded.idmov, numero_documento=excluded.numero_documento,
            valor_original_centavos=excluded.valor_original_centavos,
            valor_baixado_centavos=excluded.valor_baixado_centavos, status_lan=excluded.status_lan,
            data_baixa=excluded.data_baixa, data_baixa_bruta=excluded.data_baixa_bruta,
            excluida_rm_em=NULL, ultimo_visto_em=datetime('now')""",
        (coligada, idlan, nota_id, idmov, linha.get("NUMERODOCUMENTO"),
         rm.centavos(linha.get("VALORORIGINAL")), rm.centavos(linha.get("VALORBAIXADO")),
         int(linha.get("STATUSLAN") or 0), rm.data(bruta), str(bruta) if bruta is not None else None))


MOTIVO_JUNTADA = "Mesma nota do lançamento no RM"


def numero_do_pdf(conn, documento_id: int | None) -> int | None:
    """O numero da nota que o PDF mostra. O do lancamento que o recebeu pode ter sido corrigido no RM depois."""
    r = conn.execute("SELECT numero_nf FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()
    return _numero_int(r["numero_nf"]) if r else None


def juntar_pdf_ao_lancamento(conn, usuario_id=None, medicao_id: int | None = None) -> int:
    """A nota do PDF que ainda espera o RM e o lancamento do RM com o numero dela, em duas linhas, sao a mesma nota
    (docs/adr/0005). O RM que chega com o numero certo ja' confirma a linha do PDF (`_confirmar_nota_do_pdf`); sobram
    duas quando o numero foi corrigido no RM depois, ou quando o PDF entrou enquanto o lancamento era refeito.

    So' junta com a prova inteira: medicao viva, mesma coligada, mesmo numero, mesmo valor, um lancamento ativo so', e
    ele sem outra medicao e sem o PDF de outra nota. O lancamento que ja' tem o PDF desta nota, nesta medicao (anexado de
    novo), junta com qualquer valor, e tambem se a nota esta' lancada em dobro: foi a pessoa que o pos ali
    (`notas._upsert_nota_pdf`). No resto nada muda sozinho: `notas._fora_da_medicao` avisa onde a nota esta' e o que a
    pessoa faz.

    Fica a linha do RM, que tem os titulos: ela recebe o PDF, o "Validar" e a medicao em que o PDF foi anexado. A do PDF
    nao se apaga: vira 'substituida', sem numero de casamento nem documento, com o que ela era na auditoria. Roda na
    rodada, antes do casador, e alcanca tambem os pares desencontrados antes; e no anexo do PDF (`notas.anexar_pdf`), so' na
    medicao dele, para a nota nao ficar em dobro ate' a rodada seguinte. Devolve quantas juntou."""
    from app import notas    # import local: notas importa este modulo
    vinculos = "SELECT * FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL ORDER BY id"
    n = 0
    for pdf in conn.execute("""SELECT * FROM notas_fiscais WHERE idmov IS NULL AND documento_id IS NOT NULL
                               AND numero_int IS NOT NULL AND situacao='ativa' ORDER BY id""").fetchall():
        do_rm = conn.execute("""SELECT * FROM notas_fiscais WHERE coligada=? AND numero_int=? AND idmov IS NOT NULL
                                AND situacao='ativa' AND (emissao=? OR valor_centavos=?)""",
                             (pdf["coligada"], pdf["numero_int"], pdf["emissao"], pdf["valor_centavos"])).fetchall()
        a_pdf = conn.execute(vinculos, (pdf["id"],)).fetchall()
        if len(do_rm) > 1 and len(a_pdf) == 1:      # lancada em dobro: o lancamento em que a pessoa anexou o PDF, nesta medicao
            do_rm = [x for x in do_rm if conn.execute("SELECT 1 FROM medicao_documentos WHERE id=? AND medicao_id=?",
                                                      (x["documento_id"], a_pdf[0]["medicao_id"])).fetchone()]
        if len(do_rm) != 1 or len(a_pdf) != 1:
            continue
        rm_, a, a_rm = do_rm[0], a_pdf[0], conn.execute(vinculos, (do_rm[0]["id"],)).fetchall()
        if medicao_id is not None and a["medicao_id"] != medicao_id:
            continue
        m = conn.execute("SELECT estado, contrato_id FROM medicoes WHERE id=?", (a["medicao_id"],)).fetchone()
        if m["estado"] in ESTADOS_ENCERRADOS or digitada_de_outra_obra(conn, pdf, rm_, m["contrato_id"]):
            continue
        if any(x["partilhada"] for x in (a, *a_rm)) or any(x["medicao_id"] != a["medicao_id"] for x in a_rm):
            continue
        if rm_["documento_id"] is not None and numero_do_pdf(conn, rm_["documento_id"]) != rm_["numero_int"]:
            continue
        if rm_["documento_id"] is None or not a_rm:
            if rm_["valor_centavos"] != pdf["valor_centavos"]:
                continue
            conn.execute(f"UPDATE notas_fiscais SET {', '.join(f'{c}=?' for c in notas.DO_PDF)}, confirmacao=?, "
                         "confirmada_em=datetime('now') WHERE id=?",
                         (*(pdf[c] for c in notas.DO_PDF),
                          "confirmada" if pdf["valor_pdf_centavos"] == rm_["valor_centavos"] else "divergente", rm_["id"]))
        for x in (*a_pdf, *a_rm):
            conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer=? WHERE id=?",
                         (MOTIVO_JUNTADA, x["id"]))
        conn.execute("UPDATE notas_fiscais SET situacao='substituida', numero_int=NULL, documento_id=NULL WHERE id=?", (pdf["id"],))
        conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, confianca, regra) "
                     "VALUES (?,?,?,?,?,?)", (a["medicao_id"], rm_["id"], rm_["valor_centavos"], a["origem"], a["confianca"],
                                              a["regra"]))
        conn.execute("UPDATE medicao_resposta_notas SET nota_id=? WHERE nota_id=?", (rm_["id"], pdf["id"]))
        auditoria.registrar(conn, usuario_id, "nota.juntada", "medicao", a["medicao_id"],
                            {"nota_id": pdf["id"], "documento_id": pdf["documento_id"], "valor_centavos": pdf["valor_centavos"],
                             "emissao": pdf["emissao"], "vinculos_desfeitos": [x["id"] for x in (*a_pdf, *a_rm)]},
                            {"nota_id": rm_["id"], "numero": rm_["numero"], "coligada": rm_["coligada"], "idmov": rm_["idmov"],
                             "valor_centavos": rm_["valor_centavos"], "motivo": MOTIVO_JUNTADA})
        _reler_notas(conn, usuario_id, a["medicao_id"])
        n += 1
    return n


# --------------------------------------------------------------- alocacoes

def partes_da_nota(conn, nota_id: int, total: int) -> dict[int, int]:
    """docs/adr/0005 ("Uma nota em mais de uma medicao"): reparte um valor DA NOTA (o devido, o recebido ou a falta dos
    titulos dela) entre os vinculos PARTILHADOS vigentes, na proporcao do valor de cada parte, com o resto da nota que
    nenhuma medicao levou: {alocacao_id: parte} e, na chave None, a parte do resto. So' inteiros
    (`dinheiro.ratear_proporcional`): as partes somam o total. Nota sem vinculo partilhado: tudo no resto."""
    nf = conn.execute("SELECT valor_centavos FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
    vinculos = conn.execute("SELECT id, valor_alocado_centavos FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL "
                            "AND partilhada=1 ORDER BY id", (nota_id,)).fetchall()
    pesos = [v["valor_alocado_centavos"] for v in vinculos]
    pesos.append(max(0, (nf["valor_centavos"] if nf else 0) - sum(pesos)))
    if sum(pesos) <= 0:
        return {None: total}
    partes = dinheiro.ratear_proporcional(total, pesos)
    return {**{v["id"]: p for v, p in zip(vinculos, partes)}, None: partes[-1]}


def alocar(conn, usuario_id, nota_id: int, medicao_id: int, origem: str, confianca: float | None,
           regra: str, aceita_recebida: bool = False, valor_da_parte: int | None = None) -> int:
    """Liga a NF a' medicao. Bloco 3: nao move mais `protocolada -> nf_emitida`; em medicao nascida
    do espelho fecha `nota_emitida` quando nao falta nota (notas.fechar_se_completa).

    Reentrante em db.mutacao. Recusa NF cancelada, medicao encerrada e alocacao repetida.

    `valor_da_parte` (docs/adr/0005, "Uma nota em mais de uma medicao"; so' a correcao de cadastro o passa): o vinculo
    vale por PARTE da nota, com esse valor (`partilhada`). A mesma nota pode entao estar em outras medicoes, desde que
    todos os vinculos vigentes dela sejam partilhados e somem no maximo o valor da nota. So' em medicao sem espelho: na
    que nasceu do espelho a nota liga pela saida dele, inteira.
    """
    from app import notas   # import local: notas importa este modulo
    with db.mutacao(conn):
        nf = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
        if nf is None:
            raise ValueError("Nota fiscal não encontrada")
        if nf["situacao"] != "ativa":
            # issue #638: a desconsiderada vale como cancelada, mas nao foi o RM que a cancelou
            if nf["excluida_rm_em"] is not None:
                raise ValueError(f"Nota fiscal {nf['numero']} foi excluída no RM")
            raise ValueError(f"Nota fiscal {nf['numero']} está {nf['situacao']}"
                             + ("" if nf["desconsiderada_em"] is not None else " no RM"))
        m = medicoes.detalhe(conn, medicao_id)
        if m is None:
            raise ValueError("Medição não encontrada")
        # `aceita_recebida`: a correcao de cadastro, para a medicao paga cujo vinculo com a nota faltou, e o casador
        # do RM, para a recebida a' mao cuja nota chega depois (issue #713)
        if m["estado"] in ("cancelada", "desistida") or (m["estado"] == "recebida" and not aceita_recebida):
            raise ValueError(f"Medição em estado {m['estado']} não recebe NF")
        if m["encerrada_por_zero"]:
            raise ValueError("Medição encerrada sem valor não recebe NF. Confira o valor aprovado no boletim.")
        vigentes = conn.execute("SELECT medicao_id, valor_alocado_centavos, partilhada FROM nf_alocacoes "
                                "WHERE nota_id=? AND desfeita_em IS NULL", (nota_id,)).fetchall()
        if valor_da_parte is None:
            if vigentes:
                raise ValueError(f"Nota fiscal {nf['numero']} já está alocada a uma medição")
        else:
            if valor_da_parte <= 0:
                raise ValueError(f"O valor da parte da nota fiscal {nf['numero']} precisa ser maior que zero")
            if any(v["medicao_id"] == medicao_id for v in vigentes):
                raise ValueError(f"Nota fiscal {nf['numero']} já está alocada a esta medição")
            if any(not v["partilhada"] for v in vigentes):
                raise ValueError(f"Nota fiscal {nf['numero']} já está alocada inteira a uma medição: desfaça esse vínculo "
                                 "e ligue de novo com o valor de cada parte")
            soma = sum(v["valor_alocado_centavos"] for v in vigentes) + valor_da_parte
            if soma > nf["valor_centavos"]:
                raise ValueError(f"As partes da nota fiscal {nf['numero']} somariam {dinheiro.format_brl(soma)}, mais que "
                                 f"o valor dela ({dinheiro.format_brl(nf['valor_centavos'])})")
            if notas.esperadas_do_espelho(conn, medicao_id) is not None:
                raise ValueError("Medição com espelho não recebe parte de nota: a nota liga pela saída do espelho")
        cur = conn.execute(
            "INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, confianca, regra, partilhada) "
            "VALUES (?,?,?,?,?,?,?)", (medicao_id, nota_id, nf["valor_centavos"] if valor_da_parte is None else valor_da_parte,
                                       origem, confianca, regra, 0 if valor_da_parte is None else 1))
        auditoria.registrar(conn, usuario_id, "nf.alocar", "medicao", medicao_id, None,
                            {"nota_id": nota_id, "nf": f"{nf['numero']}/{nf['serie'] or ''}",
                             "coligada": nf["coligada"], "valor_centavos": nf["valor_centavos"],
                             "origem": origem, "confianca": confianca, "regra": regra,
                             # issue #713: da' para listar os vinculos feitos em medicao ja' recebida
                             "estado_medicao": m["estado"],
                             **({"partilhada": True, "valor_da_parte_centavos": valor_da_parte}
                                if valor_da_parte is not None else {})})
        notas.fechar_se_completa(conn, usuario_id, medicao_id)
        return cur.lastrowid


MOTIVO_CANCELADA_RM = "NF cancelada no RM"      # o mesmo texto de `notas.MOTIVO_CANCELADA_RM` (o aviso le por ele)
MOTIVO_EXCLUIDA_RM = "NF excluída no RM"        # issue #755: a nota deixou de vir do RM


def _desfazer_alocacoes_de_nf_cancelada(conn, nota_id: int, numero: str, motivo: str = MOTIVO_CANCELADA_RM) -> int:
    """Desfaz (marca, audita) o vinculo vigente da nota que o RM cancelou ou, com `MOTIVO_EXCLUIDA_RM`, deixou de
    devolver (issue #755). A medicao nao volta de estado sozinha."""
    n = 0
    for a in conn.execute("SELECT * FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL", (nota_id,)).fetchall():
        conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer=? WHERE id=?",
                     (motivo, a["id"]))
        auditoria.registrar(conn, None, "nf.desalocar", "medicao", a["medicao_id"],
                            {"nota_id": nota_id}, {"motivo": motivo, "nf": numero})
        n += 1
    return n


def _refazer_vinculo_da_que_voltou(conn, nota_id: int) -> int | None:
    """Issue #755: a nota marcada como excluida no RM voltou a vir (a marca ja' saiu e a situacao e' a que o RM diz).
    O vinculo que a exclusao desfez (`MOTIVO_EXCLUIDA_RM`, o mais recente da nota) e' refeito como vinculo NOVO, com o
    mesmo valor alocado, a mesma origem e a mesma regra, auditado. O vinculo pode ter sido feito a' mao, e a rodada
    seguinte nao o reencontraria sozinha (medicao ja' recebida, nota sem centro de custo). Nao refaz, e deixa na
    auditoria (`rm.vinculo_nao_refeito`) o porque^, quando:

    - a nota nao voltou ativa (cancelada no RM, ou desconsiderada pela correcao de cadastro);
    - a nota ja' tem outro vinculo vigente, ou teve um vinculo depois da exclusao (alguem decidiu por ela);
    - a medicao foi encerrada (cancelada ou desistida);
    - outra nota ocupou o lugar: na medicao que espera notas do espelho desta coligada, nao ha' mais saida sem nota
      do valor dela; nas demais, as notas vigentes da mesma coligada, com ela, passariam do valor da medicao (a
      cobertura da issue #714) ou, sem valor na medicao, ja' ha' nota da mesma coligada.

    Devolve a medicao religada, ou None."""
    from app import notas   # import local: notas importa este modulo
    nf = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
    a = conn.execute("""SELECT * FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NOT NULL AND motivo_desfazer=?
                        ORDER BY id DESC LIMIT 1""", (nota_id, MOTIVO_EXCLUIDA_RM)).fetchone()
    if a is None:
        return None                     # a nota nao estava ligada quando foi marcada: nada a recuperar
    mid = a["medicao_id"]

    def nao(porque: str) -> None:
        auditoria.registrar(conn, None, "rm.vinculo_nao_refeito", "medicao", mid,
                            {"alocacao_id": a["id"], "nota_id": nota_id},
                            {"motivo": porque, "nf": f"{nf['numero']}/{nf['serie'] or ''}", "coligada": nf["coligada"],
                             "valor_centavos": a["valor_alocado_centavos"]})
        log.info("NF %s/%s da coligada %s voltou a vir do RM e o vinculo com a medicao %s nao foi refeito: %s",
                 nf["numero"], nf["serie"] or "", nf["coligada"], mid, porque)

    if nf["situacao"] != "ativa":
        return nao("a nota voltou desconsiderada" if nf["desconsiderada_em"] is not None
                   else "a nota voltou cancelada no RM")
    if a["partilhada"]:
        # docs/adr/0005: a nota partilhada tinha um vinculo por medicao, feitos pela correcao de cadastro com o valor
        # de cada parte; refazer so' o ultimo deixaria a nota pela metade
        return nao("a nota estava partilhada entre medições: religue pela correção de cadastro (ligar_nf)")
    if conn.execute("SELECT 1 FROM nf_alocacoes WHERE nota_id=? AND id>?", (nota_id, a["id"])).fetchone():
        return nao("a nota teve outro vínculo depois da exclusão")
    m = conn.execute("""SELECT m.id, m.estado, e.coligada_rm,
                               COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor
                        FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                        JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1) WHERE m.id=?""", (mid,)).fetchone()
    if m["estado"] in ESTADOS_ENCERRADOS:
        return nao(f"a medição está {m['estado']}")
    esperadas = notas.esperadas(conn, mid)
    if esperadas and notas.coligada_esperada(conn, mid) == nf["coligada"]:
        if not any(e["nota_id"] is None and e["valor"] == nf["valor_centavos"] for e in esperadas):
            return nao("outra nota ocupou a saída do espelho")
    else:
        vigentes = [r["valor_centavos"] for r in conn.execute(
            """SELECT n.valor_centavos FROM nf_alocacoes x JOIN notas_fiscais n ON n.id=x.nota_id
               WHERE x.medicao_id=? AND x.desfeita_em IS NULL AND n.coligada=?""", (mid, nf["coligada"]))]
        valor = medicoes.valor_do_par(conn, mid, m["valor"])
        if (vigentes and valor is None) or (valor is not None and sum(vigentes) + nf["valor_centavos"] > valor):
            return nao("outra nota ocupou o lugar na medição")
    cur = conn.execute(
        "INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, confianca, regra) "
        "VALUES (?,?,?,?,?,?)", (mid, nota_id, a["valor_alocado_centavos"], a["origem"], a["confianca"], a["regra"]))
    auditoria.registrar(conn, None, "nf.alocar", "medicao", mid, None,
                        {"nota_id": nota_id, "nf": f"{nf['numero']}/{nf['serie'] or ''}", "coligada": nf["coligada"],
                         "valor_centavos": a["valor_alocado_centavos"], "origem": a["origem"],
                         "confianca": a["confianca"], "regra": a["regra"], "estado_medicao": m["estado"],
                         "motivo": "a nota voltou a vir do RM", "alocacao_anterior": a["id"],
                         "alocacao_id": cur.lastrowid})
    notas.fechar_se_completa(conn, None, mid)
    return mid


# Prefixo do motivo de quem desfez o vinculo a' mao: o casador nao volta a casar sozinho essa NF.
MOTIVO_A_MAO = "Desfeita à mão: "
# NF com vinculo desfeito a' mao (usar com o id da nota em `{nota}` e o parametro MOTIVO_A_MAO + "%"): o mesmo
# filtro no casamento direto e na irma da soma do dia.
_SQL_DESFEITA_A_MAO = ("EXISTS (SELECT 1 FROM nf_alocacoes d WHERE d.nota_id={nota} AND d.desfeita_em IS NOT NULL "
                       "AND d.motivo_desfazer LIKE ?)")


def desalocar(conn, usuario_id, medicao_id: int, alocacao_id: int, motivo: str) -> None:
    """Issue #71: o admin desfaz um vinculo NF <-> medicao errado, com motivo. Marca (nunca apaga), audita com
    quem fez, e a medicao nao volta de estado sozinha (como na NF cancelada: a reconciliacao a mostra). A NF
    desvinculada a' mao sai do casamento automatico; volta a uma medicao so' pelo PDF anexado nela."""
    motivo = (motivo or "").strip()
    if not motivo:
        raise ValueError("Informe o motivo para desfazer o vínculo da nota")
    with db.mutacao(conn):
        a = conn.execute("""SELECT a.*, n.numero, n.serie, n.coligada, n.documento_id, m.estado FROM nf_alocacoes a
                            JOIN notas_fiscais n ON n.id=a.nota_id JOIN medicoes m ON m.id=a.medicao_id
                            WHERE a.id=? AND a.medicao_id=?""", (alocacao_id, medicao_id)).fetchone()
        if a is None:
            raise ValueError("Vínculo da nota com esta medição não encontrado")
        if a["desfeita_em"] is not None:
            raise ValueError(f"O vínculo da nota {a['numero']} já foi desfeito")
        # Medicao encerrada nao recebe NF pela tela, entao tirar a nota dela nao teria volta. Na RECEBIDA o vinculo se
        # desfaz (decisao de 17/11/2026, docs/adr/0006): ela recebe nota do casador (issue #713) e do PDF anexado pelo
        # administrador, e o vinculo errado nela so' saia pela correcao de cadastro. O estado e a data do recebimento
        # ficam; a auditoria leva quem desfez, o motivo e `estado_medicao`.
        if a["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"Medição em estado {a['estado']} não tem o vínculo da nota desfeito")
        # A nota do PDF anexado aqui sai pela correcao de cadastro (`desligar_nf`), que tambem tira o PDF do envio e da FRC.
        if a["documento_id"] is not None and conn.execute(
                "SELECT 1 FROM medicao_documentos WHERE id=? AND medicao_id=?", (a["documento_id"], medicao_id)).fetchone():
            raise ValueError(f"A nota {a['numero']} veio do PDF anexado nesta medição: ela sai pela correção de "
                             "cadastro do dono")
        from app import notas    # import local: notas importa este modulo
        faltavam = notas.faltam(conn, medicao_id)
        texto = MOTIVO_A_MAO + motivo
        if conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer=? "
                        "WHERE id=? AND desfeita_em IS NULL", (texto, alocacao_id)).rowcount != 1:
            raise ValueError(f"O vínculo da nota {a['numero']} já foi desfeito")
        # Revisor R1/R4 (PR #202): em `nota_emitida` a medicao ja' passou da espera da nota; tirar a nota que atendia
        # uma saida (a falta aumenta) ou a ultima nota a faria protocolar sem a ressalva "nota nao emitida" (A-09).
        # A nota a mais, que nao atende saida nenhuma (medicao declarada completa), sai normalmente.
        if a["estado"] == "nota_emitida":
            if (notas.faltam(conn, medicao_id) > faltavam
                    or not conn.execute("SELECT 1 FROM nf_alocacoes WHERE medicao_id=? AND desfeita_em IS NULL",
                                        (medicao_id,)).fetchone()):
                raise ValueError(f"Medição com nota emitida ficaria faltando nota: anexe antes a nota certa e depois "
                                 f"desfaça o vínculo da nota {a['numero']}")
        auditoria.registrar(conn, usuario_id, "nf.desalocar", "medicao", medicao_id,
                            {"alocacao_id": alocacao_id, "nota_id": a["nota_id"], "nf": f"{a['numero']}/{a['serie'] or ''}",
                             "coligada": a["coligada"], "valor_centavos": a["valor_alocado_centavos"],
                             "origem": a["origem"], "regra": a["regra"], "estado_medicao": a["estado"]},
                            {"motivo": texto})
        _reler_notas(conn, usuario_id, medicao_id)


def _reler_notas(conn, usuario_id, medicao_id: int, menos: int | None = None) -> None:
    """Uma nota entrou ou saiu da medicao, e a vaga do espelho que cada uma das outras ocupa pode ter mudado: grava a
    conferencia de agora das que ficaram (e' dela que sai o aviso `nota_divergente`) e fecha o passo Notas, se nada falta.
    A da nota cujo PDF esta' noutra medicao (partilhada) e' a de la' (`notas._alocadas`) e nao se toca, nem a de `menos`, a
    nota do PDF que acabou de entrar, ja' conferida pela leitura dele."""
    from app import notas    # import local: notas importa este modulo
    for nota_id, difs in notas.conferencias_atuais(conn, medicao_id).items():
        if nota_id == menos:
            continue
        conn.execute("UPDATE notas_fiscais SET conferencia=? WHERE id=? AND documento_id IN "
                     "(SELECT id FROM medicao_documentos WHERE medicao_id=?)", (json.dumps(difs), nota_id, medicao_id))
    notas.fechar_se_completa(conn, usuario_id, medicao_id)


def notas_da_medicao(conn, medicao_id: int) -> list[dict]:
    """NFs alocadas (vigentes) com o recebido de cada uma -- para o detalhe da medicao.

    Issue #514 (passo Pagamento): `falta_centavos` e' o que falta receber, titulo a titulo, contra os TITULOS
    (liquidos), nunca contra o bruto da NF; `da_lotufo` diz se a nota e' da coligada da Lotufo (em consorcio a
    medicao tambem tem a fatura do consorcio, valor cheio, de outra coligada: ela nao entra na cota).

    `documento_id`: o PDF da nota NESTA medicao. O da nota movida pela correcao de cadastro ficou na outra: aqui falta o
    PDF (o envio diz o mesmo), salvo se outro PDF da mesma nota ja' esta' nela."""
    from app import notas as _notas   # import local: notas importa medicoes, que importa este modulo
    lotufo = _notas._coligada_lotufo(conn)
    # issue #556: `da_cota` = a nota atende a uma saida da Lotufo do espelho vigente (o mesmo casamento de
    # notas.esperadas); sem espelho (medicao antiga), as notas da Lotufo. Nota extra, sem saida, fica fora da cota.
    # gate Sol, PR #555: espelho presente sem saida da Lotufo nao e' "sem espelho": nenhuma nota entra na cota
    esperadas = _notas.esperadas_do_espelho(conn, medicao_id)
    da_cota = {e["nota_id"] for e in esperadas or [] if e["nota_id"] is not None}
    out = []
    for r in conn.execute("""
            SELECT a.id AS alocacao_id, a.valor_alocado_centavos, a.origem, a.confianca, a.regra, a.partilhada,
                   n.id AS nota_id, n.coligada, n.idmov, n.numero, n.serie, n.emissao, n.valor_centavos, n.situacao,
                   n.origem AS origem_nota, n.confirmacao, n.valor_pdf_centavos,
                   CASE WHEN pdf.id IS NULL OR pdf.medicao_id=a.medicao_id THEN n.conferencia END AS conferencia,
                   CASE WHEN pdf.medicao_id=a.medicao_id THEN pdf.id ELSE (
                       SELECT MAX(d.id) FROM medicao_documentos d WHERE d.medicao_id=a.medicao_id AND d.tipo_doc IN ('nfs','nf')
                       AND d.consorciada IS pdf.consorciada AND pdf.id IS NOT NULL
                       AND LTRIM(TRIM(d.numero_nf),'0')=LTRIM(TRIM(n.numero),'0')) END AS documento_id,
                   n.justificativa, n.leitura, n.municipio, n.validada_em
            FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
            LEFT JOIN medicao_documentos pdf ON pdf.id=n.documento_id
            WHERE a.medicao_id=? AND a.desfeita_em IS NULL ORDER BY n.emissao, n.id""", (medicao_id,)):
        d = dict(r)
        d["conferencia"] = json.loads(d["conferencia"] or "[]")
        d["recebido_centavos"], d["devido_centavos"], d["recebido_em"] = _recebido_da_nota(conn, r["nota_id"])
        d["falta_centavos"] = _falta_por_titulo(conn, r["nota_id"], aberto_inteiro=True) or 0
        # docs/adr/0005 ("Uma nota em mais de uma medicao"): `valor_vinculo_centavos` e' o que a nota vale NESTA
        # medicao: o valor atual da nota no vinculo inteiro, o valor da parte no partilhado. No partilhado, o devido,
        # o recebido e a falta dos titulos sao os da parte (rateio proporcional, so' inteiros; as partes somam a nota)
        d["partilhada"] = bool(r["partilhada"])
        d["valor_vinculo_centavos"] = r["valor_alocado_centavos"] if r["partilhada"] else r["valor_centavos"]
        if r["partilhada"]:
            for campo in ("recebido_centavos", "devido_centavos", "falta_centavos"):
                d[campo] = partes_da_nota(conn, r["nota_id"], d[campo])[r["alocacao_id"]]
        # issue #755: os titulos desta nota que o RM deixou de devolver; aparecem, e nao entram em devido/recebido/falta
        d["titulos_excluidos_rm"] = [dict(b) for b in conn.execute(
            "SELECT valor_original_centavos, valor_baixado_centavos, excluida_rm_em FROM baixas "
            "WHERE nota_id=? AND excluida_rm_em IS NOT NULL ORDER BY id", (r["nota_id"],))]
        d["da_lotufo"] = lotufo is not None and r["coligada"] == lotufo
        d["da_cota"] = r["nota_id"] in da_cota if esperadas is not None else d["da_lotufo"]
        out.append(d)
    # issue #756: a fatura do consorcio que a nota da propria empresa tirou da conta desta medicao (a escolha do
    # Fechamento, `fechamento.notas_da_cota_em_consorcio`). O bruto dela nao e' o cobrado: a tela a mostra sem valor
    from app import fechamento   # import local: fechamento importa este modulo
    escolha = fechamento.notas_da_cota_em_consorcio(conn, medicao_id) if out else None
    fora = {x["nota_id"] for x in escolha[1]} if escolha else set()
    for d in out:
        d["fora_da_conta"] = d["nota_id"] in fora
    return out


def notas_excluidas_da_medicao(conn, medicao_id: int) -> list[dict]:
    """Issue #755: as notas que estavam ligadas a esta medicao e o RM deixou de devolver (o vinculo foi desfeito com
    `MOTIVO_EXCLUIDA_RM` e a nota segue marcada). Para o detalhe da medicao dize-las como excluidas no RM; nao entram
    em `notas_da_medicao` nem em total nenhum. A nota que volta a vir sai daqui."""
    return [dict(r) for r in conn.execute("""
        SELECT DISTINCT n.id AS nota_id, n.coligada, n.numero, n.serie, n.emissao, n.valor_centavos, n.excluida_rm_em
        FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
        WHERE a.medicao_id=? AND a.desfeita_em IS NOT NULL AND a.motivo_desfazer=? AND n.excluida_rm_em IS NOT NULL
        ORDER BY n.emissao, n.id""", (medicao_id, MOTIVO_EXCLUIDA_RM))]


ESTADOS_ENCERRADOS = ("cancelada", "desistida")


def _irma_valida(conn, medicao_id: int) -> int | None:
    """A metade valida do par "Nª Medição + Reajuste" (mesmo contrato e numero, o outro tipo execucao x reajuste),
    como a pagina da medicao forma o grupo (#557): nenhuma quando esta medicao ou a irma esta' encerrada."""
    m = conn.execute("SELECT contrato_id, numero, tipo, estado, competencia FROM medicoes WHERE id=?",
                     (medicao_id,)).fetchone()
    outro = {"execucao": "reajuste", "reajuste": "execucao"}
    if m is None or m["tipo"] not in outro or m["estado"] in ESTADOS_ENCERRADOS:
        return None
    fora = ",".join("?" * len(ESTADOS_ENCERRADOS))
    # issue #959: a da mesma competencia; de outra, so' entre duas que nao tem par na propria competencia (com o
    # Projeto e a Execucao em series proprias, o reajuste do projeto nº 4 nao e' irma da execucao nº 4)
    r = conn.execute(
        f"SELECT x.id FROM medicoes x WHERE x.contrato_id=? AND x.numero=? AND x.tipo=? AND x.estado NOT IN ({fora}) "
        "AND (x.competencia=? OR (NOT EXISTS (SELECT 1 FROM medicoes y WHERE y.contrato_id=x.contrato_id "
        f"AND y.numero=x.numero AND y.competencia=x.competencia AND y.id<>x.id AND y.estado NOT IN ({fora})) "
        "AND NOT EXISTS (SELECT 1 FROM medicoes z WHERE z.contrato_id=x.contrato_id AND z.numero=x.numero "
        f"AND z.competencia=? AND z.id<>? AND z.estado NOT IN ({fora})))) "
        "ORDER BY x.competencia<>?, x.id LIMIT 1",
        (m["contrato_id"], m["numero"], outro[m["tipo"]], *ESTADOS_ENCERRADOS, m["competencia"], *ESTADOS_ENCERRADOS,
         m["competencia"], medicao_id, *ESTADOS_ENCERRADOS, m["competencia"])).fetchone()
    return r["id"] if r else None


def pagamento_cota(conn, medicao_id: int) -> dict | None:
    """Issue #514 (passo Pagamento): o resumo do que a Lotufo tem a receber na medicao e na irma valida do par
    (#557), calculado num lugar so' (a tela so' exibe).

    So' entram as notas que atendem as saidas da Lotufo do espelho vigente (notas.esperadas_do_espelho: nota ativa
    da coligada da Lotufo casada com uma saida); fatura do consorcio e nota extra ficam fora. Contra os TITULOS do
    RM (liquidos): falta titulo a titulo (`_falta_por_titulo`), recebido efetivo = devido - falta (juros num titulo
    nao cobrem outro aberto).

    Em consorcio (issue #756), a medicao SEM espelho vigente conta pelas notas que o Fechamento conta
    (`_da_conta_em_consorcio`): a nota da propria empresa ligada, pelos titulos dela; sem ela, os titulos da fatura
    do consorcio vezes a cota (um arredondamento por nota; a falta nunca passa do devido). Para o resumo ela vale
    como medicao "com espelho": sabe-se o que esperar.

    Devolve None quando nenhuma medicao do grupo tem espelho vigente nem, em consorcio, nota que conte (nao da' para
    saber o que esperar). Senao
    {notas_faltam, completo, total_centavos, recebido_centavos, falta_centavos, parcial, falta_divergente_centavos}: `completo` exige toda
    medicao do grupo com espelho, toda saida com nota e toda nota com titulo; sem isso os valores vem None. Espelho
    sem saida da Lotufo conta zero. `parcial`: alguma nota da cota ja' teve baixa e ainda falta receber (ou o resumo
    ainda nao fecha); a irma valida ainda sem espelho (reajuste a' espera do indice) nao esconde a baixa da outra
    metade (revisor, rodada 4 da PR #555)."""
    from app import notas as _notas   # import local: notas importa medicoes, que importa este modulo
    grupo = [medicao_id] + [i for i in [_irma_valida(conn, medicao_id)] if i is not None]
    faltam, total, recebido, falta, sem_titulo, alguma_baixa = 0, 0, 0, 0, False, False
    com_espelho, sem_espelho = 0, 0
    # issue #562 (gate Sol, rodada 1 da PR #581): o que falta receber das notas da cota que divergem do espelho; nota
    # divergente ja' paga nao marca o a receber que sai so' da nota conforme
    falta_divergente = 0
    for mid in grupo:
        esp = _notas.esperadas_do_espelho(conn, mid)
        da_conta = _da_conta_em_consorcio(conn, mid, esp)
        if da_conta is not None:
            # issue #756: em consorcio, a medicao sem espelho conta pelas notas que o Fechamento conta: a da propria
            # empresa pela face (`pct` nulo), senao a fatura do consorcio vezes a cota
            com_espelho += 1
            for x in da_conta:
                rec, devido, _ = _recebido_da_nota(conn, x["nota_id"])
                alguma_baixa = alguma_baixa or rec > 0
                if devido <= 0:
                    sem_titulo = True
                    continue
                falta_nota = _falta_por_titulo(conn, x["nota_id"], aberto_inteiro=True) or 0
                if x.get("partilhada"):
                    # docs/adr/0005: da nota em mais de uma medicao, so' a parte desta
                    devido = partes_da_nota(conn, x["nota_id"], devido)[x["alocacao_id"]]
                    falta_nota = partes_da_nota(conn, x["nota_id"], falta_nota)[x["alocacao_id"]]
                devido = contratos.cota(devido, x["pct"]) or 0
                # quitada pela leitura do Fechamento (`_recebimento`): titulos baixados faltando ate' a tolerancia, ou
                # a fatura do consorcio de medicao recebida; a nota da empresa, so' pela baixa dos titulos dela
                f = 0 if x["quitada"] else min(contratos.cota(falta_nota, x["pct"]) or 0, devido)
                total += devido; falta += f; recebido += devido - f
            continue
        if esp is None:
            sem_espelho += 1
            continue
        com_espelho += 1
        for e in esp:
            if e["nota_id"] is None:
                faltam += 1
                continue
            # a conferencia gravada e' a da medicao em que o PDF esta' (`notas._alocadas`)
            conf = conn.execute("SELECT n.conferencia FROM notas_fiscais n LEFT JOIN medicao_documentos d ON d.id=n.documento_id "
                                "WHERE n.id=? AND (d.id IS NULL OR d.medicao_id=?)", (e["nota_id"], mid)).fetchone()
            diverge = _notas.divergente(json.loads((conf["conferencia"] if conf else None) or "[]"))
            rec, devido, _ = _recebido_da_nota(conn, e["nota_id"])
            alguma_baixa = alguma_baixa or rec > 0
            if devido <= 0:
                sem_titulo = True
                continue
            f = _falta_por_titulo(conn, e["nota_id"], aberto_inteiro=True) or 0
            total += devido; falta += f; recebido += devido - f
            falta_divergente += f if diverge else 0
    if com_espelho == 0:
        return None
    completo = faltam == 0 and not sem_titulo and sem_espelho == 0
    return {"notas_faltam": faltam, "completo": completo,
            "total_centavos": total if completo else None, "recebido_centavos": recebido if completo else None,
            "falta_centavos": falta if completo else None,
            "parcial": alguma_baixa and (not completo or falta > 0),
            "falta_divergente_centavos": falta_divergente if completo else None}


def _da_conta_em_consorcio(conn, medicao_id: int, esperadas) -> list[dict] | None:
    """Issue #756 (decisao do dono de 17/11/2026), no passo Pagamento: as notas que contam na cota de uma medicao de
    consorcio, pela MESMA escolha do Fechamento (`fechamento.notas_da_cota_em_consorcio`, sobre `_notas_da_conta`): a
    nota da propria empresa ligada, pela face (`pct` nulo) e pelos titulos dela; sem ela, a fatura do consorcio vezes
    a cota (`pct` do contrato). Nunca as duas.
    So' para a medicao SEM espelho vigente (`esperadas` None), que ate' aqui ficava sem resumo. None, e nada muda,
    quando ha' espelho (ele diz o que a empresa fatura, saida a saida: o resumo ja' sai so' das notas da empresa, diz a
    que falta, e o espelho sem saida da empresa nesta natureza fecha a cota em zero), fora de consorcio e na medicao
    sem nota que conte."""
    from app import fechamento   # import local: fechamento importa este modulo
    if esperadas is not None:
        return None
    escolha = fechamento.notas_da_cota_em_consorcio(conn, medicao_id)
    return escolha[0] if escolha and escolha[0] else None


def _recebido_da_nota(conn, nota_id: int) -> tuple[int, int, str | None]:
    """(recebido, devido, ultima_data) para uma NF.

    `devido` e' o valor dos TITULOS no RM (`valor_original` dos lancamentos a receber), que
    nascem no LIQUIDO -- bruto da NF menos as retencoes (ISS/INSS/IRRF) que nunca passam
    pelo titulo. Comparar o recebido com o bruto da NF nunca fecha (o recebido e' ~92%);
    o certo e' comparar com os titulos. Cada linha de `baixas` e' UM titulo (chave unica
    coligada+idlan), entao `devido` SOMA o `valor_original` de todos os titulos da nota
    (uma NF partida em dois lancamentos so' esta' recebida quando os dois entram); titulo
    cancelado (status 2) nao conta como devido nem como recebido, nem o titulo excluido no RM (issue #755:
    `excluida_rm_em`, o que o RM deixou de devolver)."""
    recebido, devido, ultima = 0, 0, None
    for b in conn.execute("SELECT valor_original_centavos, valor_baixado_centavos, data_baixa, status_lan "
                          "FROM baixas WHERE nota_id=? AND excluida_rm_em IS NULL", (nota_id,)):
        if b["status_lan"] == 2:               # cancelado: fora
            continue
        devido += b["valor_original_centavos"] or 0
        if b["status_lan"] in STATUS_RECEBIDO:
            recebido += b["valor_baixado_centavos"]
            if b["data_baixa"] and (ultima is None or b["data_baixa"] > ultima):
                ultima = b["data_baixa"]
    return recebido, devido, ultima


# --------------------------------------------------------------- casamento

# Medicao candidata ao casamento: nasceu do espelho, OU e' de competencia posterior a' carga do legado.
# As 422 medicoes que o remapeamento devolve a `protocolada` sem NF ficam FORA: 24 meses de NFs contra
# elas seria o cenario das 29 sugestoes de 2026-09-04 (backlog), com 422 alvos.
COMPETENCIA_CORTE_RM = "2026-07"
ESTADOS_CANDIDATOS = ("espelho_gerado", "espelho_enviado", "nota_emitida", "protocolada")
_A_MAO = "recebidas a mao"      # chave do cache da rodada (as demais sao coligadas)
_EXTRAS = "tipos extras de cobranca"    # idem: os tipos de movimento extras de cada contrato


def _extras_de_cobranca(conn, cache: dict | None) -> dict[int, frozenset[str]]:
    """Os tipos de movimento que cada contrato declara como cobranca alem da lista geral
    (`cobranca_orgao.extras_por_contrato`, docs/adr/0015), lidos uma vez por rodada: o casador nao muda o cadastro."""
    if cache is None:
        return cobranca_orgao.extras_por_contrato(conn)
    if _EXTRAS not in cache:
        cache[_EXTRAS] = cobranca_orgao.extras_por_contrato(conn)
    return cache[_EXTRAS]


def _recebidas_a_mao(conn, cache: dict | None) -> set[int]:
    """Issue #713: as medicoes recebidas a' mao (`conciliacao.recebidas_a_mao`), lidas uma vez por rodada: o casador
    nao muda o estado de nenhuma, entao a lista nao envelhece com as alocacoes."""
    from app import conciliacao   # import local: conciliacao importa este modulo
    if cache is None:
        return conciliacao.recebidas_a_mao(conn)
    if _A_MAO not in cache:
        cache[_A_MAO] = conciliacao.recebidas_a_mao(conn)
    return cache[_A_MAO]


def _candidatas(conn, coligada: int, cache: dict | None = None) -> list[dict]:
    """Medicoes em andamento que ainda FALTAM nota: (a) dos contratos da entidade desta coligada; (b) para a
    coligada da Lotufo, tambem as de contratos de CONSORCIO cujo espelho espera nota da Lotufo (a NFS-e da
    Lotufo ao orgao fica na coligada 1, centro 5.001.x, e o contrato e' do consorcio). Issue #713 (docs/adr/0006):
    entra tambem a medicao RECEBIDA A' MAO que ainda falta nota, pelas mesmas regras (a nota que chega depois do
    registro do administrador liga a ela sem mudar o estado; solta, somaria no a receber um dinheiro que ja' entrou);
    a recebida pelo RM, pelo corte ou pela correcao de cadastro nao entra, nem a do legado. `_casar` so' recorre a
    elas quando nenhuma medicao em andamento fica com a nota. Cada uma traz
    `esperadas` (valores das saidas do espelho sem nota; vazio sem espelho) e `espelho_enviado_em` (o dia do
    primeiro envio do espelho ao faturamento; None sem envio). Calculado uma vez por coligada por rodada
    (`cache`, limpo a cada alocacao)."""
    if cache is not None and coligada in cache:
        return cache[coligada]
    from app import notas
    marcas = ",".join("?" * len(ESTADOS_CANDIDATOS))
    # as recebidas a' mao entram pelo id: sem nenhuma (o caso comum), a consulta e' a de sempre
    a_mao = sorted(_recebidas_a_mao(conn, cache))
    recebidas = f" OR (m.estado='recebida' AND m.id IN ({','.join('?' * len(a_mao))}))" if a_mao else ""
    linhas = conn.execute(f"""
        SELECT m.*, c.numero_instrumento, c.orgao, e.coligada_rm AS coligada_contrato,
               c.percentual_direito_bp AS pct, c.centro_custo_empresa_rm AS centro_da_empresa,
               COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor
        FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
        JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
        WHERE (m.estado IN ({marcas}){recebidas})
          AND (m.valor_protocolado_origem='espelho' OR m.competencia >= ?)
          AND (e.coligada_rm=? OR EXISTS (SELECT 1 FROM espelho_medicoes em WHERE em.medicao_id=m.id)
               OR TRIM(COALESCE(c.centro_custo_empresa_rm, '')) <> '')
        ORDER BY c.numero_instrumento, m.tipo, m.numero""",
        (*ESTADOS_CANDIDATOS, *a_mao, COMPETENCIA_CORTE_RM, coligada)).fetchall()
    empresa = notas._coligada_lotufo(conn)
    out = []
    for r in linhas:
        d = dict(r)
        # issue #589: o reajuste negativo absorvido pelo espelho da execucao nao tem nota propria (a nota e' a da
        # execucao, com o valor liquido): nao e' candidato, e a execucao casa pelo valor do par (execucao + reajuste)
        if d["tipo"] == "reajuste" and medicoes.absorvida(conn, d["id"]):
            continue
        d["valor"] = medicoes.valor_do_par(conn, d["id"], d["valor"])
        esp = notas.esperadas(conn, r["id"])
        d["esperadas"] = [e["valor"] for e in esp if e["nota_id"] is None]
        d["espelho_enviado_em"] = _dia_do_envio_do_espelho(conn, r["id"])
        d["pedido_em"] = _dia_do_pedido(d, com_espelho=notas.esperadas_do_espelho(conn, r["id"]) is not None)
        if esp and notas.coligada_esperada(conn, r["id"]) == coligada:
            # lado da Lotufo: entra enquanto alguma saida esperada estiver sem nota
            if not d["esperadas"]:
                continue
        elif d["coligada_contrato"] == coligada:
            # lado da entidade do contrato (consorcio: a fatura, valor cheio; obra propria sem espelho: a NF):
            # entra enquanto nao tiver nota desta coligada
            d["esperadas"] = []
            if conn.execute("""SELECT 1 FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                               WHERE a.medicao_id=? AND a.desfeita_em IS NULL AND n.coligada=?""",
                            (r["id"], coligada)).fetchone():
                continue
        elif ((d["centro_da_empresa"] or "").strip() and empresa is not None and coligada == empresa
              and notas.esperadas_do_espelho(conn, r["id"]) is None):
            # lado da propria empresa em contrato de CONSORCIO que declara o centro de custo dela (docs/adr/0005,
            # `centro_custo_empresa_rm`), na medicao SEM espelho: a nota da empresa e' a cota, entao o valor a casar
            # e' a cota da medicao (um arredondamento, `contratos.cota`; a nota um centavo ao lado nao liga). Entra
            # enquanto nao tiver nota da empresa. Com espelho, vale o ramo de cima (as saidas dele); espelho sem
            # saida da empresa nao espera nota dela.
            d["esperadas"] = []
            d["valor"] = contratos.cota(d["valor"], d["pct"])
            if conn.execute("""SELECT 1 FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                               WHERE a.medicao_id=? AND a.desfeita_em IS NULL AND n.coligada=?""",
                            (r["id"], coligada)).fetchone():
                continue
        else:
            continue
        out.append(d)
    if cache is not None:
        cache[coligada] = out
    return out


def _contrato_por_centro_custo(conn, coligada: int, centro_custo) -> int | None:
    """Contrato apontado pelo centro de custo da NF, so' quando ha' EXATAMENTE UM.

    E' a chave que desambigua a Lotufo (uma entidade, muitos contratos): o CODCCUSTO da
    NF diz de qual obra ela e'. Dois caminhos:
    - o contrato da entidade daquela coligada com aquele `centro_custo_rm` (a obra propria; a fatura do consorcio
      que cadastra centro);
    - para a nota da PROPRIA empresa, o contrato de CONSORCIO que declara aquele centro em
      `centro_custo_empresa_rm` (docs/adr/0005, decisao de 17/11/2026): o contrato e' do consorcio, de outra
      coligada, e a empresa lanca a nota da cota dela num centro proprio. Sem a declaracao, esse centro nao aponta
      obra e a nota nao liga sozinha.
    Centro nao cadastrado, ou repetido entre contratos, nao
    estreita -- devolve None e o casamento cai no comportamento por coligada (que ja'
    basta para consorcio, onde a coligada isola a obra). O codigo do RM e' comparado
    aparado nas duas pontas; espaco a mais no cadastro nao deveria furar a chave."""
    from app import notas   # import local: notas importa este modulo
    cc = (centro_custo or "").strip()
    if not cc:
        return None
    achados = {r["id"] for r in conn.execute("""
        SELECT c.id FROM contratos c
        JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
        WHERE e.coligada_rm=? AND c.centro_custo_rm IS NOT NULL AND TRIM(c.centro_custo_rm)=?""",
        (coligada, cc))}
    if coligada == notas._coligada_lotufo(conn):
        achados |= {r["id"] for r in conn.execute("""
            SELECT c.id FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
            WHERE e.papel='consorcio' AND c.centro_custo_empresa_rm IS NOT NULL
              AND TRIM(c.centro_custo_empresa_rm)=?""", (cc,))}
    return next(iter(achados)) if len(achados) == 1 else None


def _dia_do_envio_do_espelho(conn, medicao_id: int) -> str | None:
    """Issue #708 (docs/adr/0005): o dia, em Cuiaba, do PRIMEIRO envio do espelho desta medicao ao faturamento. E' a
    partir dele que o sistema pediu a nota: reenvio e versao nova do espelho nao empurram a data, porque a nota
    emitida entre um envio e outro responde ao primeiro pedido.
    Issue #798: o envio registrado como feito por fora conta com o dia informado, mas SO' o da versao do espelho que
    vale hoje para a medicao (a vigente mais nova dela). O e-mail do sistema e' fato e conta de qualquer versao; a data
    do registro por fora foi digitada, e vale enquanto a versao dela vale: gerar a versao nova e registrar o envio com
    a data certa conserta uma data digitada errada. Entre o registro por fora e o envio pelo sistema, vale o mais
    antigo. None quando nenhum espelho dela saiu pelo sistema e a versao em vigor nao tem envio por fora registrado."""
    r = conn.execute("""SELECT MIN(v.enviado_em) FROM envio_medicoes en JOIN envios v ON v.id=en.envio_id
                        WHERE en.medicao_id=? AND v.tipo='espelho'""", (medicao_id,)).fetchone()
    # o dia informado no registro por fora (AAAA-MM-DD, ja' do negocio) da versao em vigor para a medicao: o misto que
    # ficou vigente para outra medicao (superado para esta, #208) nao e' a versao dela
    fora = conn.execute("""SELECT e.envio_externo_em FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id
                           WHERE em.medicao_id=? AND e.situacao='vigente'
                           ORDER BY e.versao DESC, e.id DESC LIMIT 1""", (medicao_id,)).fetchone()
    dias = [fora[0] if fora else None]
    if r is not None and r[0] is not None:
        dias.append(tempo.para_local(datetime.datetime.fromisoformat(r[0])).date().isoformat())
    return min((d for d in dias if d), default=None)


def _dia_do_pedido(m: dict, com_espelho: bool) -> str | None:
    """docs/adr/0005 (trava de data): o dia a partir do qual uma nota pode ser a nota desta medicao.
    - Medicao COM espelho vigente: o dia do primeiro envio do espelho ao faturamento (`espelho_enviado_em`, issue
      #708), pelo sistema ou registrado como feito por fora (issue #798). Espelho sem envio nenhum registrado nao
      tem dia: nenhuma nota liga a ela por valor.
    - Medicao SEM espelho (decisao delegada de 17/11/2026): o dia do boletim do orgao (`atestado_em`: a nota so' e'
      emitida depois de o orgao aprovar); sem boletim gravado, o dia do envio da planilha/carta, em Cuiaba. Sem
      nenhuma das duas datas nao ha' como provar a ordem, e nenhuma nota liga a ela por valor: a pessoa liga pelo PDF."""
    if com_espelho:
        return m.get("espelho_enviado_em")
    if m.get("atestado_em"):
        return m["atestado_em"][:10]
    if m.get("planilha_enviada_em"):
        try:
            return tempo.para_local(datetime.datetime.fromisoformat(m["planilha_enviada_em"])).date().isoformat()
        except ValueError:
            return None
    return None


def _depois_do_pedido(emissao, m: dict) -> bool:
    """A nota e' do dia do pedido da medicao (`_dia_do_pedido`) ou posterior. A emissao do RM e' so' o dia, entao a
    nota do mesmo dia vale; nota sem data de emissao legivel e medicao sem dia do pedido nao tem como provar a ordem."""
    return bool(emissao) and bool(m.get("pedido_em")) and emissao >= m["pedido_em"]


def _nota_repetida(conn, nf, m: dict, extras: dict[int, frozenset[str]], coligadas_com_centro: set, vagas: int,
                   do_par: frozenset = frozenset()) -> bool:
    """docs/adr/0005 (trava de nota repetida, issue #708; nas tres regras da medicao sem espelho desde 17/11/2026): ha'
    mais notas deste valor para esta medicao do que `vagas` -- as saidas do espelho daquele valor esperando nota; uma,
    na medicao sem espelho (`centro_custo_valor`, `valor_exato`); as notas do par com aquele valor, na soma do dia.
    Conta como concorrente a OUTRA nota (fora de `do_par`) que o casador tambem ligaria a' mesma medicao -- ativa, de
    cobranca ao orgao NO CONTRATO DESTA MEDICAO (`cobranca_orgao.e_cobranca`: a lista geral e os tipos extras dele,
    `extras`), livre (sem vinculo vigente nem vinculo desfeito a' mao), da mesma coligada, do mesmo valor, emitida
    depois do pedido da medicao (`_depois_do_pedido`) e que alcanca esta medicao: o centro de custo dela aponta a
    obra, ou a coligada nao cadastra centro nenhum (consorcio que e' uma obra so'). Nota de OUTRA obra, e nota sem
    obra numa coligada que cadastra centros, nao concorrem: nao ligam a esta medicao por regra nenhuma. E' o caso da
    nota cancelada na pratica e reemitida, que o RM mantem ativa: nenhuma liga sozinha, e a pessoa decide pelo PDF.
    Medicao com duas saidas do mesmo valor (parcelas iguais) e duas notas: cada nota tem a sua saida, as duas ligam;
    com tres, nenhuma. Nao depende da ordem em que as notas sao processadas."""
    outras = conn.execute("""
        SELECT id, centro_custo, emissao, codtmv FROM notas_fiscais
        WHERE coligada=? AND id<>? AND situacao='ativa' AND valor_centavos=?
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.nota_id=notas_fiscais.id AND a.desfeita_em IS NULL)
          AND NOT """ + _SQL_DESFEITA_A_MAO.format(nota="notas_fiscais.id"),
        (nf["coligada"], nf["id"], nf["valor_centavos"], MOTIVO_A_MAO + "%")).fetchall()

    def alcanca(r) -> bool:
        alvo = _contrato_por_centro_custo(conn, nf["coligada"], r["centro_custo"])
        return alvo == m["contrato_id"] or (alvo is None and nf["coligada"] not in coligadas_com_centro)

    concorrentes = sum(1 for r in outras if r["id"] not in do_par
                       and cobranca_orgao.e_cobranca(r["codtmv"], m["contrato_id"], extras)
                       and alcanca(r) and _depois_do_pedido(r["emissao"], m))
    return concorrentes + 1 > vagas


def _coligadas_com_centro(conn) -> set:
    """Coligadas cuja entidade tem ao menos UM contrato com centro de custo cadastrado.

    Calculado uma vez por rodada. E' o gatilho do modo estrito: nessas coligadas (a
    Lotufo, hoje) uma NF cujo centro NAO mapeia para contrato nao cai no casamento por
    valor da coligada inteira -- ficaria a merce de coincidencia de valor com medicao de
    outra obra. Consorcio nao tem centro cadastrado (a coligada ja' isola a obra), entao
    fica de fora e mantem o comportamento antigo."""
    return {r[0] for r in conn.execute("""
        SELECT DISTINCT e.coligada_rm FROM contratos c
        JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
        WHERE c.centro_custo_rm IS NOT NULL AND TRIM(c.centro_custo_rm) <> ''
          AND e.coligada_rm IS NOT NULL""")}


def _casar_soma_dia(conn, nf, candidatas, contrato_id: int, extras: dict[int, frozenset[str]]) -> tuple[int, int] | None:
    """PAR de NFs do mesmo centro e dia que soma o valor de UMA medicao candidata. `contrato_id` e' a obra do centro
    de custo da nota (as `candidatas` ja' sao so' dela); `extras`, os tipos de movimento extras de cada contrato.

    Devolve (medicao_id, id_da_irma) so' quando o casamento e' inequivoco INDEPENDENTE da
    ordem de processamento; qualquer ambiguidade devolve None (fica sem alocacao). E' o
    padrao da MT-388: cada medicao sai em duas notas do mesmo dia, entao o valor cheio da
    medicao nunca aparece numa nota so'. Cap de 2 de proposito -- nos dados reais (24
    meses) todo casamento por soma e' par; trio, se surgir, vira decisao humana.

    Duas travas contra dependencia de ordem (gate Sol 2026-09-09):
    - UNICIDADE GLOBAL: no centro/dia inteiro, exatamente UM par fecha aquela medicao (nao
      basta ser unico entre os pares que contem esta NF: dois pares disjuntos podem fechar
      a mesma medicao, e ai' quem ganha dependeria de quem foi processado primeiro).
    - ELEGIBILIDADE: uma irma so' entra num par se NAO tiver destino proprio mais forte
      (valor que casa exato com uma medicao candidata) -- senao o par a roubaria de um
      casamento individual que valeria mais."""
    if not nf["emissao"]:
        return None
    grupo = conn.execute("""
        SELECT id, valor_centavos, codtmv FROM notas_fiscais
        WHERE coligada=? AND centro_custo IS NOT NULL AND TRIM(centro_custo)=TRIM(?)
          AND emissao=? AND situacao='ativa'
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.nota_id=notas_fiscais.id AND a.desfeita_em IS NULL)
          AND NOT """ + _SQL_DESFEITA_A_MAO.format(nota="notas_fiscais.id"),
        (nf["coligada"], nf["centro_custo"] or "", nf["emissao"], MOTIVO_A_MAO + "%")).fetchall()
    # Issue #584: irma so' entre as notas de cobranca ao orgao nesta obra (nota a fornecedor do mesmo centro e dia nao
    # fecha par)
    grupo = [r for r in grupo if cobranca_orgao.e_cobranca(r["codtmv"], contrato_id, extras)]
    # valor -> medicoes candidatas com aquele valor (a obra ja' esta' estreitada em cands)
    med_por_valor: dict = {}
    for m in candidatas:
        if m["valor"] is not None:
            med_por_valor.setdefault(m["valor"], set()).add(m["id"])

    def elegivel(r) -> bool:
        return r["valor_centavos"] not in med_por_valor

    if not elegivel(nf):
        return None
    eleg = [r for r in grupo if elegivel(r)]
    pares_por_med: dict = {}   # medicao_id -> lista de frozenset({id_a, id_b})
    for a, b in itertools.combinations(eleg, 2):
        meds = med_por_valor.get(a["valor_centavos"] + b["valor_centavos"])
        if meds and len(meds) == 1:
            pares_por_med.setdefault(next(iter(meds)), []).append(frozenset((a["id"], b["id"])))
    achados = [(mid, next(iter(pares[0] - {nf["id"]})))
               for mid, pares in pares_por_med.items()
               if len(pares) == 1 and nf["id"] in pares[0]]
    return achados[0] if len(achados) == 1 else None


def _casar(conn, nota_id: int, coligadas_com_centro: set, cache: dict | None = None) -> str | None:
    """Tenta alocar a NF; devolve 'alocada', 'ambigua' ou None. `cache` = candidatas por coligada da
    rodada (limpo aqui a cada alocacao, porque a medicao alocada pode deixar de faltar nota)."""
    cache = {} if cache is None else cache
    nf = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (nota_id,)).fetchone()
    if nf["situacao"] != "ativa":
        return None
    # Issue #584: so' nota de cobranca ao orgao (a mesma regra do a receber, #563) e' candidata. Nota contra
    # fornecedor (2.2.15) ou pessoa fisica (2.2.10) com centro de obra nao vira nota da medicao, por nenhuma regra.
    # Aqui a nota ainda nao tem contrato: sai a de tipo que nao e' cobranca em obra nenhuma; a de tipo extra so' e'
    # candidata, abaixo, as medicoes dos contratos que o declaram (docs/adr/0015).
    extras = _extras_de_cobranca(conn, cache)
    if nf["codtmv"] not in cobranca_orgao.tipos_buscados(extras):
        return None
    if conn.execute("SELECT 1 FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL", (nota_id,)).fetchone():
        return None
    # Issue #71: vinculo desfeito a' mao e' decisao humana -- o casador nao a desfaz na rodada seguinte.
    if conn.execute("SELECT " + _SQL_DESFEITA_A_MAO.format(nota="?"), (nota_id, MOTIVO_A_MAO + "%")).fetchone()[0]:
        return None

    def _aloca(mid, confianca, regra, irma=None):
        # Issue #713: so' a recebida a' mao chega aqui como candidata; o vinculo nao muda o estado nem a data dela
        alocar(conn, None, nota_id, mid, "detectado", confianca, regra, aceita_recebida=mid in recebidas)
        if irma is not None:
            alocar(conn, None, irma, mid, "detectado", confianca, regra, aceita_recebida=mid in recebidas)
        cache.pop(nf["coligada"], None)
        return "alocada"

    # so' as medicoes dos contratos em que esta nota e' cobranca: todas, para o tipo da lista geral; para o tipo
    # extra, so' as dos contratos que o declaram (nem o centro de custo de outra obra nem o valor exato a levam a outra)
    todas = [m for m in _candidatas(conn, nf["coligada"], cache)
             if cobranca_orgao.e_cobranca(nf["codtmv"], m["contrato_id"], extras)]
    recebidas = {m["id"] for m in todas if m["estado"] == "recebida"}
    # Issue #713 (segunda revisao): primeiro so' as medicoes em andamento, como sempre. A recebida a' mao nao disputa
    # nota com elas (nao as deixa ambiguas nem tira nota de um par do dia) e nao conta "proxima" (sem isso ela faria
    # toda nota de valor parecido da obra virar ambigua para sempre): so' fica com a nota que NENHUMA medicao em
    # andamento quis, e so' pelas regras de valor exato.
    r = _casar_entre(conn, nf, [m for m in todas if m["id"] not in recebidas], coligadas_com_centro, extras, _aloca)
    if r is None and recebidas:
        # Janela da recebida a' mao (decisao de 17/11/2026, docs/adr/0006): so' a nota emitida ate' o recebimento
        r = _casar_entre(conn, nf, [m for m in todas if m["id"] in recebidas and _ate_o_recebimento(nf["emissao"], m)],
                         coligadas_com_centro, extras, _aloca, so_exato=True)
    return r


# A nota de uma medicao e' emitida antes de o dinheiro entrar. Numa copia da producao de 17/11/2026, de 624 pares
# nota x medicao recebida com as duas datas, 622 tinham a nota emitida ate' o dia do recebimento e 2 depois dele (1 e
# 3 dias). A folga cobre esses e fica longe da nota da medicao seguinte da mesma obra, que sai um mes depois.
FOLGA_APOS_RECEBIMENTO_DIAS = 5


def _ate_o_recebimento(emissao, m: dict) -> bool:
    """docs/adr/0006 (janela de datas da recebida a' mao no casador): a nota so' liga a' medicao recebida a' mao se
    foi emitida ate' `FOLGA_APOS_RECEBIMENTO_DIAS` dias depois da data do recebimento. Com a trava de data
    (`_depois_do_pedido`), a janela fica entre o pedido da medicao e o recebimento dela: a nota de OUTRA medicao de
    mesmo valor na obra, emitida depois, nao liga a ela. Sem data de emissao, ou recebimento registrado sem data (o
    registro a' mao a exige desde 17/11/2026), nao ha' janela que se prove: nao liga."""
    recebida = (m.get("recebida_em") or "")[:10]
    if not emissao or not recebida:
        return False
    try:
        limite = datetime.date.fromisoformat(recebida) + datetime.timedelta(days=FOLGA_APOS_RECEBIMENTO_DIAS)
    except ValueError:
        return False
    return emissao[:10] <= limite.isoformat()


def _casar_entre(conn, nf, candidatas: list[dict], coligadas_com_centro: set, extras: dict[int, frozenset[str]],
                 _aloca, so_exato: bool = False) -> str | None:
    """As regras de valor do casador para a nota `nf`, entre `candidatas` (ja' so' as dos contratos em que a nota e'
    cobranca ao orgao). Devolve 'alocada', 'ambigua' ou None. `extras`: os tipos de movimento extras de cada contrato,
    para a nota concorrente e a irma do par. `so_exato`: sem a contagem de medicoes proximas (ate' 5%) como ambiguas."""
    alvo = _contrato_por_centro_custo(conn, nf["coligada"], nf["centro_custo"])
    if alvo is None and nf["coligada"] in coligadas_com_centro:
        # Modo estrito (docs/adr/0005, "nunca valor fora da obra"): a coligada cadastra centros e o desta NF nao aponta
        # obra (imobilizado, NF de cota ao consorcio, obra fora do escopo). Nenhuma regra de valor vale, nem a da
        # saida do espelho, que ate' 17/11/2026 era procurada na carteira inteira: sem obra, a nota fica solta e a
        # pessoa liga pelo PDF. Silencio, sem ruido.
        return None
    # Com centro mapeado, dentro da obra; coligada sem centro cadastrado (consorcio que e' uma obra so'), a coligada.
    universo = [m for m in candidatas if m["contrato_id"] == alvo] if alvo is not None else candidatas

    def repetida(m: dict, vagas: int, nota=nf, do_par: frozenset = frozenset()) -> bool:
        if not _nota_repetida(conn, nota, m, extras, coligadas_com_centro, vagas, do_par):
            return False
        log.info("NF %s/%s da coligada %s (R$ %.2f) repetida para a mesma medicao: sem alocacao automatica",
                 nota["numero"], nota["serie"] or "", nota["coligada"], nota["valor_centavos"] / 100)
        return True

    # Trava de data (issue #708; na medicao sem espelho desde 17/11/2026): a medicao so' recebe por valor a nota
    # emitida no dia do pedido dela ou depois (`_dia_do_pedido`: o envio do espelho; sem espelho, o boletim ou o envio
    # da planilha/carta). Vale para a saida e para as regras mais fracas abaixo: a nota mais antiga que o pedido nao e'
    # a nota daquela medicao por valor nenhum.
    antigas = {m["id"] for m in universo if not _depois_do_pedido(nf["emissao"], m)}
    if any(m["id"] in antigas and (nf["valor_centavos"] in m["esperadas"] or m["valor"] == nf["valor_centavos"])
           for m in universo):
        log.info("NF %s/%s da coligada %s (R$ %.2f) com o valor de uma medicao, mas anterior ao pedido dela (envio do "
                 "espelho, boletim ou planilha; ou sem data registrada): sem alocacao automatica a essa medicao",
                 nf["numero"], nf["serie"] or "", nf["coligada"], nf["valor_centavos"] / 100)
    candidatas = [m for m in universo if m["id"] not in antigas]
    # Um PDF anexado nesta obra diz a data e o valor desta nota, mas esta' num lancamento de outro valor (que teve o numero
    # dela por um tempo): ela pode ser a nota desse PDF, e nao a de outra medicao de mesmo valor. Nao liga sozinha.
    if conn.execute("""SELECT 1 FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
                       JOIN medicoes m ON m.id=a.medicao_id WHERE n.id<>? AND n.coligada=? AND n.situacao='ativa'
                         AND n.idmov IS NOT NULL AND n.documento_id IS NOT NULL AND n.valor_pdf_centavos=? AND n.valor_centavos<>?
                         AND n.emissao IS ? AND (? IS NULL OR m.contrato_id=?) LIMIT 1""",
                    (nf["id"], nf["coligada"], nf["valor_centavos"], nf["valor_centavos"], nf["emissao"], alvo, alvo)).fetchone():
        log.info("NF %s/%s da coligada %s (R$ %.2f) com a data e o valor de um PDF desta obra que esta' noutro lancamento: sem "
                 "alocacao automatica", nf["numero"], nf["serie"] or "", nf["coligada"], nf["valor_centavos"] / 100)
        return "ambigua"
    # Bloco 3: saida esperada do espelho com o valor EXATO da NF -- a chave mais forte por valor (docs/adr/0005).
    por_saida = [m for m in candidatas if nf["valor_centavos"] in m["esperadas"]]
    if len(por_saida) == 1:
        # Trava de nota repetida: mais notas do que saidas daquele valor, nenhuma liga sozinha.
        if repetida(por_saida[0], por_saida[0]["esperadas"].count(nf["valor_centavos"])):
            return "ambigua"
        return _aloca(por_saida[0]["id"], 0.95, "saida_espelho")
    exatas = [m for m in candidatas if m["valor"] == nf["valor_centavos"]]
    if alvo is not None:
        if len(exatas) == 1:
            # Centro + valor exato: a obra tambem bate; a auditoria registra a regra.
            if repetida(exatas[0], 1):
                return "ambigua"
            return _aloca(exatas[0]["id"], 0.9, "centro_custo_valor")
        par = _casar_soma_dia(conn, nf, candidatas, alvo, extras)
        if par is not None:
            medicao_id, irma_id = par
            m = next(x for x in candidatas if x["id"] == medicao_id)
            irma = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (irma_id,)).fetchone()
            # A irma e' do mesmo dia, entao passa a trava de data com esta. Nota repetida: outra nota livre com o valor
            # de uma das duas, alem das do proprio par (par de parcelas iguais: duas vagas para aquele valor).
            do_par = frozenset((nf["id"], irma_id))
            vagas = 2 if irma["valor_centavos"] == nf["valor_centavos"] else 1
            if repetida(m, vagas, do_par=do_par) or repetida(m, vagas, nota=irma, do_par=do_par):
                return "ambigua"
            # As DUAS notas do par sao alocadas AQUI (N:N, cada uma pelo seu valor). Deixar
            # a irma para o loop nao funciona: a medicao alocada deixa de faltar nota e nao
            # apareceria mais em _candidatas.
            return _aloca(medicao_id, 0.9, "centro_custo_soma_dia", irma=irma_id)
    elif len(exatas) == 1:
        # Consorcio (coligada sem centro cadastrado): a coligada ja' isola a obra.
        if repetida(exatas[0], 1):
            return "ambigua"
        return _aloca(exatas[0]["id"], 0.8, "valor_exato")
    if so_exato:
        return None
    tol = nf["valor_centavos"] * TOLERANCIA_CANDIDATO
    proximas = [m for m in candidatas if m["valor"] is not None and abs(m["valor"] - nf["valor_centavos"]) <= tol]
    if not proximas:
        return None
    # Bloco 9 (decisao 3): NF com mais de uma medicao candidata nao vira mais sugestao. Fica sem alocacao e
    # registrada em log; o PDF da nota anexado na medicao casa pelo numero, e o aviso "nota ausente do RM"
    # cobre a medicao que ficou sem nota. (O "Vincular nota do RM" manual saiu em 2026-09-25.)
    log.info("NF %s/%s da coligada %s (R$ %.2f) com %d medicoes candidatas: sem alocacao automatica",
             nf["numero"], nf["serie"] or "", nf["coligada"], nf["valor_centavos"] / 100, len(proximas))
    return "ambigua"


# ------------------------------------------------------------ recebimentos

def _falta_por_titulo(conn, nota_id: int, aberto_inteiro: bool = False, baixa_total_quita: bool = False) -> int | None:
    """Issue #35: o que falta pagar na nota, titulo a titulo (max(0, original - baixado) dos titulos nao
    cancelados): pagamento a mais num titulo (juros) nao compensa a falta de outro. None quando algum titulo
    nao tem baixa nenhuma (aberto nao e' "pago com diferenca").
    Issue #253: com `aberto_inteiro`, o titulo sem baixa entra pelo valor original inteiro em vez de dar None
    (o a receber e o aviso da Saude querem quanto falta, nao se a nota fecha com diferenca).
    Issue #563: com `baixa_total_quita`, titulo com baixa total (status 1) e valor baixado zero conta como quitado
    (falta zero): o a receber da diretoria e o aviso da Saude nao o tratam como divida. Sem ele (recebimento
    automatico, pagina da medicao), o titulo continua sem baixa: status 1 com valor zero pode ser glosa, compensacao
    ou encontro de contas, e nao fecha medicao sozinho.
    Issue #755: o titulo excluido no RM (`excluida_rm_em`) fica fora, como o cancelado.
    Decisao de 17/11/2026 (docs/adr/0006, "Titulo baixado no RM nao tem falta"): o titulo que o RM da' como BAIXADO
    (status 1, baixa total) com valor baixado nao tem falta, qualquer que seja a diferenca para o valor original: o
    desconto, a retencao ou o acerto lancado na baixa nao e' divida. Falta e' so' do titulo em aberto (status 0) e do
    baixado em parte (status 4, e o 3, por acordo). Vale em toda leitura; a baixa total SEM valor continua pedindo
    `baixa_total_quita` (pode ser glosa ou compensacao).
    Mesma decisao: o residuo que a correcao de cadastro encerrou (`encerrar_residuo_nf`:
    `notas_fiscais.residuo_encerrado_centavos`) e' abatido da falta da nota. O que passar dele (um titulo novo, por
    exemplo) volta a aparecer."""
    falta = 0
    for b in conn.execute("SELECT status_lan, valor_original_centavos, valor_baixado_centavos FROM baixas "
                          "WHERE nota_id=? AND status_lan<>2 AND excluida_rm_em IS NULL", (nota_id,)):
        baixado = (b["valor_baixado_centavos"] or 0) if b["status_lan"] in STATUS_RECEBIDO else 0
        if b["status_lan"] == STATUS_BAIXA_TOTAL and (baixado > 0 or baixa_total_quita):
            continue                    # o RM deu o titulo como baixado: nao ha' falta (com valor zero, so' #563)
        if baixado <= 0 and not aberto_inteiro:
            return None
        falta += max(0, (b["valor_original_centavos"] or 0) - baixado)
    if falta > 0:
        try:
            encerrado = conn.execute("SELECT residuo_encerrado_centavos FROM notas_fiscais WHERE id=?",
                                     (nota_id,)).fetchone()
        except sqlite3.OperationalError:
            encerrado = None            # copia do banco de antes da migracao 092 (o ensaio da correcao nao migra)
        falta = max(0, falta - ((encerrado[0] if encerrado else None) or 0))
    return falta


def diferenca_da_baixa_total(conn, nota_id: int) -> int:
    """Quanto os titulos BAIXADOS (status 1, com valor) da nota receberam a menos que o valor original: a diferenca que
    o RM lancou na baixa (desconto, retencao, acerto). Nao e' falta (`_falta_por_titulo`); serve para a auditoria do
    recebimento e para a reconciliacao dizerem o valor."""
    return sum(max(0, (b["valor_original_centavos"] or 0) - (b["valor_baixado_centavos"] or 0)) for b in conn.execute(
        "SELECT valor_original_centavos, valor_baixado_centavos FROM baixas WHERE nota_id=? AND status_lan=? "
        "AND valor_baixado_centavos>0 AND excluida_rm_em IS NULL", (nota_id, STATUS_BAIXA_TOTAL)))


_SQL_ESPERAM_BAIXA = """SELECT m.id, m.contrato_id, m.tipo, m.estado, m.planilha_enviada_em, e.coligada_rm,
                               m.nf_emitida_em, m.nota_emitida_em,
                               COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor
                        FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                        JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
                        WHERE m.estado IN ('protocolada','nf_emitida','nota_emitida')"""


def _leitura_do_recebimento(conn, m, extras, passos_de, tolerancia: int) -> dict | None:
    """O que as notas ligadas e os titulos do RM dizem de UMA medicao que espera a baixa (linha de
    `_SQL_ESPERAM_BAIXA`). A UNICA leitura: `_recebimentos` muda o estado por ela e o aviso "notas pagas nao cobrem a
    medicao" (`pagas_sem_cobrir`) avisa por ela. None quando nao ha' o que concluir (sem nota, nota sem titulo, titulo
    em aberto, vinculo fora da cobranca). Senao `{"cobre", "notas_centavos", "valor_centavos", "datas", "curtas"}`:
    as notas vigentes estao pagas; `cobre` diz se elas cobrem o valor da medicao (issue #714)."""
    # Issue #743: a nota emitida so' na obra sem o passo "Envio da nota" (recebida sem protocolo); na obra com
    # ele, a medicao espera o protocolo, como sempre. As regras abaixo (#714, #584, #35) valem igual
    if m["estado"] == "nota_emitida" and not medicoes.recebe_sem_protocolo(m["estado"], passos_de(m)):
        return None
    # Bloco 3 (decisao 13 do plano): so' as notas da COLIGADA DA ENTIDADE DO CONTRATO decidem o
    # recebimento. Em obra de consorcio a medicao tambem tem a NFS-e da Lotufo ao orgao
    # (coligada 1, cota, titulo que o consorcio repassa depois): ela nao segura a medicao.
    notas = [x for x in notas_da_medicao(conn, m["id"]) if x["coligada"] == m["coligada_rm"]]
    if not notas:
        return None
    # Issue #584: vinculo automatico antigo com nota de tipo fora da cobranca ao orgao (2.2.15, 2.2.10) nao fecha
    # a medicao sozinho; fica no relato `vinculos_fora_da_cobranca` para o dono decidir. O tipo extra que o contrato
    # da medicao declara no cadastro e' cobranca nela (`cobranca_orgao.e_cobranca`, docs/adr/0015) e nao a segura.
    tipos = conn.execute("""SELECT n.codtmv FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                            WHERE a.medicao_id=? AND a.desfeita_em IS NULL AND a.origem='detectado'
                              AND n.coligada=? AND n.codtmv IS NOT NULL""", (m["id"], m["coligada_rm"])).fetchall()
    if any(not cobranca_orgao.e_cobranca(r["codtmv"], m["contrato_id"], extras) for r in tipos):
        return None
    # Issue #714 (docs/adr/0006): a medicao so' vira recebida quando as notas VIGENTES cobrem o valor dela. Faturada
    # em mais de uma nota, com uma cancelada no RM (o vinculo e' desfeito), desfeita a' mao (gate Sol S1, PR #202)
    # ou ainda nao ligada, a quitacao das que ficaram nao basta. A cobertura e' exata, como na correcao de cadastro
    # (`correcao_medicoes._ligar_nf`) e na carga do historico: a tolerancia de R$ 1,00 (#35) e' do pagamento do
    # titulo, nao da nota que fatura a medicao. Soma o valor ATUAL de cada nota (o RM pode te-lo corrigido depois
    # do vinculo, como na nota do PDF confirmada com outro valor), nao o congelado em `valor_alocado_centavos`.
    # issue #589: a execucao que absorveu reajuste negativo e' coberta pelo valor do par (o da nota)
    valor = medicoes.valor_do_par(conn, m["id"], m["valor"])
    soma = sum(x["valor_vinculo_centavos"] for x in notas)      # no vinculo partilhado, o valor da parte (adr 0005)
    if valor is None:
        # sem valor na medicao nao ha' o que cobrir: segue pelos titulos, salvo vinculo desfeito a' mao (S1)
        if conn.execute("SELECT 1 FROM nf_alocacoes WHERE medicao_id=? AND desfeita_em IS NOT NULL "
                        "AND motivo_desfazer LIKE ?", (m["id"], MOTIVO_A_MAO + "%")).fetchone():
            return None
    # Recebida quando os TITULOS de CADA NF alocada estao quitados (cada um pelo seu valor liquido; ver
    # issue #251 abaixo). Comparar com o bruto da NF nunca fechava por causa das retencoes. NF sem titulo
    # (devido=0: titulo ainda nao existe ou foi cancelado) segura a medicao -- nao da' para concluir
    # recebimento do que nao tem lancamento a receber.
    if not all(x["situacao"] == "ativa" and x["devido_centavos"] > 0 for x in notas):
        return None
    curtas = []
    # Issue #251: quitada e' falta ZERO titulo a titulo, nao o total da nota (recebido >= devido): juros
    # num titulo nao quitam outro titulo aberto da mesma nota. Falta zero ja' implica recebido >= devido.
    faltas = [(x, _falta_por_titulo(conn, x["nota_id"])) for x in notas]
    if not all(f == 0 for _, f in faltas):
        # Issue #35 (decisao do dono, 19/10/2026): medicao paga ate' R$ 1,00 abaixo, SOMANDO a falta de
        # todas as notas dela, fecha como recebida; sem percentual. A falta e' contada titulo a titulo
        # (juros num titulo nao cobrem outro) e todo titulo precisa de baixa. A diferenca vai para a
        # auditoria como evento proprio.
        if any(f is None for _, f in faltas) or sum(f for _, f in faltas) > tolerancia:
            return None
        curtas = [{"nota_id": x["nota_id"], "numero": x["numero"], "devido_centavos": x["devido_centavos"],
                   "recebido_centavos": x["recebido_centavos"], "diferenca_centavos": f}
                  for x, f in faltas if f > 0]
    # docs/adr/0006: o titulo baixado no RM com valor menor nao tem falta e fecha a medicao; a diferenca que passa da
    # tolerancia fica na auditoria do recebimento, como a do titulo pago com ate' R$ 1,00 a menos
    if not curtas:
        for x in notas:
            dif = diferenca_da_baixa_total(conn, x["nota_id"])
            if dif > tolerancia:
                curtas.append({"nota_id": x["nota_id"], "numero": x["numero"], "devido_centavos": x["devido_centavos"],
                               "recebido_centavos": x["recebido_centavos"], "diferenca_centavos": dif,
                               "baixa_total_no_rm": True})
    return {"cobre": valor is None or soma >= valor, "notas_centavos": soma, "valor_centavos": valor,
            "datas": [x["recebido_em"] for x in notas if x["recebido_em"]], "curtas": curtas}


def pagas_sem_cobrir(conn) -> list[dict]:
    """Depois da issue #714 (docs/adr/0006): as medicoes que esperam a baixa com TODAS as notas ligadas pagas no RM e
    sem cobertura do valor (aprovado acima da nota, nota centavos abaixo, uma das notas cancelada ou com o vinculo
    desfeito, nota que falta ligar). Elas nao viram recebidas sozinhas; isto so' as lista, para o aviso
    (`notas.avisos`): [{medicao_id, contrato_id, notas_centavos, valor_centavos}]. Nenhum estado muda."""
    from app import diretoria, fechamento   # import local: os dois importam este modulo
    # Issue #947: cada medicao de consorcio le a base da escolha da cota (`fechamento.notas_da_cota_em_consorcio`, por
    # `notas_da_medicao`), que percorre todas as medicoes do sistema. Fora de um retrato ela era recalculada uma vez
    # por medicao (15 vezes e 1,3 s na producao, a cada abertura da Inicio, da Obras e dos Avisos); dentro de
    # `base_da_cota_na_leitura`, uma vez so', como na lista de medicoes da obra (#825). So' leitura aqui dentro.
    with fechamento.base_da_cota_na_leitura(conn):
        extras = cobranca_orgao.extras_por_contrato(conn)
        passos_de = medicoes.passos_das_medicoes(conn)
        out = []
        for m in conn.execute(_SQL_ESPERAM_BAIXA + " ORDER BY m.id").fetchall():
            r = _leitura_do_recebimento(conn, m, extras, passos_de, diretoria.TOLERANCIA_CENTAVOS)
            if r is not None and not r["cobre"]:
                out.append({"medicao_id": m["id"], "contrato_id": m["contrato_id"],
                            "notas_centavos": r["notas_centavos"], "valor_centavos": r["valor_centavos"]})
        return out


def pagas_antes_da_nota(conn) -> list[dict]:
    """As medicoes que esperam a baixa, com as notas pagas no RM, que `_recebimentos` recusa porque o dia do pagamento e'
    anterior a' emissao da nota paga (`medicoes.nota_depois_do_pagamento`): quase sempre, data digitada errada no RM. Elas
    ficam como estao e as outras seguem; isto as lista, para o aviso (`notas.avisos`): [{medicao_id, contrato_id,
    paga_em, emissao}]. O filtro do SQL so' evita ler as que nao tem baixa anterior ao marco nem a' nota."""
    from app import diretoria   # import local: diretoria importa este modulo
    extras = cobranca_orgao.extras_por_contrato(conn)
    passos_de = medicoes.passos_das_medicoes(conn)
    out = []
    for m in conn.execute(_SQL_ESPERAM_BAIXA + """ AND EXISTS (SELECT 1 FROM nf_alocacoes a JOIN baixas b ON b.nota_id=a.nota_id
            JOIN notas_fiscais n ON n.id=a.nota_id WHERE a.medicao_id=m.id AND a.desfeita_em IS NULL
              AND (b.data_baixa < COALESCE(m.nf_emitida_em, m.nota_emitida_em) OR b.data_baixa < n.emissao)) ORDER BY m.id""").fetchall():
        r = _leitura_do_recebimento(conn, m, extras, passos_de, diretoria.TOLERANCIA_CENTAVOS)
        if r is None or not r["cobre"] or not r["datas"]:
            continue
        barra = medicoes.nota_depois_do_pagamento(conn, m, max(r["datas"]))
        if barra is not None:
            out.append({"medicao_id": m["id"], "contrato_id": m["contrato_id"], "paga_em": max(r["datas"]),
                        "emissao": barra[0]})
    return out


def recebidas_a_mao_sem_cobrir(conn) -> list[dict]:
    """Decisao de 17/11/2026 (docs/adr/0006): a medicao recebida a' mao que ja' tem nota ligada da coligada do contrato
    e cujas notas nao cobrem o valor dela (faturada em duas notas, com uma so' ligada). Ela deixou de ser candidata do
    casador (`_candidatas`: so' entra enquanto nao tem nota), entao a nota que falta nao liga sozinha e fica solta, no
    a receber. Isto so' as lista, para o aviso (`notas.avisos`): [{medicao_id, contrato_id, notas_centavos,
    valor_centavos}]. A que nasceu do espelho segue pelas saidas dele (continua candidata) e nao entra aqui."""
    from app import conciliacao, notas as _notas   # import local: os dois importam este modulo
    out = []
    for mid in sorted(conciliacao.recebidas_a_mao(conn)):
        m = conn.execute("""SELECT m.id, m.contrato_id, e.coligada_rm,
                                   COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor
                            FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                            JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1) WHERE m.id=?""", (mid,)).fetchone()
        valor = medicoes.valor_do_par(conn, mid, m["valor"])
        ligadas = [x for x in notas_da_medicao(conn, mid) if x["coligada"] == m["coligada_rm"]]
        if valor is None or not ligadas or _notas.esperadas(conn, mid):
            continue
        soma = sum(x["valor_vinculo_centavos"] for x in ligadas)
        if soma < valor:
            out.append({"medicao_id": mid, "contrato_id": m["contrato_id"], "notas_centavos": soma, "valor_centavos": valor})
    return out


def _recebimentos(conn, medicao_ids: list[int] | None = None, recusados: list | None = None) -> int:
    """`medicao_ids`: so' essas (a carga do historico, issue #259, fecha as que acabou de criar sem mexer nas outras).
    `recusados` (a rodada): a medicao cujo recebimento e' recusado fica como esta' e entra na lista, {medicao_id, erro},
    e as outras seguem: o dado estranho de uma obra nao para a leitura das demais. Sem a lista, o erro sobe."""
    from app import diretoria   # import local: diretoria importa este modulo
    tolerancia = diretoria.TOLERANCIA_CENTAVOS
    n = 0
    if medicao_ids == []:
        return 0                        # "IN ()" nem e' SQL valido
    filtro = f" AND m.id IN ({','.join('?' * len(medicao_ids))})" if medicao_ids is not None else ""
    extras = cobranca_orgao.extras_por_contrato(conn)
    passos_de = medicoes.passos_das_medicoes(conn)
    for m in conn.execute(_SQL_ESPERAM_BAIXA + filtro, medicao_ids or ()).fetchall():
        leitura = _leitura_do_recebimento(conn, m, extras, passos_de, tolerancia)
        if leitura is None or not leitura["cobre"]:
            continue
        curtas, datas = leitura["curtas"], leitura["datas"]
        try:
            with db.mutacao(conn):
                medicoes.mudar_estado(conn, None, m["id"], "recebida", None, max(datas) if datas else None)
                if curtas:
                    auditoria.registrar(conn, None, "medicao.recebida_com_diferenca", "medicao", m["id"], None,
                                        {"diferenca_centavos": sum(c["diferenca_centavos"] for c in curtas),
                                         "tolerancia_centavos": tolerancia, "notas": curtas})
        except ValueError as e:
            if recusados is None:
                raise
            log.warning("medicao %s paga no RM nao virou recebida: %s", m["id"], e)
            recusados.append({"medicao_id": m["id"], "erro": str(e)[:200]})
            continue
        n += 1
    return n


# ------------------------------------------- data do recebimento pela baixa (#842)

ACAO_DATA_DA_BAIXA = "medicao.recebida_em"
ORIGEM_DATA_DA_BAIXA = "baixa do RM"


class _EnsaioDaData(Exception):
    pass


# A medicao `m` cuja data do recebimento (a que esta' gravada) veio de `datar_recebidas` pela baixa da nota da empresa
# em consorcio: o dia do repasse da cota, nao o do pagamento do orgao. Expressao SQL sobre `medicoes m`, pela
# auditoria (indice `ix_audit_log_entidade`), como `conciliacao.recebidas_a_mao` le a origem do recebimento. Vale o
# ULTIMO evento da medicao, e a data dele tem de ser a gravada: a medicao que perdeu a data e foi recebida de novo
# por outro caminho nao fica marcada.
SQL_DATADA_PELO_REPASSE = f"""COALESCE((SELECT json_extract(a.depois, '$.repasse')=1
        AND json_extract(a.depois, '$.recebida_em')=m.recebida_em
    FROM audit_log a WHERE a.entidade='medicao' AND a.entidade_id=CAST(m.id AS TEXT)
      AND a.acao='{ACAO_DATA_DA_BAIXA}' ORDER BY a.id DESC LIMIT 1), 0)"""


def _ultima_baixa(conn, medicao_id: int, tolerancia: int, hoje: datetime.date) -> dict | None:
    """Issue #842: o dia da ultima baixa das notas ligadas a uma medicao, quando TODOS os titulos delas estao baixados
    no RM; None enquanto nao da' para dizer. Contam as notas com vinculo vigente, de qualquer coligada: em consorcio
    com a nota da empresa ligada, a ultima baixa e' a do repasse da cota (docs/adr/0006). Nao ha' data:
    - sem nota ligada (decisao do dono de 22/11/2026: nao se poe data sem documento);
    - com nota que nao esta' ativa (a desconsiderada; a cancelada e a excluida no RM, ate' a rodada desfazer o
      vinculo) ou sem titulo no RM (a nota so' do PDF);
    - quando a medicao perdeu uma nota por cancelamento ou exclusao no RM e nada foi ligado a ela depois: o
      faturamento refaz a nota, e a data pelas que sobraram sairia antes de a substituta entrar (revisao da PR);
    - com titulo em aberto, baixado em parte alem da tolerancia somada das notas (a mesma do recebimento, issue #35)
      ou baixado sem valor (glosa, compensacao): a leitura e' a de `_falta_por_titulo`, a unica do que falta;
    - com titulo baixado sem a data da baixa: a ultima pode ser justamente a que falta;
    - com a ultima baixa depois de hoje, antes da emissao de alguma das notas ou antes da emissao gravada na medicao
      (a ordem dos marcos que `medicoes.mudar_estado` exige de quem registra o recebimento): e' data digitada errada
      no RM ou nota que nao e' desta medicao, e a data gravada nao se desfaz.
    O titulo que o RM deu como baixado por valor menor nao tem falta (docs/adr/0006) e entra com a data da baixa.
    A cobertura do valor da medicao pelas notas nao e' exigida, ao contrario do recebimento (#714): o estado nao muda
    aqui, e a data e' a de um pagamento que o RM registrou.
    Devolve {data, notas, titulos, repasse}. `repasse`: a data NAO e' a da baixa de uma nota da coligada da entidade
    do contrato (a que o orgao paga, a unica que `_recebimentos` olha); e' a da nota da empresa em consorcio, o dia
    em que a cota entrou. Essa data nao mede o prazo do orgao (`SQL_DATADA_PELO_REPASSE`)."""
    notas = conn.execute("""SELECT n.id, n.situacao, n.coligada, n.emissao, e.coligada_rm AS coligada_contrato,
                                   m.nf_emitida_em, m.nota_emitida_em
                            FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                            JOIN medicoes m ON m.id=a.medicao_id JOIN contratos c ON c.id=m.contrato_id
                            JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
                            WHERE a.medicao_id=? AND a.desfeita_em IS NULL ORDER BY n.id""", (medicao_id,)).fetchall()
    if not notas:
        return None
    if conn.execute("""SELECT 1 FROM nf_alocacoes d WHERE d.medicao_id=? AND d.desfeita_em IS NOT NULL
                       AND d.motivo_desfazer IN (?, ?)
                       AND NOT EXISTS (SELECT 1 FROM nf_alocacoes v WHERE v.medicao_id=d.medicao_id
                                       AND v.desfeita_em IS NULL AND v.id > d.id) LIMIT 1""",
                    (medicao_id, MOTIVO_CANCELADA_RM, MOTIVO_EXCLUIDA_RM)).fetchone():
        return None
    falta, titulos, datas, do_contrato = 0, 0, [], []
    for n in notas:
        if n["situacao"] != "ativa":
            return None
        da_nota = conn.execute("SELECT data_baixa FROM baixas WHERE nota_id=? AND status_lan<>2 "
                               "AND excluida_rm_em IS NULL", (n["id"],)).fetchall()
        falta_da_nota = _falta_por_titulo(conn, n["id"])
        if not da_nota or falta_da_nota is None or any(b["data_baixa"] is None for b in da_nota):
            return None
        falta += falta_da_nota
        titulos += len(da_nota)
        datas += [b["data_baixa"] for b in da_nota]
        if n["coligada"] == n["coligada_contrato"]:
            do_contrato += [b["data_baixa"] for b in da_nota]
    if falta > tolerancia:
        return None
    data = max(datas)
    marcos = [n["emissao"] for n in notas] + [notas[0]["nf_emitida_em"], notas[0]["nota_emitida_em"]]
    if data[:10] > hoje.isoformat() or any(x and data[:10] < x[:10] for x in marcos):
        return None
    return {"data": data, "notas": [n["id"] for n in notas], "titulos": titulos,
            "repasse": not do_contrato or max(do_contrato) < data}


def _gravar_data_da_baixa(conn, medicao_id: int, data: str, depois: dict) -> bool:
    """So' preenche a data que falta: a medicao que deixou de ser recebida ou ja' tem data fica como esta'."""
    cur = conn.execute("UPDATE medicoes SET recebida_em=? WHERE id=? AND estado='recebida' AND recebida_em IS NULL",
                       (data, medicao_id))
    if cur.rowcount != 1:
        return False
    auditoria.registrar(conn, None, ACAO_DATA_DA_BAIXA, "medicao", medicao_id, {"recebida_em": None},
                        {"recebida_em": data, **depois})
    return True


def datar_recebidas(conn, ensaio: bool = False, disparo: str = "rodada") -> dict:
    """Issue #842 (decisao do dono de 22/11/2026): a medicao recebida SEM a data do recebimento, com nota ligada e
    todos os titulos dessas notas baixados no RM, passa a ter `recebida_em` = o dia da ultima baixa (`_ultima_baixa`).
    Sao as que viraram recebidas sem ninguem saber o dia (o corte, a correcao de cadastro em lote, a carga do
    historico) e ganharam a nota depois. Sem a data elas ficavam fora do recebido de qualquer mes e deixavam sem
    referencia a variacao do Recebido no resumo das medicoes (`resumo_medicoes._mesma_altura`).

    O estado nao muda, e a data ja' gravada nunca e' trocada: so' entra onde esta' nula. Por isso roda quantas vezes
    for, e a segunda nao acha nada. Roda no fim de cada rodada da sincronizacao (depois de `_recebimentos`), que e'
    quando chegam os dois fatos de que a regra depende (a baixa do titulo e, pelo vinculo feito desde a rodada
    anterior, a nota), e pelo comando `rm datar-recebidas`, com ensaio (`docs/runbook.md`). Olhar na rodada, e nao no
    ato de ligar a nota, e' o que faz a medicao faturada em mais de uma nota levar a ultima baixa do conjunto: ligadas
    uma a uma, a primeira nota paga daria a data antes de a segunda entrar.

    A medicao sem nota ligada nao entra e nao gera aviso. O reajuste negativo absorvido pelo espelho da execucao
    (issue #589) nao tem nota propria e acompanha a data dela, como acompanha o recebimento. Cada data gravada vai
    para a auditoria (`medicao.recebida_em`, pelo sistema), dizendo que veio da baixa do RM e de quais notas.
    `com_diferenca`: alguma nota tem titulo no grupo "Titulos baixados no RM por valor menor" da reconciliacao
    (`_baixados_com_diferenca`, a mesma lista que a tela mostra); a diferenca continua la' para conferencia.

    Em consorcio com a nota da empresa ligada a data e' a do repasse da cota, nao a do pagamento do orgao: a auditoria
    a marca (`repasse`) e o prazo do orgao nao a conta (`SQL_DATADA_PELO_REPASSE`, docs/adr/0007).

    Devolve {ensaio, datadas, linhas}; cada linha: {medicao_id, obra, numero, tipo, competencia, recebida_em, notas,
    titulos, com_diferenca, repasse, acompanha}."""
    from app import diretoria   # import local: diretoria importa este modulo
    rel = {"ensaio": ensaio, "datadas": 0, "linhas": []}
    try:
        with db.mutacao(conn):
            pendentes = conn.execute(f"""
                SELECT m.id, m.numero, m.tipo, m.competencia, {nome_obra.SQL_OBRA} AS obra
                FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                WHERE m.estado='recebida' AND m.recebida_em IS NULL
                  AND EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.medicao_id=m.id AND a.desfeita_em IS NULL)
                ORDER BY obra, m.competencia, m.numero, m.tipo, m.id""").fetchall()
            hoje = tempo.hoje_local()
            na_reconciliacao: set[int] | None = None      # so' e' lido quando ha' o que datar (o caso raro)
            for m in pendentes:
                baixa = _ultima_baixa(conn, m["id"], diretoria.TOLERANCIA_CENTAVOS, hoje)
                if baixa is None:
                    continue
                if na_reconciliacao is None:
                    na_reconciliacao = {x["nota_id"] for x in _baixados_com_diferenca(conn)}
                # o titulo baixado por valor menor que o grupo da reconciliacao mostra: a mesma lista, nao outra conta
                baixa["com_diferenca"] = any(n in na_reconciliacao for n in baixa["notas"])
                origem = {"origem": ORIGEM_DATA_DA_BAIXA, "disparo": disparo, "repasse": baixa["repasse"]}
                if not _gravar_data_da_baixa(conn, m["id"], baixa["data"], {
                        **origem, "notas": baixa["notas"], "titulos": baixa["titulos"],
                        "com_diferenca": baixa["com_diferenca"]}):
                    continue
                linha = {"medicao_id": m["id"], "obra": m["obra"], "numero": m["numero"], "tipo": m["tipo"],
                         "competencia": m["competencia"], "recebida_em": baixa["data"], "notas": len(baixa["notas"]),
                         "titulos": baixa["titulos"], "com_diferenca": baixa["com_diferenca"],
                         "repasse": baixa["repasse"], "acompanha": None}
                rel["linhas"].append(linha)
                if m["tipo"] != "execucao":
                    continue
                for r in medicoes.absorvidas(conn, m["id"]):
                    if _gravar_data_da_baixa(conn, r["id"], baixa["data"], {
                            **origem, "acompanha": medicoes.ACOMPANHA_A_EXECUCAO, "execucao_id": m["id"]}):
                        numero = conn.execute("SELECT numero FROM medicoes WHERE id=?", (r["id"],)).fetchone()[0]
                        rel["linhas"].append({**linha, "medicao_id": r["id"], "numero": numero, "tipo": "reajuste",
                                              "notas": 0, "titulos": 0, "com_diferenca": False, "acompanha": m["id"]})
            rel["datadas"] = len(rel["linhas"])
            if ensaio:
                raise _EnsaioDaData
    except _EnsaioDaData:
        pass
    return rel


def vinculos_fora_da_cobranca(conn) -> list[dict]:
    """Issue #584: vinculos automaticos vigentes (origem `detectado`) cuja nota tem tipo de movimento do RM que nao e'
    cobranca ao orgao no contrato da medicao (`cobranca_orgao.e_cobranca`: fora da lista geral e dos tipos extras
    daquele contrato; os mesmos que `_recebimentos` nao fecha sozinho; nota sem tipo nao veio do RM).
    So' le: o dono decide cada um (correcao e' evento novo)."""
    extras = cobranca_orgao.extras_por_contrato(conn)
    linhas = conn.execute("""
        SELECT n.numero, n.idmov, n.coligada, n.codtmv, n.emissao, a.valor_alocado_centavos AS valor_centavos,
               a.regra, a.medicao_id, c.numero_instrumento, m.numero AS medicao_numero, m.tipo AS medicao_tipo,
               m.estado AS medicao_estado, m.contrato_id
        FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
        JOIN medicoes m ON m.id=a.medicao_id JOIN contratos c ON c.id=m.contrato_id
        WHERE a.desfeita_em IS NULL AND a.origem='detectado' AND n.codtmv IS NOT NULL
        ORDER BY c.numero_instrumento, m.numero, m.tipo, n.emissao, n.id""")
    return [dict(r) for r in linhas if not cobranca_orgao.e_cobranca(r["codtmv"], r["contrato_id"], extras)]


# ------------------------------------------------------------------ custo e estoque (issue #488)
# DASH25 devolve dezenas de milhares de linhas: a rodada agendada traz o custo uma vez por dia (a primeira que achar
# o retrato com mais de INTERVALO_CUSTO_HORAS); o disparo manual sempre traz.
INTERVALO_CUSTO_HORAS = 23
_SEM_CUSTO = {"custo_tarefas": None, "estoque_baixas": None, "custo_erro": None, "custo_aviso": None}


def _texto(valor) -> str | None:
    texto = str(valor).strip() if valor is not None else ""
    return texto or None


def _inteiro(linha: dict, campo: str, codigo: str, obrigatorio: bool = True) -> int:
    valor = linha.get(campo)
    if valor is None and not obrigatorio:
        return 0
    try:
        return int(Decimal(str(valor)))
    except (InvalidOperation, ValueError, TypeError, OverflowError):
        raise rm.ErroRM(f"Consulta {codigo} com {campo} ilegível: {valor!r}") from None


def _mes(linha: dict, codigo: str) -> str:
    """MES do RM (AAAAMM, inteiro) -> 'AAAA-MM'."""
    ano, mes = divmod(_inteiro(linha, "MES", codigo), 100)
    if not (rm.ANO_MINIMO <= ano <= 2100 and 1 <= mes <= 12):
        raise rm.ErroRM(f"Consulta {codigo} com mês ilegível: {linha.get('MES')!r}")
    return f"{ano:04d}-{mes:02d}"


def _linhas_custo(linhas: list[dict]) -> tuple[list[tuple], list[tuple]]:
    """Linhas de custo prontas e (MES, centro de custo) das puladas: mes numerico fora do intervalo, dado do RM que
    se corrige la', sem adivinhar o mes. Qualquer outro defeito da linha continua derrubando a leitura, e se mais
    de TETO_PULADAS_PCT das linhas vem sem mes valido (visao mudada) a leitura inteira falha em vez de apagar o
    retrato anterior."""
    c = rm.CONSULTA_CUSTO
    prontas, puladas = [], []
    for x in linhas:
        mes_bruto = _inteiro(x, "MES", c)
        ano, mm = divmod(mes_bruto, 100)
        if not (rm.ANO_MINIMO <= ano <= 2100 and 1 <= mm <= 12):
            puladas.append((mes_bruto, _texto(x.get("CODCCUSTO"))))
            continue
        prontas.append((_inteiro(x, "CODCOLIGADA", c), _texto(x.get("CODCCUSTO")), _texto(x.get("CODPRJ")),
                        _texto(x.get("CODTRF")), _texto(x.get("NATUREZA")), _mes(x, c), _inteiro(x, "QTD", c, False),
                        rm.centavos(x.get("VALOR"))))
    if puladas and len(puladas) * 100 > len(linhas) * TETO_PULADAS_PCT:
        raise rm.ErroRM(f"Consulta {c} com {len(puladas)} de {len(linhas)} linhas de mês ilegível "
                        f"({_resumo_puladas(puladas)}): retrato anterior mantido")
    return prontas, puladas


# Acima disso a visao do RM mudou (nao e' mais uma linha errada): a leitura falha e o retrato anterior fica.
TETO_PULADAS_PCT = 1


def _resumo_puladas(puladas: list[tuple]) -> str:
    meses = Counter(m for m, _ in puladas).most_common(5)
    centros = Counter(cc or "sem centro" for _, cc in puladas).most_common(5)
    return f"mês {', '.join(str(m) for m, _ in meses)}; centro de custo {', '.join(c for c, _ in centros)}"


def _aviso_linhas_puladas(puladas: list[tuple]) -> str | None:
    if not puladas:
        return None
    return f"{len(puladas)} linha(s) de custo puladas por mês ilegível ({_resumo_puladas(puladas)})"[:500]


def _linhas_estoque(linhas: list[dict]) -> list[tuple]:
    c = rm.CONSULTA_ESTOQUE
    return [(_inteiro(x, "CODCOLIGADA", c), _texto(x.get("CODCCUSTO")), _texto(x.get("CODTMV")), _mes(x, c),
             _inteiro(x, "QTD", c, False), rm.centavos(x.get("VALOR"))) for x in linhas]


def _custo_devido(conn, disparo: str) -> bool:
    if disparo != "agendado":
        return True
    return conn.execute("""SELECT 1 FROM rm_sincronizacoes WHERE custo_tarefas IS NOT NULL
                           AND iniciado_em > datetime('now', ?) LIMIT 1""",
                        (f"-{INTERVALO_CUSTO_HORAS} hours",)).fetchone() is None


class RodadaPerdida(Exception):
    """A rodada passou do prazo e outra execucao a marcou como morta: nao escreve mais nada."""


def _garantir_posse(conn, rodada_id: int) -> None:
    """Dentro da transacao (BEGIN IMMEDIATE): a rodada ainda e' `running`, senao outra execucao ja' assumiu."""
    r = conn.execute("SELECT estado FROM rm_sincronizacoes WHERE id=?", (rodada_id,)).fetchone()
    if r is None or r["estado"] != "running":
        raise RodadaPerdida("rodada perdeu a trava (expirou durante a consulta ao RM)")


# Erro que nao veio do cliente do RM (banco, valor sem conversao): mensagem fixa, o detalhe fica no log.
ERRO_CUSTO_INESPERADO = "Falha inesperada ao ler custo e estoque do RM."
ERRO_INESPERADO = "Falha inesperada na sincronização com o RM. Tente de novo; se repetir, o detalhe está no log do servidor."
ERRO_DATA_INESPERADO = "Falha inesperada ao datar os recebimentos: a próxima sincronização tenta de novo."


def _sincronizar_custo(conn, cliente, rodada_id: int) -> dict:
    """Troca o retrato do custo por tarefa (DASH25) e da baixa de estoque (DASH26) numa transacao so'.

    Sem chave natural estavel no agregado: apaga e insere tudo. As duas consultas e a leitura das linhas vem antes
    da transacao; qualquer falha (rede, arquivo do simulador, linha ilegivel) volta em `custo_erro`, o retrato
    anterior fica como estava e a rodada das notas segue. O erro NAO e' gravado aqui: vai na transacao final da
    rodada (sucesso ou falha), para que uma escrita a mais com o banco ocupado nao derrube as notas.
    """
    try:
        custo, puladas = _linhas_custo(cliente.consultar(rm.CONSULTA_CUSTO))
        if not custo and conn.execute("SELECT 1 FROM rm_custo_tarefas LIMIT 1").fetchone():
            # vazia nao prova que o custo sumiu (como na consulta de notas, docs/adr/0006); a baixa de estoque pode zerar
            raise rm.ErroRM(f"A consulta de custo do RM ({rm.CONSULTA_CUSTO}) veio vazia: o custo anterior foi mantido")
        aviso = _aviso_linhas_puladas(puladas)
        if aviso:
            log.warning("custo do RM (rodada %s): %s", rodada_id, aviso)
        estoque = _linhas_estoque(cliente.consultar(rm.CONSULTA_ESTOQUE))
        with db.mutacao(conn):
            _garantir_posse(conn, rodada_id)
            conn.execute("DELETE FROM rm_custo_tarefas")
            conn.executemany("""INSERT INTO rm_custo_tarefas (coligada, centro_custo, projeto, tarefa, natureza, mes,
                                qtd, valor_centavos) VALUES (?,?,?,?,?,?,?,?)""", custo)
            conn.execute("DELETE FROM rm_estoque_baixas")
            conn.executemany("""INSERT INTO rm_estoque_baixas (coligada, centro_custo, tipo_movimento, mes, qtd,
                                valor_centavos) VALUES (?,?,?,?,?,?)""", estoque)
            # o aviso entra junto da contagem: se a rodada morrer ou expirar depois, o retrato vigente ainda o tem
            conn.execute("UPDATE rm_sincronizacoes SET custo_tarefas=?, estoque_baixas=?, custo_aviso=? WHERE id=?",
                         (len(custo), len(estoque), aviso, rodada_id))
        return {"custo_tarefas": len(custo), "estoque_baixas": len(estoque), "custo_erro": None,
                "custo_aviso": aviso}
    except RodadaPerdida:
        raise
    except rm.ErroRM as e:
        msg = str(e)[:500]
        log.warning("custo e estoque do RM nao sincronizados (rodada %s): %s", rodada_id, msg)
        return {**_SEM_CUSTO, "custo_erro": msg}
    except Exception:
        log.exception("custo e estoque do RM nao sincronizados (rodada %s)", rodada_id)
        return {**_SEM_CUSTO, "custo_erro": ERRO_CUSTO_INESPERADO}


# ------------------------------------------------------------------ excluidos no RM (issue #755)

def _rodada_completa_anterior(conn, rodada_id: int) -> str | None:
    """O inicio (UTC) da ultima rodada COMPLETA antes desta: terminou bem e trouxe nota e titulo. None sem nenhuma."""
    r = conn.execute("""SELECT iniciado_em FROM rm_sincronizacoes WHERE id<? AND estado='success' AND nfs>0 AND baixas>0
                        ORDER BY id DESC LIMIT 1""", (rodada_id,)).fetchone()
    return r["iniciado_em"] if r else None


# Issue #755, trava contra exclusao em massa: uma rodada que afetaria mais notas do que isto nao marca nada. O teto e'
# o maior entre o piso e a fracao das notas que vieram na rodada.
PISO_EXCLUSAO_NOTAS = 30
TETO_EXCLUSAO_PCT = 5


def _teto_de_exclusao(notas_na_rodada: int) -> int:
    return max(PISO_EXCLUSAO_NOTAS, notas_na_rodada * TETO_EXCLUSAO_PCT // 100)


def _candidatos_a_exclusao(conn, anterior: str, notas_vistas: set, titulos_vistos: set,
                           janela: str | None) -> tuple[list, list]:
    """(notas, titulos) que a regra da #755 marcaria: fora dos conjuntos vistos e nao vistos desde antes de `anterior`
    (o inicio da rodada completa anterior). So' le. Nota: a de emissao posterior a `janela`; titulo: aquele cuja nota
    foi vista, ja' esta' marcada ou esta' entre as notas a marcar."""
    notas = []
    if janela:
        notas = [n for n in conn.execute(
            """SELECT id, coligada, idmov, numero, serie, emissao, valor_centavos, situacao
               FROM notas_fiscais WHERE idmov IS NOT NULL AND excluida_rm_em IS NULL
                 AND ultimo_visto_em < ? AND emissao IS NOT NULL AND emissao > ? ORDER BY id""", (anterior, janela))
            if (n["coligada"], n["idmov"]) not in notas_vistas]
    a_marcar = {n["id"] for n in notas}
    titulos = [b for b in conn.execute(
        """SELECT b.id, b.coligada, b.idlan, b.nota_id, b.valor_original_centavos, b.valor_baixado_centavos,
                  b.status_lan, n.coligada AS coligada_nota, n.idmov AS idmov_nota, n.excluida_rm_em AS nota_excluida
           FROM baixas b JOIN notas_fiscais n ON n.id=b.nota_id
           WHERE b.excluida_rm_em IS NULL AND b.ultimo_visto_em < ? ORDER BY b.id""", (anterior,))
        if (b["coligada"], b["idlan"]) not in titulos_vistos
        # a nota que saiu pela janela (ou so' nao veio) nao prova a exclusao do titulo
        and (b["nota_excluida"] is not None or b["nota_id"] in a_marcar
             or (b["coligada_nota"], b["idmov_nota"]) in notas_vistas)]
    return notas, titulos


def _marcar(conn, usuario_id, rodada_id: int | None, notas: list, titulos: list) -> None:
    com_a_nota = {n["id"] for n in notas}
    for n in notas:
        conn.execute("UPDATE notas_fiscais SET excluida_rm_em=datetime('now'), situacao='cancelada' WHERE id=?",
                     (n["id"],))
        auditoria.registrar(conn, usuario_id, "rm.nota_excluida", "nota_fiscal", n["id"], {"situacao": n["situacao"]},
                            {"coligada": n["coligada"], "idmov": n["idmov"], "numero": n["numero"],
                             "emissao": n["emissao"], "valor_centavos": n["valor_centavos"], "rodada": rodada_id})
        _desfazer_alocacoes_de_nf_cancelada(conn, n["id"], n["numero"], MOTIVO_EXCLUIDA_RM)
    for b in titulos:
        conn.execute("UPDATE baixas SET excluida_rm_em=datetime('now') WHERE id=?", (b["id"],))
        auditoria.registrar(conn, usuario_id, "rm.titulo_excluido", "baixa", b["id"], None,
                            {"coligada": b["coligada"], "idlan": b["idlan"], "nota_id": b["nota_id"],
                             "valor_original_centavos": b["valor_original_centavos"],
                             "valor_baixado_centavos": b["valor_baixado_centavos"], "status_lan": b["status_lan"],
                             "com_a_nota": b["nota_excluida"] is not None or b["nota_id"] in com_a_nota,
                             "rodada": rodada_id})


def _marcar_excluidos(conn, rodada_id: int, nfs: list[dict], baixas: list[dict]) -> dict:
    """Issue #755 (docs/adr/0006): marca como excluidos no RM a nota e o titulo que o RM deixou de devolver. O
    faturamento exclui o titulo e o refaz, ou refaz o movimento inteiro; o antigo some das consultas sem ser cancelado,
    e a sincronizacao, que so' insere e atualiza, o deixaria contando para sempre. Chamada dentro da transacao da
    rodada, depois dos upserts (que limpam a marca de quem voltou a vir). Nada se apaga.

    So' marca com prova de ausencia:
    - rodada completa: as duas consultas responderam e trouxeram linhas (a que falha nem chega aqui; vazia nao prova
      nada);
    - ausente em DUAS rodadas completas seguidas: fora desta e nao vista desde antes do inicio da completa anterior
      (`ultimo_visto_em`). As consultas do RM leem sem bloqueio e uma linha pode faltar numa leitura; e sem rodada
      completa anterior nao ha' historico para decidir. Custa uma hora e evita fechar medicao por um titulo que so'
      piscou;
    - NOTA: so' a de dentro da janela que a consulta cobre, medida pela propria resposta (emissao posterior a' da nota
      mais antiga que veio). A consulta traz 24 meses: nota mais antiga, ou sem data, saiu pela janela, nao foi
      excluida;
    - TITULO: so' aquele cuja nota veio nesta rodada (o titulo foi excluido e a nota ficou) ou esta' marcada como
      excluida (o movimento saiu inteiro e os titulos com ele). Titulo de nota que saiu pela janela fica como esta';
    - TETO: a resposta parcial que nao e' vazia (uma coligada inteira que deixa de vir, a consulta editada no RM, a
      permissao da conta) passaria pelas provas acima e desfaria de uma vez os vinculos de centenas de notas. Se a
      rodada afetaria mais notas distintas (as a marcar e as que tem titulo a marcar) do que `_teto_de_exclusao`, NADA
      e' marcado: o resto da rodada segue, a recusa vai para a auditoria (`rm.exclusao_em_massa_recusada`) e para o
      aviso da rodada (`exclusao_aviso`, que a Saude mostra). As rodadas seguintes recusam de novo enquanto o conjunto
      nao couber no teto; nada e' marcado aos poucos. Exclusao grande que seja verdadeira se libera a' mao
      (`liberar_exclusao`, pelo `app.cli rm liberar-exclusao`).

    A nota marcada fica com `situacao` 'cancelada' (como a desconsiderada, #638: sai de toda conta que le nota ativa),
    com o vinculo a' medicao desfeito e auditado (`MOTIVO_EXCLUIDA_RM`; a medicao nao volta de estado sozinha, como na
    nota cancelada). Devolve {notas_excluidas, titulos_excluidos, exclusao_aviso} desta rodada."""
    out = {"notas_excluidas": 0, "titulos_excluidos": 0, "exclusao_aviso": None}
    if not nfs or not baixas:
        return out
    anterior = _rodada_completa_anterior(conn, rodada_id)
    if anterior is None:
        return out
    notas_vistas = {(int(x["CODCOLIGADA"]), int(x["IDMOV"])) for x in nfs}
    titulos_vistos = {(int(x["CODCOLIGADA"]), int(x["IDLAN"])) for x in baixas}
    emissoes = [e for e in (rm.data(x.get("DATAEMISSAO")) for x in nfs) if e]
    notas, titulos = _candidatos_a_exclusao(conn, anterior, notas_vistas, titulos_vistos,
                                            min(emissoes) if emissoes else None)
    afetadas = len({n["id"] for n in notas} | {b["nota_id"] for b in titulos})
    teto = _teto_de_exclusao(len(notas_vistas))
    if afetadas > teto:
        out["exclusao_aviso"] = (
            f"Exclusão em massa recusada: {afetadas} notas deixaram de vir do RM, inteiras ou em algum título "
            f"(teto de {teto}). Nada foi marcado como excluído. Ver docs/runbook.md, TOTVS RM.")
        log.warning("rodada %s: exclusao em massa recusada (%d notas afetadas, teto %d; %d notas e %d titulos a marcar)",
                    rodada_id, afetadas, teto, len(notas), len(titulos))
        # na auditoria, uma vez por recusa (e de novo se as contagens mudarem), nao a cada rodada horaria
        if aviso_da_exclusao(conn) != out["exclusao_aviso"]:
            auditoria.registrar(conn, None, "rm.exclusao_em_massa_recusada", "rm_sincronizacao", rodada_id, None,
                                {"notas_afetadas": afetadas, "teto": teto, "notas_a_marcar": len(notas),
                                 "titulos_a_marcar": len(titulos), "notas_na_rodada": len(notas_vistas)})
        return out
    _marcar(conn, None, rodada_id, notas, titulos)
    out["notas_excluidas"], out["titulos_excluidos"] = len(notas), len(titulos)
    if notas or titulos:
        log.info("rodada %s: %d nota(s) e %d titulo(s) marcados como excluidos no RM", rodada_id, len(notas),
                 len(titulos))
    return out


def aviso_da_exclusao(conn) -> str | None:
    """O aviso de exclusao em massa recusada da ultima rodada que terminou bem (None quando ela marcou ou nao tinha o
    que marcar). Rodada que falha nao apaga o aviso da anterior."""
    r = conn.execute("SELECT exclusao_aviso FROM rm_sincronizacoes WHERE estado='success' ORDER BY id DESC LIMIT 1").fetchone()
    return r["exclusao_aviso"] if r else None


class _EnsaioDaLiberacao(Exception):
    pass


def liberar_exclusao(conn, usuario_id: int, ensaio: bool = False) -> dict:
    """Issue #755: o administrador libera a exclusao em massa que a rodada recusou e que e' verdadeira (o faturamento
    refez mesmo dezenas de notas). Sem falar com o RM: marca, sem teto, o que a ultima rodada completa nao trouxe e
    que ja' nao vinha na completa anterior (`ultimo_visto_em`), pela mesma regra da rodada. Audita com quem liberou
    (`rm.exclusao_em_massa_liberada` e cada marca) e limpa o aviso. `ensaio` mostra o que marcaria e desfaz.

    Devolve {ensaio, rodada, notas, titulos, notas_afetadas, teto, com_vinculo, linhas}: `linhas` descreve cada nota a
    marcar e `com_vinculo` diz quantas tem vinculo com medicao, que a marca desfaz."""
    rel = {"ensaio": ensaio, "rodada": None, "notas": 0, "titulos": 0, "notas_afetadas": 0, "teto": None,
           "com_vinculo": 0, "linhas": []}
    try:
        with db.mutacao(conn):
            if conn.execute("SELECT 1 FROM rm_sincronizacoes WHERE estado='running' LIMIT 1").fetchone():
                raise ValueError("Há uma sincronização com o RM em andamento: espere terminar e rode de novo")
            ultima = conn.execute("""SELECT id, iniciado_em FROM rm_sincronizacoes WHERE estado='success' AND nfs>0
                                     AND baixas>0 ORDER BY id DESC LIMIT 1""").fetchone()
            anterior = _rodada_completa_anterior(conn, ultima["id"]) if ultima else None
            if anterior is None:
                raise ValueError("Não há duas rodadas completas do RM para decidir o que deixou de vir")
            vistas = conn.execute("SELECT coligada, idmov, emissao FROM notas_fiscais WHERE idmov IS NOT NULL "
                                  "AND ultimo_visto_em>=?", (ultima["iniciado_em"],)).fetchall()
            notas_vistas = {(r["coligada"], r["idmov"]) for r in vistas}
            titulos_vistos = {(r["coligada"], r["idlan"]) for r in conn.execute(
                "SELECT coligada, idlan FROM baixas WHERE ultimo_visto_em>=?", (ultima["iniciado_em"],))}
            emissoes = [r["emissao"] for r in vistas if r["emissao"]]
            notas, titulos = _candidatos_a_exclusao(conn, anterior, notas_vistas, titulos_vistos,
                                                    min(emissoes) if emissoes else None)
            ligadas = {r[0] for r in conn.execute("SELECT nota_id FROM nf_alocacoes WHERE desfeita_em IS NULL")}
            rel.update(rodada=ultima["id"], notas=len(notas), titulos=len(titulos),
                       notas_afetadas=len({n["id"] for n in notas} | {b["nota_id"] for b in titulos}),
                       teto=_teto_de_exclusao(len(notas_vistas)),
                       com_vinculo=sum(1 for n in notas if n["id"] in ligadas),
                       linhas=[f"coligada {n['coligada']}, nota {n['numero']} de {n['emissao']} (idmov {n['idmov']})"
                               + (", ligada a medição" if n["id"] in ligadas else "") for n in notas])
            _marcar(conn, usuario_id, ultima["id"], notas, titulos)
            conn.execute("UPDATE rm_sincronizacoes SET exclusao_aviso=NULL WHERE exclusao_aviso IS NOT NULL")
            auditoria.registrar(conn, usuario_id, "rm.exclusao_em_massa_liberada", "rm_sincronizacao", ultima["id"],
                                None, {k: rel[k] for k in ("notas", "titulos", "notas_afetadas", "teto", "com_vinculo")})
            if ensaio:
                raise _EnsaioDaLiberacao
    except _EnsaioDaLiberacao:
        pass
    return rel


# ------------------------------------------------------------------ rodada

class RodadaEmAndamento(Exception):
    """Outra rodada segura a trava no banco (thread agendada, outro pedido, outro processo)."""


def sincronizar(conn: sqlite3.Connection, cliente, disparo: str = "manual") -> dict:
    # TRAVA NO BANCO, nao em memoria: a linha `running` e' a exclusao mutua entre a thread
    # agendada, o disparo manual e um segundo processo. Rodada morta (crash sem terminar)
    # expira pelo prazo e e' marcada como falha, senao travaria para sempre.
    with db.mutacao(conn):
        conn.execute("""UPDATE rm_sincronizacoes SET estado='failed', terminado_em=datetime('now'),
                        erro='rodada expirada sem terminar (processo caiu?)'
                        WHERE estado='running' AND iniciado_em < datetime('now', ?)""",
                     (f"-{PRAZO_RODADA_SEG} seconds",))
        if conn.execute("SELECT 1 FROM rm_sincronizacoes WHERE estado='running' LIMIT 1").fetchone():
            raise RodadaEmAndamento("Já há uma sincronização em andamento")
        cur = conn.execute("INSERT INTO rm_sincronizacoes (disparo) VALUES (?)", (disparo,))
        rodada_id = cur.lastrowid
    ESTADO["em_andamento"] = True
    custo = dict(_SEM_CUSTO)
    try:
        # Issue #488: custo e estoque primeiro, ainda com a rodada `running` (a trava); falha ali nao derruba as notas.
        if _custo_devido(conn, disparo):
            custo = _sincronizar_custo(conn, cliente, rodada_id)
        # Rede primeiro, sem lock de escrita.
        nfs = cliente.consultar(rm.CONSULTA_NF)
        baixas = cliente.consultar(rm.CONSULTA_BAIXA)
        resumo = {"nfs": 0, "baixas": 0, "alocacoes": 0, "sugestoes": 0, "recebimentos": 0, "recebidas_datadas": 0,
                  "notas_excluidas": 0, "titulos_excluidos": 0, "vinculos_refeitos": 0, "exclusao_aviso": None}
        with db.mutacao(conn):
            _garantir_posse(conn, rodada_id)
            ids = []
            refeitos: list = []
            for linha in nfs:
                nid = _upsert_nf(conn, linha, refeitos)
                ids.append(nid)
                resumo["nfs"] += 1
            for linha in baixas:
                _upsert_baixa(conn, linha)
                resumo["baixas"] += 1
            # Issue #755: o que o RM deixou de devolver sai da conta ANTES do casador e dos recebimentos desta rodada
            resumo["vinculos_refeitos"] = len(refeitos)
            resumo.update(_marcar_excluidos(conn, rodada_id, nfs, baixas))
            # o PDF e o lancamento da mesma nota viram um so' antes do casador: o documento vale mais que o valor
            resumo["notas_juntadas"] = juntar_pdf_ao_lancamento(conn)
            # a nota cancelada ou apagada no RM e lancada de novo e' a mesma: o vinculo pelo PDF passa ao lancamento novo
            from app import notas   # import local: notas importa este modulo
            notas.passar_pdf_ao_lancamento_novo(conn)
            # Uma vez por rodada: quais coligadas cadastram centro (gatilho do modo estrito) e as
            # candidatas por coligada (cache, limpo a cada alocacao).
            coligadas_com_centro = _coligadas_com_centro(conn)
            cache: dict = {}
            for nid in ids:
                nf = conn.execute("SELECT situacao, numero FROM notas_fiscais WHERE id=?", (nid,)).fetchone()
                if nf["situacao"] != "ativa":
                    _desfazer_alocacoes_de_nf_cancelada(conn, nid, nf["numero"])
                    continue
                r = _casar(conn, nid, coligadas_com_centro, cache)
                if r == "alocada":
                    resumo["alocacoes"] += 1
                elif r == "ambigua":           # coluna `sugestoes` da rodada conta as NFs ambiguas
                    resumo["sugestoes"] += 1
            notas.passar_pdf_ao_lancamento_novo(conn)      # o PDF da refeita que o casador acabou de ligar
            recusados: list = []
            resumo["recebimentos"] = _recebimentos(conn, recusados=recusados)
            if recusados:
                resumo["recebimentos_recusados"] = recusados       # o aviso de cada medicao: `pagas_antes_da_nota`
            # Issue #842: a recebida sem data cujas notas ligadas estao todas baixadas leva a data da ultima baixa.
            # Falha aqui nao derruba a rodada (notas, baixas e recebimentos ficam): o bloco se desfaz sozinho
            # (`db.mutacao` aninhada), o erro vai para o log e para a auditoria da rodada, e a rodada seguinte tenta de novo
            try:
                resumo["recebidas_datadas"] = datar_recebidas(conn)["datadas"]
            except Exception:
                log.exception("data do recebimento pela baixa falhou (rodada %s)", rodada_id)
                resumo["recebidas_datadas_erro"] = ERRO_DATA_INESPERADO
            conn.execute("""UPDATE rm_sincronizacoes SET estado='success', terminado_em=datetime('now'),
                            nfs=?, baixas=?, alocacoes=?, sugestoes=?, recebimentos=?, custo_erro=?,
                            custo_aviso=?, exclusao_aviso=? WHERE id=? AND estado='running'""",
                         (resumo["nfs"], resumo["baixas"], resumo["alocacoes"], resumo["sugestoes"],
                          resumo["recebimentos"], custo["custo_erro"], custo["custo_aviso"], resumo["exclusao_aviso"],
                          rodada_id))
            auditoria.registrar(conn, None, "rm.sincronizacao", "rm_sincronizacao", rodada_id, None,
                                {"disparo": disparo, **resumo, **custo})
        ESTADO["ultima_sincronizacao"] = tempo.para_local(tempo.agora_utc()).isoformat(timespec="seconds")
        ESTADO["ultimo_erro"] = None
        return {"id": rodada_id, "estado": "success", **resumo, **custo}
    except Exception as e:
        # A frase do ErroRM e da rodada perdida e' da casa e sem segredo; a das outras e' do Python ou do banco: so' no log.
        msg = str(e)[:500] if isinstance(e, (rm.ErroRM, RodadaPerdida)) else ERRO_INESPERADO
        log.exception("sincronizacao do RM falhou (rodada %s)", rodada_id)
        with db.mutacao(conn):
            # So' a dona da trava fecha a rodada: expirada por outra execucao, a linha fica como a outra deixou.
            conn.execute("""UPDATE rm_sincronizacoes SET estado='failed', terminado_em=datetime('now'), erro=?,
                            custo_erro=?, custo_aviso=? WHERE id=? AND estado='running'""",
                         (msg, custo["custo_erro"], custo["custo_aviso"], rodada_id))
        ESTADO["ultimo_erro"] = msg
        return {"id": rodada_id, "estado": "failed", "erro": msg, **custo}
    finally:
        ESTADO["em_andamento"] = False


def aviso_do_custo(conn) -> str | None:
    """Aviso do retrato de custo vigente: o da ultima rodada que o trouxe (as horarias seguintes nao trazem)."""
    r = conn.execute("""SELECT custo_aviso FROM rm_sincronizacoes WHERE custo_tarefas IS NOT NULL
                        ORDER BY id DESC LIMIT 1""").fetchone()
    return r["custo_aviso"] if r else None


def rodadas(conn, limite: int = 10) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT * FROM rm_sincronizacoes ORDER BY id DESC LIMIT ?", (limite,))]


PAGINA_NFS_SEM_MEDICAO = 200
PAGINA_DESFEITAS = 50


def _pagina(conn, sql_de: str, chave: tuple[str, ...], cursor: tuple | None, tamanho: int) -> tuple[list[dict], bool]:
    """Uma pagina por cursor (keyset): as linhas depois de `cursor` na ordem `chave` (cada coluna DESC), e se ha'
    mais. A chave tem de ser imutavel: pelo cursor, e nao pela posicao, a lista nao repete nem pula linha quando a
    sincronizacao a muda entre uma pagina e outra."""
    onde, params = ("", ()) if cursor is None else (
        f" AND ({', '.join(chave)}) < ({', '.join('?' * len(chave))})", cursor)
    linhas = [dict(r) for r in conn.execute(
        f"{sql_de}{onde} ORDER BY {', '.join(c + ' DESC' for c in chave)} LIMIT ?", (*params, tamanho + 1))]
    return linhas[:tamanho], len(linhas) > tamanho


def reconciliacao(conn, nfs_apos: int | None = None, desfeitas_apos: int | None = None,
                  desfeitas_desde: str | None = None) -> dict:
    """RM x dashboard (spec §7 tela 8): o que esta' de um lado so'.

    #22: as NFs sem medicao e as alocacoes desfeitas vem em paginas (200 e 50), depois da ultima linha que a tela
    ja' tem, com o total exato em `totais` e `ha_mais`; as outras duas listas vem inteiras. O cursor e' so' o que
    nao muda: as NFs paginam pelo id (das que chegaram por ultimo as mais antigas; a sincronizacao regrava a
    emissao, e paginar por ela pularia ou repetiria NF), e a tela as ordena pela emissao no que ja' chegou; as
    desfeitas, por (desfeita_em, id), que nao mudam depois de gravados. Desfeita que nao existe e' ValueError.
    `desfeitas_desde` (AAAA-MM-DD, dia de Cuiaba): so' as desfeitas desse dia em diante, na lista e no total
    (Administracao > Conferencia mostra os ultimos 30 dias).

    Tudo e' lido num retrato so' do banco (uma transacao de leitura): a lista e o total nao se desencontram se a
    sincronizacao gravar no meio."""
    if conn.in_transaction:
        return _reconciliacao(conn, nfs_apos, desfeitas_apos, desfeitas_desde)
    conn.execute("BEGIN")
    try:
        return _reconciliacao(conn, nfs_apos, desfeitas_apos, desfeitas_desde)
    finally:
        conn.rollback()   # so' leitura: nada a gravar


def _recebidas_sem_baixa(conn) -> list[dict]:
    """Issue #203 e decisao de 17/11/2026 (docs/adr/0006): medicao RECEBIDA, por qualquer caminho, com nota ligada
    cujo titulo o RM ainda mostra em aberto. `a_mao` diz se o recebimento foi registrado pelo administrador na tela
    (`conciliacao.recebidas_a_mao`): so' nesse caso a nota saiu do a receber, e esta lista e' o unico lugar em que o
    titulo aberto aparece. Na fechada pelo corte, na recebida pela correcao de cadastro e na recebida pela baixa do RM
    a nota continua no a receber (o que o RM mostra em aberto segue a receber pelas notas), e a lista mostra a
    contradicao entre o estado da medicao e o RM para alguem decidir. Uma linha por nota (nota partida entre duas
    medicoes aparece uma vez, na primeira), so' as da coligada da entidade do contrato (as que decidem o recebimento)
    e com mais que a tolerancia em aberto, a mesma regra do a receber; o valor e' o que falta do titulo, cheio. A nota
    ligada tambem a uma medicao que ainda nao foi recebida nao entra: essa medicao a representa."""
    from app import conciliacao, diretoria   # import local: os dois importam este modulo
    a_mao = conciliacao.recebidas_a_mao(conn)
    out, vistas = [], set()
    for r in conn.execute("""
            SELECT m.id AS medicao_id, m.contrato_id, c.numero_instrumento, m.numero, m.tipo, m.competencia,
                   m.recebida_em, n.id AS nota_id, n.numero AS numero_nf, n.serie
            FROM medicoes m JOIN contratos c ON c.id=m.contrato_id JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
            JOIN nf_alocacoes a ON a.medicao_id=m.id AND a.desfeita_em IS NULL
            JOIN notas_fiscais n ON n.id=a.nota_id AND n.situacao='ativa' AND n.coligada=e.coligada_rm
            WHERE m.estado='recebida'
              AND NOT EXISTS (SELECT 1 FROM nf_alocacoes b JOIN medicoes mb ON mb.id=b.medicao_id
                              WHERE b.nota_id=n.id AND b.desfeita_em IS NULL AND mb.estado<>'recebida')
            ORDER BY c.numero_instrumento, m.numero, m.id, n.id"""):
        if r["nota_id"] in vistas:
            continue
        vistas.add(r["nota_id"])
        falta = _falta_por_titulo(conn, r["nota_id"], aberto_inteiro=True, baixa_total_quita=True)   # #253, #563
        if falta > diretoria.TOLERANCIA_CENTAVOS:
            out.append({**dict(r), "falta_centavos": falta, "a_mao": r["medicao_id"] in a_mao})
    return out


def _baixados_com_diferenca(conn) -> list[dict]:
    """docs/adr/0006 ("Titulo baixado no RM nao tem falta"): os titulos que o RM deu como BAIXADOS (status 1) com o
    valor baixado menor que o original por mais que `diretoria.TOLERANCIA_CENTAVOS` (o R$ 1,00 da issue #35). A
    diferenca nao e' divida e nao segura a medicao, mas "recebeu menos do que cobrou" tem de ficar a' vista: e'
    pendencia sem data, do administrador (docs/adr/0008). Uma linha por titulo, em valor cheio, da baixa mais recente
    a' mais antiga, so' de nota de cobranca ao orgao ativa que cai numa obra (`diretoria._notas_do_rm`), com a
    medicao a que a nota esta' ligada (a primeira, na nota partilhada). Saem a nota cujo residuo a correcao de
    cadastro encerrou (`encerrar_residuo_nf`: alguem ja' olhou e decidiu) e o titulo ou a nota excluidos no RM."""
    from app import diretoria   # import local: diretoria importa este modulo
    da_obra = {n["id"]: c for n, c, _ in diretoria._notas_do_rm(conn) if n["situacao"] == "ativa"}
    out = []
    for b in conn.execute("""
            SELECT b.id AS titulo_id, b.nota_id, b.valor_original_centavos, b.valor_baixado_centavos, b.data_baixa,
                   n.numero AS numero_nf, n.serie
            FROM baixas b JOIN notas_fiscais n ON n.id=b.nota_id
            WHERE b.status_lan=? AND b.valor_baixado_centavos>0 AND b.excluida_rm_em IS NULL
              AND n.excluida_rm_em IS NULL AND n.residuo_encerrado_em IS NULL
              AND b.valor_original_centavos - b.valor_baixado_centavos > ?
            ORDER BY b.data_baixa DESC, b.id""", (STATUS_BAIXA_TOTAL, diretoria.TOLERANCIA_CENTAVOS)):
        c = da_obra.get(b["nota_id"])
        if c is None:
            continue
        m = conn.execute("""SELECT m.id, m.numero, m.tipo, m.competencia FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id
                            WHERE a.nota_id=? AND a.desfeita_em IS NULL ORDER BY a.id LIMIT 1""", (b["nota_id"],)).fetchone()
        instrumento = conn.execute("SELECT numero_instrumento FROM contratos WHERE id=?", (c["id"],)).fetchone()[0]
        out.append({"titulo_id": b["titulo_id"], "nota_id": b["nota_id"], "contrato_id": c["id"],
                    "numero_instrumento": instrumento, "medicao_id": m["id"] if m else None,
                    "numero": m["numero"] if m else None, "tipo": m["tipo"] if m else None,
                    "competencia": m["competencia"] if m else None, "numero_nf": b["numero_nf"], "serie": b["serie"],
                    "valor_original_centavos": b["valor_original_centavos"],
                    "valor_baixado_centavos": b["valor_baixado_centavos"],
                    "diferenca_centavos": b["valor_original_centavos"] - b["valor_baixado_centavos"],
                    "data_baixa": (b["data_baixa"] or "")[:10] or None})
    return out


def _divergencias_de_valor(conn) -> list[dict]:
    """As medicoes cujas notas ligadas nao somam o valor dela. Em consorcio, pela escolha do Fechamento
    (`fechamento.notas_da_cota_em_consorcio`), sem somar a fatura do consorcio com as notas da empresa, que ja' estao
    dentro dela: as da empresa contra a cota (`na_cota`, com a tolerancia do arredondamento dela) e a fatura contra o
    valor cheio. Uma linha por medicao, a da empresa primeiro."""
    from app import fechamento      # import local: fechamento importa este modulo
    out = []
    with fechamento.base_da_cota_na_leitura(conn):
        for r in conn.execute("""
                SELECT m.id AS medicao_id, m.contrato_id, c.numero_instrumento, m.numero, m.tipo, m.competencia,
                       COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor_centavos,
                       -- o valor de hoje da nota, o que as contas usam (docs/adr/0005), nao o do dia do vinculo
                       SUM(CASE WHEN a.partilhada=1 THEN a.valor_alocado_centavos ELSE n.valor_centavos END) AS alocado_centavos
                FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                JOIN nf_alocacoes a ON a.medicao_id=m.id AND a.desfeita_em IS NULL JOIN notas_fiscais n ON n.id=a.nota_id
                GROUP BY m.id""").fetchall():
            valor = medicoes.valor_do_par(conn, r["medicao_id"], r["valor_centavos"])     # issue #589
            if valor is None:
                continue
            escolha = fechamento.notas_da_cota_em_consorcio(conn, r["medicao_id"])
            if escolha is None:
                if r["alocado_centavos"] != valor:
                    out.append({**dict(r), "valor_centavos": valor, "na_cota": False})
                continue
            contam, faturas = escolha
            if any(x["pela_baixa"] for x in contam):
                difere = fechamento.difere_da_cota(conn, r["medicao_id"], contam)
                if difere:
                    out.append({**dict(r), "valor_centavos": difere["cota_centavos"],
                                "alocado_centavos": difere["notas_centavos"], "na_cota": True})
                    continue
            else:
                faturas = contam
            cheio = sum(x["valor"] or 0 for x in faturas)
            if faturas and cheio != valor:
                out.append({**dict(r), "valor_centavos": valor, "alocado_centavos": cheio, "na_cota": False})
    return out


def _reconciliacao(conn, nfs_apos: int | None, desfeitas_apos: int | None, desfeitas_desde: str | None = None) -> dict:
    de_nfs = """
        FROM notas_fiscais n
        WHERE n.situacao='ativa'
          AND n.coligada IN (SELECT coligada_rm FROM entidades WHERE coligada_rm IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.nota_id=n.id AND a.desfeita_em IS NULL)"""
    nfs_sem_medicao, mais_nfs = _pagina(conn, f"SELECT n.* {de_nfs}", ("n.id",),
                                        None if nfs_apos is None else (nfs_apos,), PAGINA_NFS_SEM_MEDICAO)
    total_nfs = conn.execute(f"SELECT COUNT(*) {de_nfs}").fetchone()[0]
    medicoes_sem_nf = [dict(r) for r in conn.execute("""
        SELECT m.id AS medicao_id, m.contrato_id, c.numero_instrumento, c.orgao, m.numero, m.tipo,
               m.competencia, m.estado, COALESCE(m.valor_atestado_centavos, m.valor_protocolado_centavos) AS valor_centavos
        FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
        WHERE (m.estado IN ('nota_emitida','nf_emitida','recebida')
               OR EXISTS (SELECT 1 FROM nf_alocacoes d WHERE d.medicao_id=m.id AND d.desfeita_em IS NOT NULL))
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.medicao_id=m.id AND a.desfeita_em IS NULL)
        ORDER BY c.numero_instrumento, m.numero""")
        if not medicoes.absorvida(conn, r["medicao_id"])]     # issue #589: o absorvido nao tem nota propria
    divergencias = _divergencias_de_valor(conn)
    de_desfeitas = """
        FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
        JOIN medicoes m ON m.id=a.medicao_id JOIN contratos c ON c.id=m.contrato_id
        WHERE a.desfeita_em IS NOT NULL"""
    if desfeitas_desde is not None:
        # o dia vem validado (AAAA-MM-DD) e vira carimbo UTC: a f-string nao ve entrada do cliente
        de_desfeitas += f" AND a.desfeita_em >= '{tempo.inicio_do_dia_utc(datetime.date.fromisoformat(desfeitas_desde).isoformat())}'"
    cursor_desfeitas = None
    if desfeitas_apos is not None:
        cursor_desfeitas = conn.execute("SELECT desfeita_em, id FROM nf_alocacoes WHERE id=? AND desfeita_em IS NOT NULL",
                                        (desfeitas_apos,)).fetchone()
        if cursor_desfeitas is None:
            raise ValueError(f"Alocação desfeita {desfeitas_apos} não encontrada.")
    # o id da alocacao vai junto: e' o cursor da pagina seguinte e a chave da linha na tela
    desfeitas, mais_desfeitas = _pagina(conn, f"""
        SELECT a.id, a.medicao_id, a.desfeita_em, a.motivo_desfazer, n.numero, n.serie, n.coligada, c.numero_instrumento,
               m.numero AS numero_medicao, m.estado, m.contrato_id, m.tipo AS tipo_medicao {de_desfeitas}""", ("a.desfeita_em", "a.id"),
        cursor_desfeitas and tuple(cursor_desfeitas), PAGINA_DESFEITAS)
    total_desfeitas = conn.execute(f"SELECT COUNT(*) {de_desfeitas}").fetchone()[0]
    return {"nfs_sem_medicao": nfs_sem_medicao, "medicoes_sem_nf": medicoes_sem_nf,
            "divergencias": divergencias, "alocacoes_desfeitas": desfeitas,
            "recebidas_sem_baixa": _recebidas_sem_baixa(conn),
            "baixados_com_diferenca": _baixados_com_diferenca(conn),
            "totais": {"nfs_sem_medicao": total_nfs, "alocacoes_desfeitas": total_desfeitas},
            "ha_mais": {"nfs_sem_medicao": mais_nfs, "alocacoes_desfeitas": mais_desfeitas}}


def agendar(intervalo_seg: int = INTERVALO_SEG) -> threading.Thread | None:
    """Thread horaria (como o backup, processo unico hoje). Sem RM configurado, nada sobe."""
    cliente = rm.de_ambiente()
    ESTADO["configurado"] = cliente is not None
    if cliente is None:
        return None

    def loop():
        while True:
            try:
                conn = db.get_conn()
                try:
                    sincronizar(conn, cliente, "agendado")
                finally:
                    conn.close()
            except Exception:
                log.exception("rodada agendada do RM falhou fora da sincronizacao")
            time.sleep(intervalo_seg)

    t = threading.Thread(target=loop, name="rm-sync", daemon=True)
    t.start()
    return t

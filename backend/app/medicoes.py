"""Medicoes: 4 estados visiveis + excecoes, origem por dado, congelamento no protocolo.

Fase 2: transicoes manuais (importacao); fases 5-6 passam a mover nf_emitida/recebida
por deteccao. Regra de congelamento (spec §5): apos o 1o protocolo (marco externo),
o valor PROTOCOLADO nao muda mais; o ATESTADO segue editavel (glosa).
"""
import calendar
import datetime
import json
import logging
import re
import sqlite3
import unicodedata

from app import auditoria, checklist, db, nome_obra, tempo

log = logging.getLogger(__name__)

# Estado -> estados alcancaveis por mudar_estado. cancelada/desistida so de estados
# nao-finais.
# `protocolada` NAO aparece aqui de proposito: quem promove prevista -> protocolada e'
# registrar_protocolo, que no mesmo passo cria a linha em medicao_protocolos e liga
# `congelada`. Se mudar_estado tambem pudesse faze-lo, existiria medicao "protocolada"
# sem nenhum protocolo e com o valor protocolado ainda editavel -- a invariante de
# congelamento (spec §5) contornavel por uma rota so.
TRANSICOES = {
    "prevista": {"cancelada", "desistida"},
    # Issue #281: entra pela planilha/carta (medicao_planilhas.registrar); a saida a mao e' o cancelamento.
    "planilha_gerada": {"cancelada", "desistida"},
    # Issue #283: entra pelo envio da planilha/carta (medicao_planilhas.registrar_envio_externo); sai como a gerada.
    # Issue #284: com o boletim recebido, a medicao tambem pode ser encerrada a mao
    "planilha_enviada": {"cancelada", "desistida"},
    "boletim_recebido": {"cancelada", "desistida"},
    # Estados do espelho (spec 2026-09-21 §2). espelho_gerado -> espelho_enviado e' do SISTEMA
    # (marcar_espelho_enviado, no ato do envio); -> protocolada e' registrar_protocolo.
    # Issue #359: espelho_enviado -> espelho_gerado tambem e' do SISTEMA, na versao nova do espelho
    # (criar_para_espelho); nao se faz a mao.
    # Bloco 3: a nota (PDF lido ou RM) fecha `nota_emitida` (notas.fechar_se_completa, ou a
    # declaracao com justificativa); o protocolo continua sendo registrar_protocolo.
    "espelho_gerado": {"nota_emitida", "cancelada"},
    "espelho_enviado": {"nota_emitida", "cancelada"},
    # Issue #743: na obra sem o passo "Envio da nota", a nota emitida tambem vai a `recebida` (`alcancaveis`)
    "nota_emitida": {"cancelada"},
    # `nf_emitida` deixou de ser alvo: a NF entra pela nota (bloco 3), nao por botao. Fica
    # como ORIGEM ate' o remapeamento do legado zerar as linhas (app/legado.py).
    "protocolada": {"recebida", "cancelada", "desistida"},
    "nf_emitida": {"recebida", "cancelada", "desistida"},
    "recebida": set(),
    "cancelada": set(),
    "desistida": set(),
}
ESTADOS_ESPELHO = ("espelho_gerado", "espelho_enviado")
# Issue #561: a lista unica dos estados que contam no medido (pagina da obra, paineis.ESTADOS_VALIDOS) e no acumulado
# anterior do formulario da planilha/carta (medicao_planilhas.acumulado_anterior). Conta a partir do envio da
# planilha/carta ao orgao; prevista e planilha gerada (ainda nao enviada) ficam fora, cancelada e desistida tambem.
ESTADOS_NO_MEDIDO = ("planilha_enviada", "boletim_recebido", "espelho_gerado", "espelho_enviado", "nota_emitida",
                     "protocolada", "nf_emitida", "recebida")
PEDIDO_ENVIADO = "O pedido congelou no envio da planilha/carta: não muda à mão"
# Issue #281: estados em que o pedido (valor protocolado) e' o da planilha/carta e so' muda por revisao
ESTADOS_PLANILHA = ("planilha_gerada", "planilha_enviada", "boletim_recebido")
# Issue #284: a medicao que ja' existe antes do espelho; o espelho a leva a `espelho_gerado`. Nas sem boletim, so'
# com "seguir sem boletim" e justificativa (decisao do dono de 03/11/2026: prevista, planilha gerada ou enviada).
ESTADOS_ANTES_DO_ESPELHO = ("prevista", *ESTADOS_PLANILHA)
ESTADOS_SEM_BOLETIM = ("prevista", "planilha_gerada", "planilha_enviada")
PEDIDO_POR_REVISAO = "Para mudar o pedido, registre uma revisão da planilha/carta"
PEDIDO_DEPOIS_DO_BOLETIM = "O pedido não pode mais ser alterado depois do boletim do órgão"
APROVADO_PELO_BOLETIM = "O aprovado vem do boletim do órgão: para corrigir ou registrar glosa, registre um boletim novo"
# Gate Sol S4 (#281): os estados que recebem protocolo, por extenso. Estes vao a `protocolada` no mesmo passo...
ESTADOS_PROMOVIDOS_PELO_PROTOCOLO = ("prevista", "planilha_gerada", *ESTADOS_ESPELHO, "nota_emitida")
# ...e estes ja' foram protocolados: o protocolo seguinte (novo oficio) so' congela. Os demais sao recusados.
ESTADOS_DE_NOVO_PROTOCOLO = ("protocolada", "nf_emitida")
# B-12 (10/10/2026): mensagem ao usuario com o tipo e o estado por extenso, nunca o codigo ("(execucao)")
ROTULO_TIPO = {"execucao": "execução", "reajuste": "reajuste", "projeto": "projeto"}
ROTULO_ESTADO = {"prevista": "prevista", "planilha_gerada": "com planilha/carta gerada",
                 "planilha_enviada": "com planilha/carta enviada", "boletim_recebido": "com boletim recebido",
                 "espelho_gerado": "com espelho gerado", "espelho_enviado": "com espelho enviado",
                 "nota_emitida": "com nota emitida", "protocolada": "protocolada", "nf_emitida": "lançada no RM",
                 "recebida": "recebida", "cancelada": "cancelada", "desistida": "desistida"}


def estado_no_fluxo(conn, contrato_id: int, tipo: str, etapa: str) -> str:
    """O estado em que a TELA guarda a medicao numa etapa anterior a' nota (`GLOSSARY.md`, Em analise e Boletim), para
    quem a poe la' sem passar pela tela (a correcao de cadastro e a carga do historico, docs/adr/0006):
    - `em_analise`: a execucao e o projeto ficam com a planilha/carta enviada; o reajuste continua `prevista`, com o
      pedido congelado pelo marcador do envio (`planilha_enviada_em`, como `medicao_planilhas.congelar_reajuste_do_envio`);
    - `boletim_recebido`: `boletim_recebido`; o reajuste so' na obra com regra de espelho ativa, senao segue
      `prevista` com o aprovado gravado (a mesma decisao de `_gravar_boletim`)."""
    if tipo != "reajuste":
        return "planilha_enviada" if etapa == "em_analise" else "boletim_recebido"
    if etapa == "boletim_recebido" and conn.execute("SELECT 1 FROM espelho_regras WHERE contrato_id=? AND situacao='ativa'",
                                                    (contrato_id,)).fetchone():
        return "boletim_recebido"
    return "prevista"


class Mudou(ValueError):
    """O pedido partiu de uma pagina aberta antes: o que a pessoa lia ja' nao e' o que esta' gravado. A rota responde 409, a
    frase diz o que mudou e a tela se rele."""


def nome_medicao(numero, tipo: str) -> str:
    """"Medição 32 de execução" para mensagem de erro."""
    return f"Medição {numero} de {ROTULO_TIPO.get(tipo, tipo)}"


def rotulo_estado(estado: str) -> str:
    return ROTULO_ESTADO.get(estado, estado)
ESTADOS_ANTES_DO_PROTOCOLO = ("prevista", "espelho_gerado", "espelho_enviado", "nota_emitida")
NOTA_NAO_EMITIDA = "Nota fiscal ainda não emitida: protocolar agora pula o faturamento e a nota"

def conferir_sinal(tipo: str, centavos: int | None) -> None:
    """Issue #589 (decisao do dono de 08/11/2026): so' o pedido da medicao de reajuste aceita valor negativo
    (apostilamento ou previsao negativos); execucao e projeto recusam aqui e no banco (CHECK da migracao 078)."""
    if centavos is not None and centavos < 0 and tipo != "reajuste":
        raise ValueError(f"Medição de {ROTULO_TIPO.get(tipo, tipo)} não aceita valor negativo")


def reajuste_da_chave(conn, contrato_id: int, numero: int, competencia: str, tipo_principal: str | None = None):
    """Issue #959 (migracao 124): a medicao de reajuste de nº `numero` que acompanha a principal (`tipo_principal`;
    sem ele, a que esta' na `competencia` pedida; sem nenhuma nela, a execucao e, sem ela, o projeto) na
    `competencia`. O reajuste e' um por contrato, nº e competencia: com o Projeto e a Execucao em series de nº
    proprias, o reajuste nº 4 do Projeto de 03/2026 e o da Execucao de 11/2026 convivem. Na ordem:
    1. o reajuste do nº nessa competencia;
    2. o par de hoje da principal desse nº que o espelho ainda alcanca (antes dele ou nele), na competencia em que ela
       esta': trocar a competencia da planilha/carta ou do espelho e' correcao, e o reajuste vai junto (ou recusa,
       como antes);
    3. o reajuste do nº, ainda alcancavel, que nenhuma execucao ou projeto ativo de mesmo nº acompanha na competencia
       dele (o criado a mao numa competencia e corrigido depois). Mais de um desses: nenhum.
    O reajuste cancelado, desistido ou ja' alem do espelho de outra competencia nao e' este: nao segura o nº."""
    r = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo='reajuste' AND competencia=?",
                     (contrato_id, numero, competencia)).fetchone()
    if r is not None:
        return r
    if tipo_principal is None:
        # o reajuste que sai depois da principal dele (ela ja' protocolada ou recebida) e' o dela, e nao o da outra
        # medicao de mesmo nº em outro mes
        p = conn.execute("SELECT tipo FROM medicoes WHERE contrato_id=? AND numero=? AND tipo<>'reajuste' AND competencia=? "
                         "AND estado NOT IN ('cancelada', 'desistida') ORDER BY tipo LIMIT 1",
                         (contrato_id, numero, competencia)).fetchone()
        tipo_principal = p["tipo"] if p else None
    alcance = (*ESTADOS_ANTES_DO_ESPELHO, *ESTADOS_ESPELHO)
    marcas = ",".join("?" * len(alcance))
    for tipo in (tipo_principal,) if tipo_principal else ("execucao", "projeto"):
        p = conn.execute(f"SELECT competencia FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=? "
                         f"AND estado IN ({marcas})", (contrato_id, numero, tipo, *alcance)).fetchone()
        if p is not None:
            par = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo='reajuste' "
                               "AND competencia=? AND estado NOT IN ('cancelada', 'desistida')",
                               (contrato_id, numero, p["competencia"])).fetchone()
            if par is not None:
                return par
            break
    soltos = conn.execute(
        f"SELECT * FROM medicoes r WHERE r.contrato_id=? AND r.numero=? AND r.tipo='reajuste' AND r.estado IN ({marcas}) "
        "AND NOT EXISTS (SELECT 1 FROM medicoes p WHERE p.contrato_id=r.contrato_id AND p.numero=r.numero "
        "AND p.tipo<>'reajuste' AND p.competencia=r.competencia AND p.estado NOT IN ('cancelada', 'desistida'))",
        (contrato_id, numero, *alcance)).fetchall()
    return soltos[0] if len(soltos) == 1 else None


def criar(conn: sqlite3.Connection, usuario_id: int, dados: dict) -> int:
    reajuste = dados["tipo"] == "reajuste"
    duplicada = f"{nome_medicao(dados['numero'], dados['tipo'])} já existe neste contrato" + (
        f" na competência {dados['competencia'][5:7]}/{dados['competencia'][:4]}" if reajuste else "")
    with db.mutacao(conn):
        # issue #959: o reajuste e' um por nº e competencia; execucao e projeto, um por nº
        ja = conn.execute(
            "SELECT id FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=?"
            + (" AND competencia=?" if reajuste else ""),
            (dados["contrato_id"], dados["numero"], dados["tipo"], *((dados["competencia"],) if reajuste else ())
             )).fetchone()
        if ja:
            raise ValueError(duplicada)
        # O SELECT acima e' so cortesia (mensagem boa no caso comum). Quem de fato decide e'
        # o indice unico do schema (migracao 124): entre a leitura e o INSERT outra
        # requisicao pode inserir a mesma medicao. Sem este catch o perdedor da corrida
        # recebia sqlite3.IntegrityError crua dentro do handler -> 500 em vez de 422.
        # issue #276: a medicao de reajuste grava a data-base e o ciclo (e o pedido, quando veio); quem chama resolve
        # (`reajuste.base_e_ciclo_da_medicao`). Sem eles, nulos, como na carga do legado e no ledger.
        valor = dados.get("valor_centavos")
        conferir_sinal(dados["tipo"], valor)
        try:
            cur = conn.execute(
                "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, data_base_mes, ciclo, "
                "valor_protocolado_centavos, valor_protocolado_origem) VALUES (?,?,?,?,?,?,?,?)",
                (dados["contrato_id"], dados["numero"], dados["tipo"], dados["competencia"],
                 dados.get("data_base_mes"), dados.get("ciclo"), valor, None if valor is None else "manual"))
        except sqlite3.IntegrityError as e:
            # So a violacao de unicidade vira erro de dominio: FK/CHECK quebrados sao bug
            # nosso e devem continuar subindo como 500 (nao mentir dizendo "ja existe").
            if "UNIQUE" not in str(e).upper():
                raise
            raise ValueError(duplicada) from e
        mid = cur.lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.criar", "medicao", mid, None, dados)
    return mid

def detalhe(conn: sqlite3.Connection, medicao_id: int) -> dict | None:
    # Issue #559: notas, notas_faltam e pagamento_cota (e o resto) saem de um retrato so': a sincronizacao do RM pode
    # gravar uma baixa entre as consultas
    with db.leitura(conn):
        return _detalhe(conn, medicao_id)


def _detalhe(conn: sqlite3.Connection, medicao_id: int) -> dict | None:
    r = conn.execute(f"SELECT m.*, {SQL_APROVADO} AS aprovado_com_sinal_centavos FROM medicoes m WHERE m.id=?",
                     (medicao_id,)).fetchone()
    if r is None:
        return None
    d = dict(r)
    d["diferenca_centavos"] = diferenca(d)      # issue #284: aprovado do boletim menos o pedido
    d["diferenca_aceita"] = diferenca_aceita(conn, medicao_id)     # issue #288: a do boletim vigente, ou None
    from app import capa_smo        # import local: capa_smo importa avisos, que importa documentos e notas
    # issue #286: a capa do SMO do boletim vigente contra o cadastro (o que hoje e' aviso)
    d["capa_divergencias"] = [x["mensagem"] for x in capa_smo.divergencias(conn, medicao_id)]
    d["capa_outra_obra"] = capa_smo.do_boletim_de_outra_obra(conn, r)      # a frase, ou None
    # Issue #283: `protocolos` e' so' o da nota (o que conta como protocolo nas telas e nos marcos); o nº do SIGA da
    # planilha/carta (etapa 'planilha', migracao 054) vem a' parte
    d["protocolos"] = [dict(p) for p in conn.execute(
        "SELECT * FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' AND desfeita_em IS NULL ORDER BY id", (medicao_id,))]
    p = conn.execute("SELECT data, numero_processo FROM medicao_protocolos WHERE medicao_id=? AND etapa='planilha'",
                     (medicao_id,)).fetchone()
    d["planilha_siga"] = {"data": p["data"], "numero": p["numero_processo"]} if p else None
    from app import anexos_fora     # import local: anexos_fora importa este modulo
    # #955 (P32): a carta e a planilha anexadas depois, no passo "Planilha e carta" nao feito pelo sistema
    d["anexos_fora"] = anexos_fora.da_medicao(conn, medicao_id)
    d["passos_nao_feitos"] = anexos_fora.passos_nao_feitos(conn, d)
    d["pode_anexar_fora"] = 1 in d["passos_nao_feitos"]
    from app import espelho_fora    # import local: espelho_fora importa este modulo
    # issue #1029: o espelho feito fora do sistema registrado no passo Espelhos, ou None
    d["espelho_fora"] = espelho_fora.da_medicao(conn, medicao_id)
    # NFs do RM alocadas a esta medicao, com o recebido de cada uma (fase 5). Import local:
    # sincronizacao_rm importa este modulo.
    from app import sincronizacao_rm
    d["notas"] = sincronizacao_rm.notas_da_medicao(conn, medicao_id)
    # issue #755: as notas desta medicao que o RM deixou de devolver; ditas como excluidas, fora de todo total
    d["notas_excluidas_rm"] = sincronizacao_rm.notas_excluidas_da_medicao(conn, medicao_id)
    d["encerrada_por_zero"] = encerrada_por_zero(conn, d)
    d["pedido_da_planilha"] = pedido_da_planilha(conn, r)      # a tela nao oferece corrigir a' mao o que se recusa
    # Issue #514 (passo Pagamento): quantas notas da Lotufo esperadas ainda nao casaram (as saidas do espelho; sem
    # espelho, 1 enquanto nao houver nota). A cota so' se soma com todas casadas. Import local: notas importa este modulo.
    from app import notas as _notas
    d["notas_faltam"] = _notas.faltam(conn, medicao_id)
    # issue #996: as notas que esperam o "Validar" do passo Notas: o passo da vez continua o Notas e o envio trava
    # (segunda revisao): e as mensagens delas, as mesmas que o servidor confere no protocolo registrado a' mao e no
    # registro por fora (`protocolo.notas_a_validar`), para a tela medir a pendencia como o servidor
    from app import protocolo as _protocolo   # import local: protocolo importa este modulo
    d["notas_a_validar_mensagens"] = [x["mensagem"] for x in _protocolo.notas_a_validar(conn, [d])]
    d["notas_a_validar"] = len(d["notas_a_validar_mensagens"])
    # issue #914: em que revisao a cobranca esta' (nula na de protocolo unico), a mesma leitura das outras telas
    d["revisao"] = revisoes_do_protocolo(conn, medicao_id).get(medicao_id)
    # o resumo do passo Pagamento (a cota da Lotufo na medicao + a irma valida do par), pronto: a tela nao soma
    d["pagamento_cota"] = sincronizacao_rm.pagamento_cota(conn, medicao_id)
    # Documentos de faturamento do consorcio (NF/NFS-e/FATURA do SharePoint, migracao 017):
    # evidencia por medicao dos consorcios, que faturam fora do RM. So' leitura.
    # Bloco 2: documentos LOCAIS tambem (espelho gerado, evidencia do orgao) -- `arquivo` e
    # `tamanho` preenchidos; os do SharePoint continuam so' com `weblink`.
    d["documentos"] = [dict(x) for x in conn.execute(
        "SELECT id, tipo_doc, nome, numero_nf, consorciada, municipio, weblink, fonte, arquivo, tamanho, "
        "espelho_id FROM medicao_documentos WHERE medicao_id=? ORDER BY tipo_doc, id", (medicao_id,))]
    # Issue #359: o aprovado mudou depois do espelho vigente: a situacao (espelhos.TEXTO_AVISO) ou None (import
    # local: espelhos importa este modulo)
    from app import espelhos
    d["espelho_desatualizado"] = next((x["situacao"] for x in espelhos.desatualizadas(conn, medicao_id=medicao_id)),
                                      None)
    # a baixa da prevista (migracao 105): quem deu, pelo nome; `baixa_em` e `baixa_motivo` ja' vem da linha. A baixa so'
    # vale enquanto a medicao esta' prevista (`SQL_COM_BAIXA`): a que seguiu depois sai sem baixa, como as somas a contam
    # (o registro fica na auditoria, `medicao.baixa`)
    d["baixa_por_nome"] = None
    if not (d.get("estado") == "prevista" and d.get("baixa_em")):
        d["baixa_em"] = d["baixa_por"] = d["baixa_motivo"] = None
    if d.get("baixa_por") is not None:
        u = conn.execute("SELECT nome FROM usuarios WHERE id=?", (d["baixa_por"],)).fetchone()
        d["baixa_por_nome"] = u["nome"] if u else None
    return d

def _json_dict(texto) -> dict | None:
    """Gate Sol S1 (10/10/2026): linha antiga de auditoria pode ter JSON torto ou nao-dicionario; None = defeituosa."""
    try:
        d = json.loads(texto or "{}")
    except (ValueError, TypeError):
        return None
    return d if isinstance(d, dict) else None


LOTE_AUDITORIA = 500    # ids por consulta: abaixo do limite de parametros do SQLite


def _linhas_edicoes(conn: sqlite3.Connection, medicao_ids: list[int]) -> list:
    """Gate Sol S2 (10/10/2026): filtra no SQL, pelo indice ix_audit_log_entidade (migracao 036), em lotes."""
    linhas = []
    for i in range(0, len(medicao_ids), LOTE_AUDITORIA):
        lote = [str(x) for x in medicao_ids[i:i + LOTE_AUDITORIA]]
        linhas += conn.execute(
            "SELECT a.id, a.acao, a.entidade_id, a.antes, a.depois, a.criado_em, u.nome FROM audit_log a "
            "LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.entidade='medicao' "
            f"AND a.entidade_id IN ({','.join('?' * len(lote))}) "
            "AND a.acao IN ('medicao.valor_protocolado', 'medicao.estado', 'medicao.sem_boletim', "
            "'medicao.protocolo_desfeito')", lote).fetchall()
    return sorted(linhas, key=lambda r: r["id"])


def _data_br(iso: str) -> str:
    try:
        return datetime.date.fromisoformat(iso).strftime("%d/%m/%Y")
    except (TypeError, ValueError):
        return str(iso)


def _eventos_atesto(conn: sqlite3.Connection, ids: list[int], out: dict[int, list[dict]]) -> None:
    """Issue #61: a linha do tempo do atesto vem dos eventos (medicao_atestos, append-only), um por mudanca de
    valor ou de dia (as duas no mesmo evento dao duas linhas). Evento que nao muda nenhum dos dois (carga da
    auditoria antiga) nao vira linha."""
    from app.dinheiro import format_brl
    linhas = []
    for i in range(0, len(ids), LOTE_AUDITORIA):
        lote = ids[i:i + LOTE_AUDITORIA]
        linhas += conn.execute(
            # e.*: o meio, o nº e o arquivo do boletim (042) nao existem no banco "so' ate' a 039" dos testes da migracao
            "SELECT e.*, u.nome FROM medicao_atestos e LEFT JOIN usuarios u ON u.id=e.usuario_id "
            f"WHERE e.medicao_id IN ({','.join('?' * len(lote))})", lote).fetchall()
    anterior: dict[int, tuple] = {}
    corrigidos = pedidos_corrigidos(conn, ids)
    for r in sorted(linhas, key=lambda r: r["id"]):
        mid = r["medicao_id"]
        valor_ant, dia_ant, origem_ant = anterior.get(mid, (None, None, None))
        # Evento sem dia (carga da auditoria antiga) nao apaga o dia que ja' valia
        dia = r["atestado_em"] if r["atestado_em"] is not None else dia_ant
        anterior[mid] = (r["valor_centavos"], dia, r["origem"])
        if "arquivo" in r.keys() and r["arquivo"] is not None:
            # issue #290: o boletim do orgao registrado com o documento (o criterio de `tem_boletim`; o evento da carga
            # do historico, sem PDF, segue como "Atestado alterado") e' uma linha so', com o aprovado, o pedido e a
            # diferenca, e o id para a tela ligar o PDF. A data do evento e' a do boletim (como a assinatura usa a dela):
            # registrado depois da assinatura ou do protocolo, ele nao pode aparecer depois deles (revisor, rodada 1)
            texto = _texto_boletim(r, dia, corrigidos.get(mid, []))
            out[mid].append({"data": dia or r["criado_em"], "boletim_id": r["id"],
                             "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})
            continue
        textos = []
        if valor_ant != r["valor_centavos"]:
            textos.append(f"Atestado definido em {format_brl(r['valor_centavos'])}" if valor_ant is None
                          else f"Atestado alterado de {format_brl(valor_ant)} para {format_brl(r['valor_centavos'])}")
        # O dia que chega junto com o primeiro valor ja' aparece como "Atestada pelo órgão" (linha do tempo da
        # tela); dia posto depois, num atesto que nao tinha, ganha linha propria com autor (gate Sol S1)
        if dia_ant is not None and dia != dia_ant:
            textos.append(f"Data do atesto alterada de {_data_br(dia_ant)} para {_data_br(dia)}")
        elif dia_ant is None and dia is not None and valor_ant is not None:
            textos.append(f"Data do atesto definida em {_data_br(dia)}")
        # So' a origem mudou (ex.: o detectado salvo pela pessoa): e' a confirmacao, com autor (revisor R4).
        # Origem desconhecida (carga da auditoria antiga) nao conta como mudanca.
        if not textos and origem_ant is not None and r["origem"] is not None and r["origem"] != origem_ant:
            textos.append(f"Atestado confirmado em {format_brl(r['valor_centavos'])}")
        for texto in textos:
            out[mid].append({"data": r["criado_em"],
                             "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})


_MEIO_BOLETIM = {"smo": "SMO", "oficio": "ofício", "email": "e-mail", "carimbo": "carimbo", "ci": "CI", "outro": "outro"}


def pedidos_corrigidos(conn: sqlite3.Connection, ids: list[int]) -> dict[int, list[tuple]]:
    """Issue #863: as correcoes do pedido pela correcao de cadastro (`corrigir_pedido`), por medicao e em ordem, como
    (pedido de antes, pedido de depois, quando). O evento de atesto guarda o pedido de quando o boletim entrou (070) e nao se
    altera (trigger da 039): a leitura troca o pedido gravado errado pelo corrigido, sem marca na tela."""
    out: dict[int, list[tuple]] = {}
    for i in range(0, len(ids), LOTE_AUDITORIA):
        lote = [str(x) for x in ids[i:i + LOTE_AUDITORIA]]
        for r in conn.execute(
                "SELECT entidade_id, json_extract(depois, '$.pedido_antes_centavos') AS antes, "
                "json_extract(depois, '$.pedido_depois_centavos') AS depois, criado_em FROM audit_log "
                "WHERE entidade='medicao' AND acao='medicao.correcao_cadastro' "
                f"AND entidade_id IN ({','.join('?' * len(lote))}) "
                "AND json_extract(depois, '$.operacao')='corrigir_pedido' ORDER BY id", lote):
            out.setdefault(int(r["entidade_id"]), []).append((r["antes"], r["depois"], r["criado_em"]))
    return out


def pedido_como_corrigido(pedido: int | None, correcoes: list[tuple], registrado_em: str | None = None) -> int | None:
    """O pedido de um registro antigo depois das correcoes de `pedidos_corrigidos` que o alcancam: as feitas depois do
    registro (`registrado_em`, o `criado_em` dele) que partem do pedido que ele guardou."""
    for antes, depois, quando in correcoes:
        if registrado_em is not None and quando < registrado_em:
            continue
        if pedido is not None and pedido == antes:
            pedido = depois
    return pedido


def _texto_boletim(r, dia: str | None, correcoes: list[tuple] = ()) -> str:
    """"Boletim nº X (SMO) de 10/08/2026: aprovado R$ A, pedido R$ P, diferença R$ D". O pedido e' o congelado no
    evento (070); sem ele (boletim sem pedido, ou anterior a 070) nao ha' pedido nem diferenca (gate Sol, rodada 1).
    O pedido que a correcao de cadastro corrigiu depois sai corrigido (issue #863)."""
    from app.dinheiro import format_brl
    texto = "Boletim" + (f" nº {r['numero_orgao']}" if r["numero_orgao"] else "")
    texto += f" ({_MEIO_BOLETIM.get(r['meio'], r['meio'])})" if r["meio"] else ""
    texto += f" de {_data_br(dia)}" if dia else ""
    texto += f": aprovado {format_brl(r['valor_centavos'])}"
    pedido = pedido_como_corrigido(r["pedido_centavos"] if "pedido_centavos" in r.keys() else None, correcoes,
                                   r["criado_em"] if "criado_em" in r.keys() else None)
    if pedido is not None:
        texto += f", pedido {format_brl(pedido)}, diferença {format_brl(r['valor_centavos'] - pedido)}"
    return texto


def _eventos_assinatura(conn: sqlite3.Connection, ids: list[int], out: dict[int, list[dict]]) -> None:
    """Issue #287: a assinatura no DocuSign e' evento (medicao_assinaturas, append-only), uma linha por registro.
    Issue #627: a que nasceu do envio dos documentos assinados ao orgao (pelo sistema ou por fora) diz isso, e a que
    guarda o PDF leva o id para a tela ligar o arquivo."""
    for i in range(0, len(ids), LOTE_AUDITORIA):
        lote = ids[i:i + LOTE_AUDITORIA]
        # "reenviados" conta os envios da PROPRIA medicao do evento (revisao da PR #635): a execucao enviada sem o PDF
        # do reajuste e reenviada com ele da' ao reajuste o primeiro envio, nao um reenvio
        ja_enviada: set[int] = set()
        for r in conn.execute(
                "SELECT e.id, e.medicao_id, e.envelope, e.assinado_em, e.criado_em, e.arquivo, e.envio_origem, "
                "a.motivo, v.enviado_em, u.nome FROM medicao_assinaturas e "
                "LEFT JOIN medicao_assinados_envios a ON a.id=e.assinados_envio_id "
                "LEFT JOIN envios v ON v.id=e.envio_id "
                "LEFT JOIN usuarios u ON u.id=e.usuario_id "
                f"WHERE e.medicao_id IN ({','.join('?' * len(lote))}) ORDER BY e.id", lote):
            pdf = " (PDF)" if r["arquivo"] else ""
            if r["envio_origem"]:
                reenvio = r["medicao_id"] in ja_enviada
                ja_enviada.add(r["medicao_id"])
                # pelo sistema, o dia do e-mail (em Cuiaba); por fora, a data informada (code-review)
                dia = r["assinado_em"]
                if r["enviado_em"]:
                    dia = tempo.para_local(datetime.datetime.fromisoformat(r["enviado_em"])).date().isoformat()
                texto = (f"Documentos assinados {'reenviados' if reenvio else 'enviados'} em "
                         f"{_data_br(dia)}{pdf}")
                if reenvio and r["motivo"]:
                    texto += f" (motivo: {r['motivo']})"
                if r["envio_origem"] == "externo":
                    texto += ", registrado por fora"
            else:
                texto = f"Boletim assinado no DocuSign em {_data_br(r['assinado_em'])}"
                if r["envelope"]:
                    texto += f" (envelope {r['envelope']})"
                texto += pdf
            # a data do evento e' a da assinatura (como o atesto), nao a do registro: registrada depois do protocolo,
            # ela nao pode aparecer depois dele
            evento = {"data": r["assinado_em"],
                      "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"}
            if r["arquivo"]:
                evento["assinatura_id"] = r["id"]
            out[r["medicao_id"]].append(evento)


_ENVELOPE_DOCUSIGN = re.compile(r"DOCUSIGN\s+ENVELOPE\s+ID\s*:?\s*([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-"
                                r"[0-9A-F]{12})", re.IGNORECASE)


def envelope_do_pdf(pdf: bytes) -> str | None:
    """Issue #627: o "Docusign Envelope ID: <id>" que o DocuSign carimba nas paginas do PDF assinado (o mesmo carimbo
    que `assinatura.conferir` le), pelo texto das primeiras paginas. PDF sem texto ou que o leitor recusa: None."""
    from app import leitura_pdf
    try:
        paginas = leitura_pdf.primeiras_paginas_com_limite(pdf)
    except Exception:
        return None
    for texto in paginas:
        achado = _ENVELOPE_DOCUSIGN.search(texto or "")
        if achado:
            return achado.group(1).upper()
    return None


def arquivo_assinatura(conn: sqlite3.Connection, medicao_id: int, assinatura_id: int):
    return conn.execute("SELECT e.arquivo, m.numero FROM medicao_assinaturas e JOIN medicoes m ON m.id=e.medicao_id "
                        "WHERE e.id=? AND e.medicao_id=?", (assinatura_id, medicao_id)).fetchone()


def conferir_data_assinatura(conn: sqlite3.Connection, medicao_id: int, assinado_em: str) -> datetime.date:
    """A data da assinatura: valida, nao futura, com o boletim do orgao registrado e nao anterior ao primeiro boletim
    (#290). Tambem e' a recusa do envio dos documentos assinados (#627)."""
    try:
        data = datetime.date.fromisoformat(assinado_em)
    except (TypeError, ValueError):
        raise ValueError("Data da assinatura inválida")
    if data > tempo.hoje_local():
        raise ValueError("A data da assinatura não pode ser futura")
    if conn.execute("SELECT 1 FROM medicoes WHERE id=?", (medicao_id,)).fetchone() is None:
        raise ValueError("Medição não encontrada")
    # Issue #290 (gate Sol, rodada 1): a assinatura e' a do boletim do orgao (spec §2.1, passo 4): sem boletim
    # registrado nao ha' o que assinar, e ela nao vem antes do primeiro boletim
    if not tem_boletim(conn, medicao_id):
        raise ValueError("Registre o boletim do órgão antes da assinatura")
    primeiro = conn.execute("SELECT MIN(atestado_em) FROM medicao_atestos WHERE medicao_id=? AND arquivo IS NOT NULL",
                            (medicao_id,)).fetchone()[0]
    if primeiro and data.isoformat() < primeiro:
        raise ValueError(f"A data da assinatura não pode ser anterior à do boletim ({_data_br(primeiro)})")
    return data


def gravar_assinatura(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, assinado_em: str,
                      envelope: str | None, arquivo: str | None = None, sha256: str | None = None,
                      envio_id: int | None = None, envio_origem: str | None = None,
                      assinados_envio_id: int | None = None) -> int:
    """O INSERT do evento e a auditoria, dentro da transacao de quem chama (ja' conferido)."""
    cur = conn.execute(
        "INSERT INTO medicao_assinaturas (medicao_id, envelope, assinado_em, origem, usuario_id, arquivo, sha256, "
        "envio_id, envio_origem, assinados_envio_id) VALUES (?,?,?,'manual',?,?,?,?,?,?)",
        (medicao_id, envelope, assinado_em, usuario_id, arquivo, sha256, envio_id, envio_origem, assinados_envio_id))
    depois = {"assinado_em": assinado_em, "envelope": envelope}
    if arquivo:
        depois |= {"arquivo": arquivo, "sha256": sha256}
    if envio_origem:
        depois |= {"envio_origem": envio_origem, "envio_id": envio_id, "assinados_envio_id": assinados_envio_id}
    auditoria.registrar(conn, usuario_id, "medicao.assinatura", "medicao", medicao_id, None, depois)
    return cur.lastrowid


def registrar_assinatura(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, assinado_em: str,
                         envelope: str | None, arquivo: str | None = None, sha256: str | None = None) -> int:
    """Issue #287: registra que o boletim foi assinado no DocuSign (data e nome do envelope do e-mail de
    conclusao). Evento informativo, sem estado e sem aviso; correcao e' um registro novo. Issue #627: o PDF assinado
    vai junto, opcional (`arquivo` e `sha256` ja' gravados pela rota)."""
    envelope = (envelope or "").strip() or None
    with db.mutacao(conn):
        data = conferir_data_assinatura(conn, medicao_id, assinado_em)
        if conn.execute("SELECT 1 FROM medicao_assinaturas WHERE medicao_id=? AND assinado_em=? AND envelope IS ? "
                        "AND envio_origem IS NULL AND sha256 IS ?",
                        (medicao_id, data.isoformat(), envelope, sha256)).fetchone():
            raise ValueError("Esta assinatura já está registrada")     # duplo clique: o registro não se apaga depois
        return gravar_assinatura(conn, usuario_id, medicao_id, data.isoformat(), envelope, arquivo, sha256)


# --- issue #284: boletim do orgao (spec 2026-10-20 §2.1, passo 3; D4) -----------------------------------------
MEIOS_BOLETIM = ("smo", "oficio", "email", "carimbo", "ci", "outro")     # o CHECK de medicao_atestos.meio (042)
# Issue #753 (decisao do dono de 16/11/2026, #297; docs/adr/0013): na MT-PAR a empresa preenche o boletim no modelo
# do orgao e o fiscal assina; a planilha/carta nao vai ao orgao. A medicao tem o passo do boletim ("Análise do órgão")
# sem o envio da planilha/carta, o boletim entra tambem na planilha/carta so' gerada, e o PDF e' lido por
# `leitura_boletim_mtpar`.
FAMILIAS_PASSO_BOLETIM = ("mtpar",)
PASSO_BOLETIM = 2
# a medicao que passou do passo do boletim sem ele e ainda nao foi recebida: a pendencia "boletim não anexado"
ESTADOS_DEPOIS_DO_BOLETIM = ("espelho_gerado", "espelho_enviado", "nota_emitida", "protocolada", "nf_emitida")


def familia_do_contrato(conn, contrato_id: int) -> str | None:
    r = conn.execute("SELECT o.familia FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                     (contrato_id,)).fetchone()
    return r["familia"] if r else None


def modelo_do_boletim(conn, contrato_id: int) -> str | None:
    """"mtpar" na obra cujo boletim e' o do modelo da MT-PAR (lido por `leitura_boletim_mtpar`); None nas outras (a
    capa do SMO, `leitura_smo`)."""
    return "mtpar" if familia_do_contrato(conn, contrato_id) in FAMILIAS_PASSO_BOLETIM else None


def desconta_na_nota(m) -> bool:
    """O reajuste de pedido negativo nao tem nota nem boletim proprios: o espelho o abate na nota da medicao (#589)."""
    return m["tipo"] == "reajuste" and (m["valor_protocolado_centavos"] or 0) < 0


REAJUSTE_NEGATIVO_SEM_BOLETIM = ("Reajuste negativo não recebe boletim, porque é descontado na nota da medição. Gere o "
                                 "espelho com a medição e o reajuste juntos, sem o boletim dele")
# o pedido foi positivo (indice provisorio) e o orgao aprovou negativo
APROVADO_NEGATIVO_SEM_BOLETIM = ("Reajuste aprovado com valor negativo não vira boletim, porque é descontado na nota da "
                                 "medição. Gere o espelho com a medição e o reajuste juntos, digitando o reajuste com o "
                                 "sinal de menos")


def conferir_sinal_do_aprovado(tipo: str, centavos: int) -> None:
    """O valor digitado com menos nao e' erro de formato: a recusa diz o que fazer com ele."""
    if centavos < 0:
        raise ValueError(APROVADO_NEGATIVO_SEM_BOLETIM if tipo == "reajuste" else "O aprovado não aceita valor negativo")


def boletim_pendente(conn, m, passos) -> bool:
    """Issue #753: a medicao que tem o passo do boletim sem a planilha/carta enviada (MT-PAR), seguiu sem o boletim e
    ainda espera a nota, o envio ou o pagamento. O passo nao trava; a pagina da medicao diz a pendencia. O reajuste
    negativo nao recebe boletim, e por isso nao tem pendencia dele; nem o que o espelho ja' descontou na nota."""
    return (PASSO_BOLETIM in passos and 1 not in passos and m["estado"] in ESTADOS_DEPOIS_DO_BOLETIM
            and not desconta_na_nota(m) and modelo_do_boletim(conn, m["contrato_id"]) is not None and not tem_boletim(conn, m["id"])
            and not (m["tipo"] == "reajuste" and absorvida(conn, m["id"])))


def diferenca(m) -> int | None:
    """Aprovado menos pedido; sem um dos dois, nao ha' diferenca."""
    if m["valor_atestado_centavos"] is None or m["valor_protocolado_centavos"] is None:
        return None
    return m["valor_atestado_centavos"] - m["valor_protocolado_centavos"]


def tem_boletim(conn, medicao_id: int) -> bool:
    """O boletim do orgao registrado com o documento (o atesto digitado a mao, sem PDF, nao conta)."""
    return conn.execute("SELECT 1 FROM medicao_atestos WHERE medicao_id=? AND arquivo IS NOT NULL LIMIT 1",
                        (medicao_id,)).fetchone() is not None


def inicio_do_periodo(m) -> tuple[str, str]:
    """(dia ISO, frase) do comeco do que a medicao mede: a nota e a carta dela nao saem antes. A
    planilha/carta e o boletim de antes dele so' avisam na tela (docs/adr/0002): o registro errado se refaz.
    O periodo quebrado comeca antes do mes da competencia; vale o que vem primeiro."""
    return min(d[:10] for d in (m["periodo_inicio"], f"{m['competencia']}-01") if d), "ao início do período da medição"


def aviso_antes_do_periodo(m, dia: str | None, rotulo: str) -> str | None:
    """A frase da data de antes do periodo, para o relatorio da carga e da correcao (quem chama decide se avisa ou recusa);
    None quando a data esta' certa ou nao veio."""
    try:
        if dia is not None:
            tempo.conferir_data_digitada(datetime.date.fromisoformat(dia), rotulo, desde=inicio_do_periodo(m))
    except ValueError as e:
        return str(e)
    return None


def primeiro_envio_da_nota(conn, m) -> tuple[str, str]:
    """(dia ISO, frase): antes dele a nota da medicao nao podia ter saido. E' a emissao mais antiga entre TODAS as notas
    que a medicao ja' teve, a cancelada e a desligada inclusive (o envio verdadeiro pode ter sido o da nota depois
    refeita). Conta do inicio do periodo sem nota nenhuma, com emissao digitada (o dia errado nela barraria o envio
    verdadeiro) e em consorcio: o orgao recebe e paga a fatura dele, e a nota da empresa pode sair depois (docs/adr/0006)."""
    emissao, digitada = conn.execute("SELECT MIN(n.emissao), MAX(n.leitura='manual') FROM nf_alocacoes a "
                                     "JOIN notas_fiscais n ON n.id=a.nota_id WHERE a.medicao_id=?", (m["id"],)).fetchone()
    if not emissao or digitada or notas_que_o_orgao_paga(conn, m)[0]:
        return inicio_do_periodo(m)
    return emissao, "à emissão da nota"


def conferir_boletim(conn: sqlite3.Connection, medicao_id: int, dados: dict):
    """Recusas do boletim (ValueError), sem gravar nada: a rota chama ANTES de gravar o PDF, e `registrar_boletim`
    de novo dentro da transacao. Devolve a medicao e o dia do boletim."""
    try:
        dia = datetime.date.fromisoformat(dados["data"])
    except (TypeError, ValueError):
        raise ValueError("Data do boletim inválida")
    tempo.conferir_data_digitada(dia, "A data do boletim")
    if (dados.get("meio") or None) not in (None, *MEIOS_BOLETIM):
        raise ValueError("Meio do boletim inválido")
    if not (dados.get("numero_orgao") or "").strip():
        raise ValueError("Informe o nº do boletim no órgão (processo ou SMO)")    # issue: "valor aprovado, data e nº"
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        raise ValueError("Medição não encontrada")
    if m["estado"] in ("cancelada", "desistida"):
        raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: "
                         "não recebe boletim")
    if desconta_na_nota(m):
        # o aprovado do boletim nao tem sinal: registrado, o desconto viraria cobranca
        raise ValueError(REAJUSTE_NEGATIVO_SEM_BOLETIM)
    if m["estado"] == "planilha_gerada" and modelo_do_boletim(conn, m["contrato_id"]) is None:
        # spec §2.1: o boletim vem depois do envio da planilha/carta (pelo sistema ou registrado por fora). Na MT-PAR
        # nao ha' esse envio (#753): o boletim entra na planilha/carta so' gerada
        raise ValueError("Registre o envio da planilha/carta antes do boletim do órgão")
    if m["estado"] == "planilha_enviada":
        # revisor (rodada 4): depois do boletim a revisao nao se envia nem se registra mais, e o espelho espera a
        # revisao registrada ser enviada (conferir_espelho_da_planilha): a medicao ficaria presa em boletim_recebido
        from app import planilha_envio      # import local: planilha_envio importa este modulo
        vigente = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=?",
                               (medicao_id,)).fetchone()[0] or 0
        if vigente > planilha_envio._ultima_enviada(conn, dict(m)):
            raise ValueError("A planilha/carta tem revisão registrada e não enviada: envie ao protocolo (ou registre o "
                             "envio por fora) antes do boletim do órgão. Se ela foi registrada por engano, volte à versão "
                             "enviada no passo Planilha e carta")
    return m, dia


def registrar_boletim(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, dados: dict, anexo: dict) -> dict:
    """O boletim do orgao e' um evento de atesto (medicao_atestos, append-only) com o meio, o nº no orgao e o PDF;
    o aprovado vigente (`valor_atestado_centavos`) e' o do ultimo evento. Na planilha/carta enviada a medicao vai a
    `boletim_recebido`; nos estados seguintes e' glosa (evento novo, estado igual). A prevista vai a
    `boletim_recebido` na obra que gera espelho (o passo seguinte); na do fluxo antigo guarda o evento e fica
    prevista, porque o protocolo nao recebe `boletim_recebido`. Na MT-PAR (#753) a planilha/carta so' gerada tambem
    vai a `boletim_recebido`. O pedido nao muda.
    Issue #625: com a capa do SMO aprovada, o mesmo boletim vai tambem ao par (execucao <-> reajuste de mesmo nº e
    competencia), na mesma transacao, com o valor dele lido da capa (`par` na resposta). `outra_obra`: a frase de quando
    a capa e' de outro contrato, para a confirmacao."""
    meio = dados.get("meio") or None
    numero = (dados.get("numero_orgao") or "").strip() or None
    observacao = (dados.get("observacao") or "").strip() or None
    valor = dados["valor_centavos"]
    with db.mutacao(conn):
        m, dia = conferir_boletim(conn, medicao_id, dados)
        # issue #290 (gate Sol, rodada 1): `aceito` so' quando o PDF enviado e os tres campos sao exatamente os de uma
        # leitura da capa que o proprio servidor fez para esta medicao; o resto e' `manual`. O cliente nao decide.
        origem = "aceito" if conn.execute(
            "SELECT 1 FROM medicao_boletim_leituras WHERE medicao_id=? AND sha256=? AND numero_orgao IS ? AND data=? "
            "AND valor_centavos=? LIMIT 1", (medicao_id, anexo["sha256"], numero, dia.isoformat(), valor)).fetchone() \
            else "manual"
        if _boletim_repetido(conn, medicao_id, valor, dia, anexo["sha256"], numero, meio, observacao):
            raise ValueError("Este boletim já está registrado")
        aid, novo = _gravar_boletim(conn, usuario_id, m, dia, valor, origem, meio, numero, observacao, anexo)
        par = _registrar_no_par(conn, usuario_id, m, dia, dados, meio, numero, observacao, anexo)
        pedido = m["valor_protocolado_centavos"]
        # issue #1108: aprovada com R$ 0,00 (ela e o par), nao ha' espelho nem nota: a medicao se encerra aqui
        if medicao_id in encerrar_aprovadas_zero(conn, usuario_id, medicao_id, dia.isoformat()):
            novo = "recebida"
        from app import capa_smo        # import local: capa_smo importa avisos, que importa documentos e notas
        outra_obra = capa_smo.outra_obra(conn, m["contrato_id"], anexo.get("contrato_da_capa"), capa_smo.DESTE_BOLETIM,
                                         bool(anexo.get("contrato_por_ocr")))
    return {"id": aid, "estado": novo, "pedido_centavos": pedido, "aprovado_centavos": valor,
            "diferenca_centavos": None if pedido is None else valor - pedido, "par": par, "outra_obra": outra_obra}


def _boletim_repetido(conn, medicao_id: int, valor: int, dia, sha256: str, numero, meio, observacao) -> bool:
    """Repeticao (clique duplo, pedido atrasado) e' o mesmo boletim de QUALQUER evento ja' gravado, com o mesmo
    documento, valor, dia, nº, meio e observacao (gate Sol): a repeticao atrasada de A depois da correcao B nao
    volta o valor; corrigir so' o nº, o meio ou a observacao e' um evento novo. O evento nao se apaga depois."""
    return conn.execute("SELECT 1 FROM medicao_atestos WHERE medicao_id=? AND valor_centavos=? AND atestado_em=? "
                        "AND sha256=? AND numero_orgao IS ? AND meio IS ? AND observacao IS ? LIMIT 1",
                        (medicao_id, valor, dia.isoformat(), sha256, numero, meio, observacao)).fetchone() is not None


def _gravar_boletim(conn, usuario_id: int, m, dia, valor: int, origem: str, meio, numero, observacao, anexo: dict,
                    par_de: int | None = None) -> tuple[int, str]:
    """O evento de atesto, o estado, a capa e a auditoria de uma medicao, dentro da transacao do registro. Devolve o
    id do evento e o estado novo."""
    atual = m["estado"]
    regra_ativa = conn.execute("SELECT 1 FROM espelho_regras WHERE contrato_id=? AND situacao='ativa'",
                               (m["contrato_id"],)).fetchone() is not None
    # #753: na MT-PAR a planilha/carta so' gerada tambem vai a `boletim_recebido` (nao ha' envio ao orgao antes dele)
    gerada_sem_envio = atual == "planilha_gerada" and modelo_do_boletim(conn, m["contrato_id"]) is not None
    novo = ("boletim_recebido" if atual == "planilha_enviada" or (atual == "prevista" and regra_ativa)
            or gerada_sem_envio else atual)
    # issue #1108: a encerrada por aprovado zero que recebe boletim com valor volta a esperar o espelho
    reaberta = valor != 0 and encerrada_por_zero(conn, m)
    if reaberta:
        novo = "boletim_recebido"
    cur = conn.execute(
        "UPDATE medicoes SET valor_atestado_centavos=?, valor_atestado_origem=?, atestado_em=?, estado=?"
        + (", recebida_em=NULL" if reaberta else "") + " WHERE id=? AND estado=?",
        (valor, origem, dia.isoformat(), novo, m["id"], atual))
    db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
    aid = conn.execute(
        "INSERT INTO medicao_atestos (medicao_id, valor_centavos, origem, atestado_em, usuario_id, meio, "
        "numero_orgao, arquivo, sha256, observacao, pedido_centavos) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (m["id"], valor, origem, dia.isoformat(), usuario_id, meio, numero, anexo["arquivo"], anexo["sha256"],
         observacao, m["valor_protocolado_centavos"])).lastrowid
    from app import capa_smo    # issue #286: a capa do SMO lida do PDF, para a conferencia contra o cadastro
    if not anexo.get("contrato_da_capa"):       # a de outra obra nao se compara com este cadastro
        capa_smo.gravar(conn, aid, m["id"], anexo.get("capa"))
    antes = {"estado": atual, "valor_atestado_centavos": m["valor_atestado_centavos"],
             "valor_atestado_origem": m["valor_atestado_origem"], "atestado_em": m["atestado_em"]}
    if reaberta:
        antes["recebida_em"] = m["recebida_em"]
    boletim = {"atesto_id": aid, "meio": meio, "numero_orgao": numero, "sha256": anexo["sha256"],
               "observacao": observacao, "pedido_centavos": m["valor_protocolado_centavos"]}
    if par_de is not None:
        boletim["par_de_medicao_id"] = par_de       # issue #625: veio do registro na outra medicao do par
    if anexo.get("leituras"):
        # issue #753: as duas leituras do valor que o servidor fez do PDF e, quando o valor registrado nao e' o de uma
        # delas, a diferenca (registrado menos lido, em centavos): o registro nao trava, a auditoria guarda
        boletim["leituras"] = anexo["leituras"]
        difere = {k: valor - lido for k, lido in anexo["leituras"].items() if lido is not None and lido != valor}
        if difere:
            boletim["diferenca_das_leituras"] = difere
    if anexo.get("contrato_nao_conferido"):
        boletim["contrato_nao_conferido"] = anexo["contrato_nao_conferido"]     # #753: a obra ficou por conferir
    if anexo.get("contrato_da_capa"):
        boletim["contrato_da_capa"] = anexo["contrato_da_capa"]     # a capa do SMO e' de outra obra (a pagina diz)
        if anexo.get("contrato_por_ocr"):
            boletim["contrato_por_ocr"] = True
    auditoria.registrar(conn, usuario_id, "medicao.valor_atestado", "medicao", m["id"], antes, {
        "estado": novo, "valor_atestado_centavos": valor, "valor_atestado_origem": origem,
        "atestado_em": dia.isoformat(), "boletim": boletim})
    return aid, novo


def outra_metade(conn, m):
    """A outra metade do envio da nota de `m` (mesmo contrato, nº e competencia, fora as canceladas e desistidas), ou
    None. Decisao do dono de 09/12/2026 (substitui o P01 da #951 a partir do espelho): o reajuste forma par com a
    medicao principal, a de execucao quando existe; sem ela, a de projeto. Com execucao de mesmo nº e competencia, o
    projeto fica sozinho (`medicao_planilhas.execucao_do_mesmo_numero`). No par com o projeto, o reajuste previsto sem
    pedido (o criado com as planilhas antigas e nunca espelhado) nao e' metade: nao segura o envio do projeto. Com a
    execucao, ele continua sendo a metade dela. A execucao prevista com baixa nao mediu no mes, nunca tera' nota e nao tem
    par (como no espelho, `espelhos._reajuste_e_da_execucao`): o reajuste fica com o projeto."""
    if m["tipo"] == "execucao" and m["estado"] == "prevista" and m["id"] in ids_com_baixa(conn):
        return None

    def ativa(tipo):
        return conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=? AND competencia=? "
                            f"AND estado NOT IN ('cancelada', 'desistida') AND NOT (tipo='execucao' AND {SQL_COM_BAIXA})",
                            (m["contrato_id"], m["numero"], tipo, m["competencia"])).fetchone()

    def previsto_sem_pedido(r):
        return r["estado"] == "prevista" and r["valor_protocolado_centavos"] is None
    if m["tipo"] == "reajuste":
        return ativa("execucao") or (None if previsto_sem_pedido(m) else ativa("projeto"))
    if m["tipo"] == "projeto":
        r = None if ativa("execucao") else ativa("reajuste")
        return None if r is None or previsto_sem_pedido(r) else r
    return ativa("reajuste") if m["tipo"] == "execucao" else None


_PAR_DO_TIPO = {"execucao": "reajuste", "reajuste": "execucao"}     # no boletim (antes do espelho), projeto nao tem par


def _par_do_boletim(conn, m):
    """Issue #625: a outra medicao do par execucao <-> reajuste (mesmo contrato, nº e competencia), fora as canceladas
    e desistidas, ou None. Um reajuste por nº e competencia, uma execucao por nº (migracao 124): no maximo uma."""
    outro = _PAR_DO_TIPO.get(m["tipo"])
    if outro is None:
        return None
    return conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=? AND competencia=? "
                        "AND estado NOT IN ('cancelada', 'desistida')",
                        (m["contrato_id"], m["numero"], outro, m["competencia"])).fetchone()


def _nome_do_par(b) -> str:
    """"Reajuste nº 15" / "15ª medição": como a confirmacao do boletim chama a outra medicao do par."""
    return f"Reajuste nº {b['numero']}" if b["tipo"] == "reajuste" else f"{b['numero']}ª medição"


def _numero_no_orgao(x, par) -> int:
    """O nº da medicao `x` no orgao: o dela; no reajuste sem ele, o da execucao do par; senao o da Lotufo."""
    return x["numero_orgao"] or (par["numero_orgao"] if x["tipo"] == "reajuste" else None) or x["numero"]


def no_orgao(conn, m) -> dict:
    """A medicao com o nº que o orgao usa no lugar do nosso, para o que sai da empresa (nota, carta, e-mail e nome dos
    arquivos): e' o que vai no empenho e no pagamento (docs/decisoes-motores-2026-10-20.md, D6). Dentro do sistema segue o
    nosso."""
    par = m["tipo"] == "reajuste" and conn.execute(
        "SELECT numero_orgao FROM medicoes WHERE contrato_id=? AND numero=? AND competencia=? AND tipo<>'reajuste' "
        "AND estado NOT IN ('cancelada', 'desistida') ORDER BY tipo LIMIT 1",
        (m["contrato_id"], m["numero"], m["competencia"])).fetchone()
    return {**dict(m), "numero": _numero_no_orgao(m, par or {"numero_orgao": None})}


def _registrar_no_par(conn, usuario_id: int, m, dia, dados: dict, meio, numero, observacao, anexo: dict) -> dict | None:
    """Issue #625: o PDF do SMO com a capa APROVADA vale tambem para o par de `m`: o mesmo evento (arquivo, sha256,
    data, nº, meio, observacao) com o valor do par lido da capa e origem `aceito` (a leitura e' a que o servidor fez
    agora). Sem capa aprovada ou sem par: None (nada muda). Par que ja' tem boletim ou nao pode receber: {"motivo"},
    e `m` fica registrada do mesmo jeito."""
    capa = anexo.get("capa")
    if not capa or capa.get("situacao") != "APROVADA":
        return None
    b = _par_do_boletim(conn, m)
    if b is None:
        return None
    nome = _nome_do_par(b)
    # decisao do dono de 09/11/2026 (#636): o par so' recebe automaticamente quando ainda nao tem boletim nenhum; com
    # qualquer evento de atesto, fica como esta' (boletim antigo registrado de novo nao volta o aprovado dele)
    if conn.execute("SELECT 1 FROM medicao_atestos WHERE medicao_id=? LIMIT 1", (b["id"],)).fetchone():
        return {"motivo": f"{nome} já tem boletim"}
    if anexo.get("contrato_nao_conferido"):
        # a capa e' de outra obra (`outra_obra` na resposta diz qual): o valor do reajuste dela nao entra aqui
        return {"motivo": f"{nome} sem boletim"}
    # a capa de outra medicao nao vira boletim no par (na medicao aberta a leitura ja' avisou); sem o nº lido nao ha'
    # como saber de qual e' (code-review). O nº do orgao e' o de cada medicao; o reajuste sem nº do orgao usa o da
    # execucao do par, que e' onde a planilha/carta o grava (a regra de `capa_smo._somas_ate`; revisor, R2)
    if capa.get("numero") is None:
        return {"motivo": f"{nome} sem boletim: a capa não traz o nº da medição"}
    if capa["numero"] != _numero_no_orgao(m, b) or capa["numero"] != _numero_no_orgao(b, m):
        return {"motivo": f"{nome} sem boletim: a capa é da {capa['numero']}ª medição"}
    valor = capa.get("reajuste_centavos" if b["tipo"] == "reajuste" else "valor_centavos")
    if not valor:
        # zero tambem: "Reajustamento 0,00" nao vira glosa total automatica no par (revisor, R4)
        return {"motivo": f"{nome} sem boletim: a capa não traz o valor dele"}
    if valor < 0:
        return {"motivo": f"{nome} sem boletim: a capa traz valor negativo"}    # #589: aprovado negativo nao e' boletim
    if capa.get("acrescimos_centavos") or capa.get("descontos_centavos"):
        # o valor bruto do par nao seria conferido por ninguem (o aviso da leitura so' sai na medicao aberta; Sol, S3)
        return {"motivo": f"{nome} sem boletim: a capa traz acréscimos ou descontos"}
    proprio = capa.get("reajuste_centavos" if m["tipo"] == "reajuste" else "valor_centavos")
    if capa.get("total_centavos") is not None and dados["valor_centavos"] == capa["total_centavos"] != proprio:
        # o total da capa digitado na medicao aberta ja' leva o valor do par: ele contaria em dobro (Sol, S2)
        return {"motivo": f"{nome} sem boletim: o aprovado digitado é o total da capa"}
    try:
        conferir_boletim(conn, b["id"], dados)
    except ValueError as e:
        texto = str(e)
        return {"motivo": f"{nome} sem boletim: {texto[:1].lower()}{texto[1:]}"}
    # `aceito` so' com o nº e a data digitados iguais aos da capa lida agora (a regra da #290); senao, `manual`
    origem = "aceito" if numero == str(capa["numero"]) and dia.isoformat() == capa.get("data_realizacao") else "manual"
    _gravar_boletim(conn, usuario_id, b, dia, valor, origem, meio, numero, observacao, anexo, par_de=m["id"])
    return {"medicao_id": b["id"], "tipo": b["tipo"], "numero": b["numero"], "aprovado_centavos": valor}


# --- issue #288: "Aceitar a diferença" do boletim abaixo do pedido (decisao do dono de 08/11/2026) --------------
MIN_JUSTIFICATIVA_DIFERENCA = 10


def _atesto_vigente(conn, medicao_id: int) -> int | None:
    """O evento de atesto vigente (o ultimo): o aprovado da medicao e' o dele."""
    return conn.execute("SELECT MAX(id) FROM medicao_atestos WHERE medicao_id=?", (medicao_id,)).fetchone()[0]


def diferenca_aceita(conn, medicao_id: int) -> dict | None:
    """A aceitacao da diferenca do boletim VIGENTE, ou None (sem aceitacao, ou aceitacao de um boletim anterior:
    o boletim novo ainda abaixo do pedido traz o aviso de volta). Vale so' para o pedido de agora: pedido mudado depois
    (a prevista do fluxo antigo que recebe o valor do espelho) e' diferenca nova (code-review)."""
    vigente = _atesto_vigente(conn, medicao_id)
    if vigente is None:
        return None
    r = conn.execute("SELECT d.atesto_id, d.aprovado_centavos, d.pedido_centavos, d.justificativa, d.criado_em, "
                     "u.nome AS usuario FROM medicao_diferencas_aceitas d LEFT JOIN usuarios u ON u.id=d.usuario_id "
                     "JOIN medicoes m ON m.id=d.medicao_id WHERE d.medicao_id=? AND d.atesto_id=? "
                     "AND d.pedido_centavos=m.valor_protocolado_centavos AND d.aprovado_centavos=m.valor_atestado_centavos "
                     "ORDER BY d.id DESC LIMIT 1", (medicao_id, vigente)).fetchone()
    if r is None:
        return None
    return {**dict(r), "diferenca_centavos": r["aprovado_centavos"] - r["pedido_centavos"]}


def aceitar_diferenca(conn: sqlite3.Connection, usuario_id: int, medicao_id: int, justificativa: str | None,
                      visto: dict | None = None) -> int:
    """Aceita a diferenca do boletim vigente abaixo do pedido, com justificativa: o aviso "aprovado abaixo do pedido"
    some para a operacao e a diretoria. Evento append-only (migracao 073) ligado ao boletim vigente. `visto`: o boletim, o
    aprovado e o pedido que a janela mostrava; se ja' sao outros, o aceite seria de um corte que a pessoa nao leu
    (`Mudou`)."""
    justificativa = (justificativa or "").strip()
    if len(justificativa) < MIN_JUSTIFICATIVA_DIFERENCA:
        raise ValueError(f"Informe a justificativa (ao menos {MIN_JUSTIFICATIVA_DIFERENCA} caracteres)")
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}")
        if not tem_boletim(conn, medicao_id):
            raise ValueError("Registre o boletim do órgão antes de aceitar a diferença")
        dif = diferenca(m)
        from app import capa_smo    # issue #286: a capa do SMO divergente do cadastro tambem se aceita aqui
        if (dif is None or dif >= 0) and not capa_smo.divergencias(conn, medicao_id, com_aceitas=True):
            raise ValueError("O aprovado não está abaixo do pedido: não há diferença a aceitar")
        vigente = _atesto_vigente(conn, medicao_id)
        aprovado, pedido = m["valor_atestado_centavos"], m["valor_protocolado_centavos"]
        if pedido is None or aprovado is None:
            raise ValueError("Sem o pedido da medição não há como aceitar a diferença")
        boletim = conn.execute("SELECT MAX(id) FROM medicao_atestos WHERE medicao_id=? AND arquivo IS NOT NULL",
                               (medicao_id,)).fetchone()[0]
        if visto is not None and visto != {"boletim_id": boletim, "aprovado_centavos": aprovado, "pedido_centavos": pedido}:
            from app.dinheiro import format_brl
            raise Mudou(f"O boletim desta medição mudou enquanto esta página estava aberta: o aprovado agora é "
                        f"{format_brl(aprovado)}, para um pedido de {format_brl(pedido)}. Confira a diferença e aceite de novo")
        if conn.execute("SELECT 1 FROM medicao_diferencas_aceitas WHERE atesto_id=? AND pedido_centavos=?",
                        (vigente, pedido)).fetchone():
            raise ValueError("A diferença deste boletim já foi aceita")
        aid = conn.execute(
            "INSERT INTO medicao_diferencas_aceitas (medicao_id, atesto_id, aprovado_centavos, pedido_centavos, "
            "justificativa, usuario_id) VALUES (?,?,?,?,?,?)",
            (medicao_id, vigente, aprovado, pedido, justificativa, usuario_id)).lastrowid
        auditoria.registrar(conn, usuario_id, "medicao.diferenca_aceita", "medicao", medicao_id, None, {
            "atesto_id": vigente, "aprovado_centavos": aprovado, "pedido_centavos": pedido,
            "justificativa": justificativa})
    return aid


def _eventos_diferenca_aceita(conn: sqlite3.Connection, ids: list[int], out: dict[int, list[dict]]) -> None:
    """Issue #288: cada aceitacao da diferenca entra na linha do tempo, com a justificativa e o autor."""
    from app.dinheiro import format_brl
    for i in range(0, len(ids), LOTE_AUDITORIA):
        lote = ids[i:i + LOTE_AUDITORIA]
        for r in conn.execute(
                "SELECT d.medicao_id, d.aprovado_centavos, d.pedido_centavos, d.justificativa, d.criado_em, u.nome "
                "FROM medicao_diferencas_aceitas d LEFT JOIN usuarios u ON u.id=d.usuario_id "
                f"WHERE d.medicao_id IN ({','.join('?' * len(lote))}) ORDER BY d.id", lote):
            falta = r["pedido_centavos"] - r["aprovado_centavos"]
            # issue #286: sem o aprovado abaixo do pedido, o aceite foi da capa do SMO divergente do cadastro
            texto = (f"Diferença de {format_brl(falta)} abaixo do pedido aceita: {r['justificativa']}" if falta > 0
                     else f"Diferença da capa do SMO com o cadastro aceita: {r['justificativa']}")
            out[r["medicao_id"]].append({"data": r["criado_em"],
                                         "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})


def boletins(conn: sqlite3.Connection, medicao_id: int) -> list[dict]:
    """Os boletins registrados (eventos de atesto com meio ou documento), do primeiro ao vigente."""
    return [{**dict(r), "tem_arquivo": bool(r["tem_arquivo"])} for r in conn.execute(
        "SELECT e.id, e.valor_centavos, e.atestado_em, e.meio, e.numero_orgao, e.sha256, e.observacao, e.criado_em, "
        "e.arquivo IS NOT NULL AS tem_arquivo, u.nome AS usuario FROM medicao_atestos e "
        "LEFT JOIN usuarios u ON u.id=e.usuario_id "
        "WHERE e.medicao_id=? AND (e.meio IS NOT NULL OR e.arquivo IS NOT NULL) ORDER BY e.id", (medicao_id,))]


def arquivo_boletim(conn: sqlite3.Connection, medicao_id: int, atesto_id: int) -> dict | None:
    """O PDF de UM boletim, so' se o evento for da medicao pedida."""
    r = conn.execute("SELECT e.arquivo, m.numero FROM medicao_atestos e JOIN medicoes m ON m.id=e.medicao_id "
                     "WHERE e.id=? AND e.medicao_id=?", (atesto_id, medicao_id)).fetchone()
    return dict(r) if r else None


def edicoes_valor(conn: sqlite3.Connection, medicao_ids: list[int]) -> dict[int, list[dict]]:
    """B-02 (10/10/2026): as edicoes de valor da auditoria, por medicao, para a linha do tempo (a tela so' mostrava
    espelho, nota, protocolo e atesto). Gravar o mesmo valor nao vira evento. O atestado vem dos eventos de
    atesto (issue #61), nao da auditoria."""
    from app.dinheiro import format_brl
    rotulo = {"medicao.valor_protocolado": ("valor_protocolado_centavos", "Valor protocolado")}
    out: dict[int, list[dict]] = {i: [] for i in medicao_ids}
    for r in _linhas_edicoes(conn, list(out)):
        if not (r["entidade_id"] or "").isdigit() or int(r["entidade_id"]) not in out:
            continue
        a_d, d_d = _json_dict(r["antes"]), _json_dict(r["depois"])
        if r["acao"] == "medicao.sem_boletim":
            # issue #284: o espelho gerado sem o boletim do orgao, com a justificativa de quem seguiu
            if d_d and d_d.get("justificativa"):
                # issue #460: a planilha/carta so' gerada seguiu sem o envio ao orgao registrado
                sem_envio = " e sem o envio da planilha/carta registrado" if d_d.get("envio_planilha_registrado") is False else ""
                texto = f"Espelho gerado sem boletim{sem_envio}: {d_d['justificativa']}"
                out[int(r["entidade_id"])].append({"data": r["criado_em"],
                                                   "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})
            continue
        if r["acao"] == "medicao.protocolo_desfeito":
            # docs/adr/0006: o protocolo de nota que a correcao de cadastro desfez fica na historia, dito como desfeito
            if a_d and d_d:
                texto = (f"Protocolo da nota de {_data_br(a_d.get('data') or '')} desfeito pela correção de cadastro"
                         + (f": {d_d['motivo']}" if d_d.get("motivo") else ""))
                out[int(r["entidade_id"])].append({"data": r["criado_em"],
                                                   "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})
            continue
        if r["acao"] == "medicao.estado" and d_d and d_d.get("origem") == "correção de cadastro" \
                and d_d.get("estado") in ("prevista", "planilha_enviada", "boletim_recebido", "protocolada") and d_d.get("motivo"):
            # docs/adr/0006: a medicao que a correcao de cadastro devolveu, reabriu ou tirou de recebida, com o motivo
            out[int(r["entidade_id"])].append({"data": r["criado_em"],
                                               "texto": f"{d_d['motivo']} por {r['nome']}" if r["nome"]
                                               else f"{d_d['motivo']} pelo sistema"})
            continue
        if r["acao"] == "medicao.estado":
            # Issue #260: cancelamento e desistencia entram na linha do tempo com o motivo (a duplicata cancelada
            # pela carga do historico diz de qual medicao ela e' copia); as outras transicoes ja' tem marco proprio
            if d_d and d_d.get("estado") in ("cancelada", "desistida"):
                texto = f"{'Cancelada' if d_d['estado'] == 'cancelada' else 'Desistida'}" + (
                    f": {d_d['motivo']}" if d_d.get("motivo") else "")
                out[int(r["entidade_id"])].append({"data": r["criado_em"],
                                                   "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})
            continue
        col, nome = rotulo[r["acao"]]
        antes, depois = (a_d or {}).get(col), (d_d or {}).get(col)
        if a_d is None or d_d is None or not isinstance(antes, (int, type(None))) or not isinstance(depois, (int, type(None))):
            log.warning("auditoria da medicao %s com antes/depois ilegivel; evento fora da linha do tempo", r["entidade_id"])
            continue
        if depois is None or antes == depois:
            continue
        texto = (f"{nome} definido em {format_brl(depois)}" if antes is None
                 else f"{nome} alterado de {format_brl(antes)} para {format_brl(depois)}")
        out[int(r["entidade_id"])].append({"data": r["criado_em"],
                                           # gate Sol S5 (10/10/2026): sem usuario, a autoria e' do sistema
                                           "texto": f"{texto} por {r['nome']}" if r["nome"] else f"{texto} pelo sistema"})
    _eventos_atesto(conn, list(out), out)
    _eventos_assinatura(conn, list(out), out)
    _eventos_diferenca_aceita(conn, list(out), out)
    from app import medicao_planilhas, planilha_envio     # #283 e #954 (import local: eles importam este)
    medicao_planilhas.eventos_geracao(conn, list(out), out)
    medicao_planilhas.eventos_envio(conn, list(out), out)
    planilha_envio.eventos_complemento(conn, list(out), out)     # #954
    from app import resposta_pedido, respostas_orgao     # #1017: o pedido do orgao e como foi atendido
    respostas_orgao.eventos(conn, list(out), out)
    resposta_pedido.eventos(conn, list(out), out)
    from app import protocolo             # a carta da nota que se descartou
    protocolo.eventos_descarte(conn, list(out), out)
    from app import espelhos              # issue #798: o envio do espelho registrado como feito por fora
    espelhos.eventos_envio_externo(conn, list(out), out)
    from app import espelho_fora          # issue #1029: o espelho feito fora do sistema
    espelho_fora.eventos(conn, list(out), out)
    for eventos in out.values():
        eventos.sort(key=lambda e: e["data"] or "")      # estavel: no mesmo segundo, o protocolado vem antes
    return out


def listar(conn: sqlite3.Connection, contrato_id: int) -> list[dict]:
    from app import fechamento      # import local: fechamento importa este modulo
    # issue #825: um retrato so', com a base da cota em consorcio calculada uma vez para a lista inteira
    with fechamento.base_da_cota_na_leitura(conn):
        ids = [r["id"] for r in conn.execute(
            "SELECT id FROM medicoes WHERE contrato_id=? ORDER BY tipo, numero", (contrato_id,))]
        return [detalhe(conn, i) for i in ids]


def pedido_da_planilha(conn, m) -> bool:
    """O pedido e' o da planilha/carta e nao muda a' mao em estado nenhum (`definir_valor`): congelou no envio dela
    (#289; o do reajuste que foi junto, tambem) ou vem da versao registrada (#284)."""
    return bool(m["planilha_enviada_em"]) or conn.execute(
        "SELECT 1 FROM medicao_planilhas WHERE medicao_id=? LIMIT 1", (m["id"],)).fetchone() is not None


def definir_valor(conn, usuario_id: int, medicao_id: int, campo: str, centavos: int, origem: str,
                  data: str | None = None) -> None:
    # fail-closed: `campo` vira NOME DE COLUNA no UPDATE abaixo. Um `assert` some com
    # `python -O` e o identificador passaria cru -- valida sempre, com erro de dominio.
    if campo not in ("protocolado", "atestado"):
        raise ValueError(f"Campo inválido: {campo}")
    # `data` e' o dia do ATESTO (fase 3,5, spec §6): o protocolado tem a data no proprio
    # protocolo, entao aceitar uma aqui seria gravar um marco que nao existe.
    if data is not None and campo != "atestado":
        raise ValueError("Data só acompanha o valor atestado (o protocolado tem a data do protocolo)")
    with db.mutacao(conn):
        m = detalhe(conn, medicao_id)
        # Cancelada/desistida sao encerramentos: NENHUM dos dois campos muda mais. `congelada`
        # nao cobria isso -- quem cancela antes do 1o protocolo fica com congelada=0, e o
        # atestado nem passa pela guarda de congelamento (segue editavel de proposito, glosa).
        # `recebida` NAO entra aqui: la o atestado continua editavel (spec §5) e o protocolado
        # ja e' barrado pelo congelamento.
        if m["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"Medição em estado final ({m['estado']}) não recebe valores")
        if data is not None:
            tempo.conferir_data_digitada(datetime.date.fromisoformat(data), "A data do aprovado")
        # Congelamento barra ALTERACAO do protocolado, nao o primeiro preenchimento: uma
        # medicao protocolada pela deteccao (fase 6) ou registrada sem valor (pendencia
        # "protocolada sem valor" do painel) ainda precisa receber o valor do oficio uma
        # vez. Com valor ja' gravado, correcao e' reapresentacao (evento novo).
        if campo == "protocolado" and m["congelada"] and m["valor_protocolado_centavos"] is not None:
            raise ValueError("Medição congelada: valor protocolado não pode mais mudar (registre reapresentação)")
        # Valor que veio do espelho so' muda gerando o espelho de novo, em estado nenhum a mao
        # (testes de quebra 10/10/2026, A-16): a 631 virou R$ 1,00 depois da nota e nada avisou.
        if campo == "protocolado" and m["valor_protocolado_origem"] == "espelho":
            raise ValueError("O valor desta medição vem do espelho: para mudar, gere o espelho de novo")
        # Issue #281: da planilha/carta ao boletim, o pedido so' muda por versao nova (com motivo)
        if campo == "protocolado" and m["estado"] in ESTADOS_PLANILHA:
            # depois do boletim nem a revisao e' aceita: so' orienta a revisao onde ela existe (gate Sol, rodada 2)
            raise ValueError(PEDIDO_DEPOIS_DO_BOLETIM if m["estado"] == "boletim_recebido" else PEDIDO_POR_REVISAO)
        # Issues #289 e #284: nem depois que o espelho leva a medicao adiante, fora de ESTADOS_PLANILHA (spec §2.1)
        if campo == "protocolado" and pedido_da_planilha(conn, m):
            raise ValueError(PEDIDO_ENVIADO if m["planilha_enviada_em"] else
                             "O pedido vem da planilha/carta e não se altera à mão")
        # Issue #284 (gate Sol): com boletim registrado, o aprovado so' muda por boletim novo (com o documento);
        # o atesto digitado ficaria fora da lista de boletins e o espelho sairia por ele
        if campo == "atestado" and (m["encerrada_por_zero"] or tem_boletim(conn, medicao_id)):
            raise ValueError(APROVADO_PELO_BOLETIM)
        # Issue #589: o pedido do reajuste aceita sinal; o aprovado digitado nao (o evento de atesto, migracao 039,
        # guarda so' valor sem sinal)
        if campo == "atestado":
            if desconta_na_nota(m):
                raise ValueError(REAJUSTE_NEGATIVO_SEM_BOLETIM)
            conferir_sinal_do_aprovado(m["tipo"], centavos)
        conferir_sinal(m["tipo"], centavos)
        if campo == "protocolado":
            # issue #276 (revisor, rodada 2 da PR #580): o pedido nao entra por aqui numa 2a medicao de reajuste da
            # mesma competencia e data-base. Import local: reajuste le' medicoes pelo banco, nao por este modulo.
            from app import reajuste
            reajuste.conferir_pedido_sem_dobro(conn, m)
        col_v, col_o = f"valor_{campo}_centavos", f"valor_{campo}_origem"
        antes = {col_v: m[col_v], col_o: m[col_o]}
        extra_sql, extra_par = "", []
        if campo == "atestado":
            # Sem data nova, a anterior FICA (COALESCE): corrigir o valor da glosa nao
            # apaga o dia em que o orgao atestou.
            antes["atestado_em"] = m["atestado_em"]
            extra_sql, extra_par = ", atestado_em=COALESCE(?, atestado_em)", [data]
        # As condicoes fecham a janela entre a leitura acima e o UPDATE: outro usuario pode
        # protocolar (congelando) ou cancelar/desistir nesse meio-tempo, e o valor entraria numa
        # medicao ja congelada / ja encerrada. `congelada=0` so no caminho `protocolado` -- o
        # atestado e editavel enquanto a medicao vive (glosa, spec §5).
        cond = " AND estado NOT IN ('cancelada','desistida')"
        if campo == "protocolado":
            cond += (" AND (congelada=0 OR valor_protocolado_centavos IS NULL)"
                     " AND COALESCE(valor_protocolado_origem, '') <> 'espelho' AND planilha_enviada_em IS NULL"
                     f" AND estado NOT IN ({','.join(repr(e) for e in ESTADOS_PLANILHA)})")
        cur = conn.execute(f"UPDATE medicoes SET {col_v}=?, {col_o}=?{extra_sql} WHERE id=?{cond}",
                           (centavos, origem, *extra_par, medicao_id))
        db.exigir_uma_linha(cur, "Medição congelada ou encerrada concorrentemente: o valor não pôde ser "
                                 "gravado (se houve reapresentação, registre o novo protocolo)")
        depois = {col_v: centavos, col_o: origem}
        if campo == "atestado":
            # O que FICOU gravado (COALESCE), como no motivo de mudar_estado.
            depois["atestado_em"] = data if data is not None else m["atestado_em"]
            # Issue #61 (decisao do dono, 15/10/2026): cada mudanca de atesto e' um evento append-only, com autor e
            # data; a coluna acima e' o vigente (o ultimo evento). Regravar o mesmo atesto nao vira evento.
            # A origem entra (revisor R3): confirmar um atesto detectado, sem mudar valor nem dia, e' ato com autor
            if (centavos, origem, depois["atestado_em"]) != (m[col_v], m[col_o], m["atestado_em"]):
                conn.execute("INSERT INTO medicao_atestos (medicao_id, valor_centavos, origem, atestado_em, usuario_id) "
                             "VALUES (?,?,?,?,?)", (medicao_id, centavos, origem, depois["atestado_em"], usuario_id))
        auditoria.registrar(conn, usuario_id, f"medicao.valor_{campo}", "medicao", medicao_id,
                            antes, depois)

# Issue #589 (decisao do dono de 08/11/2026, item 1): a medicao de reajuste negativa sai so' dentro do espelho da
# execucao de mesmo numero, que a absorve (abatida na nota da medicao, espelho._valores_das_saidas), e avanca com ela:
# nota emitida, protocolo e recebimento da execucao valem para ela, com a mesma data. Ela nao tem nota propria.
ACOMPANHA_A_EXECUCAO = "acompanha a execução que absorveu o reajuste negativo"


def _recusar_marco_proprio(conn, m) -> None:
    """Issue #589 (revisor da PR #608): o reajuste absorvido nao tem marco proprio. Cancelar, desistir, receber ou
    protocolar so' ele deixaria a execucao contando o valor cheio contra a nota liquida."""
    if m["tipo"] == "reajuste" and absorvida(conn, m["id"]):
        raise ValueError(f"Este reajuste acompanha a execução nº {m['numero']}: faça a ação na execução")
_PAR_ABSORVIDO = ("FROM espelho_medicoes ex JOIN espelhos e ON e.id=ex.espelho_id "
                  "JOIN medicoes x ON x.id=ex.medicao_id JOIN espelho_medicoes er ON er.espelho_id=e.id "
                  "JOIN medicoes r ON r.id=er.medicao_id WHERE e.situacao='vigente' AND x.tipo='execucao' "
                  "AND r.tipo='reajuste' AND er.valor_com_sinal_centavos < 0")
_ABSORVIDAS = f"SELECT DISTINCT r.id, r.estado {_PAR_ABSORVIDO}"
# O reajuste que desconta vale, em toda conta e tela, o que o espelho vigente da execucao descontou, com o sinal: o orgao pode
# aprovar negativo um pedido positivo, e isso nao vira boletim (`APROVADO_NEGATIVO_SEM_BOLETIM`). Fora do espelho, o aprovado
# positivo de um pedido negativo e' o gravado antes de o sinal ser recusado: vale o pedido, como na geracao do espelho
# (`espelhos._travados`). Com o alias `m` da medicao. A coluna gravada so' serve para corrigi-la, para o aceite da
# diferenca e para saber se o aprovado mudou depois do espelho (`espelhos.desatualizadas`).
SQL_APROVADO = ("CASE WHEN m.tipo<>'reajuste' THEN m.valor_atestado_centavos ELSE COALESCE("
                f"(SELECT er.valor_com_sinal_centavos {_PAR_ABSORVIDO} AND r.id=m.id ORDER BY e.id DESC LIMIT 1), "
                "CASE WHEN m.valor_protocolado_centavos<0 AND m.valor_atestado_centavos>0 THEN m.valor_protocolado_centavos "
                "ELSE m.valor_atestado_centavos END) END")
SQL_VALOR = f"COALESCE({SQL_APROVADO}, m.valor_protocolado_centavos)"        # o aprovado e, sem ele, o pedido


def com_o_sinal(r) -> dict:
    """A linha lida com `{SQL_APROVADO} AS aprovado_com_sinal`, com ele no lugar do aprovado gravado: a leitura das telas
    que so' mostram e somam."""
    d = dict(r)
    d["valor_atestado_centavos"] = d.pop("aprovado_com_sinal")
    return d


def absorvidas(conn, execucao_id: int) -> list[dict]:
    """As medicoes de reajuste negativas que o espelho vigente desta execucao absorveu (issue #589)."""
    return [dict(r) for r in conn.execute(_ABSORVIDAS + " AND x.id=? ORDER BY r.id", (execucao_id,))]


def valor_do_par(conn, medicao_id: int, valor: int | None) -> int | None:
    """Issue #589 (revisor da PR #608): o valor que a nota, a fatura, o titulo e a alocacao da execucao cobrem: o
    dela (`valor`, o aprovado senao o pedido) mais o que o espelho dela descontou dos reajustes que absorveu
    (`SQL_APROVADO`). Fora da execucao que absorveu, o proprio `valor`. Unico ponto da conta: todo lugar que compara a
    execucao com nota usa este."""
    if valor is None:
        return None
    return valor + sum(conn.execute(f"SELECT {SQL_APROVADO} FROM medicoes m WHERE m.id=?", (a["id"],)).fetchone()[0]
                       for a in absorvidas(conn, medicao_id))


def absorvida(conn, medicao_id: int) -> bool:
    """A medicao e' um reajuste negativo absorvido pelo espelho vigente de uma execucao (issue #589)."""
    return execucao_que_absorveu(conn, medicao_id) is not None


def execucao_que_absorveu(conn, medicao_id: int) -> int | None:
    """A execucao cujo espelho vigente absorveu este reajuste negativo (issue #589); None se nenhum o absorveu."""
    r = conn.execute(f"SELECT x.id {_PAR_ABSORVIDO} AND r.id=? ORDER BY e.id DESC LIMIT 1", (medicao_id,)).fetchone()
    return r[0] if r else None


def _protocolar_absorvidas(conn, usuario_id: int, execucao_id: int, linha: tuple) -> None:
    """O protocolo da execucao leva junto o reajuste negativo que ela absorveu (issue #589): mesmo dia, oficio,
    processo, origem e protocolo do sistema. O checklist e' o da execucao (o reajuste sai dentro da nota dela). O
    protocolo seguinte da execucao (novo oficio) tambem vale para ele, como o primeiro."""
    for r in absorvidas(conn, execucao_id):
        if r["estado"] in ESTADOS_PROMOVIDOS_PELO_PROTOCOLO:
            upd = conn.execute("UPDATE medicoes SET estado='protocolada', congelada=1 WHERE id=? AND estado=?",
                               (r["id"], r["estado"]))
        elif r["estado"] in ESTADOS_DE_NOVO_PROTOCOLO:
            # revisor da PR #608: o que ja' tem esta linha (mesmo dia e protocolo do sistema) nao ganha outra
            if conn.execute("SELECT 1 FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' AND desfeita_em IS NULL AND data=? "
                            "AND numero_oficio IS ? AND protocolo_id IS ?",
                            (r["id"], linha[0], linha[1], linha[4])).fetchone():
                continue
            upd = conn.execute("UPDATE medicoes SET congelada=1 WHERE id=? AND estado=?", (r["id"], r["estado"]))
        else:
            continue
        db.exigir_uma_linha(upd, "Estado da medição de reajuste mudou concorrentemente; tente novamente")
        conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_oficio, numero_processo, origem, "
                     "protocolo_id) VALUES (?,?,?,?,?,?)", (r["id"], *linha))
        data, oficio, processo, origem, protocolo_id = linha
        depois = {"estado": "protocolada" if r["estado"] in ESTADOS_PROMOVIDOS_PELO_PROTOCOLO else r["estado"], "data": data, "numero_oficio": oficio, "numero_processo": processo,
                  "origem": origem, "motivo": ACOMPANHA_A_EXECUCAO, "execucao_id": execucao_id}
        if protocolo_id is not None:
            depois["protocolo_id"] = protocolo_id
        auditoria.registrar(conn, usuario_id, "medicao.protocolo", "medicao", r["id"], {"estado": r["estado"]}, depois)


def registrar_protocolo(conn, usuario_id: int, medicao_id: int, data: str,
                        numero_oficio, numero_processo, origem: str,
                        apesar_das_pendencias: bool = False,
                        justificativa: str | None = None,
                        protocolo_id: int | None = None,
                        exige_nota: bool = False) -> tuple[int, dict | None]:
    """Protocolo com o checklist de certidoes acoplado (fase 3,5).

    O veredito (`checklist.pronto_para_protocolar`) e' lido DENTRO da transacao, sob o
    BEGIN IMMEDIATE: uma leitura antes do envelope podia ficar obsoleta entre a
    conferencia e a gravacao (certidao revogada, tipo tornado aplicavel), e a ressalva
    auditada nao descreveria as pendencias do instante do commit. Com pendencia, o
    protocolo so' passa se o operador assumiu (`apesar_das_pendencias`) E justificou;
    a ressalva -- pendencias + justificativa -- vai inteira para a auditoria.

    `exige_nota` (A-09, 10/10/2026): so' a rota do protocolo feito fora liga. Envio pelo sistema, envio por
    fora e carga legada tambem gravam origem "manual"/"aceito" e ja' chegam assumidos com justificativa propria.
    """
    with db.mutacao(conn):
        m = detalhe(conn, medicao_id)
        atual = m["estado"]
        if m["tipo"] == "reajuste" and atual in ESTADOS_DE_NOVO_PROTOCOLO and absorvida(conn, medicao_id):
            # issue #589: o reajuste absorvido ja' protocolado pela execucao no mesmo envio (pelo sistema ou por fora,
            # que tambem o listam) nao ganha outra linha: o protocolo dele e' o da execucao
            ja = conn.execute("SELECT id FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' AND desfeita_em IS NULL AND data=? "
                              "AND (? IS NULL OR protocolo_id IS ?) ORDER BY id DESC LIMIT 1",
                              (medicao_id, data, protocolo_id, protocolo_id)).fetchone()
            if ja is not None:
                return ja["id"], None
        if exige_nota:      # a data digitada; nos outros caminhos ela ja' veio conferida ou e' o dia do envio
            tempo.conferir_data_digitada(datetime.date.fromisoformat(data), "A data do envio",
                                         desde=primeiro_envio_da_nota(conn, m))
        _recusar_marco_proprio(conn, m)
        if atual in ("cancelada", "desistida", "recebida"):
            raise ValueError(f"Medição em estado final ({atual}) não recebe protocolo")
        if atual not in (*ESTADOS_PROMOVIDOS_PELO_PROTOCOLO, *ESTADOS_DE_NOVO_PROTOCOLO):
            # Gate Sol S4 (#281): planilha enviada e boletim recebido congelariam o pedido sem mudar o estado
            raise ValueError(f"Medição {rotulo_estado(atual)} não recebe protocolo")
        if exige_nota and atual == "nota_emitida":
            # Issue #188: o protocolo registrado a mao tambem espera a outra metade onde o orgao junta medicao e
            # reajuste (conferido aqui, sob o mesmo lock da gravacao)
            from app import notas_envio      # import local: notas_envio importa protocolo, que importa este modulo
            notas_envio.recusar_se_espera(conn, m)
        # Bloco 4: a exigencia depende da natureza (medicao/projeto x reajuste) e inclui consorciadas.
        ck = checklist.pronto_para_protocolar(conn, m["contrato_id"], m["tipo"])
        itens_pendentes = [i for i in ck["itens"] if i["situacao"] == "pendente"]
        # Uma empresa so': o nome do documento basta (e a ressalva gravada fica como antes). Mais de
        # uma (consorcio): "Rivoli: CRF/FGTS", senao a pendencia nao diz de quem e'.
        varias = len({i["entidade_id"] for i in itens_pendentes}) > 1
        pendentes = [f"{i['entidade']}: {i['tipo']}" if varias else i["tipo"] for i in itens_pendentes]
        motivos = []
        if pendentes:
            motivos.append(f"{len(pendentes)} {'documento' if len(pendentes) == 1 else 'documentos'} sem validade "
                           f"hoje ({', '.join(pendentes)})")
        # A-09 (testes de quebra 10/10/2026): o protocolo registrado a mao antes da nota pulava faturamento,
        # nota e envio sem pedir nada. Vira pendencia da MESMA lista: so' passa assumida e justificada.
        # Gate Sol S3: na ressalva, `pendencias` traz tudo e `certidoes_pendentes` so' as certidoes.
        sem_nota = exige_nota and atual in ("prevista", "planilha_gerada", *ESTADOS_ESPELHO)   # #281: planilha
        pendencias = [*pendentes, NOTA_NAO_EMITIDA] if sem_nota else list(pendentes)
        if sem_nota:
            motivos.append(NOTA_NAO_EMITIDA)
        if exige_nota:
            # Issue #562 (revisor, rodada 1 da PR #581): a nota divergente do espelho tambem trava o protocolo feito
            # fora, como no envio pelo sistema: so' passa assumida e justificada, e a ressalva a registra. Desde a
            # issue #996, a nota que espera o "Validar" do passo Notas (no lugar da nota divergente)
            from app import protocolo as _protocolo   # import local: protocolo importa este modulo
            divergentes = [x["mensagem"] for x in _protocolo.notas_a_validar(conn, [m])]
            pendencias += divergentes
            motivos += divergentes
        ressalva = None
        if pendencias:
            if not apesar_das_pendencias:
                acao = "Anexe em Documentos ou registre" if itens_pendentes else "Registre"
                raise ValueError(f"Protocolo travado: {'; '.join(motivos)}. {acao} o protocolo apesar das "
                                 f"pendências, com justificativa.")
            # Gate Sol S6 (10/10/2026): o mesmo minimo para qualquer pendencia, certidao ou nota.
            from app.protocolo import MIN_JUSTIFICATIVA  # aqui: protocolo importa medicoes no topo
            if len((justificativa or "").strip()) < MIN_JUSTIFICATIVA:
                raise ValueError(f"Protocolar com pendência exige justificativa "
                                 f"(ao menos {MIN_JUSTIFICATIVA} caracteres)")
            ressalva = {"pendencias": pendencias, "certidoes_pendentes": pendentes,
                        "justificativa": justificativa.strip()}
        # UPDATE condicional ao estado LIDO (padrao da fase 1, contratos.mudar_estado): entre o
        # SELECT e o UPDATE outro usuario pode cancelar/mover a medicao. Sem a condicao, o
        # perdedor da corrida sobrescreveria um estado final. Vem ANTES do INSERT para nao
        # deixar protocolo orfao na transacao quando a corrida e perdida.
        if atual in ESTADOS_PROMOVIDOS_PELO_PROTOCOLO:
            upd = conn.execute(
                "UPDATE medicoes SET estado='protocolada', congelada=1 WHERE id=? AND estado=?",
                (medicao_id, atual))
        else:
            upd = conn.execute("UPDATE medicoes SET congelada=1 WHERE id=? AND estado=?",
                               (medicao_id, atual))
        db.exigir_uma_linha(upd, "Estado da medição mudou concorrentemente; tente novamente")
        # Bloco 5: `protocolo_id` liga ao protocolo feito pelo sistema (e, por ele, ao e-mail enviado).
        cur = conn.execute(
            "INSERT INTO medicao_protocolos (medicao_id, data, numero_oficio, numero_processo, origem, protocolo_id) "
            "VALUES (?,?,?,?,?,?)", (medicao_id, data, numero_oficio, numero_processo, origem, protocolo_id))
        depois = {"data": data, "numero_oficio": numero_oficio,
                  "numero_processo": numero_processo, "origem": origem}
        if protocolo_id is not None:
            depois["protocolo_id"] = protocolo_id
        if ressalva:
            depois["ressalva"] = ressalva
        auditoria.registrar(conn, usuario_id, "medicao.protocolo", "medicao", medicao_id, None, depois)
        if m["tipo"] == "execucao":
            _protocolar_absorvidas(conn, usuario_id, medicao_id,
                                   (data, numero_oficio, numero_processo, origem, protocolo_id))
    # A ressalva volta ao chamador para a rota devolve-la (a tela mostra o que ficou
    # registrado); `None` quando nao houve pendencia.
    return cur.lastrowid, ressalva

# Estado -> coluna que guarda a DATA do marco (spec §6: Emitido = emissao da NF,
# Recebido = baixa). Os encerramentos por excecao nao tem eixo de indicador.
# o registro do recebimento a' mao (a rota de estado e o `registrar_recebimento` da correcao de cadastro): o motivo
# minimo, que a tela acompanha (MIN_MOTIVO_RECEBIMENTO em MedicaoAtos.tsx)
MOTIVO_RECEBIMENTO_MINIMO = 10
COLUNA_DATA = {"nota_emitida": "nota_emitida_em", "nf_emitida": "nf_emitida_em", "recebida": "recebida_em"}


def notas_que_o_orgao_paga(conn, m) -> tuple[bool, list]:
    """(a obra e' de consorcio, as notas ativas ligadas a' medicao da coligada do contrato). O orgao paga a nota da entidade
    do contrato: em consorcio, a fatura dele; a nota que a empresa emite pela cota e' contra o consorcio (docs/adr/0006)."""
    e = conn.execute("""SELECT e.papel, e.coligada_rm FROM contratos c JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1)
                        WHERE c.id=?""", (m["contrato_id"],)).fetchone()
    if e is None:
        return False, []
    return e["papel"] == "consorcio", conn.execute(
        """SELECT n.* FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id WHERE a.medicao_id=?
           AND a.desfeita_em IS NULL AND n.situacao='ativa' AND n.coligada=? ORDER BY n.id""",
        (m["id"], e["coligada_rm"])).fetchall()


def emissao_da_nota_paga(conn, m) -> tuple[bool, str | None]:
    """(a obra e' de consorcio, a emissao de hoje da nota ligada que o orgao paga; com mais de uma, a mais nova)."""
    consorcio, pagas = notas_que_o_orgao_paga(conn, m)
    return consorcio, max((n["emissao"] for n in pagas if n["emissao"]), default=None)


def limite_do_recebimento(conn, m) -> tuple[str, str]:
    """(dia ISO, frase): antes dele o recebimento registrado a' mao nao pode ter sido (docs/adr/0006). Vale a nota LIGADA, e nao a
    da cancelada que ela refez, tambem na medicao da carga, sem a data da nota guardada. Sem ela (em consorcio, sem a fatura
    dele), o de `primeiro_envio_da_nota`."""
    paga = emissao_da_nota_paga(conn, m)[1]
    return (paga, "à emissão da nota") if paga else primeiro_envio_da_nota(conn, m)


def nota_depois_do_pagamento(conn, m, data: str) -> tuple[str, str] | None:
    """A emissao que barra o recebimento em `data` (o pagamento nao vem antes da nota que ele paga): (emissao, "NF" ou
    "nota"), ou None. A comparacao e' com a emissao de hoje das notas que o orgao paga, e nao com o marco gravado na
    medicao: em consorcio o marco e' o da nota da empresa, que pode sair depois de o orgao pagar a fatura (docs/adr/0006);
    a nota cancelada e refeita deixa nele a emissao da antiga, e o RM pode ter corrigido a data da nota. Consorcio sem a
    fatura ligada nao tem com o que comparar; obra propria sem nota ligada fica com o marco."""
    marco, nome = (m["nf_emitida_em"], "NF") if m["nf_emitida_em"] else (m["nota_emitida_em"], "nota")
    if not marco:
        return None
    consorcio, paga = emissao_da_nota_paga(conn, m)
    if paga is None and consorcio:
        return None
    marco = paga or marco
    return (marco, nome) if data < marco else None


def _quem_encerrou(conn, medicao_id: int, estado: str) -> str:
    """", por Fulano, em 26/12/2026 às 13:29": quem levou a medicao a este estado, pela auditoria; vazio sem o registro."""
    r = conn.execute("SELECT a.criado_em, a.usuario_id, u.nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                     "WHERE a.entidade='medicao' AND a.entidade_id=? AND a.acao='medicao.estado' "
                     "AND json_extract(a.depois, '$.estado')=? ORDER BY a.id DESC LIMIT 1", (str(medicao_id), estado)).fetchone()
    if r is None:
        return ""
    em = tempo.para_local(datetime.datetime.fromisoformat(r["criado_em"]))
    quem = f"por {r['nome']}" if r["nome"] else "pela baixa no RM" if estado == "recebida" else "pelo sistema"
    return f", {quem}, em {em:%d/%m/%Y às %H:%M}"


_NAO_MAIS = {"recebida": "não pode mais ser recebida", "cancelada": "não pode mais ser cancelada",
             "desistida": "não aceita mais a desistência"}


def mudar_estado(conn, usuario_id: int, medicao_id: int, novo: str, motivo: str | None,
                 data: str | None = None, origem: str | None = None, estado_visto: str | None = None) -> None:
    """`origem` (issue #203): quem o servidor sabe que fez a transicao ("manual" pela rota de estado, "corte" pelo
    comando do corte), gravada na auditoria; quem digita o motivo nao a controla. `estado_visto`: o estado que a tela
    mostrava a quem encerra; se ja' e' outro, a janela nao disse o que devia (a nota que foi ao orgao, por exemplo)."""
    if data is not None and novo not in COLUNA_DATA:
        raise ValueError(f"O estado {novo} não tem data de marco (só nota emitida, lançada no RM e recebida)")
    with db.mutacao(conn):
        m = detalhe(conn, medicao_id)
        atual = m["estado"]
        motivo_antes = m["motivo_represamento"]
        if origem != ACOMPANHA_A_EXECUCAO:
            _recusar_marco_proprio(conn, m)
        if atual in _NAO_MAIS and novo in _NAO_MAIS:
            # quem chega depois do colega (ou da baixa do RM) le quem ja' encerrou a medicao, e nao os codigos dos estados
            raise ValueError(f"Esta medição já está {rotulo_estado(atual)}{_quem_encerrou(conn, medicao_id, atual)}"
                        + ("" if atual == novo else f": {_NAO_MAIS[novo]}"))
        if novo not in alcancaveis(conn, m):
            dica = ""
            if atual == "prevista" and novo == "protocolada":
                dica = " (protocolar é pelo registro de protocolo, que congela o valor)"
            raise ValueError(f"Transição inválida: {atual} → {novo}{dica}")
        if estado_visto is not None and estado_visto != atual:
            raise Mudou(f"Esta medição mudou enquanto a página estava aberta: agora está {rotulo_estado(atual)}"
                        f"{', com a nota já enviada ao órgão' if atual in ESTADOS_DE_NOVO_PROTOCOLO else ''}. "
                        "Confira a página e, se ainda for o caso, repita")
        if novo in ("cancelada", "desistida"):
            from app import envio_reserva   # import local, como em conferir_espelho_da_planilha
            envio_reserva.recusar_medicao_em_envio(
                conn, medicao_id, "cancelar a medição" if novo == "cancelada" else "registrar a desistência")
        # COALESCE: motivo=None PRESERVA o motivo anterior em vez de apaga-lo (uma transicao
        # sem motivo novo nao e' um pedido de esquecer o antigo).
        # `AND estado=?`: a transicao so vale a partir do estado que foi validado. Se outro
        # usuario mudou o estado nesse meio-tempo, rowcount=0 e o perdedor recebe erro em vez
        # de sobrescrever (padrao da fase 1, contratos.mudar_estado).
        col_data = COLUNA_DATA.get(novo)
        if data is not None:
            # Ordem dos marcos (spec §6): NF nao sai antes do ultimo protocolo, e a baixa
            # nao vem antes da NF. So' compara com data CONHECIDA -- marco anterior sem
            # data nao inventa restricao.
            if novo == "nf_emitida":
                ultimo = max((p["data"] for p in m["protocolos"]), default=None)
                if ultimo and data < ultimo:
                    raise ValueError(f"Data da NF ({data}) anterior ao último protocolo ({ultimo})")
            elif novo == "recebida" and origem != ACOMPANHA_A_EXECUCAO:      # o absorvido leva a data ja' conferida
                barra = nota_depois_do_pagamento(conn, m, data)
                if barra is not None:
                    raise ValueError(f"Data da baixa ({data}) anterior à emissão da {barra[1]} ({barra[0]})")
            # `nota_emitida` nao tem checagem de ordem: a nota vem ANTES do protocolo (spec §2).
        extra_sql = f", {col_data}=?" if col_data else ""
        extra_par = [data] if col_data else []
        # Issue #743 (segunda revisao): a nota emitida recebida sem protocolo (obra sem o passo "Envio da nota") congela
        # aqui, como a protocolada congela no protocolo: o pedido nao muda mais a mao e o valor original do contrato
        # so' muda por aditivo. `alcancaveis` so' deixa `nota_emitida -> recebida` nessa obra
        congela = atual == "nota_emitida" and novo == "recebida"
        if congela:
            extra_sql += ", congelada=1"
        cur = conn.execute(
            "UPDATE medicoes SET estado=?, motivo_represamento=COALESCE(?, motivo_represamento)"
            f"{extra_sql} WHERE id=? AND estado=?", (novo, motivo, *extra_par, medicao_id, atual))
        db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
        # A auditoria registra o que FICOU GRAVADO, nao o parametro recebido: com motivo=None,
        # auditar depois={"motivo": None} descreveria um apagamento que o COALESCE nao fez --
        # numa cadeia append-only, a versao auditada tem que casar com a persistida.
        motivo_final = motivo if motivo is not None else motivo_antes
        depois = {"estado": novo, "motivo": motivo_final}
        if col_data:
            depois[col_data] = data
        if congela:
            depois["congelada"] = 1
        if origem is not None:
            depois["origem"] = origem
        auditoria.registrar(conn, usuario_id, "medicao.estado", "medicao", medicao_id,
                            {"estado": atual, "motivo": motivo_antes}, depois)
        if m["tipo"] == "execucao" and novo in ("nota_emitida", "recebida", "cancelada", "desistida"):
            # issue #589: o reajuste negativo absorvido pelo espelho desta execucao avanca com ela, na mesma data; o
            # encerramento dela (cancelada, desistida) tambem o encerra, senao ele ficaria sem nota e sem saida.
            # O motivo dele (represamento) fica: quem diz que acompanhou a execucao e' a origem na auditoria
            for r in absorvidas(conn, medicao_id):
                linha = conn.execute("SELECT * FROM medicoes WHERE id=?", (r["id"],)).fetchone()
                if novo in alcancaveis(conn, linha):
                    mudar_estado(conn, usuario_id, r["id"], novo, None, data, ACOMPANHA_A_EXECUCAO)


def recebe_sem_protocolo(estado: str, passos) -> bool:
    """Issue #743 (decisao do dono de 16/11/2026, docs/adr/0006): na obra sem o passo "Envio da nota" (a empresa nao
    envia a nota ao orgao), a medicao com nota emitida ja' espera o pagamento e e' recebida sem protocolo, pela baixa
    do RM ou pelo registro do administrador. `passos` sao os da medicao (`passos_das_medicoes`): a obra sem a chave
    `passos_medicao`, ou com a lista vazia, segue os passos da familia, que tem o envio da nota, e nada muda."""
    return estado == "nota_emitida" and PASSO_ENVIO_NOTA not in passos


def alcancaveis(conn, m) -> set[str]:
    """Os estados que `mudar_estado` aceita a partir do estado da medicao: os de TRANSICOES e, na medicao com nota
    emitida da obra sem o passo "Envio da nota" (#743), tambem `recebida`. Issue #1108: a aprovada com R$ 0,00 no
    boletim (ela e o par) tambem vai de `boletim_recebido` a `recebida` (a correcao de cadastro destrava as antigas)."""
    destinos = TRANSICOES.get(m["estado"], set())
    if m["estado"] == "nota_emitida" and recebe_sem_protocolo(m["estado"], passos_das_medicoes(conn)(m)):
        return destinos | {"recebida"}
    if aprovada_zero(conn, m):
        return destinos | {"recebida"}
    return destinos


# Issue #1108 (decisao do dono de 16/12/2026): a medicao aprovada com R$ 0,00 pula o passo Espelhos. Sem valor nao ha'
# espelho (`espelhos._calcular` recusa "todos os valores estão zerados"), nota, protocolo nem pagamento: ela se
# encerra como `recebida` no dia do boletim, com o motivo abaixo e a origem na auditoria. Antes ficava em Espelhos
# para sempre. O par (execucao <-> reajuste de mesmo nº e competencia) sai no mesmo espelho: so' se encerram juntas,
# quando a outra metade tambem nao tem valor (aprovado zero, ou sem boletim e sem pedido). O reajuste negativo nao segura a
# medicao zerada: ele desconta na nota dela, que nao vai existir, e continua previsto.
MOTIVO_APROVADA_ZERO = "Aprovada com R$ 0,00 no boletim: sem espelho, nota nem pagamento"
ORIGEM_APROVADA_ZERO = "aprovada com R$ 0,00"


def _sem_valor(m) -> bool:
    if m["valor_atestado_centavos"] is not None:
        return m["valor_atestado_centavos"] == 0
    return not m["valor_protocolado_centavos"]


def aprovada_zero(conn, m) -> bool:
    """Aprovada com zero no boletim, sem valor nem cobrança em nenhuma metade do par (#1108)."""
    if m["estado"] != "boletim_recebido" or m["valor_atestado_centavos"] != 0 or not _sem_cobranca(conn, m):
        return False
    outra = outra_metade(conn, m)
    return outra is None or ((_sem_valor(outra) or desconta_na_nota(outra)) and _sem_cobranca(conn, outra))


def encerrada_por_zero(conn, m) -> bool:
    return m["estado"] == "recebida" and m["valor_atestado_centavos"] == 0 and _sem_cobranca(conn, m)


def _sem_cobranca(conn, m) -> bool:
    """#1108: o encerramento sem cobrança não pode esconder nota, inclusive excluída do RM, nem protocolo."""
    if m["nota_emitida_em"] or m["nf_emitida_em"] or m["congelada"]:
        return False
    from app import sincronizacao_rm
    return not (conn.execute("SELECT 1 FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota' "
                             "AND desfeita_em IS NULL", (m["id"],)).fetchone()
                or conn.execute("SELECT 1 FROM nf_alocacoes WHERE medicao_id=? AND desfeita_em IS NULL",
                                (m["id"],)).fetchone()
                or sincronizacao_rm.notas_excluidas_da_medicao(conn, m["id"]))


def encerrar_aprovadas_zero(conn, usuario_id: int, medicao_id: int, data: str | None) -> list[int]:
    """Issue #1108: encerra como `recebida`, na `data` do boletim, a medicao aprovada com R$ 0,00 e a outra metade do
    par que esteja na mesma situacao. Devolve os ids encerrados (nenhum quando ela ainda espera o par). Roda dentro
    da transacao do boletim."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None or not aprovada_zero(conn, m):
        return []
    alvos = [m]
    outra = outra_metade(conn, m)
    if outra is not None and aprovada_zero(conn, outra):
        alvos.append(outra)
    if data is None:  # histórico: o par só se encerra quando chega a última aprovação conhecida
        data = max((a["atestado_em"] for a in alvos if a["atestado_em"]), default=None)
    for a in alvos:
        mudar_estado(conn, usuario_id, a["id"], "recebida", MOTIVO_APROVADA_ZERO, data, origem=ORIGEM_APROVADA_ZERO)
    return [a["id"] for a in alvos]


def valor_travado(m) -> tuple[int, str] | None:
    """Issue #284: o valor que o espelho tem de usar, (centavos, fonte): o aprovado do boletim (vigente = ultimo
    evento), senao o pedido (planilha/carta ou valor registrado a mao). O valor que o proprio espelho gravou nao
    trava: ele e' o digitado e muda gerando de novo."""
    if m["valor_atestado_centavos"] is not None:
        return m["valor_atestado_centavos"], "aprovado"
    if m["valor_protocolado_centavos"] is not None and m["valor_protocolado_origem"] != "espelho":
        return m["valor_protocolado_centavos"], "pedido"
    return None


def conferir_espelho_da_planilha(conn, ja: dict, numero: int, tipo: str, competencia: str) -> None:
    """Issue #289: a medicao da planilha/carta so' recebe espelho sem envio saindo pelo sistema, sem revisao
    registrada e ainda nao enviada e na competencia dela. Issue #460 (decisao do dono de 07/11/2026): a planilha/carta
    so' GERADA, nunca enviada, tambem recebe, em toda obra, pelo "seguir sem boletim" com justificativa (a operacao
    ainda envia ao orgao por fora). O VALOR nao e' conferido aqui: desde a #284 o espelho usa o aprovado do boletim,
    senao o pedido (espelhos._calcular, valor travado). `ja` traz id, estado, competencia e planilha_enviada_em."""
    # a que veio da planilha/carta so' gerada (#460) nao tem `planilha_enviada_em`: a versao registrada a mantem presa
    # a' competencia dela tambem na versao nova do espelho (revisor da PR #528)
    if (ja["estado"] != "planilha_gerada" and not ja.get("planilha_enviada_em")
            and conn.execute("SELECT 1 FROM medicao_planilhas WHERE medicao_id=? LIMIT 1", (ja["id"],)).fetchone() is None):
        return
    # uma versao saindo pelo sistema (reserva ativa) segura o espelho: o e-mail ainda vai registrar o envio dela
    presa = conn.execute("SELECT id FROM medicao_planilha_envios WHERE medicao_id=? AND envio_id IS NULL "
                         "AND envio_reservado_em IS NOT NULL", (ja["id"],)).fetchone()
    if presa is not None:
        from app import envio_reserva
        if saiu := envio_reserva.ja_saiu(conn, "medicao_planilha_envios", presa["id"]):
            raise ValueError(f"Envio da planilha/carta da {nome_medicao(numero, tipo)}: {saiu}")
        raise ValueError(f"A planilha/carta da {nome_medicao(numero, tipo)} está sendo enviada ao protocolo: aguarde "
                         "o envio terminar, ou resolva o envio retido no passo Planilha e carta, antes de gerar o espelho")
    # revisao registrada e ainda nao enviada (rodada extra, PR #382): o espelho a levaria a `espelho_gerado`, onde ela
    # nao sai mais por caminho nenhum. A vigente tem de ser a ultima enviada (pelo sistema ou por fora).
    # #753: na MT-PAR a planilha/carta nunca e' enviada ao orgao e o boletim entra na so' gerada: a revisao registrada
    # antes do boletim nao tem envio a esperar
    sem_envio = ja["estado"] == "boletim_recebido" and not ja.get("planilha_enviada_em") and modelo_do_boletim(
        conn, conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (ja["id"],)).fetchone()[0]) is not None
    if ja["estado"] in ("planilha_enviada", "boletim_recebido") and not sem_envio:
        from app import planilha_envio      # import local: planilha_envio importa este modulo
        vigente = conn.execute("SELECT MAX(versao) FROM medicao_planilhas WHERE medicao_id=?",
                               (ja["id"],)).fetchone()[0] or 0
        # com o boletim recebido a planilha/carta tambem ja' foi enviada (ao menos a 1a versao)
        if vigente > planilha_envio._ultima_enviada(conn, {"id": ja["id"], "estado": "planilha_enviada"}):
            raise ValueError(f"A {nome_medicao(numero, tipo)} tem revisão da planilha/carta registrada e não enviada: "
                             "envie ao protocolo (ou registre o envio por fora) antes de gerar o espelho")
    if ja["competencia"] != competencia:
        raise ValueError(f"{nome_medicao(numero, tipo)} tem a planilha/carta da competência "
                         f"{ja['competencia'][5:7]}/{ja['competencia'][:4]}: gere o espelho nessa competência")


PELA_CHAVE = object()


def criar_para_espelho(conn, usuario_id: int, contrato_id: int, numero: int, tipo: str,
                       competencia: str, valor_centavos: int, reajuste_id=PELA_CHAVE) -> int:
    """A medicao nasce ao gerar o espelho (spec §2). Gerar de novo atualiza o valor enquanto a
    medicao nao foi protocolada; depois disso correcao e' fora do escopo (nao ha' glosa pos-protocolo).
    Issue #284: a medicao que ja' existe antes do espelho (prevista, planilha/carta, boletim) vai a `espelho_gerado`
    sem trocar o pedido; com valor travado (aprovado ou pedido), o pedido nunca e' sobrescrito pelo espelho."""
    with db.mutacao(conn):
        # issue #959: o reajuste deste espelho e' o que o espelho achou antes de mexer nas medicoes (`reajuste_id`,
        # de `espelhos._existentes`): None e' "nao ha'", e nasce um novo, como a previa disse; quem nao procurou antes
        # (`PELA_CHAVE`) fica com o da chave (`reajuste_da_chave`)
        if tipo != "reajuste":
            ja = conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND numero=? AND tipo=?",
                              (contrato_id, numero, tipo)).fetchone()
        elif reajuste_id is None:
            ja = None
        elif reajuste_id is not PELA_CHAVE:
            ja = conn.execute("SELECT * FROM medicoes WHERE id=? AND contrato_id=? AND numero=? AND tipo='reajuste'",
                              (reajuste_id, contrato_id, numero)).fetchone()
        else:
            ja = reajuste_da_chave(conn, contrato_id, numero, competencia)
        if ja is None:
            cur = conn.execute(
                "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, "
                "valor_protocolado_centavos, valor_protocolado_origem) VALUES (?,?,?,?,'espelho_gerado',?,'espelho')",
                (contrato_id, numero, tipo, competencia, valor_centavos))
            auditoria.registrar(conn, usuario_id, "medicao.criar", "medicao", cur.lastrowid, None,
                                {"numero": numero, "tipo": tipo, "competencia": competencia,
                                 "estado": "espelho_gerado", "valor_protocolado_centavos": valor_centavos})
            return cur.lastrowid
        # Issue #289: a planilha/carta so' recebe espelho sem envio saindo, sem revisao pendente e na competencia dela
        # (a protocolada em diante cai na recusa de baixo)
        if ja["estado"] in (*ESTADOS_ANTES_DO_ESPELHO, *ESTADOS_ESPELHO):
            conferir_espelho_da_planilha(conn, dict(ja), numero, tipo, competencia)
        if ja["estado"] in ESTADOS_ANTES_DO_ESPELHO:
            # o pedido fica; sem pedido (prevista vazia), o valor do espelho entra como o de hoje
            pedido = ja["valor_protocolado_centavos"]
            novo = {"estado": "espelho_gerado", "competencia": competencia,
                    "valor_protocolado_centavos": valor_centavos if pedido is None else pedido,
                    "valor_protocolado_origem": "espelho" if pedido is None else ja["valor_protocolado_origem"]}
            cur = conn.execute(
                "UPDATE medicoes SET estado='espelho_gerado', competencia=?, valor_protocolado_centavos=?, "
                "valor_protocolado_origem=? WHERE id=? AND estado=?",
                (competencia, novo["valor_protocolado_centavos"], novo["valor_protocolado_origem"], ja["id"],
                 ja["estado"]))
            db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
            auditoria.registrar(conn, usuario_id, "medicao.estado", "medicao", ja["id"],
                                {k: ja[k] for k in novo}, {**novo, "valor_do_espelho_centavos": valor_centavos})
            if pedido is None:
                # o valor novo tem o evento proprio, como na medicao que nasce no espelho (linha do tempo)
                auditoria.registrar(conn, usuario_id, "medicao.valor_protocolado", "medicao", ja["id"],
                                    {"valor_protocolado_centavos": None},
                                    {"valor_protocolado_centavos": valor_centavos, "valor_protocolado_origem": "espelho"})
            return ja["id"]
        if ja["estado"] not in ESTADOS_ESPELHO:
            raise ValueError(f"{nome_medicao(numero, tipo)} já está {rotulo_estado(ja['estado'])}: o espelho não pode ser "
                             "gerado de novo depois de protocolada")
        # Issue #359 (decisao do dono de 03/11/2026): a versao nova volta a medicao a `espelho_gerado` ate' o envio
        # dela ao faturamento (marcar_espelho_enviado): a tela volta a pedir o envio, em vez de esperar a nota
        if valor_travado(ja) is not None:
            # o valor do espelho e' o travado (conferido em espelhos._calcular); o pedido nao muda
            cur = conn.execute("UPDATE medicoes SET competencia=?, estado='espelho_gerado' WHERE id=? AND estado=?",
                               (competencia, ja["id"], ja["estado"]))
            db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
            _registrar_volta_a_gerado(conn, usuario_id, ja)
            return ja["id"]
        cur = conn.execute("UPDATE medicoes SET valor_protocolado_centavos=?, valor_protocolado_origem='espelho', "
                           "competencia=?, estado='espelho_gerado' WHERE id=? AND estado=?",
                           (valor_centavos, competencia, ja["id"], ja["estado"]))
        db.exigir_uma_linha(cur, "Estado da medição mudou concorrentemente; tente novamente")
        _registrar_volta_a_gerado(conn, usuario_id, ja)
        auditoria.registrar(conn, usuario_id, "medicao.valor_protocolado", "medicao", ja["id"],
                            {"valor_protocolado_centavos": ja["valor_protocolado_centavos"]},
                            {"valor_protocolado_centavos": valor_centavos, "valor_protocolado_origem": "espelho"})
        return ja["id"]


def _registrar_volta_a_gerado(conn, usuario_id: int, ja) -> None:
    """A auditoria da volta de `espelho_enviado` a `espelho_gerado` pela versao nova do espelho (issue #359)."""
    if ja["estado"] == "espelho_enviado":
        auditoria.registrar(conn, usuario_id, "medicao.estado", "medicao", ja["id"], {"estado": "espelho_enviado"},
                            {"estado": "espelho_gerado", "motivo": "versão nova do espelho"})


# --- baixa da medicao prevista (migracao 105; decisao do dono no prototipo de 03/12/2026) -----------------------------

BAIXA = "medicao.baixa"
MOTIVO_BAIXA_MINIMO = 3
SEM_MOTIVO_BAIXA = "Informe o motivo."
# a prevista com baixa sai da Fila de Medicoes e da Inicio: toda leitura usa esta condicao (a baixa so' vale enquanto
# a medicao esta' prevista; a que seguiu depois volta a contar)
SQL_COM_BAIXA = "estado='prevista' AND baixa_em IS NOT NULL"
SEM_BAIXA_COM_NOTA = ("tem nota fiscal ligada: a nota é dinheiro a receber e a medição não recebe baixa "
                      "(desfaça o vínculo da nota antes)")


def ids_com_baixa(conn) -> set[int]:
    """As medicoes com baixa, pela definicao unica (`SQL_COM_BAIXA`), para quem filtra em Python e nao no SQL: a Fila,
    o Mes e os 12 meses (`fila_medicoes.com_baixa`). As consultas daqui usam `SQL_COM_BAIXA` direto no WHERE."""
    return {r[0] for r in conn.execute(f"SELECT id FROM medicoes WHERE {SQL_COM_BAIXA}")}


def dar_baixa(conn, usuario_id: int, medicao_id: int, motivo: str) -> None:
    """"Dar baixa" na medicao prevista (so' a administracao; a rota confere o perfil): grava quando, quem e o motivo, e
    o evento na auditoria. Recusa (ValueError) o motivo curto, a medicao fora de `prevista`, a que tem nota fiscal
    ligada, a que ja' foi enviada ao orgao (o reajuste prevista com o pedido congelado pelo envio da execucao) e a que
    ja' tem baixa."""
    motivo = (motivo or "").strip()
    if len(motivo) < MOTIVO_BAIXA_MINIMO:
        raise ValueError(SEM_MOTIVO_BAIXA)
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] != "prevista":
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} está {rotulo_estado(m['estado'])}: "
                             "só a medição prevista recebe baixa")
        # a prevista com nota ligada (vinculo ativo) ja' e' dinheiro: a baixa esconderia a nota da Inicio e da fila
        if conn.execute("SELECT 1 FROM nf_alocacoes WHERE medicao_id=? AND desfeita_em IS NULL LIMIT 1",
                        (medicao_id,)).fetchone():
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} {SEM_BAIXA_COM_NOTA}")
        # o envio ao orgao (`planilha_enviada_em`, que congela o pedido do reajuste prevista) ja' saiu da casa: a baixa
        # diria que a obra nao mediu numa competencia cujo pedido o orgao recebeu
        if m["planilha_enviada_em"]:
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} já foi enviada ao órgão em "
                             f"{_data_br(m['planilha_enviada_em'][:10])}: a baixa não vale para ela")
        if m["baixa_em"]:
            raise ValueError(f"{nome_medicao(m['numero'], m['tipo'])} já tem baixa desde "
                             f"{tempo.para_local(datetime.datetime.fromisoformat(m['baixa_em'])):%d/%m/%Y}")
        cur = conn.execute("UPDATE medicoes SET baixa_em=datetime('now'), baixa_por=?, baixa_motivo=? "
                           "WHERE id=? AND estado='prevista' AND baixa_em IS NULL", (usuario_id, motivo, medicao_id))
        db.exigir_uma_linha(cur, "A medição mudou enquanto a baixa era registrada: confira e tente de novo")
        novo = conn.execute("SELECT baixa_em FROM medicoes WHERE id=?", (medicao_id,)).fetchone()["baixa_em"]
        auditoria.registrar(conn, usuario_id, BAIXA, "medicao", medicao_id,
                            {"estado": "prevista", "baixa_em": None, "baixa_por": None, "baixa_motivo": None},
                            {"estado": "prevista", "baixa_em": novo, "baixa_por": usuario_id, "baixa_motivo": motivo,
                             "competencia": m["competencia"]})


def baixadas_na_competencia(conn, competencia: str) -> set[int]:
    """As obras cuja medicao de execucao ou de projeto prevista para `competencia` recebeu baixa e que nao tem outra
    medicao de execucao ou de projeto que conte nela: a obra nao mediu no mes e sai do "sem medicao" (o "Iniciar" da
    Fila de Medicoes, o quadro do mes) e das obras ativas da Inicio naquela competencia."""
    return {r[0] for r in conn.execute(
        f"SELECT DISTINCT contrato_id FROM medicoes WHERE competencia=? AND tipo IN ('execucao','projeto') AND "
        f"{SQL_COM_BAIXA} AND contrato_id NOT IN (SELECT contrato_id FROM medicoes WHERE competencia=? "
        "AND tipo IN ('execucao','projeto') AND estado NOT IN ('prevista','cancelada','desistida'))",
        (competencia, competencia))}


def marcar_espelho_enviado(conn, usuario_id: int, medicao_id: int) -> None:
    """Transicao do SISTEMA no ato do envio ao faturamento. Ja' enviado: nada a fazer."""
    with db.mutacao(conn):
        cur = conn.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id=? AND estado='espelho_gerado'",
                           (medicao_id,))
        if cur.rowcount == 1:
            auditoria.registrar(conn, usuario_id, "medicao.estado", "medicao", medicao_id,
                                {"estado": "espelho_gerado"}, {"estado": "espelho_enviado"})


# --- bloco 6: lista de medicoes em andamento (spec §10.2) -------------------------------------------

def titulo(m: dict) -> str:
    """"23ª Medição", "Reajuste da 23ª Medição", "3ª Medição de Projeto" (era `protocolo.titulo`)."""
    if m["tipo"] == "reajuste":
        return f"Reajuste da {m['numero']}ª Medição"
    return f"{m['numero']}ª Medição" + (" de Projeto" if m["tipo"] == "projeto" else "")


# Os estados de "em andamento" e o passo de cada um na barra da pagina da medicao (#653: o proximo passo diz o NOME do
# passo, o mesmo vocabulario em toda tela). O valor daqui e' o do fluxo completo; `em_andamento` devolve o da medicao,
# que na obra sem planilha/carta comeca em "Espelhos" e, na MT-PAR (#753), em "Análise do órgão", o passo do boletim
# (`passo_do_estado`).
PROXIMO_PASSO = {"planilha_gerada": "Planilha e carta", "planilha_enviada": "Análise do órgão",
                 "boletim_recebido": "Espelhos", "espelho_gerado": "Espelhos", "espelho_enviado": "Notas",
                 "nota_emitida": "Envio da nota", "protocolada": "Pagamento", "nf_emitida": "Pagamento"}


# Issue #914 (decisao do dono de 26/11/2026): a medicao com a nota protocolada mais de uma vez (reapresentada) conta o
# tempo parado, o atraso e a data esperada do PRIMEIRO protocolo da nota, em todas as telas, como o prazo do orgao
# (docs/adr/0007). O ultimo envio e' informacao da linha, nunca ponto de partida de conta.
SQL_PRIMEIRO_PROTOCOLO = ("(SELECT MIN(p.data) FROM medicao_protocolos p WHERE p.medicao_id=m.id AND p.etapa='nota' "
                          "AND p.desfeita_em IS NULL)")


def revisoes_do_protocolo(conn, medicao_id: int | None = None) -> dict[int, dict]:
    """Medicao reapresentada -> em que revisao a cobranca esta' (issue #914): a data do primeiro protocolo da nota,
    quantas vezes foi reapresentada e a data do ultimo envio. A UNICA leitura da revisao: a fila de Medicoes, o Resumo
    das medicoes e a pagina Em aberto a mostram no tempo parado (`fila_medicoes._parada`).

    Reapresentar e' protocolar a nota de novo, noutro dia (o novo oficio, `ESTADOS_DE_NOVO_PROTOCOLO`): conta cada dia
    de protocolo depois do primeiro. Duas linhas de protocolo no mesmo dia sao o mesmo envio registrado duas vezes (o
    do sistema e o da carga do cadastro), nao uma reapresentacao. O protocolo desfeito (docs/adr/0006) nao conta. A
    medicao com um dia de protocolo so' fica fora do dicionario: a linha dela nao ganha nada. Com `medicao_id`, so'
    ela (a pagina da medicao)."""
    return {r["medicao_id"]: {"primeiro_protocolo_em": r["primeiro"], "reapresentacoes": r["dias"] - 1,
                              "ultimo_envio_em": r["ultimo"]}
            for r in conn.execute(
                "SELECT medicao_id, MIN(data) AS primeiro, MAX(data) AS ultimo, COUNT(DISTINCT data) AS dias "
                "FROM medicao_protocolos WHERE etapa='nota' AND desfeita_em IS NULL AND data IS NOT NULL "
                "AND (? IS NULL OR medicao_id=?) GROUP BY medicao_id HAVING COUNT(DISTINCT data) > 1",
                (medicao_id, medicao_id))}


def em_andamento(conn, contrato_id: int | None = None, estado: str | None = None) -> list[dict]:
    """Medicoes entre o espelho e o pagamento, com o proximo passo e a data do ultimo marco. O marco do protocolo e' o
    PRIMEIRO protocolo da nota (issue #914, `SQL_PRIMEIRO_PROTOCOLO`)."""
    sql = (f"SELECT m.*, {nome_obra.COLUNAS}, o.familia, {SQL_PRIMEIRO_PROTOCOLO} AS protocolado_em, {SQL_VALOR} AS valor "
           "FROM medicoes m JOIN contratos c ON c.id=m.contrato_id LEFT JOIN orgaos o ON o.id=c.orgao_id "
           f"WHERE m.estado IN ({','.join('?' * len(PROXIMO_PASSO))})")
    args: list = list(PROXIMO_PASSO)
    if contrato_id is not None:
        sql += " AND m.contrato_id=?"
        args.append(contrato_id)
    if estado is not None:
        sql += " AND m.estado=?"
        args.append(estado)
    out = []
    linhas = conn.execute(sql + f" ORDER BY {nome_obra.SQL_OBRA}, c.id, m.numero DESC, m.tipo", args).fetchall()
    passos_de = passos_das_medicoes(conn)
    voltas = voltas_de_passo(conn, contrato_id)
    for r in linhas:
        passos = passos_de(r)
        passo = passo_da_vez(r, passos, voltas)
        volta = voltas.get(r["id"])
        volta = volta if volta and volta["passo"] == passo else None
        # dia de Cuiaba (`_dia`) nos marcos e no criado_em: carimbo UTC das 20h as 24h cairia no dia seguinte
        brutos = [r["espelho_em"], r["nota_emitida_em"], r["protocolado_em"]]
        # marcos do motor so' no estado deles: atesto/glosa posterior numa medicao adiante nao rebaixa o "desde"
        if r["estado"] == "planilha_enviada":
            brutos.append(r["planilha_enviada_em"])
            brutos.append(volta and volta["em"])
        if r["estado"] == "boletim_recebido":
            brutos.append(r["atestado_em"])
        marcos = [d.isoformat() for d in map(_dia, brutos) if d]
        criado = _dia(r["criado_em"])
        out.append({"id": r["id"], "contrato_id": r["contrato_id"],
                    **nome_obra.campos(r), "numero": r["numero"], "tipo": r["tipo"],
                    "titulo": titulo(r), "competencia": r["competencia"], "estado": r["estado"],
                    # #284: o valor da linha e' o que vale para a nota (aprovado, senao pedido), em todo estado
                    "valor_centavos": r["valor"],
                    # #653: o nome do passo da vez (os seis de `PASSOS`), e o passo com o numero para a ancora
                    "proximo_passo": PASSOS[passo - 1], "passo": {"numero": passo, "nome": PASSOS[passo - 1]},
                    "desde": max(marcos) if marcos else (criado.isoformat() if criado else ""),
                    # os marcos crus, para quem precisa do marco da SITUACAO e nao do mais recente (resumo abaixo)
                    "espelho_em": r["espelho_em"], "nota_emitida_em": r["nota_emitida_em"],
                    "protocolado_em": r["protocolado_em"], "planilha_enviada_em": r["planilha_enviada_em"],
                    "atestado_em": r["atestado_em"],
                    # a vez que voltou a' Lotufo sem mudar o estado (`voltas_de_passo`): o passo e desde quando
                    "volta": volta, "nota_a_validar": bool(volta) and passo == PASSO_NOTAS,
                    # #743: a nota emitida na obra sem o passo "Envio da nota" ja' espera o pagamento
                    "recebe_sem_protocolo": recebe_sem_protocolo(r["estado"], passos)})
    return out


# --- pagina Medicoes com abas (09/10/2026, prototipo aprovado pelo dono) ---------------------------------
# Estado -> situacao, que e' a aba da pagina. As chaves sao as do PROXIMO_PASSO: "em andamento" continua sendo um
# lugar so' (o teste confere). `nf_emitida` e' o legado do bloco 3 (o remapeamento leva a zero) e espera o orgao
# como a protocolada. `prevista` (criada pelo cronograma, sem espelho) fica de fora DE PROPOSITO: a obra com so'
# uma prevista esta' "sem medicao aberta" (decisao do dono).
SITUACAO = {"planilha_gerada": "planilha-gerada", "planilha_enviada": "planilha-enviada",
            "boletim_recebido": "boletim-recebido", "espelho_gerado": "faturamento", "espelho_enviado": "aguardando-nota", "nota_emitida": "enviar-nota",
            "protocolada": "aguardando-pagamento", "nf_emitida": "aguardando-pagamento"}
ORDEM_SITUACAO = ("planilha-gerada", "planilha-enviada", "boletim-recebido", "faturamento", "aguardando-nota", "enviar-nota", "aguardando-pagamento")

# O selo de passo da linha (#653) e' o da barra de passos da pagina da medicao (`PASSOS`, os seis nomes), o mesmo do
# quadro do mes. "Com quem": so' a analise do orgao (planilha enviada) e o pagamento estao com o orgao.
SITUACOES_COM_O_ORGAO = ("planilha-enviada", "aguardando-pagamento")

# Sigla curta do contratante pela chave do orgao no cadastro (orgaos.chave). A SINFRA sai da familia, com a
# superintendencia ao lado; o que nao estiver aqui aparece com o nome do cadastro, sem sigla inventada.
SIGLA_ORGAO = {"mtpar": "MTPAR", "ses-mt": "SES-MT", "pref-cuiaba": "Pref. Cuiabá", "pref-vg": "Pref. Várzea Grande",
               "rota-do-oeste": "Rota do Oeste"}


def contratante(familia: str | None, chave: str | None, nome: str | None, orgao_texto: str | None) -> tuple[str, str | None]:
    """(sigla, sub-orgao): ("SINFRA", "SUEF II"), ("MTPAR", None). O cadastro escreve "SINFRA - SUEF II" e
    "SINFRA - SUPU (Pavimentação Urbana)": a superintendencia e' o que vem depois do traco, sem o parentese.
    Contrato sem orgao no cadastro (anterior ao bloco 1) fica com o texto livre do proprio contrato."""
    if familia == "sinfra":
        sub = (nome or "").split(" - ", 1)[1].split(" (")[0].strip() if " - " in (nome or "") else ""
        return "SINFRA", sub or None
    if chave in SIGLA_ORGAO:
        return SIGLA_ORGAO[chave], None
    return nome or orgao_texto or "sem contratante", None


def _dia(valor: str | None) -> datetime.date | None:
    """Data do negocio (Cuiaba). So' a data ("2026-10-08": nota, protocolo) ja' e' do negocio; carimbo com hora
    (criado_em do espelho, enviado_em do e-mail) e' UTC do SQLite e vira o dia local (app/tempo.py)."""
    if not valor:
        return None
    try:
        if len(valor) <= 10:
            return datetime.date.fromisoformat(valor)
        return tempo.para_local(datetime.datetime.fromisoformat(valor.replace("Z", ""))).date()
    except ValueError:
        return None


def _obras_com_contratante(conn) -> dict[int, dict]:
    """Todo contrato com o nome da obra, o estado e o contratante (sigla e sub-orgao de `contratante`)."""
    obras = {r["id"]: dict(r) for r in conn.execute(
        f"SELECT c.id, c.estado, {nome_obra.SQL}, c.nome_curto, c.orgao AS orgao_texto, "
        "c.encerramento_iniciado_em, o.familia, o.chave, o.nome FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id")}
    for o in obras.values():
        o["contratante"], o["orgao_sub"] = contratante(o["familia"], o["chave"], o["nome"], o["orgao_texto"])
    return obras


def linhas_em_andamento(conn, hoje: datetime.date | None = None, obras: dict[int, dict] | None = None,
                        andamento: list[dict] | None = None) -> list[dict]:
    """As medicoes em andamento, uma linha por medicao (ou por par medicao + reajuste), na ordem das situacoes.
    `obras` e `andamento` sao os de `_obras_com_contratante` e `em_andamento`, para quem ja' os leu.

    "Parada ha'" conta do marco da SITUACAO ATUAL, nunca do criado_em (lancar a medicao nao e' marco de nada):
    enviar ao faturamento = o espelho vigente gerado; aguardando nota = o e-mail ao faturamento; enviar nota = a
    emissao da nota; a planilha/carta enviada com revisao por enviar = o registro da revisao; a nota que espera o
    "Validar" = o dia em que o PDF dela chegou; aguardando pagamento = o PRIMEIRO envio ao orgao (o primeiro protocolo da nota, issue #914) ou,
    na obra sem o passo "Envio da nota" (#743), a emissao da nota. Sem marco, `dias` nulo ("—"). `revisao` e' a de
    `revisoes_do_protocolo` (nula na medicao que nao foi reapresentada).

    Medicao e reajuste da mesma obra, numero e competencia, na mesma situacao, viram UMA linha ("24ª Medição +
    Reajuste") com o valor somado e o marco mais antigo dos dois (sem a execucao, o projeto faz o papel dela,
    `outra_metade`); o resto (projeto com execucao, reajuste em outra situacao)
    fica em linha propria, com o titulo de sempre. Aguardando o pagamento, o par so' vira uma linha quando os dois
    tem o mesmo marco e a mesma revisao (issue #914): protocolados em dias diferentes, ou um reapresentado e o outro
    nao, cada um conta os proprios dias e tem a propria data esperada, e a linha unica mostraria de um o que e' do
    outro (a pagina Em aberto, que lista nota a nota, os mostraria diferentes). Pela mesma razao, a revisao por enviar
    de so' uma das metades, com o reajuste de envio proprio, separa as duas (`revisao_de_uma_metade`)."""
    hoje = hoje or tempo.hoje_local()
    obras = _obras_com_contratante(conn) if obras is None else obras
    andamento = em_andamento(conn) if andamento is None else andamento
    # marcos que a tabela medicoes nao guarda: o espelho VIGENTE (o substituido nao conta) e o e-mail do envio
    espelho_de = dict(conn.execute(
        "SELECT em.medicao_id, MAX(e.criado_em) FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "WHERE e.situacao='vigente' GROUP BY em.medicao_id").fetchall())
    envio_de = dict(conn.execute(
        "SELECT en.medicao_id, MAX(v.enviado_em) FROM envio_medicoes en JOIN envios v ON v.id=en.envio_id "
        "GROUP BY en.medicao_id").fetchall())
    # issue #798: o envio do espelho vigente registrado como feito por fora (o dia informado)
    externo_de = dict(conn.execute(
        "SELECT em.medicao_id, MAX(e.envio_externo_em) FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "WHERE e.situacao='vigente' AND e.envio_externo_em IS NOT NULL GROUP BY em.medicao_id").fetchall())
    # issue #1029: o espelho feito fora do sistema (o dia informado), sem espelho do sistema
    fora_de = dict(conn.execute("SELECT medicao_id, feito_em FROM medicao_espelhos_fora").fetchall())

    planilha_de = dict(conn.execute("SELECT medicao_id, MIN(criado_em) FROM medicao_planilhas GROUP BY medicao_id").fetchall())
    revisoes = revisoes_do_protocolo(conn)
    passos_de = passos_das_medicoes(conn)

    def marco(m: dict) -> datetime.date | None:
        # os tres estados do motor (spec motores §2.1): o marco e' o do proprio estado
        if m["estado"] == "planilha_gerada":
            return _dia(planilha_de.get(m["id"]))
        if m["estado"] == "planilha_enviada":
            # gate Sol (PR #553): a revisao enviada recomeca a conta do passo 2. #925: o mesmo dia do "com o orgao ha" do
            # painel do passo (`api_medicoes._ultimo_envio_planilha`), para a faixa, a lista e o painel dizerem o mesmo
            from app import planilha_envio      # import local: planilha_envio importa este modulo
            dias = [d for d in (_dia(e["enviado_em"]) for e in planilha_envio.envios(conn, m["id"])) if d]
            return max(dias) if dias else _dia(m["planilha_enviada_em"])
        if m["estado"] == "boletim_recebido":
            return _dia(m["atestado_em"])
        if m["estado"] == "espelho_gerado":
            return _dia(espelho_de.get(m["id"])) or _dia(m["espelho_em"])
        if m["estado"] == "espelho_enviado":
            # o mais recente entre o e-mail do sistema e o envio por fora registrado
            dias = [d for d in (_dia(envio_de.get(m["id"])), _dia(externo_de.get(m["id"])), _dia(fora_de.get(m["id"])))
                    if d]
            return max(dias) if dias else None
        if m["estado"] == "nota_emitida":
            return _dia(m["nota_emitida_em"])
        return _dia(m["protocolado_em"])

    grupos: dict[tuple, list[dict]] = {}
    for m in andamento:
        # #743: a nota emitida na obra sem o passo "Envio da nota" esta' com o orgao, aguardando o pagamento desde a
        # emissao da nota (o marco do estado, acima)
        situacao = "aguardando-pagamento" if m.get("recebe_sem_protocolo") else SITUACAO[m["estado"]]
        grupos.setdefault((m["contrato_id"], m["numero"], m["competencia"], situacao), []).append(m)
    linhas = []
    for (cid, _numero, _comp, situacao), ms in grupos.items():
        tipos = {m["tipo"]: m for m in ms}
        # (contrato, numero, tipo) e' UNIQUE: no grupo ha' no maximo uma de cada tipo
        par = [tipos["execucao"], tipos["reajuste"]] if {"execucao", "reajuste"} <= set(tipos) else []
        # 09/12/2026 (decisao do dono): sem execucao de mesmo nº e competencia, o projeto e' o par do reajuste
        if not par and {"projeto", "reajuste"} <= set(tipos):
            o = outra_metade(conn, tipos["reajuste"])
            par = [tipos["projeto"], tipos["reajuste"]] if o is not None and o["id"] == tipos["projeto"]["id"] else []
        # #914: aguardando o pagamento, so' o par com o mesmo marco e a mesma revisao (ver o texto da funcao)
        if par and situacao == "aguardando-pagamento" and (
                marco(par[0]) != marco(par[1]) or revisoes.get(par[0]["id"]) != revisoes.get(par[1]["id"])):
            par = []
        if par and revisao_de_uma_metade(par, passos_de, {m["id"]: m["volta"] for m in par}):
            par = []
        partes = ([par] if par else []) + [[m] for m in ms if m not in par]
        for p in partes:
            principal = p[0]
            # a vez que voltou a' Lotufo conta do dia da volta: o da chegada da nota que espera o "Validar", mesmo com o
            # espelho mandado de novo depois dela; o do registro da revisao, nunca antes do ultimo envio
            voltas = [_dia(m["volta"]["em"]) if m["volta"]["passo"] == PASSO_NOTAS
                      else max(filter(None, (marco(m), _dia(m["volta"]["em"])))) for m in p if m["volta"]]
            datas = voltas or [d for d in (marco(m) for m in p) if d]
            valores = [m["valor_centavos"] for m in p if m["valor_centavos"] is not None]
            d = min(datas) if datas else None
            o = obras.get(cid, {})
            linhas.append({
                "situacao": situacao, "contrato_id": cid, **nome_obra.repassar(principal),
                "contratante": o.get("contratante"), "orgao_sub": o.get("orgao_sub"),
                "medicao_id": principal["id"], "medicao_ids": [m["id"] for m in p],
                "numero": principal["numero"], "competencia": principal["competencia"],
                "titulo": f"{principal['titulo']} + Reajuste" if len(p) == 2 else principal["titulo"],
                "proximo_passo": principal["proximo_passo"],
                # medicao + reajuste na mesma linha: o passo da menos adiantada
                "passo": min((m["passo"] for m in p), key=lambda x: x["numero"]),
                "com_quem": "Órgão" if situacao in SITUACOES_COM_O_ORGAO and not voltas else "Lotufo",
                "valor_centavos": sum(valores) if valores else None,
                "nota_a_validar": any(m["nota_a_validar"] for m in p),
                "marco": d.isoformat() if d else None, "dias": (hoje - d).days if d else None,
                # #914: a revisao so' acompanha a linha que espera o pagamento (o par, so' com a mesma, acima)
                "revisao": revisoes.get(principal["id"]) if situacao == "aguardando-pagamento" else None})
    linhas.sort(key=lambda x: (ORDEM_SITUACAO.index(x["situacao"]), _chave_nome(x["obra"]), x["contrato_id"],
                               -x["numero"], x["titulo"]))
    return linhas


def resumo(conn, hoje: datetime.date | None = None, mes: str | None = None, com_siga: bool = True) -> dict:
    """Pagina Medicoes: as obras ativas (com o que a janela "Iniciar" precisa), o quadro do mes e as medicoes abertas
    de competencias anteriores. Issue #699: `contagens` e `linhas` sairam da resposta (nenhuma tela as lia); as linhas
    de "em andamento" seguem em `linhas_em_andamento`, de onde saem os meses anteriores. `com_siga` (#853): sem ele,
    o quadro nao le o SIGA e o `siga` de todo passo vem nulo (quem nao tem `ver_siga`)."""
    hoje = hoje or tempo.hoje_local()
    mes = mes or hoje.strftime("%Y-%m")   # o mes de "Iniciar medicao" (#507): as obras sem medicao NESTA competencia
    obras = _obras_com_contratante(conn)
    andamento = em_andamento(conn)
    linhas = linhas_em_andamento(conn, hoje, obras, andamento)

    abertas = {x["contrato_id"] for x in linhas}
    # #151 (15/10/2026): a janela "Iniciar processo" mostra a medicao aberta (id, numero e passo), a prevista (numero e
    # competencia) e a ultima de cada serie. Serie de execucao = execucao + reajuste (o reajuste acompanha o numero);
    # a de Projeto so' existe na obra que ja' teve uma medicao de Projeto.
    prevista_serie: dict[tuple[int, bool], dict] = {}
    teve_projeto: set[int] = set()
    # a prevista com baixa (migracao 105) nao se abre pelo "Iniciar": a obra nao mediu naquela competencia
    for r in conn.execute("SELECT contrato_id, id, numero, tipo, competencia FROM medicoes WHERE estado='prevista' "
                          f"AND NOT ({SQL_COM_BAIXA}) AND tipo IN ('execucao','projeto') ORDER BY competencia, numero, id"):
        # a prevista de reajuste (lancada a mao) nao e' a da serie: abriria o reajuste no lugar da execucao
        chave = (r["contrato_id"], r["tipo"] == "projeto")
        if chave not in prevista_serie:   # a mais antiga da serie
            prevista_serie[chave] = {"id": r["id"], "numero": r["numero"], "competencia": r["competencia"]}
        if chave[1]:
            teve_projeto.add(r["contrato_id"])
    aberta_de: dict[tuple[int, bool], dict] = {}
    for m in andamento:
        chave = (m["contrato_id"], m["tipo"] == "projeto")
        atual = aberta_de.get(chave)
        # a de execucao vence o reajuste do mesmo numero; entre numeros, a maior
        if atual is None or (m["numero"], m["tipo"] == "execucao") > (atual["numero"], atual["tipo"] == "execucao"):
            aberta_de[chave] = m
    ultima_serie: dict[tuple[int, bool], dict] = {}
    for r in conn.execute("SELECT contrato_id, numero, tipo, competencia FROM medicoes "
                          "WHERE estado NOT IN ('prevista', 'cancelada', 'desistida') ORDER BY numero, id"):
        if r["tipo"] == "reajuste":
            continue
        projeto = r["tipo"] == "projeto"
        if projeto:
            teve_projeto.add(r["contrato_id"])
        ultima_serie[(r["contrato_id"], projeto)] = {"numero": r["numero"], "competencia": r["competencia"]}

    def serie(cid: int, projeto: bool) -> dict:
        m = aberta_de.get((cid, projeto))
        p = prevista_serie.get((cid, projeto))
        return {"prevista_id": p["id"] if p else None, "prevista_numero": p["numero"] if p else None,
                "prevista_competencia": p["competencia"] if p else None,
                "aberta_id": m["id"] if m else None, "aberta_numero": m["numero"] if m else None,
                "aberta_passo": m["proximo_passo"] if m else None, "ultima": ultima_serie.get((cid, projeto))}

    prevista_de: dict[int, int] = {}
    prevista_dados: dict[int, dict] = {}   # a MESMA medicao de prevista_de: o rotulo e o link da aba nao divergem
    for r in conn.execute("SELECT contrato_id, id, numero, tipo, competencia FROM medicoes WHERE estado='prevista' "
                          f"AND NOT ({SQL_COM_BAIXA}) AND tipo IN ('execucao','projeto') "
                          "ORDER BY competencia, tipo='projeto', numero, id"):
        if r["contrato_id"] not in prevista_de:
            prevista_de[r["contrato_id"]] = r["id"]
            prevista_dados[r["contrato_id"]] = {"numero": r["numero"], "tipo": r["tipo"], "competencia": r["competencia"]}
    # #154: ultima medicao de execucao ou projeto (o reajuste repete o numero da execucao; a prevista, a cancelada e
    # a desistida nao contam), com o tipo. Execucao e projeto sao series de numeracao PROPRIAS: a proxima e' a
    # prevista, ou a seguinte ao maior numero da serie de execucao (a cancelada tambem ocupa o numero); so' a obra
    # que nao tem execucao segue a serie de projeto.
    ultima_de: dict[int, dict] = {}
    ultima_info: dict[int, dict] = {}   # #507: a mesma medicao, com o estado e o valor, para o "Ultima medicao" da tela
    for r in conn.execute("SELECT contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                          "valor_protocolado_origem, valor_atestado_centavos FROM medicoes WHERE tipo IN ('execucao','projeto') "
                          "AND estado NOT IN ('prevista','cancelada','desistida') ORDER BY competencia DESC, numero DESC"):
        if r["contrato_id"] in ultima_de:
            continue
        ultima_de[r["contrato_id"]] = {"numero": r["numero"], "tipo": r["tipo"], "competencia": r["competencia"]}
        ultima_info[r["contrato_id"]] = {**ultima_de[r["contrato_id"]], "estado": r["estado"],
                                         "valor_centavos": (valor_travado(r) or (r["valor_protocolado_centavos"],))[0]}
    # #507: a obra ja' tem medicao NESTA competencia, na serie que a tela oferece (execucao ou projeto; o reajuste acompanha
    # a execucao e sozinho nao conta): a prevista, a cancelada e a desistida nao contam. Leblon com a 29ª esperando
    # pagamento e sem a 30ª do mes continua "sem medicao no mes".
    com_medicao_no_mes = {(r[0], r[1]) for r in conn.execute(
        "SELECT DISTINCT contrato_id, tipo FROM medicoes WHERE competencia=? AND tipo IN ('execucao','projeto') "
        "AND estado NOT IN ('prevista','cancelada','desistida')", (mes,))}
    # a obra cuja prevista do mes recebeu baixa (migracao 105) nao mediu nele: nao fica "sem medicao no mes"
    baixadas = baixadas_na_competencia(conn, mes)
    maior = {(r[0], r[1]): r[2] for r in conn.execute(
        "SELECT contrato_id, tipo, MAX(numero) FROM medicoes WHERE tipo IN ('execucao','projeto') GROUP BY contrato_id, tipo")}

    def proxima(cid: int) -> tuple[int, str]:
        if cid in prevista_dados:
            p = prevista_dados[cid]
            return p["numero"], "projeto" if p["tipo"] == "projeto" else "execucao"
        if (cid, "execucao") in maior or (cid, "projeto") not in maior:
            return maior.get((cid, "execucao"), 0) + 1, "execucao"
        return maior[(cid, "projeto")] + 1, "projeto"

    def ha_dias(competencia: str) -> int:
        """Dias desde o FIM da competencia; competencia ainda em curso: 0 ("hoje"), como no prototipo."""
        ano, mes = int(competencia[:4]), int(competencia[5:7])
        return max(0, (hoje - datetime.date(ano, mes, calendar.monthrange(ano, mes)[1])).days)
    sem_fluxo_medicao = sem_fluxo(conn)
    ativas = sorted((o for o in obras.values() if o["estado"] == "ativo"), key=lambda o: _chave_nome(o["obra"]))
    # `nome_curto`: a janela "Iniciar" filtra tambem pelo nome de antes, que o nome da tela pode nao trazer
    lista_obras = [{"contrato_id": o["id"], **nome_obra.repassar(o), "nome_curto": o["nome_curto"],
                    "contratante": o["contratante"],
                    "orgao_sub": o["orgao_sub"], "aberta": o["id"] in abertas,
                    "prevista_id": prevista_de.get(o["id"]),
                    # #151: cada serie no seu bloco; o `prevista_id` e a `ultima` de fora sao os da aba Sem medicao (#154)
                    "execucao": serie(o["id"], False),
                    "projeto": serie(o["id"], True) if o["id"] in teve_projeto or (o["id"], True) in aberta_de else None,
                    # A-21 (10/10/2026): a obra em encerramento segue na lista (mede a final), mas a tela nao a
                    # conta como "obra ativa" (a definicao de `avisos.ativos`, a do Inicio)
                    "encerramento": bool(o["encerramento_iniciado_em"]),
                    "ultima": ultima_de.get(o["id"]), "ultima_medicao": ultima_info.get(o["id"]),
                    # A-21: a obra em encerramento nao e' ativa (o bloco `encerramento` acima): fica fora de "Iniciar medicao"
                    # #660: a obra sem fluxo de medicao no cadastro (`passos_medicao: []`) tambem
                    "sem_no_mes": not o["encerramento_iniciado_em"] and o["id"] not in sem_fluxo_medicao
                    and (o["id"], proxima(o["id"])[1]) not in com_medicao_no_mes and o["id"] not in baixadas,
                    "ha_dias": ha_dias(ultima_de[o["id"]]["competencia"]) if o["id"] in ultima_de else None,
                    "prevista": prevista_dados.get(o["id"]),
                    "proxima": proxima(o["id"])[0], "proxima_tipo": proxima(o["id"])[1]}
                   for o in ativas]
    return {"hoje": hoje.isoformat(), "mes": mes, "obras": lista_obras,
            "quadro": _quadro_do_mes(conn, mes, obras, sem_fluxo_medicao, hoje, com_siga),
            "anteriores": _meses_anteriores(mes, linhas)}


# --- quadro do mes (#643): uma linha por obra e uma coluna por passo, na competencia em trabalho --------------
# Os seis passos da barra da pagina da medicao (frontend/src/Passos.tsx, #508), com os mesmos nomes. 7 = recebida.
PASSOS = ("Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento")
_PASSO_DO_ESTADO = {"boletim_recebido": 3, "espelho_gerado": 3, "espelho_enviado": 4, "nota_emitida": 5,
                    "protocolada": 6, "nf_emitida": 6, "recebida": 7}
_ORDEM_SITUACAO_PASSO = ("futuro", "atual", "feito")     # do menos ao mais adiantado
_ORDEM_TIPO = ("execucao", "projeto", "reajuste")


# Issue #660: os nomes dos passos na chave `passos_medicao` do contrato no cadastro, na ordem de `PASSOS` (o passo N
# e' o de indice N-1).
CHAVES_PASSO = ("planilha", "analise", "espelhos", "notas", "envio_nota", "pagamento")
PASSO_ENVIO_NOTA = CHAVES_PASSO.index("envio_nota") + 1


def passo_do_estado(estado: str, passos) -> int:
    """O passo da vez pelo estado (o `passoDe` de Passos.tsx), entre os `passos` que a medicao tem (numeros, em
    ordem): o estado que cairia num passo ausente esta' no proximo que ela tem. 7 = recebida; 0 = encerrada."""
    n = 1 if estado in ("prevista", "planilha_gerada") else 2 if estado == "planilha_enviada" \
        else _PASSO_DO_ESTADO.get(estado, 0)
    if not 1 <= n <= 6:
        return n
    return next((p for p in passos if p >= n), passos[-1])


PASSO_PLANILHA, PASSO_NOTAS = 1, 4


def voltas_de_passo(conn, contrato_id: int | None = None) -> dict[int, dict]:
    """As medicoes cuja vez esta' com a Lotufo num passo que o estado nao diz, como na pagina da medicao:
    {medicao_id: {"passo", "em": o carimbo do que a trouxe}}. (1) A revisao da planilha/carta registrada e nao enviada:
    passo 1; o estado continua `planilha_enviada`, porque a versao anterior segue em analise. (2) A nota que espera o
    "Validar" (#996), com o espelho enviado ou com a nota emitida: passo Notas. A nota de uma metade vale para a outra
    (`outra_metade`) no mesmo estado: a pagina das duas e' uma so', e o "Validar" tambem. Nasce aqui para a Fila, o Mes
    e a pagina dizerem o mesmo, inclusive onde as metades ficam em linhas separadas. Com `contrato_id`, so' as da obra.
    A conta confere cada nota que espera, e a mesma resposta a pede ate' seis vezes (a Fila): dentro de
    `db.memo_de_leitura`, uma vez so'."""
    return db.lembrado(conn, ("voltas_de_passo", contrato_id), lambda: _voltas_de_passo(conn, contrato_id))


def _voltas_de_passo(conn, contrato_id: int | None) -> dict[int, dict]:
    from app import notas, planilha_envio       # import local: os dois importam este modulo
    das_notas = notas.a_validar_desde(conn, contrato_id)
    for mid, em in list(das_notas.items()):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
        outra = outra_metade(conn, m)
        if outra is not None and outra["estado"] == m["estado"]:
            das_notas.setdefault(outra["id"], em)
    return {**{i: {"passo": PASSO_NOTAS, "em": em} for i, em in das_notas.items()},
            **{i: {"passo": PASSO_PLANILHA, "em": em} for i, em in planilha_envio.revisoes_a_enviar(conn, contrato_id).items()}}


def revisao_de_uma_metade(par, passos_de, voltas: dict[int, dict | None]) -> bool:
    """O reajuste do `par` (principal, reajuste) tem planilha/carta e envio proprios (#966: so' ele, entre os reajustes,
    tem o passo "Planilha e carta") e so' uma das duas medicoes tem revisao por enviar: a outra segue com o orgao, e cada
    uma fica na propria linha. O reajuste que foi na carta da principal acompanha a revisao dela."""
    com_revisao = [(voltas.get(m["id"]) or {}).get("passo") == PASSO_PLANILHA for m in par]
    return any(com_revisao) and not all(com_revisao) and PASSO_PLANILHA in passos_de(par[1])


def passo_da_vez(m, passos, voltas: dict[int, dict]) -> int:
    """O `passo_do_estado`, com a volta que o estado nao guarda (`voltas_de_passo`)."""
    volta = voltas.get(m["id"])
    return volta["passo"] if volta and volta["passo"] in passos else passo_do_estado(m["estado"], passos)


def passos_do_cadastro(conn) -> dict[int, tuple[int, ...]]:
    """Issue #660: contrato -> os passos (numeros) da chave `passos_medicao` do cadastro. O contrato sem a chave nao
    entra (vale a familia do orgao); a tupla vazia e' a obra cujo fluxo da medicao nao e' feito pela empresa."""
    out = {}
    for r in conn.execute("SELECT id, passos_medicao FROM contratos WHERE passos_medicao IS NOT NULL"):
        try:
            nomes = json.loads(r[1])
        except ValueError:
            continue
        if isinstance(nomes, list):
            out[r[0]] = tuple(i + 1 for i, k in enumerate(CHAVES_PASSO) if k in nomes)
    return out


def sem_fluxo(conn) -> set[int]:
    """Issue #660: as obras com `passos_medicao: []` no cadastro: fora do quadro do mes e sem "Iniciar"."""
    return {cid for cid, passos in passos_do_cadastro(conn).items() if not passos}


def passos_das_medicoes(conn):
    """Devolve a funcao que diz os passos (numeros de `PASSOS`, em ordem) que a medicao tem. E' a UNICA decisao do
    servidor sobre isso (quadro do mes, proximo passo, pagina da medicao e da obra).

    Pela familia do orgao (#508): "Planilha e carta" e "Análise do órgão" so' na execucao ou no projeto, em orgao que
    recebe a planilha/carta, com a regra de espelho ativa ou a medicao ja' nascida da planilha. Na MT-PAR (#753) a
    medicao tem "Análise do órgão" sem "Planilha e carta": e' o passo do boletim assinado pelo fiscal. A chave
    `passos_medicao` do contrato (#660) tira dai' os passos que a obra nao tem; nao da' a' obra o passo que a familia
    nao tem. Com a lista vazia (obra sem fluxo) a medicao que ja' existe segue com os passos da familia."""
    from app import planilha_envio      # import local: planilha_envio importa este modulo
    regra_ativa = {r[0] for r in conn.execute("SELECT contrato_id FROM espelho_regras WHERE situacao='ativa'")}
    familia_de = {r[0]: r[1] for r in conn.execute(
        "SELECT c.id, o.familia FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id")}
    do_cadastro = passos_do_cadastro(conn)
    # #966: o reajuste atrasado, com planilha/carta propria, tem o passo como a principal
    reajuste_com_planilha = {r[0] for r in conn.execute(
        "SELECT DISTINCT p.medicao_id FROM medicao_planilhas p JOIN medicoes m ON m.id=p.medicao_id "
        "WHERE m.tipo='reajuste'")}

    def passos(m) -> tuple[int, ...]:
        com_planilha = ((m["tipo"] in ("execucao", "projeto") or (m["id"] if "id" in m.keys() else None) in reajuste_com_planilha)
                        and familia_de.get(m["contrato_id"]) not in planilha_envio.FAMILIAS_SEM_ENVIO
                        and (m["contrato_id"] in regra_ativa or m["estado"] in ESTADOS_PLANILHA
                             or bool(m["planilha_enviada_em"])))
        da_familia = tuple(range(1 if com_planilha else 3, 7))
        # #753: a MT-PAR tem o passo do boletim ("Análise do órgão") sem o da planilha/carta, em todo tipo de medicao
        # (o reajuste tem o PDF proprio)
        if not com_planilha and familia_de.get(m["contrato_id"]) in FAMILIAS_PASSO_BOLETIM:
            da_familia = (PASSO_BOLETIM, *da_familia)
        lista = do_cadastro.get(m["contrato_id"])
        return tuple(n for n in da_familia if n in lista) or da_familia if lista else da_familia
    return passos


def passos_da_obra(conn, contrato_id: int) -> tuple[int, ...]:
    """Os passos da medicao que a obra inicia agora (a prevista de execucao): a barra da pagina da medicao nova."""
    return passos_das_medicoes(conn)({"contrato_id": contrato_id, "tipo": "execucao", "estado": "prevista",
                                      "planilha_enviada_em": None})


def _datas_dos_passos(conn, m: dict) -> dict[int, datetime.date | None]:
    """O dia (Cuiaba) em que cada passo da medicao foi feito: o ultimo envio da planilha/carta, o boletim vigente, o
    e-mail do espelho vigente ao faturamento, a emissao da nota, o PRIMEIRO protocolo da nota (`protocolado_em` de quem
    chama, `SQL_PRIMEIRO_PROTOCOLO`, issue #914: o mesmo dia no quadro do mes e no Resumo das medicoes) e o
    recebimento."""
    from app import planilha_envio      # import local: planilha_envio importa este modulo
    envio = None
    if m["planilha_enviada_em"]:
        dias = [d for d in (_dia(e["enviado_em"]) for e in planilha_envio.envios(conn, m["id"])) if d]
        envio = max(dias) if dias else _dia(m["planilha_enviada_em"][:10])
    boletim = conn.execute(
        "SELECT atestado_em FROM medicao_atestos WHERE medicao_id=? AND (meio IS NOT NULL OR arquivo IS NOT NULL) "
        "AND atestado_em IS NOT NULL ORDER BY id DESC LIMIT 1", (m["id"],)).fetchone()
    espelho = conn.execute(
        # issue #798: sem e-mail do sistema, o dia do envio por fora registrado na versao vigente
        "SELECT COALESCE(v.enviado_em, e.envio_externo_em) FROM espelho_medicoes em JOIN espelhos e ON e.id=em.espelho_id "
        "LEFT JOIN envios v ON v.id=e.envio_id WHERE em.medicao_id=? AND e.situacao='vigente' "
        "ORDER BY e.versao DESC, e.id DESC LIMIT 1", (m["id"],)).fetchone()
    if espelho is None or espelho[0] is None:
        # issue #1029: sem espelho do sistema enviado, o dia do espelho feito fora do sistema registrado
        espelho = conn.execute("SELECT feito_em FROM medicao_espelhos_fora WHERE medicao_id=?", (m["id"],)).fetchone()
    return {1: envio, 2: _dia(boletim[0] if boletim else m["atestado_em"]), 3: _dia(espelho[0]) if espelho else None,
            4: _dia(m["nota_emitida_em"]), 5: _dia(m["protocolado_em"]), 6: _dia(m["recebida_em"])}


PASSOS_COM_SIGA = (2, 6)    # #664: o processo do orgao corre na Analise do orgao e no Pagamento


def obras_a_iniciar(conn, competencia: str, obras: dict[int, dict] | None = None,
                    sem_fluxo_medicao: set[int] | None = None) -> set[int]:
    """As obras "não iniciadas" na competencia: ativas (fora a em encerramento, A-21), com fluxo de medicao e sem nenhuma
    medicao que conte nela, de qualquer tipo (a prevista, a cancelada e a desistida nao contam; a prevista com baixa,
    migracao 105, conta: a obra nao mediu naquele mes). A Fila e a pagina da obra leem por `fila_medicoes.a_iniciar`."""
    obras = _obras_com_contratante(conn) if obras is None else obras
    com_medicao = {r[0] for r in conn.execute(
        "SELECT DISTINCT contrato_id FROM medicoes WHERE competencia=? "
        "AND estado NOT IN ('prevista','cancelada','desistida')", (competencia,))}
    fora = com_medicao | set(baixadas_na_competencia(conn, competencia)) | set(
        sem_fluxo(conn) if sem_fluxo_medicao is None else sem_fluxo_medicao)
    return {o["id"] for o in obras.values()
            if o["estado"] == "ativo" and not o["encerramento_iniciado_em"] and o["id"] not in fora}


def _quadro_do_mes(conn, mes: str, obras: dict[int, dict], sem_fluxo_medicao: set[int],
                   hoje: datetime.date, com_siga: bool = True) -> list[dict]:
    """Uma linha por obra ativa (e por obra, ativa ou nao, com medicao na competencia): cada passo com a situacao
    (feito, atual, futuro), o dia em que foi feito e a medicao que o passo da vez abre. Com mais de uma medicao na
    competencia (execucao e reajuste), cada passo mostra a menos adiantada; o passo feito leva o dia da ultima a
    fechar. A prevista, a cancelada e a desistida nao contam: a obra so' com elas esta' sem medicao (`iniciar`).
    A obra sem fluxo de medicao no cadastro (`passos_medicao: []`, #660) fica fora do quadro.
    `siga` (#664): no passo em que o processo do SIGA corre (`PASSOS_COM_SIGA`), a posicao do processo vivo ligado
    a' medicao que esta' nesse passo (setor, entrada e dias uteis no setor); None nos demais, e em todos sem `com_siga`
    (#853: a posicao do processo e' leitura do SIGA, de quem tem `ver_siga`)."""
    from app import siga                # import local: siga importa este modulo
    passos_de = passos_das_medicoes(conn)
    voltas = voltas_de_passo(conn)
    do_mes: dict[int, list[dict]] = {}
    a_iniciar = obras_a_iniciar(conn, mes, obras, sem_fluxo_medicao)
    for r in conn.execute(
            f"SELECT m.*, {SQL_APROVADO} AS aprovado_com_sinal, {SQL_PRIMEIRO_PROTOCOLO} AS protocolado_em FROM medicoes m "
            "WHERE m.competencia=? AND m.estado NOT IN ('prevista','cancelada','desistida')", (mes,)):
        do_mes.setdefault(r["contrato_id"], []).append(com_o_sinal(r))
    passo_de = {}       # medicao -> (passos que ela tem, passo da vez)
    for m in (m for ms in do_mes.values() for m in ms):
        tem = passos_de(m)
        passo_de[m["id"]] = (tem, passo_da_vez(m, tem, voltas))
    # #664: a posicao do processo vivo do SIGA, de uma vez, so' das medicoes que estao num passo em que o processo corre
    siga_de = siga.posicao_das_medicoes(
        conn, [i for i, (_, atual) in passo_de.items() if atual in PASSOS_COM_SIGA], hoje) if com_siga else {}
    quadro = []
    for o in sorted(obras.values(), key=lambda o: (_chave_nome(o["obra"]), o["id"])):
        ms = sorted(do_mes.get(o["id"], []), key=lambda m: (_ORDEM_TIPO.index(m["tipo"]), m["numero"], m["id"]))
        # sem medicao na competencia, so' a obra que tem o que iniciar
        if o["id"] in sem_fluxo_medicao or (not ms and o["id"] not in a_iniciar):
            continue
        # por medicao: (medicao, passos que ela tem, passo da vez, dia de cada passo)
        partes = [(m, *passo_de[m["id"]], _datas_dos_passos(conn, m)) for m in ms]
        passos = []
        for n in range(1, 7):
            nesse = [(m, atual, datas) for m, tem, atual, datas in partes if n in tem]
            if not nesse:
                continue
            situacoes = ["feito" if n < atual else "atual" if n == atual else "futuro" for _, atual, _ in nesse]
            situacao = min(situacoes, key=_ORDEM_SITUACAO_PASSO.index)
            dias = [datas[n] for _, _, datas in nesse if datas[n]] if situacao == "feito" else []
            da_vez = next((m["id"] for (m, _, _), s in zip(nesse, situacoes) if s == "atual"), None)
            # #664: o processo da medicao que esta' NESTE passo; com mais de uma (execucao e reajuste), o mais parado
            no_siga = [siga_de[m["id"]] for m, atual, _ in nesse if atual == n and m["id"] in siga_de]
            passos.append({"numero": n, "nome": PASSOS[n - 1], "situacao": situacao,
                           "data": max(dias).isoformat() if dias else None,
                           "medicao_id": da_vez if situacao == "atual" else None,
                           "siga": siga.mais_parado(no_siga)})
        pedidos = [m["valor_protocolado_centavos"] for m in ms if m["valor_protocolado_centavos"] is not None]
        aprovados = [m["valor_atestado_centavos"] for m in ms if m["valor_atestado_centavos"] is not None]
        quadro.append({"contrato_id": o["id"], **nome_obra.repassar(o), "contratante": o["contratante"],
                       "orgao_sub": o["orgao_sub"], "medicoes": [{"id": m["id"], "titulo": titulo(m)} for m in ms],
                       "passos": passos, "iniciar": not ms,
                       "pedido_centavos": sum(pedidos) if pedidos else None,
                       "aprovado_centavos": sum(aprovados) if aprovados else None})
    return quadro


def _meses_anteriores(mes: str, linhas: list[dict]) -> list[dict]:
    """As medicoes de competencias anteriores a do quadro ainda abertas (as linhas de "em andamento": medicao e
    reajuste na mesma situacao sao uma so'), da competencia mais antiga para a mais nova, com o passo da vez."""
    out = []
    for x in linhas:
        if not x["competencia"] or x["competencia"] >= mes:
            continue
        out.append({"contrato_id": x["contrato_id"], **nome_obra.repassar(x), "medicao_id": x["medicao_id"],
                    "titulo": x["titulo"], "numero": x["numero"], "competencia": x["competencia"],
                    "passo": x["passo"]})
    out.sort(key=lambda x: (x["competencia"], _chave_nome(x["obra"]), x["contrato_id"], -x["numero"], x["titulo"]))
    return out


def _chave_nome(nome: str | None) -> str:
    """Ordem alfabetica sem acento e sem caixa ("Estações" junto de "Estacoes", "5 Bairros" antes de "Alta")."""
    return unicodedata.normalize("NFKD", nome or "").encode("ascii", "ignore").decode().casefold()


# --- bloco 7: medicao final (spec §2, §7.4) ---------------------------------------------------------

def marcar_final(conn, usuario_id: int, medicao_id: int, data: str | None = None) -> None:
    """A medicao final poe o contrato em encerramento (se ainda nao estava), com auditoria nos dois. Sem `data` (a janela
    nao tem o campo) vale hoje, sem conferir o periodo: a final pode ser marcada antes de o mes dela comecar."""
    with db.mutacao(conn):
        m = detalhe(conn, medicao_id)
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"Medição {m['estado']} não pode ser a final")
        if data is None:
            data = tempo.hoje_local().isoformat()
        else:
            tempo.conferir_data_digitada(datetime.date.fromisoformat(data), "A data da medição final",
                                         desde=inicio_do_periodo(m))
        conn.execute("UPDATE medicoes SET final=1, final_em=? WHERE id=?", (data, medicao_id))
        conn.execute("UPDATE contratos SET encerramento_iniciado_em=COALESCE(encerramento_iniciado_em, ?) WHERE id=?",
                     (data, m["contrato_id"]))
        auditoria.registrar(conn, usuario_id, "medicao.final", "medicao", medicao_id, {"final": m.get("final")},
                            {"final": 1, "final_em": data})
        auditoria.registrar(conn, usuario_id, "contrato.encerramento", "contrato", m["contrato_id"], None,
                            {"encerramento_iniciado_em": data, "por": "medicao_final", "medicao_id": medicao_id})


def desmarcar_final(conn, usuario_id: int, medicao_id: int, motivo: str) -> None:
    """Desfaz a marcacao com motivo; o encerramento so' sai se nenhuma outra medicao do contrato for final."""
    if not (motivo or "").strip():
        raise ValueError("Informe o motivo para desmarcar a medição final")
    with db.mutacao(conn):
        m = detalhe(conn, medicao_id)
        if m is None or not m.get("final"):
            raise ValueError("Esta medição não está marcada como final")
        conn.execute("UPDATE medicoes SET final=0, final_em=NULL WHERE id=?", (medicao_id,))
        auditoria.registrar(conn, usuario_id, "medicao.final", "medicao", medicao_id,
                            {"final": 1, "final_em": m.get("final_em")}, {"final": 0, "motivo": motivo.strip()})
        outra = conn.execute("SELECT 1 FROM medicoes WHERE contrato_id=? AND final=1 LIMIT 1",
                             (m["contrato_id"],)).fetchone()
        if outra is None:
            antes = conn.execute("SELECT encerramento_iniciado_em FROM contratos WHERE id=?",
                                 (m["contrato_id"],)).fetchone()[0]
            conn.execute("UPDATE contratos SET encerramento_iniciado_em=NULL WHERE id=?", (m["contrato_id"],))
            auditoria.registrar(conn, usuario_id, "contrato.encerramento", "contrato", m["contrato_id"],
                                {"encerramento_iniciado_em": antes},
                                {"encerramento_iniciado_em": None, "motivo": motivo.strip(), "medicao_id": medicao_id})

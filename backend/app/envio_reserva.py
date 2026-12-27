"""Reserva do envio ANTES do e-mail (testes de quebra de 10/10/2026, A-01/A-02; migracao 035).

O e-mail nao se desfaz e leva segundos; a marca `enviado` so' entra depois dele. Sem reserva, dois cliques
simultaneos passavam pela mesma checagem "ja' enviado?" e mandavam dois e-mails. A reserva e' um UPDATE
condicional dentro de `db.mutacao` (BEGIN IMMEDIATE): so' um escritor por vez, entao so' um ganha.

Reserva presa NAO se toma sozinha (revisao do pacote 1, 10/10/2026). Ela fica presa em dois casos que o
banco nao distingue: o processo morreu antes do e-mail (queda, reinicio do servico) ou o e-mail SAIU e o
registro falhou (A-03, com `envio_id` NULL). Tomar a reserva depois de X minutos mandaria, no segundo caso, o
segundo e-mail ao orgao -- o defeito que este modulo corrige. Quem decide e' uma pessoa, depois de olhar a
caixa de Enviados: `liberar_manual`, com justificativa e auditoria, se o e-mail nao saiu; se saiu, o registro do envio por
fora (`encerrar_por_fora`) ou, no envio que nao tem esse registro, o encerramento (`saida` diz qual). O que o proprio
sistema sabe vale mais que a declaracao: com o e-mail ainda saindo neste servidor, a liberacao e' recusada;
com ele ja' registrado em `envios`, ela conclui o registro do envio, sem reabri-lo.
"""
import datetime
import importlib
import json
import logging
import sys
import time

from app import andamento_envio, auditoria, db, instalacao, tempo

log = logging.getLogger("app.envio_reserva")

# Lista fixa: o nome da tabela entra no SQL, entao nunca vem do cliente. Valor = entidade na auditoria.
TABELAS = {"protocolos": "protocolo", "espelhos": "espelho", "pleitos": "pleito",
           # issue #282: uma linha por versao da planilha/carta enviada (migracao 053)
           "medicao_planilha_envios": "medicao_planilha_envio",
           # issue #954: um e-mail por complemento da planilha/carta, em resposta na mesma conversa (migracao 112)
           "medicao_complemento_envios": "medicao_complemento_envio",
           # issue #1017: um e-mail por resposta ao pedido do orgao, na conversa da nota (migracao 122)
           "medicao_resposta_pedido_envios": "medicao_resposta_pedido_envio",
           # issue #627: uma linha por envio dos documentos assinados ao orgao (migracao 080)
           "medicao_assinados_envios": "medicao_assinados_envio",
           # issue #420: uma linha por e-mail da copia cifrada do dono (migracao 066)
           "copia_dono_envios": "copia_dono_envio"}
# Quem grava a marca final do envio de cada tabela: `marcar_enviado(conn, usuario_id, envio_id, ids, marca)`. E' a mesma
# funcao do envio que da' certo, com a `marca` que ele guardou na auditoria antes de marcar. Import so' na hora: esses
# modulos importam este.
_MARCAR = {"protocolos": ("protocolo", "marcar_enviado"), "espelhos": ("espelhos", "marcar_enviado"),
           "pleitos": ("pleitos", "marcar_enviado"), "medicao_planilha_envios": ("planilha_envio", "marcar_enviado"),
           "medicao_complemento_envios": ("planilha_envio", "marcar_complemento_enviado"),
           "medicao_resposta_pedido_envios": ("resposta_pedido", "marcar_enviado"),
           "medicao_assinados_envios": ("assinados_envio", "marcar_enviado"),
           "copia_dono_envios": ("copia_dono_envio", "marcar_enviado")}
# A saida de quem achou nos Enviados o e-mail que o sistema nao confirmou (`saida`), e a frase dela
POR_FORA, ENCERRAR = "por_fora", "encerrar"
_SE_SAIU = {POR_FORA: "registre o envio externo", ENCERRAR: "encerre o envio no aviso do envio retido",
            None: "não envie de novo"}
# O que o encerramento grava alem de soltar a reserva: `funcao(conn, usuario_id, id)`, que devolve o que vai na auditoria
_AO_ENCERRAR = {"medicao_planilha_envios": ("planilha_envio", "encerrar_versao"),
                "medicao_complemento_envios": ("planilha_envio", "encerrar_complemento"),
                "medicao_resposta_pedido_envios": ("resposta_pedido", "encerrar"),
                "copia_dono_envios": ("copia_dono_envio", "encerrar")}
ACAO_ENCERRAR = "envio.encerrar"
# Liberar antes disto pode soltar um envio que AINDA esta' saindo (gate Sol S1, 10/10/2026): quem recebe o 409
# confere os Enviados enquanto o e-mail do outro ainda esta' no Graph, nao ve nada e libera. O teto do Graph e' por
# requisicao (60 s), nao pelo envio inteiro: o que passa dos 15 minutos e' barrado pelo andamento (`_ainda_saindo`).
IDADE_MINIMA_LIBERACAO = 15
# Condicao extra da reserva, conferida no MESMO UPDATE (#210): ler a situacao antes de reservar deixava outra
# pessoa gerar a versao nova no meio, e o e-mail saia com os arquivos velhos. Espelho so' se reserva vigente e
# sem medicao que ja' tenha espelho vigente mais novo (o "superado" do #208). SQL fixo, nunca do cliente.
_CONDICAO = {
    "espelhos": "situacao='vigente' AND NOT EXISTS (SELECT 1 FROM espelho_medicoes em "
                "JOIN espelho_medicoes em2 ON em2.medicao_id=em.medicao_id JOIN espelhos e2 ON e2.id=em2.espelho_id "
                "WHERE em.espelho_id=espelhos.id AND e2.situacao='vigente' AND e2.versao > espelhos.versao)",
    # Issue #282: so' a versao vigente da planilha/carta (revisao registrada no meio nao sai com a versao velha) e
    # so' com a medicao num estado que envia (cancelada no meio nao sai)
    "medicao_planilha_envios": "NOT EXISTS (SELECT 1 FROM medicao_planilhas p JOIN medicao_planilhas p2 "
                               "ON p2.medicao_id=p.medicao_id WHERE p.id=medicao_planilha_envios.planilha_id "
                               "AND p2.versao > p.versao) AND EXISTS (SELECT 1 FROM medicoes m "
                               "WHERE m.id=medicao_planilha_envios.medicao_id "
                               "AND m.estado IN ('planilha_gerada','planilha_enviada'))",
    # Issue #954: o complemento so' sai com a planilha/carta enviada e antes do boletim
    "medicao_complemento_envios": "EXISTS (SELECT 1 FROM medicoes m WHERE m.id=medicao_complemento_envios.medicao_id "
                                  "AND m.estado='planilha_enviada')",
}


class EnvioEmAndamento(ValueError):
    """Outra pessoa (ou outro clique) esta' enviando, ou acabou de enviar, o mesmo documento. A rota responde 409
    com `detalhe()`: a tela decide pelo `codigo`, nao pelo texto (gate Sol S6)."""

    def __init__(self, mensagem: str, codigo: str, reservado_em: str | None = None,
                 reservado_por_nome: str | None = None, liberavel_a_partir_de: str | None = None,
                 ja_saiu: bool = False, saida: str | None = None):
        super().__init__(mensagem)
        self.saida = saida
        self.ja_saiu = ja_saiu      # o sistema sabe que o e-mail saiu: falta concluir o registro, nao ha' o que liberar
        self.codigo, self.reservado_em = codigo, reservado_em
        self.reservado_por_nome, self.liberavel_a_partir_de = reservado_por_nome, liberavel_a_partir_de

    def detalhe(self) -> dict:
        return {"mensagem": str(self), "codigo": self.codigo, "reservado_em": self.reservado_em,
                "reservado_por_nome": self.reservado_por_nome, "liberavel_a_partir_de": self.liberavel_a_partir_de,
                **({"saida": self.saida} if self.saida else {}),
                **({"ja_saiu": True} if self.ja_saiu else {})}


def _local(texto_utc: str) -> datetime.datetime:
    return tempo.para_local(datetime.datetime.fromisoformat(texto_utc))


def _hora(texto_utc: str) -> str:
    return _local(texto_utc).strftime("%H:%M")


def _liberavel(texto_utc: str) -> datetime.datetime:
    return _local(texto_utc) + datetime.timedelta(minutes=IDADE_MINIMA_LIBERACAO)


def _nome(conn, usuario_id) -> str:
    r = conn.execute("SELECT nome FROM usuarios WHERE id=?", (usuario_id,)).fetchone()
    return r[0] if r else "outro usuário"


def _tabela(tabela: str) -> str:
    if tabela not in TABELAS:
        raise ValueError(f"tabela sem reserva de envio: {tabela}")
    return tabela


def _registrado(conn, tabela: str, id_: int):
    """O e-mail desta reserva que ja' esta' em `envios` (saiu e so' a marca final falhou, `correio.depois_do_envio`), com
    o que a auditoria dele guardou para a marca; None se a linha nao esta' reservada ou o sistema nao sabe que saiu."""
    return conn.execute(
        "SELECT e.id, e.usuario_id, e.enviado_em, e.assunto, e.remetente, json_extract(a.depois, '$.reserva') AS reserva "
        f"FROM {_tabela(tabela)} t JOIN envios e ON e.enviado_em>=t.envio_reservado_em "
        "AND e.id IS NOT t.envio_id JOIN audit_log a "
        "ON a.acao='correio.envio' AND a.entidade='envio' AND a.entidade_id=CAST(e.id AS TEXT) WHERE t.id=? "
        "AND json_extract(a.depois, '$.reserva.tabela')=? "
        "AND EXISTS (SELECT 1 FROM json_each(a.depois, '$.reserva.ids') i WHERE i.value=t.id) ORDER BY e.id LIMIT 1",
        (id_, tabela)).fetchone()


def _saiu_em(e) -> str:
    return (f"em {_local(e['enviado_em']):%d/%m às %H:%M}, pela conta {e['remetente']}, com o assunto "
            f"“{e['assunto']}”")


def ja_saiu(conn, tabela: str, id_: int) -> str | None:
    """A frase da tela para a reserva cujo e-mail o sistema sabe que saiu; None nas outras."""
    e = _registrado(conn, tabela, id_)
    return f"Este e-mail já saiu {_saiu_em(e)}. Não envie de novo: conclua o registro do envio." if e else None


def saida(conn, tabela: str, id_: int) -> str | None:
    """O que faz quem achou nos Enviados o e-mail que o sistema nao confirmou. `POR_FORA`: registra o envio externo, que
    pede a data e leva o documento adiante. `ENCERRAR`: o envio nao tem esse registro (o complemento, a resposta ao pedido, a
    copia de seguranca, o reenvio do espelho que ja' tem um envio) e se encerra no proprio aviso. None: nenhum dos dois."""
    if tabela == "medicao_planilha_envios":     # o registro por fora e' o da versao vigente: a retida de antes se encerra
        return ENCERRAR if _superada(conn, id_) else POR_FORA
    if tabela in _AO_ENCERRAR:
        return ENCERRAR
    if tabela == "espelhos":
        ja = conn.execute("SELECT envio_id IS NOT NULL OR envio_externo_em IS NOT NULL FROM espelhos WHERE id=?",
                          (id_,)).fetchone()
        return ENCERRAR if ja and ja[0] else POR_FORA
    if tabela == "protocolos":      # o registro por fora e' do envio da nota; a medicao assinada nao tem
        etapa = conn.execute("SELECT etapa FROM protocolos WHERE id=?", (id_,)).fetchone()
        return POR_FORA if etapa and etapa[0] in ("nota", "unico") else None
    return POR_FORA


def _superada(conn, id_: int) -> bool:
    """A versao da planilha/carta desta linha tem revisao registrada depois dela."""
    return conn.execute("SELECT 1 FROM medicao_planilha_envios e JOIN medicao_planilhas p ON p.id=e.planilha_id "
                        "JOIN medicao_planilhas p2 ON p2.medicao_id=p.medicao_id AND p2.versao > p.versao "
                        "WHERE e.id=?", (id_,)).fetchone() is not None


def se_saiu(saida_: str | None) -> str:
    """A frase de `saida`, depois de "se saiu, "."""
    return _SE_SAIU[saida_]


def leitura(conn, tabela: str, id_: int) -> dict | None:
    """O envio reservado e nao concluido de um documento (saindo agora, ou preso), como a tela o le: com ele o passo mostra
    o aviso e oferece liberar ou, quando `ja_saiu`, concluir o registro. None: sem reserva."""
    r = conn.execute(f"SELECT t.id, t.envio_reservado_em, u.nome AS reservado_por FROM {_tabela(tabela)} t "
                     "LEFT JOIN usuarios u ON u.id=t.envio_reservado_por WHERE t.id=? "
                     "AND t.envio_reservado_em IS NOT NULL", (id_,)).fetchone()
    return {"tabela": tabela, **dict(r), "ja_saiu": ja_saiu(conn, tabela, id_),
            "saida": saida(conn, tabela, id_)} if r else None


def reservado(conn, tabela: str, id_: int, motivo: str | None = None) -> EnvioEmAndamento:
    """A recusa de envio reservado (409 com `ENVIO_RESERVADO`): a tela oferece a liberacao a partir dela, ou a conclusao do
    registro quando o e-mail ja' saiu. O e-mail sai da conta de quem clicou, e e' nos Enviados dele que se confere (a
    copia do dono sai da conta configurada). `motivo`: a frase no lugar da geral, que manda conferir os Enviados."""
    r = conn.execute(f"SELECT envio_reservado_em, envio_reservado_por FROM {_tabela(tabela)} WHERE id=?", (id_,)).fetchone()
    em, nome = r["envio_reservado_em"], _nome(conn, r["envio_reservado_por"])
    saiu = ja_saiu(conn, tabela, id_)
    caixa = "do Outlook" if tabela == "copia_dono_envios" else f"de {nome} no Outlook"
    qual = saida(conn, tabela, id_)
    return EnvioEmAndamento(
        saiu or motivo or f"Este envio está em andamento ou foi interrompido (iniciado às {_hora(em)} por {nome}). Confira a "
        f"caixa de Enviados {caixa}: se o e-mail NÃO saiu, libere o envio e repita; se saiu, {se_saiu(qual)}.",
        "ENVIO_RESERVADO", _local(em).isoformat(), nome, _liberavel(em).isoformat(), ja_saiu=saiu is not None,
        saida=qual)


# Os e-mails que levam documento de uma medicao: a tabela, o que sai e as linhas dela que levam a medicao. O reajuste vai
# junto na planilha/carta da medicao de mesmo nº e competencia, que e' a dona da linha do envio
_DA_MEDICAO = (
    ("protocolos", "a nota", "SELECT protocolo_id FROM protocolo_medicoes WHERE medicao_id=:id"),
    ("espelhos", "o espelho", "SELECT espelho_id FROM espelho_medicoes WHERE medicao_id=:id"),
    ("medicao_planilha_envios", "a planilha/carta",
     "SELECT t.id FROM medicao_planilha_envios t JOIN medicoes x ON x.id=t.medicao_id JOIN medicoes m ON m.id=:id "
     "WHERE x.id=m.id OR (m.tipo='reajuste' AND x.contrato_id=m.contrato_id AND x.numero=m.numero "
     "AND x.competencia=m.competencia)"),
    ("medicao_complemento_envios", "o complemento da planilha/carta",
     "SELECT id FROM medicao_complemento_envios WHERE medicao_id=:id"),
    ("medicao_resposta_pedido_envios", "a resposta ao pedido do órgão",
     "SELECT id FROM medicao_resposta_pedido_envios WHERE medicao_id=:id"),
    ("medicao_assinados_envios", "os documentos assinados",
     "SELECT id FROM medicao_assinados_envios WHERE medicao_id=:id OR reajuste_id=:id"))


def recusar_medicao_em_envio(conn, medicao_id: int, para: str) -> None:
    """Com o e-mail de um documento da medicao saindo (ou preso), ela nao se encerra: o documento chegaria ao destino e a
    medicao ficaria cancelada. `para`: o ato recusado, no texto. Dentro da transacao de quem encerra: a reserva vem
    antes do e-mail, entao dos dois atos ao mesmo tempo so' um vence."""
    for tabela, o_que, ids in _DA_MEDICAO:
        r = conn.execute(f"SELECT id FROM {tabela} WHERE envio_reservado_em IS NOT NULL AND id IN ({ids}) LIMIT 1",
                         {"id": medicao_id}).fetchone()
        if r is None:
            continue
        em = reservado(conn, tabela, r["id"])
        if em.ja_saiu:
            raise ValueError(f"O envio com {o_que} desta medição não foi concluído. {em}")
        raise ValueError(f"O e-mail com {o_que} desta medição está saindo (iniciado às {em.reservado_em[11:16]} por "
                         f"{em.reservado_por_nome}): aguarde o envio terminar para {para}. Se o envio foi interrompido, "
                         f"confira a caixa de Enviados de {em.reservado_por_nome} no Outlook: se o e-mail NÃO saiu, libere "
                         f"o envio; se saiu, {se_saiu(em.saida)}.")


def reservar(conn, tabela: str, id_: int, usuario_id: int, envio_id_visto: int | None = None) -> None:
    """Reserva a linha para enviar, ou levanta EnvioEmAndamento.

    `envio_id_visto` e' o `envio_id` que o chamador leu ao validar: se mudou ate' aqui, outro envio terminou
    nesse meio-tempo (a reserva dele ja' foi liberada) e este seria o e-mail repetido.

    Instalacao nao autorizada (issue #417): recusa antes de reservar (EnvioDesligado), entao nada fica preso.
    """
    instalacao.exigir_envio()
    t = _tabela(tabela)
    condicao = f" AND {_CONDICAO[t]}" if t in _CONDICAO else ""
    with db.mutacao(conn):
        cur = conn.execute(
            f"UPDATE {t} SET envio_reservado_em=datetime('now'), envio_reservado_por=? "
            f"WHERE id=? AND envio_id IS ? AND envio_reservado_em IS NULL{condicao}",
            (usuario_id, id_, envio_id_visto))
        if cur.rowcount:
            return
        r = conn.execute(f"SELECT envio_id, envio_reservado_em, envio_reservado_por FROM {t} WHERE id=?",
                         (id_,)).fetchone()
        if r is None:
            raise ValueError("registro não encontrado")
        if r["envio_reservado_em"] is not None:
            raise reservado(conn, t, id_)
        if condicao and conn.execute(f"SELECT 1 FROM {t} WHERE id=?{condicao}", (id_,)).fetchone() is None:
            raise ValueError(_recusa_condicao(conn, t, id_))
        e = conn.execute("SELECT usuario_id, enviado_em FROM envios WHERE id=?", (r["envio_id"],)).fetchone()
        if e is None:       # envio_id sem envio (nao deveria existir): recusa sem quebrar
            raise EnvioEmAndamento("Este envio acabou de ser feito por outra pessoa. Confira a caixa de Enviados "
                                   "antes de repetir.", "ENVIO_CONCLUIDO_NO_MEIO")
        raise EnvioEmAndamento(
            f"Este envio acabou de ser feito (às {_hora(e['enviado_em'])} por {_nome(conn, e['usuario_id'])}). "
            "Confira a caixa de Enviados antes de repetir.", "ENVIO_CONCLUIDO_NO_MEIO")


def _recusa_condicao(conn, tabela: str, id_: int) -> str:
    """Mensagem de quem perdeu a corrida para a versao nova (ou, na planilha/carta, para a mudanca de estado)."""
    if tabela == "medicao_planilha_envios":
        r = conn.execute("SELECT m.estado, (SELECT MAX(p2.versao) FROM medicao_planilhas p2 WHERE "
                         "p2.medicao_id=e.medicao_id) > p.versao AS superada FROM medicao_planilha_envios e "
                         "JOIN medicao_planilhas p ON p.id=e.planilha_id JOIN medicoes m ON m.id=e.medicao_id "
                         "WHERE e.id=?", (id_,)).fetchone()
        if r["superada"]:
            return "esta versão da planilha/carta foi revista: envie a versão vigente"
        from app import medicoes   # import local, como o de protocolo em liberar_manual
        return f"a medição está {medicoes.rotulo_estado(r['estado'])}: a planilha/carta não pode mais ser enviada"
    if tabela == "medicao_complemento_envios":
        from app import medicoes
        r = conn.execute("SELECT m.estado FROM medicao_complemento_envios e JOIN medicoes m ON m.id=e.medicao_id "
                         "WHERE e.id=?", (id_,)).fetchone()
        return f"a medição está {medicoes.rotulo_estado(r['estado'])}: o complemento não pode mais ser enviado"
    situacao = conn.execute(f"SELECT situacao FROM {tabela} WHERE id=?", (id_,)).fetchone()[0]
    if situacao != "vigente":
        return "esta versão do espelho foi substituída; envie a versão vigente"
    return "uma medição deste espelho tem espelho mais novo: envie aquela versão"


def liberar(conn, tabela: str, id_: int) -> None:
    """Zera a reserva. Dentro do envelope do chamador entra no mesmo commit (db.mutacao e' reentrante)."""
    t = _tabela(tabela)
    with db.mutacao(conn):
        conn.execute(f"UPDATE {t} SET envio_reservado_em=NULL, envio_reservado_por=NULL WHERE id=?", (id_,))


def liberar_com_retentativa(conn, tabela: str, id_: int) -> None:
    """Solta a reserva depois de uma falha ANTES do e-mail; chamada de dentro do `except` dessa falha.

    Banco travado ganha mais duas chances (gate Sol S4, 10/10/2026). Se ainda falhar, a pessoa precisa saber que
    nada saiu E que a trava ficou: ValueError com o erro original encadeado (e no log), nao o lock cru.
    """
    erro_original = sys.exception()
    for tentativa in range(3):
        if tentativa:
            time.sleep(1)
        try:
            return liberar(conn, tabela, id_)
        except Exception as e:
            erro = e
            if not db.eh_lock(e):
                break
    log.error("envio NAO feito e trava nao removida (%s %s): %r", tabela, id_, erro, exc_info=erro_original)
    raise ValueError("O envio NÃO foi feito, mas a trava não pôde ser removida (banco ocupado). Aguarde 15 minutos "
                     "e libere o envio.") from erro_original


def _ainda_saindo(conn, tabela: str, id_: int, ato: str = "liberar") -> str | None:
    """Por que a reserva ainda nao se solta: o envio comecou ha' pouco (S1), ou o pedido que envia esta' vivo neste
    servidor. None: presa."""
    r = conn.execute(
        f"SELECT envio_reservado_em, envio_reservado_por, envio_reservado_em > datetime('now', ?) AS recente, "
        f"CAST(ROUND((julianday('now') - julianday(envio_reservado_em)) * 1440) AS INTEGER) AS idade "
        f"FROM {_tabela(tabela)} WHERE id=?", (f"-{IDADE_MINIMA_LIBERACAO} minutes", id_)).fetchone()
    nome = _nome(conn, r["envio_reservado_por"])
    if r["recente"]:
        espera = f"Envio iniciado há {r['idade']} min por {nome}: aguarde até {_liberavel(r['envio_reservado_em']):%H:%M}"
        # quem conclui ou encerra ja' sabe que o e-mail saiu: a frase nao diz o contrario
        return f"{espera} antes de liberar (pode ainda estar saindo)" if ato == "liberar" else f"{espera} para {ato}"
    a = andamento_envio.ler(tabela, id_)
    if a is None:
        return None
    onde = f" (anexo {a['anexo']} de {a['anexos']})" if a["fase"] == andamento_envio.ANEXOS and a["anexo"] else ""
    return f"Este e-mail ainda está saindo{onde}, no envio iniciado por {nome}. Espere terminar."


def conferir_por_fora(conn, tabela: str, id_: int) -> dict | None:
    """O registro do envio feito por fora encontrou o envio pelo sistema reservado: se o e-mail pode estar saindo, ou se o
    sistema sabe que saiu (ai' conclui-se o registro dele), recusa com a frase para a tela (EnvioEmAndamento). Presa sem
    resposta: a pessoa achou o e-mail nos Enviados, ou mandou por fora; devolve a reserva, que o registro encerra
    (`encerrar_por_fora`). None: sem reserva."""
    r = conn.execute(f"SELECT envio_reservado_em, envio_reservado_por FROM {_tabela(tabela)} WHERE id=?", (id_,)).fetchone()
    if r is None or r["envio_reservado_em"] is None:
        return None
    saindo = _ainda_saindo(conn, tabela, id_, "registrar o envio externo")
    if saindo or _registrado(conn, tabela, id_):
        raise reservado(conn, tabela, id_, saindo)
    return {"tabela": tabela, "id": id_, "reservado_em": r["envio_reservado_em"],
            "reservado_por": r["envio_reservado_por"]}


def encerrar_por_fora(conn, tabela: str, id_: int) -> dict | None:
    """Solta a reserva presa na mesma transacao do registro do envio por fora. O que devolve vai na auditoria dele."""
    reserva = conferir_por_fora(conn, tabela, id_)
    if reserva is not None:
        liberar(conn, tabela, id_)
    return reserva


def _auditar(conn, usuario_id: int, acao: str, t: str, id_: int, r, depois: dict) -> None:
    entidade, objeto, extra = TABELAS[t], id_, {}
    if t in ("medicao_planilha_envios", "medicao_assinados_envios", "medicao_complemento_envios",
             "medicao_resposta_pedido_envios"):   # a auditoria aponta a medicao (com link)
        entidade, objeto = "medicao", conn.execute(f"SELECT medicao_id FROM {t} WHERE id=?", (id_,)).fetchone()[0]
        extra = {"tabela": t, "reserva_id": id_}
    auditoria.registrar(conn, usuario_id, acao, entidade, objeto,
                        {"reservado_em": r["envio_reservado_em"], "reservado_por": r["envio_reservado_por"]},
                        {**depois, **extra})


def liberar_manual(conn, usuario_id: int, tabela: str, id_: int, justificativa: str,
                   conferi_enviados: bool, consta_nos_enviados: bool = False) -> str | None:
    """Uma pessoa conferiu a caixa de Enviados e destrava o envio (o e-mail NAO saiu). Fica na auditoria, com a
    declaracao explicita (gate Sol S5). Reserva recente recusa: pode ser envio ainda saindo (S1).

    Quando o sistema sabe que o e-mail saiu, nada se destrava, com ou sem a declaracao: a marca final que faltou e'
    gravada agora, em nome de quem enviou, com o que o envio guardou, e volta a frase para a tela. Reabrir mandaria o
    segundo e-mail.

    `consta_nos_enviados`: a pessoa achou o e-mail nos Enviados de um envio sem registro por fora (`saida`). A reserva sai,
    o que o e-mail levou passa a enviado e a auditoria guarda (`ACAO_ENCERRAR`); tambem volta a frase."""
    from app import protocolo   # import local: protocolo importa este modulo
    t = _tabela(tabela)
    justificativa = (justificativa or "").strip()
    with db.mutacao(conn):
        e = _registrado(conn, t, id_)
        consta = e is None and consta_nos_enviados is True
        if consta and saida(conn, t, id_) != ENCERRAR:
            raise ValueError("Este envio não se encerra por aqui: registre o envio externo")
        if e is None and not consta and len(justificativa) < protocolo.MIN_JUSTIFICATIVA:
            raise ValueError(f"Informe por que liberar (ao menos {protocolo.MIN_JUSTIFICATIVA} caracteres)")
        if e is None and not consta and conferi_enviados is not True:
            raise ValueError("Confirme que conferiu a caixa de Enviados")
        r = conn.execute(f"SELECT envio_reservado_em, envio_reservado_por FROM {t} WHERE id=?", (id_,)).fetchone()
        if r is None or r["envio_reservado_em"] is None:
            raise ValueError("Este envio não está reservado")
        ato = "concluir o registro" if e else "encerrar o envio" if consta else "liberar"
        if saindo := _ainda_saindo(conn, t, id_, ato):
            raise ValueError(saindo)
        if consta:
            modulo, funcao = _AO_ENCERRAR.get(t, (None, None))
            levou = getattr(importlib.import_module(f"app.{modulo}"), funcao)(conn, usuario_id, id_) if modulo else {}
            liberar(conn, t, id_)
            _auditar(conn, usuario_id, ACAO_ENCERRAR, t, id_, r, {"consta_nos_enviados": True, **levou})
            if t == "medicao_planilha_envios":      # a revisao, que e' outra versao, ainda pode ter de sair
                return f"Envio da versão {levou['versao']} encerrado: o e-mail consta nos Enviados. Não envie de novo esta versão."
            return "Envio encerrado: o e-mail consta nos Enviados. Não envie de novo."
        if e is None:
            liberar(conn, t, id_)
            _auditar(conn, usuario_id, "envio.liberar", t, id_, r,
                     {"justificativa": justificativa, "conferi_enviados": True})
            return None
        reserva = json.loads(e["reserva"])
        modulo, funcao = _MARCAR[t]
        getattr(importlib.import_module(f"app.{modulo}"), funcao)(conn, e["usuario_id"], e["id"], reserva["ids"],
                                                                  reserva["marca"])
        _auditar(conn, usuario_id, "envio.concluir", t, id_, r, {"envio_id": e["id"]})
        return f"O e-mail já tinha saído {_saiu_em(e)}. O registro do envio foi concluído: não envie de novo."

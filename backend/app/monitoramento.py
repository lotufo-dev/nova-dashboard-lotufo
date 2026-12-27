"""A situacao de cada servico do servidor: a UNICA regra (Administracao > Monitoramento, decisoes do dono de 03/12/2026).

`situacao(conn, agora)` le cada servico uma vez e diz, para cada um, o nivel (`ok`, `atencao`, `falha`, `neutro` ou
`erro` quando a leitura falhou), o selo do cartao, a frase da faixa quando pede atencao e, quando o servico marca
falha e o tempo dele ja' passou, o item do sino. Quem mostra a situacao le daqui e nao recalcula: o cartao, a faixa
"Conferido as..." e a contagem da aba Monitoramento (a tela), o sino da administracao (`sino.py`) e, depois, a faixa
da Inicio. Nada aqui grava.

Os servicos, na ordem dos cartoes: Sincronizacao com o RM, Leitura automatica do SIGA, Radar de licitacoes (dados que
entram); Backup, Copia externa, Copia de seguranca por e-mail (copias); E-mails automaticos e Seguranca.

Os tempos que valem (decididos pelo dono):
- RM: atrasado depois de `RM_ATRASO` (3 h corridas, noite e fim de semana contam) sem rodada bem-sucedida, no cartao,
  na faixa e no sino (decisao 1);
- SIGA: atrasado pela conta do proprio monitor (`siga.saude`), tambem fora do horario do robo; pedir a leitura nao tira o atraso: a falha fica ate'
  chegar uma leitura nova;
- Backup: o `atrasado` do backup (2 h sem snapshot; sem nenhum, 2 h da subida do servidor) entra no sino; a falha do snapshot ou da copia dos arquivos marca
  o cartao na hora;
- Sentinela: sem verificacao ha' mais de `SENTINELA_PARADA` (15 min, tres rodadas perdidas), o cartao Seguranca pede
  atencao (decisao 4; o limite e' escolha da sessao do prototipo, a confirmar com o dono);
- E-mails automaticos: remetente recusado pela Microsoft ou cobranca de certidoes que nao saiu marcam falha, como no
  sino (`falhas_envio`); alerta de seguranca que nao sai (ou pode nao ter saido) deixa o cartao em atencao, com o
  motivo;
- Copia de seguranca por e-mail: so' chega a atencao (atrasada, envio retido ou com falha), nunca a falha.
"""
import datetime
import json
import logging

from app import (alertas_seguranca, backup, cobranca_certidoes, copia_dono_envio, correio, falhas_envio, instalacao,
                 licitacoes, rm, seguranca, sentinela, siga, sincronizacao_rm, tempo)

log = logging.getLogger("app.monitoramento")

_UTC = datetime.timezone.utc
RM_ATRASO = datetime.timedelta(hours=3)
SENTINELA_PARADA = datetime.timedelta(minutes=15)
EXTERNA_ATRASO = datetime.timedelta(hours=26)      # a copia externa do banco e' uma por dia, na primeira rodada dele
# a subida do servidor (a importacao deste modulo): sem nenhuma verificacao gravada, os 15 minutos contam daqui, para o
# cartao nao ficar em atencao logo depois do deploy, antes da primeira rodada da sentinela. A copia externa conta igual:
# a data da ultima mora na memoria
SUBIDA = tempo.agora_utc()
OBJETO_MAX = 120
NIVEIS = ("ok", "atencao", "falha", "neutro", "erro")

NOMES = {"rm": "Sincronização com o RM", "siga": "Leitura automática do SIGA", "radar": "Radar de licitações",
         "backup": "Backup", "externa": "Cópia externa", "copia_email": "Cópia de segurança por e-mail",
         "emails": "E-mails automáticos", "seguranca": "Segurança"}
# a ancora do cartao na pagina (o sino e a faixa levam ate' ele)
ANCORAS = {"rm": "rm", "siga": "siga", "radar": "radar", "backup": "backup", "externa": "copia-externa",
           "copia_email": "copia-email", "emails": "emails", "seguranca": "seguranca"}
# Os e-mails que o sistema manda sozinho: a chave do cadastro (`geral.yaml`) e o tipo do registro em `envios`.
EMAILS_AUTOMATICOS = (("cobranca_certidoes", "Cobrança de certidões"), ("alertas_seguranca", "Alertas de segurança"),
                      ("copia_dono", "Cópia de segurança por e-mail"))


# --- tempo -------------------------------------------------------------------------------------------------

def _instante(texto: str | None) -> datetime.datetime | None:
    """Carimbo do banco (UTC ingenuo), ISO com fuso ou com "Z" -> instante aware; None quando nao se le."""
    if not texto:
        return None
    try:
        dt = datetime.datetime.fromisoformat(texto.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=_UTC)


def _hora(dt: datetime.datetime, agora: datetime.datetime) -> str:
    """"HH:MM" se for hoje (em Cuiaba), senao "DD/MM às HH:MM"."""
    local = tempo.para_local(dt)
    if local.date() == tempo.para_local(agora).date():
        return local.strftime("%H:%M")
    return local.strftime("%d/%m às %H:%M")


def _horas(dt: datetime.datetime, agora: datetime.datetime) -> int:
    return max(0, int((agora - dt).total_seconds() // 3600))


def _iso(dt: datetime.datetime | None) -> str | None:
    return tempo.para_local(dt).isoformat(timespec="seconds") if dt else None


def _iso_de(texto: str | None) -> str | None:
    return _iso(_instante(texto))


def _curto(texto: str) -> str:
    texto = " ".join((texto or "").split())
    texto = texto[:1].upper() + texto[1:]
    return texto if len(texto) <= OBJETO_MAX else texto[:OBJETO_MAX - 1].rstrip() + "…"


def _servico(chave: str, nivel: str, estado: str, selo: str, tom: str, atencao: str | None = None,
             sino: dict | list | None = None, **dados) -> dict:
    """`sino`: o item (ou os itens) que o servico poe no sino; vazio quando nada entra."""
    itens = [] if sino is None else sino if isinstance(sino, list) else [sino]
    return {"chave": chave, "nome": NOMES[chave], "ancora": ANCORAS[chave], "nivel": nivel, "estado": estado,
            "selo": selo, "tom": tom, "atencao": atencao, "sino": itens, **dados}


def _sino(titulo: str, objeto: str, quando: datetime.datetime) -> dict:
    return {"titulo": titulo, "objeto": objeto, "quando": _iso(quando)}


# --- dados que entram --------------------------------------------------------------------------------------

def _rm(conn, agora: datetime.datetime) -> dict:
    if rm.de_ambiente() is None or not instalacao.ligada():
        return _servico("rm", "neutro", "nao", "Não configurado", "neutro")
    rodadas = [dict(r) for r in conn.execute(
        "SELECT id, disparo, estado, iniciado_em, terminado_em, nfs, baixas, sugestoes, erro FROM rm_sincronizacoes "
        "ORDER BY id DESC LIMIT 1")]
    ultima = rodadas[0] if rodadas else None
    boa = conn.execute("SELECT id, disparo, terminado_em, nfs, baixas, sugestoes FROM rm_sincronizacoes "
                       "WHERE estado='success' ORDER BY id DESC LIMIT 1").fetchone()
    boa_em = _instante(boa["terminado_em"]) if boa else None
    desde = boa_em or _instante(conn.execute("SELECT MIN(iniciado_em) FROM rm_sincronizacoes").fetchone()[0])
    dados = {
        "ultima_rodada": None if ultima is None else {
            "id": ultima["id"], "disparo": ultima["disparo"], "estado": ultima["estado"],
            "iniciado_em": _iso_de(ultima["iniciado_em"]), "terminado_em": _iso_de(ultima["terminado_em"]),
            "erro": (ultima["erro"] or "")[:300] or None},
        "ultima_boa_em": _iso(boa_em),
        "lidas": None if boa is None else {"notas": boa["nfs"], "baixas": boa["baixas"], "ambiguas": boa["sugestoes"],
                                           "disparo": boa["disparo"]},
        "exclusao_aviso": sincronizacao_rm.aviso_da_exclusao(conn),
    }
    if ultima is None:
        return _servico("rm", "neutro", "sem", "Nenhuma rodada", "neutro", **dados)
    if desde is not None and agora - desde > RM_ATRASO:
        h = _horas(desde, agora)
        return _servico("rm", "falha", "atrasado", "Atrasado", "ruim", atraso_horas=h,
                        sino=_sino(f"RM sem sincronizar desde {_hora(desde, agora)}",
                                   f"Sem rodada bem-sucedida há {h} h", desde), **dados)
    if ultima["estado"] == "running" or sincronizacao_rm.ESTADO.get("em_andamento"):
        return _servico("rm", "ok", "andamento", "Em andamento", "info", **dados)
    if ultima["estado"] == "failed":
        return _servico("rm", "falha", "falhou", "Falha", "ruim", **dados)
    if dados["exclusao_aviso"]:
        return _servico("rm", "atencao", "exclusao", "Atenção", "alerta", atencao="exclusão em massa recusada", **dados)
    return _servico("rm", "ok", "ok", "Em dia", "bom", **dados)


def _siga(conn, agora: datetime.datetime) -> dict:
    s = siga.saude(conn)
    lido = _instante(s["ultima_leitura"])
    pedido = conn.execute("SELECT pedido_em, disparado_em, erro_disparo FROM siga_pedidos WHERE rodada_id IS NULL "
                          "AND processo_id IS NULL ORDER BY id DESC LIMIT 1").fetchone()
    dados = {"ultima_leitura": _iso(lido), "processos": s["processos"],
             "pedido_em": _iso_de(pedido["pedido_em"]) if pedido else None,
             "erro_disparo": pedido["erro_disparo"] if pedido else None,
             # sem a tarefa do robo neste servidor (Mac, CI, dev), a tela nao oferece pedir a leitura
             "pode_pedir": bool(siga.tarefa_do_robo())}
    if lido is None:
        return _servico("siga", "neutro", "sem", "Sem leitura", "neutro", **dados)
    h = _horas(lido, agora)
    sino_ = _sino(f"SIGA sem leitura desde {_hora(lido, agora)}",
                  "A leitura automática não foi acionada" if pedido and pedido["erro_disparo"]
                  else f"Sem leitura automática há {h} h", lido)
    if pedido is not None and pedido["erro_disparo"]:
        # a regra comum do SIGA: falha e sino so' com o atraso (4 h sem leitura em dia util, `siga.saude`); antes disso,
        # o pedido que nao foi acionado deixa o cartao em atencao, sem item no sino
        if s["atrasado"]:
            return _servico("siga", "falha", "naoacionado", "Atrasado", "ruim", atraso_horas=h, sino=sino_, **dados)
        return _servico("siga", "atencao", "naoacionado", "Atenção", "alerta", atraso_horas=h,
                        atencao="leitura pedida não acionada", **dados)
    if pedido is not None:
        # o pedido nao resolve o atraso: o robo continua em falha ate' chegar uma leitura nova
        if s["atrasado"]:
            return _servico("siga", "falha", "pedida", "Atrasado", "ruim", atraso_horas=h, sino=sino_, atrasado=True,
                            **dados)
        return _servico("siga", "ok", "pedida", "Em andamento", "info", atrasado=False, **dados)
    if s["atrasado"]:
        return _servico("siga", "falha", "atrasado", "Atrasado", "ruim", atraso_horas=h, sino=sino_, **dados)
    return _servico("siga", "ok", "ok", "Em dia", "bom", **dados)


_SITUACAO_DA_FONTE = {"critico": "problema", "breve": "aguardando", "feito": "lida"}


def _radar(conn, agora: datetime.datetime) -> dict:
    s = licitacoes.saude(conn)
    lido = _instante(s["lido_em"])
    if lido is None:
        return _servico("radar", "neutro", "sem", "Sem leitura", "neutro", ultima_leitura=None, fontes=[])
    r = conn.execute("SELECT fontes FROM lic_leituras ORDER BY lido_em DESC LIMIT 1").fetchone()
    fontes = []
    for f in (json.loads(r["fontes"]) if r else []):
        fontes.append({"fonte": f.get("fonte"), "nome": f.get("nome") or f.get("fonte"),
                       "situacao": _SITUACAO_DA_FONTE[licitacoes._situacao_da_fonte(f)], "lidos": f.get("lidos"),
                       "hora": f.get("hora"), "problema": f.get("problema"), "aguardando": f.get("aguardando")})
    dados = {"ultima_leitura": _iso(lido), "atrasada": bool(s["atrasada"]), "fontes": fontes}
    com_problema = [f for f in fontes if f["situacao"] == "problema"]
    if com_problema:
        n = len(com_problema)
        f = com_problema[0]
        objeto = f"{f['nome']} sem resposta desde {f['hora']}" if f["hora"] else f"{f['nome']} sem resposta"
        return _servico("radar", "falha", "problema", "Com problema", "ruim",
                        sino=_sino(f"Radar de licitações: {n} {'fonte' if n == 1 else 'fontes'} sem leitura",
                                   _curto(objeto), lido), **dados)
    if s["atrasada"]:
        return _servico("radar", "falha", "atrasado", "Atrasado", "ruim",
                        sino=_sino(f"Radar de licitações sem leitura desde {_hora(lido, agora)}",
                                   f"Sem leitura automática há {_horas(lido, agora)} h", lido), **dados)
    return _servico("radar", "ok", "ok", "Em dia", "bom", **dados)


# --- copias ------------------------------------------------------------------------------------------------

def _backup_situacao(agora: datetime.datetime) -> dict:
    externa = backup.pasta_externa() is not None and instalacao.ligada()
    return backup.situacao(backup.pasta_local(), externa, agora)


def _backup(s: dict, agora: datetime.datetime) -> dict:
    ultimo = _instante(s["ultimo_backup"])
    erros = [(_instante(s[f"{c}_erro_em"]), s[f"{c}_erro"]) for c in ("ultimo_snapshot", "ultima_copia_arquivos")
             if s[f"{c}_erro"]]
    erro_em, erro = max(erros, key=lambda e: e[0] or agora) if erros else (None, None)
    dados = {"banco": _iso(ultimo), "arquivos": _iso_de(s["ultima_copia_arquivos"]), "guardadas": s["guardados"],
             "tamanho_bytes": s["tamanho_bytes"], "erro": erro, "erro_em": _iso(erro_em),
             "erro_arquivos": bool(s["ultima_copia_arquivos_erro"]), "pasta_sem_acesso": s["pasta_sem_acesso"]}
    if s["atrasado"] or erro:
        sino_ = None
        if s["atrasado"] and ultimo is not None:
            local = tempo.para_local(ultimo)
            dia = "hoje" if local.date() == tempo.para_local(agora).date() else local.strftime("em %d/%m")
            sino_ = _sino(f"Backup sem cópia há {_horas(ultimo, agora)} h",
                          f"Última cópia válida {dia} às {local.strftime('%H:%M')}", ultimo)
        elif s["atrasado"] and agora - SUBIDA > backup.ATRASO_MAX:
            # sem nenhuma copia a' vista nao se sabe desde quando: as que havia podem ter sumido, ou estar numa pasta fechada
            sino_ = _sino("Pasta de backups sem acesso", "Não foi possível conferir as cópias guardadas", SUBIDA) \
                if s["pasta_sem_acesso"] else \
                _sino("Backup sem nenhuma cópia válida", "Não há cópia na pasta de backups do servidor", SUBIDA)
        return _servico("backup", "falha", "falhou", "Falha", "ruim", sino=sino_, atrasado=bool(s["atrasado"]), **dados)
    return _servico("backup", "ok", "ok", "Em dia", "bom", atrasado=False, **dados)


def _externa(s: dict, agora: datetime.datetime) -> dict:
    erros = [(_instante(s[f"{c}_erro_em"]), s[f"{c}_erro"], c.endswith("arquivos"))
             for c in ("ultima_copia_externa", "ultima_copia_externa_arquivos") if s[f"{c}_erro"]]
    dados = {"banco": _iso_de(s["ultima_copia_externa"]), "arquivos": _iso_de(s["ultima_copia_externa_arquivos"])}
    if not s["copia_externa_configurada"]:
        return _servico("externa", "neutro", "nao", "Não configurada", "neutro", erro=None, erro_em=None, **dados)
    if erros:
        em, erro, dos_arquivos = max(erros, key=lambda e: e[0] or agora)
        return _servico("externa", "falha", "falhou", "Falha", "ruim", erro=erro, erro_em=_iso(em),
                        erro_arquivos=dos_arquivos,
                        sino=_sino(f"Cópia externa {'dos arquivos' if dos_arquivos else 'do banco'} não feita",
                                   _curto(erro), em or agora), **dados)
    # sem erro e sem copia nova: outra maquina copiou primeiro na mesma pasta (`backup._copiou_hoje`) ou a copia prendeu
    desde = _instante(s["ultima_copia_externa"]) or SUBIDA
    if agora - desde > EXTERNA_ATRASO:
        erro = f"nenhuma cópia nova saiu deste servidor desde {_hora(desde, agora)}"
        return _servico("externa", "falha", "atrasada", "Atrasada", "ruim", erro=erro, erro_em=None, erro_arquivos=False,
                        sino=_sino(f"Cópia externa do banco não feita há {_horas(desde, agora)} h", _curto(erro), desde),
                        **dados)
    if not s["ultima_copia_externa"] and not s["ultima_copia_externa_arquivos"]:
        return _servico("externa", "atencao", "nenhuma", "Atenção", "alerta", atencao="nenhuma cópia ainda", erro=None,
                        erro_em=None, **dados)
    return _servico("externa", "ok", "ok", "Em dia", "bom", erro=None, erro_em=None, **dados)


def _ultimo_envio(conn, tipo: str) -> str | None:
    r = conn.execute("SELECT MAX(enviado_em) FROM envios WHERE tipo=?", (tipo,)).fetchone()[0]
    return _iso_de(r)


def _copia_email(conn, s: dict, agora: datetime.datetime) -> dict:
    dados = {"ultima_copia": s["ultima_copia_dono"], "ultimo_envio": _ultimo_envio(conn, copia_dono_envio.TIPO_ENVIO),
             "erro": None, "presa": None, "dias": None}
    if not s["copia_dono_configurada"]:
        return _servico("copia_email", "neutro", "nao", "Não configurada", "neutro", **dados)
    presa = copia_dono_envio.reserva_presa(conn)
    erro = s["ultima_copia_dono_erro"] or s["ultimo_envio_copia_dono_erro"] or copia_dono_envio.pendente(
        conn, backup.pasta_local())
    ultima = _instante(s["ultima_copia_dono"])
    dias = (tempo.para_local(agora).date() - tempo.para_local(ultima).date()).days if ultima else None
    dados.update(erro=erro, presa=presa, dias=dias)
    if presa is not None:
        return _servico("copia_email", "atencao", "presa", "Atenção", "alerta", atencao="um envio retido", **dados)
    if s["copia_dono_atrasada"]:
        texto = f"atrasada há {dias} dias" if dias is not None else "nenhuma cópia gerada ainda"
        return _servico("copia_email", "atencao", "atrasada", "Atenção", "alerta", atencao=texto, **dados)
    if erro:
        return _servico("copia_email", "atencao", "erro", "Atenção", "alerta", atencao="o último envio falhou", **dados)
    return _servico("copia_email", "ok", "ok", "Em dia", "bom", **dados)


# --- e-mail e seguranca ------------------------------------------------------------------------------------

def _conectada(usuario_id: int) -> bool:
    """A conta Microsoft pronta para enviar; com o simulador de e-mail (dev, revisao) toda conta envia."""
    return bool(correio.configuracao()["simulador"]) or correio.conectado(usuario_id)


def _recusada(conn, usuario_id: int) -> bool:
    """O token esta' la', mas a Microsoft nao o aceita mais: a mesma leitura do avatar, do sino e de Minha conta."""
    return falhas_envio.situacao_da_conta(conn, usuario_id)["recusada_em"] is not None


def _config(conn, chave: str) -> dict | None:
    r = conn.execute("SELECT valor FROM cadastro_geral WHERE chave=?", (chave,)).fetchone()
    try:
        valor = json.loads(r["valor"]) if r else None
    except ValueError:
        return None
    return valor if isinstance(valor, dict) else None


def emails_que_param(conn, usuario_id: int) -> list[str]:
    """Os e-mails automaticos que deixam de sair se a pessoa for desativada: os que saem da conta dela e nao tem outra
    pessoa ativa em `enviada_por`. A janela "Desativar" diz quais antes da confirmacao."""
    out = []
    for chave, nome in EMAILS_AUTOMATICOS:
        config = _config(conn, chave) or {}
        logins = [str(x).lower() for x in config.get("enviada_por") or []]
        ativos = {r["id"] for r in conn.execute("SELECT id FROM usuarios WHERE ativo=1 AND lower(email) IN "
                                                f"({','.join('?' * len(logins))})", logins)}
        if config.get("para") and ativos == {usuario_id}:
            out.append(nome)
    return out


_SELO_DO_EMAIL = {"conectada": ("Conectada", "bom"), "nao_conectada": ("Não conectada", "ruim"),
                  "recusada": ("Precisa reconectar", "ruim"), "nao_enviada": ("Não enviada", "ruim"),
                  "nao_confirmada": ("Não confirmada", "alerta"),
                  "sem_remetente": ("Sem remetente no cadastro", "ruim"), "sem_usuario": ("Sem usuário ativo", "ruim"),
                  "nao_configurado": ("Não configurado", "neutro")}


def _emails(conn, agora: datetime.datetime) -> dict:
    linhas = []
    incerta = cobranca_certidoes.nao_confirmada(conn, tempo.para_local(agora))
    cobrancas = len(falhas_envio.abertas(conn, falhas_envio.COBRANCA))      # as que o sino acusa
    for chave, nome in EMAILS_AUTOMATICOS:
        config = _config(conn, chave)
        remetente = None
        nao_enviados = cobrancas if chave == falhas_envio.COBRANCA else 0
        if not config or not config.get("para"):
            situacao_ = "nao_configurado"
        elif not config.get("enviada_por"):
            situacao_ = "sem_remetente"
        else:
            u = cobranca_certidoes._usuario(conn, [str(x).lower() for x in config["enviada_por"]])
            if u is None:
                situacao_ = "sem_usuario"
            else:
                nome_u = conn.execute("SELECT nome FROM usuarios WHERE id=?", (u["id"],)).fetchone()[0]
                remetente = {"usuario_id": u["id"], "nome": nome_u}
                situacao_ = ("nao_conectada" if not _conectada(u["id"]) else "recusada" if _recusada(conn, u["id"])
                             else "nao_enviada" if nao_enviados
                             else "nao_confirmada" if incerta and chave == falhas_envio.COBRANCA else "conectada")
        selo, tom = _SELO_DO_EMAIL[situacao_]
        linhas.append({"chave": chave, "nome": nome, "situacao": situacao_, "selo": selo, "tom": tom,
                       "remetente": remetente, "ultimo_envio": _ultimo_envio(conn, chave),
                       "nao_enviados": nao_enviados})
    ativos = [r["id"] for r in conn.execute("SELECT id FROM usuarios WHERE ativo=1")]
    configurados = {linha["chave"] for linha in linhas if linha["situacao"] != "nao_configurado"}
    alertas_erro = alertas_seguranca.situacao(conn)["erro"] if "alertas_seguranca" in configurados else None
    dados = {"linhas": linhas,
             "contas_conectadas": sum(1 for uid in ativos if _conectada(uid) and not _recusada(conn, uid)),
             "usuarios_ativos": len(ativos), "redirecionamento": correio.redirecionamento_ativo(),
             "alertas_erro": alertas_erro}
    if any(linha["tom"] == "ruim" for linha in linhas):
        return _servico("emails", "falha", "falha", "Falha", "ruim", **dados)
    if alertas_erro:        # a conta parece boa e o alerta nao sai (falha, envio incerto ou sem registro): o motivo vai no cartao
        return _servico("emails", "atencao", "alertas", "Atenção", "alerta", atencao="problema no envio dos alertas de segurança",
                        **dados)
    if any(linha["situacao"] == "nao_confirmada" for linha in linhas):
        return _servico("emails", "atencao", "nao_confirmada", "Atenção", "alerta",
                        atencao="a cobrança de certidões pode não ter saído", **dados)
    if dados["redirecionamento"]:
        return _servico("emails", "atencao", "teste", "Em teste", "alerta", atencao="redirecionamento de teste ativo",
                        **dados)
    if all(linha["situacao"] == "nao_configurado" for linha in linhas):
        return _servico("emails", "neutro", "nao", "Não configurado", "neutro", **dados)
    return _servico("emails", "ok", "ok", "Em dia", "bom", **dados)


def agrupar_alertas(itens: list[dict]) -> list[dict]:
    """O mesmo alerta repetido (a conferencia grava de novo o que continua errado) vira um item so', com a data da
    ultima vez, quantas vezes veio e desde quando. A ordem e' a do primeiro de cada grupo (o mais novo)."""
    grupos: dict[tuple, dict] = {}
    for i in itens:
        chave = (i["nivel"], i["mensagem"])
        g = grupos.get(chave)
        if g is None:
            grupos[chave] = {**i, "ultima": i["data"], "primeira": i["data"], "vezes": 1}
        else:
            g["vezes"] += 1
            g["ultima"], g["primeira"] = max(g["ultima"], i["data"]), min(g["primeira"], i["data"])
    return list(grupos.values())


def _seguranca(conn, agora: datetime.datetime) -> dict:
    # a cadeia, os criticos e a contagem saem da lista inteira; o corte em ITENS_NA_TELA (o `bloco`) vale so' para a
    # lista exibida, senao 20 criticos mais novos tirariam a cadeia quebrada do cartao e do sino
    todos = seguranca.itens(conn, agora)
    itens, fora = todos[:seguranca.ITENS_NA_TELA], max(0, len(todos) - seguranca.ITENS_NA_TELA)
    cadeia = next((i for i in todos if i["nivel"] == "critico" and i["mensagem"] == seguranca.CADEIA_QUEBRADA), None)
    criticos = [i for i in todos if i["nivel"] == "critico" and i is not cadeia]
    roda = sentinela.ativo()
    verificada = _instante(sentinela.ultima_verificacao(conn))
    parada = roda and agora - (verificada or SUBIDA) > SENTINELA_PARADA
    dados = {"alertas": agrupar_alertas([i for i in itens if i is not cadeia]), "alertas_fora": fora,
             "periodo_dias": seguranca.DURACAO_ITEM.days,       # quanto tempo um alerta fica no bloco
             "cadeia_integra": cadeia is None, "cadeia_em": cadeia["data"] if cadeia else None,
             "sentinela": {"roda": roda, "verificada_em": _iso(verificada), "parada": parada,
                           "intervalo_min": sentinela.INTERVALO_SEG // 60}}
    n = len(agrupar_alertas([i for i in todos if i is not cadeia])) + (1 if cadeia else 0)
    selo = f"{n} {'alerta' if n == 1 else 'alertas'}"
    detalhe = ", ".join(filter(None, (selo if n else "", "sentinela sem verificação" if parada else "")))
    itens_sino = []
    if criticos:                     # o alerta critico mais recente, fora o da cadeia
        ultimo = max(criticos, key=lambda i: i["data"])
        itens_sino.append(_sino("Alerta crítico de segurança", _curto(ultimo["mensagem"]),
                                _instante(ultimo["data"]) or agora))
    if cadeia is not None:
        itens_sino.append(_sino("Registro da auditoria adulterado", "Um registro foi alterado ou apagado fora do sistema",
                                _instante(cadeia["data"]) or agora))
        return _servico("seguranca", "falha", "cadeia", selo, "ruim", sino=itens_sino, **dados)
    if criticos:
        return _servico("seguranca", "falha", "critico", selo, "ruim", sino=itens_sino, **dados)
    if n:
        return _servico("seguranca", "atencao", "atencao", selo, "alerta", atencao=detalhe, **dados)
    if parada:
        return _servico("seguranca", "atencao", "parada", "Atenção", "alerta", atencao=detalhe, **dados)
    return _servico("seguranca", "ok", "nenhum", "Nenhum alerta", "bom", **dados)


# --- a situacao inteira -------------------------------------------------------------------------------------

def responsavel_tecnico(conn) -> dict | None:
    """O contato de quem cuida do servidor (`geral.yaml`, `responsavel_tecnico: {nome, email}`): os cartoes do Backup e
    da Copia externa e o alerta da cadeia o citam. Sem a chave no cadastro, None (o texto sai sem o nome)."""
    c = _config(conn, "responsavel_tecnico")
    if not c or not c.get("nome"):
        return None
    return {"nome": str(c["nome"]), "email": str(c.get("email") or "") or None}


def _lido(chave: str, ler) -> dict:
    """Um servico que nao se leu (excecao) vira `erro`: o cartao diz "Não foi possível ler" e os outros seguem."""
    try:
        return ler()
    except Exception:
        log.exception("monitoramento: nao leu %s", chave)
        return _servico(chave, "erro", "erro", "", "neutro")


def situacao(conn, agora: datetime.datetime | None = None) -> dict:
    """A situacao de cada servico, na ordem dos cartoes: `{conferido_em, servicos: [...], responsavel_tecnico}`. Cada
    servico tem `chave`, `nome`, `ancora`, `nivel`, `estado`, `selo`, `tom`, `atencao` (a frase da faixa no nivel
    atencao), `sino` (os itens do sino que ja' entram: `[{titulo, objeto, quando}]`) e os dados do cartao dele."""
    agora = agora or tempo.agora_utc()
    s_backup: dict = {}

    def copias():
        s_backup.update(_backup_situacao(agora))
        return _backup(s_backup, agora)

    servicos = [_lido("rm", lambda: _rm(conn, agora)), _lido("siga", lambda: _siga(conn, agora)),
                _lido("radar", lambda: _radar(conn, agora)), _lido("backup", copias)]
    servicos.append(_lido("externa", lambda: _externa(s_backup or _backup_situacao(agora), agora)))
    servicos.append(_lido("copia_email", lambda: _copia_email(conn, s_backup or _backup_situacao(agora), agora)))
    servicos += [_lido("emails", lambda: _emails(conn, agora)), _lido("seguranca", lambda: _seguranca(conn, agora))]
    rt = None
    try:
        rt = responsavel_tecnico(conn)
    except Exception:
        log.exception("monitoramento: nao leu o responsavel tecnico")
    return {"conferido_em": _iso(agora), "servicos": servicos, "responsavel_tecnico": rt}


def servico_rm(conn, agora: datetime.datetime | None = None) -> dict:
    """So' o servico do RM (a Conferencia com o RM mostra a ultima sincronizacao com o mesmo selo do cartao)."""
    return _lido("rm", lambda: _rm(conn, agora or tempo.agora_utc()))


def itens_do_sino(conn, agora: datetime.datetime | None = None) -> list[tuple[str, dict]]:
    """Os itens do sino da administracao: `(chave do servico, item)` de cada servico em falha cujo item ja' entra."""
    return [(s["chave"], i) for s in situacao(conn, agora)["servicos"] if s["nivel"] == "falha" for i in s["sino"]]

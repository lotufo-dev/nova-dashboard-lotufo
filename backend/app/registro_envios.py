"""Administracao > Envios (prototipo aprovado em 03/12/2026): tudo o que saiu em nome da empresa, pelo sistema ou
registrado como envio externo, numa lista so'. So' le.

Pelo sistema: cada linha de `envios` (o e-mail que saiu, com `envio_anexos` e as medicoes de `envio_medicoes`). Tres
juntam linhas: a cobranca de certidoes conta uma vez por rodada (as certidoes cobradas vem de
`cobranca_certidoes_envios`, pela rodada do dia), os alertas de seguranca levam o tipo do alerta
(`alertas_seguranca_envios`) e a copia de seguranca por e-mail junta as partes da mesma copia (`copia_dono_envios`).

Externo: o envio que a pessoa fez por fora e registrou depois: a nota ao orgao (`notas.envio_externo` da auditoria,
com as medicoes e a data informada; as colunas `medicoes.envio_externo_*` guardam o mesmo), o espelho
(`espelhos.envio_externo_*`), a planilha e carta (`medicao.planilha_envio` com origem externo, sem o registro
desfeito), os documentos assinados (`medicao_assinados_envios` com origem externo) e as cartas da obra (o pleito com
`envio_externo_*` e `cartas_externas`, sem a removida). Tambem o e-mail do sistema que ficou retido e a pessoa achou nos
Enviados (`envio.encerrar`), que nao tem linha em `envios`. `numero_protocolo` e' o processo no orgao; `numero_oficio`, o nosso.

Nao enviado (`falhas_envio`, docs/adr/0029): o e-mail que com certeza nao saiu e ainda nao se resolveu, com `falha`
(`{motivo, texto, tentativas, primeira_em}`; `texto` e' o motivo como a tela o mostra). Vem primeiro e em qualquer
periodo: e' aonde o sino leva. A cobranca de certidoes que pode nao ter saido vem junto, com `falha.incerta`.

Cada envio: `{id, tipo, codigo, meio, quando, so_dia, conta, para, copia, cco, assunto, anexos, lista_anexos,
contrato_id, obra, obra_numero, medicoes, ...}`. `tipo` e' o grupo da tela (`TIPOS`); `codigo`, o tipo gravado.
"""
from __future__ import annotations

import datetime
import json
import re

from app import (cartas_externas, cobranca_certidoes, copia_dono_envio, correio, envio_reserva, falhas_envio, graph, medicao_planilhas, medicoes,
                 nome_obra, pleitos, tempo)

# O motivo do e-mail que nao saiu, na frase da tela: o texto tecnico fica em `envios_falhos` e no log
RECUSOU_A_CONTA, RECONECTAR = "A Microsoft recusou a conta de quem envia", "reconectar"
SEM_CONEXAO, CONECTAR = "A conta de quem envia não estava conectada", "conectar"
_FRASE = {copia_dono_envio.SERVICO_FORA: "O serviço de e-mail não respondeu.",
          copia_dono_envio.SERVICO_RECUSOU: "O serviço de e-mail recusou o envio."}
SEM_MICROSOFT = "O envio de e-mail não está configurado neste servidor."
DESVIO_ERRADO = "O redirecionamento de teste está mal configurado: nada foi enviado."
SEM_QUEM_ENVIE = f"{falhas_envio.SEM_QUEM_ENVIE}: reative a conta de quem enviava ou troque quem envia no cadastro."
FALHOU = "O envio pelo serviço de e-mail falhou; o detalhe está no log do servidor."

# O grupo da tela de cada tipo gravado em `envios.tipo` (o codigo `copia_dono` fica: a tela o chama "Cópia de
# segurança por e-mail", decisao de 03/12/2026)
GRUPO = {"planilha": "planilha", "planilha_complemento": "planilha", "resposta_pedido": "resposta", "espelho": "espelho", "protocolo": "nota", "assinados": "assinados",
         "pleito_reajuste": "carta", "pleito_reiteracao": "carta", "carta_prazo": "carta", "conclusao": "carta",
         "cobranca_certidoes": "certidao", "alertas_seguranca": "alerta", "copia_dono": "dono", "teste": "teste"}
# A ordem e o nome de cada grupo na tela (coluna Tipo e filtro)
TIPOS = [("planilha", "Planilha e carta"), ("espelho", "Espelho ao faturamento"), ("nota", "Nota ao órgão"),
         ("resposta", "Resposta ao órgão"),
         ("assinados", "Documentos assinados"), ("carta", "Carta da obra"),
         ("certidao", "Cobrança de certidão"), ("alerta", "Alerta de segurança"),
         ("dono", "Cópia de segurança por e-mail"), ("teste", "Teste de envio"), ("outro", "Outro envio")]
# O tipo do e-mail retido que se encerrou, pela reserva dele (`envio_reserva.TABELAS`). A versao da planilha/carta fica de
# fora: o encerramento dela grava o evento do envio (`planilha_envio.encerrar_versao`), que ja' entra na lista
_ENCERRADO = {"medicao_complemento_envios": "planilha_complemento", "medicao_resposta_pedido_envios": "resposta_pedido",
              "espelho": "espelho", "copia_dono_envio": "copia_dono"}
PERIODOS = {"30": 30, "7": 7, "todo": None}
_ALERTA = {"alerta": "Alerta", "resumo": "Resumo diário", "marco": "Marco"}


def _lista(texto: str | None) -> list[str]:
    try:
        v = json.loads(texto) if texto else []
    except ValueError:
        return [texto] if texto else []
    return [str(x) for x in v] if isinstance(v, list) else [str(v)]


def _desde_utc(dias: int | None, hoje: datetime.date) -> str | None:
    return None if dias is None else tempo.inicio_do_dia_utc((hoje - datetime.timedelta(days=dias)).isoformat())


class _Obras:
    def __init__(self, conn):
        self.de = {r["id"]: nome_obra.campos(r) for r in conn.execute(f"SELECT c.id, {nome_obra.COLUNAS} FROM contratos c")}

    def campos(self, cid) -> dict:
        return {"contrato_id": cid, **(self.de.get(cid) or {"obra": None, "obra_numero": None})}


def _medicao(r) -> dict:
    return {"medicao_id": r["id"], "contrato_id": r["contrato_id"], "titulo": medicoes.titulo(dict(r)),
            "competencia": r["competencia"]}


def _medicoes_de(conn, ids) -> list[dict]:
    ids = [int(i) for i in ids if isinstance(i, int) or (isinstance(i, str) and i.isdigit())]
    if not ids:
        return []
    return [_medicao(r) for r in conn.execute(
        f"SELECT id, contrato_id, numero, tipo, competencia FROM medicoes WHERE id IN ({','.join('?' * len(ids))}) "
        "ORDER BY contrato_id, tipo='reajuste', numero", ids)]


def _do_sistema(conn, desde: str | None, obras: _Obras) -> list[dict]:
    onde, params = ("WHERE e.enviado_em >= ?", (desde,)) if desde else ("", ())
    linhas = conn.execute(f"SELECT e.*, u.nome AS conta FROM envios e LEFT JOIN usuarios u ON u.id=e.usuario_id {onde} "
                          "ORDER BY e.enviado_em DESC, e.id DESC", params).fetchall()
    ids = [r["id"] for r in linhas]
    if not ids:
        return []
    marca = ",".join("?" * len(ids))
    anexos: dict[int, list] = {}
    for a in conn.execute(f"SELECT envio_id, nome, tamanho FROM envio_anexos WHERE envio_id IN ({marca}) ORDER BY id", ids):
        anexos.setdefault(a["envio_id"], []).append({"nome": a["nome"], "tamanho": a["tamanho"]})
    meds: dict[int, list] = {}
    for m in conn.execute(f"SELECT em.envio_id, m.id, m.contrato_id, m.numero, m.tipo, m.competencia FROM envio_medicoes em "
                          f"JOIN medicoes m ON m.id=em.medicao_id WHERE em.envio_id IN ({marca}) "
                          "ORDER BY m.contrato_id, m.tipo='reajuste', m.numero", ids):
        meds.setdefault(m["envio_id"], []).append(_medicao(m))
    pleito = {r["envio_id"]: r["contrato_id"] for r in conn.execute(
        f"SELECT envio_id, contrato_id FROM pleitos WHERE envio_id IN ({marca})", ids)}
    alerta = {r["envio_id"]: r["tipo"] for r in conn.execute(
        f"SELECT envio_id, tipo FROM alertas_seguranca_envios WHERE envio_id IN ({marca})", ids)}
    partes = {r["envio_id"]: dict(r) for r in conn.execute(
        f"SELECT envio_id, arquivo, rodada, parte, partes FROM copia_dono_envios WHERE envio_id IN ({marca})", ids)}
    # o e-mail de teste (DASH_EMAIL_TESTE) nao foi a quem esta' em `para`: so' a auditoria `correio.envio` guarda para
    # onde ele foi de verdade (`correio.registrar_envio`)
    redirecionado: dict[int, str] = {}
    for r in conn.execute(f"SELECT entidade_id, depois FROM audit_log WHERE acao='correio.envio' AND entidade='envio' "
                          f"AND entidade_id IN ({marca}) AND depois LIKE '%redirecionado_para%'", [str(i) for i in ids]):
        try:
            destino = (json.loads(r["depois"]) or {}).get("redirecionado_para")
        except (TypeError, ValueError):
            continue
        if destino:
            redirecionado[int(r["entidade_id"])] = str(destino)

    out, copias = [], {}
    for r in linhas:
        grupo = GRUPO.get(r["tipo"], "outro")
        ms = meds.get(r["id"], [])
        cid = ms[0]["contrato_id"] if ms else pleito.get(r["id"])
        e = {"id": f"s{r['id']}", "envio_id": r["id"], "tipo": grupo, "codigo": r["tipo"], "meio": "sistema",
             "quando": tempo.iso_utc(r["enviado_em"]), "so_dia": False, "conta": r["conta"], "usuario_id": r["usuario_id"],
             "remetente": r["remetente"], "para": _lista(r["para"]), "copia": _lista(r["copia"]), "cco": _lista(r["cco"]),
             "assunto": r["assunto"], "lista_anexos": anexos.get(r["id"], []), "anexos": len(anexos.get(r["id"], [])),
             **obras.campos(cid), "medicoes": [{**m, **obras.campos(m["contrato_id"])} for m in ms]}
        if r["id"] in redirecionado:
            e["teste"] = f"teste, foi para {redirecionado[r['id']]}"
        if grupo == "alerta" and r["id"] in alerta:
            e["alerta"] = _ALERTA.get(alerta[r["id"]], alerta[r["id"]])
        if grupo == "certidao":
            e.update(_rodada(conn, r["enviado_em"]))
        if grupo == "dono" and r["id"] in partes:
            p = partes[r["id"]]
            chave = (p["arquivo"], p["rodada"])
            if chave in copias:                         # as partes da mesma copia: uma linha, a da ultima parte
                junta = copias[chave]
                junta["partes_enviadas"] += 1
                junta["anexos"] += e["anexos"]
                junta["lista_anexos"] = e["lista_anexos"] + junta["lista_anexos"]
                continue
            e.update(partes=p["partes"], partes_enviadas=1)
            copias[chave] = e
        out.append(e)
    return out


def _rodada(conn, enviado_em: str) -> dict:
    """A rodada da cobranca de certidoes do envio: as certidoes cobradas naquele dia (`cobranca_certidoes._motivo`),
    por empresa."""
    dia = tempo.para_local(datetime.datetime.fromisoformat(enviado_em).replace(tzinfo=datetime.timezone.utc)).date()
    empresas: dict[str, list] = {}
    for r in conn.execute("SELECT COALESCE(NULLIF(e.nome_curto, ''), e.nome) AS empresa, t.nome AS certidao "
                          "FROM cobranca_certidoes_envios c JOIN entidades e ON e.id=c.entidade_id "
                          "JOIN certidao_tipos t ON t.id=c.certidao_tipo WHERE c.motivo=? ORDER BY e.nome, t.nome",
                          (f"renovar {dia.isoformat()}",)):
        empresas.setdefault(r["empresa"], []).append(r["certidao"])
    return {"rodada": True, "certidoes": sum(len(v) for v in empresas.values()),
            "empresas": [{"empresa": k, "certidoes": v} for k, v in empresas.items()]}


def _externos(conn, desde: str | None, obras: _Obras) -> list[dict]:
    """Os envios registrados como feitos por fora. `quando` e' a data informada (`so_dia`: sem hora);
    `registrado_em`, o carimbo do registro, que decide o periodo."""
    out = []
    corte = desde or ""

    def linha(id_, tipo, codigo, quando, registrado, conta, ms, cid=None, **extra):
        cid = cid if cid is not None else (ms[0]["contrato_id"] if ms else None)
        return {"id": id_, "envio_id": None, "tipo": tipo, "codigo": codigo, "meio": "externo",
                "quando": (quando or "")[:10] or None, "so_dia": True,
                "registrado_em": tempo.iso_utc(registrado) if registrado else None, "conta": conta,
                "para": [], "copia": [], "cco": [], "assunto": None, "lista_anexos": [], "anexos": 0, **obras.campos(cid),
                "medicoes": [{**m, **obras.campos(m["contrato_id"])} for m in ms], "numero_oficio": None, **extra}

    for r in conn.execute("SELECT a.id, a.depois, a.criado_em, u.nome FROM audit_log a LEFT JOIN usuarios u "
                          "ON u.id=a.usuario_id WHERE a.acao='notas.envio_externo' AND a.criado_em >= ? ORDER BY a.id",
                          (corte,)):
        d = medicoes._json_dict(r["depois"]) or {}
        out.append(linha(f"xn{r['id']}", "nota", "protocolo", d.get("enviado_em"), r["criado_em"], r["nome"],
                         _medicoes_de(conn, d.get("medicoes") or []), observacao=d.get("observacao"),
                         numero_protocolo=d.get("numero_processo"), numero_oficio=d.get("numero_oficio"),
                         arquivo=bool(d.get("eml"))))
    def do_espelho(espelho_id) -> list[dict]:
        return [_medicao(m) for m in conn.execute(
            "SELECT m.id, m.contrato_id, m.numero, m.tipo, m.competencia FROM espelho_medicoes em JOIN medicoes m "
            "ON m.id=em.medicao_id WHERE em.espelho_id=? ORDER BY m.tipo='reajuste', m.numero", (espelho_id,))]

    for r in conn.execute("SELECT e.id, e.contrato_id, e.envio_externo_em, e.envio_externo_observacao, "
                          "e.envio_externo_registrado_em, u.nome FROM espelhos e LEFT JOIN usuarios u "
                          "ON u.id=e.envio_externo_por WHERE e.envio_externo_em IS NOT NULL "
                          "AND COALESCE(e.envio_externo_registrado_em, '') >= ? ORDER BY e.id", (corte,)):
        out.append(linha(f"xe{r['id']}", "espelho", "espelho", r["envio_externo_em"], r["envio_externo_registrado_em"],
                         r["nome"], do_espelho(r["id"]), cid=r["contrato_id"], observacao=r["envio_externo_observacao"]))
    planilhas = conn.execute("SELECT a.id, a.entidade_id, a.depois, a.criado_em, u.nome FROM audit_log a LEFT JOIN usuarios u "
                             "ON u.id=a.usuario_id WHERE a.acao=? AND a.criado_em >= ? ORDER BY a.id",
                             (medicao_planilhas.ENVIO, corte)).fetchall()
    desfeitos = medicao_planilhas.envios_desfeitos(conn, list({r["entidade_id"] for r in planilhas}))
    for r in planilhas:
        d = medicoes._json_dict(r["depois"]) or {}
        if d.get("origem") != "externo" or r["id"] in desfeitos:
            continue
        out.append(linha(f"xp{r['id']}", "planilha", "planilha", d.get("enviado_em"), r["criado_em"], r["nome"],
                         _medicoes_de(conn, [r["entidade_id"]]), meio_externo=d.get("meio"),
                         numero_protocolo=d.get("numero_protocolo"), numero_oficio=d.get("numero_oficio"),
                         versao=d.get("versao")))
    for r in conn.execute("SELECT a.id, a.medicao_id, a.reajuste_id, a.assinado_em, a.motivo, a.criado_em, a.eml, u.nome "
                          "FROM medicao_assinados_envios a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                          "WHERE a.origem='externo' AND a.criado_em >= ? ORDER BY a.id", (corte,)):
        out.append(linha(f"xa{r['id']}", "assinados", "assinados", r["assinado_em"], r["criado_em"], r["nome"],
                         _medicoes_de(conn, [r["medicao_id"], r["reajuste_id"]]), observacao=r["motivo"],
                         arquivo=bool(r["eml"])))
    for r in conn.execute("SELECT p.*, u.nome FROM pleitos p LEFT JOIN usuarios u ON u.id=p.envio_externo_por "
                          "WHERE p.envio_externo_registrado_em >= ? AND p.situacao='enviado' ORDER BY p.id", (corte,)):
        p = dict(r)
        out.append(linha(f"xc{p['id']}", "carta", pleitos._tipo_envio(p), p["enviado_em"], p["envio_externo_registrado_em"],
                         p["nome"], [], cid=p["contrato_id"], assunto=pleitos._rotulo(p),
                         meio_externo=pleitos.ROTULO_MEIO.get(p["envio_externo_meio"], p["envio_externo_meio"]),
                         numero_protocolo=p["envio_externo_protocolo"], numero_oficio=p["numero_oficio"],
                         observacao=p["envio_justificativa"], arquivo=bool(p["envio_externo_arquivo"])))
    for r in conn.execute("SELECT ce.*, u.nome FROM cartas_externas ce LEFT JOIN usuarios u ON u.id=ce.registrado_por "
                          "WHERE ce.removida_em IS NULL AND ce.registrado_em >= ? ORDER BY ce.id", (corte,)):
        tipo = None if r["tipo"] == "outro" else cartas_externas.TIPOS[r["tipo"]]       # "Outra carta": o assunto diz qual
        assunto = ": ".join(x for x in (tipo, r["assunto"]) if x)
        out.append(linha(f"xo{r['id']}", "carta", "carta_externa", r["enviado_em"], r["registrado_em"], r["nome"], [],
                         cid=r["contrato_id"], assunto=assunto,
                         meio_externo=pleitos.ROTULO_MEIO.get(r["meio"], r["meio"]), numero_protocolo=r["protocolo"],
                         numero_oficio=r["numero_oficio"], arquivo=bool(r["arquivo"])))
    for r in conn.execute("SELECT a.id, a.entidade, a.entidade_id, a.antes, a.depois, a.criado_em, u.nome, q.nome AS de "
                          "FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id "
                          "LEFT JOIN usuarios q ON q.id=json_extract(a.antes, '$.reservado_por') "
                          "WHERE a.acao=? AND a.criado_em >= ? ORDER BY a.id", (envio_reserva.ACAO_ENCERRAR, corte)):
        antes, d = medicoes._json_dict(r["antes"]) or {}, medicoes._json_dict(r["depois"]) or {}
        codigo = _ENCERRADO.get(d.get("tabela") or r["entidade"])
        if codigo is None:
            continue
        ms = (_medicoes_de(conn, [r["entidade_id"]]) if r["entidade"] == "medicao"
              else do_espelho(r["entidade_id"]) if codigo == "espelho" else [])
        # o e-mail e' do dia em que o envio comecou, como na versao encerrada da planilha/carta
        dia = tempo.para_local(datetime.datetime.fromisoformat(antes["reservado_em"])).date().isoformat()
        out.append(linha(f"xr{r['id']}", GRUPO[codigo], codigo, dia, r["criado_em"], r["nome"], ms, meio_externo="E-mail",
                         assunto=f"{d.get('arquivo')}, parte {d.get('parte')} de {d.get('partes')}" if codigo == "copia_dono" else None,
                         observacao=f"Consta nos Enviados de {r['de']}" if r["de"] else "Consta nos Enviados"))
    return out


def _precisa_reconectar(conn, usuario_id: int | None) -> bool:
    """A conta que falhou ainda nao envia AGORA (sem conexao ou recusada): depois de a pessoa reconectar, o e-mail segue
    na lista ate' sair, e o motivo nao a manda reconectar de novo."""
    if usuario_id is None or correio.configuracao()["simulador"]:
        return False
    return (not correio.conectado(usuario_id)
            or falhas_envio.situacao_da_conta(conn, usuario_id)["recusada_em"] is not None)


def _motivo_da_falha(conn, f: dict) -> str:
    """Traduzido na leitura (vale para as falhas ja' gravadas), pela mesma triagem da copia de seguranca por e-mail."""
    detalhe = f["detalhe"] or ""
    if detalhe.startswith("Microsoft 365 não configurado"):
        return SEM_MICROSOFT
    if detalhe == falhas_envio.SEM_QUEM_ENVIE:
        return SEM_QUEM_ENVIE
    if detalhe.startswith("Redirecionamento de e-mail de teste"):
        return DESVIO_ERRADO
    http = re.match(r"Graph respondeu HTTP (\d{3})", detalhe)
    causa = copia_dono_envio.motivo(graph.ErroGraph(detalhe, status=int(http[1]) if http else None))
    if f["motivo"] == "reconectar" or causa == copia_dono_envio.RECONECTAR:
        frase, falta = (SEM_CONEXAO, CONECTAR) if "não está conectada" in detalhe else (RECUSOU_A_CONTA, RECONECTAR)
        return frase + (f": a pessoa precisa {falta} em Minha conta." if _precisa_reconectar(conn, f["usuario_id"]) else ".")
    return _FRASE.get(causa, FALHOU)


def _nao_enviados(conn, obras: _Obras) -> list[dict]:
    out = []
    for f in falhas_envio.abertas(conn):                # da mais nova para a mais antiga
        if falhas_envio.superada(conn, f):
            continue
        ms = _medicoes_de(conn, [f["medicao_id"]])
        cid = f["contrato_id"] or (ms[0]["contrato_id"] if ms else None)
        out.append({"id": f"f{f['id']}", "envio_id": None, "tipo": GRUPO.get(f["tipo"], "outro"), "codigo": f["tipo"],
                    "meio": "sistema", "quando": tempo.iso_utc(f["ultima_em"]), "so_dia": False, "conta": f["conta"],
                    "usuario_id": f["usuario_id"], "para": [], "copia": [], "cco": [], "assunto": f["assunto"],
                    "lista_anexos": [], "anexos": 0, **obras.campos(cid),
                    "medicoes": [{**m, **obras.campos(m["contrato_id"])} for m in ms],
                    "falha": {"motivo": f["motivo"], "texto": _motivo_da_falha(conn, f), "tentativas": f["tentativas"],
                              "primeira_em": tempo.iso_utc(f["primeira_em"])}})
    c = cobranca_certidoes.nao_confirmada(conn, tempo.para_local(tempo.agora_utc()))
    if c is not None:
        quem = c["conta"] or "quem envia"
        out.append({"id": f"i{c['em']}", "envio_id": None, "tipo": "certidao", "codigo": falhas_envio.COBRANCA, "meio": "sistema",
                    "quando": tempo.iso_utc(c["em"]), "so_dia": False, "conta": c["conta"], "usuario_id": None, "para": [],
                    "copia": [], "cco": [], "assunto": f"Certidões a renovar ({c['certidoes']})", "lista_anexos": [],
                    "anexos": 0, **obras.campos(None), "medicoes": [],
                    "falha": {"motivo": "erro", "incerta": True, "tentativas": 1, "primeira_em": tempo.iso_utc(c["em"]),
                              "texto": f"O serviço de e-mail não confirmou o envio: confira os Enviados de {quem}. A lista "
                                       "sai de novo no próximo dia útil."}})
    return out


def _chave(e: dict) -> str:
    # o externo entra pela data informada (fim do dia, para ficar acima do que saiu pelo sistema no mesmo dia)
    return e["quando"] + "T23:59:59" if e["so_dia"] and e["quando"] else (e["quando"] or "")


def listar(conn, periodo: str = "30", hoje: datetime.date | None = None) -> dict:
    """Os envios do periodo (`PERIODOS`: os ultimos 30 ou 7 dias, ou todo), do mais novo ao mais antigo, com os
    tipos da tela; antes deles, os que nao sairam. O periodo conta pelo envio (pelo sistema) ou pelo registro (externo).
    `desde` e' o primeiro dia."""
    hoje = hoje or tempo.hoje_local()
    dias = PERIODOS[periodo]
    desde = _desde_utc(dias, hoje)
    obras = _Obras(conn)
    envios = _do_sistema(conn, desde, obras) + _externos(conn, desde, obras)
    envios.sort(key=_chave, reverse=True)
    return {"periodo": periodo, "desde": None if dias is None else (hoje - datetime.timedelta(days=dias)).isoformat(),
            "ate": hoje.isoformat(), "tipos": [{"id": t, "nome": n} for t, n in TIPOS],
            "envios": _nao_enviados(conn, obras) + envios}

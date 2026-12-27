"""Grava no banco a estrutura normalizada do cadastro (spec 2026-09-21 §8).

Uma transacao so' (db.mutacao): qualquer erro desfaz tudo. Idempotente: reaplicar o mesmo
cadastro nao muda nada. `ensaio=True` roda de verdade e desfaz no fim, para o relatorio
mostrar exatamente o que SERIA gravado.
"""
import json
import sqlite3
from pathlib import Path

from app import (ac_da_carta, arquivos, auditoria, carta, cobranca_orgao, contratos, correcao_aditivo, cronograma, db, dinheiro,
                 oficios, reajuste, tempo)
from app.cadastro_arquivos import (NATUREZAS, STATUS_FINAIS, TIPOS_ADITIVO, TIPOS_COM_NATUREZA,
                                   _corretor_de_reajuste, competencias_do_apostilamento, que_o_sistema_le)


class _Ensaio(Exception):
    """Sinal interno: desfaz a transacao do ensaio."""


def _rel() -> dict:
    return {"criados": [], "alterados": [], "iguais": 0}


def _json(v) -> str:
    return json.dumps(v, ensure_ascii=False, sort_keys=True)


def _diferencas(antes: dict, depois: dict) -> tuple[dict, dict]:
    chaves = [k for k in depois if antes.get(k) != depois[k]]
    return {k: antes.get(k) for k in chaves}, {k: depois[k] for k in chaves}


def _orgaos(conn, usuario_id, orgaos, rel) -> dict[str, int]:
    ids = {}
    for o in orgaos:
        novo = {"nome": o["nome"], "familia": o["familia"], "regras": _json(o["regras"]), "cnpj": o.get("cnpj")}
        ja = conn.execute("SELECT * FROM orgaos WHERE chave=?", (o["chave"],)).fetchone()
        if ja is None:
            cur = conn.execute("INSERT INTO orgaos (chave, nome, familia, regras, cnpj) VALUES (?,?,?,?,?)",
                               (o["chave"], novo["nome"], novo["familia"], novo["regras"], novo["cnpj"]))
            ids[o["chave"]] = cur.lastrowid
            rel["criados"].append(o["chave"])
            auditoria.registrar(conn, usuario_id, "cadastro.orgao", "orgao", cur.lastrowid, None, novo)
            continue
        ids[o["chave"]] = ja["id"]
        antes, depois = _diferencas(dict(ja), novo)
        if not depois:
            rel["iguais"] += 1
            continue
        conn.execute("UPDATE orgaos SET nome=?, familia=?, regras=?, cnpj=? WHERE id=?",
                     (novo["nome"], novo["familia"], novo["regras"], novo["cnpj"], ja["id"]))
        rel["alterados"].append(o["chave"])
        auditoria.registrar(conn, usuario_id, "cadastro.orgao", "orgao", ja["id"], antes, depois)
    return ids


def _entidades(conn, usuario_id, ents, rel) -> dict[str, int]:
    ids = {}
    for e in ents:
        novo = {"nome": e["nome"], "papel": e["papel"], "chave": e["chave"],
                "coligada_rm": e["coligada_rm"], "sigla_oficio": e["sigla_oficio"],
                "emails_faturamento": _json(e.get("emails_faturamento") or []),
                # bloco 4: nome curto (arquivos do ZIP) e folha propria (regularidade mensal)
                "nome_curto": e.get("nome_curto") or e["nome"],
                "regularidade_propria": 1 if e.get("regularidade_propria") else 0}
        ja = conn.execute("SELECT * FROM entidades WHERE cnpj=?", (e["cnpj"],)).fetchone()
        if ja is None and e["papel"] == "lotufo":
            # A empresa própria é uma só: a que a migração 006 semeia (id 1) é a mesma do cadastro, mesmo com
            # outro CNPJ (cadastro de exemplo num banco vazio). Sem isto nasceria uma segunda "lotufo" e a
            # coligada 1 colidiria. Só vale para a semeada que nenhum cadastro reivindicou ainda (chave nula):
            # depois disso, CNPJ digitado errado volta a ser recusado, e duas "lotufo" no YAML também.
            ja = conn.execute("SELECT * FROM entidades WHERE papel='lotufo' AND chave IS NULL "
                              "ORDER BY id LIMIT 1").fetchone()
            if ja is not None:
                novo["cnpj"] = e["cnpj"]
        if ja is None:
            colunas = ["cnpj", *novo]
            cur = conn.execute(
                f"INSERT INTO entidades ({','.join(colunas)}) VALUES ({','.join('?' * len(colunas))})",
                (e["cnpj"], *novo.values()))
            ids[e["chave"]] = cur.lastrowid
            rel["criados"].append(e["chave"])
            auditoria.registrar(conn, usuario_id, "cadastro.entidade", "entidade", cur.lastrowid,
                                None, {**novo, "cnpj": e["cnpj"]})
            continue
        ids[e["chave"]] = ja["id"]
        antes, depois = _diferencas(dict(ja), novo)
        if not depois:
            rel["iguais"] += 1
            continue
        conn.execute(f"UPDATE entidades SET {', '.join(f'{k}=?' for k in novo)} WHERE id=?",
                     (*novo.values(), ja["id"]))
        rel["alterados"].append(e["chave"])
        auditoria.registrar(conn, usuario_id, "cadastro.entidade", "entidade", ja["id"], antes, depois)
    _consorciadas(conn, usuario_id, ents, ids, rel)
    return ids


def _consorciadas(conn, usuario_id, ents, ids, rel) -> None:
    """Composicao dos consorcios: o conjunto do YAML substitui o do banco (cadastro, nao historico
    financeiro); a mudanca vai para a auditoria com as chaves de antes e de depois."""
    chave_de = {v: k for k, v in ids.items()}
    for e in ents:
        if e.get("papel") != "consorcio":
            continue
        cid = ids[e["chave"]]
        antes = sorted(chave_de.get(r[0], str(r[0])) for r in conn.execute(
            "SELECT consorciada_id FROM entidade_consorciadas WHERE consorcio_id=?", (cid,)))
        depois = sorted(e.get("consorciadas") or [])
        if antes == depois:
            continue
        conn.execute("DELETE FROM entidade_consorciadas WHERE consorcio_id=?", (cid,))
        for ch in depois:
            conn.execute("INSERT INTO entidade_consorciadas (consorcio_id, consorciada_id) VALUES (?,?)",
                         (cid, ids[ch]))
        rel["alterados"].append(f"{e['chave']} (consorciadas)")
        auditoria.registrar(conn, usuario_id, "cadastro.consorciadas", "entidade", cid,
                            {"consorciadas": antes}, {"consorciadas": depois})


def aplicar(conn: sqlite3.Connection, usuario_id: int, cad: dict, ensaio: bool = False,
            commit_hash: str | None = None) -> dict:
    rel = {"orgaos": _rel(), "entidades": _rel(), "contratos": _rel(), "instrumentos": _rel(),
           "pleitos": _rel(), "cronograma": _rel(), "geral": _rel(), "espelho": _rel(), "frc": _rel(),
           "custo": _rel(), "avisos": list(cad.get("avisos", [])), "ensaio": ensaio}
    try:
        with db.mutacao(conn):
            ids_orgao = _orgaos(conn, usuario_id, cad["orgaos"], rel["orgaos"])
            ids_ent = _entidades(conn, usuario_id, cad["entidades"], rel["entidades"])
            # docs/adr/0015: so' quando o cadastro declara tipo extra (banco sem a coluna, de antes da 088, segue igual)
            declara_tipos = any(c.get("tipos_cobranca_extras_rm") for c in cad["contratos"])
            tipos_antes = cobranca_orgao.extras_por_contrato(conn) if declara_tipos else {}
            for c in cad["contratos"]:
                _contrato(conn, usuario_id, c, ids_orgao, ids_ent, rel)
            if declara_tipos:
                _conferir_notas_gemeas(conn, tipos_antes, rel["avisos"])
            _geral(conn, usuario_id, _materializar_geral(cad.get("geral"), ensaio), rel["geral"])
            _espelhos(conn, usuario_id, cad.get("espelho") or [], rel["espelho"], ensaio)
            _frcs(conn, usuario_id, cad.get("frc") or [], rel["frc"], ensaio)
            if ensaio:
                raise _Ensaio()
            resumo = {k: {"criados": len(v["criados"]), "alterados": len(v["alterados"]),
                          "iguais": v["iguais"]}
                      for k, v in rel.items() if isinstance(v, dict)}
            conn.execute("INSERT INTO cadastro_aplicacoes (commit_hash, usuario_id, resumo) VALUES (?,?,?)",
                         (commit_hash, usuario_id, _json(resumo)))
            auditoria.registrar(conn, usuario_id, "cadastro.aplicar", "cadastro", None, None,
                                {"commit": commit_hash, **resumo})
    except _Ensaio:
        pass
    return rel


def _linha_do_par(p: dict) -> str:
    return (f"{p['obra']}: nota {p['numero']} (coligada {p['coligada']}) de {_data_br(p['emissao'])}, "
            f"{dinheiro.format_brl(p['valor_centavos'])}: idmov {p['idmov_antiga']} (tipo {p['tipo_antiga']}) e "
            f"idmov {p['idmov_nova']} (tipo {p['tipo_nova']})")


def _conferir_notas_gemeas(conn, tipos_antes: dict[int, frozenset[str]], avisos: list[str]) -> None:
    """docs/adr/0015: as notas gemeas das obras com tipo extra (`diretoria.notas_gemeas_de_tipo_extra`: a nota com o
    movimento refeito no RM e a antiga, as duas ativas e contando). Com os contratos ja' gravados na transacao:

    - no contrato que GANHOU tipo extra nesta aplicacao, havendo par, RECUSA o cadastro inteiro (vale tambem para o
      ensaio) dizendo quais sao: o numero sairia em dobro nas telas sem ninguem notar;
    - no contrato que JA' declarava o tipo, o par que apareceu depois vira AVISO em toda aplicacao e em todo ensaio,
      sem recusar: travar prenderia mudanca sem relacao com o par.

    A antiga que o RM deixou de devolver sai sozinha: a sincronizacao a marca como excluida (issue #755) e o par some.
    Sobra o par que o RM ainda devolve inteiro, e esse se resolve pela correcao de cadastro ou no proprio RM."""
    from app import diretoria   # import local: so' este passo precisa da conta do faturado
    pares = []
    for contrato_id, tipos in sorted(cobranca_orgao.extras_por_contrato(conn).items()):
        novos = tipos - tipos_antes.get(contrato_id, frozenset())
        if novos:
            pares += diretoria.notas_gemeas_de_tipo_extra(conn, contrato_id, novos)
        if tipos - novos:
            ja = diretoria.notas_gemeas_de_tipo_extra(conn, contrato_id, tipos - novos)
            avisos += [f"{_linha_do_par(p)}: a nota conta duas vezes no a receber e no faturado. Se o RM deixou de "
                       "devolver a mais antiga, ela sai sozinha na sincronização; se devolve as duas, tire uma da conta "
                       "(`desconsiderar_nf`) ou cancele no RM"
                       for p in sorted(ja, key=lambda p: (str(p["numero"]), p["idmov_antiga"], p["idmov_nova"]))]
    if not pares:
        return
    pares.sort(key=lambda p: (p["obra"], str(p["numero"]), p["idmov_antiga"], p["idmov_nova"]))
    obras = list(dict.fromkeys(p["obra"] for p in pares))
    tipos = sorted({t for p in pares for t in (p["tipo_antiga"], p["tipo_nova"])
                    if t not in cobranca_orgao.CODTMV_COBRANCA})
    raise ValueError(
        f"declarar o tipo de movimento {', '.join(tipos)} em {', '.join(obras)} faria "
        + ("1 nota contar" if len(pares) == 1 else f"{len(pares)} notas contarem")
        + " duas vezes no a receber e no faturado: o movimento foi refeito no RM, chegou como nota nova e a mais "
        "antiga continua ativa.\n" + "\n".join(f"  - {_linha_do_par(p)}" for p in pares) + "\n"
        "Se o RM deixou de devolver a mais antiga, a sincronização a marca como excluída depois de duas rodadas "
        "completas: espere e aplique de novo. Se o RM devolve as duas, tire da conta a mais antiga de cada par, em "
        "`cadastro corrigir-medicoes`: `desligar_nf` se ela estiver ligada a uma medição e `desconsiderar_nf` com "
        "{idmov: N}; com baixa, a nota só sai cancelada no RM. Depois aplique o cadastro de novo.")


def _data_br(iso: str | None) -> str:
    return f"{iso[8:10]}/{iso[5:7]}/{iso[:4]}" if iso and len(iso) >= 10 else "sem data"


# status do cadastro -> contratos.estado. "em_encerramento" nao e' estado do banco: e'
# 'ativo' com encerramento_iniciado_em preenchido (migracao 018).
_ESTADO = {"ativo": "ativo", "suspenso": "suspenso", "em_encerramento": "ativo", "encerrado": "encerrado",
           "rescindido": "rescindido"}
_EVENTO = {("ativo", "suspenso"): "suspensao", ("suspenso", "ativo"): "retomada",
           ("ativo", "encerrado"): "encerramento", ("suspenso", "encerrado"): "encerramento",
           ("ativo", "rescindido"): "rescisao", ("suspenso", "rescindido"): "rescisao"}
_ORIGEM_EVENTO = "Cadastro versionado"
_CAMPOS_CONTRATO = ("nome_curto", "orgao", "orgao_id", "entidade_id", "objeto", "municipio", "lei", "cno",
                    "numero_processo", "centro_custo_rm", "valor_original_centavos",
                    "percentual_direito_bp", "execucao_inicio", "execucao_fim", "vigencia_inicio",
                    "vigencia_fim", "sem_reajuste", "encerramento_iniciado_em", "destinatarios_extras",
                    "copia_extras",
                    "estado", "documentos", "objeto_completo", "cno_arquivo", "folga_vigencia_dias",
                    "centros_custo_anteriores_rm", "objeto_carta", "garantia_apolice", "garantia_vigencia_fim",
                    "garantia_arquivo", "indice_reajuste", "pecas_no_oficio", "passos_medicao", "carta_medicao",
                    "tipos_cobranca_extras_rm", "centro_custo_empresa_rm", "numero_curto", "nome_exibicao")
_CAMPOS_FISCAL = ("nome", "cargo", "tratamento", "portaria")


def _no_disco(pasta: str, caminho: str, ext: str, ensaio: bool) -> str:
    """Copia um arquivo do cadastro para a pasta de dados pelo hash (a producao nao le o checkout).
    No ensaio so' calcula o caminho: nada vai para o disco."""
    dados = Path(caminho).read_bytes()
    if ensaio:
        return f"{pasta}/{arquivos.sha_de(dados)}.{ext}"
    return arquivos.gravar_bytes(pasta, dados, ext)[0]


def _materializar_geral(geral: dict | None, ensaio: bool) -> dict | None:
    """Troca os caminhos do checkout pelos arquivos na pasta de dados: timbre (bloco 5) e modelo do QDOP (bloco 8)."""
    if geral and "qdop" in geral:
        geral = {**geral, "qdop": {"modelo": _no_disco("modelos", geral["qdop"]["modelo_caminho"], "xlsx", ensaio)}}
    if not geral or "cartas" not in geral:
        return geral
    cartas = {**geral["cartas"], "emitentes": {}}
    for chave, e in (geral["cartas"].get("emitentes") or {}).items():
        e = dict(e)
        caminho = e.pop("logo_caminho", None)
        e["logo"] = _no_disco("modelos", caminho, Path(caminho).suffix.lstrip(".").lower(), ensaio) \
            if caminho else None
        cartas["emitentes"][chave] = e
    return {**geral, "cartas": cartas}


def _frcs(conn, usuario_id, lista, rel, ensaio) -> None:
    """frc.yaml -> frc_consorcios (issue #110; antes, semente da migracao 032). O cadastro e' a verdade: outro
    valor atualiza a linha, auditado. Consorcio que sai do frc.yaml fica no banco (as FRCs emitidas apontam para ele)."""
    for f in lista:
        imagens = {}
        for campo in ("logo", "qr"):            # qr: issue #1098; sem ele no frc.yaml, a chave nem entra nos dados
            caminho = f.get(f"{campo}_caminho")
            imagens[campo] = _no_disco("modelos", caminho, Path(caminho).suffix.lstrip(".").lower(), ensaio) \
                if caminho else None
        novo = {"formulario": f["formulario"], "ultimo_anterior": f["ultimo_anterior"],
                "dados": _json({**f["dados"], "logo": imagens["logo"],
                                **({"qr": imagens["qr"]} if imagens["qr"] else {})})}
        ja = conn.execute("SELECT formulario, ultimo_anterior, dados FROM frc_consorcios WHERE consorcio=?",
                          (f["consorcio"],)).fetchone()
        if ja is None:
            conn.execute("INSERT INTO frc_consorcios (consorcio, formulario, ultimo_anterior, dados) VALUES (?,?,?,?)",
                         (f["consorcio"], novo["formulario"], novo["ultimo_anterior"], novo["dados"]))
            rel["criados"].append(f["consorcio"])
            auditoria.registrar(conn, usuario_id, "cadastro.frc", "frc_consorcio", f["consorcio"], None, novo)
            continue
        antes, depois = _diferencas(dict(ja), novo)
        if not depois:
            rel["iguais"] += 1
            continue
        conn.execute("UPDATE frc_consorcios SET formulario=?, ultimo_anterior=?, dados=?, atualizado_em=datetime('now') "
                     "WHERE consorcio=?", (novo["formulario"], novo["ultimo_anterior"], novo["dados"], f["consorcio"]))
        rel["alterados"].append(f["consorcio"])
        auditoria.registrar(conn, usuario_id, "cadastro.frc", "frc_consorcio", f["consorcio"], antes, depois)


def _indice_das_bases(bases: list[dict]) -> str | None:
    """Texto de contratos.indice_reajuste, derivado das datas-base (issue #397): o indice da base unica; com mais
    de uma, `AAAA-MM: indice (aplica_a)` separadas por "; ". Sem base, nulo."""
    if not bases:
        return None
    if len(bases) == 1:
        return bases[0]["indice"]
    return "; ".join(f"{d['mes']}: {d['indice']}" + (f" ({d['aplica_a']})" if d.get("aplica_a") else "")
                     for d in sorted(bases, key=lambda d: d["mes"]))


def _data_do_fim(conn, usuario_id, cid: int, c: dict) -> bool:
    """A data do encerramento (ou da rescisao) declarada em `status_desde` vira o evento que a pagina da obra le em
    "encerrada desde" (`contratos._status_desde`), inclusive na obra que ja' entra encerrada, que nao passa por
    transicao de estado. Evento gravado nao muda: a data igual a' do evento que vale nao grava nada (reaplicar nao
    duplica); a data diferente entra como evento novo, que diz a que corrige e passa a valer. Sem a data, nada."""
    if c["status"] not in STATUS_FINAIS or not c["status_desde"]:
        return False
    tipo = contratos.EVENTO_POR_ESTADO[c["status"]]
    antes = contratos.data_do_evento_de_estado(conn, cid, tipo)
    if antes == c["status_desde"]:
        return False
    obs = _ORIGEM_EVENTO if antes is None else f"{_ORIGEM_EVENTO}: corrige a data anterior ({antes})"
    conn.execute("INSERT INTO contrato_eventos (contrato_id, tipo, data, observacao) VALUES (?,?,?,?)",
                 (cid, tipo, c["status_desde"], obs))
    auditoria.registrar(conn, usuario_id, "cadastro.contrato_evento", "contrato", cid,
                        None if antes is None else {"tipo": tipo, "data": antes},
                        {"tipo": tipo, "data": c["status_desde"]})
    return True


def _contrato(conn, usuario_id, c, ids_orgao, ids_ent, rel) -> int:
    nome_orgao = conn.execute("SELECT nome FROM orgaos WHERE id=?", (ids_orgao[c["orgao"]],)).fetchone()[0]
    ja = conn.execute("SELECT * FROM contratos WHERE numero_instrumento=?",
                      (c["numero_instrumento"],)).fetchone()
    # Bloco 7: medicao final marcada na operacao preserva o encerramento mesmo com o YAML em `ativo`.
    tem_final = ja is not None and conn.execute(
        "SELECT 1 FROM medicoes WHERE contrato_id=? AND final=1 LIMIT 1", (ja["id"],)).fetchone() is not None
    if c["status"] == "em_encerramento":
        enc = c["status_desde"]
    elif ja is not None and (c["status"] in STATUS_FINAIS or tem_final):
        enc = ja["encerramento_iniciado_em"]
        if tem_final and c["status"] == "ativo":
            rel["avisos"].append(f"{c['nome_curto']}: medição final marcada na operação; atualize o YAML "
                                 f"para status em_encerramento")
    else:
        enc = None
    novo = {"nome_curto": c["nome_curto"], "orgao": nome_orgao, "orgao_id": ids_orgao[c["orgao"]],
            "entidade_id": ids_ent[c["entidade"]], "objeto": c["objeto"], "municipio": c["municipio"],
            "lei": c["lei"], "cno": c["cno"], "numero_processo": c["numero_processo"],
            "centro_custo_rm": c["centro_custo_rm"],
            "valor_original_centavos": c["valor_original_centavos"],
            "percentual_direito_bp": c["percentual_direito_bp"],
            "execucao_inicio": c["execucao_inicio"], "execucao_fim": c["execucao_fim"],
            "vigencia_inicio": c["vigencia_inicio"], "vigencia_fim": c["vigencia_fim"],
            "sem_reajuste": 1 if c["sem_reajuste"] else 0, "encerramento_iniciado_em": enc,
            "destinatarios_extras": _json(c["destinatarios_extras"]),
            "copia_extras": _json(c["copia_extras"]) if c.get("copia_extras") else None,
            "estado": _ESTADO[c["status"]],
            "documentos": _json(c["documentos"]) if c.get("documentos") else None,
            "objeto_completo": c.get("objeto_completo"),
            "cno_arquivo": _no_disco("anexos", c["cno_caminho"], "pdf", rel["ensaio"]) if c.get("cno_caminho")
            else None,
            "folga_vigencia_dias": c.get("folga_vigencia_dias"),
            "centros_custo_anteriores_rm": _json(c["centros_custo_anteriores_rm"])
            if c.get("centros_custo_anteriores_rm") else None,
            "objeto_carta": c.get("objeto_carta"),
            # issue #65: garantia (apolice, fim da vigencia, PDF)
            "garantia_apolice": c.get("garantia_apolice"), "garantia_vigencia_fim": c.get("garantia_vigencia_fim"),
            "garantia_arquivo": _no_disco("anexos", c["garantia_caminho"], "pdf", rel["ensaio"])
            if c.get("garantia_caminho") else None,
            "indice_reajuste": _indice_das_bases(c["datas_base"]),
            # issue #462: a lista vazia e' gravada ('[]': nenhuma vai no oficio); ausente, NULL (segue o orgao)
            "pecas_no_oficio": None if c.get("pecas_no_oficio") is None else _json(c["pecas_no_oficio"]),
            # issue #660: como acima; '[]' e' a obra sem fluxo de medicao, NULL segue a familia do orgao
            "passos_medicao": None if c.get("passos_medicao") is None else _json(c["passos_medicao"]),
            # issue #953: o texto da carta de medicao do contrato; sem a chave, NULL (a carta vem pronta)
            "carta_medicao": None if c.get("carta_medicao") is None else _json(c["carta_medicao"]),
            # docs/adr/0015: tipos de movimento do RM que so' nesta obra tambem sao cobranca ao orgao; sem nenhum, NULL
            "tipos_cobranca_extras_rm": _json(c["tipos_cobranca_extras_rm"])
            if c.get("tipos_cobranca_extras_rm") else None,
            # docs/adr/0005: o centro de custo da propria empresa para o contrato de consorcio; sem a chave, NULL
            "centro_custo_empresa_rm": c.get("centro_custo_empresa_rm"),
            # o nome da obra na tela (`app.nome_obra`, migracao 101); sem as chaves, NULL: aparece o nome_curto
            "numero_curto": c.get("numero_curto"), "nome_exibicao": c.get("nome_exibicao")}
    mudou = False
    # A troca dos tipos de cobranca muda o a receber, o faturado e o vinculo das notas da obra: o relatorio (e o
    # ensaio) diz o antes e o depois ao lado do nome, em vez de so' "alterado".
    # leitura tolerante (`cobranca_orgao.tipos_gravados`): celula ilegivel vale "nenhum" e e' regravada abaixo
    celula = dict(ja or {}).get("tipos_cobranca_extras_rm")
    tipos_antes = sorted(cobranca_orgao.tipos_gravados(celula, ja["id"] if ja is not None else None))
    tipos_depois = c.get("tipos_cobranca_extras_rm") or []
    rotulo = c["nome_curto"]
    if tipos_antes != tipos_depois:
        rotulo += (f" (tipos de cobrança extras do RM: {', '.join(tipos_antes) or 'nenhum'} → "
                   f"{', '.join(tipos_depois) or 'nenhum'})")
    if not cobranca_orgao.legivel(celula):
        # a regravacao da celula sem o motivo apareceria no relatorio so' como "~ Obra"
        rotulo += " (tipos de cobrança extras do RM: a célula gravada estava ilegível e foi regravada pelo arquivo)"
    if ja is None:
        colunas = ["numero_instrumento", *_CAMPOS_CONTRATO]
        cur = conn.execute(
            f"INSERT INTO contratos ({','.join(colunas)}) VALUES ({','.join('?' * len(colunas))})",
            [c["numero_instrumento"], *[novo[k] for k in _CAMPOS_CONTRATO]])
        cid = cur.lastrowid
        mudou = True
        rel["contratos"]["criados"].append(rotulo)
        auditoria.registrar(conn, usuario_id, "cadastro.contrato", "contrato", cid, None,
                            {"numero_instrumento": c["numero_instrumento"], **novo})
    else:
        cid = ja["id"]
        antes, depois = _diferencas(dict(ja), novo)
        if "valor_original_centavos" in depois and conn.execute(
                "SELECT 1 FROM medicoes WHERE contrato_id=? AND congelada=1 LIMIT 1", (cid,)).fetchone():
            raise ValueError(f"{c['nome_curto']}: o valor original não muda com medição congelada; "
                             "a alteração de valor entra como instrumento")
        if depois:
            sets = ", ".join(f"{k}=?" for k in depois)
            conn.execute(f"UPDATE contratos SET {sets} WHERE id=?", [*depois.values(), cid])
            if "estado" in depois:
                tipo = _EVENTO.get((antes["estado"], depois["estado"]))
                if tipo is None:
                    raise ValueError(f"{c['nome_curto']}: mudança de estado não prevista: "
                                     f"{antes['estado']} → {depois['estado']}")
                conn.execute("INSERT INTO contrato_eventos (contrato_id, tipo, data, observacao) "
                             "VALUES (?,?,?,?)",
                             (cid, tipo, c["status_desde"] or tempo.hoje_local().isoformat(),
                              _ORIGEM_EVENTO))
            mudou = True
            auditoria.registrar(conn, usuario_id, "cadastro.contrato", "contrato", cid, antes, depois)
    if _data_do_fim(conn, usuario_id, cid, c):
        mudou = True

    # Datas-base: o cadastro e' a verdade (configuracao, nao historico financeiro).
    atuais = {r["mes"]: {"indice": r["indice"], "aplica_a": r["aplica_a"]} for r in conn.execute(
        "SELECT mes, indice, aplica_a FROM contrato_datas_base WHERE contrato_id=?", (cid,))}
    desejadas = {d["mes"]: {"indice": d["indice"], "aplica_a": d.get("aplica_a") or ""} for d in c["datas_base"]}
    if atuais != desejadas:
        conn.execute("DELETE FROM contrato_datas_base WHERE contrato_id=?", (cid,))
        conn.executemany("INSERT INTO contrato_datas_base (contrato_id, mes, indice, aplica_a) VALUES (?,?,?,?)",
                         [(cid, m, v["indice"], v["aplica_a"]) for m, v in sorted(desejadas.items())])
        mudou = True
        auditoria.registrar(conn, usuario_id, "cadastro.datas_base", "contrato", cid, atuais, desejadas)

    # Fiscais: historico. Nenhuma linha se apaga; o fiscal vigente e' o de `desde` mais recente entre os do arquivo.
    # O e-mail e' opcional (migracao 094): sem ele, a linha e' a de mesmo nome e data, e o e-mail fica nulo.
    no_arquivo, pessoas = set(), _pessoas_na_lista(conn, cid) if ja is not None else None
    for i, f in enumerate(c["fiscais"]):
        if f["email"] is not None and any((x["email"], x["desde"]) == (f["email"], f["desde"]) for x in c["fiscais"][i + 1:]):
            continue                    # o mesmo e-mail e a mesma data sao uma linha so': vale o ultimo do arquivo
        onde, args = ("email=?", (cid, f["email"], f["desde"])) if f["email"] is not None else \
            ("email IS NULL AND nome=?", (cid, f["nome"], f["desde"]))
        sql_linha = f"SELECT id, nome, cargo, tratamento, portaria FROM contrato_fiscais WHERE contrato_id=? AND {onde} AND desde=?"
        if conn.execute(sql_linha, args).fetchone() is None:
            # O e-mail entrou ou saiu do cadastro: a linha do mesmo fiscal (nome e data) e' corrigida, em vez de o
            # fiscal aparecer duas vezes. Sai o endereco generico do orgao que so' preenchia o campo; entra o que
            # um documento do orgao passou a provar. Endereco que outra linha do cadastro usa nao e' mexido.
            emails_do_cadastro = {x["email"] for x in c["fiscais"] if x["desde"] == f["desde"] and x["email"]}
            outra = None
            if f["nome"].strip():
                outra = next((r for r in conn.execute(
                    "SELECT id, email FROM contrato_fiscais WHERE contrato_id=? AND nome=? AND desde=? ORDER BY id",
                    (cid, f["nome"], f["desde"]))
                    if (r["email"] is None) != (f["email"] is None) and r["email"] not in emails_do_cadastro), None)
            if outra is not None:
                conn.execute("UPDATE contrato_fiscais SET email=? WHERE id=?", (f["email"], outra["id"]))
                auditoria.registrar(conn, usuario_id, "cadastro.fiscal", "contrato", cid,
                                    {"nome": f["nome"], "desde": f["desde"], "email": outra["email"]},
                                    {"nome": f["nome"], "desde": f["desde"], "email": f["email"]})
            else:
                conn.execute("INSERT INTO contrato_fiscais (contrato_id, nome, email, desde) VALUES (?,?,?,?)",
                             (cid, f["nome"], f["email"], f["desde"]))
                auditoria.registrar(conn, usuario_id, "cadastro.fiscal", "contrato", cid, None, f)
            mudou = True
        # Bloco 5: cargo, tratamento e portaria sao descricao do fiscal (vao na carta) e podem ser corrigidos. O nome
        # tambem: escrito errado, ou outra pessoa no e-mail geral do orgao.
        linha = conn.execute(sql_linha, args).fetchone()
        no_arquivo.add(linha["id"])
        antes_f = {k: linha[k] for k in _CAMPOS_FISCAL}
        depois_f = {k: f.get(k) for k in _CAMPOS_FISCAL}
        if antes_f != depois_f:
            conn.execute("UPDATE contrato_fiscais SET nome=?, cargo=?, tratamento=?, portaria=? WHERE id=?",
                         (*(depois_f[k] for k in _CAMPOS_FISCAL), linha["id"]))
            mudou = True
            auditoria.registrar(conn, usuario_id, "cadastro.fiscal", "contrato", cid, antes_f,
                                {"email": f["email"], "desde": f["desde"], **depois_f})
    ac = (c.get("carta_medicao") or {}).get("ac")
    if _fiscais_fora_do_arquivo(conn, usuario_id, cid, c["nome_curto"], no_arquivo, ac, rel["avisos"]):
        mudou = True
    _ac_do_texto(conn, cid, c["nome_curto"], ac, pessoas, rel["avisos"])

    if ja is not None:
        if mudou:
            rel["contratos"]["alterados"].append(rotulo)
        else:
            rel["contratos"]["iguais"] += 1
    _instrumentos(conn, usuario_id, cid, c, rel["instrumentos"], rel["avisos"])
    _pleitos_anteriores(conn, usuario_id, cid, c, rel["pleitos"], rel["avisos"])
    _soltar_pleitos_sem_reajuste(conn, usuario_id, cid, c, rel["pleitos"])
    _apostilamentos_de_reajuste(conn, usuario_id, cid, c, rel["pleitos"], rel["avisos"])
    _aditivos_de_reajuste(conn, usuario_id, cid, c, rel["pleitos"], rel["avisos"])
    _cronograma(conn, usuario_id, cid, c, rel["cronograma"], rel["avisos"])
    _custo(conn, usuario_id, cid, c, rel["custo"])
    return cid


def _marca_o_fiscal_de_fora(conn) -> bool:
    """False no banco anterior a' migracao 128 (testes de migracao antiga)."""
    return "fora_do_cadastro_em" in {r[1] for r in conn.execute("PRAGMA table_info(contrato_fiscais)")}


def _fiscais_fora_do_arquivo(conn, usuario_id, contrato_id, obra: str, no_arquivo: set[int], ac: list[str] | None,
                             avisos: list[str]) -> bool:
    """O fiscal que o arquivo nao tem mais (posto na obra errada, e-mail trocado por engano) fica marcado e deixa de
    valer na carta e no e-mail (`carta.fiscal_vigente`); a linha continua, como historico. O que volta ao arquivo volta
    a valer. True se algo mudou."""
    if not _marca_o_fiscal_de_fora(conn):
        return False
    mudou = False
    linhas = conn.execute("SELECT id, nome, email, desde, fora_do_cadastro_em FROM contrato_fiscais WHERE contrato_id=? "
                          "ORDER BY desde, id", (contrato_id,)).fetchall()
    for r in linhas:
        saiu = r["id"] not in no_arquivo
        if saiu == (r["fora_do_cadastro_em"] is not None):
            continue
        conn.execute("UPDATE contrato_fiscais SET fora_do_cadastro_em=CASE WHEN ? THEN datetime('now') END WHERE id=?",
                     (saiu, r["id"]))
        quem = {"nome": r["nome"], "email": r["email"], "desde": r["desde"]}
        auditoria.registrar(conn, usuario_id, "cadastro.fiscal", "contrato", contrato_id,
                            {**quem, "no_cadastro": saiu}, {**quem, "no_cadastro": not saiu})
        if saiu:
            # a mesma pessoa em outra linha do arquivo (de preferencia a da mesma data): so' o e-mail ou a data mudou
            segue = next(iter(sorted((x for x in linhas if x["id"] in no_arquivo and x["nome"] and x["nome"] == r["nome"]),
                                     key=lambda x: x["desde"] != r["desde"])), None)
            if segue is None:
                avisos.append(f"{obra}: o fiscal {r['nome'] or r['email']} (desde {_data_br(r['desde'])}"
                              f"{', ' + r['email'] if r['nome'] and r['email'] else ''}) saiu do arquivo e deixa de valer "
                              + ("no e-mail e nas outras cartas" if ac else "na carta e no e-mail"))
            else:
                o_que = [(f"o e-mail {r['email'] or 'em branco'}", segue["email"] or "em branco")] \
                    if r["email"] != segue["email"] else []
                if r["desde"] != segue["desde"]:
                    o_que.append((f"a data {_data_br(r['desde'])}", _data_br(segue["desde"])))
                avisos.append(f"{obra}: {r['nome']} segue no arquivo; " + "; ".join(
                    f"{velho} deixa de valer, e vale {novo}" for velho, novo in o_que))
        mudou = True
    return mudou


def _pessoas_na_lista(conn, contrato_id) -> set[str]:
    if not _marca_o_fiscal_de_fora(conn):
        return set()
    return {r[0] for r in conn.execute("SELECT COALESCE(NULLIF(nome, ''), email) FROM contrato_fiscais "
                                       "WHERE contrato_id=? AND fora_do_cadastro_em IS NULL", (contrato_id,))}


def _ac_do_texto(conn, contrato_id, obra: str, ac: list[str] | None, antes: set[str] | None, avisos: list[str]) -> None:
    """O "A/C" escrito no texto da carta da obra (`carta_medicao.ac`) nao segue a lista de fiscais. Sem o fiscal vigente
    nele, avisa a cada vez enquanto traz um fiscal de antes; o que nao se reconhece (setor, apelido), so' quando a lista
    muda de pessoa. Com o vigente, so' quando sai outra pessoa que ele tambem traz. `antes`: a lista antes deste aplicar
    (None na obra nova)."""
    if not ac or not _marca_o_fiscal_de_fora(conn):
        return
    hoje, lista = tempo.hoje_local(), _pessoas_na_lista(conn, contrato_id)
    f = carta.fiscal_vigente(conn, contrato_id, hoje.isoformat())
    agora = (f["nome"] or f["email"]) if f else None
    if ac_da_carta.cita(ac, agora):
        # o nome corrigido na lista tambem "sai", mas e' de quem segue nela
        avisar = any(ac_da_carta.cita(ac, x) and not any(ac_da_carta.cita([x], y) for y in lista) for x in (antes or set()) - lista)
    else:
        avisar = antes not in (None, lista) or ac_da_carta.fiscal_de_antes(conn, contrato_id, ac, hoje) is not None
    if avisar:
        avisos.append(f"{obra}: a carta da medição segue o A/C escrito em carta_medicao.ac ({', '.join(ac)}), e "
                      + (f"o fiscal agora é {agora}" if agora else "a obra está sem fiscal vigente") + ": confira lá também")


_CAMPOS_GRUPO = ("nome", "tarefas", "itens_planilha", "titulos_planilha", "item_chave")


def _custo(conn, usuario_id, contrato_id, c, rel) -> None:
    """Issue #489: secao `custo:` -> contratos.projeto_rm/custo_* e custo_grupos. Cadastro, nao historico financeiro:
    o yaml e' a verdade. O grupo casa pelo nome (o id fica estavel quando so' a ordem ou as tarefas mudam); o que saiu
    do yaml sai do banco. Uma entrada de auditoria com o antes e o depois inteiros; igual, nada e' gravado."""
    if "projeto_rm" not in {r[1] for r in conn.execute("PRAGMA table_info(contratos)")}:
        # banco anterior a' migracao 067 (testes de migracao antiga): sem secao `custo:`, nao ha' o que fazer
        if c.get("custo") is not None:
            raise ValueError(f"{c['nome_curto']}: o banco ainda não tem a migração 067 (custo por obra); "
                             "reinicie a dashboard para aplicar as migrações e rode o cadastro de novo")
        return
    linha = conn.execute("SELECT projeto_rm, custo_nao_e_custo, custo_sem_tarefa FROM contratos WHERE id=?",
                         (contrato_id,)).fetchone()
    gravados = [{k: g[k] for k in _CAMPOS_GRUPO} for g in contratos.custo_grupos(conn, contrato_id)]
    antes = None
    if linha["projeto_rm"] is not None or gravados:
        antes = {"projeto_rm": linha["projeto_rm"], "sem_tarefa": linha["custo_sem_tarefa"],
                 "nao_e_custo": json.loads(linha["custo_nao_e_custo"]) if linha["custo_nao_e_custo"] else [],
                 "grupos": gravados}
    custo = c.get("custo")
    depois = None if custo is None else {
        "projeto_rm": custo["projeto_rm"], "sem_tarefa": custo["sem_tarefa"], "nao_e_custo": custo["nao_e_custo"],
        # titulos_planilha (#613) ausente = lista vazia, como a coluna nasce na 079
        "grupos": [{**{k: g[k] for k in _CAMPOS_GRUPO if k != "titulos_planilha"},
                    "titulos_planilha": g.get("titulos_planilha") or []} for g in custo["grupos"]]}
    if antes == depois:
        if depois is not None:
            rel["iguais"] += 1
        return
    d = depois or {"projeto_rm": None, "sem_tarefa": None, "nao_e_custo": None, "grupos": []}
    conn.execute("UPDATE contratos SET projeto_rm=?, custo_nao_e_custo=?, custo_sem_tarefa=? WHERE id=?",
                 (d["projeto_rm"], None if d["nao_e_custo"] is None else _json(d["nao_e_custo"]), d["sem_tarefa"],
                  contrato_id))
    nomes = [g["nome"] for g in d["grupos"]]
    for antigo in {g["nome"] for g in gravados} - set(nomes):
        conn.execute("DELETE FROM custo_grupos WHERE contrato_id=? AND nome=?", (contrato_id, antigo))
    for ordem, g in enumerate(d["grupos"], 1):
        chave = g["item_chave"] or {}
        valores = (ordem, _json(g["tarefas"]), _json(g["itens_planilha"]), _json(g["titulos_planilha"]),
                   chave.get("codigo"), chave.get("unidade"))
        cur = conn.execute("UPDATE custo_grupos SET ordem=?, tarefas=?, itens_planilha=?, titulos_planilha=?, "
                           "item_chave_codigo=?, item_chave_unidade=? WHERE contrato_id=? AND nome=?",
                           (*valores, contrato_id, g["nome"]))
        if not cur.rowcount:
            conn.execute("INSERT INTO custo_grupos (ordem, tarefas, itens_planilha, titulos_planilha, item_chave_codigo, "
                         "item_chave_unidade, contrato_id, nome) VALUES (?,?,?,?,?,?,?,?)",
                         (*valores, contrato_id, g["nome"]))
    (rel["criados"] if antes is None else rel["alterados"]).append(c["nome_curto"])
    auditoria.registrar(conn, usuario_id, "cadastro.custo", "contrato", contrato_id, antes, depois)


def _cronograma(conn, usuario_id, contrato_id, c, rel, avisos) -> None:
    """Issue #256: uma `cronograma_versoes` por entrada do YAML, com criado_em = data do documento.

    So' acrescenta. Versao aplicada nao muda nem some (correcao e' versao nova, com outra chave); as
    versoes sem linha no cadastro (manuais e a carga de 04/09/2026) ficam na linha do tempo e sao superadas
    pela primeira versao de documento posterior (cronograma.previsto_efetivo); a unica mudanca nelas e' o
    `superada_em` que `cronograma_superadas` grava (issue #395)."""
    nome = c["nome_curto"]
    do_cadastro = {v["chave"] for v in c.get("cronograma") or []}
    for r in conn.execute("SELECT chave FROM cronograma_versoes_cadastro WHERE contrato_id=?", (contrato_id,)):
        if r["chave"] not in do_cadastro:
            raise ValueError(f"{nome}: a versão de cronograma {r['chave']} já foi aplicada e sumiu do cadastro; "
                             "versão aplicada não se apaga (correção é versão nova, com outra chave)")
    # Ordem do documento: o numero das versoes segue a linha do tempo. Nao ha empate: a validacao recusa duas
    # versoes do cadastro com a mesma data (gate Sol, PR #311).
    ordenadas = sorted(enumerate(c.get("cronograma") or []), key=lambda par: (par[1]["data"], par[0]))
    criadas: list[tuple[int, str]] = []
    for _, v in ordenadas:
        rotulo = f"{nome}/{v['chave']} ({'/'.join(reversed(v['data'].split('-')))})"   # DD/MM/AAAA
        itens = sorted(v["itens"])
        ja = conn.execute("SELECT * FROM cronograma_versoes_cadastro WHERE contrato_id=? AND chave=?",
                          (contrato_id, v["chave"])).fetchone()
        if ja is None:
            numero = cronograma.nova_versao(conn, usuario_id, contrato_id, itens, "manual",
                                            data_documento=v["data"])
            vid = conn.execute("SELECT id FROM cronograma_versoes WHERE contrato_id=? AND numero=?",
                               (contrato_id, numero)).fetchone()[0]
            conn.execute("INSERT INTO cronograma_versoes_cadastro (versao_id, contrato_id, chave, origem, "
                         "data_documento, instrumento) VALUES (?,?,?,?,?,?)",
                         (vid, contrato_id, v["chave"], v["origem"], v["data"], v["instrumento"]))
            auditoria.registrar(conn, usuario_id, "cadastro.cronograma", "contrato", contrato_id, None,
                                {"chave": v["chave"], "versao": numero, "origem": v["origem"],
                                 "data_documento": v["data"], "instrumento": v["instrumento"]})
            rel["criados"].append(rotulo)
            criadas.append((numero, rotulo))
            continue
        gravado = {"origem": ja["origem"], "data": ja["data_documento"], "instrumento": ja["instrumento"],
                   "itens": [tuple(r) for r in conn.execute(
                       "SELECT competencia, valor_previsto_centavos FROM cronograma_itens WHERE versao_id=? "
                       "ORDER BY competencia", (ja["versao_id"],))]}
        novo = {"origem": v["origem"], "data": v["data"], "instrumento": v["instrumento"], "itens": itens}
        mudou = [k for k in novo if gravado[k] != novo[k]]
        if mudou:
            raise ValueError(f"{rotulo}: versão de cronograma já aplicada não pode ser alterada "
                             f"({', '.join(mudou)}); registre uma versão nova, com outra chave")
        rel["iguais"] += 1
    superou = _cronograma_superadas(conn, usuario_id, contrato_id, c, rel)
    # code-review (#395): superar sem versao nova pode deixar a obra sem cronograma vigente (curva S vazia)
    if superou and cronograma.vigente(conn, contrato_id) is None:
        avisos.append(f"{nome}: com a versão superada, a obra ficou sem cronograma vigente (sem previsto na "
                      "curva S); inclua a versão do documento em `cronograma`")
    # A versao de documento anterior a uma ja gravada (a carga de 04/09/2026, uma publicada na tela) entra
    # ANTES dela na linha do tempo e nao muda o futuro: quem aplica precisa saber.
    if criadas:
        numero, rotulo = criadas[-1]     # a de documento mais recente desta aplicacao
        vig = cronograma.vigente(conn, contrato_id)["numero"]
        if numero != vig:
            avisos.append(f"{rotulo}: versão aplicada, mas não é a vigente (há versão {vig} com data "
                          "posterior); ela só vale para os meses até a data dessa versão")


def _cronograma_superadas(conn, usuario_id, contrato_id, c, rel) -> bool:
    """Issue #395: `cronograma_superadas` marca `superada_em` nas versoes ja gravadas sem linha no cadastro.

    Irreversivel pelo YAML: tirar o numero da lista nao "dessupera" (nada aqui volta a NULL). Versao do cadastro nao
    se supera assim: correcao e' versao nova. Roda depois das versoes do YAML, para o aviso de vigente ja' ver a
    linha do tempo sem a superada. Devolve se superou alguma nesta aplicacao."""
    nome = c["nome_curto"]
    superou = False
    for numero in c.get("cronograma_superadas") or []:
        v = conn.execute("SELECT v.id, v.superada_em, k.chave FROM cronograma_versoes v "
                         "LEFT JOIN cronograma_versoes_cadastro k ON k.versao_id = v.id "
                         "WHERE v.contrato_id=? AND v.numero=?", (contrato_id, numero)).fetchone()
        if v is None:
            raise ValueError(f"{nome}: cronograma_superadas: a versão {numero} não existe neste contrato")
        if v["chave"] is not None:
            raise ValueError(f"{nome}: cronograma_superadas: a versão {numero} veio do cadastro (chave "
                             f"{v['chave']}) e não se supera; correção é versão nova, com outra chave")
        if v["superada_em"] is not None:
            rel["iguais"] += 1
            continue
        quando = conn.execute("SELECT datetime('now')").fetchone()[0]
        conn.execute("UPDATE cronograma_versoes SET superada_em=? WHERE id=?", (quando, v["id"]))
        auditoria.registrar(conn, usuario_id, "cadastro.cronograma_superada", "contrato", contrato_id, None,
                            {"versao": numero, "superada_em": quando})
        rel["alterados"].append(f"{nome}: versão {numero} superada")
        superou = True
    return superou


# o que o YAML diz de um pleito anterior, a coluna em que ele foi gravado e o nome no aviso do que difere
_CAMPOS_PLEITO = (("data", "enviado_em", "data"), ("dias", "dias", "dias"), ("ciclo", "ciclo", "ciclo"),
                  ("valor_centavos", "valor_centavos", "valor"), ("objeto", "objeto", "objeto"))


def _pleitos_anteriores(conn, usuario_id, contrato_id, c, rel, avisos) -> None:
    """Bloco 7: pleitos enviados antes do sistema viram `pleitos` de origem 'cadastro', ja' enviados.
    A chave e' contrato + tipo + oficio. Pleito ja' gravado com outro dado no YAML continua como esta' e vira aviso; data
    e oficio se corrigem com `corrige` (issue #399, `_corrigir_pleito`). O que saiu do arquivo deixa de contar
    (`_pleitos_fora_do_arquivo`)."""
    no_arquivo: set[int] = set()
    sigla = conn.execute("SELECT e.sigla_oficio FROM contratos k JOIN entidades e ON e.id=k.entidade_id "
                         "WHERE k.id=?", (contrato_id,)).fetchone()
    sigla = sigla[0] if sigla else "LT"
    # issue #399: o pleito corrigido sai da lista; escrito de outro jeito (CT/001, 1) a validacao do arquivo nao o ve
    corrigidos = [(p["tipo"], *_alvo_escrito(p, sigla), p["data_base"] or "")
                  for p in c.get("pleitos_anteriores") or [] if p.get("corrige")]
    for p in c.get("pleitos_anteriores") or []:
        canon = oficios.canonico(p["oficio"], sigla, int(p["data"][:4]))
        if p.get("corrige"):
            no_arquivo.add(_corrigir_pleito(conn, usuario_id, contrato_id, c, p, canon, sigla, rel, avisos))
            continue
        if any(t == p["tipo"] and b == (p["data_base"] or "") and _bate(canon, alvo, exato)
               for t, alvo, exato, b in corrigidos):
            raise ValueError(f"{c['nome_curto']}: o pleito {canon} ({p['tipo']}) é corrigido por outro item; tire-o "
                             "da lista (o item com corrige o substitui)")
        cur = conn.execute(
            "INSERT OR IGNORE INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, dias, numero_oficio, "
            "situacao, enviado_em, usuario_id, valor_centavos, objeto) "
            "VALUES (?,?, 'cadastro', ?,?,?,?, 'enviado', ?,?,?,?)",
            (contrato_id, p["tipo"], p["data_base"], p["ciclo"], p["dias"], canon, p["data"], usuario_id,
             p.get("valor_centavos"), p.get("objeto")))   # issue #398: o pedido de valor
        rotulo = f"{c['nome_curto']}/{p['tipo']} {canon}"
        if cur.rowcount:
            no_arquivo.add(cur.lastrowid)
            rel["criados"].append(rotulo)
            auditoria.registrar(conn, usuario_id, "cadastro.pleito", "pleito", cur.lastrowid, None,
                                {**p, "numero_oficio": canon})
        else:
            rel["iguais"] += 1
            gravado = conn.execute(
                "SELECT id, enviado_em, dias, ciclo, valor_centavos, objeto FROM pleitos WHERE contrato_id=? AND tipo=? "
                "AND numero_oficio=? AND COALESCE(data_base_mes, '')=COALESCE(?, '') AND origem='cadastro'",
                (contrato_id, p["tipo"], canon, p["data_base"])).fetchone()
            if gravado is not None:
                no_arquivo.add(gravado["id"])
            difere = [nome for chave, coluna, nome in _CAMPOS_PLEITO
                      if gravado is not None and p.get(chave) != gravado[coluna]]
            if difere:
                avisos.append(f"{rotulo}: {', '.join(difere)} no YAML difere do gravado; o gravado fica "
                              "(para corrigir a data ou o ofício, use corrige: {oficio, data})")
    _pleitos_fora_do_arquivo(conn, usuario_id, contrato_id, c["nome_curto"], no_arquivo, rel)


def _pleitos_fora_do_arquivo(conn, usuario_id, contrato_id, obra: str, no_arquivo: set[int], rel) -> None:
    """O pleito do cadastro que o arquivo nao tem mais (posto na obra errada) deixa de contar como enviado e solta o termo
    que o atendia; a linha continua, como o fiscal que sai (`_fiscais_fora_do_arquivo`). O que volta ao arquivo volta a
    contar. O pleito feito na tela nao entra aqui."""
    for r in conn.execute("SELECT id, tipo, numero_oficio, situacao, instrumento_chave FROM pleitos WHERE contrato_id=? "
                          "AND origem='cadastro' ORDER BY id", (contrato_id,)).fetchall():
        saiu = r["id"] not in no_arquivo
        if saiu == (r["situacao"] == "descartado"):
            continue
        antes = {"situacao": r["situacao"], "instrumento_chave": r["instrumento_chave"]}
        depois = {"situacao": "descartado" if saiu else "enviado", "instrumento_chave": None}
        conn.execute("UPDATE pleitos SET situacao=?, instrumento_chave=? WHERE id=?", (*depois.values(), r["id"]))
        auditoria.registrar(conn, usuario_id, "cadastro.pleito", "pleito", r["id"], *_diferencas(antes, depois))
        rel["alterados"].append(f"{obra}/{r['tipo']} {r['numero_oficio']}: " + (
            "saiu do arquivo e deixa de contar como enviado" if saiu
            else "voltou ao arquivo e conta de novo como enviado"))


def _br(iso: str) -> str:
    return "/".join(reversed(iso[:10].split("-")))


def _alvo_escrito(p: dict, sigla: str) -> tuple[str, bool]:
    """O oficio gravado que `corrige` aponta, e se ele e' exato. Exato quando o ano esta' escrito no oficio ou vem
    `corrige.data` (o ano dela). Sem os dois, o ano nao se sabe (gate Sol, PR #411): vale so' o numero, e o pleito
    gravado e' procurado entre os existentes (`_alvo_gravado`)."""
    alvo = p["corrige"]
    canon = oficios.canonico(alvo["oficio"], sigla, int((alvo["data"] or p["data"])[:4]))
    if alvo["data"] or oficios._ANO.search(alvo["oficio"]):
        return canon, True
    return canon.rsplit("-", 1)[0] + "-", False


def _bate(numero: str | None, alvo: str, exato: bool) -> bool:
    return numero == alvo if exato else bool(numero) and numero.startswith(alvo) and len(numero) == len(alvo) + 4


def _corrigir_pleito(conn, usuario_id, contrato_id, c, p, canon, sigla, rel, avisos) -> int:
    """Issue #399: `corrige: {oficio, data?}` troca `enviado_em` e `numero_oficio` de um pleito do cadastro ja' gravado
    (a carta real, nao a copia sem protocolo). Pleito da tela nao se corrige pelo YAML. Com a data trocada, a ligacao ao
    termo e' desfeita aqui e refeita pela data nova em `_apostilamentos_de_reajuste`, que roda logo depois; o prazo se
    le' da data. Devolve o id do pleito."""
    alvo = p["corrige"]
    nome = c["nome_curto"]
    escrito, exato = _alvo_escrito(p, sigla)
    mostra = escrito if exato else f"{escrito}<ano>"

    def achar(numero, so_cadastro=False):
        filtro = "AND origem='cadastro' " if so_cadastro else "AND situacao<>'descartado' "
        return conn.execute("SELECT * FROM pleitos WHERE contrato_id=? AND tipo=? AND numero_oficio=? "
                            f"AND COALESCE(data_base_mes, '')=COALESCE(?, '') {filtro}"
                            "ORDER BY origem='cadastro' DESC, id LIMIT 1",
                            (contrato_id, p["tipo"], numero, p["data_base"])).fetchone()

    # reaplicacao (gate Sol, PR #411): o pleito esta' com o oficio e a data novos E a auditoria mostra que foi esta
    # correcao que o levou ate' la' (oficio e, se dita, data de antes), mesmo que a tela tenha usado o numero antigo
    novo = achar(canon, so_cadastro=True)
    if novo is not None and (novo["enviado_em"] or "")[:10] == p["data"]:
        for antes_txt, depois_txt in conn.execute(
                "SELECT antes, depois FROM audit_log WHERE acao='cadastro.pleito' AND entidade='pleito' "
                "AND entidade_id=? AND antes IS NOT NULL ORDER BY id DESC", (str(novo["id"]),)):
            antes, depois = json.loads(antes_txt), json.loads(depois_txt or "{}")
            if not {"enviado_em", "numero_oficio"} & set(antes):        # so' saiu do arquivo ou voltou a ele
                continue
            if (_bate(antes.get("numero_oficio", depois.get("numero_oficio", canon)), escrito, exato)
                    and (not alvo["data"] or (antes.get("enviado_em") or p["data"])[:10] == alvo["data"])
                    and depois.get("numero_oficio", canon) == canon
                    and (depois.get("enviado_em") or p["data"])[:10] == p["data"]):
                _mesmo_ciclo(novo, p, nome)        # gate Sol, rodada 2: o "igual" nao engole ciclo trocado no YAML
                rel["iguais"] += 1
                _avisa_diferencas(novo, p, f"{nome}/{p['tipo']} {canon}", avisos)
                return novo["id"]
    if exato:
        g = achar(escrito)
    else:
        # sem ano: o pleito gravado com esse numero, se for um so' (o de outro ano nao se corrige por engano)
        achados = [r for r in conn.execute(
            "SELECT * FROM pleitos WHERE contrato_id=? AND tipo=? AND COALESCE(data_base_mes, '')=COALESCE(?, '') "
            "AND situacao<>'descartado' ORDER BY id", (contrato_id, p["tipo"], p["data_base"]))
            if _bate(r["numero_oficio"], escrito, False)]
        if len(achados) > 1:
            raise ValueError(f"{nome}: há mais de um pleito {mostra} ({p['tipo']}): "
                             f"{', '.join(r['numero_oficio'] for r in achados)}; escreva o ano em corrige.oficio "
                             "ou diga corrige.data")
        g = achados[0] if achados else None
    if g is None:
        raise ValueError(f"{nome}: pleito {mostra} ({p['tipo']}) a corrigir não existe no banco (num banco montado "
                         "do zero, tire o corrige do item)")
    canon_antigo = g["numero_oficio"]
    if g["origem"] != "cadastro":
        raise ValueError(f"{nome}: o pleito {canon_antigo} ({p['tipo']}) foi criado pela tela e não se corrige "
                         "pelo cadastro")
    _mesmo_ciclo(g, p, nome)
    gravada = (g["enviado_em"] or "")[:10]
    if alvo["data"] and gravada != alvo["data"]:
        raise ValueError(f"{nome}: o pleito {canon_antigo} ({p['tipo']}) está gravado com a data {_br(gravada)}, "
                         f"não {_br(alvo['data'])}")
    if gravada == p["data"] and canon_antigo == canon:
        # gate Sol, rodada 2: sem a auditoria desta correcao, nao ha' o que corrigir; o `corrige` sobra no YAML
        raise ValueError(f"{nome}: o pleito {canon_antigo} ({p['tipo']}) já está com a data {_br(gravada)} e esse "
                         "ofício, sem correção registrada; tire o corrige do item")
    if canon != canon_antigo and (achar(canon) is not None or achar(canon, so_cadastro=True) is not None):
        raise ValueError(f"{nome}: já existe pleito {canon} ({p['tipo']}); a correção de {canon_antigo} "
                         "repetiria o ofício")
    data_mudou = gravada != p["data"]
    # so' a data muda a ligacao ao termo; trocar so' o oficio mantem o termo que atende o pleito
    chave = None if data_mudou else g["instrumento_chave"]
    antes = {"enviado_em": g["enviado_em"], "numero_oficio": canon_antigo, "instrumento_chave": g["instrumento_chave"]}
    depois = {"enviado_em": p["data"], "numero_oficio": canon, "instrumento_chave": chave}
    conn.execute("UPDATE pleitos SET enviado_em=?, numero_oficio=?, instrumento_chave=? WHERE id=?",
                 (p["data"], canon, chave, g["id"]))
    a, d = _diferencas(antes, depois)
    auditoria.registrar(conn, usuario_id, "cadastro.pleito", "pleito", g["id"], a, d)
    if data_mudou and p["tipo"] == "reajuste":
        # revisor e gate Sol (PR #411): a data nova pode mudar qual pleito do ciclo o termo atende. Desliga os outros
        # pleitos do mesmo ciclo e `_apostilamentos_de_reajuste` religa todos pela regra de sempre (o ultimo enviado
        # ate' a data do termo), chegando ao mesmo estado de uma aplicacao do zero
        for o in conn.execute("SELECT id, instrumento_chave FROM pleitos WHERE contrato_id=? AND tipo='reajuste' "
                              "AND data_base_mes=? AND ciclo=? AND instrumento_chave IS NOT NULL AND id<>?",
                              (contrato_id, g["data_base_mes"], g["ciclo"], g["id"])).fetchall():
            conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE id=?", (o["id"],))
            auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", o["id"],
                                {"instrumento_chave": o["instrumento_chave"]}, {"instrumento_chave": None})
    mudancas = []
    if data_mudou:
        mudancas.append(f"data {_br(gravada)} → {_br(p['data'])}")
    if canon != canon_antigo:
        mudancas.append(f"ofício {canon_antigo} → {canon}")
    rel["alterados"].append(f"{nome}/{p['tipo']}: pleito {canon_antigo}: {', '.join(mudancas)}")
    _avisa_diferencas(g, p, f"{nome}/{p['tipo']} {canon}", avisos)
    return g["id"]


def _mesmo_ciclo(gravado, p, nome) -> None:
    if p["tipo"] == "reajuste" and gravado["ciclo"] != p["ciclo"]:
        raise ValueError(f"{nome}: o pleito {gravado['numero_oficio']} (reajuste) está gravado no ciclo "
                         f"{gravado['ciclo']}, não {p['ciclo']}; corrige troca só a data e o ofício")


def _avisa_diferencas(gravado, p, rotulo, avisos) -> None:
    """Revisor e gate Sol (PR #411): o que `corrige` nao troca (dias, valor, objeto) e difere do gravado vira o mesmo
    aviso do pleito sem `corrige` (#398); o ciclo diferente ja' parou antes."""
    difere = [nome for chave, coluna, nome in _CAMPOS_PLEITO
              if chave not in ("data", "ciclo") and p.get(chave) != gravado[coluna]]
    if difere:
        avisos.append(f"{rotulo}: {', '.join(difere)} no YAML difere do gravado; o gravado fica "
                      "(corrige troca só a data e o ofício)")


def _ultimo_pleito_ate(conn, contrato_id, base, ciclo, data):
    """O ultimo pleito de reajuste enviado do ciclo ate' a data do termo: o que o termo atende."""
    return conn.execute("SELECT id, instrumento_chave, numero_oficio FROM pleitos WHERE contrato_id=? "
                        "AND tipo='reajuste' AND data_base_mes=? AND ciclo=? AND situacao='enviado' "
                        "AND date(enviado_em) <= date(?) ORDER BY enviado_em DESC, id DESC LIMIT 1",
                        (contrato_id, base, ciclo, data)).fetchone()


def _soltar_pleitos_sem_reajuste(conn, usuario_id, contrato_id, c, rel) -> None:
    """O aditivo de reajuste corrigido para fora do reajuste nao atende pleito: a ligacao sai, auditada, antes de os
    termos que valem procurarem o pleito deles."""
    for chave in reajuste.aditivos_que_perderam_o_reajuste(conn, contrato_id):
        for p in conn.execute("SELECT id, numero_oficio FROM pleitos WHERE contrato_id=? AND tipo='reajuste' "
                              "AND instrumento_chave=? ORDER BY id", (contrato_id, chave)).fetchall():
            conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE id=?", (p["id"],))
            auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", p["id"],
                                {"instrumento_chave": chave}, {"instrumento_chave": None})
            rel["alterados"].append(f"{c['nome_curto']}/reajuste {p['numero_oficio']}: sem termo ({chave} foi "
                                    "corrigido e não concede mais o reajuste)")


def _apostilamentos_de_reajuste(conn, usuario_id, contrato_id, c, rel, avisos) -> None:
    """Issue #271 (spec 2026-10-20 §2.2): cada competencia do apostilamento vira uma `reajuste_previsoes` de origem
    'apostilamento' (uma vez por instrumento: reaplicar nao duplica), e o ultimo pleito enviado do mesmo ciclo
    recebe `instrumento_chave`. Roda depois dos instrumentos e dos pleitos anteriores, entao o pleito que entra no
    cadastro depois do termo tambem e' ligado.

    Qual termo vale nao depende desta ordem: e' a leitura (reajuste._termo_vale) que tira o termo corrigido e da'
    precedencia pela data do documento; as previsoes do termo corrigido ficam no historico. A ordem (corrigido antes
    da correcao) serve ao pleito: a correcao herda o pleito ligado a qualquer termo da cadeia que ela corrige; so' o
    termo sem pleito herdado procura, pela data, o ultimo pleito enviado do ciclo ainda sem termo.

    Issue #414: a correcao que fecha a cadeia se reconfere a cada aplicar, ja' ligada ou nao: o pleito que ela atende e'
    o ultimo enviado ate' a data do termo mais antigo da cadeia no mesmo ciclo (o herdado, quando nada mudou). A ligada
    pela regra antiga (a data dela) ou herdada de um elo ligado assim muda para esse pleito, auditada dos dois lados;
    se esse pleito e' de outro termo, nada muda e o aplicar avisa. O termo original ja' ligado fica como esta'."""
    aps = [i for i in c["instrumentos"] if i["tipo"] == "apostilamento_reajuste"]
    if not aps:
        return
    por_chave = {i["chave"]: i for i in aps}
    ordenados = [i for _, i in sorted(enumerate(aps), key=lambda par: (par[1]["data"], par[0]))]
    ordem: list[dict] = []

    def poe(inst, caminho=()):
        if inst in ordem or inst["chave"] in caminho:
            return
        alvo = por_chave.get(inst["corrige"] or "")
        if alvo is not None:
            poe(alvo, (*caminho, inst["chave"]))
        ordem.append(inst)

    for inst in ordenados:
        poe(inst)

    def corrigidos(inst) -> set[str]:
        """Os termos que este corrige, direta ou indiretamente (correcao de correcao). Issue #442, espelho da PR #433:
        so' outro apostilamento de reajuste entra na cadeia; o `corrige` que aponta para um aditivo nao tem efeito,
        senao este passo tiraria o pleito do aditivo e `_aditivos_de_reajuste` o devolveria a cada aplicar."""
        out, k = set(), inst["corrige"]
        while k in por_chave and k not in out:
            out.add(k)
            k = por_chave[k]["corrige"]
        return out

    def ligar(p, inst, motivo="") -> None:
        conn.execute("UPDATE pleitos SET instrumento_chave=? WHERE id=?", (inst["chave"], p["id"]))
        auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", p["id"],
                            {"instrumento_chave": p["instrumento_chave"]}, {"instrumento_chave": inst["chave"]})
        rel["alterados"].append(f"{c['nome_curto']}/reajuste {p['numero_oficio']}: atendido por {inst['chave']}{motivo}")

    corrigidos_por_outro = {i["corrige"] for i in aps if i["corrige"] in por_chave}
    bases = [d["mes"] for d in c["datas_base"]]
    _, ads = reajuste.termos_de_reajuste(conn, contrato_id, bases[0] if len(bases) == 1 else None)

    def cede_ao_aditivo(p, data_termo, base, ciclo, meus=()) -> str | None:
        """Issue #453 (decisao do dono, 08/11/2026): aditivo e apostilamento de reajuste do mesmo ciclo, atende o pleito
        o de data de termo mais antiga (empate: o apostilamento). O aditivo que fica com o pleito `p`: o que ja' o tem
        (ou um elo corrigido da cadeia dele) com data anterior, ou, com `p` livre ou deste termo (`meus`), o de data
        anterior que o atenderia pela data dele (o passo dos aditivos o liga depois). Pleito de outro apostilamento
        nao entra aqui: e' o aviso do #414."""
        if p is None:
            return None
        dono = p["instrumento_chave"]
        if dono in ads:
            b, ci, d, ultimo = ads[dono]
            return ultimo if (b, ci) == (base, ciclo) and d < data_termo else None
        if dono not in (None, *meus):
            return None
        for k, (b, ci, d, ultimo) in sorted(ads.items(), key=lambda par: (par[1][2], par[0])):
            if k == ultimo and (b, ci) == (base, ciclo) and d < data_termo:
                alvo = _ultimo_pleito_ate(conn, contrato_id, b, ci, d)
                if alvo is not None and alvo["id"] == p["id"]:
                    return k
        return None

    def base_ciclo(inst) -> tuple:
        guardada = conn.execute("SELECT data_base_mes FROM instrumentos WHERE contrato_id=? AND chave=?",
                                (contrato_id, inst["chave"])).fetchone()[0]
        # termo ja' aplicado (gate Sol, PR #317): segue na base guardada quando foi aplicado, mesmo que o contrato
        # tenha ganhado ou trocado de data-base depois; o termo novo sem base nem chega aqui (_base_do_termo_novo)
        return (reajuste.base_do_termo(inst["dados"], guardada, bases[0] if len(bases) == 1 else None),
                reajuste.ciclo_do_apostilamento(inst["dados"], inst["data"]))

    for inst in ordem:
        dados = inst["dados"]
        iid = conn.execute("SELECT id FROM instrumentos WHERE contrato_id=? AND chave=?",
                           (contrato_id, inst["chave"])).fetchone()[0]
        base, ciclo = base_ciclo(inst)
        comps = competencias_do_apostilamento(dados)
        if comps and (base is None or ciclo is None):
            # nada de ignorar competencia em silencio: o validar so' avisa (nao sabe o que ja' foi aplicado)
            raise ValueError(f"{c['nome_curto']}/{inst['chave']}: apostilamento com competências sem data-base ou "
                             "ciclo determinável; diga data_base e ciclo no termo")
        # a correcao herda o pleito do termo que corrige (a cadeia inteira); a busca por data e' so' do termo original
        cadeia = corrigidos(inst)
        da_cadeia = conn.execute(
            f"SELECT id, instrumento_chave, numero_oficio, data_base_mes, ciclo FROM pleitos WHERE contrato_id=? "
            f"AND tipo='reajuste' AND instrumento_chave IN ({','.join('?' * len(cadeia))}) ORDER BY id",
            (contrato_id, *cadeia)).fetchall() if cadeia else []
        # so' herda o pleito do mesmo ciclo e data-base; o de outro ciclo fica sem termo (o termo dele foi corrigido)
        herdados = [p for p in da_cadeia if (p["data_base_mes"], p["ciclo"]) == (base, ciclo)]
        mesmos = {p["id"] for p in herdados}
        # issue #414: a correcao que fecha a cadeia decide o herdado junto com a reconferencia, no fim
        reconfere = bool(cadeia) and inst["chave"] not in corrigidos_por_outro and base is not None and ciclo is not None
        for p in da_cadeia:
            if p["id"] in mesmos:
                if not reconfere:
                    ligar(p, inst)
            else:
                conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE id=?", (p["id"],))
                auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", p["id"],
                                    {"instrumento_chave": p["instrumento_chave"]}, {"instrumento_chave": None})
                rel["alterados"].append(f"{c['nome_curto']}/reajuste {p['numero_oficio']}: sem termo "
                                        f"({inst['chave']} corrige {p['instrumento_chave']} para outro ciclo)")
        if base is None or ciclo is None:
            continue
        if comps and not conn.execute("SELECT 1 FROM reajuste_previsoes WHERE instrumento_id=? LIMIT 1",
                                      (iid,)).fetchone():
            conn.executemany(
                "INSERT INTO reajuste_previsoes (contrato_id, data_base_mes, ciclo, competencia, "
                "valor_previsto_centavos, origem, instrumento_id, usuario_id) VALUES (?,?,?,?,?, 'apostilamento', ?,?)",
                [(contrato_id, base, ciclo, x["competencia"], x["valor_centavos"], iid, usuario_id) for x in comps])
            auditoria.registrar(conn, usuario_id, "cadastro.reajuste_previsoes", "instrumento", iid, None,
                                {"chave": inst["chave"], "data_base_mes": base, "ciclo": ciclo, "competencias": comps})
        # termo corrigido nao atende pleito nenhum (senao cada aplicar o religaria e a correcao o desligaria)
        if inst["chave"] in corrigidos_por_outro:
            continue
        atuais = conn.execute("SELECT id, instrumento_chave, numero_oficio FROM pleitos WHERE contrato_id=? "
                              "AND tipo='reajuste' AND instrumento_chave=? ORDER BY id",
                              (contrato_id, inst["chave"])).fetchall()
        # o termo original ja' ligado fica como esta' (issue #414: so' a correcao se reconfere)
        if not reconfere and atuais:
            continue
        # o pleito que o termo atendeu foi enviado ate' a data do termo (reemissao posterior ainda espera o dela). A
        # correcao atende o pleito que o termo original atendeu: conta a data do termo mais antigo da cadeia no mesmo
        # ciclo e data-base, e nao a dela (revisor e gate Sol, PR #411: sem isso a reemissao entre as datas dos dois
        # termos aparecia atendida quando a ligacao herdada se perdia)
        data_termo = min([inst["data"], *(por_chave[k]["data"] for k in cadeia
                                          if k in por_chave and base_ciclo(por_chave[k]) == (base, ciclo))])
        p = conn.execute("SELECT id, instrumento_chave, numero_oficio FROM pleitos WHERE contrato_id=? "
                         "AND tipo='reajuste' AND data_base_mes=? AND ciclo=? AND situacao='enviado' "
                         "AND date(enviado_em) <= date(?) ORDER BY enviado_em DESC, id DESC LIMIT 1",
                         (contrato_id, base, ciclo, data_termo)).fetchone()
        # issue #453: o aditivo do ciclo de data anterior fica com o pleito; o de data posterior o cede a este termo
        cede = cede_ao_aditivo(p, data_termo, base, ciclo, (inst["chave"], *cadeia))
        do_aditivo = p is not None and cede is None and p["instrumento_chave"] in ads
        antes_do_aditivo = f" (termo de {_br(data_termo)}, anterior ao {p['instrumento_chave']})" if do_aditivo else ""
        if not reconfere:
            if p is not None and cede is None and (p["instrumento_chave"] is None or do_aditivo):
                ligar(p, inst, antes_do_aditivo)
            continue
        nome = c["nome_curto"]
        if not do_aditivo and p is not None and (cede or p["instrumento_chave"] not in (None, inst["chave"], *cadeia)):
            # code-review (#414): o pleito esperado e' de outro termo. Nada de adivinhar: a correcao fica com o que tem
            # (herda como antes desta reconferencia) e o aplicar avisa. Issue #453: o esperado que fica com o aditivo
            # de data anterior sai desta correcao, se ela (ou a cadeia) o tinha; os outros herdados ficam
            for a in {x["id"]: x for x in (*atuais, *herdados)}.values():
                if a["id"] == p["id"]:
                    conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE id=?", (a["id"],))
                    auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", a["id"],
                                        {"instrumento_chave": a["instrumento_chave"]}, {"instrumento_chave": None})
                    rel["alterados"].append(f"{nome}/reajuste {a['numero_oficio']}: sem termo ({inst['chave']} cede "
                                            f"o pleito ao {cede}, de termo anterior)")
            outros = [h for h in herdados if h["id"] != p["id"]]
            for h in outros:
                ligar(h, inst)
            if outros or not cede:
                avisos.append(f"{nome}/{inst['chave']}: o último pleito do ciclo {ciclo} enviado até "
                              f"{_br(data_termo)} ({p['numero_oficio']}) é atendido por "
                              f"{cede or p['instrumento_chave']}; a ligação do termo de correção fica como está "
                              "(confira o cadastro)")
            continue
        # issue #414: o pleito livre, herdado da cadeia ou ja' desta correcao e' o destino; o que ela tinha e nao e' o
        # destino (ligado pela regra antiga, a data dela, ou herdado de um elo ligado assim) sai, auditado
        destino = p
        saem = [a for a in (*atuais, *herdados) if destino is None or a["id"] != destino["id"]]
        for a in saem:
            conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE id=?", (a["id"],))
            auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", a["id"],
                                {"instrumento_chave": a["instrumento_chave"]}, {"instrumento_chave": None})
            motivo = (f"religado ao {destino['numero_oficio']}, o último enviado até {_br(data_termo)}" if destino
                      else f"religado: nenhum pleito do ciclo enviado até {_br(data_termo)}")
            rel["alterados"].append(f"{nome}/reajuste {a['numero_oficio']}: sem termo ({inst['chave']} {motivo})")
            if destino is None:
                avisos.append(f"{nome}/{inst['chave']}: o termo de correção atende o último pleito do ciclo {ciclo} "
                              f"enviado até {_br(data_termo)}, e não há; a ligação ao pleito {a['numero_oficio']} saiu")
        if destino is not None and destino["instrumento_chave"] != inst["chave"]:
            ligar(destino, inst, antes_do_aditivo or (" (religado)" if saem else ""))


def _aditivos_de_reajuste(conn, usuario_id, contrato_id, c, rel, avisos) -> None:
    """Issue #390: na SES o reajuste sai por termo aditivo de valor (`natureza: reajuste`). Como o apostilamento, o
    aditivo atende o ultimo pleito de reajuste enviado ate' a data dele, na data-base e no ciclo que ele guarda
    (`reajuste.base_e_ciclo_do_aditivo`, migracao 058: o declarado, senao o do ultimo aniversario antes da
    assinatura), e o pleito recebe `instrumento_chave`.

    A ligacao se confere a cada aplicar (gate Sol, rodada 2, PR #407): se o destino mudou (o `ciclo` declarado depois
    da primeira aplicacao), a ligacao antiga sai, auditada, e a nova entra; sem pleito no destino, a antiga sai com
    aviso. Aditivo sem base determinavel (duas bases, nada declarado) nao se liga nem se desliga: o validar avisa.

    Issue #409: o aditivo corrigido por outro aditivo de reajuste (`corrige`, migracao 059) nao atende pleito nenhum,
    pelo mesmo criterio do motor (`reajuste.aditivo_de_reajuste`). A correcao herda o pleito que um elo da cadeia
    corrigida atendia no mesmo ciclo e data-base, e a busca pela data conta a do aditivo mais antigo da cadeia nesse
    ciclo (como no apostilamento, PR #411). O pleito de outro ciclo fica sem termo; o do mesmo ciclo que a correcao nao
    atende sai com aviso. As duas pontas sao auditadas."""
    bases = [d["mes"] for d in c["datas_base"]]
    unica = bases[0] if len(bases) == 1 else None
    nome = c["nome_curto"]
    aps, _ = reajuste.termos_de_reajuste(conn, contrato_id, unica)
    # quem corrige quem, como o motor le: so' o aditivo de reajuste gravado tira o que ele corrige, e so' outro aditivo
    # (revisor, rodada 1, PR #433: o `corrige` que aponta para um apostilamento nao tem efeito, e a cadeia nunca tem
    # chave de apostilamento, senao este passo desligaria o pleito que `_apostilamentos_de_reajuste` acabou de ligar)
    corrige = dict(conn.execute(f"SELECT a.chave_cadastro, a.corrige_chave FROM aditivos a WHERE a.contrato_id=? "
                                f"AND a.corrige_chave IS NOT NULL AND {reajuste.aditivo_de_reajuste('a', True)} "
                                "AND EXISTS (SELECT 1 FROM aditivos y WHERE y.contrato_id = a.contrato_id "
                                "AND y.chave_cadastro = a.corrige_chave)", (contrato_id,)).fetchall())

    def religar(p, antes, depois) -> None:
        conn.execute("UPDATE pleitos SET instrumento_chave=? WHERE id=?", (depois, p["id"]))
        auditoria.registrar(conn, usuario_id, "cadastro.pleito_atendido", "pleito", p["id"],
                            {"instrumento_chave": antes}, {"instrumento_chave": depois})

    def gravado(chave, com_corrigido=False):
        return conn.execute(f"SELECT * FROM aditivos a WHERE a.contrato_id=? AND a.chave_cadastro=? "
                            f"AND {reajuste.aditivo_de_reajuste('a', com_corrigido)}", (contrato_id, chave)).fetchone()

    def corrigidos(chave) -> list[str]:
        """Os aditivos que este corrige, direta ou indiretamente (correcao de correcao)."""
        out, k = [], corrige.get(chave)
        while k is not None and k not in out:
            out.append(k)
            k = corrige.get(k)
        return out

    # o corrigido nao se liga: quem cuida da ligacao dele e' o ultimo elo da cadeia
    for inst in sorted((i for i in c["instrumentos"] if i["tipo"] in TIPOS_ADITIVO
                        and i["chave"] not in corrige.values()), key=lambda i: i["data"]):
        cadeia = corrigidos(inst["chave"])
        # o que vale e' o gravado (aditivo assinado, nao cancelado, de reajuste, com a base e o ciclo da 058)
        r = gravado(inst["chave"])
        base, ciclo = reajuste.base_e_ciclo_do_aditivo(r, unica) if r is not None else (None, None)
        if base is None and not cadeia:
            continue
        destino = data_busca = None
        if ciclo is not None:
            # o pleito que o aditivo atende se reconfere a cada aplicar pela data (rodada 2 da PR #407), e a correcao
            # conta a data do mais antigo da cadeia no ciclo, como o termo de correcao do apostilamento (#414): o herdado
            # fica quando nada mudou; o pleito do ciclo cadastrado depois, enviado ate' essa data, passa a ser o atendido
            data_busca = min([inst["data"], *(x["data_assinatura"][:10] for k in cadeia
                                              if (x := gravado(k, com_corrigido=True)) is not None
                                              and reajuste.base_e_ciclo_do_aditivo(x, unica) == (base, ciclo))])
            p = conn.execute("SELECT id, instrumento_chave, numero_oficio FROM pleitos WHERE contrato_id=? "
                             "AND tipo='reajuste' AND data_base_mes=? AND ciclo=? AND situacao='enviado' "
                             "AND date(enviado_em) <= date(?) ORDER BY enviado_em DESC, id DESC LIMIT 1",
                             (contrato_id, base, ciclo, data_busca)).fetchone()
            # issue #453: o pleito do apostilamento do ciclo com data de termo posterior passa a este aditivo; o de
            # data anterior ou igual fica com o apostilamento
            if p is not None and (p["instrumento_chave"] in (None, inst["chave"], *cadeia)
                                  or (p["instrumento_chave"] in aps and data_busca < aps[p["instrumento_chave"]][2])):
                destino = p
        # sem base determinavel, as ligacoes do proprio aditivo ficam como estao; as dos corrigidos saem
        chaves = ([inst["chave"]] if base is not None else []) + cadeia
        for p in conn.execute(f"SELECT id, numero_oficio, instrumento_chave, data_base_mes, ciclo FROM pleitos "
                              f"WHERE contrato_id=? AND instrumento_chave IN ({','.join('?' * len(chaves))}) "
                              "ORDER BY id", (contrato_id, *chaves)).fetchall():
            if destino is not None and p["id"] == destino["id"]:
                continue
            religar(p, p["instrumento_chave"], None)
            if p["instrumento_chave"] != inst["chave"]:
                if ciclo is not None and (p["data_base_mes"], p["ciclo"]) != (base, ciclo):
                    para = f"o ciclo {ciclo}" if p["data_base_mes"] == base else f"a data-base {base}, ciclo {ciclo}"
                    rel["alterados"].append(f"{nome}/reajuste {p['numero_oficio']}: sem termo ({inst['chave']} "
                                            f"corrige {p['instrumento_chave']} para {para})")
                    continue
                if destino is not None:
                    # mesmo ciclo, com o pleito atendido em outro (como o religado do apostilamento, #414)
                    rel["alterados"].append(f"{nome}/reajuste {p['numero_oficio']}: sem termo ({inst['chave']} "
                                            f"corrige {p['instrumento_chave']} e atende o {destino['numero_oficio']}, "
                                            f"o último enviado até {_br(data_busca)})")
                    continue
                # mesmo ciclo sem destino (ou correcao sem base ou ciclo determinavel): o ciclo volta a esperar o termo
                rel["alterados"].append(f"{nome}/reajuste {p['numero_oficio']}: sem termo ({inst['chave']} "
                                        f"corrige {p['instrumento_chave']})")
                avisos.append(f"{nome}/{inst['chave']}: corrige {p['instrumento_chave']}, que atendia o pleito "
                              f"{p['numero_oficio']}, e não atende esse pleito; a ligação saiu")
                continue
            rel["alterados"].append(f"{nome}/reajuste {p['numero_oficio']}: sem termo ({inst['chave']} atende o "
                                    f"ciclo {ciclo})")
            if destino is None:
                avisos.append(f"{nome}/{inst['chave']}: o aditivo de reajuste atende o ciclo {ciclo} e não há pleito "
                              f"desse ciclo enviado até a assinatura; a ligação ao pleito {p['numero_oficio']} saiu")
        if destino is not None and destino["instrumento_chave"] != inst["chave"]:
            herdado = destino["instrumento_chave"]
            religar(destino, herdado, inst["chave"])
            rel["alterados"].append(f"{nome}/reajuste {destino['numero_oficio']}: atendido por {inst['chave']}"
                                    + (f" (termo de {_br(data_busca)}, anterior ao {herdado})" if herdado in aps
                                       else f" (corrige {herdado})" if herdado else ""))


# O que torna um aditivo o que ele e': nao muda depois de aplicado (correcao e' instrumento
# novo). Numero, objeto, forma e ordinal sao descricao e podem ser corrigidos. A natureza (#262) aceita so' a
# primeira classificacao de um aditivo sem natureza (NULL) e trava depois (ver `_aditivo`).
_IMUTAVEL_ADITIVO = ("tipo", "delta_valor_centavos", "nova_execucao_fim", "nova_vigencia_fim",
                     "data_assinatura")


def _instrumentos(conn, usuario_id, contrato_id, c, rel, avisos) -> None:
    nome = c["nome_curto"]
    do_cadastro = {i["chave"] for i in c["instrumentos"]}
    # chave -> True se foi aplicada em `aditivos`, False se em `instrumentos`
    aplicadas = {r["chave_cadastro"]: True for r in conn.execute(
        "SELECT chave_cadastro FROM aditivos WHERE contrato_id=? AND chave_cadastro IS NOT NULL",
        (contrato_id,))} | {r["chave"]: False for r in conn.execute(
            "SELECT chave FROM instrumentos WHERE contrato_id=?", (contrato_id,))}
    com_valor = {r[0] for r in conn.execute("SELECT chave_cadastro FROM aditivos WHERE contrato_id=? "
                                            "AND delta_valor_centavos <> 0", (contrato_id,))}
    for chave in aplicadas:
        if chave not in do_cadastro:
            raise ValueError(f"{nome}: o instrumento {chave} já foi aplicado e sumiu do cadastro; "
                             "instrumento aplicado não se apaga (correção é instrumento novo)")
    for inst in c["instrumentos"]:
        # Trocar o tipo para a outra tabela gravaria uma segunda linha com a mesma chave.
        if aplicadas.get(inst["chave"], inst["tipo"] in TIPOS_ADITIVO) != (inst["tipo"] in TIPOS_ADITIVO):
            como = (f"anule o valor dele (aditivo_valor com corrige: {inst['chave']} e delta_valor: 0,00) e registre o "
                    "termo certo em outro instrumento, sem `corrige`" if inst["chave"] in com_valor
                    else "registre um instrumento novo com `corrige`")
            raise ValueError(f"{nome}/{inst['chave']}: instrumento já aplicado não pode ser alterado "
                             f"(tipo → {inst['tipo']}); {como}")
    # Issue #410 (gate Sol, rodada 1, PR #452): o aditivo de reajuste corrigido sai do vigente e a correcao entra no
    # lugar; duas correcoes do mesmo termo somariam as duas. A correcao da correcao forma a cadeia (TA3 corrige TA2).
    corretores: dict[str, str] = {}
    for inst in c["instrumentos"]:
        if _corretor_de_reajuste(inst):
            outro = corretores.setdefault(inst["corrige"], inst["chave"])
            if outro != inst["chave"]:
                raise ValueError(f"{nome}/{inst['chave']}: {outro} já corrige "
                                 f"{inst['corrige']}; corrija a correção (corrige: {outro})")

    # Ordem cronologica (empate: ordem do arquivo): o retrato valor_anterior/valor_novo de
    # cada aditivo depende dos que vieram antes.
    ordenados = [inst for _, inst in sorted(enumerate(c["instrumentos"]), key=lambda par: (par[1]["data"], par[0]))]
    # Issue #410 (gate Sol, rodada 2, PR #452): a correcao de valor vem depois do termo que corrige, mesmo
    # com data anterior; o retrato dela tira o corrigido do vigente, que tem de estar gravado. Entre os demais, a data.
    # Issue #458: so' espera o alvo que `_aditivo` desconta (com valor, pelo criterio de
    # `correcao_aditivo.substitui`); o que nao sai do vigente nao segura a correcao, que segue a data.
    por_chave, feitos, fila = {i["chave"]: i for i in ordenados}, set(), []

    def como_linha(i) -> dict:
        return correcao_aditivo.do_cadastro(i, TIPOS_ADITIVO[i["tipo"]])

    def espera(i) -> bool:
        alvo = por_chave.get(i["corrige"])
        if alvo is None or i["corrige"] in feitos or i["tipo"] not in TIPOS_ADITIVO or alvo["tipo"] not in TIPOS_ADITIVO:
            return False
        x, y, valor = como_linha(i), como_linha(alvo), correcao_aditivo.VALOR
        return (correcao_aditivo.traz(x, valor) and correcao_aditivo.traz(y, valor)
                and correcao_aditivo.substitui(x, y, valor))
    while ordenados:
        k = next((n for n, i in enumerate(ordenados) if not espera(i)), 0)     # ciclo: o validar recusa; segue a data
        fila.append(ordenados.pop(k))
        feitos.add(fila[-1]["chave"])
    # Duas correcoes do mesmo campo (o valor, o fim da execucao, o da vigencia) a partir do mesmo termo: a que ainda
    # nao foi gravada e' recusada. As duas ja' gravadas ficam, com o aviso do `validar`: vale a ultima. O `corrige` que
    # o termo so' de prazo ganha agora (`_aditivo`) conta como novo.
    linhas = [dict(r) for r in conn.execute(
        "SELECT * FROM aditivos WHERE contrato_id=? AND status='assinado' ORDER BY id", (contrato_id,))]
    novas = set()
    for i, a in enumerate(linhas):
        inst = por_chave.get(a["chave_cadastro"])
        if inst is not None and inst["corrige"] and a["corrige_chave"] is None and not _corrige_decide_valor(a, inst):
            a["corrige_chave"] = inst["corrige"]
            novas.add(i)
    for i in fila:
        if i["tipo"] in TIPOS_ADITIVO and i["chave"] not in aplicadas:
            novas.add(len(linhas))
            linhas.append(como_linha(i))
    for i in sorted(novas):
        if motivo := correcao_aditivo.recusa_da_diferenca(linhas, i):
            raise ValueError(f"{nome}/{linhas[i]['chave_cadastro']}: {motivo}")
    sai, conflitos = correcao_aditivo.resolver(linhas)
    for conflito in conflitos:
        if conflito["novo"] not in novas and conflito["outro"] in novas:
            conflito = {**conflito, "novo": conflito["outro"], "outro": conflito["novo"]}
        if conflito["novo"] in novas:
            raise ValueError(f"{nome}/{linhas[conflito['novo']]['chave_cadastro']}: "
                             f"{correcao_aditivo.recusa(linhas, conflito)}")
    for i in correcao_aditivo.misto_sem_valor(linhas):
        if i in novas:
            alvo = linhas[i]["corrige_chave"]
            raise ValueError(f"{nome}/{linhas[i]['chave_cadastro']}: aditivo misto sem valor não diz o que fazer com o "
                             f"valor de {alvo}; para anular o valor, use aditivo_valor com corrige: {alvo} e "
                             "delta_valor: 0,00; para trocar só a data, use aditivo_prazo")
    chaves_novas = {linhas[i]["chave_cadastro"] for i in novas}
    das_datas = [texto for chaves, texto in correcao_aditivo.datas_diferentes(linhas, sai) if chaves_novas & set(chaves)]
    das_datas += [texto for chave, texto in correcao_aditivo.datas_de_outro_termo(linhas, sai) if chave in chaves_novas]
    # o que o `validar` ja' disse esta' em `avisos`: aqui, so' o que ele nao sabe (o que foi assinado na tela)
    avisos += [aviso for texto in das_datas if (aviso := f"{nome}: {texto}") not in avisos]
    for inst in fila:
        rotulo = f"{nome}/{inst['chave']}"
        if inst["tipo"] in TIPOS_ADITIVO:
            _aditivo(conn, usuario_id, contrato_id, inst, rotulo, rel, avisos)
        else:
            _outro(conn, usuario_id, contrato_id, inst, rotulo, rel)


def _conferir_ciclo(rotulo, base, ciclo, data_assinatura) -> None:
    """O ciclo do aditivo de reajuste vai do ano seguinte ao da base ao do ultimo aniversario ate' a assinatura (a
    mesma regra do `cadastro validar`)."""
    if base is None or ciclo is None or not data_assinatura:
        return
    primeiro, ultimo = int(base[:4]) + 1, reajuste.ciclo_do_aditivo(base, data_assinatura)
    if ultimo is None:
        raise ValueError(f"{rotulo}: o aditivo foi assinado antes do primeiro aniversário da data-base {base}; "
                         f"não atende o ciclo {ciclo}")
    if not primeiro <= ciclo <= ultimo:
        raise ValueError(f"{rotulo}: ciclo {ciclo} fora do intervalo da data-base {base}; use um ciclo de {primeiro} "
                         f"a {ultimo} (do ano seguinte ao da data-base ao do último aniversário até a assinatura)")


def _corrige_decide_valor(ja, inst) -> bool:
    """O aditivo cujo `corrige` muda valor: o de reajuste e o que traz valor. O retrato dele (valor_anterior/valor_novo)
    ja' foi gravado com ou sem o corrigido, entao o `corrige` trava na primeira gravacao."""
    return ((ja["natureza"] or inst.get("natureza")) == "reajuste" or bool(inst["delta_valor_centavos"])
            or TIPOS_ADITIVO.get(inst["tipo"]) == "valor")


def _aditivo(conn, usuario_id, contrato_id, inst, rotulo, rel, avisos) -> None:
    novo = {"tipo": TIPOS_ADITIVO[inst["tipo"]], "delta_valor_centavos": inst["delta_valor_centavos"],
            "nova_execucao_fim": inst["nova_execucao_fim"], "nova_vigencia_fim": inst["nova_vigencia_fim"],
            "data_assinatura": inst["data"], "numero": inst["numero"], "objeto": inst["objeto"],
            "forma": "apostilamento" if inst["tipo"].startswith("apostilamento") else "termo_aditivo",
            "ordinal": inst.get("ordinal"),
            # None = nao classificado (conta como execucao); so' o que o YAML declara e' gravado
            "natureza": inst.get("natureza")}
    # Issue #390 (rodada 2, PR #407; migracao 058): o aditivo de reajuste guarda a base (a declarada, senao a unica de
    # agora) e o ciclo declarado; o motor do reajuste le daqui, nao do YAML
    reaj, d = inst.get("natureza") == "reajuste", inst["dados"]
    bases = [r[0] for r in conn.execute("SELECT mes FROM contrato_datas_base WHERE contrato_id=?", (contrato_id,))]
    declarada = d.get("data_base") if reaj else None
    novo["data_base_mes"] = (declarada or (bases[0] if len(bases) == 1 else None)) if reaj else None
    # issue #410 (migracao 061): de onde veio a base; so' a declarada trava, a inferida cede a primeira declaracao
    novo["data_base_origem"] = ("declarada" if declarada else "unica") if novo["data_base_mes"] else None
    novo["ciclo_reajuste"] = int(str(d["ciclo"])[:4]) if reaj and d.get("ciclo") is not None else None
    # issue #409 (migracao 059): o instrumento que este aditivo corrige; o motor do reajuste tira o corrigido
    novo["corrige_chave"] = inst["corrige"]
    ja = conn.execute("SELECT * FROM aditivos WHERE contrato_id=? AND chave_cadastro=?",
                      (contrato_id, inst["chave"])).fetchone()
    if ja is None:
        # #262 (gate Sol): o NULL e' so' do legado. Aditivo de valor novo sem natureza voltaria a inflar o saldo.
        if inst["tipo"] in TIPOS_COM_NATUREZA and novo["delta_valor_centavos"] and novo["natureza"] is None:
            raise ValueError(f"{rotulo}: aditivo de valor novo precisa de `natureza` "
                             f"({' ou '.join(NATUREZAS)}): o reajuste fica fora do saldo")
        _conferir_ciclo(rotulo, novo["data_base_mes"], novo["ciclo_reajuste"], novo["data_assinatura"])
        # issue #410 (comentario da PR #433): a correcao substitui o corrigido no vigente, entao o retrato dela parte do
        # vigente sem ele
        anterior = contratos.vigente(conn, contrato_id,
                                     corretor={**novo, "chave_cadastro": inst["chave"]})["valor_vigente_centavos"]
        cur = conn.execute(
            """INSERT INTO aditivos (contrato_id, tipo, delta_valor_centavos, nova_vigencia_fim,
                   nova_execucao_fim, status, data_assinatura, numero, objeto, forma, chave_cadastro,
                   valor_anterior_centavos, valor_novo_centavos, assinado_por, observacao, ordinal, natureza,
                   data_base_mes, ciclo_reajuste, corrige_chave, data_base_origem)
               VALUES (?,?,?,?,?,'assinado',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (contrato_id, novo["tipo"], novo["delta_valor_centavos"], novo["nova_vigencia_fim"],
             novo["nova_execucao_fim"], novo["data_assinatura"], novo["numero"], novo["objeto"],
             novo["forma"], inst["chave"], anterior, anterior + novo["delta_valor_centavos"], usuario_id,
             f"Corrige {inst['corrige']}" if inst["corrige"] else None, novo["ordinal"], novo["natureza"],
             novo["data_base_mes"], novo["ciclo_reajuste"], novo["corrige_chave"], novo["data_base_origem"]))
        rel["criados"].append(rotulo)
        auditoria.registrar(conn, usuario_id, "cadastro.instrumento", "aditivo", cur.lastrowid, None,
                            {"chave": inst["chave"], **novo})
        return
    for campo in _IMUTAVEL_ADITIVO:
        # A carga legada gravou o agregado como tipo 'valor' sem datas: comparar so' o que o
        # cadastro declara de diferente do que esta' gravado.
        if ja[campo] != novo[campo]:
            como = "um instrumento novo com `corrige`, o mesmo número e a data de assinatura do termo"
            if campo == "data_assinatura":
                # com o valor e o prazo ja' acertados em separado, um lancamento so' com tudo seria recusado
                como = correcao_aditivo.data_por_parte([dict(r) for r in conn.execute(
                    "SELECT * FROM aditivos WHERE contrato_id=? AND status='assinado' ORDER BY id", (contrato_id,))],
                    inst["chave"]) or "um instrumento novo com `corrige`, o mesmo número, a data certa e tudo o que o termo traz"
            raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado "
                             f"({campo}: {ja[campo]!r} → {novo[campo]!r}); registre {como}")
    # #262: a natureza se classifica UMA vez. O aditivo sem classificacao (NULL: aplicado antes da 046, ou sem o
    # campo no YAML) aceita a primeira, auditada; depois trava como os imutaveis -- inclusive apagar o campo.
    if ja["natureza"] is not None and ja["natureza"] != novo["natureza"]:
        raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado "
                         f"(natureza: {ja['natureza']!r} → {novo['natureza']!r}); registre um instrumento novo "
                         "com `corrige` e o mesmo número")
    campos = {k: novo[k] for k in ("numero", "objeto", "forma", "ordinal", "natureza")}
    # base e ciclo do aditivo de reajuste (migracao 058): como a natureza, o NULL (aplicado antes da 058, ou sem
    # declaracao) aceita o primeiro valor, auditado, e trava depois. A base guardada so' muda por declaracao diferente
    # (erro); sem declaracao, segue a guardada mesmo que o contrato ganhe outra base (como a 055 no apostilamento).
    # Issue #410 (migracao 061): so' a base declarada trava. A inferida (a base unica de quando foi aplicado, a do
    # pleito ligado, ou sem origem: gravada antes da 061) cede a primeira declaracao, auditada. O aditivo sem base
    # (aplicado antes da 058) que ja' atende pleito fica na base desse pleito, nao na base unica de agora.
    if reaj:
        if declarada is not None:
            if ja["data_base_mes"] is not None and ja["data_base_origem"] == "declarada" \
                    and declarada != ja["data_base_mes"]:
                raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado (data_base_mes: "
                                 f"{ja['data_base_mes']!r} → {declarada!r}); registre um instrumento novo com `corrige`")
            campos["data_base_mes"], campos["data_base_origem"] = declarada, "declarada"
        elif ja["data_base_mes"] is None:
            do_pleito = [r[0] for r in conn.execute(
                "SELECT DISTINCT data_base_mes FROM pleitos WHERE contrato_id=? AND tipo='reajuste' "
                "AND instrumento_chave=? AND data_base_mes IS NOT NULL", (contrato_id, inst["chave"]))]
            if len(do_pleito) > 1:
                raise ValueError(f"{rotulo}: o aditivo de reajuste atende pleitos de mais de uma data-base "
                                 f"({', '.join(sorted(do_pleito))}); diga a data_base dele no termo")
            if do_pleito:
                campos["data_base_mes"], campos["data_base_origem"] = do_pleito[0], "pleito"
            elif novo["data_base_mes"] is not None:
                campos["data_base_mes"], campos["data_base_origem"] = novo["data_base_mes"], "unica"
    if ja["ciclo_reajuste"] is None:
        if novo["ciclo_reajuste"] is not None:
            campos["ciclo_reajuste"] = novo["ciclo_reajuste"]
    elif novo["ciclo_reajuste"] != ja["ciclo_reajuste"]:
        raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado "
                         f"(ciclo_reajuste: {ja['ciclo_reajuste']!r} → {novo['ciclo_reajuste']!r}); registre um "
                         "instrumento novo com `corrige`")
    # Issue #410 (gate Sol, rodada 1, PR #452): o validar so' confere o ciclo contra a base que o YAML determina; a base
    # efetiva aqui pode ser a guardada (sem declaracao, com duas bases). Ciclo ou base novos se conferem contra o par.
    if "data_base_mes" in campos or "ciclo_reajuste" in campos:
        _conferir_ciclo(rotulo, campos.get("data_base_mes", ja["data_base_mes"]),
                        campos.get("ciclo_reajuste", ja["ciclo_reajuste"]), ja["data_assinatura"])
    # issue #409 (migracao 059): no aditivo com valor o `corrige` decide qual termo vale, entao trava como a natureza:
    # o NULL (aplicado sem ele) aceita o primeiro, auditado e com a observacao "Corrige <chave>" que o INSERT escreve, e
    # trava depois -- inclusive apagar o campo. Os aplicados antes da 059 receberam o da observacao. O aditivo so' de
    # prazo nao tem retrato de valor a preservar: aceita o primeiro `corrige` depois de aplicado, auditado.
    # Issue #410 (gate Sol, rodada 1, PR #452): acrescentar o `corrige` depois de aplicado tiraria o corrigido do vigente
    # com o retrato valor_anterior/valor_novo deste gravado somando o corrigido; instrumento aplicado nao se altera.
    if ja["corrige_chave"] is None:
        if novo["corrige_chave"] is not None:
            if _corrige_decide_valor(ja, inst):
                raise ValueError(f"{rotulo}: instrumento já aplicado não pode ganhar `corrige` "
                                 f"({novo['corrige_chave']}): o valor dele já foi gravado somado ao do corrigido; "
                                 f"tire o campo e anule o valor de {novo['corrige_chave']} num instrumento novo "
                                 f"(aditivo_valor com corrige: {novo['corrige_chave']} e delta_valor: 0,00)")
            campos["corrige_chave"] = novo["corrige_chave"]
            if ja["observacao"] is None:
                campos["observacao"] = f"Corrige {novo['corrige_chave']}"
    elif ja["corrige_chave"] != novo["corrige_chave"] and not _corrige_decide_valor(ja, inst):
        # nao trava o cadastro (PR #433), mas o que vale e' o gravado, e isso se diz
        avisos.append(f"{rotulo}: o cadastro {'tirou o `corrige`' if novo['corrige_chave'] is None else 'trocou o `corrige`'}"
                      f" de um termo já aplicado; continua valendo o gravado (corrige: {ja['corrige_chave']}). Para "
                      "mudar a data, registre um instrumento novo com `corrige`")
    elif ja["corrige_chave"] != novo["corrige_chave"]:
        raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado "
                         f"(corrige: {ja['corrige_chave']!r} → {novo['corrige_chave']!r}); registre um "
                         "instrumento novo com `corrige`")
    antes, depois = _diferencas(dict(ja), campos)
    if not depois:
        rel["iguais"] += 1
        return
    sets = ", ".join(f"{k}=?" for k in depois)
    conn.execute(f"UPDATE aditivos SET {sets} WHERE id=?", [*depois.values(), ja["id"]])
    rel["alterados"].append(rotulo)
    auditoria.registrar(conn, usuario_id, "cadastro.instrumento", "aditivo", ja["id"], antes, depois)


def _base_do_termo_novo(conn, contrato_id, inst, rotulo) -> str:
    """A data-base que o apostilamento de reajuste novo guarda (migracao 055): a dele, senao a base unica do contrato
    agora (as datas-base deste aplicar ja' estao gravadas). Termo sem base ou ciclo determinavel e' recusado, com ou
    sem competencias (gate Sol, rodada 3, PR #317): gravado, ele seria imutavel, tiraria do ciclo o termo que corrige
    e nunca fecharia ciclo nenhum."""
    bases = [r[0] for r in conn.execute("SELECT mes FROM contrato_datas_base WHERE contrato_id=?", (contrato_id,))]
    base = reajuste.base_do_termo(inst["dados"], None, bases[0] if len(bases) == 1 else None)
    if base is None or reajuste.ciclo_do_apostilamento(inst["dados"], inst["data"]) is None:
        raise ValueError(f"{rotulo}: apostilamento de reajuste sem data-base ou ciclo determinável; "
                         "diga data_base e ciclo no termo")
    return base


def _outro(conn, usuario_id, contrato_id, inst, rotulo, rel) -> None:
    novo = {"tipo": inst["tipo"], "numero": inst["numero"], "data": inst["data"],
            "dados": _json({**inst["dados"], "objeto": inst["objeto"], "corrige": inst["corrige"]})}
    ja = conn.execute("SELECT * FROM instrumentos WHERE contrato_id=? AND chave=?",
                      (contrato_id, inst["chave"])).fetchone()
    if ja is None:
        base = _base_do_termo_novo(conn, contrato_id, inst, rotulo) if inst["tipo"] == "apostilamento_reajuste" else None
        cur = conn.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados, pdf, data_base_mes) "
                           "VALUES (?,?,?,?,?,?,?,?)", (contrato_id, inst["chave"], novo["tipo"], novo["numero"],
                                                        novo["data"], novo["dados"], inst["pdf"], base))
        rel["criados"].append(rotulo)
        auditoria.registrar(conn, usuario_id, "cadastro.instrumento", "instrumento", cur.lastrowid, None,
                            {"chave": inst["chave"], **novo})
        return
    def lido(termo) -> dict:
        return {**{c: termo[c] for c in ("tipo", "numero", "data")},
                "dados": _json(que_o_sistema_le(termo["tipo"], json.loads(termo["dados"] or "{}")))}
    gravado, do_arquivo = lido(ja), lido(novo)
    for campo in gravado:
        if gravado[campo] != do_arquivo[campo]:
            raise ValueError(f"{rotulo}: instrumento já aplicado não pode ser alterado ({campo}); "
                             "registre um instrumento novo com `corrige`")
    if ja["pdf"] != inst["pdf"]:
        conn.execute("UPDATE instrumentos SET pdf=? WHERE id=?", (inst["pdf"], ja["id"]))
        rel["alterados"].append(rotulo)
        auditoria.registrar(conn, usuario_id, "cadastro.instrumento", "instrumento", ja["id"],
                            {"pdf": ja["pdf"]}, {"pdf": inst["pdf"]})
        return
    rel["iguais"] += 1


# --- geral.yaml e regra do espelho (bloco 2) ------------------------------------------------

def pasta_modelos() -> Path:
    """Modelos Word copiados pelo hash: a producao nao le o checkout em tempo de execucao."""
    p = db.db_path().parent / "modelos"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _geral(conn, usuario_id, geral, rel) -> None:
    if not geral:
        return
    for chave, valor in geral.items():
        novo = _json(valor)
        ja = conn.execute("SELECT valor FROM cadastro_geral WHERE chave=?", (chave,)).fetchone()
        if ja is None:
            conn.execute("INSERT INTO cadastro_geral (chave, valor) VALUES (?,?)", (chave, novo))
            rel["criados"].append(chave)
            auditoria.registrar(conn, usuario_id, "cadastro.geral", "cadastro_geral", chave, None, valor)
        elif ja["valor"] != novo:
            conn.execute("UPDATE cadastro_geral SET valor=?, atualizado_em=datetime('now') WHERE chave=?",
                         (novo, chave))
            rel["alterados"].append(chave)
            auditoria.registrar(conn, usuario_id, "cadastro.geral", "cadastro_geral", chave,
                                json.loads(ja["valor"]), valor)
        else:
            rel["iguais"] += 1


def _espelhos(conn, usuario_id, lista, rel, ensaio) -> None:
    for e in lista:
        cid = conn.execute("SELECT id FROM contratos WHERE nome_curto=?", (e["contrato"],)).fetchone()
        if cid is None:
            raise ValueError(f"espelho/{e['slug']}.yaml: contrato {e['contrato']!r} não está no banco")
        cid = cid[0]
        modelos = {k: {"arquivo": f"modelos/{m['sha256']}.docx", "sha256": m["sha256"]}
                   for k, m in e["modelos"].items()}
        novo = {"situacao": e["situacao"], "regra": _json(e["regra"]), "modelos": _json(modelos),
                "sha256": e["sha256"]}
        ja = conn.execute("SELECT * FROM espelho_regras WHERE contrato_id=?", (cid,)).fetchone()
        antes = depois = {}
        if ja is not None:
            antes, depois = _diferencas(dict(ja), novo)
            if not depois:
                rel["iguais"] += 1
                continue
        if not ensaio:
            from app import arquivos
            for m in e["modelos"].values():
                # copia pelo hash, reconferindo o que ja' existe (arquivo truncado ou trocado a mao)
                arquivos.gravar_bytes("modelos", Path(m["caminho"]).read_bytes(), "docx")
        if ja is None:
            conn.execute("INSERT INTO espelho_regras (contrato_id, situacao, regra, modelos, sha256) "
                         "VALUES (?,?,?,?,?)",
                         (cid, novo["situacao"], novo["regra"], novo["modelos"], novo["sha256"]))
            rel["criados"].append(e["contrato"])
            auditoria.registrar(conn, usuario_id, "cadastro.espelho", "contrato", cid, None,
                                {"situacao": e["situacao"], "sha256": e["sha256"], "modelos": modelos})
            continue
        conn.execute("UPDATE espelho_regras SET situacao=?, regra=?, modelos=?, sha256=?, "
                     "atualizado_em=datetime('now') WHERE contrato_id=?",
                     (novo["situacao"], novo["regra"], novo["modelos"], novo["sha256"], cid))
        rel["alterados"].append(e["contrato"])
        # a regra em si nao vai para a auditoria (JSON grande); o hash a identifica
        resumo_antes = {k: v for k, v in antes.items() if k != "regra"}
        resumo_depois = {k: v for k, v in depois.items() if k != "regra"}
        if "regra" in depois:
            resumo_antes["regra_sha256"], resumo_depois["regra_sha256"] = ja["sha256"], e["sha256"]
        auditoria.registrar(conn, usuario_id, "cadastro.espelho", "contrato", cid, resumo_antes, resumo_depois)

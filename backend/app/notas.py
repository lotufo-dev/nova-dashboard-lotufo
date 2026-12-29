"""Nota fiscal como ato de operacao (spec §3 passo 3, §7.1): o PDF lido avanca a medicao, o RM confirma.

Uma nota = uma linha em `notas_fiscais` (origem pdf ou rm; ver migracao 021). A nota da Lotufo (CNPJ de
entidade com coligada no RM) e' lida, conferida contra a saida do espelho vigente e ALOCADA a' medicao;
`nota_emitida` fecha quando toda saida esperada tem nota. Nota de consorciada e FRC sao so' documentos.
Nada aqui muda estado para tras.
"""
import datetime
import json

from app import (arquivos, assinatura, auditoria, contratos, db, desfazer, dinheiro, espelho, frc, leitura_nfse, leitura_pdf,
                 medicoes, permissoes, tempo, texto)

EMISSOR_LOTUFO = "lotufo"
EMISSOR_OUTRA = "outra"          # a pessoa disse que o PDF sem leitura e' de outra empresa do consorcio
CAMPOS_CONFERIDOS = ("valor", "iss", "inss", "irrf", "ibs", "cbs", "liquido")   # liquido por ultimo: tolera os tributos
DIAS_AUSENTE_RM = 5
MOTIVO_CANCELADA_RM = "NF cancelada no RM"
MOTIVO_EXCLUIDA_RM = "NF excluída no RM"     # issue #755; o mesmo texto de `sincronizacao_rm.MOTIVO_EXCLUIDA_RM`


# ------------------------------------------------------------------ esperadas

def _espelho_vigente(conn, medicao_id) -> dict | None:
    r = conn.execute("""SELECT e.id, e.saidas FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id
                        WHERE em.medicao_id=? AND e.situacao='vigente' ORDER BY e.versao DESC LIMIT 1""",
                     (medicao_id,)).fetchone()
    return {"id": r["id"], "saidas": json.loads(r["saidas"])} if r else None


def _alocadas(conn, medicao_id) -> list[dict]:
    """As notas ligadas a' medicao. `valor_vinculo_centavos`: o que a nota vale nesta medicao HOJE (docs/adr/0005): o valor
    atual da nota no vinculo inteiro, o da parte no partilhado. `valor_alocado_centavos` e' o do dia do vinculo, e o RM pode
    muda-lo depois. A conferencia gravada e' a do espelho da medicao em que o PDF esta': na nota cujo PDF ficou em outra
    (movida pela correcao de cadastro, ou repartida entre medicoes) ela nao vale aqui e vem vazia."""
    return [{**dict(r), "conferencia": r["conferencia"] if r["pdf_em"] in (None, medicao_id) else None} for r in conn.execute("""
        SELECT n.*, a.id AS alocacao_id, a.partilhada, a.valor_alocado_centavos,
               CASE WHEN a.partilhada=1 THEN a.valor_alocado_centavos ELSE n.valor_centavos END AS valor_vinculo_centavos,
               d.medicao_id AS pdf_em
        FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id LEFT JOIN medicao_documentos d ON d.id=n.documento_id
        WHERE a.medicao_id=? AND a.desfeita_em IS NULL ORDER BY n.emissao, n.id""", (medicao_id,))]


def _casar_saidas(saidas: list[dict], alocadas: list[dict]) -> list[dict]:
    """Cada saida esperada recebe a nota alocada que lhe corresponde, do criterio mais forte ao mais fraco, um por vez em
    todas as saidas: o valor exato que o PDF diz, o valor exato do lancamento no RM, municipio + natureza. O PDF vem
    antes porque o lancamento pode ter o valor da nota vizinha, cujo numero ele teve por um tempo (docs/adr/0005). Uma nota
    atende uma saida so'. Sobra fica sem nota."""
    criterios = (
        lambda s, n: s["valor"] == (n["valor_centavos"] if n.get("valor_pdf_centavos") is None else n["valor_pdf_centavos"]),
        lambda s, n: s["valor"] == n["valor_centavos"],
        lambda s, n: bool(n.get("municipio") and s.get("municipio")) and n["municipio"].lower() == s["municipio"].lower()
        and n.get("natureza_lida") in (None, s["natureza"]))
    livres, com = list(alocadas), [None] * len(saidas)
    for serve in criterios:
        for i, s in enumerate(saidas):
            nota = next((n for n in livres if serve(s, n)), None) if com[i] is None else None
            if nota is not None:
                livres.remove(nota)
                com[i] = nota["id"]
    return [{**s, "nota_id": nota_id} for s, nota_id in zip(saidas, com)]


def esperadas(conn, medicao_id: int) -> list[dict]:
    """Saidas Lotufo do espelho vigente, da natureza da medicao, cada uma com a nota que a atende.

    Leve de proposito (o casador do RM chama por medicao candidata): so' o tipo da medicao, o espelho
    vigente e as alocacoes -- nada de medicoes.detalhe (que carrega mensagens e documentos)."""
    return esperadas_do_espelho(conn, medicao_id) or []


def esperadas_do_espelho(conn, medicao_id: int) -> list[dict] | None:
    """Como `esperadas`, mas distingue (gate Sol, PR #555) a medicao SEM espelho vigente (None) do espelho presente
    sem saida da Lotufo nesta natureza (lista vazia: nada a esperar da Lotufo, e nenhuma nota alocada entra na cota)."""
    m = conn.execute("SELECT tipo FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    esp = _espelho_vigente(conn, medicao_id)
    if m is None or esp is None:
        return None
    natureza = next(k for k, v in espelho.TIPO_POR_NATUREZA.items() if v == m["tipo"])
    saidas = [{"chave": s["chave"], "natureza": s["natureza"], "emissor": s["emissor"], "municipio": s["municipio"],
               "rotulo": s.get("rotulo") or espelho.ROTULO_NATUREZA.get(s["natureza"], s["natureza"]),
               **{c: s[c] for c in ("valor", "iss", "inss", "irrf", "ibs", "cbs", "liquido")}}
              for s in esp["saidas"] if s["natureza"] == natureza and s["emissor"] == EMISSOR_LOTUFO]
    # issue #556: a saida da Lotufo so' e' atendida por nota ATIVA da coligada da Lotufo: a NFS-e ou a fatura do
    # consorcio (outra coligada) no mesmo municipio ou com o mesmo valor nao ocupa a vaga dela. Sem a coligada da
    # Lotufo no cadastro nao ha' como separar: nenhuma nota e' candidata e as saidas ficam faltando (gate Sol, rodada 4
    # da PR #555: falhar fechado, em vez de aceitar qualquer coligada e somar a fatura do consorcio na cota).
    lotufo = _coligada_lotufo(conn)
    candidatas = [n for n in _alocadas(conn, medicao_id)
                  if lotufo is not None and (n.get("situacao") or "ativa") == "ativa" and n["coligada"] == lotufo]
    return _casar_saidas(saidas, candidatas)


def faltam(conn, medicao_id: int) -> int:
    """Saidas da Lotufo ainda sem nota. Espelho vigente sem saida da Lotufo nesta natureza (a nota e' da outra coligada
    do consorcio) e medicao sem espelho esperam ALGUMA nota alocada: "nota emitida" e' uma nota que existe (rodada 5
    da PR #555: a lista vazia fechava sem nota e com a data nula, e a medicao sumia do faturado do mes). A cota da
    Lotufo nesses casos continua zero / sem `da_cota` (pagamento_cota e notas_da_medicao usam `esperadas_do_espelho`)."""
    esp = esperadas_do_espelho(conn, medicao_id)
    if esp:
        return sum(1 for e in esp if e["nota_id"] is None)
    return 0 if _alocadas(conn, medicao_id) else 1


def _coligada_lotufo(conn) -> int | None:
    """Coligada do RM da Lotufo: pela chave do cadastro, ou pelo papel (a entidade 1 semeada pela migracao
    012 vem sem chave ate' o `cadastro aplicar`)."""
    r = conn.execute("SELECT coligada_rm FROM entidades WHERE chave=? OR papel='lotufo' "
                     "ORDER BY (chave=?) DESC, id LIMIT 1", (EMISSOR_LOTUFO, EMISSOR_LOTUFO)).fetchone()
    return r["coligada_rm"] if r else None


def coligada_esperada(conn, medicao_id: int) -> int | None:
    """De qual coligada do RM vem a nota que esta medicao espera: a do EMISSOR da saida esperada (Lotufo,
    coligada 1, quando ha' espelho -- mesmo em obra de consorcio, onde a entidade do contrato e' o consorcio),
    ou a da entidade do contrato (medicao sem espelho)."""
    if esperadas(conn, medicao_id):
        return _coligada_lotufo(conn)
    else:
        r = conn.execute("""SELECT e.coligada_rm FROM medicoes m JOIN contratos c ON c.id=m.contrato_id
                            JOIN entidades e ON e.id=COALESCE(c.entidade_id, 1) WHERE m.id=?""", (medicao_id,)).fetchone()
    return r["coligada_rm"] if r else None


# ------------------------------------------------------------------ conferencia

# Nome do campo na tela (aviso no Inicio e em Avisos), o mesmo de CAMPO em Notas.tsx.
NOME_CAMPO = {"valor": "valor", "iss": "ISS", "inss": "INSS", "irrf": "IRRF", "ibs": "IBS", "cbs": "CBS",
              "liquido": "líquido", "municipio": "município", "tomador": "tomador",
              "sem_saida": "nenhuma nota esperada"}


def _descontam_liquido(saida: dict) -> tuple:
    """Tributos que o espelho descontou do liquido desta saida: INSS e IRRF sempre; o ISS so' com
    `deduz_liquido` (espelho.py), o que a propria saida mostra (liquido = valor - INSS - IRRF - ISS)."""
    sem_iss = saida["valor"] - (saida.get("inss") or 0) - (saida.get("irrf") or 0)
    iss_desconta = saida.get("iss") is not None and saida.get("liquido") == sem_iss - saida["iss"]
    return ("inss", "irrf", "iss") if iss_desconta else ("inss", "irrf")


def conferir(saida: dict, nota: dict, cnpj_orgao: str | None, campos: tuple = CAMPOS_CONFERIDOS) -> list[dict]:
    """Diferencas entre a saida do espelho e a nota lida, cada uma com `grau`: `arredondamento` (ate' 1
    centavo num tributo: o portal arredonda onde a regra trunca) ou `divergente` (valor bruto, municipio,
    tomador, ou tributo acima de 1 centavo). IBS/CBS so' quando a regra os declara (None = nao confere).
    Nota digitada a mao (sem leitura) confere so' o valor: `campos=("valor",)`.
    O liquido (revisao da PR #97) pega o que valor e tributos nao pegam (ISS nao retido, retencao federal
    que o espelho nao modela); e' arredondamento so' quando bate EXATAMENTE com o efeito, com sinal, dos
    arredondamentos de INSS, IRRF e do ISS quando ele desconta o liquido (gate Sol S4)."""
    difs = []
    for c in campos:
        esperado = saida.get(c)
        lido = nota.get(f"{c}_centavos") if c != "valor" else nota.get("valor_centavos")
        if esperado is None or lido == esperado:
            continue
        if c == "liquido":
            efeito = sum(d["nota"] - d["espelho"] for d in difs
                         if d["campo"] in _descontam_liquido(saida) and d["grau"] == "arredondamento")
            grau = "arredondamento" if lido is not None and lido == esperado - efeito else "divergente"
        else:
            grau = ("arredondamento" if c != "valor" and lido is not None and abs(lido - esperado) <= 1 else "divergente")
        difs.append({"campo": c, "espelho": esperado, "nota": lido, "grau": grau})
    if saida.get("municipio") and nota.get("municipio") and saida["municipio"].lower() != nota["municipio"].lower():
        difs.append({"campo": "municipio", "espelho": saida["municipio"], "nota": nota["municipio"], "grau": "divergente"})
    if cnpj_orgao and nota.get("tomador_cnpj") and nota["tomador_cnpj"] != cnpj_orgao:
        difs.append({"campo": "tomador", "espelho": cnpj_orgao, "nota": nota["tomador_cnpj"], "grau": "divergente"})
    return difs


def divergente(conferencia: list[dict]) -> bool:
    return any(d.get("grau") == "divergente" for d in conferencia)


def valor_da_medicao(m: dict) -> int | None:
    """O valor contra o qual a nota sem espelho e' conferida: o aprovado (atestado), senao o pedido (protocolado)."""
    return m["valor_atestado_centavos"] if m["valor_atestado_centavos"] is not None else m["valor_protocolado_centavos"]


def divergencias_da_medicao(conn, medicao_id: int) -> list[dict]:
    """Issue #562: as diferencas gravadas na conferencia das notas ATIVAS alocadas a' medicao, campo a campo, com o
    valor do espelho e o da nota e o grau (`divergente` pede confirmacao no envio; `arredondamento` so' avisa)."""
    out = []
    for n in _alocadas(conn, medicao_id):
        if (n.get("situacao") or "ativa") != "ativa":
            continue
        for d in json.loads(n["conferencia"] or "[]"):
            out.append({"medicao_id": medicao_id, "nota_id": n["id"], "numero": n["numero_int"] or n["numero"],
                        "campo": d["campo"], "espelho": d["espelho"], "nota": d["nota"], "grau": d.get("grau")})
    return out


def acima_da_medicao(conn, medicao_id: int) -> list[dict]:
    """Issue #562: nota ativa alocada com valor maior que o valor da medicao (aprovado, senao pedido; ambos cheios):
    sinal de nota de outra medicao. Medicao sem valor nao compara."""
    m = conn.execute("SELECT valor_atestado_centavos, valor_protocolado_centavos FROM medicoes WHERE id=?",
                     (medicao_id,)).fetchone()
    # issue #589: a execucao que absorveu reajuste negativo compara com o valor do par (o da nota)
    v = medicoes.valor_do_par(conn, medicao_id, valor_da_medicao(m)) if m else None
    if v is None:
        return []
    return [{"medicao_id": medicao_id, "nota_id": n["id"], "numero": n["numero_int"] or n["numero"],
             "alocado_centavos": n["valor_vinculo_centavos"], "medicao_centavos": v}
            for n in _alocadas(conn, medicao_id)
            if (n.get("situacao") or "ativa") == "ativa" and (n["valor_vinculo_centavos"] or 0) > v]


def _cnpj_do_orgao(conn, contrato_id) -> str | None:
    r = conn.execute("SELECT o.cnpj FROM contratos c LEFT JOIN orgaos o ON o.id=c.orgao_id WHERE c.id=?",
                     (contrato_id,)).fetchone()
    return r["cnpj"] if r and r["cnpj"] else None


def _entidade_por_cnpj(conn, cnpj) -> dict | None:
    if not cnpj:
        return None
    r = conn.execute("SELECT * FROM entidades WHERE cnpj=?", (cnpj,)).fetchone()
    return dict(r) if r else None


# ------------------------------------------------------------------ gravacao

def _gravar_documento(conn, usuario, medicao_id, caminho: str, sha: str, tamanho: int, nome: str, tipo_doc: str,
                      lida: dict | None, frc_id: int | None = None, docusign: bool | None = None) -> tuple[int, bool]:
    """Linha em medicao_documentos para um PDF JA' gravado em disco (o arquivo e' escrito ANTES do envelope,
    como api_espelhos.anexar_documento: falha de negocio desfaz o banco e deixa em disco so' um arquivo
    nomeado pelo hash, inofensivo)."""
    # A leitura inteira fica no documento (migracao 032): a FRC soma as notas das consorciadas, que nunca
    # viram `notas_fiscais`. Na FRC assinada fica so' se o PDF tem o carimbo do DocuSign (`frc.sem_carimbo`).
    leitura = (json.dumps(lida, ensure_ascii=False) if tipo_doc == "nfs" and lida
               else json.dumps({"docusign": docusign}) if docusign is not None else None)
    ok = bool(lida and lida.get("ok"))
    consorciada = None
    if ok:
        ent = _entidade_por_cnpj(conn, lida["prestador_cnpj"])
        consorciada = (ent["nome"] if ent and ent["papel"] == "consorciada" else None)
    ja = conn.execute("SELECT id, tipo_doc, nome, leitura, frc_id FROM medicao_documentos WHERE medicao_id=? AND item_id=?",
                      (medicao_id, sha)).fetchone()
    if ja:
        # O mesmo PDF solto antes no lugar errado passa a ser o que a pessoa diz agora: o documento do orgao vira nota ou
        # fatura; a nota sem leitura vira a fatura (ja' conferida por `frc.para_assinar`); a fatura so' vira nota se for
        # lida como nota. A nota lida (ou digitada) nao muda.
        eh_nota = bool(ja["leitura"] and json.loads(ja["leitura"]).get("ok")) or conn.execute(
            "SELECT 1 FROM notas_fiscais WHERE documento_id=?", (ja["id"],)).fetchone() is not None
        trocou = ja["tipo_doc"] != tipo_doc and (
            ja["tipo_doc"] == "evidencia_orgao" or (ja["tipo_doc"], tipo_doc) == ("nfs", "fatura") and not eh_nota
            or (ja["tipo_doc"], tipo_doc) == ("fatura", "nfs") and ok)
        if trocou:
            conn.execute("UPDATE medicao_documentos SET tipo_doc=?, nome=?, arquivo=? WHERE id=?",
                         (tipo_doc, nome[-200:], caminho, ja["id"]))
            auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id,
                                {"documento_id": ja["id"], "tipo_doc": ja["tipo_doc"], "nome": ja["nome"]},
                                {"documento_id": ja["id"], "tipo_doc": tipo_doc, "nome": nome[-200:]})
        # Revisor adversarial na PR #179: a assinada arrastada de novo, ja' conferida pelo texto contra a FRC vigente
        # (frc.para_assinar), passa a valer por ela (anexo sem vinculo, de antes da migracao 038, ou de uma versao
        # que o texto mostra ser igual a' vigente).
        if frc_id and ja["frc_id"] != frc_id:
            conn.execute("UPDATE medicao_documentos SET frc_id=? WHERE id=?", (frc_id, ja["id"]))
            auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id,
                                {"documento_id": ja["id"], "frc_id": ja["frc_id"]},
                                {"documento_id": ja["id"], "frc_id": frc_id})
        # Arrastar de novo o mesmo PDF rele a nota quando a leitura guardada falhou (leiaute que o leitor
        # passou a reconhecer depois, como a nota nova da Guaxe em 09/10/2026); leitura boa nao e' trocada, a nao ser
        # pela que diz que a nota esta' cancelada (a guardada antes de o leitor olhar isso). O que virou a fatura fica com
        # o que se leu dela agora (o carimbo do DocuSign, `frc.sem_carimbo`).
        anterior = json.loads(ja["leitura"]) if ja["leitura"] else {}
        if leitura and (ja["leitura"] is None or (ok and not anterior.get("ok")) or (trocou and tipo_doc == "fatura")
                        or (lida.get("cancelada") and not anterior.get("cancelada"))):
            conn.execute("UPDATE medicao_documentos SET leitura=?, numero_nf=COALESCE(?, numero_nf), "
                         "consorciada=COALESCE(?, consorciada), municipio=COALESCE(?, municipio) WHERE id=?",
                         (leitura, str(lida["numero"]) if ok else None, consorciada,
                          lida.get("municipio") if ok else None, ja["id"]))
        return ja["id"], not trocou
    cur = conn.execute(
        "INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, consorciada, municipio, "
        "item_id, arquivo, sha256, tamanho, leitura, frc_id) VALUES (?,'operacao',?,?,?,?,?,?,?,?,?,?,?)",
        (medicao_id, tipo_doc, nome[-200:], str(lida["numero"]) if ok else None, consorciada,
         lida.get("municipio") if ok else None, sha, caminho, sha, tamanho, leitura, frc_id))
    auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id, None,
                        {"documento_id": cur.lastrowid, "tipo_doc": tipo_doc, "nome": nome[-200:], "sha256": sha,
                         "tamanho": tamanho, "leitura": (lida or {}).get("leiaute"), "ok": ok,
                         **({"frc_id": frc_id} if frc_id else {})})
    return cur.lastrowid, False


# Cancelar (ou apagar) o lancamento no RM nao e' cancelar a nota: o faturamento refaz o lancamento errado com outro
# movimento, e a nota fiscal e' a mesma (docs/adr/0015). `nova` e' um lancamento ativo da nota `n`: mesma coligada e numero
# (`{numero}`), com o valor exato do lancamento antigo ou do PDF (`{valor_pdf}`); a data e a serie podem ter sido o erro
# corrigido.
_NOVA = """nova.idmov IS NOT NULL AND nova.id<>n.id AND nova.coligada=n.coligada AND nova.numero_int={numero}
    AND nova.valor_centavos IN (n.valor_centavos, {valor_pdf})
    AND nova.situacao='ativa' AND nova.desconsiderada_em IS NULL AND nova.excluida_rm_em IS NULL"""
# O numero da nota do PDF (`{doc}`, linha de medicao_documentos) preso ao lancamento `n`: o que o PDF mostra. O do lancamento
# pode ter sido corrigido no RM depois de ele pegar o PDF da vizinha (docs/adr/0005)
_NUMERO_DO_PDF = ("COALESCE(CASE WHEN {doc}.numero_nf NOT GLOB '*[^0-9]*' THEN CAST(NULLIF({doc}.numero_nf,'') AS INTEGER) END, "
                  "n.numero_int)")
# O lancamento que nao conta mais
_FORA = """(n.situacao<>'ativa' OR n.desconsiderada_em IS NOT NULL OR n.excluida_rm_em IS NOT NULL
     OR UPPER(COALESCE(n.status_rm,''))='C')"""


def vias_da_nota(conn, medicao_id: int, cnpj: str | None, numero, valor_centavos: int | None = None) -> set[int]:
    """As impressoes de uma nota (CNPJ do emissor e numero) guardadas na medicao: ids de `medicao_documentos`. Com
    `valor_centavos`, sem as de outro valor (a que nao tem valor lido nem digitado fica)."""
    return {r[0] for r in conn.execute(
        "SELECT d.id FROM medicao_documentos d LEFT JOIN notas_fiscais n ON n.documento_id=d.id "
        "LEFT JOIN entidades e ON e.coligada_rm=n.coligada "        # a digitada: o PDF nao traz CNPJ
        "WHERE d.medicao_id=? AND d.tipo_doc IN ('nf','nfs') AND LTRIM(TRIM(d.numero_nf),'0')=? "
        "AND COALESCE(json_extract(d.leitura,'$.prestador_cnpj'), n.prestador_cnpj, e.cnpj)=? "
        "AND (? IS NULL OR COALESCE(json_extract(d.leitura,'$.valor_centavos'), n.valor_centavos, ?)=?)",
        (medicao_id, str(numero).lstrip("0"), cnpj, valor_centavos, valor_centavos, valor_centavos))}


def _canceladas_no_pdf(conn, medicao_id: int) -> set[int]:
    """As vias, nesta medicao, das notas que alguma impressao mostra cancelada, em qualquer medicao em que ela tenha caido
    (a solta na errada, ou na outra metade do par, tambem vale). E' como se sabe do cancelamento da nota da consorciada,
    que nao esta' no RM. A de outra medicao tem de ter o mesmo valor: a prefeitura e o portal nacional numeram cada um as
    suas, e o numero da cancelada volta noutra nota da mesma empresa.
    A procura le os PDFs de todas as medicoes: dentro de `db.memo_de_leitura`, uma vez por medicao."""
    return db.lembrado(conn, ("notas._canceladas_no_pdf", medicao_id),
                       lambda: _procurar_canceladas_no_pdf(conn, medicao_id), copiar=set)


def _procurar_canceladas_no_pdf(conn, medicao_id: int) -> set[int]:
    out: set[int] = set()
    for r in conn.execute("SELECT medicao_id, leitura FROM medicao_documentos WHERE tipo_doc='nfs' AND LTRIM(TRIM(numero_nf),'0') IN "
                          "(SELECT LTRIM(TRIM(numero_nf),'0') FROM medicao_documentos WHERE medicao_id=? AND tipo_doc IN ('nf','nfs')) "
                          "AND json_extract(leitura,'$.cancelada')=1", (medicao_id,)).fetchall():
        lida = json.loads(r["leitura"])
        out |= vias_da_nota(conn, medicao_id, lida["prestador_cnpj"], lida["numero"],
                            None if r["medicao_id"] == medicao_id else lida.get("valor_centavos"))
    return out


def canceladas_ligadas(conn, medicao_id: int) -> list[dict]:
    """As notas ligadas a' medicao que a impressao mostra canceladas (`_canceladas_no_pdf`): seguem ligadas ate' o RM
    registrar o cancelamento, e nao vao no envio. `falta_a_nova`: a que as substitui nao chegou. Ela pode chegar antes do
    RM, com o mesmo valor (e' a "nota a mais", `_sem_saida`, que trava ate' la') ou com o certo: sem a cancelada, a saida
    que ela ocupava fica com a nova."""
    canceladas = _canceladas_no_pdf(conn, medicao_id)
    if not canceladas:
        return []
    cnpj = dict(conn.execute("SELECT coligada_rm, cnpj FROM entidades WHERE coligada_rm IS NOT NULL").fetchall())
    ligadas = [n for n in _alocadas(conn, medicao_id) if (n["situacao"] or "ativa") == "ativa"
               and not n["desconsiderada_em"] and not n["excluida_rm_em"]]
    fora = [n for n in ligadas if n["documento_id"] in canceladas or canceladas & vias_da_nota(
        conn, medicao_id, n["prestador_cnpj"] or cnpj.get(n["coligada"]), n["numero"])]
    seguem = [n for n in ligadas if n not in fora]
    esp, lotufo = esperadas(conn, medicao_id), _coligada_lotufo(conn)
    if not esp:         # sem espelho, ou sem saida da empresa nesta natureza: qualquer outra nota serve
        return [{**n, "falta_a_nova": not seguem} for n in fora]
    ocupava = {e["nota_id"]: e["chave"] for e in esp}
    vazias = {e["chave"] for e in _casar_saidas(esp, [n for n in seguem if n["coligada"] == lotufo]) if e["nota_id"] is None}
    return [{**n, "falta_a_nova": ocupava.get(n["id"]) in vazias} for n in fora]


def canceladas_sem_a_nova(conn, medicao_id: int) -> list[dict]:
    """As de `canceladas_ligadas` que ainda esperam a que as substitui."""
    return [n for n in canceladas_ligadas(conn, medicao_id) if n["falta_a_nova"]]


def documentos_inativos(conn, medicao_id: int) -> set[int]:
    """Uma NF pode ter varias impressoes e apenas um documento_id. Retira
    tambem as outras vias da mesma medicao, empresa e numero, sem tocar no
    historico nem confundir duas consorciadas com o mesmo numero de nota.
    Cancelada no RM, ou na propria impressao (`_canceladas_no_pdf`).
    A nota desligada desta medicao a' mao tambem sai (`documentos_desligados`), e a partilhada, que tem um PDF em cada
    medicao (`_partilhadas_fora`), e a que mudou de numero no RM (`_de_numero_antigo`). A refeita no RM (`_NOVA`) fica, se o
    lancamento novo esta' ligado a ESTA medicao (`passar_pdf_ao_lancamento_novo` leva o vinculo junto)."""
    return _canceladas_no_pdf(conn, medicao_id) | documentos_desligados(conn, medicao_id) | _partilhadas_fora(
        conn, medicao_id) | _de_numero_antigo(conn, medicao_id) | {r[0] for r in conn.execute(
        "SELECT d.id FROM medicao_documentos original JOIN notas_fiscais n ON n.documento_id=original.id "
        "JOIN medicao_documentos d ON d.medicao_id=original.medicao_id "
        # Na digitacao manual o PDF nao traz CNPJ. A coligada identifica o emissor.
        "LEFT JOIN entidades e ON e.coligada_rm=n.coligada "
        "WHERE original.medicao_id=? AND d.tipo_doc IN ('nf','nfs') "
        f"AND {_FORA} AND (n.situacao='substituida' OR NOT EXISTS ("
        "SELECT 1 FROM notas_fiscais nova JOIN nf_alocacoes v ON v.nota_id=nova.id AND v.desfeita_em IS NULL "
        "AND v.medicao_id=original.medicao_id WHERE "
        f"{_NOVA.format(valor_pdf='n.valor_pdf_centavos', numero=_NUMERO_DO_PDF.format(doc='original'))})) "
        "AND (d.id=original.id OR (NULLIF(TRIM(d.numero_nf),'') IS NOT NULL "
        "AND LTRIM(TRIM(d.numero_nf),'0')=LTRIM(TRIM(COALESCE(original.numero_nf,n.numero)),'0') "
        "AND d.consorciada IS original.consorciada "
        "AND COALESCE(json_extract(d.leitura,'$.prestador_cnpj'), n.prestador_cnpj, e.cnpj, '')="
        "COALESCE(json_extract(original.leitura,'$.prestador_cnpj'), n.prestador_cnpj, e.cnpj, '')))", (medicao_id,))}


def _partilhadas_fora(conn, medicao_id: int) -> set[int]:
    """Os PDFs, nesta medicao, da nota partilhada (docs/adr/0005) que saiu do RM. Ela tem um PDF em cada medicao e aponta para um
    so' (`documento_id`): aqui o dela se conhece pelo numero. Lancada de novo e religada a esta medicao, o PDF volta."""
    return {r[0] for r in conn.execute(
        f"""SELECT d.id FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
            JOIN medicao_documentos d ON d.medicao_id=a.medicao_id AND d.tipo_doc IN ('nf','nfs') AND d.consorciada IS NULL
                 AND LTRIM(TRIM(d.numero_nf),'0')=LTRIM(TRIM(n.numero),'0')
            WHERE a.medicao_id=? AND a.partilhada=1 AND {_FORA} AND NOT EXISTS (
                SELECT 1 FROM nf_alocacoes b JOIN notas_fiscais v ON v.id=b.nota_id
                WHERE b.medicao_id=a.medicao_id AND b.desfeita_em IS NULL AND v.situacao='ativa'
                  AND v.coligada=n.coligada AND v.numero_int=n.numero_int)""", (medicao_id,))}


def _toda_nota_com_pdf(conn, medicao_id: int) -> bool:
    """Toda nota que o espelho espera da empresa chegou, e cada uma das ligadas tem PDF, na medicao e na outra metade do par (o
    numero digitado errado pode ter levado para uma o PDF da outra). Sem espelho nao ha' como saber o que se espera."""
    lotufo = _coligada_lotufo(conn)
    par = medicoes.outra_metade(conn, conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone())
    for mid in (medicao_id, *([par["id"]] if par is not None else [])):
        esp = esperadas_do_espelho(conn, mid)
        if not esp or any(e["nota_id"] is None for e in esp) or any(
                n["pdf_em"] != mid for n in _alocadas(conn, mid) if n["situacao"] == "ativa" and n["coligada"] == lotufo):
            return False
    return True


def _de_numero_antigo(conn, medicao_id: int) -> set[int]:
    """Obra propria: os PDFs da empresa cujo numero nao e' o de nenhuma nota ativa, com toda nota da medicao ja' com o seu PDF. E' o
    da nota que saiu de novo com outro numero, quando o faturamento so' troca o numero no lancamento: anexado o da nova, o
    antigo iria junto. Faltando nota ou PDF, ele pode ser o que falta, e segue. No consorcio, quem escolhe e' a FRC."""
    antigos = {r[0] for r in conn.execute("""
        SELECT d.id FROM medicao_documentos d JOIN entidades e ON e.coligada_rm=?
        WHERE d.medicao_id=? AND d.tipo_doc='nfs' AND d.fonte='operacao' AND d.consorciada IS NULL
          AND NULLIF(TRIM(d.numero_nf), '') IS NOT NULL AND COALESCE(json_extract(d.leitura, '$.prestador_cnpj'), e.cnpj)=e.cnpj
          -- pelo numero primeiro, que tem indice: a lista de envios pergunta isto de cada medicao
          AND NOT EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.coligada=e.coligada_rm
                          AND n.numero_int=CAST(TRIM(d.numero_nf) AS INTEGER) AND n.situacao='ativa')
          AND NOT EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.documento_id=d.id AND n.situacao='ativa')
          AND NOT EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.coligada=e.coligada_rm AND n.numero_int IS NULL
                          AND n.situacao='ativa' AND LTRIM(TRIM(n.numero),'0')=LTRIM(TRIM(d.numero_nf),'0'))""",
                                          (_coligada_lotufo(conn), medicao_id))}
    return antigos if antigos and not frc.de_consorcio(conn, medicao_id) and _toda_nota_com_pdf(conn, medicao_id) else set()


def documentos_sem_nota(conn, medicao_id: int) -> list[dict]:
    """PDFs de nota anexados que ainda nao viraram nota (sem texto / leiaute desconhecido e a pessoa
    nao digitou na hora): continuam a' espera dos dados, tambem depois de recarregar a tela. A nota de
    consorciada LIDA (migracao 032 guarda a leitura) nao vira nota fiscal e nao espera nada: fica de fora.
    `numero`: o que a pessoa digitou. O digitado cuja nota esta' com outro PDF desta medicao volta a' lista enquanto falta nota
    ou PDF aqui: o numero pode ser o de outra nota, e e' por aqui que se acerta; com tudo no lugar, e' segunda via. O da nota
    que tem o seu PDF em outra medicao (partilhada, ou movida para ca') e' o dela aqui. O da nota desligada daqui, ou
    cancelada, tambem nao espera nada."""
    out = [dict(r) for r in conn.execute("""
        SELECT d.id AS documento_id, d.nome, NULLIF(TRIM(d.numero_nf), '') AS numero FROM medicao_documentos d
        WHERE d.medicao_id=? AND d.tipo_doc='nfs' AND d.fonte='operacao'
          AND (d.leitura IS NULL OR json_extract(d.leitura, '$.ok') IS NOT 1)
          AND NOT EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.documento_id=d.id)
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
                          JOIN medicao_documentos la ON la.id=n.documento_id AND la.medicao_id<>d.medicao_id
                          WHERE a.medicao_id=d.medicao_id AND a.desfeita_em IS NULL AND n.situacao='ativa'
                            AND LTRIM(TRIM(d.numero_nf),'0')=LTRIM(TRIM(n.numero),'0'))
        ORDER BY d.id""", (medicao_id,))]
    if out:
        inativos = documentos_inativos(conn, medicao_id)
        out = [d for d in out if d["documento_id"] not in inativos]
    if any(d["numero"] for d in out) and _toda_nota_com_pdf(conn, medicao_id):
        out = [d for d in out if not d["numero"]]
    return out


def documentos_de_fora(conn, medicao_id: int) -> list[dict]:
    """Os PDFs lidos como nota de empresa que nao e' do contrato (nem a propria, nem o consorcio, nem consorciada dele): nunca
    viram nota fiscal, e o vinculo e a correcao de cadastro nao os alcancam. Vao ao orgao como os outros enquanto ninguem os
    tira (`tirar_documento_de_fora`); o que a resposta do faturamento guardou na obra propria ja' nao vai, e nao aparece.
    Fora de `ESTADOS_DA_NOTA` a medicao ja' foi ao orgao: o PDF fica como registro."""
    from app import respostas_orgao    # import local: respostas_orgao importa este modulo
    guardadas = respostas_orgao.guardadas_de_outra_empresa(conn, medicao_id)
    return [dict(r) for r in conn.execute(f"""
        SELECT d.id AS documento_id, d.nome FROM medicao_documentos d
        JOIN medicoes m ON m.id=d.medicao_id JOIN contratos c ON c.id=m.contrato_id
        WHERE d.medicao_id=? AND m.estado IN ({",".join("?" * len(ESTADOS_DA_NOTA))})
          AND d.tipo_doc='nfs' AND d.fonte='operacao' AND json_extract(d.leitura, '$.ok')=1
          AND json_extract(d.leitura, '$.prestador_cnpj') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.documento_id=d.id)
          AND NOT EXISTS (SELECT 1 FROM entidades e WHERE e.cnpj=json_extract(d.leitura, '$.prestador_cnpj') AND (
                e.coligada_rm IS NOT NULL OR e.papel='lotufo' OR e.id=c.entidade_id
                OR EXISTS (SELECT 1 FROM entidade_consorciadas ec WHERE ec.consorcio_id=c.entidade_id AND ec.consorciada_id=e.id)))
        ORDER BY d.id""", (medicao_id, *ESTADOS_DA_NOTA)) if r["documento_id"] not in guardadas]


def passar_a_documento_do_orgao(conn, usuario: dict, medicao_id: int, documento_id: int, nome: str | None = None,
                                arquivo: str | None = None, motivo: str | None = None) -> None:
    """O PDF que entrou em Notas por engano deixa de ser nota (o contrario de `_gravar_documento`): sai do envio e da FRC, e
    continua na medicao. Solto de novo em Notas, volta a ser nota."""
    d = conn.execute("SELECT tipo_doc, nome, arquivo FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()
    conn.execute("UPDATE medicao_documentos SET tipo_doc='evidencia_orgao', nome=?, arquivo=? WHERE id=?",
                 (nome or d["nome"], arquivo or d["arquivo"], documento_id))
    auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id,
                        {"documento_id": documento_id, "tipo_doc": d["tipo_doc"], "nome": d["nome"]},
                        {"documento_id": documento_id, "tipo_doc": "evidencia_orgao", "nome": nome or d["nome"],
                         **({"motivo": motivo} if motivo else {})})


MOTIVO_TIRADO = "tirado das notas"


def tirar_documento_de_fora(conn, usuario: dict, medicao_id: int, documento_id: int) -> None:
    with db.mutacao(conn):
        if documento_id not in {d["documento_id"] for d in documentos_de_fora(conn, medicao_id)}:
            raise ValueError("Daqui sai só o PDF de empresa fora do contrato, antes de a medição ir ao órgão")
        passar_a_documento_do_orgao(conn, usuario, medicao_id, documento_id, motivo=MOTIVO_TIRADO)


def desfazer_tirar_documento_de_fora(conn, usuario: dict, medicao_id: int, documento_id: int) -> None:
    """O Desfazer da mensagem "PDF tirado das notas", nas regras de toda remocao (`desfazer`): o PDF volta a ser nota da
    medicao, se ela ainda nao foi ao orgao. Recusas: `desfazer.NaoDesfaz` (409), `desfazer.SemPermissao` (403), ValueError (422)."""
    with db.mutacao(conn):
        d = conn.execute("SELECT d.tipo_doc, d.nome, m.estado FROM medicao_documentos d JOIN medicoes m ON m.id=d.medicao_id "
                         "WHERE d.id=? AND d.medicao_id=?", (documento_id, medicao_id)).fetchone()
        if d is None:
            raise ValueError("Documento não encontrado nesta medição")
        ev = conn.execute("SELECT id, usuario_id, criado_em, json_extract(depois,'$.motivo') AS motivo FROM audit_log "
                          "WHERE acao='medicao.documento' AND entidade='medicao' AND entidade_id=? AND json_extract(depois,'$.documento_id')=? "
                          "ORDER BY id DESC LIMIT 1", (str(medicao_id), documento_id)).fetchone()
        if d["tipo_doc"] != "evidencia_orgao" or ev is None or ev["motivo"] != MOTIVO_TIRADO:
            raise desfazer.NaoDesfaz(desfazer.JA_DESFEITA)
        desfazer.conferir(usuario, ev["usuario_id"], ev["criado_em"], desfazer.SO_QUEM_REMOVEU)
        if d["estado"] not in ESTADOS_DA_NOTA:
            raise desfazer.NaoDesfaz("A medição já foi ao órgão: o PDF fica como documento dela")
        conn.execute("UPDATE medicao_documentos SET tipo_doc='nfs' WHERE id=?", (documento_id,))
        auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id,
                            {"documento_id": documento_id, "tipo_doc": "evidencia_orgao", "nome": d["nome"]},
                            {"documento_id": documento_id, "tipo_doc": "nfs", "nome": d["nome"], "desfaz": ev["id"]})


def documentos_desligados(conn, medicao_id: int) -> set[int]:
    """Os PDFs da nota cujo vinculo com ESTA medicao foi desfeito a' mao: a nota e' de outra medicao, e o PDF fica aqui
    so' como historico, fora do envio e da FRC. O vinculo refeito (aqui) devolve o PDF ao envio.
    A nota se reconhece pelo documento dela ou por emissor e numero (com a emissao ou o valor lidos, quando ha'):
    solta na medicao certa, o `documento_id` da nota passa a ser o de la'. Outro lancamento da mesma nota que siga
    ligado aqui (docs/adr/0015) mantem o PDF, e tambem a nota ligada aqui que tem o numero que o PDF mostra: a desligada
    pode ter pegado o PDF dela enquanto esteve com o numero dela no RM (docs/adr/0005)."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    return {r[0] for r in conn.execute(
        """SELECT DISTINCT d.id FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
           LEFT JOIN entidades e ON e.coligada_rm=n.coligada
           JOIN medicao_documentos d ON d.medicao_id=a.medicao_id AND d.tipo_doc IN ('nf','nfs')
           WHERE a.medicao_id=? AND a.desfeita_em IS NOT NULL AND a.motivo_desfazer LIKE ?
             AND (d.id=n.documento_id OR (
                  LTRIM(TRIM(d.numero_nf),'0')=LTRIM(TRIM(n.numero),'0')
                  AND COALESCE(json_extract(d.leitura,'$.prestador_cnpj'), n.prestador_cnpj, e.cnpj, '')
                      =COALESCE(n.prestador_cnpj, e.cnpj, '')
                  AND (d.consorciada IS NULL OR d.consorciada=e.nome)
                  AND (json_extract(d.leitura,'$.ok') IS NOT 1 OR json_extract(d.leitura,'$.emissao')=n.emissao
                       OR json_extract(d.leitura,'$.valor_centavos')=n.valor_centavos)))
             AND NOT EXISTS (
                  SELECT 1 FROM nf_alocacoes b JOIN notas_fiscais v ON v.id=b.nota_id
                  WHERE b.medicao_id=a.medicao_id AND b.desfeita_em IS NULL AND (v.id=n.id OR v.documento_id=d.id OR (
                        v.coligada=n.coligada AND LTRIM(TRIM(v.numero),'0')=LTRIM(TRIM(n.numero),'0')
                        AND (v.emissao=n.emissao OR v.valor_centavos=n.valor_centavos)) OR (
                        v.coligada=n.coligada AND LTRIM(TRIM(v.numero),'0')=LTRIM(TRIM(d.numero_nf),'0')
                        AND LTRIM(TRIM(d.numero_nf),'0')<>LTRIM(TRIM(n.numero),'0'))))""",
        (medicao_id, sincronizacao_rm.MOTIVO_A_MAO + "%"))}


# O que o PDF disse da nota e o que as pessoas fizeram com ele: passa inteiro ao lancamento refeito, e ao do RM que se junta a
# ele (`sincronizacao_rm.juntar_pdf_ao_lancamento`)
DO_PDF = ("documento_id", "prestador_cnpj", "tomador_cnpj", "competencia", "municipio", "natureza_lida",
          "numero_medicao_lido", "valor_pdf_centavos", "iss_centavos", "inss_centavos", "irrf_centavos", "ibs_centavos",
          "cbs_centavos", "liquido_centavos", "leitura", "conferencia", "justificativa", "validada_em", "validada_por")


def passar_pdf_ao_lancamento_novo(conn) -> int:
    """A nota refeita no RM (`_NOVA`) segue na medicao em que o PDF dela esta': o vinculo pelo documento (docs/adr/0005), o
    PDF, a conferencia, o "Validar" e a marca de ter vindo pela resposta do faturamento passam juntos ao lancamento novo.
    Assim a nota certa continua no envio, e a de outra medicao, solta aqui por engano, continua travando ate' a correcao
    de cadastro a desligar. O lancamento novo que ja' esta' ligado aqui so' recebe o PDF; o que esta' ligado a outra
    medicao (ou ja' esteve) fica sem ele, e a tela de la' pede o arquivo. Roda na sincronizacao, antes do casador (o
    documento vale mais que o valor) e depois dele (o PDF do que ele ligou). Devolve quantas passaram."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    feitas = 0
    for n in conn.execute(f"""SELECT n.id, n.numero, n.coligada, d.id AS documento_id, d.medicao_id
                              FROM notas_fiscais n JOIN medicao_documentos d ON d.id=n.documento_id
                              WHERE {_FORA} AND n.situacao<>'substituida' ORDER BY n.id DESC""").fetchall():
        novas = conn.execute(
            f"""SELECT nova.id, nova.documento_id, nova.valor_centavos, COUNT(v.id) AS teve,
                       COALESCE(SUM(v.desfeita_em IS NULL AND v.medicao_id=?), 0) AS aqui
                FROM notas_fiscais n JOIN medicao_documentos d ON d.id=n.documento_id
                JOIN notas_fiscais nova ON {_NOVA.format(valor_pdf="n.valor_pdf_centavos", numero=_NUMERO_DO_PDF.format(doc="d"))}
                LEFT JOIN nf_alocacoes v ON v.nota_id=nova.id WHERE n.id=? GROUP BY nova.id ORDER BY nova.id""",
            (n["medicao_id"], n["id"])).fetchall()
        # lancada em dobro, a nota segue por um lancamento so': o que ja' esta' ligado aqui, senao o primeiro
        aqui = [x for x in novas if x["aqui"]]
        nova, vinculo = next(iter(aqui or novas), None), None
        if nova is None or any(x["documento_id"] is not None for x in aqui or novas):
            continue
        if not aqui:
            vinculo = None if any(x["teve"] for x in novas) else _vinculo_que_segue(conn, n, nova["valor_centavos"])
            if vinculo is None:
                continue
        conn.execute(f"""UPDATE notas_fiscais SET ({", ".join(DO_PDF)}) =
                         (SELECT {", ".join(DO_PDF)} FROM notas_fiscais WHERE id=?) WHERE id=?""", (n["id"], nova["id"]))
        conn.execute("""UPDATE notas_fiscais SET confirmada_em=datetime('now'), confirmacao=
                        CASE WHEN valor_pdf_centavos=valor_centavos THEN 'confirmada' ELSE 'divergente' END WHERE id=?""",
                     (nova["id"],))
        conn.execute("UPDATE medicao_resposta_notas SET nota_id=? WHERE nota_id=?", (nova["id"], n["id"]))
        auditoria.registrar(conn, None, "nota.confirmacao", "nota_fiscal", nova["id"], None,
                            {"origem": "lançamento refeito no RM", "nota_anterior": n["id"], "medicao_id": n["medicao_id"],
                             **({"alocacao_anterior": vinculo["id"]} if vinculo else {})})
        if vinculo:
            # por ultimo: `alocar` fecha a medicao, e a nota que espera o "Validar" ja' tem de estar com o PDF
            sincronizacao_rm.alocar(conn, None, nova["id"], n["medicao_id"], vinculo["origem"], vinculo["confianca"],
                                    vinculo["regra"], aceita_recebida=True)
        feitas += 1
    return feitas


def _vinculo_que_segue(conn, n, valor_centavos: int):
    """O vinculo da nota `n` (fora da conta no RM) com a medicao do PDF dela que passa ao lancamento novo, ou None. Nao
    passa o que alguem desfez a' mao, o de parte de nota (religa-se pela correcao, docs/adr/0005) nem o de medicao
    encerrada. Onde nada travaria uma nota a mais (medicao sem espelho, ou que ja' saiu da nota emitida), so' passa se
    ha' lugar: outra nota que ja' cobre a medicao contaria em dobro."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    a = conn.execute("""SELECT * FROM nf_alocacoes WHERE nota_id=? AND medicao_id=?
                        AND (desfeita_em IS NULL OR motivo_desfazer IN (?, ?)) ORDER BY id DESC LIMIT 1""",
                     (n["id"], n["medicao_id"], MOTIVO_CANCELADA_RM, MOTIVO_EXCLUIDA_RM)).fetchone()
    m = medicoes.detalhe(conn, n["medicao_id"])
    if (a is None or a["partilhada"] or m["estado"] in ("cancelada", "desistida") or m["encerrada_por_zero"]
            or n["documento_id"] in documentos_desligados(conn, m["id"])):
        return None
    # o vinculo do lancamento cancelado cai nesta rodada de qualquer jeito: sai antes de procurar o lugar
    sincronizacao_rm._desfazer_alocacoes_de_nf_cancelada(conn, n["id"], n["numero"])
    esp = esperadas(conn, m["id"])
    if esp:
        return a if m["estado"] in ESTADOS_DA_NOTA or any(e["nota_id"] is None for e in esp) else None
    outras = [x["valor_vinculo_centavos"] for x in _alocadas(conn, m["id"]) if x["coligada"] == n["coligada"]]
    lugar = medicoes.valor_do_par(conn, m["id"], valor_da_medicao(m))
    if frc.de_consorcio(conn, m["id"]) and n["coligada"] == _coligada_lotufo(conn):
        # a nota da propria empresa em obra de consorcio vale a cota, como no casador (`sincronizacao_rm._candidatas`)
        pct = conn.execute("SELECT percentual_direito_bp FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()[0]
        lugar = contratos.cota(lugar, pct)
    return None if outras and lugar is not None and sum(outras) + valor_centavos > lugar else a


MOTIVO_NUMERO_DE_OUTRA = "O número foi digitado no PDF de outra nota"
MOTIVO_OUTRA_METADE = "A outra metade do par espera o valor desta nota"


def _recusa_do_numero(conn, medicao_id: int, nota_id: int) -> str:
    """O numero ja' e' de uma nota ligada: onde ela esta', com que PDF e de que valor. Se o de la' tambem foi digitado e o RM ainda
    nao trouxe a nota, nao ha' como saber qual dos dois numeros e' o errado, e a frase diz a saida: solto de novo, aquele PDF
    pede os dados (`_digitar_de_novo`). Fora da medicao e da outra metade do par, diz so' em que medicao (e obra) ela esta'."""
    n = conn.execute("""SELECT n.numero_int, n.idmov, n.leitura, COALESCE(n.valor_pdf_centavos, n.valor_centavos) AS valor, d.nome,
                               a.medicao_id FROM notas_fiscais n LEFT JOIN medicao_documentos d ON d.id=n.documento_id
                        LEFT JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
                        WHERE n.id=? ORDER BY a.medicao_id=? DESC LIMIT 1""", (nota_id, medicao_id)).fetchone()
    com = f"com o PDF {n['nome']}, de {dinheiro.format_brl(n['valor'])}" if n["nome"] else ""
    if n["medicao_id"] in (None, medicao_id):
        frase = f"A nota {n['numero_int']} já está {'nesta medição' if n['medicao_id'] else 'registrada'} {com}".rstrip()
    else:
        frase = f"A nota {n['numero_int']} já está vinculada a outra medição"
        aqui = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        par = medicoes.outra_metade(conn, aqui)
        if par is None or par["id"] != n["medicao_id"]:
            la = conn.execute("SELECT m.*, COALESCE(c.nome_curto, c.numero_instrumento) AS obra FROM medicoes m "
                              "JOIN contratos c ON c.id=m.contrato_id WHERE m.id=?",
                              (n["medicao_id"],)).fetchone()
            obra = f" de {la['obra']}" if la["contrato_id"] != aqui["contrato_id"] else ""
            return f"{frase} ({medicoes.titulo(la)}{obra}): confira o número"
        frase += f" ({', '.join(x for x in (medicoes.titulo(par), com) if x)})"
    sem_o_rm = n["leitura"] == "manual" and n["idmov"] is None
    if n["medicao_id"] not in (None, medicao_id) and par["estado"] not in ESTADOS_DA_NOTA:
        fim = ". Ela já foi ao órgão: quem a tira de lá é a correção de cadastro do dono"
    else:
        fim = ". Se o errado é o daquele PDF, solte-o de novo no passo Notas e informe os dados dele" if sem_o_rm else ""
    return f"{frase}: confira o número e o valor{fim}"


def _tirar_da_metade(conn, usuario: dict, nota_id: int, medicao_id: int, numero: str, motivo: str = MOTIVO_NUMERO_DE_OUTRA) -> bool:
    """A nota esta' na metade errada do par: o vinculo que o PDF lhe deu com esta se desfaz, e fica na auditoria. O do RM, nao."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    a = conn.execute("SELECT id FROM nf_alocacoes WHERE nota_id=? AND medicao_id=? AND desfeita_em IS NULL AND partilhada=0 "
                     "AND regra='pdf'", (nota_id, medicao_id)).fetchone()
    if a is None:
        return False
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m["estado"] not in ESTADOS_DA_NOTA:
        raise ValueError(f"A nota {numero}, digitada neste PDF, já foi ao órgão na {medicoes.titulo(m)}: quem a tira de lá é a "
                         "correção de cadastro do dono")
    conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer=? WHERE id=?", (motivo, a["id"]))
    auditoria.registrar(conn, usuario["id"], "nf.desalocar", "medicao", medicao_id, {"nota_id": nota_id, "alocacao_id": a["id"]},
                        {"motivo": motivo, "nf": numero})
    sincronizacao_rm._reler_notas(conn, usuario["id"], medicao_id)
    return True


def _levar_a_metade_que_espera(conn, usuario: dict, medicao_id: int) -> None:
    """No par, a nota cujo valor a metade em que o PDF a pos nao espera vai para a outra, se ela o espera: e' a regra de
    `destino_no_par`, de novo, porque acertar um PDF digitado abre a vaga que ele ocupava por engano. So' antes de as duas
    irem ao orgao. A que veio pela resposta do faturamento fica na medicao da resposta."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    par, lotufo = medicoes.outra_metade(conn, m), _coligada_lotufo(conn)
    if par is None or any(x["estado"] not in ESTADOS_DA_NOTA for x in (m, par)):
        return
    for la, outra in ((m["id"], par["id"]), (par["id"], m["id"])):
        vagas = {e["nota_id"]: e["valor"] for e in esperadas(conn, la)}      # a so' de municipio igual, com outro valor, nao segura
        for n in _alocadas(conn, la) if vagas else []:
            valor = n["valor_centavos"] if n["valor_pdf_centavos"] is None else n["valor_pdf_centavos"]
            if (vagas.get(n["id"]) == valor or n["situacao"] != "ativa" or n["coligada"] != lotufo or n["pdf_em"] != la
                    or not _livre_com_valor(conn, outra, valor) or conn.execute(
                        "SELECT 1 FROM medicao_resposta_notas WHERE documento_id=? UNION ALL SELECT 1 FROM medicao_documentos d "
                        "JOIN medicao_documentos la ON la.item_id=d.item_id AND la.medicao_id=? WHERE d.id=?",
                        (n["documento_id"], outra, n["documento_id"])).fetchone()
                    or not _tirar_da_metade(conn, usuario, n["id"], la, str(n["numero_int"]), MOTIVO_OUTRA_METADE)):
                continue
            conn.execute("UPDATE medicao_documentos SET medicao_id=? WHERE id=?", (outra, n["documento_id"]))
            auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", outra,
                                {"documento_id": n["documento_id"], "medicao_id": la},
                                {"documento_id": n["documento_id"], "medicao_id": outra, "motivo": "nota do par"})
            sincronizacao_rm.alocar(conn, usuario["id"], n["id"], outra, "manual", None, "pdf")
            sincronizacao_rm._reler_notas(conn, usuario["id"], outra)


def _largar_o_digitado(conn, usuario: dict, nota, lida: dict, documento_id: int, leitura: str | None) -> None:
    """A nota passa a outro PDF, com outro valor. O que a pessoa tinha digitado com este numero e' de outra nota: perde o numero, sai
    do envio e volta a pedir os dados (`documentos_sem_nota`). Com o valor igual pode ser a segunda via. No par, o numero
    errado pode ter posto a nota na outra metade: o vinculo se desfaz, se o PDF de agora e' certo (o sistema o leu, ou ele tem
    o valor do RM) e aquela metade ainda nao foi ao orgao."""
    de = conn.execute("SELECT d.medicao_id, d.numero_nf, m.estado FROM medicao_documentos d JOIN medicoes m ON m.id=d.medicao_id "
                      "WHERE d.id=? AND d.id<>?", (nota["documento_id"], documento_id)).fetchone()
    if (de is None or nota["leitura"] != "manual" or nota["valor_pdf_centavos"] == lida["valor_centavos"]
            or str(de["numero_nf"] or "").strip().lstrip("0") != str(lida["numero"])):
        return
    m = conn.execute("SELECT m.* FROM medicoes m JOIN medicao_documentos d ON d.medicao_id=m.id WHERE d.id=?", (documento_id,)).fetchone()
    if de["medicao_id"] != m["id"]:
        par = medicoes.outra_metade(conn, m)
        certo = leitura != "manual" or (nota["idmov"] is not None and nota["valor_centavos"] == lida["valor_centavos"])
        if par is None or par["id"] != de["medicao_id"] or not certo or de["estado"] not in ESTADOS_DA_NOTA:
            return
        _tirar_da_metade(conn, usuario, nota["id"], par["id"], str(lida["numero"]))
    conn.execute("UPDATE medicao_documentos SET numero_nf=NULL WHERE id=?", (nota["documento_id"],))


def _recusar_ligada_a_outra(conn, medicao_id: int, nota_id: int) -> None:
    ligada = {r[0] for r in conn.execute("SELECT medicao_id FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL", (nota_id,))}
    if ligada and medicao_id not in ligada:
        raise ValueError(_recusa_do_numero(conn, medicao_id, nota_id))


def _so_o_administrador_na_recebida(conn, usuario: dict, nota_id: int) -> None:
    """docs/adr/0006: o PDF que muda o numero, a data ou o valor de uma nota de medicao ja' recebida e' do administrador."""
    if not permissoes.tem(usuario.get("perfil") or "", "administrar") and conn.execute(
            "SELECT 1 FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id WHERE a.nota_id=? AND a.desfeita_em IS NULL "
            "AND m.estado='recebida'", (nota_id,)).fetchone():
        raise ValueError("Medição recebida: só o administrador muda os dados da nota")


def _upsert_nota_pdf(conn, usuario: dict, coligada: int, lida: dict, documento_id: int, leitura: str | None) -> int:
    """Linha da nota vinda do PDF. Se o RM ja' a trouxe (mesma coligada e numero; emissao ou valor iguais),
    preenche a linha do RM e confirma; senao cria com idmov NULL, aguardando o RM. A emissao lida do PDF
    e' a data do portal e nao e' sobrescrita pelo RM."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    campos = {"documento_id": documento_id, "prestador_cnpj": lida.get("prestador_cnpj"),
              "tomador_cnpj": lida.get("tomador_cnpj"), "competencia": lida.get("competencia"),
              "municipio": lida.get("municipio"), "natureza_lida": lida.get("natureza"),
              "numero_medicao_lido": lida.get("numero_medicao"), "valor_pdf_centavos": lida["valor_centavos"],
              **{f"{c}_centavos": lida.get(f"{c}_centavos") for c in ("iss", "inss", "irrf", "ibs", "cbs", "liquido")},
              "leitura": leitura}
    sets = ", ".join(f"{k}=?" for k in campos)
    medicao_id = conn.execute("SELECT medicao_id FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()[0]
    # Outra impressao nao pode recriar como ativa uma NF cancelada, desconsiderada ou excluida no RM.
    if conn.execute(f"SELECT 1 FROM notas_fiscais n WHERE coligada=? AND numero_int=? AND {_FORA} "
                    "AND (emissao=? OR valor_centavos=?) AND (n.situacao='substituida' OR "
                    f"NOT EXISTS (SELECT 1 FROM notas_fiscais nova WHERE {_NOVA.format(valor_pdf='?', numero='n.numero_int')}))",
                    (coligada, lida["numero"], lida["emissao"], lida["valor_centavos"], lida["valor_centavos"])).fetchone():
        raise ValueError(f"Nota fiscal {lida['numero']} está cancelada e não pode ser ligada a esta medição")
    rm_rows = conn.execute("""SELECT * FROM notas_fiscais WHERE coligada=? AND numero_int=? AND idmov IS NOT NULL
                              AND situacao='ativa' AND excluida_rm_em IS NULL
                              AND (emissao=? OR valor_centavos=?) ORDER BY id""",
                           (coligada, lida["numero"], lida["emissao"], lida["valor_centavos"])).fetchall()
    if len(rm_rows) > 1:
        # a mesma nota lancada em dobro no RM: o PDF fica no lancamento ligado a esta medicao, senao num solto
        rm_rows = conn.execute(
            f"""SELECT n.* FROM notas_fiscais n LEFT JOIN nf_alocacoes v ON v.nota_id=n.id AND v.desfeita_em IS NULL
                WHERE n.id IN ({",".join("?" * len(rm_rows))}) AND n.valor_centavos=?
                ORDER BY COALESCE(v.medicao_id=(SELECT medicao_id FROM medicao_documentos WHERE id=?), 0) DESC,
                         v.id IS NOT NULL, n.id LIMIT 1""",
            (*(x["id"] for x in rm_rows), lida["valor_centavos"], documento_id)).fetchall()
    contrato_id = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
    # o numero digitado que cai na nota de outra obra nao a pega: a nota espera o RM, e o aviso pede para conferir o numero
    rm_rows = [r for r in rm_rows if not sincronizacao_rm.digitada_de_outra_obra(
        conn, {**lida, "leitura": leitura}, r, contrato_id)]
    if len(rm_rows) == 1:
        r = rm_rows[0]
        conf = "confirmada" if r["valor_centavos"] == lida["valor_centavos"] else "divergente"
        _largar_o_digitado(conn, usuario, r, lida, documento_id, leitura)
        _recusar_ligada_a_outra(conn, medicao_id, r["id"])
        conn.execute(f"UPDATE notas_fiscais SET {sets}, confirmacao=?, confirmada_em=datetime('now') WHERE id=?",
                     (*campos.values(), conf, r["id"]))
        auditoria.registrar(conn, None, "nota.confirmacao", "nota_fiscal", r["id"], None,
                            {"origem": "pdf depois do RM", "confirmacao": conf, "valor_rm": r["valor_centavos"],
                             "valor_pdf": lida["valor_centavos"]})
        return r["id"]
    ja = conn.execute("""SELECT n.*, d.medicao_id=? AS aqui
                         FROM notas_fiscais n LEFT JOIN medicao_documentos d ON d.id=n.documento_id
                         WHERE n.coligada=? AND n.numero_int=? AND n.idmov IS NULL""",
                      (medicao_id, coligada, lida["numero"])).fetchone()
    if ja:
        # Como no lancamento do RM, a nota fica com o ultimo PDF: o digitado antes pode ser o de outra nota, e o de outra medicao
        # e' o de antes de ela ser desligada de la'. So' a nota que o sistema leu nesta medicao fica com a leitura que tem.
        if ja["leitura"] == "manual" or not ja["aqui"]:
            _largar_o_digitado(conn, usuario, ja, lida, documento_id, leitura)
            _recusar_ligada_a_outra(conn, medicao_id, ja["id"])
            if (ja["emissao"], ja["valor_centavos"]) != (lida["emissao"], lida["valor_centavos"]):
                _so_o_administrador_na_recebida(conn, usuario, ja["id"])
            conn.execute(f"UPDATE notas_fiscais SET {sets}, emissao=?, valor_centavos=? WHERE id=?",
                         (*campos.values(), lida["emissao"], lida["valor_centavos"], ja["id"]))
        return ja["id"]
    cols = ", ".join(campos)
    cur = conn.execute(
        f"INSERT INTO notas_fiscais (coligada, numero, numero_int, emissao, valor_centavos, origem, confirmacao, {cols}) "
        f"VALUES (?,?,?,?,?,'pdf','aguardando_rm',{','.join('?' * len(campos))})",
        (coligada, str(lida["numero"]), lida["numero"], lida["emissao"], lida["valor_centavos"], *campos.values()))
    return cur.lastrowid


def _diferencas(conn, m, nota_id: int, lida: dict, esp: list[dict] | None = None) -> list[dict]:
    """A conferencia da nota ja' alocada a' medicao `m`: contra a saida que ela ATENDE (a mesma que `esperadas` lhe
    atribui: valor exato, senao municipio + natureza) ou contra o valor da medicao, sem espelho: ela sozinha, ou somada
    as outras da mesma empresa (a medicao pode ter mais de uma nota)."""
    esp = esperadas(conn, m["id"]) if esp is None else esp
    saida = next((e for e in esp if e["nota_id"] == nota_id), None)
    if saida is not None:
        campos = CAMPOS_CONFERIDOS if lida.get("leiaute") else ("valor",)     # manual: so' o valor
        return conferir(saida, lida, _cnpj_do_orgao(conn, m["contrato_id"]), campos)
    if esp:
        # ha' espelho, mas nenhuma saida esperada casa com esta nota. Sobrando saida livre, a nota e' conferida contra a
        # primeira livre (o valor diverge, e o municipio e o tomador quando lidos), como antes da #996; sem saida livre
        # e' a "nota a mais" (`sem_saida`, revisao da #996)
        livres = [e for e in esp if e["nota_id"] is None]
        if livres:
            return conferir(livres[0], lida, _cnpj_do_orgao(conn, m["contrato_id"]), ("valor",))
        return [_sem_saida(conn, esp, lida)]
    v, valor = valor_da_medicao(m), lida["valor_centavos"]
    parte = conn.execute("SELECT a.valor_alocado_centavos, n.valor_centavos FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id "
                         "WHERE a.nota_id=? AND a.medicao_id=? AND a.partilhada=1 AND a.desfeita_em IS NULL", (nota_id, m["id"])).fetchone()
    if parte is not None:
        # a nota de mais de uma medicao (docs/adr/0005): o PDF inteiro se confere com o RM, e com a medicao, a parte dela, so' ou com as outras
        if valor != parte[1]:
            return [{"campo": "valor", "espelho": parte[1], "nota": valor, "grau": "divergente"}]
        valor = parte[0]
    alocadas = [n for n in _alocadas(conn, m["id"]) if (n["situacao"] or "ativa") == "ativa"]
    coligada = next((n["coligada"] for n in alocadas if n["id"] == nota_id), None)
    cheio = v
    if coligada is not None and coligada == _coligada_lotufo(conn):      # no consorcio, a nota da empresa e' a cota (docs/adr/0005); a fatura dele, o cheio
        v = contratos.cota(v, conn.execute("SELECT percentual_direito_bp FROM contratos WHERE id=?", (m["contrato_id"],)).fetchone()[0])
    soma = valor + sum(n["valor_vinculo_centavos"] if n["partilhada"] else _lida_da_nota(n)["valor_centavos"] or 0
                       for n in alocadas if n["id"] != nota_id and n["coligada"] == coligada)
    if v is None or v in (valor, soma):
        return []
    return [{"campo": "valor", "espelho": v, "nota": soma, "grau": "divergente", "sem_espelho": True,
             **({"da_empresa": True} if v != cheio else {})}]


def _sem_saida(conn, esp: list[dict], lida: dict) -> dict:
    """Issue #996 (segunda revisao): ha' espelho, nenhuma saida esperada casa com esta nota e nao sobra saida livre -- a
    "nota a mais", como
    a reemitida enquanto a antiga continua ativa. Nao e' "valor diferente": e' um caso proprio (`sem_saida`), que trava
    como o grupo 3 (duas notas para uma saida sairiam erradas para o orgao). `ocupada_por`: o numero da nota que esta' na
    saida do mesmo municipio (senao na de mesmo valor, senao na unica saida), quando ha'."""
    ocupadas = [e for e in esp if e["nota_id"] is not None]
    mun = (lida.get("municipio") or "").lower()
    alvo = (next((e for e in ocupadas if mun and (e.get("municipio") or "").lower() == mun), None)
            or next((e for e in ocupadas if e["valor"] == lida["valor_centavos"]), None)
            or (ocupadas[0] if len(esp) == 1 and ocupadas else None))
    ocupante = None
    if alvo is not None:
        r = conn.execute("SELECT numero_int, numero FROM notas_fiscais WHERE id=?", (alvo["nota_id"],)).fetchone()
        ocupante = (r["numero_int"] or r["numero"]) if r else None
    return {"campo": "sem_saida", "espelho": None, "nota": lida["valor_centavos"], "grau": "divergente",
            "ocupada_por": ocupante}


def _vincular(conn, usuario, m: dict, nota_id: int, lida: dict) -> list[dict]:
    """Aloca (se ainda nao), confere contra a saida que a nota ATENDE (a mesma que `esperadas` lhe atribui:
    valor exato, senao municipio + natureza) ou contra o valor da medicao, grava a conferencia, fecha se completa.
    A saida e' procurada DEPOIS de alocar, pelo `nota_id`: e' a unica fonte de verdade do casamento nota x saida."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    # a nota repartida (docs/adr/0005) esta' em mais de uma medicao: vale o vinculo com esta
    ja = conn.execute("SELECT medicao_id FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL ORDER BY medicao_id=? DESC",
                      (nota_id, m["id"])).fetchone()
    if ja is None:
        # Decisao de 17/11/2026 (docs/adr/0006): na medicao ja' RECEBIDA, a nota do PDF liga para quem administra, sem
        # mudar o estado nem a data do recebimento; o vinculo fica na auditoria com quem fez e `estado_medicao`. Antes
        # so' a correcao de cadastro ligava (a tela devolvia erro).
        recebida = m["estado"] == "recebida"
        if recebida and not permissoes.tem(usuario.get("perfil") or "", "administrar"):
            raise ValueError("Medição recebida: só o administrador liga nota a ela")
        sincronizacao_rm.alocar(conn, usuario["id"], nota_id, m["id"], "manual", None, "pdf", aceita_recebida=recebida)
    elif ja["medicao_id"] != m["id"]:
        raise ValueError(_recusa_do_numero(conn, m["id"], nota_id))
    difs = _diferencas(conn, m, nota_id, lida)
    conn.execute("UPDATE notas_fiscais SET conferencia=? WHERE id=?", (json.dumps(difs), nota_id))
    if difs:
        auditoria.registrar(conn, usuario["id"], "nota.conferencia", "medicao", m["id"], None,
                            {"nota_id": nota_id, "numero": lida["numero"], "diferencas": difs,
                             "divergente": divergente(difs)})
    fechar_se_completa(conn, usuario["id"], m["id"])
    return difs


def fechar_se_completa(conn, usuario_id, medicao_id: int) -> bool:
    """`nota_emitida` quando a medicao nasceu do espelho e nao falta nota. Data = maior emissao das notas."""
    m = conn.execute("SELECT estado FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None or m["estado"] not in medicoes.ESTADOS_ESPELHO or faltam(conn, medicao_id) > 0:
        return False
    # issue #996: a nota que chegou pela resposta do faturamento, ou cuja conferencia passa do arredondamento, espera o
    # "Validar" do passo Notas: o passo nao fecha sozinho (quem fecha e' `validar`). A que a impressao mostra cancelada segue
    # ligada ate' o RM, mas nao vai ao orgao: falta a nova
    if a_validar(conn, medicao_id) or canceladas_sem_a_nova(conn, medicao_id):
        return False
    # gate Sol, PR #555: com saida da Lotufo no espelho, a data e' a maior emissao das notas que a atendem (fatura do
    # consorcio ou nota extra, emitidas depois, nao mudam o marco); sem espelho, ou espelho sem saida da Lotufo (a nota
    # e' a fatura do consorcio), a de todas as notas alocadas (revisor, rodada 4: a lista vazia deixava a data nula)
    esp = esperadas_do_espelho(conn, medicao_id)
    alocadas = _alocadas(conn, medicao_id)
    if esp:
        casadas = {e["nota_id"] for e in esp if e["nota_id"] is not None}
        alocadas = [n for n in alocadas if n["id"] in casadas]
    datas = [n["emissao"] for n in alocadas if n["emissao"]]
    medicoes.mudar_estado(conn, usuario_id, medicao_id, "nota_emitida", None, max(datas) if datas else None)
    return True


# ------------------------------------------------------------------ validar (issue #996)

# Regra do "Validar" (decisao do dono de 09/12/2026): grupo 1 = confere, ou so' o arredondamento que `conferir` ja'
# reconhece; grupo 2 = tributo ou liquido acima do arredondamento (confirmacao sem texto); grupo 3 = valor bruto,
# tomador ou municipio diferentes (nao segue: a nota volta do orgao), e a nota sem saida no espelho (`_sem_saida`)
CAMPOS_QUE_TRAVAM = ("valor", "tomador", "municipio", "sem_saida")
# Os estados em que ha' nota a validar (os mesmos em que `validar` aceita)
ESTADOS_DA_NOTA = (*medicoes.ESTADOS_ESPELHO, "nota_emitida")
NAO_SEGUE = ("a nota não segue para o envio. Reemita a nota com o valor, o tomador e o município do espelho, ou gere "
             "o espelho de novo, se é ele que está desatualizado")
# Na nota emitida o espelho nao se gera mais (espelhos.NOTA_EMITIDA, revisor da PR #474), e nenhum ato volta a medicao
# ao espelho: o texto diz so' o que e' possivel ali (segunda revisao da #996)
NAO_SEGUE_NOTA_EMITIDA = "a nota não segue para o envio. Reemita a nota com o valor, o tomador e o município do espelho"
# issue #1072: a nota a mais pode ser a reemitida (troca de nota) ou uma nota valida que caiu na medicao errada
SEM_SAIDA = ("Se ela substitui a nota esperada, a substituída tem de ser cancelada no RM (a dashboard a retira na "
             "sincronização seguinte) ou, se o RM não registrar o cancelamento, desligada e desconsiderada pela correção "
             "de cadastro do dono. Se ela é de outra medição, a correção de cadastro do dono a desliga desta")
CONFIRMAR_DIFERENCAS = "A nota difere do espelho acima do arredondamento: confira as diferenças e confirme"
NADA_A_VALIDAR = "Nenhuma nota esperando validação nesta medição"


def grupo(difs: list[dict]) -> int:
    divergentes = [d for d in difs if d.get("grau") == "divergente"]
    if any(d["campo"] in CAMPOS_QUE_TRAVAM for d in divergentes):
        return 3
    return 2 if divergentes else 1


def _lida_da_nota(n: dict) -> dict:
    """A nota gravada no formato da leitura, para conferir de novo contra o espelho de agora: o valor e' o do PDF
    (o do RM pode ser outro); a nota digitada (`leitura` 'manual') confere so' o valor."""
    return {"valor_centavos": n["valor_pdf_centavos"] if n.get("valor_pdf_centavos") is not None else n["valor_centavos"],
            **{f"{c}_centavos": n.get(f"{c}_centavos") for c in ("iss", "inss", "irrf", "ibs", "cbs", "liquido")},
            "municipio": n.get("municipio"), "tomador_cnpj": n.get("tomador_cnpj"),
            "leiaute": n["leitura"] if n.get("leitura") not in (None, "manual") else None}


def conferencias_atuais(conn, medicao_id: int) -> dict[int, list[dict]]:
    """A conferencia de cada nota ATIVA com PDF da medicao contra o espelho VIGENTE de agora (o espelho gerado de novo
    muda o resultado sem novo anexo). A nota so' do RM (sem PDF) nao entra: nada foi lido dela."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None:
        return {}
    alocadas = [n for n in _alocadas(conn, medicao_id)
                if (n.get("situacao") or "ativa") == "ativa" and n["documento_id"] is not None]
    if not alocadas:
        return {}
    esp = esperadas(conn, medicao_id)
    return {n["id"]: _diferencas(conn, m, n["id"], _lida_da_nota(n), esp) for n in alocadas}


def a_validar(conn, medicao_id: int) -> list[dict]:
    """As notas da medicao que esperam o "Validar": a que chegou pela resposta do faturamento (qualquer grupo) e a
    anexada a' mao nos grupos 2 e 3, ainda nao validadas; e a validada que caiu no grupo 3 depois (espelho novo), que
    trava de novo. A nota so' do RM nao espera (fecha como antes), nem a que a impressao mostra cancelada enquanto a nova
    nao chega: quem a emite e' o faturamento. Fora de `ESTADOS_DA_NOTA` (a medicao ja' saiu), nada espera."""
    m = conn.execute("SELECT estado FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None or m["estado"] not in ESTADOS_DA_NOTA:
        return []
    atuais = conferencias_atuais(conn, medicao_id)
    if not atuais:
        return []
    da_resposta = {r[0] for r in conn.execute("SELECT nota_id FROM medicao_resposta_notas WHERE nota_id IS NOT NULL "
                                              "AND medicao_id=?", (medicao_id,))}
    out = []
    for n in _alocadas(conn, medicao_id):
        if n["id"] not in atuais:
            continue
        difs = atuais[n["id"]]
        g = grupo(difs)
        if (n["validada_em"] and g < 3) or (n["id"] not in da_resposta and g == 1):
            continue
        out.append({"nota_id": n["id"], "numero": n["numero_int"] or n["numero"], "emissao": n["emissao"],
                    "valor_centavos": n["valor_pdf_centavos"] if n["valor_pdf_centavos"] is not None
                    else n["valor_centavos"], "grupo": g, "pela_resposta": n["id"] in da_resposta,
                    "digitada": n["leitura"] == "manual", "diferencas": difs})
    if out:         # so' aqui: a procura da cancelada le os PDFs de todas as medicoes, e a lista de envios pergunta por cada uma
        esperam_a_nova = {n["id"] for n in canceladas_sem_a_nova(conn, medicao_id)}
        out = [x for x in out if x["nota_id"] not in esperam_a_nova]
    return out


def a_validar_desde(conn, contrato_id: int | None = None) -> dict[int, str]:
    """As medicoes com o espelho enviado ou a nota emitida em que alguma nota espera o "Validar" (`a_validar`), cada uma
    com o carimbo do PDF que chegou primeiro entre as que esperam: desde quando a vez e' da Lotufo. Com o espelho so'
    gerado, a vez ja' e' dela, no passo Espelhos. O "Validar" e' de todas as que esperam: se uma difere do espelho
    e outra foi pedida ao faturamento, a vez e' de quem emite a nota, e so' a que chegar depois disso conta. O pedido e' o
    espelho mandado de novo (grupos 2 e 3) ou, no grupo 3, que nao se valida, tambem a resposta pelo Outlook na conversa
    dele: a de imposto diferente se valida com a confirmacao, e a mensagem pode ser so' um agradecimento.
    Com `contrato_id`, so' as da obra."""
    out = {}
    for mid, estado in conn.execute(
            "SELECT DISTINCT a.medicao_id, m.estado FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id "
            "JOIN medicoes m ON m.id=a.medicao_id WHERE m.estado IN ('espelho_enviado','nota_emitida') "
            "AND a.desfeita_em IS NULL AND n.documento_id IS NOT NULL AND (? IS NULL OR m.contrato_id=?)",
            (contrato_id, contrato_id)).fetchall():
        esperam = a_validar(conn, mid)
        if esperam:     # a cancelada pela impressao, com a nova ja' aqui, so' trava ate' o RM: quem traz a vez de volta e' a nova
            canceladas = {n["id"] for n in canceladas_ligadas(conn, mid)}
            seguem = [x for x in esperam if x["nota_id"] not in canceladas]
            esperam = seguem if seguem or estado == "espelho_enviado" else esperam      # na nota emitida ela segura o envio
        # `no_correio`: a hora em que a nota da resposta chegou ao Outlook; o sistema a le (`criado_em`) minutos depois
        chegadas = [conn.execute(
            "SELECT d.criado_em, COALESCE((SELECT datetime(r.recebida_em) FROM medicao_resposta_notas rn "
            "JOIN medicao_respostas_orgao r ON r.id=rn.resposta_id WHERE rn.documento_id=d.id), d.criado_em) AS no_correio "
            "FROM notas_fiscais n JOIN medicao_documentos d ON d.id=n.documento_id WHERE n.id=?",
            (x["nota_id"],)).fetchone() for x in esperam]
        pior = max((x["grupo"] for x in esperam), default=1)
        if estado == "espelho_enviado" and pior > 1:
            # chegada a nota que atende o espelho, a mensagem depois dela nao pede mais nada (pode ser o agradecimento): a errada
            # fica na medicao, a' espera do cancelamento no RM. So' a diferenca de valor, tomador ou municipio pede outra
            no_correio = {x["nota_id"]: c["no_correio"] for x, c in zip(esperam, chegadas, strict=True)}
            errada = any(any(d["campo"] in CAMPOS_QUE_TRAVAM and d["campo"] != "sem_saida" and d.get("grau") == "divergente"
                             for d in x["diferencas"]) and not _ja_veio_a_certa(conn, mid, x["nota_id"], esperam, no_correio)
                         for x in esperam)
            ate = None if errada else max(c["no_correio"] for c in chegadas)
            chegadas = [c for c in chegadas if not _espelho_saiu_depois(conn, mid, c["no_correio"])
                        and not (pior == 3 and _respondido_pelo_outlook_depois(conn, mid, c["no_correio"], ate))]
        elif estado == "espelho_enviado" and len(chegadas) > 1 and conn.execute(
                "SELECT 1 FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id WHERE a.medicao_id=? AND n.documento_id "
                "IS NOT NULL AND (a.desfeita_em IS NOT NULL OR n.situacao<>'ativa')", (mid,)).fetchone():
            # so' notas certas, e uma errada ja' saiu: conta a primeira que chegou depois de outra ser pedida, pelo espelho ou
            # pelo Outlook. Sem nota errada, o espelho mandado de novo cobra a que falta, e a primeira segue contando
            ate = max(c["no_correio"] for c in chegadas)
            chegadas = [c for c in chegadas if not _espelho_saiu_depois(conn, mid, c["no_correio"])
                        and not _respondido_pelo_outlook_depois(conn, mid, c["no_correio"], ate)] or chegadas
        if chegadas:
            out[mid] = min(c["criado_em"] for c in chegadas)
    return out


def _ja_veio_a_certa(conn, medicao_id: int, errada_id: int, esperam: list[dict], no_correio: dict[int, str]) -> bool:
    """Alguma das notas que esperam atende, em valor, tomador e municipio, a saida do espelho para a qual a nota `errada_id`
    veio? Quem ocupa a saida nao responde: a de tomador ou municipio errado tem o valor dela e continua ali, com a certa
    de sobra, ate' o RM cancelar a errada. A saida e' a do valor da nota (entre duas de mesmo valor, a que ela ocupa); no
    valor errado, a que ela ocupa ou, se a certa ja' a tomou, a do mesmo municipio. A certa que ja' estava ali antes da
    errada nao responde por ela; e se o municipio da errada aponta outra saida, ainda sem nota certa (a nota saiu com o
    valor da outra), so' responde a que chegou depois de outra ser pedida."""
    lidas = {n["id"]: _lida_da_nota(n) for n in _alocadas(conn, medicao_id)}
    errada = lidas[errada_id]
    municipio = (errada["municipio"] or "").lower()

    def sinais(e: dict) -> tuple:
        return (e["valor"] == errada["valor_centavos"], e["nota_id"] == errada_id,
                bool(municipio) and (e["municipio"] or "").lower() == municipio)
    esp = esperadas(conn, medicao_id)
    saida = max(esp, key=sinais, default=None)
    if saida is None or not any(sinais(saida)):
        return False
    contrato = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
    cnpj = _cnpj_do_orgao(conn, contrato)

    def certas(e: dict) -> list[int]:
        return [x["nota_id"] for x in esperam if grupo(conferir(e, lidas[x["nota_id"]], cnpj, ("valor",))) < 3]
    vieram = [n for n in certas(saida) if no_correio[n] >= no_correio[errada_id]]
    if any(e is not saida and sinais(e)[2] and not certas(e) for e in esp):
        vieram = [n for n in vieram if _espelho_saiu_depois(conn, medicao_id, no_correio[errada_id])
                  or _respondido_pelo_outlook_depois(conn, medicao_id, no_correio[errada_id], no_correio[n])]
    return bool(vieram)


def _espelho_saiu_depois(conn, medicao_id: int, chegou_em: str) -> bool:
    """O espelho foi ao faturamento depois do carimbo `chegou_em`: pelo sistema (a hora do e-mail) ou por fora (issue
    #798: o dia informado e' posterior, ou a versao enviada foi gerada depois)."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM envio_medicoes em JOIN envios v ON v.id=em.envio_id WHERE em.medicao_id=:m "
        "AND v.tipo='espelho' AND v.enviado_em > :em) OR EXISTS (SELECT 1 FROM espelho_medicoes em JOIN espelhos e "
        "ON e.id=em.espelho_id WHERE em.medicao_id=:m AND e.situacao='vigente' AND e.envio_externo_em IS NOT NULL "
        "AND (e.envio_externo_em > :dia OR e.criado_em > :em))",
        {"m": medicao_id, "em": chegou_em, "dia": medicoes._dia(chegou_em).isoformat()}).fetchone()[0] == 1


def _respondido_pelo_outlook_depois(conn, medicao_id: int, chegou_em: str, ate: str | None = None) -> bool:
    """Quem mandou o espelho escreveu na conversa dele, pelo Outlook, depois de `chegou_em` (e, com `ate`, ate' ali): o
    mesmo sinal que fecha o pedido do orgao (#1017; o corpo nao se guarda, e qualquer mensagem conta)."""
    from app import respostas_orgao     # import local: respostas_orgao importa este modulo
    return conn.execute(
        "SELECT 1 FROM medicao_mensagens_proprias p JOIN envios v ON v.conversa_id=p.conversa_id AND v.tipo='espelho' "
        "JOIN envio_medicoes em ON em.envio_id=v.id WHERE em.medicao_id=? AND p.enviada_em > ? "
        "AND (? IS NULL OR p.enviada_em <= ?) "
        f"AND {respostas_orgao._DE_FORA_DO_SISTEMA} LIMIT 1", (medicao_id, chegou_em, ate, ate)).fetchone() is not None


def nao_segue(estado: str) -> str:
    return NAO_SEGUE_NOTA_EMITIDA if estado == "nota_emitida" else NAO_SEGUE


def motivo_da_trava(nota: dict, estado: str) -> str:
    """O que a tela e o envio dizem da nota do grupo 3, no estado da medicao (`nao_segue`)."""
    travam = [d for d in nota["diferencas"] if d.get("grau") == "divergente" and d["campo"] in CAMPOS_QUE_TRAVAM]
    sem = next((d for d in travam if d["campo"] == "sem_saida"), None)
    if sem is not None:
        com = f" (a nota esperada já está com a NF {sem['ocupada_por']})" if sem.get("ocupada_por") else ""
        return f"A NF {nota['numero']} não corresponde a nenhuma nota esperada pelo espelho{com}. {SEM_SAIDA}"
    if sem_espelho := next((d for d in travam if d.get("sem_espelho")), None):
        soma, valor, cota = sem_espelho["nota"], sem_espelho["espelho"], sem_espelho.get("da_empresa")
        if soma > valor:
            return (f"As notas {'da empresa passam da parte dela na medição' if cota else 'passam da medição'} em {dinheiro.format_brl(soma - valor)}: "
                    "reemita a que está errada ou, se uma delas é de outra medição, a correção de cadastro do dono a desliga desta")
        return (f"As notas {'da empresa ' if cota else ''}somam {dinheiro.format_brl(soma)}, e a {'parte dela na ' if cota else ''}medição, "
                f"{dinheiro.format_brl(valor)}: anexe a nota que falta ou reemita a NF {nota['numero']}")
    campos = ", ".join(NOME_CAMPO.get(d["campo"], d["campo"]) for d in travam)
    # so' o valor se digita (`_diferencas`): o erro pode ser da digitacao, e nao da nota
    return (f"A NF {nota['numero']} diverge do espelho em {campos}: {nao_segue(estado)}"
            + (". Se o valor foi digitado errado, solte o PDF de novo no passo Notas e informe os dados" if nota.get("digitada") else ""))


def _conferir_vistas(pend: list[dict], vistas: list[dict]) -> None:
    """`vistas`: as notas e as diferencas que a tela mostrava a quem valida. A nota que chegou, ou que passou a divergir de
    outro jeito, desde entao nao se valida sem ser lida (`medicoes.Mudou`)."""
    lidas = {v["nota_id"]: v["diferencas"] for v in vistas}
    novas = [str(x["numero"]) for x in pend if x["nota_id"] not in lidas]
    mudaram = [str(x["numero"]) for x in pend if x["nota_id"] in lidas and lidas[x["nota_id"]] != json.loads(json.dumps(x["diferencas"]))]
    partes = [f"{'chegou a NF' if len(novas) == 1 else 'chegaram as NFs'} {', '.join(novas)}"] if novas else []
    partes += [f"mudou a conferência {'da NF' if len(mudaram) == 1 else 'das NFs'} {', '.join(mudaram)}"] if mudaram else []
    if partes:
        raise medicoes.Mudou(f"As notas a validar mudaram enquanto esta página estava aberta: {' e '.join(partes)}. "
                             "Confira e valide de novo")


def validar(conn, usuario: dict, medicao_id: int, confirmar: bool = False, vistas: list[dict] | None = None) -> dict:
    """O "Validar" do passo Notas: as notas que esperam (`a_validar`) seguem para o Envio da nota. Grupo 3 recusa
    (NaoSegue); grupo 2 so' com `confirmar` (ConfirmarDiferencas), e a auditoria grava quem confirmou e as diferencas.
    Grava a conferencia de agora na nota e fecha `nota_emitida` quando nao falta nota."""
    with db.mutacao(conn):
        m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] not in ESTADOS_DA_NOTA:
            raise ValueError(f"Medição em {medicoes.ROTULO_ESTADO.get(m['estado'], m['estado'])}: não há nota a validar")
        pend = a_validar(conn, medicao_id)
        if not pend:
            raise ValueError(NADA_A_VALIDAR)
        if vistas is not None:
            _conferir_vistas(pend, vistas)
        travadas = [x for x in pend if x["grupo"] == 3]
        if travadas:
            raise NaoSegue(" ".join(motivo_da_trava(x, m["estado"]) for x in travadas))
        com_diferenca = [x for x in pend if x["grupo"] == 2]
        if com_diferenca and not confirmar:
            raise ConfirmarDiferencas(CONFIRMAR_DIFERENCAS)
        for x in pend:
            conn.execute("UPDATE notas_fiscais SET conferencia=?, validada_em=datetime('now'), validada_por=? "
                         "WHERE id=?", (json.dumps(x["diferencas"]), usuario["id"], x["nota_id"]))
        auditoria.registrar(conn, usuario["id"], "nota.validacao", "medicao", medicao_id, None,
                            {"notas": [{"nota_id": x["nota_id"], "numero": x["numero"], "grupo": x["grupo"],
                                        "pela_resposta": x["pela_resposta"], "diferencas": x["diferencas"]}
                                       for x in pend],
                             "confirmou_diferencas": bool(com_diferenca)})
        fechar_se_completa(conn, usuario["id"], medicao_id)
        estado = conn.execute("SELECT estado FROM medicoes WHERE id=?", (medicao_id,)).fetchone()[0]
    # a FRC que esperava o "Validar" (`anexar_pdf` nao a gera com nota esperando) e' gerada agora
    gerada = frc.gerar_se_completa(conn, usuario, medicao_id)
    return {"validadas": [x["nota_id"] for x in pend], "estado": estado, "faltam": faltam(conn, medicao_id),
            "frc_gerada": gerada["numero"] if gerada else None}


class NaoSegue(ValueError):
    """Grupo 3 do "Validar": valor bruto, tomador ou municipio diferentes do espelho."""


class ConfirmarDiferencas(ValueError):
    """Grupo 2 do "Validar" sem a confirmacao da janela."""


# ------------------------------------------------------------------ o par execucao + reajuste (issue #1072)

# a natureza que a leitura tira da descricao da nota (`leitura_nfse._descricao`) -> o tipo da medicao
_TIPO_DA_NATUREZA_LIDA = {"medicao": "execucao", "reajuste": "reajuste", "projeto": "projeto"}


def _livre_com_valor(conn, medicao_id: int, valor: int, pdf: int | None = None) -> bool:
    """`pdf`: o documento que se digita de novo; a vaga da nota que ele tinha com os dados errados conta como livre."""
    dele = {r[0] for r in conn.execute("SELECT id FROM notas_fiscais WHERE documento_id=? AND leitura='manual'", (pdf,))}
    return any((e["nota_id"] is None or e["nota_id"] in dele) and e["valor"] == valor for e in esperadas(conn, medicao_id))


def _saida_do_emissor(conn, medicao_id: int, emissor: str | None, valor: int) -> bool:
    """Ha' no espelho vigente da medicao, na natureza dela, uma saida do `emissor` (a consorciada) com este valor."""
    m = conn.execute("SELECT tipo FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    esp = _espelho_vigente(conn, medicao_id)
    if not emissor or m is None or esp is None:
        return False
    natureza = next((k for k, v in espelho.TIPO_POR_NATUREZA.items() if v == m["tipo"]), None)
    return any(s["natureza"] == natureza and s["emissor"] == emissor and s["valor"] == valor for s in esp["saidas"])


def _metade_da_ligada(conn, metades, ligada, valor: int, pdf: int | None = None) -> int:
    """A metade do par em que a nota ja' esta' ligada. Muda para a outra, se so' ela espera o valor de agora, quando quem a pos la'
    foi um PDF digitado com este numero e outro valor (o numero daquele e' o errado, `_largar_o_digitado`), ou este mesmo `pdf`,
    que se digita de novo."""
    la, outra = ligada["medicao_id"], next(i for i in metades if i != ligada["medicao_id"])
    estado = conn.execute("SELECT estado FROM medicoes WHERE id=?", (la,)).fetchone()[0]
    pelo_digitado = ligada["leitura"] == "manual" and (ligada["documento_id"] == pdf or ligada["valor_pdf_centavos"] != valor)
    trocada = (pelo_digitado and estado in ESTADOS_DA_NOTA and not _livre_com_valor(conn, la, valor, pdf)
               and _livre_com_valor(conn, outra, valor, pdf))
    return outra if trocada else la


def destino_no_par(conn, medicao_id: int, lida: dict) -> int:
    """Issue #1072 (decisao do dono de 16/12/2026: uma area de envio so' para o par, a separacao e' por empresa): a
    medicao do par execucao <-> reajuste (`medicoes.outra_metade`) a que a nota lida pertence, partindo da medicao em
    que o PDF foi solto. A nota da Lotufo vai para a metade que tem uma saida esperada LIVRE de valor exato igual ao
    da nota (as duas com valor igual: decide a natureza lida da descricao); a nota de consorciada vai para a metade cujo
    espelho tem uma saida daquela empresa com o valor dela (segunda revisao). Sem saida de valor exato decide a
    natureza lida da descricao: "REAJUSTE..." vai ao reajuste, e a leitura sem outra marca diz "medicao" (a execucao).
    A nota ja' vinculada a uma das metades fica nela. Sem par ou sem leitura, fica onde foi solta."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    if m is None or not lida.get("ok"):
        return medicao_id
    par = medicoes.outra_metade(conn, m)
    if par is None:
        return medicao_id
    metades = {m["id"]: m["tipo"], par["id"]: par["tipo"]}
    ent = _entidade_por_cnpj(conn, lida.get("prestador_cnpj"))
    lotufo = _coligada_lotufo(conn)
    da_lotufo = bool(ent and lotufo is not None and ent["coligada_rm"] == lotufo)
    if da_lotufo:
        ja = conn.execute("""SELECT a.medicao_id, n.leitura, n.valor_pdf_centavos, n.documento_id
                             FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id
                             WHERE n.coligada=? AND n.numero_int=? AND a.desfeita_em IS NULL""",
                          (lotufo, lida["numero"])).fetchone()
        if ja is not None and ja["medicao_id"] in metades:
            return _metade_da_ligada(conn, metades, ja, lida["valor_centavos"])
    tipo_lido = _TIPO_DA_NATUREZA_LIDA.get(lida.get("natureza") or "")
    pela_natureza = next((i for i, t in metades.items() if t == tipo_lido), None)
    if ent is not None:
        com_valor = [i for i in metades if (_livre_com_valor(conn, i, lida["valor_centavos"]) if da_lotufo
                                            else _saida_do_emissor(conn, i, ent.get("chave"), lida["valor_centavos"]))]
        if len(com_valor) == 1:
            return com_valor[0]
        if len(com_valor) == 2 and pela_natureza is not None:
            return pela_natureza
    return pela_natureza if pela_natureza is not None else medicao_id


def _metade_do_arquivo(conn, medicao_id: int, pdf: bytes) -> int:
    """O PDF sem leitura solto de novo fica na metade do par que ja' o tem (a nota digitada o levou para la')."""
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
    par = medicoes.outra_metade(conn, m) if m is not None else None
    onde = {r[0] for r in conn.execute("SELECT medicao_id FROM medicao_documentos WHERE item_id=? AND tipo_doc='nfs'",
                                       (arquivos.sha_de(pdf),))}
    return par["id"] if par is not None and par["id"] in onde and medicao_id not in onde else medicao_id


def anexar_no_par(conn, usuario: dict, medicao_id: int, pdf: bytes, nome: str, tipo_doc: str = "nfs") -> dict:
    """O anexo da area de envio da pagina da medicao (issue #1072): a nota vai para a metade do par a que pertence
    (`destino_no_par`); a FRC assinada que a medicao solta recusa e' tentada na outra metade (a recusa que sobe e' a
    da medicao em que foi solta). A resposta traz `medicao_id`, a medicao que recebeu o PDF."""
    if tipo_doc not in ("nfs", "fatura"):       # antes de ler o PDF: a leitura e' so' da nota
        raise ValueError("tipo_doc: use nfs (nota) ou fatura (FRC)")
    if tipo_doc == "fatura":
        try:
            return {**anexar_pdf(conn, usuario, medicao_id, pdf, nome, tipo_doc), "medicao_id": medicao_id}
        except leitura_pdf.TextoInadequado:
            raise
        except ValueError:
            m = conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone()
            par = medicoes.outra_metade(conn, m) if m is not None else None
            if par is None:
                raise
            try:
                return {**anexar_pdf(conn, usuario, par["id"], pdf, nome, tipo_doc), "medicao_id": par["id"]}
            except ValueError as e:
                if str(e) == frc.GERADA_SEM_ASSINATURA:     # a gerada da outra metade, vigente: so' falta assinar
                    raise
            raise
    lida = leitura_nfse.ler(leitura_pdf.texto_de_pdf_com_limite(pdf)) if tipo_doc == "nfs" else None
    destino = destino_no_par(conn, medicao_id, lida) if lida["ok"] else _metade_do_arquivo(conn, medicao_id, pdf)
    return {**anexar_pdf(conn, usuario, destino, pdf, nome, tipo_doc, lida=lida), "medicao_id": destino}


# ------------------------------------------------------------------ atos da operacao

def anexar_pdf(conn, usuario: dict, medicao_id: int, pdf: bytes, nome: str, tipo_doc: str = "nfs",
               lida: dict | None = None, resposta_id: int | None = None) -> dict:
    """Arrasta a nota (ou a FRC) na medicao: grava o documento, le a nota, vincula e confere. Issue #996: `lida` e' a
    leitura ja' feita pela resposta do faturamento (que leu o PDF para achar a medicao do e-mail), e `resposta_id` a
    resposta de onde veio o PDF: a nota fica marcada como dela ANTES de vincular, para nao fechar o passo sozinha."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    if tipo_doc not in ("nfs", "fatura"):
        raise ValueError("tipo_doc: use nfs (nota) ou fatura (FRC)")
    if lida is None:
        lida = (leitura_nfse.ler(leitura_pdf.texto_de_pdf_com_limite(pdf)) if tipo_doc == "nfs"
                else {"ok": False, "motivo": "fatura", "leiaute": None})
    # issue #169: a assinada fica ligada a' FRC vigente que ela assina (conferida pelo texto do PDF); sem FRC gerada,
    # desatualizada ou PDF de outra versao, recusa. As recusas baratas e a leitura do texto ficam aqui, fora da
    # transacao; a conferencia, dentro (rodada 3 da PR #179).
    assinada = None
    if tipo_doc == "fatura" and frc.precisa_ler(conn, medicao_id):
        frc.recusar_a_gerada(conn, medicao_id, pdf)
        assinada = frc.ler_assinada(pdf)
    # issue #1027: a assinada feita por fora com outro numero (notas e valores iguais) gera de novo a FRC com o numero
    # dela; o desenho fica aqui, fora da transacao, e a gravacao, dentro, junto com o anexo
    renumerada = frc.preparar_pela_assinada(conn, medicao_id, assinada, nome) if assinada is not None else None
    caminho, sha = arquivos.gravar_bytes("notas", pdf, "pdf")      # disco ANTES do envelope (ver _gravar_documento)
    with db.mutacao(conn):
        m = medicoes.detalhe(conn, medicao_id)
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"Medição {m['estado']} não recebe nota")
        if renumerada is not None:
            frc.gravar(conn, usuario, renumerada, pela_assinada=renumerada["pela_assinada"])
        # rodada 3 da PR #179: sob o BEGIN IMMEDIATE, sem janela entre a conferencia e o INSERT
        frc_id = frc.para_assinar(conn, medicao_id, assinada) if tipo_doc == "fatura" else None
        documento_id, repetido = _gravar_documento(conn, usuario, medicao_id, caminho, sha, len(pdf), nome, tipo_doc, lida,
                                                   frc_id, assinatura.tem_carimbo(assinada["texto"]) if assinada else None)
        nota_id, difs = None, []
        ent = _entidade_por_cnpj(conn, lida.get("prestador_cnpj")) if lida.get("ok") else None
        # a impressao da nota cancelada fica na medicao, para tirar do envio as outras vias dela, e nao vira nota
        cancelada = bool(lida.get("cancelada"))
        if not cancelada and documento_id in _canceladas_no_pdf(conn, medicao_id):
            # o numero guardado no documento: o PDF digitalizado nao o traz na leitura
            numero = conn.execute("SELECT numero_nf FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()[0]
            raise ValueError(f"Nota fiscal {numero} está cancelada e não pode ser ligada a esta medição")
        if ent and ent["coligada_rm"] is not None and not cancelada:
            nota_id = _upsert_nota_pdf(conn, usuario, ent["coligada_rm"], lida, documento_id, lida["leiaute"])
            if resposta_id is not None:
                # a chave (resposta_id, nome) e' unica (migracao 120): a leitura que perdeu a corrida nao duplica
                conn.execute("INSERT OR IGNORE INTO medicao_resposta_notas (resposta_id, medicao_id, nome, documento_id, "
                             "nota_id) VALUES (?,?,?,?,?)", (resposta_id, medicao_id, nome[:200], documento_id, nota_id))
            difs = _vincular(conn, usuario, m, nota_id, lida)
            # o PDF anexado de novo entrou no lancamento do RM: a linha dele que esperava o RM sai agora, e nao na rodada
            if sincronizacao_rm.juntar_pdf_ao_lancamento(conn, usuario["id"], medicao_id):
                difs = conferencias_atuais(conn, medicao_id).get(nota_id, difs)
            else:       # o PDF que entrou pode ter mudado a vaga das outras notas da medicao
                sincronizacao_rm._reler_notas(conn, usuario["id"], medicao_id, menos=nota_id)
            _levar_a_metade_que_espera(conn, usuario, medicao_id)
        estado = medicoes.detalhe(conn, medicao_id)["estado"]
    # Obra de consorcio com FRC pela dashboard: a ultima nota esperada que chega gera a FRC sozinha; com nota esperando o
    # "Validar" (#996), quem gera e' o `validar`
    gerada = (frc.gerar_se_completa(conn, usuario, medicao_id)
              if tipo_doc == "nfs" and not a_validar(conn, medicao_id) else None)
    return {"documento_id": documento_id, "repetido": repetido, "leitura": lida, "nota_id": nota_id,
            "digitar_de_novo": repetido and tipo_doc == "nfs" and not lida["ok"]
            and _digitar_de_novo(conn, medicao_id, documento_id),
            # a nota dele foi digitada: a tela oferece o formulario sem abri-lo, porque o arquivo pode so' ter sido solto de novo
            "pode_corrigir": repetido and conn.execute("SELECT 1 FROM notas_fiscais WHERE documento_id=? AND leitura='manual' "
                                                       "AND situacao='ativa'", (documento_id,)).fetchone() is not None,
            "conferencia": difs, "faltam": faltam(conn, medicao_id), "estado": estado,
            "frc_gerada": gerada["numero"] if gerada else None,
            "frc_renumerada": renumerada["numero"] if renumerada is not None else None,
            **({"frc_numero_anterior": renumerada["pela_assinada"]["numero_gerado"],
                "frc_data_da_assinada": renumerada["data_da_assinada"]} if renumerada else {})}


def _digitar_de_novo(conn, medicao_id: int, documento_id: int) -> bool:
    """O PDF sem leitura foi solto outra vez na medicao: a tela pede de novo numero, data e valor quando o aviso pede o PDF
    de novo, quando ele nao esta' na nota do numero que a pessoa digitou (o RM trocou o numero dela), quando o valor digitado
    diverge do espelho ou do RM, ou quando outro PDF da medicao (ou da outra metade do par) espera os dados e o RM ainda nao
    trouxe a nota deste: o numero errado pode ser o dele (`_recusa_do_numero`). O que a pessoa disse ser de outra empresa do
    consorcio fica so' como arquivo."""
    if documento_id in documentos_de_outra_empresa(conn, medicao_id):
        return False
    r = conn.execute("SELECT n.id, n.numero_int, n.idmov, n.leitura, n.confirmacao, d.numero_nf FROM medicao_documentos d "
                     "JOIN notas_fiscais n ON n.documento_id=d.id AND n.situacao='ativa' WHERE d.id=?", (documento_id,)).fetchall()
    if not any(x["numero_nf"] == str(x["numero_int"]) for x in r) or pede_o_pdf_de_novo(conn, medicao_id):
        return True
    atuais = conferencias_atuais(conn, medicao_id)
    if any(x["leitura"] == "manual" and (x["confirmacao"] == "divergente" or divergente(atuais.get(x["id"], []))) for x in r):
        return True
    par = medicoes.outra_metade(conn, conn.execute("SELECT * FROM medicoes WHERE id=?", (medicao_id,)).fetchone())
    return all(x["idmov"] is None for x in r) and any(
        documentos_sem_nota(conn, mid) for mid in (medicao_id, par["id"] if par is not None else None) if mid is not None)


def reler_falhas(conn, usuario: dict, ensaio: bool = False) -> dict:
    """Rele os PDFs de nota ja' anexados cuja leitura guardada FALHOU (leiaute que o leitor passou a reconhecer
    depois do anexo). Para cada um que agora e' lido, faz o mesmo que arrastar o PDF de novo na medicao
    (`anexar_pdf`): guarda a leitura, cria a nota, vincula e confere; e grava `nota.releitura` na auditoria.
    Fica de fora o documento que ja' tem nota (digitada a mao) e a medicao cancelada ou desistida. O que continua
    sem leitura fica como esta', com o motivo. `ensaio` so' le e relata: nao grava nada.
    Devolve {ensaio, documentos, lidos, linhas}."""
    rel = {"ensaio": ensaio, "documentos": 0, "lidos": 0, "linhas": []}
    docs = conn.execute("""
        SELECT d.id, d.medicao_id, d.nome, d.arquivo, d.leitura, m.estado, m.contrato_id,
               (SELECT 1 FROM notas_fiscais n WHERE n.documento_id=d.id) AS tem_nota
        FROM medicao_documentos d JOIN medicoes m ON m.id=d.medicao_id
        WHERE d.tipo_doc='nfs' AND d.arquivo IS NOT NULL AND d.leitura IS NOT NULL ORDER BY d.id""").fetchall()
    for d in docs:
        anterior = json.loads(d["leitura"])
        if anterior.get("ok"):
            continue
        rel["documentos"] += 1
        rotulo = f"documento {d['id']} (medição {d['medicao_id']}, {d['nome']})"
        if d["tem_nota"]:
            rel["linhas"].append(f"{rotulo}: já tem nota informada à mão; fica como está")
            continue
        if d["estado"] in ("cancelada", "desistida"):
            rel["linhas"].append(f"{rotulo}: medição {d['estado']}; fica como está")
            continue
        caminho = arquivos.caminho_seguro(d["arquivo"])
        if not caminho.is_file():
            rel["linhas"].append(f"{rotulo}: arquivo não está no disco; fica como está")
            continue
        pdf = caminho.read_bytes()
        try:
            lida = leitura_nfse.ler(leitura_pdf.texto_de_pdf_com_limite(pdf))
        except ValueError as e:
            rel["linhas"].append(f"{rotulo}: o PDF não pôde ser lido ({e}); fica como está")
            continue
        if not lida["ok"]:
            rel["linhas"].append(f"{rotulo}: continua sem leitura ({lida['motivo']}; antes, {anterior.get('motivo')})")
            continue
        ent = _entidade_por_cnpj(conn, lida.get("prestador_cnpj"))
        orgao = _cnpj_do_orgao(conn, d["contrato_id"])
        descricao = (f"nota {lida['numero']} de {lida['emissao']}, {dinheiro.format_brl(lida['valor_centavos'])}, "
                     + ("tomador é o órgão do contrato" if orgao and lida.get("tomador_cnpj") == orgao
                        else "tomador NÃO é o órgão do contrato" if orgao else "contrato sem CNPJ do órgão"))
        nasce = bool(ent and ent["coligada_rm"] is not None)
        destino = ("a nota está cancelada: não conta e não vai ao órgão" if lida.get("cancelada")
                   else "a nota nasce e é ligada à medição" if nasce
                   else "prestador sem coligada no cadastro: a leitura fica no documento (conta para a FRC), sem nota")
        if ensaio:
            rel["lidos"] += 1
            rel["linhas"].append(f"{rotulo}: {descricao}; {destino}")
            continue
        try:
            with db.mutacao(conn):
                r = anexar_pdf(conn, usuario, d["medicao_id"], pdf, d["nome"])
                auditoria.registrar(conn, usuario["id"], "nota.releitura", "medicao", d["medicao_id"],
                                    {"documento_id": d["id"], "motivo": anterior.get("motivo")},
                                    {"documento_id": d["id"], "leiaute": lida["leiaute"], "numero": lida["numero"],
                                     "valor_centavos": lida["valor_centavos"], "nota_id": r["nota_id"]})
        except ValueError as e:
            rel["linhas"].append(f"{rotulo}: {descricao}; recusada ({e}); fica como está")
            continue
        rel["lidos"] += 1
        divergencias = ", ".join(NOME_CAMPO.get(x["campo"], x["campo"]) for x in r["conferencia"]
                                 if x.get("grau") == "divergente")
        rel["linhas"].append(f"{rotulo}: {descricao}; " + (f"nota {r['nota_id']} ligada à medição" if r["nota_id"]
                                                           else "leitura guardada no documento, sem nota")
                             + (f"; diverge do espelho em: {divergencias}" if divergencias else ""))
    return rel


def _metade_da_digitada(conn, m: dict, par, lida: dict, coligada: int, documento_id: int) -> int:
    """A metade do par da nota digitada, como a da lida (`destino_no_par`): a que ja' tem a nota ligada, senao a que tem a
    saida livre de valor exato igual, senao onde o PDF esta'. O numero digitado pode estar errado: a nota ligada so' vale
    com o valor dela; com outro valor o PDF nao muda de metade, e `_vincular` recusa o numero que ja' e' de outra medicao."""
    ligada = conn.execute("""SELECT a.medicao_id, n.leitura, n.valor_pdf_centavos, n.documento_id
                             FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id
                             WHERE n.coligada=? AND n.numero_int=? AND n.situacao='ativa' AND a.desfeita_em IS NULL
                               AND a.medicao_id IN (?,?) AND n.valor_centavos=?
                             ORDER BY a.medicao_id=? DESC LIMIT 1""",
                          (coligada, lida["numero"], m["id"], par["id"], lida["valor_centavos"], m["id"])).fetchone()
    if ligada is not None:
        return _metade_da_ligada(conn, (m["id"], par["id"]), ligada, lida["valor_centavos"], documento_id)
    livre = [i for i in (m["id"], par["id"]) if _livre_com_valor(conn, i, lida["valor_centavos"], documento_id)]
    return livre[0] if livre else m["id"]


def _levar_a_outra_metade(conn, usuario, documento_id: int, de: int, par) -> int:
    """O PDF sem leitura vai para a outra metade do par, com a nota. Se ela ja' tem o mesmo arquivo (solto antes em
    "Anexar o que o orgao mandou"), os dois trocam de papel: o de la' vira a nota, e este, documento do orgao. Devolve o
    documento que fica com a nota."""
    doc = conn.execute("SELECT * FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()
    la = conn.execute("SELECT id, tipo_doc, nome, numero_nf FROM medicao_documentos WHERE medicao_id=? AND item_id=?",
                      (par["id"], doc["item_id"])).fetchone()
    if la is None:
        conn.execute("UPDATE medicao_documentos SET medicao_id=? WHERE id=?", (par["id"], documento_id))
        auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", par["id"],
                            {"documento_id": documento_id, "medicao_id": de},
                            {"documento_id": documento_id, "medicao_id": par["id"], "motivo": "nota do par"})
        return documento_id
    if la["tipo_doc"] != "evidencia_orgao" and la["id"] not in {d["documento_id"] for d in documentos_sem_nota(conn, par["id"])}:
        raise ValueError(f"Este PDF já está na {medicoes.titulo(par)} como "
                         + (f"a nota {la['numero_nf']}" if la["numero_nf"] else "outro documento")
                         + ". Para tirar esta cópia do passo Notas, solte o PDF em Anexar o que o órgão mandou, no passo Espelhos")
    conn.execute("UPDATE medicao_documentos SET tipo_doc='nfs', nome=?, arquivo=?, leitura=? WHERE id=?",
                 (doc["nome"], doc["arquivo"], doc["leitura"], la["id"]))
    conn.execute("UPDATE medicao_documentos SET tipo_doc='evidencia_orgao' WHERE id=?", (documento_id,))
    for mid, x, tipo in ((par["id"], la, "nfs"), (de, doc, "evidencia_orgao")):
        auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", mid,
                            {"documento_id": x["id"], "tipo_doc": x["tipo_doc"], "nome": x["nome"]},
                            {"documento_id": x["id"], "tipo_doc": tipo, "nome": doc["nome"], "motivo": "nota do par"})
    return la["id"]


def conferir_emissor_da_digitada(conn, medicao_id: int, emissor: str | None) -> None:
    """Em obra de consorcio a medicao recebe tambem as notas das parceiras, que sao so' documentos. A nota digitada entra
    como nota da empresa (coligada da Lotufo): sem dizer quem a emitiu, a da parceira travava o passo Notas e somava no
    em aberto. So' passa a dita da Lotufo."""
    if emissor != EMISSOR_LOTUFO and frc.de_consorcio(conn, medicao_id):
        raise ValueError("Diga quem emitiu a nota: aqui só se registra a nota da Lotufo, e a de outra empresa do consórcio "
                         "fica só como arquivo")


def dizer_de_outra_empresa(conn, usuario: dict, medicao_id: int, documento_id: int) -> None:
    """Guarda na leitura do documento a resposta "outra empresa do consorcio": o PDF que o sistema nao le fica so' como
    arquivo e deixa de pedir numero, data e valor na tela. No resto nada muda: ele continua sem leitura para o envio e
    para a FRC, que so' somam a nota de parceira que o sistema le. Tem volta: `registrar_manual`, ou o PDF que passa a
    ser lido, troca a resposta."""
    with db.mutacao(conn):
        doc = conn.execute("SELECT id, leitura, numero_nf FROM medicao_documentos WHERE id=? AND medicao_id=? AND tipo_doc='nfs'",
                           (documento_id, medicao_id)).fetchone()
        if doc is None:
            raise ValueError("Documento não encontrado nesta medição")
        if not frc.de_consorcio(conn, medicao_id):
            raise ValueError("Só em obra de consórcio a medição recebe nota de outra empresa")
        leitura = json.loads(doc["leitura"]) if doc["leitura"] else {"ok": False, "motivo": "sem-texto", "leiaute": None}
        if leitura.get("ok") or conn.execute("SELECT 1 FROM notas_fiscais WHERE documento_id=?", (documento_id,)).fetchone():
            raise ValueError("Este PDF já tem nota registrada nesta medição")
        if leitura.get("emissor") == EMISSOR_OUTRA:
            return
        # o numero que alguem digitou nele era o de uma nota da empresa: com ele o PDF iria ao orgao como outra via dela
        conn.execute("UPDATE medicao_documentos SET leitura=?, numero_nf=NULL WHERE id=?",
                     (json.dumps({**leitura, "emissor": EMISSOR_OUTRA}, ensure_ascii=False), documento_id))
        auditoria.registrar(conn, usuario["id"], "medicao.documento", "medicao", medicao_id,
                            {"documento_id": documento_id, "emissor": None, "numero_nf": doc["numero_nf"]},
                            {"documento_id": documento_id, "emissor": EMISSOR_OUTRA, "numero_nf": None})


def documentos_de_outra_empresa(conn, medicao_id: int) -> set[int]:
    """Os PDFs sem leitura que a pessoa disse serem de outra empresa do consorcio (`dizer_de_outra_empresa`)."""
    return {r[0] for r in conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND leitura IS NOT NULL "
                                       "AND json_extract(leitura, '$.emissor')=?", (medicao_id, EMISSOR_OUTRA))}


def _conferir_numero_de_outra(conn, medicao_id: int, documento_id: int, coligada: int, numero: int, valor_centavos: int) -> None:
    """O numero digitado ja' e' de uma nota desta medicao, com o PDF dela e outro valor: um dos dois numeros esta' errado. Se o
    valor digitado agora e' o do RM, o errado e' o que alguem digitou antes (`_largar_o_digitado`); senao, recusa, e a nota que
    estava certa nao muda. Com o valor igual e' a segunda via. O lancamento do RM que esta' com o PDF de outro numero nao
    conta: e' o que o aviso manda acertar, anexando este (`_fora_da_medicao`)."""
    outro = conn.execute("""SELECT n.id, n.valor_centavos, COALESCE(n.valor_pdf_centavos, n.valor_centavos) AS do_pdf, n.leitura
                            FROM notas_fiscais n JOIN medicao_documentos d ON d.id=n.documento_id
                            WHERE n.coligada=? AND n.numero_int=? AND n.situacao='ativa' AND d.medicao_id=? AND d.id<>?
                              AND LTRIM(TRIM(d.numero_nf),'0')=?""",
                         (coligada, numero, medicao_id, documento_id, str(numero))).fetchone()
    if outro is not None and valor_centavos != outro["do_pdf"] and not (
            outro["leitura"] == "manual" and valor_centavos == outro["valor_centavos"]):
        raise ValueError(_recusa_do_numero(conn, medicao_id, outro["id"]))


def _trocar_os_numeros(conn, usuario: dict, para: int, coligada: int, nota, numero: int) -> dict | None:
    """O numero de agora e' o de outro PDF, digitado e sem o RM, da medicao ou da outra metade do par: quem corrige um PDF ja' digitado
    pode ter trocado os dois, e recusar mandaria acertar primeiro o outro, que precisa do numero deste. O outro fica com o
    numero que este tinha, e a tela diz qual foi. Devolve {nome, numero} dele, ou None se ninguem tem o numero."""
    o = conn.execute("SELECT n.*, d.nome, d.numero_nf, a.medicao_id, m.estado FROM notas_fiscais n JOIN medicao_documentos d ON d.id=n.documento_id "
                     "LEFT JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL LEFT JOIN medicoes m ON m.id=a.medicao_id "
                     "WHERE n.coligada=? AND n.numero_int=? AND n.idmov IS NULL", (coligada, numero)).fetchone()
    if o is None:
        return None
    par = medicoes.outra_metade(conn, conn.execute("SELECT * FROM medicoes WHERE id=?", (para,)).fetchone())
    # na mesma medicao as notas e a soma sao as mesmas, e a troca vale tambem depois de ela ir ao orgao
    perto = o["medicao_id"] == para or (par is not None and o["medicao_id"] == par["id"] and o["estado"] in ESTADOS_DA_NOTA)
    if o["leitura"] != "manual" or not perto:
        raise ValueError(_recusa_do_numero(conn, para, o["id"]))
    _so_o_administrador_na_recebida(conn, usuario, o["id"])
    conn.execute("UPDATE notas_fiscais SET numero=?, numero_int=? WHERE id=?", (str(nota["numero_int"]), nota["numero_int"], o["id"]))
    conn.execute("UPDATE medicao_documentos SET numero_nf=? WHERE id=?", (str(nota["numero_int"]), o["documento_id"]))
    auditoria.registrar(conn, usuario["id"], "nota.manual", "medicao", o["medicao_id"],
                        {"nota_id": o["id"], "documento_id": o["documento_id"], "numero": numero},
                        {"nota_id": o["id"], "documento_id": o["documento_id"], "numero": nota["numero_int"],
                         "motivo": "os dois PDFs trocaram de número"})
    return {"nome": o["nome"], "numero": nota["numero_int"]}


def _soltar_a_nota_de_antes(conn, usuario: dict, de: int, para: int, coligada: int, lida: dict,
                            documento_id: int) -> tuple[dict | None, dict | None]:
    """O PDF ja' tinha sido digitado, com os dados de outra nota. `de`: a medicao em que ele estava; `para`: a de agora (a outra metade
    do par, ou a mesma). A nota que so' existe aqui segue com ele, com o numero de agora: senao o mesmo PDF ficava em duas, as
    duas somando. A do RM fica, sem os dados dele. O vinculo que ele lhes deu com a medicao de antes sai, salvo o da nota do RM
    cujo valor ela espera. Devolve o que a nota daqui tinha, para a auditoria, e o PDF que trocou de numero com este."""
    antes = trocou = None
    for n in conn.execute("SELECT * FROM notas_fiscais WHERE documento_id=? AND coligada=? AND leitura='manual' AND situacao='ativa' "
                          "ORDER BY id", (documento_id, coligada)).fetchall():
        outra = n["numero_int"] != lida["numero"]
        if not outra and de == para:
            continue
        _so_o_administrador_na_recebida(conn, usuario, n["id"])
        if outra and n["idmov"] is None:
            trocou = _trocar_os_numeros(conn, usuario, para, coligada, n, lida["numero"])
            antes = {"nota_id": n["id"], "documento_id": documento_id, "numero": n["numero_int"], "emissao": n["emissao"],
                     "valor_centavos": n["valor_centavos"]}
            conn.execute("UPDATE notas_fiscais SET numero=?, numero_int=?, emissao=?, valor_centavos=? WHERE id=?",
                         (str(lida["numero"]), lida["numero"], lida["emissao"], lida["valor_centavos"], n["id"]))
        elif outra:
            conn.execute(f"UPDATE notas_fiscais SET {', '.join(f'{c}=NULL' for c in DO_PDF)}, confirmacao='so_rm', confirmada_em=NULL "
                         "WHERE id=?", (n["id"],))
            auditoria.registrar(conn, usuario["id"], "nota.confirmacao", "nota_fiscal", n["id"],
                                {"documento_id": documento_id, "confirmacao": n["confirmacao"], "valor_pdf": n["valor_pdf_centavos"]},
                                {"documento_id": None, "confirmacao": "so_rm", "origem": "o PDF é o de outra nota"})
        espera = {e["valor"] for e in esperadas(conn, de)}
        fica = n["idmov"] is not None and outra and (not espera or n["valor_centavos"] in espera)
        estado = conn.execute("SELECT estado FROM medicoes WHERE id=?", (de,)).fetchone()[0]
        # na mesma medicao, ja' no orgao, o vinculo do outro lancamento nao impede acertar este PDF: fica, e os avisos dizem dele
        if not fica and (de != para or (n["idmov"] is not None and estado in ESTADOS_DA_NOTA)):
            _tirar_da_metade(conn, usuario, n["id"], de, str(n["numero_int"]))
    return antes, trocou


def registrar_manual(conn, usuario: dict, medicao_id: int, documento_id: int, numero: int, emissao: str,
                     valor_centavos: int) -> dict:
    """PDF sem texto ou leiaute desconhecido: a pessoa digita numero, data e valor (spec §7.1)."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa notas
    if numero <= 0 or valor_centavos <= 0:
        raise ValueError("Número e valor da nota têm que ser positivos")
    tempo.conferir_data_digitada(datetime.date.fromisoformat(emissao), "A data de emissão")
    lida = {"ok": True, "leiaute": None, "numero": numero, "emissao": emissao, "competencia": emissao[:7],
            "valor_centavos": valor_centavos, "prestador_cnpj": None, "tomador_cnpj": None, "municipio": None,
            "natureza": None, "numero_medicao": None}
    with db.mutacao(conn):
        m = medicoes.detalhe(conn, medicao_id)
        doc = conn.execute("SELECT id FROM medicao_documentos WHERE id=? AND medicao_id=? AND tipo_doc='nfs'",
                           (documento_id, medicao_id)).fetchone()
        if m is None or doc is None:
            raise ValueError("Documento não encontrado nesta medição")
        if m["estado"] in ("cancelada", "desistida"):
            raise ValueError(f"Medição {m['estado']} não recebe nota")
        coligada = _coligada_lotufo(conn)
        if coligada is None:
            raise ValueError("Entidade Lotufo sem coligada do RM no cadastro")
        # issue #1072: a nota digitada do PDF solto na area do par vai para a metade a que pertence, e o documento vai
        # junto (fica na auditoria)
        par = medicoes.outra_metade(conn, m)
        # (segunda revisao) o PDF que veio da resposta do faturamento fica na medicao da resposta
        da_resposta = conn.execute("SELECT 1 FROM medicao_resposta_notas WHERE documento_id=?",
                                   (documento_id,)).fetchone()
        de, pdf = medicao_id, documento_id
        if par is not None and da_resposta is None and _metade_da_digitada(conn, m, par, lida, coligada, pdf) == par["id"]:
            documento_id = _levar_a_outra_metade(conn, usuario, documento_id, medicao_id, par)
            conn.execute("UPDATE notas_fiscais SET documento_id=? WHERE documento_id=?", (documento_id, pdf))
            medicao_id, m = par["id"], medicoes.detalhe(conn, par["id"])
        # a nota nao sai antes do que se mediu: conta do periodo da medicao em que ela fica, a do par inclusive
        tempo.conferir_data_digitada(datetime.date.fromisoformat(emissao), "A data de emissão",
                                     desde=medicoes.inicio_do_periodo(m))
        antes, trocou = _soltar_a_nota_de_antes(conn, usuario, de, medicao_id, coligada, lida, documento_id)
        _conferir_numero_de_outra(conn, medicao_id, documento_id, coligada, numero, valor_centavos)
        nota_id = _upsert_nota_pdf(conn, usuario, coligada, lida, documento_id, "manual")
        conn.execute("UPDATE medicao_documentos SET numero_nf=?, leitura=json_remove(leitura, '$.emissor') WHERE id=?",
                     (str(numero), documento_id))
        auditoria.registrar(conn, usuario["id"], "nota.manual", "medicao", medicao_id, antes,
                            {"nota_id": nota_id, "documento_id": documento_id, "numero": numero, "emissao": emissao,
                             "valor_centavos": valor_centavos})
        difs = _vincular(conn, usuario, m, nota_id, lida)
        if sincronizacao_rm.juntar_pdf_ao_lancamento(conn, usuario["id"], medicao_id):      # como em `anexar_pdf`
            difs = conferencias_atuais(conn, medicao_id).get(nota_id, difs)
        else:
            sincronizacao_rm._reler_notas(conn, usuario["id"], medicao_id, menos=nota_id)
        _levar_a_metade_que_espera(conn, usuario, medicao_id)
    return {"nota_id": nota_id, "conferencia": difs, "faltam": faltam(conn, medicao_id), "trocou": trocou,
            "estado": medicoes.detalhe(conn, medicao_id)["estado"], "medicao_id": medicao_id}


def declarar_completa(conn, usuario: dict, medicao_id: int, justificativa: str) -> None:
    if not (justificativa or "").strip():
        raise ValueError("Declarar as notas completas exige justificativa")
    with db.mutacao(conn):
        m = medicoes.detalhe(conn, medicao_id)
        if m is None:
            raise ValueError("Medição não encontrada")
        if m["estado"] not in medicoes.ESTADOS_ESPELHO:
            raise ValueError(f"Medição em {m['estado']}: só espelho gerado ou enviado declara notas completas")
        alocadas = _alocadas(conn, medicao_id)
        if not alocadas:
            raise ValueError("Nenhuma nota vinculada: anexe ao menos uma nota (ou protocole sem nota, com justificativa)")
        # issue #996: declarar e' para a nota que falta; nao passa por cima do "Validar" (nem do grupo 3)
        pend = a_validar(conn, medicao_id)
        if any(x["grupo"] == 3 for x in pend):
            raise NaoSegue(" ".join(motivo_da_trava(x, m["estado"]) for x in pend if x["grupo"] == 3))
        if pend:
            raise ValueError("Valide as notas que chegaram antes de declarar as notas completas")
        datas = [n["emissao"] for n in alocadas if n["emissao"]]
        medicoes.mudar_estado(conn, usuario["id"], medicao_id, "nota_emitida",
                              f"notas declaradas completas: {justificativa.strip()}", max(datas) if datas else None)


# ------------------------------------------------------------------ avisos

DE_NOVO_CADA_PDF = "de novo o PDF de cada uma na medição dela"


def _fora_da_medicao(conn) -> list[dict]:
    """O PDF e o lancamento do RM desencontrados em medicao viva, que a sincronizacao nao junta sozinha
    (`sincronizacao_rm.juntar_pdf_ao_lancamento`): [{nota_id, numero, medicao_id, contrato_id, mensagem, de_novo}], com
    `de_novo` quando o que falta e' a pessoa anexar o PDF de novo nesta medicao. Cada mensagem diz
    onde a nota esta' e uma saida que o sistema aceita: o administrador nao desfaz o vinculo da nota em medicao encerrada,
    nem o da nota com PDF anexado na propria medicao (`sincronizacao_rm.desalocar`), e ai' quem a desliga e' o dono. A
    recebida tambem avisa: em consorcio a fatura paga a recebe com a nota da empresa ainda em dobro, e o em aberto ficaria
    errado sem ninguem saber. Nela so' o administrador anexa (docs/adr/0006), e a mensagem diz isso."""
    from app import sincronizacao_rm     # import local: sincronizacao_rm importa este modulo
    out, ditos = [], set()

    def anexe(r, depois=False):
        return "o administrador anexa" if r["estado"] == "recebida" else "se anexa" if depois else "anexe"

    def dizer(r, mensagem, de_novo=False):
        out.append({"nota_id": r["id"], "numero": r["numero_int"], "medicao_id": r["medicao_id"],
                    "contrato_id": r["contrato_id"], "mensagem": f"nota {r['numero_int']} {mensagem}", "de_novo": de_novo})

    for r in conn.execute("""
        SELECT n.*, a.medicao_id, m.contrato_id, m.estado FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
        JOIN medicoes m ON m.id=a.medicao_id
        WHERE n.confirmacao='aguardando_rm' AND n.idmov IS NULL AND n.numero_int IS NOT NULL AND n.situacao='ativa'
          AND m.estado NOT IN ('cancelada','desistida') ORDER BY n.id""").fetchall():
        no_rm = conn.execute("""
            SELECT n.id, n.valor_centavos, n.documento_id, n.coligada, n.emissao, n.centro_custo, d.numero_nf,
                   d.medicao_id AS medicao_do_pdf, m.id AS medicao_id, m.numero, m.tipo, m.estado, m.contrato_id, c.nome_curto
            FROM notas_fiscais n LEFT JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
            LEFT JOIN medicoes m ON m.id=a.medicao_id LEFT JOIN contratos c ON c.id=m.contrato_id
            LEFT JOIN medicao_documentos d ON d.id=n.documento_id
            WHERE n.coligada=? AND n.numero_int=? AND n.idmov IS NOT NULL AND n.situacao='ativa'
              AND (n.emissao=? OR n.valor_centavos=?) ORDER BY n.id""",
                             (r["coligada"], r["numero_int"], r["emissao"], r["valor_centavos"])).fetchall()
        if not no_rm:
            continue
        ditos.update(x["id"] for x in no_rm)
        x = next((x for x in no_rm if x["medicao_id"] not in (None, r["medicao_id"])), no_rm[0])
        do_pdf = sincronizacao_rm._numero_int(x["numero_nf"])
        de_outra = do_pdf is not None and do_pdf != r["numero_int"]          # o lancamento esta' com o PDF de outra nota
        outra_obra = sincronizacao_rm.digitada_de_outra_obra(conn, r, x, r["contrato_id"])
        if outra_obra:
            dizer(r, f"digitada aqui é, no RM, de {outra_obra}, por {dinheiro.format_brl(x['valor_centavos'])}: confira o número "
                  f"e o valor no PDF; se um deles está errado, {anexe(r)} de novo o PDF aqui, digitando o certo", de_novo=True)
        elif x["medicao_id"] not in (None, r["medicao_id"]):
            onde = medicoes.titulo(x) + (f" de {x['nome_curto']}" if x["contrato_id"] != r["contrato_id"] else "")
            encerrada = x["estado"] in sincronizacao_rm.ESTADOS_ENCERRADOS
            dizer(r, f"já está no RM, ligada {'ao' if x['tipo'] == 'reajuste' else 'à'} {onde}"
                  + (f", {x['estado']}" if encerrada else "") + (f", com o PDF da nota {do_pdf}" if de_outra else "")
                  + (", que já consta como recebida" if x["estado"] == "recebida" else "") + ": se é desta medição, "
                  + ("a correção de cadastro do dono a desliga de lá" + (f", e depois {anexe(r, True)} {DE_NOVO_CADA_PDF}" if de_outra else "")
                     if encerrada or x["medicao_do_pdf"] == x["medicao_id"]
                     else "o administrador desfaz o vínculo lá, e a outra continua recebida" if x["estado"] == "recebida"
                     else "anexe lá a nota certa, e o administrador desfaz o vínculo" if x["estado"] == "nota_emitida"
                     else "o administrador desfaz o vínculo lá"))
        elif len({y["id"] for y in no_rm}) > 1:
            dizer(r, f"está em {len({y['id'] for y in no_rm})} lançamentos no RM: o faturamento cancela lá o repetido")
        elif de_outra:
            dizer(r, f"já está no RM, mas com o PDF da nota {do_pdf}: {anexe(r)} {DE_NOVO_CADA_PDF}", de_novo=True)
        elif None in (x["documento_id"], x["medicao_id"]) and x["valor_centavos"] != r["valor_centavos"]:
            digitada = r["leitura"] == "manual"
            dizer(r, f"está no RM por {dinheiro.format_brl(x['valor_centavos'])}, e "
                     + ("foi digitada aqui por " if digitada else "o PDF diz ") + dinheiro.format_brl(r["valor_centavos"])
                     + f": confira o valor no RM; se o de lá está certo, {anexe(r)} de novo o PDF aqui"
                     + (", digitando esse valor" if digitada else ""), de_novo=True)
        elif x["medicao_id"] is None:
            dizer(r, "já está no RM, sem medição: confira na Conferência com o RM")
    # o lancamento que recebeu um PDF pelo numero e teve o numero trocado no RM depois, sem outro PDF a espera dele
    for r in conn.execute("""
        SELECT n.id, n.numero_int, d.numero_nf, a.medicao_id, m.contrato_id, m.estado FROM notas_fiscais n
        JOIN medicao_documentos d ON d.id=n.documento_id
        JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL JOIN medicoes m ON m.id=a.medicao_id
        WHERE n.idmov IS NOT NULL AND n.numero_int IS NOT NULL AND n.situacao='ativa'
          AND m.estado NOT IN ('cancelada','desistida') ORDER BY n.id""").fetchall():
        do_pdf = sincronizacao_rm._numero_int(r["numero_nf"])
        if r["id"] in ditos or do_pdf in (None, r["numero_int"]):
            continue
        aqui = {sincronizacao_rm._numero_int(d[0]) for d in conn.execute(
            "SELECT numero_nf FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'", (r["medicao_id"],))}
        dizer(r, f"do RM está com o PDF da nota {do_pdf}: "
              + (f"{anexe(r)} {DE_NOVO_CADA_PDF}" if r["numero_int"] in aqui
                 # o numero pode estar certo: a nota reemitida cujo lancamento o faturamento so' renumerou
                 else f"confira o número no RM; se ele está certo e a nota é desta medição, {anexe(r)} aqui o PDF da nota "
                      f"{r['numero_int']}; se ela é de outra medição, a correção de cadastro do dono a desliga desta, e "
                      f"depois {anexe(r, True)} {DE_NOVO_CADA_PDF}"), de_novo=True)
    return out


def pede_o_pdf_de_novo(conn, medicao_id: int) -> bool:
    """O aviso desta medicao pede o PDF de novo: a tela mostra a area de envio, mesmo com o passo Notas feito."""
    return any(x["de_novo"] and x["medicao_id"] == medicao_id for x in _fora_da_medicao(conn))


def avisos(conn, hoje: datetime.date | None = None) -> list[dict]:
    """Os avisos de nota (spec §11 e revisao adversarial): nota divergente do espelho (grau `divergente`, sem
    justificativa), nota maior que a medicao (#562), notas pagas que nao cobrem a medicao (depois da #714), nota
    protocolada ausente do RM ha' 5 dias, e nota cancelada no RM em medicao ainda aberta."""
    hoje = hoje or tempo.hoje_local()
    out = []
    for r in conn.execute("""
        SELECT n.id AS nota_id, n.numero_int AS numero, n.conferencia, n.validada_em, a.medicao_id, m.contrato_id
        FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
        JOIN medicoes m ON m.id=a.medicao_id LEFT JOIN medicao_documentos d ON d.id=n.documento_id
        WHERE n.conferencia IS NOT NULL AND n.conferencia <> '[]' AND (n.justificativa IS NULL OR n.justificativa='')
          AND (d.id IS NULL OR d.medicao_id=a.medicao_id)      -- a conferencia e' a da medicao do PDF (`_alocadas`)
          AND m.estado NOT IN ('cancelada','desistida','recebida')"""):
        difs = json.loads(r["conferencia"])
        if r["validada_em"]:
            # #996: a validada so' volta ao aviso quando caiu no grupo 3 depois (espelho novo), com a conferencia de agora
            volta = next((x for x in a_validar(conn, r["medicao_id"]) if x["nota_id"] == r["nota_id"]), None)
            if volta is None:
                continue
            difs = volta["diferencas"]
        if not divergente(difs):
            continue
        out.append({"tipo": "nota_divergente", "nota_id": r["nota_id"], "numero": r["numero"], "medicao_id": r["medicao_id"],
                    "contrato_id": r["contrato_id"], "dias": None,
                    "mensagem": f"nota {r['numero']} diverge {'da medição' if any(d.get('sem_espelho') for d in difs) else 'do espelho'}: "
                                + ", ".join(NOME_CAMPO.get(d["campo"], d["campo"]) for d in difs
                                            if d.get("grau") == "divergente")})
    # issue #562: nota alocada com valor maior que a medicao (nota de outra medicao?), na medicao ainda aberta
    for r in conn.execute("""
        SELECT DISTINCT a.medicao_id, m.contrato_id FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id
        JOIN medicoes m ON m.id=a.medicao_id
        WHERE a.desfeita_em IS NULL AND n.situacao='ativa'
          AND m.estado NOT IN ('cancelada','desistida','recebida')
        ORDER BY a.medicao_id"""):  # o valor (par, issue #609) e' decidido por acima_da_medicao
        for x in acima_da_medicao(conn, r["medicao_id"]):
            out.append({"tipo": "nota_acima_da_medicao", "nota_id": x["nota_id"], "numero": x["numero"],
                        "medicao_id": r["medicao_id"], "contrato_id": r["contrato_id"], "dias": None,
                        "mensagem": f"nota {x['numero']} de {dinheiro.format_brl(x['alocado_centavos'])} é maior que "
                                    f"a medição ({dinheiro.format_brl(x['medicao_centavos'])})"})
    # depois da issue #714 (docs/adr/0006): o par do aviso acima. As notas ligadas estao pagas no RM e nao cobrem o
    # valor da medicao; ela nao vira recebida sozinha e, sem o aviso, ficava protocolada sem ninguem saber por que
    from app import fechamento, sincronizacao_rm     # import local: os dois importam este modulo
    # Issue #947: os dois avisos abaixo leem a base da escolha da cota em consorcio (`sincronizacao_rm.notas_da_medicao`).
    # Num retrato so' ela e' calculada uma vez para os dois; cada um sozinho calculava a sua. So' leitura aqui dentro.
    with fechamento.base_da_cota_na_leitura(conn):
        pagas = sincronizacao_rm.pagas_sem_cobrir(conn)
        recebidas = sincronizacao_rm.recebidas_a_mao_sem_cobrir(conn)
    for x in pagas:
        out.append({"tipo": "notas_pagas_nao_cobrem", "nota_id": None, "numero": None, "medicao_id": x["medicao_id"],
                    "contrato_id": x["contrato_id"], "dias": None,
                    "mensagem": f"notas pagas somam {dinheiro.format_brl(x['notas_centavos'])} e não cobrem a medição "
                                f"({dinheiro.format_brl(x['valor_centavos'])})"})
    # a data que nao fecha segura so' a medicao dela na leitura do RM; sem o aviso, ela ficava em aberto sem motivo a' vista
    for x in sincronizacao_rm.pagas_antes_da_nota(conn):
        paga, emissao = (datetime.date.fromisoformat(x[k][:10]).strftime("%d/%m/%Y") for k in ("paga_em", "emissao"))
        out.append({"tipo": "pagamento_antes_da_nota", "nota_id": None, "numero": None, "medicao_id": x["medicao_id"],
                    "contrato_id": x["contrato_id"], "dias": None,
                    "mensagem": f"o RM diz que a nota foi paga em {paga}, antes da emissão dela ({emissao}): confira a "
                                "data no RM; se estiver certa, o administrador registra o recebimento à mão, com data "
                                "a partir da emissão"})
    # decisao de 17/11/2026 (docs/adr/0006): a recebida a' mao com nota ligada que nao cobre o valor dela nao recebe
    # a nota que falta sozinha; avisa na medicao, onde o administrador anexa o PDF da outra nota
    for x in recebidas:
        out.append({"tipo": "recebida_notas_nao_cobrem", "nota_id": None, "numero": None, "medicao_id": x["medicao_id"],
                    "contrato_id": x["contrato_id"], "dias": None,
                    "mensagem": f"recebida à mão com notas de {dinheiro.format_brl(x['notas_centavos'])}, que não cobrem "
                                f"a medição ({dinheiro.format_brl(x['valor_centavos'])}): a nota que falta não liga sozinha"})
    fora = _fora_da_medicao(conn)
    out += [{"tipo": "nota_fora_da_medicao", "dias": None, **{k: v for k, v in x.items() if k != "de_novo"}} for x in fora]
    # issue #914 (segunda revisao): este aviso e' da NOTA, nao o tempo parado da medicao, e conta do ULTIMO envio: na
    # reapresentacao a nota pode ter sido trocada, e a nova so' foi ao orgao no ultimo protocolo
    for r in conn.execute("""
        SELECT n.id AS nota_id, n.numero_int AS numero, a.medicao_id, m.contrato_id,
               (SELECT MAX(p.data) FROM medicao_protocolos p WHERE p.medicao_id=m.id AND p.etapa='nota' AND p.desfeita_em IS NULL) AS protocolado_em
        FROM notas_fiscais n JOIN nf_alocacoes a ON a.nota_id=n.id AND a.desfeita_em IS NULL
        JOIN medicoes m ON m.id=a.medicao_id
        WHERE n.confirmacao='aguardando_rm' AND m.estado='protocolada'"""):
        if not r["protocolado_em"] or any(x["nota_id"] == r["nota_id"] for x in fora):
            continue
        dias = (hoje - datetime.date.fromisoformat(r["protocolado_em"])).days
        if dias >= DIAS_AUSENTE_RM:
            out.append({"tipo": "nota_ausente_rm", "nota_id": r["nota_id"], "numero": r["numero"],
                        "medicao_id": r["medicao_id"], "contrato_id": r["contrato_id"], "dias": dias,
                        "mensagem": f"nota {r['numero']} protocolada há {texto.dias(dias)} e ainda não apareceu no RM"})
    for r in conn.execute("""
        SELECT DISTINCT a.medicao_id, m.contrato_id, n.numero_int AS numero, n.id AS nota_id, a.motivo_desfazer
        FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id JOIN medicoes m ON m.id=a.medicao_id
        WHERE a.desfeita_em IS NOT NULL AND a.motivo_desfazer IN (?, ?)
          AND m.estado NOT IN ('cancelada','desistida','recebida')
          AND NOT EXISTS (SELECT 1 FROM nf_alocacoes b WHERE b.medicao_id=m.id AND b.desfeita_em IS NULL
                          AND b.criado_em >= a.desfeita_em)""", (MOTIVO_CANCELADA_RM, MOTIVO_EXCLUIDA_RM)):
        # issue #755: a nota que o RM deixou de devolver pede a mesma acao da cancelada (mesmo tipo de aviso)
        como = "excluída" if r["motivo_desfazer"] == MOTIVO_EXCLUIDA_RM else "cancelada"
        out.append({"tipo": "nota_cancelada_rm", "nota_id": r["nota_id"], "numero": r["numero"], "medicao_id": r["medicao_id"],
                    "contrato_id": r["contrato_id"], "dias": None,
                    "mensagem": f"nota {r['numero']} foi {como} no RM e nenhuma nota nova foi vinculada"})
    return out


# ------------------------------------------------------------------ bloco 6: aba Notas da obra

def _situacao(n: dict) -> str:
    difs = json.loads(n["conferencia"] or "[]")
    if divergente(difs):
        if n.get("validada_em"):        # issue #996: confirmada no "Validar"
            return "validada"
        return "justificada" if (n.get("justificativa") or "").strip() else "divergente"
    return {"aguardando_rm": "aguardando_rm", "divergente": "divergente_rm"}.get(n.get("confirmacao"), "conferida")


def _divergencias(n: dict) -> list[dict]:
    """So' os campos que divergem do espelho (G3-11), com o esperado (espelho) e o lido (nota); o
    arredondamento de 1 centavo num tributo nao entra."""
    return [{"campo": d["campo"], "esperado": d["espelho"], "lido": d["nota"]}
            for d in json.loads(n["conferencia"] or "[]") if d.get("grau") == "divergente"]


def do_contrato(conn, contrato_id: int) -> list[dict]:
    """Uma linha por medicao do contrato: as saidas esperadas do espelho com a nota que atende cada uma,
    as notas alocadas (com a situacao da conferencia) e os documentos de nota anexados."""
    out = []
    for m in conn.execute("SELECT * FROM medicoes WHERE contrato_id=? AND estado NOT IN ('cancelada','desistida') "
                          "ORDER BY numero DESC, tipo", (contrato_id,)):
        notas = {n["id"]: {"id": n["id"], "numero": n["numero_int"], "emissao": n["emissao"],
                           "valor_centavos": n["valor_centavos"], "situacao": _situacao(n),
                           "divergencias": _divergencias(n)}
                 for n in _alocadas(conn, m["id"])}
        docs = [dict(r) for r in conn.execute(
            "SELECT id, tipo_doc, nome, numero_nf FROM medicao_documentos WHERE medicao_id=? "
            "AND tipo_doc IN ('nfs','nf','fatura') ORDER BY id", (m["id"],))]
        out.append({"medicao_id": m["id"], "titulo": medicoes.titulo(m), "competencia": m["competencia"],
                    "estado": m["estado"], "valor_centavos": m["valor_protocolado_centavos"],
                    "saidas": [{"chave": s["chave"], "municipio": s["municipio"], "valor_centavos": s["valor"],
                                "nota": notas.get(s["nota_id"])} for s in esperadas(conn, m["id"])],
                    "notas": list(notas.values()), "documentos": docs})
    return out

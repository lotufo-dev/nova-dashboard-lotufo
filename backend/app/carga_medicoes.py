"""Carga do historico de medicoes por CSV (spec 2026-10-20 §2.4, opcao A; issues #258 e #259).

ENSAIO (`ensaiar`): le o CSV de uma obra, confere linha a linha contra o banco e devolve o relatorio, sem gravar.
GRAVAR (`gravar`): com o ensaio conferido, numa transacao so' por obra, cria as medicoes `nova` e corrige as
que ja' existem sem sobrescrever nada (issue #260): aprovado diferente vira evento novo de atesto com a fonte (o
vigente e' o ultimo), duplicata (coluna `cancelar`) e' cancelada com motivo e competencia errada (coluna
`corrige competência`) e' corrigida com a auditoria. O pedido de medicao existente nunca muda: foi congelado no
protocolo. A chave e' (obra, numero, tipo) e, para reajuste, inclui a competencia (migracao 124).

Categorias por linha: `nova` (nao existe medicao com a chave), `igual` (competencia, pedido e aprovado iguais
aos do banco), `valor diferente` (pedido ou aprovado diferem do banco), `incompleta` (o CSV deixa vazio um valor
que o banco tem), `conflito` (execucao ou projeto de mesmo numero com outra competencia, no banco ou no CSV, ou
medicao cancelada/desistida no banco), `cancelamento` (duplicata a cancelar) e `correção` (competencia errada no
banco, com `corrige competência`). Linha que nao se le vira `erro`, com o numero da linha do arquivo.
"""

import csv
import datetime
import io
import re
import unicodedata
from pathlib import Path

from app import auditoria, contratos, db, dinheiro, tempo
from app.cadastro_arquivos import slug

TIPOS = ("execucao", "projeto", "reajuste")
ROTULOS = {"execucao": "execução", "projeto": "projeto", "reajuste": "reajuste"}
CATEGORIAS = ("nova", "igual", "valor diferente", "incompleta", "cancelamento", "correção", "conflito", "erro")
# Estados em que a medicao saiu do ciclo: o CSV nao pode dar como "igual" o que o banco encerrou
ESTADOS_TERMINAIS = ("cancelada", "desistida")

# Cabecalho normalizado (sem acento, minusculas, "nº" vira "no") -> campo
COLUNAS = {
    "no": "numero",
    "no do orgao": "numero_orgao",
    "tipo": "tipo",
    "competencia": "competencia",
    "periodo": "periodo",
    "valor pedido": "valor_pedido",
    "valor aprovado": "valor_aprovado",
    "data da aprovacao": "data_aprovacao",
    "meio": "meio",
    "no do processo no orgao": "processo_orgao",
    "data do protocolo da nota": "data_protocolo_nota",
    # docs/adr/0006 ("A carga cria no estado que a linha prova"): colunas opcionais
    "data do envio": "data_envio",                      # o envio da planilha/carta ao orgao (em analise)
    "data do recebimento": "data_recebimento",          # o pagamento que o documento da fonte prova
    "nf": "nf",
    "fonte": "fonte",
    "cancelar": "cancelar",
    "corrige competencia": "corrige_competencia",
}
OBRIGATORIAS = ("numero", "tipo", "competencia", "valor_pedido", "valor_aprovado")
ROTULO_COLUNA = {"numero": "nº", "tipo": "tipo", "competencia": "competência", "valor_pedido": "valor pedido",
                 "valor_aprovado": "valor aprovado"}


# Meio da aprovacao no CSV (normalizado) -> `medicao_atestos.meio` (042). Meio desconhecido e' erro da linha:
# nunca adivinhar. "protocolo fisico" e' o carimbo no oficio entregue no balcao.
MEIOS = {"e-mail": "email", "email": "email", "smo": "smo", "oficio": "oficio", "carimbo": "carimbo",
         "protocolo fisico": "carimbo", "ci": "ci", "outro": "outro"}


class CsvInvalido(ValueError):
    """O arquivo inteiro nao se le (cabecalho, codificacao, obra): nada a relatar por linha."""


class CargaRecusada(ValueError):
    """O ensaio tem linha com erro ou conflito: nada e' gravado ate' o CSV ser corrigido."""


def _normalizar(texto: str) -> str:
    # "n°" (grau, comum no Excel) vale "nº"; o ponto de "nº." cai
    texto = texto.replace("°", "º").replace("º.", "º")
    ascii_ = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"\s+", " ", ascii_.strip().lower())


def _competencia(texto: str) -> str:
    """'2025-04' ou '04/2025' -> '2025-04'."""
    m = re.fullmatch(r"([0-9]{4})-([0-9]{2})", texto) or re.fullmatch(r"([0-9]{2})/([0-9]{4})", texto)
    if not m:
        raise ValueError(f"competência inválida: {texto!r} (use AAAA-MM ou MM/AAAA)")
    ano, mes = (m.group(1), m.group(2)) if "-" in texto else (m.group(2), m.group(1))
    if not 1 <= int(mes) <= 12:
        raise ValueError(f"competência inválida: {texto!r} (mês fora de 01 a 12)")
    return f"{ano}-{mes}"


def _data(texto: str, campo: str) -> str | None:
    if not texto:
        return None
    for formato in ("%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.datetime.strptime(texto, formato).date().isoformat()
        except ValueError:
            pass
    raise ValueError(f"{campo} inválida: {texto!r} (use DD/MM/AAAA)")


def _valor(texto: str, campo: str, tipo: str = "execucao") -> int | None:
    """Issue #589: so' o pedido do reajuste aceita valor negativo, como na tela (`medicoes.definir_valor`)."""
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    if not texto:
        return None
    try:
        valor = dinheiro.parse_brl_com_sinal(texto)
    except ValueError as e:
        raise ValueError(f"{campo}: {texto!r}: {e}") from None
    try:
        medicoes.conferir_sinal(tipo, valor)
    except ValueError as e:
        raise ValueError(f"{campo}: {e}") from None
    if campo == "valor aprovado" and valor < 0:
        raise ValueError(f"{campo}: O aprovado não aceita valor negativo")
    return valor


def _ler_texto(caminho: Path) -> str:
    try:
        bruto = caminho.read_bytes()
    except OSError:
        raise CsvInvalido(f"não foi possível ler o arquivo {caminho.name} (sem permissão ou removido)") from None
    if b"\x00" in bruto:
        raise CsvInvalido("o arquivo tem byte nulo: não é um CSV de texto (salve como CSV no Excel)")
    try:
        return bruto.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:
        return bruto.decode("cp1252")  # CSV salvo pelo Excel em pt-BR
    except UnicodeDecodeError:
        raise CsvInvalido("codificação não reconhecida: salve o CSV em UTF-8") from None


def ler_csv(caminho: Path) -> list[tuple[int, dict]]:
    """Linhas do CSV como (numero da linha no arquivo, {campo: texto}). Separador `;` (Excel pt-BR) ou `,`."""
    texto = _ler_texto(caminho)
    primeira = (texto.splitlines() or [""])[0]   # \r sozinho tambem (CSV do Excel do Mac)
    leitor = csv.reader(io.StringIO(texto, newline=""), delimiter=";" if ";" in primeira else ",",
                        strict=True)   # aspas nao fechadas recusam o arquivo, nunca viram linha "igual"
    posicao = {"inicio": 1}
    try:
        return _linhas(leitor, posicao)
    except csv.Error:
        # A mensagem do modulo csv e' em ingles: so' a linha e a causa provavel. Com aspa sem fechar o leitor
        # vai ate' o fim do arquivo, entao `line_num` seria a ultima linha; cita onde o registro comecou
        raise CsvInvalido(f"o arquivo não se lê como CSV (linha {posicao['inicio']}): aspas sem fechar ou "
                          "caractere inválido") from None


def _linhas(leitor, posicao: dict) -> list[tuple[int, dict]]:
    try:
        cabecalho = next(leitor)
    except StopIteration:
        raise CsvInvalido("arquivo vazio") from None
    campos = []
    for coluna in cabecalho:
        nome = _normalizar(coluna)
        if nome not in COLUNAS:
            raise CsvInvalido(f"coluna desconhecida no cabeçalho: {coluna!r}")
        if COLUNAS[nome] in campos:
            raise CsvInvalido(f"coluna repetida no cabeçalho: {coluna!r}")
        campos.append(COLUNAS[nome])
    faltam = [c for c in OBRIGATORIAS if c not in campos]
    if faltam:
        raise CsvInvalido(f"faltam colunas no cabeçalho: {', '.join(ROTULO_COLUNA[c] for c in faltam)}")
    linhas, inicio = [], leitor.line_num + 1
    posicao["inicio"] = inicio
    for celulas in leitor:
        n_linha, inicio = inicio, leitor.line_num + 1      # a linha onde o registro COMECA (celula com quebra)
        posicao["inicio"] = inicio                         # onde o PROXIMO comeca, se ele nao se ler
        if not any(c.strip() for c in celulas):
            continue
        dados = {campo: celulas[i].strip() for i, campo in enumerate(campos) if i < len(celulas)}
        if len(celulas) != len(campos):
            # Valor com virgula sem aspas num CSV separado por virgula desloca as colunas: nunca adivinhar
            dados["_erro"] = f"a linha tem {len(celulas)} colunas e o cabeçalho tem {len(campos)}"
        linhas.append((n_linha, dados))
    return linhas


def _interpretar(bruto: dict, janela: tuple[str, str] | None) -> dict:
    """Valida e converte uma linha. ValueError com a mensagem do primeiro problema."""
    if bruto.get("_erro"):
        raise ValueError(bruto["_erro"])
    numero = bruto.get("numero", "")
    # ate' 9 digitos: numero maior nao e' medicao e estouraria o inteiro do SQLite
    if not re.fullmatch(r"[0-9]{1,9}", numero) or int(numero) < 1:
        raise ValueError(f"nº inválido: {numero!r}")
    tipo = _normalizar(bruto.get("tipo", ""))
    if tipo not in TIPOS:
        raise ValueError(f"tipo desconhecido: {bruto.get('tipo', '')!r} (use {', '.join(ROTULOS.values())})")
    competencia = _competencia(bruto.get("competencia", ""))
    if janela and not janela[0] <= competencia <= janela[1]:
        raise ValueError(f"competência {competencia} fora do contrato ({janela[0]} a {janela[1]})")
    numero_orgao = bruto.get("numero_orgao", "")
    if numero_orgao and (not re.fullmatch(r"[0-9]{1,9}", numero_orgao) or int(numero_orgao) < 1):
        raise ValueError(f"nº do órgão inválido: {numero_orgao!r}")
    cancelar = bruto.get("cancelar", "")
    if cancelar and (not re.fullmatch(r"[0-9]{1,9}", cancelar) or int(cancelar) < 1):
        raise ValueError(f"cancelar: {cancelar!r} não é o nº da medição que substitui esta")
    if cancelar and int(cancelar) == int(numero):
        raise ValueError("cancelar: a medição não substitui a si mesma")
    corrige = _normalizar(bruto.get("corrige_competencia", ""))
    if corrige not in ("", "sim", "nao"):
        raise ValueError(f"corrige competência: {bruto.get('corrige_competencia')!r} (use sim ou deixe vazio)")
    meio = bruto.get("meio", "")
    if meio and _normalizar(meio) not in MEIOS:
        raise ValueError(f"meio desconhecido: {meio!r} (use e-mail, SMO, ofício, carimbo, CI ou outro)")
    data_envio = _data(bruto.get("data_envio", ""), "data do envio")
    data_recebimento = _data(bruto.get("data_recebimento", ""), "data do recebimento")
    data_aprovacao = _data(bruto.get("data_aprovacao", ""), "data da aprovação")
    data_protocolo_nota = _data(bruto.get("data_protocolo_nota", ""), "data do protocolo da nota")
    for rotulo, dia in (("data do envio", data_envio), ("data do recebimento", data_recebimento),
                        ("data da aprovação", data_aprovacao), ("data do protocolo da nota", data_protocolo_nota)):
        if dia is not None:
            tempo.conferir_data_digitada(datetime.date.fromisoformat(dia), rotulo)
    return {"numero": int(numero), "tipo": tipo, "competencia": competencia,
            "data_envio": data_envio, "data_recebimento": data_recebimento,
            "numero_orgao": int(numero_orgao) if numero_orgao else None,
            "periodo": _periodo(bruto.get("periodo", "")),
            "valor_pedido": _valor(bruto.get("valor_pedido", ""), "valor pedido", tipo),
            "valor_aprovado": _valor(bruto.get("valor_aprovado", ""), "valor aprovado", tipo),
            "data_aprovacao": data_aprovacao,
            "meio": MEIOS[_normalizar(meio)] if meio else None,
            "processo_orgao": bruto.get("processo_orgao") or None,
            "data_protocolo_nota": data_protocolo_nota,
            "nfs": _nfs(bruto.get("nf", "")),
            "fonte": bruto.get("fonte") or None,
            "cancelar": int(cancelar) if cancelar else None,
            "corrige_competencia": corrige == "sim"}


def _nfs(texto: str) -> list[str]:
    """'101' ou '101/102' (medicao faturada em mais de uma nota, padrao MT-388) -> ['101', '102']."""
    nfs = [n.strip() for n in re.split(r"[/,+]", texto) if n.strip()]
    for n in nfs:
        if not re.fullmatch(r"[0-9A-Za-z.-]{1,20}", n):
            raise ValueError(f"NF inválida: {n!r} (use o número da nota; várias separadas por /)")
    return nfs


def _periodo(texto: str) -> tuple[str, str] | None:
    """'10/03/2025 a 30/04/2025' -> ('2025-03-10', '2025-04-30'). Vazio: sem periodo."""
    if not texto:
        return None
    partes = re.split(r"\s+a\s+", texto.strip())
    if len(partes) != 2:
        raise ValueError(f"período inválido: {texto!r} (use DD/MM/AAAA a DD/MM/AAAA)")
    ini, fim = _data(partes[0], "data de início do período"), _data(partes[1], "data de fim do período")
    if ini > fim:
        raise ValueError(f"período invertido: {texto!r}")
    for dia, rotulo in ((ini, "o início do período"), (fim, "o fim do período")):
        tempo.conferir_data_digitada(datetime.date.fromisoformat(dia), rotulo, futura=True)
    return ini, fim


def contrato_da_obra(conn, obra: str):
    """O contrato cujo slug do nome curto e' `obra` (o mesmo nome do arquivo `contratos/<obra>.yaml`)."""
    achados = [c for c in conn.execute(
        "SELECT id, nome_curto, vigencia_inicio, vigencia_fim FROM contratos WHERE nome_curto IS NOT NULL")
        if slug(c["nome_curto"]) == obra]
    if len(achados) != 1:
        raise CsvInvalido(f"obra {obra!r} não encontrada no banco" if not achados
                          else f"obra {obra!r} corresponde a mais de um contrato")
    return achados[0]


def _janela(conn, contrato) -> tuple[str, str] | None:
    """Competencias aceitas: do mes do inicio ao mes do fim da vigencia, com os aditivos de prazo assinados.
    Sem as duas datas, nao confere."""
    ini, fim = contrato["vigencia_inicio"], contratos.vigente(conn, contrato["id"])["vigencia_fim_vigente"]
    return (ini[:7], fim[:7]) if ini and fim else None


def _chave(numero, tipo, competencia):
    return numero, tipo, competencia if tipo == "reajuste" else None


# A linha `nova` com data de antes do periodo da medicao (o ano velho digitado): a da nota e a do pagamento contam prazo e
# nao se desfazem, e a linha e' recusada; a da planilha/carta e a do boletim se refazem, e o ensaio so' avisa, como a tela.
# A medicao que ja' existe so' recebe da carga a data da aprovacao, com o aprovado novo: das outras a linha nao reclama
RECUSA_ANTES_DO_PERIODO = (("data do protocolo da nota", "data_protocolo_nota"), ("data do recebimento", "data_recebimento"))
AVISO_ANTES_DO_PERIODO = (("data do envio", "data_envio"), ("data da aprovação", "data_aprovacao"))


def _antes_do_periodo(d: dict, datas, inicio: str | None = None) -> list[str]:
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    m = {"competencia": d["competencia"], "periodo_inicio": d["periodo"][0] if d["periodo"] else inicio}
    return [a for rotulo, campo in datas if (a := medicoes.aviso_antes_do_periodo(m, d[campo], rotulo))]


def ensaiar(conn, caminho: Path, obra: str | None = None) -> dict:
    """Relatorio do ensaio. `obra` padrao: o nome do arquivo sem extensao. So' le o banco."""
    obra = obra or caminho.stem
    contrato = contrato_da_obra(conn, obra)
    janela = _janela(conn, contrato)
    existentes = {_chave(m["numero"], m["tipo"], m["competencia"]): m for m in conn.execute(
        "SELECT id, contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, valor_atestado_centavos, "
        "planilha_enviada_em, nota_emitida_em, nf_emitida_em, congelada, periodo_inicio FROM medicoes WHERE contrato_id=?", (contrato["id"],))}
    lidas = []
    for n_linha, bruto in ler_csv(caminho):
        tipo_csv = bruto.get("tipo", "")
        item = {"linha": n_linha, "numero": bruto.get("numero", ""),
                "tipo": ROTULOS.get(_normalizar(tipo_csv), tipo_csv)}
        try:
            lidas.append((item, _interpretar(bruto, janela)))
        except ValueError as e:
            lidas.append(({**item, "categoria": "erro", "detalhe": str(e)}, None))
    # Execucao e projeto nao podem repetir o numero em outra competencia. Reajustes podem.
    grupos = {}
    for item, d in lidas:
        if d is not None:
            grupos.setdefault(_chave(d["numero"], d["tipo"], d["competencia"]), []).append((item["linha"], d["competencia"]))
    linhas, vistas = [], {}
    for item, d in lidas:
        if d is None:
            linhas.append(item)
            continue
        rotulo_tipo = ROTULOS[d["tipo"]]
        item = {**item, "numero": d["numero"], "tipo": rotulo_tipo, "competencia": d["competencia"]}
        chave = _chave(d["numero"], d["tipo"], d["competencia"])
        grupo = grupos[chave]
        if len({comp for _, comp in grupo}) > 1:
            outras = ", ".join(f"linha {n} {comp}" for n, comp in grupo if comp != d["competencia"])
            linhas.append({**item, "categoria": "conflito",
                           "detalhe": f"o mesmo nº tem outra competência no CSV ({outras})"})
            continue
        if chave in vistas:
            linhas.append({**item, "categoria": "erro",
                           "detalhe": f"nº {d['numero']} {rotulo_tipo} repetido (já na linha {vistas[chave]})"})
            continue
        vistas[chave] = item["linha"]
        m = existentes.get(chave)
        if d["cancelar"] is not None:
            linhas.append(_classificar_cancelamento(item, d, m, existentes, grupos))
            continue
        if d["tipo"] == "reajuste" and d["corrige_competencia"]:
            # O CSV informa só o destino. A origem precisa ser única e não pode ter outra linha no arquivo.
            origens = [k for k in existentes if k[:2] == chave[:2]]
            # Um destino idêntico já foi aplicado. Com vários meses, nunca use a marca para alterar valores.
            repetida = (m is not None and d["valor_pedido"] == m["valor_protocolado_centavos"]
                        and d["valor_aprovado"] == m["valor_atestado_centavos"])
            if not repetida and (len(origens) != 1 or (m is None and any(
                    k != chave and k[:2] == chave[:2] for k in grupos))):
                linhas.append({**item, "categoria": "conflito",
                               "detalhe": "não há um único reajuste de origem para corrigir a competência"})
                continue
            if m is None:
                m = existentes[origens[0]]
        if m is None and d["valor_pedido"] is None:
            # Medicao historica nasce protocolada e congelada: sem o pedido ela ficaria congelada sem valor, e o
            # primeiro preenchimento depois nao passaria pelo documento (gate Sol da #259)
            linhas.append({**item, "categoria": "erro", "detalhe": "medição nova sem valor pedido"})
        elif m is None and d["data_recebimento"] and not d["fonte"]:
            linhas.append({**item, "categoria": "erro",
                           "detalhe": "recebimento sem fonte: diga na coluna fonte o documento que prova o pagamento"})
        elif m is None and (erro := _antes_do_periodo(d, RECUSA_ANTES_DO_PERIODO)):
            linhas.append({**item, "categoria": "erro", "detalhe": erro[0]})
        elif m is None:
            # docs/adr/0006: a medicao nova nasce no estado que as colunas da linha provam (`etapa_da_linha`)
            etapa = etapa_da_linha(d)
            nova = {**item, "categoria": "nova", "detalhe": "", "dados": d, "etapa": etapa,
                    "lido": _lido(d)}
            if etapa == "boletim_recebido" and d["valor_aprovado"] == 0:
                nova["entra_como"] = "aprovada com R$ 0,00 (encerra se não houver valor no par)"
            elif etapa != "protocolada":
                nova["entra_como"] = ROTULO_ETAPA[etapa] + (
                    " (sem a data do envio)" if etapa == "em_analise" and not d["data_envio"] else "")
            if avisos := _antes_do_periodo(d, AVISO_ANTES_DO_PERIODO):
                nova["avisos"] = avisos
            linhas.append(nova)
        elif m["estado"] in ESTADOS_TERMINAIS:
            linhas.append({**item, "categoria": "conflito", "detalhe": f"no banco a medição está {m['estado']}"})
        elif m["competencia"] != d["competencia"] and not d["corrige_competencia"]:
            linhas.append({**item, "categoria": "conflito",
                           "detalhe": f"banco tem competência {m['competencia']} (se o banco está errado, marque "
                                      "\"corrige competência\" com sim)"})
        else:
            difs, vazios = [], []
            for rotulo, campo, col in (("pedido", "valor_pedido", "valor_protocolado_centavos"),
                                       ("aprovado", "valor_aprovado", "valor_atestado_centavos")):
                if d[campo] is None and m[col] is not None:
                    # Celula vazia = o CSV nao informa (nao e' zero), e por isso nunca da a linha como igual
                    vazios.append(f"{rotulo} vazio no CSV, banco {_fmt(m[col])}")
                elif d[campo] != m[col]:
                    difs.append(f"{rotulo}: banco {_fmt(m[col])}, CSV {_fmt(d[campo])}")
            # Um valor diferente e o outro vazio: "valor diferente", com a celula vazia no detalhe
            categoria = "valor diferente" if difs else "incompleta" if vazios else "igual"
            if m["competencia"] != d["competencia"]:
                categoria, difs = "correção", [f"competência: banco {m['competencia']}, CSV {d['competencia']}", *difs]
            linhas.append({**item, "categoria": categoria, "detalhe": "; ".join(difs + vazios),
                           "dados": d, "medicao_id": m["id"]})
            if d["valor_aprovado"] not in (None, m["valor_atestado_centavos"]) and (
                    avisos := _antes_do_periodo(d, AVISO_ANTES_DO_PERIODO[1:], m["periodo_inicio"])):
                linhas[-1]["avisos"] = avisos
    _conferir_correcoes(conn, linhas, existentes)
    _avisar_nfs(conn, contrato["id"], linhas)
    totais = {c: sum(1 for li in linhas if li["categoria"] == c) for c in CATEGORIAS}
    avisos_nf = {k: sum(1 for li in linhas if li.get("aviso_nf") == k) for k in ("janela", "nao_encontrada", "nao_liga")}
    return {"obra": obra, "contrato": contrato["nome_curto"], "contrato_id": contrato["id"], "linhas": linhas,
            "totais": totais, "avisos_nf": avisos_nf}


def _lido(d: dict) -> str:
    """O que a linha nova traz, como a gravacao vai gravar: quem confere o ensaio compara com o documento."""
    br = lambda dia: datetime.date.fromisoformat(dia).strftime("%d/%m/%Y")
    aprovado = None if d["valor_aprovado"] is None else dinheiro.format_brl(d["valor_aprovado"]) + (
        f" em {br(d['data_aprovacao'])}" if d["data_aprovacao"] else "")
    periodo = f"{br(d['periodo'][0])} a {br(d['periodo'][1])}" if d["periodo"] else None
    return "; ".join(f"{rotulo} {valor}" for rotulo, valor in (
        ("pedido", dinheiro.format_brl(d["valor_pedido"])), ("aprovado", aprovado), ("período", periodo),
        ("envio em", d["data_envio"] and br(d["data_envio"])),
        ("protocolo da nota em", d["data_protocolo_nota"] and br(d["data_protocolo_nota"])),
        ("recebimento em", d["data_recebimento"] and br(d["data_recebimento"])),
        ("processo", d["processo_orgao"]), ("NF", "/".join(d["nfs"]))) if valor)


ROTULO_ETAPA = {"em_analise": "em análise no órgão", "boletim_recebido": "aprovada, à espera da nota",
                "protocolada": "protocolada", "recebida": "recebida"}


def etapa_da_linha(d: dict) -> str:
    """docs/adr/0006 ("A carga cria no estado que a linha prova"): a etapa que as colunas de uma linha NOVA sustentam.
    - com a data do recebimento: recebida (o documento da fonte prova o pagamento);
    - com a nota ou com a data do protocolo da nota: protocolada (como a carga sempre criou);
    - com o aprovado e sem nota: boletim recebido (o orgao aprovou e a nota nao saiu);
    - so' com o pedido: em analise no orgao.
    Antes toda medicao nova nascia protocolada, e o pedido sem aprovacao nem nota contava no a receber. A medicao que
    ja' existe nao muda de estado pela carga: a linha dela continua "igual"."""
    if d["data_recebimento"]:
        return "recebida"
    if d["nfs"] or d["data_protocolo_nota"]:
        return "protocolada"
    return "boletim_recebido" if d["valor_aprovado"] is not None else "em_analise"


JANELA_RM_MESES = 24    # o casador do RM (DASH12/13) so' traz as notas dos ultimos 24 meses


def _inicio_janela_rm() -> str:
    """Mes (AAAA-MM) em que comeca a janela do RM: hoje menos 24 meses."""
    hoje = datetime.date.today()
    meses = hoje.year * 12 + hoje.month - 1 - JANELA_RM_MESES
    return f"{meses // 12:04d}-{meses % 12 + 1:02d}"


def _numero_nf(nf: str) -> int | None:
    # O CSV aceita até 20 caracteres, inclusive zeros à esquerda. Só o número precisa caber no INTEGER do SQLite.
    numero = int(nf) if nf.isdigit() else None
    return numero if numero is not None and numero < 2**63 else None


def _avisar_nfs(conn, contrato_id: int, linhas: list[dict]) -> None:
    """Linha `nova` cuja NF nao esta' no banco ganha `aviso_nf`: `janela` se a competencia e' anterior a' janela
    do RM (a nota so' existe la' fora: `conciliacao antiga` liga depois), `nao_encontrada` se esta' dentro dela
    (possivel erro de digitacao) e `nao_liga` se ela existe e a gravacao nao vai liga-la, com o motivo
    (`_conferir_nfs`, a mesma conferencia da gravacao); a que vai ligar sai em `liga`. NF já vinculada ou repetida em outra linha é conflito para a nova medição:
    a carga não conhece o valor de cada parte da nota."""
    achado = conn.execute("SELECT e.coligada_rm FROM contratos c JOIN entidades e "
                          "ON e.id=COALESCE(c.entidade_id, 1) WHERE c.id=?", (contrato_id,)).fetchone()
    coligada = achado[0] if achado else None
    inicio = _inicio_janela_rm()
    from app import diretoria    # import local: diretoria importa sincronizacao_rm
    mapa = diretoria._mapa_contratos(conn)
    # Mesmo fora da janela do RM, o CSV pode identificar a nota numa medição já carregada.
    vistas = {}
    for li in linhas:
        if li["categoria"] not in ("nova", "cancelamento") and "dados" in li:
            for nf in li["dados"]["nfs"]:
                vistas[int(nf) if nf.isdigit() else nf] = li["linha"]
            _avisar_nf_solta(conn, li, coligada)
    for li in linhas:
        if li["categoria"] != "nova":
            continue
        for nf in li["dados"]["nfs"]:
            numero = _numero_nf(nf)
            primeira = vistas.setdefault(int(nf) if nf.isdigit() else nf, li["linha"])
            if primeira != li["linha"]:
                _virar(li, "conflito", f"NF {nf} também na linha {primeira}. Para partilhar, use ligar_nf com valor")
                break
            if coligada is None:
                continue
            notas = conn.execute(
                "SELECT EXISTS (SELECT 1 FROM nf_alocacoes a WHERE a.nota_id=n.id AND a.desfeita_em IS NULL) "
                "FROM notas_fiscais n WHERE coligada=? AND situacao='ativa' AND (numero=? OR numero_int=?)",
                (coligada, nf, numero)).fetchall()
            if any(n[0] for n in notas):
                _virar(li, "conflito", f"NF {nf} já está em outra medição. Para partilhar, use ligar_nf com valor")
                break
            if notas:
                continue
            if li["competencia"] < inicio:
                li["aviso_nf"] = "janela"
                li.setdefault("avisos", []).append(f"NF {nf} anterior à janela do RM; entra sem vínculo")
            else:
                li.setdefault("avisos", []).append(f"NF {nf} não encontrada no RM")
                li.setdefault("aviso_nf", "nao_encontrada")
        if li["categoria"] == "nova" and li["dados"]["nfs"] and not (li.get("aviso_nf") and len(li["dados"]["nfs"]) == 1):
            _avisar_vinculo(conn, li, contrato_id, coligada, mapa)


def _avisar_vinculo(conn, li: dict, contrato_id: int, coligada: int | None, mapa: tuple) -> None:
    """O que a gravacao vai fazer com as notas da linha nova: ligar (e a medicao que o RM ja' da' como paga) ou nao."""
    rotulo = "/".join(li["dados"]["nfs"])
    notas, motivo = _conferir_nfs(conn, li["dados"], contrato_id, coligada, mapa)
    if motivo:
        li.setdefault("avisos", []).append(f"NF {rotulo} não liga ({motivo}); a medição entra "
                                           f"{ROTULO_ETAPA[li['etapa']]} sem nota")
        li.setdefault("aviso_nf", "nao_liga")
        return
    li["liga"] = f"NF {rotulo} liga ({dinheiro.format_brl(sum(n['valor_centavos'] for n in notas))})"
    paga, dia = _paga_no_rm(conn, [n["id"] for n in notas])
    if paga:
        li["liga"] += "; a medição entra recebida" + (
            f" em {datetime.date.fromisoformat(dia[:10]).strftime('%d/%m/%Y')}" if dia else "") + " (baixa no RM)"


def _paga_no_rm(conn, nota_ids: list[int]) -> tuple[bool, str | None]:
    """As notas que cobrem a medicao estao pagas no RM, pela conta de `sincronizacao_rm._leitura_do_recebimento` (que
    pede a medicao ja' gravada com o vinculo), e o dia da ultima baixa."""
    from app import diretoria, sincronizacao_rm   # import local: ambos importam medicoes
    faltas = [sincronizacao_rm._falta_por_titulo(conn, n) for n in nota_ids]
    recebidos = [sincronizacao_rm._recebido_da_nota(conn, n) for n in nota_ids]
    paga = (all(devido > 0 for _, devido, _ in recebidos) and None not in faltas
            and sum(faltas) <= diretoria.TOLERANCIA_CENTAVOS)
    return paga, max((dia for _, _, dia in recebidos if dia), default=None)


def _avisar_nf_solta(conn, li: dict, coligada: int | None) -> None:
    """A linha de medicao que ja' existe nao liga nota. Se nenhuma nota com o numero da NF dela esta' nesta medicao, o
    ensaio lista cada uma que tem esse numero e onde ela esta'. So' os fatos, sem concluir qual e' a certa nem se o CSV
    esta' velho: o numero se repete no RM (outra prefeitura, outra serie), e quem desempata e' o documento."""
    if coligada is None:
        return
    from app import correcao_medicoes, medicoes, nome_obra, sincronizacao_rm   # import local: todos importam medicoes
    mid = li["medicao_id"]
    aqui = conn.execute("SELECT contrato_id FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
    for nf in li["dados"]["nfs"]:
        notas = conn.execute("SELECT * FROM notas_fiscais WHERE coligada=? AND situacao='ativa' AND (numero=? OR numero_int=?) "
                             "ORDER BY id", (coligada, nf, _numero_nf(nf))).fetchall()
        em = {n["id"]: conn.execute("SELECT m.* FROM nf_alocacoes a JOIN medicoes m ON m.id=a.medicao_id WHERE a.nota_id=? "
                                    "AND a.desfeita_em IS NULL ORDER BY m.id", (n["id"],)).fetchall() for n in notas}
        if not notas or any(m["id"] == mid for ms in em.values() for m in ms):
            continue
        lista = []
        for n in notas:
            desligada = conn.execute("SELECT motivo_desfazer FROM nf_alocacoes WHERE medicao_id=? AND nota_id=? AND desfeita_em "
                                     "IS NOT NULL AND motivo_desfazer LIKE ? ORDER BY id DESC LIMIT 1",
                                     (mid, n["id"], sincronizacao_rm.MOTIVO_A_MAO + "%")).fetchone()
            onde = " e na ".join(f"{medicoes.nome_medicao(m['numero'], m['tipo']).lower()} ({m['competencia']})"
                                 + (f" da obra {nome_obra.do_contrato(conn, m['contrato_id'])}" if m["contrato_id"] != aqui else "")
                                 for m in em[n["id"]])
            lista.append(correcao_medicoes._descrever_nota(n) + (f", desligada desta medição ({desligada[0]})" if desligada else "")
                         + (f", na {onde}" if onde else ", sem medição"))
        li.setdefault("avisos", []).append(
            f"NF {nf} não está ligada a esta medição, e a carga não liga nota em medição que já existe. Com esse número há: "
            + "; ".join(lista) + ". Confira no documento"
            + ("" if all(em.values()) else ": se for desta medição, ligue com ligar_nf (corrigir-medicoes)"))


def _classificar_cancelamento(item: dict, d: dict, m, existentes: dict, grupos: dict) -> dict:
    """Linha com `cancelar`: a medicao do banco e' duplicata da que tem o nº em `cancelar` (mesmo tipo)."""
    rotulo = ROTULOS[d["tipo"]]
    substituta = _chave(d["cancelar"], d["tipo"], d["competencia"])
    if m is None:
        return {**item, "categoria": "erro", "detalhe": f"cancelar: não há {d['numero']}ª {rotulo} no banco"}
    if m["estado"] == "cancelada":
        return {**item, "categoria": "igual", "detalhe": "já cancelada"}
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    if "cancelada" not in medicoes.TRANSICOES.get(m["estado"], set()):
        # a mesma regra de mudar_estado: recebida (recebeu-se por ela), desistida e os passos da planilha/boletim
        return {**item, "categoria": "conflito", "detalhe": f"no banco a medição está {m['estado']}: não se cancela "
                                                            "pela carga"}
    if substituta not in existentes and substituta not in grupos:
        return {**item, "categoria": "erro", "detalhe": f"cancelar: a {d['cancelar']}ª {rotulo} que a substitui não "
                                                        "está no banco nem no CSV"}
    alvo = existentes.get(substituta)
    if alvo is not None and alvo["estado"] in ESTADOS_TERMINAIS:
        return {**item, "categoria": "erro", "detalhe": f"cancelar: a {d['cancelar']}ª {rotulo} que a substitui está "
                                                        f"{alvo['estado']}"}
    return {**item, "categoria": "cancelamento", "detalhe": f"duplicata da {d['cancelar']}ª {rotulo}",
            "dados": d, "medicao_id": m["id"]}


def _conferir_correcoes(conn, linhas: list[dict], existentes: dict) -> None:
    """Regras que pedem o CSV inteiro, depois da classificacao linha a linha (revisores da #260):
    - a substituta de uma duplicata nao pode ser cancelada pelo mesmo CSV (cancelamento mutuo ou em cadeia tiraria
      do painel a medicao verdadeira);
    - duplicata com NF vinculada nao se cancela: a nota ficaria solta no a receber, contando de novo o que a
      substituta ja' conta; vincula-se a nota a' substituta antes;
    - a mudanca de competencia deve preservar o par de envio, inclusive o de projeto;
    - correcao (cancelamento, competencia, aprovado novo) leva a fonte: e' o que a auditoria guarda."""
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    por_id = {m["id"]: m for m in existentes.values()}
    canceladas = {li["medicao_id"] for li in linhas if li["categoria"] == "cancelamento"}
    novas_comp = {li["medicao_id"]: li["dados"]["competencia"]
                  for li in linhas if li["categoria"] == "correção"}
    execucoes = {(m["numero"], novas_comp.get(m["id"], m["competencia"])) for m in por_id.values()
                 if m["tipo"] == "execucao" and m["estado"] not in ESTADOS_TERMINAIS and m["id"] not in canceladas}
    execucoes.update((li["numero"], li["competencia"]) for li in linhas
                     if li["categoria"] == "nova" and li["dados"]["tipo"] == "execucao")
    alterados = {li["numero"] for li in linhas if li["categoria"] in ("nova", "correção")}
    for reajuste in por_id.values():
        if reajuste["tipo"] != "reajuste" or reajuste["estado"] in ESTADOS_TERMINAIS or reajuste["id"] in canceladas:
            continue
        numero = reajuste["numero"]
        destino = novas_comp.get(reajuste["id"], reajuste["competencia"])
        if numero not in alterados or (numero, destino) not in execucoes:
            continue
        par = medicoes.outra_metade(conn, reajuste)
        if par is not None and par["tipo"] == "projeto" and par["id"] not in canceladas:
            for li in linhas:
                if li["categoria"] in ("nova", "correção") and li["numero"] == numero and (
                        li["dados"]["tipo"] == "execucao" or li.get("medicao_id") == reajuste["id"]):
                    _virar(li, "conflito", "a execução passaria a usar o reajuste do projeto")
    for li in linhas:
        d = li.get("dados")
        atual = por_id.get(li.get("medicao_id"))
        if li["categoria"] == "cancelamento":
            alvo = existentes.get(_chave(d["cancelar"], d["tipo"], d["competencia"]))
            if alvo is not None and alvo["id"] in canceladas:
                _virar(li, "erro", f"cancelar: a {d['cancelar']}ª {ROTULOS[d['tipo']]} que a substitui também é "
                                   "cancelada neste CSV")
                continue
            if alvo is not None and d["tipo"] == "reajuste" and alvo["id"] in novas_comp:
                _virar(li, "conflito", "cancelar: a substituta muda de competência neste CSV")
                continue
            nfs = _nfs_vinculadas(conn, li["medicao_id"])
            if nfs:
                _virar(li, "conflito", f"tem a NF {', '.join(nfs)} vinculada: vincule-a à {d['cancelar']}ª antes de "
                                       "cancelar a duplicata")
                continue
            dup = atual
            estado = dup["estado"]
            # gate Sol da PR #468: o estado sai em portugues no relatorio, nao o codigo interno
            no_estado = f"no banco a medição está {medicoes.rotulo_estado(estado)}"
            if estado in ("espelho_gerado", "espelho_enviado", "nota_emitida"):
                # o espelho (e a nota que sai dele) ficaria de uma medicao cancelada: isso se resolve na tela
                _virar(li, "conflito", f"{no_estado}: o espelho é dela; cancele pela tela")
                continue
            tem_planilha = conn.execute("SELECT 1 FROM medicao_planilhas WHERE medicao_id=? LIMIT 1",
                                        (dup["id"],)).fetchone() is not None
            if estado in medicoes.ESTADOS_PLANILHA:
                # revisor da #281: a planilha/carta (oficio anexado) e' dela; o mesmo caminho do espelho. #284: a
                # prevista pode ir a boletim_recebido sem planilha; ai' o documento dela e' o boletim
                doc = "o boletim" if estado == "boletim_recebido" and not tem_planilha else "a planilha/carta"
                _virar(li, "conflito", f"{no_estado}: {doc} é dela; cancele pela tela")
                continue
            saiu = _planilha_saiu(conn, dup)
            if saiu or tem_planilha:
                # #387: protocolada (ou adiante) sem NF, fora dos estados da planilha, com o oficio ja' enviado ao
                # orgao (#282) ou so' gerado e protocolado por fora (revisor da PR #468: `registrar protocolo
                # feito fora` aceita planilha_gerada sem gravar o envio): o documento e' dela
                doc = "a planilha/carta enviada ao órgão" if saiu else "a planilha/carta"
                _virar(li, "conflito", f"{doc} é dela; cancele pela tela")
                continue
        if li["categoria"] == "correção":
            nfs = _nfs_vinculadas(conn, li["medicao_id"])
            na_planilha = atual["estado"] in medicoes.ESTADOS_PLANILHA     # revisor da #281: a planilha leva o periodo
            # #383: a planilha/carta enviada ao orgao (#282) congela a competencia em qualquer estado seguinte
            # (protocolada sem NF inclusive); a data fica na medicao mesmo depois do protocolo
            enviada = _planilha_saiu(conn, atual)
            no_espelho = atual["estado"] in ("espelho_gerado", "espelho_enviado", "nota_emitida")
            if nfs or na_planilha or enviada or no_espelho:
                # espelho e nota levam a competencia antiga: mudar so' a medicao os separaria
                _virar(li, "conflito", f"a competência {atual['competencia']} já está "
                                       + (f"na NF {', '.join(nfs)} vinculada" if nfs
                                          else "na planilha/carta" if na_planilha
                                          else "na planilha/carta enviada ao órgão" if enviada else "no espelho")
                                       + ": corrija pela tela")
                continue
            anteriores = [m["competencia"] for (n, t, _), m in existentes.items()
                          if t == d["tipo"] and n < d["numero"] and m["estado"] not in ESTADOS_TERMINAIS]
            if anteriores and d["competencia"] < max(anteriores):
                li["detalhe"] += f"; aviso: fica antes de uma medição anterior, em {max(anteriores)}"
            outra = medicoes.outra_metade(conn, atual)
            if outra is not None and novas_comp.get(outra["id"]) != d["competencia"]:
                _virar(li, "conflito", f"a {d['numero']}ª de {ROTULOS[outra['tipo']]} continua em {outra['competencia']}: "
                                       "corrija as duas no mesmo CSV")
                continue
        if li["categoria"] in ("valor diferente", "correção") and d["valor_pedido"] is not None:
            gravado = atual["valor_protocolado_centavos"]
            if d["valor_pedido"] != gravado and _planilha_saiu(conn, atual):
                # #387: o primeiro preenchimento do pedido nao passa depois do envio (`medicoes.definir_valor`
                # recusa com PEDIDO_ENVIADO); recusar aqui da' o motivo no ensaio em vez do erro na gravacao. Gate
                # Sol da PR #468: o pedido ja' gravado e diferente tambem recusa a linha (o aprovado dela nao entra)
                _virar(li, "conflito", "o pedido congelou no envio da planilha/carta ao órgão"
                                       + (": deixe o valor pedido vazio no CSV" if gravado is None
                                          else f" em {_fmt(gravado)}: ponha esse valor ou deixe o valor pedido "
                                               "vazio no CSV"))
                continue
        if (li["categoria"] in ("valor diferente", "correção") and d["valor_aprovado"] is not None
                and d["valor_aprovado"] != atual["valor_atestado_centavos"]
                and (medicoes.tem_boletim(conn, li["medicao_id"]) or medicoes.encerrada_por_zero(conn, atual))):
            # #471: com boletim registrado, o aprovado so' muda por boletim novo, com o documento (na tela,
            # `medicoes.definir_valor` recusa com APROVADO_PELO_BOLETIM, #284); a gravacao recusa pelo mesmo ensaio
            _virar(li, "conflito", "o aprovado vem do boletim do órgão: registre um boletim novo pela tela")
            continue
        escreve = li["categoria"] in ("cancelamento", "correção") or (li["categoria"] == "valor diferente" and (
            (d["valor_aprovado"] is not None and d["valor_aprovado"] != atual["valor_atestado_centavos"])
            or (d["valor_pedido"] is not None and atual["valor_protocolado_centavos"] is None)))   # 1o preenchimento
        if escreve and not d["fonte"]:
            _virar(li, "erro", "correção sem fonte: diga na coluna fonte o documento que corrige")


def _planilha_saiu(conn, m) -> bool:
    """A planilha/carta ja' foi ao orgao. O marcador `planilha_enviada_em` nao basta (gate Sol da PR #468): a medicao
    protocolada enquanto o e-mail saia fica sem ele (`planilha_envio.enviar` so' marca a partir de planilha_gerada),
    mas o envio fica registrado; vale a mesma conta de versao enviada que o envio usa (sistema e por fora)."""
    from app import planilha_envio   # import local: planilha_envio importa medicoes, que importa sincronizacao_rm
    return bool(m["planilha_enviada_em"]) or planilha_envio._ultima_enviada(conn, m) > 0


def _nfs_vinculadas(conn, medicao_id: int) -> list[str]:
    return [r[0] for r in conn.execute("SELECT n.numero FROM nf_alocacoes a JOIN notas_fiscais n ON n.id=a.nota_id "
                                       "WHERE a.medicao_id=? AND a.desfeita_em IS NULL", (medicao_id,))]


def _virar(li: dict, categoria: str, detalhe: str) -> None:
    li["categoria"], li["detalhe"] = categoria, detalhe
    li.pop("dados", None)
    li.pop("medicao_id", None)


def _fmt(centavos: int | None) -> str:
    return "vazio" if centavos is None else dinheiro.format_brl(centavos)


def gravar(conn, usuario_id: int, caminho: Path, obra: str | None = None) -> dict:
    """Cria as medicoes `nova` do CSV, numa transacao so' (por obra), e devolve o relatorio com o que foi feito.

    Linha com erro ou conflito recusa o arquivo inteiro (CargaRecusada, nada gravado): o CSV se corrige e se
    roda de novo. `igual` passa (rodar duas vezes nao duplica). `valor diferente` e `incompleta` nao mexem na
    medicao existente: correcao e' evento novo (issue #260).

    Medicao nova: a etapa que a linha prova, valor pedido como protocolado, aprovado como evento
    de atesto (data, meio, processo e fonte), protocolo da nota quando o CSV
    traz a data. A NF do CSV, achada no RM da empresa do contrato, e' vinculada; se o RM ja' tem a baixa que
    cobre os titulos, a regra de sempre (`sincronizacao_rm._recebimentos`) passa a medicao a `recebida`, com a
    data da baixa."""
    from app import sincronizacao_rm   # import local: sincronizacao_rm importa medicoes e notas
    with db.mutacao(conn):
        rel = ensaiar(conn, caminho, obra)
        ruins = rel["totais"]["erro"] + rel["totais"]["conflito"]
        if ruins:
            raise CargaRecusada(f"{ruins} linha(s) com erro ou conflito; corrija o CSV (rode com --ensaio para "
                                "ver quais)")
        cid = rel["contrato_id"]
        coligada = conn.execute("SELECT e.coligada_rm FROM contratos c JOIN entidades e "
                                "ON e.id=COALESCE(c.entidade_id, 1) WHERE c.id=?", (cid,)).fetchone()[0]
        criadas = {}
        for li in rel["linhas"]:
            if li["categoria"] == "nova":
                criadas[_criar(conn, usuario_id, cid, li)] = li
                li["acao"] = "criada"
            elif li["categoria"] == "cancelamento":
                li["acao"], li["gravou"] = _cancelar(conn, usuario_id, li), True
            elif li["categoria"] in ("valor diferente", "correção"):
                li["acao"], li["gravou"] = _corrigir(conn, usuario_id, li)
            elif li["categoria"] == "incompleta":
                li["acao"] = "não alterada (o CSV não traz o valor que o banco tem)"
            else:
                li["acao"] = "já existe"
        corrigidas = [li for li in rel["linhas"] if li.get("gravou")]     # so' o que de fato mudou o banco
        from app import diretoria    # import local: diretoria importa sincronizacao_rm
        mapa = diretoria._mapa_contratos(conn)          # uma vez por carga, nao por medicao
        vinculadas = []
        for mid, li in criadas.items():
            texto, ok = _vincular_nfs(conn, usuario_id, mid, li["dados"], cid, coligada, mapa)
            li["acao"] += texto
            if ok:
                vinculadas.append(mid)
        sincronizacao_rm._recebimentos(conn, vinculadas)
        from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
        # Só depois de conhecer o pedido e o aprovado de ambas as metades, em qualquer ordem no CSV.
        alteradas = {**criadas, **{li["medicao_id"]: li for li in corrigidas if li["categoria"] != "cancelamento"}}
        encerradas = set()
        for mid, li in alteradas.items():
            if mid not in encerradas and li["dados"]["valor_aprovado"] == 0:
                encerradas.update(medicoes.encerrar_aprovadas_zero(conn, usuario_id, mid, None))
        for mid in encerradas & alteradas.keys():
            alteradas[mid]["acao"] += "; encerrada sem valor"
        for mid, li in criadas.items():
            if mid in encerradas:
                continue
            estado = conn.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
            if estado == "recebida":
                li["acao"] += "; recebida (baixa no RM)"
            elif li.get("etapa") == "recebida":
                # docs/adr/0006: o recebimento que a linha prova (a data e a fonte). Nao e' o registro a' mao do
                # administrador: pela origem, vale como o da correcao de cadastro (titulo aberto no RM segue a receber)
                d = li["dados"]
                medicoes.mudar_estado(conn, usuario_id, mid, "recebida", f"Recebimento da carga do histórico: {d['fonte']}",
                                      data=d["data_recebimento"], origem="carga do histórico")
                li["acao"] += f"; recebida em {d['data_recebimento']} (pela fonte da linha)"
            elif li.get("etapa") in ("em_analise", "boletim_recebido"):
                li["acao"] += f" {ROTULO_ETAPA[li['etapa']]}"
        if criadas or corrigidas:     # rodar de novo sem nada novo nao deixa rastro
            auditoria.registrar(conn, usuario_id, "medicao.carga_historico", "contrato", cid, None,
                                {"arquivo": caminho.name, "criadas": len(criadas), "corrigidas": len(corrigidas),
                                 "linhas": [li["linha"] for li in criadas.values()],
                                 # a fonte de cada correcao (o pedido preenchido passa por definir_valor, sem ela)
                                 "linhas_corrigidas": [{"linha": li["linha"], "acao": li["acao"],
                                                        "fonte": li["dados"]["fonte"]} for li in corrigidas]})
    rel["criadas"], rel["corrigidas"] = len(criadas), len(corrigidas)
    return rel


def _criar(conn, usuario_id: int, contrato_id: int, li: dict) -> int:
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    d = li["dados"]
    ini, fim = d["periodo"] or (None, None)
    # docs/adr/0006: o estado que a linha prova. A recebida nasce protocolada e so' vira recebida depois do vinculo
    # da nota (`gravar`): se o RM ja' tem a baixa, vale a data dele. Antes da nota o estado e' o que a tela guarda
    # (`medicoes.estado_no_fluxo`: o reajuste em analise fica previsto, com o pedido congelado pelo envio) e a
    # medicao nao nasce congelada (`congelada` e' do protocolo da nota)
    etapa = li.get("etapa") or etapa_da_linha(d)
    protocolada = etapa in ("protocolada", "recebida")
    estado = "protocolada" if protocolada else medicoes.estado_no_fluxo(conn, contrato_id, d["tipo"], etapa)
    origem_envio = "externo" if d["data_envio"] else None
    cur = conn.execute(
        "INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, congelada, valor_protocolado_centavos, "
        "valor_protocolado_origem, numero_orgao, periodo_inicio, periodo_fim, planilha_enviada_em, planilha_envio_origem) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (contrato_id, d["numero"], d["tipo"], d["competencia"], estado, 1 if protocolada else 0, d["valor_pedido"],
         "manual", d["numero_orgao"], ini, fim, d["data_envio"], origem_envio))
    mid = cur.lastrowid
    auditoria.registrar(conn, usuario_id, "medicao.criar", "medicao", mid, None,
                        {"numero": d["numero"], "tipo": d["tipo"], "competencia": d["competencia"],
                         "estado": estado, "valor_protocolado_centavos": d["valor_pedido"],
                         "numero_orgao": d["numero_orgao"], "periodo_inicio": ini, "periodo_fim": fim,
                         "origem": "carga do histórico", "linha": li["linha"], "fonte": d["fonte"],
                         **({"planilha_enviada_em": d["data_envio"], "planilha_envio_origem": origem_envio}
                            if d["data_envio"] else {}),
                         **({"numero_processo": d["processo_orgao"]} if d["processo_orgao"] and not protocolada else {})})
    if not protocolada and d["data_envio"] and d["processo_orgao"]:
        # antes da nota, o processo do orgao e' o da planilha/carta (etapa 'planilha'), na data do envio, como a tela
        conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, etapa) "
                     "VALUES (?,?,?,'manual','planilha')", (mid, d["data_envio"], d["processo_orgao"]))
        auditoria.registrar(conn, usuario_id, "medicao.numero_siga", "medicao", mid, None,
                            {"numero_processo": d["processo_orgao"], "data": d["data_envio"],
                             "origem": "carga do histórico"})
    if d["data_protocolo_nota"]:
        conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                     "VALUES (?,?,?,'manual')", (mid, d["data_protocolo_nota"], d["processo_orgao"]))
        auditoria.registrar(conn, usuario_id, "medicao.protocolo", "medicao", mid, None,
                            {"data": d["data_protocolo_nota"], "numero_processo": d["processo_orgao"],
                             "origem": "manual"})
    if d["valor_aprovado"] is not None:
        _registrar_atesto(conn, usuario_id, mid, d, None)
    return mid


def _registrar_atesto(conn, usuario_id: int, mid: int, d: dict, antes: dict | None) -> None:
    """Atesto e' evento (039/042): o vigente na medicao e o evento novo entram juntos; o anterior fica na linha do
    tempo. Sem data no CSV, o dia que ja' valia fica (como em `medicoes.definir_valor`)."""
    cur = conn.execute("UPDATE medicoes SET valor_atestado_centavos=?, valor_atestado_origem='manual', "
                       "atestado_em=COALESCE(?, atestado_em) WHERE id=? AND estado NOT IN ('cancelada','desistida')",
                       (d["valor_aprovado"], d["data_aprovacao"], mid))
    db.exigir_uma_linha(cur, "Medição encerrada concorrentemente: o aprovado não pôde ser gravado")
    dia = conn.execute("SELECT atestado_em FROM medicoes WHERE id=?", (mid,)).fetchone()[0]
    conn.execute("INSERT INTO medicao_atestos (medicao_id, valor_centavos, origem, atestado_em, usuario_id, "
                 "meio, numero_orgao, observacao) VALUES (?,?,'manual',?,?,?,?,?)",
                 (mid, d["valor_aprovado"], dia, usuario_id, d["meio"], d["processo_orgao"], d["fonte"]))
    auditoria.registrar(conn, usuario_id, "medicao.valor_atestado", "medicao", mid, antes,
                        {"valor_atestado_centavos": d["valor_aprovado"], "valor_atestado_origem": "manual",
                         "atestado_em": dia, "meio": d["meio"], "fonte": d["fonte"], "origem": "carga do histórico"})


def _corrigir(conn, usuario_id: int, li: dict) -> tuple[str, bool]:
    """Medicao existente que o documento contradiz. Nada se sobrescreve: o aprovado diferente vira evento novo
    (o vigente e' o ultimo), a competencia errada se corrige com antes/depois na auditoria, e o pedido fica (foi
    congelado no protocolo; so' o primeiro preenchimento, de quem foi protocolada sem valor, passa)."""
    from app import medicoes   # import local: medicoes importa sincronizacao_rm, que importa notas
    d, mid = li["dados"], li["medicao_id"]
    m = conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
    feito, gravou = [], False
    if m["competencia"] != d["competencia"]:
        if _planilha_saiu(conn, m):
            raise ValueError("Medição alterada concorrentemente (planilha/carta enviada): a competência não pôde ser corrigida")
        # #383: `planilha_enviada_em IS NULL` defende da corrida com o envio da planilha/carta (#282), que congela
        # a competencia entre o ensaio e a gravacao
        cur = conn.execute("UPDATE medicoes SET competencia=? "
                           "WHERE id=? AND competencia=? AND planilha_enviada_em IS NULL",
                           (d["competencia"], mid, m["competencia"]))
        db.exigir_uma_linha(cur, "Medição alterada concorrentemente (ou planilha/carta enviada no meio): "
                                 "a competência não pôde ser corrigida")
        auditoria.registrar(conn, usuario_id, "medicao.competencia", "medicao", mid,
                            {"competencia": m["competencia"]},
                            {"competencia": d["competencia"], "origem": "carga do histórico", "linha": li["linha"],
                             "fonte": d["fonte"]})
        feito.append(f"competência corrigida de {m['competencia']} para {d['competencia']}")
        gravou = True
    if d["valor_aprovado"] is not None and d["valor_aprovado"] != m["valor_atestado_centavos"]:
        _registrar_atesto(conn, usuario_id, mid, d, {"valor_atestado_centavos": m["valor_atestado_centavos"],
                                                     "atestado_em": m["atestado_em"]})
        feito.append("aprovado registrado como evento novo" if m["valor_atestado_centavos"] is not None
                     else "aprovado registrado")
        gravou = True
    if d["valor_pedido"] is not None and d["valor_pedido"] != m["valor_protocolado_centavos"]:
        if m["valor_protocolado_centavos"] is None:
            medicoes.definir_valor(conn, usuario_id, mid, "protocolado", d["valor_pedido"], "manual")
            feito.append("pedido preenchido")
            gravou = True
        else:
            feito.append("pedido diferente não alterado (congelado no protocolo)")
    return "; ".join(feito) or "já existe", gravou


def _cancelar(conn, usuario_id: int, li: dict) -> str:
    """Duplicata: cancelada com o motivo, nunca apagada; sai da soma do painel e do saldo pelo estado."""
    from app import medicoes
    d = li["dados"]
    motivo = f"Duplicata da medição {d['cancelar']} de {ROTULOS[d['tipo']]} (carga do histórico" + (
        f": {d['fonte']})" if d["fonte"] else ")")
    medicoes.mudar_estado(conn, usuario_id, li["medicao_id"], "cancelada", motivo, origem="carga do histórico")
    return f"cancelada ({motivo})"


def _vincular_nfs(conn, usuario_id: int, medicao_id: int, d: dict, contrato_id: int,
                  coligada: int | None, mapa: tuple) -> tuple[str, bool]:
    """Vincula as NFs do CSV, TODAS ou nenhuma. Devolve (complemento do relatorio, vinculou).

    Cada NF precisa estar no RM da empresa do contrato, ser desta obra pelo centro de custo (o atual ou um dos
    anteriores, a mesma chave da diretoria) e estar livre; e as notas juntas precisam somar o valor da medicao.
    Faltando qualquer uma, nenhuma entra (revisor da #259): uma nota vinculada que cobre so' parte (medicao em duas
    notas, padrao MT-388, com uma fora do CSV) ficaria ligada sem nunca fechar, porque a sincronizacao com o RM so'
    recebe a medicao cujas notas vigentes cobrem o valor (issue #714). A medicao fica protocolada sem nota, e a nota
    segue no a receber pelo centro de custo, como hoje. A conferencia e' `_conferir_nfs`, a mesma do ensaio."""
    from app import sincronizacao_rm   # import local: importa medicoes e notas
    if not d["nfs"]:
        return "", False
    rotulo = "/".join(d["nfs"])
    notas, motivo = _conferir_nfs(conn, d, contrato_id, coligada, mapa)
    if motivo:
        return f"; NF {rotulo} não vinculada ({motivo})", False
    for n in notas:
        sincronizacao_rm.alocar(conn, usuario_id, n["id"], medicao_id, "manual", None, "carga_historico")
    return f"; NF {rotulo} vinculada", True


def _conferir_nfs(conn, d: dict, contrato_id: int, coligada: int | None, mapa: tuple) -> tuple[list, str | None]:
    """As notas do RM que a linha nova `d` vai ligar, ou o motivo de nenhuma ligar (as regras de `_vincular_nfs`). So'
    le: o ensaio diz por ela o que a gravacao vai fazer."""
    if coligada is None:
        return [], "empresa do contrato sem coligada no RM"
    _, por_centro, por_coligada = mapa
    centros = {cc for (col, cc), donos in por_centro.items() if col == coligada and contrato_id in donos}
    # Contrato sem centro so' se identifica pela coligada quando ela isola a obra (consorcio: uma coligada, um
    # contrato), como na diretoria; na Lotufo (muitas obras, uma coligada) nao ha' como saber de que obra e' a NF
    if not centros and por_coligada.get(coligada) != [contrato_id]:
        return [], "o contrato não tem centro de custo do RM no cadastro"
    achadas, problemas = [], []
    for nf in d["nfs"]:
        numero = _numero_nf(nf)
        notas = conn.execute("SELECT id, valor_centavos, centro_custo FROM notas_fiscais WHERE coligada=? AND "
                             "situacao='ativa' AND (numero=? OR numero_int=?)", (coligada, nf, numero)).fetchall()
        if len(notas) != 1:
            problemas.append(f"NF {nf} não encontrada no RM" if not notas
                             else f"NF {nf} com mais de uma nota com esse número no RM")
            continue
        cc = (notas[0]["centro_custo"] or "").strip()
        donos = por_centro.get((coligada, cc), []) if cc else []
        if any(n["id"] == notas[0]["id"] for n in achadas):
            problemas.append(f"NF {nf} repetida na linha")
        elif centros and donos != [contrato_id]:
            # o centro tem de ser DESTA obra e so' dela: centro de outra obra, ou dividido entre duas, nao serve
            problemas.append(f"NF {nf} é de outra obra no RM, pelo centro de custo" if contrato_id not in donos
                             else f"NF {nf} tem centro de custo de mais de uma obra no cadastro")
        elif not centros and donos:
            problemas.append(f"NF {nf} é de outra obra no RM, pelo centro de custo")
        elif conn.execute("SELECT 1 FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL",
                          (notas[0]["id"],)).fetchone():
            problemas.append(f"NF {nf} já está em outra medição")
        else:
            achadas.append(notas[0])
    if problemas:
        return [], "; ".join(problemas)
    # o valor com que a medicao nova nasce (`_criar`): o aprovado, senao o pedido
    valor = d["valor_aprovado"] if d["valor_aprovado"] is not None else d["valor_pedido"]
    soma = sum(n["valor_centavos"] for n in achadas)
    # Sem tolerancia: a de R$ 1,00 (issue #35) e' do pagamento do titulo, nao da nota que fatura a medicao
    if soma < valor:
        return [], (f"as notas somam {dinheiro.format_brl(soma)} e a medição vale {dinheiro.format_brl(valor)}: "
                    "falta nota no CSV")
    # Nota maior que a medicao e' sinal de nota de outra medicao (`notas.acima_da_medicao`), e a baixa dela daria esta
    # como recebida; quem confere no documento liga pela correcao de cadastro
    if soma > valor:
        return [], (f"as notas somam {dinheiro.format_brl(soma)}, mais que a medição, que vale {dinheiro.format_brl(valor)}: "
                    "confira o número da nota; se ela é mesmo desta medição, use ligar_nf depois da carga; se é de mais de "
                    "uma, com o valor de cada parte")
    return achadas, None

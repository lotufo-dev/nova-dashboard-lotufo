"""Para e Cc da previa de um envio ao orgao a partir do ultimo envio do mesmo contrato e da mesma etapa (issue #993,
P37 da #950): o que a pessoa trocou no e-mail anterior vale para o proximo. Sem envio anterior feito pelo sistema,
fica a sugestao do cadastro (protocolo do orgao, fiscal vigente e os extras do contrato), como antes.

O cadastro que mudou depois do ultimo envio nao se perde (decisao registrada em docs/adr/0002, emenda de 16/12/2026):
- o fiscal vigente que nunca esteve num envio desta etapa do contrato e' troca de fiscal: entra no Para, e os outros
  e-mails de fiscal do contrato (`contrato_fiscais`, o antigo e o corrigido) saem do Para e do Cc. Decide-se pelo que
  foi enviado, nao pela data `desde`, que costuma ser a da portaria, anterior ao cadastro. Tambem e' troca o vigente que
  ja' foi num envio, se no ultimo o cadastro dizia outro (o titular que volta, o erro corrigido). Fora disso, o fiscal que
  ja' foi num envio segue o ultimo envio (a pessoa que o tirou continua sem ele);
- o fiscal que mudou desde o ultimo envio e ainda esta' sem e-mail no cadastro (`fiscal_sem_email`): os e-mails dos fiscais
  de antes saem do mesmo jeito, e a previa diz quem saiu. Quem a pessoa puser de volta fica nos envios seguintes;
- o fiscal que saiu do arquivo do contrato (posto na obra errada, e-mail trocado por engano) sai do Para e do Cc mesmo
  que o ultimo envio o tenha levado, e o vigente volta ao lugar, tambem o que ja' foi num envio;
- o outro endereco do cadastro (protocolo do orgao, copias, extras do contrato) que nunca esteve num envio desta etapa
  do contrato entra na lista, no lugar que o cadastro da' a ele (a copia nova da obra no Cc, o protocolo novo no Para).
O cadastro nao guarda a data de cada endereco: o endereco que a pessoa tira desde o primeiro envio volta a cada previa,
como antes desta regra, e o que saiu do cadastro (fora o fiscal) segue no e-mail ate' a pessoa o tirar uma vez."""
import datetime
import json
import re

from app import ac_da_carta, carta


def _envios(conn, sql: str, args: tuple) -> list[dict]:
    return [dict(r) for r in conn.execute(sql, args)]


def da_planilha(conn, contrato_id: int) -> list[dict]:
    """Os e-mails da etapa "planilha e carta" do contrato que o sistema mandou: a planilha/carta (a 1a versao ou
    a revisao) ou o complemento, de qualquer medicao do contrato. Do mais novo ao mais antigo."""
    return _envios(conn, """
        SELECT e.id, e.para, e.copia, e.enviado_em FROM envios e WHERE e.id IN (
            SELECT x.envio_id FROM medicao_planilha_envios x JOIN medicoes m ON m.id=x.medicao_id
             WHERE m.contrato_id=? AND x.envio_id IS NOT NULL
            UNION ALL
            SELECT x.envio_id FROM medicao_complemento_envios x JOIN medicoes m ON m.id=x.medicao_id
             WHERE m.contrato_id=? AND x.envio_id IS NOT NULL)
        ORDER BY e.id DESC""", (contrato_id, contrato_id))


def do_protocolo(conn, contrato_id: int, etapa: str) -> list[dict]:
    """Os e-mails do protocolo desta etapa do contrato (a nota, o protocolo unico, a medicao assinada da SINFRA)
    que o sistema mandou. Do mais novo ao mais antigo."""
    return _envios(conn, """
        SELECT e.id, e.para, e.copia, e.enviado_em FROM envios e
          JOIN protocolos p ON p.envio_id=e.id
         WHERE p.contrato_id=? AND p.etapa=?
         ORDER BY e.id DESC""", (contrato_id, etapa))


def _fiscais(conn, contrato_id: int) -> set[str]:
    return {(r["email"] or "").strip().lower() for r in
            conn.execute("SELECT email FROM contrato_fiscais WHERE contrato_id=?", (contrato_id,))} - {""}


def _fora_do_cadastro(conn, contrato_id: int) -> set[str]:
    """Os e-mails de fiscal que o arquivo do contrato nao tem mais em linha nenhuma."""
    linhas = conn.execute("SELECT lower(trim(email)) AS email, fora_do_cadastro_em IS NULL AS vale FROM contrato_fiscais "
                          "WHERE contrato_id=? AND trim(COALESCE(email, ''))<>''", (contrato_id,)).fetchall()
    return {r["email"] for r in linhas} - {r["email"] for r in linhas if r["vale"]}


def sem_quem_saiu(conn, contrato_id: int, *listas: list[str], menos=()) -> list[list[str]]:
    """As listas de e-mail sem o fiscal que saiu do cadastro; o que esta' em `menos` fica."""
    fora = _fora_do_cadastro(conn, contrato_id) - {x.lower() for x in menos}
    return [[x for x in lista if x.strip().lower() not in fora] for lista in listas]


# Os codigos (RFC 3463) que dizem que o endereco nao existe ou foi desativado; o 5.4.1, o 5.4.4 e o 5.4.310 sao os da Microsoft
# para a caixa e o dominio que nao existem. O 5.2.2 e o 5.2.3 (caixa cheia, mensagem grande para ela) sao a resposta da
# propria caixa: ela existe. Os outros (recusa do servidor, prazo vencido) nao dizem.
_ENDERECO_ERRADO = re.compile(r"5\.(?:1\.(?![78]$)\d+|2\.1|4\.(?:1|4|310))")       # o 5.1.7 e o 5.1.8 recusam quem enviou
_ENDERECO_EXISTE = re.compile(r"5\.2\.[23]")
_CODIGO = re.compile(r"(?<![\d.])5\.\d{1,3}\.\d{1,3}(?!\.?\d)")
# o que o servidor escreve ao lado de um codigo generico quando o endereco nao existe. A recusa de quem enviou ("a caixa do
# remetente nao foi encontrada", "sua conta foi bloqueada; registro nao encontrado") nao diz nada do endereco do orgao
_NO_MEIO = r"(?:(?!remetente|sender|bloquead|blocked)(?:[^.\n]|\.(?=\S))){0,60}?"
_NAO_EXISTE = re.compile(
    r"(?i)\b(?:(?:unknown|no such) (?:user|recipient|mailbox)|(?<!sender )(?:user|recipient|mailbox|address|account)\b"
    rf"{_NO_MEIO}(?:\bunknown|(?:not|n['’]t)(?: be)? found|does(?: not|n['’]t) exist)"
    rf"|(?:usu[áa]rio|destinat[áa]rio|caixa|conta|endere[çc]o)\b{_NO_MEIO}"
    r"(?:desconhecid|inexistente|n[ãa]o existe|n[ãa]o (?:foi )?encontrad))")


def codigo_da_devolucao(texto: str, codigo: str) -> str:
    """O codigo que diz mais do endereco no aviso inteiro: o servidor do meio poe um generico (5.0.x) na frente do que o do
    orgao respondeu. O que so' por escrito diz que o endereco nao existe vale 5.1.1, o codigo disso."""
    codigos = [codigo, *_CODIGO.findall(texto)]
    certo = next((x for x in codigos if _ENDERECO_ERRADO.fullmatch(x)), None) or next(
        (x for x in codigos if _ENDERECO_EXISTE.fullmatch(x)), None)
    return certo or ("5.1.1" if _NAO_EXISTE.search(texto) else codigo)


def endereco_errado(codigo: str | None) -> bool:
    """Se a devolucao com este codigo diz que o endereco esta' errado. A de antes de o codigo ser guardado conta como tal."""
    return not codigo or _ENDERECO_ERRADO.fullmatch(codigo) is not None


def endereco_existe(codigo: str | None) -> bool:
    """Se a devolucao com este codigo prova que o endereco existe."""
    return bool(codigo) and _ENDERECO_EXISTE.fullmatch(codigo) is not None


def sem_os_devolvidos(conn, contrato_id: int, *listas: list[str]) -> list[list[str]]:
    """As listas de e-mail sem o endereco errado que ja' devolveu a planilha/carta nesta obra, que o cadastro pode continuar
    sugerindo. No lugar dele entra o que a pessoa pos no reenvio, menos o fiscal, que cada etapa sugere por si. O que ela pos
    de volta num envio seguinte da planilha, que nao voltou, vale de novo."""
    no_lugar, depois = {}, da_planilha(conn, contrato_id)
    for r in conn.execute("SELECT d.destinatario, d.envio_id, d.codigo, p.medicao_id FROM medicao_planilha_devolucoes d "
                          "JOIN medicao_planilhas p ON p.id=d.planilha_id JOIN medicoes m ON m.id=p.medicao_id "
                          "WHERE m.contrato_id=? ORDER BY d.envio_id", (contrato_id,)).fetchall():
        if not endereco_errado(r["codigo"]) or any(
                e["id"] > r["envio_id"] and r["destinatario"] in {x.strip().lower() for x in _lista(e["para"]) + _lista(e["copia"])}
                for e in depois):
            no_lugar.pop(r["destinatario"], None)
            continue
        reenvio = conn.execute("SELECT v.para FROM medicao_planilha_envios e JOIN envios v ON v.id=e.envio_id "
                               "WHERE e.medicao_id=? AND v.id>? ORDER BY v.id LIMIT 1", (r["medicao_id"], r["envio_id"])).fetchone()
        no_lugar[r["destinatario"]] = _lista(reenvio["para"]) if reenvio else []
    if not no_lugar:
        return list(listas)
    fora, ja, saida = set(no_lugar) | _fiscais(conn, contrato_id), {x.strip().lower() for lista in listas for x in lista}, []
    for lista in listas:
        nova = []
        for x in lista:
            chave = x.strip().lower()
            if chave not in no_lugar:
                nova.append(x)
                continue
            for y in no_lugar[chave]:
                if y.strip().lower() not in fora | ja:
                    nova.append(y)
                    ja.add(y.strip().lower())
        saida.append(nova)
    return saida


def mudou_desde_a_previa(vista: dict | None, previa: dict, para: list[str], copia: list[str]) -> str | None:
    """A recusa do e-mail aberto antes de a sugestao mudar (o fiscal trocado no cadastro, o ultimo envio da obra), ou None.
    `vista`: o Para e o Cc que a previa mostrou, e nao o que a pessoa editou; None nao confere (a tela de antes). Quem ja'
    pos o novo e tirou o antigo segue."""
    if vista is None:
        return None
    antes, agora, vao = ({x.strip().lower() for x in lista} for lista in (
        vista["para"] + vista["copia"], previa["para"] + previa["copia"], para + copia))
    partes = [f"{rotulo}: {', '.join(sorted(quem))}" for rotulo, quem in (
        ("entrou", agora - antes - vao), ("saiu", (antes - agora) & vao)) if quem]
    return (f"Quem recebe este e-mail mudou depois que ele foi aberto ({'; '.join(partes)}): confira o Para e o Cc e envie "
            "novamente") if partes else None


def sem_ser_fiscal(conn, c: dict) -> list[str]:
    """Os enderecos que o cadastro sugere por outro motivo que nao o fiscal: os do orgao (protocolo e copias) e os extras
    da obra."""
    o = conn.execute("SELECT regras FROM orgaos WHERE id=?", (c["orgao_id"],)).fetchone()
    regras = json.loads((o and o["regras"]) or "{}")
    return [str(x) for k in ("protocolo_para", "protocolo_assinados_para", "protocolo_copia") for x in regras.get(k) or []] \
        + _lista(c["destinatarios_extras"]) + _lista(c["copia_extras"])


def _email_do_fiscal(conn, contrato_id: int, dia: datetime.date) -> str | None:
    f = carta.fiscal_vigente(conn, contrato_id, dia.isoformat())
    return (f["email"] or "").strip().lower() or None if f else None


def _trocou(conn, contrato_id: int, envio_id: int, agora: str | None) -> bool:
    """Se o fiscal vigente de agora e' outro que o do dia do envio, pelo cadastro daquele momento (a auditoria)."""
    quando = ac_da_carta.marco(conn, "correio.envio", "envio", envio_id)
    antes = quando and ac_da_carta.fiscal(conn, contrato_id, *quando[:2])
    return quando is not None and ((antes or {}).get("email") or "").strip().lower() != (agora or "")


def _lista(texto: str | None) -> list[str]:
    return [str(x) for x in json.loads(texto or "[]")]


def _dos_fiscais_de_antes(conn, sugestao: tuple[list[str], list[str]], envios: list[dict], contrato_id: int,
                          hoje: datetime.date) -> tuple[str, list[str]] | None:
    """(o fiscal de agora, os e-mails dos fiscais de antes que o ultimo envio levou), quando o fiscal mudou desde esse envio e
    esta' sem e-mail no cadastro. O endereco que o cadastro sugere por outro motivo nao conta."""
    f = carta.fiscal_vigente(conn, contrato_id, hoje.isoformat())
    if not envios or not f or (f["email"] or "").strip() or not _trocou(conn, contrato_id, envios[0]["id"], None):
        return None
    antigos = _fiscais(conn, contrato_id) - {x.lower() for x in sugestao[0] + sugestao[1]}
    levou = [x for x in _lista(envios[0]["para"]) + _lista(envios[0]["copia"]) if x.lower() in antigos]
    return (f["nome"] or "O fiscal", levou) if levou else None


def fiscal_sem_email(conn, sugestao: tuple[list[str], list[str]], envios: list[dict], contrato_id: int,
                     hoje: datetime.date) -> list[dict]:
    """A pendencia da previa quando `com_o_ultimo` tirou os fiscais de antes sem ter o e-mail do novo para por no lugar."""
    r = _dos_fiscais_de_antes(conn, sugestao, envios, contrato_id, hoje)
    if r is None:
        return []
    nome, levou = r
    quem = (f"{levou[0]}, do fiscal de antes, saiu" if len(levou) == 1 else
            f"{', '.join(levou)}, dos fiscais de antes, saíram")
    return [{"codigo": "fiscal_sem_email", "mensagem": f"{nome}, fiscal da obra agora, está sem e-mail no cadastro, e {quem} do "
                                                       "Para e do Cc: confira quem recebe"}]


def com_o_ultimo(conn, sugestao: tuple[list[str], list[str]], envios: list[dict], contrato_id: int,
                 hoje: datetime.date) -> tuple[list[str], list[str]]:
    """O Para e o Cc do ultimo dos `envios` (do mais novo ao mais antigo), com o que o cadastro tem de novo (ver o
    topo). Sem envio, a `sugestao` do cadastro."""
    if not envios:
        return sugestao
    para, copia = _lista(envios[0]["para"]), _lista(envios[0]["copia"])
    vistos = {x.lower() for e in envios for x in _lista(e["para"]) + _lista(e["copia"])}
    agora = _email_do_fiscal(conn, contrato_id, hoje)
    levou = len(para) + len(copia)
    para, copia = sem_quem_saiu(conn, contrato_id, para, copia, menos=sugestao[0] + sugestao[1])
    if sem_email := _dos_fiscais_de_antes(conn, sugestao, envios, contrato_id, hoje):
        para, copia = ([x for x in lista if x not in sem_email[1]] for lista in (para, copia))
    saiu = len(para) + len(copia) < levou       # o ultimo envio levou quem saiu do cadastro, ou deu lugar a outro fiscal
    if saiu or _trocou(conn, contrato_id, envios[0]["id"], agora):       # o vigente volta, tambem o que ja' foi num envio
        vistos -= {agora}
    if saiu and not para:
        vistos -= {x.lower() for x in sugestao[0]}
    # troca de fiscal: o vigente entra se o cadastro o sugere (a nota da SINFRA vai sem fiscal)
    do_cadastro = {x.lower() for x in sugestao[0] + sugestao[1]}
    if agora and agora not in vistos and agora in do_cadastro:
        antigos = _fiscais(conn, contrato_id) - do_cadastro
        para = [x for x in para if x.lower() not in antigos]
        copia = [x for x in copia if x.lower() not in antigos]
    ja = {x.lower() for x in para + copia}
    for lista, sugeridos in ((para, sugestao[0]), (copia, sugestao[1])):
        for x in sugeridos:
            if x.lower() not in ja and x.lower() not in vistos:
                lista.append(x)
                ja.add(x.lower())
    return para, copia

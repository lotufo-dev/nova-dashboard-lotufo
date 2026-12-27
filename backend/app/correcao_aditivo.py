"""Quem substitui quem entre os aditivos ligados por `corrige`: a conta pura, sem banco, usada por quem le o contrato
(`contratos.aditivos_que_valem`), pelo `cadastro validar` e pelo `cadastro aplicar`.

A correcao substitui, no termo que corrige e nos que ele corrigia, so' o que ela traz: o valor, o fim da execucao, o fim
da vigencia. Cada um desses campos se resolve separado, dentro da cadeia que sai do mesmo termo de origem.

O valor tem duas formas, e o sinal diz qual: o do mesmo sinal do corrigido e' o valor inteiro certo, e substitui; o de sinal
contrario e' a diferenca (o estorno, o ajuste para menos), e soma (`cadeias_do_valor`)."""

VALOR = "delta_valor_centavos"
CAMPOS = {VALOR: "o valor", "nova_execucao_fim": "o fim da execução", "nova_vigencia_fim": "o fim da vigência"}


def do_cadastro(inst: dict, tipo: str) -> dict:
    """O instrumento do YAML com os nomes das colunas de `aditivos`. `tipo`: o da coluna (`TIPOS_ADITIVO`)."""
    return {"chave_cadastro": inst["chave"], "corrige_chave": inst["corrige"], "tipo": tipo, "numero": inst["numero"],
            "natureza": inst.get("natureza"),
            "forma": "apostilamento" if inst["tipo"].startswith("apostilamento") else "termo_aditivo", "data_assinatura": inst["data"], "cancelado_em": None, **{k: inst[k] for k in CAMPOS}}


def anula_valor(a: dict) -> bool:
    """O aditivo de valor com `corrige` e valor zero: diz que o corrigido nao tinha valor nenhum. O misto sem valor nao
    diz nada do valor (a coluna guarda o mesmo zero para o que nao foi declarado)."""
    return a["tipo"] == "valor" and not a[VALOR] and bool(a["corrige_chave"])


def traz(a: dict, campo: str) -> bool:
    return bool(a[campo]) or (campo == VALOR and anula_valor(a))


def _numero(x: dict) -> str:
    return str(x["numero"] or "").strip()


def mesmo_numero(x: dict, y: dict) -> bool:
    """O mesmo termo, lancado de novo para acertar a digitacao. Sem numero nao se sabe."""
    return bool(_numero(x)) and _numero(x) == _numero(y)


def mesma_forma(x: dict, y: dict) -> bool:
    return (x["forma"] or "termo_aditivo") == (y["forma"] or "termo_aditivo")


def mesmo_termo(x: dict, y: dict) -> bool:
    """A correcao `x` e' o termo `y`, da mesma forma, lancado de novo: o mesmo numero ou, sem numero escrito na correcao,
    o termo que ela corrige diretamente. O apostilamento que retifica um aditivo e' outro documento."""
    return mesma_forma(x, y) and (mesmo_numero(x, y) if _numero(x) else x["corrige_chave"] == y["chave_cadastro"])


def substitui(x: dict, y: dict, campo: str) -> bool:
    """A correcao `x` pode ficar no lugar de `y` neste campo. A data, sempre. O valor, dentro da mesma natureza (o de
    reajuste por outro de reajuste, o de execucao ou sem classificacao por outro de execucao) e, entre naturezas, so'
    com o mesmo numero: e' o mesmo termo, com a natureza acertada. Com numero proprio sao dois termos (issue #458)."""
    return (campo != VALOR or (x["natureza"] == "reajuste") == (y["natureza"] == "reajuste") or mesmo_numero(x, y))


def _acima(linhas: list[dict]) -> list[list[int]]:
    """Os termos que cada um corrige, direta ou indiretamente, do mais proximo ao de origem."""
    por_chave = {a["chave_cadastro"]: i for i, a in enumerate(linhas) if a["chave_cadastro"]}
    acima = []
    for i, a in enumerate(linhas):
        cadeia, k = [], por_chave.get(a["corrige_chave"])
        while k is not None and k != i and k not in cadeia:
            cadeia.append(k)
            k = por_chave.get(linhas[k]["corrige_chave"])
        acima.append(cadeia)
    return acima


def _corrige_valor_de(linhas: list[dict], acima: list[list[int]], i: int) -> int | None:
    """O lancamento com valor mais proximo na cadeia que `i` corrige."""
    return next((k for k in acima[i] if traz(linhas[k], VALOR)), None)


def cadeias_do_valor(linhas: list[dict], acima: list[list[int]] | None = None, grupo: list[list[int]] | None = None,
                     ) -> tuple[list[int], list[int | None]]:
    """De cada linha, onde comeca a cadeia do valor dela e, quando essa cadeia e' a de uma diferenca, o lancamento que ela
    acerta (None: a cadeia e' a do valor inteiro do termo).

    E' diferenca o valor de sinal contrario ao do valor corrigido: o cadastro estorna e ajusta assim os termos ja'
    aplicados, e ler a diferenca como o valor inteiro descontaria o que o corrigido nunca chegou a somar. So' quem esta' na
    mesma cadeia se substitui: a diferenca comeca a dela, e quem a corrige com o mesmo sinal continua nela. O zero anula a
    diferenca, e o valor que corrige esse zero volta a falar do termo. No reajuste nao ha' diferenca: quem conta e' o motor
    (`reajuste.aditivo_de_reajuste`), que troca um pelo outro."""
    acima = acima or _acima(linhas)
    grupo = grupo or _relancados(linhas, acima)
    prontas: dict[int, tuple[int, int | None]] = {}
    abertas: set[int] = set()

    def cadeia(i: int) -> tuple[int, int | None]:
        x, k = linhas[i], _corrige_valor_de(linhas, acima, i)
        if i in prontas:
            return prontas[i]
        if k is None or i in abertas:                       # em `abertas`: `corrige` em roda
            return acima[i][-1] if acima[i] else i, None
        abertas.add(i)
        raiz, base = cadeia(k)
        while x[VALOR] and not linhas[k][VALOR] and base is not None and grupo[k] is grupo[base]:
            k = base
            raiz, base = cadeia(k)
        if x[VALOR] * linhas[k][VALOR] < 0 and "reajuste" not in (x["natureza"], linhas[k]["natureza"]):
            raiz, base = i, k
        abertas.discard(i)
        prontas[i] = (raiz, base)
        return raiz, base

    pares = [cadeia(i) for i in range(len(linhas))]
    return [r for r, _ in pares], [b for _, b in pares]


def _relancados(linhas: list[dict], acima: list[list[int]]) -> list[list[int]]:
    """De cada linha, as que sao o mesmo termo assinado que ela (`mesmo_termo`, passo a passo na cadeia), do lancamento
    mais novo ao mais antigo: a mesma lista para todas as do termo."""
    grupo = [[i] for i in range(len(linhas))]
    for i, x in enumerate(linhas):
        for k in acima[i]:
            if mesmo_termo(x, linhas[k]):
                _junta(grupo, i, k)
    # o termo lancado sem numero e corrigido com o numero que faltava: e' o mesmo, se a data de assinatura se repete e
    # nenhum outro numero ja' e' dele. O termo seguinte, com numero e data proprios, que retifica o sem numero continua a'
    # parte (`sem_numero_e_outra_data` avisa)
    for i, x in enumerate(linhas):
        numero, k = _numero(x), next(iter(acima[i]), None)
        if (numero and k is not None and not _numero(linhas[k]) and mesma_forma(x, linhas[k])
                and x["data_assinatura"] == linhas[k]["data_assinatura"]
                and {_numero(linhas[j]) for j in grupo[k]} <= {"", numero}):
            _junta(grupo, i, k)
            if i > k:
                grupo[i].sort(reverse=True)
    return grupo


def _junta(grupo: list[list[int]], novo: int, antigo: int) -> None:
    if grupo[novo] is not grupo[antigo]:
        juntos = [*grupo[novo], *grupo[antigo]]
        for k in juntos:
            grupo[k] = juntos


def _retifica(grupo: list[list[int]], acima: list[list[int]], a: int, b: int) -> bool:
    """`a` e' de um termo que corrige o termo de `b`, em qualquer lancamento dele, e o contrario nao acontece."""
    def corrige(x: int, y: int) -> bool:
        return any(k in grupo[y] for k in acima[x])
    return grupo[a] is not grupo[b] and corrige(a, b) and not corrige(b, a)


def resolver(linhas: list[dict]) -> tuple[list[set], list[dict]]:
    """`linhas`: os aditivos do contrato na ordem em que foram gravados. Devolve, na mesma ordem, os campos que cada um
    perdeu para uma correcao, e os conflitos: duas correcoes do mesmo campo, a partir do mesmo termo, em que nenhuma
    corrige a outra. No conflito vale a gravada por ultimo, como se corrigisse a anterior.

    A data que outro termo assinado mudou e' a dele: relancar o termo antigo, antes ou depois, nao a traz de volta e nao
    e' conflito (`datas_de_outro_termo` avisa). No valor e' conflito: o retrato do lancamento (`valor_novo_centavos`)
    conta com o valor que ele traz.

    A diferenca (`cadeias_do_valor`) nao substitui nem e' substituida pelo termo que acerta: os dois contam, quantas forem. Mas o
    termo que ganhou um valor inteiro novo e uma diferenca lancada a parte e' conflito: uma nao contava com a outra. A
    diferenca de outro termo assinado (numero proprio) nao: ela e' o valor daquele termo.

    O valor de reajuste e' a excecao: quem conta e' o motor do reajuste (`reajuste.aditivo_de_reajuste`), que so' le' a
    correcao direta. Ele so' sai pela correcao direta, e o resto vira conflito."""
    acima = _acima(linhas)
    grupo = _relancados(linhas, acima)
    raiz, base = cadeias_do_valor(linhas, acima, grupo)
    sai: list[set] = [set() for _ in linhas]
    conflitos = []

    def tira(quem: int, de_quem: int, campo: str) -> bool:
        if campo == VALOR and linhas[de_quem]["natureza"] == "reajuste" and acima[quem][:1] != [de_quem]:
            return False
        sai[de_quem].add(campo)
        return True

    for campo in CAMPOS:
        valem: dict[int, list[int]] = {}        # termo de origem -> quem vale neste campo ate' aqui
        for i, x in enumerate(linhas):
            if x["cancelado_em"] or not traz(x, campo):
                continue
            origem = raiz[i] if campo == VALOR else acima[i][-1] if acima[i] else i
            vivos = valem.setdefault(origem, [])
            for j in list(vivos):
                if i in acima[j]:                                   # a correcao foi gravada antes do termo corrigido
                    if substitui(linhas[j], x, campo):
                        tira(j, i, campo)
                    continue
                if not substitui(x, linhas[j], campo):
                    continue
                if campo != VALOR and _retifica(grupo, acima, j, i):
                    sai[i].add(campo)
                    continue
                saiu = tira(i, j, campo)
                if saiu:
                    vivos.remove(j)
                if not saiu or (j not in acima[i] and (campo == VALOR or not _retifica(grupo, acima, i, j))):
                    conflitos.append({"campo": campo, "novo": i, "outro": j, "origem": origem,
                                      "acima": j in acima[i], "ficou": not saiu})
            if campo not in sai[i]:
                vivos.append(i)
        if campo != VALOR:
            continue
        for d, k in enumerate(base):
            if (k is None or not linhas[d][VALOR] or linhas[d]["cancelado_em"] or VALOR in sai[d] or VALOR not in sai[k]
                    or grupo[d] is not grupo[k]):
                continue
            inteiro = next((j for j in reversed(valem.get(raiz[k], [])) if VALOR not in sai[j]), None)
            if inteiro is None or inteiro > d:                      # o valor inteiro, dito depois, ja' conta com a diferenca
                sai[d].add(VALOR)
            if inteiro is not None:
                conflitos.append({"campo": VALOR, "novo": max(inteiro, d), "outro": min(inteiro, d), "origem": raiz[k],
                                  "acima": False, "ficou": inteiro < d})
    # o valor de reajuste que `novo` nao tirou pode ter saido depois, pela correcao direta (gravada ou datada mais tarde)
    return sai, [c for c in conflitos if c["campo"] not in sai[c["novo"]]
                 and not (c["ficou"] and c["campo"] in sai[c["outro"]])]


def sem_o_corrigido(linhas: list[dict], sai: list[set]) -> list[dict]:
    """As linhas sem o que a correcao levou: `trazia` sao os campos que cada uma tinha, `corrigido` os que perdeu,
    `acima` as chaves dos termos que ela corrige (`_acima`), `diferenca` se ela acerta o proprio termo pela diferenca (a de
    outro termo assinado, com numero proprio, e' o valor daquele termo)."""
    out, cadeias = [], _acima(linhas)
    grupo = _relancados(linhas, cadeias)
    _, base = cadeias_do_valor(linhas, cadeias, grupo)
    for a, perdeu, acima, k, juntos in zip(linhas, sai, cadeias, base, grupo):
        trazia = [k for k in CAMPOS if traz(a, k)]
        corrigido = [k for k in trazia if k in perdeu]
        out.append({**a, "trazia": trazia, "corrigido": corrigido, "diferenca": k in juntos, "acima": [linhas[k]["chave_cadastro"] for k in acima],
                    **{k: 0 if k == VALOR else None for k in corrigido}})
    return out


def _repete(x: dict, y: dict) -> bool:
    """O mesmo termo lancado duas vezes sem `corrige`: numero, data de assinatura e forma iguais, e os dois trazem prazo.
    A natureza quem confere e' `agrupar`."""
    return (mesmo_numero(x, y) and bool(x["data_assinatura"]) and x["data_assinatura"] == y["data_assinatura"]
            and mesma_forma(x, y) and bool((set(x["trazia"]) & set(y["trazia"])) - {VALOR}))


def _mesma_natureza(x: dict, y: dict) -> bool:
    return (x["natureza"] == "reajuste") == (y["natureza"] == "reajuste")


def valor_anulado(juntos: list[dict]) -> bool:
    """O termo cujo valor foi anulado, com zero (`anula_valor`) ou estornado por inteiro pela diferenca, e que nao traz outro."""
    valores = [x[VALOR] for x in juntos if x[VALOR]]
    if valores:
        return not sum(valores) and any(x["diferenca"] and x[VALOR] for x in juntos)
    return any(anula_valor(x) and not x["corrigido"] for x in juntos)


def agrupar(linhas: list[dict]) -> list[list[dict]]:
    """Os lancamentos (`sem_o_corrigido`, na ordem em que foram gravados) juntos por termo assinado, do mais novo ao mais
    antigo: a correcao com o termo que corrige (`_relancados`) e o repetido sem `corrige` (`_repete`). O acrescimo e o
    reajuste do mesmo termo sao gravados em dois lancamentos e continuam dois, a nao ser que o valor de um deles tenha
    sido anulado: entao era o mesmo termo, digitado com a natureza trocada."""
    grupo = _relancados(linhas, _acima(linhas))
    anulado = [valor_anulado([linhas[k] for k in g]) for g in grupo]
    for i, x in enumerate(linhas):
        for k in range(i):
            if _repete(x, linhas[k]) and (_mesma_natureza(x, linhas[k]) or anulado[i] or anulado[k]):
                _junta(grupo, i, k)
    return [[linhas[k] for k in g] for i, g in enumerate(grupo) if g[0] == i]


def que_descreve(juntos: list[dict]) -> dict:
    """O lancamento que diz a data de assinatura do termo (`juntos`: um grupo de `agrupar`, ja' `sem_o_corrigido`): o
    mais novo que, com os da mesma data, repete tudo o que os termos que ele corrige traziam. A correcao de uma parte so' nao muda a
    data: em geral ela leva a do dia do lancamento, e um pedido ainda sem resposta passaria por atendido. O que so'
    anula o valor, ou o acerta pela diferenca, nao descreve o termo, e o valor anulado nao precisa ser repetido."""
    anulado = valor_anulado(juntos)
    for x in juntos:
        if anula_valor(x) or x["diferenca"]:
            continue
        traziam = {k for y in juntos if y["chave_cadastro"] in x["acima"] for k in y["trazia"]}
        juntas = {k for y in juntos if y["data_assinatura"] == x["data_assinatura"] for k in y["trazia"]}
        if traziam - ({VALOR} if anulado else set()) <= juntas:
            return x
    return juntos[0]


def datas_diferentes(linhas: list[dict], sai: list[set]) -> list[tuple[list[str], str]]:
    """(chaves do termo, aviso) dos termos lancados com mais de uma data de assinatura, com a que vale. O lancamento sem
    data nao entra: o `validar` ja' o recusa."""
    out = []
    for juntos in agrupar(sem_o_corrigido(linhas, sai)):
        com_data = [x for x in juntos if not anula_valor(x) and not x["diferenca"]]
        vale = que_descreve(juntos)["data_assinatura"]
        if vale and len({x["data_assinatura"] for x in com_data if x["data_assinatura"]}) > 1:
            # o aditivo assinado na tela nao tem chave: sai pelo numero
            chaves = [str(x["chave_cadastro"] or x["numero"]) for x in reversed(com_data)]
            sem_numero = ("; se são termos diferentes, escreva o número de cada um"
                          if any(not _numero(x) for x in com_data) else "")
            out.append((chaves, f"{' e '.join(chaves)} são o mesmo termo com mais de uma data de assinatura; vale "
                                f"{vale[8:10]}/{vale[5:7]}/{vale[:4]}. Confira com o termo assinado: a correção repete a "
                                "data dele, e não a do dia do lançamento; para mudar a data, repete também tudo o que o "
                                "termo traz (valor e prazos)" + sem_numero))
    return out


def sem_numero_e_outra_data(linhas: list[dict]) -> list[str]:
    """O aviso do termo com numero que corrige um sem numero, de outra data de assinatura: contam como dois, e so' o numero
    do antigo diz se sao."""
    acima, out = _acima(linhas), []
    grupo = _relancados(linhas, acima)
    for i, x in enumerate(linhas):
        k = next(iter(acima[i]), None)
        if (k is None or not _numero(x) or any(_numero(linhas[j]) for j in grupo[k]) or not mesma_forma(x, linhas[k])
                or not x["data_assinatura"] or not linhas[k]["data_assinatura"]):
            continue
        este, antigo = x["chave_cadastro"], linhas[k]["chave_cadastro"]
        out.append(f"{este} corrige {antigo}, que está sem número e tem outra data de assinatura: contam como dois termos. "
                   f"Escreva no arquivo o número de {antigo}, mesmo já aplicado; se os dois são o mesmo termo, é o número "
                   f"de {este}")
    return out


def datas_de_outro_termo(linhas: list[dict], sai: list[set]) -> list[tuple[str, str]]:
    """(chave, aviso) do termo relancado que se cruza com outro termo assinado que o corrige: a data nova que ele traz e
    nao vale, porque vale a do outro, e o `corrige` que aponta o outro e tira o que ele dizia."""
    acima, out = _acima(linhas), []
    grupo = _relancados(linhas, acima)
    for i, x in enumerate(linhas):
        antes = [k for k in acima[i] if k in grupo[i]]
        if x["cancelado_em"] or not antes:
            continue
        chave = x["chave_cadastro"]
        for campo in [c for c in CAMPOS if c != VALOR and c in sai[i] and x[c] not in {linhas[k][c] for k in antes}]:
            vale = next((j for j, y in enumerate(linhas) if y[campo] and campo not in sai[j] and not y["cancelado_em"]
                         and i not in acima[j] and _retifica(grupo, acima, j, i)), None)
            if vale is not None:
                outro = linhas[vale]["chave_cadastro"]
                out.append((chave, f"{chave} traz {CAMPOS[campo]} diferente, mas vale o de {outro}, que é outro termo e "
                                   f"corrige essa data. Se o erro está em {outro}, registre a correção dele (corrige: "
                                   f"{outro}), com o número de {outro}"))
        for j in acima[i][:acima[i].index(antes[0])]:
            perdeu = [CAMPOS[c] for c in CAMPOS if c in sai[j] and traz(x, c) and traz(linhas[j], c)]
            if perdeu:
                outro, este = linhas[j]["chave_cadastro"], linhas[antes[0]]["chave_cadastro"]
                out.append((chave, f"{chave} tem o número de {este} e corrige {outro}, que é outro termo: deixa de valer o "
                                   f"que {outro} diz ({' e '.join(perdeu)}). Se {outro} está certo e {chave} ainda não foi "
                                   f"aplicado, use corrige: {este}"))
    return out


def repetidos_que_somam(linhas: list[dict], sai: list[set]) -> list[list[str]]:
    """As chaves dos lancamentos do mesmo termo, sem `corrige` entre eles, em que mais de um valor conta. Corrigir um deles
    nao tira o outro da conta: o aviso fica ate' sobrar um valor so'."""
    out = []
    for juntos in agrupar(sem_o_corrigido(linhas, sai)):
        contam = [x for x in reversed(juntos) if x[VALOR]]
        if len({(x["acima"] or [x["chave_cadastro"]])[-1] for x in contam}) > 1:        # o termo de origem de cada um
            out.append([x["chave_cadastro"] for x in contam])
    return out


def repetidos_com_outra_natureza(linhas: list[dict], sai: list[set]) -> list[tuple[list[str], bool]]:
    """(chaves, se os dois termos trazem valor) dos lancamentos com o mesmo numero, a mesma data e prazo, um de reajuste e
    outro nao, que contam como dois termos (`agrupar`): o acrescimo e o reajuste do mesmo termo, ou a natureza digitada
    errado e lancada de novo."""
    termos = agrupar(sem_o_corrigido(linhas, sai))
    return [([x["chave_cadastro"], y["chave_cadastro"]], any(a[VALOR] for a in um) and any(a[VALOR] for a in outro))
            for i, um in enumerate(termos) for outro in termos[i + 1:]
            for x, y in [next(((x, y) for x in um for y in outro if _repete(x, y)), (None, None))] if x is not None]


def valores_que_somam(linhas: list[dict], sai: list[set]) -> list[tuple[int, int]]:
    """(correcao, corrigido) que trazem valor e contam os dois: a natureza mudou e o numero nao e' o mesmo."""
    por_chave = {a["chave_cadastro"]: i for i, a in enumerate(linhas) if a["chave_cadastro"]}
    return [(i, j) for i, x in enumerate(linhas) if (j := por_chave.get(x["corrige_chave"])) is not None
            and traz(x, VALOR) and traz(linhas[j], VALOR) and not {VALOR} & (sai[i] | sai[j])
            and not substitui(x, linhas[j], VALOR)]


def _com_valor_abaixo(linhas: list[dict], i: int) -> int | None:
    """O termo com valor mais proximo na cadeia que o termo `i` corrige, ou None."""
    por_chave = {a["chave_cadastro"]: k for k, a in enumerate(linhas) if a["chave_cadastro"]}
    vistos, k = {i}, por_chave.get(linhas[i]["corrige_chave"])
    while k is not None and k not in vistos:
        if traz(linhas[k], VALOR):
            return k
        vistos.add(k)
        k = por_chave.get(linhas[k]["corrige_chave"])
    return None


def zero_sem_efeito(linhas: list[dict], sai: list[set]) -> list[int]:
    """Os que anulam o valor de um termo que nao tem valor, ou que nao podem substituir (outra natureza e outro numero)."""
    return [i for i, a in enumerate(linhas) if anula_valor(a)
            and ((k := _com_valor_abaixo(linhas, i)) is None or VALOR not in sai[k])]


def misto_sem_valor(linhas: list[dict]) -> list[int]:
    """Os mistos que corrigem um termo com valor e nao dizem o valor: o do corrigido continua contando."""
    return [i for i, a in enumerate(linhas) if a["tipo"] == "misto" and a["corrige_chave"] and not a[VALOR]
            and (k := _com_valor_abaixo(linhas, i)) is not None and linhas[k][VALOR]]


def _da_diferenca(linhas: list[dict], i: int) -> int | None:
    """A diferenca do proprio termo que a linha `i` corrige com o sinal contrario, ou None."""
    grupo = _relancados(linhas, _acima(linhas))
    raiz, base = cadeias_do_valor(linhas, None, grupo)
    k = base[i] if raiz[i] == i else None
    return k if k is not None and base[k] is not None and grupo[i] is grupo[k] is grupo[base[k]] else None


def recusa_da_diferenca(linhas: list[dict], i: int) -> str | None:
    """O que o `aplicar` nao aceita numa diferenca nova, ou na correcao de uma, porque nao da' para saber o que se quis: a
    que leva data (a data e o valor tem cadeias diferentes, e um `corrige` so' nao serve aos dois) e a de sinal contrario
    a outra diferenca."""
    x, grupo = linhas[i], _relancados(linhas, _acima(linhas))
    _, base = cadeias_do_valor(linhas, None, grupo)
    if not x[VALOR] or base[i] is None or grupo[i] is not grupo[base[i]]:
        return None
    if (k := _da_diferenca(linhas, i)) is not None:
        dele = linhas[k]["chave_cadastro"]
        return (f"o valor tem o sinal contrário ao da diferença {dele}. Para acertar a diferença, registre ela inteira, com o "
                f"sinal de {dele}. Para dizer o valor inteiro do termo, anule antes a diferença (aditivo_valor com corrige: "
                f"{dele} e delta_valor: 0,00) e corrija {linhas[base[k]]['chave_cadastro']}")
    if any(x[c] for c in CAMPOS if c != VALOR):
        return ("a diferença não leva data; no lugar deste, registre dois lançamentos: a diferença num aditivo_valor e a data "
                f"num aditivo_prazo, os dois com corrige: {x['corrige_chave']}")
    return None


def avisos_da_diferenca(linhas: list[dict], sai: list[set]) -> list[str]:
    """O que o `validar` diz da correcao de sinal contrario ao do valor corrigido quando ela pode nao ser o que se quis."""
    out, acima = [], _acima(linhas)
    for i, x in enumerate(linhas):
        k = _corrige_valor_de(linhas, acima, i)
        if k is None or x["cancelado_em"] or VALOR in sai[i] or x[VALOR] * linhas[k][VALOR] >= 0:
            continue
        este, dele = x["chave_cadastro"], linhas[k]["chave_cadastro"]
        if "reajuste" in (x["natureza"], linhas[k]["natureza"]):
            if VALOR in sai[k]:
                out.append(f"{este} corrige {dele} com o sinal contrário: onde há reajuste, a correção traz o valor inteiro "
                           "certo, não a diferença (para anular, delta_valor: 0,00)")
        elif _da_diferenca(linhas, i) is not None:
            out.append(f"{este} corrige a diferença {dele} com o sinal contrário ao dela, e os dois somam: confira o valor")
    for juntos in agrupar(sem_o_corrigido(linhas, sai)):
        inteiro = sum(x[VALOR] for x in juntos if not x["diferenca"])
        if inteiro * sum(x[VALOR] for x in juntos) < 0:
            este = next(x["chave_cadastro"] for x in juntos if x["diferenca"] and x[VALOR])
            out.append(f"{este} acerta o termo pela diferença e desconta mais do que ele soma: confira o valor (para anular, "
                       "delta_valor: 0,00)")
    return out


def _valor_de_outro_termo(linhas: list[dict], outro: int, relancado: int, campo: str) -> bool:
    acima = _acima(linhas)
    return campo == VALOR and _retifica(_relancados(linhas, acima), acima, outro, relancado)


def correcoes_por_parte(linhas: list[dict], x: dict) -> str | None:
    """O que registrar no lugar da correcao `x`, ainda nao gravada, que lanca de novo um termo ja' acertado em separado (o
    valor num lancamento, o prazo em outro): nenhum `corrige` so' alcanca os dois, e cada parte aponta o lancamento que
    hoje a diz. None quando uma correcao so' resolve, quando nem em partes ela entraria, e no termo que retifica outro (em
    partes ele sairia duas vezes na carta). `linhas`: as outras."""
    n, x = len(linhas), {**x, "chave_cadastro": None}
    acima = _acima([*linhas, x])
    juntos = [k for k in _relancados([*linhas, x], acima)[n] if k != n]         # do lancamento mais novo ao mais antigo
    if not juntos:
        return None
    sai, _ = resolver(linhas)
    _, base = cadeias_do_valor(linhas)
    onde: dict[str, list[str]] = {}
    for campo in (c for c in CAMPOS if traz(x, c)):
        trazem = [k for k in juntos if traz(linhas[k], campo) and not linhas[k]["cancelado_em"]]
        valem = [k for k in trazem if campo not in sai[k]]
        if campo == VALOR:          # o valor inteiro nao entra no lugar da diferenca, nem no do zero que a anulou
            if any(linhas[k][VALOR] and base[k] in juntos for k in valem):
                return None
            trazem, valem = ([k for k in ks if base[k] not in juntos] for ks in (trazem, valem))
        if campo == VALOR and trazem and not valem:         # outro termo ja' o mudou: `recusa` manda tirar o valor
            return None
        k = next(iter(valem or trazem), acima[n][0])        # a data que outro termo mudou e' a dele: repeti-la nao a troca
        onde.setdefault(linhas[k]["chave_cadastro"], []).append(campo)

    def entram(novas: list[dict]) -> bool:
        _, conflitos = resolver([*linhas, *novas])
        return all(max(c["novo"], c["outro"]) < n for c in conflitos)

    def parte(chave: str, campos: list[str]) -> dict:
        return {**x, "corrige_chave": chave, "tipo": "prazo" if VALOR not in campos else "valor" if campos == [VALOR] else "misto",
                **{c: 0 if c == VALOR else None for c in CAMPOS if c not in campos}}
    if (len(onde) < 2 or any(entram([{**x, "corrige_chave": chave}]) for chave in onde)
            or not entram([parte(chave, campos) for chave, campos in onde.items()])):
        return None
    return ("uma correção para cada parte, todas com o número e a data certa deste termo: "
            + "; ".join(f"{' e '.join(CAMPOS[c] for c in campos)} (corrige: {chave})" for chave, campos in onde.items()))


def data_por_parte(linhas: list[dict], chave: str) -> str | None:
    """`correcoes_por_parte` para quem quer mudar a data de assinatura do termo `chave`, o que pede repetir tudo o que ele
    traz (menos o valor anulado)."""
    i = next((k for k, a in enumerate(linhas) if a["chave_cadastro"] == chave), None)
    if i is None:
        return None
    sai, _ = resolver(linhas)
    juntos = _relancados(linhas, _acima(linhas))[i]
    tudo = {c: ("repetida" if any(linhas[k][c] for k in juntos) else None) for c in CAMPOS if c != VALOR}
    tudo[VALOR] = int(any(linhas[k][VALOR] and VALOR not in sai[k] for k in juntos))
    return correcoes_por_parte(linhas, {**linhas[i], "corrige_chave": chave, "tipo": "misto", **tudo})


def _sem(linhas: list[dict], i: int) -> list[dict]:
    return [a for k, a in enumerate(linhas) if k != i]


def _anule_a_diferenca(linhas: list[dict], c: dict) -> str | None:
    """O que fazer quando `novo` traz o valor inteiro do que `outro` ja' acertou pela diferenca. Mandar corrigir `outro` nao
    serve: o valor inteiro entraria no lugar da diferenca."""
    raiz, base = cadeias_do_valor(linhas)
    if c["campo"] != VALOR or c["acima"] or base[c["outro"]] is None or raiz[c["novo"]] != raiz[base[c["outro"]]]:
        return None
    outro = linhas[c["outro"]]["chave_cadastro"]
    return f"anule antes a diferença (aditivo_valor com corrige: {outro} e delta_valor: 0,00)"


def recusa(linhas: list[dict], c: dict) -> str:
    """O conflito dito a quem esta' gravando a correcao `novo`."""
    outro, origem = linhas[c["outro"]]["chave_cadastro"], linhas[c["origem"]]["chave_cadastro"]
    if _valor_de_outro_termo(linhas, c["outro"], c["novo"], c["campo"]):
        return (f"{outro} é outro termo e já mudou o valor de {linhas[c['novo']]['corrige_chave']}; tire o valor desta "
                f"correção. Se o erro está no valor de {outro}, registre a correção dele, com o número de {outro}")
    if antes := _anule_a_diferenca(linhas, c):
        return f"{outro} já acerta o valor de {origem} pela diferença; para dizer o valor inteiro, {antes}"
    if partes := correcoes_por_parte(_sem(linhas, c["novo"]), linhas[c["novo"]]):
        return f"o termo já foi acertado em partes; no lugar desta, registre {partes}"
    if c["acima"]:
        return f"{CAMPOS[c['campo']]} que vale é o de {outro}; corrija esse termo (corrige: {outro})"
    return f"{outro} já corrige {CAMPOS[c['campo']]} de {origem}; corrija a correção (corrige: {outro})"


def aviso(linhas: list[dict], c: dict) -> str:
    """O conflito dito no `validar`, que nao sabe o que ja' foi aplicado."""
    novo, outro = linhas[c["novo"]]["chave_cadastro"], linhas[c["outro"]]["chave_cadastro"]
    if antes := _anule_a_diferenca(linhas, c):
        return (f"{outro} acerta o valor de {linhas[c['origem']]['chave_cadastro']} pela diferença, e {novo} traz o valor "
                f"inteiro: vale o de {novo}. Se {novo} ainda não foi aplicado, {antes}")
    if c["campo"] == VALOR and c["ficou"] and not c["acima"] and cadeias_do_valor(linhas)[1][c["novo"]] is not None:
        return (f"{novo} acerta pela diferença o valor de {linhas[c['origem']]['chave_cadastro']}, que {outro} já trocou: os "
                f"dois contam. Se {novo} ainda não foi aplicado, use corrige: {outro}")
    partes = correcoes_por_parte(_sem(linhas, c["novo"]), linhas[c["novo"]])
    no_lugar = f"registre, no lugar dele, {partes}" if partes else None
    if c["acima"]:
        return (f"{novo} corrige {linhas[c['novo']]['corrige_chave']}, e {CAMPOS[c['campo']]} que vale é o de {outro}: "
                f"os dois contam. Se {novo} ainda não foi aplicado, {no_lugar or f'use corrige: {outro}'}")
    for este, dele in ((c["novo"], c["outro"]), (c["outro"], c["novo"])):
        if _valor_de_outro_termo(linhas, dele, este, c["campo"]):
            este, dele = linhas[este]["chave_cadastro"], linhas[dele]["chave_cadastro"]
            return (f"{dele} é outro termo e muda o valor que {este} também traz; vale o gravado por último. Se {este} "
                    f"ainda não foi aplicado, tire o valor dele")
    return (f"{outro} e {novo} corrigem {CAMPOS[c['campo']]} de {linhas[c['origem']]['chave_cadastro']}; vale a gravada "
            f"por último. Se {novo} ainda não foi aplicado, "
            + (no_lugar or f"a correção da correção corrige a correção (corrige: {outro})"))

"""Busca unica do topo (issue #819): GET /api/busca. Obras, medicoes e processos ficticios (repositorio publico);
nomes de obra e de orgao publico podem (docs/adr/0011)."""
import pytest

from app import auth, busca, db, medicoes, permissoes
from tests.conftest import novo_contrato

SENHA = "senha-forte-123"
BASE = {"objeto": "Pavimentação", "valor_original": "1.000.000,00", "vigencia_fim": "2027-12-31"}


def _entrar(client, perfil):
    conn = db.get_conn()
    auth.criar_usuario(conn, perfil.title(), f"{perfil}@exemplo.com.br", SENHA, perfil)
    conn.close()
    r = client.post("/api/auth/login", json={"email": f"{perfil}@exemplo.com.br", "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    return client


def _obra(apelido, instrumento, orgao="SINFRA-MT"):
    cid = novo_contrato({**BASE, "orgao": orgao, "numero_instrumento": instrumento})
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE contratos SET nome_curto=? WHERE id=?", (apelido, cid))
    conn.close()
    return cid


def _medicao(cid, numero, competencia, tipo="execucao"):
    conn = db.get_conn()
    try:
        return medicoes.criar(conn, None, {"contrato_id": cid, "numero": numero, "tipo": tipo, "competencia": competencia})
    finally:
        conn.close()


def _processo(numero, nome, contrato_id=None, complemento=None, codigo=None):
    conn = db.get_conn()
    with db.mutacao(conn):
        pid = conn.execute("INSERT INTO siga_processos (codigo, numero, nome, contrato_id, complemento) VALUES (?,?,?,?,?)",
                           (codigo, numero, nome, contrato_id, complemento)).lastrowid
    conn.close()
    return pid


@pytest.fixture
def cenario():
    mt = _obra("MT-388", "900/2025/00/00-SINFRA")
    cox = _obra("Coxipó 3ª Etapa", "901/2024/PMC", orgao="Prefeitura de Cuiabá")
    _obra("Deciolândia", "915/2022/00/00-SINFRA")
    m15 = _medicao(mt, 15, "2026-10")
    r15 = _medicao(mt, 15, "2026-10", "reajuste")
    c15 = _medicao(cox, 15, "2026-02")
    _medicao(cox, 14, "2026-01")
    p1 = _processo("SINFRA-PRO-2026/00123", "15ª Medição - MT-388 - Processo Alfa")
    p2 = _processo(None, "Processo Beta", contrato_id=mt, complemento="Pedido de paralisação", codigo="XYZ999")
    return {"mt": mt, "cox": cox, "m15": m15, "r15": r15, "c15": c15, "p1": p1, "p2": p2}


def _q(client, q):
    r = client.get("/api/busca", params={"q": q})
    assert r.status_code == 200, r.text
    return r.json()


def test_sem_login_nega(client):
    assert client.get("/api/busca", params={"q": "x"}).status_code == 401


def test_obra_por_nome_sem_acento_e_sem_caixa(client, cenario):
    _entrar(client, "engenharia")
    for q in ("coxipo", "COXIPÓ", "coxipó 3ª"):
        obras = _q(client, q)["obras"]
        assert [o["id"] for o in obras["itens"]] == [cenario["cox"]] and obras["total"] == 1
    o = _q(client, "coxipo")["obras"]["itens"][0]
    # so' o que a linha do resultado desenha: o instrumento nao sai (a tela nao o usa)
    assert o == {"id": cenario["cox"], "nome": "Coxipó 3ª Etapa", "contratante": "Prefeitura de Cuiabá", "orgao_sub": None}


def test_obra_pela_sigla_com_ou_sem_hifen_e_pelo_instrumento(client, cenario):
    _entrar(client, "engenharia")
    for q in ("MT-388", "mt388", "mt 388", "900/2025"):
        assert [o["id"] for o in _q(client, q)["obras"]["itens"]] == [cenario["mt"]], q


@pytest.mark.parametrize("traco", ["·", "–", "—", "-", "|"])
def test_nome_colado_como_a_tela_escreve_acha_a_obra_e_a_medicao(client, cenario, traco):
    """O titulo da pagina da obra e o da medicao levam o ponto do meio, que era lido como uma palavra a achar."""
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE contratos SET numero_curto='900/2025', nome_exibicao='Rodovia MT-388' WHERE id=?", (cenario["mt"],))
    conn.close()
    _entrar(client, "engenharia")
    assert [o["id"] for o in _q(client, f"900/2025 {traco} Rodovia MT-388")["obras"]["itens"]] == [cenario["mt"]]
    r = _q(client, f"15ª Medição {traco} 900/2025 {traco} Rodovia MT-388")
    assert cenario["m15"] in [m["id"] for m in r["medicoes"]["itens"]]
    assert _q(client, traco)["obras"]["total"] == 0


def test_so_o_numero_nao_acha_obra_pelo_instrumento(client, cenario):
    _entrar(client, "engenharia")
    assert _q(client, "15")["obras"]["total"] == 0              # "915/2022" nao e' a 15ª
    assert [o["nome"] for o in _q(client, "915/2022")["obras"]["itens"]] == ["Deciolândia"]


def test_numero_de_medicao_em_varias_obras(client, cenario):
    _entrar(client, "engenharia")
    for q in ("15", "15ª", "15a", "medição 15"):
        med = _q(client, q)["medicoes"]
        assert {m["id"] for m in med["itens"]} == {cenario["m15"], cenario["r15"], cenario["c15"]}, q
        assert med["total"] == 3
    primeira = _q(client, "15")["medicoes"]["itens"][0]       # a competencia mais nova vem antes
    assert primeira == {"id": cenario["m15"], "contrato_id": cenario["mt"], "titulo": "15ª Medição",
                        "competencia": "2026-10", "obra": "MT-388", "contratante": "SINFRA-MT", "estado": "prevista"}   # recem-criada


def test_numero_de_medicao_com_a_obra_e_o_tipo(client, cenario):
    _entrar(client, "engenharia")
    assert [m["id"] for m in _q(client, "MT-388 15")["medicoes"]["itens"]] == [cenario["m15"], cenario["r15"]]
    assert [m["id"] for m in _q(client, "coxipo 15ª")["medicoes"]["itens"]] == [cenario["c15"]]
    assert [m["id"] for m in _q(client, "reajuste 15")["medicoes"]["itens"]] == [cenario["r15"]]
    assert _q(client, "MT-388 99")["medicoes"] == {"itens": [], "total": 0}


def test_medicao_prevista_cancelada_ou_desistida_continua_no_resultado_com_o_estado(client, cenario):
    """Revisao da #819 (ajuste 4): a medicao que nao anda aparece, com o estado na linha; a viva vem com nulo."""
    _entrar(client, "engenharia")
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (cenario["c15"],))
        conn.execute("UPDATE medicoes SET estado='desistida' WHERE id=?", (cenario["r15"],))
        conn.execute("UPDATE medicoes SET estado='boletim_recebido' WHERE id=?", (cenario["m15"],))
    conn.close()
    previsto = _medicao(cenario["mt"], 16, "2026-11")
    estados = {m["id"]: m["estado"] for m in _q(client, "15")["medicoes"]["itens"]}
    assert estados == {cenario["m15"]: None, cenario["r15"]: "desistida", cenario["c15"]: "cancelada"}
    assert _q(client, "MT-388 16")["medicoes"]["itens"][0]["id"] == previsto
    assert _q(client, "MT-388 16")["medicoes"]["itens"][0]["estado"] == "prevista"


def test_processo_pelo_numero_e_pelo_assunto(client, cenario):
    _entrar(client, "engenharia")
    for q in ("00123", "SINFRA-PRO-2026/00123", "sinfra-pro-2026/00123"):
        assert [p["id"] for p in _q(client, q)["processos"]["itens"]] == [cenario["p1"]], q
    # o nome montado (obra e assunto), o mesmo da tela SIGA
    paralisacao = _q(client, "paralisacao")["processos"]["itens"]
    assert paralisacao == [{"id": cenario["p2"], "numero": None, "assunto": "MT-388 · Pedido de paralisação"}]


def test_sem_resultado_volta_grupos_vazios(client, cenario):
    _entrar(client, "admin")
    vazio = {"itens": [], "total": 0}
    todos_vazios = {"obras": vazio, "medicoes": vazio, "processos": vazio, "notas": vazio, "entidades": vazio}
    assert _q(client, "xyzw") == todos_vazios
    assert _q(client, "   ") == todos_vazios


def test_limite_por_grupo_com_o_total(client):
    _entrar(client, "admin")
    for i in range(busca.LIMITE + 3):
        _obra(f"Obra Teste {i}", f"{i:03d}/2026/TESTE")
    obras = _q(client, "obra teste")["obras"]
    assert len(obras["itens"]) == busca.LIMITE and obras["total"] == busca.LIMITE + 3


def test_pergunta_longa_demais_e_recusada(client):
    _entrar(client, "admin")
    assert client.get("/api/busca", params={"q": "x" * (busca.MAX_PERGUNTA + 1)}).status_code == 422


@pytest.mark.parametrize("perfil,ve,sem_ver_siga", [("admin", True, False), ("engenharia", True, False),
                                                   ("diretoria", True, False), ("diretoria", False, True)])
def test_processo_so_para_quem_abre_o_siga(client, cenario, monkeypatch, perfil, ve, sem_ver_siga):
    """Risco de auth (#819, #829): os processos sao de quem tem `ver_siga`. Desde 19/11/2026 a diretoria tem (so' para
    ler); o perfil sem a permissao (simulado tirando-a da diretoria) nao recebe o grupo, nem a contagem dele."""
    if sem_ver_siga:
        monkeypatch.setitem(permissoes.PERFIS, perfil, permissoes.PERFIS[perfil] - {permissoes.VER_SIGA})
    _entrar(client, perfil)
    for q in ("15", "00123", "MT-388", "paralisacao", "xyzw", ""):
        corpo = _q(client, q)
        assert ("processos" in corpo) is ve, (perfil, q)
        assert "SINFRA-PRO" not in str(corpo) or ve
    # obras e medicoes: todo perfil abre (a diretoria chega a' medicao pela obra)
    corpo = _q(client, "MT-388 15")
    assert [m["id"] for m in corpo["medicoes"]["itens"]] == [cenario["m15"], cenario["r15"]]
    assert [o["id"] for o in _q(client, "MT-388")["obras"]["itens"]] == [cenario["mt"]]


def test_nao_sai_valor_em_reais(client, cenario):
    _entrar(client, "admin")
    corpo = _q(client, "15")
    texto = str(corpo)
    assert "centavos" not in texto and "valor" not in texto


def test_ve_siga_segue_as_permissoes():
    assert busca.ve_siga("admin") and busca.ve_siga("engenharia") and busca.ve_siga("diretoria")
    assert not busca.ve_siga("desconhecido")


def test_ler_pergunta():
    assert busca.ler_pergunta("MT-388 15ª")["numero"] == 15
    assert busca.ler_pergunta("MT-388 15ª")["da_obra"] == ["mt-388"]
    assert busca.ler_pergunta("Reajuste da 7ª medição") == {
        "palavras": ["reajuste", "da", "7a", "medicao"], "numero": 7, "tipo": "reajuste", "da_obra": []}
    assert busca.ler_pergunta("coxipo")["numero"] is None


# --- notas e entidades (03/12/2026) ---------------------------------------------------------------------------
# Numero de nota, CNPJ e razao social inventados (CNPJ sintetico com DV valido); os valores, idem.

def _nota(numero_texto, medicao_id=None, emissao="2026-10-20", desfeita=False, coligada=1):
    conn = db.get_conn()
    with db.mutacao(conn):
        nid = conn.execute("INSERT INTO notas_fiscais (coligada, numero, numero_int, emissao, valor_centavos, situacao, "
                           "origem) VALUES (?, ?, ?, ?, 123456, 'ativa', 'pdf')",
                           (coligada, numero_texto, int(numero_texto), emissao)).lastrowid
        if medicao_id is not None:
            conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, desfeita_em) "
                         "VALUES (?, ?, 123456, 'manual', ?)", (medicao_id, nid, "2026-10-21 10:00:00" if desfeita else None))
    conn.close()
    return nid


def _entidade(nome, cnpj, papel="consorcio", ativo=1, nome_curto=None):
    conn = db.get_conn()
    with db.mutacao(conn):
        eid = conn.execute("INSERT INTO entidades (nome, cnpj, papel, ativo, nome_curto) VALUES (?,?,?,?,?)",
                           (nome, cnpj, papel, ativo, nome_curto)).lastrowid
    conn.close()
    return eid


def test_nota_pelo_numero_com_a_medicao_e_a_obra(client, cenario):
    _entrar(client, "engenharia")
    nid = _nota("000004321", cenario["m15"])
    _nota("4321", cenario["c15"], desfeita=True)        # alocacao desfeita: fora
    _nota("4321")                                       # sem alocacao: fora
    for q in ("4321", "000004321", "NF 4321", "nota fiscal 4321", "nº 4321"):
        notas = _q(client, q)["notas"]
        assert notas["total"] == 1, q
        assert notas["itens"] == [{"id": nid, "numero": "4321", "medicao_id": cenario["m15"],
                                   "contrato_id": cenario["mt"], "medicao": "15ª Medição", "obra": "MT-388",
                                   "emissao": "2026-10-20"}], q
    assert _q(client, "MT-388 4321")["notas"]["total"] == 1
    assert _q(client, "Coxipo 4321")["notas"]["total"] == 0      # as outras palavras filtram a obra
    assert _q(client, "432")["notas"]["total"] == 0              # o numero inteiro, nao um pedaco
    # a nota ligada so' ao reajuste diz o tipo, como o grupo das medicoes (`medicoes.titulo`)
    _nota("4400", cenario["r15"])
    assert [n["medicao"] for n in _q(client, "4400")["notas"]["itens"]] == ["Reajuste da 15ª Medição"]


def test_nota_partilhada_sai_uma_vez_com_a_execucao(client, cenario):
    _entrar(client, "admin")
    conn = db.get_conn()
    nid = _nota("5555", cenario["r15"])
    with db.mutacao(conn):
        conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem) "
                     "VALUES (?, ?, 1000, 'manual')", (cenario["m15"], nid))
    conn.close()
    notas = _q(client, "5555")["notas"]
    assert notas["total"] == 1 and notas["itens"][0]["medicao_id"] == cenario["m15"]


def test_nota_sem_valor_em_reais_e_para_todo_perfil(client, cenario):
    _nota("7777", cenario["m15"])
    _entrar(client, "diretoria")
    corpo = _q(client, "7777")
    assert corpo["notas"]["total"] == 1
    assert "centavos" not in str(corpo) and "valor" not in str(corpo) and "123456" not in str(corpo)


def test_nota_de_qualquer_coligada_pelo_indice(client, cenario):
    """O numero repete entre coligadas do RM (a Lotufo e o consorcio): as duas notas saem. E a consulta vai pelo indice
    (coligada, numero_int), sem ler a tabela das notas inteira (acabamento da moldura, 04/12/2026)."""
    _entrar(client, "engenharia")
    da_lotufo = _nota("6100", cenario["m15"], emissao="2026-10-20")
    do_consorcio = _nota("6100", cenario["c15"], emissao="2026-10-22", coligada=7)
    _nota("6101", cenario["m15"], coligada=9)                   # outra coligada, outro numero: fora
    notas = _q(client, "6100")["notas"]
    assert [n["id"] for n in notas["itens"]] == [do_consorcio, da_lotufo] and notas["total"] == 2

    conn = db.get_conn()
    consultas: list[str] = []
    conn.set_trace_callback(consultas.append)
    try:
        busca._notas(conn, ["6100"], {o["id"]: o for o in busca._obras(conn)})
        sql = next(s for s in consultas if "FROM notas_fiscais n" in s)
        conn.set_trace_callback(None)
        plano = " ".join(r["detail"] for r in conn.execute("EXPLAIN QUERY PLAN " + sql))
    finally:
        conn.close()
    assert "idx_nf_coligada_numero" in plano and "SCAN n " not in f"{plano} ", plano


def test_nota_sem_nenhuma_nota_no_banco(client, cenario):
    _entrar(client, "engenharia")
    assert _q(client, "6100")["notas"] == {"itens": [], "total": 0}


def test_limite_das_notas_com_o_total(client, cenario):
    _entrar(client, "admin")
    for _ in range(busca.LIMITE + 2):
        _nota("8888", cenario["m15"])
    notas = _q(client, "8888")["notas"]
    assert len(notas["itens"]) == busca.LIMITE and notas["total"] == busca.LIMITE + 2


def test_entidade_pelo_nome_e_pelo_cnpj(client, cenario):
    _entrar(client, "engenharia")
    eid = _entidade("Consórcio Alfa Beta", "11444777000161", nome_curto="Alfa Beta")
    _entidade("Construtora Gama Ltda", "12345678000195", papel="consorciada", ativo=0)     # inativa: fora
    item = {"id": eid, "nome": "Consórcio Alfa Beta", "cnpj": "11.444.777/0001-61", "papel": "consorcio"}
    for q in ("consorcio alfa", "ALFA", "beta consórcio", "11444777000161", "11.444.777/0001-61", "1144", "11.44",
              "0001-61", "444.777", "44777000"):
        assert _q(client, q)["entidades"] == {"itens": [item], "total": 1}, q
    assert _q(client, "gama")["entidades"]["total"] == 0
    assert _q(client, "114")["entidades"]["total"] == 0          # CNPJ so' a partir de 4 digitos
    assert _q(client, "12345678")["entidades"]["total"] == 0     # o da inativa


def test_numero_curto_sem_pontuacao_so_pelo_comeco_do_cnpj(client, cenario):
    """Sem ruido (acabamento da moldura, 04/12/2026): "3004" (nota, contrato), "0404" ou "0001" (a filial de quase todo
    CNPJ) nao listam a entidade que tem o numero no meio do CNPJ; o comeco do CNPJ, a pontuacao ou a raiz inteira, sim.
    CNPJ ficticio da lista de excecoes do vazamento (raiz 31.3xx)."""
    _entrar(client, "engenharia")
    eid = _entidade("Consórcio Rodovia Norte", "31300404000124")   # 31.300.404/0001-24: "3004" e "0404" no meio
    for q in ("3004", "0404", "0001", "3004040"):
        assert _q(client, q)["entidades"]["total"] == 0, q
    for q in ("3130", "31.30", "31300404", "30040400", "300.404", "0404/0001", "0001-24"):
        assert [e["id"] for e in _q(client, q)["entidades"]["itens"]] == [eid], q


def test_entidade_para_todo_perfil(client, cenario):
    _entidade("Consórcio Delta", "11444777000161")
    for perfil in ("diretoria", "engenharia", "admin"):
        _entrar(client, perfil)
        assert [e["nome"] for e in _q(client, "delta")["entidades"]["itens"]] == ["Consórcio Delta"], perfil

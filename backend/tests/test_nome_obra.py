"""O nome com que a obra aparece nas telas (`app.nome_obra`, migracao 101): "numero curto · tipo + nome", em lugar
proprio, com o `nome_curto` intacto como chave do cadastro e nome do que sai para fora. Obras e orgao ficticios."""
import pytest

from app import (auth, avisos, busca, carga_medicoes, contratos, db, medicoes, nome_obra, planilha_envio, pleitos,
                 protocolo, siga)
from tests.conftest import novo_contrato

SENHA = "senha-forte-123"
BASE = {"objeto": "Pavimentação", "valor_original": "1.000.000,00", "vigencia_fim": "2027-12-31", "orgao": "SINFRA-MT"}


def _obra(apelido, instrumento, numero_curto=None, nome_exibicao=None):
    cid = novo_contrato({**BASE, "numero_instrumento": instrumento})
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("UPDATE contratos SET nome_curto=?, numero_curto=?, nome_exibicao=? WHERE id=?",
                     (apelido, numero_curto, nome_exibicao, cid))
    conn.close()
    return cid


@pytest.fixture
def obras(client):
    """Uma obra com nome de exibicao e uma sem (a que aparece como antes)."""
    return {"nova": _obra("Vila Alfa", "901/2025/00/00-EXEMPLO", "901/2025", "Pavimentação Vila Alfa"),
            "antiga": _obra("Ponte Beta", "902/2024/00/00-EXEMPLO")}


def _entrar(client, perfil="admin"):
    conn = db.get_conn()
    auth.criar_usuario(conn, perfil.title(), f"{perfil}@exemplo.com.br", SENHA, perfil)
    conn.close()
    r = client.post("/api/auth/login", json={"email": f"{perfil}@exemplo.com.br", "senha": SENHA})
    assert r.status_code == 200, r.text
    client.cookies.set("sessao", r.cookies.get("sessao") or client.cookies.get("sessao"))
    return client


# --- as funcoes -----------------------------------------------------------------------------------------------

COM = {"nome_curto": "Vila Alfa", "numero_instrumento": "901/2025/00/00-EXEMPLO", "numero_curto": "901/2025",
       "nome_exibicao": "Pavimentação Vila Alfa"}
SEM = {"nome_curto": "Ponte Beta", "numero_instrumento": "902/2024/00/00-EXEMPLO", "numero_curto": None,
       "nome_exibicao": None}


def test_obra_com_nome_de_exibicao_aparece_como_numero_e_nome():
    assert nome_obra.exibicao(COM) == "901/2025 · Pavimentação Vila Alfa"
    assert nome_obra.partes(COM) == ("901/2025", "Pavimentação Vila Alfa")
    # as duas partes vao separadas para a tela: o nome inteiro e a parte dele que fica em cinza
    assert nome_obra.campos(COM) == {"obra": "901/2025 · Pavimentação Vila Alfa", "obra_numero": "901/2025"}


def test_obra_sem_nome_de_exibicao_aparece_como_antes():
    assert nome_obra.campos(SEM) == {"obra": "Ponte Beta", "obra_numero": None}
    sem_apelido = {**SEM, "nome_curto": None}
    assert nome_obra.campos(sem_apelido) == {"obra": "902/2024/00/00-EXEMPLO", "obra_numero": None}


@pytest.mark.parametrize("numero, nome", [("901/2025", None), (None, "Pavimentação Vila Alfa"), ("901/2025", ""), ("", "X")])
def test_uma_parte_so_nao_e_nome_de_exibicao(numero, nome):
    assert nome_obra.campos({**COM, "numero_curto": numero, "nome_exibicao": nome}) == {"obra": "Vila Alfa", "obra_numero": None}


def test_o_nome_curto_continua_sendo_o_que_sai_para_fora_e_a_chave_do_cadastro():
    assert nome_obra.curto(COM) == "Vila Alfa"
    # carta, e-mail e nome de arquivo (a barra de "901/2025" nem cabe em nome de arquivo)
    assert pleitos._obra(COM) == "Vila Alfa" and protocolo._obra(COM) == "Vila Alfa"


def test_falta_de_coluna_no_select_e_erro_e_nao_nome_antigo_calado():
    with pytest.raises(KeyError):
        nome_obra.exibicao({"nome_curto": "Vila Alfa", "numero_instrumento": "901/2025/00/00-EXEMPLO"})


def test_o_sql_diz_o_mesmo_que_o_python(obras):
    conn = db.get_conn()
    try:
        _obra(None, "903/2023/00/00-EXEMPLO")                               # sem apelido: o instrumento
        _obra("So Numero", "904/2023/00/00-EXEMPLO", "904/2023", None)      # uma parte so': como antes
        _obra("Vazio", "905/2023/00/00-EXEMPLO", "", "")
        linhas = conn.execute(f"SELECT c.id, {nome_obra.COLUNAS}, {nome_obra.SQL} FROM contratos c ORDER BY c.id").fetchall()
        assert len(linhas) == 5
        for r in linhas:
            assert {"obra": r["obra"], "obra_numero": r["obra_numero"]} == nome_obra.campos(r)
        assert nome_obra.do_contrato(conn, obras["nova"]) == "901/2025 · Pavimentação Vila Alfa"
        assert nome_obra.do_contrato(conn, obras["antiga"]) == "Ponte Beta"
        assert nome_obra.do_contrato(conn, None) is None and nome_obra.do_contrato(conn, 99999) is None
    finally:
        conn.close()


# --- a migracao -----------------------------------------------------------------------------------------------

def test_migracao_101_so_acrescenta_as_colunas_e_roda_de_novo_sem_perder_nada(obras):
    conn = db.get_conn()
    try:
        antes = [tuple(r) for r in conn.execute("SELECT * FROM contratos ORDER BY id")]
        assert {"numero_curto", "nome_exibicao"} <= {r[1] for r in conn.execute("PRAGMA table_info(contratos)")}
        # a migracao reaplicada (falha no meio de uma subida) nao apaga o que o cadastro gravou nem repete a coluna
        conn.execute("DELETE FROM schema_migrations WHERE nome='101_nome_exibicao_obra.sql'")
        conn.commit()
        db.migrate(conn)
        assert [tuple(r) for r in conn.execute("SELECT * FROM contratos ORDER BY id")] == antes
        assert conn.execute("SELECT 1 FROM schema_migrations WHERE nome='101_nome_exibicao_obra.sql'").fetchone()
    finally:
        conn.close()


# --- as telas -------------------------------------------------------------------------------------------------

def test_lista_e_cabecalho_da_obra_trazem_o_nome_e_o_numero(client, obras):
    _entrar(client)
    por_id = {c["id"]: c for c in client.get("/api/contratos").json()}
    assert (por_id[obras["nova"]]["obra"], por_id[obras["nova"]]["obra_numero"]) == ("901/2025 · Pavimentação Vila Alfa", "901/2025")
    assert (por_id[obras["antiga"]]["obra"], por_id[obras["antiga"]]["obra_numero"]) == ("Ponte Beta", None)
    assert por_id[obras["nova"]]["nome_curto"] == "Vila Alfa"            # a chave nao mudou
    cab = client.get(f"/api/contratos/{obras['nova']}/cabecalho").json()
    assert (cab["obra"], cab["obra_numero"]) == ("901/2025 · Pavimentação Vila Alfa", "901/2025")
    cab = client.get(f"/api/contratos/{obras['antiga']}/cabecalho").json()
    assert (cab["obra"], cab["obra_numero"]) == ("Ponte Beta", None)


def test_medicoes_mostram_a_obra_pelo_nome_novo(client, obras):
    _entrar(client)
    conn = db.get_conn()
    try:
        for cid in obras.values():
            medicoes.criar(conn, None, {"contrato_id": cid, "numero": 1, "tipo": "execucao", "competencia": "2026-10"})
    finally:
        conn.close()
    fila = client.get("/api/medicoes/fila").json()
    achadas = {(x["obra"], x["obra_numero"]) for chave in fila for x in (fila[chave] if isinstance(fila[chave], list) else [])
               if isinstance(x, dict) and "obra" in x}
    assert ("901/2025 · Pavimentação Vila Alfa", "901/2025") in achadas and ("Ponte Beta", None) in achadas
    assert not any(nome == "Vila Alfa" for nome, _ in achadas)            # o nome de antes nao aparece mais


def test_aviso_leva_o_nome_novo_na_obra_e_o_numero_a_parte(client, obras, monkeypatch):
    conn = db.get_conn()
    try:
        nome = avisos.obra(conn, obras["nova"])
        assert nome == "901/2025 · Pavimentação Vila Alfa"
        fonte = lambda c, hoje: [avisos.aviso("execucao_vencendo", "acao", f"{nome}: execução termina", obras["nova"], nome),
                                 avisos.aviso("execucao_vencendo", "acao", "Ponte Beta: execução termina", obras["antiga"],
                                              avisos.obra(c, obras["antiga"])),
                                 avisos.aviso("nota_divergente", "critico", "nota diverge")]
        monkeypatch.setattr(avisos, "FONTES", [fonte])
        lista = {a["contrato_id"]: a for a in avisos.listar(conn)}
        assert (lista[obras["nova"]]["obra"], lista[obras["nova"]]["obra_numero"]) == (nome, "901/2025")
        assert (lista[obras["antiga"]]["obra"], lista[obras["antiga"]]["obra_numero"]) == ("Ponte Beta", None)
        assert (lista[None]["obra"], lista[None]["obra_numero"]) == (None, None)
        # o aviso sem data, na conferencia do admin, perde o nome inteiro do comeco (a obra tem coluna propria)
        sem = {p["contrato_id"]: p for p in avisos.sem_data(conn)}
        assert sem[obras["nova"]] == {"contrato_id": obras["nova"], "obra": nome, "obra_numero": "901/2025",
                                      "aviso": "execução termina"}
    finally:
        conn.close()


def test_busca_acha_pela_forma_antiga_pelo_numero_e_pelo_nome_novo(client, obras):
    _entrar(client, "engenharia")

    def ids(q):
        r = client.get("/api/busca", params={"q": q})
        assert r.status_code == 200, r.text
        return [o["id"] for o in r.json()["obras"]["itens"]]

    for q in ("vila alfa", "Vila Alfa",                 # o nome_curto, como sempre
              "901/2025", "901",                        # o numero do contrato, inteiro ou sem o ano
              "pavimentacao", "pavimentação vila",      # o tipo e o nome novos
              "901/2025/00/00-EXEMPLO"):                # o instrumento inteiro
        assert ids(q) == [obras["nova"]], q
    assert ids("ponte beta") == [obras["antiga"]] and ids("902/2024") == [obras["antiga"]]
    # o resultado mostra o nome novo; a obra sem ele, o de antes
    r = client.get("/api/busca", params={"q": "alfa"}).json()["obras"]["itens"]
    assert r == [{"id": obras["nova"], "nome": "901/2025 · Pavimentação Vila Alfa", "contratante": "SINFRA-MT", "orgao_sub": None}]
    # o numero solto so' acha a obra pelo numero do contrato inteiro: "90" nao e' a "901/2025", e a obra sem numero
    # curto continua fora ("902" e' pedaco do instrumento dela)
    assert ids("90") == [] and ids("902") == []
    # com palavra de medicao, tipo ou ordinal a pergunta e' so' de medicao, como antes: nao traz a obra pelo numero
    for q in ("901ª", "medição 901", "901 reajuste", "901ª medição"):
        assert ids(q) == [], q


def test_numero_do_contrato_sai_do_primeiro_grupo_de_digitos_do_numero_curto():
    assert [busca._numero_do_contrato(x) for x in ("082/2025", "CT 12-2024", "508.2025", "sem número", None)] == [
        82, 12, 508, None, None]


def test_busca_acha_o_processo_do_siga_pelo_nome_curto_da_obra(client, obras):
    _entrar(client)
    conn = db.get_conn()
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_processos (codigo, numero, nome, contrato_id, complemento) VALUES (?,?,?,?,?)",
                     ("ABC123", None, "Processo do robô", obras["nova"], "Pedido de paralisação"))
    conn.close()
    for q in ("vila alfa", "901/2025", "pavimentação"):
        itens = client.get("/api/busca", params={"q": q}).json()["processos"]["itens"]
        assert [p["assunto"] for p in itens] == ["901/2025 · Pavimentação Vila Alfa · Pedido de paralisação"], q


def test_listas_com_filtro_na_tela_levam_o_nome_curto_ao_lado(client, obras):
    """Janela "Iniciar" e SIGA filtram no navegador: a resposta leva o `nome_curto` para o nome de antes achar a obra."""
    _entrar(client)
    por_id = {o["contrato_id"]: o for o in client.get("/api/medicoes/resumo").json()["obras"]}
    assert (por_id[obras["nova"]]["obra"], por_id[obras["nova"]]["nome_curto"]) == ("901/2025 · Pavimentação Vila Alfa", "Vila Alfa")


def test_busca_de_medicao_pelo_nome_antigo_mostra_a_obra_pelo_nome_novo(client, obras):
    _entrar(client, "engenharia")
    conn = db.get_conn()
    try:
        mid = medicoes.criar(conn, None, {"contrato_id": obras["nova"], "numero": 7, "tipo": "execucao", "competencia": "2026-10"})
    finally:
        conn.close()
    for q in ("vila alfa 7", "901/2025 7", "pavimentação 7ª"):
        itens = client.get("/api/busca", params={"q": q}).json()["medicoes"]["itens"]
        assert [(m["id"], m["obra"]) for m in itens] == [(mid, "901/2025 · Pavimentação Vila Alfa")], q


# --- o que NAO muda -------------------------------------------------------------------------------------------

def test_a_planilha_de_medicoes_continua_achando_o_contrato_pelo_nome_curto(obras):
    conn = db.get_conn()
    try:
        assert carga_medicoes.contrato_da_obra(conn, "vila-alfa")["id"] == obras["nova"]
    finally:
        conn.close()


def test_o_nome_do_processo_no_siga_continua_com_o_nome_curto(obras):
    """O nome gravado do processo e' o que o robo recebe e por onde a obra e' achada (`_obras_do_nome`)."""
    conn = db.get_conn()
    try:
        assert siga._obra(conn, obras["nova"]) == "Vila Alfa"
        linhas = conn.execute("SELECT id, numero_instrumento, nome_curto FROM contratos").fetchall()
        assert siga._obras_do_nome("7ª Medição - Vila Alfa", linhas) == {obras["nova"]}
    finally:
        conn.close()


def test_o_cabecalho_da_obra_na_carta_nao_ganha_o_numero(obras):
    conn = db.get_conn()
    try:
        v = contratos.vigente(conn, obras["nova"])
        assert pleitos._obra(v) == "Vila Alfa" and protocolo._obra(v) == "Vila Alfa"
        assert busca.normalizar(nome_obra.exibicao(v)) == "901/2025 · pavimentacao vila alfa"
        # o nome do arquivo que vai ao orgao: o nome curto, sem o numero e sem a barra dele
        m = {"numero": 3, "tipo": "execucao", "competencia": "2026-10"}
        assert planilha_envio._base(v, m, "") == "Vila Alfa - 03ª Medição (10.2026)"
    finally:
        conn.close()

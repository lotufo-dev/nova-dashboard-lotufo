import json
import re
import sqlite3

import pytest
from app import auth, cadastro_aplicar, db, medicoes

CNPJ_LOTUFO = "31200101000130"
CNPJ_OK = "11444777000161"


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "admin")
    yield c
    c.close()


def _cad(**troca):
    base = {"orgaos": [{"chave": "sinfra-suef1", "nome": "SINFRA - SUEF I", "familia": "sinfra",
                        "regras": {"folga_vigencia_dias": 90}}],
            "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda",
                           "cnpj": CNPJ_LOTUFO, "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT"}],
            "contratos": [], "avisos": []}
    return {**base, **troca}


def test_orgao_criado_depois_igual_depois_alterado(conn):
    r1 = cadastro_aplicar.aplicar(conn, 1, _cad())
    assert r1["orgaos"]["criados"] == ["sinfra-suef1"]
    r2 = cadastro_aplicar.aplicar(conn, 1, _cad())
    assert r2["orgaos"] == {"criados": [], "alterados": [], "iguais": 1}
    novo = _cad()
    novo["orgaos"][0]["regras"] = {"folga_vigencia_dias": 60}
    r3 = cadastro_aplicar.aplicar(conn, 1, novo)
    assert r3["orgaos"]["alterados"] == ["sinfra-suef1"]
    assert json.loads(conn.execute("SELECT regras FROM orgaos").fetchone()[0]) == {"folga_vigencia_dias": 60}


def test_entidade_casa_por_cnpj_com_a_lotufo_semeada(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad())
    assert r["entidades"]["alterados"] == ["lotufo"]      # ganhou chave e sigla, nao duplicou
    linhas = conn.execute("SELECT id, chave, sigla_oficio FROM entidades").fetchall()
    assert [(x["id"], x["chave"], x["sigla_oficio"]) for x in linhas] == [(1, "lotufo", "LT")]


def test_empresa_propria_com_outro_cnpj_e_a_mesma_semeada_e_nao_uma_segunda(conn):
    """Cadastro de exemplo num banco vazio (#103): a `lotufo` do YAML tem CNPJ diferente da semeada pela
    migracao 006. Antes, nascia uma segunda `lotufo` e a coligada 1 colidia (IntegrityError)."""
    ent = {"chave": "lotufo", "nome": "Construtora Exemplo Ltda", "cnpj": "12345678000195", "papel": "lotufo",
           "coligada_rm": 1, "sigla_oficio": "EX"}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(entidades=[ent]))
    assert r["entidades"]["alterados"] == ["lotufo"] and r["entidades"]["criados"] == []
    linhas = conn.execute("SELECT id, chave, cnpj, coligada_rm FROM entidades").fetchall()
    assert [tuple(x) for x in linhas] == [(1, "lotufo", "12345678000195", 1)]
    depois = json.loads(conn.execute("SELECT depois FROM audit_log WHERE acao='cadastro.entidade'").fetchone()[0])
    assert depois["cnpj"] == "12345678000195"
    assert cadastro_aplicar.aplicar(conn, 1, _cad(entidades=[ent]))["entidades"]["iguais"] == 1     # e de novo: igual
    # a semeada ja' foi reivindicada: CNPJ digitado errado depois disso e' recusado, nao troca o da empresa propria
    with pytest.raises(sqlite3.IntegrityError):
        cadastro_aplicar.aplicar(conn, 1, _cad(entidades=[{**ent, "cnpj": "98765432000198"}]))
    assert conn.execute("SELECT cnpj FROM entidades WHERE papel='lotufo'").fetchone()[0] == "12345678000195"


def test_entidade_nova_e_criada(conn):
    cad = _cad()
    cad["entidades"].append({"chave": "rivoli", "nome": "Rivoli", "cnpj": CNPJ_OK,
                             "papel": "consorciada", "coligada_rm": None, "sigla_oficio": None})
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["entidades"]["criados"] == ["rivoli"]


def test_ensaio_relata_e_nao_grava(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad(), ensaio=True)
    assert r["ensaio"] is True and r["orgaos"]["criados"] == ["sinfra-suef1"]
    assert conn.execute("SELECT COUNT(*) FROM orgaos").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM cadastro_aplicacoes").fetchone()[0] == 0


def test_aplicacao_real_fica_registrada_com_o_commit(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(), commit_hash="abc123")
    linha = conn.execute("SELECT commit_hash, usuario_id FROM cadastro_aplicacoes").fetchone()
    assert (linha["commit_hash"], linha["usuario_id"]) == ("abc123", 1)
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.aplicar'").fetchone()[0] == 1


def _contrato(**troca):
    base = {"nome_curto": "MT-402", "numero_instrumento": "019/2024/00/00-SINFRA",
            "orgao": "sinfra-suef1", "entidade": "lotufo", "objeto": "Remanescente da MT-402",
            "municipio": "Cuiabá", "lei": "14.133", "cno": None, "numero_processo": None,
            "centro_custo_rm": "4.003.016", "valor_original_centavos": 1512720000,
            "percentual_direito_bp": 10000, "execucao_inicio": "2024-03-11", "execucao_fim": "2026-08-28",
            "vigencia_inicio": None, "vigencia_fim": "2026-11-22", "status": "ativo", "status_desde": None,
            "sem_reajuste": False, "datas_base": [{"mes": "2023-04", "indice": "setorial"}],
            "fiscais": [{"nome": "Zeno", "email": "z@orgao-a.exemplo.com.br", "desde": "2026-01-01"}],
            "destinatarios_extras": ["medicao@supervisora.exemplo.com.br"],
            "copia_extras": ["engenheiro@lotufo.com"], "instrumentos": []}
    return {**base, **troca}


def test_contrato_existente_e_atualizado_pelo_numero_do_instrumento(conn):
    conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos) "
                 "VALUES ('SINFRA','019/2024/00/00-SINFRA','MT-402',1512720000)")
    conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert r["contratos"]["alterados"] == ["MT-402"] and r["contratos"]["criados"] == []
    c = conn.execute("SELECT * FROM contratos").fetchall()
    assert len(c) == 1 and c[0]["nome_curto"] == "MT-402" and c[0]["lei"] == "14.133"
    assert c[0]["orgao_id"] == 1 and c[0]["entidade_id"] == 1
    assert json.loads(c[0]["destinatarios_extras"]) == ["medicao@supervisora.exemplo.com.br"]
    assert json.loads(c[0]["copia_extras"]) == ["engenheiro@lotufo.com"]


def test_reaplicar_contrato_e_igual(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert r["contratos"] == {"criados": [], "alterados": [], "iguais": 1}


def test_contrato_sem_copia_extras_continua_igual_depois_da_migracao_037(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(copia_extras=[])]))
    assert conn.execute("SELECT copia_extras FROM contratos").fetchone()[0] is None
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(copia_extras=[])]))
    assert r["contratos"] == {"criados": [], "alterados": [], "iguais": 1}


def test_nome_de_exibicao_da_obra_grava_audita_some_sem_a_chave_e_o_ensaio_nao_grava(conn):
    """`numero_curto` e `nome_exibicao` (migracao 101, `app.nome_obra`): gravados ao lado do `nome_curto`, que nao
    muda; sem as chaves no arquivo, voltam a nulo e a tela mostra o `nome_curto` de novo."""
    def gravado():
        return tuple(conn.execute("SELECT nome_curto, numero_curto, nome_exibicao FROM contratos").fetchone())
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() == ("MT-402", None, None)
    com = _cad(contratos=[_contrato(numero_curto="019/2024", nome_exibicao="Rodovia MT-402")])
    ensaio = cadastro_aplicar.aplicar(conn, 1, com, ensaio=True)
    assert ensaio["contratos"]["alterados"] == ["MT-402"] and gravado() == ("MT-402", None, None)
    r = cadastro_aplicar.aplicar(conn, 1, com)
    assert r["contratos"] == {"criados": [], "alterados": ["MT-402"], "iguais": 0}
    assert gravado() == ("MT-402", "019/2024", "Rodovia MT-402")
    a = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.contrato' ORDER BY id DESC LIMIT 1").fetchone()
    assert json.loads(a["antes"]) == {"numero_curto": None, "nome_exibicao": None}
    assert json.loads(a["depois"]) == {"numero_curto": "019/2024", "nome_exibicao": "Rodovia MT-402"}
    assert cadastro_aplicar.aplicar(conn, 1, com)["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() == ("MT-402", None, None)


def test_contrato_novo_ja_nasce_com_o_nome_de_exibicao(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(numero_curto="019/2024", nome_exibicao="Rodovia MT-402")]))
    from app import nome_obra
    c = conn.execute("SELECT * FROM contratos").fetchone()
    assert nome_obra.campos(c) == {"obra": "019/2024 · Rodovia MT-402", "obra_numero": "019/2024"}


def test_passos_medicao_do_contrato_grava_a_lista_e_sem_a_chave_fica_nulo(conn):
    # issue #660: sem a chave, NULL (vale a familia do orgao) e o contrato continua igual; a lista vazia e' gravada
    def gravado():
        return conn.execute("SELECT passos_medicao FROM contratos").fetchone()[0]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() is None
    assert cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(passos_medicao=None)]))["contratos"]["iguais"] == 1
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(passos_medicao=["espelhos", "notas", "pagamento"])]))
    assert r["contratos"]["alterados"] == ["MT-402"] and json.loads(gravado()) == ["espelhos", "notas", "pagamento"]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(passos_medicao=["espelhos", "notas", "pagamento"])]))
    assert r["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(passos_medicao=[])]))
    assert gravado() == "[]"
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() is None


def test_centro_custo_empresa_rm_grava_audita_e_o_ensaio_nao_grava(conn):
    """docs/adr/0005: o centro de custo da propria empresa no contrato de consorcio entra pelo cadastro, fica na
    auditoria e sai quando a chave sai do arquivo. O ensaio nao grava."""
    def gravado():
        return conn.execute("SELECT centro_custo_empresa_rm FROM contratos").fetchone()[0]
    com = lambda centro: _cad(contratos=[_contrato(centro_custo_empresa_rm=centro)])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() is None
    assert cadastro_aplicar.aplicar(conn, 1, com(None))["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    r = cadastro_aplicar.aplicar(conn, 1, com("9.005.001"), ensaio=True)
    assert r["ensaio"] is True and r["contratos"]["alterados"] == ["MT-402"] and gravado() is None
    assert cadastro_aplicar.aplicar(conn, 1, com("9.005.001"))["contratos"]["alterados"] == ["MT-402"]
    assert gravado() == "9.005.001"
    ev = conn.execute("SELECT usuario_id, antes, depois FROM audit_log WHERE acao='cadastro.contrato' "
                      "ORDER BY id DESC LIMIT 1").fetchone()
    assert ev["usuario_id"] == 1
    assert (json.loads(ev["antes"]), json.loads(ev["depois"])) == (
        {"centro_custo_empresa_rm": None}, {"centro_custo_empresa_rm": "9.005.001"})
    assert cadastro_aplicar.aplicar(conn, 1, com("9.005.001"))["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() is None


def test_tipos_cobranca_extras_rm_grava_audita_e_o_ensaio_mostra_a_troca_sem_gravar(conn):
    """docs/adr/0015: o tipo extra do contrato entra pelo cadastro. O relatorio diz o antes e o depois ao lado da obra
    (a troca muda o a receber e o faturado dela); o ensaio mostra o mesmo e nao grava; sem a chave ou com a lista
    vazia, a coluna fica nula e so' vale a lista geral."""
    from app import cobranca_orgao
    def gravado():
        return conn.execute("SELECT tipos_cobranca_extras_rm FROM contratos").fetchone()[0]
    com = lambda *tipos: _cad(contratos=[_contrato(tipos_cobranca_extras_rm=list(tipos))])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert gravado() is None
    assert cadastro_aplicar.aplicar(conn, 1, com())["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    r = cadastro_aplicar.aplicar(conn, 1, com("2.2.03"), ensaio=True)
    assert r["ensaio"] is True
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    assert gravado() is None and cobranca_orgao.extras_por_contrato(conn) == {}
    r = cadastro_aplicar.aplicar(conn, 1, com("2.2.03"))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    cid = conn.execute("SELECT id FROM contratos").fetchone()[0]
    assert gravado() == '["2.2.03"]' and cobranca_orgao.extras_por_contrato(conn) == {cid: frozenset({"2.2.03"})}
    ev = conn.execute("SELECT usuario_id, antes, depois FROM audit_log WHERE acao='cadastro.contrato' "
                      "ORDER BY id DESC LIMIT 1").fetchone()
    assert ev["usuario_id"] == 1
    assert (json.loads(ev["antes"]), json.loads(ev["depois"])) == (
        {"tipos_cobranca_extras_rm": None}, {"tipos_cobranca_extras_rm": '["2.2.03"]'})
    assert cadastro_aplicar.aplicar(conn, 1, com("2.2.03"))["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    r = cadastro_aplicar.aplicar(conn, 1, com("2.2.03", "2.2.04"))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: 2.2.03 → 2.2.03, 2.2.04)"]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))       # a chave sai do arquivo: volta a nenhum
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: 2.2.03, 2.2.04 → nenhum)"]
    assert gravado() is None and cobranca_orgao.extras_por_contrato(conn) == {}


def test_contrato_novo_com_tipo_extra_diz_no_relatorio(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(tipos_cobranca_extras_rm=["2.2.03"])]))
    assert r["contratos"]["criados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    assert conn.execute("SELECT tipos_cobranca_extras_rm FROM contratos").fetchone()[0] == '["2.2.03"]'


# --- docs/adr/0015: a trava das notas gemeas ao declarar um tipo extra (segunda revisao da PR #764) ---

CENTRO = "9.001.001"        # ficticio: o da Obra Propria do `cadastro-exemplo/`


def _obra(**troca):
    return _cad(contratos=[_contrato(centro_custo_rm=CENTRO, **troca)])


def _nota_do_rm(conn, idmov, codtmv, numero="77", valor=500_01, emissao="2026-08-10", centro=CENTRO, coligada=1,
                situacao="ativa"):
    conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, "
                 "centro_custo, codtmv) VALUES (?,?,?,?,?,?,?,?,?)",
                 (coligada, idmov, numero, int(numero), emissao, valor, situacao, centro, codtmv))
    conn.commit()


RECUSA_DAS_GEMEAS = (
    "declarar o tipo de movimento 2.2.03 em MT-402 faria 1 nota contar duas vezes no a receber e no faturado: o "
    "movimento foi refeito no RM, chegou como nota nova e a mais antiga continua ativa.\n"
    "  - MT-402: nota 77 (coligada 1) de 10/08/2026, R$ 500,01: idmov 7 (tipo 2.2.01) e idmov 8 (tipo 2.2.03)\n"
    "Se o RM deixou de devolver a mais antiga, a sincronização a marca como excluída depois de duas rodadas "
    "completas: espere e aplique de novo. Se o RM devolve as duas, tire da conta a mais antiga de cada par, em "
    "`cadastro corrigir-medicoes`: `desligar_nf` se ela estiver ligada a uma medição e `desconsiderar_nf` com "
    "{idmov: N}; com baixa, a nota só sai cancelada no RM. Depois aplique o cadastro de novo.")


def test_declarar_tipo_extra_e_recusado_enquanto_houver_nota_gemea_ativa_e_nada_e_gravado(conn):
    """A nota reclassificada chega do RM como movimento novo (mesmo numero, emissao e valor, tipo 2.2.03) e a antiga,
    de tipo da lista geral, so' deixa de vir: continua ativa. Declarar o 2.2.03 na obra faria as duas contarem. O
    `cadastro aplicar` recusa, no ensaio e para valer, dizendo quais sao e o que fazer; nada do cadastro e' gravado.
    Com a antiga desconsiderada, a mesma aplicacao passa."""
    from app import correcao_medicoes, diretoria
    cadastro_aplicar.aplicar(conn, 1, _obra())
    _nota_do_rm(conn, 7, "2.2.01")
    _nota_do_rm(conn, 8, "2.2.03")
    antes = conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    for ensaio in (True, False):
        with pytest.raises(ValueError) as e:
            cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"], objeto="Outro objeto"),
                                     ensaio=ensaio)
        assert str(e.value) == RECUSA_DAS_GEMEAS
        # nada do cadastro entrou: nem a chave, nem o outro campo que mudava junto, nem auditoria
        assert tuple(conn.execute("SELECT tipos_cobranca_extras_rm, objeto FROM contratos").fetchone()) == (
            None, "Remanescente da MT-402")
        assert conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0] == antes
        assert conn.execute("SELECT COUNT(*) FROM cadastro_aplicacoes").fetchone()[0] == 1
        assert not conn.in_transaction
    # sem a chave, a obra continua contando so' a antiga
    assert diretoria.rm_por_mes(conn)[0] == {"2026-08": 500_01}
    correcao_medicoes.executar(conn, 1, [{"operacao": "desconsiderar_nf", "nf": {"idmov": 7}, "coligada": 1,
                                          "motivo": "reclassificada no RM", "fonte": "conferência no RM"}], ensaio=False)
    r = cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    assert diretoria.rm_por_mes(conn)[0] == {"2026-08": 500_01}          # agora so' a nova, uma vez


def test_recusa_das_gemeas_lista_todos_os_pares(conn):
    cadastro_aplicar.aplicar(conn, 1, _obra())
    for idmov, numero, valor in ((7, "77", 500_01), (9, "78", 700_03)):
        _nota_do_rm(conn, idmov, "2.2.01", numero=numero, valor=valor)
        _nota_do_rm(conn, idmov + 1, "2.2.03", numero=numero, valor=valor)
    with pytest.raises(ValueError) as e:
        cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]), ensaio=True)
    linhas = str(e.value).splitlines()
    assert linhas[0].startswith("declarar o tipo de movimento 2.2.03 em MT-402 faria 2 notas contarem duas vezes")
    assert linhas[1:3] == [
        "  - MT-402: nota 77 (coligada 1) de 10/08/2026, R$ 500,01: idmov 7 (tipo 2.2.01) e idmov 8 (tipo 2.2.03)",
        "  - MT-402: nota 78 (coligada 1) de 10/08/2026, R$ 700,03: idmov 9 (tipo 2.2.01) e idmov 10 (tipo 2.2.03)"]


@pytest.mark.parametrize("gemea", [
    {"valor": 500_02},                  # outro valor
    {"emissao": "2026-08-11"},          # outra emissao
    {"numero": "78"},                   # outro numero
    {"situacao": "cancelada"},          # a antiga veio cancelada do RM (ou foi desconsiderada)
    {"codtmv": "2.2.15"},               # a outra nao e' cobranca: nao conta, nao dobra
    {"centro": "9.009.001"},            # a antiga nao cai em obra nenhuma: nao conta, nao dobra
    {"coligada": 77},                   # outra coligada
], ids=lambda g: next(iter(g)) + "=" + str(next(iter(g.values()))))
def test_nota_que_nao_e_gemea_nao_trava_a_declaracao(conn, gemea):
    cadastro_aplicar.aplicar(conn, 1, _obra())
    _nota_do_rm(conn, 7, **{"codtmv": "2.2.01", **gemea})
    _nota_do_rm(conn, 8, "2.2.03")
    r = cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]


def test_nota_reclassificada_de_outra_obra_nao_trava_a_declaracao(conn):
    """O par so' trava a obra em que a nota de tipo extra passaria a contar: gemeas no centro de custo de outra obra,
    que nao declara o tipo, nao dobram nada."""
    outra = _contrato(nome_curto="Obra Beta", numero_instrumento="002/2025/00/00-EXEMPLO", centro_custo_rm="9.001.002")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(centro_custo_rm=CENTRO), outra]))
    _nota_do_rm(conn, 7, "2.2.01", centro="9.001.002")
    _nota_do_rm(conn, 8, "2.2.03", centro="9.001.002")
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[
        _contrato(centro_custo_rm=CENTRO, tipos_cobranca_extras_rm=["2.2.03"]), outra]))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    with pytest.raises(ValueError, match="em Obra Beta faria 1 nota contar duas vezes"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[
            _contrato(centro_custo_rm=CENTRO, tipos_cobranca_extras_rm=["2.2.03"]),
            {**outra, "tipos_cobranca_extras_rm": ["2.2.03"]}]))


AVISO_DO_PAR = (
    "MT-402: nota 77 (coligada 1) de 10/08/2026, R$ 500,01: idmov 7 (tipo 2.2.01) e idmov 8 (tipo 2.2.03): a nota "
    "conta duas vezes no a receber e no faturado. Se o RM deixou de devolver a mais antiga, ela sai sozinha na "
    "sincronização; se devolve as duas, tire uma da conta (`desconsiderar_nf`) ou cancele no RM")


def test_par_que_aparece_depois_de_declarado_o_tipo_vira_aviso_em_toda_aplicacao_sem_recusar(conn):
    """A trava e' do ato de declarar. Na obra que ja' declara o tipo, o par que aparece depois (o faturamento refaz
    outra nota) nao trava o cadastro, que pode estar trazendo mudanca sem relacao com ele; vira aviso em toda
    aplicacao e em todo ensaio, ate' o par sumir. Declarar outro tipo nao esbarra no par do primeiro."""
    cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]))
    assert cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]))["avisos"] == []
    _nota_do_rm(conn, 7, "2.2.01")
    _nota_do_rm(conn, 8, "2.2.03")
    for ensaio in (True, False, False):
        r = cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]), ensaio=ensaio)
        assert r["contratos"]["iguais"] == 1 and r["avisos"] == [AVISO_DO_PAR]
    r = cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03", "2.2.04"], objeto="Outro objeto"))
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: 2.2.03 → 2.2.03, 2.2.04)"]
    assert r["avisos"] == [AVISO_DO_PAR]
    conn.execute("UPDATE notas_fiscais SET situacao='cancelada', excluida_rm_em=datetime('now') WHERE idmov=7")
    conn.commit()                               # a sincronizacao marcou a antiga como excluida no RM (issue #755)
    assert cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03", "2.2.04"],
                                                   objeto="Outro objeto"))["avisos"] == []


def test_duas_notas_do_tipo_extra_tambem_travam_a_declaracao(conn):
    """Segunda revisao da PR #764: a nota que nasceu no tipo extra e teve o movimento refeito. Sem a chave nenhuma
    conta; ao declarar, as duas contariam. E' par como o de tipo geral com extra, e a mensagem aponta a mais antiga."""
    cadastro_aplicar.aplicar(conn, 1, _obra())
    _nota_do_rm(conn, 8, "2.2.03")
    _nota_do_rm(conn, 7, "2.2.03")
    with pytest.raises(ValueError) as e:
        cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]), ensaio=True)
    linhas = str(e.value).splitlines()
    assert linhas[0].startswith("declarar o tipo de movimento 2.2.03 em MT-402 faria 1 nota contar duas vezes")
    assert linhas[1:-1] == [
        "  - MT-402: nota 77 (coligada 1) de 10/08/2026, R$ 500,01: idmov 7 (tipo 2.2.03) e idmov 8 (tipo 2.2.03)"]
    assert "tire da conta a mais antiga de cada par" in linhas[-1]


def test_nota_antiga_com_baixa_que_o_rm_deixou_de_devolver_sai_pela_sincronizacao_e_destrava_a_declaracao(conn, tmp_path):
    """O beco da segunda revisao da PR #764: par de gemeas com a ANTIGA COM BAIXA. A declaracao do tipo e' recusada, e
    a correcao de cadastro recusa desconsiderar nota com recebimento. A saida e' a da issue #755: a antiga que o RM
    deixou de devolver e' marcada como excluida pela sincronizacao, depois de duas rodadas completas sem ela. A baixa
    dela fica gravada, marcada, e sai do recebido (o dinheiro e' o da substituta, que tem o titulo dela); sem par, a
    mesma aplicacao do cadastro passa e a nota conta uma vez."""
    from app import correcao_medicoes, diretoria
    from tests.test_rm import _baixa, _nf
    from tests.test_rm_excluidos import _marcados, _rodada
    def nota(idmov, tipo):
        return _nf(idmov, 500.01, centro_custo=CENTRO, numero="77", codtmv=tipo)
    cadastro_aplicar.aplicar(conn, 1, _obra())
    antiga_paga = _baixa(1, 7, 470.03, 470.03, 1, "2026-08-28T00:00:00-04:00")
    nova_paga = _baixa(2, 8, 470.03, 470.03, 1, "2026-09-01T00:00:00-04:00")
    _rodada(conn, tmp_path, [nota(7, "2.2.01")], [antiga_paga])
    _rodada(conn, tmp_path, [nota(8, "2.2.03")], [nova_paga])            # o movimento refeito; o antigo parou de vir
    declarando = _obra(tipos_cobranca_extras_rm=["2.2.03"])
    with pytest.raises(ValueError, match="faria 1 nota contar duas vezes"):
        cadastro_aplicar.aplicar(conn, 1, declarando)
    with pytest.raises(correcao_medicoes.CorrecaoRecusada) as e:
        correcao_medicoes.executar(conn, 1, [{"operacao": "desconsiderar_nf", "nf": {"idmov": 7}, "coligada": 1,
                                              "motivo": "refeita no RM", "fonte": "conferência no RM"}], ensaio=False)
    assert e.value.relatorio["itens"][0]["erro"] == "NF 77 tem baixa no RM: nota com recebimento não se desconsidera"
    with pytest.raises(ValueError, match="faria 1 nota contar duas vezes"):       # a recusa persiste: sem saida a' mao
        cadastro_aplicar.aplicar(conn, 1, declarando)
    assert diretoria.rm_por_mes(conn) == ({"2026-08": 500_01}, {"2026-08": 470_03})          # sem a chave: so' a antiga

    r = _rodada(conn, tmp_path, [nota(8, "2.2.03")], [nova_paga])        # a segunda rodada completa sem a antiga
    assert (r["notas_excluidas"], r["titulos_excluidos"]) == (1, 1) and _marcados(conn) == ([7], [1])
    assert tuple(conn.execute("SELECT valor_baixado_centavos, status_lan FROM baixas WHERE idlan=1").fetchone()) == (
        470_03, 1)                                                       # a baixa continua gravada
    assert diretoria.rm_por_mes(conn) == ({}, {})                        # a antiga saiu; a nova ainda nao e' cobranca
    rel = cadastro_aplicar.aplicar(conn, 1, declarando)
    assert rel["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)"]
    assert rel["avisos"] == []
    assert diretoria.rm_por_mes(conn) == ({"2026-08": 500_01}, {"2026-09": 470_03})          # uma vez, pela nova


@pytest.mark.parametrize("celula", ["", "isto nao e json", "null", '"2.2.03"'])
def test_coluna_ilegivel_dos_tipos_extras_e_lida_como_nenhum_e_regravada_pelo_cadastro(conn, celula):
    """Segunda revisao da PR #764: valor que nao e' lista JSON na coluna (so' se chega la' gravando por fora) nao
    derruba o `cadastro aplicar`: conta como "nenhum" no relatorio e a aplicacao regrava a coluna pelo arquivo."""
    cadastro_aplicar.aplicar(conn, 1, _obra())
    def gravado():
        return conn.execute("SELECT tipos_cobranca_extras_rm FROM contratos").fetchone()[0]
    conn.execute("UPDATE contratos SET tipos_cobranca_extras_rm=?", (celula,)); conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, _obra(tipos_cobranca_extras_rm=["2.2.03"]))
    motivo = " (tipos de cobrança extras do RM: a célula gravada estava ilegível e foi regravada pelo arquivo)"
    assert r["contratos"]["alterados"] == ["MT-402 (tipos de cobrança extras do RM: nenhum → 2.2.03)" + motivo]
    assert gravado() == '["2.2.03"]'
    conn.execute("UPDATE contratos SET tipos_cobranca_extras_rm=?", (celula,)); conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, _obra())                 # o arquivo nao declara nada: a coluna volta a nula
    assert r["contratos"]["alterados"] == ["MT-402" + motivo] and gravado() is None   # o relatorio diz por que mudou
    assert cadastro_aplicar.aplicar(conn, 1, _obra())["contratos"]["iguais"] == 1


def test_em_encerramento_mantem_ativo_e_grava_a_data(conn):
    cad = _cad(contratos=[_contrato(status="em_encerramento", status_desde="2026-07-17")])
    cadastro_aplicar.aplicar(conn, 1, cad)
    c = conn.execute("SELECT estado, encerramento_iniciado_em FROM contratos").fetchone()
    assert (c["estado"], c["encerramento_iniciado_em"]) == ("ativo", "2026-07-17")


def test_suspender_gera_evento_do_contrato(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="suspenso", status_desde="2025-10-01")]))
    ev = conn.execute("SELECT tipo, data FROM contrato_eventos").fetchall()
    assert [(e["tipo"], e["data"]) for e in ev] == [("suspensao", "2025-10-01")]
    assert conn.execute("SELECT estado FROM contratos").fetchone()[0] == "suspenso"


# --- data do encerramento (ou da rescisao) pelo cadastro: `status_desde` do contrato que acabou -------------------

def _eventos(conn):
    return [(e["tipo"], e["data"], e["observacao"]) for e in conn.execute(
        "SELECT tipo, data, observacao FROM contrato_eventos ORDER BY id")]


def _desde(conn):
    import datetime
    from app import contratos
    return contratos.cabecalho(conn, 1, datetime.date(2026, 11, 17))["status_desde"]


def _auditados(conn):
    return [(json.loads(x["antes"]) if x["antes"] else None, json.loads(x["depois"])) for x in conn.execute(
        "SELECT antes, depois FROM audit_log WHERE acao='cadastro.contrato_evento' ORDER BY id")]


def test_obra_que_entra_encerrada_com_data_grava_o_evento_e_reaplicar_nao_duplica(conn):
    """A obra que ja' entra no cadastro encerrada nao passa por mudanca de estado: a data de `status_desde` vira o
    evento de encerramento, auditado, e o cabecalho da pagina da obra a devolve."""
    cad = _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["contratos"]["criados"] == ["MT-402"]
    assert _eventos(conn) == [("encerramento", "2026-09-30", "Cadastro versionado")]
    assert _desde(conn) == "2026-09-30"
    assert _auditados(conn) == [(None, {"tipo": "encerramento", "data": "2026-09-30"})]
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["contratos"]["iguais"] == 1 and r["contratos"]["alterados"] == []
    assert len(_eventos(conn)) == 1 and len(_auditados(conn)) == 1


def test_trocar_a_data_do_encerramento_grava_evento_novo_que_corrige_o_anterior(conn):
    """Evento gravado nao muda: a data nova entra como outro evento, que diz a que corrige e passa a valer, mesmo
    sendo anterior a' que estava (vale o ultimo gravado, nao a maior data)."""
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")]))
    cad = _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-12")])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["contratos"]["alterados"] == ["MT-402"]
    assert _eventos(conn) == [("encerramento", "2026-09-30", "Cadastro versionado"),
                              ("encerramento", "2026-09-12", "Cadastro versionado: corrige a data anterior (2026-09-30)")]
    assert _desde(conn) == "2026-09-12"
    assert _auditados(conn)[-1] == ({"tipo": "encerramento", "data": "2026-09-30"},
                                    {"tipo": "encerramento", "data": "2026-09-12"})
    assert cadastro_aplicar.aplicar(conn, 1, cad)["contratos"]["iguais"] == 1 and len(_eventos(conn)) == 2


def test_obra_encerrada_sem_data_fica_como_antes_e_a_data_entra_depois(conn):
    sem = _cad(contratos=[_contrato(status="encerrado")])
    cadastro_aplicar.aplicar(conn, 1, sem)
    assert _eventos(conn) == [] and _desde(conn) is None
    assert conn.execute("SELECT estado FROM contratos").fetchone()[0] == "encerrado"
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")]))
    assert _eventos(conn) == [("encerramento", "2026-09-30", "Cadastro versionado")] and _desde(conn) == "2026-09-30"
    # a data sai do arquivo: o evento gravado fica e continua valendo
    assert cadastro_aplicar.aplicar(conn, 1, sem)["contratos"]["iguais"] == 1
    assert len(_eventos(conn)) == 1 and _desde(conn) == "2026-09-30"


def test_encerrar_obra_ativa_com_data_grava_um_evento_so(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")]))
    assert _eventos(conn) == [("encerramento", "2026-09-30", "Cadastro versionado")]
    assert _auditados(conn) == []          # a mudanca de estado ja' e' auditada em cadastro.contrato


def test_encerramento_registrado_fora_do_cadastro_com_a_mesma_data_nao_ganha_outro_evento(conn):
    from app import contratos
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    contratos.mudar_estado(conn, 1, 1, "encerrado", "2026-09-30", None)
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")]))
    assert r["contratos"]["iguais"] == 1 and _eventos(conn) == [("encerramento", "2026-09-30", None)]


def test_obra_rescindida_grava_o_evento_de_rescisao_com_a_data(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="rescindido", status_desde="2026-05-04")]))
    assert conn.execute("SELECT estado FROM contratos").fetchone()[0] == "rescindido"
    assert _eventos(conn) == [("rescisao", "2026-05-04", "Cadastro versionado")] and _desde(conn) == "2026-05-04"
    outra = {"nome_curto": "Outra", "numero_instrumento": "020/2024/00/00-SINFRA"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(**outra)]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(**outra, status="rescindido")]))
    assert [e[0] for e in _eventos(conn)] == ["rescisao", "rescisao"]     # a mudanca ativo -> rescindido
    assert conn.execute("SELECT estado FROM contratos WHERE nome_curto='Outra'").fetchone()[0] == "rescindido"


def test_ensaio_da_data_do_encerramento_relata_e_nao_grava(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado")]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(status="encerrado", status_desde="2026-09-30")]),
                                 ensaio=True)
    assert r["contratos"]["alterados"] == ["MT-402"] and _eventos(conn) == []


def test_valor_original_nao_muda_com_medicao_congelada(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, congelada) "
                 "VALUES (1,1,'execucao','2026-08','protocolada',1)")
    conn.commit()
    with pytest.raises(ValueError, match="valor original"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(valor_original_centavos=1)]))
    assert conn.execute("SELECT valor_original_centavos FROM contratos").fetchone()[0] == 1512720000


def test_valor_original_congela_com_a_nota_emitida_recebida_sem_protocolo(conn):
    """Issue #743 (segunda revisao): na obra sem o passo "Envio da nota", a medicao recebida sem protocolo congela como
    a protocolada; o valor original do contrato deixa de mudar pelo cadastro."""
    sem_envio = _contrato(passos_medicao=["espelhos", "notas", "pagamento"])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[sem_envio]))
    mid = medicoes.criar(conn, 1, {"contrato_id": 1, "numero": 1, "tipo": "execucao", "competencia": "2026-08"})
    medicoes.definir_valor(conn, 1, mid, "protocolado", 1000_01, "manual")
    conn.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-09-14' WHERE id=?", (mid,))
    conn.commit()
    # com a nota emitida e sem protocolo, o valor original ainda muda
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[{**sem_envio, "valor_original_centavos": 1512720001}]))
    medicoes.mudar_estado(conn, 1, mid, "recebida", "baixa conferida no extrato", "2026-10-01", origem="manual")
    with pytest.raises(ValueError, match="valor original"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[{**sem_envio, "valor_original_centavos": 1}]))
    assert conn.execute("SELECT valor_original_centavos FROM contratos").fetchone()[0] == 1512720001


def test_datas_base_sincronizam_e_fiscal_novo_nao_apaga_o_antigo(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    novo = _contrato(datas_base=[{"mes": "2022-01", "indice": "SINAPI"}, {"mes": "2022-03", "indice": "SICRO"}],
                     fiscais=[{"nome": "Zeno", "email": "z@orgao-a.exemplo.com.br", "desde": "2026-01-01"},
                              {"nome": "Ana", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-09-01"}])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[novo]))
    assert [r[0] for r in conn.execute("SELECT mes FROM contrato_datas_base ORDER BY mes")] == ["2022-01", "2022-03"]
    assert conn.execute("SELECT COUNT(*) FROM contrato_fiscais").fetchone()[0] == 2


def test_aplica_a_da_data_base_e_gravado_e_mudanca_so_nele_sincroniza(conn):
    # issue #257: `aplica_a` e' configuracao da data-base como o indice; mudar so' ele tambem atualiza
    bases = [{"mes": "2022-01", "indice": "INCC-DI", "aplica_a": "itens SINAPI"},
             {"mes": "2022-03", "indice": "FGV/DNIT", "aplica_a": "itens SICRO"}]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(datas_base=bases)]))
    assert [tuple(r) for r in conn.execute("SELECT mes, indice, aplica_a FROM contrato_datas_base ORDER BY mes")] == [
        ("2022-01", "INCC-DI", "itens SINAPI"), ("2022-03", "FGV/DNIT", "itens SICRO")]
    bases[1] = {**bases[1], "aplica_a": "itens SICRO e DNIT"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(datas_base=bases)]))
    assert conn.execute("SELECT aplica_a FROM contrato_datas_base WHERE mes='2022-03'").fetchone()[0] == "itens SICRO e DNIT"


from app import contratos as contratos_mod

AD_VALOR = {"chave": "ta-01", "tipo": "aditivo_valor", "data": "2026-06-30", "numero": "019/2024/01/01",
            "objeto": "1ª revisão em fase de obra", "corrige": None, "pdf": None,
            "delta_valor_centavos": 323606718, "nova_execucao_fim": None, "nova_vigencia_fim": None, "dados": {},
            "natureza": "execucao"}
AP_PRAZO = {"chave": "ap-10", "tipo": "apostilamento_prazo", "data": "2026-08-26", "numero": "019/2024/02/10",
            "objeto": None, "corrige": None, "pdf": None, "delta_valor_centavos": 0,
            "nova_execucao_fim": "2027-02-24", "nova_vigencia_fim": "2027-05-25", "dados": {}}
AP_REAJ = {"chave": "ap-09", "tipo": "apostilamento_reajuste", "data": "2026-03-06", "numero": "019/2024/02/09",
           "objeto": None, "corrige": None, "pdf": None, "delta_valor_centavos": 0,
           "nova_execucao_fim": None, "nova_vigencia_fim": None, "dados": {"ciclo": "2025-04", "percentual": None}}


def test_instrumentos_de_valor_e_prazo_mudam_o_vigente(conn):
    cad = _cad(contratos=[_contrato(instrumentos=[AP_PRAZO, AD_VALOR])])   # fora de ordem de proposito
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert sorted(r["instrumentos"]["criados"]) == ["MT-402/ap-10", "MT-402/ta-01"]
    v = contratos_mod.vigente(conn, 1)
    assert v["valor_vigente_centavos"] == 1512720000 + 323606718
    assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == ("2027-02-24", "2027-05-25")
    ad = conn.execute("SELECT * FROM aditivos WHERE chave_cadastro='ta-01'").fetchone()
    assert (ad["status"], ad["forma"], ad["valor_anterior_centavos"]) == ("assinado", "termo_aditivo", 1512720000)
    assert conn.execute("SELECT forma FROM aditivos WHERE chave_cadastro='ap-10'").fetchone()[0] == "apostilamento"


def test_reaplicar_instrumentos_e_igual(conn):
    cad = _cad(contratos=[_contrato(instrumentos=[AD_VALOR, AP_REAJ])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["instrumentos"] == {"criados": [], "alterados": [], "iguais": 2}
    assert conn.execute("SELECT COUNT(*) FROM aditivos").fetchone()[0] == 1


def test_alterar_instrumento_aplicado_e_recusado_e_nada_muda(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR])]))
    adulterado = {**AD_VALOR, "delta_valor_centavos": 1}
    with pytest.raises(ValueError, match="já aplicado"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[adulterado])]))
    assert conn.execute("SELECT delta_valor_centavos FROM aditivos").fetchone()[0] == 323606718


def test_instrumento_aplicado_que_some_do_cadastro_e_recusado(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR])]))
    with pytest.raises(ValueError, match="sumiu"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[])]))


def test_trocar_a_categoria_de_instrumento_aplicado_e_recusado(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR])]))
    trocado = {**AP_REAJ, "chave": "ta-01"}
    with pytest.raises(ValueError, match="já aplicado"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[trocado])]))
    assert conn.execute("SELECT COUNT(*) FROM instrumentos").fetchone()[0] == 0


def test_apostilamento_de_reajuste_vai_para_instrumentos(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_REAJ])]))
    linha = conn.execute("SELECT tipo, numero, dados FROM instrumentos").fetchone()
    assert (linha["tipo"], linha["numero"]) == ("apostilamento_reajuste", "019/2024/02/09")
    assert json.loads(linha["dados"])["ciclo"] == "2025-04"
    assert conn.execute("SELECT COUNT(*) FROM aditivos").fetchone()[0] == 0


def test_texto_descritivo_do_aditivo_pode_ser_corrigido(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR])]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**AD_VALOR, "objeto": "1ª RPFO"}])]))
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-01"]
    assert conn.execute("SELECT objeto FROM aditivos").fetchone()[0] == "1ª RPFO"


def test_ordinal_do_cadastro_e_gravado_e_pode_ser_corrigido(conn):
    """Issue #261: `ordinal` e' descricao do termo (como o numero): grava e aceita correcao."""
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**AP_PRAZO, "ordinal": 9}])]))
    assert conn.execute("SELECT ordinal FROM aditivos").fetchone()[0] == 9
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**AP_PRAZO, "ordinal": 10}])]))
    assert r["instrumentos"]["alterados"] == ["MT-402/ap-10"]
    assert conn.execute("SELECT ordinal FROM aditivos").fetchone()[0] == 10


# --- bloco 2: geral, regra do espelho e modelos ---------------------------------------------

import hashlib
from pathlib import Path


def _cad_com_espelho(tmp_path):
    modelo = tmp_path / "m.docx"; modelo.write_bytes(b"PK-fake-docx")
    regra = {"contrato": "MT-402", "situacao": "prova",
             "entradas": [{"chave": "medicao", "rotulo": "m", "natureza": "medicao"}],
             "parcelas": [],
             "saidas": [{"chave": "medicao", "natureza": "medicao", "rotulo": None, "valor": ["medicao"],
                         "emissor": "lotufo", "municipio": "Cuiabá", "modelo": "medicao.docx",
                         "retencoes": {"mao_de_obra": {"percentual": "40", "arredondamento": "trunc"},
                                       "material": {"modo": "diferenca"},
                                       "inss": {"percentual": "11", "base": "mao_de_obra", "arredondamento": "trunc"},
                                       "iss": {"percentual": "5", "base": "mao_de_obra", "arredondamento": "trunc",
                                               "deduz_liquido": True},
                                       "irrf": {"percentual": "1.2", "base": "total", "arredondamento": "round"}}}]}
    contrato = {"nome_curto": "MT-402", "numero_instrumento": "019/2024", "orgao": "sinfra-suef1",
                "entidade": "lotufo", "objeto": "MT-402", "municipio": None, "lei": None, "cno": None,
                "numero_processo": None, "centro_custo_rm": None, "status": "ativo",
                "status_desde": None, "sem_reajuste": False, "destinatarios_extras": [],
                "valor_original_centavos": 100, "percentual_direito_bp": 10000,
                # gate Sol S2 (10/10/2026): sem data de inicio o espelho nao e' gerado
                "execucao_inicio": "2024-03-11", "execucao_fim": None, "vigencia_inicio": None, "vigencia_fim": None,
                "datas_base": [], "fiscais": [], "instrumentos": []}
    return _cad(contratos=[contrato],
                geral={"faturamento": {"para": ["f@x.com"], "copia": [],
                                       "assunto": "Emissão NF - {medicao} - {obra}", "corpo": "Bom dia."}},
                espelho=[{"contrato": "MT-402", "slug": "mt-402", "situacao": "prova", "regra": regra,
                          "sha256": "abc",
                          "modelos": {"medicao": {"caminho": modelo,
                                                  "sha256": hashlib.sha256(b"PK-fake-docx").hexdigest()}}}])


def test_espelho_grava_regra_copia_modelo_e_e_idempotente(conn, tmp_path):
    cad = _cad_com_espelho(tmp_path)
    r1 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r1["espelho"]["criados"] == ["MT-402"] and r1["geral"]["criados"] == ["faturamento"]
    linha = conn.execute("SELECT situacao, modelos FROM espelho_regras").fetchone()
    m = json.loads(linha["modelos"])["medicao"]
    assert linha["situacao"] == "prova" and m["arquivo"].startswith("modelos/") and m["arquivo"].endswith(".docx")
    assert (cadastro_aplicar.pasta_modelos() / Path(m["arquivo"]).name).read_bytes() == b"PK-fake-docx"
    r2 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r2["espelho"]["iguais"] == 1 and r2["geral"]["iguais"] == 1


def test_trocar_situacao_para_ativa_e_alteracao_auditada(conn, tmp_path):
    cad = _cad_com_espelho(tmp_path); cadastro_aplicar.aplicar(conn, 1, cad)
    cad["espelho"][0]["situacao"] = "ativa"; cad["espelho"][0]["regra"]["situacao"] = "ativa"
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["espelho"]["alterados"] == ["MT-402"]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.espelho'").fetchone()[0] == 2


def test_ensaio_do_espelho_nao_copia_modelo(conn, tmp_path):
    cad = _cad_com_espelho(tmp_path)
    cadastro_aplicar.aplicar(conn, 1, cad, ensaio=True)
    assert conn.execute("SELECT COUNT(*) FROM espelho_regras").fetchone()[0] == 0
    assert not list(cadastro_aplicar.pasta_modelos().glob("*.docx"))


def test_emails_faturamento_da_entidade_sao_gravados(conn):
    cad = _cad(); cad["entidades"][0]["emails_faturamento"] = ["a@x.com"]
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert json.loads(conn.execute("SELECT emails_faturamento FROM entidades WHERE cnpj=?",
                                   (CNPJ_LOTUFO,)).fetchone()[0]) == ["a@x.com"]


def test_aplicar_grava_e_atualiza_o_cnpj_do_orgao(conn):
    cad = _cad()
    cad["orgaos"][0]["cnpj"] = "31300101000101"
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert conn.execute("SELECT cnpj FROM orgaos WHERE chave='sinfra-suef1'").fetchone()[0] == "31300101000101"
    assert cadastro_aplicar.aplicar(conn, 1, cad)["orgaos"]["iguais"] == 1
    cad["orgaos"][0]["cnpj"] = None
    assert cadastro_aplicar.aplicar(conn, 1, cad)["orgaos"]["alterados"] == ["sinfra-suef1"]
    assert conn.execute("SELECT cnpj FROM orgaos WHERE chave='sinfra-suef1'").fetchone()[0] is None


def test_consorciadas_nome_curto_e_folha_propria_aplicados_e_idempotentes(conn):
    rivoli = {"chave": "rivoli", "nome": "Rivoli", "cnpj": "31200606000102", "papel": "consorciada",
              "coligada_rm": None, "sigla_oficio": None, "nome_curto": "Rivoli", "consorciadas": []}
    leblon = {"chave": "complexo-leblon", "nome": "Consórcio Complexo Leblon", "cnpj": "31200404000152",
              "papel": "consorcio", "coligada_rm": 17, "sigla_oficio": "CCL", "nome_curto": "Complexo Leblon",
              "consorciadas": ["lotufo", "rivoli"], "regularidade_propria": True}
    lotufo = {**_cad()["entidades"][0], "nome_curto": "Lotufo", "consorciadas": []}
    cad = _cad(entidades=[lotufo, rivoli, leblon])
    cadastro_aplicar.aplicar(conn, 1, cad)
    ids = {r["chave"]: r["id"] for r in conn.execute("SELECT id, chave FROM entidades")}
    pares = conn.execute("SELECT consorciada_id FROM entidade_consorciadas WHERE consorcio_id=? ORDER BY 1",
                         (ids["complexo-leblon"],)).fetchall()
    assert [p[0] for p in pares] == sorted([ids["lotufo"], ids["rivoli"]])
    assert conn.execute("SELECT nome_curto FROM entidades WHERE id=?", (ids["lotufo"],)).fetchone()[0] == "Lotufo"
    assert conn.execute("SELECT regularidade_propria FROM entidades WHERE id=?",
                        (ids["complexo-leblon"],)).fetchone()[0] == 1
    r2 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r2["entidades"]["alterados"] == []
    leblon2 = {**leblon, "consorciadas": ["lotufo"]}
    r3 = cadastro_aplicar.aplicar(conn, 1, _cad(entidades=[lotufo, rivoli, leblon2]))
    assert "complexo-leblon (consorciadas)" in r3["entidades"]["alterados"]
    assert conn.execute("SELECT COUNT(*) FROM entidade_consorciadas").fetchone()[0] == 1


# --- bloco 5: objeto completo, CNO, dados do fiscal e timbre copiados para a pasta de dados -------

def test_objeto_cno_fiscal_e_timbre(conn, tmp_path):
    from app import arquivos
    cno = tmp_path / "cno.pdf"
    cno.write_bytes(b"%PDF-1.4 cno")
    timbre = tmp_path / "timbre.png"
    timbre.write_bytes(b"png")
    fiscal = {"nome": "Ana", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-01-01",
              "cargo": "Fiscal de Obras", "tratamento": "Senhora", "portaria": "Portaria 026/2026"}
    geral = {"cartas": {"signatario": ["F"], "familias": {}, "emitentes": {
        "lotufo": {"razao_social": "LOTUFO", "logo_caminho": str(timbre)}}}}
    cad = _cad(contratos=[_contrato(objeto_completo="EXECUÇÃO DA MT-402", cno_caminho=str(cno), fiscais=[fiscal])],
               geral=geral)
    assert cadastro_aplicar.aplicar(conn, 1, cad, ensaio=True)["contratos"]["criados"] == ["MT-402"]
    assert not (arquivos.pasta("anexos") / f"{arquivos.sha_de(b'%PDF-1.4 cno')}.pdf").exists()
    cadastro_aplicar.aplicar(conn, 1, cad)
    c = conn.execute("SELECT objeto_completo, cno_arquivo FROM contratos").fetchone()
    assert c["objeto_completo"] == "EXECUÇÃO DA MT-402" and arquivos.caminho_seguro(c["cno_arquivo"]).is_file()
    f = conn.execute("SELECT cargo, tratamento, portaria FROM contrato_fiscais").fetchone()
    assert tuple(f) == ("Fiscal de Obras", "Senhora", "Portaria 026/2026")
    cartas = json.loads(conn.execute("SELECT valor FROM cadastro_geral WHERE chave='cartas'").fetchone()[0])
    assert arquivos.caminho_seguro(cartas["emitentes"]["lotufo"]["logo"]).is_file()
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["contratos"]["iguais"] == 1 and r["geral"]["iguais"] == 1


def test_pleitos_anteriores_entram_enviados_e_nao_duplicam(conn):
    pleitos = [{"tipo": "reajuste", "oficio": "CT-122-LT-2026", "data": "2026-04-23", "data_base": "2023-04",
                "ciclo": 2026, "dias": None},
               {"tipo": "prazo", "oficio": "331", "data": "2025-11-10", "data_base": None, "ciclo": None, "dias": 120}]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=pleitos)]))
    assert len(r["pleitos"]["criados"]) == 2
    linhas = conn.execute("SELECT tipo, origem, situacao, enviado_em, numero_oficio FROM pleitos ORDER BY id").fetchall()
    assert [tuple(x) for x in linhas] == [("reajuste", "cadastro", "enviado", "2026-04-23", "CT-122-LT-2026"),
                                          ("prazo", "cadastro", "enviado", "2025-11-10", "CT-331-LT-2025")]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=pleitos)]))
    assert r["pleitos"] == {"criados": [], "alterados": [], "iguais": 2}


def test_medicao_final_preserva_o_encerramento_e_avisa(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    cid = conn.execute("SELECT id FROM contratos").fetchone()[0]
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 30, "tipo": "execucao", "competencia": "2026-08"})
    medicoes.marcar_final(conn, 1, mid, "2026-09-10")
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert conn.execute("SELECT encerramento_iniciado_em FROM contratos").fetchone()[0] == "2026-09-10"
    assert any("medição final marcada" in a for a in r["avisos"])


def test_modelo_do_qdop_vai_para_a_pasta_de_dados(conn, tmp_path):
    from app import arquivos
    modelo = tmp_path / "qdop.xlsx"
    modelo.write_bytes(b"PK\x03\x04modelo")
    geral = {"qdop": {"modelo_caminho": str(modelo)}, "diretoria": {"total_a_receber_liberado": False}}
    cadastro_aplicar.aplicar(conn, 1, _cad(geral=geral))
    rel = json.loads(conn.execute("SELECT valor FROM cadastro_geral WHERE chave='qdop'").fetchone()[0])["modelo"]
    assert arquivos.caminho_seguro(rel).read_bytes() == b"PK\x03\x04modelo"
    assert cadastro_aplicar.aplicar(conn, 1, _cad(geral=geral))["geral"]["iguais"] == 2


# --- issue #110: FRC do cadastro ------------------------------------------------------------------

def _cadastro_exemplo():
    from app import cadastro_arquivos
    from tests.conftest import CADASTRO_EXEMPLO
    return cadastro_arquivos.preparar(CADASTRO_EXEMPLO)


def test_frc_do_cadastro_exemplo_vai_para_o_banco_com_o_logo_na_pasta_de_dados(conn):
    from app import arquivos
    cad = _cadastro_exemplo()
    assert cadastro_aplicar.aplicar(conn, 1, cad)["frc"]["criados"] == ["consorcio-exemplo"]
    r = conn.execute("SELECT formulario, ultimo_anterior, dados FROM frc_consorcios").fetchall()
    assert [(x[0], x[1]) for x in r] == [("A", 40)]
    dados = json.loads(r[0][2])
    assert dados["tomador"]["email"] == "fiscal@exemplo.gov.br" and dados["prestador"]["email"] == "contato@exemplo.com.br"
    assert dados["logo"].startswith("modelos/") and arquivos.caminho_seguro(dados["logo"]).is_file()
    assert dados["qr"].startswith("modelos/") and arquivos.caminho_seguro(dados["qr"]).is_file()      # issue #1098
    assert cadastro_aplicar.aplicar(conn, 1, cad)["frc"] == {"criados": [], "alterados": [], "iguais": 1}


def test_frc_sem_qr_no_cadastro_nao_muda_a_linha_ja_aplicada(conn):
    """Issue #1098: o QR e' opcional. Consorcio sem `qr` no frc.yaml fica com os dados como estavam (sem a chave), e o
    `cadastro aplicar` do deploy nao acusa alteracao nele."""
    cad = _cadastro_exemplo()
    cad["frc"][0]["qr_caminho"] = None
    cadastro_aplicar.aplicar(conn, 1, cad)
    gravado = conn.execute("SELECT dados FROM frc_consorcios").fetchone()[0]
    # o mesmo JSON que o codigo de antes da #1098 gravava ({**dados, "logo": ...}), na mesma ordem: a linha ja' aplicada
    # em producao continua "igual"
    logo = json.loads(gravado)["logo"]
    assert gravado == cadastro_aplicar._json({**cad["frc"][0]["dados"], "logo": logo})
    assert cadastro_aplicar.aplicar(conn, 1, cad)["frc"]["iguais"] == 1


def test_frc_com_outro_destinatario_atualiza_e_audita(conn):
    cad = _cadastro_exemplo()
    cadastro_aplicar.aplicar(conn, 1, cad)
    cad["frc"][0]["dados"]["tomador"]["email"] = "outra.fiscal@exemplo.gov.br"
    assert cadastro_aplicar.aplicar(conn, 1, cad)["frc"]["alterados"] == ["consorcio-exemplo"]
    dados = json.loads(conn.execute("SELECT dados FROM frc_consorcios").fetchone()[0])
    assert dados["tomador"]["email"] == "outra.fiscal@exemplo.gov.br"
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.frc'").fetchone()[0] == 2


def test_frc_semeada_no_formato_antigo_so_troca_o_logo(conn):
    """A producao tem a linha da semente antiga da 032 (JSON em outra ordem, logo `frc-integra-brt.jpg`, que saiu do
    app). O frc.yaml com os mesmos dados troca so' o logo pelo arquivo copiado (e poe o QR, #1098); nada se perde e a auditoria guarda
    o antes."""
    cad = _cadastro_exemplo()
    f = cad["frc"][0]
    antigo = {"logo": "frc-integra-brt.jpg", **{k: f["dados"][k] for k in reversed(list(f["dados"]))}}
    conn.execute("INSERT INTO frc_consorcios (consorcio, formulario, ultimo_anterior, dados) VALUES (?, 'A', 40, ?)",
                 (f["consorcio"], json.dumps(antigo, ensure_ascii=False)))
    conn.commit()
    assert cadastro_aplicar.aplicar(conn, 1, cad)["frc"]["alterados"] == ["consorcio-exemplo"]
    linha = conn.execute("SELECT formulario, ultimo_anterior, dados FROM frc_consorcios").fetchone()
    novo = json.loads(linha["dados"])
    assert (linha["formulario"], linha["ultimo_anterior"]) == ("A", 40)
    assert novo.pop("logo").startswith("modelos/") and novo.pop("qr").startswith("modelos/")      # qr: issue #1098
    assert {k: v for k, v in antigo.items() if k != "logo"} == novo
    antes = json.loads(conn.execute("SELECT antes FROM audit_log WHERE acao='cadastro.frc'").fetchone()[0])
    assert json.loads(antes["dados"])["logo"] == "frc-integra-brt.jpg" and set(antes) == {"dados"}


def test_ensaio_da_frc_nao_grava_nem_copia_o_logo(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cadastro_exemplo(), ensaio=True)
    assert r["frc"]["criados"] == ["consorcio-exemplo"]
    assert conn.execute("SELECT COUNT(*) FROM frc_consorcios").fetchone()[0] == 0
    assert not list((db.db_path().parent / "modelos").glob("*.jpg"))


# --- issue #65: garantia do contrato, copiada para a pasta de dados -------------------------

def test_garantia_gravada_e_ensaio_nao_copia(conn, tmp_path):
    from app import arquivos
    gar = tmp_path / "gar.pdf"
    gar.write_bytes(b"%PDF-1.4 gar")
    cad = _cad(contratos=[_contrato(garantia_apolice="AP-9",
                                    garantia_vigencia_fim="2027-03-31", garantia_caminho=str(gar))])
    cadastro_aplicar.aplicar(conn, 1, cad, ensaio=True)
    assert not (arquivos.pasta("anexos") / f"{arquivos.sha_de(b'%PDF-1.4 gar')}.pdf").exists()
    cadastro_aplicar.aplicar(conn, 1, cad)
    c = conn.execute("SELECT art, art_arquivo, garantia_apolice, garantia_vigencia_fim, garantia_arquivo "
                     "FROM contratos").fetchone()
    assert (c["art"], c["art_arquivo"]) == (None, None)       # a ART saiu do contrato (#239)
    assert (c["garantia_apolice"], c["garantia_vigencia_fim"]) == ("AP-9", "2027-03-31")
    assert arquivos.caminho_seguro(c["garantia_arquivo"]).is_file()
    assert cadastro_aplicar.aplicar(conn, 1, cad)["contratos"]["iguais"] == 1


def test_endosso_com_vigencia_aplicado_e_imutavel(conn):
    inst = {"chave": "end-1", "tipo": "endosso_garantia", "numero": None, "objeto": None, "corrige": None,
            "pdf": None, "data": "2026-09-01", "delta_valor_centavos": 0, "nova_execucao_fim": None,
            "nova_vigencia_fim": None, "dados": {"vigencia_fim": "2027-09-30", "apolice": "AP-1"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[inst])]))
    dados = json.loads(conn.execute("SELECT dados FROM instrumentos").fetchone()[0])
    assert dados["vigencia_fim"] == "2027-09-30"
    troca = {**inst, "dados": {"vigencia_fim": "2028-01-01"}}
    with pytest.raises(ValueError, match="já aplicado"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[troca])]))


def test_natureza_do_aditivo_e_gravada(conn):
    """#262: o aditivo de reajuste (SES) entra no vigente mas fica fora do saldo."""
    reaj = {**AD_VALOR, "chave": "ta-08", "data": "2026-07-30", "delta_valor_centavos": 100_01, "natureza": "reajuste"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR, reaj])]))
    nat = dict(conn.execute("SELECT chave_cadastro, natureza FROM aditivos").fetchall())
    assert nat == {"ta-01": "execucao", "ta-08": "reajuste"}
    v = contratos_mod.vigente(conn, 1)
    assert v["valor_vigente_centavos"] == 1512720000 + 323606718 + 100_01
    assert v["valor_vigente_execucao_centavos"] == 1512720000 + 323606718
    assert v["valor_reajuste_centavos"] == 100_01


def test_aditivo_de_valor_novo_sem_natureza_e_recusado(conn):
    """Gate Sol (#262): o NULL e' so' do legado. Aditivo de valor novo sem `natureza` voltaria a inflar o saldo
    em silencio, entao o aplicar recusa e nada e' gravado. Instrumento sem valor (prazo) nao precisa."""
    sem = {k: v for k, v in AD_VALOR.items() if k != "natureza"}
    with pytest.raises(ValueError, match="natureza"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[sem])]))
    assert conn.execute("SELECT COUNT(*) FROM aditivos").fetchone()[0] == 0
    misto = {**sem, "chave": "tm-01", "tipo": "aditivo_misto", "nova_execucao_fim": "2027-01-31"}
    with pytest.raises(ValueError, match="natureza"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[misto])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_PRAZO])]))
    assert conn.execute("SELECT natureza FROM aditivos").fetchone()[0] is None


def _legado(conn):
    """Aditivo aplicado antes da 046: a coluna ficou NULL (nao classificado, conta como execucao)."""
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR])]))
    conn.execute("UPDATE aditivos SET natureza=NULL"); conn.commit()


def _natureza_aplicada(conn, natureza):
    inst = {**AD_VALOR, "natureza": natureza}
    if natureza is None:
        del inst["natureza"]
    return cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[inst])]))


def test_natureza_primeira_classificacao_aceita_e_troca_depois_recusada(conn):
    """O aditivo legado (NULL) aceita a PRIMEIRA classificacao, auditada; depois ela trava como valor e data:
    trocar ou apagar o campo e' recusado e nada muda."""
    _legado(conn)
    assert _natureza_aplicada(conn, None)["instrumentos"]["iguais"] == 1          # legado sem o campo: igual
    r = _natureza_aplicada(conn, "reajuste")
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-01"]
    assert conn.execute("SELECT natureza FROM aditivos").fetchone()[0] == "reajuste"
    ult = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.instrumento' ORDER BY id DESC").fetchone()
    assert json.loads(ult["antes"])["natureza"] is None and json.loads(ult["depois"])["natureza"] == "reajuste"
    assert _natureza_aplicada(conn, "reajuste")["instrumentos"]["iguais"] == 1
    for troca in ("execucao", None):                     # trocar, ou apagar sem querer, nao passa
        with pytest.raises(ValueError, match="já aplicado.*natureza.*corrige"):
            _natureza_aplicada(conn, troca)
        assert conn.execute("SELECT natureza FROM aditivos").fetchone()[0] == "reajuste"


def test_natureza_execucao_declarada_tambem_trava(conn):
    _natureza_aplicada(conn, "execucao")
    with pytest.raises(ValueError, match="já aplicado"):
        _natureza_aplicada(conn, "reajuste")
    assert conn.execute("SELECT natureza FROM aditivos").fetchone()[0] == "execucao"


# --- issue #256: cronograma por versao, com a data do documento -------------------------------

from app import cronograma as cronograma_mod

V_CONTRATUAL = {"chave": "contratual", "origem": "contratual", "data": "2024-03-11", "instrumento": None,
                "itens": [("2024-04", 100_01), ("2026-10", 200_00), ("2026-11", 300_00)]}
V_TA = {"chave": "ta-01", "origem": "aditivo", "data": "2026-10-05", "instrumento": "ta-01",
        "itens": [("2026-10", 250_00), ("2026-12", 400_00)]}


def test_cronograma_aplicado_cria_uma_versao_por_entrada_com_a_data_do_documento(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_TA, V_CONTRATUAL])]))
    vs = conn.execute("SELECT v.numero, v.criado_em, k.chave, k.origem, k.data_documento, k.instrumento "
                      "FROM cronograma_versoes v JOIN cronograma_versoes_cadastro k ON k.versao_id=v.id "
                      "ORDER BY v.numero").fetchall()
    # numero pela ordem do documento (nao a do arquivo); criado_em = meia-noite de Cuiaba do dia do documento
    assert [tuple(v) for v in vs] == [
        (1, "2024-03-11 04:00:00", "contratual", "contratual", "2024-03-11", None),
        (2, "2026-10-05 04:00:00", "ta-01", "aditivo", "2026-10-05", "ta-01")]
    # o aditivo (issue #396) substitui a curva inteira: o previsto da contratual que ele nao traz sai
    assert cronograma_mod.previsto_efetivo(conn, 1) == {"2026-10": 250_00, "2026-12": 400_00}
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cronograma.nova_versao'").fetchone()[0] == 2


def test_aplicar_cronograma_duas_vezes_nao_duplica(conn):
    cad = _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL, V_TA])])
    r1 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r1["cronograma"]["criados"] == ["MT-402/contratual (11/03/2024)", "MT-402/ta-01 (05/10/2026)"]
    assert not any("vigente" in a for a in r1["avisos"])     # a ultima aplicada e' a vigente: sem aviso
    r2 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r2["cronograma"] == {"criados": [], "alterados": [], "iguais": 2}
    assert conn.execute("SELECT COUNT(*) FROM cronograma_versoes").fetchone()[0] == 2
    assert conn.execute("SELECT COUNT(*) FROM cronograma_itens").fetchone()[0] == 5


@pytest.mark.parametrize("troca", [{"itens": [("2026-10", 250_01), ("2026-12", 400_00)]},
                                   {"itens": [("2026-10", 250_00)]},
                                   {"data": "2026-10-06"}, {"origem": "carta"}, {"instrumento": "ta-02"}])
def test_versao_de_cronograma_aplicada_nao_se_altera(conn, troca):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_TA])]))
    with pytest.raises(ValueError, match="já aplicada"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[{**V_TA, **troca}])]))
    assert conn.execute("SELECT COUNT(*) FROM cronograma_versoes").fetchone()[0] == 1
    assert [tuple(r) for r in conn.execute("SELECT competencia, valor_previsto_centavos FROM cronograma_itens "
                                           "ORDER BY competencia")] == [("2026-10", 250_00), ("2026-12", 400_00)]


def test_versao_de_cronograma_aplicada_que_some_do_cadastro_e_recusada(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL])]))
    with pytest.raises(ValueError, match="sumiu"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[])]))


def test_ensaio_lista_as_versoes_de_cronograma_e_nao_grava(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL, V_TA])]), ensaio=True)
    assert r["cronograma"]["criados"] == ["MT-402/contratual (11/03/2024)", "MT-402/ta-01 (05/10/2026)"]
    assert conn.execute("SELECT COUNT(*) FROM cronograma_versoes").fetchone()[0] == 0


def test_versao_da_carga_fica_superada_so_pela_versao_do_yaml_de_data_posterior(conn):
    """As versoes da carga de 04/09/2026 nao se apagam: a versao do YAML com documento ANTERIOR entra antes
    dela na linha do tempo, e a primeira com documento POSTERIOR a supera."""
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    cronograma_mod.nova_versao(conn, 1, 1, [("2026-08", 50_00), ("2026-09", 60_00), ("2026-10", 70_00),
                                            ("2026-11", 80_00)], "manual")
    conn.execute("UPDATE cronograma_versoes SET criado_em='2026-09-04 15:00:00'")
    conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL])]))
    assert cronograma_mod.vigente(conn, 1)["numero"] == 1                  # a carga segue vigente
    # quem aplica fica sabendo que a versao nova nao mexeu no futuro
    assert any("MT-402/contratual" in a and "não é a vigente" in a for a in r["avisos"])
    assert cronograma_mod.previsto_efetivo(conn, 1) == {
        "2024-04": 100_01, "2026-08": 50_00, "2026-09": 60_00, "2026-10": 70_00, "2026-11": 80_00}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL, V_TA])]))
    assert cronograma_mod.vigente(conn, 1)["numero"] == 3                  # o aditivo supera a carga
    assert cronograma_mod.previsto_efetivo(conn, 1) == {
        "2026-10": 250_00, "2026-12": 400_00}      # issue #396: o aditivo substitui a curva inteira
    assert conn.execute("SELECT COUNT(*) FROM cronograma_versoes").fetchone()[0] == 3     # nada apagado


# --- issue #395: cronograma_superadas tira a carga de 04/09/2026 da linha do tempo -------------------------

def _com_carga(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    cronograma_mod.nova_versao(conn, 1, 1, [("2026-08", 50_00), ("2026-09", 60_00), ("2026-10", 70_00),
                                            ("2026-11", 80_00)], "manual")
    conn.execute("UPDATE cronograma_versoes SET criado_em='2026-09-04 15:00:00'")
    conn.commit()


def test_cronograma_superadas_supera_a_carga_com_auditoria(conn):
    _com_carga(conn)
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL],
                                                                    cronograma_superadas=[1])]))
    assert "MT-402: versão 1 superada" in r["cronograma"]["alterados"]
    assert not any("não é a vigente" in a for a in r["avisos"])        # a do documento passou a mandar
    assert cronograma_mod.vigente(conn, 1)["numero"] == 2
    assert cronograma_mod.previsto_efetivo(conn, 1) == {"2024-04": 100_01, "2026-10": 200_00, "2026-11": 300_00}
    sup = conn.execute("SELECT superada_em FROM cronograma_versoes WHERE numero=1").fetchone()[0]
    assert sup is not None
    aud = conn.execute("SELECT entidade, entidade_id, depois FROM audit_log "
                       "WHERE acao='cadastro.cronograma_superada'").fetchall()
    assert [(a[0], a[1], json.loads(a[2])) for a in aud] == [("contrato", "1", {"versao": 1, "superada_em": sup})]
    assert conn.execute("SELECT COUNT(*) FROM cronograma_versoes").fetchone()[0] == 2     # nada apagado


def test_cronograma_superadas_segunda_aplicacao_e_igual_e_tirar_da_lista_nao_dessupera(conn):
    _com_carga(conn)
    cad = _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL], cronograma_superadas=[1])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    sup = conn.execute("SELECT superada_em FROM cronograma_versoes WHERE numero=1").fetchone()[0]
    r2 = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r2["cronograma"] == {"criados": [], "alterados": [], "iguais": 2}      # a versao 2 e a superada
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL])]))
    assert conn.execute("SELECT superada_em FROM cronograma_versoes WHERE numero=1").fetchone()[0] == sup
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.cronograma_superada'").fetchone()[0] == 1


def test_ensaio_relata_a_versao_superada_e_nao_grava(conn):
    _com_carga(conn)
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma_superadas=[1])]), ensaio=True)
    assert r["cronograma"]["alterados"] == ["MT-402: versão 1 superada"]
    # sem versao de documento no YAML, a obra fica sem vigente: quem aplica fica sabendo no ensaio
    assert any("MT-402" in a and "sem cronograma vigente" in a for a in r["avisos"])
    assert conn.execute("SELECT superada_em FROM cronograma_versoes WHERE numero=1").fetchone()[0] is None


def test_cronograma_superadas_com_numero_inexistente_e_recusado(conn):
    _com_carga(conn)
    with pytest.raises(ValueError, match="versão 7 não existe"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma_superadas=[1, 7])]))
    assert conn.execute("SELECT superada_em FROM cronograma_versoes WHERE numero=1").fetchone()[0] is None


def test_cronograma_superadas_com_versao_do_cadastro_e_recusado(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL])]))
    with pytest.raises(ValueError, match="versão 1 veio do cadastro .*contratual"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(cronograma=[V_CONTRATUAL],
                                                                    cronograma_superadas=[1])]))
    assert conn.execute("SELECT superada_em FROM cronograma_versoes").fetchone()[0] is None


# --- issue #271: apostilamento com competencias vira previsao e atende o pleito (spec 2026-10-20 §2.2) ----------

from app import reajuste as reajuste_mod

PLEITO_2026 = {"tipo": "reajuste", "oficio": "CT-122-LT-2026", "data": "2026-04-23", "data_base": "2023-04",
               "ciclo": 2026, "dias": None}
AP_COMP = {**AP_REAJ, "chave": "ap-11", "data": "2026-09-15", "numero": "019/2024/02/11",
           "dados": {"data_base": "2023-04", "ciclo": 2026, "periodo": {"de": "2026-04", "ate": "2026-06"},
                     "competencias": [{"competencia": "2026-04", "valor": "1.234,57", "medicao": 24},
                                      {"competencia": "2026-05", "valor": "2.000,01", "medicao": 25}]}}


def _previsoes(conn):
    return [tuple(r) for r in conn.execute(
        "SELECT data_base_mes, ciclo, competencia, valor_previsto_centavos, origem, instrumento_id, usuario_id "
        "FROM reajuste_previsoes ORDER BY id")]


def test_apostilamento_com_competencias_grava_previsoes_e_liga_o_pleito(conn):
    cad = _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    inst = conn.execute("SELECT id FROM instrumentos WHERE chave='ap-11'").fetchone()[0]
    assert _previsoes(conn) == [("2023-04", 2026, "2026-04", 123457, "apostilamento", inst, 1),
                                ("2023-04", 2026, "2026-05", 200001, "apostilamento", inst, 1)]
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.reajuste_previsoes'").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == 1
    # segunda aplicacao: nada duplica, nada se audita de novo
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["instrumentos"]["iguais"] == 1
    assert len(_previsoes(conn)) == 2
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao IN "
                        "('cadastro.reajuste_previsoes','cadastro.pleito_atendido')").fetchone()[0] == 2


def test_pleito_que_entra_depois_do_apostilamento_tambem_e_ligado(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP])]))
    assert len(_previsoes(conn)) == 2
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"


def test_apostilamento_sem_competencias_nao_grava_previsao_mas_atende_o_pleito(conn):
    ap = {**AP_REAJ, "data": "2026-09-15", "dados": {"data_base": "2023-04", "ciclo": 2026, "percentual": "6,76"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ap], pleitos_anteriores=[PLEITO_2026])]))
    assert _previsoes(conn) == []
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-09"


def test_apostilamento_de_outro_ciclo_nao_atende_o_pleito(conn):
    ap = {**AP_COMP, "dados": {**AP_COMP["dados"], "ciclo": 2025, "periodo": None,
                               "competencias": [{"competencia": "2025-04", "valor": "1,00"}]}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ap], pleitos_anteriores=[PLEITO_2026])]))
    assert [p[1:3] for p in _previsoes(conn)] == [(2025, "2025-04")]
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None


def test_termo_com_corrige_gera_previsoes_novas_que_valem_e_as_antigas_ficam(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[PLEITO_2026])]))
    correcao = {**AP_COMP, "chave": "ap-12", "numero": "019/2024/02/12", "data": "2026-10-01", "corrige": "ap-11",
                "dados": {**AP_COMP["dados"], "competencias": [{"competencia": "2026-04", "valor": "1.300,03", "medicao": 24}]}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP, correcao],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    ids = dict(conn.execute("SELECT chave, id FROM instrumentos").fetchall())
    # as antigas continuam no historico
    assert [(p[2], p[3], p[5]) for p in _previsoes(conn)] == [
        ("2026-04", 123457, ids["ap-11"]), ("2026-05", 200001, ids["ap-11"]), ("2026-04", 130003, ids["ap-12"])]
    vig = {p["competencia"]: (p["valor_previsto_centavos"], p["instrumento_id"])
           for p in reajuste_mod.previsoes_vigentes(conn, 1)}
    # a correcao passa a valer, e o termo corrigido deixa de valer por inteiro: a competencia que a correcao nao
    # repete fica sem previsao de apostilamento (gates da PR #317)
    assert vig == {"2026-04": (130003, ids["ap-12"])}
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-12"


def test_competencia_listada_por_engano_some_com_a_correcao(conn):
    errado = {**AP_COMP, "dados": {**AP_COMP["dados"], "periodo": None,
                                   "competencias": [{"competencia": "2026-04", "valor": "1,01"},
                                                    {"competencia": "2026-07", "valor": "7,07"}]}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[errado])]))
    correcao = {**AP_COMP, "chave": "ap-12", "data": "2026-10-01", "corrige": "ap-11",
                "dados": {**AP_COMP["dados"], "periodo": None,
                          "competencias": [{"competencia": "2026-04", "valor": "1,03"},
                                           {"competencia": "2026-06", "valor": "6,05"}]}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[errado, correcao])]))
    vig = {p["competencia"]: p["valor_previsto_centavos"] for p in reajuste_mod.previsoes_vigentes(conn, 1)}
    assert vig == {"2026-04": 103, "2026-06": 605}
    assert [x["competencia"] for x in reajuste_mod.competencias_apostiladas(conn, 1)] == ["2026-04", "2026-06"]


def _termo(chave, data, valor, corrige=None, ciclo=2026):
    return {**AP_COMP, "chave": chave, "numero": f"{chave}/2026", "data": data, "corrige": corrige,
            "dados": {"data_base": "2023-04", "ciclo": ciclo, "competencias": [{"competencia": "2026-04", "valor": valor}]}}


def test_termo_antigo_acrescentado_depois_nao_passa_por_cima_do_mais_novo(conn):
    novo = _termo("ap-novo", "2026-10-01", "2,03")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[novo])]))
    antigo = _termo("ap-antigo", "2026-08-01", "1,01")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[novo, antigo])]))
    assert [(x["valor_centavos"], x["instrumento_chave"]) for x in reajuste_mod.competencias_apostiladas(conn, 1)] \
        == [(203, "ap-novo")]


def test_correcao_aplicada_depois_de_termo_mais_novo_nao_passa_por_cima_dele(conn):
    t1 = _termo("ap-t1", "2026-09-01", "1,01")
    t3 = _termo("ap-t3", "2026-10-10", "3,03")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1, t3])]))
    t2 = _termo("ap-t2", "2026-10-01", "2,05", corrige="ap-t1")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1, t3, t2])]))
    assert [(x["valor_centavos"], x["instrumento_chave"]) for x in reajuste_mod.competencias_apostiladas(conn, 1)] \
        == [(303, "ap-t3")]


def test_termo_corrigido_nao_fecha_o_ciclo(conn):
    import datetime
    hoje = datetime.date(2026, 10, 20)
    t1 = _termo("ap-t1", "2026-09-01", "1,01")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1])]))
    assert reajuste_mod.ciclos(conn, 1, hoje)[0]["situacao"] == "apostilado"
    # a correcao diz que o termo era do ciclo 2025: o de 2026 volta a esperar apostilamento
    t2 = _termo("ap-t2", "2026-10-01", "1,03", corrige="ap-t1", ciclo=2025)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1, t2])]))
    assert reajuste_mod.ciclos(conn, 1, hoje)[0]["situacao"] == "pleito_pendente"


def test_correcao_herda_o_pleito_do_termo_corrigido_antes_de_buscar_por_data(conn):
    # A foi atendido por T1; B (reemissao) saiu depois de T1 e antes da correcao, e continua esperando o termo dela
    reemissao = {**PLEITO_2026, "oficio": "CT-200-LT-2026", "data": "2026-09-20"}
    cad = lambda insts: _cad(contratos=[_contrato(instrumentos=insts, pleitos_anteriores=[PLEITO_2026, reemissao])])  # noqa: E731
    cadastro_aplicar.aplicar(conn, 1, cad([AP_COMP]))
    correcao = {**AP_COMP, "chave": "ap-12", "data": "2026-10-01", "corrige": "ap-11"}
    cadastro_aplicar.aplicar(conn, 1, cad([AP_COMP, correcao]))
    ligados = dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall())
    assert ligados == {"CT-122-LT-2026": "ap-12", "CT-200-LT-2026": None}


def test_correcao_para_outro_ciclo_nao_herda_o_pleito_e_ele_fica_sem_termo(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"
    # ap-12 corrige ap-11 dizendo que o termo era do ciclo 2025: o pleito de 2026 nao foi atendido por ele
    outro_ciclo = {**AP_COMP, "chave": "ap-12", "data": "2026-10-01", "corrige": "ap-11",
                   "dados": {**AP_COMP["dados"], "ciclo": 2025, "periodo": None,
                             "competencias": [{"competencia": "2025-04", "valor": "1,00"}]}}
    cad = _cad(contratos=[_contrato(instrumentos=[AP_COMP, outro_ciclo], pleitos_anteriores=[PLEITO_2026])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: sem termo (ap-12 corrige ap-11 para outro ciclo)"]
    assert reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 10, 20))[0]["situacao"] == \
        "apostilamento_pendente"
    # reaplicar nao mexe de novo nem audita de novo
    antes = conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0]
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == []
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == antes


def test_competencias_sem_ciclo_determinavel_e_erro_no_aplicar(conn):
    ruim = {**AP_COMP, "dados": {"competencias": [{"competencia": "2026-04", "valor": "1,00"}], "eficacia": "x"},
            "data": "2026-09-15"}
    ruim["dados"]["ciclo"] = "abc"
    with pytest.raises(ValueError, match="ciclo"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ruim])]))
    assert conn.execute("SELECT COUNT(*) FROM instrumentos").fetchone()[0] == 0


def test_termo_aplicado_sem_data_base_segue_na_base_gravada_quando_entra_a_segunda(conn):
    # gate Sol (PR #317, S2): termo aplicado com uma base so' no contrato, sem `data_base` (imutavel); depois o
    # cadastro ganha a segunda base. O aplicar nao recusa: o termo segue na base e no ciclo das previsoes gravadas
    dados = {k: v for k, v in AP_COMP["dados"].items() if k != "data_base"}
    termo = {**AP_COMP, "dados": dados}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[termo])]))
    antes = _previsoes(conn)
    assert {x[0] for x in antes} == {"2023-04"}
    duas = [{"mes": "2023-04", "indice": "setorial"}, {"mes": "2023-06", "indice": "FGV/DNIT"}]
    pleito = {**PLEITO_2026}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[termo], datas_base=duas,
                                                                pleitos_anteriores=[pleito])]))
    assert _previsoes(conn) == antes
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"


def test_termo_novo_sem_data_base_em_contrato_de_duas_bases_e_erro_no_aplicar(conn):
    dados = {k: v for k, v in AP_COMP["dados"].items() if k != "data_base"}
    duas = [{"mes": "2023-04", "indice": "setorial"}, {"mes": "2023-06", "indice": "FGV/DNIT"}]
    with pytest.raises(ValueError, match="data-base"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**AP_COMP, "dados": dados}],
                                                                    datas_base=duas)]))
    assert conn.execute("SELECT COUNT(*) FROM instrumentos").fetchone()[0] == 0


DUAS_BASES = [{"mes": "2023-04", "indice": "setorial"}, {"mes": "2023-06", "indice": "FGV/DNIT"}]
SO_PERCENTUAL = {**AP_REAJ, "chave": "ap-11", "data": "2026-09-15", "numero": "019/2024/02/11",
                 "dados": {"ciclo": 2026, "percentual": "6,76"}}


def _situacao(conn):
    import datetime
    return {k["data_base_mes"]: k["situacao"] for k in reajuste_mod.ciclos(conn, 1, datetime.date(2026, 10, 1))}


def test_termo_so_com_percentual_guarda_a_base_e_segue_fechando_o_ciclo_quando_entra_a_segunda(conn):
    # Gate Sol (rodada 3, PR #317), item 1: termo sem `data_base` e sem competencias (estilo MT-PAR), aplicado com uma
    # base so'; nao grava previsao. A base vai junto com o termo, e a 2a base nao reabre o ciclo
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[SO_PERCENTUAL])]))
    assert conn.execute("SELECT data_base_mes FROM instrumentos WHERE chave='ap-11'").fetchone()[0] == "2023-04"
    assert _previsoes(conn) == []
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[SO_PERCENTUAL], datas_base=DUAS_BASES)]))
    assert _situacao(conn) == {"2023-04": "apostilado", "2023-06": "pleito_pendente"}
    assert reajuste_mod.bases_dos_termos(conn, 1)[0]["data_base_mes"] == "2023-04"


def test_termo_novo_sem_base_que_corrige_outro_e_recusado_e_nada_muda(conn):
    # item 2: em contrato de duas bases, o termo novo sem `data_base` e sem competencias que corrige outro era gravado,
    # tirava o anterior do ciclo e desligava o pleito dele, e depois era ignorado; agora o aplicar recusa
    t1 = {**SO_PERCENTUAL, "dados": {"data_base": "2023-04", "ciclo": 2026, "percentual": "6,76"}}
    cad = dict(datas_base=DUAS_BASES, pleitos_anteriores=[PLEITO_2026])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1], **cad)]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"
    t2 = {**SO_PERCENTUAL, "chave": "ap-12", "numero": "019/2024/02/12", "data": "2026-09-20", "corrige": "ap-11",
          "dados": {"ciclo": 2026, "percentual": "6,80"}}
    with pytest.raises(ValueError, match="data-base"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[t1, t2], **cad)]))
    assert conn.execute("SELECT COUNT(*) FROM instrumentos").fetchone()[0] == 1
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-11"
    assert _situacao(conn)["2023-04"] == "apostilado"


def test_base_guardada_do_termo_vence_a_base_unica_nova(conn):
    # item 3: o termo gravou previsoes na 2023-04 e o cadastro troca a base unica para 2023-06; o termo fica na 2023-04
    dados = {k: v for k, v in AP_COMP["dados"].items() if k != "data_base"}
    termo = {**AP_COMP, "dados": dados}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[termo])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[termo],
                                                                datas_base=[{"mes": "2023-06", "indice": "FGV/DNIT"}])]))
    assert _situacao(conn) == {"2023-06": "pleito_pendente"}
    assert reajuste_mod.bases_dos_termos(conn, 1)[0]["data_base_mes"] == "2023-04"


def test_termo_e_correcao_aplicados_juntos_a_correcao_vale_mesmo_com_data_anterior(conn):
    # a ordem de gravacao segue o `corrige`, nao so' a data: a correcao nunca fica atras do termo que corrige
    correcao = {**AP_COMP, "chave": "ap-12", "numero": "019/2024/02/12", "data": "2026-09-01", "corrige": "ap-11",
                "dados": {**AP_COMP["dados"], "competencias": [{"competencia": "2026-04", "valor": "1.300,03"}]}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[correcao, AP_COMP],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    vig = {p["competencia"]: p["valor_previsto_centavos"] for p in reajuste_mod.previsoes_vigentes(conn, 1)}
    assert vig == {"2026-04": 130003}
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-12"


def test_pleito_enviado_depois_do_termo_nao_e_atendido_por_ele(conn):
    # reemissao depois do termo (aditivo) espera o apostilamento dela; o pleito anterior e' o atendido
    reemissao = {**PLEITO_2026, "oficio": "CT-200-LT-2026", "data": "2026-11-05"}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP],
                                                                    pleitos_anteriores=[PLEITO_2026, reemissao])]))
    ligados = dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall())
    assert ligados == {"CT-122-LT-2026": "ap-11", "CT-200-LT-2026": None}
    # o relatorio do aplicar (e do ensaio) diz qual pleito o termo atendeu
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: atendido por ap-11"]


def test_correcao_de_correcao_religa_o_pleito_mesmo_sem_o_termo_do_meio(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[PLEITO_2026])]))
    # ap-12 corrige ap-11, mas e' de outro ciclo (nao toca o pleito de 2026); ap-13 corrige ap-12
    meio = {**AP_COMP, "chave": "ap-12", "data": "2026-10-01", "corrige": "ap-11",
            "dados": {**AP_COMP["dados"], "ciclo": 2025, "periodo": None,
                      "competencias": [{"competencia": "2025-04", "valor": "1,00"}]}}
    fim = {**AP_COMP, "chave": "ap-13", "data": "2026-10-10", "corrige": "ap-12"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP, meio, fim],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ap-13"


def test_ensaio_do_apostilamento_nao_grava_previsao(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP],
                                                                pleitos_anteriores=[PLEITO_2026])]), ensaio=True)
    assert conn.execute("SELECT COUNT(*) FROM reajuste_previsoes").fetchone()[0] == 0


# --- issue #399: correcao de pleito anterior aplicado pelo YAML ---------------------------------------

from app import pleitos as pleitos_mod

PRAZO_ERRADO = {"tipo": "prazo", "oficio": "CT-001-LT-2026", "data": "2026-08-14", "data_base": None,
                "ciclo": None, "dias": 180}
PRAZO_CERTO = {**PRAZO_ERRADO, "data": "2026-05-06", "corrige": {"oficio": "CT-001-LT-2026", "data": "2026-08-14"}}


def _pleito_auditoria(conn):
    return [(json.loads(r[0] or "null"), json.loads(r[1])) for r in conn.execute(
        "SELECT antes, depois FROM audit_log WHERE acao='cadastro.pleito' ORDER BY id")]


def test_correcao_da_data_do_pleito_grava_audita_e_e_igual_depois(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == ["MT-402/prazo: pleito CT-001-LT-2026: data 14/08/2026 → 06/05/2026"]
    # a aba Prazos lista o pleito com a data nova; nao nasceu outro
    lista = pleitos_mod.listar(conn, 1, ("prazo", "conclusao"))
    assert [(p["numero_oficio"], p["enviado_em"]) for p in lista] == [("CT-001-LT-2026", "2026-05-06")]
    antes, depois = _pleito_auditoria(conn)[-1]
    assert antes == {"enviado_em": "2026-08-14"} and depois == {"enviado_em": "2026-05-06"}
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"] == {"criados": [], "alterados": [], "iguais": 1}
    assert len(_pleito_auditoria(conn)) == 2          # a criacao e a correcao, nada mais


def test_ensaio_da_correcao_relata_e_nao_grava(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO])]), ensaio=True)
    assert any("pleito CT-001-LT-2026: data 14/08/2026 → 06/05/2026" in x for x in r["pleitos"]["alterados"])
    assert conn.execute("SELECT enviado_em FROM pleitos").fetchone()[0] == "2026-08-14"
    assert len(_pleito_auditoria(conn)) == 1


def test_pedido_antigo_tirado_do_arquivo_sai_da_conta_e_volta_com_ele(conn):
    """O pedido de reajuste posto na obra errada seguia como enviado, e o aviso do que falta pedir nao voltava."""
    import datetime
    hoje = datetime.date(2026, 6, 20)
    com, sem = (_cad(contratos=[_contrato(pleitos_anteriores=p)]) for p in ([PLEITO_2026, PRAZO_ERRADO], [PRAZO_ERRADO]))
    def falta_pedir():
        return any(a["tipo"] == "reajuste_pleito" for a in reajuste_mod.avisos(conn, hoje))
    def situacoes():
        return dict(conn.execute("SELECT tipo, situacao FROM pleitos").fetchall())
    cadastro_aplicar.aplicar(conn, 1, com)
    assert not falta_pedir()
    dito = f"MT-402/reajuste {conn.execute('SELECT numero_oficio FROM pleitos').fetchone()[0]}: "
    ensaio = cadastro_aplicar.aplicar(conn, 1, sem, ensaio=True)
    assert ensaio["pleitos"]["alterados"] == [dito + "saiu do arquivo e deixa de contar como enviado"]
    assert situacoes() == {"reajuste": "enviado", "prazo": "enviado"}
    cadastro_aplicar.aplicar(conn, 1, sem)
    assert situacoes() == {"reajuste": "descartado", "prazo": "enviado"} and falta_pedir()
    assert _pleito_auditoria(conn)[-1] == ({"situacao": "enviado"}, {"situacao": "descartado"})
    assert cadastro_aplicar.aplicar(conn, 1, sem)["pleitos"] == {"criados": [], "alterados": [], "iguais": 1}
    r = cadastro_aplicar.aplicar(conn, 1, com)
    assert r["pleitos"]["alterados"] == [dito + "voltou ao arquivo e conta de novo como enviado"]
    assert not falta_pedir() and situacoes() == {"reajuste": "enviado", "prazo": "enviado"}


def test_pedido_tirado_do_arquivo_solta_o_termo_para_o_pedido_que_ficou(conn):
    errado = {**PLEITO_2026, "oficio": "CT-777-LT-2026", "data": "2026-05-02"}
    def aplicar(*pedidos):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=list(pedidos))]))
        return dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall())
    certo = PLEITO_2026["oficio"]
    assert aplicar(PLEITO_2026, errado) == {certo: None, "CT-777-LT-2026": AP_COMP["chave"]}
    assert aplicar(PLEITO_2026) == {certo: AP_COMP["chave"], "CT-777-LT-2026": None}


def test_pedido_corrigido_nao_sai_da_conta_por_estar_no_arquivo_com_o_oficio_novo(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    novo = {**PRAZO_ERRADO, "oficio": "CT-007-LT-2026", "corrige": {"oficio": "CT-001-LT-2026", "data": None}}
    for _ in range(2):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[novo])]))
        assert conn.execute("SELECT situacao FROM pleitos").fetchone()[0] == "enviado"
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert conn.execute("SELECT situacao FROM pleitos").fetchone()[0] == "descartado"
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[novo])]))
    assert conn.execute("SELECT situacao FROM pleitos").fetchone()[0] == "enviado" and len(r["pleitos"]["alterados"]) == 1


def test_correcao_troca_o_oficio_e_reaplicar_e_igual(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    novo = {**PRAZO_ERRADO, "oficio": "CT-007-LT-2026", "corrige": {"oficio": "CT-001-LT-2026", "data": None}}
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[novo])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == ["MT-402/prazo: pleito CT-001-LT-2026: ofício CT-001-LT-2026 → CT-007-LT-2026"]
    assert [tuple(x) for x in conn.execute("SELECT numero_oficio, enviado_em FROM pleitos")] == [
        ("CT-007-LT-2026", "2026-08-14")]
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["iguais"] == 1


def test_corrigir_pleito_que_nao_existe_ou_com_data_gravada_diferente_e_erro(conn):
    with pytest.raises(ValueError, match="pleito CT-001-LT-2026 \\(prazo\\) a corrigir não existe"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    errada = {**PRAZO_CERTO, "corrige": {"oficio": "CT-001-LT-2026", "data": "2026-08-15"}}
    with pytest.raises(ValueError, match="gravado com a data 14/08/2026, não 15/08/2026"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[errada])]))
    assert conn.execute("SELECT enviado_em FROM pleitos").fetchone()[0] == "2026-08-14"


def test_pleito_criado_pela_tela_nao_se_corrige_pelo_cadastro(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    conn.execute("INSERT INTO pleitos (contrato_id, tipo, origem, dias, numero_oficio, situacao, enviado_em) "
                 "VALUES (1, 'prazo', 'sistema', 180, 'CT-001-LT-2026', 'enviado', '2026-08-14')")
    conn.commit()
    with pytest.raises(ValueError, match="pleito CT-001-LT-2026 \\(prazo\\) foi criado pela tela"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO])]))
    assert conn.execute("SELECT enviado_em FROM pleitos").fetchone()[0] == "2026-08-14"


def test_correcao_da_data_religa_o_pleito_de_reajuste_ao_termo(conn):
    # aplicado com a data da copia (depois do termo de 15/09): o termo nao o atende
    errado = {**PLEITO_2026, "data": "2026-10-20"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[errado])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None
    certo = {**PLEITO_2026, "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-10-20"}}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[certo])]))
    assert tuple(conn.execute("SELECT enviado_em, instrumento_chave FROM pleitos").fetchone()) == ("2026-04-23", "ap-11")
    assert "MT-402/reajuste CT-122-LT-2026: atendido por ap-11" in r["pleitos"]["alterados"]
    # e o contrario: corrigida para depois do termo, a ligacao se desfaz
    tarde = {**PLEITO_2026, "data": "2026-10-20", "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-04-23"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[tarde])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None
    antes, depois = _pleito_auditoria(conn)[-1]
    assert antes == {"enviado_em": "2026-04-23", "instrumento_chave": "ap-11"}
    assert depois == {"enviado_em": "2026-10-20", "instrumento_chave": None}


def test_correcao_so_do_oficio_mantem_o_termo_que_atende_o_pleito(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[PLEITO_2026])]))
    novo = {**PLEITO_2026, "oficio": "CT-123-LT-2026", "corrige": {"oficio": "CT-122-LT-2026", "data": None}}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[novo])]))
    assert tuple(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchone()) == ("CT-123-LT-2026", "ap-11")
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste: pleito CT-122-LT-2026: ofício CT-122-LT-2026 → CT-123-LT-2026"]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == 1


def test_numero_antigo_usado_depois_pela_tela_nao_trava_a_reaplicacao(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    novo = {**PRAZO_ERRADO, "oficio": "CT-007-LT-2026", "corrige": {"oficio": "CT-001-LT-2026", "data": None}}
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[novo])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    conn.execute("INSERT INTO pleitos (contrato_id, tipo, origem, dias, numero_oficio, situacao, enviado_em) "
                 "VALUES (1, 'prazo', 'sistema', 90, 'CT-001-LT-2026', 'enviado', '2026-10-01')")
    conn.commit()
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["iguais"] == 1


def test_pleito_corrigido_escrito_de_outro_jeito_na_lista_e_erro(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO])]))
    velho = {**PRAZO_ERRADO, "oficio": "CT/001/LT/2026"}
    novo = {**PRAZO_ERRADO, "oficio": "CT-007-LT-2026", "corrige": {"oficio": "CT-001-LT-2026", "data": None}}
    with pytest.raises(ValueError, match="CT-001-LT-2026 \\(prazo\\) é corrigido por outro item"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[novo, velho])]))




# --- issue #390: o aditivo de valor de natureza reajuste (SES) atende o pleito como o apostilamento ---

TA_REAJ = {**AD_VALOR, "chave": "ta-08", "numero": "019/2024/01/08", "data": "2026-07-30",
           "delta_valor_centavos": 100_01, "natureza": "reajuste"}


def test_pleito_enviado_antes_do_aditivo_de_reajuste_fica_ligado_a_ele(conn):
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ta-08"
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: atendido por ta-08"]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == 1
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"], k["apostilamento"]["numero"]) == (2026, "apostilado", "019/2024/01/08")
    # reaplicar nao religa nem audita de novo
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == []
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == 1


def test_aditivo_de_execucao_nao_atende_pleito_e_o_de_reajuste_nao_pega_o_enviado_depois(conn):
    execucao = {**TA_REAJ, "chave": "ta-07", "natureza": "execucao"}
    depois = {**PLEITO_2026, "oficio": "CT-200-LT-2026", "data": "2026-08-05"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[execucao],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[execucao, TA_REAJ],
                                                                pleitos_anteriores=[PLEITO_2026, depois])]))
    ligados = dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall())
    assert ligados == {"CT-122-LT-2026": "ta-08", "CT-200-LT-2026": None}


def test_ciclo_declarado_no_aditivo_liga_o_pleito_desse_ciclo_e_nao_o_do_ciclo_da_data(conn):
    # revisor (PR #407): o termo do reajuste de 2025 assinado depois do aniversario de 2026, com o pleito de 2026 ja'
    # enviado: o `ciclo` do cadastro liga o pleito de 2025; o de 2026 segue esperando (o aviso dele nao some)
    pleito_2025 = {**PLEITO_2026, "oficio": "CT-90-LT-2025", "data": "2025-04-20", "ciclo": 2025}
    tardio = {**TA_REAJ, "dados": {"ciclo": 2025}}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[tardio],
                                                                    pleitos_anteriores=[pleito_2025, PLEITO_2026])]))
    ligados = dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall())
    assert ligados == {"CT-090-LT-2025": "ta-08", "CT-122-LT-2026": None}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-090-LT-2025: atendido por ta-08"]
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"]) == (2026, "apostilamento_pendente")


PLEITO_2025 = {**PLEITO_2026, "oficio": "CT-90-LT-2025", "data": "2025-04-20", "ciclo": 2025}


def _ta(conn):
    return tuple(conn.execute("SELECT data_base_mes, ciclo_reajuste FROM aditivos WHERE chave_cadastro='ta-08'").fetchone())


def test_ciclo_declarado_fica_guardado_e_vale_sem_pleito(conn):
    # revisor e gate Sol (rodada 2, PR #407; migracao 058): base 2023-04, termo de 2025 assinado em 30/07/2026 com
    # `ciclo: 2025`, sem pleito: o 2025 fica apostilado pelo aditivo e o 2026 continua pendente
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2025}}])]))
    assert _ta(conn) == ("2023-04", 2025)
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2025, True)["chave"] == "ta-08"
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"]) == (2026, "pleito_pendente")


def test_reaplicar_com_ciclo_declarado_move_a_ligacao_para_o_pleito_desse_ciclo(conn):
    # gate Sol (rodada 2): a primeira aplicacao, sem `ciclo`, liga o pleito de 2026 pela data; a segunda, com
    # `ciclo: 2025`, tira a ligacao do de 2026 e liga o de 2025, auditado
    pleitos = [PLEITO_2025, PLEITO_2026]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=pleitos)]))
    assert dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall()) == \
        {"CT-090-LT-2025": None, "CT-122-LT-2026": "ta-08"}
    assert _ta(conn) == ("2023-04", None)
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2025}}],
                                                                    pleitos_anteriores=pleitos)]))
    assert dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall()) == \
        {"CT-090-LT-2025": "ta-08", "CT-122-LT-2026": None}
    assert _ta(conn) == ("2023-04", 2025)
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: sem termo (ta-08 atende o ciclo 2025)",
                                         "MT-402/reajuste CT-090-LT-2025: atendido por ta-08"]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0] == 3
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"]) == (2026, "apostilamento_pendente")
    # reaplicar de novo nao mexe; trocar o ciclo ja' guardado e' instrumento novo
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2025}}],
                                                                    pleitos_anteriores=pleitos)]))
    assert r["pleitos"]["alterados"] == []
    with pytest.raises(ValueError, match="ciclo_reajuste"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2024}}],
                                                                    pleitos_anteriores=pleitos)]))


def test_reaplicar_com_ciclo_sem_pleito_tira_a_ligacao_com_aviso(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ta-08"
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2025}}],
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] is None
    assert any("MT-402/ta-08" in a and "ciclo 2025" in a and "CT-122-LT-2026 saiu" in a for a in r["avisos"]), r["avisos"]


def test_aditivo_aplicado_antes_da_058_recebe_a_base_unica_no_proximo_aplicar(conn):
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    conn.execute("UPDATE aditivos SET data_base_mes=NULL WHERE chave_cadastro='ta-08'"); conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ta(conn) == ("2023-04", None)
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-08"]
    # o contrato ganha outra base, sem declaracao: o aditivo segue na que guardou
    cad2 = _cad(contratos=[_contrato(instrumentos=[TA_REAJ], datas_base=[{"mes": "2023-04", "indice": "setorial"},
                                                                         {"mes": "2023-06", "indice": "SICRO"}])])
    cadastro_aplicar.aplicar(conn, 1, cad2)
    assert _ta(conn) == ("2023-04", None)


MISTO = {**TA_REAJ, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}


def test_misto_de_reajuste_com_prazo_novo_que_atende_o_pleito_deixa_o_ciclo_apostilado(conn):
    # gate Sol (rodada 2): o termo ligado concede o reajuste do ciclo; a prorrogacao nao reabre este ciclo
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[MISTO], pleitos_anteriores=[PLEITO_2026])]))
    assert conn.execute("SELECT instrumento_chave FROM pleitos").fetchone()[0] == "ta-08"
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"], k["aditivo"]) == (2026, "apostilado", None)


def test_misto_de_reajuste_de_outro_ciclo_com_prazo_novo_pede_reemissao_do_pleito_ja_enviado(conn):
    # o termo de 2025 com prorrogacao, assinado depois do pleito de 2026: o 2025 fica apostilado e o 2026, cujo
    # cronograma saiu antes do prazo novo, vai para reemitir
    misto = {**MISTO, "dados": {"ciclo": 2025}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[misto],
                                                                pleitos_anteriores=[PLEITO_2025, PLEITO_2026])]))
    assert dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos").fetchall()) == \
        {"CT-090-LT-2025": "ta-08", "CT-122-LT-2026": None}
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))[0]
    assert (k["ciclo"], k["situacao"], k["aditivo"]["chave_cadastro"]) == (2026, "reemitir", "ta-08")
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2025, True)["chave"] == "ta-08"


# --- issue #409: aditivo corrigido por outro (`corrige`, migracao 059) sai do motor e a ligacao passa adiante ---

TA_CORR = {**TA_REAJ, "chave": "ta-09", "numero": "019/2024/01/09", "data": "2026-08-15", "corrige": "ta-08"}


def _trilha_pleitos(conn):
    return [(json.loads(a), json.loads(d)) for a, d in conn.execute(
        "SELECT antes, depois FROM audit_log WHERE acao='cadastro.pleito_atendido' ORDER BY id")]


def test_aditivo_que_corrige_o_de_reajuste_para_outro_ciclo_move_a_ligacao_com_auditoria(conn):
    # gate Sol (rodada 2, PR #407): o TA1 (ta-08) atendia o pleito de 2026; o TA2 (ta-09) o corrige para o ciclo
    # 2025. So' o 2025 fica apostilado, o 2026 volta a esperar o termo, e a auditoria registra as duas pontas
    pleitos = [PLEITO_2025, PLEITO_2026]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=pleitos)]))
    assert _ligacoes(conn) == {"CT-090-LT-2025": None, "CT-122-LT-2026": "ta-08"}
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**TA_CORR, "dados": {"ciclo": 2025}}],
                                    pleitos_anteriores=pleitos)])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-090-LT-2025": "ta-09", "CT-122-LT-2026": None}
    assert r["pleitos"]["alterados"] == [
        "MT-402/reajuste CT-122-LT-2026: sem termo (ta-09 corrige ta-08 para o ciclo 2025)",
        "MT-402/reajuste CT-090-LT-2025: atendido por ta-09"]
    assert _trilha_pleitos(conn) == [({"instrumento_chave": None}, {"instrumento_chave": "ta-08"}),
                                     ({"instrumento_chave": "ta-08"}, {"instrumento_chave": None}),
                                     ({"instrumento_chave": None}, {"instrumento_chave": "ta-09"})]
    assert conn.execute("SELECT corrige_chave FROM aditivos WHERE chave_cadastro='ta-09'").fetchone()[0] == "ta-08"
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2025, True)["chave"] == "ta-09"
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, True) is None
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-09"]
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 20))[0]
    assert (k["ciclo"], k["situacao"], k["apostilamento"]) == (2026, "apostilamento_pendente", None)
    # reaplicar e' igual: nada se religa nem se audita de novo
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == [] and r["instrumentos"]["alterados"] == []
    assert len(_trilha_pleitos(conn)) == 3


def test_correcao_do_aditivo_no_mesmo_ciclo_herda_o_pleito_do_corrigido(conn):
    # como no apostilamento (PR #411): a correcao atende o pleito que o corrigido atendeu, e nao a reemissao enviada
    # entre as datas dos dois (que segue esperando o termo dela)
    reemissao = {**PLEITO_2026, "oficio": "CT-130-LT-2026", "data": "2026-08-01"}
    pleitos = [PLEITO_2026, reemissao]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=pleitos)]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08", "CT-130-LT-2026": None}
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR], pleitos_anteriores=pleitos)])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-09", "CT-130-LT-2026": None}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: atendido por ta-09 (corrige ta-08)"]
    assert _trilha_pleitos(conn)[-1] == ({"instrumento_chave": "ta-08"}, {"instrumento_chave": "ta-09"})
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-09"]
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


def test_correcao_do_aditivo_aplicada_do_zero_atende_o_pleito_do_corrigido(conn):
    # banco montado do zero com os dois aditivos: o resultado e' o mesmo da aplicacao em duas vezes
    reemissao = {**PLEITO_2026, "oficio": "CT-130-LT-2026", "data": "2026-08-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR],
                                                                pleitos_anteriores=[PLEITO_2026, reemissao])]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-09", "CT-130-LT-2026": None}


def test_corrige_do_aditivo_fica_gravado_e_trava(conn):
    # issue #410 (gate Sol, rodada 1, PR #452): o aditivo aplicado sem `corrige` nao o ganha depois (o retrato dele
    # foi gravado somando o corrigido); o gravado com `corrige` trava -- trocar ou tirar e' erro
    def cad(corrige):
        return _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**TA_CORR, "corrige": corrige}])])
    cadastro_aplicar.aplicar(conn, 1, cad(None))
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-08", "ta-09"]
    with pytest.raises(ValueError, match="não pode ganhar `corrige`"):
        cadastro_aplicar.aplicar(conn, 1, cad("ta-08"))
    assert conn.execute("SELECT corrige_chave FROM aditivos WHERE chave_cadastro='ta-09'").fetchone()[0] is None
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-08", "ta-09"]


def test_corrige_gravado_do_aditivo_trava(conn):
    def cad(corrige):
        return _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**TA_CORR, "corrige": corrige}])])
    cadastro_aplicar.aplicar(conn, 1, cad("ta-08"))
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-09"]
    assert cadastro_aplicar.aplicar(conn, 1, cad("ta-08"))["instrumentos"]["alterados"] == []
    with pytest.raises(ValueError, match="corrige: 'ta-08' → None"):
        cadastro_aplicar.aplicar(conn, 1, cad(None))
    with pytest.raises(ValueError, match="corrige: 'ta-08' → 'ta-07'"):
        cadastro_aplicar.aplicar(conn, 1, cad("ta-07"))


def test_aditivo_de_prazo_que_corrige_o_de_reajuste_nao_o_tira_nem_trava(conn):
    # /code-review: o aditivo de prazo corrige outra coisa no de reajuste (o prazo); o reajuste segue valendo, a
    # ligacao fica, e o `corrige` dele nao trava o aplicar (o motor nao o le)
    prazo = {**AD_VALOR, "chave": "ta-10", "tipo": "aditivo_prazo", "numero": "019/2024/01/10", "data": "2026-08-20",
             "delta_valor_centavos": 0, "nova_execucao_fim": "2027-06-30", "natureza": None, "corrige": "ta-08"}
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, prazo], pleitos_anteriores=[PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08"}
    assert [a["chave"] for a in reajuste_mod.aditivos_de_reajuste(conn, 1)] == ["ta-08"]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**prazo, "corrige": None}],
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    assert r["instrumentos"]["alterados"] == [] and r["pleitos"]["alterados"] == []


def test_correcao_sem_base_determinavel_tira_a_ligacao_do_corrigido_com_aviso(conn):
    # /code-review: o contrato ganhou a segunda data-base e a correcao nao declara a dela; o corrigido deixa de valer
    # e o pleito dele volta a esperar o termo, com aviso (nada some em silencio)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    duas = [{"mes": "2023-04", "indice": "setorial"}, {"mes": "2023-06", "indice": "SICRO"}]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR], datas_base=duas,
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": None}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: sem termo (ta-09 corrige ta-08)"]
    assert any("MT-402/ta-09" in a and "CT-122-LT-2026" in a and "ligação saiu" in a for a in r["avisos"]), r["avisos"]
    assert _trilha_pleitos(conn)[-1] == ({"instrumento_chave": "ta-08"}, {"instrumento_chave": None})


@pytest.mark.parametrize("com_correcao", [False, True])
def test_pleito_do_ciclo_cadastrado_tarde_e_o_atendido_com_ou_sem_correcao(conn, com_correcao):
    # gate Sol (rodada 1, PR #433), refutado com este teste: o CT-125, enviado depois do CT-122 e antes da assinatura
    # do TA1, entra no cadastro depois. Sem correcao, o TA1 passa a atende-lo (a ligacao se reconfere pela data a cada
    # aplicar, rodada 2 da PR #407); com o TA2 corrigindo o TA1 no mesmo ciclo, o TA2 atende o mesmo pleito, como o
    # termo de correcao do apostilamento (#414). Herdar o CT-122 daria resultados diferentes nos dois casos
    tarde = {**PLEITO_2026, "oficio": "CT-125-LT-2026", "data": "2026-06-10"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08"}
    instrumentos = [TA_REAJ, TA_CORR] if com_correcao else [TA_REAJ]
    cad = _cad(contratos=[_contrato(instrumentos=instrumentos, pleitos_anteriores=[PLEITO_2026, tarde])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    termo = "ta-09" if com_correcao else "ta-08"
    assert _ligacoes(conn) == {"CT-122-LT-2026": None, "CT-125-LT-2026": termo}
    saiu = ("sem termo (ta-09 corrige ta-08 e atende o CT-125-LT-2026, o último enviado até 30/07/2026)"
            if com_correcao else "sem termo (ta-08 atende o ciclo 2026)")
    assert r["pleitos"]["alterados"] == [f"MT-402/reajuste CT-122-LT-2026: {saiu}",
                                         f"MT-402/reajuste CT-125-LT-2026: atendido por {termo}"]
    assert not any("ligação saiu" in a for a in r["avisos"]), r["avisos"]
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 20))[0]
    assert (k["ciclo"], k["situacao"], k["apostilamento"]["chave"]) == (2026, "apostilado", termo)
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


@pytest.mark.parametrize("ciclo_do_aditivo", [None, 2025])
def test_aditivo_que_corrige_um_apostilamento_nao_mexe_no_pleito_dele(conn, ciclo_do_aditivo):
    # revisor (rodada 1, PR #433): `corrige` entre tabelas nao tem efeito. O ap-09 (ciclo 2025) segue com o pleito de
    # 2025, de outro ciclo (o ta-08 cai em 2026 pela data) ou do mesmo (`ciclo: 2025`), e reaplicar e' "igual"
    ap = {**AP_REAJ, "dados": {"data_base": "2023-04", "ciclo": 2025}}
    ta = {**TA_REAJ, "corrige": "ap-09", "dados": {"ciclo": ciclo_do_aditivo} if ciclo_do_aditivo else {}}
    cad = _cad(contratos=[_contrato(instrumentos=[ap, ta], pleitos_anteriores=[PLEITO_2025, PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn)["CT-090-LT-2025"] == "ap-09"
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2025, True)["chave"] == "ap-09"
    auditorias = len(_trilha_pleitos(conn))
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == [] and _ligacoes(conn)["CT-090-LT-2025"] == "ap-09"
    assert len(_trilha_pleitos(conn)) == auditorias


@pytest.mark.parametrize("ciclo_do_termo", [2026, 2025])
def test_apostilamento_que_corrige_um_aditivo_nao_mexe_no_pleito_dele(conn, ciclo_do_termo):
    # issue #442, espelho da PR #433: `corrige` so' tem efeito entre instrumentos da mesma tabela. O ta-08 segue com o
    # pleito de 2026, com o apostilamento no mesmo ciclo ou em outro, e o segundo aplicar sai "igual", sem auditoria nova
    ap = {**AP_REAJ, "chave": "ap-12", "numero": "019/2024/02/12", "data": "2026-08-15", "corrige": "ta-08",
          "dados": {"data_base": "2023-04", "ciclo": ciclo_do_termo}}
    pleitos = [PLEITO_2025, PLEITO_2026]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=pleitos)]))
    assert _ligacoes(conn) == {"CT-090-LT-2025": None, "CT-122-LT-2026": "ta-08"}
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, ap], pleitos_anteriores=pleitos)])
    cadastro_aplicar.aplicar(conn, 1, cad)
    esperado = {"CT-090-LT-2025": "ap-12" if ciclo_do_termo == 2025 else None, "CT-122-LT-2026": "ta-08"}
    assert _ligacoes(conn) == esperado
    auditorias = len(_trilha_pleitos(conn))
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == [] and _ligacoes(conn) == esperado
    assert len(_trilha_pleitos(conn)) == auditorias

# --- issue #398: pedido de aditivo de valor (RPFO) enviado antes do sistema ----------------------------------

from app import prazos as prazos_mod

PEDIDO_VALOR = {"tipo": "valor", "oficio": "CT-001-LT-2026", "data": "2026-03-27", "data_base": None, "ciclo": None,
                "dias": None, "valor_centavos": 100000001, "objeto": "1ª RPFO"}


def test_pleito_de_valor_e_gravado_com_o_valor_e_o_objeto_e_nao_duplica(conn):
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[PEDIDO_VALOR])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["criados"] == ["MT-402/valor CT-001-LT-2026"]
    linha = conn.execute("SELECT tipo, origem, situacao, enviado_em, numero_oficio, valor_centavos, objeto "
                         "FROM pleitos").fetchone()
    assert tuple(linha) == ("valor", "cadastro", "enviado", "2026-03-27", "CT-001-LT-2026", 100000001, "1ª RPFO")
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"] == {"criados": [], "alterados": [], "iguais": 1}


def test_pedido_de_valor_sem_aditivo_depois_fica_sem_resposta(conn):
    # o aditivo de valor assinado ANTES do pedido nao o atende; o de prazo depois dele tambem nao
    antes = {**AD_VALOR, "data": "2026-01-15"}
    prazo = {**AP_PRAZO, "data": "2026-04-10"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[antes, prazo],
                                                                pleitos_anteriores=[PEDIDO_VALOR])]))
    [p] = prazos_mod.pedidos_de_valor(conn, 1)
    assert (p["numero_oficio"], p["enviado_em"], p["valor_centavos"], p["objeto"]) == (
        "CT-001-LT-2026", "2026-03-27", 100000001, "1ª RPFO")
    assert p["atendido_por"] is None


def test_pedido_de_valor_e_ligado_ao_aditivo_de_valor_assinado_depois(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PEDIDO_VALOR])]))
    assert prazos_mod.pedidos_de_valor(conn, 1)[0]["atendido_por"] is None
    # o aditivo entra numa carga posterior do cadastro: a ligacao e' pela data, na leitura
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR],
                                                                pleitos_anteriores=[PEDIDO_VALOR])]))
    [p] = prazos_mod.pedidos_de_valor(conn, 1)
    assert p["atendido_por"] == {"numero": "019/2024/01/01", "data_assinatura": "2026-06-30", "rotulo": "1º TA"}


def test_pedido_de_valor_e_atendido_pelo_primeiro_aditivo_de_valor_depois_dele(conn):
    ta2 = {**AD_VALOR, "chave": "ta-02", "data": "2026-09-30", "numero": "019/2024/01/02"}
    segundo = {**PEDIDO_VALOR, "oficio": "CT-050-LT-2026", "data": "2026-07-10", "objeto": "2ª RPFO"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AD_VALOR, ta2],
                                                                pleitos_anteriores=[PEDIDO_VALOR, segundo])]))
    por_oficio = {p["numero_oficio"]: p["atendido_por"]["rotulo"] for p in prazos_mod.pedidos_de_valor(conn, 1)}
    assert por_oficio == {"CT-001-LT-2026": "1º TA", "CT-050-LT-2026": "2º TA"}


def test_pleito_de_valor_mudado_no_yaml_fica_como_gravado_e_vira_aviso(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PEDIDO_VALOR])]))
    mudado = {**PEDIDO_VALOR, "valor_centavos": 120000000, "objeto": "1ª RPFO revista"}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[mudado])]))
    assert r["pleitos"]["iguais"] == 1
    assert "MT-402/valor CT-001-LT-2026: valor, objeto no YAML difere do gravado; o gravado fica " \
           "(para corrigir a data ou o ofício, use corrige: {oficio, data})" in r["avisos"]
    assert conn.execute("SELECT valor_centavos FROM pleitos").fetchone()[0] == 100000001
    # igual de verdade: sem aviso
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PEDIDO_VALOR])]))
    assert not any("difere do gravado" in a for a in r["avisos"])


def test_pleito_de_prazo_com_outra_data_no_yaml_vira_aviso(conn):
    prazo = {"tipo": "prazo", "oficio": "331", "data": "2025-11-10", "data_base": None, "ciclo": None, "dias": 120}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[prazo])]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[{**prazo, "data": "2025-08-10"}])]))
    assert any(a.startswith("MT-402/prazo CT-331-LT-2025: data no YAML difere do gravado") for a in r["avisos"])


def test_supressao_e_aditivo_de_reajuste_nao_atendem_o_pedido_de_valor(conn):
    supressao = {**AD_VALOR, "delta_valor_centavos": -1000001}
    de_reajuste = {**AD_VALOR, "chave": "ta-02", "data": "2026-07-30", "numero": "019/2024/01/02",
                   "natureza": "reajuste"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[supressao, de_reajuste],
                                                                pleitos_anteriores=[PEDIDO_VALOR])]))
    assert prazos_mod.pedidos_de_valor(conn, 1)[0]["atendido_por"] is None


def test_indice_reajuste_vem_da_data_base_unica_e_reaplicar_e_igual(conn):
    # issue #397: a coluna do contrato e' derivada de contrato_datas_base, nunca a tabela de precos
    conn.execute("INSERT INTO contratos (orgao, numero_instrumento, objeto, valor_original_centavos, indice_reajuste) "
                 "VALUES ('SINFRA','019/2024/00/00-SINFRA','MT-402',1512720000,'SINAPI')")
    conn.commit()
    c = _contrato(datas_base=[{"mes": "2023-04", "indice": "INCC-DI/FGV"}])
    ensaio = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[c]), ensaio=True)
    assert ensaio["contratos"]["alterados"] == ["MT-402"]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[c]))
    assert conn.execute("SELECT indice_reajuste FROM contratos").fetchone()[0] == "INCC-DI/FGV"
    linha = conn.execute("SELECT * FROM audit_log WHERE acao='cadastro.contrato' ORDER BY id DESC LIMIT 1").fetchone()
    assert "SINAPI" in json.dumps(dict(linha)) and "INCC-DI/FGV" in json.dumps(dict(linha))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[c]))
    assert r["contratos"] == {"criados": [], "alterados": [], "iguais": 1}


def test_indice_reajuste_com_duas_bases_traz_as_duas_com_aplica_a(conn):
    bases = [{"mes": "2022-03", "indice": "FGV/DNIT", "aplica_a": "itens SICRO"},
             {"mes": "2022-01", "indice": "INCC-DI", "aplica_a": "itens SINAPI"}]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(datas_base=bases)]))
    assert conn.execute("SELECT indice_reajuste FROM contratos").fetchone()[0] == \
        "2022-01: INCC-DI (itens SINAPI); 2022-03: FGV/DNIT (itens SICRO)"


# --- PR #411, rodada 1: revisor-adversarial e gate Sol ---------------------------------------------------------

def _ligacoes(conn):
    return dict(conn.execute("SELECT numero_oficio, instrumento_chave FROM pleitos ORDER BY id").fetchall())


def test_correcao_da_data_reavalia_o_termo_ja_ligado_a_outro_pleito_do_ciclo(conn):
    # ap-11 (15/09) atende o CT-120 (01/03); o CT-122 entrou com a data da copia (20/10), depois do termo
    ct120 = {**PLEITO_2026, "oficio": "CT-120-LT-2026", "data": "2026-03-01"}
    errado = {**PLEITO_2026, "data": "2026-10-20"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[AP_COMP],
                                                                pleitos_anteriores=[ct120, errado])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-11", "CT-122-LT-2026": None}
    certo = {**PLEITO_2026, "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-10-20"}}
    cad = _cad(contratos=[_contrato(instrumentos=[AP_COMP], pleitos_anteriores=[ct120, certo])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    # o mesmo estado da aplicacao do zero: o termo atende o ultimo pleito enviado ate' a data dele
    assert _ligacoes(conn) == {"CT-120-LT-2026": None, "CT-122-LT-2026": "ap-11"}
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, True) is not None
    desligado = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.pleito_atendido' "
                             "AND entidade_id=(SELECT id FROM pleitos WHERE numero_oficio='CT-120-LT-2026') "
                             "ORDER BY id DESC LIMIT 1").fetchone()
    assert json.loads(desligado[0]) == {"instrumento_chave": "ap-11"} and json.loads(desligado[1]) == {"instrumento_chave": None}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["iguais"] == 2
    assert _ligacoes(conn) == {"CT-120-LT-2026": None, "CT-122-LT-2026": "ap-11"}


def test_corrige_sem_ano_nem_data_nao_escolhe_entre_dois_anos(conn):
    de_2025 = {**PRAZO_ERRADO, "oficio": "CT-001-LT-2025", "data": "2025-12-20"}
    de_2026 = {**PRAZO_ERRADO, "oficio": "CT-001-LT-2026", "data": "2026-02-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[de_2025, de_2026])]))
    novo = {**de_2025, "data": "2026-01-05", "corrige": {"oficio": "1", "data": None}}
    with pytest.raises(ValueError, match="há mais de um pleito CT-001-LT-<ano> \\(prazo\\)"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[novo, de_2026])]))
    assert [tuple(r) for r in conn.execute("SELECT numero_oficio, enviado_em FROM pleitos ORDER BY id")] == [
        ("CT-001-LT-2025", "2025-12-20"), ("CT-001-LT-2026", "2026-02-01")]


def test_corrige_sem_ano_acha_o_unico_gravado_mesmo_de_outro_ano(conn):
    de_2025 = {**PRAZO_ERRADO, "oficio": "CT-001-LT-2025", "data": "2025-12-20"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[de_2025])]))
    novo = {**de_2025, "data": "2026-01-05", "corrige": {"oficio": "1", "data": None}}
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[novo])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert [tuple(r) for r in conn.execute("SELECT numero_oficio, enviado_em FROM pleitos")] == [
        ("CT-001-LT-2025", "2026-01-05")]
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["iguais"] == 1


def test_corrige_avisa_dias_diferente_do_gravado_e_recusa_ciclo_diferente(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_ERRADO, PLEITO_2026])]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[
        {**PRAZO_CERTO, "dias": 120}, PLEITO_2026])]))
    assert "MT-402/prazo CT-001-LT-2026: dias no YAML difere do gravado; o gravado fica " \
           "(corrige troca só a data e o ofício)" in r["avisos"]
    assert conn.execute("SELECT dias FROM pleitos WHERE tipo='prazo'").fetchone()[0] == 180
    outro_ciclo = {**PLEITO_2026, "ciclo": 2025, "data": "2026-04-20", "corrige": {"oficio": "CT-122-LT-2026", "data": None}}
    with pytest.raises(ValueError, match="gravado no ciclo 2026, não 2025"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO, outro_ciclo])]))


def test_corrige_com_data_antiga_que_nao_bate_com_o_banco_nao_vira_igual(conn):
    # o banco ja' esta' em 06/05 sem ter passado por esta correcao: a data antiga dita (14/08) nao tem prova
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[{**PRAZO_ERRADO, "data": "2026-05-06"}])]))
    with pytest.raises(ValueError, match="gravado com a data 06/05/2026, não 14/08/2026"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[PRAZO_CERTO])]))


def test_correcao_de_pedido_de_valor(conn):
    errado = {**PEDIDO_VALOR, "data": "2026-06-27"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[errado])]))
    certo = {**PEDIDO_VALOR, "corrige": {"oficio": "CT-001-LT-2026", "data": "2026-06-27"}}
    cad = _cad(contratos=[_contrato(pleitos_anteriores=[certo])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == ["MT-402/valor: pleito CT-001-LT-2026: data 27/06/2026 → 27/03/2026"]
    assert not any("difere do gravado" in a for a in r["avisos"])
    assert tuple(conn.execute("SELECT enviado_em, valor_centavos, objeto FROM pleitos").fetchone()) == (
        "2026-03-27", 100000001, "1ª RPFO")
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["iguais"] == 1


# --- PR #411, rodada 2 -------------------------------------------------------------------------------------------

T1 = {**AP_COMP, "chave": "ap-11", "data": "2026-05-01"}
T2 = {**AP_COMP, "chave": "ap-12", "numero": "019/2024/02/12", "data": "2026-07-01", "corrige": "ap-11"}


def test_correcao_da_data_mantem_a_heranca_do_termo_de_correcao(conn):
    # ap-11 (01/05) atende o CT-120 (01/04); o CT-130 (01/06) e' reemissao ainda sem termo; ap-12 corrige ap-11
    ct120 = {**PLEITO_2026, "oficio": "CT-120-LT-2026", "data": "2026-04-01"}
    ct130 = {**PLEITO_2026, "oficio": "CT-130-LT-2026", "data": "2026-06-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1], pleitos_anteriores=[ct120, ct130])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1, T2], pleitos_anteriores=[ct120, ct130])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}
    certo = {**ct120, "data": "2026-04-02", "corrige": {"oficio": "CT-120-LT-2026", "data": "2026-04-01"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1, T2], pleitos_anteriores=[certo, ct130])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}


def test_termo_de_correcao_aplicado_do_zero_atende_o_pleito_do_termo_original(conn):
    ct120 = {**PLEITO_2026, "oficio": "CT-120-LT-2026", "data": "2026-04-01"}
    ct130 = {**PLEITO_2026, "oficio": "CT-130-LT-2026", "data": "2026-06-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1, T2], pleitos_anteriores=[ct120, ct130])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}


def test_correcao_num_ciclo_nao_mexe_no_termo_de_outro_ciclo(conn):
    ap05 = {**AP_COMP, "chave": "ap-05", "numero": "019/2024/02/05", "data": "2025-09-01",
            "dados": {**AP_COMP["dados"], "ciclo": 2025, "periodo": None,
                      "competencias": [{"competencia": "2025-04", "valor": "1,00"}]}}
    ct050 = {**PLEITO_2026, "oficio": "CT-050-LT-2025", "data": "2025-05-01", "ciclo": 2025}
    errado = {**PLEITO_2026, "data": "2026-10-20"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ap05, AP_COMP],
                                                                pleitos_anteriores=[ct050, errado])]))
    assert _ligacoes(conn) == {"CT-050-LT-2025": "ap-05", "CT-122-LT-2026": None}
    id050 = conn.execute("SELECT id FROM pleitos WHERE numero_oficio='CT-050-LT-2025'").fetchone()[0]
    eventos = conn.execute("SELECT COUNT(*) FROM audit_log WHERE entidade='pleito' AND entidade_id=?",
                           (str(id050),)).fetchone()[0]
    certo = {**PLEITO_2026, "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-10-20"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ap05, AP_COMP],
                                                                pleitos_anteriores=[ct050, certo])]))
    assert _ligacoes(conn) == {"CT-050-LT-2025": "ap-05", "CT-122-LT-2026": "ap-11"}
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE entidade='pleito' AND entidade_id=?",
                        (str(id050),)).fetchone()[0] == eventos


def test_reaplicacao_da_correcao_com_ciclo_trocado_no_yaml_e_erro(conn):
    errado = {**PLEITO_2026, "data": "2026-10-20"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[errado])]))
    certo = {**PLEITO_2026, "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-10-20"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[certo])]))
    with pytest.raises(ValueError, match="gravado no ciclo 2026, não 2025"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[{**certo, "ciclo": 2025}])]))


def test_corrige_que_aponta_para_o_estado_atual_sem_correcao_registrada_e_erro(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[{**PRAZO_ERRADO, "data": "2026-05-06"}])]))
    sobra = {**PRAZO_CERTO, "corrige": {"oficio": "CT-001-LT-2026", "data": None}}
    with pytest.raises(ValueError, match="já está com a data 06/05/2026 e esse ofício, sem correção registrada; "
                                         "tire o corrige do item"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(pleitos_anteriores=[sobra])]))


# --- issue #414: termo de correcao ligado pela regra antiga (data do proprio termo) e' religado ------------------

CT120 = {**PLEITO_2026, "oficio": "CT-120-LT-2026", "data": "2026-04-01"}     # P1: antes de ap-11 (01/05)
CT130 = {**PLEITO_2026, "oficio": "CT-130-LT-2026", "data": "2026-06-01"}     # P2: reemissao entre ap-11 e ap-12


def _atendidos(conn):
    return conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.pleito_atendido'").fetchone()[0]


def _legado_p2_t2(conn, instrumentos=(T1, T2), pleitos=(CT120, CT130)):
    """O estado que a carga de antes da PR #411 deixou: ap-12 corrige ap-11 e foi ligado pela data dele (01/07), ao
    CT-130 (reemissao), e nao pela data de ap-11 (01/05), ao CT-120."""
    cad = _cad(contratos=[_contrato(instrumentos=list(instrumentos), pleitos_anteriores=list(pleitos))])
    cadastro_aplicar.aplicar(conn, 1, cad)
    conn.execute("UPDATE pleitos SET instrumento_chave=NULL WHERE numero_oficio='CT-120-LT-2026'")
    conn.execute("UPDATE pleitos SET instrumento_chave='ap-12' WHERE numero_oficio='CT-130-LT-2026'")
    conn.commit()
    return cad


RELIGADO = ["MT-402/reajuste CT-130-LT-2026: sem termo (ap-12 religado ao CT-120-LT-2026, o último enviado até "
            "01/05/2026)",
            "MT-402/reajuste CT-120-LT-2026: atendido por ap-12 (religado)"]


def test_termo_de_correcao_ligado_pela_regra_antiga_e_religado_com_auditoria(conn):
    import datetime
    cad = _legado_p2_t2(conn)
    assert _ligacoes(conn) == {"CT-120-LT-2026": None, "CT-130-LT-2026": "ap-12"}
    assert reajuste_mod.ciclos(conn, 1, datetime.date(2026, 10, 20))[0]["situacao"] == "apostilado"
    antes = _atendidos(conn)
    # o ensaio mostra a mudanca e nao grava
    r = cadastro_aplicar.aplicar(conn, 1, cad, ensaio=True)
    assert r["pleitos"]["alterados"] == RELIGADO
    assert _ligacoes(conn) == {"CT-120-LT-2026": None, "CT-130-LT-2026": "ap-12"}
    assert _atendidos(conn) == antes
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == RELIGADO
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}
    # auditoria dos dois lados: a reemissao perde o termo, o pleito do termo original o ganha
    ids = dict(conn.execute("SELECT numero_oficio, id FROM pleitos").fetchall())
    eventos = [(int(r[0]), json.loads(r[1]), json.loads(r[2])) for r in conn.execute(
        "SELECT entidade_id, antes, depois FROM audit_log WHERE acao='cadastro.pleito_atendido' ORDER BY id")][antes:]
    assert eventos == [(ids["CT-130-LT-2026"], {"instrumento_chave": "ap-12"}, {"instrumento_chave": None}),
                       (ids["CT-120-LT-2026"], {"instrumento_chave": None}, {"instrumento_chave": "ap-12"})]
    # a reemissao volta a esperar o termo dela
    assert reajuste_mod.ciclos(conn, 1, datetime.date(2026, 10, 20))[0]["situacao"] == "apostilamento_pendente"


def test_segunda_reaplicacao_do_termo_religado_e_igual_e_nao_audita(conn):
    cad = _legado_p2_t2(conn)
    cadastro_aplicar.aplicar(conn, 1, cad)
    antes = conn.execute("SELECT COUNT(*) FROM audit_log WHERE entidade='pleito'").fetchone()[0]
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"] == {"criados": [], "alterados": [], "iguais": 2}
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE entidade='pleito'").fetchone()[0] == antes


def test_ciclo_sem_cadeia_de_correcao_nao_e_tocado_pela_religacao(conn):
    # ap-05 (ciclo 2025, sem correcao) atendeu o CT-050; o CT-060, enviado antes de ap-05, entrou depois no cadastro.
    # A ligacao do termo original fica como esta': so' o termo de correcao se reconfere
    ap05 = {**AP_COMP, "chave": "ap-05", "numero": "019/2024/02/05", "data": "2025-09-01",
            "dados": {**AP_COMP["dados"], "ciclo": 2025, "periodo": None,
                      "competencias": [{"competencia": "2025-04", "valor": "1,00"}]}}
    ct050 = {**PLEITO_2026, "oficio": "CT-050-LT-2025", "data": "2025-05-01", "ciclo": 2025}
    ct060 = {**PLEITO_2026, "oficio": "CT-060-LT-2025", "data": "2025-08-01", "ciclo": 2025}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ap05], pleitos_anteriores=[ct050])]))
    cad = _legado_p2_t2(conn, instrumentos=(ap05, T1, T2), pleitos=(ct050, ct060, CT120, CT130))
    assert _ligacoes(conn) == {"CT-050-LT-2025": "ap-05", "CT-060-LT-2025": None,
                               "CT-120-LT-2026": None, "CT-130-LT-2026": "ap-12"}
    de_2025 = [str(i) for (i,) in conn.execute("SELECT id FROM pleitos WHERE ciclo=2025")]
    sql = f"SELECT COUNT(*) FROM audit_log WHERE entidade='pleito' AND entidade_id IN ({','.join('?' * len(de_2025))})"
    eventos = conn.execute(sql, de_2025).fetchone()[0]
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == RELIGADO
    assert _ligacoes(conn) == {"CT-050-LT-2025": "ap-05", "CT-060-LT-2025": None,
                               "CT-120-LT-2026": "ap-12", "CT-130-LT-2026": None}
    assert conn.execute(sql, de_2025).fetchone()[0] == eventos


def test_correcao_de_correcao_que_herdou_a_ligacao_antiga_e_religada(conn):
    # ap-12 ficou ligado pela regra antiga ao CT-130; ap-13 corrige ap-12 e herda a ligacao: se reconfere do mesmo jeito
    _legado_p2_t2(conn)
    t3 = {**AP_COMP, "chave": "ap-13", "numero": "019/2024/02/13", "data": "2026-08-01", "corrige": "ap-12"}
    cad = _cad(contratos=[_contrato(instrumentos=[T1, T2, t3], pleitos_anteriores=[CT120, CT130])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ap-13", "CT-130-LT-2026": None}
    antes = _atendidos(conn)
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []
    assert _atendidos(conn) == antes


def test_termo_de_correcao_sem_pleito_ate_a_data_do_original_perde_a_ligacao_antiga_com_aviso(conn):
    # sem o CT-120 no cadastro, pela data de ap-11 nao ha' pleito: a ligacao antiga ao CT-130 sai, com aviso
    cad = _legado_p2_t2(conn, pleitos=(CT130,))
    assert _ligacoes(conn) == {"CT-130-LT-2026": "ap-12"}
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-130-LT-2026": None}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-130-LT-2026: sem termo (ap-12 religado: nenhum pleito do "
                                         "ciclo enviado até 01/05/2026)"]
    assert any(a.startswith("MT-402/ap-12: ") and "CT-130-LT-2026 saiu" in a for a in r["avisos"]), r["avisos"]
    antes = _atendidos(conn)
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == [] and not any("MT-402/ap-12" in a for a in r["avisos"])
    assert _atendidos(conn) == antes


def test_pleito_esperado_atendido_por_outro_termo_nao_tira_a_heranca_e_avisa(conn):
    # code-review (#414): ap-11 atendeu o CT-100; o CT-120, que entrou depois, foi pego pelo aditivo ta-08. Pela data de
    # ap-11 a correcao atenderia o CT-120, que e' do aditivo: nada de adivinhar, a heranca fica e o aplicar avisa
    ct100 = {**PLEITO_2026, "oficio": "CT-100-LT-2026", "data": "2026-03-01"}
    ta = {**TA_REAJ, "data": "2026-04-15", "dados": {"ciclo": 2026}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1], pleitos_anteriores=[ct100])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[T1, ta], pleitos_anteriores=[ct100, CT120])]))
    assert _ligacoes(conn) == {"CT-100-LT-2026": "ap-11", "CT-120-LT-2026": "ta-08"}
    cad = _cad(contratos=[_contrato(instrumentos=[T1, ta, T2], pleitos_anteriores=[ct100, CT120])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-100-LT-2026": "ap-12", "CT-120-LT-2026": "ta-08"}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-100-LT-2026: atendido por ap-12"]
    assert any(a.startswith("MT-402/ap-12: ") and "CT-120-LT-2026" in a and "ta-08" in a for a in r["avisos"]), r["avisos"]
    antes = _atendidos(conn)
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []
    assert _atendidos(conn) == antes


def test_correcao_da_data_de_pleito_nao_perde_a_ligacao_ao_aditivo_de_reajuste(conn):
    # comentario da #414: a correcao de data desliga os pleitos do ciclo, inclusive o ligado ao aditivo de reajuste
    # (#390); o aplicar o religa como numa aplicacao do zero
    errado = {**PLEITO_2026, "data": "2026-10-20"}        # depois do aditivo (30/07)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ],
                                                                pleitos_anteriores=[CT120, errado])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ta-08", "CT-122-LT-2026": None}
    # ainda depois do aditivo: o CT-120 continua atendido por ele
    tarde = {**PLEITO_2026, "data": "2026-08-15", "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-10-20"}}
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[CT120, tarde])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-120-LT-2026": "ta-08", "CT-122-LT-2026": None}
    antes = _atendidos(conn)
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []
    assert _atendidos(conn) == antes
    # antes do aditivo: o ultimo enviado ate' a assinatura passa a ser o atendido
    cedo = {**PLEITO_2026, "corrige": {"oficio": "CT-122-LT-2026", "data": "2026-08-15"}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[CT120, cedo])]))
    assert _ligacoes(conn) == {"CT-120-LT-2026": None, "CT-122-LT-2026": "ta-08"}


# --- issue #410: base inferida cede a declaracao; legado segue a base do pleito ligado; correcao conta so' uma vez ---

def _ta_origem(conn):
    return tuple(conn.execute("SELECT data_base_mes, data_base_origem FROM aditivos "
                              "WHERE chave_cadastro='ta-08'").fetchone())


def _ultima_auditoria_do_aditivo(conn):
    antes, depois = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.instrumento' "
                                 "ORDER BY id DESC LIMIT 1").fetchone()
    return json.loads(antes), json.loads(depois)


def test_declaracao_de_data_base_sobrescreve_a_inferida_com_auditoria(conn):
    # aplicado sem `data_base` com a base unica 2023-04; o contrato ganha a 2023-06 e o YAML passa a declarar que o
    # termo e' dela: a declarada entra, auditada, e o ciclo 2026 que fecha e' o da 2023-06
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ])]))
    assert _ta_origem(conn) == ("2023-04", "unica")
    declarado = {**TA_REAJ, "dados": {"data_base": "2023-06"}}
    cad = _cad(contratos=[_contrato(instrumentos=[declarado], datas_base=DUAS_BASES)])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ta_origem(conn) == ("2023-06", "declarada")
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-08"]
    assert _ultima_auditoria_do_aditivo(conn) == ({"data_base_mes": "2023-04", "data_base_origem": "unica"},
                                                  {"data_base_mes": "2023-06", "data_base_origem": "declarada"})
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-06", 2026, False)["chave"] == "ta-08"
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, False) is None
    ks = {k["data_base_mes"]: k for k in reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 8, 10))}
    assert ks["2023-06"]["apostilamento"]["chave"] == "ta-08"
    assert ks["2023-04"]["apostilamento"] is None
    # reaplicar e' igual; a declarada trava
    assert cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["alterados"] == []
    with pytest.raises(ValueError, match="data_base_mes: '2023-06' → '2023-04'"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
            instrumentos=[{**TA_REAJ, "dados": {"data_base": "2023-04"}}], datas_base=DUAS_BASES)]))
    assert _ta_origem(conn) == ("2023-06", "declarada")


def test_declaracao_diferente_da_base_declarada_e_recusada(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
        instrumentos=[{**TA_REAJ, "dados": {"data_base": "2023-04"}}], datas_base=DUAS_BASES)]))
    assert _ta_origem(conn) == ("2023-04", "declarada")
    with pytest.raises(ValueError, match="data_base_mes: '2023-04' → '2023-06'"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
            instrumentos=[{**TA_REAJ, "dados": {"data_base": "2023-06"}}], datas_base=DUAS_BASES)]))


def test_base_gravada_antes_da_061_cede_a_declaracao_e_a_mesma_declaracao_trava(conn):
    # sem origem (aplicado entre a 058 e a 061): conta como inferida; a mesma base declarada so' marca a origem
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ])]))
    conn.execute("UPDATE aditivos SET data_base_origem=NULL WHERE chave_cadastro='ta-08'"); conn.commit()
    igual = {**TA_REAJ, "dados": {"data_base": "2023-04"}}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[igual], datas_base=DUAS_BASES)]))
    assert _ta_origem(conn) == ("2023-04", "declarada")
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-08"]
    with pytest.raises(ValueError, match="data_base_mes"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
            instrumentos=[{**TA_REAJ, "dados": {"data_base": "2023-06"}}], datas_base=DUAS_BASES)]))


def test_aditivo_legado_ligado_a_pleito_segue_na_base_do_pleito_quando_o_contrato_troca_a_base_unica(conn):
    # aplicado antes da 058 (base vazia) e ligado ao pleito da base 2023-04; o contrato troca a base unica para a
    # 2023-06 antes do primeiro aplicar depois da 058: o aditivo fica na 2023-04 e a ligacao ao pleito nao se perde
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08"}
    conn.execute("UPDATE aditivos SET data_base_mes=NULL, data_base_origem=NULL WHERE chave_cadastro='ta-08'")
    conn.commit()
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026],
                                    datas_base=[{"mes": "2023-06", "indice": "FGV/DNIT"}])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ta_origem(conn) == ("2023-04", "pleito")
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08"}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["alterados"] == []


def test_aditivo_legado_ligado_a_pleitos_de_duas_bases_exige_declaracao(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    conn.execute("INSERT INTO pleitos (contrato_id, tipo, origem, data_base_mes, ciclo, numero_oficio, situacao, "
                 "enviado_em, instrumento_chave) VALUES (1,'reajuste','cadastro','2023-06',2026,'CT-123-LT-2026',"
                 "'enviado','2026-06-23','ta-08')")
    conn.execute("UPDATE aditivos SET data_base_mes=NULL, data_base_origem=NULL WHERE chave_cadastro='ta-08'")
    conn.commit()
    with pytest.raises(ValueError, match="ta-08.*data_base"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], datas_base=DUAS_BASES,
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    assert _ta_origem(conn) == (None, None)


def test_aditivo_de_reajuste_corrigido_sai_do_valor_vigente(conn):
    # comentario da issue (PR #433 da #409): TA1 (+R$ 100,01) e TA2 (+R$ 100,01, corrige o TA1) -- o vigente e o
    # reajuste contratado contam so' o TA2, e o retrato do TA2 nao carrega o delta do TA1
    original = _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ])]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original + 100_01, 100_01)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR])]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original + 100_01, 100_01)
    assert v["valor_vigente_execucao_centavos"] == original
    assert tuple(conn.execute("SELECT valor_anterior_centavos, valor_novo_centavos FROM aditivos "
                              "WHERE chave_cadastro='ta-09'").fetchone()) == (original, original + 100_01)


def test_aditivo_de_reajuste_corrigido_aplicado_do_zero_sai_do_valor_vigente(conn):
    original = _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR])]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 100_01
    assert tuple(conn.execute("SELECT valor_anterior_centavos, valor_novo_centavos FROM aditivos "
                              "WHERE chave_cadastro='ta-09'").fetchone()) == (original, original + 100_01)


def test_aditivo_de_prazo_que_corrige_o_de_reajuste_nao_tira_o_valor_dele(conn):
    original = _contrato()["valor_original_centavos"]
    prazo = {**AD_VALOR, "chave": "ta-10", "tipo": "aditivo_prazo", "numero": "019/2024/01/10", "data": "2026-08-20",
             "delta_valor_centavos": 0, "nova_execucao_fim": "2027-06-30", "natureza": None, "corrige": "ta-08"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, prazo])]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 100_01


TA_CORR2 = {**TA_REAJ, "chave": "ta-10", "numero": "019/2024/01/10", "data": "2026-09-01", "corrige": "ta-08",
            "delta_valor_centavos": 120_01}


def test_duas_correcoes_de_reajuste_do_mesmo_aditivo_sao_recusadas(conn):
    # gate Sol (rodada 1, PR #452): TA2 e TA3 corrigindo o TA1 somariam as duas no vigente; nada e' gravado
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**TA_CORR, "delta_valor_centavos": 110_01}, TA_CORR2])])
    with pytest.raises(ValueError, match="ta-09 já corrige ta-08"):
        cadastro_aplicar.aplicar(conn, 1, cad)
    assert conn.execute("SELECT COUNT(*) FROM aditivos").fetchone()[0] == 0
    # a cadeia (TA3 corrige TA2) e' o caminho: so' o ultimo conta
    original = _contrato()["valor_original_centavos"]
    cadeia = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, {**TA_CORR, "delta_valor_centavos": 110_01},
                                                     {**TA_CORR2, "corrige": "ta-09"}])])
    cadastro_aplicar.aplicar(conn, 1, cadeia)
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original + 120_01, 120_01)
    assert tuple(conn.execute("SELECT valor_anterior_centavos, valor_novo_centavos FROM aditivos "
                              "WHERE chave_cadastro='ta-10'").fetchone()) == (original, original + 120_01)


def test_correcao_com_data_anterior_a_do_corrigido_grava_o_retrato_depois_dele(conn):
    # gate Sol (rodada 2, PR #452): a correcao (e a correcao da correcao) com data anterior a do termo corrigido e'
    # gravada depois dele; cada retrato parte do vigente sem o corrigido
    original = _contrato()["valor_original_centavos"]
    ta2 = {**TA_CORR, "data": "2026-07-20", "delta_valor_centavos": 110_01}
    ta3 = {**TA_CORR2, "data": "2026-07-10", "corrige": "ta-09"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ta3, ta2, TA_REAJ])]))
    retratos = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT chave_cadastro, valor_anterior_centavos, valor_novo_centavos FROM aditivos")}
    assert retratos == {"ta-08": (original, original + 100_01), "ta-09": (original, original + 110_01),
                        "ta-10": (original, original + 120_01)}
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original + 120_01, 120_01)


EX_1 = {**AD_VALOR, "chave": "ex-1", "numero": "019/2024/01/11", "data": "2026-07-20", "delta_valor_centavos": 50_00}


def test_correcao_de_reajuste_com_alvo_de_execucao_e_data_anterior_segue_a_data(conn):
    # issue #458 (revisor, PR #452): o alvo de execucao nao sai do vigente (`_aditivo` nao o desconta), entao a
    # correcao de reajuste nao espera por ele; o retrato dela nao inclui o termo assinado depois
    original = _contrato()["valor_original_centavos"]
    c1 = {**TA_REAJ, "chave": "c-1", "numero": "019/2024/01/12", "data": "2026-07-10", "corrige": "ex-1"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[EX_1, c1])]))
    retratos = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT chave_cadastro, valor_anterior_centavos, valor_novo_centavos FROM aditivos")}
    assert retratos == {"c-1": (original, original + 100_01), "ex-1": (original + 100_01, original + 150_01)}
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 150_01


def test_correcao_de_reajuste_com_alvo_misto_sem_valor_segue_a_data(conn):
    # issue #458 (code-review): o misto de reajuste so' de prazo (delta zero) tambem nao sai do vigente
    original = _contrato()["valor_original_centavos"]
    prazo = {**MISTO, "chave": "tm-1", "numero": "019/2024/01/11", "data": "2026-07-20", "delta_valor_centavos": 0}
    c1 = {**TA_REAJ, "chave": "c-1", "numero": "019/2024/01/12", "data": "2026-07-10", "corrige": "tm-1"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[prazo, c1])]))
    retratos = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT chave_cadastro, valor_anterior_centavos, valor_novo_centavos FROM aditivos")}
    assert retratos == {"c-1": (original, original + 100_01), "tm-1": (original + 100_01, original + 100_01)}


def test_cadeia_de_reajuste_com_data_invertida_e_execucao_no_meio(conn):
    # issue #458: ex-1 (20/07), ta-08 (30/07), ta-09 (15/07, corrige ta-08), ta-10 (10/07, corrige ta-09), ex-2
    # (01/08); a cadeia espera o alvo de reajuste e os de execucao seguem a data: ex-1, ta-08, ta-09, ta-10, ex-2
    original = _contrato()["valor_original_centavos"]
    ta9 = {**TA_CORR, "data": "2026-07-15", "delta_valor_centavos": 110_01}
    ta10 = {**TA_CORR2, "data": "2026-07-10", "corrige": "ta-09"}
    ex2 = {**EX_1, "chave": "ex-2", "numero": "019/2024/01/13", "data": "2026-08-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ta10, ex2, ta9, TA_REAJ, EX_1])]))
    assert [r[0] for r in conn.execute("SELECT chave_cadastro FROM aditivos ORDER BY id")] == [
        "ex-1", "ta-08", "ta-09", "ta-10", "ex-2"]
    retratos = {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT chave_cadastro, valor_anterior_centavos, valor_novo_centavos FROM aditivos")}
    assert retratos == {"ex-1": (original, original + 50_00), "ta-08": (original + 50_00, original + 150_01),
                        "ta-09": (original + 50_00, original + 160_01), "ta-10": (original + 50_00, original + 170_01),
                        "ex-2": (original + 170_01, original + 220_01)}
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original + 220_01, 120_01)


def test_primeiro_ciclo_gravado_e_conferido_contra_a_base_guardada(conn):
    # gate Sol (rodada 1, PR #452): base 2023-04 guardada (unica na aplicacao); com duas bases e sem `data_base` o
    # validar so' confere o formato, e o aplicar recusa o ciclo fora de 2024..2026 (termo de 30/07/2026)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ])]))
    for ciclo in (2099, 2023):
        with pytest.raises(ValueError, match="use um ciclo de 2024 a 2026"):
            cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
                instrumentos=[{**TA_REAJ, "dados": {"ciclo": ciclo}}], datas_base=DUAS_BASES)]))
    assert _ta(conn) == ("2023-04", None)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
        instrumentos=[{**TA_REAJ, "dados": {"ciclo": 2025}}], datas_base=DUAS_BASES)]))
    assert _ta(conn) == ("2023-04", 2025)


def test_base_declarada_nova_e_conferida_contra_o_ciclo_guardado(conn):
    # o ciclo 2024 guardado com a base 2023-04; declarar a base 2023-06 com ele seguiria valendo (2024..2026); um
    # termo de 2026-05 com ciclo 2026 na base 2023-04 nao pode passar para a 2023-06 (aniversario em junho)
    maio = {**TA_REAJ, "data": "2026-05-20", "dados": {"ciclo": 2026}}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[maio])]))
    with pytest.raises(ValueError, match="use um ciclo de 2024 a 2025"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
            instrumentos=[{**maio, "dados": {"ciclo": 2026, "data_base": "2023-06"}}], datas_base=DUAS_BASES)]))


# Issue #489: custo por obra
_CUSTO = {"projeto_rm": "GL.C01.P001", "nao_e_custo": ["2.02", "2.01.22"], "sem_tarefa": "proporcional",
          "grupos": [{"nome": "Terraplanagem", "tarefas": ["001.03"], "itens_planilha": ["2."],
                      "item_chave": {"codigo": "2.1", "unidade": "m³"}},
                     {"nome": "Drenagem", "tarefas": ["001.05", "001.06"], "itens_planilha": ["3."],
                      "item_chave": None}]}


def _grupos(conn):
    from app import contratos
    return contratos.custo_grupos(conn, conn.execute("SELECT id FROM contratos").fetchone()[0])


def test_custo_grava_os_grupos_na_ordem_e_o_projeto(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]))
    assert r["custo"]["criados"] == ["MT-402"]
    assert _grupos(conn) == [
        {"ordem": 1, "nome": "Terraplanagem", "tarefas": ["001.03"], "itens_planilha": ["2."],
         "titulos_planilha": [], "item_chave": {"codigo": "2.1", "unidade": "m³"}},
        {"ordem": 2, "nome": "Drenagem", "tarefas": ["001.05", "001.06"], "itens_planilha": ["3."],
         "titulos_planilha": [], "item_chave": None}]
    c = conn.execute("SELECT projeto_rm, custo_nao_e_custo, custo_sem_tarefa FROM contratos").fetchone()
    assert (c["projeto_rm"], json.loads(c["custo_nao_e_custo"]), c["custo_sem_tarefa"]) == \
        ("GL.C01.P001", ["2.02", "2.01.22"], "proporcional")


def test_custo_reaplicado_nao_cria_linha_nem_auditoria(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]))
    linhas = conn.execute("SELECT id, ordem, nome FROM custo_grupos ORDER BY id").fetchall()
    trilha = conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao LIKE 'cadastro.custo%'").fetchone()[0]
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]))
    assert r["custo"] == {"criados": [], "alterados": [], "iguais": 1}
    assert r["contratos"] == {"criados": [], "alterados": [], "iguais": 1}
    assert [tuple(x) for x in conn.execute("SELECT id, ordem, nome FROM custo_grupos ORDER BY id")] == \
        [tuple(x) for x in linhas]
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao LIKE 'cadastro.custo%'").fetchone()[0] == trilha == 1


def test_custo_alterado_mantem_o_grupo_de_mesmo_nome_e_audita(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]))
    id_dren = conn.execute("SELECT id FROM custo_grupos WHERE nome='Drenagem'").fetchone()[0]
    novo = {**_CUSTO, "grupos": [_CUSTO["grupos"][1], {"nome": "Pavimentação", "tarefas": ["001.07"],
                                                       "itens_planilha": ["4."], "item_chave": None}]}
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=novo)]))
    assert r["custo"]["alterados"] == ["MT-402"]
    assert [(g["ordem"], g["nome"]) for g in _grupos(conn)] == [(1, "Drenagem"), (2, "Pavimentação")]
    assert conn.execute("SELECT id FROM custo_grupos WHERE nome='Drenagem'").fetchone()[0] == id_dren
    antes, depois = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.custo' "
                                 "ORDER BY id DESC").fetchone()
    assert [g["nome"] for g in json.loads(antes)["grupos"]] == ["Terraplanagem", "Drenagem"]
    assert [g["nome"] for g in json.loads(depois)["grupos"]] == ["Drenagem", "Pavimentação"]


def test_obra_sem_custo_nao_grava_e_tirar_a_secao_limpa(conn):
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert _grupos(conn) == [] and conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.custo'"
                                                ).fetchone()[0] == 0
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]))
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato()]))
    assert r["custo"]["alterados"] == ["MT-402"] and _grupos(conn) == []
    assert conn.execute("SELECT projeto_rm FROM contratos").fetchone()[0] is None


def test_custo_no_ensaio_relata_e_nao_grava(conn):
    r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(custo=_CUSTO)]), ensaio=True)
    assert r["custo"]["criados"] == ["MT-402"]
    assert conn.execute("SELECT COUNT(*) FROM custo_grupos").fetchone()[0] == 0


# --- issue #453: aditivo e apostilamento de reajuste do mesmo ciclo; atende o pleito o de data de termo mais antiga ---

def _ap_ciclo(chave, data, corrige=None):
    return {**AP_REAJ, "chave": chave, "numero": f"019/2024/02/{chave[-2:]}", "data": data, "corrige": corrige,
            "dados": {"data_base": "2023-04", "ciclo": 2026}}


def _instrumentos_453(ap_antes, com_corrige):
    # TA_REAJ e' de 30/07/2026 e cai no ciclo 2026 pela data; o apostilamento (o primeiro da cadeia) vem antes ou depois.
    # Na cadeia, conta a data do termo mais antigo dela no ciclo (a mesma que escolhe o pleito, #414)
    ap1 = _ap_ciclo("ap-21", "2026-06-15" if ap_antes else "2026-09-15")
    aps = [ap1, _ap_ciclo("ap-22", "2026-10-01", corrige="ap-21")] if com_corrige else [ap1]
    dono = ("ap-22" if com_corrige else "ap-21") if ap_antes else "ta-08"
    return aps, dono


@pytest.mark.parametrize("com_corrige", [False, True])
@pytest.mark.parametrize("ap_antes", [True, False])
@pytest.mark.parametrize("etapas", [None, "aditivo_primeiro", "apostilamento_primeiro"])
def test_aditivo_e_apostilamento_do_mesmo_ciclo_o_termo_mais_antigo_atende_o_pleito(conn, etapas, ap_antes,
                                                                                      com_corrige):
    aps, dono = _instrumentos_453(ap_antes, com_corrige)
    if etapas == "aditivo_primeiro":
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ],
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    elif etapas == "apostilamento_primeiro":
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=aps,
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, *aps], pleitos_anteriores=[PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": dono}
    k = reajuste_mod.ciclos(conn, 1, __import__("datetime").date(2026, 10, 10))[0]
    assert (k["ciclo"], k["situacao"], k["apostilamento"]["chave"]) == (2026, "apostilado", dono)
    # o aplicar seguinte nao muda nada: sem auditoria nem relato novos
    auditorias = len(_trilha_pleitos(conn))
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["pleitos"]["alterados"] == [] and _ligacoes(conn) == {"CT-122-LT-2026": dono}
    assert not any("ta-08" in a or "ap-2" in a for a in r["avisos"]), r["avisos"]
    assert len(_trilha_pleitos(conn)) == auditorias


def test_banco_vazio_com_aditivo_mais_antigo_liga_direto_ao_aditivo(conn):
    # sem passar pelo apostilamento: uma auditoria so', a do aditivo
    aps, _ = _instrumentos_453(ap_antes=False, com_corrige=False)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, *aps],
                                                                pleitos_anteriores=[PLEITO_2026])]))
    assert _trilha_pleitos(conn) == [({"instrumento_chave": None}, {"instrumento_chave": "ta-08"})]


@pytest.mark.parametrize("ap_antes", [True, False])
def test_ligacao_antiga_que_contraria_a_regra_e_reparada_no_aplicar(conn, ap_antes):
    aps, dono = _instrumentos_453(ap_antes, com_corrige=False)
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, *aps], pleitos_anteriores=[PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    errado = "ta-08" if dono == "ap-21" else "ap-21"
    conn.execute("UPDATE pleitos SET instrumento_chave=?", (errado,)); conn.commit()
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": dono}
    assert _trilha_pleitos(conn)[-1] == ({"instrumento_chave": errado}, {"instrumento_chave": dono})
    assert len(r["pleitos"]["alterados"]) == 1 and dono in r["pleitos"]["alterados"][0]
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


@pytest.mark.parametrize("com_corrige", [False, True])
@pytest.mark.parametrize("ap_antes", [True, False])
def test_ciclo_sem_pleito_com_aditivo_e_apostilamento_fecha_pelo_termo_mais_antigo(conn, ap_antes, com_corrige):
    # sem pleito, o motor conta a data da cadeia como o aplicar (code-review: ap-22 e' de 01/10, mas a cadeia, de 15/06)
    aps, dono = _instrumentos_453(ap_antes, com_corrige)
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, *aps])]))
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, True)["chave"] == dono


@pytest.mark.parametrize("etapas", [None, "aditivo_primeiro", "apostilamento_primeiro"])
def test_empate_de_data_entre_aditivo_e_apostilamento_fica_com_o_apostilamento(conn, etapas):
    # suposicao da PR #591 (empate em decisao na #592): mesma data, o apostilamento atende o pleito, em qualquer ordem
    ap = _ap_ciclo("ap-21", TA_REAJ["data"])
    if etapas:
        primeiro = [TA_REAJ] if etapas == "aditivo_primeiro" else [ap]
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=primeiro,
                                                                    pleitos_anteriores=[PLEITO_2026])]))
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, ap], pleitos_anteriores=[PLEITO_2026])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ap-21"}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


def test_empate_de_data_sem_pleito_fecha_pelo_apostilamento(conn):
    ap = _ap_ciclo("ap-21", TA_REAJ["data"])
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ, ap])]))
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, True)["chave"] == "ap-21"


def test_ciclo_sem_pleito_com_cadeia_de_aditivos_conta_a_data_do_mais_antigo(conn):
    ta1 = {**TA_REAJ, "data": "2026-06-01"}
    ta2 = {**TA_CORR, "data": "2026-10-01"}
    ap = _ap_ciclo("ap-21", "2026-07-01")
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[ta1, ta2, ap])]))
    assert reajuste_mod.apostilamento_do_ciclo(conn, 1, "2023-04", 2026, True)["chave"] == "ta-09"


def test_pleito_do_aditivo_corrigido_passa_ao_apostilamento_mais_antigo_no_mesmo_aplicar(conn):
    # code-review: o CT-122 esta' com o ta-08; entram o ap-21 (15/06) e o ta-09, que corrige o ta-08 (cadeia de 30/07).
    # O apostilamento e' o mais antigo e fica com o pleito ja' no primeiro aplicar; o seguinte nao muda nada
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[TA_REAJ], pleitos_anteriores=[PLEITO_2026])]))
    cad = _cad(contratos=[_contrato(instrumentos=[TA_REAJ, TA_CORR, _ap_ciclo("ap-21", "2026-06-15")],
                                    pleitos_anteriores=[PLEITO_2026])])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ap-21"}
    assert r["pleitos"]["alterados"] == ["MT-402/reajuste CT-122-LT-2026: atendido por ap-21 "
                                         "(termo de 15/06/2026, anterior ao ta-08)"]
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


# --- fiscal sem e-mail (migracao 094) ---------------------------------------------------------------------------------

def _fiscais(conn):
    return [tuple(r) for r in conn.execute("SELECT nome, email, desde, cargo, portaria FROM contrato_fiscais ORDER BY id")]


def test_fiscal_sem_email_grava_nulo_e_aplicar_de_novo_nao_duplica(conn):
    ana = {"nome": "Ana", "email": None, "desde": "2026-01-01", "cargo": "Fiscal do Contrato", "tratamento": "Senhora",
           "portaria": "Portaria n.º 1/2026"}
    zeno = {"nome": "Zeno", "email": "z@orgao-a.exemplo.com.br", "desde": "2025-01-01"}
    cad = _cad(contratos=[_contrato(fiscais=[zeno, ana])])
    cadastro_aplicar.aplicar(conn, 1, cad)
    esperado = [("Zeno", "z@orgao-a.exemplo.com.br", "2025-01-01", None, None),
                ("Ana", None, "2026-01-01", "Fiscal do Contrato", "Portaria n.º 1/2026")]
    assert _fiscais(conn) == esperado
    auditoria_antes = conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.fiscal'").fetchone()[0]
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _fiscais(conn) == esperado
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='cadastro.fiscal'").fetchone()[0] == auditoria_antes
    # a descricao do fiscal sem e-mail tambem se corrige
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[zeno, {**ana, "portaria": "Portaria n.º 2/2026"}])]))
    assert _fiscais(conn)[1] == ("Ana", None, "2026-01-01", "Fiscal do Contrato", "Portaria n.º 2/2026")


def test_email_generico_que_sai_do_cadastro_sai_da_linha_do_fiscal_e_o_que_entra_depois_volta_nela(conn):
    ana = {"nome": "Ana", "email": "protocolo@orgao-a.exemplo.com.br", "desde": "2026-01-01", "cargo": "Fiscal"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[ana])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[{**ana, "email": None}])]))
    assert _fiscais(conn) == [("Ana", None, "2026-01-01", "Fiscal", None)]
    ev = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.fiscal' ORDER BY id DESC LIMIT 1").fetchone()
    assert json.loads(ev["antes"])["email"] == "protocolo@orgao-a.exemplo.com.br" and json.loads(ev["depois"])["email"] is None
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[{**ana, "email": "ana@orgao-a.exemplo.com.br"}])]))
    assert _fiscais(conn) == [("Ana", "ana@orgao-a.exemplo.com.br", "2026-01-01", "Fiscal", None)]


def test_email_que_muda_de_um_endereco_para_outro_continua_acrescentando(conn):
    """So' a entrada e a saida do e-mail corrigem a linha; a troca de endereco segue o historico de sempre."""
    ana = {"nome": "Ana", "email": "a1@orgao-a.exemplo.com.br", "desde": "2026-01-01"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[ana])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=[{**ana, "email": "a2@orgao-a.exemplo.com.br"}])]))
    assert [f[1] for f in _fiscais(conn)] == ["a1@orgao-a.exemplo.com.br", "a2@orgao-a.exemplo.com.br"]


def test_fiscal_tirado_do_arquivo_deixa_de_valer_e_volta_se_o_arquivo_o_traz_de_novo(conn):
    """O fiscal posto na obra errada, e o e-mail trocado por engano e desfeito: vale o do arquivo, e a linha fica."""
    from app import carta, contratos
    zeno = {"nome": "Zeno", "email": "z@orgao-a.exemplo.com.br", "desde": "2026-01-01"}
    outra = {"nome": "Ana", "email": "ana@orgao-b.exemplo.com.br", "desde": "2026-06-01"}

    def aplicar(*fiscais) -> list[str]:
        return cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=list(fiscais))]))["avisos"]
    vigente = lambda: carta.fiscal_vigente(conn, 1, "2026-12-01")["email"]                       # noqa: E731
    aplicar(zeno, outra)
    assert vigente() == outra["email"]
    assert aplicar(zeno) == ["MT-402: o fiscal Ana (desde 01/06/2026, ana@orgao-b.exemplo.com.br) saiu do arquivo e "
                             "deixa de valer na carta e no e-mail"]
    assert vigente() == zeno["email"] and len(_fiscais(conn)) == 2
    assert [f["nome"] for f in contratos.cadastro_da_obra(conn, 1)["fiscais"]] == ["Zeno"]
    ev = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='cadastro.fiscal' ORDER BY id DESC LIMIT 1").fetchone()
    assert (json.loads(ev["antes"])["no_cadastro"], json.loads(ev["depois"])["no_cadastro"]) == (True, False)
    assert aplicar(zeno) == []                                             # dito uma vez so'
    aplicar(zeno, outra)
    assert vigente() == outra["email"] and len(_fiscais(conn)) == 2
    # quem segue no arquivo nao "saiu": o aviso diz so' o que mudou
    ana = "MT-402: o fiscal Ana (desde 01/06/2026, ana@orgao-b.exemplo.com.br) saiu do arquivo e deixa de valer na carta e no e-mail"
    assert aplicar({**zeno, "email": "errado@orgao-a.exemplo.com.br"}) == [
        "MT-402: Zeno segue no arquivo; o e-mail z@orgao-a.exemplo.com.br deixa de valer, e vale "
        "errado@orgao-a.exemplo.com.br", ana]
    assert vigente() == "errado@orgao-a.exemplo.com.br"
    assert aplicar({**zeno, "email": "errado@orgao-a.exemplo.com.br", "desde": "2026-02-01"}) == [
        "MT-402: Zeno segue no arquivo; a data 01/01/2026 deixa de valer, e vale 01/02/2026"]
    aplicar(zeno)
    assert vigente() == zeno["email"]


def test_nome_do_fiscal_corrigido_no_arquivo_e_gravado_e_dito(conn):
    """Mesmo e-mail e mesma data com outro nome: a linha e' corrigida, e o relatorio nao diz "igual"."""
    def aplicar(*fiscais) -> tuple[dict, list]:
        r = cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(fiscais=list(fiscais))]))["contratos"]
        return r, [f[0] for f in conn.execute("SELECT nome FROM contrato_fiscais ORDER BY id")]
    geral = {"nome": "Ana", "email": "fiscalizacao@orgao-a.exemplo.com.br", "desde": "2026-01-01"}
    aplicar(geral)
    r, nomes = aplicar({**geral, "nome": "Bia"})
    assert (r["alterados"], r["iguais"], nomes) == (["MT-402"], 0, ["Bia"])
    antes, depois = map(json.loads, conn.execute(
        "SELECT antes, depois FROM audit_log WHERE acao='cadastro.fiscal' ORDER BY id DESC LIMIT 1").fetchone())
    assert (antes["nome"], depois["nome"], depois["email"]) == ("Ana", "Bia", geral["email"])
    # dois fiscais no mesmo e-mail e na mesma data sao uma linha so', a do ultimo: aplicar de novo nao muda nada
    dois = [{**geral, "nome": "Bia"}, {**geral, "nome": "Caio", "cargo": "Arquiteto"}]
    aplicar(*dois)
    r, nomes = aplicar(*dois)
    assert (r["alterados"], r["iguais"], nomes) == ([], 1, ["Caio"])


def _aplicar_com_ac(conn, linha: str, *fiscais) -> list[str]:
    """Os avisos do aplicar da obra com `linha` em `carta_medicao.ac`."""
    texto = {"reajuste": "sem_carta", "destinatario": None, "ac": [linha], "assinatura": None, "referencia": None,
             "vocativo": None, "textos": {"medicao": {"assunto": "a", "corpo": "c"}}}
    return cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[
        _contrato(fiscais=list(fiscais), carta_medicao=texto)]))["avisos"]


ANA = {"nome": "Ana Maria Exemplo", "email": "ana@orgao-a.exemplo.com.br", "desde": "2026-01-01"}
BIA = {"nome": "Bia Exemplo", "email": "bia@orgao-a.exemplo.com.br", "desde": "2026-02-01"}
ANA_SAIU = ("MT-402: o fiscal Ana Maria Exemplo (desde 01/01/2026, ana@orgao-a.exemplo.com.br) saiu do arquivo e deixa de "
            "valer no e-mail e nas outras cartas")


@pytest.mark.parametrize("linha", ["A/C: Ana Maria Exemplo", "A/C: Eng.ª Ana Exemplo"], ids=["igual", "de_outro_jeito"])
def test_ac_escrito_no_texto_da_carta_com_o_fiscal_de_antes_e_dito_no_aplicar(conn, linha):
    """O "A/C" de `carta_medicao.ac` vence a lista de fiscais: trocar so' a lista nao muda a carta da medicao, e o aplicar
    diz isso em vez de "deixa de valer na carta", ate' o texto ser corrigido."""
    segue = f"MT-402: a carta da medição segue o A/C escrito em carta_medicao.ac ({linha}), e o fiscal agora é Bia Exemplo: confira lá também"
    assert _aplicar_com_ac(conn, linha, ANA) == []
    assert _aplicar_com_ac(conn, linha, ANA, BIA) == [segue]
    assert _aplicar_com_ac(conn, linha, BIA) == [ANA_SAIU, segue]
    assert _aplicar_com_ac(conn, linha, BIA) == [segue]
    assert _aplicar_com_ac(conn, "A/C: Eng.ª Bia Exemplo", BIA) == []


def test_ac_do_texto_que_o_sistema_nao_reconhece_e_dito_na_troca_do_fiscal(conn):
    """Setor, apelido ou nome com erro no "A/C": o aplicar mostra o texto quando a lista muda de pessoa, uma vez so'."""
    linha = "A/C: Setor de Medições"
    segue = f"MT-402: a carta da medição segue o A/C escrito em carta_medicao.ac ({linha}), e "
    assert _aplicar_com_ac(conn, linha, ANA) == []                          # obra nova: a lista e o texto vieram juntos
    assert _aplicar_com_ac(conn, linha, {**ANA, "email": "a2@orgao-a.exemplo.com.br", "cargo": "Fiscal"}) == [
        "MT-402: Ana Maria Exemplo segue no arquivo; o e-mail ana@orgao-a.exemplo.com.br deixa de valer, e vale "
        "a2@orgao-a.exemplo.com.br"]
    assert _aplicar_com_ac(conn, linha, ANA, BIA)[-1] == segue + "o fiscal agora é Bia Exemplo: confira lá também"
    assert _aplicar_com_ac(conn, linha, ANA, BIA) == []
    assert _aplicar_com_ac(conn, linha)[-1] == segue + "a obra está sem fiscal vigente: confira lá também"
    assert _aplicar_com_ac(conn, linha) == []


def test_ac_do_texto_com_duas_pessoas_e_dito_quando_uma_sai(conn):
    """A carta segue com o nome de quem saiu, mesmo trazendo tambem o fiscal vigente. Corrigir o nome nao e' sair."""
    linha = "A/C: Ana Exemplo e Bia Exemplo"
    assert _aplicar_com_ac(conn, linha, {**ANA, "nome": "Ana M. Exemplo"}, BIA) == []
    assert _aplicar_com_ac(conn, linha, ANA, BIA) == []
    assert _aplicar_com_ac(conn, linha, BIA) == [
        ANA_SAIU, f"MT-402: a carta da medição segue o A/C escrito em carta_medicao.ac ({linha}), e o fiscal agora é "
                  "Bia Exemplo: confira lá também"]
    assert _aplicar_com_ac(conn, linha, BIA) == []


# --- `corrige` no aditivo de execucao e de prazo: o instrumento novo substitui o corrigido -------------------------

EX_CERTO = {**EX_1, "chave": "ex-1-ret", "corrige": "ex-1", "delta_valor_centavos": 5_01}


def _retratos(conn):
    return {r[0]: (r[1], r[2]) for r in conn.execute(
        "SELECT chave_cadastro, valor_anterior_centavos, valor_novo_centavos FROM aditivos")}


@pytest.mark.parametrize("de_uma_vez", [False, True])
def test_aditivo_de_execucao_corrigido_sai_do_valor_vigente(conn, de_uma_vez):
    original = _contrato()["valor_original_centavos"]
    if not de_uma_vez:
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[EX_1])]))
        assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 50_00
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[EX_1, EX_CERTO])]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_vigente_execucao_centavos"]) == (original + 5_01, original + 5_01)
    # o corrigido nao se apaga nem se reescreve, e o retrato da correcao nao carrega o valor dele
    assert _retratos(conn) == {"ex-1": (original, original + 50_00), "ex-1-ret": (original, original + 5_01)}


def test_correcao_do_aditivo_de_execucao_no_consorcio_com_cota_que_nao_fecha_no_centavo(conn):
    original = 1_000_000_01
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(
        valor_original_centavos=original, percentual_direito_bp=3333, instrumentos=[EX_1, EX_CERTO])]))
    v = contratos_mod.vigente(conn, 1)
    # cheio 1.000.005,02 x 33,33% = 333.301,673...: um arredondamento so', sobre a soma sem o corrigido
    assert (v["valor_vigente_centavos"], v["cota_vigente_centavos"]) == (1_000_005_02, 333_301_67)


def test_correcao_da_correcao_de_execucao_deixa_so_a_ultima(conn):
    # datas invertidas de proposito: cada correcao e' gravada depois do termo que corrige
    original = _contrato()["valor_original_centavos"]
    certo2 = {**EX_CERTO, "chave": "ex-1-ret2", "corrige": "ex-1-ret", "data": "2026-07-10", "delta_valor_centavos": 7_03}
    certo = {**EX_CERTO, "data": "2026-07-15"}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[certo2, certo, EX_1])]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 7_03
    assert _retratos(conn) == {"ex-1": (original, original + 50_00), "ex-1-ret": (original, original + 5_01),
                               "ex-1-ret2": (original, original + 7_03)}


def test_duas_correcoes_do_mesmo_aditivo_de_execucao_sao_recusadas(conn):
    outra = {**EX_CERTO, "chave": "ex-1-ret2", "delta_valor_centavos": 7_03}
    with pytest.raises(ValueError, match="ex-1-ret já corrige o valor de ex-1"):
        cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[EX_1, EX_CERTO, outra])]))
    assert conn.execute("SELECT COUNT(*) FROM aditivos").fetchone()[0] == 0


def test_corrige_do_aditivo_de_execucao_trava_depois_de_aplicado(conn):
    def cad(corrige):
        return _cad(contratos=[_contrato(instrumentos=[EX_1, {**EX_CERTO, "corrige": corrige}])])
    cadastro_aplicar.aplicar(conn, 1, cad(None))
    with pytest.raises(ValueError, match="não pode ganhar `corrige`"):
        cadastro_aplicar.aplicar(conn, 1, cad("ex-1"))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + 55_01


def test_aditivo_de_prazo_que_corrige_o_misto_troca_a_data_e_deixa_o_valor(conn):
    original = _contrato()["valor_original_centavos"]
    misto = {**EX_1, "tipo": "aditivo_misto", "data": "2026-09-10", "nova_execucao_fim": "2028-03-30",
             "nova_vigencia_fim": "2028-06-30"}
    prazo = {**AP_PRAZO, "chave": "ex-1-ret", "tipo": "aditivo_prazo", "numero": EX_1["numero"], "data": "2026-07-20",
             "corrige": "ex-1", "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": None}
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[misto, prazo])]))
    v = contratos_mod.vigente(conn, 1)
    assert v["valor_vigente_centavos"] == original + 50_00            # o valor nao foi corrigido
    assert v["execucao_fim_vigente"] == "2027-03-30"                  # a data errada sai, mesmo assinada depois
    assert v["vigencia_fim_vigente"] == "2028-06-30"                  # a correcao nao diz a vigencia: fica a do termo


def test_obra_com_numeros_sem_aspas_no_arquivo_se_aplica_de_novo_sem_travar_nem_mudar(conn, tmp_path):
    import shutil
    import yaml
    from app import cadastro_arquivos
    from tests.conftest import CADASTRO_EXEMPLO
    raiz = tmp_path / "cadastro"
    shutil.copytree(CADASTRO_EXEMPLO, raiz)
    arq = raiz / "contratos" / "obra-propria.yaml"
    obra = yaml.safe_load(arq.read_text("utf-8"))
    obra.update(cno=123, numero_processo=456)
    next(i for i in obra["instrumentos"] if i["chave"] == "par-01")["numero"] = 12
    arq.write_text(yaml.safe_dump(obra, allow_unicode=True), "utf-8")
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(raiz))
    r = cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(raiz))
    assert [(k, r[k]["alterados"]) for k in ("contratos", "instrumentos")] == [("contratos", []), ("instrumentos", [])]


@pytest.mark.parametrize("chave", ["par-01", "ap-reaj-01", "end-01", "ta-01"])
def test_seguir_o_aviso_do_campo_sem_uso_num_termo_aplicado_nao_trava_o_cadastro(conn, tmp_path, chave):
    """O validar manda tirar o campo que ninguem le: com o termo ja' aplicado, tirar (ou por) nao e' alterar o termo. O que
    o sistema le continua travado."""
    import shutil
    import yaml
    from app import cadastro_arquivos
    from tests.conftest import CADASTRO_EXEMPLO
    raiz = tmp_path / "cadastro"
    shutil.copytree(CADASTRO_EXEMPLO, raiz)
    arq = raiz / "contratos" / "obra-propria.yaml"
    original = arq.read_text("utf-8")

    def aplica(**mudanca):
        obra = yaml.safe_load(original)
        next(i for i in obra["instrumentos"] if i["chave"] == chave).update(mudanca)
        arq.write_text(yaml.safe_dump(obra, allow_unicode=True), "utf-8")
        cad = cadastro_arquivos.preparar(raiz)
        return [a for a in cad["avisos"] if "não conhece" in a], cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["alterados"]
    avisos, _ = aplica(anotacao="x")
    assert len(avisos) == 1 and avisos[0].endswith("confira o nome ou tire do arquivo")
    assert aplica() == ([], [])
    assert aplica(anotacao="y")[1] == []
    with pytest.raises(ValueError, match="já aplicado não pode ser alterado"):
        aplica(data="2026-01-02")


def test_numero_lido_errado_num_termo_aplicado_entre_aspas_como_foi_lido_nao_trava(conn, tmp_path):
    """`012` sem aspas foi gravado como 10. O numero do reinicio aplicado nao muda: o aviso manda escrever \"10\"."""
    import shutil
    from app import cadastro_arquivos
    from tests.conftest import CADASTRO_EXEMPLO
    import yaml
    raiz = tmp_path / "cadastro"
    shutil.copytree(CADASTRO_EXEMPLO, raiz)
    arq = raiz / "contratos" / "obra-propria.yaml"
    obra = yaml.safe_load(arq.read_text("utf-8"))
    termo = next(i for i in obra["instrumentos"] if i["chave"] == "rei-01")

    def aplica(numero):
        termo["numero"] = numero
        arq.write_text(yaml.safe_dump(obra, allow_unicode=True), "utf-8")
        cad = cadastro_arquivos.preparar(raiz)
        return [a for a in cad["avisos"] if "sem aspas" in a], cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["alterados"]
    (aviso,), _ = aplica(10)
    assert aviso == ('Obra Própria: instrumentos[rei-01].numero: sem aspas no arquivo, foi lido como 10; confira e escreva entre '
                     'aspas. Se o termo já foi aplicado, escreva "10", como foi lido: o número gravado não muda')
    assert aplica("10") == ([], [])


def test_correcao_com_numero_inteiro_e_gravada(conn):
    # `numero: 3`, sem aspas: a correcao compara o numero como texto com o que o banco guarda
    original = _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[{**EX_1, "numero": 3}])]))
    cadastro_aplicar.aplicar(conn, 1, _cad(contratos=[_contrato(instrumentos=[
        {**EX_1, "numero": 3}, {**EX_CERTO, "numero": 3}])]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 5_01


# --- duas correcoes do mesmo termo: por campo, pela origem da cadeia, e sem travar o que ja' foi aplicado -------------

def _inst(i, **k):
    return _cad(contratos=[_contrato(instrumentos=i, **k)])


def _ja_corrigia(conn, chave, alvo):
    """O estado de quem aplicou as duas correcoes antes de a segunda ser recusada."""
    conn.execute("UPDATE aditivos SET corrige_chave=? WHERE chave_cadastro=?", (alvo, chave)); conn.commit()


def test_duas_correcoes_ja_aplicadas_nao_travam_o_cadastro_e_tem_saida(conn):
    original = 1_000_000_01
    contrato = {"valor_original_centavos": original, "percentual_direito_bp": 3333}
    acerto = {**EX_CERTO, "chave": "ex-1-ret2", "delta_valor_centavos": 50_03}
    cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, EX_CERTO, {**acerto, "corrige": None}], **contrato))
    _ja_corrigia(conn, "ex-1-ret2", "ex-1")
    r = cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, EX_CERTO, acerto], **contrato))
    assert r["instrumentos"]["criados"] == [] and r["instrumentos"]["iguais"] == 3
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 50_03      # vale a ultima
    # a saida: um termo novo corrige a ultima com o valor inteiro
    certo = {**EX_CERTO, "chave": "ex-1-ret3", "corrige": "ex-1-ret2"}
    cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, EX_CERTO, acerto, certo], **contrato))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["cota_vigente_centavos"]) == (1_000_005_02, 333_301_67)
    assert _retratos(conn)["ex-1-ret3"] == (original, original + 5_01)
    # corrigir a outra, que ja' nao vale, segue recusado
    with pytest.raises(ValueError, match="ex-1-ret3 já corrige o valor de ex-1"):
        cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, EX_CERTO, acerto, certo, {
            **EX_CERTO, "chave": "ex-1-ret4", "corrige": "ex-1-ret"}], **contrato))


CARGA = {**EX_1, "chave": "carga", "numero": None, "natureza": "execucao", "delta_valor_centavos": 3_000_01}
TA_CERTO = {**EX_1, "chave": "ta-certo", "numero": "019/2024/01/09", "delta_valor_centavos": 3_000_01}


def _estorno(chave, valor, **campos):
    return {**CARGA, "chave": chave, "corrige": "carga", "delta_valor_centavos": valor, **campos}


@pytest.mark.parametrize("estornos", [(-3_000_01,), (-21_01, -2_979_00)])
def test_estorno_soma_com_o_termo_que_acerta_e_o_termo_zerado_nao_aparece(conn, estornos):
    """O cadastro anula o termo lancado por fora com o valor negativo dele, de uma vez ou em partes: trocar um pelo outro
    descontaria do contrato o que o termo anulado nunca chegou a somar."""
    from app import cronograma
    linhas = [CARGA, TA_CERTO, *(_estorno(f"anula-{i}", v) for i, v in enumerate(estornos))]
    r = cadastro_aplicar.aplicar(conn, 1, _inst(linhas))
    assert len(r["instrumentos"]["criados"]) == len(linhas)
    conn.execute("UPDATE aditivos SET natureza=NULL WHERE chave_cadastro='carga'")      # o termo anterior a' classificacao
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + 3_000_01
    termos = {t["chaves"][-1]: t["anulado"] for t in contratos_mod.termos_que_valem(conn, 1)}
    assert termos == {"carga": True, "ta-certo": False}
    assert len(cronograma.curva_comparativa(conn, 1)["aditivos"]) == 1


def test_diferenca_deixa_a_data_e_a_natureza_do_termo(conn):
    termo = {**TA_CERTO, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}
    acerto = {**TA_CERTO, "chave": "acerto", "corrige": "ta-certo", "numero": None, "data": "2026-12-01",
              "delta_valor_centavos": -100_02}
    cadastro_aplicar.aplicar(conn, 1, _inst([termo, acerto]))
    t, = contratos_mod.termos_que_valem(conn, 1)
    assert (t["data_assinatura"], t["delta_valor_centavos"], t["tipo"], t["nova_execucao_fim"]) == (
        termo["data"], 2_899_99, "misto", "2027-06-30")


def test_supressao_de_outro_termo_conta_com_o_termo_relancado(conn):
    """O termo com numero proprio que reduz outro e' um termo assinado: acertar o valor do reduzido nao o tira da conta."""
    reduz = {**TA_CERTO, "chave": "ta-reduz", "numero": "019/2024/01/10", "corrige": "ta-certo", "delta_valor_centavos": -180_03}
    relancado = {**TA_CERTO, "chave": "ta-certo-2", "corrige": "ta-certo", "delta_valor_centavos": 2_000_05}
    original = _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_CERTO, reduz]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 2_819_98
    assert [t["chaves"] for t in contratos_mod.termos_que_valem(conn, 1)] == [["ta-certo"], ["ta-reduz"]]
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_CERTO, reduz, relancado]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 1_820_02


def test_valor_inteiro_e_diferenca_no_mesmo_termo_so_entram_um_sabendo_do_outro(conn):
    original, parte = _contrato()["valor_original_centavos"], _estorno("parte", -100_02)
    inteiro = _estorno("inteiro", 2_500_03)
    cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, parte]))
    with pytest.raises(ValueError, match=r"parte já acerta o valor de carga pela diferença; .*corrige: parte e delta_valor: 0,00"):
        cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, parte, inteiro]))
    zero = _estorno("parte-zero", 0, corrige="parte")
    cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, parte, zero, inteiro]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 2_500_03
    # a diferenca do termo que ja' ganhou outro valor aponta o valor que vale
    with pytest.raises(ValueError, match="inteiro já corrige o valor de carga"):
        cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, parte, zero, inteiro, _estorno("tarde", -1_00)]))
    cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, parte, zero, inteiro, _estorno("tarde", -1_00, corrige="inteiro")]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 2_499_03


def _vigente(conn):
    return contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] - _contrato()["valor_original_centavos"]


def test_diferenca_corrigida_continua_diferenca(conn):
    """A correcao da diferenca, com o mesmo sinal, troca so' a diferenca: o termo com um valor inteiro novo, ou anulado, por
    cima dela e' recusado como seria com a primeira."""
    antes = [CARGA, _estorno("d1", -30_01), _estorno("d2", -20_03, corrige="d1")]
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    assert _vigente(conn) == 3_000_01 - 20_03
    for valor in (80_05, 0):
        with pytest.raises(ValueError, match=r"d2 já acerta o valor de carga pela diferença; .*corrige: d2 e delta_valor: 0,00"):
            cadastro_aplicar.aplicar(conn, 1, _inst([*antes, _estorno("inteiro", valor)]))
    zero = _estorno("d2-zero", 0, corrige="d2")
    cadastro_aplicar.aplicar(conn, 1, _inst([*antes, zero, _estorno("inteiro", 80_05)]))
    assert _vigente(conn) == 80_05


def test_estorno_errado_e_corrigido_anula_o_termo(conn):
    cadastro_aplicar.aplicar(conn, 1, _inst([CARGA, _estorno("d1", -2_000_01), _estorno("d2", -3_000_01, corrige="d1")]))
    t, = contratos_mod.termos_que_valem(conn, 1)
    assert (_vigente(conn), t["anulado"]) == (0, True)


def _obedece(conn, antes, novo):
    """Registra `novo` fazendo o que cada recusa manda, como faz quem opera o cadastro. Devolve as recusas."""
    novos, recusas = [novo], []
    while len(recusas) < 8:
        try:
            cadastro_aplicar.aplicar(conn, 1, _inst([*antes, *novos]))
            return recusas
        except ValueError as e:
            m = str(e)
        recusas.append(m)
        if zero := re.search(r"aditivo_valor com corrige: ([\w-]+) e delta_valor: 0,00", m):
            antes = [*antes, _estorno(f"zero-{len(recusas)}", 0, corrige=zero[1])]
        elif partes := dict(re.findall(r"(o valor|o fim da execução) \(corrige: ([\w-]+)\)", m)):
            novos = [{**novo, "chave": "so-valor", "tipo": "aditivo_valor", "nova_execucao_fim": None, "corrige": partes["o valor"]},
                     {**novo, "chave": "so-prazo", "tipo": "aditivo_prazo", "natureza": None, "delta_valor_centavos": 0,
                      "corrige": partes["o fim da execução"]}]
        else:
            novos = [{**novo, "corrige": re.search(r"corrige: ([\w-]+)\)", m)[1]}]
    raise AssertionError(recusas)


@pytest.mark.parametrize("acertos", [
    ["prazo>termo", "dif>termo"], ["prazo>termo", "dif>termo", "dif2>dif"], ["prazo>termo", "valor>termo", "dif>valor"],
    ["prazo>termo", "valor>termo", "dif>valor", "dif2>dif"], ["dif>termo", "prazo>dif"], ["valor>termo", "dif>valor", "prazo>dif"],
    ["dif>termo", "dif2>termo", "prazo>termo"]])
def test_obedecer_as_recusas_da_o_valor_que_se_lancou(conn, acertos):
    """O termo acertado em partes e pela diferenca e' lancado de novo por inteiro: o valor nao entra no lugar da diferenca
    nem no do zero que a anulou."""
    termo = {**CARGA, "chave": "termo", "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}
    antes = [termo]
    for acerto in acertos:
        chave, corrige = acerto.split(">")
        antes.append({**_estorno(chave, {"valor": 80_05, "dif": -10_03, "dif2": -20_07}.get(chave, 0), corrige=corrige), **(
            {"tipo": "aditivo_prazo", "natureza": None, "nova_execucao_fim": "2027-08-30"} if chave == "prazo" else {})})
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    recusas = _obedece(conn, antes, {**termo, "chave": "de-novo", "corrige": "termo", "data": "2026-11-11",
                                     "delta_valor_centavos": 75_07})
    t, = contratos_mod.termos_que_valem(conn, 1)
    assert (_vigente(conn), t["data_assinatura"], t["nova_execucao_fim"]) == (75_07, "2026-11-11", "2027-06-30"), recusas


@pytest.mark.parametrize("alvo", ["zero", "carga"])
def test_valor_inteiro_depois_de_anulada_a_diferenca_vale_sozinho(conn, alvo):
    """O zero anula a diferenca, e nao o termo: o valor que corrige o zero ("a correcao corrige a correcao") e' o do termo."""
    antes = [CARGA, _estorno("dif", -30_01), _estorno("zero", 0, corrige="dif")]
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    assert _vigente(conn) == 3_000_01
    antes.append(_estorno("inteiro", 80_05, corrige=alvo))
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    assert _vigente(conn) == 80_05
    # a diferenca nova, por cima do zero antigo, e' recusada: o valor que vale e' o do lancamento inteiro
    with pytest.raises(ValueError, match="inteiro já corrige o valor de carga"):
        cadastro_aplicar.aplicar(conn, 1, _inst([*antes, _estorno("dif2", -1_00, corrige="zero")]))


def test_diferenca_ambigua_e_recusada_com_a_saida(conn):
    antes = [{**CARGA, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}, _estorno("dif", -30_01)]
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    # para acertar a diferenca, a diferenca inteira; para dizer o valor do termo, anular a diferenca antes
    with pytest.raises(ValueError, match=r"sinal contrário ao da diferença dif\..*corrige: dif e delta_valor: 0,00\) e corrija carga"):
        cadastro_aplicar.aplicar(conn, 1, _inst([*antes, _estorno("menos", 10_01, corrige="dif")]))
    com_data = _estorno("com-data", -5_03, tipo="aditivo_misto", nova_execucao_fim="2027-07-30")
    with pytest.raises(ValueError, match="a diferença não leva data; .*os dois com corrige: carga"):
        cadastro_aplicar.aplicar(conn, 1, _inst([*antes, com_data]))
    # e a correcao da diferenca tambem nao: o valor troca a diferenca, e a data, a de quem a disse por ultimo
    with pytest.raises(ValueError, match="a diferença não leva data; .*os dois com corrige: dif"):
        cadastro_aplicar.aplicar(conn, 1, _inst([*antes, {**com_data, "corrige": "dif"}]))
    antes += [_estorno("dif2", -5_03), _estorno("data", 0, tipo="aditivo_prazo", natureza=None, nova_execucao_fim="2027-07-30")]
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    assert (_vigente(conn), contratos_mod.vigente(conn, 1)["execucao_fim_vigente"]) == (3_000_01 - 30_01 - 5_03, "2027-07-30")
    antes += [_estorno("dif3", -20_07, corrige="dif"), _estorno("data2", 0, tipo="aditivo_prazo", natureza=None,
                                                               nova_execucao_fim="2027-08-30", corrige="data")]
    cadastro_aplicar.aplicar(conn, 1, _inst(antes))
    assert (_vigente(conn), contratos_mod.vigente(conn, 1)["execucao_fim_vigente"]) == (3_000_01 - 20_07 - 5_03, "2027-08-30")


def test_termo_assinado_que_reduz_outro_e_muda_o_prazo_entra(conn):
    termo = {**TA_CERTO, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-06-30"}
    reduz = {**termo, "chave": "ta-reduz", "numero": "019/2024/01/10", "corrige": "ta-certo", "delta_valor_centavos": -600_03,
             "nova_execucao_fim": "2027-08-30"}
    cadastro_aplicar.aplicar(conn, 1, _inst([termo, reduz]))
    assert (_vigente(conn), contratos_mod.vigente(conn, 1)["execucao_fim_vigente"]) == (3_000_01 - 600_03, "2027-08-30")


def test_supressao_acertada_para_menos_guarda_a_data_dela(conn):
    """O termo com numero proprio que reduz outro tem a sua data: o acerto dele, lancado depois, nao a muda."""
    reduz = {**TA_CERTO, "chave": "ta-reduz", "numero": "019/2024/01/10", "corrige": "ta-certo", "delta_valor_centavos": -600_03}
    acerto = {**reduz, "chave": "acerto", "numero": None, "corrige": "ta-reduz", "delta_valor_centavos": 200_01, "data": "2026-12-10"}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_CERTO, reduz, acerto]))
    assert [(t["chaves"][-1], t["data_assinatura"], t["delta_valor_centavos"]) for t in contratos_mod.termos_que_valem(conn, 1)] == [
        ("ta-certo", TA_CERTO["data"], 3_000_01), ("ta-reduz", reduz["data"], -400_02)]


def test_segunda_correcao_de_valor_por_caminho_indireto_e_recusada(conn):
    # x corrige a correcao de prazo do ex-1 e y corrige o proprio ex-1: as duas trazem o valor do mesmo termo
    misto = {**EX_1, "tipo": "aditivo_misto", "nova_execucao_fim": "2028-03-30"}
    prazo = {**AP_PRAZO, "chave": "ex-1-prazo", "tipo": "aditivo_prazo", "numero": EX_1["numero"], "corrige": "ex-1",
             "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": None}
    x = {**EX_CERTO, "corrige": "ex-1-prazo"}
    y = {**EX_CERTO, "chave": "ex-1-ret2", "delta_valor_centavos": 7_03}
    cadastro_aplicar.aplicar(conn, 1, _inst([misto, prazo, x]))
    original = _contrato()["valor_original_centavos"]
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 5_01
    with pytest.raises(ValueError, match="ex-1-ret já corrige o valor de ex-1"):
        cadastro_aplicar.aplicar(conn, 1, _inst([misto, prazo, x, y]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 5_01


def test_correcao_de_reajuste_por_caminho_indireto_e_recusada(conn):
    # o motor do reajuste so' le a correcao direta: a que passa pelo termo de prazo somaria as duas
    misto = {**TA_REAJ, "tipo": "aditivo_misto", "nova_execucao_fim": "2028-03-30"}
    prazo = {**AP_PRAZO, "chave": "ta-08-prazo", "tipo": "aditivo_prazo", "numero": TA_REAJ["numero"],
             "corrige": "ta-08", "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": None}
    corr = {**TA_REAJ, "chave": "ta-08-ret", "corrige": "ta-08-prazo", "delta_valor_centavos": 7_03}
    with pytest.raises(ValueError, match=r"o valor que vale é o de ta-08; corrija esse termo \(corrige: ta-08\)"):
        cadastro_aplicar.aplicar(conn, 1, _inst([misto, prazo, corr]))
    cadastro_aplicar.aplicar(conn, 1, _inst([misto, prazo, {**corr, "corrige": "ta-08"}]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_reajuste_centavos"], v["execucao_fim_vigente"]) == (7_03, "2027-03-30")


def test_segunda_correcao_de_prazo_do_mesmo_termo_e_recusada_e_a_ja_aplicada_vale_a_ultima(conn):
    from app import prazos
    ta = {**AP_PRAZO, "chave": "ta-1", "tipo": "aditivo_prazo", "numero": "019/2024/01/01", "data": "2026-07-10",
          "nova_execucao_fim": "2028-03-30", "nova_vigencia_fim": "2028-06-28"}
    r1 = {**ta, "chave": "ta-1-ret", "corrige": "ta-1", "nova_execucao_fim": "2027-04-30", "nova_vigencia_fim": "2027-07-29"}
    r2 = {**ta, "chave": "ta-1-ret2", "corrige": "ta-1", "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": "2027-06-28"}
    with pytest.raises(ValueError, match="ta-1-ret já corrige o fim da execução de ta-1"):
        cadastro_aplicar.aplicar(conn, 1, _inst([ta, r1, r2]))
    # uma correcao para cada data nao e' repeticao
    cadastro_aplicar.aplicar(conn, 1, _inst([ta, {**r1, "nova_vigencia_fim": None}, {**r2, "nova_execucao_fim": None}]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == ("2027-04-30", "2027-06-28")
    conn.execute("UPDATE aditivos SET nova_execucao_fim='2027-03-30' WHERE chave_cadastro='ta-1-ret2'"); conn.commit()
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2027-03-30"
    texto = prazos.historico_texto(conn, 1)
    assert "30/03/2027" in texto and "30/04/2027" not in texto and "2028" not in texto


# --- a natureza errada se corrige com um termo novo de mesmo numero --------------------------------------------------

def test_termo_de_execucao_que_era_reajuste_conta_uma_vez_so(conn):
    original = 1_000_000_01
    contrato = {"valor_original_centavos": original, "percentual_direito_bp": 3333, "pleitos_anteriores": [PLEITO_2026]}
    errado = {**TA_REAJ, "natureza": "execucao"}
    certo = {**TA_REAJ, "chave": "ta-08-ret", "corrige": "ta-08", "data": "2026-07-25"}     # data anterior, de proposito
    cadastro_aplicar.aplicar(conn, 1, _inst([errado], **contrato))
    assert _ligacoes(conn) == {"CT-122-LT-2026": None}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo], **contrato))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_vigente_execucao_centavos"], v["valor_reajuste_centavos"]) == (
        original + 100_01, original, 100_01)
    assert v["cota_vigente_centavos"] == 333_333_34        # 1.000.100,02 x 33,33% = 333.333,336...
    assert _retratos(conn)["ta-08-ret"] == (original, original + 100_01)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08-ret"}


@pytest.mark.parametrize("de_uma_vez", [False, True])
def test_termo_de_reajuste_que_era_execucao_sai_do_reajuste_e_solta_o_pleito(conn, de_uma_vez):
    import datetime
    original = _contrato()["valor_original_centavos"]
    certo = {**TA_REAJ, "chave": "ta-08-ret", "corrige": "ta-08", "natureza": "execucao"}
    if not de_uma_vez:
        cadastro_aplicar.aplicar(conn, 1, _inst([TA_REAJ], pleitos_anteriores=[PLEITO_2026]))
        assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08"}
    r = cadastro_aplicar.aplicar(conn, 1, _inst([TA_REAJ, certo], pleitos_anteriores=[PLEITO_2026]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_execucao_centavos"], v["valor_reajuste_centavos"]) == (original + 100_01, 0)
    assert _ligacoes(conn) == {"CT-122-LT-2026": None}
    assert any("não concede mais o reajuste" in a for a in r["pleitos"]["alterados"]) is not de_uma_vez
    assert reajuste_mod.aditivos_de_reajuste(conn, 1) == []
    ciclo = reajuste_mod.ciclos(conn, 1, datetime.date(2026, 10, 20))[0]
    assert ciclo["apostilamento"] is None and ciclo["situacao"] == "reemitir"     # e' aditivo de execucao, depois do pleito
    # o termo que concede de verdade fica com o pleito na mesma aplicacao, e a segunda e' igual
    cad = _inst([TA_REAJ, certo, AP_COMP], pleitos_anteriores=[PLEITO_2026])
    cadastro_aplicar.aplicar(conn, 1, cad)
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ap-11"}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


def test_cadeia_de_reajuste_corrigida_para_execucao_sai_inteira(conn):
    original = _contrato()["valor_original_centavos"]
    um = {**TA_REAJ, "chave": "ta-08-ret", "corrige": "ta-08", "delta_valor_centavos": 7_03}
    dois = {**um, "chave": "ta-08-ret2", "corrige": "ta-08-ret", "natureza": "execucao", "delta_valor_centavos": 5_01}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_REAJ, um], pleitos_anteriores=[PLEITO_2026]))
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ta-08-ret"}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_REAJ, um, dois], pleitos_anteriores=[PLEITO_2026]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_execucao_centavos"], v["valor_reajuste_centavos"]) == (original + 5_01, 0)
    assert _ligacoes(conn) == {"CT-122-LT-2026": None}


# --- valor zero escrito na correcao anula o valor do corrigido -------------------------------------------------------

ZERO = {**EX_1, "chave": "ex-1-zero", "corrige": "ex-1", "delta_valor_centavos": 0}


def test_correcao_de_valor_zero_anula_o_valor_do_termo_e_deixa_a_data(conn):
    original = 1_000_000_01
    contrato = {"valor_original_centavos": original, "percentual_direito_bp": 3333}
    misto = {**EX_1, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-03-30"}
    cadastro_aplicar.aplicar(conn, 1, _inst([misto], **contrato))
    cad = _inst([misto, ZERO], **contrato)
    cadastro_aplicar.aplicar(conn, 1, cad)
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["cota_vigente_centavos"], v["execucao_fim_vigente"]) == (
        original, 333_300_00, "2027-03-30")
    assert _retratos(conn) == {"ex-1": (original, original + 50_00), "ex-1-zero": (original, original)}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["iguais"] == 2
    # a anulacao tambem se corrige
    volta = {**EX_CERTO, "corrige": "ex-1-zero"}
    cadastro_aplicar.aplicar(conn, 1, _inst([misto, ZERO, volta], **contrato))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 5_01


def test_reajuste_anulado_nao_fecha_ciclo_e_devolve_o_pleito_ao_apostilamento(conn):
    # o termo entrou como aditivo de reajuste e o documento e' um apostilamento de reajuste
    original = _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_REAJ], pleitos_anteriores=[PLEITO_2026]))
    ap = {**AP_COMP, "chave": "ta-08"}
    with pytest.raises(ValueError, match=r"aditivo_valor com corrige: ta-08 e delta_valor: 0,00"):
        cadastro_aplicar.aplicar(conn, 1, _inst([ap], pleitos_anteriores=[PLEITO_2026]))
    zero = {**TA_REAJ, "chave": "ta-08-zero", "corrige": "ta-08", "delta_valor_centavos": 0, "natureza": None}
    cad = _inst([TA_REAJ, zero, AP_COMP], pleitos_anteriores=[PLEITO_2026])
    cadastro_aplicar.aplicar(conn, 1, cad)
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["valor_reajuste_centavos"]) == (original, 0)
    assert reajuste_mod.aditivos_de_reajuste(conn, 1) == []
    assert _ligacoes(conn) == {"CT-122-LT-2026": "ap-11"}
    assert cadastro_aplicar.aplicar(conn, 1, cad)["pleitos"]["alterados"] == []


def test_misto_novo_que_corrige_sem_dizer_o_valor_e_recusado_e_o_ja_gravado_nao_trava(conn):
    original = _contrato()["valor_original_centavos"]
    misto = {**ZERO, "tipo": "aditivo_misto", "nova_execucao_fim": "2027-03-30"}
    with pytest.raises(ValueError, match="aditivo misto sem valor não diz o que fazer com o valor de ex-1"):
        cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, misto]))
    cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, {**misto, "corrige": None}]))
    _ja_corrigia(conn, "ex-1-zero", "ex-1")
    assert cadastro_aplicar.aplicar(conn, 1, _inst([EX_1, misto]))["instrumentos"]["iguais"] == 2
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == original + 50_00


# --- `corrige` escrito depois, num termo so' de prazo ja' aplicado ----------------------------------------------------

def test_corrige_escrito_depois_no_termo_de_prazo_vale_e_e_auditado(conn):
    errado = {**AP_PRAZO, "chave": "ta-1", "tipo": "aditivo_prazo", "numero": "019/2024/01/01", "data": "2026-07-10",
              "nova_execucao_fim": "2028-03-30", "nova_vigencia_fim": "2028-06-28"}
    certo = {**errado, "chave": "ta-1-ret", "data": "2026-07-09", "nova_execucao_fim": "2027-03-30",
             "nova_vigencia_fim": "2027-06-28"}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo]))
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2028-03-30"
    cad = _inst([errado, {**certo, "corrige": "ta-1"}])
    r = cadastro_aplicar.aplicar(conn, 1, cad)
    assert r["instrumentos"]["alterados"] == ["MT-402/ta-1-ret"]
    v = contratos_mod.vigente(conn, 1)
    assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == ("2027-03-30", "2027-06-28")
    assert _ultima_auditoria_do_aditivo(conn) == ({"corrige_chave": None, "observacao": None},
                                                  {"corrige_chave": "ta-1", "observacao": "Corrige ta-1"})
    assert cadastro_aplicar.aplicar(conn, 1, cad)["instrumentos"]["alterados"] == []
    # apagar o campo depois nao desfaz a correcao nem trava o cadastro: o aplicar avisa
    r = cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo]))
    assert any("ta-1-ret" in a and "continua valendo o gravado (corrige: ta-1)" in a for a in r["avisos"]), r["avisos"]
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2027-03-30"


def test_corrige_escrito_depois_tambem_nao_repete_a_correcao(conn):
    ta = {**AP_PRAZO, "chave": "ta-1", "tipo": "aditivo_prazo", "numero": "019/2024/01/01", "data": "2026-07-10",
          "nova_execucao_fim": "2028-03-30", "nova_vigencia_fim": None}
    um = {**ta, "chave": "ta-1-a", "data": "2026-07-11", "nova_execucao_fim": "2027-04-30"}
    dois = {**ta, "chave": "ta-1-b", "data": "2026-07-12", "nova_execucao_fim": "2027-03-30", "corrige": "ta-1"}
    cadastro_aplicar.aplicar(conn, 1, _inst([ta, um, dois]))
    with pytest.raises(ValueError, match=r"MT-402/ta-1-a: ta-1-b já corrige o fim da execução de ta-1"):
        cadastro_aplicar.aplicar(conn, 1, _inst([ta, {**um, "corrige": "ta-1"}, dois]))
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2027-03-30"


# --- o aviso e a linha do tempo do reajuste seguem o termo corrigido --------------------------------------------------

def test_data_de_assinatura_corrigida_tira_o_pedido_de_reemissao_do_reajuste(conn):
    import datetime
    hoje = datetime.date(2026, 10, 20)
    def reemitir():
        avisos = [a["mensagem"] for a in reajuste_mod.avisos(conn, hoje) if a["tipo"] == "reajuste_reemitir"]
        linha = [(a["numero"], a["data_assinatura"]) for x in reajuste_mod.linhas_do_tempo(conn, 1) for a in x["aditivos"]]
        return len(avisos), linha
    # assinado em 10/04, antes do pleito de 23/04, e lancado como 10/09
    errado = {**AP_PRAZO, "chave": "ta-1", "tipo": "aditivo_prazo", "numero": "019/2024/01/01", "data": "2026-09-10"}
    certo = {**errado, "chave": "ta-1-ret", "corrige": "ta-1", "data": "2026-04-10"}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado], pleitos_anteriores=[PLEITO_2026]))
    assert reemitir() == (1, [("019/2024/01/01", "2026-09-10")])
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo], pleitos_anteriores=[PLEITO_2026]))
    assert reemitir() == (0, [])
    # o termo seguinte, de verdade depois do pleito, continua pedindo, e uma vez so' quando se corrige uma data dele
    ta2 = {**errado, "chave": "ta-2", "numero": "019/2024/01/02", "data": "2026-09-20"}
    ret2 = {**ta2, "chave": "ta-2-ret", "corrige": "ta-2", "nova_vigencia_fim": None, "nova_execucao_fim": "2027-03-01"}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo, ta2, ret2], pleitos_anteriores=[PLEITO_2026]))
    assert reemitir() == (1, [("019/2024/01/02", "2026-09-20")])


def test_misto_de_reajuste_com_a_data_corrigida_segue_sendo_o_termo_do_ciclo(conn):
    import datetime
    misto = {**TA_REAJ, "tipo": "aditivo_misto", "nova_execucao_fim": "2028-03-30"}
    prazo = {**AP_PRAZO, "chave": "ta-08-ret", "tipo": "aditivo_prazo", "numero": TA_REAJ["numero"], "data": "2026-07-30",
             "corrige": "ta-08", "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": None}
    cadastro_aplicar.aplicar(conn, 1, _inst([misto, prazo], pleitos_anteriores=[PLEITO_2026]))
    ciclo = reajuste_mod.ciclos(conn, 1, datetime.date(2026, 10, 20))[0]
    assert ciclo["apostilamento"]["chave"] == "ta-08"
    assert reajuste_mod.linhas_do_tempo(conn, 1)[0]["aditivos"] == []


# --- a data de assinatura do termo corrigido em parte ------------------------------------------------------------------

MISTO_1 = {**EX_1, "chave": "ta-1", "tipo": "aditivo_misto", "numero": "019/2024/01/01", "data": "2026-07-10",
           "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": "2027-06-28"}
PRAZO_1 = {**AP_PRAZO, "chave": "ta-1-prazo", "tipo": "aditivo_prazo", "corrige": "ta-1", "numero": MISTO_1["numero"],
           "nova_execucao_fim": "2027-04-30", "nova_vigencia_fim": "2027-07-29"}
VALOR_1 = {**EX_1, "chave": "ta-1-valor", "corrige": "ta-1", "numero": MISTO_1["numero"], "delta_valor_centavos": 5_01}
ENDOSSO_1 = {**AP_PRAZO, "chave": "end-1", "tipo": "endosso_garantia", "data": "2026-07-20", "numero": "END-1",
             "nova_execucao_fim": None, "nova_vigencia_fim": None, "dados": {"apolice": "AP-1", "vigencia_fim": "2027-09-28"}}


def _pedido(tipo, data):
    return {"tipo": tipo, "oficio": "CT-300-LT-2026", "data": data, "data_base": None, "ciclo": None, "dias": None,
            "valor_centavos": 900_01 if tipo == "valor" else None, "objeto": None, "corrige": None}


def test_correcao_so_do_valor_com_a_data_do_lancamento_nao_atende_a_prorrogacao(conn):
    import datetime
    from app import cronograma, prazos
    hoje = datetime.date(2026, 12, 26)
    def le():
        s = prazos.situacao(conn, 1, hoje)
        return (s["pedido"] and s["pedido"]["enviado_em"], s["endosso"]["entregue"], s["endosso"]["assinado_em"],
                prazos.historico_texto(conn, 1), cronograma.curva_comparativa(conn, 1)["aditivos"])
    def ap(*insts):
        cadastro_aplicar.aplicar(conn, 1, _inst([*insts, ENDOSSO_1], pleitos_anteriores=[_pedido("prazo", "2026-10-20")]))
    ap(MISTO_1)
    antes = le()
    assert antes[:3] == ("2026-10-20", True, "2026-07-10") and "assinado em 10/07/2026" in antes[3]
    ap(MISTO_1, {**VALOR_1, "data": "2026-11-20"})
    assert le() == antes
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + 5_01
    # corrigida tambem a data dos prazos, cada correcao traz uma parte: a data continua a do termo
    ap(MISTO_1, {**VALOR_1, "data": "2026-11-20"}, {**PRAZO_1, "data": "2026-11-25"})
    assert le()[:3] == antes[:3]
    # a data muda quando as correcoes repetem, com ela, tudo o que o termo traz
    ap(MISTO_1, {**VALOR_1, "data": "2026-11-20"}, {**PRAZO_1, "data": "2026-11-25"},
       {**VALOR_1, "chave": "ta-1-valor2", "corrige": "ta-1-valor", "data": "2026-07-11"},
       {**PRAZO_1, "chave": "ta-1-prazo2", "corrige": "ta-1-prazo", "data": "2026-07-11"})
    assert le()[2] == "2026-07-11"


@pytest.mark.parametrize("de_uma_vez", [False, True])
def test_data_do_termo_nao_depende_da_ordem_em_que_as_correcoes_foram_gravadas(conn, de_uma_vez):
    """Uma correcao acrescenta o valor, outra repete o prazo inteiro com a data certa: vale a data desta."""
    ta = {**PRAZO_1, "chave": "ta-1", "corrige": None, "data": "2026-07-10"}
    valor, prazo = {**VALOR_1, "data": "2026-11-20"}, {**PRAZO_1, "data": "2026-07-15"}
    if not de_uma_vez:
        cadastro_aplicar.aplicar(conn, 1, _inst([ta, valor]))
    cadastro_aplicar.aplicar(conn, 1, _inst([ta, valor, prazo]))
    assert [t["data_assinatura"] for t in contratos_mod.termos_que_valem(conn, 1)] == ["2026-07-15"]


def test_correcao_so_do_prazo_com_a_data_do_lancamento_nao_atende_o_pedido_de_valor(conn):
    from app import prazos
    def atendido():
        return prazos.pedidos_de_valor(conn, 1)[0]["atendido_por"]
    pedido = {"pleitos_anteriores": [_pedido("valor", "2026-10-01")]}
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1], **pedido))
    assert atendido() is None
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, {**PRAZO_1, "data": "2026-11-20"}], **pedido))
    assert atendido() is None


def test_correcao_lancada_depois_do_termo_seguinte_nao_volta_o_prazo_do_contrato(conn):
    """O 1º termo, corrigido depois de assinado o 2º, continua antes dele: o prazo de hoje e' o do 2º, como na carta."""
    from app import prazos
    ta2 = {**AP_PRAZO, "chave": "ta-2", "tipo": "aditivo_prazo", "numero": "019/2024/01/02", "data": "2026-09-10",
           "nova_execucao_fim": "2027-09-30", "nova_vigencia_fim": "2027-12-29"}
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, ta2, {**PRAZO_1, "data": "2026-11-20"}]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == ("2027-09-30", "2027-12-29")
    paragrafos = prazos.historico_texto(conn, 1).split("\n\n")[1:]
    assert ["1º termo" in paragrafos[0] and "30/04/2027" in paragrafos[0], "2º termo" in paragrafos[1]] == [True, True]


def test_aplicar_avisa_a_correcao_nova_com_outra_data_de_assinatura(conn):
    def avisos(*insts):
        return [a for a in cadastro_aplicar.aplicar(conn, 1, _inst(list(insts)))["avisos"] if "data de assinatura" in a]
    assert avisos(MISTO_1, {**VALOR_1, "data": "2026-07-10"}) == []
    outra = {**VALOR_1, "chave": "ta-1-valor2", "corrige": "ta-1-valor", "data": "2026-11-20", "delta_valor_centavos": 7_03}
    um = avisos(MISTO_1, {**VALOR_1, "data": "2026-07-10"}, outra)
    assert len(um) == 1 and "ta-1-valor2" in um[0] and "vale 10/07/2026" in um[0]
    assert avisos(MISTO_1, {**VALOR_1, "data": "2026-07-10"}, outra) == []       # ja' gravada: so' o validar repete


# --- a correcao sem numero, e o termo certo lancado sem `corrige` -------------------------------------------------------

def _carta(conn):
    from app import prazos
    return prazos.historico_texto(conn, 1).split("\n\n")[1:]


@pytest.mark.parametrize("inteira", [False, True])
def test_correcao_sem_numero_e_o_mesmo_termo_na_carta(conn, inteira):
    um, dois = {**MISTO_1, "numero": "TA 1"}, {**PRAZO_1, "chave": "ta-2", "corrige": None, "numero": "TA 2",
                                               "data": "2026-09-10", "nova_execucao_fim": "2027-09-30",
                                               "nova_vigencia_fim": "2027-12-29"}
    ret = {**(um if inteira else PRAZO_1), "chave": "ta-1-ret", "corrige": "ta-1", "numero": None, "data": "2026-07-10",
           "nova_execucao_fim": "2027-02-28", "nova_vigencia_fim": "2027-06-28"}
    cadastro_aplicar.aplicar(conn, 1, _inst([um, dois, ret]))
    assert _carta(conn) == [
        "O 1º termo aditivo n.º TA 1 foi assinado em 10/07/2026, com término da execução em 28/02/2027 e da vigência em "
        "28/06/2027.",
        "O 2º termo aditivo n.º TA 2 foi assinado em 10/09/2026, com término da execução em 30/09/2027 e da vigência em "
        "29/12/2027."]


def test_recusa_de_mudar_o_aplicado_diz_o_que_a_correcao_repete(conn):
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1]))
    for troca in ({"delta_valor_centavos": 5_01}, {"nova_execucao_fim": "2027-02-28"}):
        with pytest.raises(ValueError, match="com `corrige`, o mesmo número e a data de assinatura do termo"):
            cadastro_aplicar.aplicar(conn, 1, _inst([{**MISTO_1, **troca}]))
    with pytest.raises(ValueError, match="com `corrige`, o mesmo número, a data certa e tudo o que o termo traz"):
        cadastro_aplicar.aplicar(conn, 1, _inst([{**MISTO_1, "data": "2026-07-11"}]))


def test_termo_misto_certo_lancado_sem_corrige_sai_uma_vez_na_carta(conn):
    """O campo nao entra depois num termo com valor: anula-se o valor do errado, e a carta, a curva e a contagem citam o
    termo uma vez, com as datas do lancamento certo."""
    from app import cronograma, ficha_obra
    errado = {**MISTO_1, "nova_execucao_fim": "2028-03-30", "nova_vigencia_fim": "2028-06-28"}
    certo = {**MISTO_1, "chave": "ta-1-ret", "delta_valor_centavos": 5_01}
    zero = {**VALOR_1, "chave": "ta-1-zero", "data": "2026-11-20", "delta_valor_centavos": 0}
    paragrafo = ["O 1º termo aditivo n.º 019/2024/01/01 foi assinado em 10/07/2026, com término da execução em 30/03/2027 "
                 "e da vigência em 28/06/2027."]
    def confere():
        v = contratos_mod.vigente(conn, 1)
        assert _carta(conn) == paragrafo
        assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == ("2027-03-30", "2027-06-28")
        assert [a["data"] for a in cronograma.curva_comparativa(conn, 1)["aditivos"]] == ["2026-07-10"]
        return v["valor_vigente_centavos"] - _contrato()["valor_original_centavos"]
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo]))
    assert confere() == 55_01                                         # os dois valores contam ate' anular o errado
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo, zero]))
    assert confere() == 5_01
    assert "'tas': 1," in repr(ficha_obra.da_obra(conn, 1))


@pytest.mark.parametrize("errada", ["reajuste", "execucao"])
def test_termo_misto_lancado_de_novo_com_a_natureza_certa_sai_uma_vez_quando_o_valor_do_errado_e_anulado(conn, errada):
    """Sem `corrige`, o acrescimo e o reajuste do mesmo termo sao dois lancamentos. O que teve o valor anulado nao e'
    nenhum dos dois: era o mesmo termo, digitado com a natureza trocada."""
    from app import cronograma
    certa = {"reajuste": "execucao", "execucao": "reajuste"}[errada]
    errado = {**MISTO_1, "natureza": errada, "nova_execucao_fim": "2028-03-30"}
    certo = {**MISTO_1, "chave": "ta-1-ret", "natureza": certa, "delta_valor_centavos": 5_01}
    zero = {**VALOR_1, "chave": "ta-1-zero", "natureza": errada, "data": "2026-11-20", "delta_valor_centavos": 0}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo]))
    assert len(_carta(conn)) == 2                                     # os dois valores contam: nao se sabe
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo, zero]))
    assert _carta(conn) == ["O 1º termo aditivo n.º 019/2024/01/01 foi assinado em 10/07/2026, com término da execução em "
                            "30/03/2027 e da vigência em 28/06/2027."]
    assert len(cronograma.curva_comparativa(conn, 1)["aditivos"]) == 1
    termo, = contratos_mod.termos_que_valem(conn, 1)
    assert (termo["natureza"], termo["delta_valor_centavos"], termo["nova_execucao_fim"]) == (certa, 5_01, "2027-03-30")


@pytest.mark.parametrize("ordem", [1, -1])
def test_prazo_e_reajuste_do_mesmo_termo_ja_aplicados_saem_uma_vez_com_o_corrige_no_de_prazo(conn, ordem):
    """So' o reajuste traz valor, e nao ha' valor errado a anular: a saida que o aviso do cadastro da' e' o `corrige` no termo
    so' de prazo, que entra mesmo depois de aplicado. O valor do contrato nao muda."""
    prazo = {**PRAZO_1, "chave": "ta-1-p", "corrige": None, "data": MISTO_1["data"], "nova_execucao_fim": "2027-03-30",
             "nova_vigencia_fim": "2027-06-28"}
    par = [prazo, {**MISTO_1, "chave": "ta-1-r", "natureza": "reajuste"}][::ordem]
    cadastro_aplicar.aplicar(conn, 1, _inst(par))
    valor = contratos_mod.vigente(conn, 1)["valor_vigente_centavos"]
    assert len(_carta(conn)) == 2
    cadastro_aplicar.aplicar(conn, 1, _inst([{**i, "corrige": "ta-1-r"} if i["chave"] == "ta-1-p" else i for i in par]))
    assert _carta(conn) == ["O 1º termo aditivo n.º 019/2024/01/01 foi assinado em 10/07/2026, com término da execução em "
                            "30/03/2027 e da vigência em 28/06/2027."]
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == valor


def test_termo_misto_lancado_sem_corrige_com_a_data_errada_tem_saida(conn):
    errado = {**MISTO_1, "data": "2026-09-10", "nova_execucao_fim": "2028-03-30", "nova_vigencia_fim": "2028-06-28"}
    certo = {**MISTO_1, "chave": "ta-1-ret", "delta_valor_centavos": 5_01}
    zero = {**VALOR_1, "chave": "ta-1-zero", "data": "2026-07-10", "delta_valor_centavos": 0}
    datas = {**PRAZO_1, "data": "2026-07-10", "nova_execucao_fim": MISTO_1["nova_execucao_fim"],
             "nova_vigencia_fim": MISTO_1["nova_vigencia_fim"]}
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo]))
    assert len(_carta(conn)) == 2                                     # numeros iguais com datas diferentes: nao se sabe
    cadastro_aplicar.aplicar(conn, 1, _inst([errado, certo, zero, datas]))
    assert len(_carta(conn)) == 1 and "assinado em 10/07/2026, com término da execução em 30/03/2027" in _carta(conn)[0]
    v = contratos_mod.vigente(conn, 1)
    assert (v["valor_vigente_centavos"], v["execucao_fim_vigente"]) == (
        _contrato()["valor_original_centavos"] + 5_01, "2027-03-30")


def test_termos_de_data_forma_ou_reajuste_diferentes_com_o_mesmo_numero_seguem_separados(conn):
    outra_data = {**MISTO_1, "chave": "x-2", "data": "2026-08-10"}
    apostila = {**PRAZO_1, "chave": "x-3", "tipo": "apostilamento_prazo", "corrige": None, "data": MISTO_1["data"]}
    reajuste = {**MISTO_1, "chave": "x-4", "natureza": "reajuste", "nova_execucao_fim": None, "nova_vigencia_fim": None,
                "tipo": "aditivo_valor", "dados": {}}
    sem_numero = [{**PRAZO_1, "chave": f"x-{n}", "corrige": None, "numero": None, "data": MISTO_1["data"]} for n in (5, 6)]
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, outra_data, apostila, reajuste, *sem_numero]))
    assert sorted(len(t["ids"]) for t in contratos_mod.termos_que_valem(conn, 1)) == [1] * 6


# --- o termo que retifica outro, e a correcao de cada um -----------------------------------------------------------------

TA_3 = {**MISTO_1, "chave": "ta-3", "numero": "019/2024/01/03"}
TA_4 = {**PRAZO_1, "chave": "ta-4", "corrige": "ta-3", "numero": "019/2024/01/04", "data": "2026-09-15",
        "nova_execucao_fim": "2027-05-30", "nova_vigencia_fim": None}
CARTA_3 = "O 3º termo aditivo n.º 019/2024/01/03 foi assinado em 10/07/2026, com término da vigência em 28/06/2027."


@pytest.mark.parametrize("vezes", [1, 2])
def test_correcao_sem_numero_e_so_o_termo_que_ela_corrige_diretamente(conn, vezes):
    """O 4º termo retificou o 3º e foi digitado errado: o acerto dele, sem numero, e' o 4º, e nao o 3º tambem."""
    import datetime
    from app import prazos
    acertos = [{**TA_4, "chave": "ta-4-a", "corrige": "ta-4", "numero": None, "nova_execucao_fim": "2027-04-30"},
               {**TA_4, "chave": "ta-4-b", "corrige": "ta-4-a", "numero": None, "nova_execucao_fim": "2027-04-28"}][:vezes]
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4, *acertos], pleitos_anteriores=[_pedido("prazo", "2026-08-20")]))
    dia = {1: "30/04/2027", 2: "28/04/2027"}[vezes]
    assert _carta(conn) == [CARTA_3, "O 4º termo aditivo n.º 019/2024/01/04 foi assinado em 15/09/2026, com término da "
                                     f"execução em {dia}."]
    assert prazos.situacao(conn, 1, datetime.date(2026, 12, 26))["pedido"] is None        # o 4º atendeu o pedido


def test_termo_sem_numero_corrigido_com_o_numero_e_um_termo_so_na_carta(conn):
    from app import ficha_obra
    original = {**MISTO_1, "numero": None, "nova_execucao_fim": "2028-03-30"}
    certo = {**PRAZO_1, "data": MISTO_1["data"], "nova_execucao_fim": "2027-03-30", "nova_vigencia_fim": None}
    cadastro_aplicar.aplicar(conn, 1, _inst([original, certo]))
    assert _carta(conn) == ["O 1º termo aditivo n.º 019/2024/01/01 foi assinado em 10/07/2026, com término da execução em "
                            "30/03/2027 e da vigência em 28/06/2027."]
    assert "'tas': 1," in repr(ficha_obra.da_obra(conn, 1))


def test_termo_seguinte_com_numero_nao_vira_o_acerto_sem_numero_que_ele_retifica(conn):
    """O 4º retifica o 3º pelo acerto dele, lancado sem numero: o acerto ja' e' o 3º, e o 4º continua sendo outro termo.
    O mesmo com o 5º, que entrou sem numero, foi acertado com o numero dele e e' retificado pelo 6º."""
    acerto = {**TA_3, "chave": "ta-3-a", "corrige": "ta-3", "numero": None, "delta_valor_centavos": 5_01}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, acerto, {**TA_4, "corrige": "ta-3-a"}]))
    assert len(_carta(conn)) == 2 and _carta(conn)[0] == CARTA_3
    com_numero = {**VALOR_1, "chave": "ta-5-a", "corrige": "ta-5", "numero": "019/2024/01/05", "data": "2026-10-10"}
    cadastro_aplicar.aplicar(conn, 1, _inst([
        TA_3, acerto, {**TA_4, "corrige": "ta-3-a"}, {**TA_3, "chave": "ta-5", "numero": None, "data": "2026-10-10"}, com_numero,
        {**TA_4, "chave": "ta-6", "corrige": "ta-5", "numero": "019/2024/01/06", "data": "2026-11-15"}]))
    assert [t["numero"] for t in contratos_mod.termos_que_valem(conn, 1)] == [f"019/2024/01/0{n}" for n in (3, 4, 5, 6)]


def test_termo_seguinte_com_numero_nao_engole_o_termo_sem_numero_que_ele_retifica(conn):
    """O 3º entrou sem numero e o 4º, assinado depois, retifica o 3º: a carta cita os dois, cada um com a data dele, e o
    pedido de prazo que o 4º atendeu continua atendido. Escrever o numero no 3º, ja' aplicado, acerta a carta."""
    import datetime
    from app import prazos
    tres, quatro = {**TA_3, "numero": None}, {**TA_4, "corrige": "ta-3"}
    pedido = {"pleitos_anteriores": [_pedido("prazo", "2026-08-20")]}
    carta_4 = "O 4º termo aditivo n.º 019/2024/01/04 foi assinado em 15/09/2026, com término da execução em 30/05/2027."
    cadastro_aplicar.aplicar(conn, 1, _inst([tres, quatro], **pedido))
    assert _carta(conn) == [CARTA_3.replace("3º", "1º").replace("019/2024/01/03", "s/n"), carta_4]
    assert prazos.situacao(conn, 1, datetime.date(2026, 12, 26))["pedido"] is None
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, quatro], **pedido))
    assert _carta(conn) == [CARTA_3, carta_4]


def test_termo_seguinte_entra_depois_do_acerto_sem_numero_do_anterior(conn):
    tres = {**TA_3, "numero": None}
    acerto = {**TA_4, "chave": "ta-3-a", "numero": None, "data": TA_3["data"], "nova_execucao_fim": "2027-04-30"}
    cadastro_aplicar.aplicar(conn, 1, _inst([tres, acerto]))
    cadastro_aplicar.aplicar(conn, 1, _inst([tres, acerto, TA_4]))
    assert [t["data_assinatura"] for t in contratos_mod.termos_que_valem(conn, 1)] == ["2026-07-10", "2026-09-15"]
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2027-05-30"


@pytest.mark.parametrize("numero", [None, "019/2024/01/03"])
def test_apostilamento_que_retifica_um_aditivo_e_outro_documento(conn, numero):
    """Sem numero, ou com o numero igual (o orgao que conta os aditivos e os apostilamentos cada um a partir do 1)."""
    apostila = {**TA_4, "chave": "ap-1", "tipo": "apostilamento_prazo", "numero": numero}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, apostila]))
    carta = _carta(conn)
    assert carta[0] == CARTA_3 and len(carta) == 2
    assert "termo de apostilamento" in carta[1] and "15/09/2026" in carta[1]
    assert numero is not None or "1º termo de apostilamento n.º s/n" in carta[1]


TA_3_CERTO = {**TA_3, "chave": "ta-3-ret", "corrige": "ta-3", "delta_valor_centavos": 5_01}


def _prazos_valor_e_carta(conn):
    v = contratos_mod.vigente(conn, 1)
    return (v["execucao_fim_vigente"], v["vigencia_fim_vigente"],
            v["valor_vigente_centavos"] - _contrato()["valor_original_centavos"], _carta(conn))


@pytest.mark.parametrize("numero", ["019/2024/01/03", None])
@pytest.mark.parametrize("etapas", [
    [["ta-3", "ta-4"], ["ta-3", "ta-4", "ta-3-ret"]],        # o 3º relancado depois de o 4º mudar a execucao dele
    [["ta-3", "ta-3-ret"], ["ta-3", "ta-3-ret", "ta-4"]],    # o 4º, com `corrige` no lancamento antigo do 3º
    [["ta-3", "ta-4", "ta-3-ret"]]])                         # de uma vez, num banco novo
def test_termo_relancado_fica_com_a_data_que_outro_termo_ja_mudou(conn, etapas, numero):
    insts = {i["chave"]: i for i in (TA_3, TA_4, {**TA_3_CERTO, "numero": numero})}
    for etapa in etapas:
        avisos = cadastro_aplicar.aplicar(conn, 1, _inst([insts[k] for k in etapa]))["avisos"]
    assert _prazos_valor_e_carta(conn) == ("2027-05-30", "2027-06-28", 5_01, [
        CARTA_3, "O 4º termo aditivo n.º 019/2024/01/04 foi assinado em 15/09/2026, com término da execução em 30/05/2027."])
    assert [a for a in avisos if "ta-3" in a] == []


def test_termo_relancado_com_outra_data_avisa_que_vale_a_do_outro_termo(conn):
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4]))
    ret = {**TA_3_CERTO, "nova_execucao_fim": "2027-04-15"}
    avisos = cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4, ret]))["avisos"]
    assert ["o fim da execução" in a and "vale o de ta-4" in a for a in avisos if "ta-3-ret" in a] == [True]
    assert contratos_mod.vigente(conn, 1)["execucao_fim_vigente"] == "2027-05-30"
    # ja' gravada, so' o validar repete; e o 4º se corrige com o numero dele
    acerto = {**TA_4, "chave": "ta-4-ret", "corrige": "ta-4", "nova_execucao_fim": "2027-04-15"}
    assert [a for a in cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4, ret, acerto]))["avisos"] if "ta-" in a] == []
    assert _prazos_valor_e_carta(conn)[0] == "2027-04-15" and len(_carta(conn)) == 2


def test_termo_relancado_que_corrige_o_outro_termo_avisa_qual_corrige_usar(conn):
    avisos = cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4, {**TA_3_CERTO, "corrige": "ta-4"}]))["avisos"]
    assert ["ta-4, que é outro termo" in a and "use corrige: ta-3" in a for a in avisos if "ta-3-ret" in a] == [True]


def test_valor_que_outro_termo_ja_mudou_nao_volta_pelo_termo_relancado(conn):
    """O valor se recusa em vez de ignorar: a mensagem diz para tirar o valor, e nao para corrigir o outro termo."""
    outro = {**TA_4, "tipo": "aditivo_misto", "natureza": "execucao", "delta_valor_centavos": 9_03}
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, outro]))
    with pytest.raises(ValueError, match="ta-4 é outro termo e já mudou o valor de ta-3; tire o valor desta correção"):
        cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, outro, TA_3_CERTO]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + 9_03


def test_terceiro_termo_que_muda_a_mesma_data_continua_corrigindo_o_segundo(conn):
    cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4]))
    quinto = {**TA_4, "chave": "ta-5", "numero": "019/2024/01/05", "data": "2026-10-10"}
    with pytest.raises(ValueError, match=r"corrija a correção \(corrige: ta-4\)"):
        cadastro_aplicar.aplicar(conn, 1, _inst([TA_3, TA_4, quinto]))


@pytest.mark.parametrize("de_uma_vez", [False, True])
@pytest.mark.parametrize("corrigido", ["ta-1", "ta-1-b"])
def test_correcao_do_prazo_vale_em_qualquer_um_dos_lancamentos_repetidos(conn, corrigido, de_uma_vez):
    """O termo entrou duas vezes sem `corrige`, o valor do repetido foi anulado e o prazo, corrigido num dos dois: vale o
    prazo da correcao, na obra e na carta, e nao o que ficou no outro lancamento."""
    repetido = {**MISTO_1, "chave": "ta-1-b"}
    zero = {**VALOR_1, "chave": "ta-1-b-zero", "corrige": "ta-1-b", "delta_valor_centavos": 0}
    certo = {**PRAZO_1, "corrige": corrigido}
    if not de_uma_vez:
        cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, repetido]))
        cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, repetido, zero]))
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, repetido, zero, certo]))
    v = contratos_mod.vigente(conn, 1)
    assert (v["execucao_fim_vigente"], v["vigencia_fim_vigente"]) == (PRAZO_1["nova_execucao_fim"], PRAZO_1["nova_vigencia_fim"])
    assert v["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + MISTO_1["delta_valor_centavos"]
    assert len(_carta(conn)) == 1 and "30/04/2027" in _carta(conn)[0]


def test_aplicar_nao_repete_o_aviso_de_data_que_o_validar_ja_deu(conn, tmp_path):
    """O relatorio do aplicar comeca com os avisos do validar: a correcao nova com outra data de assinatura sai uma vez so'."""
    from app import cadastro_arquivos
    from tests.test_cadastro_arquivos import CONTRATO, _escrever
    ta = {"chave": "ta-03", "tipo": "aditivo_misto", "data": "2026-07-10", "numero": "TA 3", "delta_valor": "5.000,01",
          "natureza": "execucao", "nova_execucao_fim": "2027-03-30"}
    outro = {**ta, "chave": "ta-04", "data": "2026-09-15", "numero": "TA 4", "tipo": "aditivo_prazo", "corrige": "ta-03",
             "nova_execucao_fim": "2027-05-30"}
    del outro["delta_valor"], outro["natureza"]
    # outra data de assinatura e, no prazo, outra data que nao vale (a do 4º termo vale): os dois avisos da correcao nova
    ret = {**ta, "chave": "ta-03-ret", "corrige": "ta-03", "data": "2026-07-20", "nova_execucao_fim": "2027-04-15"}
    cad = cadastro_arquivos.preparar(_escrever(tmp_path, contratos=[{**CONTRATO, "instrumentos": [ta, outro, ret]}]))
    do_validar = [a for a in cad["avisos"] if "ta-03" in a]
    assert len(do_validar) == 2
    assert [a for a in cadastro_aplicar.aplicar(conn, 1, cad)["avisos"] if "ta-03" in a] == do_validar


@pytest.mark.parametrize("natureza, separados", [("execucao", ("valor", "prazo")), ("reajuste", ("prazo",))])
def test_termo_acertado_em_partes_a_recusa_ensina_uma_correcao_para_cada_parte(conn, natureza, separados):
    """O termo teve o valor e o prazo acertados em lancamentos separados, e a data de assinatura tambem estava errada:
    nenhum `corrige` so' alcanca os dois. A recusa diz isso por qualquer caminho, em vez de mandar uma correcao para a
    outra e de volta, e o que ela ensina entra."""
    termo = {**MISTO_1, "natureza": natureza}
    partes = {"valor": {**VALOR_1, "natureza": natureza, "data": termo["data"]}, "prazo": {**PRAZO_1, "data": termo["data"]}}
    feito = [termo, *(partes[k] for k in separados)]
    cadastro_aplicar.aplicar(conn, 1, _inst(feito))
    no_valor = "ta-1-valor" if "valor" in separados else "ta-1"
    ensina = (rf"uma correção para cada parte, .*deste termo: o valor \(corrige: {no_valor}\); o fim da execução e o fim da "
              r"vigência \(corrige: ta-1-prazo\)")
    with pytest.raises(ValueError, match=ensina):                   # a data trocada no proprio termo
        cadastro_aplicar.aplicar(conn, 1, _inst([{**termo, "data": "2026-07-08"}, *feito[1:]]))
    inteiro = {**termo, **{k: PRAZO_1[k] for k in ("nova_execucao_fim", "nova_vigencia_fim")}, "chave": "ta-1-certo",
               "data": "2026-07-08", "delta_valor_centavos": 5_01}
    for alvo in ("ta-1", *(f"ta-1-{k}" for k in separados)):        # o termo inteiro de novo, com qualquer `corrige`
        with pytest.raises(ValueError, match=ensina):
            cadastro_aplicar.aplicar(conn, 1, _inst([*feito, {**inteiro, "corrige": alvo}]))
    cadastro_aplicar.aplicar(conn, 1, _inst([
        *feito, {**partes["valor"], "chave": "ta-1-valor2", "corrige": no_valor, "data": "2026-07-08"},
        {**partes["prazo"], "chave": "ta-1-prazo2", "corrige": "ta-1-prazo", "data": "2026-07-08"}]))
    assert contratos_mod.vigente(conn, 1)["valor_vigente_centavos"] == _contrato()["valor_original_centavos"] + 5_01
    assert len(_carta(conn)) == 1 and "assinado em 08/07/2026" in _carta(conn)[0] and "30/04/2027" in _carta(conn)[0]


def test_termo_com_um_acerto_so_a_recusa_aponta_a_correcao_que_alcanca_tudo(conn):
    """So' o prazo foi acertado: a correcao do termo inteiro que aponta esse acerto entra, e a recusa diz qual e'."""
    prazo = {**PRAZO_1, "data": MISTO_1["data"]}
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, prazo]))
    inteiro = {**MISTO_1, "chave": "ta-1-certo", "data": "2026-07-08", "delta_valor_centavos": 5_01}
    with pytest.raises(ValueError, match=r"corrija a correção \(corrige: ta-1-prazo\)"):
        cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, prazo, {**inteiro, "corrige": "ta-1"}]))
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, prazo, {**inteiro, "corrige": "ta-1-prazo"}]))
    assert "assinado em 08/07/2026" in _carta(conn)[0]


def test_termo_que_retifica_outro_acertado_em_separado_nao_e_mandado_lancar_em_partes(conn):
    """Lancado em partes, o termo novo sairia duas vezes na carta: so' o mesmo termo, de novo, vai em partes."""
    valor = {**VALOR_1, "data": MISTO_1["data"]}
    ap = {**AP_PRAZO, "chave": "ap-1", "corrige": "ta-1", "numero": "019/2024/02/01", "data": "2026-08-10",
          "nova_execucao_fim": "2027-05-30", "nova_vigencia_fim": None}
    cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, valor, ap]))
    ta2 = {**MISTO_1, "chave": "ta-2", "numero": "019/2024/01/02", "data": "2026-09-10", "nova_execucao_fim": "2027-08-30",
           "nova_vigencia_fim": "2027-11-28"}
    for alvo in ("ta-1", "ta-1-valor", "ap-1"):
        with pytest.raises(ValueError) as recusa:
            cadastro_aplicar.aplicar(conn, 1, _inst([MISTO_1, valor, ap, {**ta2, "corrige": alvo}]))
        assert "cada parte" not in str(recusa.value) and "(corrige: " in str(recusa.value)

"""O faturamento cancela (ou apaga) no RM o lancamento errado e lanca de novo a MESMA nota fiscal: a nota continua valida.
O PDF dela segue no envio ao orgao e passa ao lancamento novo, com a conferencia e a espera do "Validar"
(docs/adr/0015: "o movimento antigo vem cancelado ou so' deixa de vir")."""
import datetime
import json

import pytest

from app import cadastro_aplicar, cadastro_arquivos, correcao_medicoes, db, espelhos, medicoes, notas, protocolo, sincronizacao_rm
from tests.conftest import CADASTRO_EXEMPLO, _pdf_com_texto
from tests.test_notas import _nota_como, _texto, conn, usuario  # noqa: F401  (fixtures)
from tests.test_rm import _baixa, _enviar_espelho, _nf, _simulador

VALOR = 71_919_073
ANTIGA = _nf(1, 77.0, numero="000000001", centro_custo="9.9.9", emissao="2025-02-01T00:00:00-04:00")   # abre a janela


def _movimento(idmov, valor=VALOR, emissao="2026-07-15", numero=501, **campos):
    return _nf(idmov, valor / 100, numero=f"{numero:09d}", centro_custo="9.001.001", emissao=f"{emissao}T00:00:00-04:00", **campos)


@pytest.fixture
def medicao(conn, usuario):  # noqa: F811
    """A 5a medicao da Obra Propria com o espelho enviado: (medicao, a saida que espera a nota)."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 5, "2026-06", {"medicao": VALOR})
    mid = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    _enviar_espelho(conn, eid, [mid], em="2026-07-01 14:00:00")
    return mid, espelhos.detalhe(conn, eid)["saidas"][0]


@pytest.fixture
def rodada(conn, tmp_path):  # noqa: F811
    """Uma sincronizacao com as notas dadas, como se a anterior tivesse sido ha' uma hora."""
    def rodar(*nfs):
        conn.execute("UPDATE rm_sincronizacoes SET iniciado_em=datetime(iniciado_em, '-1 hour'), "
                     "terminado_em=datetime(terminado_em, '-1 hour')")
        for t in ("notas_fiscais", "baixas"):
            conn.execute(f"UPDATE {t} SET ultimo_visto_em=datetime(ultimo_visto_em, '-1 hour')")
        conn.commit()
        r = sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, [ANTIGA, *nfs], [_baixa(1, 1, 77.0, 77.0, 1, "2025-03-01T00:00:00-04:00")]))
        assert r["estado"] == "success", r
    return rodar


def _anexar(conn, usuario, _texto, mid, saida, impressao="nota 501"):  # noqa: F811
    _texto(_nota_como(saida, 501))
    return notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(impressao), "NFS 501.pdf")


def _emissao_lida(conn, documento_id):  # noqa: F811
    return json.loads(conn.execute("SELECT leitura FROM medicao_documentos WHERE id=?", (documento_id,)).fetchone()[0])["emissao"]


def _outra_data(iso):
    return (datetime.date.fromisoformat(iso) + datetime.timedelta(days=1)).isoformat()


@pytest.mark.parametrize("como", ["cancelado", "cancelado com a data errada", "apagado", "apagado com a data errada"])
def test_o_pdf_segue_no_envio_e_passa_ao_lancamento_novo(conn, usuario, medicao, rodada, _texto, como):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    certa = _emissao_lida(conn, a["documento_id"])
    errado = {"emissao": _outra_data(certa) if "data errada" in como else certa}
    rodada(_movimento(7, **errado))
    assert medicoes.detalhe(conn, mid)["notas"][0]["idmov"] == 7
    antigo = [_movimento(7, status="C", **errado)] if como.startswith("cancelado") else []
    for _ in range(3):
        rodada(*antigo, _movimento(9, emissao=certa))
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]
    d = medicoes.detalhe(conn, mid)
    assert [(n["idmov"], n["documento_id"], n["confirmacao"]) for n in d["notas"]] == [(9, a["documento_id"], "confirmada")]
    # outra impressao da mesma nota tambem entra, no lancamento que vale
    b = _anexar(conn, usuario, _texto, mid, saida, "segunda via")
    assert b["nota_id"] == d["notas"][0]["nota_id"]
    ev = conn.execute("SELECT depois FROM audit_log WHERE acao='nota.confirmacao' AND entidade_id=? ORDER BY id",
                      (str(b["nota_id"]),)).fetchone()
    assert json.loads(ev["depois"])["origem"] == "lançamento refeito no RM"


def test_o_pdf_anexado_depois_de_o_lancamento_ser_refeito_entra(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """Cancelado antes de o PDF chegar, com o valor errado: vale o lancamento ativo que bate com o PDF."""
    mid, saida = medicao
    rodada(_movimento(7, valor=VALOR + 1))
    rodada(_movimento(7, valor=VALOR + 1, status="C"), _movimento(9))
    a = _anexar(conn, usuario, _texto, mid, saida)
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]


def test_a_nota_que_esperava_o_validar_continua_esperando(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, {**saida, "iss": saida["iss"] + 100_000})     # tributo acima do arredondamento
    rodada(_movimento(7))
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [2]
    rodada(_movimento(7, status="C"), _movimento(9))
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]
    assert [x["grupo"] for x in notas.a_validar(conn, mid)] == [2]
    notas.validar(conn, usuario, mid, confirmar=True)
    rodada(_movimento(7, status="C"), _movimento(9, status="C"), _movimento(10))           # refeita de novo, ja' validada
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [10] and notas.a_validar(conn, mid) == []


@pytest.mark.parametrize("novo", [None, {"valor": VALOR + 1}, {"numero": 502}])
def test_sem_lancamento_novo_da_mesma_nota_o_pdf_sai(conn, usuario, medicao, rodada, _texto, novo):  # noqa: F811
    mid, saida = medicao
    _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    rodada(_movimento(7, status="C"), *([_movimento(9, **novo)] if novo else []))
    assert protocolo._docs_nota(conn, [mid]) == []
    with pytest.raises(ValueError, match="cancelada"):
        _anexar(conn, usuario, _texto, mid, saida, "segunda via")


def test_o_lancamento_repetido_tirado_da_conta_pela_correcao_nao_leva_o_pdf_junto(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """docs/adr/0015, passo 3: com os dois lancamentos ativos no RM, o antigo sai por `desligar_nf` e `desconsiderar_nf`."""
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    rodada(_movimento(7), _movimento(9))
    correcao_medicoes.executar(conn, 1, [
        {"operacao": "desligar_nf", "medicao_id": mid, "nf": 501, "fonte": "reclassificada no RM"},
        {"operacao": "desconsiderar_nf", "nf": {"idmov": 7}, "coligada": 1, "motivo": "reclassificada", "fonte": "RM"}], ensaio=False)
    rodada(_movimento(7), _movimento(9))
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [9]
    assert [x["id"] for x in protocolo._docs_nota(conn, [mid])] == [a["documento_id"]]


def test_o_lancamento_novo_ligado_a_outra_medicao_nao_segura_o_pdf_aqui(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    rodada(_movimento(7))
    outra = medicoes.criar(conn, 1, {"contrato_id": medicoes.detalhe(conn, mid)["contrato_id"], "numero": 9, "tipo": "execucao",
                                     "competencia": "2026-08"})
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (outra,)); conn.commit()
    nova = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos) SELECT coligada, 9, "
                        "numero, numero_int, emissao, valor_centavos FROM notas_fiscais WHERE id=?", (a["nota_id"],)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, 1, nova, outra, "manual", None, "teste")
    rodada(_movimento(7, status="C"), _movimento(9))
    assert protocolo._docs_nota(conn, [mid]) == []
    assert conn.execute("SELECT documento_id FROM notas_fiscais WHERE id=?", (nova,)).fetchone()[0] is None


def _vao(conn, mid):  # noqa: F811
    return [d["nome"] for d in protocolo._docs_nota(conn, [mid])]


def _travas(conn, mid):  # noqa: F811
    return [x["mensagem"] for x in protocolo.notas_a_validar(conn, [medicoes.detalhe(conn, mid)])]


OUTRA = 10_000_001


def _solta_por_engano(conn, usuario, _texto, mid, saida, numero=502):  # noqa: F811
    _texto(_nota_como({**saida, "valor": OUTRA}, numero))
    return notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")


@pytest.mark.parametrize("como", ["cancelado", "apagado"])
def test_a_nota_de_outra_medicao_continua_travando_com_o_lancamento_refeito(conn, usuario, medicao, rodada, _texto, como):  # noqa: F811
    """O vinculo pelo documento (docs/adr/0005) segue com o PDF: refazer o lancamento no RM nao solta a trava, e a correcao
    de cadastro continua desligando a nota. Desligada, o lancamento refeito outra vez nao a traz de volta."""
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    certa = _emissao_lida(conn, a["documento_id"])
    errada = _solta_por_engano(conn, usuario, _texto, mid, saida)
    m501 = _movimento(7, emissao=certa)

    def m502(idmov, **campos):
        return _movimento(idmov, valor=OUTRA, emissao=certa, numero=502, **campos)
    rodada(m501, m502(8))
    assert _travas(conn, mid)
    for _ in range(3):
        rodada(m501, *([m502(8, status="C")] if como == "cancelado" else []), m502(9))
    assert [(n["idmov"], n["documento_id"]) for n in medicoes.detalhe(conn, mid)["notas"]] == [
        (7, a["documento_id"]), (9, errada["documento_id"])]
    assert "NF 502 não corresponde a nenhuma nota esperada" in _travas(conn, mid)[0]
    assert not [x for x in notas.avisos(conn) if x["tipo"] == "nota_cancelada_rm"]
    ev = conn.execute("SELECT depois FROM audit_log WHERE acao='nf.alocar' ORDER BY id DESC LIMIT 1").fetchone()[0]
    assert (json.loads(ev)["regra"], json.loads(ev)["valor_centavos"]) == ("pdf", OUTRA)
    op = {"operacao": "desligar_nf", "medicao_id": mid, "coligada": 1, "nf": 502, "fonte": "NF da 6ª medição"}
    assert correcao_medicoes.executar(conn, 1, [op], ensaio=False)["itens"][0]["situacao"] == "feito"
    assert _vao(conn, mid) == ["NFS 501.pdf"] and _travas(conn, mid) == []
    rodada(m501, m502(9, status="C"), m502(10))
    assert _vao(conn, mid) == ["NFS 501.pdf"] and _travas(conn, mid) == []
    assert conn.execute("SELECT documento_id FROM notas_fiscais WHERE idmov=10").fetchone()[0] is None


def test_a_nota_trocada_com_dois_lancamentos_continua_travando_se_um_deles_e_cancelado(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """A 501 deu lugar a' 520, e o RM tem a 501 em dois lancamentos: cancelado so' um, a 501 segue valendo no RM."""
    mid, saida = medicao
    certa = _emissao_lida(conn, _anexar(conn, usuario, _texto, mid, saida)["documento_id"])
    rodada(_movimento(7, emissao=certa))
    rodada(_movimento(7, emissao=certa), _movimento(9, emissao=certa))
    _texto(_nota_como(saida, 520))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 520"), "NFS 520.pdf")
    assert _travas(conn, mid)
    m520 = _movimento(12, emissao=certa, numero=520)
    for _ in range(2):
        rodada(_movimento(7, emissao=certa, status="C"), _movimento(9, emissao=certa), m520)
    assert _travas(conn, mid)
    rodada(_movimento(7, emissao=certa, status="C"), _movimento(9, emissao=certa, status="C"), m520)
    assert _travas(conn, mid) == [] and _vao(conn, mid) == ["NFS 520.pdf"]


@pytest.mark.parametrize("estado", ["espelho_enviado", "protocolada"])
def test_sem_trava_que_segure_o_vinculo_so_segue_se_ha_lugar_na_medicao(conn, usuario, medicao, rodada, _texto, estado):  # noqa: F811
    """Medicao sem espelho, ou ja' protocolada: nada travaria a nota a mais. Se outra nota ja' cobre a medicao, o lancamento
    que sobrou da antiga fica solto e o PDF dela sai do envio (o valor nao entra em dobro)."""
    mid, saida = medicao
    certa = _emissao_lida(conn, _anexar(conn, usuario, _texto, mid, saida)["documento_id"])
    rodada(_movimento(7, emissao=certa))
    rodada(_movimento(7, emissao=certa), _movimento(9, emissao=certa))
    _texto(_nota_como(saida, 520))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 520"), "NFS 520.pdf")
    if estado == "espelho_enviado":
        conn.execute("UPDATE espelhos SET situacao='substituido'")
    conn.execute("UPDATE medicoes SET estado=?, valor_atestado_centavos=? WHERE id=?", (estado, VALOR, mid)); conn.commit()
    for _ in range(2):
        rodada(_movimento(7, emissao=certa, status="C"), _movimento(9, emissao=certa), _movimento(12, emissao=certa, numero=520))
    assert [n["idmov"] for n in medicoes.detalhe(conn, mid)["notas"]] == [12] and _vao(conn, mid) == ["NFS 520.pdf"]


@pytest.mark.parametrize("espelho", [True, False])
@pytest.mark.parametrize("estado", ["protocolada", "recebida"])
def test_na_medicao_que_ja_saiu_o_vinculo_segue_com_o_lugar_livre(conn, usuario, medicao, rodada, _texto, estado, espelho):  # noqa: F811
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    certa = _emissao_lida(conn, a["documento_id"])
    rodada(_movimento(7, emissao=certa))
    if not espelho:
        conn.execute("UPDATE espelhos SET situacao='substituido'")
    conn.execute("UPDATE medicoes SET estado=?, valor_atestado_centavos=? WHERE id=?", (estado, VALOR, mid)); conn.commit()
    rodada(_movimento(7, emissao=certa, status="C"), _movimento(9, emissao=certa))
    d = medicoes.detalhe(conn, mid)
    assert d["estado"] == estado and [(n["idmov"], n["documento_id"]) for n in d["notas"]] == [(9, a["documento_id"])]


@pytest.mark.parametrize("desligada", [False, True])
def test_o_pdf_e_a_conferencia_so_passam_na_medicao_em_que_estao(conn, usuario, medicao, rodada, _texto, desligada):  # noqa: F811
    """A 502 e' da 6a e foi solta na 5a. Desligada da 5a, o lancamento refeito se liga a' 6a pelo valor, sem PDF e sem a
    conferencia da 5a: a tela da 6a pede o arquivo. Ligada na 5a, ela segue la', travando."""
    mid, saida = medicao
    eid = espelhos.gerar(conn, usuario, medicoes.detalhe(conn, mid)["contrato_id"], 6, "2026-07", {"medicao": OUTRA})
    m6 = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    certa = _emissao_lida(conn, _anexar(conn, usuario, _texto, mid, saida)["documento_id"])
    errada = _solta_por_engano(conn, usuario, _texto, mid, saida)
    m501, antigo = _movimento(7, emissao=certa), {"valor": OUTRA, "emissao": certa, "numero": 502}
    rodada(m501, _movimento(8, **antigo))
    _enviar_espelho(conn, eid, [m6], em="2026-07-02 14:00:00")
    if desligada:
        correcao_medicoes.executar(conn, 1, [{"operacao": "desligar_nf", "medicao_id": mid, "coligada": 1, "nf": 502, "fonte": "da 6ª"}],
                                   ensaio=False)
    for _ in range(2):
        rodada(m501, _movimento(8, **antigo, status="C"), _movimento(9, **antigo))
    na_6a = [(n["idmov"], n["documento_id"], n["conferencia"]) for n in medicoes.detalhe(conn, m6)["notas"]]
    if desligada:
        assert na_6a == [(9, None, [])] and _vao(conn, mid) == ["NFS 501.pdf"] and _travas(conn, mid) == []
        assert not [x for x in notas.avisos(conn) if x["tipo"] == "nota_divergente"]
        # o PDF solto na medicao certa vai com ela
        _texto(_nota_como(espelhos.detalhe(conn, eid)["saidas"][0], 502))
        notas.anexar_pdf(conn, usuario, m6, _pdf_com_texto("nota 502"), "NFS 502.pdf")
        assert _vao(conn, m6) == ["NFS 502.pdf"] and _vao(conn, mid) == ["NFS 501.pdf"]
    else:
        assert na_6a == [] and notas.faltam(conn, m6) == 1 and _travas(conn, mid)
        assert [n["documento_id"] for n in medicoes.detalhe(conn, mid)["notas"] if n["idmov"] == 9] == [errada["documento_id"]]


@pytest.mark.parametrize("como", ["cancelado", "apagado"])
@pytest.mark.parametrize("novos", [[(9, "E")], [(9, "1"), (10, "1")], [(9, "E"), (10, "1")]])
def test_o_pdf_segue_com_a_serie_corrigida_ou_com_o_lancamento_em_dobro(conn, usuario, medicao, rodada, _texto, novos, como):  # noqa: F811
    """O casamento do PDF com o RM nao olha a serie. Lancada em dobro, a nota segue por um dos lancamentos; o outro fica
    solto, e rodadas seguintes ou outra impressao nao criam mais notas nem mudam o vinculo."""
    mid, saida = medicao
    a = _anexar(conn, usuario, _texto, mid, saida)
    certa = _emissao_lida(conn, a["documento_id"])

    def mov(idmov, serie, **campos):
        return {**_movimento(idmov, emissao=certa, **campos), "SERIE": serie}
    rodada(mov(7, "1"))
    antigo = [mov(7, "1", status="C")] if como == "cancelado" else []
    for _ in range(3):
        rodada(*antigo, *(mov(*x) for x in novos))
    assert [(n["idmov"], n["documento_id"]) for n in medicoes.detalhe(conn, mid)["notas"]] == [(9, a["documento_id"])]
    assert _vao(conn, mid) == ["NFS 501.pdf"] and _travas(conn, mid) == []
    b = _anexar(conn, usuario, _texto, mid, saida, "segunda via")
    rodada(*antigo, *(mov(*x) for x in novos))
    assert [(n["nota_id"], n["idmov"]) for n in medicoes.detalhe(conn, mid)["notas"]] == [(b["nota_id"], 9)]
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=501").fetchone()[0] == 1 + len(novos)


def test_o_pdf_solto_com_dois_lancamentos_ativos_fica_num_deles(conn, usuario, medicao, rodada, _texto):  # noqa: F811
    """O RM tem a nota em dois lancamentos ativos. O PDF fica no que ja' esta' ligado a esta medicao, senao no solto (nao no
    ligado a outra medicao), sem nascer uma terceira nota."""
    mid, saida = medicao
    certa = _emissao_lida(conn, _anexar(conn, usuario, _texto, mid, saida)["documento_id"])
    outra = medicoes.criar(conn, 1, {"contrato_id": medicoes.detalhe(conn, mid)["contrato_id"], "numero": 9, "tipo": "execucao",
                                     "competencia": "2026-08"})
    dois = _movimento(7, emissao=certa), _movimento(9, emissao=certa)
    rodada(dois[0])
    rodada(*dois)

    def anexada(medicao_id, impressao):
        r = _anexar(conn, usuario, _texto, medicao_id, saida, impressao)
        return conn.execute("SELECT idmov FROM notas_fiscais WHERE id=?", (r["nota_id"],)).fetchone()[0]
    assert anexada(mid, "segunda via") == 7
    assert anexada(outra, "terceira via") == 9
    assert anexada(mid, "quarta via") == 7
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=501").fetchone()[0] == 2


@pytest.mark.parametrize("parte_da_troca, seguem", [(1, 1), (2, 2)])
def test_no_consorcio_sem_espelho_o_lugar_e_a_parte_da_empresa(conn, usuario, parte_da_troca, seguem):  # noqa: F811
    """A nota da empresa em obra de consorcio vale a cota da medicao, nao o valor cheio (como no casador). Com a cota coberta
    pela nota que entrou no lugar, o lancamento que sobrou da antiga nao volta a contar; com metade dela livre, volta."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    conn.execute("UPDATE contratos SET percentual_direito_bp=4000 WHERE id=?", (cid,))
    cheio, cota = 100_000_007, 40_000_003
    mid = conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos) "
                       "VALUES (?, 3, 'execucao', '2026-07', 'protocolada', ?)", (cid, cheio)).lastrowid
    valor = cota // parte_da_troca

    def nota(numero, idmov, status="F", solta=False):
        doc = None if solta else conn.execute(
            "INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo) VALUES "
            "(?, 'operacao', 'nfs', ?, ?, ?, 'notas/x.pdf')", (mid, f"NFS {numero}.pdf", str(numero), f"i{idmov}")).lastrowid
        nid = conn.execute(
            "INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, valor_pdf_centavos, situacao, "
            "status_rm, codtmv, documento_id) VALUES (1, ?, ?, ?, '2026-07-15', ?, ?, ?, ?, '2.2.01', ?)",
            (idmov, str(numero), numero, valor, None if solta else valor, "cancelada" if status == "C" else "ativa", status, doc)).lastrowid
        if not solta:
            conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) "
                         "VALUES (?,?,?,'manual','pdf')", (mid, nid, valor))
    nota(501, 7, "C"); nota(520, 12); nota(501, 9, solta=True)
    conn.commit()
    with db.mutacao(conn):
        notas.passar_pdf_ao_lancamento_novo(conn)
    ativas = [n["valor_alocado_centavos"] for n in notas._alocadas(conn, mid) if n["situacao"] == "ativa"]
    assert len(ativas) == seguem and sum(ativas) <= cota


@pytest.mark.parametrize("no_vinculo, hoje, segue", [(VALOR, VALOR - 30_000_003, True), (VALOR - 30_000_003, VALOR, False)],
                         ids=["corrigida para menos", "corrigida para mais"])
def test_o_lugar_na_medicao_conta_o_valor_que_a_outra_nota_tem_hoje(conn, usuario, medicao, no_vinculo, hoje, segue):  # noqa: F811
    """O RM corrigiu o valor da outra nota depois de ela ser ligada (docs/adr/0005: o vinculo da nota inteira vale o valor
    atual dela). Com o do dia do vinculo, a refeita ficava solta tendo lugar, ou entrava somando mais que a medicao."""
    mid, _ = medicao
    conn.execute("UPDATE espelhos SET situacao='substituido'")
    conn.execute("UPDATE medicoes SET estado='protocolada', valor_atestado_centavos=? WHERE id=?", (VALOR, mid))
    doc = conn.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo) VALUES "
                       "(?, 'operacao', 'nfs', 'NFS 501.pdf', '501', 'i7', 'notas/x.pdf')", (mid,)).lastrowid
    for numero, idmov, valor, alocado, status, documento in ((501, 7, 30_000_003, 30_000_003, "C", doc), (520, 12, hoje, no_vinculo, "F", None),
                                                             (501, 9, 30_000_003, None, "F", None)):
        nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, valor_pdf_centavos, "
                           "situacao, status_rm, codtmv, documento_id) VALUES (1, ?, ?, ?, '2026-07-15', ?, ?, ?, ?, '2.2.01', ?)",
                           (idmov, str(numero), numero, valor, valor if documento else None, "cancelada" if status == "C" else "ativa",
                            status, documento)).lastrowid
        if alocado is not None:
            conn.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) "
                         "VALUES (?,?,?,'manual','pdf')", (mid, nid, alocado))
    conn.commit()
    with db.mutacao(conn):
        notas.passar_pdf_ao_lancamento_novo(conn)
    assert sorted(n["idmov"] for n in notas._alocadas(conn, mid) if n["situacao"] == "ativa") == ([9, 12] if segue else [12])

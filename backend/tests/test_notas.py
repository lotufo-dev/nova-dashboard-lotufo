"""Bloco 3: nota lida do PDF avanca a medicao; conferencia contra o espelho; vinculo manual com o RM."""
import datetime
import io
import json
import pathlib

import pytest
from starlette.datastructures import Headers, UploadFile

from app import (api_espelhos, auditoria, auth, avisos, cadastro_aplicar, cadastro_arquivos, contratos, db, documentos, espelho,
                 espelhos, medicoes, notas, notas_envio, protocolo, sincronizacao_rm)
from tests import ficticios
from tests.conftest import CADASTRO_EXEMPLO, _pdf_com_texto

FIX = pathlib.Path(__file__).parent / "fixtures" / "nfse"
# O cadastro-exemplo usa os CNPJs ficticios das fixtures (tests/ficticios.py): alfa (empresa propria), beta
# (consorciada) e o orgao A.
CNPJ_PROPRIA, CNPJ_BETA = ficticios.mascara(ficticios.LOTUFO), ficticios.mascara(ficticios.GUAXE)
PDF = _pdf_com_texto("nota")   # qualquer PDF valido: o TEXTO lido e' injetado por `_texto` (monkeypatch)


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    c.execute("UPDATE certidao_tipos SET aplicavel_por_padrao=0"); c.commit()
    # A fixture `integra` aplica o cadastro de exemplo, e a lista do orgao exige documentos (bloco 4):
    # este modulo e' sobre notas, entao a exigencia fica vazia.
    monkeypatch.setattr(documentos, "exigidos",
                        lambda conn, cid, natureza: {"entidades": [], "tipos": [], "regularidade": None})
    auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "engenharia")
    yield c
    c.close()


@pytest.fixture
def usuario():
    return {"id": 1, "email": "u@l.com"}


@pytest.fixture
def _texto(monkeypatch):
    """Troca a extracao do PDF (pypdf em subprocesso) pelo texto dado. O PDF de mentira do conftest
    e' Helvetica/latin-1 e nao devolve acentos como o pypdf devolve numa nota real; o que se testa
    aqui e' o servico, e a extracao ja' tem teste proprio (test_leitura_pdf)."""
    def fixar(texto: str):
        monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: texto)
    return fixar


def _fixture(nome):
    return (FIX / nome).read_text(encoding="utf-8")


def _nota_como(saida: dict, numero: int, base: str = "3102-integra-vg.txt") -> str:
    """Texto de nota real com numero, municipio e valores trocados pelos de uma SAIDA do espelho,
    para a conferencia bater ao centavo (a regra do espelho trunca o ISS onde a nota real arredonda; o teste
    do servico nao pode depender disso)."""
    t = _fixture(base)
    fmt = espelho._fmt
    ret = saida["iss"] + saida["inss"] + saida["irrf"]
    t = t.replace("Número da Nota Fiscal\n3102", f"Número da Nota Fiscal\n{numero}")
    t = t.replace("Várzea Grande", saida["municipio"])
    t = t.replace("R$846.788,31", "R$" + fmt(saida["valor"])).replace("R$ 846.788,31", "R$ " + fmt(saida["valor"]))
    t = t.replace("Vl. ISSQN: R$16.935,77", "Vl. ISSQN: R$" + fmt(saida["iss"]))
    t = t.replace("Vl. IRRF: R$10.161,45", "Vl. IRRF: R$" + fmt(saida["irrf"]))
    t = t.replace("Vl. CP Retido: R$37.258,68", "Vl. CP Retido: R$" + fmt(saida["inss"]))
    t = t.replace("R$64.355,90 R$2.876,20 R$319,58 R$782.432,41 R$782.432,41",
                  f"R${fmt(ret)} R$2.876,20 R$319,58 R${fmt(saida['valor'] - ret)} R${fmt(saida['valor'] - ret)}")
    return t


@pytest.fixture
def integra(conn, usuario):
    """Cadastro de exemplo aplicado, espelho da 12a medicao da Obra Consorcio gerado com o cheio do consorcio.
    Devolve (contrato_id, medicao_execucao_id, saidas_da_empresa_propria) -- duas saidas (Cuiaba e Varzea Grande)."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Consórcio'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 12, "2026-06", {"medicao": 1000000007})      # R$ 10.000.000,07 cheio
    mid = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                       "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid,)).fetchone()[0]
    medicoes.marcar_espelho_enviado(conn, 1, mid)
    saidas = [s for s in espelhos.detalhe(conn, eid)["saidas"] if s["emissor"] == "lotufo" and s["natureza"] == "medicao"]
    assert [(s["municipio"], s["valor"]) for s in saidas] == [("Cuiabá", 300000002), ("Várzea Grande", 200000002)]
    return cid, mid, saidas


def test_esperadas_sao_as_saidas_lotufo_do_espelho(conn, integra):
    _, mid, saidas = integra
    esp = notas.esperadas(conn, mid)
    assert {e["emissor"] for e in esp} == {"lotufo"}
    assert sorted(e["valor"] for e in esp) == sorted(s["valor"] for s in saidas)
    assert all(e["nota_id"] is None for e in esp) and notas.faltam(conn, mid) == 2
    assert notas.coligada_esperada(conn, mid) == 1        # a nota esperada e' da empresa propria, nao do consorcio (90)


def _nf_alocada(conn, mid, coligada, idmov, valor, municipio):
    """NF do RM (coligada dada) ja' alocada a' medicao, sem passar pelo casador (o que se testa e' o casamento)."""
    from app import sincronizacao_rm
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, municipio) VALUES (?,?,?,?,?)",
                       (coligada, idmov, f"{idmov:09d}", valor, municipio)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, 1, nid, mid, "manual", None, "teste")
    return nid


def test_nota_de_outra_coligada_nao_ocupa_a_vaga_da_saida_da_lotufo(conn, integra):
    """Issue #556: a fatura do consorcio (coligada 90) no municipio da saida da Lotufo, ou com o valor exato dela, nao
    atende a saida: as duas continuam faltando ate' chegar a nota da coligada da Lotufo."""
    _, mid, saidas = integra
    cuiaba = next(s for s in saidas if s["municipio"] == "Cuiabá")
    _nf_alocada(conn, mid, 90, 501, 1000000007, "Várzea Grande")         # mesmo municipio da saida de VG
    _nf_alocada(conn, mid, 90, 502, cuiaba["valor"], None)                  # mesmo valor da saida de Cuiaba
    assert notas.faltam(conn, mid) == 2
    assert medicoes.detalhe(conn, mid)["notas_faltam"] == 2
    assert {n["da_cota"] for n in medicoes.detalhe(conn, mid)["notas"]} == {False}


def test_da_cota_so_nas_notas_que_atendem_as_saidas_da_lotufo(conn, integra):
    """Issue #556: a nota da Lotufo que atende a saida entra na cota; a extra (sem saida) fica fora."""
    _, mid, saidas = integra
    vg = next(s for s in saidas if s["municipio"] == "Várzea Grande")
    certa = _nf_alocada(conn, mid, 1, 601, vg["valor"], "Várzea Grande")
    extra = _nf_alocada(conn, mid, 1, 602, 12345, "Sinop")
    d = medicoes.detalhe(conn, mid)
    assert d["notas_faltam"] == 1                                           # falta a de Cuiaba
    assert {n["nota_id"]: n["da_cota"] for n in d["notas"]} == {certa: True, extra: False}


def _titulo(conn, nota_id, idlan, original, baixado, status=1):
    """Titulo a receber do RM (liquido) da nota; status 1 baixado, 4 parcial, 0 aberto."""
    conn.execute("INSERT INTO baixas (coligada, idlan, nota_id, valor_original_centavos, valor_baixado_centavos, status_lan, "
                 "data_baixa) VALUES (1,?,?,?,?,?,?)", (idlan, nota_id, original, baixado, status, "2026-09-01" if baixado else None))
    conn.commit()


def _cota(conn, mid):
    from app import sincronizacao_rm
    return sincronizacao_rm.pagamento_cota(conn, mid)


def test_pagamento_cota_consorcio_com_nota_extra_de_outra_coligada(conn, integra):
    """(a) A fatura do consorcio (coligada 90), paga, nao entra: so' as duas notas da Lotufo que atendem as saidas,
    contra os titulos (liquidos, com centavo impar)."""
    _, mid, saidas = integra
    cuiaba, vg = (next(s for s in saidas if s["municipio"] == m) for m in ("Cuiabá", "Várzea Grande"))
    n1 = _nf_alocada(conn, mid, 1, 701, cuiaba["valor"], "Cuiabá")
    n2 = _nf_alocada(conn, mid, 1, 702, vg["valor"], "Várzea Grande")
    fatura = _nf_alocada(conn, mid, 90, 703, 1000000007, "Várzea Grande")
    _titulo(conn, n1, 1, 276000001, 276000001)
    _titulo(conn, n2, 2, 184000001, 0, 0)
    conn.execute("INSERT INTO baixas (coligada, idlan, nota_id, valor_original_centavos, valor_baixado_centavos, status_lan) "
                 "VALUES (90, 3, ?, 920000007, 920000007, 1)", (fatura,)); conn.commit()
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": True, "total_centavos": 460000002,
                                "recebido_centavos": 276000001, "falta_centavos": 184000001, "parcial": True, "falta_divergente_centavos": 0}
    assert medicoes.detalhe(conn, mid)["pagamento_cota"]["falta_centavos"] == 184000001


def test_pagamento_cota_e_notas_coerentes_com_titulo_baixado_sem_valor(conn, integra):
    """Issue #563: titulo com baixa total (status 1) e valor baixado zero nao e' recebimento na pagina da medicao: o
    resumo da cota e a linha da nota dizem o mesmo (recebido 0, falta o titulo inteiro), com centavo impar."""
    _, mid, saidas = integra
    cuiaba, vg = (next(s for s in saidas if s["municipio"] == m) for m in ("Cuiabá", "Várzea Grande"))
    n1 = _nf_alocada(conn, mid, 1, 741, cuiaba["valor"], "Cuiabá")
    n2 = _nf_alocada(conn, mid, 1, 742, vg["valor"], "Várzea Grande")
    _titulo(conn, n1, 41, 276000001, 0, 1)                  # baixa total sem valor
    _titulo(conn, n2, 42, 184000001, 184000001)
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": True, "total_centavos": 460000002,
                                "recebido_centavos": 184000001, "falta_centavos": 276000001, "parcial": True, "falta_divergente_centavos": 0}
    linhas = {n["nota_id"]: (n["recebido_centavos"], n["falta_centavos"]) for n in medicoes.detalhe(conn, mid)["notas"]}
    assert linhas == {n1: (0, 276000001), n2: (184000001, 0)}
    assert sum(r for r, _ in linhas.values()) == 184000001 and sum(f for _, f in linhas.values()) == 276000001


def test_pagamento_cota_espelho_sem_saida_da_lotufo_e_zero_e_nao_traco(conn, integra):
    """(b) Espelho vigente sem saida da Lotufo nesta natureza: nada a esperar dela (zero), e nenhuma nota alocada
    entra na cota nem conta como esperada (antes caia no caso "sem espelho")."""
    _, mid, _ = integra
    row = conn.execute("SELECT e.id, e.saidas FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
                       "WHERE em.medicao_id=? AND e.situacao='vigente'", (mid,)).fetchone()
    saidas = [{**sd, "emissor": "beta"} for sd in json.loads(row["saidas"])]
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(saidas), row["id"])); conn.commit()
    extra = _nf_alocada(conn, mid, 1, 711, 12345, "Cuiabá")
    _titulo(conn, extra, 11, 11000, 11000)
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": True, "total_centavos": 0, "recebido_centavos": 0,
                                "falta_centavos": 0, "parcial": False, "falta_divergente_centavos": 0}
    assert notas.faltam(conn, mid) == 0
    assert [n["da_cota"] for n in medicoes.detalhe(conn, mid)["notas"]] == [False]


def test_pagamento_cota_sem_espelho_nao_se_sabe(conn, usuario, _texto):
    """(c) Medicao sem espelho vigente: None (a tela mostra "—")."""
    cid = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 1/2026", "objeto": "Obra",
                                    "valor_original_centavos": 10_000_000_00})
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 1, "tipo": "execucao", "competencia": "2026-07"})
    assert _cota(conn, mid) is None


def test_pagamento_cota_nota_sem_titulo_no_rm(conn, integra):
    """(d) Nota da cota ainda sem titulo no RM: os valores nao fecham (None), notas_faltam zero; a baixa ja' conhecida
    da outra nota deixa `parcial`."""
    _, mid, saidas = integra
    cuiaba, vg = (next(s for s in saidas if s["municipio"] == m) for m in ("Cuiabá", "Várzea Grande"))
    n1 = _nf_alocada(conn, mid, 1, 721, cuiaba["valor"], "Cuiabá")
    _nf_alocada(conn, mid, 1, 722, vg["valor"], "Várzea Grande")
    _titulo(conn, n1, 21, 276000001, 276000001)
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": False, "total_centavos": None, "recebido_centavos": None,
                                "falta_centavos": None, "parcial": True, "falta_divergente_centavos": None}


def test_pagamento_cota_nota_extra_paga_nao_faz_parcial(conn, integra):
    """(e) Nota extra da Lotufo (sem saida) paga, com as notas da cota em aberto: nada recebido da cota, sem parcial."""
    _, mid, saidas = integra
    cuiaba, vg = (next(s for s in saidas if s["municipio"] == m) for m in ("Cuiabá", "Várzea Grande"))
    n1 = _nf_alocada(conn, mid, 1, 731, cuiaba["valor"], "Cuiabá")
    n2 = _nf_alocada(conn, mid, 1, 732, vg["valor"], "Várzea Grande")
    extra = _nf_alocada(conn, mid, 1, 733, 12345, "Sinop")
    _titulo(conn, n1, 31, 276000001, 0, 0)
    _titulo(conn, n2, 32, 184000001, 0, 0)
    _titulo(conn, extra, 33, 11000, 11000)
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": True, "total_centavos": 460000002, "recebido_centavos": 0,
                                "falta_centavos": 460000002, "parcial": False, "falta_divergente_centavos": 0}


def test_pagamento_cota_par_com_a_metade_cancelada(conn, integra):
    """(f) O resumo cobre a medicao e a irma valida do par: o reajuste ainda sem espelho deixa os valores em "—", mas a
    baixa ja' recebida na execucao aparece como `parcial` (revisor, rodada 4: antes o bloco inteiro vinha nulo e a tela
    dizia "Aguardando o órgão" com dinheiro recebido); cancelado, sai do grupo e o resumo e' so' o da execucao (o mesmo
    pela pagina de qualquer das duas que esteja valida)."""
    cid, mid, saidas = integra
    for s, idmov, idlan in zip(saidas, (741, 742), (41, 42)):
        n = _nf_alocada(conn, mid, 1, idmov, s["valor"], s["municipio"])
        _titulo(conn, n, idlan, s["valor"] - 1001, s["valor"] - 1001)
    reaj = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 12, "tipo": "reajuste", "competencia": "2026-06"})
    incompleto = {"notas_faltam": 0, "completo": False, "total_centavos": None, "recebido_centavos": None,
                  "falta_centavos": None, "parcial": True, "falta_divergente_centavos": None}
    assert _cota(conn, mid) == incompleto                                 # irma valida sem espelho: valores nao fecham
    assert _cota(conn, reaj) == incompleto                                # pela pagina do reajuste, o mesmo resumo
    medicoes.mudar_estado(conn, 1, reaj, "cancelada", "teste")
    total = sum(s["valor"] - 1001 for s in saidas)
    assert _cota(conn, mid) == {"notas_faltam": 0, "completo": True, "total_centavos": total, "recebido_centavos": total,
                                "falta_centavos": 0, "parcial": False, "falta_divergente_centavos": 0}


def _espelho_sem_saida_da_lotufo(conn, mid):
    row = conn.execute("SELECT e.id, e.saidas FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
                       "WHERE em.medicao_id=? AND e.situacao='vigente'", (mid,)).fetchone()
    saidas = [{**sd, "emissor": "beta"} for sd in json.loads(row["saidas"])]
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(saidas), row["id"])); conn.commit()


def test_espelho_sem_saida_da_lotufo_espera_a_fatura_e_fecha_com_a_data_dela(conn, integra):
    """Rodada 5 da PR #555 (revisor + Sol): com espelho vigente sem saida da Lotufo nesta natureza, a medicao nao fecha
    sem nota (`faltam` dava zero, `nota_emitida_em` saia nulo e a medicao sumia do faturado do mes; e sem ninguem chamar
    o fechamento ela ficava em `espelho_enviado`): fecha quando a fatura do consorcio e' alocada, com a emissao dela,
    e a cota da Lotufo segue zero, sem nota `da_cota`."""
    _, mid, _ = integra
    _espelho_sem_saida_da_lotufo(conn, mid)
    assert notas.faltam(conn, mid) == 1
    assert notas.fechar_se_completa(conn, 1, mid) is False
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) VALUES (90, 761, '22', 1000000007, '2026-08-30')")
    conn.commit()
    from app import sincronizacao_rm
    fatura = conn.execute("SELECT id FROM notas_fiscais WHERE idmov=761").fetchone()[0]
    sincronizacao_rm.alocar(conn, 1, fatura, mid, "manual", None, "teste")
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["nota_emitida_em"], m["notas_faltam"]) == ("nota_emitida", "2026-08-30", 0)
    assert [n["da_cota"] for n in m["notas"]] == [False]
    assert m["pagamento_cota"] == {"notas_faltam": 0, "completo": True, "total_centavos": 0, "recebido_centavos": 0,
                                   "falta_centavos": 0, "parcial": False, "falta_divergente_centavos": 0}


def test_sem_coligada_da_lotufo_no_cadastro_nenhuma_nota_atende_a_saida(conn, integra):
    """Gate Sol, rodada 4 da PR #555: sem a coligada da Lotufo no cadastro nao da' para separar a nota dela da fatura
    do consorcio; falha fechado (saidas faltando, valores em "—", nenhuma nota na cota), em vez de aceitar qualquer
    coligada e somar a fatura paga como recebido da Lotufo."""
    _, mid, saidas = integra
    cuiaba = next(s for s in saidas if s["municipio"] == "Cuiabá")
    n = _nf_alocada(conn, mid, 1, 771, cuiaba["valor"], "Cuiabá")
    _nf_alocada(conn, mid, 90, 772, 1000000007, "Cuiabá")
    _titulo(conn, n, 71, cuiaba["valor"] - 1, cuiaba["valor"] - 1)
    assert notas.faltam(conn, mid) == 1 and _cota(conn, mid)["parcial"] is True
    conn.execute("UPDATE entidades SET coligada_rm=NULL WHERE coligada_rm=1"); conn.commit()
    assert notas._coligada_lotufo(conn) is None
    assert notas.faltam(conn, mid) == 2
    assert _cota(conn, mid) == {"notas_faltam": 2, "completo": False, "total_centavos": None, "recebido_centavos": None,
                                "falta_centavos": None, "parcial": False, "falta_divergente_centavos": None}
    assert {x["da_cota"] for x in medicoes.detalhe(conn, mid)["notas"]} == {False}


def test_nota_emitida_tem_a_data_das_notas_da_cota(conn, usuario, integra, _texto):
    """Gate Sol, PR #555: a fatura do consorcio emitida depois nao muda a data de "nota emitida"."""
    _, mid, saidas = integra
    conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, valor_centavos, emissao) VALUES (90, 751, '21', 1000000007, '2026-08-30')")
    conn.commit()
    from app import sincronizacao_rm
    fatura = conn.execute("SELECT id FROM notas_fiscais WHERE idmov=751").fetchone()[0]
    sincronizacao_rm.alocar(conn, 1, fatura, mid, "manual", None, "teste")
    for s, numero in zip(saidas, (3101, 3102)):
        _texto(_nota_como(s, numero))
        notas.anexar_pdf(conn, usuario, mid, PDF, f"NFS {numero}.pdf")
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "nota_emitida"
    emissoes = [n["emissao"] for n in m["notas"] if n["da_cota"]]
    assert m["nota_emitida_em"] == max(emissoes) and m["nota_emitida_em"] < "2026-08-30"


def test_esperadas_trazem_o_rotulo_da_saida(conn, integra):
    _, mid, _ = integra
    esp = notas.esperadas(conn, mid)
    assert esp and all(e["rotulo"] == "Medição" for e in esp)       # sem rotulo no espelho, o da natureza
    # rotulo proprio da saida (espelho) vence o da natureza
    row = conn.execute("SELECT e.id, e.saidas FROM espelhos e JOIN espelho_medicoes em ON em.espelho_id=e.id "
                       "WHERE em.medicao_id=? AND e.situacao='vigente'", (mid,)).fetchone()
    saidas = json.loads(row["saidas"])
    for sd in saidas:
        sd["rotulo"] = "Medição 12"
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(saidas), row["id"]))
    assert all(e["rotulo"] == "Medição 12" for e in notas.esperadas(conn, mid))


def test_pdf_lido_vincula_confere_e_nao_fecha_enquanto_falta_nota(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    vg = next(s for s in saidas if s["municipio"] == "Várzea Grande")
    _texto(_nota_como(vg, 3102))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "15-07-26 NFS 3102 12° MED INTEGRA BRT VG LOTUFO.pdf")
    assert r["leitura"]["ok"] and r["nota_id"] is not None
    assert r["conferencia"] == []                    # valor, ISS, INSS, IRRF, municipio e tomador batem
    assert r["faltam"] == 1 and r["estado"] == "espelho_enviado"
    nf = conn.execute("SELECT * FROM notas_fiscais WHERE id=?", (r["nota_id"],)).fetchone()
    assert (nf["origem"], nf["idmov"], nf["coligada"], nf["numero_int"], nf["confirmacao"]) == ("pdf", None, 1, 3102, "aguardando_rm")
    assert nf["valor_centavos"] == vg["valor"] and nf["valor_pdf_centavos"] == vg["valor"]
    assert nf["tomador_cnpj"] == "31300101000101" and nf["leitura"] == "cuiaba"
    doc = conn.execute("SELECT tipo_doc, fonte, numero_nf, municipio, arquivo FROM medicao_documentos WHERE id=?", (r["documento_id"],)).fetchone()
    assert (doc["tipo_doc"], doc["fonte"], doc["numero_nf"], doc["municipio"]) == ("nfs", "operacao", "3102", "Várzea Grande")
    assert doc["arquivo"].startswith("notas/")
    assert medicoes.detalhe(conn, mid)["notas"][0]["confirmacao"] == "aguardando_rm"


def test_segunda_nota_fecha_nota_emitida_com_a_maior_emissao(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    vg = next(s for s in saidas if s["municipio"] == "Várzea Grande")
    cba = next(s for s in saidas if s["municipio"] == "Cuiabá")
    _texto(_nota_como(vg, 3102))
    notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    # a nota de Cuiaba com o ISS errado em um centavo: vincula, fecha a medicao e registra o arredondamento
    t = _nota_como(cba, 2222).replace("Vl. ISSQN: R$" + espelho._fmt(cba["iss"]), "Vl. ISSQN: R$" + espelho._fmt(cba["iss"] + 1))
    _texto(t.replace("15/07/2026 17:43:46", "16/07/2026 09:00:00"))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra"), "b.pdf")
    assert r["faltam"] == 0 and r["estado"] == "nota_emitida"
    assert medicoes.detalhe(conn, mid)["nota_emitida_em"] == "2026-07-16"
    assert [(d["campo"], d["grau"]) for d in r["conferencia"]] == [("iss", "arredondamento")]


def test_execucao_fecha_sem_esperar_o_reajuste_da_mesma_competencia(conn, usuario, integra, _texto):
    """Issue #188 (opcao A): cada medicao fecha com as notas dela e a data delas; a espera pelo reajuste fica no envio."""
    cid, mid, saidas = integra
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (?, 12, 'reajuste', '2026-06', 'espelho_enviado')", (cid,))
    conn.commit()
    reaj = conn.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    _texto(_nota_como(saidas[0], 2221))
    notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    _texto(_nota_como(saidas[1], 2222))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra"), "b.pdf")
    assert r["faltam"] == 0 and r["estado"] == "nota_emitida"
    assert medicoes.detalhe(conn, mid)["nota_emitida_em"] == "2026-07-15"
    assert medicoes.detalhe(conn, reaj)["estado"] == "espelho_enviado"
    # o orgao do exemplo (SINFRA) junta medicao e reajuste: a execucao pronta espera as notas do reajuste
    assert notas_envio.espera(conn, medicoes.detalhe(conn, mid))["medicao_id"] == reaj


def test_nota_repetida_nao_duplica(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    _texto(_nota_como(saidas[1], 3102))
    a = notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    b = notas.anexar_pdf(conn, usuario, mid, PDF, "a (1).pdf")
    assert b["repetido"] and b["nota_id"] == a["nota_id"]
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM nf_alocacoes WHERE desfeita_em IS NULL").fetchone()[0] == 1


def test_pdf_sem_texto_pede_digitacao_e_manual_vincula(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    _texto("")
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "sem-texto.pdf")
    assert r["leitura"]["ok"] is False and r["leitura"]["motivo"] == "sem-texto" and r["nota_id"] is None
    with pytest.raises(ValueError):
        notas.registrar_manual(conn, usuario, mid, r["documento_id"], 0, "2026-07-15", 1)
    r2 = notas.registrar_manual(conn, usuario, mid, r["documento_id"], 3102, "2026-07-15", saidas[1]["valor"])
    nf = conn.execute("SELECT origem, leitura, numero_int, valor_centavos FROM notas_fiscais WHERE id=?", (r2["nota_id"],)).fetchone()
    assert tuple(nf) == ("pdf", "manual", 3102, saidas[1]["valor"])
    assert r2["conferencia"] == [] and r2["faltam"] == 1          # manual so' confere o valor (bate)
    assert conn.execute("SELECT numero_nf FROM medicao_documentos WHERE id=?", (r["documento_id"],)).fetchone()[0] == "3102"


def test_nota_digitada_com_data_de_emissao_futura_ou_anterior_ao_periodo_e_recusada(conn, usuario, integra, _texto, monkeypatch):
    """O ano trocado na digitacao (2027 no lugar de 2026) nao entra: nota do dia vale, a de amanha nao."""
    _, mid, saidas = integra
    monkeypatch.setattr(notas.tempo, "hoje_local", lambda: datetime.date(2026, 7, 15))
    _texto("")
    doc = notas.anexar_pdf(conn, usuario, mid, PDF, "sem-texto.pdf")["documento_id"]
    for emissao in ("2026-07-16", "2027-07-15"):
        with pytest.raises(ValueError, match="A data de emissão não pode ser futura"):
            notas.registrar_manual(conn, usuario, mid, doc, 3102, emissao, saidas[1]["valor"])
    # nem a anterior ao que se mediu: o ano passado, ou o ano com dois algarismos (o campo de data guarda 0026). O periodo
    # quebrado comeca antes do mes da competencia, e a nota desses dias vale
    competencia = medicoes.detalhe(conn, mid)["competencia"]
    mes = datetime.date.fromisoformat(f"{competencia}-01")
    for inicio in (mes, mes - datetime.timedelta(days=15)):
        conn.execute("UPDATE medicoes SET periodo_inicio=? WHERE id=?", (inicio.isoformat(), mid))
        conn.commit()
        vespera = (inicio - datetime.timedelta(days=1)).isoformat()
        for emissao, recusa in ((vespera, f"anterior ao início do período da medição .{inicio:%d/%m/%Y}."),
                                ("2025-07-15", "anterior ao início do período"), ("0026-07-15", "está com o ano 26")):
            with pytest.raises(ValueError, match=recusa):
                notas.registrar_manual(conn, usuario, mid, doc, 3102, emissao, saidas[1]["valor"])
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 0
    assert notas.registrar_manual(conn, usuario, mid, doc, 3102, "2026-07-15", saidas[1]["valor"])["conferencia"] == []


def test_nota_de_consorciada_e_so_documento(conn, usuario, integra, _texto):
    _, mid, _ = integra
    _texto(_fixture("3102-integra-vg.txt").replace(CNPJ_PROPRIA, CNPJ_BETA))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 202681 - GRUPO GUAXE.pdf")
    assert r["nota_id"] is None and r["leitura"]["ok"]
    doc = conn.execute("SELECT consorciada, numero_nf FROM medicao_documentos WHERE id=?", (r["documento_id"],)).fetchone()
    assert (doc["consorciada"], doc["numero_nf"]) == ("Engenharia Beta S.A.", "3102")
    assert notas.faltam(conn, mid) == 2


def test_frc_e_documento_sem_leitura(conn, usuario, integra, _texto):
    _, mid, _ = integra
    _texto("qualquer coisa")
    # issue #169: com a FRC pela dashboard, a assinada so' entra sobre a FRC gerada (test_frc); aqui, sem ela
    with pytest.raises(ValueError, match="Gere a FRC na etapa 3"):
        notas.anexar_pdf(conn, usuario, mid, PDF, "FRC 19.pdf", tipo_doc="fatura")
    # rodada 3 da PR #179 (decisao de produto): consorcio sem a FRC no cadastro nao aceita a feita a' mao
    conn.execute("DELETE FROM frc_consorcios"); conn.commit()
    with pytest.raises(ValueError, match="A FRC deste consórcio não está no cadastro"):
        notas.anexar_pdf(conn, usuario, mid, PDF, "FRC 19 - CONSÓRCIO INTEGRA BRT (12° MEDIÇÃO).pdf", tipo_doc="fatura")
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos WHERE tipo_doc='fatura'").fetchone()[0] == 0
    with pytest.raises(ValueError):
        notas.anexar_pdf(conn, usuario, mid, PDF, "x.pdf", tipo_doc="espelho")


def test_declarar_completa_exige_nota_e_justificativa(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    with pytest.raises(ValueError):
        notas.declarar_completa(conn, usuario, mid, "so' uma nota este mes")
    _texto(_nota_como(saidas[1], 3102))
    notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    with pytest.raises(ValueError):
        notas.declarar_completa(conn, usuario, mid, "  ")
    notas.declarar_completa(conn, usuario, mid, "Cuiabá não teve serviço em junho")
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "nota_emitida" and m["nota_emitida_em"] == "2026-07-15"
    assert m["motivo_represamento"].startswith("notas declaradas completas")


def test_avisos_divergente_ausente_do_rm_e_cancelada(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    vg = saidas[1]
    # 1 centavo no ISS e' arredondamento do portal: fica na conferencia, nao vira aviso
    _texto(_nota_como(vg, 3102).replace("Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 1)))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    assert [d["grau"] for d in r["conferencia"]] == ["arredondamento"]
    assert notas.avisos(conn, datetime.date(2026, 9, 22)) == []
    # 2 reais no ISS e' divergencia de verdade (outra nota: a 3102 ja' guardou os valores lidos do primeiro PDF)
    _texto(_nota_como(vg, 3103).replace("Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 200)))
    conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer='teste' WHERE medicao_id=?", (mid,)); conn.commit()
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("de novo"), "b.pdf")
    av = notas.avisos(conn, datetime.date(2026, 9, 22))
    assert [a["tipo"] for a in av] == ["nota_divergente"] and av[0]["mensagem"] == "nota 3103 diverge do espelho: ISS"
    assert [a["nivel"] for a in avisos._de_notas(conn, datetime.date(2026, 9, 22))] == ["critico"]   # D10
    # #996: a confirmacao no "Validar" (grupo 2, sem texto) tira o aviso, como a justificativa tirava
    notas.validar(conn, usuario, mid, confirmar=True)
    assert notas.avisos(conn, datetime.date(2026, 9, 22)) == []
    medicoes.registrar_protocolo(conn, 1, mid, "2026-09-10", "CT-1", None, "manual")
    av = notas.avisos(conn, datetime.date(2026, 9, 22))
    assert [a["tipo"] for a in av] == ["nota_ausente_rm"] and av[0]["dias"] == 12
    assert notas.avisos(conn, datetime.date(2026, 9, 14)) == []       # 4 dias: ainda nao
    # #914: o aviso e' da nota e conta do ultimo envio (a nota pode ter sido trocada na reapresentacao de 20/09)
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem) VALUES (?, '2026-09-20', 'manual')", (mid,)); conn.commit()
    assert notas.avisos(conn, datetime.date(2026, 9, 22)) == []
    assert [a["dias"] for a in notas.avisos(conn, datetime.date(2026, 10, 2))] == [12]
    # nota cancelada no RM sem substituta: aviso proprio
    conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now', '+1 second'), motivo_desfazer=? "
                 "WHERE medicao_id=? AND desfeita_em IS NULL", (notas.MOTIVO_CANCELADA_RM, mid)); conn.commit()
    assert [a["tipo"] for a in notas.avisos(conn, datetime.date(2026, 9, 22))] == ["nota_cancelada_rm"]


def test_medicao_sem_espelho_so_confere_o_valor(conn, usuario, _texto):
    cid = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 099/2025", "objeto": "Obra",
                                    "valor_original_centavos": 10_000_000_00})
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 3, "tipo": "execucao", "competencia": "2026-06"})
    medicoes.definir_valor(conn, 1, mid, "protocolado", 84678831, "manual")
    _texto(_fixture("3102-integra-vg.txt"))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    assert r["nota_id"] is not None and r["conferencia"] == [] and r["estado"] == "prevista"
    assert notas.faltam(conn, mid) == 0
    # valor diferente: divergencia de valor, sem espelho
    medicoes.definir_valor(conn, 1, mid, "atestado", 84678830, "manual")
    _texto(_fixture("3102-integra-vg.txt"))
    conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer='teste'"); conn.commit()
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outro"), "b.pdf")
    assert [(d["campo"], d["grau"]) for d in r["conferencia"]] == [("valor", "divergente")]


def test_danfse_3106_confere_com_o_espelho_da_obra_propria(conn, usuario, _texto):
    """Nota do emissor nacional (DANFSe) contra a regra da Obra Propria do cadastro de exemplo: valor, ISS,
    INSS, IRRF, municipio e tomador (CNPJ do orgao no cadastro) batem ao centavo; a medicao fecha
    `nota_emitida` com a emissao."""
    cadastro_aplicar.aplicar(conn, 1, cadastro_arquivos.preparar(CADASTRO_EXEMPLO), ensaio=False)
    cid = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, usuario, cid, 27, "2026-08", {"medicao": 71919072})
    mid = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id "
                       "WHERE em.espelho_id=? AND m.tipo='execucao'", (eid,)).fetchone()[0]
    _texto(_fixture("3106-mt402-danfse.txt").replace("Cuiabá", "Rondonópolis"))     # o municipio da saida do exemplo
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "14-09-26 NFS 3106 27° MED PAVIMENTAÇÃO MT-402.pdf")
    assert r["leitura"]["leiaute"] == "danfse" and r["conferencia"] == []
    assert (r["faltam"], r["estado"]) == (0, "nota_emitida")
    assert medicoes.detalhe(conn, mid)["nota_emitida_em"] == "2026-09-14"
    assert conn.execute("SELECT leitura, cbs_centavos, ibs_centavos FROM notas_fiscais WHERE id=?",
                        (r["nota_id"],)).fetchone()[:] == ("danfse", 244280, 27142)


def test_do_contrato_traz_as_saidas_com_a_nota_de_cada_uma(conn, usuario, integra, _texto):
    cid, mid, saidas = integra
    vg = next(s for s in saidas if s["municipio"] == "Várzea Grande")
    _texto(_nota_como(vg, 3102))
    notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 3102.pdf")
    linha = next(x for x in notas.do_contrato(conn, cid) if x["medicao_id"] == mid)
    por_municipio = {s["municipio"]: s["nota"] for s in linha["saidas"]}
    assert por_municipio["Várzea Grande"]["numero"] == 3102 and por_municipio["Várzea Grande"]["situacao"] == "aguardando_rm"
    assert por_municipio["Cuiabá"] is None and linha["titulo"] == "12ª Medição"


def test_do_contrato_diz_qual_campo_diverge_com_esperado_e_lido(conn, usuario, integra, _texto):
    """G3-11: a nota divergente traz SO' o campo que diverge (ISS 2 reais a mais), com o do espelho e o lido;
    o arredondamento de 1 centavo no ISS nao e' divergencia e nao aparece."""
    cid, mid, saidas = integra
    cba, vg = saidas
    iss = lambda s, mais: "Vl. ISSQN: R$" + espelho._fmt(s["iss"] + mais)    # noqa: E731
    _texto(_nota_como(vg, 3102).replace(iss(vg, 0), iss(vg, 200)))
    notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 3102.pdf")
    _texto(_nota_como(cba, 2224).replace(iss(cba, 0), iss(cba, 1)))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("cba"), "NFS 2224.pdf")
    linha = next(x for x in notas.do_contrato(conn, cid) if x["medicao_id"] == mid)
    por_municipio = {s["municipio"]: s["nota"] for s in linha["saidas"]}
    assert por_municipio["Várzea Grande"]["situacao"] == "divergente"
    assert por_municipio["Várzea Grande"]["divergencias"] == [{"campo": "iss", "esperado": vg["iss"], "lido": vg["iss"] + 200}]
    assert por_municipio["Cuiabá"]["situacao"] == "aguardando_rm" and por_municipio["Cuiabá"]["divergencias"] == []


def _com_liquido(texto: str, saida: dict, liquido: int) -> str:
    """Troca o liquido impresso (linha de totais do leiaute Cuiaba) pelo dado."""
    fmt = espelho._fmt
    antes = saida["valor"] - saida["iss"] - saida["inss"] - saida["irrf"]
    return texto.replace(f"R$319,58 R${fmt(antes)} R${fmt(antes)}", f"R$319,58 R${fmt(liquido)} R${fmt(liquido)}")


def test_liquido_diferente_sozinho_e_divergencia(conn, usuario, integra, _texto):
    """Revisao da PR #97: ISS nao retido na nota (o espelho o retem) deixa valor e tributos iguais e so' o
    liquido R$ 50,00 maior -- tem que aparecer como divergencia do liquido."""
    cid, mid, saidas = integra
    vg = saidas[1]
    _texto(_com_liquido(_nota_como(vg, 3102), vg, vg["liquido"] + 5000))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 3102.pdf")
    assert r["conferencia"] == [{"campo": "liquido", "espelho": vg["liquido"], "nota": vg["liquido"] + 5000,
                                 "grau": "divergente"}]
    linha = next(x for x in notas.do_contrato(conn, cid) if x["medicao_id"] == mid)
    nota = next(s["nota"] for s in linha["saidas"] if s["municipio"] == "Várzea Grande")
    assert nota["divergencias"] == [{"campo": "liquido", "esperado": vg["liquido"], "lido": vg["liquido"] + 5000}]


def test_liquido_tolera_a_soma_dos_arredondamentos_dos_tributos(conn, usuario, integra, _texto):
    """1 centavo a mais no ISS e no IRRF tira 2 centavos do liquido: arredondamento, nao divergencia.
    Um centavo alem disso no liquido ja' e' divergencia."""
    _, mid, saidas = integra
    vg = saidas[1]
    fmt = espelho._fmt
    t = (_nota_como(vg, 3102).replace("Vl. ISSQN: R$" + fmt(vg["iss"]), "Vl. ISSQN: R$" + fmt(vg["iss"] + 1))
         .replace("Vl. IRRF: R$" + fmt(vg["irrf"]), "Vl. IRRF: R$" + fmt(vg["irrf"] + 1)))
    _texto(_com_liquido(t, vg, vg["liquido"] - 2))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    assert [(d["campo"], d["grau"]) for d in r["conferencia"]] == [
        ("iss", "arredondamento"), ("irrf", "arredondamento"), ("liquido", "arredondamento")]
    conn.execute("UPDATE nf_alocacoes SET desfeita_em=datetime('now'), motivo_desfazer='teste' WHERE medicao_id=?", (mid,)); conn.commit()
    _texto(_com_liquido(t, vg, vg["liquido"] - 3))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("de novo"), "b.pdf")
    assert [(d["campo"], d["grau"]) for d in r["conferencia"]][-1] == ("liquido", "divergente")
    av = notas.avisos(conn, datetime.date(2026, 9, 22))
    assert [a["mensagem"] for a in av] == ["nota 3102 diverge do espelho: líquido"]     # nome na tela, nao o do banco


# saida de espelho com ISS descontado do liquido (100.000,00 - 20,00 - 30,00 - 10,00) e sem (o ISS nao desconta)
_SAIDA = {"valor": 10000000, "iss": 2000, "inss": 3000, "irrf": 1000, "ibs": None, "cbs": None, "liquido": 9994000}
_SAIDA_ISS_NAO_DESCONTA = {**_SAIDA, "liquido": 9996000}


@pytest.mark.parametrize("saida, iss, irrf, liquido, grau", [
    (_SAIDA, +1, +1, -2, "arredondamento"),          # tributos 2 centavos acima: liquido 2 abaixo
    (_SAIDA, +1, +1, +2, "divergente"),              # liquido 2 ACIMA nao e' efeito dos tributos
    (_SAIDA, +1, -1, +2, "divergente"),              # ISS e IRRF se anulam: liquido fora e' divergencia
    (_SAIDA, +1, -1, 0, None),                       # ...e liquido igual confere
    (_SAIDA_ISS_NAO_DESCONTA, +1, 0, -1, "divergente"),   # ISS que nao desconta nao da' tolerancia
    (_SAIDA_ISS_NAO_DESCONTA, +1, +1, -1, "arredondamento"),
])
def test_liquido_tolera_so_o_efeito_com_sinal_dos_tributos(saida, iss, irrf, liquido, grau):
    """Gate Sol S4 (PR #97): o liquido aceita exatamente o efeito dos arredondamentos de ISS (se ele desconta o
    liquido), INSS e IRRF, com sinal -- nem a soma dos modulos, nem o ISS que nao desconta."""
    nota = {"valor_centavos": saida["valor"], "iss_centavos": saida["iss"] + iss, "inss_centavos": saida["inss"],
            "irrf_centavos": saida["irrf"] + irrf, "liquido_centavos": saida["liquido"] + liquido}
    difs = {d["campo"]: d["grau"] for d in notas.conferir(saida, nota, None)}
    assert difs.get("liquido") == grau


# --- issue #562: nota divergente do espelho no envio da nota e no a receber -----------------------------------------

def _envio_da(conn, mid):
    return next(e for e in notas_envio.a_enviar(conn)["envios"] if mid in e["medicao_ids"])


def test_nota_de_outra_medicao_marca_a_etapa_de_envio_como_divergente(conn, usuario, integra, _texto):
    """Issue #562: a nota de outra medicao (valor e tributos diferentes) no municipio da saida casa, fecha a medicao e
    a etapa "Envio da nota" traz cada campo divergente com o valor do espelho e o da nota; o a receber diz que vem
    de nota divergente."""
    _, mid, saidas = integra
    cba, vg = saidas
    _texto(_nota_como(cba, 2224))
    notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 2224.pdf")
    outra = {**vg, "valor": vg["valor"] + 3000001, "iss": vg["iss"] + 60001, "inss": vg["inss"] + 3301,
             "irrf": vg["irrf"] + 4501}
    _texto(_nota_como(outra, 2275))
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("outra"), "NFS 2275.pdf")
    # issue #996: valor diferente e' o grupo 3: a nota nao fecha o passo e o "Validar" nao a deixa seguir
    assert r["estado"] == "espelho_enviado"
    assert [(x["numero"], x["grupo"]) for x in notas.a_validar(conn, mid)] == [(2275, 3)]
    # a medicao que fechou antes da #996 (sem a trava) continua mostrando as divergencias no envio e no a receber
    medicoes.mudar_estado(conn, usuario["id"], mid, "nota_emitida", None, "2026-09-01")
    env = _envio_da(conn, mid)
    div = {d["campo"]: (d["espelho"], d["nota"], d["grau"]) for d in env["divergencias"] if d["numero"] == 2275}
    assert div["valor"] == (vg["valor"], outra["valor"], "divergente")
    assert div["iss"] == (vg["iss"], outra["iss"], "divergente")
    assert {"valor", "iss", "inss", "irrf", "liquido"} <= set(div)
    assert not [d for d in env["divergencias"] if d["numero"] == 2224]
    # o a receber que sai da nota divergente (titulos liquidos, centavo impar): so' ele conta; a conforme paga nao
    n2224 = conn.execute("SELECT id FROM notas_fiscais WHERE numero_int=2224").fetchone()[0]
    _titulo(conn, n2224, 11, 276000001, 276000001)
    _titulo(conn, r["nota_id"], 12, 184000001, 0, 0)
    cota = _cota(conn, mid)
    assert (cota["falta_centavos"], cota["falta_divergente_centavos"]) == (184000001, 184000001)
    # a divergente paga, a conforme em aberto: o a receber nao sai de nota divergente
    conn.execute("UPDATE baixas SET valor_baixado_centavos=valor_original_centavos, status_lan=1, data_baixa='2026-09-02' "
                 "WHERE idlan=12"); conn.execute("UPDATE baixas SET valor_baixado_centavos=0, status_lan=0 WHERE idlan=11")
    conn.commit()
    cota = _cota(conn, mid)
    assert (cota["falta_centavos"], cota["falta_divergente_centavos"]) == (276000001, 0)


def test_arredondamento_de_um_centavo_aparece_mas_nao_e_divergente(conn, usuario, integra, _texto):
    _, mid, saidas = integra
    cba, vg = saidas
    _texto(_nota_como(cba, 2224))
    notas.anexar_pdf(conn, usuario, mid, PDF, "NFS 2224.pdf")
    _texto(_nota_como(vg, 3102).replace("Vl. ISSQN: R$" + espelho._fmt(vg["iss"]), "Vl. ISSQN: R$" + espelho._fmt(vg["iss"] + 1)))
    notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("vg"), "NFS 3102.pdf")
    env = _envio_da(conn, mid)
    assert [(d["campo"], d["grau"]) for d in env["divergencias"]] == [("iss", "arredondamento")]
    assert env["acima_da_medicao"] == []
    for idlan, nid in enumerate(r[0] for r in conn.execute("SELECT id FROM notas_fiscais ORDER BY id")):
        _titulo(conn, nid, 20 + idlan, 100001, 0, 0)
    assert _cota(conn, mid)["falta_divergente_centavos"] == 0          # arredondamento nao e' divergencia


def test_nota_maior_que_a_medicao_gera_aviso_na_medicao(conn, usuario, _texto):
    """Issue #562: nota de R$ 846.788,31 numa medicao de R$ 1.480,01 (centavo impar): aviso critico ligado a' medicao."""
    cid = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 098/2025", "objeto": "Obra",
                                    "valor_original_centavos": 10_000_000_00})
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 5, "tipo": "execucao", "competencia": "2026-06"})
    medicoes.definir_valor(conn, 1, mid, "protocolado", 148001, "manual")
    _texto(_fixture("3102-integra-vg.txt"))
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "a.pdf")
    assert [(d["campo"], d["grau"]) for d in r["conferencia"]] == [("valor", "divergente")]
    assert notas.acima_da_medicao(conn, mid) == [{"medicao_id": mid, "nota_id": r["nota_id"], "numero": 3102,
                                                  "alocado_centavos": 84678831, "medicao_centavos": 148001}]
    av = [a for a in notas.avisos(conn, datetime.date(2026, 9, 22)) if a["tipo"] == "nota_acima_da_medicao"]
    assert [(a["medicao_id"], a["mensagem"]) for a in av] == [
        (mid, "nota 3102 de R$ 846.788,31 é maior que a medição (R$ 1.480,01)")]
    assert [a["nivel"] for a in avisos._de_notas(conn, datetime.date(2026, 9, 22))
            if a["tipo"] == "nota_acima_da_medicao"] == ["critico"]
    # nota igual ao valor da medicao nao avisa
    medicoes.definir_valor(conn, 1, mid, "atestado", 84678831, "manual")
    assert notas.acima_da_medicao(conn, mid) == []
    assert not [a for a in notas.avisos(conn, datetime.date(2026, 9, 22)) if a["tipo"] == "nota_acima_da_medicao"]


def test_pdf_da_nota_na_medicao_recebida_liga_so_para_o_administrador(conn, usuario, _texto):
    """Decisao de 17/11/2026 (docs/adr/0006): na medicao recebida, anexar o PDF da nota dava erro para todos. Passa a
    ligar para quem administra, sem mudar o estado nem a data do recebimento, com o vinculo na auditoria; os outros
    perfis continuam recusados, em portugues, e nada fica gravado (nem o documento)."""
    cid = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "IC 098/2025", "objeto": "Obra",
                                    "valor_original_centavos": 10_000_000_00})
    mid = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 5, "tipo": "execucao", "competencia": "2026-06"})
    medicoes.definir_valor(conn, 1, mid, "protocolado", 84678831, "manual")       # centavo impar
    medicoes.registrar_protocolo(conn, 1, mid, "2026-07-10", None, None, "manual")
    medicoes.mudar_estado(conn, 1, mid, "recebida", "paga, conforme o extrato do banco", "2026-09-20", origem="manual")
    _texto(_fixture("3102-integra-vg.txt"))
    with pytest.raises(ValueError, match="só o administrador liga nota"):
        notas.anexar_pdf(conn, {**usuario, "perfil": "engenharia"}, mid, PDF, "a.pdf")
    assert conn.execute("SELECT COUNT(*) FROM medicao_documentos").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM nf_alocacoes").fetchone()[0] == 0
    r = notas.anexar_pdf(conn, {**usuario, "perfil": "admin"}, mid, PDF, "a.pdf")
    assert r["estado"] == "recebida" and r["conferencia"] == []
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["recebida_em"]) == ("recebida", "2026-09-20")
    assert [(n["numero"], n["regra"], n["origem"]) for n in m["notas"]] == [("3102", "pdf", "manual")]
    ev = conn.execute("SELECT usuario_id, depois FROM audit_log WHERE acao='nf.alocar'").fetchall()
    assert [(e["usuario_id"], json.loads(e["depois"])["estado_medicao"]) for e in ev] == [(1, "recebida")]
    assert auditoria.verificar_cadeia(conn)


def _desconsiderar(conn, nf):
    from app import correcao_medicoes
    correcao_medicoes.executar(conn, 1, [{"operacao": "desconsiderar_nf", "nf": nf, "motivo": "cancelada na prefeitura",
                                          "fonte": "comprovante da prefeitura"}], ensaio=False)


def test_nota_desconsiderada_nao_gera_pendencia_nem_aviso(conn, integra):
    """Issue #638: a correcao e' silenciosa. A nota do RM ativa, sem medicao e com titulo aberto, depois de
    desconsiderada, nao acrescenta aviso (os de notas e a lista geral) nem pendencia na medicao da obra."""
    cid, mid, saidas = integra
    hoje = datetime.date(2026, 9, 22)
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, codtmv) "
                       "VALUES (1, 7102, '7102', 7102, '2026-07-15', ?, '2.2.01')", (saidas[1]["valor"],)).lastrowid
    _titulo(conn, nid, 71021, saidas[1]["valor"] - 7_001, 0, status=0)

    def retrato():
        d = medicoes.detalhe(conn, mid)
        return (notas.avisos(conn, hoje), avisos.listar(conn, hoje), avisos.listar(conn, hoje, "diretoria"),
                d["estado"], d["notas"], d["notas_faltam"], notas.do_contrato(conn, cid))
    antes = retrato()
    _desconsiderar(conn, 7102)
    assert retrato() == antes
    assert conn.execute("SELECT COUNT(*) FROM nf_alocacoes").fetchone()[0] == 0


def test_tela_de_vincular_nota_recusa_a_nota_desconsiderada(conn, usuario, integra, _texto):
    """Issue #638: o PDF (lido ou digitado) da nota desconsiderada nao a liga a' medicao nem cria uma nota nova no
    lugar dela; a recusa e' em portugues e nao fala da correcao."""
    _, mid, saidas = integra
    vg = saidas[1]
    conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, codtmv) "
                 "VALUES (1, 7102, '3102', 3102, '2026-07-15', ?, '2.2.01')", (vg["valor"],))
    conn.commit()
    _desconsiderar(conn, 3102)
    _texto("")
    r = notas.anexar_pdf(conn, usuario, mid, PDF, "sem-texto.pdf")
    with pytest.raises(ValueError, match="Nota fiscal 3102 está cancelada"):
        notas.registrar_manual(conn, usuario, mid, r["documento_id"], 3102, "2026-07-15", vg["valor"])
    _texto(_nota_como(vg, 3102))
    with pytest.raises(ValueError, match="Nota fiscal 3102 está cancelada"):
        notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("a nota"), "a.pdf")
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM nf_alocacoes").fetchone()[0] == 0
    assert medicoes.detalhe(conn, mid)["notas"] == []


def test_notas_reler_cria_a_nota_do_anexo_que_o_leitor_nao_lia(conn, usuario, integra, _texto, capsys):
    """O PDF anexado quando o leitor ainda nao reconhecia o leiaute: `notas reler` (com ensaio antes) faz o mesmo que
    arrastar o PDF de novo, com `nota.releitura` na auditoria. O que continua sem leitura e o documento que ja' tem
    nota digitada a mao ficam como estao."""
    from app import cli
    _, mid, saidas = integra
    vg = next(s for s in saidas if s["municipio"] == "Várzea Grande")
    _texto("leiaute que o leitor ainda nao conhece")
    falho = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota de VG"), "NFS VG.pdf")
    assert falho["nota_id"] is None and falho["leitura"]["motivo"] == "leiaute-desconhecido"
    a_mao = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota digitada"), "NFS digitada.pdf")
    notas.registrar_manual(conn, usuario, mid, a_mao["documento_id"], 77, "2026-07-10", 12345)

    def estado():
        return (conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0],
                conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0],
                conn.execute("SELECT leitura FROM medicao_documentos WHERE id=?", (falho["documento_id"],)).fetchone()[0])
    antes = estado()

    # o leitor continua sem ler: nada muda, e o motivo aparece
    assert cli.main(["notas", "reler", "--usuario", "u@l.com"]) == 0
    saida = capsys.readouterr().out
    assert "anexos de nota com leitura falha: 2; lidos agora: 0" in saida
    assert "continua sem leitura (leiaute-desconhecido" in saida and "já tem nota informada à mão" in saida
    assert estado() == antes

    _texto(_nota_como(vg, 3102))      # o leitor passou a ler
    assert cli.main(["notas", "reler", "--usuario", "ninguem@l.com", "--ensaio"]) == 1
    capsys.readouterr()
    assert cli.main(["notas", "reler", "--usuario", "u@l.com", "--ensaio"]) == 0
    saida = capsys.readouterr().out
    assert "ENSAIO (nada foi gravado)" in saida and "lidos agora: 1" in saida
    assert (f"documento {falho['documento_id']} (medição {mid}, NFS VG.pdf): nota 3102 de 2026-07-15, "
            "R$ 2.000.000,02, tomador é o órgão do contrato; a nota nasce e é ligada à medição") in saida
    assert estado() == antes

    assert cli.main(["notas", "reler", "--usuario", "u@l.com"]) == 0
    saida = capsys.readouterr().out
    assert "APLICADO" in saida and "lidos agora: 1" in saida and "ligada à medição" in saida
    nf = conn.execute("SELECT * FROM notas_fiscais WHERE numero_int=3102").fetchone()
    assert (nf["origem"], nf["valor_centavos"], nf["documento_id"], nf["leitura"]) == (
        "pdf", vg["valor"], falho["documento_id"], "cuiaba")
    assert conn.execute("SELECT medicao_id FROM nf_alocacoes WHERE nota_id=? AND desfeita_em IS NULL",
                        (nf["id"],)).fetchone()[0] == mid
    assert json.loads(estado()[2])["ok"] is True
    aud = conn.execute("SELECT usuario_id, depois FROM audit_log WHERE acao='nota.releitura'").fetchall()
    assert len(aud) == 1 and aud[0]["usuario_id"] == 1
    assert json.loads(aud[0]["depois"]) == {"documento_id": falho["documento_id"], "leiaute": "cuiaba", "numero": 3102,
                                            "valor_centavos": vg["valor"], "nota_id": nf["id"]}

    # rodar de novo nao acha mais o que reler (so' o documento da nota digitada, que fica como esta')
    depois = estado()
    assert cli.main(["notas", "reler", "--usuario", "u@l.com"]) == 0
    assert "anexos de nota com leitura falha: 1; lidos agora: 0" in capsys.readouterr().out
    assert estado() == depois


# ------------------------------------------------------------------ issue #1072: uma area de envio para o par

@pytest.fixture
def par_integra(conn, usuario, integra):
    """O par execucao + reajuste da 12a medicao da Obra Consorcio: o reajuste entra no MESMO espelho vigente com uma
    saida da empresa propria em Varzea Grande (a regra do exemplo nao tem entrada de reajuste). Devolve (execucao_id,
    reajuste_id, saidas da execucao, saidas do reajuste)."""
    cid, exe, s_exe = integra
    conn.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (?, 12, 'reajuste', '2026-06', 'espelho_enviado')", (cid,))
    reaj = conn.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    esp = notas._espelho_vigente(conn, exe)
    base = s_exe[1]
    valor = 4000003
    ret = round(base["iss"] * valor / base["valor"]) + round(base["inss"] * valor / base["valor"]) \
        + round(base["irrf"] * valor / base["valor"])
    s_reaj = {**base, "chave": "reajuste-vg", "natureza": "reajuste", "rotulo": "Reajuste", "valor": valor,
              "iss": round(base["iss"] * valor / base["valor"]), "inss": round(base["inss"] * valor / base["valor"]),
              "irrf": round(base["irrf"] * valor / base["valor"])}
    s_reaj["liquido"] = valor - ret
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(esp["saidas"] + [s_reaj]), esp["id"]))
    conn.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id) VALUES (?,?)", (esp["id"], reaj))
    conn.commit()
    return exe, reaj, s_exe, [s_reaj]


def test_nota_do_reajuste_solta_na_execucao_vai_para_o_reajuste(conn, usuario, par_integra, _texto):
    exe, reaj, s_exe, s_reaj = par_integra
    assert s_reaj, "o espelho do exemplo tem saida da empresa propria no reajuste"
    _texto(_nota_como(s_exe[0], 4101))
    a = notas.anexar_no_par(conn, usuario, exe, PDF, "exe.pdf")
    assert a["medicao_id"] == exe and a["conferencia"] == []
    # a nota do reajuste (valor exato da saida do reajuste), solta na area da execucao
    _texto(_nota_como(s_reaj[0], 4102))
    b = notas.anexar_no_par(conn, usuario, exe, _pdf_com_texto("reaj"), "reaj.pdf")
    assert b["medicao_id"] == reaj and b["conferencia"] == []
    assert {e["nota_id"] for e in notas.esperadas(conn, reaj)} == {b["nota_id"]}
    assert b["nota_id"] not in {e["nota_id"] for e in notas.esperadas(conn, exe)}
    doc = conn.execute("SELECT medicao_id FROM medicao_documentos WHERE id=?", (b["documento_id"],)).fetchone()
    assert doc["medicao_id"] == reaj
    # e a da execucao, solta na area do reajuste, vai para a execucao
    _texto(_nota_como(s_exe[1], 4103))
    c = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto("exe2"), "exe2.pdf")
    assert c["medicao_id"] == exe


def test_nota_ja_vinculada_no_par_fica_onde_esta(conn, usuario, par_integra, _texto):
    exe, reaj, _, s_reaj = par_integra
    _texto(_nota_como(s_reaj[0], 4201))
    a = notas.anexar_no_par(conn, usuario, exe, PDF, "reaj.pdf")
    b = notas.anexar_no_par(conn, usuario, exe, PDF, "reaj (1).pdf")
    assert a["medicao_id"] == b["medicao_id"] == reaj and b["repetido"]


def test_sem_valor_exato_decide_a_natureza_lida(conn, usuario, par_integra, _texto):
    exe, reaj, _, s_reaj = par_integra
    texto = _nota_como(s_reaj[0], 4301).replace("R$" + espelho._fmt(s_reaj[0]["valor"]),
                                                "R$" + espelho._fmt(s_reaj[0]["valor"] + 500))
    lida = notas.leitura_nfse.ler(texto)
    assert lida["ok"]
    assert notas.destino_no_par(conn, exe, {**lida, "natureza": "reajuste"}) == reaj
    assert notas.destino_no_par(conn, exe, {**lida, "natureza": "medicao"}) == exe
    assert notas.destino_no_par(conn, reaj, {**lida, "natureza": None}) == reaj      # sem indicio: onde foi solta


def test_nota_de_consorciada_vai_para_a_metade_com_a_saida_dela(conn, usuario, par_integra, _texto):
    """Segunda revisao: a consorciada nao ocupa saida da Lotufo; vale a saida DELA de valor exato no espelho da metade,
    mesmo com a descricao sem "REAJUSTE" (a leitura diz "medicao")."""
    exe, reaj, _, _ = par_integra
    esp = notas._espelho_vigente(conn, reaj)
    s_beta = {**next(s for s in esp["saidas"] if s["emissor"] != "lotufo"), "chave": "reajuste-beta",
              "natureza": "reajuste", "valor": 777777}
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(esp["saidas"] + [s_beta]), esp["id"]))
    conn.commit()
    cnpj = conn.execute("SELECT cnpj FROM entidades WHERE chave=?", (s_beta["emissor"],)).fetchone()[0]
    lida = {"ok": True, "numero": 9001, "valor_centavos": 777777, "prestador_cnpj": cnpj, "natureza": "medicao"}
    assert notas.destino_no_par(conn, exe, lida) == reaj
    assert notas.destino_no_par(conn, exe, {**lida, "valor_centavos": 1}) == exe


def test_nota_digitada_do_reajuste_vai_para_o_reajuste(conn, usuario, par_integra, _texto):
    exe, reaj, _, s_reaj = par_integra
    _texto("")
    r = notas.anexar_no_par(conn, usuario, exe, PDF, "sem-texto.pdf")
    assert r["medicao_id"] == exe and r["nota_id"] is None
    m = notas.registrar_manual(conn, usuario, exe, r["documento_id"], 4401, "2026-07-10", s_reaj[0]["valor"])
    assert m["medicao_id"] == reaj
    assert {e["nota_id"] for e in notas.esperadas(conn, reaj)} == {m["nota_id"]}
    assert conn.execute("SELECT medicao_id FROM medicao_documentos WHERE id=?", (r["documento_id"],)).fetchone()[0] == reaj


def _no_orgao(conn, usuario, mid, pdf, nome):
    """O PDF solto em "Anexar o que o órgão mandou" da medicao."""
    arq = UploadFile(io.BytesIO(pdf), filename=nome, headers=Headers({"content-type": "application/pdf"}))
    return api_espelhos.anexar_documento(mid, arq, "evidencia_orgao", usuario, conn)


def _documentos(conn, *mids):
    return {(r["medicao_id"], r["tipo_doc"]) for mid in mids for r in conn.execute(
        "SELECT medicao_id, tipo_doc FROM medicao_documentos WHERE medicao_id=? AND tipo_doc IN ('nfs','evidencia_orgao')", (mid,))}


@pytest.mark.parametrize("ja_no_orgao", [False, True])
def test_no_par_o_documento_do_orgao_solto_em_notas_tem_volta(conn, usuario, par_integra, _texto, ja_no_orgao):
    """No par ha' uma area so' de soltar nota, que grava numa metade; "Anexar o que o órgão mandou" grava na outra. O
    boletim solto em Notas por engano sai de la' ao ser solto no lugar certo, com a troca no historico."""
    exe, reaj, _, _ = par_integra
    boletim = _pdf_com_texto("boletim")
    _texto("BOLETIM DE MEDICAO")
    if ja_no_orgao:
        _no_orgao(conn, usuario, exe, boletim, "boletim.pdf")
    r = notas.anexar_no_par(conn, usuario, reaj, boletim, "boletim.pdf")
    assert r["medicao_id"] == reaj and len(notas.documentos_sem_nota(conn, reaj)) == 1
    assert _no_orgao(conn, usuario, exe, boletim, "boletim.pdf")["repetido"] is False
    assert notas.documentos_sem_nota(conn, reaj) == [] and notas.documentos_sem_nota(conn, exe) == []
    assert (exe, "evidencia_orgao") in _documentos(conn, exe, reaj) and "nfs" not in {t for _, t in _documentos(conn, exe, reaj)}
    assert conn.execute("SELECT 1 FROM audit_log WHERE acao='medicao.documento' AND entidade_id=? AND "
                        "json_extract(antes,'$.tipo_doc')='nfs' AND json_extract(depois,'$.tipo_doc')='evidencia_orgao'",
                        (str(reaj),)).fetchone()
    assert _no_orgao(conn, usuario, exe, boletim, "boletim.pdf")["repetido"] is True


def test_no_par_o_mesmo_pdf_nas_duas_metades_aceita_os_dados_digitados(conn, usuario, par_integra, _texto):
    """O PDF da nota da execucao entrou antes como documento do orgao (na execucao) e depois em Notas (no reajuste), sem
    leitura: digitados os dados, a nota fica na execucao, com o PDF dela, e nada sobra pedindo dados no reajuste."""
    exe, reaj, s_exe, _ = par_integra
    pdf = _pdf_com_texto("nota 4101")
    na_exe = _no_orgao(conn, usuario, exe, pdf, "recebido.pdf")["documento_id"]
    _texto("leiaute novo")
    r = notas.anexar_no_par(conn, usuario, reaj, pdf, "NFS 4101.pdf")
    m = notas.registrar_manual(conn, usuario, r["medicao_id"], r["documento_id"], 4101, "2026-07-10", s_exe[0]["valor"])
    assert m["medicao_id"] == exe
    assert [(d["id"], d["nome"], d["numero_nf"]) for d in protocolo._docs_nota(conn, [exe, reaj])] == [(na_exe, "NFS 4101.pdf", "4101")]
    assert notas.documentos_sem_nota(conn, reaj) == [] and _documentos(conn, reaj) == {(reaj, "evidencia_orgao")}
    assert conn.execute("SELECT documento_id FROM notas_fiscais WHERE id=?", (m["nota_id"],)).fetchone()[0] == na_exe


def test_no_par_o_pdf_que_ja_e_outra_nota_na_outra_metade_e_recusado_com_o_motivo(conn, usuario, par_integra, _texto):
    exe, reaj, s_exe, _ = par_integra
    pdf = _pdf_com_texto("nota 4101")
    _texto(_nota_como(s_exe[0], 4101))
    notas.anexar_pdf(conn, usuario, exe, pdf, "NFS 4101.pdf")
    _texto("leiaute novo")
    r = notas.anexar_pdf(conn, usuario, reaj, pdf, "NFS 4101.pdf")
    with pytest.raises(ValueError, match="Este PDF já está na 12ª Medição como a nota 4101"):
        notas.registrar_manual(conn, usuario, reaj, r["documento_id"], 4105, "2026-07-10", s_exe[1]["valor"])
    assert [d["numero_nf"] for d in protocolo._docs_nota(conn, [exe, reaj])] == ["4101"]
    # a saida que a recusa diz: a copia deixa de pedir dados, e a nota da execucao nao muda
    assert _no_orgao(conn, usuario, exe, pdf, "NFS 4101.pdf")["repetido"] is False
    assert notas.documentos_sem_nota(conn, reaj) == []
    assert [d["numero_nf"] for d in protocolo._docs_nota(conn, [exe, reaj])] == ["4101"]


def test_no_par_a_nota_digitada_que_o_rm_ja_ligou_fica_na_metade_dela(conn, usuario, par_integra, _texto):
    """Como a nota lida (`destino_no_par`): o PDF solto na area do reajuste vai para a execucao, onde o RM ligou a nota."""
    exe, reaj, s_exe, _ = par_integra
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, codtmv) "
                       "VALUES (1, 77, '000004101', 4101, '2026-07-10', ?, 'ativa', '2.2.01')", (s_exe[0]["valor"],)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, 1, nid, exe, "detectado", 1.0, "saida_espelho")
    _texto("leiaute novo")
    r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto("nota da execucao"), "NFS 4101.pdf")
    assert r["medicao_id"] == reaj
    m = notas.registrar_manual(conn, usuario, reaj, r["documento_id"], 4101, "2026-07-10", s_exe[0]["valor"])
    assert (m["medicao_id"], m["nota_id"], m["conferencia"]) == (exe, nid, [])
    assert [d["medicao_id"] for d in protocolo._docs_nota(conn, [exe, reaj])] == [exe]


@pytest.mark.parametrize("no_rm", [False, True])
def test_no_par_o_numero_da_nota_da_outra_metade_com_outro_valor_e_recusado(conn, usuario, par_integra, _texto, no_rm):
    """Digitar no PDF do reajuste o numero da nota da medicao, com o valor do reajuste, e' engano: a recusa nao muda nada, e a
    pessoa digita o numero certo em seguida."""
    exe, reaj, s_exe, s_reaj = par_integra
    med, rea = s_exe[0]["valor"], s_reaj[0]["valor"]
    if no_rm:
        nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, codtmv) "
                           "VALUES (1, 77, '000004101', 4101, '2026-07-10', ?, 'ativa', '2.2.01')", (med,)).lastrowid
        conn.commit()
        sincronizacao_rm.alocar(conn, 1, nid, exe, "detectado", 1.0, "saida_espelho")
    _texto("leiaute novo")

    def soltar(k):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {k}"), f"NFS {k}.pdf")
        return r["medicao_id"], r["documento_id"]
    assert notas.registrar_manual(conn, usuario, *soltar(4101), 4101, "2026-07-10", med)["medicao_id"] == exe

    def retrato():
        return ([dict(r) for r in conn.execute("SELECT * FROM notas_fiscais ORDER BY id")],
                [dict(r) for r in conn.execute("SELECT * FROM medicao_documentos WHERE medicao_id IN (?,?) ORDER BY id", (exe, reaj))])
    onde, doc = soltar(4102)
    antes = retrato()
    with pytest.raises(ValueError, match="A nota 4101 já está vinculada a outra medição"):
        notas.registrar_manual(conn, usuario, onde, doc, 4101, "2026-07-10", rea)      # a mesma data, como e' comum no par
    assert retrato() == antes
    assert notas.registrar_manual(conn, usuario, onde, doc, 4102, "2026-07-10", rea)["medicao_id"] == reaj
    assert [(d["medicao_id"], d["numero_nf"]) for d in protocolo._docs_nota(conn, [exe, reaj])] == [(exe, "4101"), (reaj, "4102")]


def _lancada_no_rm(conn, mid, numero, idmov, valor):
    """A nota da empresa que o RM ja' lancou e ligou a' medicao, sem PDF."""
    nid = conn.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, codtmv) "
                       "VALUES (1, ?, ?, ?, '2026-07-15', ?, 'ativa', '2.2.01')", (idmov, f"{numero:09d}", numero, valor)).lastrowid
    conn.commit()
    sincronizacao_rm.alocar(conn, 1, nid, mid, "detectado", 1.0, "saida_espelho")
    return nid


def _solta(conn, usuario, mid, numero):
    return notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")["documento_id"]


def _digita(conn, usuario, mid, doc, numero, valor):
    return notas.registrar_manual(conn, usuario, mid, doc, numero, "2026-07-15", valor)


def _retrato(conn):
    return [[dict(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY id")] for t in ("notas_fiscais", "nf_alocacoes", "medicao_documentos")]


def _pedem_dados(conn, mid):
    return [d["nome"] for d in notas.documentos_sem_nota(conn, mid)]


def _com_o_pdf_certo(conn, mid):
    """{numero: PDF} das notas da medicao que conferem com o espelho."""
    nome = {r["id"]: r["nome"] for r in conn.execute("SELECT id, nome FROM medicao_documentos")}
    return {int(n["numero"]): nome.get(n["documento_id"]) for n in sincronizacao_rm.notas_da_medicao(conn, mid)
            if not notas.divergente(notas.conferencias_atuais(conn, mid).get(n["nota_id"], []))}


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
@pytest.mark.parametrize("como", ["digitada", "lida"])
def test_numero_de_outra_nota_da_medicao_com_outro_valor_e_recusado_e_nada_muda(conn, usuario, integra, _texto, como, no_rm):
    """A medicao espera duas notas, e no PDF da segunda a pessoa digita o numero da primeira, que esta' certa. Aceito, o
    numero trocava os dados da primeira, a segunda ficava sem PDF, e a tela nao dava onde acertar."""
    _, mid, (a, b) = integra
    if no_rm:
        _lancada_no_rm(conn, mid, 4101, 71, a["valor"]); _lancada_no_rm(conn, mid, 4102, 72, b["valor"])
    _texto(_nota_como(a, 4101) if como == "lida" else "leiaute novo")
    primeira = _solta(conn, usuario, mid, 4101)
    if como == "digitada":
        _digita(conn, usuario, mid, primeira, 4101, a["valor"])
    _texto("leiaute novo")
    segunda = _solta(conn, usuario, mid, 4102)
    antes = _retrato(conn)
    with pytest.raises(ValueError, match=r"A nota 4101 já está nesta medição com o PDF NFS 4101\.pdf, de R\$ 3\.000\.000,02: confira o número"):
        _digita(conn, usuario, mid, segunda, 4101, b["valor"])
    assert _retrato(conn) == antes and _pedem_dados(conn, mid) == ["NFS 4102.pdf"]
    assert _digita(conn, usuario, mid, segunda, 4102, b["valor"])["conferencia"] == []
    assert _com_o_pdf_certo(conn, mid) == {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"} and _pedem_dados(conn, mid) == []


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
@pytest.mark.parametrize("ordem", [(4101, 4102), (4102, 4101)], ids=["a certa antes", "a errada antes"])
def test_pdf_digitado_com_o_numero_de_outra_nota_de_mesmo_valor_volta_a_pedir_os_dados(conn, usuario, integra, _texto, ordem, no_rm):
    """Com o valor igual, o numero errado passa por segunda via: o PDF que ficou sem nota volta a' lista do passo Notas, e a
    pessoa acerta tudo pela propria lista."""
    _, mid, (a, b) = integra
    esp = notas._espelho_vigente(conn, mid)
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(
        [{**s, "valor": a["valor"]} if s["chave"] == b["chave"] else s for s in esp["saidas"]]), esp["id"]))
    conn.commit()
    if no_rm:
        _lancada_no_rm(conn, mid, 4101, 71, a["valor"]); _lancada_no_rm(conn, mid, 4102, 72, a["valor"])
    _texto("leiaute novo")
    docs = {f"NFS {n}.pdf": (_solta(conn, usuario, mid, n), n) for n in ordem}
    for doc, _ in docs.values():
        _digita(conn, usuario, mid, doc, 4101, a["valor"])                       # num deles, o engano
    for _ in range(2):
        (pede,) = notas.documentos_sem_nota(conn, mid)
        assert pede["numero"] == "4101"                                          # a tela diz com que numero ele foi informado
        _digita(conn, usuario, mid, *docs[pede["nome"]], a["valor"])
        if not _pedem_dados(conn, mid):
            break
    assert _com_o_pdf_certo(conn, mid) == {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"} and _pedem_dados(conn, mid) == []


def test_numero_errado_digitado_antes_do_pdf_certo_nao_segura_a_nota(conn, usuario, integra, _texto):
    """As duas notas ja' estao no RM, e o primeiro PDF que a pessoa digita e' o da segunda, com o numero da primeira. O PDF
    certo da primeira, com o valor do RM, toma o lugar, e o outro volta a pedir os dados e sai do envio ate' te-los."""
    _, mid, (a, b) = integra
    _lancada_no_rm(conn, mid, 4101, 71, a["valor"]); _lancada_no_rm(conn, mid, 4102, 72, b["valor"])
    _texto("leiaute novo")
    segunda = _solta(conn, usuario, mid, 4102)
    _digita(conn, usuario, mid, segunda, 4101, b["valor"])
    primeira = _solta(conn, usuario, mid, 4101)
    assert _digita(conn, usuario, mid, primeira, 4101, a["valor"])["conferencia"] == []
    assert _pedem_dados(conn, mid) == ["NFS 4102.pdf"]
    assert [d["nome"] for d in protocolo._docs_nota(conn, [mid])] == ["NFS 4101.pdf"]
    _digita(conn, usuario, mid, segunda, 4102, b["valor"])
    assert _com_o_pdf_certo(conn, mid) == {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"} and _pedem_dados(conn, mid) == []


def _notas_ativas(conn):
    return conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE situacao='ativa'").fetchone()[0]


def test_primeiro_pdf_digitado_com_o_numero_da_outra_nota_se_acerta_antes_do_rm(conn, usuario, integra, _texto):
    """O erro foi no primeiro PDF, e o RM ainda nao trouxe nenhuma das duas: nao ha' como saber qual dos numeros e' o errado. A
    recusa diz a saida: solto de novo, aquele PDF pede os dados, e a nota dele muda de numero em vez de ficar em dobro."""
    _, mid, (a, b) = integra
    _texto("leiaute novo")
    segunda = _solta(conn, usuario, mid, 4102)
    _digita(conn, usuario, mid, segunda, 4101, b["valor"])
    primeira = _solta(conn, usuario, mid, 4101)
    with pytest.raises(ValueError, match=r"com o PDF NFS 4102\.pdf, de R\$ 2\.000\.000,02: confira o número e o valor\. Se o errado é o daquele "
                                         "PDF, solte-o de novo no passo Notas e informe os dados dele"):
        _digita(conn, usuario, mid, primeira, 4101, a["valor"])
    r = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 4102"), "NFS 4102.pdf")
    assert r["repetido"] and r["digitar_de_novo"]                                # a tela abre o formulario
    assert _digita(conn, usuario, mid, segunda, 4102, b["valor"])["conferencia"] == []
    antes, depois = map(json.loads, conn.execute("SELECT antes, depois FROM audit_log WHERE acao='nota.manual' ORDER BY id DESC").fetchone())
    assert (antes["numero"], depois["numero"], antes["nota_id"] == depois["nota_id"]) == (4101, 4102, True)
    assert _pedem_dados(conn, mid) == ["NFS 4101.pdf"]
    assert _digita(conn, usuario, mid, primeira, 4101, a["valor"])["conferencia"] == []
    assert _com_o_pdf_certo(conn, mid) == {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"} and _pedem_dados(conn, mid) == []
    assert _notas_ativas(conn) == 2 and auditoria.verificar_cadeia(conn)
    assert not notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 4102"), "NFS 4102.pdf")["digitar_de_novo"]


def test_no_par_o_primeiro_pdf_digitado_com_o_numero_da_nota_da_outra_metade_se_acerta(conn, usuario, par_integra, _texto):
    """O PDF da medicao, com o numero da nota do reajuste, foi para a medicao pelo valor, e o do reajuste ficou sem numero possivel."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["digitar_de_novo"], r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(4101)[1:], 4103, s_exe[0]["valor"])["medicao_id"] == exe
    _, onde, doc = soltar(4103)
    with pytest.raises(ValueError, match=r"A nota 4103 já está vinculada a outra medição \(12ª Medição, com o PDF NFS 4101\.pdf, de R\$ "
                                         r"3\.000\.000,02\): confira o número e o valor\. Se o errado é o daquele PDF, solte-o de novo no passo Notas"):
        _digita(conn, usuario, onde, doc, 4103, s_reaj["valor"])
    de_novo, la, primeira = soltar(4101)
    assert de_novo and la == exe
    assert _digita(conn, usuario, la, primeira, 4101, s_exe[0]["valor"])["medicao_id"] == exe
    assert _digita(conn, usuario, onde, doc, 4103, s_reaj["valor"])["medicao_id"] == reaj
    assert (_com_o_pdf_certo(conn, exe), _com_o_pdf_certo(conn, reaj)) == ({4101: "NFS 4101.pdf"}, {4103: "NFS 4103.pdf"})
    assert _pedem_dados(conn, exe) == _pedem_dados(conn, reaj) == [] and _notas_ativas(conn) == 2


@pytest.mark.parametrize("no_par", [False, True], ids=["na mesma medicao", "nas duas metades do par"])
def test_numeros_trocados_entre_dois_pdfs_se_acertam_antes_do_rm(conn, usuario, par_integra, _texto, no_par):
    """Cada PDF levou o numero do outro. Corrigido um, o outro tem o numero que ele deixa: cada recusa mandava acertar primeiro o
    outro. Ao corrigir um PDF ja' digitado, os dois trocam de numero, e a resposta diz qual foi o outro."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    um, outro = 4101, 4103 if no_par else 4102
    valor = {4101: s_exe[0]["valor"], 4102: s_exe[1]["valor"], 4103: s_reaj["valor"]}
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(um), outro, valor[um])["trocou"] is None
    _digita(conn, usuario, *soltar(outro), um, valor[outro])
    r = _digita(conn, usuario, *soltar(um), um, valor[um])
    assert r["trocou"] == {"nome": f"NFS {outro}.pdf", "numero": outro}
    certas = {**_com_o_pdf_certo(conn, exe), **_com_o_pdf_certo(conn, reaj)}
    assert certas == {um: f"NFS {um}.pdf", outro: f"NFS {outro}.pdf"} and _notas_ativas(conn) == 2
    assert {d["nome"]: d["numero_nf"] for d in protocolo._docs_nota(conn, [exe, reaj])} == {f"NFS {n}.pdf": str(n) for n in (um, outro)}
    assert auditoria.verificar_cadeia(conn)


def test_depois_de_ir_ao_orgao_os_dois_pdfs_da_mesma_medicao_ainda_trocam_de_numero_e_os_do_par_nao(conn, usuario, par_integra, _texto):
    """Na mesma medicao a troca nao muda o que foi ao orgao: as mesmas notas e a mesma soma. No par ela mudaria a nota de medicao, e a
    recusa diz quem a tira de la', em vez de mandar soltar de novo um PDF que tambem seria recusado."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    valor = {4101: s_exe[0]["valor"], 4102: s_exe[1]["valor"], 4103: s_reaj["valor"]}
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["medicao_id"], r["documento_id"]
    for pdf, numero in ((4101, 4102), (4102, 4103), (4103, 4101)):
        _digita(conn, usuario, *soltar(pdf), numero, valor[pdf])
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id IN (?,?)", (exe, reaj)); conn.commit()
    assert _digita(conn, usuario, *soltar(4102), 4102, valor[4102])["trocou"] == {"nome": "NFS 4101.pdf", "numero": 4103}
    antes = _retrato(conn)
    with pytest.raises(ValueError, match=r"A nota 4103 já está vinculada a outra medição \(12ª Medição, com o PDF NFS 4101\.pdf, de R\$ "
                                         r"3\.000\.000,02\): confira o número e o valor\. Ela já foi ao órgão: quem a tira de lá é a correção de "
                                         "cadastro do dono$"):
        _digita(conn, usuario, *soltar(4103), 4103, valor[4103])
    assert _retrato(conn) == antes


def test_numeros_errados_em_cadeia_se_acertam_um_de_cada_vez(conn, usuario, par_integra, _texto):
    """O PDF da 4102 levou o numero da 4101, e o do reajuste, o da 4102. A recusa da 4101 diz qual PDF acertar; corrigido, ele toma o
    numero do terceiro, que fica com o que sobrou, e a recusa seguinte diz qual e'."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    valor = {4101: s_exe[0]["valor"], 4102: s_exe[1]["valor"], 4103: s_reaj["valor"]}
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        assert not r["repetido"] or r["digitar_de_novo"]
        return r["medicao_id"], r["documento_id"]
    _digita(conn, usuario, *soltar(4102), 4101, valor[4102])
    _digita(conn, usuario, *soltar(4103), 4102, valor[4103])
    for outro, trocou in ((4102, {"nome": "NFS 4103.pdf", "numero": 4101}), (4103, None)):
        with pytest.raises(ValueError, match=rf"com o PDF NFS {outro}\.pdf, de R\$ .*Se o errado é o daquele PDF, solte-o de novo"):
            _digita(conn, usuario, *soltar(4101), 4101, valor[4101])
        assert _digita(conn, usuario, *soltar(outro), outro, valor[outro])["trocou"] == trocou
    _digita(conn, usuario, *soltar(4101), 4101, valor[4101])
    assert (_com_o_pdf_certo(conn, exe), _com_o_pdf_certo(conn, reaj)) == (
        {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"}, {4103: "NFS 4103.pdf"})
    assert _pedem_dados(conn, exe) == _pedem_dados(conn, reaj) == [] and _notas_ativas(conn) == 3


@pytest.mark.parametrize("quando", ["na hora", "depois das outras"])
def test_no_par_o_pdf_digitado_com_todos_os_dados_da_nota_da_outra_metade_se_acerta(conn, usuario, par_integra, _texto, quando):
    """No PDF do reajuste a pessoa digitou numero, data e valor da nota da medicao, e ele foi para a medicao. Informados os dados
    certos, ele vai para o reajuste com a nota dele, e nada fica na medicao. Com a medicao ja' completa, ele continua a pedir os
    dados: a nota que falta e' a da outra metade."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    valor = {4101: s_exe[0]["valor"], 4102: s_exe[1]["valor"], 4103: s_reaj["valor"]}
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        assert not r["repetido"] or r["digitar_de_novo"] or r["pode_corrigir"]
        return r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(4103), 4101, valor[4101])["medicao_id"] == exe
    outras = [4101, 4102] if quando == "depois das outras" else []
    for numero in outras:
        _digita(conn, usuario, *soltar(numero), numero, valor[numero])
    if outras:
        assert notas.faltam(conn, exe) == 0 and _pedem_dados(conn, exe) == ["NFS 4103.pdf"]
    assert _digita(conn, usuario, *soltar(4103), 4103, valor[4103])["medicao_id"] == reaj
    for numero in {4101, 4102} - set(outras):
        _digita(conn, usuario, *soltar(numero), numero, valor[numero])
    assert (_com_o_pdf_certo(conn, exe), _com_o_pdf_certo(conn, reaj)) == (
        {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"}, {4103: "NFS 4103.pdf"})
    assert _pedem_dados(conn, exe) == _pedem_dados(conn, reaj) == [] and _notas_ativas(conn) == 3 and auditoria.verificar_cadeia(conn)


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
@pytest.mark.parametrize("como", ["lida", "digitada"])
def test_no_par_acertado_o_valor_errado_a_nota_que_perdeu_a_vaga_volta_para_a_metade_dela(conn, usuario, par_integra, _texto, como, no_rm):
    """A 4101 foi digitada com o valor da nota do reajuste e ocupou a vaga dela; a 4103, sem lugar no reajuste, ficou na medicao, onde
    travava. Acertado o valor da 4101, as duas ficam cada uma na sua metade, sem ninguem soltar a 4103 de novo."""
    exe, reaj, s_exe, (s_reaj,) = par_integra

    def soltar(numero, lida=None):
        _texto(_nota_como(lida, numero) if lida else "leiaute novo")
        r = notas.anexar_no_par(conn, usuario, exe if numero == 4103 else reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(4101), 4101, s_reaj["valor"])["medicao_id"] == reaj
    if como == "lida":
        assert soltar(4103, s_reaj)[0] == exe
    else:
        assert _digita(conn, usuario, *soltar(4103), 4103, s_reaj["valor"])["medicao_id"] == exe
    if no_rm:
        conn.execute("UPDATE notas_fiscais SET idmov=73, codtmv='2.2.01', confirmacao='confirmada' WHERE numero_int=4103"); conn.commit()
    assert [x["grupo"] for x in notas.a_validar(conn, exe)] == [3]
    assert _digita(conn, usuario, *soltar(4101), 4101, s_exe[0]["valor"])["medicao_id"] == exe
    assert (_com_o_pdf_certo(conn, exe), _com_o_pdf_certo(conn, reaj)) == ({4101: "NFS 4101.pdf"}, {4103: "NFS 4103.pdf"})
    assert notas.a_validar(conn, exe) == notas.a_validar(conn, reaj) == [] and _notas_ativas(conn) == 2
    assert {(d["medicao_id"], d["numero_nf"]) for d in protocolo._docs_nota(conn, [exe, reaj])} == {(exe, "4101"), (reaj, "4103")}
    assert auditoria.verificar_cadeia(conn)


@pytest.mark.parametrize("no_rm, como", [(False, "lida"), (True, "lida"), (True, "digitada")])
def test_no_par_o_pdf_certo_tira_a_nota_da_metade_em_que_o_numero_errado_a_pos(conn, usuario, par_integra, _texto, no_rm, como):
    """O PDF do reajuste foi digitado com o numero da nota da medicao, e a 4101 ficou no reajuste. O PDF dela, lido (ou com o valor
    que o RM diz), vai para a medicao, a unica que espera aquele valor, e o do reajuste volta a pedir os dados. Antes, o PDF
    certo entrava no reajuste, travava, e so' a correcao de cadastro do dono o tirava de la'."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(4103), 4101, s_reaj["valor"])["medicao_id"] == reaj
    if no_rm:           # o RM traz a 4101 com o valor certo, e ela se junta ao PDF digitado, que tem o numero e a data dela
        conn.execute("UPDATE notas_fiscais SET idmov=71, valor_centavos=?, codtmv='2.2.01', confirmacao='divergente' WHERE numero_int=4101",
                     (s_exe[0]["valor"],)); conn.commit()
    if como == "lida":
        _texto(_nota_como(s_exe[0], 4101))
        assert soltar(4101)[0] == exe
    else:
        assert _digita(conn, usuario, *soltar(4101), 4101, s_exe[0]["valor"])["medicao_id"] == exe
    assert _com_o_pdf_certo(conn, exe) == {4101: "NFS 4101.pdf"} and _pedem_dados(conn, reaj) == ["NFS 4103.pdf"]
    assert sincronizacao_rm.notas_da_medicao(conn, reaj) == [] and protocolo._docs_nota(conn, [reaj]) == []
    motivo = conn.execute("SELECT motivo_desfazer FROM nf_alocacoes WHERE medicao_id=? AND desfeita_em IS NOT NULL", (reaj,)).fetchone()[0]
    assert motivo == "O número foi digitado no PDF de outra nota"
    _texto("leiaute novo")
    assert _digita(conn, usuario, *soltar(4103), 4103, s_reaj["valor"])["medicao_id"] == reaj
    assert _com_o_pdf_certo(conn, reaj) == {4103: "NFS 4103.pdf"} and notas.a_validar(conn, exe) == notas.a_validar(conn, reaj) == []
    assert _pedem_dados(conn, exe) == _pedem_dados(conn, reaj) == [] and auditoria.verificar_cadeia(conn)


@pytest.mark.parametrize("como", ["outro numero", "outro valor"])
def test_na_medicao_recebida_so_o_administrador_troca_os_dados_da_nota_digitada(conn, usuario, integra, _texto, como):
    _, mid, (a, b) = integra
    _texto("leiaute novo")
    doc = _solta(conn, usuario, mid, 4101)
    _digita(conn, usuario, mid, doc, 4101, a["valor"])
    conn.execute("UPDATE medicoes SET estado='recebida', recebida_em='2026-09-10' WHERE id=?", (mid,)); conn.commit()
    novos = (4105, a["valor"]) if como == "outro numero" else (4101, b["valor"])
    antes = _retrato(conn)
    with pytest.raises(ValueError, match="Medição recebida: só o administrador muda os dados da nota"):
        _digita(conn, {**usuario, "perfil": "engenharia"}, mid, doc, *novos)
    assert _retrato(conn) == antes
    assert _digita(conn, {**usuario, "perfil": "engenharia"}, mid, doc, 4101, a["valor"])["nota_id"]      # os mesmos dados: nada muda
    _digita(conn, {**usuario, "perfil": "admin"}, mid, doc, *novos)
    assert [(int(n["numero"]), n["valor_centavos"]) for n in sincronizacao_rm.notas_da_medicao(conn, mid)] == [novos]


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
@pytest.mark.parametrize("valor", ["o da 4102", "o da 4101"])
def test_a_nota_que_o_sistema_le_toma_o_lugar_da_digitada_com_o_numero_dela(conn, usuario, integra, _texto, valor, no_rm):
    """O PDF da 4102 foi digitado como 4101, e depois chega o da 4101, que o sistema le. A nota fica com o PDF lido, e o outro
    volta a pedir os dados. Com outro valor o numero dele e' com certeza o errado, e ele sai do envio ate' te-los."""
    _, mid, (a, b) = integra
    if no_rm:
        _lancada_no_rm(conn, mid, 4101, 71, a["valor"]); _lancada_no_rm(conn, mid, 4102, 72, b["valor"])
    _texto("leiaute novo")
    segunda = _solta(conn, usuario, mid, 4102)
    _digita(conn, usuario, mid, segunda, 4101, (b if valor == "o da 4102" else a)["valor"])
    _texto(_nota_como(a, 4101))
    assert notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 4101"), "NFS 4101.pdf")["conferencia"] == []
    assert _pedem_dados(conn, mid) == ["NFS 4102.pdf"] and _com_o_pdf_certo(conn, mid)[4101] == "NFS 4101.pdf"
    assert [d["nome"] for d in protocolo._docs_nota(conn, [mid])] == (["NFS 4101.pdf"] if valor == "o da 4102" else ["NFS 4102.pdf", "NFS 4101.pdf"])
    _digita(conn, usuario, mid, segunda, 4102, b["valor"])
    assert _com_o_pdf_certo(conn, mid) == {4101: "NFS 4101.pdf", 4102: "NFS 4102.pdf"} and _pedem_dados(conn, mid) == []


def test_o_digitado_por_engano_que_e_de_outra_empresa_do_consorcio_perde_o_numero(conn, usuario, integra, _texto):
    """O PDF da parceira, que o sistema nao le, foi digitado com os dados da nota da empresa, e o PDF certo tomou o lugar. Dito de
    outra empresa, ele fica so' como arquivo: com o numero digitado, ia ao orgao como mais uma via da nota da empresa."""
    _, mid, (a, _) = integra
    _texto("leiaute novo")
    da_parceira, certa = _solta(conn, usuario, mid, 900), _solta(conn, usuario, mid, 4101)
    for doc in (da_parceira, certa):
        _digita(conn, usuario, mid, doc, 4101, a["valor"])
    assert _pedem_dados(conn, mid) == ["NFS 900.pdf"]
    notas.dizer_de_outra_empresa(conn, usuario, mid, da_parceira)
    assert [d["nome"] for d in protocolo._docs_nota(conn, [mid])] == ["NFS 4101.pdf"]
    assert notas.documentos_sem_nota(conn, mid) == [{"documento_id": da_parceira, "nome": "NFS 900.pdf", "numero": None}]
    antes, depois = map(json.loads, conn.execute("SELECT antes, depois FROM audit_log ORDER BY id DESC LIMIT 1").fetchone())
    assert (antes["numero_nf"], depois["numero_nf"], depois["emissor"]) == ("4101", None, "outra")


def test_o_que_o_sistema_leu_nao_da_lugar_ao_digitado(conn, usuario, integra, _texto):
    """Antes do RM, a segunda via digitada depois da lida nao troca os dados da nota (municipio e tributos vem da leitura)."""
    _, mid, (a, _) = integra
    _texto(_nota_como(a, 4101))
    lida = notas.anexar_pdf(conn, usuario, mid, _pdf_com_texto("nota 4101"), "NFS 4101.pdf")
    _texto("leiaute novo")
    _digita(conn, usuario, mid, _solta(conn, usuario, mid, 4199), 4101, a["valor"])
    n = conn.execute("SELECT documento_id, municipio, iss_centavos FROM notas_fiscais WHERE id=?", (lida["nota_id"],)).fetchone()
    assert tuple(n) == (lida["documento_id"], a["municipio"], a["iss"])


def test_no_par_o_numero_da_nota_do_reajuste_no_pdf_da_medicao_e_recusado(conn, usuario, par_integra, _texto):
    """A area unica do par grava no reajuste, e as notas ja' estao no RM: o PDF da medicao, com o numero da nota do reajuste, e'
    recusado como o contrario, e a nota do reajuste continua certa."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    for mid, numero, idmov, s in ((exe, 4101, 71, s_exe[0]), (exe, 4102, 72, s_exe[1]), (reaj, 4103, 73, s_reaj)):
        _lancada_no_rm(conn, mid, numero, idmov, s["valor"])
    _texto("leiaute novo")

    def soltar(numero):
        r = notas.anexar_no_par(conn, usuario, reaj, _pdf_com_texto(f"nota {numero}"), f"NFS {numero}.pdf")
        return r["medicao_id"], r["documento_id"]
    assert _digita(conn, usuario, *soltar(4103), 4103, s_reaj["valor"])["conferencia"] == []
    onde, doc = soltar(4101)
    antes = _retrato(conn)
    with pytest.raises(ValueError, match="A nota 4103 já está nesta medição com o PDF NFS 4103"):
        _digita(conn, usuario, onde, doc, 4103, s_exe[0]["valor"])
    assert _retrato(conn) == antes
    assert _digita(conn, usuario, onde, doc, 4101, s_exe[0]["valor"])["medicao_id"] == exe
    assert (_com_o_pdf_certo(conn, exe)[4101], _com_o_pdf_certo(conn, reaj)) == ("NFS 4101.pdf", {4103: "NFS 4103.pdf"})

"""O PDF da nota e o lancamento dela no RM sao a mesma nota (docs/adr/0005: o PDF anexado, confirmado pelo RM pelo
numero). Quando eles se desencontram (o numero foi digitado errado no RM e corrigido depois, ou o lancamento foi refeito
na hora em que o PDF entrou), a rodada junta os dois: uma linha so', e o dinheiro conta uma vez."""
import datetime
import json

import pytest

from app import (a_receber, auditoria, auth, avisos, correcao_medicoes, espelhos, fechamento, medicoes, notas, notas_envio, protocolo,
                 sincronizacao_rm)
from tests.conftest import _pdf_com_texto
from tests.test_nota_partilhada import _liberar
from tests.test_notas import _nota_como, _texto, integra, par_integra            # noqa: F401
from tests.test_rm import _baixa, _nf, _obra_com_centro, conn, espelho_consorcio  # noqa: F401
from tests.test_rm import _enviar_espelho, _medicao
from tests.test_rm_excluidos import _rodada
from tests.test_rm_uma_obra_nao_para_as_outras import _dia, _protocolar, obra_propria  # noqa: F401

VALOR = 71919073                       # centavo impar, o do espelho da `obra_propria`
USUARIO = {"id": 1, "email": "u@l.com"}
ADMIN = {**USUARIO, "perfil": "admin"}
EMISSAO = "2026-07-15T00:00:00-04:00"  # a data que o PDF de `_nota_como` traz


@pytest.fixture
def usuario(conn):  # noqa: F811
    """Quem as fixtures de `test_notas` esperam, neste banco."""
    auth.criar_usuario(conn, "U", "u@l.com", "senha-forte-123", "engenharia")
    return USUARIO


def _lancada(idmov, numero, **extra):
    return _nf(idmov, VALOR / 100, numero=f"{numero:09d}", centro_custo="9.001.001", emissao=EMISSAO, **extra)


def _aberto(idlan, idmov):
    return _baixa(idlan, idmov, 650000.03, 0.0, 0)


def _pago(idlan, idmov):
    return _baixa(idlan, idmov, 650000.03, 650000.03, 1, _dia("2026-09-10"))


def _anexar(conn, mid, texto, numero=3106):
    """Arrasta na medicao o PDF da nota, com os valores da saida do espelho."""
    texto(_nota_como(notas._espelho_vigente(conn, mid)["saidas"][0], numero))
    return notas.anexar_pdf(conn, USUARIO, mid, _pdf_com_texto(f"NFS {numero}"), f"NFS {numero}.pdf")


def _ativas(conn, numero=3106):
    return [(r["idmov"], r["confirmacao"], r["documento_id"] is not None) for r in conn.execute(
        "SELECT * FROM notas_fiscais WHERE numero_int=? AND situacao='ativa' ORDER BY id", (numero,))]


def _dinheiro(conn, mid):
    """(protocolado, recebido, em aberto) desta medicao no Financeiro."""
    _liberar(conn)
    hoje = datetime.date(2026, 10, 20)
    linha = next(x for m in fechamento.fechamento(conn, hoje)["meses"] for o in m["obras"] for x in o["medicoes"]
                 if x["medicao_id"] == mid)
    aberto = sum(e["valor_centavos"] for g in a_receber.a_receber(conn, hoje)["contratantes"] for e in g["linhas"]
                 if e["medicao_id"] == mid)
    return linha["protocolado_centavos"], linha["recebido_centavos"], aberto


def _refeita(conn, numero=28, valor=VALOR, enviado="2026-07-02 14:00:00"):
    """Outra medicao da mesma obra, com o espelho enviado; o valor padrao e' o da 27a."""
    c = conn.execute("SELECT id FROM contratos WHERE nome_curto='Obra Própria'").fetchone()[0]
    eid = espelhos.gerar(conn, USUARIO, c, numero, "2026-07", {"medicao": valor})
    mid = conn.execute("SELECT medicao_id FROM espelho_medicoes WHERE espelho_id=?", (eid,)).fetchone()[0]
    _enviar_espelho(conn, eid, [mid], em=enviado)
    return mid


def test_pdf_antes_e_numero_corrigido_no_rm_depois_fica_uma_nota_so_e_a_medicao_recebe(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    doc = _anexar(conn, mid, _texto)["documento_id"]
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])                       # trocado: 3160
    assert _ativas(conn) == [(None, "aguardando_rm", True)]
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])                       # corrigido
    assert _ativas(conn) == [(7, "confirmada", True)]
    assert _dinheiro(conn, mid) == (VALOR, 0, VALOR)
    r = _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert (r["estado"], r["recebimentos"]) == ("success", 1), r
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)
    assert doc not in notas.documentos_inativos(conn, mid)              # o PDF continua valendo no envio
    assert [n["idmov"] for n in sincronizacao_rm.reconciliacao(conn)["nfs_sem_medicao"]] == [1]    # so' a de fora das obras
    assert auditoria.verificar_cadeia(conn)
    # nada se apaga: a linha do PDF fica, fora da conta, com o que ela era na auditoria
    antes = json.loads(conn.execute("SELECT antes FROM audit_log WHERE acao='nota.juntada'").fetchone()[0])
    assert conn.execute("SELECT situacao, numero FROM notas_fiscais WHERE id=?", (antes["nota_id"],)).fetchone()[:] == (
        "substituida", "3106")
    assert correcao_medicoes._nota_da_operacao(conn, {"nf": 3106})["idmov"] == 7       # o numero acha so' a que conta
    assert [n["idmov"] for n in correcao_medicoes._notas(conn, 1, "3106", so_ativas=False)] == [7]
    # anexar o PDF de novo nao cria outra
    _anexar(conn, mid, _texto)
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert _ativas(conn) == [(7, "confirmada", True)] and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


def test_rm_com_numero_errado_antes_do_pdf_destrava_o_passo_notas_quando_corrigido(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])                       # liga pelo valor
    _anexar(conn, mid, _texto)
    assert "A NF 3106 não corresponde" in medicoes.detalhe(conn, mid)["notas_a_validar_mensagens"][0]
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    assert notas.a_validar(conn, mid) == [] and _ativas(conn) == [(7, "confirmada", True)]
    assert not [a for a in notas.avisos(conn) if a["medicao_id"] == mid]
    assert [(n["idmov"], n["regra"]) for n in medicoes.detalhe(conn, mid)["notas"]] == [(7, "pdf")]
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


def test_pdf_anexado_enquanto_o_rm_refaz_o_lancamento_fica_com_o_lancamento_novo(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """O faturamento apaga o lancamento e o refaz igual; por duas rodadas os dois contam aqui. O PDF anexado nesse
    intervalo se junta ao que ficou."""
    mid, _ = obra_propria
    for _ in range(2):
        _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    _rodada(conn, tmp_path, [_lancada(8, 3106)], [_aberto(2, 8)])
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    for _ in range(3):
        _rodada(conn, tmp_path, [_lancada(8, 3106)], [_pago(2, 8)])
    assert _ativas(conn) == [(8, "confirmada", True)]
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


def test_mesma_nota_ja_somada_duas_vezes_na_medicao_volta_a_ser_uma(conn, tmp_path, obra_propria, _texto, monkeypatch):  # noqa: F811
    """O banco que ja' tem o par desencontrado, com o PDF nas duas linhas (anexado de novo pela dica da Conferencia)."""
    mid, _ = obra_propria
    a = _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])
    conn.execute("UPDATE notas_fiscais SET numero='000003106', numero_int=3106 WHERE idmov=7"); conn.commit()
    with monkeypatch.context() as antiga:                   # como o banco ficava antes de o anexo juntar as duas
        antiga.setattr(sincronizacao_rm, "juntar_pdf_ao_lancamento", lambda *a: 0)
        b = _anexar(conn, mid, _texto)
    assert a["nota_id"] != b["nota_id"] and _dinheiro(conn, mid)[0] == 2 * VALOR
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert _ativas(conn) == [(7, "confirmada", True)]
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


def test_validar_e_a_resposta_do_faturamento_seguem_com_a_nota_juntada(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    nota = _anexar(conn, mid, _texto)["nota_id"]
    conn.execute("UPDATE notas_fiscais SET validada_em='2026-07-16 10:00:00', validada_por=1 WHERE id=?", (nota,))
    conn.commit()
    conn.execute("PRAGMA foreign_keys=OFF")            # a resposta em si nao importa aqui
    conn.execute("INSERT INTO medicao_resposta_notas (resposta_id, medicao_id, nome, nota_id) VALUES (1, ?, 'a.pdf', ?)", (mid, nota))
    conn.commit()
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [])
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [])
    n = conn.execute("SELECT id, validada_em, validada_por FROM notas_fiscais WHERE idmov=7").fetchone()
    assert (n["validada_em"], n["validada_por"]) == ("2026-07-16 10:00:00", 1)
    assert conn.execute("SELECT nota_id FROM medicao_resposta_notas").fetchone()[0] == n["id"]


@pytest.mark.parametrize("caso", ["ligada a outra medicao", "dois lancamentos", "outro valor e outra data"])
def test_sem_certeza_de_que_e_a_mesma_nota_nada_se_junta(conn, tmp_path, obra_propria, _texto, caso):  # noqa: F811
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [])
    nfs = [_lancada(7, 3106)]
    if caso == "ligada a outra medicao":
        outra = _medicao(conn, _obra_com_centro(conn, "2.001.077"), 3, VALOR)
        sincronizacao_rm.alocar(conn, 1, conn.execute("SELECT id FROM notas_fiscais WHERE idmov=7").fetchone()[0], outra,
                                "manual", None, "pdf")
    elif caso == "dois lancamentos":
        nfs.append(_lancada(8, 3106))
        _rodada(conn, tmp_path, [_lancada(7, 3160), _lancada(8, 3161)], [])
    else:
        nfs = [_nf(7, 100.01, numero="000003106", centro_custo="9.001.001", emissao=_dia("2026-08-20"))]
    assert _rodada(conn, tmp_path, nfs, [])["estado"] == "success"
    assert (None, "aguardando_rm", True) in _ativas(conn) and len(_ativas(conn)) == len(nfs) + 1
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='nota.juntada'").fetchone()[0] == 0


def test_pdf_em_medicao_cancelada_nao_leva_a_nota_paga_para_ela(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """A medicao do PDF foi cancelada e refeita com outro numero. Corrigido o numero da nota no RM, a nota fica para a
    medicao que vale: o PDF e' aceito nela, e o pagamento a recebe."""
    velha, _ = obra_propria
    _anexar(conn, velha, _texto)
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])
    medicoes.mudar_estado(conn, 1, velha, "cancelada", "lançada com o número errado")
    viva = _refeita(conn, enviado="2026-08-05 14:00:00")            # pelo valor a nota de 15/07 nao liga a ela
    for _ in range(2):
        _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    assert 7 not in [n["idmov"] for n in medicoes.detalhe(conn, velha)["notas"]]
    assert 7 in [n["idmov"] for n in sincronizacao_rm.reconciliacao(conn)["nfs_sem_medicao"]]
    _anexar(conn, viva, _texto)
    _protocolar(conn, viva, "2026-08-10")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert medicoes.detalhe(conn, viva)["estado"] == "recebida" and _dinheiro(conn, viva) == (VALOR, VALOR, 0)


def _de(conn, mid):
    return [(n["idmov"], n["regra"]) for n in medicoes.detalhe(conn, mid)["notas"]]


def _avisos(conn, mid, tipo="nota_fora_da_medicao"):
    return [a["mensagem"] for a in notas.avisos(conn) if a["medicao_id"] == mid and a["tipo"] == tipo]


def test_nota_ligada_pelo_valor_a_outra_medicao_volta_quando_o_administrador_desfaz_o_vinculo(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """Duas medicoes de mesmo valor: com o numero trocado no RM, a nota foi ligada so' pelo valor a' outra. Corrigido o
    numero, o sistema nao tira nota de medicao nenhuma sozinho: o aviso diz o que fazer, e feito isso cada medicao conta
    uma vez."""
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    outra = _refeita(conn)
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])
    _protocolar(conn, outra, "2026-07-21")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    assert (_de(conn, mid), _de(conn, outra)) == ([(None, "pdf")], [(7, "saida_espelho")])
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, ligada à 28ª Medição: se é desta medição, o administrador desfaz o "
                                  "vínculo lá"]
    assert not notas.pede_o_pdf_de_novo(conn, mid)
    sincronizacao_rm.desalocar(conn, 1, outra, medicoes.detalhe(conn, outra)["notas"][0]["alocacao_id"], "é da 27ª")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    assert (_de(conn, mid), _de(conn, outra), _avisos(conn, mid)) == ([(7, "pdf")], [], [])
    # a nota conta uma vez no Protocolado; a outra medicao espera a nota dela e segue no em aberto pelo proprio valor
    assert (_dinheiro(conn, mid), _dinheiro(conn, outra)) == ((VALOR, 0, VALOR), (0, 0, VALOR))
    r = _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert (r["recebimentos"], medicoes.detalhe(conn, mid)["estado"]) == (1, "recebida")
    assert medicoes.detalhe(conn, outra)["estado"] == "protocolada" and _dinheiro(conn, outra) == (0, 0, VALOR)
    assert auditoria.verificar_cadeia(conn)


@pytest.mark.parametrize("estado", ["nota emitida", "recebida", "ligada por pessoa"])
def test_nota_ligada_a_outra_medicao_que_nao_sai_sozinha_avisa_onde_ela_esta(conn, tmp_path, obra_propria, _texto, estado):  # noqa: F811
    """A outra medicao ja' andou com a nota (ficaria em nota emitida sem nota, ou ja' foi recebida), ou alguem a ligou: nada
    muda sozinho, e o aviso da medicao do PDF diz onde a nota esta', no lugar de dizer que ela nao apareceu no RM."""
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    outra = _refeita(conn)
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])
    if estado != "nota emitida":
        _protocolar(conn, outra, "2026-07-21")
    if estado == "recebida":
        _rodada(conn, tmp_path, [_lancada(7, 3160)], [_pago(1, 7)])
    elif estado == "ligada por pessoa":
        conn.execute("UPDATE nf_alocacoes SET origem='manual' WHERE medicao_id=?", (outra,)); conn.commit()
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)] if estado != "recebida" else [_pago(1, 7)])
    assert (_de(conn, mid), _de(conn, outra)) == ([(None, "pdf")], [(7, "saida_espelho")])
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, ligada à 28ª Medição" + {
        "nota emitida": ": se é desta medição, anexe lá a nota certa, e o administrador desfaz o vínculo",
        "recebida": ", que já consta como recebida: se é desta medição, o administrador desfaz o vínculo lá, e a outra "
                    "continua recebida",
        "ligada por pessoa": ": se é desta medição, o administrador desfaz o vínculo lá"}[estado]]
    assert _avisos(conn, mid, "nota_ausente_rm") == []
    assert [a["nivel"] for a in avisos.listar(conn, publico="todos") if a["tipo"] == "nota_fora_da_medicao"] == ["critico"]


def test_nota_em_dois_lancamentos_ativos_no_rm_avisa_a_repeticao(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3160), _lancada(8, 3161)], [])
    assert _avisos(conn, mid) == [] and len(_avisos(conn, mid, "nota_ausente_rm")) == 1      # 3106 nao esta' no RM mesmo
    _rodada(conn, tmp_path, [_lancada(7, 3106), _lancada(8, 3106)], [])
    assert _avisos(conn, mid) == ["nota 3106 está em 2 lançamentos no RM: o faturamento cancela lá o repetido"]
    assert _avisos(conn, mid, "nota_ausente_rm") == []


@pytest.mark.parametrize("impressao", ["o mesmo arquivo", "outra impressao"])
def test_nota_em_dois_lancamentos_o_pdf_anexado_de_novo_nao_a_deixa_em_dobro(conn, tmp_path, obra_propria, _texto, impressao):  # noqa: F811
    """O PDF anexado de novo entra num dos dois lancamentos (docs/adr/0017: lancada em dobro, a nota segue por um deles). A linha
    que esperava o RM se junta a ele, e o outro lancamento fica nas NFs sem medicao."""
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3160), _lancada(8, 3161)], [])
    duas = [_lancada(7, 3106), _lancada(8, 3106)]
    _rodada(conn, tmp_path, duas, [])
    _texto(_nota_como(notas._espelho_vigente(conn, mid)["saidas"][0], 3106))
    notas.anexar_pdf(conn, USUARIO, mid, _pdf_com_texto("NFS 3106" + ("" if impressao == "o mesmo arquivo" else " de novo")), "NFS 3106.pdf")
    for _ in range(2):
        assert _de(conn, mid) == [(7, "pdf")] and _dinheiro(conn, mid)[0] == VALOR and _avisos(conn, mid) == []
        assert 8 in [n["idmov"] for n in sincronizacao_rm.reconciliacao(conn)["nfs_sem_medicao"]]
        _rodada(conn, tmp_path, duas, [])


def _desligar(conn, mid, nf):
    """A correcao de cadastro do dono (`desligar_nf`)."""
    correcao_medicoes.executar(conn, 1, [{"operacao": "desligar_nf", "medicao_id": mid, "nf": nf, "coligada": 1,
                                          "fonte": "documento da nota"}], ensaio=False)


def _saidas_da_empresa(conn, mid):
    return [s for s in notas._espelho_vigente(conn, mid)["saidas"] if s["natureza"] == "medicao" and s["emissor"] == "lotufo"]


def _anexar_da_saida(conn, mid, texto, saida, numero):
    texto(_nota_como(saida, numero))
    return notas.anexar_pdf(conn, USUARIO, mid, _pdf_com_texto(f"NFS {numero}"), f"NFS {numero}.pdf")


@pytest.mark.parametrize("como", ["na tela", "pela correcao de cadastro"])
def test_desfeito_o_vinculo_errado_a_medicao_rele_as_notas_que_ficaram_e_o_passo_notas_segue(conn, tmp_path, espelho_consorcio, _texto, como):  # noqa: F811
    """Medicao de duas notas: a nota de outra medicao foi ligada so' pelo valor, e a certa, do PDF, ficou como nota a mais.
    Desfeito o vinculo, a certa ocupa a vaga dela: sai o aviso de divergencia, e o passo Notas fecha sozinho."""
    mid = espelho_consorcio
    a, b = _saidas_da_empresa(conn, mid)
    _rodada(conn, tmp_path, [_nf(7, a["valor"] / 100, coligada=1, numero="000003160", centro_custo="5.001.001", emissao=EMISSAO)], [])
    assert _de(conn, mid) == [(7, "saida_espelho")]
    _anexar_da_saida(conn, mid, _texto, a, 3107)
    _anexar_da_saida(conn, mid, _texto, b, 3108)
    assert len(_avisos(conn, mid, "nota_divergente")) == 1 and [x["numero"] for x in notas.a_validar(conn, mid)] == [3107]
    assert medicoes.detalhe(conn, mid)["estado"] == "espelho_enviado"
    if como == "na tela":
        errada = next(n["alocacao_id"] for n in medicoes.detalhe(conn, mid)["notas"] if n["idmov"] == 7)
        sincronizacao_rm.desalocar(conn, 1, mid, errada, "nota de outra medição")
    else:
        _desligar(conn, mid, 3160)
    assert _avisos(conn, mid, "nota_divergente") == []
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["notas_faltam"], notas.a_validar(conn, mid)) == ("nota_emitida", 0, [])
    assert auditoria.verificar_cadeia(conn)


def _duas(conn, mid, *numeros):
    """As duas notas da medicao da obra em consorcio como o RM as lanca: a 7 e a 8, cada uma com o numero dado."""
    return [_nf(7 + i, s["valor"] / 100, coligada=1, numero=f"{n:09d}", centro_custo="5.001.001", emissao=EMISSAO)
            for i, (s, n) in enumerate(zip(_saidas_da_empresa(conn, mid), numeros))]


def test_numero_da_nota_vizinha_corrigido_nao_trava_o_envio_e_o_aviso_diz_como_acertar(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """Medicao de duas notas do mesmo dia, as duas com PDF. A primeira entra no RM com o numero da segunda, que recebe o
    PDF da outra. Corrigido o numero, a nota certa continua certa: o envio leva os dois PDFs, e anexar de novo cada um
    deixa cada nota com o lancamento dela."""
    mid = espelho_consorcio
    saidas = _saidas_da_empresa(conn, mid)
    docs = [_anexar_da_saida(conn, mid, _texto, s, n)["documento_id"] for s, n in zip(saidas, (3106, 3107))]
    assert medicoes.detalhe(conn, mid)["estado"] == "nota_emitida"
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])                                 # a 3106 entra como 3107
    for _ in range(2):
        _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])                           # corrigida, e a 3107 lancada
    assert notas.a_validar(conn, mid) == [] and [d["id"] for d in protocolo._docs_nota(conn, [mid])] == docs
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, mas com o PDF da nota 3107: anexe de novo o PDF de cada uma na "
                                  "medição dela"]
    assert notas.pede_o_pdf_de_novo(conn, mid)             # a tela volta a mostrar a area de envio no passo ja' feito
    for s, n in zip(saidas, (3106, 3107)):
        r = _anexar_da_saida(conn, mid, _texto, s, n)
        assert (r["conferencia"], r["faltam"]) == ([], 1 if n == 3106 else 0)
    for _ in range(2):                                      # na hora, sem esperar a leitura do RM; e ela nao muda nada
        assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
        assert sorted(_de(conn, mid)) == [(7, "pdf"), (8, "pdf")] and _avisos(conn, mid) == []
        assert notas.a_validar(conn, mid) == [] and [d["id"] for d in protocolo._docs_nota(conn, [mid])] == docs
        assert not notas.pede_o_pdf_de_novo(conn, mid)
        _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert conn.execute("SELECT usuario_id FROM audit_log WHERE acao='nota.juntada'").fetchone()[0] == USUARIO["id"]


@pytest.mark.parametrize("ordem", [(0, 1), (1, 0)], ids=["na ordem do espelho", "na outra ordem"])
@pytest.mark.parametrize("trocada", [0, 1])
def test_numero_da_vizinha_corrigido_nao_trava_o_envio_em_nenhuma_ordem_dos_pdfs(conn, tmp_path, espelho_consorcio, _texto, ordem, trocada):  # noqa: F811
    """A nota com PDF ocupa no espelho a vaga do valor que o PDF diz: o valor do lancamento pode ser o da vizinha, cujo
    numero ele teve por um tempo. A nota certa segue em qualquer ordem de anexo, com o numero ainda errado e corrigido."""
    mid = espelho_consorcio
    saidas, numeros = _saidas_da_empresa(conn, mid), (3106, 3107)
    for i in ordem:
        _anexar_da_saida(conn, mid, _texto, saidas[i], numeros[i])
    errada = _duas(conn, mid, numeros[1], numeros[0])[trocada]                 # entra no RM com o numero da outra
    certas = _duas(conn, mid, *numeros)
    for lancadas in ([errada], [certas[trocada]], certas):
        _rodada(conn, tmp_path, lancadas, [])
        assert notas.a_validar(conn, mid) == [] and _avisos(conn, mid, "nota_divergente") == []
    assert len(protocolo._docs_nota(conn, [mid])) == 2


def test_so_com_o_pdf_da_vizinha_a_nota_fica_na_vaga_do_valor_do_pdf(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """So' o PDF da segunda nota chegou, e o lancamento dele e' o da primeira, com o numero trocado: a segunda confere, e a
    que falta e' a primeira."""
    mid = espelho_consorcio
    saidas = _saidas_da_empresa(conn, mid)
    r = _anexar_da_saida(conn, mid, _texto, saidas[1], 3107)
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    assert _ativas(conn, 3107) == [(7, "divergente", True)] and notas.a_validar(conn, mid) == []
    assert [e["nota_id"] for e in notas.esperadas(conn, mid)] == [None, r["nota_id"]]


def test_o_valor_exato_ocupa_a_vaga_antes_de_a_cidade_decidir_por_outra():
    """Duas saidas da mesma cidade e so' a nota da segunda: ela nao vai para a primeira por ser da mesma cidade."""
    saidas = [{"chave": c, "natureza": "medicao", "municipio": "Cuiabá", "valor": v} for c, v in (("a", 71919073), ("b", 20000003))]
    nota = {"id": 5, "valor_centavos": 20000003, "valor_pdf_centavos": 20000003, "municipio": "Cuiabá", "natureza_lida": "medicao"}
    assert [e["nota_id"] for e in notas._casar_saidas(saidas, [nota])] == [None, 5]
    # o valor que nao e' de saida nenhuma continua indo pela cidade
    assert [e["nota_id"] for e in notas._casar_saidas(saidas, [{**nota, "valor_centavos": 1, "valor_pdf_centavos": 1}])] == [5, None]


@pytest.mark.parametrize("digitadas", [False, True], ids=["lidas", "digitadas"])
def test_numeros_trocados_entre_as_duas_notas_da_medicao_se_acertam_anexando_de_novo(conn, tmp_path, espelho_consorcio, _texto, digitadas):  # noqa: F811
    """Anexado o PDF de cada uma, nada sobra: nem o aviso, nem a conferencia que a vizinha tinha quando so' um deles havia
    entrado (a vaga do espelho e' da nota cujo PDF diz aquele valor)."""
    mid = espelho_consorcio
    saidas = _saidas_da_empresa(conn, mid)

    def anexar_as_duas():
        for s, n in zip(saidas, (3106, 3107)):
            if digitadas:
                _digitar(conn, _soltar_escaneada(conn, mid, _texto, n), n, s["valor"])
            else:
                _anexar_da_saida(conn, mid, _texto, s, n)
    anexar_as_duas()
    _rodada(conn, tmp_path, _duas(conn, mid, 3107, 3106), [])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    fim = ": anexe de novo o PDF de cada uma na medição dela"
    assert sorted(_avisos(conn, mid)) == [f"nota 3106 do RM está com o PDF da nota 3107{fim}", f"nota 3107 do RM está com o PDF da nota 3106{fim}"]
    assert notas.pede_o_pdf_de_novo(conn, mid)
    anexar_as_duas()
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert _avisos(conn, mid) == [] and notas.a_validar(conn, mid) == []
    assert _avisos(conn, mid, "nota_divergente") == [] and notas.divergencias_da_medicao(conn, mid) == []


def test_a_lista_do_envio_mostra_o_valor_que_o_pdf_diz_enquanto_o_lancamento_e_o_da_vizinha(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """Ninguem anexou de novo: o PDF da 3107 esta' no lancamento da 3106. A lista de anexos e' dos PDFs, e cada um sai com o
    seu valor, e nao com o do lancamento em que esta'."""
    mid = espelho_consorcio
    saidas = _saidas_da_empresa(conn, mid)
    for s, n in zip(saidas, (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    envio, = [e for e in notas_envio.a_enviar(conn)["envios"] if mid in e["medicao_ids"]]
    assert {n["numero"]: n["valor_centavos"] for n in envio["notas"]} == {"3106": saidas[0]["valor"], "3107": saidas[1]["valor"]}


def test_lancamento_com_a_data_e_o_valor_de_um_pdf_da_obra_nao_vai_sozinho_para_outra_medicao_de_mesmo_valor(  # noqa: F811
        conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """A 13a espera notas dos mesmos valores da 12a. O lancamento da 3106 teve o numero da 3107 e ficou com o PDF dela: a 3107,
    quando chega, pode ser a do PDF, e nao vai para a 13a pelo valor. Seguindo o aviso, cada nota fica na 12a."""
    mid = espelho_consorcio
    cid = medicoes.detalhe(conn, mid)["contrato_id"]
    eid = espelhos.gerar(conn, USUARIO, cid, 13, "2026-07", {"medicao": 1000000007})
    seguinte = conn.execute("SELECT m.id FROM espelho_medicoes em JOIN medicoes m ON m.id=em.medicao_id WHERE em.espelho_id=? "
                            "AND m.tipo='execucao'", (eid,)).fetchone()[0]
    _enviar_espelho(conn, eid, [seguinte], em="2026-07-02 14:00:00")
    saidas = _saidas_da_empresa(conn, mid)
    for s, n in zip(saidas, (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    for _ in range(2):
        r = _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert _de(conn, seguinte) == [] and r["sugestoes"] == 1            # conta entre as "Ambíguas" da rodada
    for s, n in zip(saidas, (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert (sorted(_de(conn, mid)), _de(conn, seguinte), _avisos(conn, mid)) == ([(7, "pdf"), (8, "pdf")], [], [])


def _vao(conn, mid):
    return [d["nome"] for d in protocolo._docs_nota(conn, [mid])]


@pytest.mark.parametrize("como", ["cancelado", "apagado"])
def test_corrigido_o_numero_e_depois_refeito_o_lancamento_cada_pdf_fica_com_a_nota_dele(conn, tmp_path, espelho_consorcio, _texto, como):  # noqa: F811
    """O lancamento da 3106 teve o numero da 3107 e ficou com o PDF dela. Refeitas as duas no RM, o PDF da 3107 passa ao
    lancamento da 3107, e nao ao que tem o numero que o antigo tinha por ultimo."""
    mid = espelho_consorcio
    for s, n in zip(_saidas_da_empresa(conn, mid), (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106)[:1], [])
    antigo = [{**_duas(conn, mid, 3106)[0], "STATUS": "C"}] if como == "cancelado" else []
    refeitas = [{**nf, "IDMOV": nf["IDMOV"] + 10} for nf in _duas(conn, mid, 3106, 3107)]
    for _ in range(4):
        _rodada(conn, tmp_path, [*antigo, *refeitas], [])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(17, "confirmada", True)], [(18, "confirmada", True)])
    assert _vao(conn, mid) == ["NFS 3106.pdf", "NFS 3107.pdf"] and _avisos(conn, mid) == [] and notas.a_validar(conn, mid) == []


@pytest.mark.parametrize("como", ["cancelado", "apagado"])
def test_o_pdf_certo_nao_sai_do_envio_com_o_lancamento_que_teve_o_numero_dele(conn, tmp_path, obra_propria, _texto, como):  # noqa: F811
    """A 3106 e' da 27a e entrou no RM com o numero da 3107, da 28a, onde pegou o PDF dela. Corrigido o numero, o faturamento
    cancela (ou apaga) e refaz as duas. O PDF da 3107 e' da nota que vale na 28a, e segue no envio dela."""
    mid, _ = obra_propria
    v2 = 43210987
    outra = _refeita(conn, valor=v2)
    _anexar(conn, mid, _texto, 3106); _anexar(conn, outra, _texto, 3107)
    _rodada(conn, tmp_path, [_lancar(7, 3107, VALOR)], [])
    _rodada(conn, tmp_path, [_lancar(7, 3106, VALOR)], [])
    antigo = [{**_lancar(7, 3106, VALOR), "STATUS": "C"}] if como == "cancelado" else []
    for _ in range(4):
        _rodada(conn, tmp_path, [*antigo, _lancar(8, 3106, VALOR), _lancar(9, 3107, v2)], [])
    assert (_vao(conn, mid), _vao(conn, outra)) == (["NFS 3106.pdf"], ["NFS 3107.pdf"])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(8, "confirmada", True)], [(9, "confirmada", True)])


def test_desligada_a_nota_que_pegou_o_pdf_da_vizinha_o_pdf_segue_no_envio_da_vizinha(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """O aviso manda o dono desligar da 28a a 3106, que e' da 27a. O PDF preso a ela e' o da 3107, a nota certa da 28a: ele
    nao sai do envio junto com a que foi desligada."""
    mid, _ = obra_propria
    v2 = 43210987
    outra = _refeita(conn, valor=v2)
    _anexar(conn, mid, _texto, 3106); _anexar(conn, outra, _texto, 3107)
    certas = [_lancar(7, 3106, VALOR), _lancar(8, 3107, v2)]
    for lancadas in ([_lancar(7, 3107, VALOR)], certas):
        _rodada(conn, tmp_path, lancadas, [])
    assert "a correção de cadastro do dono a desliga de lá" in _avisos(conn, mid)[0]
    _desligar(conn, outra, 3106)
    _rodada(conn, tmp_path, certas, [])
    assert [i for i, _ in _de(conn, outra)] == [8] and _vao(conn, outra) == ["NFS 3107.pdf"]
    assert _vao(conn, mid) == ["NFS 3106.pdf"]


@pytest.mark.parametrize("digitada", [False, True], ids=["lida", "digitada"])
def test_anexado_o_pdf_da_reemitida_o_da_nota_antiga_nao_vai_junto(conn, tmp_path, obra_propria, _texto, digitada):  # noqa: F811
    """A 3106 saiu de novo como 3110 e o lancamento so' mudou de numero: o PDF da 3106 e' de uma nota que nao existe mais. Enquanto
    ninguem anexa o da 3110, ele e' o unico que ha', e o aviso o diz; depois, iam os dois ao orgao."""
    mid, _ = obra_propria

    def por(numero):
        if digitada:
            _digitar(conn, _soltar_escaneada(conn, mid, _texto, numero), numero, VALOR)
        else:
            _anexar(conn, mid, _texto, numero)
    nome = "imagem {}.pdf" if digitada else "NFS {}.pdf"
    por(3106)
    for numero in (3106, 3110):
        _rodada(conn, tmp_path, [_lancada(7, numero)], [_aberto(1, 7)])
    assert _vao(conn, mid) == [nome.format(3106)] and "anexe aqui o PDF da nota 3110" in _avisos(conn, mid)[0]
    por(3110)
    assert _vao(conn, mid) == [nome.format(3110)] and _avisos(conn, mid) == [] and notas.documentos_sem_nota(conn, mid) == []


def test_faltando_nota_o_pdf_de_numero_que_o_rm_nao_tem_continua_no_envio(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """O lancamento da 3106 teve o numero da 3107 por um tempo, e o RM ainda nao trouxe a 3107. Anexado de novo so' o PDF da 3106,
    o da 3107 fica sem lancamento: ele e' o da nota que falta, e continua indo."""
    mid, _ = obra_propria
    esp = notas._espelho_vigente(conn, mid)
    (saida,), parte = esp["saidas"], 20000001
    duas = [{**saida, "valor": VALOR - parte}, {**saida, "chave": "outra", "municipio": "Sinop", "valor": parte}]
    conn.execute("UPDATE espelhos SET saidas=? WHERE id=?", (json.dumps(duas), esp["id"])); conn.commit()
    for s, n in zip(duas, (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    for numero in (3107, 3106):
        _rodada(conn, tmp_path, [_lancar(7, numero, VALOR - parte)], [])
    _anexar_da_saida(conn, mid, _texto, duas[0], 3106)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais WHERE numero_int=3107 AND situacao='ativa'").fetchone()[0] == 0
    assert notas.faltam(conn, mid) == 1 and sorted(_vao(conn, mid)) == ["NFS 3106.pdf", "NFS 3107.pdf"]


def _anexar_e_protocolar_as_duas(conn, tmp_path, mid, _texto, valor_da_outra):
    """A 27a com o PDF da 3106 e a 28a com o da 3107, as duas ja' enviadas ao orgao."""
    outra = _refeita(conn, valor=valor_da_outra)
    for m, n, dia in ((mid, 3106, "2026-07-20"), (outra, 3107, "2026-07-21")):
        _anexar(conn, m, _texto, n)
        _protocolar(conn, m, dia)
    return outra


def _lancar(idmov, numero, valor):
    return _nf(idmov, valor / 100, numero=f"{numero:09d}", centro_custo="9.001.001", emissao=EMISSAO)


def test_numero_da_nota_de_outra_medicao_corrigido_o_aviso_diz_uma_saida_que_o_sistema_aceita(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    v2 = 43210987
    outra = _anexar_e_protocolar_as_duas(conn, tmp_path, mid, _texto, v2)
    _rodada(conn, tmp_path, [_lancar(7, 3107, VALOR)], [])                                  # a 3106 entra como 3107
    certas = [_lancar(7, 3106, VALOR), _lancar(8, 3107, v2)]
    _rodada(conn, tmp_path, certas, [])
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, ligada à 28ª Medição, com o PDF da nota 3107: se é desta medição, a "
                                  "correção de cadastro do dono a desliga de lá, e depois se anexa de novo o PDF de cada uma na "
                                  "medição dela"]
    _desligar(conn, outra, 3106)
    _rodada(conn, tmp_path, certas, [])
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, mas com o PDF da nota 3107: anexe de novo o PDF de cada uma na "
                                  "medição dela"]
    _anexar(conn, mid, _texto, 3106)
    _anexar(conn, outra, _texto, 3107)
    _rodada(conn, tmp_path, certas, [_pago(1, 7), _aberto(2, 8)])
    # a 3107 o casador ja' tinha ligado a' 28a pelo valor, quando a vaga dela ficou livre; o PDF entrou nela
    assert (_de(conn, mid), _de(conn, outra), _avisos(conn, mid)) == ([(7, "pdf")], [(8, "saida_espelho")], [])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert _dinheiro(conn, mid) == (VALOR, VALOR, 0) and _dinheiro(conn, outra) == (v2, 0, v2)
    assert auditoria.verificar_cadeia(conn)


def test_numeros_trocados_entre_duas_medicoes_de_mesmo_valor_avisam_nas_duas(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """As duas notas entram com o numero uma da outra e depois sao corrigidas: cada medicao fica com o lancamento da outra, e
    com valores iguais nenhuma conferencia acusa."""
    mid, _ = obra_propria
    outra = _anexar_e_protocolar_as_duas(conn, tmp_path, mid, _texto, VALOR)
    _rodada(conn, tmp_path, [_lancar(7, 3107, VALOR), _lancar(8, 3106, VALOR)], [])
    assert _avisos(conn, mid) == _avisos(conn, outra) == []
    certas = [_lancar(7, 3106, VALOR), _lancar(8, 3107, VALOR)]
    _rodada(conn, tmp_path, certas, [])
    aviso = ("nota {0} do RM está com o PDF da nota {1}: confira o número no RM; se ele está certo e a nota é desta medição, anexe "
             "aqui o PDF da nota {0}; se ela é de outra medição, a correção de cadastro do dono a desliga desta, e depois se "
             "anexa de novo o PDF de cada uma na medição dela")
    assert _avisos(conn, mid) == [aviso.format(3107, 3106)]
    assert _avisos(conn, outra) == [aviso.format(3106, 3107)]
    _desligar(conn, mid, 3107)
    _desligar(conn, outra, 3106)
    _anexar(conn, mid, _texto, 3106)
    _anexar(conn, outra, _texto, 3107)
    _rodada(conn, tmp_path, certas, [_pago(1, 7), _aberto(2, 8)])
    assert (_de(conn, mid), _de(conn, outra)) == ([(7, "pdf")], [(8, "pdf")]) and _avisos(conn, mid) == _avisos(conn, outra) == []
    assert [medicoes.detalhe(conn, m)["estado"] for m in (mid, outra)] == ["recebida", "protocolada"]


@pytest.mark.parametrize("estado", ["protocolada", "recebida"])
def test_nota_reemitida_no_mesmo_lancamento_o_aviso_pede_o_pdf_dela_e_a_tela_mostra_onde(conn, tmp_path, obra_propria, _texto, estado):  # noqa: F811
    """A 3106 saiu de novo como 3110, e o faturamento so' trocou o numero no lancamento. O numero esta' certo e a nota e' desta
    medicao: o aviso ficava para sempre, sem dizer o que fazer nem dar onde anexar."""
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_aberto(1, 7)])
    titulo = _pago(1, 7) if estado == "recebida" else _aberto(1, 7)
    _rodada(conn, tmp_path, [_lancada(7, 3110)], [titulo])
    assert medicoes.detalhe(conn, mid)["estado"] == estado
    quem = "o administrador anexa" if estado == "recebida" else "anexe"
    (aviso,) = _avisos(conn, mid)
    assert f"confira o número no RM; se ele está certo e a nota é desta medição, {quem} aqui o PDF da nota 3110; se ela é" in aviso
    assert notas.pede_o_pdf_de_novo(conn, mid)              # a area de envio aparece, tambem com o passo Notas feito
    _texto(_nota_como(notas._espelho_vigente(conn, mid)["saidas"][0], 3110))
    notas.anexar_pdf(conn, ADMIN, mid, _pdf_com_texto("NFS 3110"), "NFS 3110.pdf")
    for _ in range(2):
        assert _avisos(conn, mid) == [] and not notas.pede_o_pdf_de_novo(conn, mid) and _de(conn, mid)[0][0] == 7
        _rodada(conn, tmp_path, [_lancada(7, 3110)], [titulo])


@pytest.mark.parametrize("estado", ["cancelada", "desistida"])
def test_nota_presa_em_medicao_encerrada_o_aviso_diz_a_saida_que_existe(conn, tmp_path, obra_propria, _texto, estado):  # noqa: F811
    """A nota foi ligada pelo valor a' medicao que depois se encerrou; o PDF esta' na refeita. O administrador nao desfaz
    vinculo de medicao encerrada: quem a desliga e' a correcao de cadastro, e a rodada seguinte a junta ao PDF."""
    velha, _ = obra_propria
    _rodada(conn, tmp_path, [_lancada(7, 3160)], [_aberto(1, 7)])
    if estado == "desistida":
        _protocolar(conn, velha, "2026-07-20")
    medicoes.mudar_estado(conn, 1, velha, estado, "lançada com o número errado")
    viva = _refeita(conn)
    _anexar(conn, viva, _texto)
    _protocolar(conn, viva, "2026-08-01")
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert _avisos(conn, viva) == [f"nota 3106 já está no RM, ligada à 27ª Medição, {estado}: se é desta medição, a correção de "
                                   "cadastro do dono a desliga de lá"]
    _desligar(conn, velha, 3106)
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert medicoes.detalhe(conn, viva)["estado"] == "recebida" and _dinheiro(conn, viva) == (VALOR, VALOR, 0)
    assert _avisos(conn, viva) == []


def test_numero_corrigido_com_o_valor_ainda_diferente_espera_a_pessoa(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    """O numero foi corrigido no RM e o valor nao: nao se junta, e o aviso diz os dois valores. Corrigido o valor,
    fica uma nota so'."""
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, [_lancar(7, 3160, 7191907)], [])
    _rodada(conn, tmp_path, [_lancar(7, 3106, 7191907)], [])
    assert _de(conn, mid) == [(None, "pdf")]
    assert _avisos(conn, mid) == ["nota 3106 está no RM por R$ 71.919,07, e o PDF diz R$ 719.190,73: confira o valor no RM; se o de "
                                  "lá está certo, anexe de novo o PDF aqui"]
    assert notas.pede_o_pdf_de_novo(conn, mid)
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [])
    assert _de(conn, mid) == [(7, "pdf")] and _avisos(conn, mid) == []


def test_pdf_anexado_de_novo_no_lancamento_de_outro_valor_deixa_uma_nota_so(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    _protocolar(conn, mid, "2026-07-20")
    for numero in (3160, 3106):
        _rodada(conn, tmp_path, [_lancar(7, numero, 7191907)], [])
    _anexar(conn, mid, _texto)
    _rodada(conn, tmp_path, [_lancar(7, 3106, 7191907)], [])
    assert _ativas(conn) == [(7, "divergente", True)] and _de(conn, mid) == [(7, "pdf")] and _avisos(conn, mid) == []


def test_pdf_anexado_nas_duas_medicoes_a_nota_fica_na_que_sobra_quando_o_dono_a_desliga_da_outra(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    doc = _anexar(conn, mid, _texto)["documento_id"]
    _protocolar(conn, mid, "2026-07-20")
    outra = _refeita(conn)
    for numero in (3160, 3106):
        _rodada(conn, tmp_path, [_lancada(7, numero)], [_aberto(1, 7)])
    _anexar(conn, outra, _texto)                                                            # o PDF da 27a, por engano
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, ligada à 28ª Medição: se é desta medição, a correção de cadastro do "
                                  "dono a desliga de lá"]
    _desligar(conn, outra, 3106)
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert (_de(conn, mid), _de(conn, outra), _avisos(conn, mid)) == ([(7, "pdf")], [], [])
    assert conn.execute("SELECT documento_id FROM notas_fiscais WHERE idmov=7").fetchone()[0] == doc
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


def test_consorcio_pago_antes_de_alguem_agir_o_aviso_continua_e_o_administrador_acerta(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """O orgao paga a fatura do consorcio, e a medicao fica recebida com a nota em dobro: o aviso continua nela e diz quem
    anexa. Feito isso, o protocolado, o recebido e o em aberto fecham com as duas notas."""
    mid, numeros = espelho_consorcio, (3106, 3107)
    saidas = _saidas_da_empresa(conn, mid)
    cota = sum(s["valor"] for s in saidas)
    for s, n in zip(saidas, numeros):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _protocolar(conn, mid, "2026-07-20")
    fatura = _nf(941, 10000000.07, coligada=90, emissao=EMISSAO)
    _rodada(conn, tmp_path, [*_duas(conn, mid, 3107)[:1], fatura], [])
    notas_rm = [*_duas(conn, mid, *numeros), fatura]
    paga = _baixa(20, 941, 9200000.0, 9200000.0, 1, _dia("2026-09-10"), coligada=90)
    _rodada(conn, tmp_path, notas_rm, [paga])
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida"
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, mas com o PDF da nota 3107: o administrador anexa de novo o PDF de "
                                  "cada uma na medição dela"]
    assert notas.pede_o_pdf_de_novo(conn, mid)
    _texto(_nota_como(saidas[1], 3107))
    with pytest.raises(ValueError, match="só o administrador"):
        notas.anexar_pdf(conn, {**USUARIO, "perfil": "engenharia"}, mid, _pdf_com_texto("NFS 3107"), "NFS 3107.pdf")
    for s, n in zip(saidas, numeros):
        _texto(_nota_como(s, n))
        notas.anexar_pdf(conn, ADMIN, mid, _pdf_com_texto(f"NFS {n}"), f"NFS {n}.pdf")
    assert _avisos(conn, mid) == [] and _dinheiro(conn, mid) == (cota, 0, cota)
    repasse = [_baixa(i, 6 + i, s["valor"] / 100, s["valor"] / 100, 1, _dia("2026-10-01")) for i, s in enumerate(saidas, 1)]
    _rodada(conn, tmp_path, notas_rm, [paga, *repasse])
    assert _dinheiro(conn, mid) == (cota, cota, 0) and _avisos(conn, mid) == []


def test_recebida_com_os_numeros_trocados_o_aviso_diz_quem_anexa(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    mid = espelho_consorcio
    saidas = _saidas_da_empresa(conn, mid)
    for s, n in zip(saidas, (3106, 3107)):
        _anexar_da_saida(conn, mid, _texto, s, n)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, _duas(conn, mid, 3107, 3106), [])
    medicoes.mudar_estado(conn, 1, mid, "recebida", "pago pelo órgão", "2026-09-10")
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    fim = ": o administrador anexa de novo o PDF de cada uma na medição dela"
    assert sorted(_avisos(conn, mid)) == [f"nota 3106 do RM está com o PDF da nota 3107{fim}", f"nota 3107 do RM está com o PDF da nota 3106{fim}"]


# ------------------------------------------------------------------ a nota digitada (PDF que o sistema nao le)

def _soltar_escaneada(conn, mid, texto, numero):
    """Solta na area de envio da pagina um PDF sem texto; o mesmo arquivo para o mesmo numero."""
    texto("")
    return notas.anexar_no_par(conn, ADMIN, mid, _pdf_com_texto(f"imagem {numero}"), f"imagem {numero}.pdf")


def _digitar(conn, r, numero, valor):
    """O que a tela faz com a resposta do anexo: abre o formulario, e a pessoa digita os dados da nota."""
    assert not r["repetido"] or r["digitar_de_novo"], "a tela diria que o arquivo ja' esta' anexado, e pararia ai'"
    return notas.registrar_manual(conn, ADMIN, r["medicao_id"], r["documento_id"], numero, "2026-07-15", valor)


@pytest.mark.parametrize("ordem", [(0, 1), (1, 0)], ids=["a primeira antes", "a segunda antes"])
def test_nota_digitada_com_o_numero_da_vizinha_se_acerta_digitando_de_novo(conn, tmp_path, espelho_consorcio, _texto, ordem):  # noqa: F811
    mid, numeros = espelho_consorcio, (3106, 3107)
    saidas = _saidas_da_empresa(conn, mid)
    for s, n in zip(saidas, numeros):
        r = _soltar_escaneada(conn, mid, _texto, n)
        assert not r["digitar_de_novo"]                      # arquivo novo: a tela ja' abre o formulario
        _digitar(conn, r, n, s["valor"])
    assert not _soltar_escaneada(conn, mid, _texto, 3106)["digitar_de_novo"]                # registrada, e nada a acertar
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert _avisos(conn, mid) == ["nota 3106 já está no RM, mas com o PDF da nota 3107: anexe de novo o PDF de cada uma na "
                                  "medição dela"]
    assert notas.a_validar(conn, mid) == []
    for i in ordem:
        r = _soltar_escaneada(conn, mid, _texto, numeros[i])
        if ordem == (1, 0) and i == 0:                      # informada de novo a 3107, o lancamento da 3106 solta o PDF dela, e
            assert not r["digitar_de_novo"]                 # o da 3106, que o esperava, se junta a ele: ja' esta' certo
            continue
        _digitar(conn, r, numeros[i], saidas[i]["valor"])
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='nota.juntada'").fetchone()[0] == 1
    for _ in range(2):                                      # na hora, e a leitura do RM nao muda nada
        assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
        assert _avisos(conn, mid) == [] and notas.a_validar(conn, mid) == [] and notas.faltam(conn, mid) == 0
        assert not notas.pede_o_pdf_de_novo(conn, mid) and len(protocolo._docs_nota(conn, [mid])) == 2
        _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert auditoria.verificar_cadeia(conn)


@pytest.mark.parametrize("lida", [3106, 3107])
def test_com_uma_nota_lida_e_a_outra_digitada_o_numero_que_o_aviso_pede_nao_e_recusado(conn, tmp_path, espelho_consorcio, _texto, lida):  # noqa: F811
    """O lancamento da 3106 ficou com o PDF da 3107. Digitar de novo a 3106, como o aviso manda, nao e' digitar o numero de
    outra nota da medicao (`_conferir_numero_de_outra`)."""
    mid, numeros = espelho_consorcio, (3106, 3107)
    saidas = _saidas_da_empresa(conn, mid)

    def por(s, n):
        if n == lida:
            _anexar_da_saida(conn, mid, _texto, s, n)
        else:
            _digitar(conn, _soltar_escaneada(conn, mid, _texto, n), n, s["valor"])
    for s, n in zip(saidas, numeros):
        por(s, n)
    _rodada(conn, tmp_path, _duas(conn, mid, 3107)[:1], [])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert notas.pede_o_pdf_de_novo(conn, mid)
    for s, n in zip(saidas, numeros):
        por(s, n)
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert _avisos(conn, mid) == [] and notas.a_validar(conn, mid) == [] and notas.documentos_sem_nota(conn, mid) == []


def test_valor_digitado_errado_o_aviso_diz_quem_o_disse_e_digitar_de_novo_acerta(conn, tmp_path, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3106, 7191907)
    _protocolar(conn, mid, "2026-07-20")
    for numero in (3160, 3106):
        _rodada(conn, tmp_path, [_lancada(7, numero)], [_aberto(1, 7)])
    assert _avisos(conn, mid) == ["nota 3106 está no RM por R$ 719.190,73, e foi digitada aqui por R$ 71.919,07: confira o valor "
                                  "no RM; se o de lá está certo, anexe de novo o PDF aqui, digitando esse valor"]
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3106, VALOR)
    assert _ativas(conn) == [(7, "confirmada", True)] and _avisos(conn, mid) == []
    _rodada(conn, tmp_path, [_lancada(7, 3106)], [_pago(1, 7)])
    assert medicoes.detalhe(conn, mid)["estado"] == "recebida" and _dinheiro(conn, mid) == (VALOR, VALOR, 0)


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
def test_valor_digitado_errado_trava_e_se_acerta_soltando_o_pdf_de_novo(conn, tmp_path, espelho_consorcio, _texto, no_rm):  # noqa: F811
    """A nota esta' certa, e o valor foi digitado com um zero a mais: a tela mandava reemitir a nota, e soltar o PDF de novo so'
    dizia que ele ja' estava anexado. A nota que o sistema leu continua sem essa saida: o que ela diz nao foi digitado."""
    mid = espelho_consorcio
    s = _saidas_da_empresa(conn, mid)[0]
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3106, s["valor"] * 10)
    if no_rm:
        _rodada(conn, tmp_path, _duas(conn, mid, 3106), [])
    (x,) = notas.a_validar(conn, mid)
    assert x["grupo"] == 3 and x["digitada"]
    fim = "se é ele que está desatualizado. Se o valor foi digitado errado, solte o PDF de novo no passo Notas e informe os dados"
    assert notas.motivo_da_trava(x, "espelho_enviado").endswith(fim)
    assert "digitado errado" not in notas.motivo_da_trava({**x, "digitada": False}, "espelho_enviado")
    r = _soltar_escaneada(conn, mid, _texto, 3106)
    assert r["digitar_de_novo"]
    _digitar(conn, r, 3106, s["valor"])
    assert notas.a_validar(conn, mid) == [] and [n["valor_centavos"] for n in sincronizacao_rm.notas_da_medicao(conn, mid)] == [s["valor"]]
    assert not _soltar_escaneada(conn, mid, _texto, 3106)["digitar_de_novo"]


@pytest.mark.parametrize("no_rm", [False, True], ids=["fora-do-rm", "no-rm"])
def test_numero_digitado_que_nao_e_de_nota_nenhuma_se_acerta_soltando_o_pdf_de_novo(conn, tmp_path, espelho_consorcio, _texto, no_rm):  # noqa: F811
    """3160 no lugar de 3106, com o valor certo. Sem o RM nada denuncia, e soltar o PDF de novo nao abre o formulario sozinho (pode
    ser so' um arquivo repetido), mas o oferece. Com a 3106 ja' no RM, a digitada sobra no espelho, e ele abre."""
    mid = espelho_consorcio
    s = _saidas_da_empresa(conn, mid)[0]
    if no_rm:
        _rodada(conn, tmp_path, _duas(conn, mid, 3106), [])
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3160, s["valor"])
    r = _soltar_escaneada(conn, mid, _texto, 3106)
    assert (r["digitar_de_novo"], r["pode_corrigir"]) == (no_rm, True)
    notas.registrar_manual(conn, USUARIO, mid, r["documento_id"], 3106, "2026-07-15", s["valor"])
    assert _ativas(conn, 3160) == [] and len(_ativas(conn, 3106)) == 1
    assert [(int(n["numero"]), n["valor_centavos"]) for n in sincronizacao_rm.notas_da_medicao(conn, mid)] == [(3106, s["valor"])]
    assert notas.a_validar(conn, mid) == [] and [d["numero_nf"] for d in protocolo._docs_nota(conn, [mid])] == ["3106"]


@pytest.mark.parametrize("outra", ["lida", "digitada"])
@pytest.mark.parametrize("ordem", [(3106, 3107), (3107, 3106)])
def test_na_medicao_protocolada_o_pdf_digitado_que_o_aviso_pede_de_novo_e_aceito(conn, tmp_path, espelho_consorcio, _texto, ordem, outra):  # noqa: F811
    """O RM trouxe cada nota com o numero da outra, e os PDFs entraram nos lancamentos trocados, com a medicao ja' no orgao.
    Corrigido o RM, o aviso manda anexar de novo o PDF de cada uma. O lancamento que solta o PDF da vizinha continua ligado, porque
    a medicao espera o valor dele, mesmo que o PDF da outra ainda ocupe a vaga: nada se recusa."""
    mid = espelho_consorcio
    s = dict(zip((3106, 3107), _saidas_da_empresa(conn, mid)))

    def por(numero):
        if numero == 3107 and outra == "lida":
            _anexar_da_saida(conn, mid, _texto, s[numero], numero)
        else:
            r = _soltar_escaneada(conn, mid, _texto, numero)
            notas.registrar_manual(conn, USUARIO, mid, r["documento_id"], numero, "2026-07-15", s[numero]["valor"])
    trocadas = _duas(conn, mid, 3107, 3106)
    _rodada(conn, tmp_path, trocadas[:1], [])
    _protocolar(conn, mid, "2026-07-20")
    por(3106)
    _rodada(conn, tmp_path, trocadas, [])
    por(3107)
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert len(_avisos(conn, mid)) == 2 and all("anexe de novo o PDF de cada uma" in x for x in _avisos(conn, mid))
    for numero in ordem:
        por(numero)
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert _avisos(conn, mid) == [] and medicoes.detalhe(conn, mid)["estado"] == "protocolada" and len(_de(conn, mid)) == 2


@pytest.mark.parametrize("protocolada", [False, True], ids=["antes do envio", "protocolada"])
def test_o_lancamento_de_valor_que_a_medicao_nao_espera_so_se_desliga_antes_do_envio(conn, tmp_path, espelho_consorcio, _texto, protocolada):  # noqa: F811
    """O lancamento de outra nota, de outro valor, entrou com o numero da 3106 e pegou o PDF digitado dela. Com o RM corrigido, digitar
    a 3106 de novo solta o PDF. O vinculo que ele deu ao outro lancamento se desfaz antes do envio; na protocolada fica, para a
    pessoa conferir, e nao impede o acerto da 3106."""
    mid = espelho_consorcio
    s = _saidas_da_empresa(conn, mid)[0]
    r = _soltar_escaneada(conn, mid, _texto, 3106)
    _digitar(conn, r, 3106, s["valor"])
    if protocolada:
        _protocolar(conn, mid, "2026-07-20")

    def outro(numero):
        return _nf(9, 12345.67, coligada=1, numero=f"{numero:09d}", centro_custo="5.001.001", emissao=EMISSAO)
    _rodada(conn, tmp_path, [outro(3106)], [])
    _rodada(conn, tmp_path, [outro(3180), *_duas(conn, mid, 3106)], [])
    notas.registrar_manual(conn, USUARIO, mid, r["documento_id"], 3106, "2026-07-15", s["valor"])
    assert _ativas(conn, 3106) == [(7, "confirmada", True)] and _ativas(conn, 3180) == [(9, "so_rm", False)]
    assert (9 in [i for i, _ in _de(conn, mid)]) == protocolada


def test_pdfs_digitados_cada_um_com_todos_os_dados_do_outro_se_acertam_mesmo_confirmados_no_rm(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """Numero, data e valor certos, no PDF errado: nada diverge, nem do espelho nem do RM. Quem percebe solta o PDF de novo, a tela
    oferece o formulario, e o outro volta a' lista, pedindo os dados. No PDF que o sistema leu nao ha' o que informar."""
    mid = espelho_consorcio
    s = dict(zip((3106, 3107), _saidas_da_empresa(conn, mid)))
    for pdf, nota in ((3106, 3107), (3107, 3106)):
        _digitar(conn, _soltar_escaneada(conn, mid, _texto, pdf), nota, s[nota]["valor"])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert {n["confirmacao"] for n in sincronizacao_rm.notas_da_medicao(conn, mid)} == {"confirmada"}
    r = _soltar_escaneada(conn, mid, _texto, 3106)
    assert not r["digitar_de_novo"] and r["pode_corrigir"]
    notas.registrar_manual(conn, USUARIO, mid, r["documento_id"], 3106, "2026-07-15", s[3106]["valor"])
    (outro,) = notas.documentos_sem_nota(conn, mid)
    assert outro["nome"] == "imagem 3107.pdf"
    notas.registrar_manual(conn, USUARIO, mid, outro["documento_id"], 3107, "2026-07-15", s[3107]["valor"])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert {d["nome"]: d["numero_nf"] for d in protocolo._docs_nota(conn, [mid])} == {"imagem 3106.pdf": "3106", "imagem 3107.pdf": "3107"}
    assert notas.documentos_sem_nota(conn, mid) == [] and notas.a_validar(conn, mid) == []
    _anexar_da_saida(conn, mid, _texto, s[3106], 3106)
    assert not _anexar_da_saida(conn, mid, _texto, s[3106], 3106)["pode_corrigir"]


def test_numeros_trocados_entre_os_dois_pdfs_digitados_se_acertam_quando_o_rm_chega(conn, tmp_path, espelho_consorcio, _texto):  # noqa: F811
    """Cada PDF levou o numero do outro, com os valores certos: nada denuncia ate' o RM trazer as duas, e a tabela dizer "divergente
    do RM". Dai' em diante, soltar cada um de novo pede os dados dele."""
    mid = espelho_consorcio
    s = dict(zip((3106, 3107), _saidas_da_empresa(conn, mid)))
    for pdf, numero in ((3106, 3107), (3107, 3106)):
        _digitar(conn, _soltar_escaneada(conn, mid, _texto, pdf), numero, s[pdf]["valor"])
    _rodada(conn, tmp_path, _duas(conn, mid, 3106, 3107), [])
    assert {n["confirmacao"] for n in sincronizacao_rm.notas_da_medicao(conn, mid)} == {"divergente"}
    for pdf in (3106, 3107):
        _digitar(conn, _soltar_escaneada(conn, mid, _texto, pdf), pdf, s[pdf]["valor"])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert {d["nome"]: d["numero_nf"] for d in protocolo._docs_nota(conn, [mid])} == {"imagem 3106.pdf": "3106", "imagem 3107.pdf": "3107"}
    assert notas.a_validar(conn, mid) == [] and notas.documentos_sem_nota(conn, mid) == [] and _avisos(conn, mid) == []


def test_no_par_o_arquivo_solto_de_novo_volta_para_a_metade_que_o_tem(conn, tmp_path, par_integra, _texto):  # noqa: F811
    """A area de envio do par fica no reajuste. A nota da medicao entrou no RM com o numero da do reajuste; desligada de la'
    pelo dono, o PDF dela, solto na area do par e digitado, entra na medicao, e nao no reajuste."""
    exe, reaj, s_exe, (s_reaj,) = par_integra
    v1, v2 = s_exe[0]["valor"], s_reaj["valor"]
    for n, v, metade in ((3106, v1, exe), (3107, v2, reaj)):
        assert _digitar(conn, _soltar_escaneada(conn, reaj, _texto, n), n, v)["medicao_id"] == metade

    def nf(idmov, numero, valor):
        return _nf(idmov, valor / 100, coligada=1, numero=f"{numero:09d}", centro_custo="5.001.001", emissao=EMISSAO)
    _rodada(conn, tmp_path, [nf(7, 3107, v1)], [])
    certas = [nf(7, 3106, v1), nf(8, 3107, v2)]
    _rodada(conn, tmp_path, certas, [])
    assert "a correção de cadastro do dono a desliga de lá" in _avisos(conn, exe)[0]
    _desligar(conn, reaj, 3106)
    assert _digitar(conn, _soltar_escaneada(conn, reaj, _texto, 3107), 3107, v2)["medicao_id"] == reaj
    r = _soltar_escaneada(conn, reaj, _texto, 3106)         # o lancamento dela soltou o PDF da 3107, e ela ja' se juntou a ele
    assert (r["medicao_id"], r["repetido"], r["digitar_de_novo"]) == (exe, True, False)
    _rodada(conn, tmp_path, certas, [])
    assert ([i for i, _ in _de(conn, exe)], [i for i, _ in _de(conn, reaj)]) == ([7], [8])
    assert (_ativas(conn, 3106), _ativas(conn, 3107)) == ([(7, "confirmada", True)], [(8, "confirmada", True)])
    assert _avisos(conn, exe) == _avisos(conn, reaj) == []


def _vizinha(numero=3107, centro="5.001.001"):
    """A nota seguinte da empresa, emitida no mesmo dia, de outra obra (a de consorcio, no centro da empresa nela)."""
    return _nf(8, 3000000.02, coligada=1, numero=f"{numero:09d}", centro_custo=centro, emissao=EMISSAO)


@pytest.mark.parametrize("ordem", ["o RM antes", "o RM depois"])
def test_numero_digitado_errado_nao_pega_a_nota_de_outra_obra(conn, tmp_path, espelho_consorcio, obra_propria, _texto, ordem):  # noqa: F811
    """A 3106 digitada como 3107: a data igual bastava para a 27a pegar a nota da obra de consorcio, com o pagamento dela. As
    duas ficam separadas, o aviso pede para conferir o numero, e a outra obra segue com a nota dela."""
    mid, _ = obra_propria
    rm = [_vizinha(), _lancada(7, 3106)]
    if ordem == "o RM antes":
        _rodada(conn, tmp_path, rm[:1], [])
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3107, VALOR)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, rm[:1], [_baixa(2, 8, 2700000.02, 2700000.02, 1, _dia("2026-09-10"))])
    assert _de(conn, mid) == [(None, "pdf")] and medicoes.detalhe(conn, mid)["estado"] == "protocolada"
    assert _dinheiro(conn, mid) == (VALOR, 0, VALOR)
    assert _avisos(conn, mid) == ["nota 3107 digitada aqui é, no RM, de Obra Consórcio, por R$ 3.000.000,02: confira o número e o valor no "
                                  "PDF; se um deles está errado, anexe de novo o PDF aqui, digitando o certo"]
    assert notas.pede_o_pdf_de_novo(conn, mid)
    # a pessoa digita o certo no mesmo PDF, e tudo se acerta
    r = _soltar_escaneada(conn, mid, _texto, 3106)
    _digitar(conn, r, 3106, VALOR)
    _rodada(conn, tmp_path, rm, [])
    assert (_de(conn, mid), _avisos(conn, mid)) == ([(7, "pdf")], [])
    assert _ativas(conn, 3107)[0][0] == 8


@pytest.mark.parametrize("ordem", ["o RM antes", "o RM depois"])
def test_numero_digitado_errado_nao_pega_a_nota_de_obra_fora_do_cadastro(conn, tmp_path, obra_propria, _texto, ordem):  # noqa: F811
    """O centro de custo da vizinha nao e' de nenhuma obra daqui: a medicao pegava a nota e o pagamento dela, sem aviso."""
    mid, _ = obra_propria
    rm = [_vizinha(centro="7.777.777")]
    if ordem == "o RM antes":
        _rodada(conn, tmp_path, rm, [])
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3107, VALOR)
    _protocolar(conn, mid, "2026-07-20")
    _rodada(conn, tmp_path, rm, [_baixa(2, 8, 2700000.02, 2700000.02, 1, _dia("2026-09-10"))])
    assert _de(conn, mid) == [(None, "pdf")] and medicoes.detalhe(conn, mid)["estado"] == "protocolada"
    assert _dinheiro(conn, mid) == (VALOR, 0, VALOR)
    assert _avisos(conn, mid) == ["nota 3107 digitada aqui é, no RM, de outra obra (centro de custo 7.777.777), por R$ 3.000.000,02: confira "
                                  "o número e o valor no PDF; se um deles está errado, anexe de novo o PDF aqui, digitando o certo"]
    assert notas.pede_o_pdf_de_novo(conn, mid)
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3106, VALOR)
    _rodada(conn, tmp_path, [*rm, _lancada(7, 3106)], [])
    assert (_de(conn, mid), _avisos(conn, mid)) == ([(7, "pdf")], [])


@pytest.mark.parametrize("centro, valor, emissao", [("", 3000000_01, "2026-07-15"), ("7.777.777", 3000000_02, "2026-07-15"), ("7.777.777", 3000000_02, "2026-07-16")],
                         ids=["sem centro no RM", "tudo igual", "só a data difere"])
def test_nota_digitada_sem_prova_de_que_e_de_outra_obra_continua_ligando(conn, tmp_path, obra_propria, _texto, centro, valor, emissao):  # noqa: F811
    mid, _ = obra_propria
    r = _soltar_escaneada(conn, mid, _texto, 3107)
    notas.registrar_manual(conn, USUARIO, mid, r["documento_id"], 3107, emissao, valor)
    _rodada(conn, tmp_path, [_vizinha(centro=centro)], [])
    assert _de(conn, mid) == [(8, "pdf")]


def test_nota_digitada_com_a_data_e_o_valor_do_rm_vale_mesmo_no_centro_de_outra_obra(conn, tmp_path, espelho_consorcio, obra_propria, _texto):  # noqa: F811
    """O centro de custo lancado errado no RM nao separa a nota que confere no numero, na data e no valor."""
    mid, _ = obra_propria
    no_rm = _nf(9, VALOR / 100, coligada=1, numero="000003106", centro_custo="5.001.001", emissao=EMISSAO)
    _digitar(conn, _soltar_escaneada(conn, mid, _texto, 3106), 3106, VALOR)
    _rodada(conn, tmp_path, [no_rm], [])
    assert _ativas(conn) == [(9, "confirmada", True)] and _avisos(conn, mid) == []


def test_a_recusa_da_nota_de_outra_medicao_diz_qual_e(conn, tmp_path, espelho_consorcio, obra_propria, _texto):  # noqa: F811
    mid, _ = obra_propria
    _anexar(conn, mid, _texto)
    with pytest.raises(ValueError, match=r"A nota 3106 já está vinculada a outra medição \(27ª Medição de Obra Própria\): confira o número"):
        _digitar(conn, _soltar_escaneada(conn, espelho_consorcio, _texto, 3107), 3106, 999_99)


def test_no_par_o_numero_da_outra_nota_digitado_por_engano_continua_recusado(conn, par_integra, _texto):  # noqa: F811
    exe, reaj, s_exe, (s_reaj,) = par_integra
    _digitar(conn, _soltar_escaneada(conn, reaj, _texto, 3106), 3106, s_exe[0]["valor"])
    with pytest.raises(ValueError, match="A nota 3106 já está vinculada a outra medição"):
        _digitar(conn, _soltar_escaneada(conn, reaj, _texto, 3107), 3106, s_reaj["valor"])

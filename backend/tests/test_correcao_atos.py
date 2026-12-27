"""Atos de correcao de cadastro de 17/11/2026 (docs/adr/0006): devolver ao estado provado, reabrir no estado certo,
desfazer o recebimento sem prova. Dados ficticios (cadastro-exemplo), valores com centavo impar."""
import datetime
import json

import pytest

from app import correcao_medicoes, diretoria, inicio, medicoes, resumo_medicoes
from tests.test_correcao_medicoes import _ativas, _correcoes, _estado, _ligar, _medicao, _nota, _rodar, cenario  # noqa: F401
from tests.test_correcao_pedido import _espelho

HOJE = datetime.date(2026, 11, 17)
DEVOLVER = {"operacao": "devolver", "novo": "em_analise", "data": "2026-10-02", "processo": "PROC-77/26",
            "motivo": "a carga criou como protocolada; só houve o pedido", "fonte": "carta de exemplo, protocolo de 02/10/2026"}


def _protocolo_da_nota(c, mid, data="2026-10-02", processo="PROC-77/26"):
    pid = c.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) VALUES (?,?,?,'manual')",
                    (mid, data, processo)).lastrowid
    c.execute("UPDATE medicoes SET congelada=1 WHERE id=?", (mid,))
    c.commit()
    return pid


def _linha(c, mid):
    return dict(c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())


def _liberar(c):
    c.execute("INSERT OR REPLACE INTO cadastro_geral (chave, valor) VALUES ('diretoria', ?)",
              (json.dumps({"total_a_receber_liberado": True}),))
    c.commit()


def _protocoladas(c, mid):
    """As medicoes da competencia de `mid` ja' protocoladas hoje, pela selecao do protocolado acumulado (o cartao
    "Protocolado" da Inicio e o Resumo das medicoes)."""
    comp = _linha(c, mid)["competencia"]
    partes = resumo_medicoes.partes_das_competencias(c, [comp])[comp]
    return [p["id"] for p in partes if resumo_medicoes.ja_protocolada(p, HOJE, HOJE)]


# ------------------------------------------------------------------ devolver

def test_devolver_leva_a_em_analise_e_invalida_o_protocolo_sem_apagar(cenario):
    c, cid, uid = cenario
    _liberar(c)
    mid = _medicao(c, cid, 4, valor=31_207_403)
    pid = _protocolo_da_nota(c, mid)
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 31_207_403
    assert _protocoladas(c, mid) == [mid]
    rel = _rodar(c, uid, [{**DEVOLVER, "medicao_id": mid}])
    assert rel["feitos"] == 1 and rel["erros"] == 0, rel
    m = _linha(c, mid)
    assert (m["estado"], m["congelada"], m["planilha_enviada_em"], m["planilha_envio_origem"]) == \
        ("planilha_enviada", 0, "2026-10-02", "externo")
    assert m["valor_protocolado_centavos"] == 31_207_403            # o pedido fica, congelado pelo estado
    assert m["motivo_represamento"].startswith("Devolvida (correção de cadastro): a carga criou")
    # o protocolo de nota fica no banco, marcado; o da planilha/carta entra com o processo, na data do envio
    p = dict(c.execute("SELECT * FROM medicao_protocolos WHERE id=?", (pid,)).fetchone())
    assert p["etapa"] == "nota" and p["desfeita_em"] and "carta de exemplo" in p["motivo_desfazer"]
    assert [tuple(r) for r in c.execute("SELECT etapa, data, numero_processo, desfeita_em FROM medicao_protocolos "
                                        "WHERE medicao_id=? AND id<>?", (mid, pid))] == [
        ("planilha", "2026-10-02", "PROC-77/26", None)]
    d = medicoes.detalhe(c, mid)
    assert d["protocolos"] == [] and d["planilha_siga"] == {"data": "2026-10-02", "numero": "PROC-77/26"}
    # sai do a receber e do protocolado da competencia (o da Inicio e do Resumo); continua no medido (em analise conta)
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 0
    assert _protocoladas(c, mid) == []
    assert all(x["id"] != mid for x in diretoria.a_receber_na_cota(c))
    # auditoria: a mudanca de estado, o protocolo desfeito e a correcao, com motivo e fonte
    estado = [json.loads(r[0]) for r in c.execute("SELECT depois FROM audit_log WHERE acao='medicao.estado' "
                                                  "AND entidade_id=?", (str(mid),))][-1]
    assert estado["estado"] == "planilha_enviada" and estado["origem"] == "correção de cadastro"
    assert estado["fonte"] == DEVOLVER["fonte"] and estado["protocolos_desfeitos"] == [pid]
    desfeito = c.execute("SELECT antes, depois FROM audit_log WHERE acao='medicao.protocolo_desfeito' AND entidade_id=?",
                         (str(mid),)).fetchone()
    assert json.loads(desfeito[0])["data"] == "2026-10-02" and json.loads(desfeito[1])["motivo"] == DEVOLVER["motivo"]
    antes, depois = _correcoes(c, mid)[0]
    assert antes["protocolos"] == ["2026-10-02"] and depois["protocolos"] == [] and depois["operacao"] == "devolver"
    # a linha do tempo diz o protocolo como desfeito e a devolucao com o motivo
    textos = [e["texto"] for e in medicoes.edicoes_valor(c, [mid])[mid]]
    assert any(t.startswith("Protocolo da nota de 02/10/2026 desfeito pela correção de cadastro") for t in textos)
    assert any(t.startswith("Devolvida (correção de cadastro)") for t in textos)
    # rodar de novo nao duplica
    rel = _rodar(c, uid, [{**DEVOLVER, "medicao_id": mid}])
    assert rel["ja_feitos"] == 1 and c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=?",
                                               (mid,)).fetchone()[0] == 2


def test_devolvida_segue_pelo_fluxo_da_tela(cenario):
    """Depois do ato, o boletim do orgao entra pela regra de sempre e a medicao vai a boletim recebido."""
    c, cid, uid = cenario
    mid = _medicao(c, cid, 4, valor=31_207_403)
    assert _rodar(c, uid, [{**DEVOLVER, "medicao_id": mid}])["feitos"] == 1
    r = medicoes.registrar_boletim(c, uid, mid, {"data": "2026-10-20", "valor_centavos": 31_207_401, "numero_orgao": "B-1"},
                                   {"arquivo": "boletins/x.pdf", "sha256": "ab" * 32})
    assert r["estado"] == "boletim_recebido" and _linha(c, mid)["valor_atestado_centavos"] == 31_207_401


def test_devolver_ao_boletim_recebido_grava_o_aprovado_como_evento(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 5, valor=1_902_355)
    op = {"operacao": "devolver", "medicao_id": mid, "novo": "boletim_recebido", "aprovado": "19.023,53",
          "data_aprovacao": "2026-07-15", "meio": "oficio", "processo": "PROC-9", "data": "2026-07-02",
          "motivo": "o órgão aprovou e a nota não saiu", "fonte": "ofício de aprovação de exemplo"}
    rel = _rodar(c, uid, [op])
    assert rel["feitos"] == 1, rel
    m = _linha(c, mid)
    assert (m["estado"], m["valor_atestado_centavos"], m["atestado_em"], m["congelada"]) == \
        ("boletim_recebido", 1_902_353, "2026-07-15", 0)
    assert m["valor_protocolado_centavos"] == 1_902_355
    assert [tuple(r) for r in c.execute("SELECT valor_centavos, meio, atestado_em, pedido_centavos FROM medicao_atestos "
                                        "WHERE medicao_id=?", (mid,))] == [(1_902_353, "oficio", "2026-07-15", 1_902_355)]
    # sem aprovado na medicao nem na operacao, nao ha' boletim a provar
    outra = _medicao(c, cid, 6)
    rel = _rodar(c, uid, [{**DEVOLVER, "medicao_id": outra, "novo": "boletim_recebido"}])
    assert rel["erros"] == 1 and "pede o valor aprovado" in rel["itens"][0]["erro"]


def test_devolver_recusa_nota_ligada_envio_pelo_sistema_recebida_e_campos_que_faltam(cenario):
    c, cid, uid = cenario
    com_nota = _medicao(c, cid, 1)
    _ligar(c, com_nota, _nota(c, 501))
    recebida = _medicao(c, cid, 2, estado="recebida")
    enviada = _medicao(c, cid, 3)
    c.execute("PRAGMA foreign_keys=OFF")
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, origem, protocolo_id) VALUES (?, '2026-10-05', 'aceito', 99)",
              (enviada,))
    c.commit()
    limpa = _medicao(c, cid, 7)
    casos = [({**DEVOLVER, "medicao_id": com_nota}, "tem nota ligada"),
             ({**DEVOLVER, "medicao_id": recebida}, "só se devolve medição protocolada"),
             ({**DEVOLVER, "medicao_id": enviada}, "enviada ao órgão pelo sistema"),
             ({k: v for k, v in DEVOLVER.items() if k != "motivo"} | {"medicao_id": limpa}, "diga o motivo"),
             ({k: v for k, v in DEVOLVER.items() if k != "data"} | {"medicao_id": limpa}, "diga a data do envio"),
             ({**DEVOLVER, "medicao_id": limpa, "novo": "prevista"}, "diga o estado que o documento prova"),
             ({**DEVOLVER, "medicao_id": limpa, "data": "2999-01-01"}, "não pode ser futura"),
             ({**DEVOLVER, "medicao_id": limpa, "aprovado": "1,00"}, "só valem com novo: boletim_recebido"),
             ({k: v for k, v in DEVOLVER.items() if k != "fonte"} | {"medicao_id": limpa}, "falta a fonte")]
    for op, erro in casos:
        rel = _rodar(c, uid, [op])
        assert rel["erros"] == 1 and erro in rel["itens"][0]["erro"], (op, rel["itens"][0])
    assert [_estado(c, x) for x in (com_nota, recebida, enviada, limpa)] == ["protocolada", "recebida", "protocolada", "protocolada"]
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE desfeita_em IS NOT NULL").fetchone()[0] == 0


def test_devolver_no_ensaio_nao_grava(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 4)
    pid = _protocolo_da_nota(c, mid)
    rel = _rodar(c, uid, [{**DEVOLVER, "medicao_id": mid}], ensaio=True)
    assert rel["feitos"] == 1 and rel["itens"][0]["depois"] == "planilha_enviada"
    assert _estado(c, mid) == "protocolada"
    assert c.execute("SELECT desfeita_em FROM medicao_protocolos WHERE id=?", (pid,)).fetchone()[0] is None


# ------------------------------------------------------------------ reabrir no estado certo

def test_reabrir_com_destino_leva_a_cancelada_direto_a_em_analise(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 7, tipo="reajuste", estado="cancelada", valor=12_750_911)
    op = {**DEVOLVER, "operacao": "reabrir", "medicao_id": mid}
    rel = _rodar(c, uid, [op])
    # o reajuste em analise e' guardado como a tela guarda: previsto, com o pedido congelado pelo marcador do envio
    assert rel["feitos"] == 1 and rel["itens"][0]["antes"] == "cancelada" and rel["itens"][0]["depois"] == "prevista"
    m = _linha(c, mid)
    assert (m["estado"], m["congelada"], m["planilha_enviada_em"], m["planilha_envio_origem"]) == \
        ("prevista", 0, "2026-10-02", "externo")
    assert m["valor_protocolado_centavos"] == 12_750_911
    with pytest.raises(ValueError, match="congelou no envio"):       # o pedido nao muda mais a' mao
        medicoes.definir_valor(c, uid, mid, "protocolado", 1, "manual")
    assert all(x["id"] != mid for x in diretoria.a_receber_na_cota(c))
    assert _rodar(c, uid, [op])["ja_feitos"] == 1


def test_reabrir_sem_destino_volta_a_protocolada_e_o_devolver_vale_em_seguida(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 7, estado="cancelada")
    ops = [{"operacao": "reabrir", "medicao_id": mid, "fonte": "carta de exemplo"}, {**DEVOLVER, "medicao_id": mid}]
    rel = _rodar(c, uid, ops)
    assert rel["feitos"] == 2 and [i["depois"] for i in rel["itens"]] == ["protocolada", "planilha_enviada"]
    assert _estado(c, mid) == "planilha_enviada"
    # o mesmo arquivo de novo: as duas ja' estao feitas (a reabertura nao vira erro por a medicao estar em analise)
    rel = _rodar(c, uid, ops)
    assert rel["ja_feitos"] == 2 and rel["erros"] == 0
    # medicao em analise que nunca foi reaberta pela correcao continua recusando o reabrir
    outra = _medicao(c, cid, 8, estado="planilha_enviada")
    rel = _rodar(c, uid, [{"operacao": "reabrir", "medicao_id": outra, "fonte": "x"}])
    assert rel["erros"] == 1 and "só se reabre medição cancelada ou desistida" in rel["itens"][0]["erro"]


def test_reabrir_recusa_campos_do_destino_sem_o_destino(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 7, estado="cancelada")
    rel = _rodar(c, uid, [{"operacao": "reabrir", "medicao_id": mid, "data": "2026-10-02", "fonte": "x"}])
    assert rel["erros"] == 1 and "só valem com o estado de destino" in rel["itens"][0]["erro"]
    rel = _rodar(c, uid, [{"operacao": "reabrir", "medicao_id": mid, "novo": "recebida", "fonte": "x"}])
    assert rel["erros"] == 1 and "novo desconhecido" in rel["itens"][0]["erro"]
    assert _estado(c, mid) == "cancelada"


# ------------------------------------------------------------------ desfazer o recebimento sem prova

DESFAZER = {"operacao": "desfazer_recebimento", "motivo": "a carta de cobrança de exemplo ainda cobra esta medição",
            "fonte": "carta de cobrança de exemplo, p. 1"}


def _titulo(c, nid, original, baixado=0, status=0):
    c.execute("INSERT INTO baixas (coligada, idlan, nota_id, idmov, valor_original_centavos, valor_baixado_centavos, "
              "status_lan, data_baixa) VALUES (1,?,?,?,?,?,?,?)",
              (5000 + nid, nid, 900, original, baixado, status, "2025-08-01" if baixado else None))
    c.commit()


def test_desfazer_recebimento_do_corte_volta_a_protocolada_e_ao_a_receber(cenario):
    c, cid, uid = cenario
    _liberar(c)
    mid = _medicao(c, cid, 9, valor=40_100_007)
    _protocolo_da_nota(c, mid, data="2024-11-30", processo=None)
    nid = _nota(c, 645, valor=40_100_007)
    c.execute("UPDATE notas_fiscais SET codtmv='2.2.01' WHERE id=?", (nid,))       # nota de cobranca ao orgao
    _ligar(c, mid, nid, valor=40_100_007)
    _titulo(c, nid, 37_052_407)                                     # o titulo, liquido, inteiro em aberto no RM
    medicoes.mudar_estado(c, uid, mid, "recebida", "corte de 22/09/2026: faturado até o QDOP conta como pago", None,
                          origem="corte")
    # recebida pelo corte com titulo aberto: o a receber conta o que falta do titulo (liquido), pela nota
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 37_052_407
    rel = _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}], ensaio=True)
    assert rel["feitos"] == 1 and _estado(c, mid) == "recebida"            # o ensaio nao grava
    rel = _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}])
    assert rel["feitos"] == 1 and rel["itens"][0]["antes"] == "recebida" and rel["itens"][0]["depois"] == "protocolada"
    m = _linha(c, mid)
    assert (m["estado"], m["recebida_em"], m["congelada"]) == ("protocolada", None, 1)
    assert m["motivo_represamento"].startswith("Recebimento desfeito (correção de cadastro): a carta de cobrança")
    assert _ativas(c, mid) == [nid]                                 # a nota continua ligada
    # volta a contar pela medicao (o valor dela), nao de novo pela nota
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 40_100_007
    depois = [json.loads(r[0]) for r in c.execute("SELECT depois FROM audit_log WHERE acao='medicao.estado' "
                                                  "AND entidade_id=?", (str(mid),))][-1]
    assert depois["origem"] == "correção de cadastro" and depois["fonte"] == DESFAZER["fonte"]
    assert depois["recebimento_desfeito"] == "lote"
    assert any(t.startswith("Recebimento desfeito (correção de cadastro)")
               for t in (e["texto"] for e in medicoes.edicoes_valor(c, [mid])[mid]))
    assert _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}])["ja_feitos"] == 1


def test_desfazer_recebimento_da_correcao_em_lote_sem_nota(cenario):
    c, cid, uid = cenario
    mid = _medicao(c, cid, 9, valor=5_210_009)
    assert _rodar(c, uid, [{"operacao": "estado", "medicao_id": mid, "novo": "recebida", "motivo": "lote do histórico",
                            "fonte": "planilha de exemplo"}])["feitos"] == 1
    rel = _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}])
    assert rel["feitos"] == 1 and _estado(c, mid) == "protocolada"
    assert any("sem NF ligada" in d for d in rel["itens"][0]["detalhes"])


def test_desfazer_recebimento_recusa_baixa_do_rm_registro_a_mao_e_nota_com_baixa(cenario):
    from app import sincronizacao_rm
    c, cid, uid = cenario
    # 1. recebida pela baixa do RM
    pelo_rm = _medicao(c, cid, 1)
    _protocolo_da_nota(c, pelo_rm)
    _ligar(c, pelo_rm, _nota(c, 501, paga=True))
    assert sincronizacao_rm._recebimentos(c) == 1 and _estado(c, pelo_rm) == "recebida"
    # 2. recebida a' mao pelo administrador (a rota de estado grava a origem "manual")
    a_mao = _medicao(c, cid, 2)
    medicoes.mudar_estado(c, uid, a_mao, "recebida", "extrato bancário de exemplo", "2026-10-10", origem="manual")
    # 3. recebida pelo corte, com a nota paga em parte no RM
    em_parte = _medicao(c, cid, 3)
    nid = _nota(c, 503)
    _ligar(c, em_parte, nid)
    _titulo(c, nid, 93_001, baixado=90_000, status=4)
    medicoes.mudar_estado(c, uid, em_parte, "recebida", "corte de 22/09/2026: x", None, origem="corte")
    c.commit()
    for mid, erro in ((pelo_rm, "recebida pela baixa do RM"), (a_mao, "recebida à mão pelo administrador"),
                      (em_parte, "tem baixa no RM")):
        rel = _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}])
        assert rel["erros"] == 1 and erro in rel["itens"][0]["erro"], rel["itens"][0]
        assert _estado(c, mid) == "recebida"
    sem_motivo = {k: v for k, v in DESFAZER.items() if k != "motivo"} | {"medicao_id": em_parte}
    assert "diga o motivo" in _rodar(c, uid, [sem_motivo])["itens"][0]["erro"]
    aberta = _medicao(c, cid, 4, estado="planilha_enviada")
    erro = _rodar(c, uid, [{**DESFAZER, "medicao_id": aberta}])["itens"][0]["erro"]
    assert "só se desfaz o recebimento de medição recebida" in erro


# ------------------------------------------------------------------ registrar o recebimento provado fora do RM (#34)

REGISTRAR = {"operacao": "registrar_recebimento", "data": "2025-08-19",
             "motivo": "a ordem bancária de exemplo pagou o título; o RM não tem a baixa",
             "fonte": "portal da transparência de exemplo, pagamento 0001/2025 de 19/08/2025"}


def _cobranca_com_titulo_aberto(c, cid, numero, valor, liquido):
    mid = _medicao(c, cid, numero, valor=valor)
    _protocolo_da_nota(c, mid, data="2025-07-02", processo=None)
    nid = _nota(c, 600 + numero, valor=valor)                       # emitida em 01/07/2025
    c.execute("UPDATE notas_fiscais SET codtmv='2.2.01' WHERE id=?", (nid,))       # nota de cobranca ao orgao
    _ligar(c, mid, nid, valor=valor)
    _titulo(c, nid, liquido)                                        # o titulo, liquido, inteiro em aberto no RM
    return mid, nid


def test_registrar_recebimento_vale_como_o_do_administrador_e_tira_a_nota_do_a_receber(cenario):
    from app import conciliacao, sincronizacao_rm
    c, cid, uid = cenario
    _liberar(c)
    mid, nid = _cobranca_com_titulo_aberto(c, cid, 30, 5_301_107, 4_897_223)
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 5_301_107          # a medicao conta pelo valor dela
    rel = _rodar(c, uid, [{**REGISTRAR, "medicao_id": mid}], ensaio=True)
    assert rel["feitos"] == 1 and _estado(c, mid) == "protocolada"             # o ensaio nao grava
    rel = _rodar(c, uid, [{**REGISTRAR, "medicao_id": mid}])
    assert rel["feitos"] == 1 and rel["itens"][0]["depois"] == "recebida", rel
    assert any("(R$ 48.972,23) sai do a receber e fica na reconciliação" in d for d in rel["itens"][0]["detalhes"])
    m = _linha(c, mid)
    assert (m["estado"], m["recebida_em"]) == ("recebida", "2025-08-19")
    assert m["motivo_represamento"] == REGISTRAR["motivo"]
    # e' o registro do administrador: a nota ligada nao volta ao a receber pelo titulo aberto (#203)
    assert mid in conciliacao.recebidas_a_mao(c)
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 0
    linhas = diretoria.a_receber_na_cota(c)
    assert all(x.get("nota_id") != nid for x in linhas) and all(x.get("id") != mid for x in linhas)
    # o titulo aberto fica a' vista na reconciliacao, como recebimento a' mao sem baixa no RM
    [linha] = [r for r in sincronizacao_rm._recebidas_sem_baixa(c) if r["nota_id"] == nid]
    assert (linha["a_mao"], linha["falta_centavos"]) == (True, 4_897_223)
    # auditoria: a mudanca de estado com a origem da tela e a correcao com a fonte
    estado = [json.loads(r[0]) for r in c.execute("SELECT depois FROM audit_log WHERE acao='medicao.estado' "
                                                  "AND entidade_id=?", (str(mid),))][-1]
    assert (estado["estado"], estado["origem"], estado["recebida_em"]) == ("recebida", "manual", "2025-08-19")
    _, depois = _correcoes(c, mid)[-1]
    assert depois["operacao"] == "registrar_recebimento" and depois["fonte"] == REGISTRAR["fonte"]
    # rodar de novo nao duplica; e o desfazer_recebimento continua recusando o registro a' mao
    assert _rodar(c, uid, [{**REGISTRAR, "medicao_id": mid}])["ja_feitos"] == 1
    assert "recebida à mão pelo administrador" in _rodar(c, uid, [{**DESFAZER, "medicao_id": mid}])["itens"][0]["erro"]


def test_estado_recebida_da_correcao_nao_e_o_registro_a_mao(cenario):
    """O contraste: o `estado` recebida da correcao e' o recebimento em lote, que nao afirma pagamento; a nota ligada
    continua no a receber pelo que falta do titulo (docs/adr/0006)."""
    c, cid, uid = cenario
    _liberar(c)
    mid, _ = _cobranca_com_titulo_aberto(c, cid, 31, 2_604_319, 2_406_391)
    assert _rodar(c, uid, [{"operacao": "estado", "medicao_id": mid, "novo": "recebida", "motivo": "lote do histórico",
                            "fonte": "planilha de exemplo"}])["feitos"] == 1
    assert inicio._a_receber(c, HOJE)["valor_centavos"] == 2_406_391


def test_registrar_recebimento_recusas(cenario):
    from app import auth
    c, cid, uid = cenario
    mid, _ = _cobranca_com_titulo_aberto(c, cid, 32, 3_150_011, 2_910_617)
    casos = [({"data": None}, "diga a data do pagamento"),
             ({"data": "2099-01-01"}, "é depois de hoje"),
             ({"data": "2025-06-30"}, "anterior à emissão"),
             ({"motivo": "curto"}, "ao menos 10 caracteres"),
             ({"motivo": None}, "diga o motivo")]
    for troca, erro in casos:
        op = {k: v for k, v in {**REGISTRAR, **troca, "medicao_id": mid}.items() if v is not None}
        rel = _rodar(c, uid, [op])
        assert rel["erros"] == 1 and erro in rel["itens"][0]["erro"], (troca, rel["itens"][0])
    sem_fonte = {k: v for k, v in REGISTRAR.items() if k != "fonte"} | {"medicao_id": mid}
    assert "falta a fonte" in _rodar(c, uid, [sem_fonte])["itens"][0]["erro"]
    # so' o administrador
    auth.criar_usuario(c, "Engenharia", "engenharia@exemplo.com.br", "senha-forte-456", "engenharia")
    eng = c.execute("SELECT id FROM usuarios WHERE email='engenharia@exemplo.com.br'").fetchone()[0]
    assert "só o administrador" in _rodar(c, eng, [{**REGISTRAR, "medicao_id": mid}])["itens"][0]["erro"]
    assert _estado(c, mid) == "protocolada"
    # sem nota ligada, o pagamento nao vem antes do comeco do periodo (o ano velho digitado): este registro nao se desfaz
    sem_nota = _medicao(c, cid, 33, valor=1_000_001)
    inicio_do_mes = _linha(c, sem_nota)["competencia"]
    velho = f"{int(inicio_do_mes[:4]) - 1}{inicio_do_mes[4:]}-15"
    erro = _rodar(c, uid, [{**REGISTRAR, "medicao_id": sem_nota, "data": velho}])["itens"][0]["erro"]
    assert "anterior ao início do período da medição" in erro and _estado(c, sem_nota) == "protocolada"
    # a medicao ja' recebida por outro caminho (o corte) nao vira registro a' mao: volta antes pelo desfazer
    medicoes.mudar_estado(c, uid, mid, "recebida", "corte de 22/09/2026: x", None, origem="corte")
    c.commit()
    erro = _rodar(c, uid, [{**REGISTRAR, "medicao_id": mid}])["itens"][0]["erro"]
    assert "já está recebida" in erro and "desfazer_recebimento" in erro


def test_registrar_recebimento_data_divergente_e_nota_partilhada(cenario):
    c, cid, uid = cenario
    _liberar(c)
    # ja' recebida a' mao em outra data: o "ja' feito" nao cala a divergencia
    mid, _ = _cobranca_com_titulo_aberto(c, cid, 33, 1_700_003, 1_570_001)
    assert _rodar(c, uid, [{**REGISTRAR, "medicao_id": mid}])["feitos"] == 1
    erro = _rodar(c, uid, [{**REGISTRAR, "data": "2025-08-20", "medicao_id": mid}])["itens"][0]["erro"]
    assert "já recebida à mão pelo administrador em 2025-08-19; o arquivo diz 2025-08-20" in erro
    # nota partilhada entre duas medicoes, registro so' numa: a parte dela sai do a receber, e o relatorio nao promete
    # a reconciliacao, que so' mostra a nota quando todas as medicoes dela estao recebidas
    a, b = _medicao(c, cid, 34, valor=300_001), _medicao(c, cid, 35, valor=200_001)
    nid = _nota(c, 690, valor=500_002)
    c.execute("UPDATE notas_fiscais SET codtmv='2.2.01' WHERE id=?", (nid,))
    for mid_, parte in ((a, 300_001), (b, 200_001)):
        c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra, partilhada) "
                  "VALUES (?,?,?,'manual','t',1)", (mid_, nid, parte))
    _titulo(c, nid, 500_002)
    rel = _rodar(c, uid, [{**REGISTRAR, "medicao_id": a}])
    assert rel["feitos"] == 1, rel
    detalhes = rel["itens"][0]["detalhes"]
    assert any("nota partilhada; a parte desta medição sai do a receber" in d for d in detalhes), detalhes
    assert not any("fica na reconciliação" in d for d in detalhes)
    from app import sincronizacao_rm
    assert all(r["nota_id"] != nid for r in sincronizacao_rm._recebidas_sem_baixa(c))


# ------------------------------------------------------------------ reajuste negativo absorvido (issue #589)

def _par(c, cid, estado, numero=1):
    """Execucao de R$ 10.000,00 e reajuste de -R$ 1.000,01 no mesmo espelho: a nota do par e' a de R$ 8.999,99."""
    exe = _medicao(c, cid, numero, estado=estado, valor=1_000_000)
    rea = _medicao(c, cid, numero, estado=estado, tipo="reajuste", valor=-100_001)
    eid = _espelho(c, cid, exe, numero, 1_000_000)
    c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos, valor_com_sinal_centavos) "
              "VALUES (?,?,NULL,-100001)", (eid, rea))
    c.commit()
    assert medicoes.absorvida(c, rea)
    return exe, rea


def test_ligar_nf_compara_com_o_valor_ja_com_o_reajuste_negativo(cenario):
    c, cid, uid = cenario
    exe, rea = _par(c, cid, "protocolada")
    _nota(c, 501, valor=899_999, paga=True)
    item = _rodar(c, uid, [{"operacao": "ligar_nf", "medicao_id": exe, "nfs": [501], "fonte": "NF no RM"}])["itens"][0]
    assert item["situacao"] == "feito" and "recebida (baixa no RM)" in item["detalhes"][0], item
    assert not any("AVISO" in d for d in item["detalhes"])
    assert (_estado(c, exe), _estado(c, rea)) == ("recebida", "recebida")


def test_ligar_nf_do_valor_cheio_avisa_que_passa_do_valor_do_par(cenario):
    c, cid, uid = cenario
    exe, _ = _par(c, cid, "protocolada")
    _nota(c, 502, valor=1_000_000)
    item = _rodar(c, uid, [{"operacao": "ligar_nf", "medicao_id": exe, "nfs": [502], "fonte": "NF no RM"}])["itens"][0]
    assert any("mais que a medição, que vale R$ 8.999,99, já com o reajuste negativo" in d for d in item["detalhes"]), item


def test_cancelar_duplicata_recebida_leva_o_reajuste_absorvido(cenario):
    c, cid, uid = cenario
    exe, rea = _par(c, cid, "recebida")
    verdadeira = _medicao(c, cid, 7, estado="recebida", valor=1_000_000)
    item = _rodar(c, uid, [{"operacao": "cancelar", "medicao_id": exe, "duplicata_de": verdadeira,
                            "motivo": "lançada duas vezes", "fonte": "planilha"}])["itens"][0]
    assert (_estado(c, exe), _estado(c, rea), _estado(c, verdadeira)) == ("cancelada", "cancelada", "recebida")
    assert f"medição 1 de reajuste (id {rea}) acompanha a execução: recebida → cancelada" in item["detalhes"]
    evento = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='medicao.estado' AND entidade_id=? "
                                  "ORDER BY id DESC LIMIT 1", (str(rea),)).fetchone()[0])
    assert evento["estado"] == "cancelada" and evento["execucao_id"] == exe and evento["fonte"] == "planilha"


def test_cancelar_duplicata_confere_a_verdadeira_pelo_valor_com_o_reajuste_negativo(cenario):
    """A verdadeira com a nota do par (o liquido) esta' coberta: nao ha' nota a religar nela."""
    c, cid, uid = cenario
    verdadeira, _ = _par(c, cid, "recebida")
    _ligar(c, verdadeira, _nota(c, 503, valor=899_999), valor=899_999)
    duplicata = _medicao(c, cid, 8, estado="recebida", valor=899_999)
    _ligar(c, duplicata, _nota(c, 504, valor=899_999), valor=899_999)
    item = _rodar(c, uid, [{"operacao": "cancelar", "medicao_id": duplicata, "duplicata_de": verdadeira,
                            "motivo": "lançada duas vezes", "fonte": "planilha"}])["itens"][0]
    assert item["situacao"] == "feito" and not any("AVISO" in d for d in item["detalhes"]), item


def test_cancelar_e_reabrir_trazem_de_volta_o_reajuste_absorvido(cenario):
    c, cid, uid = cenario
    exe, rea = _par(c, cid, "protocolada")
    item = _rodar(c, uid, [{"operacao": "cancelar", "medicao_id": exe, "fonte": "ofício"}])["itens"][0]
    assert f"medição 1 de reajuste (id {rea}) acompanha a execução: protocolada → cancelada" in item["detalhes"]
    ops = [{"operacao": "reabrir", "medicao_id": exe, "fonte": "cancelada por engano"}]
    ensaio = _rodar(c, uid, ops, ensaio=True)["itens"][0]
    assert (_estado(c, exe), _estado(c, rea)) == ("cancelada", "cancelada")
    item = _rodar(c, uid, ops)["itens"][0]
    assert item["detalhes"] == ensaio["detalhes"]
    assert f"medição 1 de reajuste (id {rea}) acompanha a execução: cancelada → protocolada" in item["detalhes"]
    assert (_estado(c, exe), _estado(c, rea)) == ("protocolada", "protocolada")
    assert _linha(c, rea)["congelada"] == 1 and _linha(c, rea)["valor_protocolado_centavos"] == -100_001
    assert _rodar(c, uid, ops)["ja_feitos"] == 1
    # a medicao sem reajuste absorvido continua como sempre: so' ela muda
    so = _medicao(c, cid, 9, estado="cancelada")
    outro = _medicao(c, cid, 9, estado="cancelada", tipo="reajuste", valor=1_001)
    _rodar(c, uid, [{"operacao": "reabrir", "medicao_id": so, "fonte": "engano"}])
    assert (_estado(c, so), _estado(c, outro)) == ("protocolada", "cancelada")


# ------------------------------------------------------------------ numero copiado do RM, com zeros na frente

def test_numero_com_zeros_na_frente_e_o_mesmo_numero(cenario, tmp_path):
    """O RM mostra a nota com nove digitos: `000002260` no arquivo e' a 2260, e nao outro numero. Vale para a nota, o
    idmov, a medicao e a coligada, e o processo do orgao fica como foi escrito."""
    c, cid, uid = cenario
    certa, outra = _nota(c, 2260, valor=10_000_001), _nota(c, 1200, valor=50_000_003)
    mid = _medicao(c, cid, 10, valor=10_000_001)
    arq = tmp_path / "ops.yaml"
    arq.write_text("- {operacao: ligar_nf, obra: Obra Própria, numero: 010, tipo: execucao, coligada: 01, "
                   "nfs: [000002260], fonte: NF no RM}\n"
                   "- {operacao: protocolar, medicao_id: 00001, data: 2025-07-10, processo: 0012, fonte: recibo}\n"
                   "- {operacao: desligar_nf, medicao_id: 1, nf: 000002260, fonte: NF de outra medição}\n"
                   "- {operacao: desconsiderar_nf, nf: 000002260, motivo: cancelada na prefeitura, fonte: comprovante}\n",
                   "utf-8")
    rel = _rodar(c, uid, correcao_medicoes.ler(arq))
    assert (rel["feitos"], rel["erros"]) == (4, 0), rel
    assert "NF 2260" in rel["itens"][0]["detalhes"][0] and "NF 2260" in rel["itens"][3]["alvo"]
    assert [tuple(r) for r in c.execute("SELECT id, situacao FROM notas_fiscais ORDER BY id")] == [
        (certa, "cancelada"), (outra, "ativa")]
    assert c.execute("SELECT numero_processo FROM medicao_protocolos WHERE medicao_id=?", (mid,)).fetchone()[0] == "0012"
    # o numero sem zero na frente, a data e o sim/nao continuam como sempre
    arq.write_text("- {nf: 2260, zero: 0, data: 2025-07-10, parcial: true, negativo: -5}\n", "utf-8")
    assert correcao_medicoes.ler(arq) == [{"nf": 2260, "zero": 0, "data": datetime.date(2025, 7, 10), "parcial": True,
                                          "negativo": -5}]


# ------------------------------------------------------------------ nota ja' ligada por outro valor

def test_ligar_nf_ja_ligada_por_outro_valor_e_recusada(cenario):
    """O "ja' feito" e' a operacao que ja' esta' no banco: a parte da nota com outro valor (ou a nota inteira no lugar
    da parte, e o contrario) e' recusada, com o valor gravado e o caminho; desligar e ligar de novo conserta."""
    c, cid, uid = cenario
    m4, m5, m6 = _medicao(c, cid, 4, valor=150_000), _medicao(c, cid, 5, valor=150_003), _medicao(c, cid, 6, valor=70_001)
    _nota(c, 501, valor=300_003, paga=True)
    _nota(c, 502, valor=70_001)

    def ligar(mid, nf, valor=None, **mais):
        ref = {"numero": nf, "valor": valor} if valor else nf
        return {"operacao": "ligar_nf", "medicao_id": mid, "nfs": [ref], "fonte": "PDF da nota", **mais}
    assert _rodar(c, uid, [ligar(m4, 501, "1.000,01", parcial=True), ligar(m6, 502)])["feitos"] == 2
    for op, trecho in ((ligar(m4, 501, "1.500,00"), "pela parte de R$ 1.000,01, e o arquivo diz R$ 1.500,00"),
                       (ligar(m4, 501), "pela parte de R$ 1.000,01, e o arquivo diz a nota inteira"),
                       (ligar(m6, 502, "700,00"), "inteira (R$ 700,01), e o arquivo diz R$ 700,00")):
        item = _rodar(c, uid, [op], ensaio=True)["itens"][0]
        assert item["situacao"] == "erro" and trecho in item["erro"] and "desligar_nf" in item["erro"], item
    # o mesmo valor segue como "ja' feito", dito por extenso ou pela nota inteira
    rel = _rodar(c, uid, [ligar(m4, 501, "1.000,01", parcial=True), ligar(m6, 502), ligar(m6, 502, "700,01")])
    assert rel["ja_feitos"] == 3, rel
    rel = _rodar(c, uid, [{"operacao": "desligar_nf", "medicao_id": m4, "nf": 501, "fonte": "valor da parte errado"},
                          ligar(m4, 501, "1.500,00"), ligar(m5, 501, "1.500,03")])
    assert rel["feitos"] == 3, rel
    assert (_estado(c, m4), _estado(c, m5)) == ("recebida", "recebida")


# ------------------------------------------------------------------ medicao_id junto com obra, numero e tipo

def test_medicao_id_que_nao_e_a_da_obra_numero_e_tipo_e_recusado(cenario):
    """Quem escreve o id e tambem a obra, o numero ou o tipo quer a conferencia: se nao sao a mesma medicao, a
    operacao e' recusada, dizendo qual e' a do id."""
    c, cid, uid = cenario
    m2, m3 = _medicao(c, cid, 2), _medicao(c, cid, 3)
    op = {"operacao": "cancelar", "medicao_id": m2, "obra": "Obra Própria", "numero": 2, "tipo": "execucao",
          "fonte": "ofício de cancelamento"}
    for muda, trecho in (({"numero": 3}, "numero: 3"), ({"tipo": "reajuste"}, "tipo: reajuste"),
                         ({"obra": "Obra que não existe"}, "não encontrada no banco"),
                         ({"tipo": "aditivo"}, "tipo desconhecido")):
        item = _rodar(c, uid, [{**op, **muda}])["itens"][0]
        assert item["situacao"] == "erro" and trecho in item["erro"], item
    erro = _rodar(c, uid, [{**op, "numero": 3}])["itens"][0]["erro"]
    assert "medição 2 de execução" in erro and f"id {m2}" in erro
    assert (_estado(c, m2), _estado(c, m3)) == ("protocolada", "protocolada")
    outra = c.execute("SELECT nome_curto FROM contratos WHERE id<>? AND nome_curto IS NOT NULL", (cid,)).fetchone()[0]
    assert f"obra: {outra}" in _rodar(c, uid, [{**op, "obra": outra}])["itens"][0]["erro"]
    # batendo, inteiro ou em parte, a operacao segue; a troca de tipo ja' aplicada segue "ja' feito"
    assert _rodar(c, uid, [op, {"operacao": "cancelar", "medicao_id": m3, "numero": 3, "fonte": "ofício"}])["feitos"] == 2
    m4 = _medicao(c, cid, 4)
    troca = {"operacao": "trocar_tipo", "medicao_id": m4, "obra": "Obra Própria", "numero": 4, "tipo": "execucao",
             "novo_tipo": "reajuste", "novo_numero": 5, "fonte": "boletim"}
    assert _rodar(c, uid, [troca])["feitos"] == 1
    assert _rodar(c, uid, [troca])["ja_feitos"] == 1
    parcial = {k: v for k, v in troca.items() if k not in ("obra", "numero", "novo_numero")}      # so' os tipos
    assert _rodar(c, uid, [parcial])["ja_feitos"] == 1


@pytest.mark.parametrize("numero, tipo", [(4, "reajuste"), (5, "execucao")])
def test_trocar_tipo_com_o_medicao_id_de_outra_e_recusado(cenario, numero, tipo):
    """A medicao do id tem o numero e o tipo antigos ou, com a troca ja' aplicada, os novos; o antigo de um com o novo
    do outro e' outra medicao."""
    c, cid, uid = cenario
    certa, errada = _medicao(c, cid, 4), _medicao(c, cid, numero, tipo=tipo)
    troca = {"operacao": "trocar_tipo", "medicao_id": errada, "obra": "Obra Própria", "numero": 4, "tipo": "execucao",
             "novo_tipo": "reajuste", "novo_numero": 5, "fonte": "boletim"}
    item = _rodar(c, uid, [troca])["itens"][0]
    assert item["situacao"] == "erro" and f"id {errada}" in item["erro"], item
    assert [tuple(r) for r in c.execute("SELECT id, numero, tipo FROM medicoes WHERE id IN (?,?) ORDER BY id",
                                        (certa, errada))] == [(certa, 4, "execucao"), (errada, numero, tipo)]


@pytest.mark.parametrize("escrito", [{"numero": 4, "tipo": "execucao"}, {"tipo": "execucao"}])
def test_trocar_tipo_com_o_medicao_id_do_destino_que_ja_existia_e_recusado(cenario, escrito):
    """O id e' o do reajuste que sempre foi o 4: a 4a de execucao continua como estava, e "ja' feito" seria falso."""
    c, cid, uid = cenario
    execucao, reajuste = _medicao(c, cid, 4), _medicao(c, cid, 4, tipo="reajuste")
    c.execute("UPDATE medicoes SET competencia='2025-09' WHERE id=?", (reajuste,))
    c.commit()
    troca = {"operacao": "trocar_tipo", "medicao_id": reajuste, "obra": "Obra Própria", **escrito, "novo_tipo": "reajuste",
             "fonte": "boletim"}
    item = _rodar(c, uid, [troca])["itens"][0]
    assert item["situacao"] == "erro" and f"id {reajuste}" in item["erro"], item
    # com o id certo a troca acontece, e so' entao rodar de novo e' "ja' feito"
    assert _rodar(c, uid, [{**troca, "medicao_id": execucao}])["feitos"] == 1
    assert _rodar(c, uid, [{**troca, "medicao_id": execucao}])["ja_feitos"] == 1


def test_trocar_tipo_por_chave_que_nao_existe_so_e_ja_feito_se_houve_a_troca(cenario):
    """Sem a 4a de execucao na obra, o reajuste 4 que sempre existiu nao prova que ela foi trocada."""
    c, cid, uid = cenario
    _medicao(c, cid, 4, tipo="reajuste")
    troca = {"operacao": "trocar_tipo", "obra": "Obra Própria", "numero": 4, "tipo": "execucao", "novo_tipo": "reajuste",
             "fonte": "boletim"}
    item = _rodar(c, uid, [troca])["itens"][0]
    assert item["situacao"] == "erro" and "não há medição 4 de execução" in item["erro"], item
    _medicao(c, cid, 5)
    troca["numero"] = 5
    assert _rodar(c, uid, [troca])["feitos"] == 1
    assert _rodar(c, uid, [troca])["ja_feitos"] == 1


def test_medicao_id_com_a_chave_de_antes_da_troca_vale_no_mesmo_arquivo_e_ao_roda_lo_de_novo(cenario):
    """O arquivo escreve o id e a chave em todos os atos, e um deles troca o tipo: a chave antiga continua sendo desta
    medicao no ato seguinte, e o arquivo rodado de novo sai "ja' feito", como o runbook promete."""
    c, cid, uid = cenario
    mid = _medicao(c, cid, 4)
    _ligar(c, mid, _nota(c, 501))
    _nota(c, 502)
    chave = {"medicao_id": mid, "obra": "Obra Própria", "numero": 4, "tipo": "execucao"}
    ops = [{"operacao": "desligar_nf", **chave, "nf": 501, "fonte": "NF de outra medição"},
           {"operacao": "trocar_tipo", **chave, "novo_tipo": "reajuste", "fonte": "boletim"},
           {"operacao": "ligar_nf", **chave, "nfs": [502], "fonte": "NF no RM"}]
    rel = _rodar(c, uid, ops)
    assert rel["feitos"] == 3, rel
    rel = _rodar(c, uid, ops)
    assert (rel["ja_feitos"], rel["erros"]) == (3, 0), rel
    # a chave antiga que hoje e' de outra medicao nao diz mais qual e'
    _medicao(c, cid, 4)
    item = _rodar(c, uid, ops[2:])["itens"][0]
    assert item["situacao"] == "erro" and "medição 4 de reajuste" in item["erro"] and "tipo: execucao" in item["erro"], item
    # nem a chave que esta medicao nunca teve
    item = _rodar(c, uid, [{**ops[2], "numero": 7}])["itens"][0]
    assert item["situacao"] == "erro" and "numero: 7" in item["erro"], item


def test_obra_escrita_como_o_relatorio_a_mostra_e_a_mesma_obra(cenario):
    """O relatorio diz a obra com o numero na frente do nome; copiado para o arquivo, ele nao pode dar "nao encontrada"."""
    c, cid, uid = cenario
    mid = _medicao(c, cid, 3)
    op = {"operacao": "protocolar", "medicao_id": mid, "obra": "Obra Própria", "data": "2025-07-10", "fonte": "recibo"}
    como_no_relatorio = _rodar(c, uid, [op], ensaio=True)["itens"][0]["alvo"].split(": ")[0]
    assert como_no_relatorio != "Obra Própria"
    for obra in (como_no_relatorio, como_no_relatorio.upper()):
        item = _rodar(c, uid, [{**op, "obra": obra}], ensaio=True)["itens"][0]
        assert item["situacao"] == "feito", item
        por_chave = {"operacao": "protocolar", "obra": obra, "numero": 3, "tipo": "execucao", "data": "2025-07-10", "fonte": "recibo"}
        assert _rodar(c, uid, [por_chave], ensaio=True)["itens"][0]["situacao"] == "feito"
    item = _rodar(c, uid, [{**op, "obra": "Obra que não existe"}], ensaio=True)["itens"][0]
    assert item["situacao"] == "erro" and "não encontrada no banco" in item["erro"], item

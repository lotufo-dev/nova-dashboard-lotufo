"""Conciliacao dos recebidos do legado: nota do RM ligada a medicao antiga so' quando inequivoca."""
import json

import pytest

from app import cli, conciliacao, correcao_medicoes, medicoes, sincronizacao_rm
from tests.test_rm import _baixa, _ligar, _medicao, _nf, _simulador, cid, conn  # noqa: F401 (fixtures)

EMISSAO = "2025-04-10T00:00:00-04:00"
PAGO = "2025-05-02T00:00:00-04:00"


def _carregar(conn, tmp_path, nfs, baixas):
    """Traz as notas e baixas do RM; o casador da rodada ignora o legado (competencia antes do corte)."""
    sincronizacao_rm.sincronizar(conn, _simulador(tmp_path, nfs, baixas))


def _regras(conn, mid):
    return [n["regra"] for n in medicoes.detalhe(conn, mid)["notas"]]


def test_nota_unica_liga_e_a_baixa_quitada_marca_recebida(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 12, 461_900_00, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(100, 461900.0, emissao=EMISSAO)], [_baixa(1, 100, 430000.0, 430000.0, 1, PAGO)])
    assert _regras(conn, mid) == []                      # a rodada normal nao olha o legado
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["recebidas"]) == (1, 1)
    m = medicoes.detalhe(conn, mid)
    assert _regras(conn, mid) == [conciliacao.REGRA]
    assert m["estado"] == "recebida" and m["recebida_em"] == "2025-05-02"


def test_soma_de_notas_do_mesmo_dia(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 12, 1_000_00, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(100, 600.0, emissao=EMISSAO), _nf(101, 400.0, emissao=EMISSAO)], [])
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["ligadas_em_aberto"]) == (1, 1)     # sem baixa, fica protocolada
    assert _regras(conn, mid) == [conciliacao.REGRA] * 2


def test_duas_medicoes_de_mesmo_valor_nao_ligam(conn, cid, tmp_path):
    a = _medicao(conn, cid, 12, 500_00, comp="2025-03")
    b = _medicao(conn, cid, 13, 500_00, comp="2025-03", tipo="reajuste")
    _carregar(conn, tmp_path, [_nf(100, 500.0, emissao=EMISSAO)], [])
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["ambiguas"]) == (0, 2)
    assert _regras(conn, a) == _regras(conn, b) == []


def test_nota_fora_da_janela_do_protocolo_nao_liga(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 12, 500_00, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(99, 77.0, emissao="2025-01-05T00:00:00-04:00"),      # abre a janela do RM
                               _nf(100, 500.0, emissao="2025-12-01T00:00:00-04:00")], [])
    assert conciliacao.conciliar(conn, 1, ensaio=False)["sem_nota"] == 1
    assert _regras(conn, mid) == []


def test_ensaio_relata_e_desfaz(conn, cid, tmp_path):
    mid = _medicao(conn, cid, 12, 500_00, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(100, 500.0, emissao=EMISSAO)], [_baixa(1, 100, 470.0, 470.0, 1, PAGO)])
    rel = conciliacao.conciliar(conn, 1, ensaio=True)
    assert (rel["ensaio"], rel["ligadas"], rel["recebidas"]) == (True, 1, 1)
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "protocolada" and m["notas"] == []


def test_notas_antigas_do_rm_entram_so_quando_ligam(conn, cid, tmp_path):
    """Fase 2: as linhas da DASH12/DASH13 nao passam pela sincronizacao; so' a nota que liga (e as baixas dela)
    entra no banco."""
    mid = _medicao(conn, cid, 3, 800_00, comp="2023-03")
    nfs = [_nf(200, 800.0, emissao="2023-04-12T00:00:00-04:00"), _nf(201, 55.0, emissao="2023-04-12T00:00:00-04:00")]
    baixas = [_baixa(9, 200, 740.0, 740.0, 1, "2023-05-03T00:00:00-04:00")]
    rel = conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, baixas))
    assert (rel["ligadas"], rel["recebidas"]) == (1, 1)
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "recebida" and m["recebida_em"] == "2023-05-03"
    assert [r[0] for r in conn.execute("SELECT idmov FROM notas_fiscais")] == [200]


def test_centro_anterior_do_cadastro_vale_para_nota_antiga(conn, cid, tmp_path):
    """O RM trocou os centros por volta de 2024: nota antiga no centro velho casa se o cadastro o lista."""
    conn.execute("UPDATE contratos SET centro_custo_rm='4.004.004', centros_custo_anteriores_rm='[\"6.004.003\"]' "
                 "WHERE id=?", (cid,)); conn.commit()
    mid = _medicao(conn, cid, 1, 403_665_96, comp="2022-07")
    nfs = [_nf(300, 403665.96, emissao="2022-08-25T00:00:00-04:00", centro_custo="6.004.003")]
    assert conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, []))["ligadas"] == 1
    assert _regras(conn, mid) == [conciliacao.REGRA]


def test_nota_fora_da_cobranca_com_valor_exato_nao_vira_opcao(conn, cid, tmp_path):
    """Issue #598: so' nota de cobranca ao orgao (`diretoria.CODTMV_COBRANCA`) liga. Nota 2.2.15 (fornecedor) do
    centro da obra, na janela e com o valor exato, nao vira opcao; nem nota sem tipo."""
    mid = _medicao(conn, cid, 12, 461_900_00, comp="2025-03")
    fornecedor = dict(_nf(100, 461900.0, emissao=EMISSAO), CODTMV="2.2.15")
    sem_tipo = {k: v for k, v in _nf(101, 461900.0, emissao=EMISSAO).items() if k != "CODTMV"}
    _carregar(conn, tmp_path, [fornecedor, sem_tipo], [_baixa(1, 100, 461900.0, 461900.0, 1, PAGO)])
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["sem_nota"]) == (0, 1)
    m = medicoes.detalhe(conn, mid)
    assert m["estado"] == "protocolada" and _regras(conn, mid) == []


def test_nota_antiga_fora_da_cobranca_nao_liga_nem_entra_no_banco(conn, cid, tmp_path):
    """Issue #598, fase 2 (DASH12 traz todo 2.2.%): nota 2.2.15 ou sem tipo nao liga; a 2.2.16 do mesmo valor liga."""
    mid = _medicao(conn, cid, 3, 800_00, comp="2023-03")
    emissao = "2023-04-12T00:00:00-04:00"
    nfs = [dict(_nf(200, 800.0, emissao=emissao), CODTMV="2.2.15"),
           {k: v for k, v in _nf(201, 800.0, emissao=emissao).items() if k != "CODTMV"}]
    rel = conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, []))
    assert (rel["ligadas"], rel["sem_nota"]) == (0, 1)
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 0
    nfs.append(dict(_nf(202, 800.0, emissao=emissao), CODTMV="2.2.16"))
    assert conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, []))["ligadas"] == 1
    assert [r[0] for r in conn.execute("SELECT idmov FROM notas_fiscais")] == [202]
    assert _regras(conn, mid) == [conciliacao.REGRA]


def _declarar_tipos_extras(conn, contrato_id, *tipos):
    conn.execute("UPDATE contratos SET tipos_cobranca_extras_rm=? WHERE id=?", (json.dumps(list(tipos)), contrato_id))
    conn.commit()


def test_nota_de_tipo_extra_so_e_opcao_da_medicao_da_obra_que_o_declara(conn, cid, tmp_path):
    """docs/adr/0015: a nota 2.2.03 na janela e com o valor exato vira opcao so' da medicao do contrato cujo cadastro
    declara o tipo. Duas obras da mesma coligada, sem centro, com medicao do mesmo valor: com um tipo da lista geral as
    duas ficariam ambiguas; com o 2.2.03 declarado numa so', ela liga sozinha e a outra fica sem nota."""
    from app import contratos
    outra = contratos.criar(conn, 1, {"orgao": "SINFRA", "numero_instrumento": "CT 10", "objeto": "Obra 3",
                                      "valor_original_centavos": 100_000_00})
    da_obra = _medicao(conn, cid, 12, 461_900_01, comp="2025-03")
    da_outra = _medicao(conn, outra, 7, 461_900_01, comp="2025-03")
    nota = dict(_nf(100, 461900.01, emissao=EMISSAO), CODTMV="2.2.03")
    _carregar(conn, tmp_path, [nota], [_baixa(1, 100, 430000.01, 430000.01, 1, PAGO)])
    rel = conciliacao.conciliar(conn, 1, ensaio=False)          # ninguem declara: a nota nao e' opcao de ninguem
    assert (rel["ligadas"], rel["sem_nota"], rel["ambiguas"]) == (0, 2, 0)
    _declarar_tipos_extras(conn, cid, "2.2.03")
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["recebidas"], rel["sem_nota"], rel["ambiguas"]) == (1, 1, 1, 0)
    assert _regras(conn, da_obra) == [conciliacao.REGRA] and _regras(conn, da_outra) == []
    assert medicoes.detalhe(conn, da_obra)["estado"] == "recebida"


def test_nota_antiga_de_tipo_extra_so_entra_no_banco_pela_obra_que_o_declara(conn, cid, tmp_path):
    """docs/adr/0015, fase 2 (DASH12): a 2.2.03 antiga so' liga, e so' entao entra no banco, com o contrato declarando."""
    mid = _medicao(conn, cid, 3, 800_01, comp="2023-03")
    nfs = [dict(_nf(200, 800.01, emissao="2023-04-12T00:00:00-04:00"), CODTMV="2.2.03")]
    assert conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, []))["ligadas"] == 0
    assert conn.execute("SELECT COUNT(*) FROM notas_fiscais").fetchone()[0] == 0
    _declarar_tipos_extras(conn, cid, "2.2.03")
    assert conciliacao.conciliar(conn, 1, ensaio=False, antigas=(nfs, []))["ligadas"] == 1
    assert [tuple(r) for r in conn.execute("SELECT idmov, codtmv FROM notas_fiscais")] == [(200, "2.2.03")]
    assert _regras(conn, mid) == [conciliacao.REGRA]


def test_corte_fecha_o_legado_protocolado_ate_a_data(conn, cid, tmp_path):
    antiga = _medicao(conn, cid, 1, 500_00, comp="2025-03")          # protocolo 2025-03-28
    depois = _medicao(conn, cid, 2, 700_00, comp="2026-10")          # competencia depois do corte do RM
    rel = conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)
    assert (rel["fechadas"], rel["valor_centavos"]) == (1, 500_00)
    a = medicoes.detalhe(conn, antiga)
    assert a["estado"] == "recebida" and a["recebida_em"] is None and "corte de 22/09/2026" in a["motivo_represamento"]
    assert medicoes.detalhe(conn, depois)["estado"] == "protocolada"


def test_corte_grava_a_origem_e_nao_conta_como_recebimento_a_mao(conn, cid, tmp_path, monkeypatch):
    """Issue #203 (gate Sol S2): o corte se reconhece pela origem que o servidor grava, nao pelo texto do motivo."""
    monkeypatch.setattr(conciliacao, "MOTIVO_CORTE", "fechada no corte de {data}")
    antiga = _medicao(conn, cid, 1, 500_00, comp="2025-03")
    conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)
    assert medicoes.detalhe(conn, antiga)["estado"] == "recebida"
    assert conciliacao.recebidas_a_mao(conn) == set()


def _par_absorvido(conn, cid, numero=3, comp="2025-03"):
    """Issue #589: execucao (R$ 1.000,01) e reajuste negativo (-R$ 10,01) no mesmo espelho vigente; o protocolo da
    execucao leva o reajuste a protocolada."""
    ex = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": numero, "tipo": "execucao", "competencia": comp})
    medicoes.definir_valor(conn, 1, ex, "protocolado", 1_000_01, "manual")
    rj = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": numero, "tipo": "reajuste", "competencia": comp,
                                  "valor_centavos": -10_01})
    eid = conn.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                       "regra_sha256, criado_por) VALUES (?, ?, ?, 1, 'vigente', '{}', '[]', 'x', 1)",
                       (cid, numero, comp)).lastrowid
    conn.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos, valor_com_sinal_centavos) "
                 "VALUES (?,?,100001,100001), (?,?,NULL,-1001)", (eid, ex, eid, rj))
    conn.commit()
    medicoes.registrar_protocolo(conn, 1, ex, f"{comp}-28", "CT-1", None, "manual")
    assert medicoes.detalhe(conn, rj)["estado"] == "protocolada"
    return ex, rj


def test_corte_fecha_o_reajuste_absorvido_pela_execucao_e_nao_aborta(conn, cid, tmp_path):
    """Revisor da PR #608 (rodada 2, critico): o reajuste absorvido (pedido manual) entra na consulta do corte, mas fecha
    pela execucao; o corte nao aborta e conta o valor do par uma vez."""
    ex, rj = _par_absorvido(conn, cid)
    rel = conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)
    assert (rel["fechadas"], rel["valor_centavos"]) == (1, 990_00)
    assert [medicoes.detalhe(conn, m)["estado"] for m in (ex, rj)] == ["recebida", "recebida"]


def test_corte_com_a_execucao_fora_deixa_o_reajuste_absorvido_com_ela(conn, cid, tmp_path):
    """Variante: a execucao do espelho fica fora do corte; o reajuste absorvido tambem fica (segue a execucao), sem
    abortar o corte das outras medicoes."""
    ex, rj = _par_absorvido(conn, cid)
    conn.execute("UPDATE medicoes SET valor_protocolado_origem='espelho' WHERE id=?", (ex,))
    conn.commit()
    antiga = _medicao(conn, cid, 1, 500_00, comp="2025-03")
    rel = conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)
    assert (rel["fechadas"], rel["valor_centavos"]) == (1, 500_00)
    assert [medicoes.detalhe(conn, m)["estado"] for m in (ex, rj, antiga)] == ["protocolada", "protocolada", "recebida"]


def _corrigir(conn, **op):
    rel = correcao_medicoes.executar(conn, 1, [{"fonte": "documento de exemplo", **op}], ensaio=False)
    assert rel["feitos"] == 1, rel


def test_rodar_de_novo_nao_religa_a_nota_que_a_correcao_desligou(conn, cid, tmp_path):
    """A nota desligada a' mao so' volta por quem confere o documento, aqui como no casador da rodada."""
    mid = _medicao(conn, cid, 12, 500_01, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(100, 500.01, emissao=EMISSAO)], [])
    rel = conciliacao.conciliar(conn, 1, ensaio=True)
    assert len(rel["medicoes"]) == 1 and "medição 12 de execução (2025-03)" in rel["medicoes"][0]
    assert "NF 0000000100" in rel["medicoes"][0] and "R$ 500,01" in rel["medicoes"][0], rel["medicoes"]
    assert "recebida" not in rel["medicoes"][0]
    assert conciliacao.conciliar(conn, 1, ensaio=False)["ligadas"] == 1
    _corrigir(conn, operacao="desligar_nf", medicao_id=mid, nf=100)
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["sem_nota"]) == (0, 1) and medicoes.detalhe(conn, mid)["notas"] == []


@pytest.mark.parametrize("de_outra", [True, False], ids=["desligada de outra medicao", "desligada da propria medicao"])
def test_nota_desligada_continua_contando_como_duvida(conn, cid, tmp_path, de_outra):
    """Duas notas do mesmo valor: desligar uma a' mao nao faz da outra a unica opcao. Ligar por eliminacao daria a
    medicao como recebida por uma nota que ninguem conferiu."""
    mid = _medicao(conn, cid, 1, 500_01, comp="2025-03")
    longe = _medicao(conn, cid, 9, 500_01, comp="2025-11")          # a janela dela nao alcanca as notas
    conn.execute("UPDATE medicao_protocolos SET data='2025-12-02' WHERE medicao_id=?", (longe,))
    conn.commit()
    _carregar(conn, tmp_path, [_nf(501, 500.01, emissao=EMISSAO), _nf(502, 500.01, emissao=EMISSAO)],
              [_baixa(9, 502, 460.0, 460.0, 1, PAGO)])
    assert conciliacao.conciliar(conn, 1, ensaio=True)["ambiguas"] == 1
    alvo = longe if de_outra else mid
    _ligar(conn, alvo, 501)
    _corrigir(conn, operacao="desligar_nf", medicao_id=alvo, nf=501)
    rel = conciliacao.conciliar(conn, 1, ensaio=False)
    assert (rel["ligadas"], rel["ambiguas"], rel["medicoes"]) == (0, 1, []), rel
    m = medicoes.detalhe(conn, mid)
    assert (m["estado"], m["notas"]) == ("protocolada", [])


def test_nota_antiga_nao_liga_por_eliminacao_da_que_a_correcao_desligou(conn, cid, tmp_path):
    """Nas notas antigas do RM, a que ja' entrou no banco e foi desligada a' mao tambem segue como opcao."""
    emissao = "2023-04-12T00:00:00-04:00"
    mid = _medicao(conn, cid, 3, 800_01, comp="2023-03")
    primeira, outra = _nf(200, 800.01, emissao=emissao), _nf(201, 800.01, emissao=emissao)
    assert conciliacao.conciliar(conn, 1, ensaio=False, antigas=([primeira], []))["ligadas"] == 1
    _corrigir(conn, operacao="desligar_nf", medicao_id=mid, nf=200)
    rel = conciliacao.conciliar(conn, 1, ensaio=False, antigas=([primeira], []))
    assert (rel["ligadas"], rel["sem_nota"]) == (0, 1), rel
    rel = conciliacao.conciliar(conn, 1, ensaio=False, antigas=([primeira, outra], []))
    assert (rel["ligadas"], rel["ambiguas"]) == (0, 1), rel
    assert [r[0] for r in conn.execute("SELECT idmov FROM notas_fiscais")] == [200]


def test_ensaio_da_conciliacao_diz_qual_medicao_vira_recebida(conn, cid, tmp_path):
    for numero, valor in ((1, 500_01), (2, 700_03)):
        _medicao(conn, cid, numero, valor, comp="2025-03")
    _carregar(conn, tmp_path, [_nf(501, 500.01, emissao=EMISSAO), _nf(502, 700.03, emissao=EMISSAO)],
              [_baixa(9, 502, 640.0, 640.0, 1, PAGO)])
    rel = conciliacao.conciliar(conn, 1, ensaio=True)
    assert (rel["ligadas"], rel["recebidas"]) == (2, 1)
    assert [x.partition(" (2025-03): ")[2] for x in rel["medicoes"]] == [
        "NF 0000000501 (R$ 500,01)", f"NF 0000000502 (R$ 700,03); recebida em {PAGO[8:10]}/{PAGO[5:7]}/{PAGO[:4]}"]
    for linha in rel["medicoes"]:
        linha.encode("cp1252")          # o console do servidor Windows: o que ele nao tem sai "?", que se le como duvida


def test_corte_de_novo_nao_fecha_a_medicao_com_recebimento_desfeito(conn, cid, tmp_path, capsys):
    desfeita, outra = _medicao(conn, cid, 1, 500_01, comp="2025-03"), _medicao(conn, cid, 2, 700_03, comp="2025-04")
    rel = conciliacao.cortar(conn, 1, "2026-09-22", ensaio=True)
    assert rel["fechadas"] == 2 and ["medição 1 de execução (2025-03)" in x for x in rel["medicoes"]] == [True, False]
    assert conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)["fechadas"] == 2
    for mid in (desfeita, outra):
        _corrigir(conn, operacao="desfazer_recebimento", medicao_id=mid, motivo="a carta de cobrança ainda a cobra")
    nova = _medicao(conn, cid, 3, 900_01, comp="2025-05")
    rel = conciliacao.cortar(conn, 1, "2026-09-22", ensaio=False)
    assert (rel["fechadas"], rel["recebimento_desfeito"]) == (1, 2)
    assert [medicoes.detalhe(conn, m)["estado"] for m in (desfeita, outra, nova)] == ["protocolada", "protocolada", "recebida"]
    assert cli.main(["conciliacao", "corte", "--data", "2026-09-22", "--ensaio", "--usuario", conn.execute(
        "SELECT email FROM usuarios WHERE id=1").fetchone()[0]]) == 0
    saida = capsys.readouterr().out
    assert "2 ficam fora: o recebimento delas foi desfeito pela correção de cadastro" in saida
    assert [x.split(": ")[1] for x in saida.splitlines() if "fica fora " in x] == [
        "medição 1 de execução (2025-03)", "medição 2 de execução (2025-04)"]


def test_corte_le_a_data_sem_hifen_como_a_mesma_data(conn, cid, tmp_path):
    antiga = _medicao(conn, cid, 1, 500_01, comp="2025-03")
    depois = _medicao(conn, cid, 2, 700_03, comp="2025-04")
    conn.execute("UPDATE medicao_protocolos SET data='2026-12-20' WHERE medicao_id=?", (depois,))
    conn.commit()
    rel = conciliacao.cortar(conn, 1, "20260922", ensaio=False)
    assert (rel["data"], rel["fechadas"]) == ("2026-09-22", 1)
    assert [medicoes.detalhe(conn, m)["estado"] for m in (antiga, depois)] == ["recebida", "protocolada"]

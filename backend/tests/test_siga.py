"""Leituras do monitor do SIGA (issue #327): derivacoes, gravacao idempotente, vinculo por numero igual e atraso.

Processos, setores e pessoas sao ficticios (repositorio publico): "Fulano", "Beltrano", "Sicrana"."""
import datetime
import subprocess
from types import SimpleNamespace

import pytest

from app import auth, db, siga, tempo
from tests.test_velocidade_leitura import passos_do_sqlite

UTC = datetime.timezone.utc
CUIABA = datetime.timezone(datetime.timedelta(hours=-4))


@pytest.fixture(autouse=True)
def relogio(monkeypatch):
    """Agora = quarta-feira, 28/10/2026, 16h em Cuiaba: as leituras dos testes nao ficam no futuro."""
    monkeypatch.setattr(tempo, "agora_utc", lambda: datetime.datetime(2026, 10, 28, 20, 0, tzinfo=UTC))


def _mov(data, evento, at_lotacao="", at_pessoa="", cad_lotacao="", cad_pessoa=""):
    return {"data": data, "evento": evento, "cad_lotacao": cad_lotacao, "cad_pessoa": cad_pessoa,
            "at_lotacao": at_lotacao, "at_pessoa": at_pessoa}


# --- derivacoes -------------------------------------------------------------------------------------------

SITUACAO_COFIN = "1º Volume - Arquivado [PROTOC, [Y]] | 2º Volume - Aguardando Andamento [COFIN, [X]]"
MOVS = [
    _mov("2026-10-01 08:10:00", "Cadastro", at_lotacao="PROTOC/ORGAO", at_pessoa="Beltrano"),
    _mov("2026-10-02 09:00:00", "Transferência", at_lotacao="COFIN/ORGAO"),
    _mov("2026-10-19 10:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano"),
    _mov("2026-10-28 09:30:00", "Despacho", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano"),
    _mov("2026-10-28 10:00:00", "Recebimento Cancelado", at_lotacao="COFIN/ORGAO", at_pessoa="Sicrana"),
]


def test_derivacoes_do_processo_com_recebimento_no_setor():
    d = siga.derivar(SITUACAO_COFIN, MOVS, datetime.date(2026, 10, 28))
    assert d["setor"] == "COFIN"                 # ultimo volume, primeiro nome entre colchetes
    assert d["caixa_entrada"] is False
    assert d["com_quem"] == "Fulano"             # o Recebimento cancelado (Sicrana) nao conta
    assert d["desde"] == "2026-10-02 09:00:00"   # a Transferencia que o levou ao setor, nao o Recebimento (#650)
    assert d["dias_uteis"] == 17                 # 02/10 a 27/10, sem o feriado de 12/10
    assert d["hoje"] == 1                        # o cancelado de hoje tambem nao conta
    assert d["ultima"]["evento"] == "Despacho"
    assert d["dias_sem_movimentacao"] == 0       # o despacho e' de hoje
    assert d["protocolado_em"] == "2026-10-01 08:10:00"


def test_dias_sem_movimentacao_contam_da_ultima_movimentacao_fora_marcacao_e_anotacao():
    """#840: no setor ha' 17 dias uteis, mas a ultima movimentacao (o Despacho de 28/10) e' a mesma da coluna "Ultima
    movimentacao"; Marcacao e Anotacao depois dela nao contam, nem como "andou hoje"."""
    movs = [*MOVS, _mov("2026-11-05 15:00:00", "Marcação", at_lotacao="COFIN/ORGAO"),
            _mov("2026-11-12 08:00:00", "Anotação", at_lotacao="COFIN/ORGAO")]
    d = siga.derivar(SITUACAO_COFIN, movs, datetime.date(2026, 11, 12))
    assert d["ultima"]["evento"] == "Despacho" and d["hoje"] == 0
    assert d["dias_uteis"] == 27                 # no setor desde 02/10: so' informacao
    assert d["dias_sem_movimentacao"] == 10      # 28, 29, 30/10, 3 a 6/11, 9, 10 e 11/11 (02/11 e' feriado)
    assert siga.parado(d) == "critico"
    assert siga.parado(siga.derivar(SITUACAO_COFIN, movs, datetime.date(2026, 11, 11))) == "breve"


def test_mais_parado_e_o_de_mais_dias_sem_movimentacao_nao_o_de_mais_tempo_no_setor():
    """#840: a ordem da tela, da aba do contratante e a posicao na medicao seguem os dias sem movimentacao; empate,
    a ultima movimentacao mais antiga; sem movimentacao nenhuma, no fim."""
    antigo_no_setor = {"processo_id": 1, "dias_uteis": 30, "dias_sem_movimentacao": 1, "ultima_em": "2026-10-27"}
    parado = {"processo_id": 2, "dias_uteis": 6, "dias_sem_movimentacao": 6, "ultima_em": "2026-10-20"}
    empate = {"processo_id": 3, "dias_uteis": 6, "dias_sem_movimentacao": 6, "ultima_em": "2026-10-19"}
    sem = {"processo_id": 4, "dias_uteis": None, "dias_sem_movimentacao": None, "ultima_em": None}
    ordem = sorted([sem, antigo_no_setor, parado, empate], key=siga._mais_parado)
    assert [p["processo_id"] for p in ordem] == [3, 2, 1, 4]
    assert siga.mais_parado([antigo_no_setor, parado]) is parado


def test_processo_que_entrou_no_setor_ha_5_dias_e_andou_ontem_nao_esta_parado():
    """#840, primeiro criterio: entrou no setor ha' 5 dias uteis, recebimento ontem: 1 dia util sem movimentacao, em
    andamento, sem aviso de atencao."""
    movs = [_mov("2026-10-20 09:00:00", "Transferência", at_lotacao="COFIN/ORGAO"),
            _mov("2026-10-26 14:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano")]
    d = siga.derivar(SITUACAO_COFIN, movs, datetime.date(2026, 10, 27))
    assert (d["dias_uteis"], d["dias_sem_movimentacao"], siga.parado(d)) == (5, 1, "andamento")


def test_dias_uteis_descontam_o_feriado_nacional():
    # 05/10 a 13/10/2026: 7 dias de semana, mas 12/10 e' feriado nacional
    movs = [_mov("2026-10-05 10:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano")]
    d = siga.derivar("2º Volume - Aguardando Andamento [COFIN, [X]]", movs, datetime.date(2026, 10, 14))
    assert d["dias_uteis"] == 6


@pytest.mark.parametrize("evento", [
    "Despacho | devolver à empresa: a nota foi cancelada, apresentar outra", "Juntada | Anotação de Responsabilidade Técnica",
    "Despacho | marcação da vistoria", "Despacho | recebimento da nota"])
def test_o_texto_do_andamento_nao_muda_o_tipo_dele(evento):
    """O que o orgao escreve depois da barra e' texto: cancelada, Marcacao e Anotacao sao o nome do evento."""
    movs = [_mov("2026-10-05 10:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-28 08:00:00", evento, at_lotacao="COFIN/ORGAO", at_pessoa="Sicrana")]
    d = siga.derivar(SITUACAO_COFIN, movs, datetime.date(2026, 10, 28))
    assert (d["hoje"], d["dias_sem_movimentacao"], d["com_quem"]) == (1, 0, "Fulano")
    assert siga.movimentacao_depois(movs, "2026-10-20 12:00:00")["evento"] == evento
    assert siga.tipo_da_movimentacao(evento) in ("outras", "juntada")


def test_caixa_de_entrada_conta_desde_a_ultima_transferencia():
    situacao = "1º Volume - Caixa de Entrada [COFIN, [X]]"
    movs = [_mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-20 08:00:00", "Transferência", at_lotacao="COFIN/ORGAO"),
            _mov("2026-10-21 08:00:00", "Transferência Cancelada", at_lotacao="COFIN/ORGAO")]
    d = siga.derivar(situacao, movs, datetime.date(2026, 10, 22))
    assert d["caixa_entrada"] is True and d["setor"] == "COFIN" and d["com_quem"] == ""
    assert d["desde"] == "2026-10-20 08:00:00" and d["dias_uteis"] == 2


def test_caixa_de_entrada_ignora_recebimento_antigo_no_mesmo_setor():
    # recebido no COFIN em 01/10, foi ao GABIN, voltou ao COFIN por Transferencia em 26/10 e ninguem recebeu ainda
    situacao = "2º Volume - Caixa de Entrada [COFIN, [X]]"
    movs = [_mov("2026-10-01 09:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-10 09:00:00", "Transferência", at_lotacao="GABIN/ORGAO"),
            _mov("2026-10-13 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Beltrano"),
            _mov("2026-10-26 09:00:00", "Transferência", at_lotacao="COFIN/ORGAO")]
    d = siga.derivar(situacao, movs, datetime.date(2026, 10, 28))
    assert (d["com_quem"], d["desde"], d["dias_uteis"]) == ("", "2026-10-26 09:00:00", 2)


def test_caixa_de_entrada_sem_transferencia_conta_da_movimentacao_mais_recente():
    movs = [_mov("2026-10-01 09:00:00", "Cadastro", at_lotacao="COFIN/ORGAO"),
            _mov("2026-10-26 09:00:00", "Despacho", at_lotacao="COFIN/ORGAO")]
    d = siga.derivar("1º Volume - Caixa de Entrada [COFIN, [X]]", movs, datetime.date(2026, 10, 28))
    assert d["desde"] == "2026-10-26 09:00:00" and d["protocolado_em"] == "2026-10-01 09:00:00"


def test_recebimento_casa_a_sigla_inteira_do_setor():
    movs = [_mov("2026-10-01 09:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-20 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Beltrano")]
    d = siga.derivar("1º Volume - Aguardando Andamento [GAB, [X]]", movs, datetime.date(2026, 10, 28))
    assert d["setor"] == "GAB" and d["com_quem"] == "" and d["desde"] == "2026-10-01 09:00:00"
    d = siga.derivar("1º Volume - Aguardando Andamento [GABIN, [X]]", movs, datetime.date(2026, 10, 28))
    assert d["com_quem"] == "Beltrano"


def test_sem_recebimento_no_setor_conta_desde_a_movimentacao_mais_antiga():
    movs = [_mov("2026-10-02 08:00:00", "Recebimento", at_lotacao="PROTOC/ORGAO", at_pessoa="Beltrano"),
            _mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO")]
    d = siga.derivar("1º Volume - Aguardando Andamento [GABIN, [X]]", movs, datetime.date(2026, 10, 2))
    assert d["setor"] == "GABIN" and d["com_quem"] == ""
    assert d["desde"] == "2026-10-01 08:00:00" and d["dias_uteis"] == 1


# issue #650: "No setor ha'" conta da entrada no setor atual; Marcacao e Anotacao nao sao a ultima movimentacao
SITUACAO_GABIN = "1º Volume - Aguardando Andamento [GABIN, [X]]"


def test_varios_recebimentos_no_mesmo_setor_contam_da_primeira_entrada():
    movs = [_mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-05 09:00:00", "Transferência", at_lotacao="GABIN/ORGAO"),
            _mov("2026-10-06 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-20 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Beltrano"),
            _mov("2026-10-26 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Sicrana")]
    d = siga.derivar(SITUACAO_GABIN, movs, datetime.date(2026, 10, 28))
    assert d["desde"] == "2026-10-05 09:00:00"   # a Transferencia que o levou ao setor
    assert d["dias_uteis"] == 16                 # 05/10 a 27/10, sem o feriado de 12/10
    assert d["com_quem"] == "Sicrana"            # quem recebeu por ultimo
    # sem a Transferencia gravada, vale o primeiro Recebimento da permanencia
    d = siga.derivar(SITUACAO_GABIN, [movs[0], *movs[2:]], datetime.date(2026, 10, 28))
    assert d["desde"] == "2026-10-06 09:00:00" and d["dias_uteis"] == 15


def test_processo_que_saiu_e_voltou_ao_setor_conta_da_volta():
    movs = [_mov("2026-10-01 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-08 09:00:00", "Transferência", at_lotacao="COFIN/ORGAO"),
            _mov("2026-10-09 09:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Beltrano"),
            _mov("2026-10-21 09:00:00", "Transferência", at_lotacao="GABIN/ORGAO"),
            _mov("2026-10-22 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-26 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Sicrana")]
    d = siga.derivar(SITUACAO_GABIN, movs, datetime.date(2026, 10, 28))
    assert d["desde"] == "2026-10-21 09:00:00" and d["dias_uteis"] == 5     # 21, 22, 23, 26 e 27/10
    # juntada ou despacho no meio da permanencia nao recomeca a conta
    movs.append(_mov("2026-10-27 09:00:00", "Juntada", at_lotacao="OUTRO/ORGAO"))
    assert siga.derivar(SITUACAO_GABIN, movs, datetime.date(2026, 10, 28))["desde"] == "2026-10-21 09:00:00"


def test_sigla_do_setor_escrita_sem_espaco_nao_quebra_a_permanencia():
    # o SIGA escreve o mesmo setor com e sem espaco ("ALFA I" e "ALFAI"); "ALFA II" e' outro setor
    situacao = "1º Volume - Aguardando Andamento [ALFA I, [X]]"
    movs = [_mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-05 09:00:00", "Transferência", at_lotacao="ALFA I/ORGAO"),
            _mov("2026-10-06 09:00:00", "Recebimento", at_lotacao="ALFA I/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-13 09:00:00", "Transferência", at_lotacao="ALFA I/ORGAO", cad_lotacao="ALFA I/ORGAO"),
            _mov("2026-10-14 09:00:00", "Recebimento", at_lotacao="ALFA I/ORGAO", at_pessoa="Beltrano"),
            _mov("2026-10-19 09:00:00", "Transferência", at_lotacao="ALFAI/ORGAO", cad_lotacao="ALFA I/ORGAO"),
            _mov("2026-10-20 09:00:00", "Recebimento", at_lotacao="alfai/ORGAO", at_pessoa="Sicrana")]
    d = siga.derivar(situacao, movs, datetime.date(2026, 10, 28))
    assert d["desde"] == "2026-10-05 09:00:00" and d["dias_uteis"] == 16
    assert d["com_quem"] == "Sicrana"            # o recebimento escrito sem espaco tambem e' do setor
    # "ALFA II" continua sendo outro setor: a ida para la' encerra a permanencia
    movs += [_mov("2026-10-21 09:00:00", "Transferência", at_lotacao="ALFA II/ORGAO"),
             _mov("2026-10-23 09:00:00", "Transferência", at_lotacao="ALFA I/ORGAO"),
             _mov("2026-10-26 09:00:00", "Recebimento", at_lotacao="ALFAI/ORGAO", at_pessoa="Fulano")]
    d = siga.derivar(situacao, movs, datetime.date(2026, 10, 28))
    assert (d["desde"], d["dias_uteis"], d["com_quem"]) == ("2026-10-23 09:00:00", 3, "Fulano")


def test_caixa_de_entrada_com_duas_transferencias_ao_setor_conta_da_primeira():
    movs = [_mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-19 08:00:00", "Transferência", at_lotacao="GABIN/ORGAO"),
            _mov("2026-10-23 08:00:00", "Transferência", at_lotacao="GABIN/ORGAO")]
    d = siga.derivar("1º Volume - Caixa de Entrada [GABIN, [X]]", movs, datetime.date(2026, 10, 28))
    assert (d["com_quem"], d["desde"], d["dias_uteis"]) == ("", "2026-10-19 08:00:00", 7)


def test_ultima_movimentacao_nao_e_marcacao_nem_anotacao():
    movs = [_mov("2026-10-01 08:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
            _mov("2026-10-20 09:00:00", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Fulano"),
            _mov("2026-10-26 09:00:00", "Marcação", at_lotacao="GABIN/ORGAO"),
            _mov("2026-10-27 09:00:00", "Anotação | texto", at_lotacao="GABIN/ORGAO")]
    d = siga.derivar(SITUACAO_GABIN, movs, datetime.date(2026, 10, 28))
    assert d["ultima"]["evento"] == "Recebimento" and d["ultima"]["data"] == "2026-10-20 09:00:00"
    assert d["protocolado_em"] == "2026-10-01 08:00:00"
    so_marcacao = [_mov("2026-10-26 09:00:00", "Marcação", at_lotacao="GABIN/ORGAO")]
    d = siga.derivar(SITUACAO_GABIN, so_marcacao, datetime.date(2026, 10, 28))
    assert d["ultima"] is None and d["protocolado_em"] == "2026-10-26 09:00:00"


def test_processo_sem_movimentacao_nao_quebra():
    d = siga.derivar(None, [], datetime.date(2026, 10, 2))
    assert d == {"setor": "", "caixa_entrada": False, "com_quem": "", "desde": None, "dias_uteis": None,
                 "dias_sem_movimentacao": None, "hoje": 0, "ultima": None, "protocolado_em": None,
                 "sobrestado": False}
    assert siga.parado(d) is None


# --- atraso -----------------------------------------------------------------------------------------------

def _cuiaba(ano, mes, dia, hora, minuto=0):
    return datetime.datetime(ano, mes, dia, hora, minuto, tzinfo=CUIABA).astimezone(UTC)


def _banco(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def test_atrasado_nos_quatro_casos():
    terca_11h = _cuiaba(2026, 10, 27, 11)
    assert siga.atrasado(_banco(_cuiaba(2026, 10, 27, 8)), terca_11h) is True
    assert siga.atrasado(_banco(_cuiaba(2026, 10, 27, 10)), terca_11h) is False
    assert siga.atrasado(_banco(_cuiaba(2026, 10, 23, 8)), _cuiaba(2026, 10, 25, 11)) is False   # domingo
    assert siga.atrasado(_banco(_cuiaba(2026, 10, 27, 8)), _cuiaba(2026, 10, 27, 18)) is False   # fora do horario
    assert siga.atrasado(_banco(_cuiaba(2026, 10, 9, 8)), _cuiaba(2026, 10, 12, 11)) is False    # feriado nacional
    assert siga.atrasado(None, terca_11h) is False                                               # nunca leu


def test_atraso_conta_das_8h_quando_a_ultima_leitura_e_de_ontem():
    ontem_17h30 = _banco(_cuiaba(2026, 10, 26, 17, 30))
    assert siga.atrasado(ontem_17h30, _cuiaba(2026, 10, 27, 8, 5)) is False      # antes da primeira rodada do dia
    assert siga.atrasado(ontem_17h30, _cuiaba(2026, 10, 27, 10, 1)) is True       # duas horas de janela sem leitura


# --- gravacao e vinculo -----------------------------------------------------------------------------------

@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    yield c
    c.close()


def _leitura(numero="ORGAO-PRO-2026/00010", codigo="ABC123"):
    return [{"codigo": codigo, "numero": numero, "nome": "Processo Alfa", "situacao": SITUACAO_COFIN,
             "movimentacoes": [{**m, "data": _br(m["data"])} for m in MOVS]},
            {"codigo": None, "numero": "ORGAO-PRO-2026/00011", "nome": "Processo Beta",
             "situacao": "1º Volume - Caixa de Entrada [GABIN, [X]]",
             "movimentacoes": [{**_mov("2026-10-20 08:00:00", "Transferência", at_lotacao="GABIN/ORGAO"),
                                "data": "20/10/2026 08:00:00"}]}]


def _br(iso):
    d = datetime.datetime.strptime(iso, "%Y-%m-%d %H:%M:%S")
    return d.strftime("%d/%m/%Y %H:%M:%S")


def _conta(conn, tabela):
    return conn.execute(f"SELECT COUNT(*) FROM {tabela}").fetchone()[0]


def test_gravacao_e_idempotente(conn):
    lido = _cuiaba(2026, 10, 28, 11)
    assert siga.gravar_leitura(conn, lido, _leitura()) == {"gravados": 2, "novas_movimentacoes": 6}
    assert siga.gravar_leitura(conn, lido, _leitura()) == {"gravados": 2, "novas_movimentacoes": 0}
    assert _conta(conn, "siga_processos") == 2 and _conta(conn, "siga_leituras") == 2
    assert _conta(conn, "siga_movimentacoes") == 6
    # rodada nova: leitura nova, so' a movimentacao que ainda nao existia
    proc = _leitura()
    proc[1]["movimentacoes"].append({**_mov("", "Recebimento", at_lotacao="GABIN/ORGAO", at_pessoa="Beltrano"),
                                     "data": "28/10/2026 11:05:00"})
    assert siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11, 15), proc)["novas_movimentacoes"] == 1
    assert _conta(conn, "siga_leituras") == 4 and _conta(conn, "siga_movimentacoes") == 7
    assert conn.execute("SELECT data FROM siga_movimentacoes WHERE at_pessoa='Beltrano' AND evento='Recebimento'"
                        ).fetchone()[0] == "2026-10-28 11:05:00"
    assert conn.execute("SELECT lido_em FROM siga_leituras ORDER BY id").fetchone()[0] == "2026-10-28 15:00:00"


def test_processo_e_identificado_pelo_codigo_ou_pelo_numero(conn):
    lido = _cuiaba(2026, 10, 28, 11)
    siga.gravar_leitura(conn, lido, [{"codigo": None, "numero": "ORGAO-PRO-2026/00010", "nome": None,
                                      "situacao": None, "movimentacoes": []}])
    # o mesmo processo, agora com o codigo e o numero escrito de outro jeito: ganha o codigo e o nome
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 12), [
        {"codigo": "ABC123", "numero": "orgao-pro-2026/00010 ", "nome": "Processo Alfa", "situacao": None,
         "movimentacoes": []}])
    # e so' pelo numero, com tabulacao e espaco nao separavel no meio (texto raspado do SIGA)
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 12, 30), [
        {"codigo": None, "numero": "ORGAO-PRO-2026/\t00010", "nome": None, "situacao": None, "movimentacoes": []},
        {"codigo": None, "numero": "ORGAO-PRO-\u00a02026/00010", "nome": None, "situacao": None,
         "movimentacoes": []}])
    # e depois so' pelo codigo
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 13), [
        {"codigo": "ABC123", "numero": None, "nome": "Outro nome", "situacao": None, "movimentacoes": []}])
    assert [tuple(r) for r in conn.execute("SELECT codigo, numero, nome FROM siga_processos")] == [
        ("ABC123", "ORGAO-PRO-2026/00010", "Processo Alfa")]
    assert siga.processos_para_o_robo(conn) == [
        {"codigo": "ABC123", "numero": "ORGAO-PRO-2026/00010", "nome": "Processo Alfa"}]


def test_processo_sem_codigo_e_sem_numero_e_recusado_sem_gravar_nada(conn):
    with pytest.raises(ValueError, match="código ou o número"):
        siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), [
            *_leitura(), {"codigo": "", "numero": "  ", "nome": "x", "situacao": None, "movimentacoes": []}])
    assert _conta(conn, "siga_processos") == 0


def test_leitura_com_data_no_futuro_e_recusada(conn):
    with pytest.raises(ValueError, match="no futuro"):
        siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 16, 11), _leitura())
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 16, 9), _leitura())        # folga de 10 minutos no relogio
    assert _conta(conn, "siga_processos") == 2


_PARADO = [_mov("2026-10-01 09:00:00", "Cadastro", at_lotacao="PROTOC/ORGAO"),
           _mov("2026-10-02 10:00:00", "Transferência", at_lotacao="COFIN/ORGAO"),
           _mov("2026-10-05 14:00:00", "Recebimento", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano")]
_ENGANO = _mov("2026-10-28 09:40:00", "Transferência", at_lotacao="GABIN/ORGAO", cad_lotacao="COFIN/ORGAO")


def _rodada_do(conn, hora, movs, situacao=SITUACAO_COFIN, minuto=0):
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, hora, minuto), [
        {"codigo": "ABC123", "numero": None, "nome": "Processo Alfa", "situacao": situacao,
         "movimentacoes": [{**m, "data": _br(m["data"])} for m in movs]}])
    p = next(p for p in siga.painel(conn, _cuiaba(2026, 10, 28, 12))["processos"] if p["codigo"] == "ABC123")
    return p["hoje"], p["dias_sem_movimentacao"], p["com_quem"], p["encerrado"]


@pytest.mark.parametrize("depois", [
    [*_PARADO, {**_ENGANO, "evento": "Transferência Cancelada"}],                       # a linha muda de nome
    [*_PARADO, _ENGANO, _mov("2026-10-28 10:25:00", "Cancelamento de Movimentação", at_lotacao="COFIN/ORGAO")],
    [*_PARADO, _ENGANO, _mov("2026-10-28 09:40:00", "Cancelamento de Transferência", at_lotacao="COFIN/ORGAO")],
    _PARADO], ids=["muda de nome", "nasce outra", "nasce outra no mesmo segundo", "some da lista"])
def test_movimentacao_cancelada_depois_de_lida_deixa_de_contar(conn, depois):
    """O orgao transferiu por engano, o robo leu e o orgao cancelou: o processo volta a mostrar os dias parado, seja qual
    for o jeito de o SIGA mostrar o cancelamento. Nada se apaga do banco."""
    parado = _rodada_do(conn, 9, _PARADO)
    assert parado == (0, 16, "Fulano", None)
    assert _rodada_do(conn, 10, [*_PARADO, _ENGANO], "1º Volume - Caixa de Entrada [GABIN, [X]]")[:2] == (1, 0)
    assert _rodada_do(conn, 11, depois) == parado
    assert _conta(conn, "siga_movimentacoes") == len({tuple(m.values()) for m in [*_PARADO, _ENGANO, *depois]})
    assert _rodada_do(conn, 11, [*_PARADO, _ENGANO], minuto=30)[:2] == (1, 0)           # a que volta a' lista volta a contar


_JUNTADA = _mov("2026-10-20 09:00:00", "Juntada", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano")
_DESPACHO = _mov("2026-10-26 10:00:00", "Despacho", at_lotacao="COFIN/ORGAO", at_pessoa="Fulano")
_CANCELAMENTO = _mov("2026-10-28 10:25:00", "Cancelamento de Movimentação", at_lotacao="COFIN/ORGAO")


def _rodada_carimbada(conn, hora, movs):
    """`_rodada_do` com o que ela gravou carimbado com a hora dela no servidor, como no dia a dia."""
    ultimo = conn.execute("SELECT COALESCE(MAX(id), 0) FROM siga_movimentacoes").fetchone()[0]
    _rodada_do(conn, hora, movs)
    conn.execute("UPDATE siga_movimentacoes SET criado_em=? WHERE id>?", (_banco(_cuiaba(2026, 10, 28, hora, 3)), ultimo))
    conn.commit()
    return next(p for p in siga.painel(conn, _cuiaba(2026, 10, 28, 12))["processos"] if p["codigo"] == "ABC123")


@pytest.mark.parametrize("antes,depois", [
    ([_JUNTADA, _DESPACHO], [{**_JUNTADA, "evento": "Juntada Cancelada"}, _DESPACHO, _CANCELAMENTO]),
    ([_JUNTADA, _DESPACHO], [_DESPACHO, _CANCELAMENTO]),
    ([_DESPACHO, _ENGANO], [_DESPACHO, {**_ENGANO, "evento": "Transferência Cancelada"}, _CANCELAMENTO]),
    ([_DESPACHO, _ENGANO], [_DESPACHO, _CANCELAMENTO]),
    ([_JUNTADA, _DESPACHO, _ENGANO],       # dois cancelamentos: um da que ja' diz cancelada, outro da que ficou na lista
     [{**_JUNTADA, "evento": "Juntada Cancelada"}, _DESPACHO, _ENGANO, _CANCELAMENTO,
      {**_CANCELAMENTO, "data": "2026-10-28 10:26:00"}]),
], ids=["muda de nome e nasce outra", "some e nasce outra", "a ultima muda de nome e nasce outra", "a ultima some e nasce outra",
        "dois cancelamentos"])
def test_cancelamento_mostrado_de_dois_jeitos_tira_uma_movimentacao_so(conn, antes, depois):
    """A linha "Cancelamento de Movimentação" que vem junto com a cancelada (de nome trocado, ou que sumiu da lista) e' o
    mesmo ato: nao tira tambem o ultimo andamento bom, que faria o processo parecer parado ha' semanas."""
    _rodada_carimbada(conn, 9, _PARADO)
    _rodada_carimbada(conn, 10, [*_PARADO, *antes])
    p = _rodada_carimbada(conn, 11, [*_PARADO, *depois])
    assert (p["ultima"]["evento"], p["dias_sem_movimentacao"], p["hoje"]) == ("Despacho", 2, 0)
    assert "cancelamento_ja_contado" not in str(p)


def test_linha_que_some_muito_depois_nao_gasta_o_cancelamento_de_antes(conn):
    """O cancelamento tirou a transferencia que continua na lista; horas depois outra linha some: a tirada nao volta."""
    _rodada_carimbada(conn, 10, [*_PARADO, _JUNTADA, _DESPACHO, _ENGANO])
    cancelada = [_DESPACHO, _ENGANO, _CANCELAMENTO]
    assert _rodada_carimbada(conn, 11, [*_PARADO, _JUNTADA, *cancelada])["ultima"]["evento"] == "Despacho"
    p = _rodada_carimbada(conn, 12, [*_PARADO, *cancelada])
    assert (p["ultima"]["evento"], p["hoje"]) == ("Despacho", 0)


def test_arquivamento_cancelado_devolve_o_processo_ao_robo(conn):
    arquivo = _mov("2026-10-28 10:50:00", "Arquivamento", at_lotacao="COFIN/ORGAO")
    assert _rodada_do(conn, 11, [*_PARADO, arquivo])[3] == "arquivado"
    assert _rodada_do(conn, 11, [*_PARADO, {**arquivo, "evento": "Arquivamento Cancelado"}], minuto=5) == (0, 16, "Fulano", None)
    assert [p["codigo"] for p in siga.processos_para_o_robo(conn)] == ["ABC123"]
    # cancelada a transferencia que veio depois dele, vale de novo o arquivamento
    velho, vai = _mov("2026-10-06 10:00:00", "Arquivamento"), _mov("2026-10-07 10:00:00", "Transferência Cancelada")
    assert siga.arquivado(SITUACAO_COFIN, [velho, {**vai, "evento": "Transferência"}, vai]) is True


def test_so_a_leitura_mais_nova_e_inteira_tira_movimentacao_da_conta(conn):
    """A lista que comeca depois nao diz nada das mais antigas; a rodada em dois pedidos (mesmo horario) e a leitura
    atrasada que chega depois tambem nao tiram nada."""
    andou = _rodada_do(conn, 10, [*_PARADO, _ENGANO])
    assert _rodada_do(conn, 10, _PARADO) == andou                                       # o mesmo horario
    assert _rodada_do(conn, 9, _PARADO) == andou                                        # uma leitura mais velha
    assert _rodada_do(conn, 11, [_ENGANO]) == andou                                     # so' o fim da lista
    assert conn.execute("SELECT COUNT(*) FROM siga_movimentacoes WHERE retirada_em IS NOT NULL").fetchone()[0] == 0


@pytest.mark.parametrize("no_mesmo_segundo,esperado", [
    (["Arquivamento", "Assinatura"], True), (["Arquivamento", "Desarquivamento"], False),
    (["Arquivamento", "Arquivamento Cancelado"], False), (["Assinatura", "Transferência"], False)])
def test_arquivamento_no_mesmo_segundo_de_outro_andamento_nao_depende_da_ordem(no_mesmo_segundo, esperado):
    """A tela e a lista do robo leem as movimentacoes em ordens diferentes: a resposta tem de ser a mesma."""
    movs = [_mov("2026-10-20 08:15:00", e) for e in no_mesmo_segundo]
    for ordem in (movs, movs[::-1]):
        assert siga.arquivado(SITUACAO_COFIN, [*_PARADO, *ordem]) is esperado


def test_data_de_movimentacao_invalida_e_recusada(conn):
    proc = _leitura()
    proc[0]["movimentacoes"][0]["data"] = "31/02/2026 08:00:00"
    with pytest.raises(ValueError, match="Data de movimentação inválida"):
        siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), proc)
    assert _conta(conn, "siga_movimentacoes") == 0


def _protocolo_enviado(conn, numero_orgao):
    uid = auth.criar_usuario(conn, "Engenharia", "engenharia@exemplo.com.br", "senha-forte-123", "engenharia")
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (7, 'SINFRA', 'IC 1/2026', 'Obra', 100, 'Obra Alfa')")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (31, 7, 3, 'execucao', '2026-09', 'protocolada')")
    pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                       "VALUES (7, 'unico', 'execucao', ?, 'enviado', ?)", (uid, numero_orgao)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 31)", (pid,))
    conn.commit()
    return pid


def _vinculo(conn):
    return tuple(conn.execute("SELECT contrato_id, protocolo_id, medicao_id FROM siga_processos "
                              "WHERE codigo='ABC123'").fetchone())


def test_vincula_ao_protocolo_pelo_numero_igual(conn):
    pid = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="sinfra-pro-2026/00001"))
    assert _vinculo(conn) == (7, pid, 31)
    eventos = conn.execute("SELECT usuario_id, entidade, entidade_id FROM audit_log WHERE acao='siga.vinculo'"
                           ).fetchall()
    assert [tuple(e) for e in eventos] == [(None, "medicao", "31")]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11, 15), _leitura(numero="sinfra-pro-2026/00001"))
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='siga.vinculo'").fetchone()[0] == 1
    painel = siga.painel(conn, _cuiaba(2026, 10, 28, 11, 10))
    p = next(x for x in painel["processos"] if x["codigo"] == "ABC123")
    assert (p["contrato_id"], p["protocolo_id"], p["medicao_id"]) == (7, pid, 31)
    assert p["obra"] == "Obra Alfa" and p["medicao_titulo"] == "3ª Medição"


def test_protocolo_com_duas_medicoes_liga_so_ao_protocolo(conn):
    pid = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (30, 7, 3, 'reajuste', '2026-09', 'protocolada')")
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (pid,))
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _vinculo(conn) == (7, pid, None)
    eventos = conn.execute("SELECT entidade, entidade_id FROM audit_log WHERE acao='siga.vinculo'").fetchall()
    assert [tuple(e) for e in eventos] == [("protocolo", str(pid))]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11, 15), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='siga.vinculo'").fetchone()[0] == 1


def test_mesmo_numero_em_dois_contratos_nao_vincula(conn):
    pid = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (8, 'SINFRA', 'IC 2/2026', 'Obra', 100, 'Obra Beta')")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (41, 8, 1, 'execucao', '2026-09', 'protocolada')")
    outro = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                         "SELECT 8, 'unico', 'execucao', usuario_id, 'enviado', 'SINFRA-PRO-2026/00001' "
                         "FROM protocolos WHERE id=?", (pid,)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 41)", (outro,))
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _vinculo(conn) == (None, None, None)


def test_mesmo_numero_no_protocolo_e_num_envio_por_fora_de_outra_medicao_liga_so_ao_protocolo(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (32, 7, 4, 'execucao', '2026-10', 'protocolada')")
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (32, '2026-10-20', 'SINFRA-PRO-2026/00001', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _vinculo(conn) == (7, 1, None)     # um protocolo so', mas duas medicoes: so' o protocolo


def test_numero_parecido_nao_vincula(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00002"))
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 12), _leitura(numero="SINFRA-PRO-2026/000010"))
    assert _vinculo(conn) == (None, None, None)


def test_vincula_ao_envio_registrado_por_fora(conn):
    _protocolo_enviado(conn, None)
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-10-01', 'SINFRA-PRO-2026/00003', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00003"))
    assert _vinculo(conn) == (7, None, 31)


def _planilha_por_fora(conn):
    """Issue #283: medicao 31 com o nº do SIGA da planilha/carta (111); a nota ainda nao foi protocolada."""
    _protocolo_enviado(conn, None)
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem, etapa) "
                 "VALUES (31, '2026-08-03', 'SINFRA-PRO-2026/00111', 'manual', 'planilha')")
    conn.commit()


def _ligados(conn):
    return [tuple(r) for r in conn.execute("SELECT numero, contrato_id, medicao_id FROM siga_processos "
                                           "WHERE codigo IS NOT NULL AND codigo<>'ABC123' ORDER BY id")]


def _leitura_unica(numero, codigo):
    return _leitura(numero=numero, codigo=codigo)[:1]


def test_processo_da_nota_toma_o_lugar_do_processo_da_planilha(conn):
    import json
    _planilha_por_fora(conn)
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), _leitura_unica("SINFRA-PRO-2026/00111", "PLA111"))
    assert _ligados(conn) == [("SINFRA-PRO-2026/00111", 7, 31)]
    # a nota protocolada por fora com outro numero
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-09-15', 'SINFRA-PRO-2026/00222', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura_unica("SINFRA-PRO-2026/00222", "NOT222"))
    # o da nota liga; o da planilha perde o vinculo e continua gravado, com as leituras
    assert _ligados(conn) == [("SINFRA-PRO-2026/00111", None, None), ("SINFRA-PRO-2026/00222", 7, 31)]
    assert conn.execute("SELECT COUNT(*) FROM siga_leituras l JOIN siga_processos p ON p.id=l.processo_id "
                        "WHERE p.codigo='PLA111'").fetchone()[0] == 1
    troca = conn.execute("SELECT antes, depois FROM audit_log WHERE acao='siga.vinculo' ORDER BY id DESC LIMIT 1"
                         ).fetchone()
    assert json.loads(troca["antes"]) == {"processos_siga_da_planilha": ["SINFRA-PRO-2026/00111"], "medicao_id": 31}
    assert json.loads(troca["depois"])["processo_siga"] == "SINFRA-PRO-2026/00222"
    # a leitura seguinte do processo da planilha nao o liga de volta
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura_unica("SINFRA-PRO-2026/00111", "PLA111"))
    assert _ligados(conn) == [("SINFRA-PRO-2026/00111", None, None), ("SINFRA-PRO-2026/00222", 7, 31)]
    # o aviso de processo parado da medicao vem do processo da nota
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=31"); conn.commit()
    parados = [a for a in siga.avisos(conn, datetime.date(2026, 11, 10)) if a["tipo"] == "siga_parado"]
    assert [a["medicao_id"] for a in parados] == [31] and "SINFRA-PRO-2026/00222" in parados[0]["mensagem"]


def test_so_o_processo_da_nota_desloca_o_da_planilha(conn):
    # outro processo que casa so' com a planilha (sem nota com o numero dele) nao troca o que ja' esta' ligado
    _planilha_por_fora(conn)
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), _leitura_unica("SINFRA-PRO-2026/00111", "PLA111"))
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-09-15', 'SINFRA-PRO-2026/00222', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura_unica("SINFRA-PRO-2026/00222", "NOT222"))
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura_unica("SINFRA-PRO-2026/00222", "OUT222"))
    assert ("SINFRA-PRO-2026/00222", 7, 31) == _ligados(conn)[1]
    assert conn.execute("SELECT medicao_id FROM siga_processos WHERE codigo='OUT222'").fetchone()[0] is None


def test_processo_da_nota_toma_o_lugar_do_da_planilha_com_o_numero_corrigido(conn):
    # o robo ligou o 111; a pessoa corrigiu o nº do SIGA da planilha para 112 (mesma linha) antes de a nota chegar
    _planilha_por_fora(conn)
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), _leitura_unica("SINFRA-PRO-2026/00111", "PLA111"))
    conn.execute("UPDATE medicao_protocolos SET numero_processo='SINFRA-PRO-2026/00112' "
                 "WHERE medicao_id=31 AND etapa='planilha'")
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-09-15', 'SINFRA-PRO-2026/00222', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura_unica("SINFRA-PRO-2026/00222", "NOT222"))
    assert _ligados(conn) == [("SINFRA-PRO-2026/00111", None, None), ("SINFRA-PRO-2026/00222", 7, 31)]
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=31"); conn.commit()
    parados = [a for a in siga.avisos(conn, datetime.date(2026, 11, 10)) if a["tipo"] == "siga_parado"]
    assert [a["medicao_id"] for a in parados] == [31] and "SINFRA-PRO-2026/00222" in parados[0]["mensagem"]


def test_link_colado_na_medicao_nao_cede_ao_processo_da_nota(conn):
    # o processo que a pessoa ligou colando o link fica: o robo nao o troca pelo numero igual ao da nota
    _planilha_por_fora(conn)
    uid = conn.execute("SELECT id FROM usuarios ORDER BY id LIMIT 1").fetchone()[0]
    with db.mutacao(conn):
        siga.registrar_link_medicao(conn, uid, 31, "LNK111", "SINFRA-PRO-2026/00111")
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-09-15', 'SINFRA-PRO-2026/00222', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura_unica("SINFRA-PRO-2026/00222", "NOT222"))
    assert _ligados(conn) == [("SINFRA-PRO-2026/00111", 7, 31), ("SINFRA-PRO-2026/00222", None, None)]


def test_aviso_do_siga_nao_entra_nos_proximos_vencimentos_da_inicio(conn):
    """30/11/2026 (Inicio, "Proximos vencimentos"): o processo parado no SIGA e' aviso da fila de quem le o SIGA, nao
    vencimento. Com o aviso de verdade na fila, ele nao aparece nas linhas nem na contagem dos grupos; a Inicio e' a
    mesma para todo perfil."""
    from app import avisos, inicio
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001")[:1])
    hoje = datetime.date(2026, 11, 12)
    assert "siga_parado" in [a["tipo"] for a in avisos.listar(conn, hoje, publico="todos")]
    v = inicio.vencimentos(conn, hoje)
    assert not [x for x in v["itens"] if x["tipo"].startswith("siga")]
    assert sum(g["quantidade"] for g in v["grupos"]) == v["total"] == len(v["itens"])
    # issue #947: a Inicio tira os vencimentos da fila lida uma vez, com o SIGA de quem o ve; o aviso do SIGA esta' nos
    # avisos e continua fora dos vencimentos, que sao os mesmos de quem nao le o SIGA
    com = inicio.avisos_e_vencimentos(conn, "operacao", True, hoje)
    assert "siga_parado" in [a["tipo"] for a in com["avisos"]] and com["vencimentos"] == v
    sem = inicio.avisos_e_vencimentos(conn, "operacao", False, hoje)
    assert "siga_parado" not in [a["tipo"] for a in sem["avisos"]] and sem["vencimentos"] == v


def test_aviso_de_processo_parado_conta_os_dias_sem_movimentacao_da_tela(conn):
    # #840: o aviso conta os mesmos dias da coluna "Dias sem movimentação" (nao o tempo no setor, #650); Marcacao e
    # Anotacao depois da ultima movimentacao nao recomecam a conta
    protocolo_id = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    proc = _leitura(numero="SINFRA-PRO-2026/00001")[:1]
    proc[0]["movimentacoes"] += [
        {**_mov("", "Marcação", at_lotacao="COFIN/ORGAO"), "data": "05/11/2026 15:00:00"},
        {**_mov("", "Anotação", at_lotacao="COFIN/ORGAO"), "data": "11/11/2026 09:00:00"}]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), proc)
    hoje = datetime.date(2026, 11, 12)
    p = next(x for x in siga.painel(conn, _cuiaba(2026, 11, 12, 11))["processos"] if x["codigo"] == "ABC123")
    [a] = [x for x in siga.avisos(conn, hoje) if x["tipo"] == "siga_parado"]
    assert p["desde"] == "2026-10-02T09:00:00-04:00" and p["dias_uteis"] == 27
    assert p["ultima"]["data"] == "2026-10-28T09:30:00-04:00" and p["dias_sem_movimentacao"] == 10
    assert p["situacao_tempo"] == "critico"
    assert (a["dias"], a["data"], a["nivel"]) == (10, "2026-10-28", "acao")
    assert a["mensagem"] == "processo SINFRA-PRO-2026/00001 em COFIN sem movimentação há 10 dias úteis"
    # o passo do protocolo (etapa 4) recebe a mesma leitura
    no_protocolo = siga.do_protocolo(conn, protocolo_id, hoje)
    assert (no_protocolo["dias_uteis"], no_protocolo["dias_sem_movimentacao"], no_protocolo["situacao_tempo"]) == (
        27, 10, "critico")
    # um dia antes, 9 dias uteis: atencao; com o despacho de hoje (28/10), nenhum aviso, embora no setor ha' 17
    assert [x["nivel"] for x in siga.avisos(conn, datetime.date(2026, 11, 11)) if x["tipo"] == "siga_parado"] == [
        "atencao"]
    assert [x for x in siga.avisos(conn, datetime.date(2026, 10, 28)) if x["tipo"] == "siga_parado"] == []


def test_vinculo_chega_na_rodada_seguinte_ao_numero_registrado(conn):
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _vinculo(conn) == (None, None, None)
    pid = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11, 15), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _vinculo(conn) == (7, pid, 31)


def test_painel_traz_situacao_da_ultima_leitura_e_as_movimentacoes_mais_recentes(conn):
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 8), _leitura())
    proc = _leitura()
    proc[0]["situacao"] = "2º Volume - Caixa de Entrada [GABIN, [X]]"
    proc[0]["movimentacoes"] = [{**_mov("", "Transferência", at_lotacao="GABIN/ORGAO"),
                                 "data": f"{d:02d}/09/2026 08:00:00"} for d in range(1, 31)] + proc[0]["movimentacoes"]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), proc)
    painel = siga.painel(conn, _cuiaba(2026, 10, 28, 11))
    assert painel["lido_em"] == "2026-10-28T13:00:00+00:00" and painel["atrasado"] is False
    p = next(x for x in painel["processos"] if x["codigo"] == "ABC123")
    assert p["situacao"].startswith("2º Volume - Caixa de Entrada") and p["setor"] == "GABIN"
    historico = siga.detalhe(conn, p["id"], _cuiaba(2026, 10, 28, 11))["processo"]["movimentacoes"]
    assert len(historico) == 35      # na pagina do processo, todas as gravadas (#512), nao so' as 30 ultimas
    assert historico[0]["evento"] == "Recebimento Cancelado"      # gravada, aparece; so' nao deriva
    assert historico[0]["data"] == "2026-10-28T10:00:00-04:00"         # hora de Cuiaba, com o fuso
    # na lista, so' a mais recente: as telas de lista so' perguntam se ha' alguma. As contas usam todas
    assert p["movimentacoes"] == historico[:1]
    assert p["desde"] == "2026-10-02T09:00:00-04:00" and p["protocolado_em"] == "2026-09-01T08:00:00-04:00"
    assert p["ultima"]["data"] == "2026-10-28T09:30:00-04:00"
    assert p["medicao_id"] is None and p["obra"] is None
    assert set(p) >= {"id", "codigo", "numero", "nome", "contrato_id", "obra", "medicao_id", "medicao_titulo",
                      "protocolo_id", "situacao", "setor", "com_quem", "caixa_entrada", "desde", "dias_uteis",
                      "hoje", "ultima", "protocolado_em", "movimentacoes"}


def test_tipo_da_movimentacao_classifica_o_evento_para_os_filtros_do_historico():
    # issue #512: Transferencias, Recebimentos, Juntadas, Marcacoes e o resto em Outras
    casos = {"Transferência": "transferencia", "Transferencia | texto": "transferencia", "Recebimento": "recebimento",
             "Recebimento Cancelado": "recebimento", "Juntada": "juntada", "Juntada de documento": "juntada",
             "Marcação": "marcacao", "Marcacao": "marcacao", "Anotação": "outras", "Encerramento de volume": "outras",
             "Arquivamento": "outras", "Processo transferido": "transferencia", None: "outras", "": "outras"}
    for evento, tipo in casos.items():
        assert siga.tipo_da_movimentacao(evento) == tipo, evento


def test_painel_e_pagina_marcam_o_tipo_de_cada_movimentacao(conn):
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 8), _leitura())
    p = next(x for x in siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"] if x["codigo"] == "ABC123")
    historico = siga.detalhe(conn, p["id"], _cuiaba(2026, 10, 28, 11))["processo"]["movimentacoes"]
    assert len(p["movimentacoes"]) == 1 and len(historico) == len(MOVS)
    assert all(m["tipo"] == siga.tipo_da_movimentacao(m["evento"]) for m in (*p["movimentacoes"], *historico))


def test_acompanhar_avulso_normaliza_o_numero_e_le_o_codigo_do_link(conn, monkeypatch):
    # issue #339: o mesmo extrair_codigo da etapa 4; numero gravado sem espacos. #663: sem nome digitado
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")
    pid = siga.acompanhar_avulso(conn, None, "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234",
                                 " ORGAO-PRO-2026/ 00009 ", "outros", None, complemento="  Licença  ")
    p = conn.execute("SELECT codigo, numero, nome, contrato_id, categoria, complemento FROM siga_processos WHERE id=?",
                     (pid,)).fetchone()
    assert tuple(p) == ("AbCdEf1234", "ORGAO-PRO-2026/00009", "Licença", None, "outros", "Licença")
    with pytest.raises(siga.JaAcompanhado) as e:
        siga.acompanhar_avulso(conn, None, "AbCdEf1234", None, "outros", None)
    assert e.value.nome == "Licença"
    with pytest.raises(ValueError, match="Escolha a categoria"):
        siga.acompanhar_avulso(conn, None, "XyZ98765", None, "", None)


def test_acompanhar_avulso_so_pelo_numero_do_processo_e_recusado(conn, monkeypatch):
    # 04/12/2026: o robo le o processo pelo codigo do link (`n=`); nao ha' caminho para acompanhar so' pelo numero, e
    # a tela aceita so' link ou codigo. O numero (com ou sem o orgao) nao vira codigo e nada se grava.
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")
    for texto in ("SEMA-PRO-2026/12345", "sema-pro-2026/ 12345", "https://siga.exemplo.com.br/acompanhar?n=SEMA-PRO-2026/12345"):
        with pytest.raises(ValueError, match=siga.LINK_INVALIDO):
            siga.acompanhar_avulso(conn, None, texto, texto, "outros", None, complemento="Licença")
    assert conn.execute("SELECT COUNT(*) FROM siga_processos").fetchone()[0] == 0


def test_link_no_texto_acha_so_o_link_de_acompanhamento_do_siga(monkeypatch):
    # issue #667: o link e' procurado no corpo da resposta do orgao; so' vale o formato que extrair_codigo aceita
    link = "https://siga.exemplo.com.br/acompanhar?n=AbCdEf1234"
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")
    assert siga.link_no_texto(f"Prezados,\nsegue o protocolo ({link}). Att.") == link
    assert siga.link_no_texto(f"Acompanhe <{link}>") == link
    assert siga.link_no_texto("sem esquema: siga.exemplo.com.br/acompanhar?n=AbCdEf1234;") == \
        "siga.exemplo.com.br/acompanhar?n=AbCdEf1234"
    # o primeiro link invalido nao esconde o valido que vem depois
    assert siga.link_no_texto(f"https://siga.exemplo.com.br/ajuda e {link}") == link
    # o link reescrito pela protecao do correio (o original vai codificado num parametro) tambem e' achado
    assert siga.extrair_codigo(siga.link_no_texto(
        "https://protecao.exemplo.com.br/?url=https%3A%2F%2Fsiga.exemplo.com.br%2Facompanhar%3Fn%3DAbCdEf1234&data=05"
    )) == "AbCdEf1234"
    for texto in ("", None, "código AbCdEf1234 sem link", "https://outro.exemplo.com.br/acompanhar?n=AbCdEf1234",
                  "https://falsosiga.exemplo.com.br/acompanhar?n=AbCdEf1234",
                  "https://siga.exemplo.com.br.outro.exemplo/acompanhar?n=AbCdEf1234",
                  "https://siga.exemplo.com.br/acompanhar?n=abc", "contato@siga.exemplo.com.br/acompanhar?n=AbCdEf1234"):
        assert siga.link_no_texto(texto) is None, texto
    monkeypatch.delenv("DASH_SIGA_LINK_MODELO")
    assert siga.link_no_texto(link) is None                 # sem o modelo nao ha' dominio a reconhecer


# --- categorias e nome montado (issue #663) ------------------------------------------------------------------

def test_o_que_e_por_categoria():
    assert siga.o_que_e("medicoes", "ignorado", "7ª Medição") == "7ª Medição"
    assert siga.o_que_e("aditivos", "de prazo", None) == "Aditivo de prazo"
    assert siga.o_que_e("aditivos", None, None) == "Aditivo"
    assert siga.o_que_e("indenizatorios", "2025", None) == "Indenizatório 2025"
    # em Outros o complemento vale sozinho; sem ele, "Outro"
    assert siga.o_que_e("outros", "Licença ambiental", None) == "Licença ambiental"
    assert siga.o_que_e("outros", None, None) == "Outro"


def _categorias(conn):
    return [tuple(r) for r in conn.execute("SELECT numero, categoria FROM siga_processos ORDER BY id")]


def test_processo_que_o_robo_liga_a_medicao_entra_em_medicoes_e_os_demais_em_outros(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _categorias(conn) == [("SINFRA-PRO-2026/00001", "medicoes"), ("ORGAO-PRO-2026/00011", "outros")]
    alfa, beta = sorted(siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"], key=lambda p: p["id"])
    assert (alfa["categoria"], alfa["o_que_e"], alfa["obra"]) == ("medicoes", "3ª Medição", "Obra Alfa")
    assert (beta["categoria"], beta["o_que_e"], beta["obra"], beta["nome"]) == ("outros", "Outro", None, "Processo Beta")
    assert (alfa["categoria_sugerida"], beta["categoria_sugerida"]) == (False, False)


def test_categoria_sugerida_pelo_nome_que_o_robo_manda():
    assert siga.categoria_sugerida("7ª Medição/Reajuste - Obra Alfa (ORGAO-PRO-2026/00001)") == "medicoes"
    assert siga.categoria_sugerida("CT-902 - Reajuste da 3ª Medição - Obra Beta") == "medicoes"
    assert siga.categoria_sugerida("CT-901 - Aditivo de prazo - Obra Alfa") == "aditivos"
    assert siga.categoria_sugerida("ADITIVO DE REAJUSTE - Obra Alfa") == "aditivos"
    assert siga.categoria_sugerida("Indenizatório Obra Delta") == "indenizatorios"
    assert siga.categoria_sugerida("Obra Beta - IC 044/2026") is None and siga.categoria_sugerida(None) is None


def test_processo_do_robo_sem_classificacao_aparece_na_categoria_que_o_nome_diz_ate_alguem_escolher(conn):
    """Visto na tela SIGA sobre o volume real: todos os processos em "Outros", embora os nomes dissessem medição,
    aditivo e indenizatório. O robô manda só o nome; a seção da tela segue o nome até alguém classificar. Nada é
    gravado pela sugestão, e a escolha da pessoa vale, mesmo sendo Outros."""
    nomes = ["7ª Medição - Obra Alfa", "Aditivo de prazo - Obra Alfa", "Indenizatório Obra Alfa", "Obra Alfa - IC 1/2026"]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), [
        {"codigo": None, "numero": f"ORGAO-PRO-2026/0002{i}", "nome": nome, "situacao": None, "movimentacoes": []}
        for i, nome in enumerate(nomes)])
    assert {c for _, c in _categorias(conn)} == {"outros"}

    def lidos():
        return [(p["categoria"], p["categoria_sugerida"]) for p in siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"]]
    assert lidos() == [("medicoes", True), ("aditivos", True), ("indenizatorios", True), ("outros", False)]
    assert {c for _, c in _categorias(conn)} == {"outros"}            # a leitura nao grava
    ids = [r[0] for r in conn.execute("SELECT id FROM siga_processos ORDER BY id")]
    siga.classificar(conn, None, ids[0], "outros", None, None, None)  # a pessoa diz que e' Outros: a sugestao nao volta
    assert lidos() == [("outros", False), ("aditivos", True), ("indenizatorios", True), ("outros", False)]


def test_protocolo_com_medicao_e_reajuste_e_medicoes_com_os_dois_titulos(conn):
    pid = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (30, 7, 3, 'reajuste', '2026-09', 'protocolada')")
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (pid,))
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001")[:1])
    (p,) = siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"]
    assert (p["categoria"], p["medicao_id"], p["o_que_e"]) == ("medicoes", None, "3ª Medição e Reajuste da 3ª Medição")


def test_processo_que_perde_o_vinculo_para_o_da_nota_volta_a_outros(conn):
    _planilha_por_fora(conn)
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), _leitura_unica("SINFRA-PRO-2026/00111", "PLA111"))
    assert _categorias(conn) == [("SINFRA-PRO-2026/00111", "medicoes")]
    conn.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_processo, origem) "
                 "VALUES (31, '2026-09-15', 'SINFRA-PRO-2026/00222', 'manual')")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura_unica("SINFRA-PRO-2026/00222", "NOT222"))
    assert _categorias(conn) == [("SINFRA-PRO-2026/00111", "outros"), ("SINFRA-PRO-2026/00222", "medicoes")]


def test_classificar_troca_categoria_obra_e_complemento_sem_tocar_no_nome_do_robo(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura()[1:])
    pid = conn.execute("SELECT id FROM siga_processos").fetchone()[0]
    siga.classificar(conn, None, pid, "indenizatorios", 7, None, " 2025 ")
    p = conn.execute("SELECT nome, categoria, contrato_id, medicao_id, complemento FROM siga_processos").fetchone()
    assert tuple(p) == ("Processo Beta", "indenizatorios", 7, None, "2025")
    siga.classificar(conn, None, pid, "medicoes", 7, 31, None)
    assert tuple(conn.execute("SELECT categoria, contrato_id, medicao_id, protocolo_id FROM siga_processos"
                              ).fetchone()) == ("medicoes", 7, 31, None)
    # sai de Medicoes: perde a medicao; Outros pode ficar sem obra
    siga.classificar(conn, None, pid, "outros", None, None, None)
    assert tuple(conn.execute("SELECT categoria, contrato_id, medicao_id, complemento FROM siga_processos"
                              ).fetchone()) == ("outros", None, None, None)
    assert conn.execute("SELECT COUNT(*) FROM audit_log WHERE acao='siga.classificacao'").fetchone()[0] == 3
    with pytest.raises(ValueError, match="Medição não encontrada nesta obra"):
        siga.classificar(conn, None, pid, "medicoes", 7, 999, None)
    with pytest.raises(LookupError, match="Processo do SIGA não encontrado"):
        siga.classificar(conn, None, 999, "outros", None, None, None)


# --- a tela com um painel por categoria (issue #805) --------------------------------------------------------

def test_situacao_do_tempo_segue_a_regua_do_tempo_parado():
    """Uma regua so': andou hoje e' feito; critico a partir de 10 dias uteis no setor, vence em breve a partir de 5,
    em andamento antes disso; sem a data de entrada no setor, nenhuma."""
    assert siga.situacao_do_tempo(12, 1) == "feito"                      # andou hoje vale mais que os dias
    assert [siga.situacao_do_tempo(d, 0) for d in (0, 4, 5, 9, 10, 40)] == [
        "andamento", "andamento", "breve", "breve", "critico", "critico"]
    assert siga.situacao_do_tempo(None, 0) is None
    assert (siga.DIAS_ATENCAO, siga.DIAS_ACAO) == (5, 10)


def test_painel_traz_os_numeros_da_faixa_os_limites_e_a_leitura_do_tempo_de_cada_processo(conn, robo):
    """A faixa de numeros nasce no servidor, pela mesma leitura que pinta a linha: so' os vivos; parado e' o critico;
    nao lido e' o processo vivo que leva o aviso na linha."""
    agora = _cuiaba(2026, 10, 28, 11)
    alfa, beta, gama = robo.ids
    with db.mutacao(conn):
        # Alfa andou hoje; Beta entrou no setor em 05/10 (16 dias uteis); Gama foi arquivado (encerrado)
        conn.execute("INSERT INTO siga_leituras (processo_id, lido_em, situacao) VALUES (?, '2026-10-28 14:55:00', ?)",
                     (alfa, "1º Volume - Aguardando Andamento [COFIN, [X]]"))
        conn.execute("INSERT INTO siga_movimentacoes (processo_id, data, evento, at_lotacao, at_pessoa) "
                     "VALUES (?, '2026-10-28 09:00:00', 'Recebimento', 'COFIN/ORGAO', 'Fulano')", (alfa,))
        conn.execute("INSERT INTO siga_movimentacoes (processo_id, data, evento, at_lotacao, at_pessoa) "
                     "VALUES (?, '2026-10-05 09:00:00', 'Recebimento', 'GABIN/ORGAO', 'Sicrana')", (beta,))
    _ler(conn, beta, _cuiaba(2026, 10, 28, 8, 30))
    conn.execute("UPDATE siga_leituras SET situacao='1º Volume - Aguardando Andamento [GABIN, [X]]' WHERE processo_id=?",
                 (beta,))
    conn.commit()
    _arquivar(conn, gama, _cuiaba(2026, 10, 27, 9))
    r = siga.iniciar_rodada(conn, agora)
    siga.terminar_rodada(conn, r["rodada_id"], [{"codigo": "DEF456", "numero": None, "motivo": "Não abriu"}],
                         agora + _min(1))
    d = siga.painel(conn, agora + _min(1))
    por_id = {p["id"]: p for p in d["processos"]}
    assert (por_id[alfa]["situacao_tempo"], por_id[beta]["situacao_tempo"], por_id[gama]["situacao_tempo"]) == (
        "feito", "critico", None)
    assert por_id[beta]["dias_uteis"] == 16 and por_id[gama]["encerrado"] == "arquivado"
    assert d["numeros"] == {"acompanhados": 2, "parados": 1, "andaram_hoje": 1, "nao_lidos": 1}
    assert d["limites"] == {"dias_atencao": 5, "dias_critico": 10}
    # o mesmo processo que a faixa conta leva o aviso na linha
    assert [a["processo_id"] for a in d["robo"]["avisos"] if a["tipo"] == "nao_lido"] == [beta]


def test_painel_manda_os_processos_do_mais_parado_para_o_menos(conn):
    """Issue #861: a ordem da tela SIGA nasce no servidor (`siga._mais_parado`, a mesma do quadro do mes) e a tela so'
    a segue. Mais dias sem movimentacao primeiro; empate, a ultima movimentacao mais antiga; sem movimentacao, no fim;
    o sobrestado (#841), depois dos outros, por mais parado que esteja. A ordem de gravacao e' outra, de proposito."""
    def proc(numero, nome, situacao, *datas):
        return {"codigo": None, "numero": numero, "nome": nome, "situacao": situacao,
                "movimentacoes": [{**_mov(d, "Recebimento", at_lotacao="GABIN/ORGAO"), "data": _br(d)} for d in datas]}
    sobrestado = "1º Volume - Sobrestado [GABIN, [X]]"
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), [
        proc("ORGAO-PRO-2026/00031", "Processo Hoje", SITUACAO_GABIN, "2026-10-28 09:00:00"),
        proc("ORGAO-PRO-2026/00032", "Processo Sobrestado", sobrestado, "2026-09-01 09:00:00"),
        proc("ORGAO-PRO-2026/00033", "Processo Seis Tarde", SITUACAO_GABIN, "2026-10-20 15:00:00"),
        proc("ORGAO-PRO-2026/00034", "Processo Doze", SITUACAO_GABIN, "2026-10-09 09:00:00"),
        proc("ORGAO-PRO-2026/00035", "Processo Seis Cedo", SITUACAO_GABIN, "2026-10-20 08:00:00"),
        proc("ORGAO-PRO-2026/00036", "Processo Nunca Andou", SITUACAO_GABIN),
    ])
    d = siga.painel(conn, _cuiaba(2026, 10, 28, 11))
    assert [(p["nome"], p["dias_sem_movimentacao"]) for p in d["processos"]] == [
        ("Processo Doze", 12), ("Processo Seis Cedo", 6), ("Processo Seis Tarde", 6), ("Processo Hoje", 0),
        ("Processo Nunca Andou", None), ("Processo Sobrestado", 39)]
    assert d["processos"] == sorted(d["processos"], key=siga._mais_parado_do_painel)


def test_painel_sem_processo_tem_a_faixa_zerada(conn):
    d = siga.painel(conn, _cuiaba(2026, 10, 28, 11))
    assert d["numeros"] == {"acompanhados": 0, "parados": 0, "andaram_hoje": 0, "nao_lidos": 0}


def test_painel_diz_o_contratante_da_obra_do_processo(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO orgaos (chave, nome, familia, regras) VALUES ('sinfra-suef2', 'SINFRA - SUEF II', 'sinfra', '{}')")
    conn.execute("UPDATE contratos SET orgao_id=(SELECT id FROM orgaos WHERE chave='sinfra-suef2') WHERE id=7")
    conn.commit()
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), _leitura(numero="SINFRA-PRO-2026/00001"))
    alfa, beta = sorted(siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"], key=lambda p: p["id"])
    assert (alfa["obra"], alfa["contratante"], alfa["orgao_sub"]) == ("Obra Alfa", "SINFRA", "SUEF II")
    assert (beta["obra"], beta["contratante"], beta["orgao_sub"]) == (None, None, None)   # sem obra, sem contratante


def test_categoria_a_conferir_quando_o_nome_mostrado_indica_outra_que_a_escolhida():
    # a pessoa escolheu Outros e escreveu o que e' outra categoria
    assert siga.categoria_a_conferir("outros", True, False, "Aditivo de prazo") == "aditivos"
    assert siga.categoria_a_conferir("outros", True, False, "7ª Medição - Obra Alfa") == "medicoes"
    assert siga.categoria_a_conferir("aditivos", True, False, "Indenizatório 2025") == "indenizatorios"
    # o nome nao indica outra: nada a conferir
    assert siga.categoria_a_conferir("aditivos", True, False, "Aditivo de prazo") is None
    assert siga.categoria_a_conferir("aditivos", True, False, "Aditivo da 7ª medição") is None
    assert siga.categoria_a_conferir("outros", True, False, "Pedido de paralisação") is None
    assert siga.categoria_a_conferir("outros", True, False, None) is None
    # ligado a medicao (a categoria vem do vinculo) e ainda sem escolha de ninguem (vale a sugestao): nunca avisa
    assert siga.categoria_a_conferir("medicoes", True, True, "Aditivo de prazo") is None
    assert siga.categoria_a_conferir("aditivos", False, False, "Indenizatório") is None


def test_painel_avisa_a_categoria_a_conferir_sem_gravar_nem_trocar_de_secao(conn):
    """Outros so' com o que nao e' de nenhuma categoria (#805): a categoria que alguem escolheu nao muda sozinha; quando
    o nome mostrado diz outra, a linha leva o aviso e a correcao e' de quem edita, no historico."""
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    outro = siga.acompanhar_avulso(conn, None, "AbCdEf1234", None, "outros", None, complemento="Aditivo de prazo")
    com_obra = siga.acompanhar_avulso(conn, None, "XyZ9876543", None, "outros", 7, complemento="Reajuste de preços")
    certo = siga.acompanhar_avulso(conn, None, "QwErTy4567", None, "outros", None, complemento="Pedido de paralisação")
    antes = _categorias(conn)

    def lidos():
        por_id = {p["id"]: p for p in siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"]}
        return [(por_id[i]["categoria"], por_id[i]["categoria_sugerida"], por_id[i]["categoria_a_conferir"])
                for i in (outro, com_obra, certo)]
    assert lidos() == [("outros", False, "aditivos"), ("outros", False, "medicoes"), ("outros", False, None)]
    assert _categorias(conn) == antes                                   # a leitura nao grava
    # quem edita corrige um a um: a categoria certa (ou o complemento) tira o aviso
    siga.classificar(conn, None, outro, "aditivos", 7, None, "de prazo")
    siga.classificar(conn, None, com_obra, "outros", 7, None, "Pedido de reequilíbrio")
    assert lidos() == [("aditivos", False, None), ("outros", False, None), ("outros", False, None)]


def test_link_colado_antes_das_categorias_nao_conta_como_categoria_escolhida(conn):
    """O "Acompanhar processo" de antes da #663 gravava o registro `protocolo.siga` so' com o nome digitado. A migracao
    pos esses processos em Outros sem ninguem escolher: eles seguem o nome, como o que o robo manda, ate' alguem
    confirmar. O registro que traz a categoria (o formulario de hoje) continua valendo, mesmo sendo Outros."""
    from app import auditoria
    with db.mutacao(conn):
        antigo = conn.execute("INSERT INTO siga_processos (codigo, nome) VALUES ('ANTIGO1234', 'Aditivo de prazo - Obra Alfa')"
                              ).lastrowid
        auditoria.registrar(conn, None, "protocolo.siga", "siga_processo", antigo, None,
                            {"codigo": "ANTIGO1234", "numero": None, "nome": "Aditivo de prazo - Obra Alfa",
                             "contrato_id": None})
    novo = siga.acompanhar_avulso(conn, None, "NOVO123456", None, "outros", None, complemento="Aditivo de valor")
    por_id = {p["id"]: p for p in siga.painel(conn, _cuiaba(2026, 10, 28, 11))["processos"]}
    assert (por_id[antigo]["categoria"], por_id[antigo]["categoria_sugerida"], por_id[antigo]["categoria_a_conferir"]) == (
        "aditivos", True, None)
    assert (por_id[novo]["categoria"], por_id[novo]["categoria_sugerida"], por_id[novo]["categoria_a_conferir"]) == (
        "outros", False, "aditivos")
    assert {c for _, c in _categorias(conn)} == {"outros"}              # nada gravado pela leitura


# --- pedidos de leitura e rodadas do robo (issue #342) -------------------------------------------------------

AGORA = _cuiaba(2026, 10, 28, 10)          # quarta-feira, 10h em Cuiaba
TAREFA = "Robo SIGA de teste"


def _min(minutos, segundos=0):
    return datetime.timedelta(minutes=minutos, seconds=segundos)


@pytest.fixture
def robo(conn, monkeypatch):
    """Tres processos acompanhados, uma pessoa que pede e o `schtasks` trocado por um duble."""
    uid = auth.criar_usuario(conn, "Engenharia", "engenharia@exemplo.com.br", "senha-forte-123", "engenharia")
    with db.mutacao(conn):
        ids = [conn.execute("INSERT INTO siga_processos (codigo, numero, nome) VALUES (?,?,?)", p).lastrowid
               for p in (("ABC123", "ORGAO-PRO-2026/00010", "Processo Alfa"), ("DEF456", None, "Processo Beta"),
                         (None, "ORGAO-PRO-2026/00012", "Processo Gama"))]
    chamadas, resposta = [], {"codigo": 0, "saida": b"", "erro": b"", "estoura": False}

    def schtasks(args, **kw):
        chamadas.append((args, kw))
        if resposta["estoura"]:
            raise subprocess.TimeoutExpired(args, kw.get("timeout"))
        return subprocess.CompletedProcess(args, resposta["codigo"], resposta["saida"], resposta["erro"])

    monkeypatch.setattr(siga.subprocess, "run", schtasks)
    return SimpleNamespace(uid=uid, ids=ids, chamadas=chamadas, resposta=resposta)


def _pedir(conn, robo, processo_id, agora):
    return siga.pedir_leitura(conn, robo.uid, processo_id, TAREFA, agora)


def _textos(conn, agora):
    return [a["texto"] for a in siga.situacao_robo(conn, agora)["avisos"]]


def test_disparo_roda_o_schtasks_sem_shell_com_o_nome_da_tarefa_e_prazo(robo):
    assert siga.disparar_robo(TAREFA) is None
    ((args, kw),) = robo.chamadas
    assert args[0].lower().endswith("schtasks.exe") and args[1:] == ["/Run", "/TN", TAREFA]
    assert kw["timeout"] == 15 and not kw.get("shell")


def test_disparo_recusado_devolve_a_saida_cortada_ou_o_prazo(robo):
    robo.resposta.update(codigo=1, erro=b"ERRO: " + b"x" * 400)
    motivo = siga.disparar_robo(TAREFA)
    assert motivo.startswith("ERRO: x") and len(motivo) == 300
    robo.resposta.update(codigo=1, erro=b"", saida=b"")
    assert siga.disparar_robo(TAREFA) == "código de saída 1"
    robo.resposta.update(estoura=True)
    assert siga.disparar_robo(TAREFA) == "sem resposta em 15 segundos"


def test_saida_do_schtasks_em_utf8_ou_na_pagina_do_console(robo):
    # com o console em UTF-8 o schtasks escreve UTF-8; sem ele, na pagina OEM (cp850 em portugues)
    robo.resposta.update(codigo=1, erro="ERRO: O sistema não pode encontrar o arquivo especificado.".encode())
    assert siga.disparar_robo(TAREFA) == "ERRO: O sistema não pode encontrar o arquivo especificado."
    robo.resposta.update(codigo=1, erro=b"ERRO: O sistema n\xc6o pode encontrar o arquivo especificado.")
    assert siga.disparar_robo(TAREFA).startswith("ERRO: O sistema n")


def test_sem_rodada_completa_terminada_a_rodada_e_completa_e_automatica(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    assert r["rodada_id"] is not None and r["tipo"] == "automatica"
    assert r["processos"] == [{"codigo": "ABC123", "numero": "ORGAO-PRO-2026/00010", "nome": "Processo Alfa"},
                              {"codigo": "DEF456", "numero": None, "nome": "Processo Beta"},
                              {"codigo": None, "numero": "ORGAO-PRO-2026/00012", "nome": "Processo Gama"}]


def test_rodada_completa_por_tempo_aos_59_minutos_da_ultima_completa(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(3))
    # 58 minutos depois, sem pedido: nada a ler, e nada gravado
    assert siga.iniciar_rodada(conn, AGORA + _min(58)) == {"rodada_id": None, "tipo": None, "processos": []}
    assert _conta(conn, "siga_rodadas") == 1
    # com o pedido de um processo, so' ele
    _pedir(conn, robo, robo.ids[1], AGORA + _min(58))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(58))
    assert r2["tipo"] == "pedido" and [p["codigo"] for p in r2["processos"]] == ["DEF456"]
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(58, 30))
    # 59 minutos depois do inicio da ultima completa (a rodada automatica de hora em hora, #657), todos
    r3 = siga.iniciar_rodada(conn, AGORA + _min(59))
    assert r3["tipo"] == "automatica" and len(r3["processos"]) == 3


def test_pedido_todos_faz_rodada_completa_do_tipo_pedido_e_liga_os_pedidos(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    um = _pedir(conn, robo, robo.ids[0], AGORA + _min(5))
    todos = _pedir(conn, robo, None, AGORA + _min(5))
    assert todos["id"] != um["id"] and todos["processo_id"] is None
    r2 = siga.iniciar_rodada(conn, AGORA + _min(6))
    assert r2["tipo"] == "pedido" and len(r2["processos"]) == 3
    assert {x[0] for x in conn.execute("SELECT rodada_id FROM siga_pedidos")} == {r2["rodada_id"]}


def test_rodada_de_pedido_le_so_os_processos_pedidos(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    _pedir(conn, robo, robo.ids[2], AGORA + _min(4))
    _pedir(conn, robo, robo.ids[0], AGORA + _min(5))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(6))
    assert r2["tipo"] == "pedido" and [p["nome"] for p in r2["processos"]] == ["Processo Alfa", "Processo Gama"]
    # pedidos atendidos: o robo pergunta de novo antes de encerrar e nao ha' nada a ler
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(7))
    assert siga.iniciar_rodada(conn, AGORA + _min(7))["rodada_id"] is None


def test_so_pedidos_nunca_abre_rodada_automatica(conn, robo):
    # o robo fora do horario (#347): sem pedido nada a ler, mesmo sem rodada completa ha' mais de 59 minutos
    with db.mutacao(conn):                  # ja' lidos: o processo sem leitura e sem rodada e' novo, e iria sozinho
        conn.executemany("INSERT INTO siga_leituras (processo_id, lido_em) VALUES (?, '2026-10-27 14:00:00')",
                         [(i,) for i in robo.ids])
    assert siga.iniciar_rodada(conn, AGORA, so_pedidos=True) == {"rodada_id": None, "tipo": None, "processos": []}
    assert _conta(conn, "siga_rodadas") == 0
    _pedir(conn, robo, robo.ids[1], AGORA)
    r = siga.iniciar_rodada(conn, AGORA + _min(1), so_pedidos=True)
    assert r["tipo"] == "pedido" and [p["codigo"] for p in r["processos"]] == ["DEF456"]
    # "comecei" repetido com a rodada aberta: a mesma rodada, tambem com so_pedidos
    assert siga.iniciar_rodada(conn, AGORA + _min(1, 30), so_pedidos=True)["rodada_id"] == r["rodada_id"]
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    _pedir(conn, robo, None, AGORA + _min(30))
    r = siga.iniciar_rodada(conn, AGORA + _min(30), so_pedidos=True)
    assert r["tipo"] == "pedido" and len(r["processos"]) == 3


def _processo_novo(conn, codigo="NOVO123456"):
    return siga.acompanhar_avulso(conn, None, codigo, None, "outros", None, complemento="Pedido de paralisação")


def test_processo_novo_e_lido_na_pergunta_seguinte_do_robo_e_uma_vez_so(conn, robo):
    # o processo que acabou de entrar nao espera a rodada da hora: vai sozinho na pergunta seguinte, a qualquer hora
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    _processo_novo(conn)
    r2 = siga.iniciar_rodada(conn, AGORA + _min(5), so_pedidos=True)
    assert r2["tipo"] == "pedido" and [p["codigo"] for p in r2["processos"]] == ["NOVO123456"]
    # chamado uma vez: o que o robo nao conseguiu ler nao volta a cada pergunta, fica para a rodada da hora
    siga.terminar_rodada(conn, r2["rodada_id"], [{"codigo": "NOVO123456", "motivo": "o login não chegou na página"}],
                         AGORA + _min(6))
    assert siga.iniciar_rodada(conn, AGORA + _min(7))["rodada_id"] is None
    r3 = siga.iniciar_rodada(conn, AGORA + _min(59))
    assert r3["tipo"] == "automatica" and len(r3["processos"]) == 4


def test_processo_que_entra_com_a_rodada_em_andamento_e_lido_quando_ela_termina(conn, robo):
    # o caso de 17/11/2026: cadastrado 32 segundos depois de a rodada da hora comecar, esperou a hora seguinte
    r = siga.iniciar_rodada(conn, AGORA)
    _processo_novo(conn)
    assert siga.iniciar_rodada(conn, AGORA + _min(0, 40)) == r          # a rodada aberta nao muda
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(1))
    # o robo pergunta de novo antes de encerrar
    r2 = siga.iniciar_rodada(conn, AGORA + _min(1))
    assert r2["tipo"] == "pedido" and [p["codigo"] for p in r2["processos"]] == ["NOVO123456"]


def test_processo_que_chegou_pela_leitura_do_robo_nao_e_novo(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    siga.gravar_leitura(conn, AGORA + _min(3), [{"codigo": None, "numero": "ORGAO-PRO-2026/00099",
                                                "nome": "Processo Delta", "situacao": None, "movimentacoes": []}])
    assert siga.iniciar_rodada(conn, AGORA + _min(5))["rodada_id"] is None


def test_pedido_repetido_nao_duplica_e_todos_cobre_o_de_um_processo(conn, robo):
    a1 = _pedir(conn, robo, robo.ids[0], AGORA)
    a2 = _pedir(conn, robo, robo.ids[0], AGORA + _min(1))
    assert a2["id"] == a1["id"] and a1["novo"] is True and a2["novo"] is False
    todos = _pedir(conn, robo, None, AGORA + _min(1))
    assert todos["id"] != a1["id"] and todos["novo"] is True
    assert _pedir(conn, robo, robo.ids[1], AGORA + _min(2))["id"] == todos["id"]
    assert _pedir(conn, robo, None, AGORA + _min(2))["id"] == todos["id"]
    assert _conta(conn, "siga_pedidos") == 2
    # depois de atendido, o clique seguinte e' pedido novo
    siga.iniciar_rodada(conn, AGORA + _min(3))
    assert _pedir(conn, robo, robo.ids[0], AGORA + _min(4))["novo"] is True


def test_pedido_de_processo_que_nao_existe_e_recusado(conn, robo):
    with pytest.raises(ValueError, match="Processo do SIGA não encontrado"):
        _pedir(conn, robo, 999, AGORA)
    assert _conta(conn, "siga_pedidos") == 0 and robo.chamadas == []


def test_com_rodada_em_andamento_o_pedido_e_gravado_sem_disparar(conn, robo):
    siga.iniciar_rodada(conn, AGORA)
    p = _pedir(conn, robo, robo.ids[0], AGORA + _min(5))
    assert (p["disparado"], p["erro_disparo"]) == (False, None) and robo.chamadas == []
    assert siga.situacao_robo(conn, AGORA + _min(5))["pedidos"][0]["id"] == p["id"]
    assert _pedir(conn, robo, robo.ids[0], AGORA + _min(10))["disparado"] is False and robo.chamadas == []
    # o Windows encerra o robo aos 10 minutos: dai' em diante o clique dispara de novo, mesmo com a tela ainda
    # mostrando "lendo" ate' os 12 (quando a rodada vira "nao terminou")
    p2 = _pedir(conn, robo, robo.ids[0], AGORA + _min(10, 1))
    assert p2["id"] == p["id"] and p2["disparado"] is True and len(robo.chamadas) == 1
    assert siga.situacao_robo(conn, AGORA + _min(10, 1))["estado"] == "lendo"


def test_estado_parado_na_fila_e_lendo(conn, robo):
    s = siga.situacao_robo(conn, AGORA)
    assert s == {"estado": "parado", "rodada": None, "pedidos": [], "avisos": [], "ultima": None}
    p = _pedir(conn, robo, robo.ids[0], AGORA)
    s = siga.situacao_robo(conn, AGORA + _min(1))
    assert s["estado"] == "na_fila" and s["rodada"] is None
    assert s["pedidos"] == [{"id": p["id"], "processo_id": robo.ids[0], "usuario": "Engenharia",
                             "pedido_em": "2026-10-28T14:00:00+00:00", "travado": False}]
    r = siga.iniciar_rodada(conn, AGORA + _min(1))
    s = siga.situacao_robo(conn, AGORA + _min(13))
    assert s["estado"] == "lendo" and s["pedidos"] == []
    assert s["rodada"] == {"id": r["rodada_id"], "tipo": "automatica", "iniciada_em": "2026-10-28T14:01:00+00:00",
                           "processos": robo.ids}
    assert siga.situacao_robo(conn, AGORA + _min(13, 1))["estado"] == "parado"


def test_recusa_do_windows_avisa_ate_o_proximo_disparo_aceito(conn, robo):
    robo.resposta.update(codigo=1, erro="ERRO: acesso negado.\r\n".encode())
    p = _pedir(conn, robo, robo.ids[0], AGORA)
    assert (p["disparado"], p["erro_disparo"]) == (False, "ERRO: acesso negado.")
    assert "O Windows não iniciou o robô: ERRO: acesso negado." in _textos(conn, AGORA)
    # um clique com rodada em andamento nao e' disparo: o aviso continua
    siga.iniciar_rodada(conn, AGORA + _min(1))
    _pedir(conn, robo, robo.ids[1], AGORA + _min(2))
    assert "O Windows não iniciou o robô: ERRO: acesso negado." in _textos(conn, AGORA + _min(2))
    robo.resposta.update(codigo=0, erro=b"")
    _pedir(conn, robo, robo.ids[1], AGORA + _min(14))
    assert not [t for t in _textos(conn, AGORA + _min(14)) if t.startswith("O Windows")]


def test_pedido_travado_e_o_do_proprio_pedido_nao_o_do_ultimo_aviso(conn, robo):
    travados = lambda agora: {p["processo_id"]: p["travado"] for p in siga.situacao_robo(conn, agora)["pedidos"]}  # noqa: E731
    robo.resposta.update(codigo=1, erro=b"ERRO: acesso negado.")
    _pedir(conn, robo, robo.ids[0], AGORA)
    assert travados(AGORA) == {robo.ids[0]: True}                         # o Windows recusou o disparo dele
    # a rodada atende o pedido recusado; um pedido feito com o robo lendo nao dispara e o aviso velho continua
    r = siga.iniciar_rodada(conn, AGORA + _min(1))
    _pedir(conn, robo, robo.ids[1], AGORA + _min(2))
    assert travados(AGORA + _min(2)) == {robo.ids[1]: False}               # com rodada, nada esta' travado
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(3))
    assert any(a["tipo"] == "disparo" for a in siga.situacao_robo(conn, AGORA + _min(3))["avisos"])
    assert travados(AGORA + _min(3)) == {robo.ids[1]: False}               # o aviso de disparo nao e' dele
    assert travados(AGORA + _min(5, 1)) == {robo.ids[1]: True}             # robo nao comecou em 2 minutos


def test_pedido_parado_ha_mais_de_2_minutos_avisa_que_o_robo_nao_comecou(conn, robo):
    aviso = "O robô não começou. O usuário dele pode estar desconectado do servidor."
    _pedir(conn, robo, robo.ids[0], AGORA)
    assert aviso not in _textos(conn, AGORA + _min(2))
    assert aviso in _textos(conn, AGORA + _min(2, 1))
    siga.iniciar_rodada(conn, AGORA + _min(3))
    assert aviso not in _textos(conn, AGORA + _min(3))
    # pedido feito com o robo lendo espera a rodada terminar: nao e' "nao comecou"
    _pedir(conn, robo, robo.ids[1], AGORA + _min(4))
    assert aviso not in _textos(conn, AGORA + _min(10))


def test_nao_comecou_conta_do_ultimo_disparo_do_pedido(conn, robo):
    aviso = "O robô não começou. O usuário dele pode estar desconectado do servidor."
    robo.resposta.update(codigo=1, erro=b"ERRO: tarefa desabilitada.")
    _pedir(conn, robo, robo.ids[0], AGORA)
    # o Windows recusou: o aviso e' o da recusa, nao o de "aceitou e o robo nao comecou"
    assert _textos(conn, AGORA + _min(5)) == ["O Windows não iniciou o robô: ERRO: tarefa desabilitada."]
    # o mesmo pedido, disparado de novo e aceito: os 2 minutos contam do disparo novo
    robo.resposta.update(codigo=0, erro=b"")
    _pedir(conn, robo, robo.ids[0], AGORA + _min(5))
    assert _textos(conn, AGORA + _min(7)) == []
    assert _textos(conn, AGORA + _min(7, 1)) == [aviso]


def test_nao_comecou_conta_do_fim_da_rodada_que_segurou_o_pedido(conn, robo):
    aviso = "O robô não começou. O usuário dele pode estar desconectado do servidor."
    r = siga.iniciar_rodada(conn, AGORA)
    _pedir(conn, robo, robo.ids[0], AGORA + _min(1))                     # com o robo lendo: nao dispara
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(6))      # e ele encerrou sem perguntar de novo
    assert aviso not in _textos(conn, AGORA + _min(8))
    assert aviso in _textos(conn, AGORA + _min(8, 1))
    # rodada que morreu sem avisar: conta de quando ela deixou de estar em andamento (12 minutos)
    _pedir(conn, robo, robo.ids[0], AGORA + _min(9))
    siga.iniciar_rodada(conn, AGORA + _min(9))
    _pedir(conn, robo, robo.ids[1], AGORA + _min(10))
    assert aviso not in _textos(conn, AGORA + _min(23))
    assert aviso in _textos(conn, AGORA + _min(23, 1))


def test_disparo_mais_antigo_que_responde_depois_nao_apaga_o_aceito(conn, robo):
    _pedir(conn, robo, robo.ids[0], AGORA + _min(1))                     # aceito
    robo.resposta.update(estoura=True)
    # um clique anterior, preso no schtasks, responde depois do aceito
    assert _pedir(conn, robo, robo.ids[0], AGORA)["erro_disparo"] == "sem resposta em 15 segundos"
    assert _textos(conn, AGORA + _min(1)) == []


def test_falha_avisa_ate_a_proxima_rodada_terminar_sem_falha(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.falhar_rodada(conn, r["rodada_id"], "O SIGA não abriu", AGORA + _min(1))
    assert _textos(conn, AGORA + _min(1)) == ["A rodada das 10:00 falhou: O SIGA não abriu"]
    _pedir(conn, robo, robo.ids[0], AGORA + _min(5))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(5))
    assert _textos(conn, AGORA + _min(6)) == ["A rodada das 10:00 falhou: O SIGA não abriu"]   # ainda lendo
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(6))
    assert _textos(conn, AGORA + _min(6)) == []


def test_rodada_que_termina_sem_a_leitura_chegar_diz_quem_ficou_de_fora(conn, robo):
    """O robo termina sem apontar ninguem, mas a entrega foi recusada (uma data invalida recusa a rodada inteira) ou se
    perdeu: a tela que acompanhou nao pode dizer que a leitura foi concluida. O processo so' com numero o robo nao le."""
    alfa, beta, _so_com_numero = robo.ids
    r = siga.iniciar_rodada(conn, AGORA)
    with pytest.raises(ValueError, match="Data de movimentação inválida"):
        siga.gravar_leitura(conn, AGORA, [{"codigo": "ABC123", "numero": None, "nome": None, "situacao": None,
                                           "movimentacoes": [{"data": "31/02/2026 08:00:00", "evento": "Despacho"}]}])
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    ultima = siga.situacao_robo(conn, AGORA + _min(2))["ultima"]
    assert (ultima["lidos"], [n["processo_id"] for n in ultima["nao_lidos"]]) == (0, [alfa, beta])
    assert {n["motivo"] for n in ultima["nao_lidos"]} == {"a leitura não chegou ao sistema"}
    # o que o robo apontou fica com o motivo dele; o que chegou conta como lido
    _pedir(conn, robo, None, AGORA + _min(5))
    r = siga.iniciar_rodada(conn, AGORA + _min(5))
    _ler(conn, alfa, AGORA + _min(6))
    siga.terminar_rodada(conn, r["rodada_id"], [{"codigo": "DEF456", "motivo": "Não abriu"}], AGORA + _min(7))
    ultima = siga.situacao_robo(conn, AGORA + _min(7))["ultima"]
    assert (ultima["lidos"], ultima["nao_lidos"]) == (1, [{"processo_id": beta, "motivo": "Não abriu"}])
    # a leitura de antes de a rodada comecar nao e' dela
    conn.execute("UPDATE siga_leituras SET criado_em=?", (_banco(AGORA),)); conn.commit()
    assert siga.situacao_robo(conn, AGORA + _min(7))["ultima"]["lidos"] == 0


def test_nao_lidos_avisam_por_processo_com_o_resumo_ate_a_proxima_rodada_sem_eles(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    _ler(conn, robo.ids[0], AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [
        {"codigo": "DEF456", "numero": None, "motivo": "A página do processo não abriu"},
        {"codigo": None, "numero": "ORGAO-PRO-2026/ 00012", "motivo": "Processo sem código"}], AGORA + _min(3))
    assert siga.situacao_robo(conn, AGORA + _min(3))["avisos"] == [
        {"tipo": "nao_lido", "processo_id": robo.ids[1], "texto": "não lido às 10:00: A página do processo não abriu"},
        {"tipo": "nao_lido", "processo_id": robo.ids[2], "texto": "não lido às 10:00: Processo sem código"},
        {"tipo": "nao_lidos", "processo_id": None, "texto": "2 de 3 processos não foram lidos"}]
    # a tela que acompanhou a leitura precisa saber quem ficou de fora, mesmo o lido ha' pouco, que nao vira aviso
    assert siga.situacao_robo(conn, AGORA + _min(3))["ultima"] == {
        "id": r["rodada_id"], "iniciada_em": tempo.iso_utc(_banco(AGORA)), "falha": None, "lidos": 1, "nao_lidos": [
            {"processo_id": robo.ids[1], "motivo": "A página do processo não abriu"},
            {"processo_id": robo.ids[2], "motivo": "Processo sem código"}]}
    _pedir(conn, robo, robo.ids[1], AGORA + _min(5))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(5))
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(6))
    assert _textos(conn, AGORA + _min(6)) == []


def test_resumo_dos_nao_lidos_conta_cada_processo_da_rodada_uma_vez(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    _pedir(conn, robo, robo.ids[0], AGORA + _min(3))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(3))
    # o mesmo processo duas vezes e um que nao estava nesta rodada (o robo tambem le a lista dele)
    siga.terminar_rodada(conn, r2["rodada_id"], [
        {"codigo": "ABC123", "numero": None, "motivo": "A página do processo não abriu"},
        {"codigo": None, "numero": "ORGAO-PRO-2026/00010", "motivo": "De novo"},
        {"codigo": "XYZ999", "numero": None, "motivo": "Processo da lista do robô"}], AGORA + _min(4))
    assert siga.situacao_robo(conn, AGORA + _min(4))["avisos"] == [
        {"tipo": "nao_lido", "processo_id": robo.ids[0], "texto": "não lido às 10:03: A página do processo não abriu"},
        {"tipo": "nao_lido", "processo_id": None,
         "texto": "processo XYZ999 não lido às 10:03: Processo da lista do robô"},
        {"tipo": "nao_lidos", "processo_id": None, "texto": "1 de 1 processo não foi lido"}]


def test_rodada_sem_fim_ha_mais_de_12_minutos_avisa_ate_outra_terminar(conn, robo):
    siga.iniciar_rodada(conn, AGORA)
    assert _textos(conn, AGORA + _min(12)) == []
    assert _textos(conn, AGORA + _min(12, 1)) == ["A rodada das 10:00 não terminou."]
    r2 = siga.iniciar_rodada(conn, AGORA + _min(15))
    assert _textos(conn, AGORA + _min(16)) == ["A rodada das 10:00 não terminou."]   # a seguinte ainda lendo
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(17))
    assert _textos(conn, AGORA + _min(17)) == []


def test_rodadas_sem_fim_seguidas_avisam_so_a_mais_recente(conn, robo):
    siga.iniciar_rodada(conn, AGORA)
    siga.iniciar_rodada(conn, AGORA + _min(15))          # a anterior morreu: rodada nova
    assert _conta(conn, "siga_rodadas") == 2
    assert _textos(conn, AGORA + _min(27, 1)) == ["A rodada das 10:15 não terminou."]


def test_comecei_repetido_com_a_rodada_aberta_devolve_a_mesma_rodada(conn, robo):
    _pedir(conn, robo, robo.ids[0], AGORA)
    r = siga.iniciar_rodada(conn, AGORA)
    _pedir(conn, robo, robo.ids[1], AGORA + _min(1))                     # chega durante a rodada
    assert siga.iniciar_rodada(conn, AGORA + _min(1)) == r                # o robo repetiu o "comecei"
    assert _conta(conn, "siga_rodadas") == 1
    assert [p["processo_id"] for p in siga.situacao_robo(conn, AGORA + _min(1))["pedidos"]] == [robo.ids[1]]
    # passado o limite do Windows (10 minutos), a rodada morreu: o "comecei" abre outra e atende o pedido
    r2 = siga.iniciar_rodada(conn, AGORA + _min(10, 1))
    assert r2["rodada_id"] != r["rodada_id"] and siga.situacao_robo(conn, AGORA + _min(10, 1))["pedidos"] == []


def test_rodada_terminada_nao_aceita_outro_fim_nem_falha(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    with pytest.raises(siga.RodadaTerminada):
        siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(3))
    with pytest.raises(siga.RodadaTerminada):
        siga.falhar_rodada(conn, r["rodada_id"], "caiu", AGORA + _min(3))
    with pytest.raises(LookupError):
        siga.falhar_rodada(conn, 999, "caiu", AGORA + _min(3))
    r2 = siga.iniciar_rodada(conn, AGORA + _min(60))
    with pytest.raises(ValueError, match="código ou o número"):
        siga.terminar_rodada(conn, r2["rodada_id"], [{"codigo": " ", "numero": None, "motivo": "x"}], AGORA + _min(61))
    assert conn.execute("SELECT terminada_em FROM siga_rodadas WHERE id=?", (r2["rodada_id"],)).fetchone()[0] is None


# --- processo encerrado (issue #657) ----------------------------------------------------------------------

def _encerrado(conn, codigo="ABC123"):
    painel = siga.painel(conn, _cuiaba(2026, 10, 28, 11))
    return next(p for p in painel["processos"] if p["codigo"] == codigo)["encerrado"]


def test_processo_de_medicao_recebida_e_encerrado_e_volta_se_a_medicao_deixar_de_estar_recebida(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), _leitura(numero="SINFRA-PRO-2026/00001"))
    assert _encerrado(conn) is None
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE id=31"); conn.commit()
    assert _encerrado(conn) == "recebida"
    assert _encerrado(conn, codigo=None) is None            # o outro processo, sem medicao, continua vivo
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=31"); conn.commit()
    assert _encerrado(conn) is None                          # derivado: nada foi gravado


@pytest.mark.parametrize("situacao,eventos,esperado", [
    ("1º Volume - Aguardando Andamento [ARQUIVO GERAL, [X]]", ["Transferência"], "arquivado"),
    ("1º Volume - Arquivado [PROTOC, [X]]", ["Transferência"], "arquivado"),
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Transferência", "ARQUIVAMENTO definitivo"], "arquivado"),
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Arquivamento", "Marcação"], "arquivado"),
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Arquivamento", "Desarquivamento"], None),
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Arquivamento", "Transferência"], None),
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Arquivamento", "Arquivamento Cancelado"], None),
    # o volume anterior arquivado nao encerra o processo: vale o ultimo volume
    (SITUACAO_COFIN, ["Transferência", "Juntada | Termo de arquivamento"], None),
    (SITUACAO_COFIN, ["Transferência", "Arquivamento | pedido cancelado pela empresa"], "arquivado"),
])
def test_processo_arquivado_pelo_setor_ou_pela_ultima_movimentacao(conn, situacao, eventos, esperado):
    proc = [{"codigo": "ABC123", "numero": None, "nome": "Processo Alfa", "situacao": situacao,
             "movimentacoes": [{**_mov("", e, at_lotacao="COFIN/ORGAO"), "data": f"{20 + i}/10/2026 09:00:00"}
                               for i, e in enumerate(eventos)]}]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), proc)
    assert _encerrado(conn) == esperado


@pytest.mark.parametrize("situacao,eventos,esperado", [
    ("1º Volume - Juntado [PROTOC, [X]]", ["Transferência"], "juntado"),
    ("1º Volume - Aguardando Andamento [PROTOC, [X]] | 2º Volume - JUNTADO ao processo [GABIN, [X]]",
     ["Transferência"], "juntado"),
    ("1ª Via (Setor Competente) - Juntado [COFIN, [X]]", ["Recebimento"], "juntado"),
    # o volume anterior juntado nao encerra o processo: vale o ultimo volume
    ("1º Volume - Juntado [PROTOC, [Y]] | 2º Volume - Aguardando Andamento [COFIN, [X]]", ["Transferência"], None),
    # a movimentacao "Juntada" e' um documento juntado a ESTE processo: nao encerra
    ("1º Volume - Aguardando Andamento [COFIN, [X]]", ["Transferência", "Juntada | Despacho"], None),
])
def test_processo_juntado_a_outro_vai_para_encerrados_com_o_motivo(conn, situacao, eventos, esperado):
    """Issue #841, criterio 1: a situacao do ultimo volume ou via "Juntado" encerra sozinho, com o motivo, e o processo
    sai da lista do robo como o arquivado."""
    proc = [{"codigo": "ABC123", "numero": None, "nome": "Processo Alfa", "situacao": situacao,
             "movimentacoes": [{**_mov("", e, at_lotacao="COFIN/ORGAO"), "data": f"{20 + i}/10/2026 09:00:00"}
                               for i, e in enumerate(eventos)]}]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), proc)
    assert _encerrado(conn) == esperado
    assert siga.ROTULO_MOTIVO.get(esperado, None) in (None, "juntado a outro processo")
    assert [p["codigo"] for p in siga.processos_para_o_robo(conn)] == ([] if esperado else ["ABC123"])


def _ler(conn, processo_id, lido, situacao="1º Volume - Aguardando Andamento [COFIN, [X]]"):
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_leituras (processo_id, lido_em, situacao) VALUES (?,?,?)",
                     (processo_id, _banco(lido), situacao))


def _arquivar(conn, processo_id, lido=None):
    _ler(conn, processo_id, lido or AGORA - _min(60), "1º Volume - Aguardando Andamento [ARQUIVO, [X]]")


def test_lista_do_robo_e_rodada_completa_nao_trazem_processo_encerrado(conn, robo):
    _arquivar(conn, robo.ids[1])
    assert [p["nome"] for p in siga.processos_para_o_robo(conn)] == ["Processo Alfa", "Processo Gama"]
    r = siga.iniciar_rodada(conn, AGORA)
    assert r["tipo"] == "automatica" and [p["nome"] for p in r["processos"]] == ["Processo Alfa", "Processo Gama"]
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(2))
    _pedir(conn, robo, None, AGORA + _min(3))                # "todos" tambem nao traz o encerrado
    r2 = siga.iniciar_rodada(conn, AGORA + _min(3))
    assert [p["nome"] for p in r2["processos"]] == ["Processo Alfa", "Processo Gama"]
    siga.terminar_rodada(conn, r2["rodada_id"], [], AGORA + _min(4))
    _pedir(conn, robo, robo.ids[1], AGORA + _min(5))         # pedido da pessoa para aquele processo: e' lido
    r3 = siga.iniciar_rodada(conn, AGORA + _min(5))
    assert [p["nome"] for p in r3["processos"]] == ["Processo Beta"]


def test_so_processos_encerrados_nao_abrem_rodada_automatica(conn, robo):
    for pid in robo.ids:
        _arquivar(conn, pid)
    assert siga.iniciar_rodada(conn, AGORA) == {"rodada_id": None, "tipo": None, "processos": []}
    assert _conta(conn, "siga_rodadas") == 0


def test_rodada_completa_no_maximo_uma_vez_por_hora(conn, robo):
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [], AGORA + _min(3))
    for minutos in (15, 30, 45, 58):
        assert siga.iniciar_rodada(conn, AGORA + _min(minutos))["rodada_id"] is None
    assert _conta(conn, "siga_rodadas") == 1
    r2 = siga.iniciar_rodada(conn, AGORA + _min(59))        # a tarefa de hora em hora, com a folga de 1 minuto
    assert r2["tipo"] == "automatica" and len(r2["processos"]) == 3


def _nao_lido_do_beta(conn, robo, lido, agora):
    """Beta lido em `lido`; a rodada de `agora` nao consegue le-lo. -> os avisos logo depois."""
    _ler(conn, robo.ids[1], lido)
    r = siga.iniciar_rodada(conn, agora)
    siga.terminar_rodada(conn, r["rodada_id"], [{"codigo": "DEF456", "numero": None, "motivo": "Não abriu"}],
                         agora + _min(1))
    return siga.situacao_robo(conn, agora + _min(1))["avisos"]


def test_processo_vivo_sem_leitura_ha_30_minutos_nao_mostra_nao_lido(conn, robo):
    assert _nao_lido_do_beta(conn, robo, AGORA - _min(30), AGORA) == []


def test_processo_vivo_sem_leitura_ha_mais_de_2_horas_uteis_mostra_nao_lido(conn, robo):
    agora = _cuiaba(2026, 10, 28, 11)
    assert _nao_lido_do_beta(conn, robo, _cuiaba(2026, 10, 28, 8, 30), agora) == [
        {"tipo": "nao_lido", "processo_id": robo.ids[1], "texto": "não lido às 11:00: Não abriu"},
        {"tipo": "nao_lidos", "processo_id": None, "texto": "1 de 3 processos não foi lido"}]


def test_nao_lido_conta_das_8h_quando_a_ultima_leitura_e_de_ontem(conn, robo):
    # a mesma regra de horario do atraso geral: a leitura de ontem as 17h nao acusa as 9h
    assert _nao_lido_do_beta(conn, robo, _cuiaba(2026, 10, 27, 17), _cuiaba(2026, 10, 28, 9)) == []


def test_processo_encerrado_nao_mostra_nao_lido(conn, robo):
    _pedir(conn, robo, robo.ids[1], AGORA)
    _arquivar(conn, robo.ids[1], _cuiaba(2026, 10, 27, 9))
    r = siga.iniciar_rodada(conn, AGORA)
    siga.terminar_rodada(conn, r["rodada_id"], [{"codigo": "DEF456", "numero": None, "motivo": "Não abriu"}],
                         AGORA + _min(1))
    assert siga.situacao_robo(conn, AGORA + _min(1))["avisos"] == []


def test_atraso_do_monitor_so_olha_os_processos_vivos(conn, robo):
    agora = _cuiaba(2026, 10, 28, 11)
    _arquivar(conn, robo.ids[1], _cuiaba(2026, 10, 27, 9))
    # so' o encerrado tem leitura, e antiga: ninguem esta' atrasado

    def sem_leitura():
        return [a["mensagem"] for a in siga.avisos(conn, agora.date(), agora) if a["tipo"] == "siga_sem_leitura"]
    assert siga.painel(conn, agora)["atrasado"] is False and sem_leitura() == []
    _ler(conn, robo.ids[0], _cuiaba(2026, 10, 28, 8, 30))
    assert siga.painel(conn, agora)["atrasado"] is True
    assert sem_leitura() == ["monitor do SIGA sem leitura desde 28/10 08:30"]
    # leitura mais nova so' do encerrado nao desliga o atraso dos vivos
    _arquivar(conn, robo.ids[1], _cuiaba(2026, 10, 28, 10, 50))
    assert siga.painel(conn, agora)["atrasado"] is True


def test_processo_arquivado_nao_avisa_parado(conn):
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    proc = _leitura(numero="SINFRA-PRO-2026/00001")[:1]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 10), proc)
    hoje = datetime.date(2026, 11, 12)                                  # 10 dias uteis sem movimentacao

    def parados():
        return [a["tipo"] for a in siga.avisos(conn, hoje) if a["tipo"] == "siga_parado"]
    assert parados() == ["siga_parado"]
    proc[0]["movimentacoes"] += [{**_mov("", "Arquivamento", at_lotacao="COFIN/ORGAO"), "data": "28/10/2026 10:30:00"}]
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 11), proc)
    assert parados() == []



# --- andou na ultima leitura: corte na ultima rodada completa (04/12/2026) ---------------------------------

def _leitura_de(i, novas=()):
    movs = [_mov("2026-10-20 08:00:00", "Transferência", at_lotacao="GABIN/ORGAO"), *novas]
    return {"codigo": f"ANDOU{i}0000", "numero": f"ORGAO-PRO-2026/0060{i}", "nome": f"Processo {i}",
            "situacao": "1º Volume - Aguardando Andamento [COFIN, [X]]",
            "movimentacoes": [{**m, "data": _br(m["data"])} for m in movs]}


def _gravar_em(conn, lido, processos, criado):
    """Grava a leitura e carimba o `criado_em` (o relogio do servidor) do que ela gravou: a linha do tempo do teste."""
    antes = {t: conn.execute(f"SELECT COALESCE(MAX(id), 0) FROM {t}").fetchone()[0]
             for t in ("siga_leituras", "siga_movimentacoes")}
    siga.gravar_leitura(conn, lido, processos)
    with db.mutacao(conn):
        for t, ultimo in antes.items():
            conn.execute(f"UPDATE {t} SET criado_em=? WHERE id>?", (_banco(criado), ultimo))


def _rodada(conn, completa, inicio, fim, falha=None):
    with db.mutacao(conn):
        conn.execute("INSERT INTO siga_rodadas (tipo, completa, processos, iniciada_em, terminada_em, falha, nao_lidos) "
                     "VALUES ('automatica', ?, '[]', ?, ?, ?, ?)",
                     (completa, _banco(inicio), _banco(fim), falha, None if falha else "[]"))


def _andaram(conn):
    d = siga.painel(conn, AGORA)
    return sorted(p["numero"] for p in d["processos"] if p["andou_na_ultima_leitura"]), d["resumo_leitura"]["andaram"]


NOVA_DAS_8H30 = _mov("2026-10-28 08:30:00", "Transferência", at_lotacao="COFIN/ORGAO")


def test_leitura_parcial_depois_da_completa_mantem_os_movimentados_destacados(conn):
    nova = NOVA_DAS_8H30
    _gravar_em(conn, _cuiaba(2026, 10, 28, 8), [_leitura_de(i) for i in range(6)], _cuiaba(2026, 10, 28, 8))
    # a rodada completa das 9h: quatro dos seis andaram
    _rodada(conn, 1, _cuiaba(2026, 10, 28, 9), _cuiaba(2026, 10, 28, 9, 5))
    _gravar_em(conn, _cuiaba(2026, 10, 28, 9), [_leitura_de(i, [nova] if i < 4 else []) for i in range(6)],
               _cuiaba(2026, 10, 28, 9, 2))
    quatro = [f"ORGAO-PRO-2026/0060{i}" for i in range(4)]
    assert _andaram(conn) == (quatro, 4)
    # a leitura parcial das 9h30 (um dos quatro e um dos parados, nada novo) nao apaga o destaque
    _rodada(conn, 0, _cuiaba(2026, 10, 28, 9, 30), _cuiaba(2026, 10, 28, 9, 31))
    _gravar_em(conn, _cuiaba(2026, 10, 28, 9, 30), [_leitura_de(0, [nova]), _leitura_de(5)], _cuiaba(2026, 10, 28, 9, 30))
    assert _andaram(conn) == (quatro, 4)
    pid = conn.execute("SELECT id FROM siga_processos WHERE numero=?", (quatro[0],)).fetchone()[0]
    assert siga.detalhe(conn, pid)["processo"]["andou_na_ultima_leitura"] is True
    # a completa seguinte, sem nada novo, tira o destaque de todos
    _rodada(conn, 1, _cuiaba(2026, 10, 28, 9, 50), _cuiaba(2026, 10, 28, 9, 55))
    _gravar_em(conn, _cuiaba(2026, 10, 28, 9, 50), [_leitura_de(i, [nova] if i < 4 else []) for i in range(6)],
               _cuiaba(2026, 10, 28, 9, 52))
    assert _andaram(conn) == ([], 0)


def test_rodada_completa_com_falha_nao_vira_o_corte_do_destaque(conn):
    _gravar_em(conn, _cuiaba(2026, 10, 28, 8), [_leitura_de(i) for i in range(2)], _cuiaba(2026, 10, 28, 8))
    _rodada(conn, 1, _cuiaba(2026, 10, 28, 9), _cuiaba(2026, 10, 28, 9, 5))
    _gravar_em(conn, _cuiaba(2026, 10, 28, 9), [_leitura_de(0, [NOVA_DAS_8H30]), _leitura_de(1)], _cuiaba(2026, 10, 28, 9, 2))
    _rodada(conn, 1, _cuiaba(2026, 10, 28, 9, 40), _cuiaba(2026, 10, 28, 9, 41), falha="tempo esgotado")
    assert _andaram(conn) == (["ORGAO-PRO-2026/00600"], 1)


@pytest.mark.parametrize("primeira", [30, 31])
@pytest.mark.parametrize("juntos", [False, True])
def test_processo_compartilhado_so_encerra_quando_todas_sao_recebidas(conn, primeira, juntos):
    numero = "SINFRA-PRO-2026/00001"
    pid = _protocolo_enviado(conn, numero)
    agora = _cuiaba(2026, 10, 28, 11)
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (30, 7, 3, 'reajuste', '2026-09', 'protocolada')")
    if juntos:
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (pid,))
    conn.commit()
    siga.gravar_leitura(conn, agora, _leitura(numero=numero)[:1])
    if not juntos:
        outro = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                             "SELECT 7, 'unico', 'reajuste', usuario_id, 'enviado', ? FROM protocolos WHERE id=?",
                             ("  " + numero.lower(), pid)).lastrowid
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (outro,))
        conn.commit()
    sp = conn.execute("SELECT id FROM siga_processos WHERE codigo='ABC123'").fetchone()[0]
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE id=?", (primeira,))
    conn.commit()
    assert _encerrado(conn) is None and sp not in siga.fora_do_robo(conn)
    assert {m["id"] for m in siga.detalhe(conn, sp, agora)["processo"]["medicoes"]} == {30, 31}
    avisos = siga.avisos(conn, datetime.date(2026, 11, 20), agora)
    assert [a["medicao_id"] for a in avisos if a["tipo"] == "siga_parado"] == [31 if primeira == 30 else 30]
    if not juntos:
        with db.mutacao(conn):
            siga.registrar_link_protocolo(conn, 1, outro, "ABC123", numero)
        assert siga.do_protocolo(conn, outro)["codigo"] == "ABC123"
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE id IN (30,31)")
    conn.commit()
    assert _encerrado(conn) == "recebida" and siga.fora_do_robo(conn)[sp] == "recebida"
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=30")
    conn.commit()
    assert _encerrado(conn) is None and sp not in siga.fora_do_robo(conn)


@pytest.mark.parametrize("momento", ["antes", "depois"])
@pytest.mark.parametrize("par", [True, False])
def test_vinculo_do_par_independe_da_ordem_da_primeira_leitura(conn, momento, par):
    numero = "SINFRA-PRO-2026/00001"
    pid = _protocolo_enviado(conn, numero)
    agora = _cuiaba(2026, 10, 28, 11)
    if momento == "antes":
        siga.gravar_leitura(conn, agora, _leitura(numero=numero)[:1])
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (32, 7, ?, 'reajuste', '2026-09', 'protocolada')", (3 if par else 4,))
    outro = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                         "SELECT 7, 'unico', 'reajuste', usuario_id, 'enviado', ? FROM protocolos WHERE id=?",
                         (numero.lower(), pid)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 32)", (outro,))
    conn.commit()
    siga.gravar_leitura(conn, agora, _leitura(numero=numero, codigo=None if par else "ABC123")[:1])
    if par:
        if momento == "depois":
            assert siga.codigo_do_protocolo(conn, outro) is None
        with db.mutacao(conn):
            siga.registrar_link_protocolo(conn, 1, outro, "ABC123", numero)
        assert siga.codigo_do_protocolo(conn, pid) == siga.codigo_do_protocolo(conn, outro) == "ABC123"
        assert {m["id"] for m in siga.detalhe(conn, 1, agora)["processo"]["medicoes"]} == {31, 32}
    else:
        assert siga.codigo_do_protocolo(conn, outro) is None
        assert siga.codigo_do_protocolo(conn, pid) == ("ABC123" if momento == "antes" else None)


# --- as ultimas leituras pelo indice: `siga_leituras` cresce a cada hora util e a tela nao pode crescer junto --------

def _leitura_gravada(conn, processo_id, lido_em, situacao=None, vazia=0, linha=None):
    """Uma linha de `siga_leituras`, com o `criado_em` um minuto depois do `lido_em` (UTC do banco)."""
    conn.execute("INSERT INTO siga_leituras (id, processo_id, lido_em, situacao, sem_movimentacoes, criado_em) "
                 "VALUES (?,?,?,?,?,datetime(?, '+1 minute'))", (linha, processo_id, lido_em, situacao, vazia, lido_em))


def test_ultimas_leituras_de_quem_nunca_foi_lido_foi_lido_uma_vez_e_teve_leitura_vazia(conn):
    nunca, uma, varias, so_vazia = (conn.execute("INSERT INTO siga_processos (codigo) VALUES (?)", (f"LIDO{i}0",)).lastrowid
                                    for i in range(4))
    _leitura_gravada(conn, uma, "2026-10-26 12:00:00", "A")
    # fora da ordem de gravacao: a ultima e' a de `lido_em` maior, nao a gravada por ultimo
    _leitura_gravada(conn, varias, "2026-10-28 12:00:00", "D")
    _leitura_gravada(conn, varias, "2026-10-26 12:00:00", "B")
    _leitura_gravada(conn, varias, "2026-10-27 12:00:00", "C")
    _leitura_gravada(conn, varias, "2026-10-28 13:00:00", None, vazia=1)        # lida, mas nao vale como situacao (#841)
    _leitura_gravada(conn, so_vazia, "2026-10-27 09:00:00", None, vazia=1)
    conn.commit()
    assert siga._situacoes(conn) == {uma: "A", varias: "D"}
    assert siga._ultimas_leituras(conn) == {uma: "2026-10-26 12:00:00", varias: "2026-10-28 13:00:00",
                                            so_vazia: "2026-10-27 09:00:00"}
    assert siga._ultima_leitura(conn) == "2026-10-28 13:00:00"
    assert {pid: (r["lido_em"], r["criado_em"], r["anterior"]) for pid, r in siga._leituras(conn).items()} == {
        uma: ("2026-10-26 12:00:00", "2026-10-26 12:01:00", None),
        varias: ("2026-10-28 13:00:00", "2026-10-28 13:01:00", "2026-10-28 12:01:00"),
        so_vazia: ("2026-10-27 09:00:00", "2026-10-27 09:01:00", None)}
    assert siga._segundas_leituras(conn) == {varias: "2026-10-27 12:01:00"}
    # o recorte por processo: so' o pedido; nenhum pedido, nada
    for leitura in (siga._situacoes, siga._leituras, siga._segundas_leituras):
        inteira = leitura(conn)
        assert leitura(conn, [varias, nunca]) == {varias: inteira[varias]} and leitura(conn, []) == {}, leitura.__name__


def test_ultima_leitura_sem_leitura_nenhuma(conn):
    assert siga._ultima_leitura(conn) is None and siga._ultimas_leituras(conn) == {}
    conn.execute("INSERT INTO siga_processos (codigo) VALUES ('LIDO00')")
    assert siga._ultima_leitura(conn) is None and siga.painel(conn, AGORA)["lido_em"] is None


@pytest.mark.parametrize("ler", [
    lambda c, pid: siga.painel(c, AGORA), lambda c, pid: siga.detalhe(c, pid, AGORA),
    lambda c, pid: siga.processos_a_conferir(c, AGORA), lambda c, pid: siga.avisos(c, AGORA.date(), AGORA),
    lambda c, pid: siga.saude(c), lambda c, pid: siga.fora_do_robo(c),
    lambda c, pid: siga.posicao_das_medicoes(c, [31], AGORA.date()), lambda c, pid: siga.protocolo_novo_pendente(c, [31]),
], ids=["painel", "detalhe", "a-conferir", "avisos", "saude", "fora-do-robo", "posicao", "protocolo-novo"])
def test_leitura_do_siga_nao_custa_mais_com_o_acumulo_de_leituras(conn, ler):
    """Medido em 26/12/2026: com um ano a mais de leituras (12 vezes a tabela), a tela SIGA e a fila de avisos custavam
    quatro vezes mais, porque quatro consultas e o MAX percorriam a tabela inteira."""
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    for hora in (8, 9, 10):
        siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, hora), [*_leitura(numero="SINFRA-PRO-2026/00001"),
                                                               *_leitura_unica("ORGAO-PRO-2026/00012", "GAM777")])
    # dois processos na mesma medicao (o do protocolo e este) e um solto
    conn.execute("UPDATE siga_processos SET contrato_id=7, medicao_id=31, categoria='medicoes' WHERE codigo='GAM777'")
    ids = [r[0] for r in conn.execute("SELECT id FROM siga_processos ORDER BY id")]
    conn.commit()
    # como na producao, a rodada terminou: a conferencia do que chegou dela tambem nao percorre o acumulo, que e' de antes
    rodada = siga.iniciar_rodada(conn, _cuiaba(2026, 10, 28, 9, 58))["rodada_id"]
    siga.terminar_rodada(conn, rodada, [], _cuiaba(2026, 10, 28, 9, 59))
    conn.execute("UPDATE siga_leituras SET id=id+100000, criado_em=datetime(lido_em, '+1 minute')")
    chegaram = siga.situacao_robo(conn, AGORA)["ultima"]
    assert (chegaram["lidos"], chegaram["nao_lidos"]) == (len(ids), [])
    antes = passos_do_sqlite(conn, lambda: ler(conn, ids[0]))
    inicio = datetime.datetime(2025, 1, 1)
    for n, (pid, h) in enumerate(((pid, h) for pid in ids for h in range(1500)), start=1):
        _leitura_gravada(conn, pid, str(inicio + datetime.timedelta(hours=h)), "1º Volume - Aguardando [PROTOC, [Y]]", linha=n)
    conn.commit()
    depois = passos_do_sqlite(conn, lambda: ler(conn, ids[0]))
    assert antes > 0 and depois <= antes * 1.05, (antes, depois)
    assert siga.situacao_robo(conn, AGORA)["ultima"] == chegaram


def test_a_conferir_so_monta_os_processos_sem_medicao_e_sem_envio(conn):
    """A Inicio montava todos os processos (com as movimentacoes de cada um) para mostrar os poucos que faltam ligar."""
    _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")                                        # a 3a medicao da Obra Alfa
    nomes = {"SOL001": "4ª Medição - Obra Alfa", "SOL002": "Licença ambiental", "ARQ001": "5ª Medição - Obra Alfa",
             "SOL003": "6ª Medição - Obra Alfa"}
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), _leitura(numero="SINFRA-PRO-2026/00001")[:1] + [
        {**_leitura_unica(f"ORGAO-PRO-2026/0007{i}", codigo)[0], "nome": nome}
        for i, (codigo, nome) in enumerate(nomes.items())])
    id_de = {r[0]: r[1] for r in conn.execute("SELECT codigo, id FROM siga_processos")}
    _arquivar(conn, id_de["ARQ001"], _cuiaba(2026, 10, 28, 10))
    lidas = []
    conn.set_trace_callback(lambda sql: lidas.append(sql) if "FROM siga_movimentacoes" in sql else None)
    try:
        lista = siga.processos_a_conferir(conn, AGORA)
    finally:
        conn.set_trace_callback(None)
    assert [p["id"] for p in lista] == [id_de["SOL001"], id_de["SOL003"]]
    # o mesmo recorte da tela SIGA, na mesma ordem
    assert [p["id"] for p in lista] == [
        p["id"] for p in siga.painel(conn, AGORA)["processos"] if not p["encerrado"] and p["categoria"] == "medicoes"
        and p["medicao_id"] is None and p["protocolo_id"] is None]
    assert len(lidas) == len(nomes)                      # uma leitura por processo solto; a do que ja' tem envio, nao
    conn.execute("UPDATE siga_processos SET contrato_id=7, medicao_id=31 WHERE protocolo_id IS NULL")
    assert siga.processos_a_conferir(conn, AGORA) == []


def test_par_de_protocolos_e_procurado_so_na_obra_do_envio(conn):
    """Cada envio da obra procurava o seu par lendo os envios da empresa inteira. O par e' sempre da mesma obra: o
    recorte da' a mesma resposta."""
    numero = "SINFRA-PRO-2026/00001"
    alfa = _protocolo_enviado(conn, numero)
    uid = conn.execute("SELECT usuario_id FROM protocolos").fetchone()[0]
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (8, 'SINFRA', 'IC 2/2026', 'Obra', 100, 'Obra Beta')")

    def envio(contrato, medicao, tipo):
        conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                     "VALUES (?,?,3,?,'2026-09','protocolada')", (medicao, contrato, tipo))
        pid = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao, numero_orgao) "
                           "VALUES (?,'unico',?,?,'enviado',?)", (contrato, tipo, uid, numero)).lastrowid
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?,?)", (pid, medicao))
        return pid
    alfa_reajuste = envio(7, 32, "reajuste")
    beta, beta_reajuste = envio(8, 41, "execucao"), envio(8, 42, "reajuste")         # o mesmo numero, noutra obra
    todos = siga._pares_de_protocolos(conn)
    assert todos == {alfa: alfa_reajuste, alfa_reajuste: alfa, beta: beta_reajuste, beta_reajuste: beta}
    assert siga._pares_de_protocolos(conn, alfa) == {alfa: alfa_reajuste, alfa_reajuste: alfa}
    assert all(siga._pares_de_protocolos(conn, p)[p] == todos[p] for p in todos)
    assert siga._pares_de_protocolos(conn, 999_999) == {} and siga.codigo_do_protocolo(conn, 999_999) is None


# --- o recorte por obra (`GET /api/siga?obra=`), para as paginas da obra e da medicao ----------------------------

def _duas_obras_com_processos(conn) -> dict[str, int]:
    """Obra Alfa (7, com a medicao 31) e Obra Beta (8, com a 41): um processo de cada jeito que a tela conhece."""
    protocolo = _protocolo_enviado(conn, "SINFRA-PRO-2026/00001")
    conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
                 "VALUES (8, 'SINFRA', 'IC 2/2026', 'Obra', 100, 'Obra Beta')")
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (41, 8, 1, 'execucao', '2026-09', 'protocolada')")
    conn.commit()
    codigos = ("DALFA1", "DBETA1", "PROTBETA", "ADITBETA", "AVULSO1", "CITADO1")
    siga.gravar_leitura(conn, _cuiaba(2026, 10, 28, 9), [
        {"codigo": c, "numero": f"ORGAO-PRO-2026/0008{i}", "nome": f"Processo {c}", "situacao": SITUACAO_COFIN,
         "movimentacoes": [{**_mov("", "Transferência", at_lotacao="COFIN/ORGAO"), "data": f"{dia}/10/2026 09:00:00"}
                           for dia in (10 + i, 20 + i)]} for i, c in enumerate(codigos)])
    do_alfa, beta = "contrato_id=7, medicao_id=31", "contrato_id=8, medicao_id=41"
    for codigo, vinculo in {"DALFA1": do_alfa, "DBETA1": beta, "CITADO1": beta, "ADITBETA": "contrato_id=8",
                            "PROTBETA": f"contrato_id=8, protocolo_id={protocolo}"}.items():
        conn.execute(f"UPDATE siga_processos SET {vinculo} WHERE codigo=?", (codigo,))
    # a resposta do orgao na medicao da Alfa trouxe o processo CITADO1, que depois alguem passou para a Beta
    envio = conn.execute("INSERT INTO envios (tipo, usuario_id, remetente, para, copia, assunto) "
                         "SELECT 'planilha', id, 'u@exemplo.com.br', '[]', '[]', 'Planilha' FROM usuarios").lastrowid
    id_de = {r[0]: r[1] for r in conn.execute("SELECT codigo, id FROM siga_processos")}
    conn.execute("INSERT INTO medicao_respostas_orgao (medicao_id, envio_id, mensagem_id, remetente, recebida_em, "
                 "siga_processo_id) VALUES (31, ?, 'm1', 'fiscal@exemplo.com.br', '2026-10-28 12:00:00', ?)",
                 (envio, id_de["CITADO1"]))
    conn.commit()
    return id_de


def test_siga_de_uma_obra_tem_as_linhas_da_lista_so_das_paginas_dela(conn):
    id_de = _duas_obras_com_processos(conn)
    painel = siga.painel(conn, AGORA)
    lidas = []
    conn.set_trace_callback(lambda sql: lidas.append(sql) if "FROM siga_movimentacoes" in sql else None)
    try:
        alfa = siga.da_obra(conn, 7, AGORA)
    finally:
        conn.set_trace_callback(None)
    # da obra, sem medicao (o avulso, o ligado so' ao envio e o aditivo, que a medicao reconhece pelo numero) e o citado
    # por uma resposta dela; o da medicao de outra obra fica fora
    fora = {id_de["DBETA1"]}
    assert {p["id"] for p in alfa["processos"]} == set(id_de.values()) - fora
    # as mesmas linhas, na mesma ordem; o resto do painel, que se conta sobre todos, nao vai
    assert alfa == {"lido_em": painel["lido_em"], "processos": [p for p in painel["processos"] if p["id"] not in fora]}
    assert len(lidas) == len(alfa["processos"]) == 5
    beta = siga.da_obra(conn, 8, AGORA)["processos"]
    assert {p["id"] for p in beta} == set(id_de.values()) - {id_de["DALFA1"]}
    # obra que nao existe: so' os sem medicao, sem erro, como os outros filtros por obra
    assert {p["id"] for p in siga.da_obra(conn, 999, AGORA)["processos"]} == {
        id_de["PROTBETA"], id_de["ADITBETA"], id_de["AVULSO1"]}


def test_lido_em_do_recorte_e_o_da_ultima_leitura_de_todas(conn):
    """A pagina da medicao escreve "Lido do SIGA as HH:MM": e' a hora da rodada, ainda que os processos da obra nao
    estejam nela."""
    id_de = _duas_obras_com_processos(conn)
    _ler(conn, id_de["DBETA1"], _cuiaba(2026, 10, 28, 12))
    assert siga.da_obra(conn, 7, AGORA)["lido_em"] == siga.painel(conn, AGORA)["lido_em"] == "2026-10-28T16:00:00+00:00"


def _par_enviado_sem_numero(conn):
    pid = _protocolo_enviado(conn, None)
    conn.execute("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) "
                 "VALUES (30, 7, 3, 'reajuste', '2026-09', 'protocolada')")
    outro = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao) "
                         "SELECT 7, 'unico', 'reajuste', usuario_id, 'enviado' FROM protocolos WHERE id=?",
                         (pid,)).lastrowid
    conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (outro,))
    conn.commit()
    with db.mutacao(conn):
        siga.registrar_link_protocolo(conn, 1, pid, "ABC123", None)
    return pid, outro


@pytest.mark.parametrize("trocar", [30, 31])
def test_mesmo_link_sem_numero_dois_protocolos_do_par(conn, trocar):
    pid, outro = _par_enviado_sem_numero(conn)
    agora = _cuiaba(2026, 10, 28, 11)
    with db.mutacao(conn):
        for _ in range(2):
            siga.registrar_link_protocolo(conn, 1, outro, "ABC123", None)
    assert siga.do_protocolo(conn, pid)["codigo"] == siga.do_protocolo(conn, outro)["codigo"] == "ABC123"
    siga.gravar_leitura(conn, agora, _leitura()[:1])
    sp, = conn.execute("SELECT id FROM siga_processos").fetchall()
    def processo():
        return siga.detalhe(conn, sp[0], agora)["processo"]
    assert processo()["medicao_ids"] == [30, 31]
    assert processo()["medicao_ids_sem_protocolo"] == []
    assert {m["id"] for m in processo()["medicoes"]} == {30, 31}
    posicoes = siga.posicao_das_medicoes(conn, [30, 31], agora.date())
    assert posicoes[30] == posicoes[31]
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE id=31")
    assert _encerrado(conn) is None
    conn.execute("UPDATE medicoes SET estado='recebida' WHERE id=30")
    assert _encerrado(conn) == "recebida"
    conn.execute("UPDATE medicoes SET estado='protocolada'")
    conn.commit()
    manter, mudar = (pid, outro) if trocar == 30 else (outro, pid)
    with db.mutacao(conn):
        siga.registrar_link_protocolo(conn, 1, mudar, "NOVO456", None)
    assert siga.codigo_do_protocolo(conn, manter) == "ABC123"
    assert siga.codigo_do_protocolo(conn, mudar) == "NOVO456"
    assert processo()["medicao_ids"] == [31 if trocar == 30 else 30]
    # O número encontrado depois pelo robô não desfaz a escolha de links distintos.
    conn.execute("UPDATE protocolos SET numero_orgao=(SELECT numero FROM siga_processos WHERE id=?)", (sp[0],))
    assert processo()["medicao_ids"] == [31 if trocar == 30 else 30]


@pytest.mark.parametrize("mudanca", ["obra", "numero", "competencia", "cancelada", "terceiro"])
def test_mesmo_link_sem_numero_recusa_fora_do_par(conn, mudanca):
    pid, outro = _par_enviado_sem_numero(conn)
    if mudanca == "obra":
        conn.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos) "
                     "SELECT 8, orgao, 'IC 2/2026', objeto, valor_original_centavos FROM contratos WHERE id=7")
        conn.execute("UPDATE medicoes SET contrato_id=8 WHERE id=30")
        conn.execute("UPDATE protocolos SET contrato_id=8 WHERE id=?", (outro,))
    elif mudanca == "numero":
        conn.execute("UPDATE medicoes SET numero=4 WHERE id=30")
    elif mudanca == "competencia":
        conn.execute("UPDATE medicoes SET competencia='2026-10' WHERE id=30")
    elif mudanca == "cancelada":
        conn.execute("UPDATE medicoes SET estado='cancelada' WHERE id=30")
    else:
        with db.mutacao(conn):
            siga.registrar_link_protocolo(conn, 1, outro, "ABC123", None)
        outro = conn.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, usuario_id, situacao) "
                             "SELECT 7, 'unico', 'reajuste', usuario_id, 'enviado' FROM protocolos WHERE id=?",
                             (pid,)).lastrowid
        conn.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (?, 30)", (outro,))
    conn.commit()
    with pytest.raises(ValueError, match=siga.LIGADO_A_OUTRO), db.mutacao(conn):
        siga.registrar_link_protocolo(conn, 1, outro, "ABC123", None)
    assert siga.codigo_do_protocolo(conn, pid) == "ABC123"
    assert siga.codigo_do_protocolo(conn, outro) is None

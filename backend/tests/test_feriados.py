import datetime
import time

from app import feriados
from app.feriados import dia_util, dias_uteis_entre

D = datetime.date


def test_pascoa_e_paixao():
    assert feriados.pascoa(2026) == D(2026, 4, 5)
    assert feriados.pascoa(2027) == D(2027, 3, 28)
    assert D(2026, 4, 3) in feriados.nacionais(2026)          # Paixao de Cristo


def test_consciencia_negra_so_a_partir_de_2024():
    assert D(2026, 11, 20) in feriados.nacionais(2026)
    assert D(2023, 11, 20) not in feriados.nacionais(2023)


def test_falencias_reais_do_backup():
    # emissao conta como 1o dia; sem feriado no meio, igual a antiga
    assert feriados.somar_dias_uteis(D(2026, 7, 13), 30) == D(2026, 8, 21)
    assert feriados.somar_dias_uteis(D(2026, 6, 17), 30) == D(2026, 7, 28)
    # Corpus Christi (04/06/2026) e' ponto facultativo: conta como dia util
    assert feriados.somar_dias_uteis(D(2026, 5, 14), 30) == D(2026, 6, 24)
    # 07/09 e' feriado: a antiga gravou 11/09, o certo e' 14/09
    assert feriados.somar_dias_uteis(D(2026, 8, 3), 30) == D(2026, 9, 14)


def test_emissao_no_fim_de_semana_comeca_na_segunda():
    assert feriados.somar_dias_uteis(D(2026, 8, 1), 1) == D(2026, 8, 3)


def test_dias_uteis_entre_conta_do_dia_do_envio_ate_ontem():
    """Issue #508: "com o órgão há N dias úteis" -- o dia do envio conta, hoje não; fim de semana e feriado não."""
    qui = datetime.date(2026, 11, 5)
    assert dias_uteis_entre(qui, qui) == 0
    assert dias_uteis_entre(qui, datetime.date(2026, 11, 6)) == 1
    assert dias_uteis_entre(qui, datetime.date(2026, 11, 9)) == 2      # sabado e domingo nao contam
    assert dias_uteis_entre(datetime.date(2026, 10, 30), datetime.date(2026, 11, 3)) == 1   # 02/11 e' feriado
    assert dias_uteis_entre(datetime.date(2026, 11, 9), qui) == 0      # data futura nao conta negativo


def test_dias_uteis_entre_da_o_mesmo_que_contar_dia_a_dia():
    def um_a_um(desde, ate):
        return sum(dia_util(desde + datetime.timedelta(days=i)) for i in range((ate - desde).days))
    inicio = datetime.date(2022, 12, 20)
    for i in range(0, 900, 7):
        for tamanho in (0, 1, 2, 5, 6, 7, 8, 13, 40, 365, 366, 800):
            desde = inicio + datetime.timedelta(days=i)
            ate = desde + datetime.timedelta(days=tamanho)
            assert dias_uteis_entre(desde, ate) == um_a_um(desde, ate), (desde, ate)
    assert dias_uteis_entre(datetime.date(26, 9, 15), datetime.date(2026, 9, 16)) == um_a_um(
        datetime.date(26, 9, 15), datetime.date(2026, 9, 16))


def test_data_antiga_gravada_errada_nao_pesa_na_tela():
    """Uma data com o ano 0026 fazia cada lista contar 730 mil dias, um a um, a cada abertura."""
    desde, ate = datetime.date(26, 9, 15), datetime.date(2026, 9, 16)
    dias_uteis_entre(desde, ate)
    tempos = []
    for _ in range(5):
        a = time.perf_counter()
        dias_uteis_entre(desde, ate)
        tempos.append(time.perf_counter() - a)
    assert min(tempos) < 0.02

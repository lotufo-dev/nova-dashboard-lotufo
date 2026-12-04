"""Desfazer do registro de envio por fora (pagina da medicao, 04/12/2026): a tela mostra "Envio registrado. · Desfazer"
por 15 s; o servidor aceita ate' `JANELA` depois do registro (margem para a rede), so' de quem registrou ou do
administrador, e so' se nada aconteceu depois. Desfazer e' um evento novo na auditoria com o antes completo: nada
financeiro se apaga. As regras de cada registro (planilha/carta e espelho) moram no modulo dele; aqui, o que e' comum.
"""
import datetime

from app import permissoes, tempo

JANELA = datetime.timedelta(seconds=60)
PRAZO_PASSOU = "O prazo para desfazer passou: o registro fica como está (corrija com um registro novo)"
SO_QUEM_REGISTROU = "Só quem registrou o envio (ou o administrador) pode desfazer"


class NaoDesfaz(ValueError):
    """O registro existe, mas nao se desfaz mais (prazo, algo aconteceu depois, ja' desfeito): 409."""


class SemPermissao(PermissionError):
    """Outro usuario, sem ser o administrador: 403."""


def conferir(usuario: dict, registrou_id: int | None, registrado_em: str | None) -> None:
    """Quem pede e quando. `registrado_em`: o carimbo UTC do banco ('AAAA-MM-DD HH:MM:SS') do registro."""
    if registrou_id != usuario["id"] and not permissoes.tem(usuario["perfil"], "administrar"):
        raise SemPermissao(SO_QUEM_REGISTROU)
    try:
        quando = datetime.datetime.fromisoformat(registrado_em or "").replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        raise NaoDesfaz(PRAZO_PASSOU) from None
    if tempo.agora_utc() - quando > JANELA:
        raise NaoDesfaz(PRAZO_PASSOU)

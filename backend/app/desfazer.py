"""Desfazer do registro de envio por fora (pagina da medicao, 04/12/2026): a tela mostra "Envio registrado. · Desfazer"
por 15 s; o servidor aceita ate' `JANELA` depois do registro (margem para a rede), so' de quem registrou ou do
administrador, e so' se nada aconteceu depois. Desfazer e' um evento novo na auditoria com o antes completo: nada
financeiro se apaga. As regras de cada registro (planilha/carta e espelho) moram no modulo dele; aqui, o que e' comum.
Issue #1046 (filha da #1004): a remocao de peca do protocolo e de anexo do pleito tambem age no primeiro clique e
tem o Desfazer, nas mesmas regras (`remocao`); a remocao ja' era uma marca (`removida_em`), nada se apagava.
"""
import datetime

from app import permissoes, tempo

JANELA = datetime.timedelta(seconds=60)
PRAZO_PASSOU = "O prazo para desfazer passou: o registro fica como está (corrija com um registro novo)"
SO_QUEM_REGISTROU = "Só quem registrou o envio (ou o administrador) pode desfazer"
SO_QUEM_REMOVEU = "Só quem removeu (ou o administrador) pode desfazer a remoção"
# o registro por fora encerrou um envio pelo sistema que nao se sabe se saiu: desfeito, o envio reabriria sem trava
ENCERROU_O_ENVIO = "Este registro encerrou o envio retido pelo sistema: ele não se desfaz mais"
JA_DESFEITA = "A remoção já foi desfeita"


class NaoDesfaz(ValueError):
    """O registro existe, mas nao se desfaz mais (prazo, algo aconteceu depois, ja' desfeito): 409."""


class SemPermissao(PermissionError):
    """Outro usuario, sem ser o administrador: 403."""


def conferir(usuario: dict, registrou_id: int | None, registrado_em: str | None,
             sem_permissao: str = SO_QUEM_REGISTROU) -> None:
    """Quem pede e quando. `registrado_em`: o carimbo UTC do banco ('AAAA-MM-DD HH:MM:SS') do registro."""
    if registrou_id != usuario["id"] and not permissoes.tem(usuario["perfil"], "administrar"):
        raise SemPermissao(sem_permissao)
    try:
        quando = datetime.datetime.fromisoformat(registrado_em or "").replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        raise NaoDesfaz(PRAZO_PASSOU) from None
    if tempo.agora_utc() - quando > JANELA:
        raise NaoDesfaz(PRAZO_PASSOU)


def remocao(conn, usuario: dict, entidade: str, entidade_id: int, acao: str, chave: str, item_id: int,
            removido_em: str | None) -> int:
    """O desfazer de uma remocao (#1046): `removido_em` e' a marca da linha (None = em vigor, ja' desfeita ou nunca
    removida). Quem removeu sai do evento `acao` da auditoria com `chave` = `item_id` em `depois`; o prazo conta da
    marca. Devolve o id do evento da remocao, para o evento do desfazer apontar para ele. Dentro da mutacao de quem
    chama."""
    if removido_em is None:
        raise NaoDesfaz(JA_DESFEITA)
    ev = conn.execute("SELECT id, usuario_id FROM audit_log WHERE entidade=? AND entidade_id=? AND acao=? "
                      "AND json_extract(depois, ?)=? ORDER BY id DESC LIMIT 1",
                      (entidade, str(entidade_id), acao, f"$.{chave}", item_id)).fetchone()
    if ev is None:
        raise NaoDesfaz(PRAZO_PASSOU)
    conferir(usuario, ev["usuario_id"], removido_em, SO_QUEM_REMOVEU)
    return ev["id"]

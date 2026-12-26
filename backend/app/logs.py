"""Logs em arquivo quando `DASH_LOG_DIR` esta definida (producao).

Sem a variavel nada muda: o uvicorn segue escrevendo no stdout (dev e testes). Com
ela, o log da aplicacao E os do uvicorn (erro e acesso) vao para
`<DASH_LOG_DIR>/dashboard.log`, rotacionado a meia-noite, 30 dias guardados.
"uvicorn" e "uvicorn.access" recebem o handler e deixam de propagar (a raiz ja o
tem: propagar duplicaria a linha); "uvicorn.error" propaga para "uvicorn".

O tamanho tem teto, porque pedido sem login tambem vira linha: o arquivo do dia para em `TETO_DO_DIA` (aviso e erro,
no dobro) e volta a gravar no do dia seguinte; o endereco e o metodo do pedido sao cortados em
`ENDERECO_MAX` e `METODO_MAX` (o servidor aceita qualquer palavra, de qualquer tamanho, no lugar do metodo).
"""

import logging
import logging.handlers
import os
from pathlib import Path

_LOGGERS = ("", "uvicorn", "uvicorn.access")  # uvicorn.error propaga para "uvicorn"
_NOME_HANDLER = "dashboard-arquivo"
TETO_DO_DIA = 100 * 1024 * 1024  # bytes
ENDERECO_MAX = 500
METODO_MAX = 20


class _DiarioComTeto(logging.handlers.TimedRotatingFileHandler):
    """Um arquivo por dia, com teto. Cheio, a linha de rotina deixa de entrar, com um aviso no proprio arquivo; aviso
    e erro ainda entram ate' o dobro, para um excesso de pedidos nao esconder a falha que veio junto."""
    _avisou = False

    def emit(self, record: logging.LogRecord) -> None:
        try:
            if self._cheio(record):
                return
        except Exception:
            self.handleError(record)   # como na classe de origem: o log que falha (disco cheio) nunca para quem chamou
            return
        super().emit(record)

    def _cheio(self, record: logging.LogRecord) -> bool:
        if self.stream is None or self.shouldRollover(record):
            return False
        # pelo descritor: o `tell()` do texto antes grava o que ficou pendente, e com o disco cheio isso falha
        tamanho = os.fstat(self.stream.fileno()).st_size
        if tamanho >= TETO_DO_DIA and not self._avisou:
            self._avisou = True
            super().emit(logging.makeLogRecord({
                "name": __name__, "levelno": logging.WARNING, "levelname": "WARNING",
                "msg": "log no teto do dia: ate a meia-noite so' entram aviso e erro"}))
        return tamanho >= TETO_DO_DIA * (2 if record.levelno >= logging.WARNING else 1)

    def doRollover(self) -> None:
        super().doRollover()
        self._avisou = False


def _cortar(texto, maximo: int):
    return texto[:maximo] + "..." if isinstance(texto, str) and len(texto) > maximo else texto


def _cortar_pedido(record: logging.LogRecord) -> bool:
    """O uvicorn.access grava (cliente, metodo, endereco, versao, status), e metodo e endereco vem inteiros de quem pede."""
    if record.name == "uvicorn.access" and isinstance(record.args, tuple) and len(record.args) == 5:
        cliente, metodo, endereco, versao, status = record.args
        record.args = (cliente, _cortar(metodo, METODO_MAX), _cortar(endereco, ENDERECO_MAX), versao, status)
    return True


def configurar() -> Path | None:
    pasta = os.environ.get("DASH_LOG_DIR")
    if not pasta:
        return None
    destino = Path(pasta)
    destino.mkdir(parents=True, exist_ok=True)
    arquivo = destino / "dashboard.log"
    # create_app() pode rodar mais de uma vez no mesmo processo (testes): um handler
    # por processo, nunca linhas duplicadas nem arquivo aberto duas vezes.
    if any(h.get_name() == _NOME_HANDLER for h in logging.getLogger().handlers):
        return arquivo
    handler = _DiarioComTeto(arquivo, when="midnight", backupCount=30, encoding="utf-8")
    handler.set_name(_NOME_HANDLER)
    handler.addFilter(_cortar_pedido)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    for nome in _LOGGERS:
        logger = logging.getLogger(nome)
        logger.addHandler(handler)
        if nome:
            logger.propagate = False  # senao a raiz grava a mesma linha de novo
        if logger.level == logging.NOTSET or logger.level > logging.INFO:
            logger.setLevel(logging.INFO)
    return arquivo

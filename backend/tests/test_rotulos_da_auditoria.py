"""Administracao > Auditoria: toda acao que o servidor grava, e todo tipo de objeto, tem nome em portugues na tela. A lista sai do proprio codigo
(cada chamada de `auditoria.registrar`), e nao de uma lista a mao, que envelhecia: em 12/2026 faltavam vinte e oito nomes."""
import ast
import importlib
import re
from pathlib import Path

from app import envio_reserva, medicao_planilhas

RAIZ = Path(__file__).resolve().parents[2]
APP = RAIZ / "backend" / "app"
ACAO = re.compile(r"[a-z_]+(\.[a-z_]+)+")
# A acao que a chamada nao escreve ali: (arquivo, expressao) -> as acoes possiveis. Chamada nova assim pede a linha dela.
DE_FORA = {
    ("certidoes.py", "acao"): {"certidao.registrar", "certidao.correcao_manual"},
    ("conferencia_cartas.py", "alvo.conferida"): {"medicao.carta_conferida", "protocolo.carta_conferida"},
    ("conferencia_cartas.py", "alvo.de_novo"): {"medicao.carta_conferir_de_novo", "protocolo.carta_conferir_de_novo"},
    ("envio_reserva.py", "acao"): {"envio.liberar", "envio.concluir", envio_reserva.ACAO_ENCERRAR},
    ("medicoes.py", "f'medicao.valor_{campo}'"): {"medicao.valor_protocolado", "medicao.valor_atestado"},
    ("planilha_envio.py", "medicao_planilhas.ENVIO"): {medicao_planilhas.ENVIO},
    ("seguranca.py", "acao"): {"seguranca.alerta", "seguranca.alerta_resolvido"},
}

# O mesmo para o tipo do objeto. O envio liberado de uma medicao aponta a medicao; os outros, a tabela da reserva
MEDICAO_OU_PROTOCOLO = {"medicao", "protocolo"}
OBJETO_DE_FORA = {
    ("conferencia_cartas.py", "alvo.entidade"): MEDICAO_OU_PROTOCOLO,
    ("siga.py", "entidade"): MEDICAO_OU_PROTOCOLO, ("siga.py", "*entidade"): MEDICAO_OU_PROTOCOLO,
    ("envio_reserva.py", "entidade"): {"medicao"} | {e for e in envio_reserva.TABELAS.values() if not e.startswith("medicao_")},
}


def _chamadas():
    """(arquivo, chamada) de cada `auditoria.registrar` do servidor."""
    for arquivo in sorted(APP.rglob("*.py")):
        fonte = arquivo.read_text(encoding="utf-8")
        if "auditoria.registrar(" not in fonte:
            continue
        for no in ast.walk(ast.parse(fonte)):
            if isinstance(no, ast.Call) and ast.unparse(no.func) == "auditoria.registrar":
                yield arquivo, no


def _acoes_gravadas() -> dict[str, str]:
    """acao -> onde e' gravada ("arquivo:linha"), em todo o servidor."""
    gravadas, sem_nome = {}, []
    for arquivo, no in _chamadas():
        expr = no.args[2]
        texto = ast.unparse(expr)
        if (arquivo.name, texto) in DE_FORA:
            acoes = DE_FORA[(arquivo.name, texto)]
        elif isinstance(expr, ast.Name):                        # a constante do modulo
            modulo = importlib.import_module(".".join(("app", *arquivo.relative_to(APP).with_suffix("").parts)))
            acoes = {getattr(modulo, expr.id, None)}
        else:                                                   # a acao escrita ali, ou uma de duas ("a" if x else "b")
            acoes = {c.value for c in ast.walk(expr) if isinstance(c, ast.Constant) and isinstance(c.value, str)
                     and ACAO.fullmatch(c.value)} or {None}
        for acao in acoes:
            if acao is None:
                sem_nome.append(f"{arquivo.name}:{no.lineno} {texto}")
            else:
                gravadas.setdefault(acao, f"{arquivo.name}:{no.lineno}")
    assert sem_nome == [], "acao que o teste nao sabe ler: escreva-a em DE_FORA"
    return gravadas


def _objetos_gravados() -> dict[str, str]:
    """tipo do objeto -> onde e' gravado. A chamada sem objeto (a entrada recusada) fica de fora: a tela diz "—"."""
    gravados, sem_nome = {}, []
    for arquivo, no in _chamadas():
        expr = no.args[3] if len(no.args) > 3 else next((k.value for k in no.keywords if k.arg == "entidade"), None)
        if expr is None or (isinstance(expr, ast.Constant) and expr.value is None):
            continue
        texto, onde = ast.unparse(expr), f"{arquivo.name}:{no.lineno}"
        if isinstance(expr, ast.Constant):
            tipos = {expr.value}
        else:
            tipos = OBJETO_DE_FORA.get((arquivo.name, texto), set())
            if not tipos:
                sem_nome.append(f"{onde} {texto}")
        for tipo in tipos:
            gravados.setdefault(tipo, onde)
    assert sem_nome == [], "objeto que o teste nao sabe ler: escreva-o em OBJETO_DE_FORA"
    return gravados


def _rotulos(mapa: str) -> set[str]:
    fonte = (RAIZ / "frontend" / "src" / "administracao.ts").read_text(encoding="utf-8")
    corpo = re.search(rf"const {mapa}: Record<string, string> = \{{(.*?)\n\}};", fonte, re.S).group(1)
    return set(re.findall(r'"?([a-z_.]+)"?: "[^"]', corpo))


def test_toda_acao_que_o_servidor_grava_tem_nome_na_auditoria():
    gravadas = _acoes_gravadas()
    assert len(gravadas) > 150 and {"usuario.atualizar", "medicao.baixa", "rm.sincronizacao"} <= gravadas.keys()
    faltam = {a: onde for a, onde in gravadas.items() if a not in _rotulos("ROTULO_ACAO")}
    assert faltam == {}, "de' o nome em ROTULO_ACAO (frontend/src/administracao.ts)"


def test_todo_objeto_que_o_servidor_grava_tem_nome_na_auditoria():
    gravados = _objetos_gravados()
    assert {"medicao", "nota_fiscal", "copia_dono_envio"} <= gravados.keys()
    faltam = {o: onde for o, onde in gravados.items() if o not in _rotulos("ROTULO_ENTIDADE")}
    assert faltam == {}, "de' o nome em ROTULO_ENTIDADE (frontend/src/administracao.ts)"

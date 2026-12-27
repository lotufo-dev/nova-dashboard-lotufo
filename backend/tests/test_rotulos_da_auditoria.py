"""Administracao > Auditoria: toda acao que o servidor grava tem nome em portugues na tela. A lista sai do proprio codigo
(cada chamada de `auditoria.registrar`), e nao de uma lista a mao, que envelhecia: em 12/2026 faltavam vinte e oito nomes."""
import ast
import importlib
import re
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
APP = RAIZ / "backend" / "app"
ACAO = re.compile(r"[a-z_]+(\.[a-z_]+)+")
# A acao que a chamada nao escreve ali: (arquivo, expressao) -> as acoes possiveis. Chamada nova assim pede a linha dela.
DE_FORA = {
    ("certidoes.py", "acao"): {"certidao.registrar", "certidao.correcao_manual"},
    ("conferencia_cartas.py", "alvo.conferida"): {"medicao.carta_conferida", "protocolo.carta_conferida"},
    ("conferencia_cartas.py", "alvo.de_novo"): {"medicao.carta_conferir_de_novo", "protocolo.carta_conferir_de_novo"},
    ("medicoes.py", "f'medicao.valor_{campo}'"): {"medicao.valor_protocolado", "medicao.valor_atestado"},
    ("seguranca.py", "acao"): {"seguranca.alerta", "seguranca.alerta_resolvido"},
}


def _acoes_gravadas() -> dict[str, str]:
    """acao -> onde e' gravada ("arquivo:linha"), em todo o servidor."""
    gravadas, sem_nome = {}, []
    for arquivo in sorted(APP.rglob("*.py")):
        fonte = arquivo.read_text(encoding="utf-8")
        if "auditoria.registrar(" not in fonte:
            continue
        for no in ast.walk(ast.parse(fonte)):
            if not (isinstance(no, ast.Call) and ast.unparse(no.func) == "auditoria.registrar"):
                continue
            expr = no.args[2]
            texto = ast.unparse(expr)
            if (arquivo.name, texto) in DE_FORA:
                acoes = DE_FORA[(arquivo.name, texto)]
            elif isinstance(expr, ast.Name):                    # a constante do modulo
                modulo = importlib.import_module(".".join(("app", *arquivo.relative_to(APP).with_suffix("").parts)))
                acoes = {getattr(modulo, expr.id, None)}
            else:                                               # a acao escrita ali, ou uma de duas ("a" if x else "b")
                acoes = {c.value for c in ast.walk(expr) if isinstance(c, ast.Constant) and isinstance(c.value, str)
                         and ACAO.fullmatch(c.value)} or {None}
            for acao in acoes:
                if acao is None:
                    sem_nome.append(f"{arquivo.name}:{no.lineno} {texto}")
                else:
                    gravadas.setdefault(acao, f"{arquivo.name}:{no.lineno}")
    assert sem_nome == [], "acao que o teste nao sabe ler: escreva-a em DE_FORA"
    return gravadas


def _rotulos() -> set[str]:
    fonte = (RAIZ / "frontend" / "src" / "administracao.ts").read_text(encoding="utf-8")
    mapa = re.search(r"const ROTULO_ACAO: Record<string, string> = \{(.*?)\n\};", fonte, re.S)
    return set(re.findall(r'"([a-z_.]+)": "[^"]', mapa.group(1)))


def test_toda_acao_que_o_servidor_grava_tem_nome_na_auditoria():
    gravadas = _acoes_gravadas()
    assert len(gravadas) > 150 and {"usuario.atualizar", "medicao.baixa", "rm.sincronizacao"} <= gravadas.keys()
    faltam = {a: onde for a, onde in gravadas.items() if a not in _rotulos()}
    assert faltam == {}, "de' o nome em ROTULO_ACAO (frontend/src/administracao.ts)"

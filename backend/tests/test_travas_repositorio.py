"""Travas do repositorio (issue #710): proibicoes que eram frase e passam a ser barradas sozinhas.
  1. Tabelas `arquivo_` (historico da deteccao antiga, .claude/rules/banco.md) nao sao lidas por `backend/app`.
  2. `.githooks/commit-msg` recusa assunto fora de `tipo: descricao` sem acento; commit de merge passa.
  3. `.claude/hooks/barrar-instalacao` barra `npm ci`, `npm install` e `pip install` dentro de worktree.
  4. `.claude/settings.json` nao tem regra `ask` e mantem a `deny` de force push (docs/adr/0014).
  5. O pacote que `backend/app` importa consta no `pyproject.toml`, a unica lista do servidor que o GitHub le para avisar
     de falha de seguranca (o `requirements.lock` ele nao le).
Os ganchos rodam de verdade (git e sh; o .ps1 roda onde houver pwsh, como na CI do Ubuntu)."""
import ast
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
APP = RAIZ / "backend" / "app"
MIGRACOES = RAIZ / "backend" / "migrations"
COMMIT_MSG = RAIZ / ".githooks" / "commit-msg"
HOOKS = RAIZ / ".claude" / "hooks"

SH = shutil.which("sh")
GIT = shutil.which("git")
PWSH = shutil.which("pwsh")


def _gancho_codex(evento):
    hooks = json.loads((RAIZ / ".codex/hooks.json").read_text(encoding="utf-8"))["hooks"]
    return hooks[evento][0]["hooks"][0]


def test_ganchos_do_codex_usam_rodar_sh_e_mantem_powershell_nativo_no_windows():
    for evento, nome, limite in (("PreToolUse", "barrar-instalacao", 15), ("PostToolUse", "formatar", 120),
                                 ("SessionStart", "preparar-worktree", 60), ("SubagentStart", "preparar-worktree", 60)):
        gancho = _gancho_codex(evento)
        assert gancho["timeout"] == limite
        assert ".claude/hooks/rodar.sh" in gancho["command"]
        assert gancho["command"].endswith(" " + nome)
        assert (HOOKS / f"{nome}.sh").is_file()
        comando = gancho["commandWindows"].split()
        if evento == "PostToolUse":
            assert comando[:2] == ["node", ".codex/formatar.mjs"]
            comando = comando[2:]
        assert comando[0] == "powershell.exe"
        assert comando[-2:] == ["-File", f".claude/hooks/{nome}.ps1"]
        assert (RAIZ / comando[-1]).is_file()


@pytest.mark.parametrize("windows", [False, True], ids=["sh", "powershell"])
def test_codex_barra_instalacao_no_worktree(tmp_path, windows):
    gancho = _gancho_codex("PreToolUse")
    if windows:
        if not shutil.which("powershell.exe"):
            pytest.skip("requer o PowerShell do Windows")
        comando = gancho["commandWindows"].split()
    else:
        if not SH or not GIT:
            pytest.skip("requer sh e git")
        comando = [SH, "-c", gancho["command"]]
    for pasta, esperado in ((tmp_path, 0), (tmp_path / ".claude" / "worktrees" / "teste", 2)):
        payload = {"cwd": str(pasta), "tool_input": {"command": "npm ci"}}
        r = subprocess.run(comando, input=json.dumps(payload), text=True, capture_output=True, cwd=RAIZ)
        assert r.returncode == esperado, r.stderr


@pytest.mark.skipif(not SH or not GIT or not shutil.which("node") or os.name == "nt", reason="requer sh, git e node")
def test_codex_confere_o_patch_inteiro_inclusive_em_subpasta(tmp_path):
    raiz = tmp_path / "obra de exemplo"
    subprocess.run([GIT, "init", "-q", str(raiz)], check=True)
    shutil.copytree(RAIZ / ".codex", raiz / ".codex")
    shutil.copytree(HOOKS, raiz / ".claude" / "hooks")
    for caminho in ("backend/.venv/bin/ruff", "frontend/node_modules/.bin/oxlint"):
        ferramenta = raiz / caminho
        ferramenta.parent.mkdir(parents=True)
        ferramenta.write_text('#!/bin/sh\nfor ultimo do :; done\nbasename "$ultimo" >> "$RELATO"\n'
                              'case "$ultimo" in *.py) exit 1;; esac\n')
        ferramenta.chmod(0o755)
    pasta = raiz / "frontend" / "src"
    pasta.mkdir()
    py = raiz / "backend" / "teste.py"
    ts = pasta / "tela nova.tsx"
    py.touch()
    ts.touch()
    fora = tmp_path / "fora.py"
    fora.touch()
    (pasta / "link.py").symlink_to(fora)
    relato = tmp_path / "conferidos"
    patch = ("*** Begin Patch\n*** Add File: ../../backend/teste.py\n+pass\n*** Update File: antiga.tsx\n"
             "*** Move to: tela nova.tsx\n*** Delete File: apagada.py\n*** Update File: link.py\n*** End Patch")
    for entrada, esperado, arquivos in (({"command": patch}, 2, [py.name, ts.name]), ({"file_path": str(ts)}, 0, [ts.name]),
                                         ({"command": "*** Update File: link.py"}, 0, [])):
        relato.write_text("")
        r = subprocess.run([SH, "-c", _gancho_codex("PostToolUse")["command"]], cwd=pasta,
                           input=json.dumps({"cwd": str(pasta), "tool_input": entrada}), text=True, capture_output=True,
                           env={**os.environ, "RELATO": str(relato)})
        assert r.returncode == esperado, r.stderr
        assert relato.read_text().splitlines() == arquivos


# --- 1. tabelas arquivo_ ---------------------------------------------------------------------------------------

def _tabelas_arquivo() -> set:
    """Os nomes saem das migracoes (RENAME TO / CREATE TABLE), para tabela nova com o prefixo entrar sozinha."""
    criacao = re.compile(r"(?:RENAME\s+TO|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+[\"'`\[]?(arquivo_\w+)", re.I)
    achadas = set()
    for sql in MIGRACOES.glob("*.sql"):
        achadas.update(n.lower() for n in criacao.findall(sql.read_text(encoding="utf-8")))
    return achadas


def _citacoes(tabelas: set, pasta: Path) -> list:
    alvo = re.compile(r"(?<![\w])(" + "|".join(sorted(map(re.escape, tabelas))) + r")(?![\w])", re.I)
    achados = []
    for py in sorted(pasta.rglob("*.py")):
        for n, linha in enumerate(py.read_text(encoding="utf-8").splitlines(), 1):
            if alvo.search(linha):
                achados.append(f"{py.relative_to(pasta).as_posix()}:{n}: {linha.strip()}")
    return achados


def test_as_migracoes_tem_tabelas_arquivo_para_conferir():
    # sem isto, uma mudanca na forma das migracoes deixaria o teste abaixo passando sem conferir nada
    assert "arquivo_sugestoes" in _tabelas_arquivo()


# A unica excecao decidida (docs/adr/0026, decisao 6 do dono em 03/12/2026): a Conferencia com o RM le a fila antiga,
# so' leitura, ate' o dono arquiva-la de uma vez. Outro modulo continua barrado.
LEITORES_DA_FILA_ANTIGA = {"conferencia_rm.py"}


def test_nenhum_modulo_do_app_cita_tabela_arquivo():
    achados = [a for a in _citacoes(_tabelas_arquivo(), APP) if a.split(":", 1)[0] not in LEITORES_DA_FILA_ANTIGA]
    assert achados == [], "tabela arquivo_ nao se le (.claude/rules/banco.md):\n" + "\n".join(achados)


def test_a_busca_de_tabela_arquivo_acha_a_citacao_e_ignora_nome_parecido(tmp_path):
    (tmp_path / "le.py").write_text('conn.execute("SELECT * FROM arquivo_sugestoes")\n', encoding="utf-8")
    (tmp_path / "parecido.py").write_text("arquivo_sugestoes_novo = arquivo_token(1)\n", encoding="utf-8")
    assert _citacoes({"arquivo_sugestoes"}, tmp_path) == ['le.py:1: conn.execute("SELECT * FROM arquivo_sugestoes")']


# --- 2. assunto de commit ----------------------------------------------------------------------------------------

def _git(pasta: Path, *args, check=True):
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_AUTHOR_NAME": "Teste", "GIT_AUTHOR_EMAIL": "teste@exemplo.com.br",
           "GIT_COMMITTER_NAME": "Teste", "GIT_COMMITTER_EMAIL": "teste@exemplo.com.br"}
    for herdada in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):   # o pre-commit do repositorio as define
        env.pop(herdada, None)
    r = subprocess.run([GIT, *args], cwd=pasta, env=env, capture_output=True, text=True, encoding="utf-8")
    if check:
        assert r.returncode == 0, r.stderr
    return r


@pytest.fixture
def repo(tmp_path):
    """Repositorio de mentira com o commit-msg do projeto ligado, e um commit inicial."""
    if not (SH and GIT):
        pytest.skip("precisa de git e sh")
    pasta = tmp_path / "repo"
    ganchos = tmp_path / "ganchos"
    pasta.mkdir()
    ganchos.mkdir()
    destino = ganchos / "commit-msg"
    shutil.copyfile(COMMIT_MSG, destino)
    destino.chmod(0o755)
    _git(pasta, "init", "-q", "-b", "principal")
    _git(pasta, "config", "core.hooksPath", str(ganchos))
    _git(pasta, "config", "commit.gpgsign", "false")
    (pasta / "a.txt").write_text("a\n", encoding="utf-8")
    _git(pasta, "add", "a.txt")
    _git(pasta, "commit", "-q", "-m", "chore: commit inicial")
    return pasta


def _commit(repo: Path, assunto: str):
    return _git(repo, "commit", "-q", "--allow-empty", "-m", assunto, check=False)


@pytest.mark.parametrize("assunto", [
    "feat: boletim aceita competencia de dois meses",
    "fix: nota cancelada sai do a receber",
    "docs: runbook explica a troca de porta",
    "test: cobre o reajuste sem indice",
    "chore: sobe a versao do ruff (#123)",
])
def test_commit_com_assunto_no_padrao_passa(repo, assunto):
    r = _commit(repo, assunto)
    assert r.returncode == 0, r.stderr
    assert _git(repo, "log", "-1", "--format=%s").stdout.strip() == assunto


@pytest.mark.parametrize("assunto", [
    "arruma a nota",                       # sem tipo
    "refactor: separa o link de rota",     # tipo fora da lista
    "Fix: nota cancelada",                 # tipo em maiuscula
    "fix:nota cancelada",                  # sem espaco depois dos dois-pontos
    "fix(notas): nota cancelada",          # escopo nao faz parte do padrao
    "fix: ",                               # sem descricao
])
def test_commit_com_assunto_fora_do_padrao_e_recusado_com_o_padrao_na_mensagem(repo, assunto):
    r = _commit(repo, assunto)
    assert r.returncode != 0
    assert "tipo: descricao" in r.stderr and "feat, fix, docs, test ou chore" in r.stderr
    assert _git(repo, "log", "-1", "--format=%s").stdout.strip() == "chore: commit inicial"


def test_commit_com_acento_no_assunto_e_recusado_e_no_corpo_passa(repo):
    r = _commit(repo, "fix: medição recebida some da fila")
    assert r.returncode != 0 and "sem acento" in r.stderr
    arquivo = repo.parent / "mensagem.txt"
    arquivo.write_text("fix: medicao recebida some da fila\n\nA medição já recebida não volta à fila.\n", encoding="utf-8")
    r = _git(repo, "commit", "-q", "--allow-empty", "-F", str(arquivo), check=False)
    assert r.returncode == 0, r.stderr


def test_commit_de_merge_passa_com_qualquer_assunto(repo):
    _git(repo, "switch", "-q", "-c", "outra")
    (repo / "b.txt").write_text("b\n", encoding="utf-8")
    _git(repo, "add", "b.txt")
    _git(repo, "commit", "-q", "-m", "feat: arquivo b")
    _git(repo, "switch", "-q", "principal")
    (repo / "c.txt").write_text("c\n", encoding="utf-8")
    _git(repo, "add", "c.txt")
    _git(repo, "commit", "-q", "-m", "feat: arquivo c")
    # assunto padrao do git ("Merge branch 'outra'") e assunto escrito a mao, com acento
    r = _git(repo, "merge", "-q", "--no-ff", "--no-edit", "outra", check=False)
    assert r.returncode == 0, r.stderr
    assert _git(repo, "log", "-1", "--format=%s").stdout.startswith("Merge branch 'outra'")
    _git(repo, "reset", "-q", "--hard", "HEAD~1")
    r = _git(repo, "merge", "-q", "--no-ff", "-m", "junta a correção da outra branch", "outra", check=False)
    assert r.returncode == 0, r.stderr
    assert len(_git(repo, "log", "-1", "--format=%P").stdout.split()) == 2


# --- 3. instalacao em worktree -----------------------------------------------------------------------------------

def _implementacoes():
    sh = pytest.param([SH, str(HOOKS / "barrar-instalacao.sh")] if SH else None, id="sh",
                      marks=pytest.mark.skipif(not SH, reason="sem sh"))
    ps = pytest.param([PWSH, "-NoProfile", "-File", str(HOOKS / "barrar-instalacao.ps1")] if PWSH else None, id="ps1",
                      marks=pytest.mark.skipif(not PWSH, reason="sem pwsh"))
    return [sh, ps]


@pytest.fixture(scope="session")
def cache_do_pwsh(tmp_path_factory):
    """Pasta de cache do PowerShell so' deste processo de teste. O pwsh grava em `$XDG_CACHE_HOME/powershell` o
    perfil de arranque do .NET e o le de volta ao abrir; com `-n 4`, quatro pwsh abrindo juntos na mesma pasta
    (`~/.cache`) leem o arquivo que outro esta' gravando. Cada trabalhador do xdist roda os seus em fila, entao uma
    pasta por trabalhador basta."""
    return tmp_path_factory.mktemp("cache-pwsh")


# O pwsh que morre ao abrir (SIGABRT com esta excecao do .NET, antes de ler o script) nao diz nada sobre o gancho
ABORTO_DO_PWSH = "The given assembly name was invalid"


@pytest.fixture(params=_implementacoes())
def barrar(request, cache_do_pwsh):
    comando_do_hook = request.param

    def rodar(cwd, comando, entrada=None):
        if entrada is None:
            entrada = json.dumps({"hook_event_name": "PreToolUse", "tool_name": "Bash", "cwd": str(cwd),
                                  "tool_input": {"command": comando}})
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_PROJECT_DIR"}
        env["XDG_CACHE_HOME"] = str(cache_do_pwsh)
        r = subprocess.run(comando_do_hook, input=entrada, env=env, capture_output=True, text=True,
                           encoding="utf-8", timeout=60)
        if comando_do_hook[0] == PWSH and r.returncode == -signal.SIGABRT and ABORTO_DO_PWSH in r.stderr:
            pytest.skip("o pwsh abortou ao abrir, antes de rodar o gancho (excecao do .NET ao carregar assembly, "
                        "vista na CI com varios pwsh em paralelo); a variante sh cobre a mesma regra")
        return r
    return rodar


@pytest.fixture
def pastas(tmp_path):
    principal = tmp_path / "projeto"
    worktree = principal / ".claude" / "worktrees" / "sessao-1" / "frontend"
    worktree.mkdir(parents=True)
    return principal, worktree


INSTALACOES = [
    "npm ci",
    "npm install",
    "npm i",
    "npm install vitest --save-dev",
    "npm --prefix frontend ci",
    "cd frontend && npm ci",
    "cd backend; pip install -r requirements.lock",
    "pip3 install pypdf",
    ".venv/bin/pip install pypdf",
    ".venv/bin/python -m pip install -r requirements.lock",
    "python3 -m pip install pypdf",
    "CI=1 npm ci",
    "git status\nnpm ci",
    "(cd frontend && npm install)",
]

OUTROS = [
    "npm test",
    "npm run build",
    "npm run lint",
    "npx tsc -b",
    ".venv/bin/python -m pytest -q",
    'git commit -m "chore: barra npm ci e pip install em worktree"',
    "echo rode npm install na pasta principal",
    "grep -rn 'pip install' docs",
    "npm init -y",
]


@pytest.mark.parametrize("comando", INSTALACOES)
def test_instalacao_e_barrada_dentro_de_worktree(barrar, pastas, comando):
    _, worktree = pastas
    r = barrar(worktree, comando)
    assert r.returncode == 2, (comando, r.stdout, r.stderr)
    assert "Instalacao barrada" in r.stderr and "pasta principal" in r.stderr


@pytest.mark.parametrize("comando", INSTALACOES)
def test_instalacao_passa_na_pasta_principal(barrar, pastas, comando):
    principal, _ = pastas
    r = barrar(principal, comando)
    assert r.returncode == 0, (comando, r.stderr)


@pytest.mark.parametrize("comando", OUTROS)
def test_comando_que_nao_instala_passa_dentro_de_worktree(barrar, pastas, comando):
    _, worktree = pastas
    r = barrar(worktree, comando)
    assert r.returncode == 0, (comando, r.stderr)


def test_caminho_do_windows_tambem_identifica_o_worktree(barrar):
    r = barrar(r"C:\projeto de teste\.claude\worktrees\sessao\frontend", "npm ci")
    assert r.returncode == 2 and "pasta atual" in r.stderr


def test_instalacao_que_entra_no_worktree_pelo_comando_e_barrada(barrar, pastas):
    principal, _ = pastas
    r = barrar(principal, "cd .claude/worktrees/sessao-1/frontend && npm ci")
    assert r.returncode == 2 and "o comando cita" in r.stderr


def test_instalacao_e_barrada_em_worktree_do_git_fora_de_claude_worktrees(barrar, tmp_path):
    if not GIT:
        pytest.skip("precisa de git")
    principal = tmp_path / "projeto"
    principal.mkdir()
    _git(principal, "init", "-q", "-b", "principal")
    _git(principal, "config", "commit.gpgsign", "false")
    _git(principal, "commit", "-q", "--allow-empty", "--no-verify", "-m", "chore: commit inicial")
    solto = tmp_path / "solto"
    _git(principal, "worktree", "add", "-q", str(solto))
    assert barrar(solto, "npm ci").returncode == 2
    assert barrar(principal, "npm ci").returncode == 0


@pytest.mark.parametrize("entrada", ["", "isto nao e json", "[]", '{"tool_input": {"file_path": "a.py"}}',
                                     '{"tool_input": {"command": 7}}'])
def test_payload_ilegivel_nao_trava_a_sessao(barrar, pastas, entrada):
    _, worktree = pastas
    assert barrar(worktree, "", entrada=entrada).returncode == 0


def test_sh_e_ps1_usam_a_mesma_expressao():
    sh = re.search(r'^INSTALA = r"(.+)"$', (HOOKS / "barrar-instalacao.sh").read_text(encoding="utf-8"), re.M)
    ps = re.search(r"^\$INSTALA = '(.+)'$", (HOOKS / "barrar-instalacao.ps1").read_text(encoding="utf-8"), re.M)
    assert sh and ps and sh.group(1) == ps.group(1)


def test_o_hook_esta_ligado_no_settings_para_bash_e_powershell():
    cfg = json.loads((RAIZ / ".claude" / "settings.json").read_text(encoding="utf-8"))
    entradas = [e for e in cfg["hooks"]["PreToolUse"]
                if any("barrar-instalacao" in h["command"] for h in e["hooks"])]
    assert len(entradas) == 1 and set(entradas[0]["matcher"].split("|")) == {"Bash", "PowerShell"}


# --- 4. settings.json: sem regra que pede confirmacao, com a recusa de force push ------------------------------

def test_o_settings_versionado_nao_tem_regra_que_pede_confirmacao():
    # docs/adr/0014: regra `ask` interrompe a sessao em modo automatico (basta um trecho de comando composto casar, e
    # nenhuma regra `allow` passa por cima). Quem quiser a trava de volta decide num ADR novo, nao numa linha aqui.
    cfg = json.loads((RAIZ / ".claude" / "settings.json").read_text(encoding="utf-8"))
    assert cfg["permissions"].get("ask", []) == []


@pytest.mark.parametrize("ferramenta", ["Bash", "PowerShell"])
def test_o_settings_versionado_recusa_force_push(ferramenta):
    # docs/adr/0014: a `deny` fica. Ela recusa sem perguntar, em qualquer modo, e passa na frente do `allow`.
    cfg = json.loads((RAIZ / ".claude" / "settings.json").read_text(encoding="utf-8"))
    esperadas = {f"{ferramenta}(git push {forma})" for forma in ("*--force*", "-f *", "* -f", "* -f *", "* +*")}
    assert esperadas <= set(cfg["permissions"].get("deny", []))


# --- 5. pacotes importados constam no pyproject ----------------------------------------------------

NOME_DO_PACOTE = {"PIL": "pillow", "argon2": "argon2-cffi", "fontTools": "fonttools", "fpdf": "fpdf2", "yaml": "pyyaml"}
VEM_COM_OUTRO = {"starlette", "pydantic",       # do fastapi, que diz a faixa deles
                 "defusedxml"}                  # do fpdf2


def test_pacote_importado_pelo_app_consta_no_pyproject():
    importados = set()
    for arq in APP.rglob("*.py"):
        for no in ast.walk(ast.parse(arq.read_text(encoding="utf-8"))):
            if isinstance(no, ast.Import):
                importados |= {a.name.split(".")[0] for a in no.names}
            elif isinstance(no, ast.ImportFrom) and no.level == 0:
                importados.add(no.module.split(".")[0])
    projeto = tomllib.loads((RAIZ / "backend" / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    declarados = {re.match(r"[A-Za-z0-9._-]+", d)[0].lower() for d in projeto["dependencies"]}
    faltam = {NOME_DO_PACOTE.get(i, i) for i in importados - set(sys.stdlib_module_names) - VEM_COM_OUTRO - {"app"}} - declarados
    assert faltam == set()

import datetime
import json
import sqlite3
from fastapi import APIRouter, Depends, HTTPException, Query
from app import (alertas_seguranca, auditoria, auditoria_objeto, avisos, backup, conferencia_rm, copia_dono, copia_dono_envio, correio,
                 envio_reserva, falhas_envio, graph, instalacao, licitacoes, monitoramento, registro_envios, seguranca,
                 sentinela, siga, tempo)
from app.api_auth import conexao
from app.permissoes import VER_LICITACOES, exigir, tem

router = APIRouter(prefix="/api/admin")
MAX_INT64 = 9223372036854775807

@router.get("/auditoria")
def listar_auditoria(limite: int = Query(default=100, ge=1, le=500),
                     antes_de: int | None = Query(default=None, ge=1, le=MAX_INT64),
                     acao: str | None = Query(default=None, max_length=100),
                     pessoa: str | None = Query(default=None, pattern=r"^(sistema|[1-9][0-9]{0,17})$"),
                     de: datetime.date | None = Query(default=None),
                     ate: datetime.date | None = Query(default=None),
                     usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Do mais recente ao mais antigo. `antes_de` e' o cursor: o id do ultimo evento da pagina anterior.
    A cadeia e' verificada so' na primeira pagina (sem cursor); nas seguintes `cadeia_integra` vem nulo.

    Filtros no servidor (Administracao > Auditoria, prototipo de 03/12/2026): `acao` exata, `pessoa` (o id do usuario,
    ou "sistema" para o evento sem usuario), `de` e `ate` (dias de Cuiaba, inclusive). `total` conta os eventos com os
    filtros; `acoes` e `pessoas` sao as opcoes dos filtros (o que existe na auditoria inteira), e `usuario_nome` o nome
    de quem fez, para a coluna Quem. `objeto` e `contrato_id` de cada evento: o nome do objeto como as outras telas o
    escrevem, no lugar do id do banco, e a obra dele (`auditoria_objeto`)."""
    onde, params = ["a.id < ?"], [MAX_INT64 if antes_de is None else antes_de]
    filtros, fparams = [], []
    if acao:
        filtros.append("a.acao = ?"); fparams.append(acao)
    if pessoa == "sistema":
        filtros.append("a.usuario_id IS NULL")
    elif pessoa:
        filtros.append("a.usuario_id = ?"); fparams.append(int(pessoa))
    if de:
        filtros.append("a.criado_em >= ?"); fparams.append(tempo.inicio_do_dia_utc(de.isoformat()))
    if ate:
        ate = min(ate, tempo.hoje_local())      # "31/12/9999" e' "sem fim", e o dia seguinte a ele nao existe
        filtros.append("a.criado_em < ?")
        fparams.append(tempo.inicio_do_dia_utc((ate + datetime.timedelta(days=1)).isoformat()))
    # as clausulas sao frases fixas daqui; o que vem do cliente vai so' nos parametros
    linhas = conn.execute(
        f"SELECT a.*, u.nome AS usuario_nome FROM audit_log a LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE {' AND '.join(onde + filtros)} "
        "ORDER BY a.id DESC LIMIT ?",
        # um a mais que o pedido so' para saber se ainda ha' anteriores
        (*params, *fparams, limite + 1)).fetchall()
    total = conn.execute(f"SELECT COUNT(*) FROM audit_log a WHERE {' AND '.join(filtros) or '1'}", fparams).fetchone()[0]
    acoes = [r[0] for r in conn.execute("SELECT DISTINCT acao FROM audit_log ORDER BY acao")]
    pessoas = [{"id": r["id"], "nome": r["nome"]} for r in conn.execute(
        "SELECT u.id, u.nome FROM usuarios u WHERE EXISTS (SELECT 1 FROM audit_log a WHERE a.usuario_id=u.id) "
        "ORDER BY u.nome")]
    sistema = conn.execute("SELECT 1 FROM audit_log WHERE usuario_id IS NULL LIMIT 1").fetchone() is not None
    return {"cadeia_integra": auditoria.verificar_cadeia(conn) if antes_de is None else None,
            "ha_mais": len(linhas) > limite, "total": total, "acoes": acoes, "pessoas": pessoas,
            "tem_sistema": sistema,
            "eventos": auditoria_objeto.nomear(conn, [dict(l) for l in linhas[:limite]], tem(usuario["perfil"], VER_LICITACOES))}


@router.get("/backup")
def saude_do_backup(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                    conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Saude (issue #31): ultimo backup, quantos estao guardados, ultimo erro
    e se esta atrasado (mais de 2 h sem snapshot). So' admin: traz caminhos e erros do servidor. Na instalacao nao
    autorizada a copia externa nao roda (issue #417, main.py): a tela mostra o estado efetivo, nao o configurado.
    Issue #420: sem erro do envio na memoria (o servidor reiniciou), a copia mais recente que nao saiu inteira por
    e-mail aparece como erro do envio, lida do banco; a reserva interrompida vem em `copia_dono_presa` (#482)."""
    externa = backup.pasta_externa() is not None and instalacao.ligada()
    s = backup.situacao(backup.pasta_local(), externa, tempo.agora_utc())
    if not s["ultimo_envio_copia_dono_erro"]:
        s["ultimo_envio_copia_dono_erro"] = copia_dono_envio.pendente(conn, backup.pasta_local())
    # issue #482: a reserva interrompida (de qualquer copia) vem com a linha, para a Saude oferecer "Liberar envio"
    s["copia_dono_presa"] = copia_dono_envio.reserva_presa(conn)
    return s


@router.post("/copia-dono")
def gerar_copia_dono(usuario: dict = Depends(exigir("administrar")), conn: sqlite3.Connection = Depends(conexao)):
    """Botao "Gerar cópia de segurança por e-mail agora" (Administracao > Monitoramento, issue #419). So' admin.
    Sem chave publica configurada nada e' gerado. A copia gerada sai por e-mail (issue #420); falha no envio nao
    desfaz a copia: fica no log e na Saude. `emails` = quantos sairam, de `partes` (nulo quando nada foi tentado);
    `completo` so' com todas as partes enviadas."""
    try:
        destino = copia_dono.gerar_e_registrar(backup.pasta_local().parent.parent, backup.pasta_local())
    except copia_dono.NaoConfigurada:
        raise HTTPException(409, copia_dono.NAO_CONFIGURADA)
    except Exception as e:
        raise HTTPException(500, f"Não foi possível gerar a cópia de segurança por e-mail: {copia_dono._motivo(e)}")
    return {"arquivo": destino.name, **copia_dono_envio.enviar_nova(conn, destino)}


@router.post("/copia-dono/reenviar")
def reenviar_copia_dono(usuario: dict = Depends(exigir("administrar")),
                        conn: sqlite3.Connection = Depends(conexao)):
    """Botao "Reenviar por e-mail" do cartao Copia de seguranca por e-mail (issue #420): a copia mais recente sai de
    novo por e-mail. So' admin; o e-mail sai da conta de `copia_dono.enviada_por` do cadastro, e quem clicou fica na
    auditoria."""
    try:
        return copia_dono_envio.reenviar(conn, backup.pasta_local(), {"id": usuario["id"], "email": usuario["email"]})
    except envio_reserva.EnvioEmAndamento as e:
        conn.rollback()
        # reserva presa: o que a liberacao precisa (a linha, e qual parte, issue #482)
        detalhe = getattr(e, "presa", None) or e.detalhe()
        raise HTTPException(409, detail=detalhe) from None
    except copia_dono_envio.EnvioNaoConfigurado as e:
        raise HTTPException(409, str(e)) from None
    except graph.ErroGraph as e:
        conn.rollback()
        raise HTTPException(422, copia_dono_envio.motivo(e)) from None     # o detalhe tecnico ja' esta' no log
    except ValueError as e:
        conn.rollback()
        raise HTTPException(422, str(e)) from None


@router.get("/saude")
def saude(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
          conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Saude: a situacao do monitor do SIGA (issue #330), ao lado da do RM e do backup, e o bloco
    Seguranca (issue #418): `[{nivel, mensagem, data}]`, montado por `app/seguranca.py`, com no maximo
    `seguranca.ITENS_NA_TELA` itens; `seguranca_fora` diz quantos ficaram de fora. Issue #424: `alertas_seguranca`
    traz `erro` (por que os alertas por e-mail nao saem; None quando saem) e `conectar` (falta conectar a conta)."""
    itens, fora = seguranca.bloco(conn)
    # o radar de licitacoes (fatia 4 da #906): a mesma leitura de "O radar nao le desde..." das paginas dele
    return {"siga": siga.saude(conn), "radar": licitacoes.saude(conn), "seguranca": itens, "seguranca_fora": fora, "sentinela": sentinela.situacao(),
            "alertas_seguranca": alertas_seguranca.situacao(conn)}


@router.get("/monitoramento")
def monitoramento_dos_servicos(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                               conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Monitoramento: a situacao de cada servico (`monitoramento.situacao`, a regra unica do cartao, da
    faixa, da aba e do sino) e o contato do responsavel tecnico do cadastro."""
    return monitoramento.situacao(conn)


@router.get("/conferencia")
def conferencia_com_o_rm(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                         conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Conferencia com o RM: os grupos numa leitura (`conferencia_rm.conferencia`)."""
    return conferencia_rm.conferencia(conn)


@router.post("/fila-antiga/arquivar")
def arquivar_fila_antiga(usuario: dict = Depends(exigir("administrar")), conn: sqlite3.Connection = Depends(conexao)):
    """"Arquivar a fila antiga" (decisao 6 do dono, 03/12/2026): grava quando, quem e quantas, com evento na
    auditoria; a fila em si nao muda (`conferencia_rm.arquivar_fila`). Ja' arquivada ou vazia: 409."""
    try:
        return conferencia_rm.arquivar_fila(conn, usuario["id"])
    except ValueError as e:
        raise HTTPException(409, str(e)) from None


@router.get("/envios")
def listar_envios(periodo: str = Query(default="30", pattern="^(30|7|todo)$"),
                  usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                  conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Envios: tudo o que saiu em nome da empresa no periodo, pelo sistema ou registrado como envio
    externo (`registro_envios.listar`). So' admin: traz destinatarios e contas."""
    return registro_envios.listar(conn, periodo)


@router.get("/pendencias-cadastro")
def pendencias_cadastro(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                        conn: sqlite3.Connection = Depends(conexao)):
    """Administracao > Pendencias de cadastro (issue #649): o documento que nao foi achado no cadastro (termo de
    apostilamento da competencia, garantia cujo ultimo registro venceu). So' admin: a equipe e a diretoria nao veem
    esses casos em lugar nenhum. `documentos`: `[{contrato_id, obra, falta, desde, aba}]` (`avisos.pendencias_cadastro`).
    `sem_data` (issue #656): o aviso de fato sem data, que nao entra na agenda da tela Avisos: `[{contrato_id, obra,
    aviso}]` (`avisos.sem_data`). Administracao > Cadastro (prototipo de 03/12/2026): `capa`, a capa do boletim
    diferente do cadastro em lado a lado (`avisos.capa_diferente`), e `ultima_aplicacao`, a ultima vez que o cadastro
    foi aplicado (`{aplicado_em, usuario_id, usuario}`, nula sem nenhuma)."""
    hoje = tempo.hoje_local()
    return {"documentos": avisos.pendencias_cadastro(conn, hoje), "sem_data": avisos.sem_data(conn, hoje),
            "capa": avisos.capa_diferente(conn, hoje), "ultima_aplicacao": _ultima_aplicacao(conn)}


def _ultima_aplicacao(conn) -> dict | None:
    r = conn.execute("SELECT a.aplicado_em, a.usuario_id, u.nome FROM cadastro_aplicacoes a "
                     "LEFT JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.id DESC LIMIT 1").fetchone()
    if r is None:
        return None
    return {"aplicado_em": tempo.iso_utc(r["aplicado_em"]), "usuario_id": r["usuario_id"], "usuario": r["nome"]}


def _conta_que_envia(conn, usuario_id: int) -> str | None:
    """O endereco da conta Microsoft ligada, pelo que a auditoria guardou por ultimo: a ligacao ou, na conta ligada antes
    de ela ficar registrada, o envio."""
    r = conn.execute("SELECT depois FROM audit_log WHERE usuario_id=? AND acao IN ('correio.conta_conectada', 'correio.envio') "
                     "ORDER BY id DESC LIMIT 1", (usuario_id,)).fetchone()
    d = json.loads(r["depois"]) if r else {}
    return (d.get("conta") or d.get("remetente") or "").lower() or None


@router.get("/contas-microsoft")
def contas_microsoft(usuario: dict = Depends(exigir("administrar", com_csrf=False)),
                     conn: sqlite3.Connection = Depends(conexao)):
    """Quem tem a conta Microsoft conectada (bloco 9). Cada pessoa conecta a propria em Minha conta;
    aqui so' se ve. `token_em` = quando o arquivo do token foi gravado pela ultima vez; `recusada_em` = desde quando a
    Microsoft nao aceita mais a conta (`falhas_envio`, a mesma leitura do avatar e do sino); `conta` = o endereco que
    envia por ela, da ultima ligacao ou do ultimo envio (nulo enquanto nao se sabe), e `conta_de` = de quem e', quando
    ele e' o login de outra pessoa."""
    logins = {u["email"].lower(): u for u in conn.execute("SELECT id, nome, email FROM usuarios")}
    contas = []
    for u in conn.execute("SELECT id, nome, email, perfil FROM usuarios WHERE ativo=1 ORDER BY nome"):
        token_em = None
        if correio.conectado(u["id"]):
            mtime = correio.arquivo_token(u["id"]).stat().st_mtime
            token_em = datetime.datetime.fromtimestamp(mtime, datetime.timezone.utc).isoformat(timespec="seconds")
        conta = _conta_que_envia(conn, u["id"]) if token_em else None
        dona = logins.get(conta)
        contas.append({"usuario_id": u["id"], "nome": u["nome"], "email": u["email"], "perfil": u["perfil"],
                       "conectada": token_em is not None, "token_em": token_em, "conta": conta,
                       "conta_de": dona["nome"] if dona and dona["id"] != u["id"] else None,
                       "recusada_em": falhas_envio.situacao_da_conta(conn, u["id"])["recusada_em"]})
    return contas

"""Pagina Notas (plano 2026-10-09): lista a enviar, bloqueio por certidao vencida, envio pelo simulador, envio feito
por fora, aguardando pagamento, regras D1-D9 e a cobranca de certidoes por e-mail."""
import datetime
import io
import json
import re
import sqlite3
import threading
import zipfile

import pytest

from app import (andamento_envio, arquivos, auditoria, auth, cadastro_aplicar, certidoes, cobranca_certidoes, correio, db,
                 desfazer, documentos, frc,
                 medicoes, monitoramento, notas, notas_envio, protocolo, registro_envios, sino, tempo)
from tests import ficticios, test_frc
from tests.test_envio_reserva import CEDO_PARA_REGISTRAR, marca_final_falha
from tests.test_frc import _texto, consorcio14, conn, usuario  # noqa: F401  (fixtures do consorcio com FRC)
from tests.test_notas import _fixture
from tests.test_protocolo import CARTAS, CINCO, _contrato, _pdf, _textos

# Gera PDF com a fonte da producao (Arial no Windows): a CI roda este modulo nos dois jobs (marcador pdf).
pytestmark = pytest.mark.pdf

D = datetime.date
HOJE = D(2026, 9, 16)


# Cobranca de certidao (geral.yaml, issue #110): conta do Outlook do dono e os logins dele, ficticios
COBRANCA = {"para": ["leo.outlook@exemplo.com.br"], "enviada_por": ["leo.outlook@exemplo.com.br", "leo@exemplo.com.br"]}


def _cadastro(c, uid, assinados_para=None):
    sinfra = {"protocolo_para": ["sinfra@orgao-a.exemplo.com.br"], "documentos_medicao": CINCO + ["regularidade"],
              "protocolo_copia": ["josi@l.com", "leo.outlook@exemplo.com.br"], "documentos_reajuste": CINCO}
    if assinados_para:
        sinfra["protocolo_assinados_para"] = assinados_para
    cad = {"orgaos": [
        {"chave": "mtpar", "nome": "MTPAR", "familia": "mtpar", "cnpj": None,
         "regras": {"protocolo_para": ["protocolo@orgao-b.exemplo.com.br"], "protocolo_copia": ["josi@l.com"],
                    "carta_destinatario": ["A MT PARTICIPAÇÕES E PROJETOS S.A – MT-PAR"],
                    "ordem_certidoes": ["municipal", "trabalhista", "estadual", "federal", "fgts"],
                    "documentos_medicao": CINCO, "documentos_reajuste": CINCO}},
        {"chave": "sinfra-suef2", "nome": "SINFRA - SUEF II", "familia": "sinfra", "cnpj": None, "regras": sinfra},
        {"chave": "pref-vg", "nome": "Pref. VG", "familia": "prefeitura", "cnpj": None,
         "regras": {"protocolo_para": ["saude@vg.com"], "documentos_medicao": CINCO, "documentos_reajuste": CINCO}}],
        "entidades": [{"chave": "lotufo", "nome": "Lotufo Engenharia e Construções Ltda", "cnpj": "31200101000130",
                       "papel": "lotufo", "coligada_rm": 1, "sigla_oficio": "LT", "nome_curto": "Lotufo"}],
        "contratos": [_contrato("Obra MTPAR", "mtpar", "099/2024/MTPAR"), _contrato("Obra SINFRA", "sinfra-suef2", "IC 1/2026"),
                      _contrato("Obra VG", "pref-vg", "118/2025")],
        "avisos": [], "geral": {"cartas": CARTAS, "cobranca_certidoes": COBRANCA}}
    cad["contratos"][1]["destinatarios_extras"] = ["supervisora@x.com"]
    cadastro_aplicar.aplicar(c, uid, cad)
    ids = {nome: c.execute("SELECT id FROM contratos WHERE nome_curto=?", (f"Obra {nome.upper() if nome != 'vg' else 'VG'}",)
                           ).fetchone()[0] for nome in ("mtpar", "sinfra", "vg")}
    for chave in CINCO:
        rel, sha = arquivos.gravar_bytes("certidoes", _pdf(f"CERTIDAO {chave.upper()}"), "pdf")
        certidoes.registrar(c, uid, 1, documentos.tipo_por_chave(c, chave)["id"], "2026-09-01", "2026-12-31", rel, sha,
                            "upload", natureza="negativa", leitura="automatica")
    rel, sha = arquivos.gravar_bytes("regularidades", _pdf("REGULARIDADE 07/2026"), "pdf")
    documentos.registrar_regularidade(c, uid, 1, "2026-07", rel, sha, 100, "072026 - LOTUFO.pdf")
    for obra in ("mtpar", "sinfra", "vg"):
        for tipo in ("execucao", "reajuste"):
            c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
                      "nota_emitida_em) VALUES (?, 23, ?, '2026-09', 'nota_emitida', 1000000, '2026-09-15')",
                      (ids[obra], tipo))
            mid = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
            ids[f"{obra}_{'exec' if tipo == 'execucao' else 'reaj'}"] = mid
            rel, sha = arquivos.gravar_bytes("notas", _pdf(f"NFS-e 23{mid:02d}"), "pdf")
            c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, "
                      "sha256, tamanho) VALUES (?,?,?,?,?,?,?,?,?)",
                      (mid, "operacao", "nfs", f"NFS 23{mid:02d}.pdf", f"23{mid:02d}", f"pdf:{sha}", rel, sha, 10))
    c.commit()
    return ids


def _validade(c, chave, validade):
    c.execute("UPDATE certidoes SET validade=? WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave=?)",
              (validade, chave))
    c.commit()


@pytest.fixture
def svc(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "Leo", "leo@exemplo.com.br", "senha-forte-123", "admin")
    ids = _cadastro(c, uid)
    ids.update(uid=uid, usuario={"id": uid, "email": "leo@exemplo.com.br"}, sim=tmp_path / "sim")
    yield c, ids
    c.close()


@pytest.fixture
def api(client_admin, tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn()
    ids = _cadastro(c, 1)
    yield client_admin, c, ids
    c.close()


def _por_contrato(lista, cid):
    return [x for x in lista["envios"] if x["contrato_id"] == cid]


# --- lista -----------------------------------------------------------------------------------------

def test_lista_junta_na_sinfra_e_vg_e_separa_na_mtpar(svc):
    c, ids = svc
    lista = notas_envio.a_enviar(c, HOJE)
    sinfra, = _por_contrato(lista, ids["sinfra"])
    assert sinfra["medicao_ids"] == [ids["sinfra_exec"], ids["sinfra_reaj"]]
    assert (sinfra["grupo"], sinfra["orgao_sub"], sinfra["descricao"]) == ("SINFRA", "SUEF II", "23ª medição + reajuste")
    assert sinfra["situacao"] == "pronto" and sinfra["aviso"] is None and sinfra["dias"] == 1
    assert {i["chave"] for i in sinfra["itens"]} == {"notas", "certidoes:lotufo", "regularidade:lotufo"}
    assert len(_por_contrato(lista, ids["mtpar"])) == 2
    vg, = _por_contrato(lista, ids["vg"])                            # D9: VG junta
    assert vg["grupo"] == "Pref. VG" and len(vg["medicao_ids"]) == 2
    assert lista["contadores"] == {"Todas": 4, "MTPAR": 2, "SINFRA": 1, "Pref. VG": 1}


def test_lista_procura_a_impressao_cancelada_uma_vez_por_medicao(api, monkeypatch):
    """Saber se alguma impressao mostra a nota cancelada le os PDFs de todas as medicoes. A lista, que toda pagina de medicao
    pede, repetia a procura ate' seis vezes por medicao."""
    cl, _, ids = api
    procuradas, real = [], notas._procurar_canceladas_no_pdf
    monkeypatch.setattr(notas, "_procurar_canceladas_no_pdf", lambda conn, mid: procuradas.append(mid) or real(conn, mid))
    envios = cl.get("/api/notas/a-enviar").json()["envios"]
    assert ids["sinfra_exec"] in procuradas and len(procuradas) == len(set(procuradas))
    assert set(procuradas) <= {i for x in envios for i in x["medicao_ids"]}


def test_obra_sem_o_passo_envio_da_nota_sai_da_lista_a_enviar(svc):
    """Issue #743: a obra cuja lista de passos nao tem "envio_nota" nao envia a nota ao orgao; a nota emitida dela
    espera o pagamento, nao o envio. As outras obras ficam como estao."""
    c, ids = svc
    c.execute("UPDATE contratos SET passos_medicao=? WHERE id=?",
              (json.dumps(["espelhos", "notas", "pagamento"]), ids["sinfra"]))
    c.commit()
    lista = notas_envio.a_enviar(c, HOJE)
    assert _por_contrato(lista, ids["sinfra"]) == []
    assert lista["contadores"] == {"Todas": 3, "MTPAR": 2, "Pref. VG": 1}


def test_aviso_de_15_dias_e_regularidade_que_falta(svc):
    c, ids = svc
    _validade(c, "municipal", "2026-09-24")
    c.execute("DELETE FROM regularidades"); c.commit()
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["situacao"] == "pendente"
    assert sinfra["aviso"] == "municipal vence em 8 dias · Falta a regularidade"
    reg = next(i for i in sinfra["itens"] if i["chave"] == "regularidade:lotufo")
    assert (reg["estado"], reg["entidade_id"], reg["competencia"], reg["acao"]) == ("falta", 1, "2026-07",
                                                                                    "anexar_regularidade")
    mtpar = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["mtpar"])[0]
    assert mtpar["situacao"] == "pronto" and "regularidade:lotufo" not in {i["chave"] for i in mtpar["itens"]}


def test_juntar_e_separar_descarta_o_rascunho_anterior(svc):
    c, ids = svc
    p1 = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    assert notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]]) == p1
    p2 = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    assert p2 != p1 and protocolo.detalhe(c, p1)["situacao"] == "descartado"
    p_vg = notas_envio.iniciar(c, ids["uid"], ids["vg"], [ids["vg_exec"], ids["vg_reaj"]], "254")    # D9: um ofício
    assert len(protocolo.detalhe(c, p_vg)["medicoes"]) == 2
    with pytest.raises(ValueError, match="cada nota"):
        notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"], ids["mtpar_reaj"]], "361")


def test_juntar_leva_os_documentos_os_links_e_a_escolha_das_certidoes_dos_dois_envios(svc, monkeypatch):
    """Juntar soma: o que a pessoa preparou nos dois envios vai no envio junto, sem o documento repetido; a certidao que ela
    tirou continua fora."""
    monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", "exemplo.sharepoint.com")
    c, ids = svc
    p1 = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    p2 = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_reaj"]])
    # O mesmo anexo nos dois envios. Gerar o PDF duas vezes pode mudar a data interna e o hash.
    fotos = _pdf("Fotos.pdf")
    for pid, nomes in ((p1, ("Justificativa.pdf", "Fotos.pdf")), (p2, ("Fotos.pdf", "Diario.pdf"))):
        for nome in nomes:
            pdf = fotos if nome == "Fotos.pdf" else _pdf(nome)
            protocolo.adicionar_peca(c, ids["uid"], pid, protocolo.ANEXO, nome, pdf, "pdf")
    fora = protocolo.adicionar_peca(c, ids["uid"], p1, protocolo.ANEXO, "Tirado.pdf", _pdf("tirado"), "pdf")
    protocolo.remover_peca(c, ids["uid"], p1, fora)
    protocolo.adicionar_link(c, ids["uid"], p1, "Diário", "https://exemplo.sharepoint.com/diario-de-obra")
    marcadas = [x["chave"] for x in protocolo.certidoes_oferecidas(c, protocolo._linha(c, p1), HOJE) if x["marcada"]]
    protocolo.escolher_certidoes(c, ids["uid"], p1, marcadas[1:], HOJE)
    junto = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    assert [protocolo.detalhe(c, p)["situacao"] for p in (p1, p2)] == ["descartado"] * 2
    d = notas_envio.detalhe_envio(c, junto, hoje=HOJE)
    assert sorted(x["nome"] for x in d["extras"]) == ["Diario.pdf", "Fotos.pdf", "Justificativa.pdf"]
    assert [x["nome"] for x in d["previa"]["links"]] == ["Diário"]
    assert marcadas[0] not in d["certidoes"] and set(marcadas[1:]) <= set(d["certidoes"])
    # os de antes guardam o que tinham
    assert len(protocolo._pecas(c, p1)) == 2


def test_outro_numero_nao_joga_fora_a_carta_que_o_colega_assinou(api):
    """A pagina aberta de antes pede o no do oficio de novo: com a carta ja' assinada, o servidor recusa e diz de quem e';
    descartar e' escolha da pessoa, e a linha do tempo guarda o PDF."""
    cl, c, ids = api
    corpo = {"contrato_id": ids["vg"], "medicao_ids": [ids["vg_exec"], ids["vg_reaj"]]}
    pid = cl.post("/api/notas/envio/iniciar", json={**corpo, "numero_oficio": "254"}).json()["protocolo_id"]
    rel, sha = arquivos.gravar_bytes("protocolos", _pdf("ASSINADA"), "pdf")
    uid = c.execute("SELECT usuario_id FROM protocolos WHERE id=?", (pid,)).fetchone()[0]
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET situacao='assinado', montado_arquivo=?, montado_sha256=?, assinado_arquivo=?, "
                  "assinado_sha256=? WHERE id=?", (rel, sha, rel, sha, pid))
        auditoria.registrar(c, uid, "protocolo.assinado", "protocolo", pid, None, {"sha256": sha})
    nome = c.execute("SELECT nome FROM usuarios WHERE id=?", (uid,)).fetchone()[0]
    r = cl.post("/api/notas/envio/iniciar", json={**corpo, "numero_oficio": "255"})
    assert r.status_code == 409, r.text
    d = r.json()["detail"]
    assert d["codigo"] == "CARTA_PRONTA" and f"já tem a carta assinada, anexada por {nome} em " in d["mensagem"]
    assert protocolo.detalhe(c, pid)["situacao"] == "assinado"
    novo = cl.post("/api/notas/envio/iniciar", json={**corpo, "numero_oficio": "255", "descartar_carta": True})
    assert novo.status_code == 200 and novo.json()["protocolo_id"] != pid
    evento, = [e for e in medicoes.edicoes_valor(c, [ids["vg_exec"]])[ids["vg_exec"]] if "descartada" in e["texto"]]
    assert evento["carta_descartada_id"] == pid and evento["texto"].endswith(f"descartada por {nome}")
    assert cl.get(f"/api/protocolos/{pid}/assinado").status_code == 200


def test_reajuste_sem_apostilamento_avisa_e_pede_justificativa_na_mtpar_e_na_prefeitura(svc):
    """Issue #278: o envio com nota de reajuste sem apostilamento que cubra a competencia mostra o aviso no ofício e
    pede justificativa (MT-PAR e Prefeitura, onde o ofício de reajuste é da Lotufo); a execução e a SINFRA, não."""
    c, ids = svc
    aviso = "Nenhum apostilamento cobre 09/2026; a nota de reajuste não pode sair antes dele."
    p_mtpar = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_reaj"]], "361")
    p_vg = notas_envio.iniciar(c, ids["uid"], ids["vg"], [ids["vg_exec"], ids["vg_reaj"]], "254")    # D9: um ofício
    for pid in (p_mtpar, p_vg):
        d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
        assert aviso in d["pendencias"] and d["exige_justificativa"] is True
    p_exec = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "362")
    p_sinfra = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    for pid in (p_exec, p_sinfra):
        d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
        assert aviso not in d["pendencias"] and d["exige_justificativa"] is False


def _com_termo(c, cid):
    """Issue #278: data-base 09/2025 e o termo que apostila o reajuste da competencia 09/2026 (a das medicoes daqui)."""
    c.execute("INSERT INTO contrato_datas_base (contrato_id, mes, indice) VALUES (?, '2025-09', 'INCC-DI')", (cid,))
    c.execute("INSERT INTO instrumentos (contrato_id, chave, tipo, numero, data, dados) "
              "VALUES (?, 'ap-vg', 'apostilamento_reajuste', '002/2026', '2026-09-01', ?)",
              (cid, json.dumps({"data_base": "2025-09", "ciclo": 2026, "percentual": "4,15",
                                "periodo": {"de": "2026-09", "ate": "2027-08"}})))
    c.commit()


def test_oficio_da_prefeitura_com_medicao_e_reajuste_cita_o_termo_e_o_so_de_execucao_nao(svc):
    """Gate Sol (rodada 1 da PR #435): na Pref. VG o oficio junta medicao e reajuste (D9) e usa o texto da medicao; a
    frase do termo entra so' quando o oficio leva reajuste, e o oficio so' de execucao sai sem ela."""
    c, ids = svc
    _com_termo(c, ids["vg"])
    frase = "O reajuste da competência 09/2026 está apostilado no Termo de Apostilamento nº 002/2026."
    p_vg = notas_envio.iniciar(c, ids["uid"], ids["vg"], [ids["vg_exec"], ids["vg_reaj"]], "254")    # D9: um ofício
    assert "{apostilamento}" in protocolo.corpo_padrao(c, p_vg)       # o texto guarda o marcador (rodada 2)
    texto = " ".join(" ".join(_textos(protocolo.montar(c, ids["uid"], p_vg)["arquivo"])).split())
    assert frase in texto and "{" not in texto
    assert notas_envio.detalhe_envio(c, p_vg, hoje=HOJE)["exige_justificativa"] is False
    p_exec = protocolo.criar(c, ids["uid"], ids["vg"], "unico", [ids["vg_exec"]], "255")
    texto = " ".join(" ".join(_textos(protocolo.montar(c, ids["uid"], p_exec)["arquivo"])).split())
    assert "Apostilamento" not in texto and "{" not in texto


def test_montar_de_novo_liberado_quando_o_termo_e_o_unico_bloqueio_e_a_vencida_nao_segura(svc):
    """Revisor (rodada 2 da PR #435): o termo mudou depois da montagem e o Montar de novo fica liberado. Issue #956
    (docs/adr/0002, 07/12/2026): a certidao vencida nao bloqueia mais nem a montagem; vai no pacote, com alerta."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_reaj"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True)
    _com_termo(c, ids["mtpar"])
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["remontar"], d["remontar_liberado"], d["bloqueio"]) == (True, True, protocolo.APOSTILAMENTO_MUDOU)
    _validade(c, "federal", "2026-09-10")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["remontar"], d["remontar_liberado"], d["bloqueio"]) == (True, True, protocolo.APOSTILAMENTO_MUDOU)
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert d["bloqueio"] is None and [v.endswith("vencida em 10/09/2026") for v in d["vencidas"]] == [True]


# --- regras do envio (D1-D7) -----------------------------------------------------------------------

def test_folha_do_dp_de_mes_anterior_vai_em_alerta_e_nao_como_falta(api, tmp_path, monkeypatch):
    """So' passou o tempo: o sistema pede a folha de 08/2026, e a ultima anexada, a de 07/2026, e' a que vai."""
    cl, c, ids = api
    depois = D(2026, 10, 12)
    monkeypatch.setattr(tempo, "hoje_local", lambda: depois)
    lista = notas_envio.a_enviar(c, depois)
    sinfra, = _por_contrato(lista, ids["sinfra"])
    assert "Regularidade de 07/2026 no lugar da de 08/2026" in sinfra["aviso"]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    aviso = "Lotufo: Regularidade mensal de 07/2026 no lugar da de 08/2026"
    assert "Regularidade mensal - Lotufo - 07-2026.pdf" in [a["nome"] for a in d["previa"]["anexos"]]
    assert aviso in d["vencidas"] and {"codigo": "certidao_vencida", "mensagem": aviso} in d["pendencias_itens"]
    assert not [x for x in d["pendencias"] if "Regularidade mensal sem validade" in x]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    assert aviso in _confirmacoes(c)[0][1]


def test_envio_por_fora_nao_diz_qual_folha_do_dp_foi(api, monkeypatch):
    """O sistema nao viu o e-mail mandado por fora: a lista a confirmar e o historico dizem o que ele tem, e nao o que foi."""
    cl, c, ids = api
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2026, 10, 12))
    dados = {"medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]], "enviado_em": "2026-10-12",
             "observacao": "Enviei pelo meu Outlook ao protocolo."}
    faltas = cl.post("/api/notas/envio-externo", data=dados).json()["detail"]["pendencias"]
    assert "Regularidade mensal: O DP ainda não enviou o arquivo de 08/2026" in faltas
    r = cl.post("/api/notas/envio-externo", data={**dados, "confirmadas": faltas})
    assert r.status_code < 300, r.text
    gravado = [a[0] for a in c.execute("SELECT depois FROM audit_log WHERE acao IN ('notas.envio_externo', "
                                       "'protocolo.envio_confirmado')")]
    assert gravado and any("08/2026" in g for g in gravado) and not any("07/2026" in g for g in gravado)


def test_registro_por_fora_com_a_folha_anterior_grava_com_a_lista_da_tela(api, monkeypatch):
    """A janela mostra as linhas de /api/notas/a-enviar: na frase do registro por fora, a mesma lista grava no primeiro clique."""
    cl, c, ids = api
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2026, 10, 12))
    sinfra, = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    assert next(i for i in sinfra["itens"] if i["chave"].startswith("regularidade"))["vai"] == "2026-07"
    vista = [f"{i['rotulo']}: {i.get('detalhe_por_fora') or i['detalhe']}" for i in sinfra["itens"] if i["estado"] in ("falta", "vencida")]
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": sinfra["medicao_ids"], "enviado_em": "2026-10-12",
                                                  "observacao": "Enviei pelo meu Outlook ao protocolo.", "confirmadas": vista})
    assert r.status_code < 300, r.text


@pytest.mark.parametrize("digitado, numero", [("480", "CT-480-LT-2026"), ("480/2027", "CT-480-LT-2027")])
def test_numero_da_carta_segue_a_data_tambem_depois_de_juntar_outra_nota(api, monkeypatch, digitado, numero):
    """Em janeiro, com a carta de dezembro: juntar outra nota refaz o envio com o numero ja' dado, e so' o ano que a pessoa
    digitou fica como esta'. Juntar duas vezes da' no mesmo."""
    cl, c, ids = api
    monkeypatch.setattr(tempo, "hoje_local", lambda: D(2027, 1, 5))
    outras = []
    for n in (24, 25):
        outras.append(c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, "
                                "valor_protocolado_centavos, nota_emitida_em) VALUES (?,?,'execucao','2026-10','nota_emitida',"
                                "500000,'2026-11-15')", (ids["vg"], n)).lastrowid)
        c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, tamanho) "
                  "SELECT ?, fonte, tipo_doc, ?, ?, ?, arquivo, sha256, tamanho FROM medicao_documentos WHERE medicao_id=? "
                  "AND tipo_doc='nfs' LIMIT 1", (outras[-1], f"NFS 999{n}.pdf", f"999{n}", f"pdf:{n}", ids["vg_exec"]))
    c.commit()
    mids = [ids["vg_exec"], ids["vg_reaj"]]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["vg"], "medicao_ids": mids,
                                                    "numero_oficio": digitado}).json()["protocolo_id"]
    for outra in outras:                    # "Juntar neste e-mail": a tela manda as medicoes, sem o numero
        mids.append(outra)
        r = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["vg"], "medicao_ids": mids})
        assert r.status_code == 200 and r.json()["protocolo_id"] != pid, r.text
        pid = r.json()["protocolo_id"]
    r = cl.post(f"/api/protocolos/{pid}/montar", json={"refazer_texto": True, "data": "2026-12-30"})
    assert r.status_code == 200 and r.json()["numero_oficio"] == numero, r.text


def test_sinfra_corpo_pelos_anexos_regularidade_com_nome_novo_e_sem_cno(svc):
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    d = notas_envio.detalhe_envio(c, pid, remetente="leo@exemplo.com.br", hoje=HOJE)
    assert "Seguem, em anexo, notas fiscais, certidões de regularidade e regularidade mensal." in d["previa"]["corpo"]
    nomes = [a["nome"] for a in d["previa"]["anexos"]]
    assert "Regularidade mensal - Lotufo - 07-2026.pdf" in nomes and not any(n.startswith("CNO") for n in nomes)
    assert d["pendencias"] == [] and d["bloqueio"] is None and d["carta"] is None
    protocolo.adicionar_peca(c, ids["uid"], pid, "outro", "Relatorio assinado.pdf", _pdf("RELATORIO"), "pdf")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert "Relatorio assinado.pdf" in [a["nome"] for a in d["previa"]["anexos"]] and d["pendencias"] == []
    assert "regularidade mensal e relatórios assinados." in d["previa"]["corpo"]


def test_anexo_separado_vai_solto_no_email_e_nao_desfaz_o_montado(svc):
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    protocolo.adicionar_peca(c, ids["uid"], pid, protocolo.ANEXO, "Justificativa tecnica.pdf", _pdf("JUSTIFICATIVA"), "pdf")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert {"nome": "Justificativa tecnica.pdf", "origem": "anexo"}.items() <= next(
        a for a in d["previa"]["anexos"] if a["nome"] == "Justificativa tecnica.pdf").items()
    assert "regularidade mensal e documento complementar." in d["previa"]["corpo"]
    assert [x["nome"] for x in d["extras"]] == ["Justificativa tecnica.pdf"]
    # com carta (MTPAR): fica fora do PDF montado e anexar/remover nao volta o protocolo a rascunho
    pm = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    paginas = notas_envio.detalhe_envio(c, pm, hoje=HOJE)["carta"]["paginas"]
    protocolo.montar(c, ids["uid"], pm, hoje=HOJE)
    protocolo.adicionar_peca(c, ids["uid"], pm, protocolo.ANEXO, "Justificativa.pdf", _pdf("J"), "pdf")
    d = notas_envio.detalhe_envio(c, pm, hoje=HOJE)
    assert d["situacao_protocolo"] == "montado" and d["carta"]["paginas"] == paginas
    assert "Justificativa.pdf" in [a["nome"] for a in d["previa"]["anexos"]]
    protocolo.remover_peca(c, ids["uid"], pm, d["extras"][0]["id"])
    d = notas_envio.detalhe_envio(c, pm, hoje=HOJE)
    assert d["situacao_protocolo"] == "montado" and d["extras"] == []


def test_zip_do_docusign_entra_como_documento_complementar(api):
    cli, c, ids = api
    pid = notas_envio.iniciar(c, 1, ids["sinfra"], [ids["sinfra_exec"]])
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("Diagrama_Linear.pdf", _pdf("DIAGRAMA"))
    zipado = buf.getvalue()
    r = cli.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "anexo"},
                 files={"arquivo": ("Complete_com_o_Docusign_Diagrama.zip", zipado, "application/x-zip-compressed")})
    assert r.status_code == 200, r.text
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert [x["nome"] for x in d["extras"]] == ["Complete_com_o_Docusign_Diagrama.zip"]
    assert {"nome": "Complete_com_o_Docusign_Diagrama.zip", "origem": "anexo"}.items() <= next(
        a for a in d["previa"]["anexos"] if a["nome"].startswith("Complete_com")).items()
    # zip fora do documento complementar nao entra (peca tecnica vai dentro do PDF da carta)
    r = cli.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "boletim"},
                 files={"arquivo": ("x.zip", zipado, "application/zip")})
    assert r.status_code == 422
    # PDF disfarcado de zip e' recusado pela assinatura do arquivo
    r = cli.post(f"/api/protocolos/{pid}/pecas", data={"tipo": "anexo"},
                 files={"arquivo": ("falso.zip", _pdf("X"), "application/zip")})
    assert r.status_code == 415


def test_link_do_onedrive_entra_no_corpo_antes_da_assinatura_e_vira_clicavel(svc, monkeypatch):
    c, ids = svc
    monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", "exemplo-my.sharepoint.com,exemplo.sharepoint.com")
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    url = "https://exemplo-my.sharepoint.com/:u:/g/personal/leo/IQAbc?e=1&x=2"
    with pytest.raises(ValueError, match="https://"):
        protocolo.adicionar_link(c, ids["uid"], pid, "Documento juntado", "exemplo-my.sharepoint.com/x")
    with pytest.raises(ValueError, match="nome"):
        protocolo.adicionar_link(c, ids["uid"], pid, "  ", url)
    lid = protocolo.adicionar_link(c, ids["uid"], pid, "Documento juntado - 15ª Medição", url)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    corpo = d["previa"]["corpo"]
    assert f"Arquivos por link (OneDrive):\nDocumento juntado - 15ª Medição: {url}" in corpo
    assert corpo.index("Arquivos por link") < corpo.index("Atenciosamente")
    assert [x["nome"] for x in d["previa"]["links"]] == ["Documento juntado - 15ª Medição"]
    assert all(a["nome"] != "Documento juntado - 15ª Medição" for a in d["previa"]["anexos"])   # nao e' anexo
    html = protocolo._html(corpo)
    assert '<a href="https://exemplo-my.sharepoint.com/:u:/g/personal/leo/IQAbc?e=1&amp;x=2">' in html
    protocolo.remover_link(c, ids["uid"], pid, lid)
    assert "Arquivos por link" not in notas_envio.detalhe_envio(c, pid, hoje=HOJE)["previa"]["corpo"]


def test_mtpar_assunto_d1_carta_com_fiscal_d3_e_ordem_das_paginas(svc):
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert d["previa"]["assunto"] == "Protocolo CT/361/LT/2026: 23ª Medição, ref. 09/2026, Obra MTPAR"
    assert d["carta"]["paginas"] == ["Ofício CT/361/LT/2026", f"NF 23{ids['mtpar_exec']:02d}",
                                     "Certidão municipal – Lotufo", "Certidão trabalhista – Lotufo",
                                     "Certidão estadual – Lotufo", "Certidão federal – Lotufo", "Certidão FGTS – Lotufo"]
    pagina = _textos(protocolo.montar(c, ids["uid"], pid, hoje=HOJE)["arquivo"])[0]
    assert "A/C: Beatriz Exemplo" in pagina and "Fiscal de Obra" in pagina and "Engenheiro(a)" not in pagina   # #1090: como no Word


def test_zip_so_com_as_cinco(svc):
    c, ids = svc
    rel, sha = arquivos.gravar_bytes("certidoes", _pdf("FALENCIA"), "pdf")
    certidoes.registrar(c, ids["uid"], 1, documentos.tipo_por_chave(c, "falencia")["id"], "2026-09-01", "2026-10-30",
                        rel, sha, "upload", natureza="negativa", leitura="automatica")
    nome, dados = documentos.zip_vigentes(c, 1, HOJE.isoformat())
    assert len(zipfile.ZipFile(io.BytesIO(dados)).namelist()) == 5


def test_destinatarios_da_nota_com_protocolo_assinados_para(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "Leo", "leo@exemplo.com.br", "senha-forte-123", "admin")
    ids = _cadastro(c, uid, assinados_para=["fiscal@orgao-a.exemplo.com.br"])
    pid = notas_envio.iniciar(c, uid, ids["sinfra"], [ids["sinfra_exec"]])
    pv = protocolo.previa_envio(c, [pid], hoje=HOJE)
    assert pv["para"] == ["fiscal@orgao-a.exemplo.com.br"]               # sem fiscal e sem extras
    p_vg = notas_envio.iniciar(c, uid, ids["vg"], [ids["vg_exec"]], "254")
    assert protocolo.previa_envio(c, [p_vg], hoje=HOJE)["para"] == ["saude@vg.com", "fiscal@exemplo.gov.br"]
    c.close()


def test_remetente_fora_da_copia_pela_conta_do_outlook(svc, monkeypatch):
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    copia = protocolo.previa_envio(c, [pid], remetente="leo@exemplo.com.br", hoje=HOJE)["copia"]
    assert "leo.outlook@exemplo.com.br" in copia               # sem envio anterior: nao se sabe a conta
    monkeypatch.setattr(correio.CorreioSimulado, "remetente", lambda self: "leo.outlook@exemplo.com.br")
    eid = correio.enviar_e_registrar(c, ids["usuario"], "teste", ["x@y.com"],
                                     ["josi@l.com", "Leo.Outlook@exemplo.com.br"], "teste", "<p>a</p>", [])
    assert json.loads(c.execute("SELECT copia FROM envios WHERE id=?", (eid,)).fetchone()[0]) == ["josi@l.com"]
    copia = protocolo.previa_envio(c, [pid], remetente="leo@exemplo.com.br", hoje=HOJE)["copia"]
    assert copia == ["josi@l.com"]


def test_copia_da_obra_soma_a_do_orgao_so_naquele_contrato(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setattr(tempo, "hoje_local", lambda: HOJE)
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "Leo", "leo@exemplo.com.br", "senha-forte-123", "admin")
    ids = _cadastro(c, uid, assinados_para=["fiscal@orgao-a.exemplo.com.br"])
    for obra in ("mtpar", "sinfra"):        # o engenheiro de cada obra; repetido e quem ja' esta' no Para nao duplicam
        c.execute("UPDATE contratos SET copia_extras=? WHERE id=?",
                  (json.dumps([f"eng.{obra}@l.com", "josi@l.com", "fiscal@orgao-a.exemplo.com.br"]), ids[obra]))
    c.commit()
    p_mt = notas_envio.iniciar(c, uid, ids["mtpar"], [ids["mtpar_exec"]], "254")
    assert protocolo.previa_envio(c, [p_mt], hoje=HOJE)["copia"] == ["josi@l.com", "eng.mtpar@l.com",
                                                                      "fiscal@orgao-a.exemplo.com.br"]
    p_si = notas_envio.iniciar(c, uid, ids["sinfra"], [ids["sinfra_exec"]])
    assert protocolo.previa_envio(c, [p_si], hoje=HOJE)["copia"] == ["josi@l.com", "leo.outlook@exemplo.com.br",
                                                                      "eng.sinfra@l.com"]
    p_vg = notas_envio.iniciar(c, uid, ids["vg"], [ids["vg_exec"]], "255")
    assert protocolo.previa_envio(c, [p_vg], hoje=HOJE)["copia"] == []
    c.close()


# --- API: bloqueio, envio, por fora, aguardando pagamento ------------------------------------------

def test_certidao_vencida_vai_com_alerta_e_sem_motivo(api, tmp_path):
    """Issue #956 (docs/adr/0002, emenda de 07/12/2026): a certidao vencida nao trava o envio pelo sistema. Vem marcada
    (exigida e existente), vai no ZIP e e' uma linha da janela de confirmacao; "Confirmar" envia sem motivo escrito, e a
    auditoria grava quais iam vencidas."""
    cl, c, ids = api
    _validade(c, "federal", "2026-09-10")
    lista = cl.get("/api/notas/a-enviar").json()
    sinfra, = _por_contrato(lista, ids["sinfra"])
    assert sinfra["situacao"] == "pendente" and "federal vencida em 10/09" in sinfra["aviso"]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": sinfra["medicao_ids"]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None and len(d["vencidas"]) == 1 and d["vencidas"][0].startswith("Lotufo: ")
    assert d["vencidas"][0].endswith("vencida em 10/09/2026") and d["vencidas"] == d["pendencias"]
    federal = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (federal["marcada"], federal["situacao"], federal["validade"]) == (True, "vencida", "2026-09-10")
    zips = [b for _, b, o in protocolo._anexos_rotulados(c, protocolo._linha(c, pid), HOJE) if o == "certidoes"]
    assert any(n.endswith("FEDERAL - 2026-09-10.pdf") for n in zipfile.ZipFile(io.BytesIO(zips[0])).namelist())
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "CONFIRMAR_PENDENCIAS"
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 1
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert conf == {"pendencias": d["vencidas"], "vencidas": d["vencidas"]}
    env = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0])
    assert [x["vencida"] for x in env["certidoes"] if x["chave"].endswith(":federal")] == [True]


# --- issue #956: a escolha das certidoes do envio -------------------------------------------------------

def _zip_do_envio(cl, pid):
    d = cl.get(f"/api/notas/envio/{pid}").json()
    return d, [a for a in d["previa"]["anexos"] if a["origem"] == "certidoes"]


def test_escolha_das_certidoes_muda_o_zip_e_a_desmarcada_e_falta_sem_motivo(api):
    """Issue #956 (P19): vem marcadas as exigidas que existem, cada uma com a emissao e a validade. Desmarcar uma tira o
    PDF dela do ZIP e a poe na janela como o que falta, sem pedir motivo: a confirmacao envia e a auditoria grava a
    escolha e a lista."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d, (zip_antes,) = _zip_do_envio(cl, pid)
    ofer = d["certidoes_oferecidas"]
    assert sorted(x["tipo"] for x in ofer) == sorted(CINCO) and all(x["marcada"] and x["exigida"] for x in ofer)
    assert {(x["emissao"], x["validade"]) for x in ofer} == {("2026-09-01", "2026-12-31")}
    assert d["certidoes"] == sorted(x["chave"] for x in ofer) and d["pendencias"] == []
    federal = next(x for x in ofer if x["tipo"] == "federal")
    r = cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": [x["chave"] for x in ofer if x is not federal]})
    assert r.status_code == 200, r.text
    d, (zip_depois,) = _zip_do_envio(cl, pid)
    assert zip_depois["tamanho"] < zip_antes["tamanho"]
    falta = f"Lotufo: {federal['rotulo']} fora do envio"
    assert d["pendencias"] == [falta] and d["bloqueio"] is None and federal["chave"] not in d["certidoes"]
    zips = [b for _, b, o in protocolo._anexos_rotulados(c, protocolo._linha(c, pid), HOJE) if o == "certidoes"]
    nomes = zipfile.ZipFile(io.BytesIO(zips[0])).namelist()
    assert len(zips) == 1 and len(nomes) == 4 and not any("FEDERAL" in n for n in nomes)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert conf == {"pendencias": [falta]}
    escolha = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.certidoes'").fetchone()[0])
    assert escolha == {"certidoes": d["certidoes"]}
    env = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0])
    assert sorted(x["chave"] for x in env["certidoes"]) == d["certidoes"]


def test_escolha_das_certidoes_muda_o_pacote_e_pede_montar_de_novo(svc):
    """Issue #956: na MTPAR as certidoes vao dentro do PDF. A escolha mudada depois da montagem pede montar de novo (o
    bloqueio diz isso, e o Montar fica liberado); montado de novo, o pacote e a lista de paginas ficam sem a desmarcada."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    antes = protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert sum(p.startswith("Certidão") for p in d["carta"]["paginas"]) == 5
    municipal = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "municipal")
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in d["certidoes"] if k != municipal["chave"]], hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (protocolo.CERTIDOES_MUDARAM, True, True)
    assert d["envio"]["situacao"] == "bloqueado"
    depois = protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    assert depois["paginas"] < antes["paginas"]
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert d["bloqueio"] is None and sum(p.startswith("Certidão") for p in d["carta"]["paginas"]) == 4
    assert d["pendencias"] == [f"Lotufo: {municipal['rotulo']} fora do envio", "Pacote ainda não assinado"]


def test_escolha_recusa_certidao_que_nao_esta_disponivel(api):
    cl, c, ids = api
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"); c.commit()
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    federal = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (federal["certidao_id"], federal["marcada"]) == (None, False)        # exigida sem certidao: so' falta
    assert d["pendencias"] == [f"Lotufo: {federal['rotulo']} sem certidão"]
    for chave in (federal["chave"], "999:federal", "1:falencia"):
        r = cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": [chave]})
        assert r.status_code == 422 and "não está disponível" in r.json()["detail"], r.text
    assert c.execute("SELECT certidoes_selecao FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_envio_recusa_a_escolha_mudada_depois_da_previa(api):
    """Issue #956: a tela manda a escolha que a previa mostrou; mudada depois (noutra aba), o envio e' recusado antes
    da reserva, com o codigo que faz a tela ler de novo. Nada sai nem fica reservado."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": d["certidoes"][1:]}).status_code == 200
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM", r.text
    agora = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    with pytest.raises(protocolo.AnexosMudaram, match="certidões escolhidas mudaram depois da prévia"):
        notas_envio.enviar(c, {"id": 1, "email": "admin@lotufo.com"}, pid, agora["previa"]["para"], [],
                           agora["previa"]["assunto"], agora["previa"]["corpo"], None, anexos_previa=agora["previa"]["anexos"],
                           confirmadas=agora["pendencias"], certidoes_previa=d["certidoes"])
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert c.execute("SELECT envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_escolha_das_certidoes_com_o_envio_reservado_e_recusada(api):
    """Rule envio.md: o envio reservado ja' leu o que vai; a escolha nao muda debaixo dele (409, como o anexo)."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now'), envio_reservado_por=1 WHERE id=?", (pid,))
    c.commit()
    r = cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": d["certidoes"][1:]})
    assert r.status_code == 409, r.text
    assert c.execute("SELECT certidoes_selecao FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


# --- segunda revisao da PR #984 (issue #956) ------------------------------------------------------------

def _registrar_certidao(c, uid, chave, emissao, validade, texto):
    rel, sha = arquivos.gravar_bytes("certidoes", _pdf(texto), "pdf")
    return certidoes.registrar(c, uid, 1, documentos.tipo_por_chave(c, chave)["id"], emissao, validade, rel, sha,
                               "upload", natureza="negativa", leitura="automatica")


def test_escolha_gravada_marca_a_exigida_anexada_depois(svc):
    """Achado 3: a escolha guarda o que a pessoa mudou (a exigida desmarcada), nao a lista inteira. A exigida que nao
    tinha certidao e foi anexada depois entra marcada; a desmarcada continua fora. Igual ao padrao, grava vazio."""
    c, ids = svc
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='municipal')")
    c.commit()
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]], None)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    estadual = next(x["chave"] for x in d["certidoes_oferecidas"] if x["tipo"] == "estadual")
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in d["certidoes"] if k != estadual], hoje=HOJE)
    _registrar_certidao(c, ids["uid"], "municipal", "2026-09-10", "2026-10-10", "CERTIDAO MUNICIPAL NOVA")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    por_tipo = {x["tipo"]: x for x in d["certidoes_oferecidas"]}
    assert por_tipo["municipal"]["certidao_id"] is not None and por_tipo["municipal"]["marcada"] is True
    assert por_tipo["estadual"]["marcada"] is False
    assert d["pendencias"] == [f"Lotufo: {por_tipo['estadual']['rotulo']} fora do envio"]
    # marcada de novo, a escolha volta a' padrao: nada gravado
    protocolo.escolher_certidoes(c, ids["uid"], pid, d["certidoes"] + [estadual], hoje=HOJE)
    assert c.execute("SELECT certidoes_selecao FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_vencida_que_vai_e_a_de_maior_validade_nao_a_ultima_arquivada(svc):
    """Achado 4: sem a vigente, vai a vencida mais recente (validade, emissao), nao a antiga arquivada depois."""
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    recente = c.execute("SELECT id FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                        ).fetchone()[0]
    _registrar_certidao(c, ids["uid"], "federal", "2025-09-01", "2026-03-01", "CERTIDAO FEDERAL ANTIGA")
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]], None)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed["validade"]) == (recente, "2026-09-10")
    assert d["vencidas"] == [f"Lotufo: {fed['rotulo']} vencida em 10/09/2026"]


def test_pacote_montado_mostra_o_que_levou_e_a_renovada_pede_montar_sem_bloquear(svc):
    """Achado 2: MTPAR montado com a federal de entao; ela vence e a renovada e' anexada. A escolha mostra a que o pacote
    levou (vencida, em alerta); o passo pede montar de novo sem bloquear o envio; montado de novo, vai a renovada."""
    c, ids = svc
    _validade(c, "federal", "2026-09-20")
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    antiga = json.loads(protocolo._linha(c, pid)["montado_certidoes"])
    federal = next(x for x in antiga if x["chave"].endswith(":federal"))
    assert federal["emissao"]                       # o retrato guarda a emissao
    depois = D(2026, 9, 25)
    nova = _registrar_certidao(c, ids["uid"], "federal", "2026-09-24", "2027-03-14", "CERTIDAO FEDERAL RENOVADA")
    d = notas_envio.detalhe_envio(c, pid, hoje=depois)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed["validade"], fed["situacao"], fed["renovada"]) == (
        federal["certidao_id"], "2026-09-20", "vencida", True)
    assert d["vencidas"] == [f"Lotufo: {fed['rotulo']} vencida em 20/09/2026"]
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (None, True, True)
    assert d["renovadas"] == [f"Lotufo: {fed['rotulo']}"]
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=depois)
    d = notas_envio.detalhe_envio(c, pid, hoje=depois)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], d["vencidas"], d["renovadas"], d["remontar"]) == (nova, [], [], False)


def test_pdf_da_escolhida_fora_da_pasta_abre_a_previa_e_recusa_o_envio(api):
    """Achado 5: a previa abre (o ZIP sai sem ela, a escolha fica visivel) e o bloqueio diz qual anexar de novo;
    desmarcada, o envio segue."""
    cl, c, ids = api
    rel = c.execute("SELECT arquivo FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                    ).fetchone()[0]
    arquivos.caminho_seguro(rel).unlink()
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    r = cl.get(f"/api/notas/envio/{pid}")
    assert r.status_code == 200, r.text
    d = r.json()
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["marcada"], fed["sem_arquivo"]) == (True, True)
    assert d["bloqueio"] == f"Certidão sem o PDF na pasta de dados: Lotufo: {fed['rotulo']}. Anexe de novo ou desmarque"
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"] or None))
    assert r.status_code == 409, r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": [k for k in d["certidoes"] if k != fed["chave"]]}
                   ).status_code == 200
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text


def test_pacote_de_antes_da_115_volta_a_escolha_padrao_sem_bloqueio(svc):
    """Achado 6: o pacote sem o retrato (montado antes da migracao 115) nao trava depois de desmarcar e marcar de novo."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    c.execute("UPDATE protocolos SET montado_certidoes=NULL WHERE id=?", (pid,))
    c.commit()
    antes = notas_envio.detalhe_envio(c, pid, hoje=HOJE)["certidoes"]
    protocolo.escolher_certidoes(c, ids["uid"], pid, antes[1:], hoje=HOJE)
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["bloqueio"] == protocolo.CERTIDOES_MUDARAM
    protocolo.escolher_certidoes(c, ids["uid"], pid, antes, hoje=HOJE)
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["bloqueio"] is None
    # e a escolha gravada (no formato que guarda so' a diferenca) igual a' padrao tambem nao trava
    c.execute("UPDATE protocolos SET certidoes_selecao=? WHERE id=?", (json.dumps({"fora": [], "dentro": []}), pid))
    c.commit()
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["bloqueio"] is None


def test_pacote_sem_certidao_nenhuma_nao_fala_de_certidoes(svc):
    """Achado 10: a lista dos anexos do e-mail so' diz "certidões" quando o pacote leva alguma."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    p = protocolo._linha(c, pid)
    assert "certidões" in protocolo.lista_anexos(c, [p], [("x.pdf", b"", "pacote")])
    protocolo.escolher_certidoes(c, ids["uid"], pid, [], hoje=HOJE)
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    p = protocolo._linha(c, pid)
    assert json.loads(p["montado_certidoes"]) == []
    assert "certidões" not in protocolo.lista_anexos(c, [p], [("x.pdf", b"", "pacote")])


def test_recusa_da_escolha_diz_a_certidao_pelo_nome(api):
    """Achado 11: a recusa diz a empresa e o rotulo, nunca a chave interna."""
    cl, c, ids = api
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"); c.commit()
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    federal = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    r = cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": [federal["chave"], "999:federal"]})
    assert r.status_code == 422
    assert r.json()["detail"] == (f"Certidão que não está disponível para este envio: Lotufo: {federal['rotulo']}; "
                                  "1 certidão de fora deste envio. Abra o envio de novo")


def test_selo_da_vencida_segue_a_escolha_do_envio_aberto(api):
    """Achado 12: com o envio aberto, a vencida desmarcada nao e' mais "vencida" na lista de Notas a enviar: vira o
    que falta ("fora do envio")."""
    cl, c, ids = api
    _validade(c, "federal", "2026-09-10")
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    item = next(i for i in d["envio"]["itens"] if i["chave"].startswith("certidoes:"))
    assert item["estado"] == "vencida"
    federal = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert cl.post(f"/api/notas/envio/{pid}/certidoes", json={"certidoes": [k for k in d["certidoes"] if k != federal["chave"]]}
                   ).status_code == 200
    d = cl.get(f"/api/notas/envio/{pid}").json()
    item = next(i for i in d["envio"]["itens"] if i["chave"].startswith("certidoes:"))
    assert item["estado"] == "falta" and "fora do envio" in item["detalhe"]
    assert d["vencidas"] == []
    # e cada pendencia vai com o codigo (achado 9)
    assert {x["codigo"] for x in d["pendencias_itens"]} == {protocolo.CERTIDAO_FALTA}


# --- terceira rodada da revisao da PR #984 ------------------------------------------------------------------------

def test_revogada_depois_da_montagem_fica_sem_caixa_e_pede_montar_de_novo(svc):
    """Achado A: a federal que o pacote levou e' revogada. A linha nao vira a do pacote (a caixa marcaria uma certidao que
    a escolha recusa): fica sem certidao, `revogada`, e o passo pede montar de novo; montado de novo, a linha volta ao
    normal."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    federal = c.execute("SELECT id FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                        ).fetchone()[0]
    certidoes.marcar_estado(c, ids["uid"], federal, "revogada", "revogada pelo emissor")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed["marcada"], fed.get("revogada")) == (None, False, True)
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (protocolo.CERTIDOES_MUDARAM, True, True)
    # a escolha que a tela manda (sem a revogada) passa; a revogada, a tela nao deixa marcar
    protocolo.escolher_certidoes(c, ids["uid"], pid, d["certidoes"], hoje=HOJE)
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed.get("revogada"), d["bloqueio"]) == (None, None, None)


def _federal_do_pacote(c, **mudou):
    """Os dados da federal vigente, como a janela do anexo os manda."""
    t = documentos.tipo_por_chave(c, "federal")
    return {"entidade_id": 1, "entidade": "Lotufo", "tipo": "federal", "tipo_id": t["id"], "tipo_nome": t["nome"],
            "emissao": "2026-09-01", "validade": "2026-12-31", "natureza": "negativa", "numero": None, **mudou}


@pytest.mark.parametrize("antigo", [False, True], ids=["com_retrato", "antes_da_115"])
@pytest.mark.parametrize("sobra", ["trocada", "vencida"])
def test_carta_montada_com_a_certidao_revogada_nao_sai_mesmo_havendo_outra_no_lugar(api, sobra, antigo):
    """A carta ja' montada leva a federal com o PDF errado. Trocar o PDF (ou tira-lo desta empresa, onde sobra a
    vencida) revoga a que a carta leva: a linha diz "revogada", a renovada nao e' citada, e o envio com a previa aberta
    antes recusa. Montada de novo, a carta leva a certa e sai."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [ids["mtpar_exec"]],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    if sobra == "vencida":
        _registrar_certidao(c, 1, "federal", "2026-03-01", "2026-09-10", "CERTIDAO FEDERAL VENCIDA")
    else:                       # so' a digitada pode estar com o arquivo errado e se troca
        c.execute("UPDATE certidoes SET leitura='manual' WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')")
        c.commit()
    protocolo.montar(c, 1, pid, refazer_texto=True, hoje=HOJE)
    if antigo:
        c.execute("UPDATE protocolos SET montado_certidoes=NULL WHERE id=?", (pid,))
        c.execute("UPDATE certidoes SET criado_em=datetime('now', '-1 hour')")
        c.execute("UPDATE protocolos SET montado_em=datetime('now', '-1 minute') WHERE id=?", (pid,))
        c.commit()
    antes = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (antes["bloqueio"], antes["remontar"]) == (None, False)
    levada = next(x for x in antes["certidoes_oferecidas"] if x["tipo"] == "federal")["certidao_id"]
    if sobra == "trocada":
        rel, sha = arquivos.gravar_bytes("certidoes", _pdf("CERTIDAO FEDERAL CERTA"), "pdf")
        documentos.gravar_certidao(c, 1, _federal_do_pacote(c), rel, sha, "certa.pdf", "manual", trocar_pdf=True)
    else:
        certidoes.marcar_estado(c, 1, levada, "revogada", "substituída pela correção manual")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (protocolo.CERTIDOES_MUDARAM, True, True)
    assert (fed["revogada"], fed["marcada"], fed["certidao_id"] != levada, d["renovadas"]) == (True, True, True, [])
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(antes, confirmadas=antes["pendencias"]))
    assert r.status_code == 409 and "monte o pacote de novo" in r.text, r.text
    protocolo.montar(c, 1, pid, refazer_texto=True, hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    texto = " ".join(_textos(protocolo._linha(c, pid)["montado_arquivo"]))
    assert d["bloqueio"] is None and f"CERTIDAO FEDERAL {'CERTA' if sobra == 'trocada' else 'VENCIDA'}" in texto
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text


def test_carta_montada_nao_trava_quando_so_os_dados_do_mesmo_pdf_foram_corrigidos(svc):
    """Corrigir a natureza (ou a data) da certidao que a carta leva revoga a linha e grava outra com o mesmo PDF: a
    carta esta' certa e nao pede assinatura nova."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    r = c.execute("SELECT arquivo, sha256 FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                  ).fetchone()
    documentos.gravar_certidao(c, ids["uid"], _federal_do_pacote(c, natureza="positiva_efeito_negativa"), r["arquivo"],
                               r["sha256"], "federal.pdf", "manual", lido={"natureza": "negativa"})
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (d["bloqueio"], fed.get("revogada")) == (None, None)
    assert (d["renovadas"], d["remontar"], fed["renovada"]) == ([], False, False)       # nada foi renovado: e' o mesmo PDF


@pytest.mark.parametrize("antigo", [False, True], ids=["com_retrato", "antes_da_115"])
def test_validade_do_mesmo_pdf_corrigida_para_uma_que_ja_venceu_vai_em_alerta(api, antigo):
    """A federal da carta tinha a validade digitada errada; a certa ja' passou. O documento e' o mesmo: o envio nao trava
    nem pede outra carta, mas a janela lista a vencida e a auditoria grava a data certa. A renovada, anexada depois, so'
    oferece montar de novo."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [ids["mtpar_exec"]],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    protocolo.montar(c, 1, pid, refazer_texto=True, hoje=HOJE)
    if antigo:
        c.execute("UPDATE protocolos SET montado_certidoes=NULL WHERE id=?", (pid,))
        c.execute("UPDATE certidoes SET criado_em=datetime('now', '-1 hour')")
        c.execute("UPDATE protocolos SET montado_em=datetime('now', '-1 minute') WHERE id=?", (pid,))
        c.commit()
    r = c.execute("SELECT arquivo, sha256 FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                  ).fetchone()
    certa = {"emissao": "2026-08-20", "validade": "2026-09-15"}
    cid = documentos.gravar_certidao(c, 1, _federal_do_pacote(c, **certa), r["arquivo"], r["sha256"], "federal.pdf", "manual",
                                     lido={"validade": "2026-12-31"})
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (d["bloqueio"], d["renovadas"], d["remontar"]) == (None, [], False)
    assert (fed["certidao_id"], fed["validade"], fed["situacao"]) == (cid, "2026-09-15", "vencida")
    assert len([x for x in d["pendencias"] if x.endswith("vencida em 15/09/2026")]) == 1, d["pendencias"]
    renovada = _registrar_certidao(c, 1, "federal", "2026-09-16", "2027-03-15", "CERTIDAO FEDERAL RENOVADA")
    com_nova = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (com_nova["bloqueio"], len(com_nova["renovadas"]), com_nova["remontar"]) == (None, 1, True)
    certidoes.marcar_estado(c, 1, renovada, "revogada", "anexada por engano")
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    enviado = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0])
    assert [(x["validade"], x["vencida"]) for x in enviado["certidoes"] if x["chave"] == "1:federal"] == [("2026-09-15", True)]


def test_exigida_anexada_depois_da_montagem_diz_montar_de_novo_ou_desmarcar(svc):
    """Texto da terceira rodada: a pessoa nao mexeu na escolha; o bloqueio diz as duas saidas, e desmarcar resolve."""
    c, ids = svc
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='municipal')")
    c.commit()
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _registrar_certidao(c, ids["uid"], "municipal", "2026-09-10", "2026-10-10", "CERTIDAO MUNICIPAL NOVA")
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["bloqueio"], d["remontar_liberado"]) == (protocolo.CERTIDAO_FORA_DO_PACOTE, True)
    assert "desmarque" in protocolo.CERTIDAO_FORA_DO_PACOTE
    mun = next(x["chave"] for x in d["certidoes_oferecidas"] if x["tipo"] == "municipal")
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in d["certidoes"] if k != mun], hoje=HOJE)
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["bloqueio"] is None


def _pacote_antigo(c, pid):
    """O pacote montado antes da migracao 115: sem o retrato do que levou."""
    c.execute("UPDATE protocolos SET montado_certidoes=NULL WHERE id=?", (pid,))
    c.commit()


def _depois_da_montagem(c, certidao_id):
    c.execute("UPDATE certidoes SET criado_em=datetime('now', '+1 minute') WHERE id=?", (certidao_id,))
    c.commit()


def test_pacote_de_antes_da_115_com_a_renovada_avisa_e_lista_a_vencida_sem_travar(svc):
    """Achado B: o rascunho montado antes da 115 (os que estao na producao no dia do deploy). A federal de entao vence e
    a renovada e' anexada depois: o retrato se refaz pelo cadastro, a renovada acende o aviso e o "Montar novamente", a
    levada vai em "Vai vencida", e nada trava."""
    c, ids = svc
    _validade(c, "federal", "2026-09-20")
    antiga = c.execute("SELECT id FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                       ).fetchone()[0]
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _pacote_antigo(c, pid)
    _depois_da_montagem(c, _registrar_certidao(c, ids["uid"], "federal", "2026-09-24", "2027-03-14", "CERTIDAO FEDERAL RENOVADA"))
    depois = D(2026, 9, 25)
    d = notas_envio.detalhe_envio(c, pid, hoje=depois)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed["situacao"], fed["renovada"]) == (antiga, "vencida", True)
    assert d["renovadas"] == [f"Lotufo: {fed['rotulo']}"]
    assert (d["bloqueio"], d["remontar"]) == (None, True)
    assert d["vencidas"] == [f"Lotufo: {fed['rotulo']} vencida em 20/09/2026"]
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=depois)
    d = notas_envio.detalhe_envio(c, pid, hoje=depois)
    assert (d["renovadas"], d["vencidas"], d["remontar"]) == ([], [], False)


def test_pacote_de_antes_da_115_sem_a_exigida_que_chegou_depois_avisa_sem_travar(svc):
    """Achado B e achado 3 da quarta rodada: a exigida que faltava na montagem do pacote antigo e foi anexada depois tem
    aviso proprio ("anexada depois da montagem"), pede montar de novo sem travar, e a confirmacao diz que ela nao vai."""
    c, ids = svc
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='municipal')")
    c.commit()
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _pacote_antigo(c, pid)
    _depois_da_montagem(c, _registrar_certidao(c, ids["uid"], "municipal", "2026-09-10", "2026-10-10", "CERTIDAO MUNICIPAL NOVA"))
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    nome = f"Lotufo: {next(x for x in d['certidoes_oferecidas'] if x['tipo'] == 'municipal')['rotulo']}"
    assert (d["renovadas"], d["anexadas"]) == ([], [nome])
    assert (d["bloqueio"], d["remontar"]) == (None, True)
    assert {"codigo": protocolo.CERTIDAO_FALTA, "mensagem": f"{nome} anexada depois da montagem: não vai no pacote"} in (
        d["pendencias_itens"])
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["anexadas"], d["remontar"]) == ([], False)
    assert not any("anexada depois" in x for x in d["pendencias"])


def _pacote_antigo_em(c, pid, montado_em):
    """O pacote de antes da 115 montado em `montado_em` (UTC), com as certidoes registradas antes dele."""
    c.execute("UPDATE protocolos SET montado_certidoes=NULL, montado_em=? WHERE id=?", (montado_em, pid))
    c.execute("UPDATE certidoes SET criado_em='2026-09-01 12:00:00'")
    c.commit()


def _revogar_federal(c, estado_em):
    c.execute("UPDATE certidoes SET estado='revogada', estado_em=? "
              "WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')", (estado_em,))
    c.commit()


def test_pacote_de_antes_da_115_com_a_levada_revogada_pede_montar_de_novo(svc):
    """Achado 1 da quarta rodada: a federal que o pacote antigo levou e' revogada dias depois. Como no pacote com o
    retrato, a linha diz "revogada" e o passo pede montar de novo (o PDF assinado levaria a revogada)."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _pacote_antigo_em(c, pid, "2026-09-15 15:00:00")
    _revogar_federal(c, "2026-09-20")
    d = notas_envio.detalhe_envio(c, pid, hoje=D(2026, 9, 21))
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (fed["certidao_id"], fed.get("revogada")) == (None, True)
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (protocolo.CERTIDOES_MUDARAM, True, True)


@pytest.mark.parametrize(("estado_em", "trava"), [("2026-09-16", False), ("2026-09-17", True)])
def test_pacote_de_antes_da_115_montado_a_noite_compara_pela_data_local(svc, estado_em, trava):
    """Achado 2 da quarta e da quinta rodada: montado as 21h de Cuiaba (01h UTC do dia seguinte), sem a hora da
    revogacao na auditoria. Revogada no dia local seguinte: o pacote a levou, e a linha pede montar de novo, travando.
    Revogada no mesmo dia local da montagem: nao da' para saber se antes ou depois; a linha avisa e pede montar de
    novo, sem travar."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _pacote_antigo_em(c, pid, "2026-09-17 01:00:00")
    _revogar_federal(c, estado_em)
    d = notas_envio.detalhe_envio(c, pid, hoje=D(2026, 9, 18))
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert fed.get("revogada") is True
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (
        protocolo.CERTIDOES_MUDARAM if trava else None, True, True)


@pytest.mark.parametrize(("montagem", "levou"), [("-1 minute", True), ("+1 minute", False)])
def test_pacote_de_antes_da_115_compara_a_hora_da_revogacao_pela_auditoria(svc, montagem, levou):
    """Achado 2 da quinta rodada: a revogacao feita no mesmo dia da montagem tem a hora na auditoria
    (`certidao.marcar_estado`, UTC como `montado_em`). Revogada antes da montagem: o pacote foi sem ela (falta, sem
    pedir montar de novo). Depois: o pacote a levou, e a linha pede montar de novo, travando."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    federal = c.execute("SELECT id FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')"
                        ).fetchone()[0]
    certidoes.marcar_estado(c, ids["uid"], federal, "revogada", "revogada pelo emissor")
    c.execute("UPDATE protocolos SET montado_certidoes=NULL, montado_em=datetime('now', ?) WHERE id=?", (montagem, pid))
    c.execute("UPDATE certidoes SET criado_em=datetime('now', '-1 hour')")
    c.commit()
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    fed = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    assert (bool(fed.get("revogada")), d["bloqueio"], d["remontar"]) == (
        (True, protocolo.CERTIDOES_MUDARAM, True) if levou else (False, None, False))
    nome = f"Lotufo: {fed['rotulo']}"
    assert (f"{nome} sem certidão" in d["pendencias"]) is True


def test_pacote_de_antes_da_115_desmarcar_a_anexada_depois_libera_o_envio(svc):
    """Achado 1 da quinta rodada: no pacote antigo, a escolha de agora se compara com o que o retrato refeito diz que
    ele levou. Desmarcar a exigida anexada depois da montagem volta ao que o pacote leva: nada trava nem pede montar."""
    c, ids = svc
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='municipal')")
    c.commit()
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True, hoje=HOJE)
    _pacote_antigo(c, pid)
    _depois_da_montagem(c, _registrar_certidao(c, ids["uid"], "municipal", "2026-09-10", "2026-10-10", "CERTIDAO MUNICIPAL NOVA"))
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    mun = next(x for x in d["certidoes_oferecidas"] if x["tipo"] == "municipal")
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in d["certidoes"] if k != mun["chave"]], hoje=HOJE)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["bloqueio"], d["remontar"], d["anexadas"]) == (None, False, [])
    assert f"Lotufo: {mun['rotulo']} fora do envio" in d["pendencias"]
    # desmarcar uma que o pacote levou continua pedindo montar de novo
    fed = next(x["chave"] for x in d["certidoes_oferecidas"] if x["tipo"] == "federal")
    protocolo.escolher_certidoes(c, ids["uid"], pid, [k for k in d["certidoes"] if k != fed], hoje=HOJE)
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["bloqueio"] == protocolo.CERTIDOES_MUDARAM


def test_arquivo_do_envio_que_sumiu_do_disco_vira_erro_tratado(api):
    """O arquivo de um anexo (a nota) nao esta' mais na pasta de dados: a previa nao monta. Antes era 500
    (FileNotFoundError); agora e' um erro tratado, com a frase que a tela mostra."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    assert cl.get(f"/api/notas/envio/{pid}").status_code == 200
    rel = c.execute("SELECT arquivo FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                    (ids["sinfra_exec"],)).fetchone()[0]
    arquivos.caminho_seguro(rel).unlink()
    r = cl.get(f"/api/notas/envio/{pid}")
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "Um arquivo deste envio não está mais disponível no servidor."


def test_certidao_nunca_cadastrada_nao_trava_o_envio_e_a_vencida_trava(api):
    """A situacao na tela segue o efeito (docs/adr/0002): a certidao exigida e nunca cadastrada e' documento faltando,
    o envio sai com a confirmacao da lista do que falta e a justificativa (issue #925); so' a vencida trava o pacote. O checklist diz qual e' qual
    (`nunca_cadastrada`), e a tela mostra a primeira em atencao e a segunda em critico."""
    cl, c, ids = api
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='federal')")
    c.commit()
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    itens = cl.get(f"/api/contratos/{ids['sinfra']}/checklist-protocolo?natureza=execucao").json()["itens"]
    federal = next(i for i in itens if i["chave"] == "federal")
    assert (federal["situacao"], federal["nunca_cadastrada"]) == ("pendente", True)
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None and any("federal" in p.lower() for p in d["pendencias"])
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d)).status_code == 422       # pede a confirmacao
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"],
                                                             justificativa=JUSTIFICATIVA)).status_code == 200
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 1


def _nada_saiu_nem_foi_gravado(c, ids, pid, tmp_path):
    assert list((tmp_path / "sim").rglob("*.json")) == []          # nada no simulador do e-mail
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM envio_medicoes").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos").fetchone()[0] == 0
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert (p["situacao"], p["envio_id"], p["envio_reservado_em"]) == ("rascunho", None, None)
    assert {r[0] for r in c.execute("SELECT estado FROM medicoes WHERE id IN (?,?)",
                                    (ids["sinfra_exec"], ids["sinfra_reaj"]))} == {"nota_emitida"}


def test_envio_com_anexo_ausente_do_disco_e_recusado_inteiro(api, tmp_path):
    """O envio nao se desfaz: com um anexo fora do disco, nenhum e-mail sai (nem parcial), nada e' gravado e nenhuma
    reserva fica presa. A leitura dos anexos vem antes da reserva; a resposta e' a frase tratada, nao 500. Com o
    arquivo de volta, o mesmo envio sai."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    rel = c.execute("SELECT arquivo FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'",
                    (ids["sinfra_exec"],)).fetchone()[0]
    caminho = arquivos.caminho_seguro(rel)
    guardado = caminho.read_bytes()
    caminho.unlink()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == protocolo.ARQUIVO_AUSENTE
    _nada_saiu_nem_foi_gravado(c, ids, pid, tmp_path)
    r = cl.post("/api/protocolos/envio", json={"protocolo_ids": [pid], **_corpo(d)})       # a outra rota de envio
    assert r.status_code == 409 and r.json()["detail"] == protocolo.ARQUIVO_AUSENTE, r.text
    _nada_saiu_nem_foi_gravado(c, ids, pid, tmp_path)
    caminho.write_bytes(guardado)
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d)).status_code == 200
    assert len(list((tmp_path / "sim" / "enviados").glob("*.json"))) == 1


def test_anexo_que_some_depois_da_reserva_solta_a_reserva_e_nao_envia(api, tmp_path, monkeypatch):
    """O arquivo some entre a previa do envio e a segunda leitura dos anexos, ja' com o protocolo reservado: a
    reserva e' solta antes de qualquer e-mail, nada sai e a resposta e' a mesma frase."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    original, leituras = protocolo._anexos_rotulados, []

    def some_na_segunda_leitura(conn, p, hoje):
        leituras.append(p["id"])
        if len(leituras) > 1:           # a primeira e' a da previa, antes da reserva
            raise FileNotFoundError("arquivo")
        return original(conn, p, hoje)

    monkeypatch.setattr(protocolo, "_anexos_rotulados", some_na_segunda_leitura)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 409 and r.json()["detail"] == protocolo.ARQUIVO_AUSENTE, r.text
    assert len(leituras) == 2
    _nada_saiu_nem_foi_gravado(c, ids, pid, tmp_path)


def test_envio_pelo_simulador_vira_aguardando_pagamento(api, tmp_path):
    cl, c, ids = api
    r = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                  "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]})
    pid = r.json()["protocolo_id"]
    assert _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])[0]["protocolo_id"] == pid
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["etapa"] == "nota" and d["pendencias"] == []         # issue #213: nada falta, nada a confirmar
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 200, r.text
    enviado = json.loads(sorted((tmp_path / "sim" / "enviados").glob("*.json"))[0].read_text(encoding="utf-8"))
    assert "Regularidade mensal - Lotufo - 07-2026.pdf" in [a["nome"] for a in enviado["anexos"]]
    estados = {r[0] for r in c.execute("SELECT estado || '/' || envio_origem FROM medicoes WHERE id IN (?,?)",
                                       (ids["sinfra_exec"], ids["sinfra_reaj"]))}
    assert estados == {"protocolada/sistema"}
    assert not _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    ag = {x["medicao_id"]: x for x in cl.get("/api/notas/aguardando-pagamento").json()}
    x = ag[ids["sinfra_exec"]]
    assert (x["origem"], x["familia"], x["orgao"]) == ("sistema", "sinfra", "SINFRA")
    assert x["enviada_em"] == tempo.para_local(tempo.agora_utc()).date().isoformat()    # data do e-mail, em Cuiaba


def test_envio_feito_por_fora_e_numero_do_siga(api):
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                      "observacao": "Enviado pela Maria do Outlook dela"},
                files={"eml": ("envio.eml", b"From: Maria <maria@exemplo.com.br>\r\n"
                                            b"To: protocolo@orgao-b.exemplo.com.br\r\n"
                                            b"Date: Tue, 15 Sep 2026 10:00:00 -0400\r\n"
                                            b"Subject: CT/361\r\n\r\ncorpo", "message/rfc822")})
    assert r.status_code == 200, r.text
    m = c.execute("SELECT estado, envio_origem, envio_externo_em FROM medicoes WHERE id=?",
                  (ids["mtpar_exec"],)).fetchone()
    assert tuple(m) == ("protocolada", "externo", "2026-09-15")
    assert c.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='evidencia_orgao'",
                     (ids["mtpar_exec"],)).fetchone()[0] == 1
    x = next(a for a in cl.get("/api/notas/aguardando-pagamento").json() if a["medicao_id"] == ids["mtpar_exec"])
    assert (x["origem"], x["enviada_em"], x["sem_numero_orgao"]) == ("externo", "2026-09-15", True)
    assert cl.post(f"/api/notas/{ids['mtpar_exec']}/numero-orgao", json={"numero": "MTPARPRO202601234"}).status_code == 200
    x = next(a for a in cl.get("/api/notas/aguardando-pagamento").json() if a["medicao_id"] == ids["mtpar_exec"])
    assert x["numero_orgao"] == "MTPARPRO202601234" and x["sem_numero_orgao"] is False
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "de novo"})
    assert r.status_code == 422                                         # ja' protocolada


@pytest.mark.parametrize("assinada", [False, True])
def test_a_carta_montada_aqui_e_entregue_por_fora_nao_vira_carta_descartada(api, assinada):
    """O orgao recebeu essa carta: a linha do tempo diz que a nota foi protocolada, e nao que a carta foi jogada fora."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid], "numero_oficio": "360"}).json()["protocolo_id"]
    rel, sha = arquivos.gravar_bytes("protocolos", _pdf("CARTA"), "pdf")
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET situacao='montado', montado_arquivo=?, montado_sha256=? WHERE id=?", (rel, sha, pid))
        if assinada:
            c.execute("UPDATE protocolos SET situacao='assinado', assinado_arquivo=?, assinado_sha256=? WHERE id=?", (rel, sha, pid))
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(mid)], "enviado_em": "2026-09-15",
                                                 "numero_oficio": "360", "observacao": "Entregue no balcão"})
    assert r.status_code == 200, r.text
    assert protocolo.detalhe(c, pid)["situacao"] == "descartado"
    assert [e["texto"] for e in medicoes.edicoes_valor(c, [mid])[mid] if "arta" in e["texto"]] == []


def _oficio_fora(c, mid):
    return [r[0] for r in c.execute("SELECT numero_oficio FROM medicao_protocolos WHERE medicao_id=?", (mid,))]


def test_registro_por_fora_grava_o_oficio_digitado_no_protocolo_da_medicao(api):
    """Issue #231: o nº do ofício do registro por fora vai para o protocolo da medição (normalizado como no envio
    pelo sistema, com a sigla da entidade e o ano do envio), e não mais só no texto da observação."""
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook", "numero_oficio": " 360 "})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_exec"]) == ["CT-360-LT-2026"]
    aud = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert aud["numero_oficio"] == "CT-360-LT-2026" and aud["observacao"] == "Pelo Outlook"


def test_registro_por_fora_sem_oficio_segue_o_de_hoje(api):
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook", "numero_oficio": "  "})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_exec"]) == [None]
    aud = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert "numero_oficio" not in aud


def test_registro_por_fora_usa_o_ano_do_envio_e_o_ano_digitado(api):
    cl, c, ids = api
    _com_termo(c, ids["mtpar"])          # reajuste apostilado: sem termo, o registro pede confirmacao (#278)
    c.execute("UPDATE medicoes SET competencia='2025-11' WHERE id=?", (ids["mtpar_exec"],)); c.commit()
    dados = {"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2025-12-30", "observacao": "Pelo Outlook",
             "numero_oficio": "12"}
    previa = _pendencias_fora(cl, ids["mtpar_exec"], dia="2025-12-30")
    assert previa and not _pendencias_fora(cl, ids["mtpar_exec"])
    r = cl.post("/api/notas/envio-externo", data=dados)
    # #1080: as certidoes se conferem no dia do envio; as do cenario sao de 2026, e em 30/12/2025 nao havia nenhuma
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
    assert [i["mensagem"] for i in previa] == r.json()["detail"]["pendencias"]
    r = cl.post("/api/notas/envio-externo", data={**dados, "confirmadas": r.json()["detail"]["pendencias"]})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_exec"]) == ["CT-012-LT-2025"]
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_reaj"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook", "numero_oficio": "CT/361/LT/2025"})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_reaj"]) == ["CT-361-LT-2025"]


def test_registro_por_fora_usa_a_sigla_como_o_envio_pelo_sistema(api):
    """Como em `iniciar`: contrato sem entidade usa LT; entidade sem sigla (carta propria) vira CARTA-NNN-AAAA."""
    cl, c, ids = api
    c.execute("UPDATE contratos SET entidade_id=NULL WHERE id=?", (ids["mtpar"],)); c.commit()
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook", "numero_oficio": " Ofício 360/2026 "})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_exec"]) == ["CT-360-LT-2026"]
    c.execute("UPDATE entidades SET sigla_oficio=NULL"); c.commit()
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook", "numero_oficio": "48"})
    assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["sinfra_exec"]) == ["CARTA-048-2026"]


def test_registro_por_fora_sem_oficio_usa_o_do_ultimo_envio_e_o_digitado_vence(api):
    cl, c, ids = api
    _com_termo(c, ids["mtpar"])          # reajuste apostilado: sem termo, o registro pede confirmacao (#278)
    for mid, oficio in ((ids["mtpar_exec"], ""), (ids["mtpar_reaj"], "361")):
        pid = notas_envio.iniciar(c, 1, ids["mtpar"], [mid], "300")
        c.execute("UPDATE protocolos SET situacao='enviado' WHERE id=?", (pid,)); c.commit()
        r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(mid)], "enviado_em": "2026-09-15",
                                                     "observacao": "Pelo Outlook", "numero_oficio": oficio})
        assert r.status_code == 200, r.text
    assert _oficio_fora(c, ids["mtpar_exec"]) == ["CT-300-LT-2026"]
    assert _oficio_fora(c, ids["mtpar_reaj"]) == ["CT-361-LT-2026"]


def test_registro_por_fora_recusa_oficio_sem_numero_ou_longo_sem_gravar_nada(api):
    cl, c, ids = api
    c.execute("UPDATE contratos SET entidade_id=NULL WHERE id=?", (ids["mtpar"],)); c.commit()   # sem sigla tambem
    for oficio, trecho in (("por e-mail", "Informe o número do ofício"), ("1" * 41, None)):
        r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                                                     "observacao": "Pelo Outlook", "numero_oficio": oficio})
        assert r.status_code == 422, r.text
        if trecho:
            assert trecho in r.json()["detail"]
    assert _oficio_fora(c, ids["mtpar_exec"]) == []
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 0


EML = (b"From: Engenharia <engenharia@exemplo.com.br>\r\nTo: sinfra@orgao-a.exemplo.com.br\r\n"
       b"Date: Tue, 15 Sep 2026 10:00:00 -0400\r\nSubject: 23 medicao e reajuste\r\n\r\ncorpo")


def test_envio_por_fora_da_medicao_e_do_reajuste_juntos(api):
    """Issue #172: medicao e reajuste no mesmo e-mail viram um registro so': as duas com o mesmo .eml e uma auditoria."""
    cl, c, ids = api
    par = [ids["sinfra_exec"], ids["sinfra_reaj"]]
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(x) for x in par], "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"},
                files={"eml": ("envio.eml", EML, "message/rfc822")})
    assert r.status_code == 200, r.text
    linhas = c.execute("SELECT estado, envio_origem, envio_externo_em FROM medicoes WHERE id IN (?,?)", par).fetchall()
    assert {tuple(x) for x in linhas} == {("protocolada", "externo", "2026-09-15")}
    emls = c.execute("SELECT medicao_id, arquivo FROM medicao_documentos WHERE tipo_doc='evidencia_orgao'").fetchall()
    assert sorted(x[0] for x in emls) == par and len({x[1] for x in emls}) == 1
    aud = c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchall()
    assert len(aud) == 1 and json.loads(aud[0][0])["medicoes"] == par


def test_envio_por_fora_com_a_irma_fora_de_nota_emitida_nao_registra_nenhuma(api):
    cl, c, ids = api
    c.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["sinfra_exec"]), str(ids["sinfra_reaj"])], "enviado_em": "2026-09-15",
                      "observacao": "Pelo Outlook"}, files={"eml": ("envio.eml", EML, "message/rfc822")})
    assert r.status_code == 422 and "não está com a nota emitida" in r.json()["detail"]
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "nota_emitida"
    assert c.execute("SELECT COUNT(*) FROM medicao_documentos WHERE tipo_doc='evidencia_orgao'").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 0


def test_lista_traz_a_irma_em_outro_envio_so_onde_medicao_e_reajuste_vao_juntos(svc):
    """Issue #172: a irma (mesmo numero, outro tipo, nota emitida) fora do envio aparece para o registro por fora."""
    c, ids = svc
    for obra in ("sinfra", "vg", "mtpar"):           # competencias diferentes: a lista nao as junta sozinha
        c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids[f"{obra}_reaj"],))
    c.commit()
    lista = notas_envio.a_enviar(c, HOJE)
    for obra in ("sinfra", "vg"):
        por_medicao = {x["medicao_ids"][0]: x for x in _por_contrato(lista, ids[obra])}
        assert por_medicao[ids[f"{obra}_exec"]]["irmas"] == [
            {"medicao_id": ids[f"{obra}_reaj"], "titulo": "Reajuste da 23ª Medição", "tipo": "reajuste", "divergencias": []}]
        assert por_medicao[ids[f"{obra}_reaj"]]["irmas"] == [
            {"medicao_id": ids[f"{obra}_exec"], "titulo": "23ª Medição", "tipo": "execucao", "divergencias": []}]
    assert all(x["irmas"] == [] for x in _por_contrato(lista, ids["mtpar"]))       # MTPAR tramita separado
    # irma que nao esta' em nota emitida nao e' oferecida
    c.execute("UPDATE medicoes SET estado='espelho_enviado' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["irmas"] == []


def test_reajuste_de_mesmo_numero_de_outra_competencia_com_par_proprio_nao_e_irma(svc):
    """Issue #959: Projeto e Execucao em series de nº proprias. O reajuste nº 23 do projeto de 03/2026 (com o projeto
    nº 23 dele) nao e' irma da execucao nº 23 de 09/2026 com o reajuste dela, nem o contrario."""
    c, ids = svc
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "nota_emitida_em) VALUES (?, 23, 'projeto', '2026-03', 'protocolada', 1000, '2026-04-15')", (ids["sinfra"],))
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "nota_emitida_em) VALUES (?, 23, 'reajuste', '2026-03', 'nota_emitida', 1000, '2026-04-15')",
              (ids["sinfra"],))
    c.commit()
    assert all(x["irmas"] == [] for x in _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"]))

def test_irma_bloqueada_ou_com_envio_montado_nao_e_oferecida(svc):
    """/code-review da PR do #172: o registro por fora nao pode contornar o bloqueio da irma nem descartar o envio
    montado dela; rascunho continua permitindo."""
    c, ids = svc
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_reaj"]])
    irmas = lambda: next(x for x in _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
                         if x["medicao_ids"] == [ids["sinfra_exec"]])["irmas"]
    assert [i["medicao_id"] for i in irmas()] == [ids["sinfra_reaj"]]               # rascunho: oferece
    c.execute("UPDATE protocolos SET situacao='montado' WHERE id=?", (pid,)); c.commit()
    assert irmas() == []
    c.execute("UPDATE protocolos SET situacao='descartado' WHERE id=?", (pid,)); c.commit()
    _validade(c, "federal", "2026-09-10")             # issue #956: a vencida nao bloqueia mais; a irma e' oferecida
    assert [i["medicao_id"] for i in irmas()] == [ids["sinfra_reaj"]]


def test_envio_por_fora_recusa_medicoes_de_contratos_diferentes(api):
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"]), str(ids["vg_exec"])],
                                                 "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
    assert r.status_code == 422 and r.json()["detail"] == "Medição de outro contrato"
    assert c.execute("SELECT COUNT(*) FROM medicoes WHERE estado='protocolada'").fetchone()[0] == 0


def _sem_registro(c, mid):
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=?", (mid,)).fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='evidencia_orgao'",
                     (mid,)).fetchone()[0] == 0


def test_registro_por_fora_que_perde_a_corrida_nao_grava_nada(api, monkeypatch):
    """Revisor da PR #178 (aviso 1): o estado e' conferido de novo dentro da transacao. Aqui outro registro protocola
    o reajuste enquanto o .eml e' conferido; sem a nova conferencia, sairia um segundo protocolo e uma segunda
    auditoria. Gate Sol S2: a recusa tambem nao deixa o .eml gravado."""
    cl, c, ids = api
    conferir, antes = notas_envio._e_email, _evidencias()

    def conferir_e_perder(dados):
        c.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
        return conferir(dados)
    monkeypatch.setattr(notas_envio, "_e_email", conferir_e_perder)
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["sinfra_exec"]), str(ids["sinfra_reaj"])], "enviado_em": "2026-09-15",
                      "observacao": "Pelo Outlook"}, files={"eml": ("envio.eml", EML, "message/rfc822")})
    assert r.status_code == 409 and "não está com a nota emitida (protocolada)" in r.json()["detail"]
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "nota_emitida"
    _sem_registro(c, ids["sinfra_exec"]); _sem_registro(c, ids["sinfra_reaj"])
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 0
    assert _evidencias() == antes


def test_dois_registros_por_fora_simultaneos_da_mesma_irma_um_passa(api, monkeypatch):
    """Regra da casa para envio: dois POST simultaneos = 1x200 e 1x409. Os dois passam da primeira conferencia (a
    barreira segura os dois na conferencia do .eml, antes da transacao); so' um protocola a irma."""
    import threading
    cl, c, ids = api
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    conferir, largada = notas_envio._e_email, threading.Barrier(2)

    def conferir_junto(dados):
        largada.wait(timeout=10)
        return conferir(dados)
    monkeypatch.setattr(notas_envio, "_e_email", conferir_junto)
    pedidos = [{"medicao_ids": [str(ids["sinfra_exec"])], "irma_ids": [str(ids["sinfra_reaj"])]},
               {"medicao_ids": [str(ids["sinfra_reaj"])]}]
    respostas = []

    def dispara(dados):
        respostas.append(cl.post("/api/notas/envio-externo",
                                 data={**dados, "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"},
                                 files={"eml": ("envio.eml", EML, "message/rfc822")}))
    ts = [threading.Thread(target=dispara, args=(p,)) for p in pedidos]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(r.status_code for r in respostas) == [200, 409], [r.text for r in respostas]
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=?",
                     (ids["sinfra_reaj"],)).fetchone()[0] == 1
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 1


def test_registro_por_fora_recusa_protocolo_com_envio_reservado(api):
    """Revisor da PR #178 (aviso 2): o e-mail esta' saindo pelo sistema; descartar o protocolo reservado faria o
    orgao receber duas vezes."""
    cl, c, ids = api
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    pid = notas_envio.iniciar(c, 1, ids["sinfra"], [ids["sinfra_reaj"]])
    c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now'), envio_reservado_por=1 WHERE id=?", (pid,))
    c.commit()
    for dados in ({"medicao_ids": [str(ids["sinfra_exec"])], "irma_ids": [str(ids["sinfra_reaj"])]},
                  {"medicao_ids": [str(ids["sinfra_reaj"])]}):
        r = cl.post("/api/notas/envio-externo", data={**dados, "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
        assert r.status_code == 422 and re.search(f": {CEDO_PARA_REGISTRAR}", r.json()["detail"]), r.text
    assert c.execute("SELECT situacao FROM protocolos WHERE id=?", (pid,)).fetchone()[0] == "rascunho"
    _sem_registro(c, ids["sinfra_exec"])


def test_registro_por_fora_recusa_irma_com_envio_montado_mas_aceita_a_medicao_da_pagina(api):
    """Revisor da PR #178 (aviso 2): o servidor reaplica o criterio da lista para a irma marcada; a medicao da propria
    pagina com envio montado continua podendo ser registrada por fora (como antes)."""
    cl, c, ids = api
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    pid = notas_envio.iniciar(c, 1, ids["sinfra"], [ids["sinfra_reaj"]])
    c.execute("UPDATE protocolos SET situacao='montado' WHERE id=?", (pid,)); c.commit()
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"])],
                                                 "irma_ids": [str(ids["sinfra_reaj"])],
                                                 "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
    assert r.status_code == 422 and "registre-a no envio dela" in r.json()["detail"]
    _sem_registro(c, ids["sinfra_exec"])
    assert c.execute("SELECT situacao FROM protocolos WHERE id=?", (pid,)).fetchone()[0] == "montado"
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_reaj"])],
                                                 "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
    assert r.status_code == 200, r.text


def test_registro_por_fora_recusa_irma_na_mtpar(api):
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["mtpar_exec"])],
                                                 "irma_ids": [str(ids["mtpar_reaj"])],
                                                 "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
    assert r.status_code == 422 and "registre-a no envio dela" in r.json()["detail"]
    _sem_registro(c, ids["mtpar_exec"])


def test_registro_por_fora_so_aceita_varias_medicoes_que_formam_um_envio(api):
    """Gate Sol S1 (PR #178): o cliente nao contorna a conferencia da irma pondo-a entre as medicoes do envio."""
    cl, c, ids = api
    mt = [str(ids["mtpar_exec"]), str(ids["mtpar_reaj"])]
    for dados in ({"medicao_ids": mt},                              # MTPAR tramita separado: nunca um envio so'
                  {"medicao_ids": mt, "irma_ids": [mt[1]]}):        # nas duas listas
        r = cl.post("/api/notas/envio-externo", data={**dados, "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"},
                    files={"eml": ("envio.eml", EML, "message/rfc822")})
        assert r.status_code == 422, r.text
    assert c.execute("SELECT COUNT(*) FROM medicoes WHERE estado='protocolada'").fetchone()[0] == 0
    # SINFRA com o reajuste em envio proprio montado: medicao e reajuste ja' nao sao um envio
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    pid = notas_envio.iniciar(c, 1, ids["sinfra"], [ids["sinfra_reaj"]])
    c.execute("UPDATE protocolos SET situacao='montado' WHERE id=?", (pid,)); c.commit()
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"]), str(ids["sinfra_reaj"])],
                                                 "enviado_em": "2026-09-15", "observacao": "Pelo Outlook"})
    assert r.status_code == 422 and "não vão no mesmo envio" in r.json()["detail"]
    _sem_registro(c, ids["sinfra_exec"]); _sem_registro(c, ids["sinfra_reaj"])
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 0


def test_irma_no_mesmo_envio_nao_e_oferecida_de_novo(svc):
    c, ids = svc
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert len(sinfra["medicao_ids"]) == 2 and sinfra["irmas"] == []


# --- cobranca de certidoes por e-mail --------------------------------------------------------------

def _hora(h, mi=0, dia=HOJE):
    return datetime.datetime(dia.year, dia.month, dia.day, h, mi)


def _enviados(ids):
    return [json.loads(f.read_text(encoding="utf-8")) for f in sorted((ids["sim"] / "enviados").glob("*.json"))]


def test_cobranca_sai_uma_vez_por_dia_util_mesmo_com_varias_rodadas_e_reinicio(svc):
    """Issue #665: no maximo um e-mail por dia util, na primeira rodada a partir das 08h; o controle esta' no banco."""
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    assert cobranca_certidoes.rodada(c, _hora(7, 50)) == []
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == ["Certidões a renovar (1)"]
    for h, mi in ((8, 15), (9, 40), (10, 5), (12, 0), (17, 55), (19, 0)):
        assert cobranca_certidoes.rodada(c, _hora(h, mi)) == []
    outra = db.get_conn()                                       # servidor reiniciado no meio do dia
    try:
        assert cobranca_certidoes.rodada(outra, _hora(14, 0)) == []
    finally:
        outra.close()
    assert len(_enviados(ids)) == 1
    assert cobranca_certidoes.rodada(c, _hora(8, 5, dia=D(2026, 9, 17))) == ["Certidões a renovar (1)"]
    enviados = _enviados(ids)
    assert len(enviados) == 2
    assert all(e["para"] == ["leo.outlook@exemplo.com.br"] and e["copia"] == [] for e in enviados)
    assert all(e["assunto"] == "Certidões a renovar (1)" for e in enviados)


def test_cobranca_nao_sai_em_sabado_domingo_nem_feriado(svc):
    c, ids = svc
    _validade(c, "federal", "2026-09-01")
    for dia in (D(2026, 9, 19), D(2026, 9, 20), D(2026, 9, 7)):          # sabado, domingo, Independencia (segunda)
        for h in (8, 10, 14):
            assert cobranca_certidoes.rodada(c, _hora(h, 5, dia=dia)) == []
    assert _enviados(ids) == []
    assert c.execute("SELECT COUNT(*) FROM cobranca_certidoes_envios").fetchone()[0] == 0
    assert cobranca_certidoes.rodada(c, _hora(8, 5, dia=D(2026, 9, 8))) == ["Certidões a renovar (1)"]   # terca util


def test_cobranca_sem_nada_a_renovar_nao_envia(svc):
    c, ids = svc
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == []
    _validade(c, "municipal", "2026-09-24")      # vence em 8 dias, depois do protocolo previsto: nao e' "renovar agora"
    assert documentos.renovar_agora(c, HOJE) == []
    assert cobranca_certidoes.rodada(c, _hora(10, 5)) == []
    assert _enviados(ids) == []
    assert c.execute("SELECT COUNT(*) FROM cobranca_certidoes_envios").fetchone()[0] == 0


def test_cobranca_lista_so_o_renovar_agora(svc):
    c, ids = svc
    _validade(c, "federal", "2026-09-10")        # vencida
    _validade(c, "fgts", "2026-09-16")           # vence no dia do proximo protocolo previsto (nota esperando: hoje)
    _validade(c, "municipal", "2026-09-24")      # vence depois do protocolo: fora
    c.execute("DELETE FROM certidoes WHERE tipo_id=(SELECT id FROM certidao_tipos WHERE chave='estadual')"); c.commit()
    lista = documentos.renovar_agora(c, HOJE)
    assert sorted(x["chave"] for x in lista) == ["estadual", "federal", "fgts"]
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == ["Certidões a renovar (3)"]
    enviado, = _enviados(ids)
    assert enviado["assunto"] == "Certidões a renovar (3)"
    corpo = enviado["corpo"]
    assert corpo.count("<p>- ") == 3
    for x in lista:
        assert f"<p>- {x['entidade']} — {x['tipo']} — " in corpo
    assert ("Lotufo — CND Federal (RFB/PGFN) — vencida em 10/09/2026 — próximo protocolo previsto para 16/09/2026 "
            "— emitir em: https://") in corpo
    assert "— vence em 16/09/2026 — próximo protocolo previsto para 16/09/2026" in corpo
    assert "— nunca anexada — próximo protocolo previsto para 16/09/2026" in corpo
    assert documentos.tipo_por_chave(c, "municipal")["nome"] not in corpo and "24/09/2026" not in corpo


def test_cobranca_que_nao_saiu_tenta_de_novo_no_mesmo_dia(svc, monkeypatch):
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    monkeypatch.delenv("DASH_GRAPH_SIMULADOR")                  # sem conta conectada: com certeza nao saiu
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == []
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(ids["sim"]))
    assert cobranca_certidoes.rodada(c, _hora(8, 15)) == ["Certidões a renovar (1)"]
    assert len(_enviados(ids)) == 1


def test_cobranca_com_envio_incerto_nao_repete_no_dia(svc, monkeypatch):
    """O e-mail pode ter saido sem registro: a reserva do dia fica e nenhuma rodada manda outro."""
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    original = correio.enviar_e_registrar

    def incerto(conn, usuario, tipo, para, copia, assunto, *a, **k):
        raise correio.EnvioIncerto(None, assunto, para)
    monkeypatch.setattr(correio, "enviar_e_registrar", incerto)
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == []
    monkeypatch.setattr(correio, "enviar_e_registrar", original)
    assert cobranca_certidoes.rodada(c, _hora(8, 15)) == []
    assert _enviados(ids) == []
    # quem administra fica sabendo pelos tres lugares, com o que conferir; a lista que sai no dia util seguinte encerra
    c.execute("UPDATE cobranca_certidoes_envios SET enviado_em='2026-09-16 12:05:00'"); c.commit()
    quando = datetime.datetime(2026, 9, 16, 14, 0, tzinfo=datetime.timezone.utc)
    monkeypatch.setattr(tempo, "agora_utc", lambda: quando)
    nome = c.execute("SELECT nome FROM usuarios WHERE id=?", (cobranca_certidoes.remetente(c)["id"],)).fetchone()[0]
    item, = sino._cobrancas_nao_enviadas(c, quando)
    assert (item["titulo"], item["objeto"]) == ("Cobrança de certidões: pode não ter saído", f"Confira os Enviados de {nome}")
    cartao = monitoramento._emails(c, quando)
    assert (cartao["nivel"], cartao["linhas"][0]["selo"]) == ("atencao", "Não confirmada")
    linha, = [e for e in registro_envios.listar(c)["envios"] if e.get("falha")]
    assert (linha["tipo"], linha["quando"], linha["conta"], linha["falha"]["incerta"]) == (
        "certidao", "2026-09-16T12:05:00+00:00", nome, True)
    assert linha["falha"]["texto"] == (f"O serviço de e-mail não confirmou o envio: confira os Enviados de {nome}. A lista sai "
                                       "de novo no próximo dia útil.")
    assert cobranca_certidoes.rodada(c, _hora(8, 5, dia=D(2026, 9, 17))) == ["Certidões a renovar (1)"]
    assert sino._cobrancas_nao_enviadas(c, quando) == [] and monitoramento._emails(c, quando)["nivel"] == "ok"
    assert not any(e.get("falha") for e in registro_envios.listar(c)["envios"])


def test_duas_rodadas_ao_mesmo_tempo_mandam_um_email_so(svc):
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    largada, saidas = threading.Barrier(2), []

    def uma():
        conn = db.get_conn()
        try:
            largada.wait(timeout=10)
            saidas.append(cobranca_certidoes.rodada(conn, _hora(8, 5)))
        finally:
            conn.close()
    fios = [threading.Thread(target=uma) for _ in range(2)]
    for f in fios:
        f.start()
    for f in fios:
        f.join(timeout=30)
    assert sorted(saidas) == [[], ["Certidões a renovar (1)"]]
    assert len(_enviados(ids)) == 1


def test_cobranca_sem_conta_conectada_so_registra_no_log(svc, monkeypatch):
    c, ids = svc
    monkeypatch.delenv("DASH_GRAPH_SIMULADOR")
    _validade(c, "federal", "2026-09-10")
    assert cobranca_certidoes.rodada(c, _hora(10)) == []
    assert c.execute("SELECT COUNT(*) FROM cobranca_certidoes_envios").fetchone()[0] == 0


def test_cobranca_sem_quem_envie_fica_registrada_como_nao_enviada(svc):
    """A pessoa que enviava foi desativada: ninguem ve o job parar, e a falha fica aberta para o sino e Envios. Com ela de
    volta, a lista do dia sai e a falha fecha."""
    from app import falhas_envio
    c, ids = svc
    _validade(c, "federal", "2026-09-10")
    c.execute("UPDATE usuarios SET ativo=0 WHERE id=?", (cobranca_certidoes.remetente(c)["id"],)); c.commit()
    assert cobranca_certidoes.rodada(c, _hora(8, 5)) == cobranca_certidoes.rodada(c, _hora(8, 15)) == []
    falha, = falhas_envio.abertas(c, falhas_envio.COBRANCA)
    assert (falha["usuario_id"], falha["tentativas"], falha["assunto"]) == (None, 2, "Certidões a renovar (1)")
    linha, = [e for e in registro_envios.listar(c)["envios"] if e.get("falha")]
    assert linha["falha"]["texto"] == ("Ninguém com conta ativa envia este e-mail: reative a conta de quem enviava ou troque "
                                       "quem envia no cadastro.")
    c.execute("UPDATE usuarios SET ativo=1"); c.commit()
    assert cobranca_certidoes.rodada(c, _hora(8, 25)) == ["Certidões a renovar (1)"]
    assert falhas_envio.abertas(c, falhas_envio.COBRANCA) == []


def test_cobranca_sem_destinatario_no_cadastro_nao_envia(svc):
    """Issue #110: destinatario e login de quem envia vem do geral.yaml; sem eles, nada sai e nada e' registrado."""
    c, ids = svc
    c.execute("DELETE FROM cadastro_geral WHERE chave='cobranca_certidoes'"); c.commit()
    _validade(c, "federal", "2026-09-10")
    assert cobranca_certidoes.rodada(c, _hora(10)) == []
    assert not (ids["sim"] / "enviados").exists() or not list((ids["sim"] / "enviados").glob("*.json"))
    assert c.execute("SELECT COUNT(*) FROM cobranca_certidoes_envios").fetchone()[0] == 0


# --- testes de quebra 10/10/2026: A-17 (Cco descartado) e A-18 (reajuste irmao fora do e-mail) ------

PAGINA_DE_ANTES = ("Esta página foi aberta antes da atualização do sistema. Nada foi enviado nem gravado: copie o que "
                   "escreveu, recarregue a página (F5) e repita.")


def _corpo(d, **extra):
    # issue #100: o envio da nota leva sempre os anexos que a previa mostrou; issue #956: e a escolha das certidoes
    vistos = [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in d["previa"]["anexos"]]
    return {**{k: d["previa"][k] for k in ("para", "copia", "assunto", "corpo")}, "anexos": vistos,
            "certidoes": d["certidoes"], "links": [x["id"] for x in d["previa"]["links"]],
            "sugeridos": {k: d["previa"][k] for k in ("para", "copia")}, **extra}


def test_pagina_aberta_antes_da_atualizacao_manda_recarregar(api, tmp_path):
    """A pagina de antes manda so' nome e tamanho dos anexos: a recusa diz o que fazer, e nao o nome dos campos. A de hoje
    (`X-Dash-Tela`) continua lendo o campo que falta."""
    cl, _, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    corpo = _corpo(d, anexos=[{k: a[k] for k in ("nome", "tamanho")} for a in d["previa"]["anexos"]])
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and r.json()["detail"] == PAGINA_DE_ANTES
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo, headers={"X-Dash-Tela": "2"})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"][-1] == "sha256"
    # campo preenchido errado nao e' a pagina velha
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, assunto=""))
    assert r.status_code == 422 and [e["loc"][-1] for e in r.json()["detail"]] == ["assunto"]
    assert not list((tmp_path / "sim").glob("enviados/*.json"))


def test_cco_do_envio_da_nota_chega_ao_email_e_ao_registro(api, tmp_path):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, cco=["oculto@exemplo.com"]))
    assert r.status_code == 200, r.text
    enviado = json.loads(sorted((tmp_path / "sim" / "enviados").glob("*.json"))[0].read_text(encoding="utf-8"))
    assert enviado["cco"] == ["oculto@exemplo.com"]
    gravado = c.execute("SELECT cco FROM envios WHERE id=?", (r.json()["envio_id"],)).fetchone()[0]
    assert json.loads(gravado) == ["oculto@exemplo.com"]


IRMA = "Reajuste da 23ª Medição (mesma competência) está com nota emitida e não vai neste e-mail"


def test_sinfra_medicao_sem_o_reajuste_irmao_vira_pendencia(svc):
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    pend = notas_envio.detalhe_envio(c, pid, hoje=HOJE)["pendencias"]
    assert [p for p in pend if p.startswith(IRMA)] == [
        IRMA + ": junte as duas notas neste e-mail ou envie sem ela"]
    assert "irma_fora" in [p["codigo"] for p in protocolo.previa_envio(c, [pid], hoje=HOJE)["pendencias"]]
    # VG tambem junta (D9); a MTPAR nao junta: cada nota no seu e-mail, sem pendencia
    p_vg = notas_envio.iniciar(c, ids["uid"], ids["vg"], [ids["vg_exec"]], "254")
    assert "irma_fora" in [p["codigo"] for p in protocolo.previa_envio(c, [p_vg], hoje=HOJE)["pendencias"]]
    p_mt = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    assert "irma_fora" not in [p["codigo"] for p in protocolo.previa_envio(c, [p_mt], hoje=HOJE)["pendencias"]]


def test_reajuste_irmao_em_outro_envio_separado_tambem_cobra(svc):
    """Gate Sol S1 (10/10/2026): dois rascunhos separados nao podem anular o A-18."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    p_reaj = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_reaj"]])
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["pendencias"] == [
        "Reajuste da 23ª Medição (mesma competência) está em outro envio separado: na SINFRA e na Pref. VG medição "
        "e reajuste vão no mesmo e-mail — junte as duas notas neste e-mail (o outro rascunho é "
        "descartado) ou envie sem ela"]
    assert [p.split(" (")[0] for p in notas_envio.detalhe_envio(c, p_reaj, hoje=HOJE)["pendencias"]] == ["23ª Medição"]
    # os dois protocolos no MESMO e-mail: a irma vai junto, nao ha' o que cobrar
    assert "irma_fora" not in [p["codigo"] for p in protocolo.previa_envio(c, [pid, p_reaj], hoje=HOJE)["pendencias"]]


def test_protocolo_ja_enviado_nao_lista_mais_a_irma_fora(svc):
    """Backlog 10/10/2026 (issue #6): depois do envio a pendencia so' informava; rascunho continua cobrando."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    cods = lambda: [p["codigo"] for p in protocolo.detalhe(c, pid, hoje=HOJE)["pendencias"]]
    assert "irma_fora" in cods()                                          # rascunho: como hoje
    pv = protocolo.previa_envio(c, [pid], hoje=HOJE)
    protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                     confirmadas=[x["mensagem"] for x in pv["pendencias"]], justificativa=JUSTIFICATIVA)
    assert protocolo.detalhe(c, pid, hoje=HOJE)["situacao"] == "enviado"
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_reaj"],)).fetchone()[0] == "nota_emitida"
    assert "irma_fora" not in cods()


def test_projeto_e_reajuste_do_mesmo_numero_nao_sao_irmas(svc):
    """Gate Sol S2 (10/10/2026): o par e' execucao x reajuste; projeto e' outra serie."""
    c, ids = svc
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "nota_emitida_em) VALUES (?, 23, 'projeto', '2026-09', 'nota_emitida', 1000000, '2026-09-15')",
              (ids["sinfra"],))
    c.commit()
    proj = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    p_proj = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [proj])
    assert "irma_fora" not in [p["codigo"] for p in protocolo.previa_envio(c, [p_proj], hoje=HOJE)["pendencias"]]
    p_reaj = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_reaj"]])
    irmas = [p["mensagem"] for p in protocolo.previa_envio(c, [p_reaj], hoje=HOJE)["pendencias"]
             if p["codigo"] == "irma_fora"]
    assert [m.split(" (")[0] for m in irmas] == ["23ª Medição"]                  # so' a execucao, nao o projeto


JUSTIFICATIVA = "A regularidade de novembro chega amanhã; o fiscal pediu a nota hoje"


def _confirmacoes(c) -> list[tuple]:
    return [(r[0], json.loads(r[1])["pendencias"]) for r in c.execute(
        "SELECT usuario_id, depois FROM audit_log WHERE acao='protocolo.envio_confirmado' ORDER BY id")]


def test_envio_com_documento_faltando_sem_confirmacao_e_recusado(api):
    """Issue #213: falta documento nao bloqueia, mas sem a confirmacao do aviso nada sai e nada e' gravado."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None and any(p.startswith(IRMA) for p in d["pendencias"])
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS" and det["pendencias"] == d["pendencias"]
    assert det["mensagem"].startswith("ATENÇÃO: falta documento neste envio")
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0 and _confirmacoes(c) == []
    assert c.execute("SELECT envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_envio_confirmado_sai_e_grava_quem_quando_e_a_lista(api, monkeypatch):
    """Issue #213: o envio com o que falta manda a lista; a confirmacao (quem, quando, o que faltava) e' gravada na
    transacao da reserva, ANTES do e-mail. Issue #925: com a justificativa escrita, gravada junto."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    original, vistas = correio.enviar_e_registrar, []

    def espia(*a, **k):               # na hora do e-mail, outra conexao ja' le a confirmacao gravada
        outra = db.get_conn()
        try:
            vistas.extend(_confirmacoes(outra))
        finally:
            outra.close()
        return original(*a, **k)
    monkeypatch.setattr(correio, "enviar_e_registrar", espia)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=list(reversed(d["pendencias"])),
                                                              justificativa=f"  {JUSTIFICATIVA}  "))
    assert r.status_code == 200, r.text
    uid = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    assert vistas == [(uid, d["pendencias"])] and _confirmacoes(c) == vistas
    em, gravado = c.execute("SELECT criado_em, depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()
    assert em and json.loads(gravado)["justificativa"] == JUSTIFICATIVA
    p = c.execute("SELECT situacao, justificativa FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert p["situacao"] == "enviado"
    assert p["justificativa"] == f"{JUSTIFICATIVA}; {protocolo.CONFIRMADO_COM_FALTA}{d['pendencias'][0]}"
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0])
    assert depois["confirmadas"] == d["pendencias"]


def test_envio_sem_nada_faltando_nao_grava_confirmacao(api):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"] == []
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d)).status_code == 200
    assert _confirmacoes(c) == []
    assert c.execute("SELECT justificativa FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_lista_diferente_da_confirmada_e_recusada(api):
    """Issue #213: a lista mudou entre o aviso e o envio (outro item faltando, ou um a menos): pede nova confirmacao."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    for lista in ([*d["pendencias"], "Falta a certidão federal"], ["Outra coisa"]):
        r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=lista))
        det = r.json()["detail"]
        assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
        assert "mudou" in det["mensagem"] and det["pendencias"] == d["pendencias"]
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0 and _confirmacoes(c) == []


def test_confirmacao_antiga_sem_nada_faltando_agora_envia(api):
    """Code-review da PR: confirmou o que faltava e, antes do clique, tudo foi resolvido; nao ha' o que confirmar."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"] == []
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=["Falta a certidão federal"]))
    assert r.status_code == 200, r.text
    assert _confirmacoes(c) == []


def test_auditoria_e_ressalva_usam_a_lista_lida_sob_o_lock(api, monkeypatch):
    """Revisor adversarial da PR #227: confirmou o que faltava e tudo se resolveu ate' a reserva; a lista que vale e' a
    lida sob o lock (vazia): nada de confirmacao gravada nem ressalva com o que ja' nao faltava."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    original, chamadas = protocolo._pendencias_envio, []

    def resolve_na_segunda(*a, **k):
        chamadas.append(1)
        return original(*a, **k) if len(chamadas) == 1 else []
    monkeypatch.setattr(protocolo, "_pendencias_envio", resolve_na_segunda)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"], justificativa=JUSTIFICATIVA))
    assert r.status_code == 200, r.text
    assert _confirmacoes(c) == []
    # a justificativa escrita fica; a ressalva do que faltava, nao
    assert c.execute("SELECT justificativa FROM protocolos WHERE id=?", (pid,)).fetchone()[0] == JUSTIFICATIVA


def test_envio_com_o_que_falta_sai_com_a_confirmacao_sem_motivo(api):
    """Issue #956 (regra geral da issue #950: nenhum envio pede motivo; substitui a justificativa da #925): com
    documento faltando, a confirmacao da lista basta; a auditoria grava a lista sozinha, sem justificativa."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    uid = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    assert _confirmacoes(c) == [(uid, d["pendencias"])]
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert "justificativa" not in conf


def test_rota_de_protocolos_tambem_envia_a_nota_so_com_a_confirmacao(api):
    """Issue #956: a regra e' do protocolo da nota, nao da rota. POST /api/protocolos/envio com o protocolo da nota e a
    lista confirmada, sem justificativa, envia; a justificativa que vier fica gravada como antes."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"]
    r = cl.post("/api/protocolos/envio", json={**_corpo(d), "protocolo_ids": [pid]})
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
    r = cl.post("/api/protocolos/envio", json={**_corpo(d, confirmadas=d["pendencias"], justificativa=JUSTIFICATIVA),
                                               "protocolo_ids": [pid]})
    assert r.status_code == 200, r.text
    assert json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])[
        "justificativa"] == JUSTIFICATIVA


def test_abertura_automatica_nao_recompoe_o_envio_juntado_noutra_aba(api):
    """Segunda revisao da #925: a aba B leu a lista antes de a aba A juntar medicao e reajuste; a abertura automatica
    de B (`manter`) devolve o protocolo de A, sem descarta-lo; o "Juntar neste e-mail" (sem `manter`) recompoe."""
    cl, c, ids = api
    juntos = [ids["sinfra_exec"], ids["sinfra_reaj"]]
    pa = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": juntos}).json()["protocolo_id"]
    pb = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [ids["sinfra_exec"]],
                                                   "manter": True}).json()["protocolo_id"]
    assert pb == pa
    assert c.execute("SELECT situacao FROM protocolos WHERE id=?", (pa,)).fetchone()[0] == "rascunho"
    outro = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                      "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    assert outro != pa and c.execute("SELECT situacao FROM protocolos WHERE id=?", (pa,)).fetchone()[0] == "descartado"


def test_justificativa_sem_nada_faltando_continua_opcional(api):
    """Issue #925: so' o que falta pede a justificativa; o envio completo sai sem ela, e nada e' confirmado."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"] == []
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, justificativa="ok")).status_code == 200
    assert _confirmacoes(c) == []


def test_lista_que_muda_pede_a_confirmacao_antes_da_justificativa(api):
    """Issue #925: a lista confirmada que nao e' a de agora volta com a lista nova (422 CONFIRMAR_PENDENCIAS), mesmo
    sem a justificativa: a tela mostra o que falta agora e so' entao pede o texto."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=["Outra coisa"]))
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS" and det["pendencias"] == d["pendencias"]


def test_dois_envios_simultaneos_com_o_que_falta_e_a_vencida_um_sai(api, monkeypatch):
    """Rule envio.md: toda mudanca no envio sai com o teste de concorrencia. Dois envios com o que falta e a certidao
    vencida, confirmados sem motivo (issue #956), ao mesmo tempo: um 200 e um 409; um e-mail so', uma confirmacao so'."""
    cl, c, ids = api
    _validade(c, "federal", "2026-09-10")
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["pendencias"]
    original, largada, respostas = correio.enviar_e_registrar, threading.Barrier(2), []
    dentro = threading.Event()

    def lento(*a, **k):                   # o primeiro segura a reserva enquanto o segundo tenta
        dentro.set()
        largada.wait(timeout=10)
        return original(*a, **k)
    monkeypatch.setattr(correio, "enviar_e_registrar", lento)
    assert len(d["vencidas"]) == 1
    corpo = _corpo(d, confirmadas=d["pendencias"])

    def primeiro():
        respostas.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo).status_code)

    def segundo():
        dentro.wait(timeout=10)
        try:
            respostas.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo).status_code)
        finally:
            largada.wait(timeout=10)
    fios = [threading.Thread(target=primeiro), threading.Thread(target=segundo)]
    for f in fios:
        f.start()
    for f in fios:
        f.join(timeout=60)
    assert sorted(respostas) == [200, 409]
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 1 and len(_confirmacoes(c)) == 1


def _pronto_na_sinfra(cl, ids):
    """O envio da nota da medicao e do reajuste, no mesmo e-mail."""
    pid = cl.post("/api/notas/envio/iniciar", json={
        "contrato_id": ids["sinfra"], "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    return pid, _corpo(d, confirmadas=d["pendencias"])


@pytest.mark.parametrize("metade", ["sinfra_exec", "sinfra_reaj"])
def test_medicao_com_o_email_da_nota_saindo_nao_se_cancela(api, monkeypatch, metade):
    """Dois pedidos ao mesmo tempo: o envio da nota sai e o cancelamento de qualquer metade que vai nele e' recusado,
    dizendo quem envia. Terminado o envio, a pessoa decide de novo."""
    cl, c, ids = api
    pid, corpo = _pronto_na_sinfra(cl, ids)
    original, saindo, seguir, envio = correio.enviar_e_registrar, threading.Event(), threading.Event(), []

    def lento(*a, **k):
        saindo.set()
        assert seguir.wait(timeout=20)
        return original(*a, **k)
    monkeypatch.setattr(correio, "enviar_e_registrar", lento)
    fio = threading.Thread(target=lambda: envio.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)))
    fio.start()
    try:
        assert saindo.wait(timeout=20)
        r = cl.post(f"/api/medicoes/{ids[metade]}/estado", json={"estado": "cancelada"})
    finally:
        seguir.set()
        fio.join(timeout=60)
    assert envio[0].status_code == 200, envio[0].text
    assert r.status_code == 422 and "O e-mail com a nota desta medição está saindo" in r.json()["detail"], r.text
    assert "aguarde o envio terminar" in r.json()["detail"]
    assert {x[0] for x in c.execute("SELECT estado FROM medicoes WHERE id IN (?,?)",
                                    (ids["sinfra_exec"], ids["sinfra_reaj"]))} == {"protocolada"}
    assert cl.post(f"/api/medicoes/{ids['sinfra_exec']}/estado", json={"estado": "cancelada"}).status_code == 200


def test_medicao_cancelada_entre_a_leitura_e_a_reserva_nao_leva_a_nota_ao_orgao(api, monkeypatch):
    cl, c, ids = api
    pid, corpo = _pronto_na_sinfra(cl, ids)
    recusar, cancelou = notas_envio.recusar_se_espera, []

    def no_lock(conn, m):       # a primeira leitura sob o lock: a outra pessoa cancelou depois da conferencia da tela
        if not cancelou:
            cancelou.append(True)
            conn.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (ids["sinfra_exec"],))
        return recusar(conn, m)
    monkeypatch.setattr(notas_envio, "recusar_se_espera", no_lock)
    monkeypatch.setattr(protocolo, "_conferir_confirmacao", lambda *a: None)     # a lista do que falta nao e' o assunto
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and "está cancelada" in r.json()["detail"], r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def _links(cl, monkeypatch, pid, *nomes):
    monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", "exemplo.sharepoint.com")
    for nome in nomes:
        r = cl.post(f"/api/protocolos/{pid}/links", json={"nome": nome, "url": _url(nome)})
        assert r.status_code == 200, r.text


def _url(nome):
    return f"https://exemplo.sharepoint.com/f/{nome.lower()}?e=1&x=2"


def _enviado(tmp_path):
    arquivo, = (tmp_path / "sim" / "enviados").glob("*.json")
    return json.loads(arquivo.read_text(encoding="utf-8"))["corpo"]


@pytest.mark.parametrize("corpo,antes", [
    ("Prezados,\n\nSegue a nota.\n\nAtenciosamente,", "<p>Atenciosamente"),
    ("<div>Prezados,</div><div><br></div><div>Segue a <b>nota</b>.</div><div><br></div><div>Atenciosamente,</div>", "<br>Atenciosamente"),
    ("Segue a nota.", None)])
def test_o_link_apagado_do_texto_vai_no_email_mesmo_assim(api, tmp_path, monkeypatch, corpo, antes):
    """O link so' chega ao orgao pelo texto: quem escreve por cima do texto montado o apagava, e a tela dizia que ia."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    _links(cl, monkeypatch, pid, "Diario", "Fotos")
    d = cl.get(f"/api/notas/envio/{pid}").json()
    fica = corpo.replace("Segue a", f"Fotos: {_url('Fotos').replace('&', '&amp;') if '<' in corpo else _url('Fotos')} e a")
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, corpo=fica, confirmadas=d["pendencias"],
                                                              links=[x["id"] for x in d["previa"]["links"]]))
    assert r.status_code == 200, r.text
    saiu = _enviado(tmp_path)
    for nome in ("Diario", "Fotos"):                # o que ficou no texto nao se repete
        assert saiu.count(f'<a href="{_url(nome).replace("&", "&amp;")}">') == 1
    assert saiu.count("Arquivos por link (OneDrive):") == 1
    if antes:
        assert saiu.index("Arquivos por link") < saiu.index(antes)
    # o texto que saiu fica guardado com o registro do envio
    guardado = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='correio.envio'").fetchone()[0])
    assert guardado["reserva"]["marca"]["corpo"] in saiu


def test_fiscal_trocado_com_o_email_da_nota_aberto_pede_nova_conferencia(api, tmp_path):
    """O e-mail aberto as 9h nao vai as 10h para o fiscal que o cadastro trocou no meio: a pessoa ve o novo e envia."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    aberto = cl.get(f"/api/notas/envio/{pid}").json()
    velho, novo = "fiscal@exemplo.gov.br", "fiscal.nova@exemplo.gov.br"
    assert velho in aberto["previa"]["para"]
    c.execute("UPDATE contrato_fiscais SET email=? WHERE contrato_id=?", (novo, ids["sinfra"])); c.commit()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(aberto, confirmadas=aberto["pendencias"]))
    assert r.status_code == 422 and r.json()["detail"] == {"codigo": "ANEXOS_MUDARAM", "mensagem": (
        f"Quem recebe este e-mail mudou depois que ele foi aberto (entrou: {novo}; saiu: {velho}): confira o Para e o Cc e "
        "envie novamente")}
    assert not (tmp_path / "sim" / "enviados").exists()
    # quem ja' tinha posto a fiscal nova no lugar do antigo segue; e o que a pessoa editou nao conta como mudanca
    para = [x for x in aberto["previa"]["para"] if x != velho] + [novo, "colega@exemplo.com.br"]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(aberto, para=para, confirmadas=aberto["pendencias"]))
    assert r.status_code == 200, r.text


def test_o_link_trocado_por_um_colega_recusa_o_email_aberto_antes(api, tmp_path, monkeypatch):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    _links(cl, monkeypatch, pid, "Errado")
    aberto = cl.get(f"/api/notas/envio/{pid}").json()
    velho = [x["id"] for x in aberto["previa"]["links"]]
    assert cl.post(f"/api/protocolos/{pid}/links/{velho[0]}/remover").status_code == 200
    _links(cl, monkeypatch, pid, "Certo")
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(aberto, confirmadas=aberto["pendencias"], links=velho))
    assert r.status_code == 422 and r.json()["detail"] == {"codigo": "ANEXOS_MUDARAM", "mensagem": protocolo.LINKS_MUDARAM}
    assert not (tmp_path / "sim" / "enviados").exists()
    d = cl.get(f"/api/notas/envio/{pid}").json()

    # trocado de novo entre a conferencia e a reserva: tambem nao sai, e a reserva se solta
    original = protocolo.envio_reserva.reservar

    def troca(conn, *a, **k):
        original(conn, *a, **k)
        conn.execute("UPDATE protocolo_links SET removido_em=datetime('now') WHERE protocolo_id=?", (pid,))
    monkeypatch.setattr(protocolo.envio_reserva, "reservar", troca)
    corpo = _corpo(d, confirmadas=d["pendencias"], links=[x["id"] for x in d["previa"]["links"]])
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM", r.text
    assert not (tmp_path / "sim" / "enviados").exists()
    assert c.execute("SELECT envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None


def test_duas_aberturas_simultaneas_do_envio_criam_um_protocolo(api, monkeypatch):
    """Issue #925: o passo Envio da nota abre o envio sozinho; duas abas ao mesmo tempo recebem o mesmo protocolo."""
    cl, c, ids = api
    original, largada, respostas = protocolo.criar, threading.Barrier(2), []

    def devagar(*a, **k):
        r = original(*a, **k)
        try:
            largada.wait(timeout=2)       # o segundo chega enquanto o primeiro ainda nao gravou
        except threading.BrokenBarrierError:
            pass
        return r
    monkeypatch.setattr(protocolo, "criar", devagar)

    def abre():
        r = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [ids["sinfra_exec"]]})
        respostas.append(r.json()["protocolo_id"])
    fios = [threading.Thread(target=abre) for _ in range(2)]
    for f in fios:
        f.start()
    for f in fios:
        f.join(timeout=60)
    assert len(respostas) == 2 and respostas[0] == respostas[1]
    assert c.execute("SELECT COUNT(*) FROM protocolos WHERE situacao <> 'descartado'").fetchone()[0] == 1


def test_recusa_traz_o_codigo_de_cada_item_e_limita_o_tamanho(api):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    det = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d)).json()["detail"]
    assert [x["mensagem"] for x in det["itens"]] == det["pendencias"] and "irma_fora" in [x["codigo"] for x in det["itens"]]
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=["x" * 2001])).status_code == 422
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_lista_que_muda_ate_a_reserva_e_recusada_sob_o_lock(api, monkeypatch):
    """Issue #213: a conferencia se repete sob o lock da reserva; o que mudou depois da primeira leitura recusa sem
    reservar nem gravar a confirmacao."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    original, chamadas = protocolo._pendencias_envio, []

    def muda_na_segunda(*a, **k):
        chamadas.append(1)
        out = original(*a, **k)
        return out if len(chamadas) == 1 else [*out, {"protocolo_id": pid, "codigo": "certidao",
                                                      "mensagem": "Lotufo: CND Federal sem validade hoje"}]
    monkeypatch.setattr(protocolo, "_pendencias_envio", muda_na_segunda)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"], justificativa=JUSTIFICATIVA))
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS" and len(chamadas) == 2
    assert "Lotufo: CND Federal sem validade hoje" in det["pendencias"]
    assert c.execute("SELECT envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()[0] is None
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0 and _confirmacoes(c) == []


def test_bloqueio_continua_recusando_mesmo_com_confirmacao(api, monkeypatch):
    """Issue #213: bloqueio (FRC recusada, pacote a montar de novo) nao vira aviso: confirmar nao o contorna. A
    certidao vencida deixou de bloquear (issue #956)."""
    cl, c, ids = api
    monkeypatch.setattr(protocolo, "frc_recusadas", lambda conn, p: ["23ª Medição: FRC assinada não é a da FRC vigente"])
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 409, r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0 and _confirmacoes(c) == []


# --- issue #230: o registro por fora tambem pede a confirmacao do que falta ---------------------------

def _sem_nota(c, mid):
    """A medicao fica sem a nota fiscal anexada: o item "Notas fiscais" do envio vira "falta"."""
    c.execute("DELETE FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'", (mid,))
    c.commit()


def _fora(cl, mid, confirmadas=None, observacao="Pelo Outlook, ao fiscal do contrato", eml=None, **extra):
    """`extra`: os outros campos do formulario (justificativa, numero_oficio, numero_processo); None nao vai."""
    data = {"medicao_ids": [str(mid)], "enviado_em": "2026-09-15", "observacao": observacao,
            **{k: v for k, v in extra.items() if v is not None}}
    if observacao is None:
        del data["observacao"]
    if confirmadas is not None:
        data["confirmadas"] = confirmadas
    return cl.post("/api/notas/envio-externo", data=data,
                   files={"eml": ("envio.eml", eml, "message/rfc822")} if eml else None)


def _confirmacoes_fora(c) -> list[tuple]:
    return [(r[0], int(r[1]), json.loads(r[2])["pendencias"]) for r in c.execute(
        "SELECT usuario_id, entidade_id, depois FROM audit_log WHERE acao='protocolo.envio_confirmado' "
        "AND entidade='medicao' ORDER BY id")]


def test_registro_por_fora_com_documento_faltando_sem_confirmacao_e_recusado(api):
    """Issue #230: falta a nota e a certidao venceu; sem a confirmacao do aviso nada e' registrado nem gravado."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    _validade(c, "federal", "2026-09-10")
    antes = _evidencias()
    r = _fora(cl, mid, eml=EML)
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
    assert det["mensagem"].startswith("ATENÇÃO: falta documento neste envio")
    assert det["mensagem"].endswith("Confirme para continuar com o registro do envio")
    assert len(det["pendencias"]) == 2
    assert any(p.startswith("Notas fiscais (0)") for p in det["pendencias"])
    assert any("federal vencida em 10/09" in p for p in det["pendencias"])
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0] == "nota_emitida"
    _sem_registro(c, mid)
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao IN ('notas.envio_externo', "
                     "'protocolo.envio_confirmado')").fetchone()[0] == 0
    assert _evidencias() == antes


def test_registro_por_fora_confirmado_grava_a_lista_e_junta_observacao_e_lista(api, monkeypatch):
    """Issue #230: "Continuar com o registro" manda a lista (em qualquer ordem); a confirmacao vai na auditoria
    (`protocolo.envio_confirmado`) e a ressalva e' "<observacao>; <lista>". Registro por fora nao trava a certidao
    vencida: ela entra na lista, sem motivo pedido, e a auditoria a grava a parte (issue #956)."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    _validade(c, "federal", "2026-09-10")
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    original, recebidas = medicoes.registrar_protocolo, []

    def espia(*a, **k):
        recebidas.append(k.get("justificativa"))
        return original(*a, **k)
    monkeypatch.setattr(medicoes, "registrar_protocolo", espia)
    r = _fora(cl, mid, confirmadas=list(reversed(lista)))
    assert r.status_code == 200, r.text
    assert c.execute("SELECT estado, envio_externo_obs FROM medicoes WHERE id=?", (mid,)).fetchone()[:] == \
        ("protocolada", "Pelo Outlook, ao fiscal do contrato")
    uid = c.execute("SELECT id FROM usuarios WHERE email='admin@lotufo.com'").fetchone()[0]
    assert _confirmacoes_fora(c) == [(uid, mid, lista)]
    assert recebidas == ["Envio feito por fora: Pelo Outlook, ao fiscal do contrato; "
                         + protocolo.CONFIRMADO_COM_FALTA + "; ".join(lista)]
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["confirmadas"] == lista and depois["observacao"] == "Pelo Outlook, ao fiscal do contrato"
    vencidas = [x for x in lista if "federal vencida" in x]
    assert len(vencidas) == 1 and depois["vencidas"] == vencidas and "justificativa" not in depois


def test_ressalva_do_registro_confirmado_fica_gravada_mesmo_com_certidoes_em_dia(api):
    """Revisor adversarial da PR #237: so' a nota falta e as certidoes estao em dia; o registro do protocolo da medicao
    nao grava a justificativa nesse caso (o checklist nao acha pendencia), entao a ressalva "<observacao>; <lista>"
    tem de ficar na auditoria do registro por fora."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    assert lista and all("vencida" not in x for x in lista)
    assert _fora(cl, mid, confirmadas=lista).status_code == 200
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["ressalva"] == ("Pelo Outlook, ao fiscal do contrato; " + protocolo.CONFIRMADO_COM_FALTA
                                  + "; ".join(lista))


def test_registro_por_fora_sem_nada_faltando_nao_pede_nem_grava_confirmacao(api, monkeypatch):
    cl, c, ids = api
    original, recebidas = medicoes.registrar_protocolo, []

    def espia(*a, **k):
        recebidas.append(k.get("justificativa"))
        return original(*a, **k)
    monkeypatch.setattr(medicoes, "registrar_protocolo", espia)
    r = _fora(cl, ids["mtpar_exec"], confirmadas=["Notas fiscais (0): confirmada antes"])
    assert r.status_code == 200, r.text
    assert _confirmacoes_fora(c) == [] and recebidas == ["Envio feito por fora: Pelo Outlook, ao fiscal do contrato"]
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert "confirmadas" not in depois


def _pendencias_fora(cl, mid, dia="2026-09-15", irmas=()):
    r = cl.get("/api/notas/envio-externo/pendencias", params={"medicao_ids": [mid], "irma_ids": list(irmas),
                                                              "enviado_em": dia})
    assert r.status_code == 200, r.text
    return r.json()["itens"]


def test_pendencias_por_fora_antes_de_registrar_cada_metade_do_par(api):
    cl, c, ids = api
    mid = ids["mtpar_reaj"]
    antes = c.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    assert _pendencias_fora(cl, ids["mtpar_exec"]) == []
    itens = _pendencias_fora(cl, mid)
    assert [i["codigo"] for i in itens] == ["sem_apostilamento"]
    assert c.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0] == antes
    _sem_registro(c, mid)
    r = _fora(cl, mid, confirmadas=[i["mensagem"] for i in itens])
    assert r.status_code == 200, r.text
    assert _pendencias_fora(cl, ids["mtpar_exec"]) == []


def test_previa_por_fora_recusa_data_e_composicao_invalidas(api):
    cl, _, ids = api
    url = "/api/notas/envio-externo/pendencias"
    dados = {"medicao_ids": [ids["mtpar_exec"]], "enviado_em": "2026-09-15"}
    for extra in ({"enviado_em": "2026-02-31"}, {"enviado_em": "2026-09-17"},
                  {"medicao_ids": [ids["mtpar_exec"], 2**63]}, {"irma_ids": [0]},
                  {"irma_ids": dados["medicao_ids"]}, {"irma_ids": [ids["sinfra_exec"]]}):
        assert cl.get(url, params={**dados, **extra}).status_code == 422


def test_registro_por_fora_do_reajuste_sem_apostilamento_avisa_e_pede_observacao(api):
    """Revisor (rodada 1 da PR #435): o registro por fora segue a lista do envio pelo sistema (#230). O reajuste da
    MT-PAR sem termo que cubra a competencia entra no ATENÇÃO e na ressalva, e a observacao, que faz as vezes da
    justificativa, precisa de pelo menos 10 caracteres."""
    cl, c, ids = api
    mid = ids["mtpar_reaj"]
    aviso = "Nenhum apostilamento cobre 09/2026; a nota de reajuste não pode sair antes dele."
    r = _fora(cl, mid)
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS" and det["pendencias"] == [aviso], r.text
    r = _fora(cl, mid, confirmadas=[aviso], observacao="Outlook")
    assert r.status_code == 422 and "observação" in r.json()["detail"] and "10 caracteres" in r.json()["detail"]
    _sem_registro(c, mid)
    assert _fora(cl, mid, confirmadas=[aviso]).status_code == 200
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["ressalva"] == "Pelo Outlook, ao fiscal do contrato; " + protocolo.CONFIRMADO_COM_FALTA + aviso
    assert _fora(cl, ids["mtpar_exec"], observacao="Outlook").status_code == 200       # a execucao nao pede


def test_registro_por_fora_continua_exigindo_a_observacao_mesmo_confirmado(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    r = _fora(cl, mid, confirmadas=lista, observacao="  ")
    assert r.status_code == 422 and "observação" in r.json()["detail"]
    _sem_registro(c, mid)


def test_registro_por_fora_com_certidao_vencida_passa_com_a_confirmacao_sem_justificativa(api):
    """Issue #956 (docs/adr/0002, emenda de 07/12/2026): a certidao vencida no registro por fora passa com a confirmacao
    da lista, sem justificativa; a auditoria grava sozinha quais iam vencidas."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _validade(c, "federal", "2026-09-10")
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    assert any("federal vencida" in x for x in lista)
    r = _fora(cl, mid, confirmadas=lista)
    assert r.status_code == 200, r.text
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0] == "protocolada"
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["confirmadas"] == lista and depois["vencidas"] == lista and "justificativa" not in depois
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert conf == {"pendencias": lista, "vencidas": lista}


def test_registro_por_fora_sem_vencida_nao_pede_nem_grava_justificativa(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    r = _fora(cl, mid, confirmadas=lista, justificativa="Escrita sem certidão vencida")
    assert r.status_code == 200, r.text
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert "justificativa" not in depois


def test_registro_por_fora_sem_observacao_nem_oficio_processo_ou_eml_e_recusado(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    for obs in (None, "  "):
        r = _fora(cl, mid, observacao=obs, numero_oficio="  ", numero_processo=" ")
        assert r.status_code == 422 and r.json()["detail"] == notas_envio.SEM_OBSERVACAO
    _sem_registro(c, mid)


@pytest.mark.parametrize("campo", ["numero_oficio", "numero_processo", "eml"])
def test_registro_por_fora_sem_observacao_passa_com_oficio_processo_ou_eml(api, campo):
    """Pagina da medicao (04/12/2026): a observacao e' opcional quando o registro traz o oficio, o processo ou o .eml;
    a coluna e a auditoria ficam sem observacao (NULL), e a ressalva so' com o "Envio feito por fora"."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    extra = {"eml": EML} if campo == "eml" else {campo: "360"}
    r = _fora(cl, mid, observacao=None, **extra)
    assert r.status_code == 200, r.text
    assert c.execute("SELECT estado, envio_externo_obs FROM medicoes WHERE id=?", (mid,)).fetchone()[:] == \
        ("protocolada", None)
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["observacao"] is None


def test_registro_por_fora_grava_o_numero_do_processo(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    r = _fora(cl, mid, numero_processo=" MTPARPRO202601234 ")
    assert r.status_code == 200, r.text
    assert [r[0] for r in c.execute("SELECT numero_processo FROM medicao_protocolos WHERE medicao_id=?", (mid,))] == \
        ["MTPARPRO202601234"]
    assert _numero(cl, mid) == "MTPARPRO202601234"
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["numero_processo"] == "MTPARPRO202601234" and "codigo_siga" not in depois
    r = _fora(cl, ids["sinfra_exec"], numero_processo="9" * 101)
    assert r.status_code == 422 and "longo demais" in r.json()["detail"]


def test_registro_por_fora_com_o_link_do_siga_liga_o_processo_a_medicao(api, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", "https://siga.exemplo.com.br/acompanhar?n={codigo}")
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    r = _fora(cl, mid, observacao=None, numero_processo="https://outro.exemplo.com.br/acompanhar?n=ABC123")
    assert r.status_code == 422, r.text                     # link de outro dominio: recusado, nada gravado
    _sem_registro(c, mid)
    r = _fora(cl, mid, observacao=None, numero_processo="https://siga.exemplo.com.br/acompanhar?n=ABC123")
    assert r.status_code == 200, r.text
    assert c.execute("SELECT medicao_id FROM siga_processos WHERE codigo='ABC123'").fetchone()[0] == mid
    assert [r[0] for r in c.execute("SELECT numero_processo FROM medicao_protocolos WHERE medicao_id=?", (mid,))] == \
        [None]
    depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert depois["codigo_siga"] == "ABC123" and "numero_processo" not in depois


def test_registro_por_fora_com_lista_diferente_da_confirmada_e_recusado(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    for outra in ([*lista, "Certidões Lotufo (5): federal vencida em 10/09"], ["Outra coisa"]):
        r = _fora(cl, mid, confirmadas=outra)
        det = r.json()["detail"]
        assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
        assert "mudou" in det["mensagem"] and det["pendencias"] == lista
    _sem_registro(c, mid)
    assert _confirmacoes_fora(c) == []


def test_registro_por_fora_confere_a_lista_de_novo_sob_o_lock(api, monkeypatch):
    """Issue #230: a lista e' lida de novo dentro da transacao. A que surgiu depois da confirmacao recusa sem gravar;
    a que se resolveu nao entra na auditoria nem na ressalva (vale a lista lida sob o lock, nao a de antes)."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _sem_nota(c, mid)
    lista = _fora(cl, mid).json()["detail"]["pendencias"]
    original = notas_envio.faltas_externo
    extra = {"codigo": "certidoes", "mensagem": "Certidões Lotufo (5): federal vencida em 10/09"}
    registrar, recebidas = medicoes.registrar_protocolo, []

    def espia(*a, **k):
        recebidas.append(k.get("justificativa"))
        return registrar(*a, **k)
    monkeypatch.setattr(medicoes, "registrar_protocolo", espia)
    for troca in ("surge", "resolve"):
        chamadas = []

        def na_segunda(*a, **k):
            chamadas.append(1)
            out = original(*a, **k)
            if len(chamadas) == 1:
                return out
            return [*out, extra] if troca == "surge" else []
        monkeypatch.setattr(notas_envio, "faltas_externo", na_segunda)
        r = _fora(cl, mid, confirmadas=lista)
        assert len(chamadas) == 2
        if troca == "surge":
            det = r.json()["detail"]
            assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS", r.text
            assert extra["mensagem"] in det["pendencias"]
            _sem_registro(c, mid)
            assert _confirmacoes_fora(c) == []
        else:
            assert r.status_code == 200, r.text
            assert _confirmacoes_fora(c) == []
            depois = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
            assert "confirmadas" not in depois
            assert recebidas == ["Envio feito por fora: Pelo Outlook, ao fiscal do contrato"]


def test_registro_por_fora_limita_a_lista_confirmada(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    assert _fora(cl, mid, confirmadas=["x" * 2001]).status_code == 422
    assert _fora(cl, mid, confirmadas=[f"item {i}" for i in range(201)]).status_code == 422
    _sem_registro(c, mid)


# --- testes de quebra 10/10/2026: A-13 (link de qualquer site) e A-11 (qualquer arquivo como .eml) ---

def test_link_so_do_onedrive_ou_sharepoint_da_lotufo(api, monkeypatch):
    cl, c, ids = api
    monkeypatch.setenv("DASH_SHAREPOINT_HOSTS", "exemplo-my.sharepoint.com,exemplo.sharepoint.com")
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    for url in ("https://exemplo-malicioso.test/x", "https://exemplo-my.sharepoint.com.evil.test/abcdef"):
        r = cl.post(f"/api/protocolos/{pid}/links", json={"nome": "Planilha", "url": url})
        assert r.status_code == 422, url
        assert "exemplo-my.sharepoint.com ou exemplo.sharepoint.com" in r.json()["detail"]
    r = cl.post(f"/api/protocolos/{pid}/links", json={"nome": "Planilha",
                                                      "url": "https://exemplo-my.sharepoint.com/:b:/g/abc"})
    assert r.status_code == 200, r.text
    corpo = cl.get(f"/api/notas/envio/{pid}").json()["previa"]["corpo"]
    assert "exemplo-malicioso" not in corpo and "evil.test" not in corpo


PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x04\x00\x00\x00\x01\x08\x02\x00\x00\x00"


def _evidencias():
    return sorted(arquivos.pasta("evidencias").glob("*"))


def test_envio_por_fora_recusa_arquivo_que_nao_e_email(api):
    cl, c, ids = api
    antes = _evidencias()
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                      "observacao": "Enviado pela Maria do Outlook dela"},
                files={"eml": ("imagem.eml", PNG, "message/rfc822")})
    assert r.status_code == 422
    assert r.json()["detail"].startswith("O arquivo não é um e-mail salvo (.eml)")
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "nota_emitida"
    assert c.execute("SELECT COUNT(*) FROM medicao_documentos WHERE tipo_doc='evidencia_orgao'").fetchone()[0] == 0
    assert _evidencias() == antes


def test_envio_por_fora_aceita_eml_minimo(api):
    cl, c, ids = api
    eml = (b"From: Maria <maria@exemplo.com.br>\r\nTo: protocolo@orgao-b.exemplo.com.br\r\n"
           b"Date: Tue, 15 Sep 2026 10:00:00 -0400\r\nSubject: CT/361\r\n\r\nSegue a nota.\r\n")
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                      "observacao": "Enviado pela Maria do Outlook dela"},
                files={"eml": ("envio.eml", eml, "message/rfc822")})
    assert r.status_code == 200, r.text
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "protocolada"


def test_envio_por_fora_recusa_texto_com_from_e_date_escritos_a_mao(api):
    """Gate Sol S3 (10/10/2026): 'From: x' e 'Date: y' digitados num .txt nao fazem um e-mail."""
    cl, c, ids = api
    r = cl.post("/api/notas/envio-externo",
                data={"medicao_ids": [str(ids["mtpar_exec"])], "enviado_em": "2026-09-15",
                      "observacao": "Enviado pela Maria do Outlook dela"},
                files={"eml": ("anotacao.eml", b"From: x\nDate: y\n\nqualquer coisa", "message/rfc822")})
    assert r.status_code == 422 and r.json()["detail"].startswith("O arquivo não é um e-mail salvo (.eml)")
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone()[0] == "nota_emitida"


# --- issue #180: falha depois de gravar o .eml nao deixa arquivo orfao em evidencias ---

class _ConexaoQueFalhaNoCommit:
    """Repassa tudo para a conexao de verdade, mas o COMMIT falha (disco cheio, fsync travado)."""

    def __init__(self, conn):
        self._conn = conn

    def commit(self):
        raise OSError("disco cheio")

    def __getattr__(self, nome):
        return getattr(self._conn, nome)


def _par_sinfra(ids):
    return [ids["sinfra_exec"], ids["sinfra_reaj"]]


def _falhar_no_segundo_protocolo(monkeypatch):
    from app import medicoes
    original, chamadas = medicoes.registrar_protocolo, []

    def registrar(*a, **k):
        chamadas.append(1)
        if len(chamadas) == 2:
            raise OSError("erro de disco no segundo protocolo")
        return original(*a, **k)
    monkeypatch.setattr(medicoes, "registrar_protocolo", registrar)


def _nada_registrado(c, ids):
    for mid in _par_sinfra(ids):
        _sem_registro(c, mid)
        assert c.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0] == "nota_emitida"
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0] == 0


def test_falha_no_segundo_protocolo_nao_deixa_eml_orfao(svc, monkeypatch):
    c, ids = svc
    antes = _evidencias()
    _falhar_no_segundo_protocolo(monkeypatch)
    with pytest.raises(OSError):
        notas_envio.envio_externo(c, ids["uid"], _par_sinfra(ids), "2026-09-15", "Pelo Outlook", ("envio.eml", EML))
    _nada_registrado(c, ids)
    assert _evidencias() == antes


def test_falha_no_commit_nao_deixa_eml_orfao(svc):
    c, ids = svc
    antes = _evidencias()
    with pytest.raises(OSError):
        notas_envio.envio_externo(_ConexaoQueFalhaNoCommit(c), ids["uid"], _par_sinfra(ids), "2026-09-15",
                                  "Pelo Outlook", ("envio.eml", EML))
    _nada_registrado(c, ids)
    assert _evidencias() == antes


def test_falha_depois_da_gravacao_nao_apaga_eml_que_ja_existia(svc, monkeypatch):
    """O mesmo .eml (mesmo hash) ja' estava guardado: a falha desfaz o banco e o arquivo continua no lugar."""
    c, ids = svc
    rel, _ = arquivos.gravar_bytes("evidencias", EML, "eml")
    antes = _evidencias()
    _falhar_no_segundo_protocolo(monkeypatch)
    with pytest.raises(OSError):
        notas_envio.envio_externo(c, ids["uid"], _par_sinfra(ids), "2026-09-15", "Pelo Outlook", ("envio.eml", EML))
    _nada_registrado(c, ids)
    assert _evidencias() == antes and arquivos.caminho_seguro(rel).read_bytes() == EML


class _ConexaoQuePerdeOLockNoRollback:
    """Gate Sol S1 (PR #199): logo depois do ROLLBACK, outro escritor pega o lock e o segura alem do busy_timeout."""

    def __init__(self, conn, outro):
        self._conn, self._outro = conn, outro

    def rollback(self):
        self._conn.rollback()
        if not self._outro.in_transaction:
            self._outro.execute("BEGIN IMMEDIATE")

    def __getattr__(self, nome):
        return getattr(self._conn, nome)


def test_falha_no_registro_limpa_o_eml_ainda_sob_o_lock(svc, monkeypatch):
    """Gate Sol S1 (PR #199): a limpeza nao depende de pegar o lock de novo; outro escritor segurando o banco depois
    do ROLLBACK nao deixa o .eml orfao."""
    c, ids = svc
    antes = _evidencias()
    _falhar_no_segundo_protocolo(monkeypatch)
    outro = db.get_conn()
    c.execute("PRAGMA busy_timeout=50")
    try:
        with pytest.raises(OSError):
            notas_envio.envio_externo(_ConexaoQuePerdeOLockNoRollback(c, outro), ids["uid"], _par_sinfra(ids),
                                      "2026-09-15", "Pelo Outlook", ("envio.eml", EML))
        assert outro.in_transaction                     # o lock ficou mesmo com o outro escritor
    finally:
        outro.rollback(); outro.close()
        c.execute("PRAGMA busy_timeout=5000")
    _nada_registrado(c, ids)
    assert _evidencias() == antes


def test_limpeza_do_eml_nao_apaga_arquivo_que_outro_registro_cita(svc):
    """Outro registro com o mesmo .eml entrou entre o ROLLBACK e a limpeza: a linha dele cita o arquivo, que fica.
    Chamada dentro de um envelope de fora, a limpeza nao fecha a transacao dele."""
    c, ids = svc
    rel, sha = arquivos.gravar_bytes("evidencias", EML, "eml")
    with db.mutacao(c):
        c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, item_id, arquivo, sha256, tamanho) "
                  "VALUES (?,'operacao','evidencia_orgao','envio.eml',?,?,?,?)", (ids["vg_exec"], sha, rel, sha, len(EML)))
        notas_envio._remover_eml_sem_registro(c, rel)
        assert c.in_transaction
    assert arquivos.caminho_seguro(rel).exists()
    c.execute("DELETE FROM medicao_documentos WHERE arquivo=?", (rel,)); c.commit()
    notas_envio._remover_eml_sem_registro(c, rel)
    assert not arquivos.caminho_seguro(rel).exists()


def test_gravar_bytes_que_falha_nao_deixa_temporario(svc, monkeypatch):
    """Disco cheio no meio da gravacao: nem o .eml nem o temporario ficam em evidencias."""
    import os

    def falhar(*a):
        raise OSError("disco cheio")
    antes = _evidencias()
    monkeypatch.setattr(os, "replace", falhar)
    with pytest.raises(OSError):
        arquivos.gravar_bytes("evidencias", EML, "eml")
    assert _evidencias() == antes


# --- testes de quebra 10/10/2026, A-15: numero do orgao vazio nao apaga o gravado ---

def _numero(cl, mid):
    return next(a for a in cl.get("/api/notas/aguardando-pagamento").json() if a["medicao_id"] == mid)["numero_orgao"]


def test_numero_do_orgao_vazio_nao_apaga_no_envio_pelo_sistema(api):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert cl.post(f"/api/notas/envio/{pid}/enviar",
                   json=_corpo(d)).status_code == 200
    mid = ids["sinfra_exec"]
    assert cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "X-1"}).status_code == 200
    for vazio in ("", "   "):
        r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": vazio})
        assert r.status_code == 422 and r.json()["detail"] == "Informe o número do protocolo no órgão"
        r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": vazio})
        assert r.status_code == 422 and r.json()["detail"] == "Informe o número do protocolo no órgão"
    assert _numero(cl, mid) == "X-1"


def test_numero_do_orgao_vazio_nao_apaga_no_envio_por_fora(api):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    assert cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(mid)], "enviado_em": "2026-09-15",
                                                     "observacao": "Enviado pela Maria do Outlook dela"}).status_code == 200
    assert cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "X-1"}).status_code == 200
    r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": ""})
    assert r.status_code == 422 and r.json()["detail"] == "Informe o número do protocolo no órgão"
    assert _numero(cl, mid) == "X-1"


SIGA_MODELO = "https://siga.exemplo.com.br/acompanhar?n={codigo}"


def test_numero_do_orgao_aceita_o_link_do_siga_no_envio_por_fora(api, monkeypatch):
    """Pagina da medicao (04/12/2026): o link liga o processo do SIGA a' medicao; o nº gravado fica como esta'."""
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", SIGA_MODELO)
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    assert _fora(cl, mid).status_code == 200
    assert cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "X-1"}).status_code == 200
    link = "https://siga.exemplo.com.br/acompanhar?n=XYZ789"
    r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": link})
    assert r.status_code == 200, r.text
    assert tuple(c.execute("SELECT medicao_id, numero FROM siga_processos WHERE codigo='XYZ789'").fetchone()) == \
        (mid, "X-1")
    assert _numero(cl, mid) == "X-1"
    r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "https://outro.exemplo.com.br/a?n=XYZ789"})
    assert r.status_code == 422
    r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "9" * 101})
    assert r.status_code == 422 and "longo demais" in r.json()["detail"]


def test_numero_do_orgao_aceita_o_link_do_siga_no_envio_pelo_sistema(api, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", SIGA_MODELO)
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    mid = ids["sinfra_exec"]
    assert cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "X-1"}).status_code == 200
    r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": "https://siga.exemplo.com.br/acompanhar?n=QWE456"})
    assert r.status_code == 200, r.text
    assert c.execute("SELECT protocolo_id FROM siga_processos WHERE codigo='QWE456'").fetchone()[0] == pid
    assert _numero(cl, mid) == "X-1"


def test_o_par_salva_o_mesmo_link_nas_duas_medicoes_no_envio_pelo_sistema(api, monkeypatch):
    # a pagina da medicao salva o processo do par uma vez por medicao (PassoEnvio, CampoProcesso): o segundo POST,
    # com o mesmo link do mesmo protocolo, volta 200 sem gravar outro evento
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", SIGA_MODELO)
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    link = "https://siga.exemplo.com.br/acompanhar?n=PAR111"
    for mid in (ids["sinfra_exec"], ids["sinfra_reaj"]):
        r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": link})
        assert r.status_code == 200, r.text
    assert [tuple(x) for x in c.execute("SELECT protocolo_id FROM siga_processos WHERE codigo='PAR111'")] == [(pid,)]
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='protocolo.siga'").fetchone()[0] == 1
    # a rota do protocolo continua recusando o mesmo link sem numero (issue #328)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "", "link_siga": link})
    assert r.status_code == 422


def test_o_par_salva_o_mesmo_link_nas_duas_medicoes_no_envio_por_fora(api, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", SIGA_MODELO)
    cl, c, ids = api
    par = [ids["sinfra_exec"], ids["sinfra_reaj"]]
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(x) for x in par], "enviado_em": "2026-09-15",
                                                   "observacao": "Pelo Outlook, ao fiscal do contrato"})
    assert r.status_code == 200, r.text
    link = "https://siga.exemplo.com.br/acompanhar?n=PAR222"
    for mid in par:
        r = cl.post(f"/api/notas/{mid}/numero-orgao", json={"numero": link})
        assert r.status_code == 200, r.text
    assert [tuple(x) for x in c.execute("SELECT medicao_id FROM siga_processos WHERE codigo='PAR222'")] == [(par[0],)]
    # a medicao de outra obra, com o mesmo link, continua recusada
    assert _fora(cl, ids["mtpar_exec"]).status_code == 200
    r = cl.post(f"/api/notas/{ids['mtpar_exec']}/numero-orgao", json={"numero": link})
    assert r.status_code == 422 and "já está ligado a outra medição" in r.json()["detail"]


def _enviar_sinfra(cl, ids):
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert cl.post(f"/api/notas/envio/{pid}/enviar",
                   json=_corpo(d)).status_code == 200
    return pid


def test_comprovante_sozinho_mantem_o_numero_ja_gravado(api):
    """Gate Sol S1 (10/10/2026): numero vazio + comprovante, com numero ja' gravado, salva so' o comprovante."""
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    assert cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"}).status_code == 200
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": ""},
                files={"comprovante": ("comprovante.pdf", _pdf("comprovante"), "application/pdf")})
    assert r.status_code == 200, r.text
    p = c.execute("SELECT numero_orgao, comprovante_arquivo FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert p["numero_orgao"] == "X-1" and p["comprovante_arquivo"]


def test_comprovante_sem_numero_na_primeira_vez_e_recusado(api):
    """Gate Sol S1: sem numero gravado, o comprovante sozinho nao basta; nada vai para o disco nem para o banco."""
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": " "},
                files={"comprovante": ("comprovante.pdf", _pdf("comprovante"), "application/pdf")})
    assert r.status_code == 422 and r.json()["detail"] == "Informe o número do protocolo junto com o comprovante"
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": ""})
    assert r.status_code == 422 and r.json()["detail"] == "Informe o número do protocolo no órgão"
    p = c.execute("SELECT numero_orgao, comprovante_arquivo FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert p["numero_orgao"] is None and p["comprovante_arquivo"] is None


def test_comprovante_gravado_baixa_pela_rota_do_protocolo(api):
    """Issue #2: a tela baixa o comprovante pela rota; sem comprovante, 404."""
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    assert cl.get(f"/api/protocolos/{pid}/comprovante").status_code == 404
    pdf = _pdf("comprovante do orgao")
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"},
                files={"comprovante": ("comprovante.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    assert r.json()["comprovante_arquivo"]                               # a tela decide o link por aqui
    b = cl.get(f"/api/protocolos/{pid}/comprovante")
    assert b.status_code == 200 and b.headers["content-type"] == "application/pdf" and b.content == pdf


def test_trocar_o_comprovante_guarda_o_anterior_na_auditoria(api):
    """Revisao da issue #2: a tela oferece 'Trocar'; o log precisa dizer qual PDF foi substituido."""
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    files = lambda t: {"comprovante": ("c.pdf", _pdf(t), "application/pdf")}          # noqa: E731
    p1 = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"}, files=files("um")).json()["comprovante_arquivo"]
    p2 = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": ""}, files=files("dois")).json()["comprovante_arquivo"]
    assert p1 != p2
    a = c.execute("SELECT antes, depois FROM audit_log WHERE acao='protocolo.numero_orgao' AND entidade_id=? "
                  "ORDER BY id DESC LIMIT 1", (str(pid),)).fetchone()
    assert json.loads(a["antes"])["comprovante"] == p1 and json.loads(a["depois"])["comprovante"] == p2


def test_comprovante_que_nao_e_pdf_ou_passa_do_limite_e_recusado_em_portugues(api):
    cl, c, ids = api
    pid = _enviar_sinfra(cl, ids)
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"},
                files={"comprovante": ("c.png", b"\x89PNG\r\n", "image/png")})
    assert r.status_code == 415 and r.json()["detail"] == "Somente PDF: c.png"
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"},
                files={"comprovante": ("c.pdf", b"nao e pdf", "application/pdf")})
    assert r.status_code == 415 and r.json()["detail"] == (
        "O arquivo não é um PDF: trocar o final do nome não converte o arquivo. Salve ou exporte como PDF e anexe de novo")
    grande = b"%PDF-1.4\n" + b"0" * arquivos.TETO_BYTES
    r = cl.post(f"/api/protocolos/{pid}/numero-orgao", data={"numero": "X-1"},
                files={"comprovante": ("c.pdf", grande, "application/pdf")})
    assert r.status_code == 413 and r.json()["detail"] == "Arquivo acima do limite de 10 MB"
    p = c.execute("SELECT numero_orgao, comprovante_arquivo FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert p["numero_orgao"] is None and p["comprovante_arquivo"] is None


# --- issue #100: os anexos da previa conferidos tambem no Enviar a nota ------------------------------

def test_email_escrito_num_dia_sai_no_outro_com_as_mesmas_certidoes(api, tmp_path, monkeypatch):
    """O .zip das certidoes leva a data no nome: de um dia para o outro so' ela muda, e o conteudo e' o mesmo. Outro
    conteudo segue recusado."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    antes = [a["nome"] for a in d["previa"]["anexos"] if a["origem"] == "certidoes"]
    assert antes and all(n.endswith(f"{HOJE}.zip") for n in antes)
    amanha = HOJE + datetime.timedelta(days=1)
    monkeypatch.setattr(tempo, "hoje_local", lambda: amanha)
    outro = _corpo(d)
    outro["anexos"] = [{**a, "sha256": "0" * 64} if a["nome"] in antes else a for a in outro["anexos"]]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=outro)
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "ANEXOS_MUDARAM"
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 200, r.text
    (saiu,) = [json.loads(p.read_text(encoding="utf-8")) for p in (tmp_path / "sim").glob("enviados/*.json")]
    assert str(amanha) in json.dumps(saiu)


def test_nf_anexada_depois_da_previa_recusa_o_envio_da_nota_sem_reservar(api, tmp_path):
    """Revisor adversarial na PR #92: a tela Enviar a nota manda os anexos que a pessoa viu; NF anexada a' medicao
    com a previa aberta faz o servidor recusar antes de reservar, com a mesma mensagem do protocolo."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    vistos = [{k: a[k] for k in ("nome", "tamanho", "sha256")} for a in d["previa"]["anexos"]]
    assert vistos
    rel, sha = arquivos.gravar_bytes("notas", _pdf("FRC ASSINADA"), "pdf")
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256, "
              "tamanho) VALUES (?,?,?,?,?,?,?,?,?)",
              (ids["sinfra_exec"], "operacao", "fatura", "FRC 77.pdf", "77", f"pdf:{sha}", rel, sha, 10))
    c.commit()
    assert len(cl.get(f"/api/notas/envio/{pid}").json()["previa"]["anexos"]) == len(vistos) + 1
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, anexos=vistos))
    assert r.status_code == 422, r.text
    # gate Sol S2 (PR #141): a recusa traz `codigo`, para a tela recarregar so' nela e nao em qualquer erro
    assert r.json()["detail"] == {"codigo": "ANEXOS_MUDARAM", "mensagem": (
        "Os anexos mudaram depois da prévia (entrou: FRC 77.pdf): confira de novo o que vai no e-mail antes de enviar")}
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert not list((tmp_path / "sim").glob("enviados/*.json"))
    # a previa nova (com a FRC) envia
    d = cl.get(f"/api/notas/envio/{pid}").json()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 200, r.text


def _trocar_conteudo(caminho):
    """Outro conteudo com o mesmo nome e o mesmo tamanho."""
    dados = caminho.read_bytes()
    caminho.write_bytes(dados[:-1] + bytes([dados[-1] ^ 1]))


def _nota_no_disco(c, mid):
    nome, rel = c.execute("SELECT nome, arquivo FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'", (mid,)).fetchone()
    return nome, arquivos.caminho_seguro(rel)


def test_anexo_trocado_por_outro_de_mesmo_nome_e_tamanho_recusa_e_pede_nova_previa(api, tmp_path):
    """O envio confere o conteudo do anexo, nao so' o nome e o tamanho, e diz qual arquivo mudou. Nada e' reservado nem
    enviado; a previa nova, com o arquivo de agora, envia."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    nome, caminho = _nota_no_disco(c, ids["sinfra_exec"])
    _trocar_conteudo(caminho)
    nova = cl.get(f"/api/notas/envio/{pid}").json()
    assert [(a["nome"], a["tamanho"]) for a in nova["previa"]["anexos"]] == [(a["nome"], a["tamanho"]) for a in d["previa"]["anexos"]]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == {"codigo": "ANEXOS_MUDARAM", "mensagem": (
        f"Os anexos mudaram depois da prévia (mudou: {nome}): confira de novo o que vai no e-mail antes de enviar")}
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    assert not list((tmp_path / "sim").glob("enviados/*.json"))
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(nova))
    assert r.status_code == 200, r.text


def test_anexo_trocado_por_outro_de_mesmo_tamanho_durante_a_reserva_recusa_e_destrava(api, tmp_path, monkeypatch):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    nome, caminho = _nota_no_disco(c, ids["sinfra_exec"])
    reservar = protocolo.envio_reserva.reservar

    def no_meio(conn_, *a, **k):
        reservar(conn_, *a, **k)
        _trocar_conteudo(caminho)
    monkeypatch.setattr(protocolo.envio_reserva, "reservar", no_meio)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422 and f"(mudou: {nome})" in r.json()["detail"]["mensagem"], r.text
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None) and not list((tmp_path / "sim").glob("enviados/*.json"))


def test_envio_da_nota_sem_o_conteudo_conferido_e_recusado(api):
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    corpo = _corpo(cl.get(f"/api/notas/envio/{pid}").json())
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json={**corpo, "anexos": [{"nome": a["nome"], "tamanho": a["tamanho"]} for a in corpo["anexos"]]},
                headers={"X-Dash-Tela": "2"})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "anexos", 0, "sha256"]


def test_envio_da_nota_sem_os_anexos_da_previa_e_recusado(api):
    """Revisor adversarial na PR #141: sem a lista (aba aberta antes do deploy, chamada direta) nao envia sem conferir."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    corpo = _corpo(cl.get(f"/api/notas/envio/{pid}").json())
    del corpo["anexos"]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo, headers={"X-Dash-Tela": "2"})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "anexos"]
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_envio_da_nota_por_dentro_exige_os_anexos_da_previa(svc):
    """Gate Sol S1 (PR #141): chamador interno sem a lista (ou com None) nao envia sem conferir nem reserva."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    pv = protocolo.previa_envio(c, [pid], hoje=HOJE)
    args = (c, ids["usuario"], pid, pv["para"], pv["copia"], pv["assunto"], pv["corpo"], None)
    with pytest.raises(TypeError):
        notas_envio.enviar(*args)                                   # anexos_previa e' obrigatorio, so' por nome
    with pytest.raises(ValueError, match="anexos da prévia"):
        notas_envio.enviar(*args, anexos_previa=None)
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_corpo_formatado_da_nota_sai_sanitizado(api, tmp_path):
    """Issue #191: o HTML do editor passa pela lista fechada antes de ir ao orgao."""
    from tests.test_html_email import LIMPO, PERIGOSO, corpo_enviado
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}
                  ).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json={**_corpo(d), "corpo": PERIGOSO})
    assert r.status_code == 200, r.text
    assert corpo_enviado(tmp_path / "sim") == LIMPO


# --- issue #188: medicao e reajuste da mesma competencia, a espera fica na tela e no envio (opcao A) ---------------

def _sem_notas(c, mid, estado="espelho_enviado"):
    c.execute("UPDATE medicoes SET estado=?, nota_emitida_em=NULL WHERE id=?", (estado, mid))
    c.commit()


def test_sinfra_execucao_espera_as_notas_do_reajuste_e_depois_sai_com_as_duas(svc):
    c, ids = svc
    _sem_notas(c, ids["sinfra_reaj"])
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["medicao_ids"] == [ids["sinfra_exec"]]
    assert sinfra["situacao"] == "esperando" and sinfra["aviso"].startswith("Esperando as notas do reajuste")
    assert sinfra["espera"] == {"medicao_id": ids["sinfra_reaj"], "titulo": "Reajuste da 23ª Medição",
                                "tipo": "reajuste", "texto": "esperando as notas do reajuste"}
    with pytest.raises(ValueError, match="23ª Medição está esperando as notas do reajuste: na SINFRA"):
        notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])
    # o estado gravado nao muda (opcao A): a execucao segue em nota emitida, com a data das notas dela
    assert tuple(c.execute("SELECT estado, nota_emitida_em FROM medicoes WHERE id=?", (ids["sinfra_exec"],)
                           ).fetchone()) == ("nota_emitida", "2026-09-15")
    # chegaram as notas do reajuste: um envio com as duas
    c.execute("UPDATE medicoes SET estado='nota_emitida', nota_emitida_em='2026-09-16' WHERE id=?", (ids["sinfra_reaj"],))
    c.commit()
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["medicao_ids"] == [ids["sinfra_exec"], ids["sinfra_reaj"]]
    assert sinfra["situacao"] == "pronto" and sinfra["espera"] is None
    assert notas_envio.iniciar(c, ids["uid"], ids["sinfra"], sinfra["medicao_ids"])


def test_reajuste_pronto_espera_as_notas_da_medicao_na_vg(svc):
    c, ids = svc
    _sem_notas(c, ids["vg_exec"], "prevista")
    vg, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["vg"])
    assert vg["situacao"] == "esperando" and vg["espera"]["texto"] == "esperando as notas da medição"
    with pytest.raises(ValueError, match="na Pref. VG"):
        notas_envio.iniciar(c, ids["uid"], ids["vg"], [ids["vg_reaj"]], "254")


def test_outra_metade_cancelada_ou_desistida_libera_sem_justificativa(svc):
    c, ids = svc
    for estado in ("cancelada", "desistida"):
        _sem_notas(c, ids["sinfra_reaj"], estado)
        sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
        assert sinfra["situacao"] == "pronto" and sinfra["espera"] is None
    assert notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"]])


def test_orgao_que_separa_nao_espera(svc):
    c, ids = svc
    _sem_notas(c, ids["mtpar_reaj"])
    mtpar, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["mtpar"])
    assert mtpar["medicao_ids"] == [ids["mtpar_exec"]] and mtpar["situacao"] == "pronto" and mtpar["espera"] is None
    assert notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "361")
    p = notas_envio.par(c, ids["mtpar_exec"])
    assert p["junta"] is False and [x["tipo"] for x in p["metades"]] == ["execucao", "reajuste"]


def test_saida_de_emergencia_pede_justificativa_e_libera_so_a_medicao_pronta(api):
    cl, c, ids = api
    _sem_notas(c, ids["sinfra_reaj"])
    rota = f"/api/medicoes/{ids['sinfra_exec']}/envio-sem-a-outra"
    r = cl.post(rota, json={"justificativa": "urgente"})
    assert r.status_code == 422 and "ao menos 10 caracteres" in r.json()["detail"]
    r = cl.post(f"/api/medicoes/{ids['sinfra_reaj']}/envio-sem-a-outra",
                json={"justificativa": "notas do reajuste presas no faturamento"})
    assert r.status_code == 422 and r.json()["detail"] == ("Reajuste da 23ª Medição não está com a nota emitida "
                                                           "(está com espelho enviado)")
    r = cl.post(rota, json={"justificativa": "notas do reajuste presas no faturamento"})
    assert r.status_code == 200, r.text
    assert cl.post(rota, json={"justificativa": "de novo, outra justificativa"}).status_code == 422   # ja' liberada
    aud = c.execute("SELECT entidade, entidade_id, depois FROM audit_log WHERE acao='notas.envio_sem_a_outra_metade'"
                    ).fetchall()
    assert len(aud) == 1 and aud[0][0] == "medicao" and aud[0][1] == str(ids["sinfra_exec"])
    assert json.loads(aud[0][2]) == {"justificativa": "notas do reajuste presas no faturamento",
                                     "outra_medicao_id": ids["sinfra_reaj"]}
    sinfra, = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    assert sinfra["situacao"] == "pronto" and sinfra["medicao_ids"] == [ids["sinfra_exec"]]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d)).status_code == 200
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "protocolada"
    # a outra metade segue depois, num envio proprio
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_reaj"],)).fetchone()[0] == "espelho_enviado"


def test_saida_de_emergencia_so_para_quem_espera(api):
    cl, c, ids = api
    r = cl.post(f"/api/medicoes/{ids['mtpar_exec']}/envio-sem-a-outra",
                json={"justificativa": "notas do reajuste presas no faturamento"})
    assert r.status_code == 422 and "não está esperando" in r.json()["detail"]


def test_registro_por_fora_tambem_espera(api):
    cl, c, ids = api
    _sem_notas(c, ids["sinfra_reaj"])
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"])], "enviado_em": "2026-09-15",
                                                 "observacao": "Pelo Outlook"})
    assert r.status_code == 422 and "esperando as notas do reajuste" in r.json()["detail"]
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "nota_emitida"


def test_protocolo_registrado_a_mao_tambem_espera(api):
    """Revisor R2 / Sol S1 (rodada 1 da #188): POST /api/medicoes/{id}/protocolo nao contorna a espera."""
    cl, c, ids = api
    _sem_notas(c, ids["sinfra_reaj"])
    corpo = {"data": "2026-09-15", "numero_oficio": "LT 1/2026", "apesar_das_pendencias": True,
             "justificativa": "protocolado no balcão do órgão"}
    r = cl.post(f"/api/medicoes/{ids['sinfra_exec']}/protocolo", json=corpo)
    assert r.status_code == 422 and "esperando as notas do reajuste" in r.json()["detail"]
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "nota_emitida"
    assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=?", (ids["sinfra_exec"],)).fetchone()[0] == 0
    # orgao que separa: o registro a mao segue como antes
    _sem_notas(c, ids["mtpar_reaj"])
    assert cl.post(f"/api/medicoes/{ids['mtpar_exec']}/protocolo", json=corpo).status_code == 201


def test_rascunho_montado_antes_da_espera_nao_envia(svc):
    """O protocolo criado antes (ou por outro caminho) tambem espera: o envio recusa antes de reservar."""
    c, ids = svc
    _sem_notas(c, ids["sinfra_reaj"])
    pid = protocolo.criar(c, ids["uid"], ids["sinfra"], "nota", [ids["sinfra_exec"]], None)
    pv = protocolo.previa_envio(c, [pid], hoje=HOJE)
    with pytest.raises(ValueError, match="esperando as notas do reajuste"):
        notas_envio.enviar(c, ids["usuario"], pid, pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                           "reajuste vai no próximo e-mail", anexos_previa=pv["anexos"])
    # a rota generica de protocolos (POST /api/protocolos/envio) passa pelo mesmo protocolo.enviar
    with pytest.raises(ValueError, match="esperando as notas do reajuste"):
        protocolo.enviar(c, ids["usuario"], [pid], pv["para"], pv["copia"], pv["assunto"], pv["corpo"],
                         "reajuste vai no próximo e-mail")
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    p = c.execute("SELECT situacao, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None)                       # nada reservado: a recusa desfez a transacao


def test_par_da_pagina_traz_a_outra_metade_e_a_liberacao(api):
    cl, c, ids = api
    _sem_notas(c, ids["sinfra_reaj"])
    p = cl.get(f"/api/medicoes/{ids['sinfra_reaj']}/par").json()
    assert (p["junta"], p["orgao"]) == (True, "SINFRA")
    exe, rea = p["metades"]
    assert (exe["medicao_id"], exe["tipo"], exe["titulo"], exe["completa"]) == (ids["sinfra_exec"], "execucao",
                                                                                "23ª Medição", True)
    assert (rea["medicao_id"], rea["completa"], rea["espera"], rea["liberacao"]) == (ids["sinfra_reaj"], False, None, None)
    assert rea["esperadas"] == [] and rea["faltam"] == 1      # sem espelho nesta obra: uma nota, nenhuma lida
    assert exe["espera"]["texto"] == "esperando as notas do reajuste" and exe["liberacao"] is None
    cl.post(f"/api/medicoes/{ids['sinfra_exec']}/envio-sem-a-outra",
            json={"justificativa": "notas do reajuste presas no faturamento"})
    exe, _ = cl.get(f"/api/medicoes/{ids['sinfra_exec']}/par").json()["metades"]
    assert exe["espera"] is None and exe["liberacao"]["justificativa"] == "notas do reajuste presas no faturamento"
    assert exe["liberacao"]["por"] and exe["liberacao"]["em"]
    # medicao sem reajuste (nem projeto): a pagina fica com um bloco so'
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) VALUES (?, 24, 'execucao', "
              "'2026-10', 'prevista')", (ids["sinfra"],))
    c.commit()
    sozinha = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    assert cl.get(f"/api/medicoes/{sozinha}/par").json()["metades"] == []
    assert cl.get("/api/medicoes/999999/par").status_code == 404


# --- decisao do dono de 09/12/2026: sem execucao de mesmo nº e competencia, o projeto e' o par do reajuste ---------

def _projeto(c, mid):
    c.execute("UPDATE medicoes SET tipo='projeto' WHERE id=?", (mid,))
    c.commit()


def test_execucao_com_baixa_nao_segura_o_reajuste_do_projeto(svc):
    """A execucao prevista que recebeu baixa nao mediu no mes e nunca tera' nota: o par do reajuste e' o projeto, como no
    espelho, e os dois saem no mesmo e-mail. Antes da baixa, o reajuste continua com a execucao."""
    c, ids = svc
    proj, reaj = ids["sinfra_exec"], ids["sinfra_reaj"]
    _projeto(c, proj)
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado) SELECT contrato_id, numero, 'execucao', "
              "competencia, 'prevista' FROM medicoes WHERE id=?", (proj,))
    exe = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.commit()

    def linha(mid):
        return c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
    assert medicoes.outra_metade(c, linha(reaj))["id"] == exe and medicoes.outra_metade(c, linha(proj)) is None
    assert notas_envio.espera(c, linha(reaj))["medicao_id"] == exe
    medicoes.dar_baixa(c, ids["uid"], exe, "a obra não mediu no mês")
    assert medicoes.outra_metade(c, linha(reaj))["id"] == proj and medicoes.outra_metade(c, linha(proj))["id"] == reaj
    assert medicoes.outra_metade(c, linha(exe)) is None and notas_envio.espera(c, linha(reaj)) is None
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert (sinfra["medicao_ids"], sinfra["espera"]) == ([proj, reaj], None)


def test_projeto_sem_execucao_forma_o_par_com_o_reajuste(svc):
    c, ids = svc
    proj, reaj = ids["sinfra_exec"], ids["sinfra_reaj"]
    _projeto(c, proj)
    assert medicoes.outra_metade(c, c.execute("SELECT * FROM medicoes WHERE id=?", (proj,)).fetchone())["id"] == reaj
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["medicao_ids"] == [proj, reaj] and sinfra["descricao"] == "23ª medição de projeto + reajuste"
    for mid in (proj, reaj):                          # a pagina, aberta por qualquer das duas: o projeto primeiro
        p = notas_envio.par(c, mid)
        assert p["junta"] is True and [(x["medicao_id"], x["tipo"]) for x in p["metades"]] == [(proj, "projeto"),
                                                                                              (reaj, "reajuste")]
    # o projeto pronto espera as notas do reajuste, com a mesma saida de emergencia da medicao
    _sem_notas(c, reaj)
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["situacao"] == "esperando" and sinfra["espera"]["texto"] == "esperando as notas do reajuste"
    with pytest.raises(ValueError, match="23ª Medição de Projeto está esperando as notas do reajuste: na SINFRA.*"
                                         "“Enviar a medição sem o reajuste…”"):
        notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [proj])
    notas_envio.liberar_sem_a_outra(c, ids["uid"], proj, "notas do reajuste presas no faturamento")
    assert notas_envio.espera(c, c.execute("SELECT * FROM medicoes WHERE id=?", (proj,)).fetchone()) is None
    # o reajuste pronto espera as notas do projeto
    c.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (reaj,))
    _sem_notas(c, proj)
    m = c.execute("SELECT * FROM medicoes WHERE id=?", (reaj,)).fetchone()
    assert notas_envio.espera(c, m)["texto"] == "esperando as notas da medição"
    with pytest.raises(ValueError, match="“Enviar o reajuste sem a medição…”"):
        notas_envio.recusar_se_espera(c, m)


def test_com_execucao_de_mesmo_numero_o_projeto_fica_sozinho(svc):
    c, ids = svc
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, nota_emitida_em) "
              "VALUES (?, 23, 'projeto', '2026-09', 'nota_emitida', '2026-09-15')", (ids["sinfra"],))
    c.commit()
    proj = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    linha = lambda mid: c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
    assert medicoes.outra_metade(c, linha(proj)) is None
    assert medicoes.outra_metade(c, linha(ids["sinfra_reaj"]))["id"] == ids["sinfra_exec"]
    assert notas_envio.par(c, proj)["metades"] == []
    assert [x["tipo"] for x in notas_envio.par(c, ids["sinfra_reaj"])["metades"]] == ["execucao", "reajuste"]
    _sem_notas(c, ids["sinfra_reaj"])
    assert notas_envio.espera(c, linha(proj)) is None and notas_envio.espera(c, linha(ids["sinfra_exec"]))
    # a execucao cancelada devolve o reajuste ao projeto
    c.execute("UPDATE medicoes SET estado='cancelada' WHERE id=?", (ids["sinfra_exec"],)); c.commit()
    assert medicoes.outra_metade(c, linha(ids["sinfra_reaj"]))["id"] == proj
    assert notas_envio.espera(c, linha(proj))["medicao_id"] == ids["sinfra_reaj"]


def test_reajuste_previsto_sem_pedido_nao_e_metade_do_projeto_mas_segue_da_execucao(svc):
    """Correcao de 09/12/2026: o reajuste previsto sem pedido (criado com as planilhas antigas, nunca espelhado) nao
    forma par com o projeto nem segura o envio dele; com pedido, forma. Com a execucao, nada mudou."""
    c, ids = svc
    proj, reaj = ids["sinfra_exec"], ids["sinfra_reaj"]
    linha = lambda mid: c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone()
    c.execute("UPDATE medicoes SET estado='prevista', valor_protocolado_centavos=NULL, nota_emitida_em=NULL WHERE id=?",
              (reaj,))
    c.commit()
    # execucao + reajuste previsto sem pedido: continua par, e a prevista segura
    assert medicoes.outra_metade(c, linha(proj))["id"] == reaj and medicoes.outra_metade(c, linha(reaj))["id"] == proj
    assert notas_envio.espera(c, linha(proj))["medicao_id"] == reaj
    _projeto(c, proj)
    assert medicoes.outra_metade(c, linha(proj)) is None and medicoes.outra_metade(c, linha(reaj)) is None
    assert notas_envio.espera(c, linha(proj)) is None
    notas_envio.recusar_se_espera(c, linha(proj))
    assert notas_envio.par(c, proj)["metades"] == [] and notas_envio.par(c, reaj)["metades"] == []
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["medicao_ids"] == [proj] and sinfra["situacao"] != "esperando"
    # previsto COM pedido: forma o par e segura
    c.execute("UPDATE medicoes SET valor_protocolado_centavos=1000 WHERE id=?", (reaj,)); c.commit()
    assert medicoes.outra_metade(c, linha(proj))["id"] == reaj and medicoes.outra_metade(c, linha(reaj))["id"] == proj
    assert notas_envio.espera(c, linha(proj))["medicao_id"] == reaj


def test_projeto_e_reajuste_em_envios_separados_sao_irmas(svc):
    """O registro por fora oferece a outra metade (`_irmas`) e o envio sem ela cobra a pendencia (`_irmas_fora`)."""
    c, ids = svc
    proj, reaj = ids["sinfra_exec"], ids["sinfra_reaj"]
    _projeto(c, proj)
    p_reaj = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [reaj])
    p_proj = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [proj])
    assert notas_envio.detalhe_envio(c, p_proj, hoje=HOJE)["pendencias"][0].startswith(
        "Reajuste da 23ª Medição (mesma competência) está em outro envio separado")
    c.execute("UPDATE protocolos SET situacao='descartado' WHERE id=?", (p_proj,)); c.commit()
    do_proj = next(x for x in _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"]) if x["medicao_ids"] == [proj])
    assert [i["medicao_id"] for i in do_proj["irmas"]] == [reaj]                  # o rascunho do reajuste: oferece
    assert notas_envio._descricao([dict(c.execute("SELECT * FROM medicoes WHERE id=?", (x,)).fetchone())
                                   for x in (proj, reaj)]) == "23ª medição de projeto + reajuste"
    assert "irma_fora" in [p["codigo"] for p in protocolo.previa_envio(c, [p_reaj], hoje=HOJE)["pendencias"]]


# --- issue #169: a FRC assinada do envio e' a da FRC vigente ----------------------------------------

def _mudar_a_frc(conn, mid):
    """As notas da FRC gerada deixam de ser as de agora: gerar de novo faz outra (sem mudanca, a assinada seguiria valendo)."""
    conn.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
    conn.commit()


def test_assinada_de_frc_anterior_recusa_o_envio(conn, usuario, consorcio14, _texto, tmp_path, monkeypatch):  # noqa: F811
    """Gate Sol na PR #168: as notas mudam, a FRC e' gerada de novo e a assinada anexada e' a da versao anterior. O
    item nao fica pronto e o servidor recusa o envio (bloqueio, sem justificativa possivel) antes de reservar."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cid, mid = consorcio14
    n = test_frc.ULTIMA + 1
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,))
    conn.commit()
    test_frc._assinar(conn, usuario, mid, _texto, f"FRC {n} assinada.pdf")
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid])
    assert notas_envio.detalhe_envio(conn, pid)["bloqueio"] is None
    _mudar_a_frc(conn, mid)
    frc.gerar(conn, usuario, mid, n)                       # FRC gerada de novo: a assinada anexada e' da anterior
    d = notas_envio.detalhe_envio(conn, pid)
    item = next(i for i in d["envio"]["itens"] if i["chave"] == f"frc:{mid}")
    assert item["estado"] == "falta" and d["envio"]["situacao"] == "bloqueado"
    assert "FRC assinada não é a da FRC vigente" in d["envio"]["aviso"]
    assert d["bloqueio"] == (f"14ª Medição: A FRC assinada anexada não é a da FRC nº {n} vigente: baixe a FRC "
                             "gerada, assine no DocuSign e anexe aqui")
    assert not [a for a in d["previa"]["anexos"] if a["origem"] == "frc"]          # a velha nao vai
    pv = protocolo.previa_envio(conn, [pid])
    with pytest.raises(protocolo.Bloqueio, match="não é a da FRC nº"):
        notas_envio.enviar(conn, usuario, pid, pv["para"] or ["orgao@exemplo.com.br"], pv["copia"], pv["assunto"],
                           pv["corpo"], "justificativa longa o bastante para passar", anexos_previa=pv["anexos"])
    p = conn.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    # a assinada da FRC vigente destrava, e so' ela vai no e-mail
    test_frc._assinar(conn, usuario, mid, _texto, f"FRC {n} assinada de novo.pdf")
    d = notas_envio.detalhe_envio(conn, pid)
    assert d["bloqueio"] is None
    assert [a["nome"] for a in d["previa"]["anexos"] if a["origem"] == "frc"] == [f"FRC {n} assinada de novo.pdf"]


def test_pdf_assinado_da_versao_anterior_com_o_mesmo_numero_e_recusado(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Revisor adversarial na PR #179 (critico 1): baixa a FRC nº N (v1) e assina; troca uma nota; "Gerar de novo"
    faz a v2 com o mesmo nº N. Anexar o PDF assinado da v1 e' recusado (o texto traz a nota velha); o da v2 entra."""
    cid, mid = consorcio14
    n = test_frc.ULTIMA + 1
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    v1 = test_frc._texto_da_frc(conn, mid)
    trocada = ("lotufo", 2290, *test_frc.NOTAS_FRC[2][2:])       # a nota de Cuiaba reemitida com outro numero
    test_frc._anexar(conn, usuario, mid, _texto, [trocada])
    assert frc.situacao(conn, mid)["frc"]["desatualizada"] is True
    with pytest.raises(ValueError, match="A nota 2290 espera o Validar"):      # a mais, ate' a substituida sair no RM
        frc.gerar(conn, usuario, mid, n)
    test_frc._cancelar_no_rm(conn, test_frc.NOTAS_FRC[2][1])
    frc.gerar(conn, usuario, mid, n)
    assert frc.situacao(conn, mid)["frc"]["numero"] == n and "2290" in test_frc._texto_da_frc(conn, mid)
    with pytest.raises(ValueError, match=f"Este PDF não é a FRC nº {n} vigente"):
        test_frc._assinar(conn, usuario, mid, _texto, f"FRC {n} v1 assinada.pdf", texto=v1)
    item, _ = test_frc._item_frc(conn, cid, mid)
    assert item["estado"] == "falta"
    test_frc._assinar(conn, usuario, mid, _texto, f"FRC {n} v2 assinada.pdf")
    assert test_frc._item_frc(conn, cid, mid)[0]["estado"] == "ok"


# --- rodada 4 da PR #179 (revisor adversarial na rodada 3) ---------------------------------------------------

def _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, nome):  # noqa: F811
    cid, mid = consorcio14
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,))
    conn.commit()
    doc = test_frc._assinar(conn, usuario, mid, _texto, nome)["documento_id"]
    return cid, mid, doc


def test_pacote_montado_com_a_assinada_velha_exige_montar_de_novo(conn, usuario, consorcio14, _texto, tmp_path,
                                                                   monkeypatch):  # noqa: F811
    """Critico: orgao com as notas DENTRO do pacote (familia mtpar). Assinada A (FRC v1) no pacote montado; a FRC e'
    gerada de novo e a assinada B (v2) anexada: o bloqueio da A some, mas o pacote ainda leva a A. O envio fica
    bloqueado ate' montar de novo; o pacote novo leva a B e libera."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cid, mid, velha = _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, "FRC v1 assinada.pdf")
    oid = conn.execute("SELECT orgao_id FROM contratos WHERE id=?", (cid,)).fetchone()[0]
    conn.execute("UPDATE orgaos SET familia='mtpar' WHERE id=?", (oid,))
    conn.commit()
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid], "301")
    assert "notas" in protocolo._contexto(conn, protocolo._linha(conn, pid))[2].partes
    protocolo.montar(conn, usuario["id"], pid)
    assert json.loads(protocolo._linha(conn, pid)["montado_frcs"]) == [velha]
    _mudar_a_frc(conn, mid)
    frc.gerar(conn, usuario, mid, test_frc.ULTIMA + 1)
    nova = test_frc._assinar(conn, usuario, mid, _texto, "FRC v2 assinada.pdf")["documento_id"]
    assert frc.assinada(conn, mid)["documento"]["id"] == nova
    assert protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) == protocolo.PACOTE_FRC_VELHA
    env = notas_envio.detalhe_envio(conn, pid)["envio"]
    assert env["situacao"] == "bloqueado" and "Pacote com a FRC assinada anterior" in env["aviso"]
    pv = protocolo.previa_envio(conn, [pid], hoje=HOJE)
    with pytest.raises(protocolo.Bloqueio, match="O pacote foi montado antes da FRC assinada que vale agora"):
        protocolo.enviar(conn, usuario, [pid], ["orgao@exemplo.com.br"], [], pv["assunto"], pv["corpo"],
                         "justificativa longa o bastante para passar", hoje=HOJE)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    protocolo.montar(conn, usuario["id"], pid)
    assert json.loads(protocolo._linha(conn, pid)["montado_frcs"]) == [nova]
    assert protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) is None


def test_frc_que_muda_durante_a_reserva_recusa_e_destrava(conn, usuario, consorcio14, _texto, tmp_path,
                                                          monkeypatch):  # noqa: F811
    """Aviso: a FRC fica desatualizada entre a previa e a reserva. A conferencia depois da reserva recusa antes do
    e-mail e destrava a reserva (senao o e-mail sairia sem a FRC assinada, que deixou de valer)."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cid, mid, _ = _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, "FRC assinada.pdf")
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid])
    pv = protocolo.previa_envio(conn, [pid])
    assert pv["bloqueio"] is None and [a for a in pv["anexos"] if a["origem"] == "frc"]
    reservar = protocolo.envio_reserva.reservar

    def no_meio(conn_, *a, **k):            # outra pessoa troca uma nota enquanto o envio reserva
        reservar(conn_, *a, **k)
        conn_.execute("UPDATE frcs SET notas='[]' WHERE medicao_id=? AND substituida_em IS NULL", (mid,))
    monkeypatch.setattr(protocolo.envio_reserva, "reservar", no_meio)
    with pytest.raises(protocolo.Bloqueio, match="As notas mudaram depois da FRC nº"):
        notas_envio.enviar(conn, usuario, pid, pv["para"] or ["orgao@exemplo.com.br"], pv["copia"], pv["assunto"],
                           pv["corpo"], "justificativa longa o bastante para passar", anexos_previa=pv["anexos"])
    p = conn.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_nota_trocada_durante_a_reserva_recusa_e_destrava(conn, usuario, consorcio14, _texto, tmp_path,
                                                         monkeypatch):  # noqa: F811
    """Issue #873 (segunda revisao da PR, rodada 2): com as notas dentro do pacote, a consorciada troca a nota entre a
    previa e a reserva. O anexo do e-mail e' o PDF do pacote, que nao muda, e a conferencia dos anexos nao ve a troca:
    a conferencia depois da reserva recusa antes do e-mail e destrava a reserva."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cid, mid = consorcio14
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)        # sem a assinada: so' a regra das notas
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,))
    conn.commit()
    _mtpar(conn, cid)
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid], "301")
    protocolo.montar(conn, usuario["id"], pid)
    pv = protocolo.previa_envio(conn, [pid], hoje=HOJE)
    assert pv["bloqueio"] is None
    reservar = protocolo.envio_reserva.reservar

    def no_meio(conn_, *a, **k):            # a nota trocada e' anexada enquanto o envio reserva
        reservar(conn_, *a, **k)
        rel, sha = arquivos.gravar_bytes("notas", _pdf("nota trocada"), "pdf")
        leitura = conn_.execute("SELECT leitura FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs' "
                                "ORDER BY id LIMIT 1", (mid,)).fetchone()[0]
        conn_.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, "
                      "sha256, tamanho, leitura) VALUES (?, 'operacao', 'nfs', 'NFSE trocada.pdf', '304', ?, ?, ?, 10, ?)",
                      (mid, sha, rel, sha, leitura))
    monkeypatch.setattr(protocolo.envio_reserva, "reservar", no_meio)
    with pytest.raises(protocolo.Bloqueio, match="As notas que vão ao órgão mudaram depois que o pacote foi montado"):
        protocolo.enviar(conn, usuario, [pid], ["orgao@exemplo.com.br"], [], pv["assunto"], pv["corpo"],
                         "justificativa longa o bastante para passar", hoje=HOJE,
                         confirmadas=[x["mensagem"] for x in pv["pendencias"]])
    p = conn.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("montado", None, None)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_irma_com_frc_que_bloqueia_nao_vai_no_registro_por_fora(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Aviso: onde medicao e reajuste vao juntos, a irma cuja FRC assinada bloqueia (aqui: reajuste sem espelho) nao
    se oferece nem entra no registro por fora, que contornaria o bloqueio do envio."""
    cid, mid, _ = _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, "FRC assinada.pdf")
    reaj = medicoes.criar(conn, 1, {"contrato_id": cid, "numero": 14, "tipo": "reajuste", "competencia": "2026-08"})
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (reaj,))
    conn.commit()
    assert frc.assinada(conn, reaj)["recusa"] == frc.SEM_ESPELHO
    c = protocolo._contrato(conn, cid)
    familia, _, o = protocolo._orgao(conn, c)
    m = dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())
    assert notas_envio._irmas(conn, c, familia, o, [m], HOJE) == []
    with pytest.raises(ValueError, match="não pode ir neste registro"):
        notas_envio._conferir_externo(conn, [mid, reaj], {reaj})


# --- rodada 5 da PR #179 (revisor adversarial na rodada 4) ---------------------------------------------------

def _mtpar(conn, cid):
    oid = conn.execute("SELECT orgao_id FROM contratos WHERE id=?", (cid,)).fetchone()[0]
    conn.execute("UPDATE orgaos SET familia='mtpar' WHERE id=?", (oid,))
    conn.commit()


def test_assinado_do_pacote_anterior_e_recusado_depois_de_montar_de_novo(conn, usuario, consorcio14, _texto,
                                                                         monkeypatch):  # noqa: F811
    """Critico: monta com a assinada A (FRC v1), troca uma nota, gera a v2, anexa B e monta de novo; o PDF assinado do
    pacote ANTERIOR (com a A) passa na semelhanca de paginas, mas nao traz a FRC vigente: o anexo e' recusado. O
    assinado do pacote de agora entra."""
    cid, mid, _ = _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, "FRC v1 assinada.pdf")
    _mtpar(conn, cid)
    n = test_frc.ULTIMA + 1
    v1 = test_frc._texto_da_frc(conn, mid)
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid], "301")
    protocolo.montar(conn, usuario["id"], pid)
    pacote_v1 = arquivos.caminho_seguro(protocolo._linha(conn, pid)["montado_arquivo"]).read_bytes()
    # a nota reemitida: a antiga (2284) cancelada no RM, como a sincronizacao a deixa, e a nova pega a saida dela
    # (#996: com a antiga ativa, a nova nao corresponde a nenhuma nota esperada e trava o envio)
    conn.execute("UPDATE notas_fiscais SET situacao='cancelada' WHERE numero_int=2284"); conn.commit()
    test_frc._anexar(conn, usuario, mid, _texto, [("lotufo", 2290, *test_frc.NOTAS_FRC[2][2:])])
    assert notas.a_validar(conn, mid) == []
    frc.gerar(conn, usuario, mid, n)
    v2 = test_frc._texto_da_frc(conn, mid)
    assert "2290" in v2 and "2290" not in v1
    test_frc._assinar(conn, usuario, mid, _texto, "FRC v2 assinada.pdf")
    carimbo = "\nDocuSign Envelope ID: 0A1B2C3D-0000-1111-2222-333344445555\n"
    # o texto de cada pacote como o DocuSign o devolve: o da FRC que ele leva (as notas de teste nao tem texto)
    textos = {pacote_v1: [v1 + carimbo]}
    monkeypatch.setattr(protocolo.leitura_pdf, "textos_por_pagina_com_limite", lambda pdf, teto=400: textos[pdf])
    # o pacote de agora ainda leva a A: assinar de novo nao resolve, a mensagem manda montar de novo
    with pytest.raises(ValueError, match="O pacote foi montado antes da FRC assinada que vale agora"):
        protocolo.receber_assinado(conn, usuario["id"], pid, pacote_v1)
    protocolo.montar(conn, usuario["id"], pid)
    pacote_v2 = arquivos.caminho_seguro(protocolo._linha(conn, pid)["montado_arquivo"]).read_bytes()
    textos[pacote_v2] = [v2 + carimbo]
    with pytest.raises(ValueError, match=f"O assinado não traz a FRC nº {n} vigente da 14ª Medição"):
        protocolo.receber_assinado(conn, usuario["id"], pid, pacote_v1)
    # os numeros e valores da v2 numa pagina que nao e' a da FRC (nota, carta) nao contam
    textos[b"fora"] = [v2.replace("FATURA DE RECEBIMENTO DE CONSÓRCIO", "NOTA FISCAL") + carimbo, v1 + carimbo]
    with pytest.raises(ValueError, match=f"O assinado não traz a FRC nº {n} vigente"):
        protocolo.receber_assinado(conn, usuario["id"], pid, b"fora")
    textos[b"digitalizado"] = ["", ""]
    with pytest.raises(ValueError, match="O assinado não tem texto para conferir a FRC"):
        protocolo.receber_assinado(conn, usuario["id"], pid, b"digitalizado")
    p = protocolo._linha(conn, pid)
    assert (p["situacao"], p["assinado_arquivo"]) == ("montado", None)
    # o pacote montado de novo entre a conferencia e a gravacao: a conferencia sob o lock recusa (issue #956: a
    # conferencia das paginas roda depois, em segundo plano; o "meio" e' a gravacao do arquivo, antes do lock)
    gravar = protocolo.arquivos.gravar_bytes

    def no_meio(*a):
        conn.execute("UPDATE protocolos SET montado_sha256='outro' WHERE id=?", (pid,))
        conn.commit()
        return gravar(*a)
    monkeypatch.setattr(protocolo.arquivos, "gravar_bytes", no_meio)
    with pytest.raises(ValueError, match="O pacote foi montado de novo enquanto o assinado era conferido"):
        protocolo.receber_assinado(conn, usuario["id"], pid, pacote_v2)
    monkeypatch.setattr(protocolo.arquivos, "gravar_bytes", gravar)
    conn.execute("UPDATE protocolos SET montado_sha256=? WHERE id=?", (p["montado_sha256"], pid))
    conn.commit()
    d = protocolo.receber_assinado(conn, usuario["id"], pid, pacote_v2)
    assert d["situacao"] == "assinado" and protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) is None


def test_pacote_sem_a_frc_assinada_pede_montar_de_novo(conn, usuario, consorcio14, _texto):  # noqa: F811
    """Sugestao: pacote montado antes de qualquer assinada, ou de antes da migracao 041 (montado_frcs NULL), nao
    leva a assinada que vale: bloqueio com a mensagem de pacote SEM a FRC (nao "leva a anterior")."""
    cid, mid = consorcio14
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    conn.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,))
    conn.commit()
    _mtpar(conn, cid)
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid], "301")
    protocolo.montar(conn, usuario["id"], pid)                 # sem assinada: o pacote vai sem FRC
    assert json.loads(protocolo._linha(conn, pid)["montado_frcs"]) == []
    doc = test_frc._assinar(conn, usuario, mid, _texto, "FRC assinada.pdf")["documento_id"]
    assert protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) == protocolo.PACOTE_SEM_FRC
    env = notas_envio.detalhe_envio(conn, pid)["envio"]
    assert env["situacao"] == "bloqueado" and "Pacote sem a FRC assinada: monte de novo" in env["aviso"]
    protocolo.montar(conn, usuario["id"], pid)
    assert json.loads(protocolo._linha(conn, pid)["montado_frcs"]) == [doc]
    assert protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) is None
    conn.execute("UPDATE protocolos SET montado_frcs=NULL WHERE id=?", (pid,))      # montado antes da 041
    conn.commit()
    assert protocolo.bloqueio(conn, protocolo._linha(conn, pid), HOJE) == protocolo.PACOTE_SEM_FRC


def test_anexo_que_muda_de_tamanho_durante_a_reserva_recusa_e_destrava(conn, usuario, consorcio14, _texto, tmp_path,
                                                                       monkeypatch):  # noqa: F811
    """Sugestao: sem `anexos_previa` (rota generica de protocolos), uma nota que muda de tamanho entre a previa e a
    reserva recusa com AnexosMudaram depois da reserva e destrava antes de qualquer e-mail."""
    monkeypatch.setenv("DASH_GRAPH_SIMULADOR", str(tmp_path / "sim"))
    cid, mid, _ = _consorcio_nota_emitida(conn, usuario, consorcio14, _texto, "FRC assinada.pdf")
    pid = notas_envio.iniciar(conn, usuario["id"], cid, [mid])
    pv = protocolo.previa_envio(conn, [pid], hoje=HOJE)
    assert pv["bloqueio"] is None and [a for a in pv["anexos"] if a["origem"] == "nota"]
    nota = conn.execute("SELECT arquivo FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs' ORDER BY id "
                        "LIMIT 1", (mid,)).fetchone()[0]
    reservar = protocolo.envio_reserva.reservar

    def no_meio(conn_, *a, **k):            # o arquivo da nota muda enquanto o envio reserva
        reservar(conn_, *a, **k)
        caminho = arquivos.caminho_seguro(nota)
        caminho.write_bytes(caminho.read_bytes() + b"\n% mais")
    monkeypatch.setattr(protocolo.envio_reserva, "reservar", no_meio)
    with pytest.raises(protocolo.AnexosMudaram):
        protocolo.enviar(conn, usuario, [pid], ["orgao@exemplo.com.br"], [], pv["assunto"], pv["corpo"],
                         "justificativa longa o bastante para passar", hoje=HOJE)
    p = conn.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert tuple(p) == ("rascunho", None, None)
    assert conn.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0


def test_a_enviar_mostra_se_o_envio_comecado_esta_reservado(api):
    """So' leitura: a pagina da medicao oferece 'Liberar envio preso' apenas com reserva de fato."""
    cl, c, ids = api
    sinfra, = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    assert sinfra["protocolo_id"] is None and sinfra["envio_reservado_em"] is None
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": sinfra["medicao_ids"]}).json()["protocolo_id"]
    sinfra, = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    assert sinfra["protocolo_id"] == pid and sinfra["envio_reservado_em"] is None
    c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now') WHERE id=?", (pid,)); c.commit()
    sinfra, = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])
    assert sinfra["envio_reservado_em"] is not None


# --- issue #360: aguardando pagamento mostra o aprovado, senao o pedido ------------------------------

def _protocolar(c, mid, pedido, aprovado=None, origem="manual"):
    c.execute("UPDATE medicoes SET estado='protocolada', valor_protocolado_centavos=?, valor_protocolado_origem=?, "
              "valor_atestado_centavos=? WHERE id=?", (pedido, origem, aprovado, mid))
    c.commit()


def test_aguardando_pagamento_mostra_o_aprovado_senao_o_pedido(api):
    cl, c, ids = api
    _protocolar(c, ids["mtpar_exec"], 1234567, aprovado=1200001)       # pedido R$ 12.345,67, aprovado R$ 12.000,01
    _protocolar(c, ids["mtpar_reaj"], 98765)                           # sem aprovado: o pedido, R$ 987,65
    ag = {x["medicao_id"]: x["valor_centavos"] for x in cl.get("/api/notas/aguardando-pagamento").json()}
    assert ag[ids["mtpar_exec"]] == 1200001
    assert ag[ids["mtpar_reaj"]] == 98765


def test_total_do_aguardando_pagamento_bate_com_o_resumo_das_medicoes(svc):
    c, ids = svc
    _protocolar(c, ids["mtpar_exec"], 1234567, aprovado=1200001)
    _protocolar(c, ids["sinfra_exec"], 1234567, aprovado=1111111)
    _protocolar(c, ids["sinfra_reaj"], 33333)                          # par medicao + reajuste: uma linha no resumo
    _protocolar(c, ids["vg_exec"], 1000001, origem="espelho")          # pedido do espelho, sem aprovado
    total = sum(x["valor_centavos"] for x in notas_envio.aguardando_pagamento(c))
    linhas = medicoes.linhas_em_andamento(c, HOJE)
    assert total == sum(x["valor_centavos"] for x in linhas if x["situacao"] == "aguardando-pagamento")
    assert total == 1200001 + 1111111 + 33333 + 1000001


def test_montar_de_novo_liberado_quando_todo_motivo_e_de_montar_de_novo(svc, monkeypatch):
    """Issue #448 (item 4): a FRC velha no pacote e o termo mudado pedem, os dois, montar de novo; o botao fica
    liberado. Motivo que montar de novo nao resolve (FRC assinada recusada) continua segurando."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_reaj"]], "361")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True)
    _com_termo(c, ids["mtpar"])
    monkeypatch.setattr(protocolo, "frc_recusadas", lambda conn, p: [protocolo.PACOTE_FRC_VELHA])
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert protocolo.PACOTE_FRC_VELHA in d["bloqueio"] and protocolo.APOSTILAMENTO_MUDOU in d["bloqueio"]
    assert (d["remontar"], d["remontar_liberado"]) == (True, True)
    monkeypatch.setattr(protocolo, "frc_recusadas", lambda conn, p: ["14ª Medição: a FRC assinada não é a vigente"])
    assert notas_envio.detalhe_envio(c, pid, hoje=HOJE)["remontar_liberado"] is False


def test_tela_de_envio_recebe_o_texto_da_carta_legivel(svc):
    """Issue #448 (item 2): o texto da carta que a API devolve nao traz o marcador {apostilamento} cru."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "362")
    corpo = notas_envio.detalhe_envio(c, pid, hoje=HOJE)["carta"]["corpo"]
    assert "{apostilamento}" not in corpo and protocolo.MARCADOR_NA_TELA in corpo


def test_pacote_sem_o_texto_guardado_mostra_montar_de_novo(svc):
    """Issue #448 (revisor e gate Sol, rodada 1): no "Enviar a nota", o pacote montado antes desta versao (sem o
    texto guardado) mostra o motivo e libera o "Montar de novo", que guarda o texto."""
    c, ids = svc
    pid = notas_envio.iniciar(c, ids["uid"], ids["mtpar"], [ids["mtpar_exec"]], "362")
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True)
    c.execute("UPDATE audit_log SET depois=json_remove(depois, '$.corpo') WHERE acao='protocolo.montar'")
    c.commit()
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["bloqueio"], d["remontar"], d["remontar_liberado"]) == (protocolo.TEXTO_NAO_GUARDADO, True, True)
    protocolo.montar(c, ids["uid"], pid, refazer_texto=True)
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert (d["bloqueio"], d["remontar"]) == (None, False)


# --- issue #562: nota divergente do espelho no envio ---------------------------------------------------------------

def _nota_com_conferencia(c, mid, numero, conferencia):
    """Nota da Lotufo lida do PDF da medicao, alocada a ela com a conferencia gravada (como notas._vincular a grava)."""
    nid = c.execute("INSERT INTO notas_fiscais (coligada, numero, numero_int, valor_centavos, conferencia, origem, documento_id) "
                    "VALUES (1,?,?,?,?,'pdf',(SELECT id FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'))",
                    (str(numero), numero, 18017069, json.dumps(conferencia), mid)).lastrowid
    c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) "
              "VALUES (?,?,?,'manual','teste')", (mid, nid, 18017069))
    c.commit()
    return nid


DIVERGE = [{"campo": "valor", "espelho": 14800001, "nota": 18017069, "grau": "divergente"},
           {"campo": "iss", "espelho": 296000, "nota": 360341, "grau": "divergente"},
           {"campo": "inss", "espelho": 162800, "nota": 162801, "grau": "arredondamento"}]


NF_A_VALIDAR = "23ª Medição: a NF 2275 espera o Validar no passo Notas"


def _a_validar(monkeypatch, *mids, grupo=2):
    """Issue #996: a nota 2275 das medicoes dadas espera o "Validar" do passo Notas (a regra mora em
    `notas.a_validar`, testada em test_nota_da_resposta; aqui se testa o envio)."""
    from app import notas
    item = {"nota_id": 1, "numero": 2275, "emissao": None, "valor_centavos": 18017069, "grupo": grupo,
            "pela_resposta": False, "diferencas": DIVERGE}
    monkeypatch.setattr(notas, "a_validar", lambda conn, mid: [item] if mid in mids else [])


def test_envio_com_nota_a_validar_trava_e_validada_sai_sem_motivo(api, monkeypatch):
    """Issue #996 (no lugar do motivo escrito da #562): a nota que espera o "Validar" trava o envio pelo sistema, no
    servidor; validada, o envio sai sem pedir motivo, e a nota divergente nao e' mais pendencia."""
    cl, c, ids = api
    _nota_com_conferencia(c, ids["sinfra_exec"], 2275, DIVERGE)
    _a_validar(monkeypatch, ids["sinfra_exec"])
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert NF_A_VALIDAR in d["bloqueio"] and d["pendencias"] == [] and d["exige_justificativa"] is False
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 409 and NF_A_VALIDAR in r.text, r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    _a_validar(monkeypatch)                         # validada
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None and d["pendencias"] == [] and d["exige_justificativa"] is False
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 200, r.text


def test_envio_separado_espera_o_validar_da_nota_da_outra_metade(api, monkeypatch):
    """Issue #1014: onde o orgao junta (SINFRA), a medicao separada do reajuste no envio nao sai enquanto a nota do
    reajuste espera o "Validar"; a lista e a trava sob o lock dizem qual. A liberacao sem a outra metade solta."""
    cl, c, ids = api
    _nota_com_conferencia(c, ids["sinfra_reaj"], 2275, DIVERGE)
    _a_validar(monkeypatch, ids["sinfra_reaj"])
    reaj = medicoes.titulo(c.execute("SELECT * FROM medicoes WHERE id=?", (ids["sinfra_reaj"],)).fetchone())
    falta = f"{reaj}: a NF 2275 espera o Validar no passo Notas"
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [
        ids["sinfra_exec"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert falta in d["bloqueio"], d["bloqueio"]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 409 and falta in r.text, r.text
    assert c.execute("SELECT COUNT(*) FROM envios").fetchone()[0] == 0
    # a liberacao dada quando o reajuste ainda esperava as notas (`liberar_sem_a_outra`) continua valendo
    with db.mutacao(c):
        auditoria.registrar(c, 1, notas_envio.LIBERACAO, "medicao", ids["sinfra_exec"], None,
                            {"justificativa": "notas do reajuste presas no faturamento"})
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] is None, d["bloqueio"]


def test_nota_da_outra_metade_no_grupo_3_nao_segura_o_envio(svc, monkeypatch):
    """Issue #1014, segunda revisao: a nota do reajuste que o "Validar" recusa (grupo 3) volta ao faturamento; a
    medicao pronta sai sem ela, como antes, e nao fica presa sem saida."""
    c, ids = svc
    _a_validar(monkeypatch, ids["sinfra_reaj"], grupo=3)
    m = dict(c.execute("SELECT * FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone())
    assert notas_envio.com_a_outra_metade(c, [m]) == [m]
    _a_validar(monkeypatch, ids["sinfra_reaj"], grupo=2)
    assert [x["id"] for x in notas_envio.com_a_outra_metade(c, [m])] == [ids["sinfra_exec"], ids["sinfra_reaj"]]


def test_envio_na_mtpar_nao_espera_a_nota_da_outra_metade(svc, monkeypatch):
    """Issue #1014: onde cada nota vai no seu e-mail (MT-PAR), a nota do reajuste a validar nao segura a da medicao."""
    c, ids = svc
    _a_validar(monkeypatch, ids["mtpar_reaj"])
    m = dict(c.execute("SELECT * FROM medicoes WHERE id=?", (ids["mtpar_exec"],)).fetchone())
    assert notas_envio.com_a_outra_metade(c, [m]) == [m]


def test_nota_so_com_arredondamento_nao_pede_confirmacao(svc):
    c, ids = svc
    _nota_com_conferencia(c, ids["sinfra_exec"], 2276, [DIVERGE[2]])
    pid = notas_envio.iniciar(c, ids["uid"], ids["sinfra"], [ids["sinfra_exec"], ids["sinfra_reaj"]])
    d = notas_envio.detalhe_envio(c, pid, hoje=HOJE)
    assert d["pendencias"] == [] and d["exige_justificativa"] is False
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert [(x["numero"], x["campo"], x["grau"]) for x in sinfra["divergencias"]] == [(2276, "inss", "arredondamento")]


def test_registro_por_fora_com_nota_a_validar_pede_so_a_confirmacao(api, monkeypatch):
    """Issue #996: no registro por fora (o e-mail ja' saiu), a nota que espera o "Validar" entra no ATENÇÃO e passa
    com a confirmacao, sem motivo escrito (o `motivo_divergencia` da #562 saiu)."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _nota_com_conferencia(c, mid, 2275, DIVERGE)
    _a_validar(monkeypatch, mid)
    r = _fora(cl, mid)
    det = r.json()["detail"]
    assert r.status_code == 422 and det["codigo"] == "CONFIRMAR_PENDENCIAS" and det["pendencias"] == [NF_A_VALIDAR], r.text
    _sem_registro(c, mid)
    assert _fora(cl, mid, confirmadas=[NF_A_VALIDAR]).status_code == 200
    conf = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='protocolo.envio_confirmado'").fetchone()[0])
    assert conf == {"pendencias": [NF_A_VALIDAR]}
    ext = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert "motivo_divergencia" not in ext


def test_registro_por_fora_sem_orgao_tambem_lista_a_nota_a_validar(api, monkeypatch):
    """Issue #562 (gate Sol, rodada 1 da PR #581), desde a #996 com a nota que espera o "Validar"."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    c.execute("UPDATE contratos SET orgao_id=NULL WHERE id=?", (ids["mtpar"],)); c.commit()
    _a_validar(monkeypatch, mid)
    r = _fora(cl, mid)
    assert r.status_code == 422 and r.json()["detail"]["pendencias"] == [NF_A_VALIDAR], r.text


def test_protocolo_feito_fora_com_nota_a_validar_exige_assumir_e_justificar(api, monkeypatch):
    """Issue #562 (revisor, rodada 1 da PR #581): o "Registrar protocolo feito fora" da medicao tambem trava; desde a
    #996 com a nota que espera o "Validar". So' passa assumido e justificado (a regra geral do registro a' mao)."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    _a_validar(monkeypatch, mid)
    r = cl.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-09-15"})
    assert r.status_code == 422 and NF_A_VALIDAR in r.text, r.text
    motivo = "protocolada no balcao com a NF substituta a caminho"
    r = cl.post(f"/api/medicoes/{mid}/protocolo", json={"data": "2026-09-15", "apesar_das_pendencias": True,
                                                        "justificativa": motivo})
    assert r.status_code == 201, r.text
    assert r.json()["ressalva"]["pendencias"] == [NF_A_VALIDAR]


def test_irma_com_nota_divergente_traz_a_conferencia_e_o_registro_por_fora_so_confirma(api, monkeypatch):
    """Issue #562 (revisor, rodada 2 da PR #581): na SINFRA a irma (reajuste) fora do envio com a nota divergente vem com
    a conferencia na lista; desde a #996, registrada junto, a nota que espera o "Validar" so' pede a confirmacao."""
    cl, c, ids = api
    c.execute("UPDATE medicoes SET competencia='2026-08' WHERE id=?", (ids["sinfra_reaj"],)); c.commit()
    _nota_com_conferencia(c, ids["sinfra_reaj"], 2275, DIVERGE)
    sinfra = next(x for x in _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
                  if x["medicao_ids"] == [ids["sinfra_exec"]])
    irma, = sinfra["irmas"]
    assert [(d["numero"], d["campo"], d["grau"]) for d in irma["divergencias"]] == [
        (2275, "valor", "divergente"), (2275, "iss", "divergente"), (2275, "inss", "arredondamento")]
    _a_validar(monkeypatch, ids["sinfra_reaj"])
    assert not _pendencias_fora(cl, ids["sinfra_exec"])
    previa = _pendencias_fora(cl, ids["sinfra_exec"], irmas=[ids["sinfra_reaj"]])
    base = {"medicao_ids": [str(ids["sinfra_exec"])], "irma_ids": [str(ids["sinfra_reaj"])], "enviado_em": "2026-09-15",
            "observacao": "Pelo Outlook, ao fiscal do contrato"}
    r = cl.post("/api/notas/envio-externo", data=base)
    pend = r.json()["detail"]["pendencias"]
    assert r.status_code == 422 and "Reajuste da 23ª Medição: a NF 2275 espera o Validar no passo Notas" in pend, r.text
    assert [i["mensagem"] for i in previa] == pend
    r = cl.post("/api/notas/envio-externo", data={**base, "confirmadas": pend})
    assert r.status_code == 200, r.text


def _par_absorvido(c, cid):
    """Issue #589: reajuste 24 (-R$ 10,01, criado ANTES, id menor) absorvido pelo espelho da execucao 24, as duas
    com nota emitida; so' a execucao tem a nota."""
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "nota_emitida_em) VALUES (?, 24, 'reajuste', '2026-09', 'nota_emitida', -1001, '2026-09-15')", (cid,))
    rj = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    c.execute("INSERT INTO medicoes (contrato_id, numero, tipo, competencia, estado, valor_protocolado_centavos, "
              "nota_emitida_em) VALUES (?, 24, 'execucao', '2026-09', 'nota_emitida', 100001, '2026-09-15')", (cid,))
    ex = c.execute("SELECT MAX(id) FROM medicoes").fetchone()[0]
    rel, sha = arquivos.gravar_bytes("notas", _pdf("NFS-e 2499"), "pdf")
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, "
              "sha256, tamanho) VALUES (?,?,?,?,?,?,?,?,?)",
              (ex, "operacao", "nfs", "NFS 2499.pdf", "2499", f"pdf:{sha}", rel, sha, 10))
    eid = c.execute("INSERT INTO espelhos (contrato_id, numero, competencia, versao, situacao, entradas, saidas, "
                    "regra_sha256, criado_por) VALUES (?, 24, '2026-09', 1, 'vigente', '{}', '[]', 'x', 1)",
                    (cid,)).lastrowid
    c.execute("INSERT INTO espelho_medicoes (espelho_id, medicao_id, valor_centavos, valor_com_sinal_centavos) "
              "VALUES (?,?,100001,100001), (?,?,NULL,-1001)", (eid, ex, eid, rj))
    c.commit()
    return ex, rj


def test_registro_por_fora_com_o_reajuste_absorvido_antes_da_execucao_protocola_uma_vez(api):
    """Revisor da PR #608 (aviso 3): o reajuste absorvido (id menor que a execucao) nao se protocola sozinho; o que ja'
    tem o protocolo daquele dia (registrado antes, pelo caminho antigo) nao ganha outra linha quando a execucao e'
    registrada por fora."""
    cl, c, ids = api
    ex, rj = _par_absorvido(c, ids["sinfra"])
    with pytest.raises(ValueError, match="Este reajuste acompanha a execução nº 24: faça a ação na execução"):
        medicoes.registrar_protocolo(c, 1, rj, "2026-09-15", "CT-1", None, "manual", apesar_das_pendencias=True,
                                     justificativa="registrado por fora pelo Outlook")
    with pytest.raises(ValueError, match="acompanha a execução nº 24"):
        medicoes.mudar_estado(c, 1, rj, "cancelada", "lançado errado")
    # o reajuste ja' protocolado no mesmo dia antes da execucao (como fazia o registro antes desta correcao)
    c.execute("UPDATE medicoes SET estado='protocolada', congelada=1 WHERE id=?", (rj,))
    c.execute("INSERT INTO medicao_protocolos (medicao_id, data, numero_oficio, origem) "
              "VALUES (?, '2026-09-15', 'CT-360-LT-2026', 'manual')", (rj,))
    c.commit()
    r = cl.post("/api/notas/envio-externo",
                data={"enviado_em": "2026-09-15", "observacao": "Enviado pelo Outlook", "medicao_ids": [str(ex)],
                      "numero_oficio": "360"})
    assert r.status_code == 200, r.text
    for mid in (ex, rj):
        assert c.execute("SELECT estado FROM medicoes WHERE id=?", (mid,)).fetchone()[0] == "protocolada"
        assert c.execute("SELECT COUNT(*) FROM medicao_protocolos WHERE medicao_id=? AND etapa='nota'",
                         (mid,)).fetchone()[0] == 1


@pytest.mark.parametrize("orgao", ["sinfra", "mtpar"])
def test_o_envio_da_execucao_que_absorveu_o_reajuste_vale_o_liquido(api, orgao):
    """A nota saiu com o desconto (R$ 990,00). Onde o orgao recebe cada nota num e-mail (MT-PAR), o envio da execucao dizia o
    valor dela sem ele."""
    _, c, ids = api
    ex, _ = _par_absorvido(c, ids[orgao])
    do_par, = [x for x in _por_contrato(notas_envio.a_enviar(c, HOJE), ids[orgao]) if ex in x["medicao_ids"]]
    outras = sum(r[0] for r in c.execute("SELECT valor_protocolado_centavos FROM medicoes WHERE id IN "
                                         f"({','.join('?' * len(do_par['medicao_ids']))}) AND numero<>24", do_par["medicao_ids"]))
    assert do_par["valor_centavos"] == outras + 990_00


def test_reajuste_absorvido_nao_e_oferecido_como_irma(api):
    """Revisor da PR #608 (aviso 3): na SINFRA, o reajuste negativo absorvido nao aparece como irma da execucao."""
    from app import protocolo
    cl, c, ids = api
    ex, rj = _par_absorvido(c, ids["sinfra"])
    contrato = protocolo._contrato(c, ids["sinfra"])
    familia, _, o = protocolo._orgao(c, contrato)
    ms = [dict(c.execute("SELECT * FROM medicoes WHERE id=?", (ex,)).fetchone())]
    assert notas_envio._irmas(c, contrato, familia, o, ms, HOJE) == []


def test_envio_que_junta_diz_o_numero_das_notas_e_de_qual_nota_falta_o_pdf(svc):
    """Visto no passo "Envio da nota" sobre o volume real: as notas saiam so' como "NF", sem numero, e o cartao dizia
    "Falta a nota fiscal" enquanto o passo Notas contava as duas notas do reajuste. O PDF que a leitura nao entendeu
    leva o numero da nota ligada a ele ou fica fora do envio ate a identificacao. A medicao sem PDF lista as notas
    ja' ligadas a ela, uma a uma, com o numero como a nota o traz."""
    c, ids = svc
    ex, rj = ids["sinfra_exec"], ids["sinfra_reaj"]
    c.execute("UPDATE medicao_documentos SET numero_nf=NULL WHERE medicao_id=?", (ex,))        # PDF sem leitura
    c.execute("DELETE FROM medicao_documentos WHERE medicao_id=?", (rj,))                      # reajuste: sem PDF
    for k, (numero, valor) in enumerate((("000009019", 700_001), ("000009024", 299_999))):   # mas com as notas do RM
        nid = c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, emissao, valor_centavos, situacao, codtmv) "
                        "VALUES (1, ?, ?, '2026-09-16', ?, 'ativa', '2.2.01')", (9100 + k, numero, valor)).lastrowid
        c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) "
                  "VALUES (?, ?, ?, 'manual', 't')", (rj, nid, valor))
    c.commit()
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert sinfra["notas"] == []  # nao encaminha o PDF sem identificacao
    item = next(i for i in sinfra["itens"] if i["chave"] == "notas")
    assert item["estado"] == "falta" and sinfra["situacao"] == "pendente"
    assert item["sem_pdf"] == [
        {"natureza": "execucao", "medicao_id": ex, "numero": None, "valor_centavos": None},
        {"natureza": "reajuste", "medicao_id": rj, "numero": "9019", "valor_centavos": 700_001},
        {"natureza": "reajuste", "medicao_id": rj, "numero": "9024", "valor_centavos": 299_999}]
    # o PDF ligado a uma nota (a leitura manual, ou a nota lida do proprio PDF) leva o numero dela
    doc = c.execute("SELECT id FROM medicao_documentos WHERE medicao_id=?", (ex,)).fetchone()[0]
    c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, emissao, valor_centavos, situacao, codtmv, documento_id) "
              "VALUES (1, 9200, '000009023', '2026-09-15', 1000000, 'ativa', '2.2.01', ?)", (doc,))
    # sem nota ligada nem PDF: uma linha so', sem numero (falta a nota mesmo)
    c.execute("UPDATE nf_alocacoes SET desfeita_em='2026-09-17' WHERE medicao_id=?", (rj,))
    c.commit()
    sinfra, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["sinfra"])
    assert [n["numero"] for n in sinfra["notas"]] == ["9023"]
    # issue #925: e o valor da nota ligada ao PDF, para a lista de anexos do passo; sem nota ligada, nulo
    assert [n["valor_centavos"] for n in sinfra["notas"]] == [1000000]
    assert next(i for i in sinfra["itens"] if i["chave"] == "notas")["sem_pdf"] == [
        {"natureza": "reajuste", "medicao_id": rj, "numero": None, "valor_centavos": None}]
    # com o PDF de todas, nada falta
    pronto, = _por_contrato(notas_envio.a_enviar(c, HOJE), ids["vg"])
    assert next(i for i in pronto["itens"] if i["chave"] == "notas")["sem_pdf"] == []


def test_recarregar_no_meio_do_envio_pesado_mostra_o_andamento_sem_duplicar_nem_perder(api, tmp_path, monkeypatch):
    """Issue #1018: o pedido que envia segue no servidor quando a aba recarrega. Enquanto ele sobe os anexos, a tela
    que abre de novo le o andamento (na lista e na rota de andamento) em vez de "envio retido"; o novo clique em Enviar
    e' recusado pela reserva; no fim sai UM e-mail, registrado, e o andamento some."""
    cl, c, ids = api
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    subindo, solta = threading.Event(), threading.Event()
    original = correio.CorreioSimulado.enviar

    def lento(self, para, copia, assunto, corpo_html, anexos, **k):
        andamento_envio.passo(andamento_envio.ANEXOS, 5, len(anexos), anexos[0][0], 100, 1000)
        subindo.set()
        assert solta.wait(10)
        return original(self, para, copia, assunto, corpo_html, anexos, **k)

    monkeypatch.setattr(correio.CorreioSimulado, "enviar", lento)
    respostas = []
    t = threading.Thread(target=lambda: respostas.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))))
    t.start()
    try:
        assert subindo.wait(10)
        # a aba recarregada: a lista e a rota de andamento mostram o envio andando, nao o retido
        x = cl.get(f"/api/notas/envio/{pid}/andamento").json()
        assert x["enviado"] is False and x["envio_reservado_em"]
        assert (x["andamento"]["fase"], x["andamento"]["anexo"]) == ("anexos", 5)
        item = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])[0]
        assert item["envio_reservado_em"] and item["envio_andamento"]["anexo"] == 5
        # o clique de novo nao manda o segundo e-mail
        r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
        assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO", r.text
        assert cl.get(f"/api/notas/envio/{pid}/andamento").json()["andamento"]["anexo"] == 5
    finally:
        solta.set()
        t.join(20)
    assert respostas[0].status_code == 200, respostas[0].text
    assert len(list((tmp_path / "sim" / "enviados").glob("*.json"))) == 1
    x = cl.get(f"/api/notas/envio/{pid}/andamento").json()
    assert x == {"andamento": None, "enviado": True, "envio_reservado_em": None}


# --- PDF de nota anexado que o leitor nao entendeu ---------------------------------------------------

def test_pdf_de_nota_sem_leitura_fica_fora_do_envio_com_aviso_e_confirmacao(api, tmp_path):
    """O PDF anexado sem numero lido nem digitado nao vai ao orgao (nao se sabe de que nota e'). O passo do envio e a
    janela dizem qual ficou de fora, e o e-mail so' sai com a confirmacao. Digitados os dados, ele vai."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    r = cl.post(f"/api/medicoes/{mid}/notas", files={"arquivo": ("NFS nova.pdf", _pdf("NOTA FISCAL DE LEIAUTE NOVO"), "application/pdf")})
    assert r.status_code == 201 and not r.json()["leitura"]["ok"]
    documento_id = r.json()["documento_id"]
    envio, = [x for x in cl.get("/api/notas/a-enviar").json()["envios"] if x["medicao_ids"] == [mid]]
    item = next(i for i in envio["itens"] if i["chave"] == "notas")
    assert (envio["situacao"], envio["aviso"], item["estado"]) == ("pendente", "PDF de nota sem leitura", "falta")
    assert item["detalhe"].endswith("; PDF sem leitura: NFS nova.pdf")
    assert item["sem_leitura"] == [{"arquivo": "NFS nova.pdf", "natureza": "execucao", "medicao_id": mid, "outra_empresa": False}]
    assert item["sem_pdf"] == []
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    protocolo.montar(c, 1, pid, hoje=HOJE)
    d = cl.get(f"/api/notas/envio/{pid}").json()
    aviso, = [x["mensagem"] for x in d["pendencias_itens"] if x["codigo"] == "nota_sem_leitura"]
    assert aviso == ("23ª Medição: o PDF NFS nova.pdf não foi lido e não vai no e-mail. Informe o número, a data e o valor "
                     "dele no passo Notas")
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422 and aviso in r.json()["detail"]["pendencias"]
    assert not list((tmp_path / "sim").glob("enviados/*.json"))
    faltas = notas_envio.faltas_externo(c, [dict(c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())], HOJE)
    # o registro por fora diz so' o que o sistema sabe: o e-mail ja' saiu, e o PDF pode ter ido nele
    texto = " ".join(x["mensagem"] for x in faltas)
    assert "PDF sem leitura: NFS nova.pdf" in texto and "ão vai" not in texto
    r = cl.post(f"/api/medicoes/{mid}/notas/manual", json={"documento_id": documento_id, "numero": 9024, "emissao": "2026-09-15",
                                                           "valor": "2.999,99"})
    assert r.status_code == 200, r.text
    envio, = [x for x in cl.get("/api/notas/a-enviar").json()["envios"] if x["medicao_ids"] == [mid]]
    item = next(i for i in envio["itens"] if i["chave"] == "notas")
    assert item["sem_leitura"] == [] and "9024" in item["detalhe"]
    assert not [x for x in protocolo.pendencias(c, protocolo._linha(c, pid), HOJE) if x["codigo"] == "nota_sem_leitura"]
    # a carta montada antes de digitar nao tem a nota: o envio pede montar de novo, e a nova a leva
    assert envio["situacao"] == "bloqueado" and "monte de novo" in envio["aviso"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["remontar"] and protocolo.PACOTE_NOTAS_MUDARAM in d["bloqueio"]
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"])).status_code == 409
    assert not list((tmp_path / "sim").glob("enviados/*.json"))
    protocolo.montar(c, 1, pid, hoje=HOJE)
    assert not cl.get(f"/api/notas/envio/{pid}").json()["remontar"]
    texto = " ".join(protocolo.assinatura.textos(protocolo._bytes(protocolo._linha(c, pid)["montado_arquivo"])))
    assert "NOTA FISCAL DE LEIAUTE NOVO" in texto


def test_consorcio_completo_nao_avisa_do_pdf_sem_leitura_que_a_frc_dispensa(conn, usuario, consorcio14, _texto):  # noqa: F811
    """docs/adr/0017: com todas as notas esperadas anexadas, o rascunho que sobra fica fora sem pendencia. Enquanto falta
    nota, ele pode ser a que falta: avisa."""
    _, mid = consorcio14
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC[1:])
    _texto("rascunho sem numero")
    notas.anexar_pdf(conn, usuario, mid, _pdf("RASCUNHO"), "rascunho.pdf")
    ms = [dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())]
    aviso, = protocolo.notas_sem_leitura(conn, ms)
    # digitar cria a nota da propria empresa: a de outra consorciada so' entra na FRC pelo PDF que o sistema le
    assert aviso["mensagem"] == (
        "14ª Medição: o PDF rascunho.pdf não foi lido e não vai no e-mail. Se é a nota da Lotufo, informe o número, a data e "
        "o valor dele no passo Notas. Se é a de outra consorciada, anexe o PDF original dela")
    # quem ja' respondeu no passo Notas nao e' perguntado de novo: so' falta o PDF que o sistema le
    notas.dizer_de_outra_empresa(conn, usuario, mid, conn.execute("SELECT MAX(id) FROM medicao_documentos").fetchone()[0])
    aviso, = protocolo.notas_sem_leitura(conn, ms)
    assert aviso["outra_empresa"] and aviso["mensagem"] == (
        "14ª Medição: o PDF rascunho.pdf não foi lido e não vai no e-mail. É de outra empresa do consórcio: anexe o PDF "
        "original dela no passo Notas")
    envio, = [e for e in notas_envio.a_enviar(conn)["envios"] if mid in e["medicao_ids"]]
    assert [x["outra_empresa"] for i in envio["itens"] if i["chave"] == "notas" for x in i["sem_leitura"]] == [True]
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC[:1])
    assert protocolo.notas_sem_leitura(conn, ms) == []


def _ligar_do_rm(c, mid, numero, valor, idmov, documento_id=None, coligada=1):
    nid = c.execute("INSERT INTO notas_fiscais (coligada, idmov, numero, numero_int, emissao, valor_centavos, situacao, codtmv, documento_id) "
                    "VALUES (?, ?, ?, ?, '2026-09-16', ?, 'ativa', '2.2.01', ?)",
                    (coligada, idmov, f"{numero:09d}", numero, valor, documento_id)).lastrowid
    c.execute("INSERT INTO nf_alocacoes (medicao_id, nota_id, valor_alocado_centavos, origem, regra) VALUES (?,?,?,'detectado','t')",
              (mid, nid, valor))
    c.commit()
    return nid


def test_nota_ligada_cujo_pdf_nao_vai_e_dita_e_pede_confirmacao(api, tmp_path):
    """A medicao tem duas notas ligadas e so' o PDF de uma vai no e-mail: o passo diz de qual falta, a janela pede a
    confirmacao e o registro por fora tambem lista. Anexado o PDF dela, nada mais falta."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    numero = int(c.execute("SELECT numero_nf FROM medicao_documentos WHERE medicao_id=?", (mid,)).fetchone()[0])

    def item():
        envio, = [x for x in cl.get("/api/notas/a-enviar").json()["envios"] if x["medicao_ids"] == [mid]]
        return envio, next(i for i in envio["itens"] if i["chave"] == "notas")
    _ligar_do_rm(c, mid, numero, 700_001, 9100)             # o PDF se reconhece pelo numero, sem estar preso a' nota
    assert item()[1]["estado"] == "ok"
    _ligar_do_rm(c, mid, 9024, 299_999, 9101)
    envio, i = item()
    assert (envio["situacao"], envio["aviso"], i["estado"]) == ("pendente", "Falta o PDF de nota ligada à medição", "falta")
    assert i["sem_pdf"] == [{"natureza": "execucao", "medicao_id": mid, "numero": "9024", "valor_centavos": 299_999}]
    assert i["detalhe"].endswith("; Falta o PDF: NFS 9024")
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    protocolo.montar(c, 1, pid, hoje=HOJE)
    d = cl.get(f"/api/notas/envio/{pid}").json()
    aviso, = [x["mensagem"] for x in d["pendencias_itens"] if x["codigo"] == "nota_sem_pdf"]
    assert aviso == "23ª Medição: a NF 9024 está ligada à medição e o PDF dela não vai no e-mail. Anexe o PDF no passo Notas"
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422 and aviso in r.json()["detail"]["pendencias"]
    assert not list((tmp_path / "sim").glob("enviados/*.json"))
    faltas = notas_envio.faltas_externo(c, [dict(c.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())], HOJE)
    assert any("Falta o PDF: NFS 9024" in x["mensagem"] for x in faltas)
    rel, sha = arquivos.gravar_bytes("notas", _pdf("NFS-e 9024"), "pdf")
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, item_id, arquivo, sha256) "
              "VALUES (?,'operacao','nfs','NFS 9024.pdf','9024',?,?,?)", (mid, sha, rel, sha)); c.commit()
    assert item()[1]["estado"] == "ok" and item()[1]["sem_pdf"] == []
    assert not [x for x in protocolo.pendencias(c, protocolo._linha(c, pid), HOJE) if x["codigo"] == "nota_sem_pdf"]


def test_a_nota_sem_o_pdf_aparece_no_envio_com_o_valor_que_o_rm_da_hoje(api):
    """O valor do dia do vinculo pode ter sido corrigido no RM (docs/adr/0005): vale o de hoje, o mesmo do passo Notas e do
    Financeiro. Na nota partilhada, a parte desta medicao."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    nid = _ligar_do_rm(c, mid, 9024, 50_001, 9101)

    def valores():
        envio, = [x for x in cl.get("/api/notas/a-enviar").json()["envios"] if x["medicao_ids"] == [mid]]
        return [x["valor_centavos"] for i in envio["itens"] if i["chave"] == "notas" for x in i["sem_pdf"]]
    c.execute("UPDATE notas_fiscais SET valor_centavos=500010 WHERE id=?", (nid,)); c.commit()
    assert valores() == [500_010]
    c.execute("UPDATE nf_alocacoes SET partilhada=1 WHERE nota_id=?", (nid,)); c.commit()
    assert valores() == [50_001]


def test_no_consorcio_so_a_nota_da_propria_empresa_pede_o_pdf(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A nota do proprio consorcio no RM (outra coligada) e' a FRC, e a nota que outra substituiu fica fora pela regra da
    FRC (docs/adr/0017): nenhuma das duas pede PDF."""
    _, mid = consorcio14
    anexos = test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    ms = [dict(conn.execute("SELECT * FROM medicoes WHERE id=?", (mid,)).fetchone())]
    _ligar_do_rm(conn, mid, 77, 5_000_001, 9100, coligada=7)
    assert protocolo.notas_sem_o_pdf(conn, ms) == []
    propria = next(a for a in anexos if a["nota_id"])
    doc = conn.execute("SELECT * FROM medicao_documentos WHERE id=?", (propria["documento_id"],)).fetchone()
    # a mesma nota da empresa anexada de novo com outro numero substitui a primeira na FRC
    leitura = {**json.loads(doc["leitura"]), "numero": 99_001}
    conn.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, municipio, item_id, arquivo, sha256, leitura) "
                 "VALUES (?,'operacao','nfs','nova.pdf','99001',?,'x',?,'x',?)", (mid, doc["municipio"], doc["arquivo"], json.dumps(leitura)))
    conn.commit()
    assert propria["documento_id"] in frc.fora_do_envio(conn, mid)
    assert protocolo.notas_sem_o_pdf(conn, ms) == []
    _ligar_do_rm(conn, mid, 88, 5_000_001, 9101)
    assert [x["numero"] for x in protocolo.notas_sem_o_pdf(conn, ms)] == ["88"]


def _nota_de_fora(numero):
    """Uma NFS-e que o leitor entende, de empresa que nao e' do contrato."""
    t = _fixture("3102-integra-vg.txt").replace("Número da Nota Fiscal\n3102", f"Número da Nota Fiscal\n{numero}")
    return t.replace(ficticios.mascara(ficticios.LOTUFO), ficticios.mascara(ficticios.ENCOMIND))


def _assinar(cl, c, pid, pdf=None):
    pdf = pdf or protocolo._bytes(protocolo._linha(c, pid)["montado_arquivo"])
    return cl.post(f"/api/protocolos/{pid}/assinado", files={"arquivo": ("assinado.pdf", pdf + b"\n%assinado", "application/pdf")})


@pytest.mark.parametrize("saida", ["passo Notas", "documento do órgão"])
def test_nota_de_empresa_fora_do_contrato_sai_do_envio_e_a_carta_assinada_volta_a_valer(api, tmp_path, monkeypatch, saida):
    """A nota de um fornecedor, solta por engano com a carta ja' assinada: a trava diz qual e' o PDF e onde tira-lo. Tirado, a
    carta assinada vale como estava e sai certa."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    certa = c.execute("SELECT numero_nf FROM medicao_documentos WHERE medicao_id=?", (mid,)).fetchone()[0]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={"refazer_texto": True}).status_code == 200
    assert _assinar(cl, c, pid).status_code == 200
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: _nota_de_fora(7788))
    arquivo = {"arquivo": ("NFS 7788.pdf", _pdf("NFS-e 7788 DO FORNECEDOR"), "application/pdf")}
    r = cl.post(f"/api/medicoes/{mid}/notas", files=arquivo).json()
    assert r["leitura"]["ok"] and r["nota_id"] is None
    doc = {"documento_id": r["documento_id"], "nome": "NFS 7788.pdf"}
    assert cl.get(f"/api/medicoes/{mid}/notas").json()["documentos_de_fora"] == [doc]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert d["bloqueio"] == (f"{protocolo.PACOTE_NOTAS_MUDARAM}. Antes, veja NFS 7788.pdf, de empresa fora deste contrato: se "
                             "entrou por engano, tire-o no passo Notas")
    assert d["remontar"] and d["remontar_liberado"]

    if saida == "passo Notas":
        r = cl.post(f"/api/medicoes/{mid}/notas/documentos/{doc['documento_id']}/tirar")
    else:
        r = cl.post(f"/api/medicoes/{mid}/documentos", files=arquivo)
        assert r.json()["repetido"] is False
    assert r.status_code < 300, r.text
    assert cl.get(f"/api/medicoes/{mid}/notas").json()["documentos_de_fora"] == []
    assert c.execute("SELECT 1 FROM audit_log WHERE acao='medicao.documento' AND entidade_id=? AND json_extract(antes,'$.tipo_doc')='nfs' "
                     "AND json_extract(depois,'$.tipo_doc')='evidencia_orgao'", (str(mid),)).fetchone()
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert (d["bloqueio"], d["remontar"], d["situacao_protocolo"]) == (None, False, "assinado")
    assert [n["numero"] for n in d["envio"]["notas"]] == [certa]
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d, confirmadas=d["pendencias"]))
    assert r.status_code == 200, r.text
    texto = " ".join(protocolo.assinatura.textos(protocolo._bytes(protocolo._linha(c, pid)["assinado_arquivo"])))
    assert f"NFS-e {certa}" in texto and "7788" not in texto


def test_nota_de_fora_levada_na_carta_sai_ao_montar_de_novo_e_o_assinado_de_antes_e_recusado(api, monkeypatch):
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: _nota_de_fora(7788))
    arquivo = {"arquivo": ("NFS 7788.pdf", _pdf("NFS-e 7788 DO FORNECEDOR"), "application/pdf")}
    doc = cl.post(f"/api/medicoes/{mid}/notas", files=arquivo).json()["documento_id"]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={"refazer_texto": True}).status_code == 200
    antiga = protocolo._bytes(protocolo._linha(c, pid)["montado_arquivo"])
    assert "7788" in " ".join(protocolo.assinatura.textos(antiga))          # quem nao a tira segue mandando, como antes
    assert cl.post(f"/api/medicoes/{mid}/notas/documentos/{doc}/tirar").status_code == 200
    assert cl.get(f"/api/notas/envio/{pid}").json()["bloqueio"] == protocolo.PACOTE_NOTAS_MUDARAM
    assert cl.post(f"/api/protocolos/{pid}/montar", json={"refazer_texto": True}).status_code == 200
    assert "7788" not in " ".join(protocolo.assinatura.textos(protocolo._bytes(protocolo._linha(c, pid)["montado_arquivo"])))
    r = _assinar(cl, c, pid, antiga)
    assert r.status_code == 422 and "nota retirada" in r.json()["detail"]
    # solta de novo em Notas, volta a ser nota
    assert cl.post(f"/api/medicoes/{mid}/notas", files=arquivo).json()["repetido"] is False
    assert [x["documento_id"] for x in cl.get(f"/api/medicoes/{mid}/notas").json()["documentos_de_fora"]] == [doc]


def test_so_o_pdf_de_empresa_fora_do_contrato_se_tira(conn, usuario, consorcio14, _texto):  # noqa: F811
    """A nota da propria empresa e a de consorciada nao saem por aqui, nem o PDF da medicao que ja' foi ao orgao."""
    _, mid = consorcio14
    test_frc._anexar(conn, usuario, mid, _texto, test_frc.NOTAS_FRC)
    assert notas.documentos_de_fora(conn, mid) == []
    for (doc,) in conn.execute("SELECT id FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'", (mid,)).fetchall():
        with pytest.raises(ValueError, match="Daqui sai só o PDF de empresa fora do contrato"):
            notas.tirar_documento_de_fora(conn, usuario, mid, doc)
    _texto(_nota_de_fora(7788))
    doc = notas.anexar_pdf(conn, usuario, mid, _pdf("NFS-e 7788"), "NFS 7788.pdf")["documento_id"]
    assert [d["documento_id"] for d in notas.documentos_de_fora(conn, mid)] == [doc]
    conn.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (mid,)); conn.commit()
    assert notas.documentos_de_fora(conn, mid) == []


def test_tirar_o_pdf_de_fora_tem_desfazer(api, monkeypatch):
    """Tirar age no primeiro clique, e a mensagem traz o Desfazer: o PDF volta as notas, com a volta na auditoria. Vale para quem
    tirou (ou o administrador), no prazo, uma vez, e enquanto a medicao nao foi ao orgao."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: _nota_de_fora(7788))
    base = f"/api/medicoes/{mid}/notas"
    arquivo = {"arquivo": ("NFS 7788.pdf", _pdf("NFS-e 7788 DO FORNECEDOR"), "application/pdf")}
    doc = cl.post(base, files=arquivo).json()["documento_id"]
    volta = f"{base}/documentos/{doc}/desfazer-remocao"

    def de_fora():
        return [x["documento_id"] for x in cl.get(base).json()["documentos_de_fora"]]
    assert cl.post(volta).status_code == 409 and de_fora() == [doc]                      # nada a desfazer
    assert cl.post(f"{base}/documentos/{doc}/tirar").status_code == 200 and de_fora() == []
    r = cl.post(volta)
    assert r.status_code == 200, r.text
    assert de_fora() == [doc] and [d["nome"] for d in protocolo._docs_nota(c, [mid])][-1] == "NFS 7788.pdf"
    tirou, voltou = [json.loads(x[0]) for x in c.execute("SELECT depois FROM audit_log WHERE acao='medicao.documento' ORDER BY id DESC LIMIT 2")][::-1]
    assert (tirou["tipo_doc"], voltou["tipo_doc"], voltou["desfaz"]) == ("evidencia_orgao", "nfs", c.execute(
        "SELECT MAX(id) FROM audit_log WHERE json_extract(depois,'$.tipo_doc')='evidencia_orgao'").fetchone()[0])
    r = cl.post(volta)
    assert r.status_code == 409 and r.json()["detail"] == desfazer.JA_DESFEITA

    assert cl.post(f"{base}/documentos/{doc}/tirar").status_code == 200
    auth.criar_usuario(c, "Outra", "outra@l.com", "senha-forte-123", "engenharia")
    outra = dict(c.execute("SELECT * FROM usuarios WHERE email='outra@l.com'").fetchone())
    with pytest.raises(desfazer.SemPermissao, match="Só quem removeu"):
        notas.desfazer_tirar_documento_de_fora(c, outra, mid, doc)
    c.rollback()
    with monkeypatch.context() as tarde:
        agora = desfazer.tempo.agora_utc()
        tarde.setattr(desfazer.tempo, "agora_utc", lambda: agora + datetime.timedelta(seconds=61))
        assert cl.post(volta).json()["detail"] == desfazer.PRAZO_PASSOU
    c.execute("UPDATE medicoes SET estado='protocolada' WHERE id=?", (mid,)); c.commit()
    assert "já foi ao órgão" in cl.post(volta).json()["detail"]
    c.execute("UPDATE medicoes SET estado='nota_emitida' WHERE id=?", (mid,)); c.commit()
    assert cl.post(volta).status_code == 200 and de_fora() == [doc] and auditoria.verificar_cadeia(c)

    # solto em "Anexar o que o órgão mandou" nao foi tirado por este botao: nao ha' Desfazer dele
    assert cl.post(f"/api/medicoes/{mid}/documentos", files=arquivo).status_code == 201
    assert cl.post(volta).status_code == 409 and de_fora() == []


# --- liberar o envio que o sistema sabe que saiu, ou que ainda esta' saindo --------------------------------------

def _envio_comecado(cl, ids):
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"],
                                                    "medicao_ids": [ids["sinfra_exec"], ids["sinfra_reaj"]]}).json()["protocolo_id"]
    return pid, _corpo(cl.get(f"/api/notas/envio/{pid}").json())


def _passar_minutos(c, pid, minutos):
    """So' o tempo: a reserva e o e-mail ja' registrado ficam mais velhos."""
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime(envio_reservado_em, ?) WHERE id=?",
                  (f"-{minutos} minutes", pid))
        c.execute("UPDATE envios SET enviado_em=datetime(enviado_em, ?)", (f"-{minutos} minutes",))


def _liberar(cl, pid):
    return cl.post("/api/envios/liberar", json={"tabela": "protocolos", "id": pid, "conferi_enviados": True,
                                                "justificativa": "conferi os Enviados e nao consta"})


def test_liberar_a_nota_que_saiu_conclui_o_registro_e_nao_reabre_o_envio(api, monkeypatch, tmp_path):
    """O e-mail saiu e foi registrado; so' a marca final falhou (banco ocupado). Reabrir mandaria o segundo e-mail: o
    sistema conclui o registro com o que o envio guardou, mesmo com a pessoa declarando que ele nao consta."""
    cl, c, ids = api
    pid, corpo = _envio_comecado(cl, ids)
    original = medicoes.registrar_protocolo

    def ocupado(*a, **k):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(medicoes, "registrar_protocolo", ocupado)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 500 and "O e-mail SAIU" in r.json()["detail"] and "conclua o registro" in r.json()["detail"]
    monkeypatch.setattr(medicoes, "registrar_protocolo", original)
    # logo depois ainda nao; e o segundo envio e o registro por fora sao recusados dizendo que saiu
    assert "para concluir o registro" in _liberar(cl, pid).json()["detail"]
    _passar_minutos(c, pid, 20)
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 409 and r.json()["detail"]["codigo"] == "ENVIO_RESERVADO" and r.json()["detail"]["ja_saiu"] is True
    assert "Este e-mail já saiu" in r.json()["detail"]["mensagem"] and corpo["assunto"] in r.json()["detail"]["mensagem"]
    r = cl.post("/api/notas/envio-externo", data={"medicao_ids": [str(ids["sinfra_exec"]), str(ids["sinfra_reaj"])],
                                                  "enviado_em": "2026-09-16", "observacao": "saiu pelo sistema"})
    assert r.status_code == 422 and "conclua o registro do envio" in r.json()["detail"], r.text
    item = _por_contrato(cl.get("/api/notas/a-enviar").json(), ids["sinfra"])[0]
    assert "Este e-mail já saiu" in item["envio_ja_saiu"]
    assert [x["titulo"] for x in cl.get("/api/sino").json()["itens"] if x["id"].startswith("envio-retido:")] == \
        ["Nota enviada: falta concluir o registro do envio"]
    r = _liberar(cl, pid)
    assert r.status_code == 200 and "O registro do envio foi concluído: não envie de novo" in r.json()["concluido"], r.text
    p = c.execute("SELECT situacao, envio_id, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()
    assert (p["situacao"], p["envio_reservado_em"]) == ("enviado", None) and p["envio_id"]
    for mid in (ids["sinfra_exec"], ids["sinfra_reaj"]):
        assert tuple(c.execute("SELECT estado, envio_origem FROM medicoes WHERE id=?", (mid,)).fetchone()) == \
            ("protocolada", "sistema")
    assert c.execute("SELECT COUNT(*) FROM envio_medicoes WHERE envio_id=?", (p["envio_id"],)).fetchone()[0] == 2
    acoes = [r[0] for r in c.execute("SELECT acao FROM audit_log WHERE entidade='protocolo' AND entidade_id=?", (str(pid),))]
    assert acoes.count("protocolo.enviar") == 1 and acoes.count("envio.concluir") == 1 and "envio.liberar" not in acoes
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo).status_code == 422
    assert len(list((tmp_path / "sim" / "enviados").glob("*.json"))) == 1
    # outro envio preso da mesma pessoa, que nao chegou ao e-mail, se libera: o que saiu e' so' o dele
    outro = protocolo.criar(c, 1, ids["mtpar"], "unico", [ids["mtpar_exec"]], "301")
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now','-20 minutes'), envio_reservado_por=1 "
                  "WHERE id=?", (outro,))
    r = _liberar(cl, outro)
    assert r.status_code == 200 and r.json() == {"ok": True}


def test_dois_cliques_em_concluir_gravam_um_registro_so(api, monkeypatch):
    cl, c, ids = api
    pid, corpo = _envio_comecado(cl, ids)
    marca_final_falha(monkeypatch)
    assert cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo).status_code == 500
    _passar_minutos(c, pid, 20)
    largada, respostas = threading.Barrier(2), []

    def clique():
        largada.wait(10)
        respostas.append(_liberar(cl, pid).status_code)
    ts = [threading.Thread(target=clique) for _ in range(2)]
    [t.start() for t in ts]
    [t.join(30) for t in ts]
    assert sorted(respostas) == [200, 422]
    assert c.execute("SELECT COUNT(*) FROM audit_log WHERE acao='protocolo.enviar'").fetchone()[0] == 1


def test_registro_por_fora_encerra_o_envio_que_ficou_sem_confirmacao(api, monkeypatch, tmp_path):
    """A pessoa achou nos Enviados o e-mail que o sistema nao confirmou: registra o envio, sem declarar que nao consta."""
    cl, c, ids = api
    pid, corpo = _envio_comecado(cl, ids)
    with db.mutacao(c):
        c.execute("UPDATE protocolos SET envio_reservado_em=datetime('now','-20 minutes'), envio_reservado_por=1 "
                  "WHERE id=?", (pid,))
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)
    assert r.status_code == 409 and "se saiu, registre o envio externo" in r.json()["detail"]["mensagem"]
    dados = {"medicao_ids": [str(ids["sinfra_exec"]), str(ids["sinfra_reaj"])], "enviado_em": "2026-09-16",
             "observacao": "O e-mail consta nos Enviados"}
    r = cl.post("/api/notas/envio-externo", data=dados)
    if r.status_code == 422:
        r = cl.post("/api/notas/envio-externo", data={**dados, "confirmadas": r.json()["detail"]["pendencias"]})
    assert r.status_code < 300, r.text
    assert c.execute("SELECT estado FROM medicoes WHERE id=?", (ids["sinfra_exec"],)).fetchone()[0] == "protocolada"
    assert tuple(c.execute("SELECT situacao, envio_reservado_em FROM protocolos WHERE id=?", (pid,)).fetchone()) == \
        ("descartado", None)
    d = json.loads(c.execute("SELECT depois FROM audit_log WHERE acao='notas.envio_externo'").fetchone()[0])
    assert [(x["tabela"], x["id"]) for x in d["reservas_encerradas"]] == [("protocolos", pid)]


def test_nao_se_libera_o_envio_que_ainda_esta_saindo(api, monkeypatch, tmp_path):
    """Passados os 15 minutos com o pedido vivo (Microsoft 365 lento): a liberacao e' recusada, o segundo envio tambem, e
    sai um e-mail so'."""
    cl, c, ids = api
    pid, corpo = _envio_comecado(cl, ids)
    subindo, solta = threading.Event(), threading.Event()
    original = correio.CorreioSimulado.enviar

    def lento(self, para, copia, assunto, corpo_html, anexos, **k):
        andamento_envio.passo(andamento_envio.ANEXOS, 3, 4, anexos[0][0], 100, 1000)
        subindo.set()
        assert solta.wait(20)
        return original(self, para, copia, assunto, corpo_html, anexos, **k)
    monkeypatch.setattr(correio.CorreioSimulado, "enviar", lento)
    respostas = []
    t = threading.Thread(target=lambda: respostas.append(cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo)))
    t.start()
    try:
        assert subindo.wait(20)
        _passar_minutos(c, pid, 16)
        r = _liberar(cl, pid)
        assert r.status_code == 422, r.text
        assert "ainda está saindo" in r.json()["detail"] and "anexo 3 de 4" in r.json()["detail"]
        assert cl.post(f"/api/notas/envio/{pid}/enviar", json=corpo).status_code == 409
    finally:
        solta.set()
        t.join(30)
    assert respostas[0].status_code == 200, respostas[0].text
    assert len(list((tmp_path / "sim" / "enviados").glob("*.json"))) == 1


def test_nota_de_fornecedor_que_vai_no_email_avisa_no_passo_e_na_confirmacao(api, tmp_path, monkeypatch):
    """A nota de um fornecedor solta em Notas vai no e-mail da SINFRA e dentro da carta da MT-PAR: o passo a mostra antes de
    montar, a janela pede a confirmacao, e tirada em Notas o aviso some. Nao trava."""
    cl, c, ids = api
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: _nota_de_fora(7788))
    doc = {}
    for mid in (ids["mtpar_exec"], ids["sinfra_exec"]):
        r = cl.post(f"/api/medicoes/{mid}/notas", files={
            "arquivo": ("NFS 7788.pdf", _pdf(f"NFS-e 7788 DO FORNECEDOR {mid}"), "application/pdf")}).json()
        assert r["nota_id"] is None
        doc[mid] = r["documento_id"]
    envios = {tuple(x["medicao_ids"]): x for x in cl.get("/api/notas/a-enviar").json()["envios"]}
    envio = envios[(ids["mtpar_exec"],)]                                        # antes de comecar a carta
    assert (envio["situacao"], envio["aviso"]) == ("pronto", "Nota de empresa fora do contrato")
    assert next(i for i in envio["itens"] if i["chave"] == "notas")["estado"] == "aviso"
    assert [(n["arquivo"], n["de_fora"]) for n in envio["notas"]][-1] == ("NFS 7788.pdf", True)
    assert [n["de_fora"] for n in envio["notas"]].count(True) == 1
    mid = ids["sinfra_exec"]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["sinfra"], "medicao_ids": [mid]}).json()["protocolo_id"]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    aviso, = [x["mensagem"] for x in d["pendencias_itens"] if x["codigo"] == "nota_de_fora"]
    assert aviso == ("23ª Medição: a nota NFS 7788.pdf é de uma empresa que não é deste contrato e vai ao órgão. Se foi anexada "
                     "por engano, use Tirar das notas no passo Notas")
    r = cl.post(f"/api/notas/envio/{pid}/enviar", json=_corpo(d))
    assert r.status_code == 422 and r.json()["detail"]["codigo"] == "CONFIRMAR_PENDENCIAS"
    assert cl.post(f"/api/medicoes/{mid}/notas/documentos/{doc[mid]}/tirar").status_code < 300
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert "nota_de_fora" not in {x["codigo"] for x in d["pendencias_itens"]}
    assert not any("7788" in a["nome"] for a in d["previa"]["anexos"])


def _nota_da_lotufo(numero):
    return _fixture("3102-integra-vg.txt").replace("Número da Nota Fiscal\n3102", f"Número da Nota Fiscal\n{numero}")


def test_duas_vias_da_mesma_nota_vai_so_a_ultima(api, tmp_path, monkeypatch):
    """O PDF baixado de novo do portal, ou reenviado pelo faturamento, e' a mesma nota: ao orgao vai uma via, a ultima
    anexada. Outra nota com o mesmo numero (de um fornecedor) nao e' via dela, e a carta ja' assinada continua valendo."""
    cl, c, ids = api
    mid = ids["mtpar_exec"]
    c.execute("UPDATE medicao_documentos SET tipo_doc='evidencia_orgao' WHERE medicao_id=?", (mid,)); c.commit()
    texto = {}
    monkeypatch.setattr(notas.leitura_pdf, "texto_de_pdf_com_limite", lambda pdf: texto["agora"])

    def anexar(nome, leitura):
        texto["agora"] = leitura
        r = cl.post(f"/api/medicoes/{mid}/notas", files={"arquivo": (nome, _pdf(nome), "application/pdf")})
        assert r.status_code == 201 and r.json()["leitura"]["ok"], r.text
        return r.json()["documento_id"]

    def vao():
        return [d["id"] for d in protocolo._docs_nota(c, [mid])]
    primeira = anexar("NFS 5102.pdf", _nota_da_lotufo(5102))
    assert vao() == [primeira]
    pid = cl.post("/api/notas/envio/iniciar", json={"contrato_id": ids["mtpar"], "medicao_ids": [mid],
                                                    "numero_oficio": "361"}).json()["protocolo_id"]
    assert cl.post(f"/api/protocolos/{pid}/montar", json={"refazer_texto": True}).status_code == 200
    assert _assinar(cl, c, pid).status_code == 200
    segunda = anexar("NFS 5102 (1).pdf", _nota_da_lotufo(5102))
    assert vao() == [segunda]
    d = cl.get(f"/api/notas/envio/{pid}").json()
    assert protocolo.PACOTE_NOTAS_MUDARAM not in (d["bloqueio"] or "")
    assert (d["remontar"], d["situacao_protocolo"]) == (False, "assinado")
    nota, = d["envio"]["notas"]
    assert nota["arquivo"] == "NFS 5102 (1).pdf" and nota["valor_centavos"]
    assert "nota_sem_pdf" not in {x["codigo"] for x in d["pendencias_itens"]}
    do_fornecedor = anexar("NFS 5102 fornecedor.pdf", _nota_de_fora(5102))
    assert vao() == [segunda, do_fornecedor]


@pytest.mark.parametrize("campo", ["municipio", "valor", "sem valor"])
def test_mesmo_numero_com_outro_municipio_ou_valor_nao_e_via_da_mesma_nota(api, campo):
    """Na duvida, vao as duas: o sistema nao deixa de fora uma nota que pode ser outra."""
    _, c, ids = api
    mid = ids["sinfra_exec"]
    d = c.execute("SELECT * FROM medicao_documentos WHERE medicao_id=? AND tipo_doc='nfs'", (mid,)).fetchone()
    lida = {"ok": True, "prestador_cnpj": None, "valor_centavos": 100_01}
    c.execute("UPDATE medicao_documentos SET leitura=?, municipio='Cuiabá' WHERE id=?", (json.dumps(lida), d["id"]))
    outra = {"ok": True, "prestador_cnpj": None, "valor_centavos": {"valor": 100_02, "sem valor": None}.get(campo, 100_01)}
    c.execute("INSERT INTO medicao_documentos (medicao_id, fonte, tipo_doc, nome, numero_nf, municipio, leitura, item_id, arquivo, "
              "sha256, tamanho) VALUES (?, 'operacao', 'nfs', 'outra.pdf', ?, ?, ?, 'pdf:x', ?, 'x', 10)",
              (mid, d["numero_nf"], "Várzea Grande" if campo == "municipio" else "Cuiabá", json.dumps(outra), d["arquivo"]))
    c.commit()
    assert len(protocolo._docs_nota(c, [mid])) == 2


def test_par_por_fora_em_dois_oficios_compartilha_o_link_sem_numero(api, monkeypatch):
    monkeypatch.setenv("DASH_SIGA_LINK_MODELO", SIGA_MODELO)
    cl, c, ids = api
    _com_termo(c, ids["mtpar"])
    link = "https://siga.exemplo.com.br/acompanhar?n=PAR222"
    for mid, oficio in ((ids["mtpar_exec"], "301"), (ids["mtpar_reaj"], "302")):
        r = _fora(cl, mid, numero_oficio=oficio, numero_processo=link)
        assert r.status_code == 200, r.text
    unico, = c.execute("SELECT medicao_id, par_medicao_id FROM siga_processos WHERE codigo='PAR222'").fetchall()
    assert tuple(unico) == (ids["mtpar_exec"], ids["mtpar_reaj"])
    processo, = [p for p in cl.get("/api/siga").json()["processos"] if p["codigo"] == "PAR222"]
    assert processo["medicao_ids_sem_protocolo"] == list(unico)

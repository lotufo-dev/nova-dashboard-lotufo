"""A leitura da planilha anexada a abertura da medicao (#952): a rota so' le e devolve o lido, a origem e a
confirmacao, ou o motivo de ficar vazio. Planilhas sinteticas da suite do leitor."""
from app import api_medicoes
from tests.test_api_planilha_envio import _linha, _planilha, api  # noqa: F401 (fixture)
from tests.test_leitor_planilha import c, controle, reajuste, resumo, xlsx

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _ler(cl, cid, arquivos, numero=12, **data):
    return cl.post(f"/api/contratos/{cid}/planilhas/leitura", data={"numero": numero, **data},
                   files=[("planilha", (nome, dados, XLSX)) for nome, dados in arquivos])


def test_le_medicao_e_reajuste(api):
    cl, cid, _ = api
    r = _ler(cl, cid, [("12a Medição - Obra.xlsx", xlsx([resumo(), controle(), reajuste()]))])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["medicao"]["valor_centavos"] == c(100000.0)
    assert j["medicao"]["origem"] == "Resumo!E10" and j["medicao"]["confirmou"] == "Contr.Financ.!H6"
    assert j["medicao"]["arquivo"] == "12a Medição - Obra.xlsx"
    assert j["reajuste"]["valor_centavos"] == c(5000.0)


def test_nao_grava_nada(api):
    from app import db
    cl, cid, _ = api
    conn = db.get_conn()
    antes = conn.execute("SELECT COUNT(*) FROM medicoes").fetchone()[0]
    _ler(cl, cid, [("m.xlsx", xlsx([resumo(), controle(), reajuste()]))])
    assert conn.execute("SELECT COUNT(*) FROM medicoes").fetchone()[0] == antes
    conn.close()


def test_medicao_errada_fica_vazia_com_motivo(api):
    cl, cid, _ = api
    j = _ler(cl, cid, [("12a Med. Obra.xlsx", xlsx([resumo(), controle(), reajuste()]))], numero=13).json()
    assert j["medicao"]["valor_centavos"] is None
    assert j["medicao"]["motivo"] == "o nome do arquivo diz 12ª medição, e a medição lançada é a 13ª"


def test_planilha_com_o_numero_do_orgao_no_nome_se_le(api):
    """A nossa 12ª e' a 13ª do orgao: na Nova medicao vale o que se digitou, e na revisao, o que a medicao ja' tem (o reajuste
    segue o da medicao dele)."""
    cl, cid, _ = api
    arq = [("13ª Medição (07.2026).xlsx", xlsx([resumo(13), controle(13), reajuste(13)]))]
    antes = _ler(cl, cid, arq).json()["medicao"]
    assert (antes["valor_centavos"], antes["motivo"]) == (None, "o nome do arquivo diz 13ª medição, e a medição lançada é a 12ª")
    assert _ler(cl, cid, arq, numero_orgao=13).json()["medicao"]["valor_centavos"] == c(100000.0)
    mid = _planilha(cl, cid, numero=12, numero_orgao=13, reajuste_valor="5.000,00")
    do_reajuste = _linha("SELECT id FROM medicoes WHERE contrato_id=? AND numero=12 AND tipo='reajuste'", cid)["id"]
    assert _ler(cl, cid, arq, medicao_id=mid).json()["medicao"]["valor_centavos"] == c(100000.0)
    assert _ler(cl, cid, arq, medicao_id=do_reajuste).json()["reajuste"]["valor_centavos"] == c(5000.0)
    assert _ler(cl, cid, arq, medicao_id=mid + 1000).status_code == 404


def test_planilha_da_medicao_anterior_nao_preenche_a_seguinte(api):
    """A nossa 11ª e' a 12ª do orgao: a planilha dela diz 12ª, o numero da medicao que se abre agora."""
    cl, cid, _ = api
    _planilha(cl, cid, numero=11, numero_orgao=12, competencia="2026-06", periodo_inicio="2026-06-01", periodo_fim="2026-06-30")
    dados, nova = xlsx([resumo(12), controle(12), reajuste(12)]), {"numero_orgao": 13, "competencia": "2026-07"}
    j = _ler(cl, cid, [("12ª Medição (06.2026).xlsx", dados)], **nova).json()
    assert [j[k]["valor_centavos"] for k in ("medicao", "reajuste")] == [None, None]
    assert j["medicao"]["motivo"] == j["reajuste"]["motivo"] == "o nome do arquivo diz 06/2026, e a medição lançada é a de 07/2026"
    j = _ler(cl, cid, [("12ª Medição.xlsx", dados)], **nova).json()
    assert j["medicao"]["valor_centavos"] is None and "é o da nossa 11ª medição (06/2026)" in j["medicao"]["motivo"]
    j = _ler(cl, cid, [("12ª Medição (07.2026).xlsx", dados)], **nova).json()
    assert [j[k]["valor_centavos"] for k in ("medicao", "reajuste")] == [c(100000.0), c(5000.0)]
    # na revisao, o mes e a outra vem da medicao que ja' existe
    mid = _planilha(cl, cid, numero=12, numero_orgao=13)
    assert _ler(cl, cid, [("12ª Medição (06.2026).xlsx", dados)], medicao_id=mid).json()["medicao"]["valor_centavos"] is None
    assert _ler(cl, cid, [("12ª Medição (07.2026).xlsx", dados)], medicao_id=mid).json()["medicao"]["valor_centavos"] == c(100000.0)


def test_arquivo_so_de_reajuste_conferido_pelo_valor_digitado(api):
    cl, cid, _ = api
    arq = [("reajuste.xlsx", xlsx([reajuste()]))]
    assert _ler(cl, cid, arq).json()["reajuste"]["valor_centavos"] is None
    assert _ler(cl, cid, arq, medicao_valor="100.000,00").json()["reajuste"]["valor_centavos"] == c(5000.0)


def test_dois_arquivos_juntos(api):
    cl, cid, _ = api
    j = _ler(cl, cid, [("medicao.xlsx", xlsx([resumo(), controle(com_reajuste=False)])),
                       ("reajuste.xlsx", xlsx([reajuste()]))]).json()
    assert j["medicao"]["valor_centavos"] == c(100000.0)
    assert j["reajuste"]["valor_centavos"] == c(5000.0)
    assert j["reajuste"]["arquivo"] == "reajuste.xlsx"


def test_pdf_nao_e_lido(api):
    cl, cid, _ = api
    r = cl.post(f"/api/contratos/{cid}/planilhas/leitura", data={"numero": 1},
                files=[("planilha", ("planilha.pdf", b"%PDF-1.4", "application/pdf"))])
    assert r.status_code == 200
    assert r.json()["medicao"]["motivo"] == "nenhuma planilha .xlsx anexada"


def test_grande_demais_nao_e_lido(api, monkeypatch):
    cl, cid, _ = api
    monkeypatch.setattr(api_medicoes, "TETO_PLANILHA_XLSX", 1024 * 1024)
    j = _ler(cl, cid, [("grande.xlsx", b"x" * (1024 * 1024 + 1))]).json()
    assert j["medicao"]["motivo"] == ("grande.xlsx tem mais de 1 MB e não foi lido; digite o valor conferindo na aba de "
                                      "resumo da planilha")


def com_imagens(dados: bytes, mb: int) -> bytes:
    """A planilha com `mb` MB de imagens que nao comprimem (o que pesa na planilha de obra grande, #1019)."""
    import io
    import os
    import zipfile
    saida = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(dados)) as zi, zipfile.ZipFile(saida, "w", zipfile.ZIP_DEFLATED) as zo:
        for info in zi.infolist():
            zo.writestr(info, zi.read(info.filename))
        for k in range(mb):
            zo.writestr(zipfile.ZipInfo(f"xl/media/image{k}.png"), os.urandom(1024 * 1024),
                        compress_type=zipfile.ZIP_STORED)
    return saida.getvalue()


def test_planilha_acima_de_25_mb_e_lida(api):
    """#1019: a planilha de obra grande (imagens, abas de memoria) passava de 25 MB e o valor era digitado a' mao."""
    cl, cid, _ = api
    dados = com_imagens(xlsx([resumo(), controle(), reajuste()]), 30)
    assert len(dados) > 30 * 1024 * 1024
    j = _ler(cl, cid, [("12a Medição - Obra.xlsx", dados)]).json()
    assert j["medicao"]["valor_centavos"] == c(100000.0) and j["medicao"]["origem"] == "Resumo!E10"
    assert j["reajuste"]["valor_centavos"] == c(5000.0)
    assert j["medicao"]["avisos"] == [] and j["reajuste"]["avisos"] == []


def test_valores_invalidos(api):
    cl, cid, _ = api
    arq = [("m.xlsx", xlsx([resumo(), controle()]))]
    assert _ler(cl, cid, arq, numero=0).status_code == 422
    assert _ler(cl, cid, arq, medicao_valor="12.34").status_code == 422
    assert _ler(cl, cid, arq * 3).status_code == 422
    assert _ler(cl, 999999, arq).status_code == 404


def test_exige_permissao_de_edicao(client):
    r = client.post("/api/contratos/1/planilhas/leitura", data={"numero": 1},
                    files=[("planilha", ("m.xlsx", b"x", XLSX))])
    assert r.status_code in (401, 403)

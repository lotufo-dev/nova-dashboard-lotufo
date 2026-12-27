"""Numero do oficio (spec §5.4): digitado, canonico, com aviso de repetido."""
import pytest

from app import auth, db, oficios


def test_canonico_aceita_as_formas_digitadas():
    for digitado in ("301", "CT 301", "CT-301-LT-2026", "CT/301/LT/2026", "ct nº 301"):
        assert oficios.canonico(digitado, "LT", 2026) == "CT-301-LT-2026"
    assert oficios.canonico("68", "LT", 2026) == "CT-068-LT-2026"
    assert oficios.canonico("CT/122/LT/2025", "LT", 2026) == "CT-122-LT-2025"   # ano digitado manda
    assert oficios.canonico("48", None, 2026) == "CARTA-048-2026"
    with pytest.raises(ValueError):
        oficios.canonico("sem numero", "LT", 2026)


def test_na_carta():
    assert oficios.na_carta("CT-301-LT-2026") == "CT/301/LT/2026"
    assert oficios.na_carta("CARTA-048-2026") == "CARTA Nº 048/2026"


def test_usos_acha_protocolo_com_o_mesmo_numero(tmp_path, monkeypatch):
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "admin")
    c.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
              "VALUES (1,'SINFRA','IC 1/2026','Obra',100,'Obra')")
    c.execute("INSERT INTO protocolos (contrato_id, etapa, natureza, numero_oficio, usuario_id) "
              "VALUES (1,'unico','execucao','CT-301-LT-2026',?)", (uid,))
    c.commit()
    assert oficios.usos(c, "CT-301-LT-2026") and not oficios.usos(c, "CT-302-LT-2026")
    assert oficios.usos(c, "CT-301-LT-2026", ignorar=("protocolo", 1)) == []
    c.execute("INSERT INTO pleitos (contrato_id, tipo, numero_oficio) VALUES (1, 'prazo', 'CT-302-LT-2026')")
    c.commit()
    assert oficios.usos(c, "CT-302-LT-2026") == ["pleito de prazo 1 (Obra)"]
    c.close()


def test_ano_do_numero_segue_a_data_so_quando_ninguem_o_digitou(tmp_path, monkeypatch):
    """O numero corrigido depois de criado vale como a pessoa o deixou."""
    import datetime
    from app import auditoria
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    janeiro = datetime.date(2027, 1, 4)

    def evento(acao, depois):
        with db.mutacao(c):
            auditoria.registrar(c, None, acao, "pleito", 1, None, depois)
    evento("pleito.criar", {"ano_digitado": False})
    assert oficios.na_data(c, "pleito", 1, "CT-310-LT-2026", janeiro) == "CT-310-LT-2027"
    evento("pleito.corrigir", {"numero_oficio": "CT-311-LT-2026"})
    assert oficios.na_data(c, "pleito", 1, "CT-311-LT-2026", janeiro) == "CT-311-LT-2026"
    assert oficios.na_data(c, "pleito", 2, "CT-312-LT-2026", janeiro) == "CT-312-LT-2026"       # criado antes desta regra
    c.close()


def test_nota_registrada_por_fora_usa_o_numero(tmp_path, monkeypatch):
    """O numero do registro por fora conta para as outras cartas, e nao para a propria nota: nem no protocolo da mesma
    medicao, nem na carta da planilha dela."""
    monkeypatch.setenv("DASH_DB_PATH", str(tmp_path / "t.db"))
    c = db.get_conn(); db.migrate(c)
    uid = auth.criar_usuario(c, "U", "u@l.com", "senha-forte-123", "admin")
    c.execute("INSERT INTO contratos (id, orgao, numero_instrumento, objeto, valor_original_centavos, nome_curto) "
              "VALUES (1,'SINFRA','IC 1/2026','Obra',100,'Obra')")
    c.executemany("INSERT INTO medicoes (id, contrato_id, numero, tipo, competencia, estado) VALUES (?,1,4,?,'2026-08','protocolada')",
                  [(4, "execucao"), (5, "reajuste")])
    c.executemany("INSERT INTO medicao_protocolos (medicao_id, data, numero_oficio, origem) VALUES (?, '2026-09-10', ?, 'manual')",
                  [(4, "CT-083-LT-2026"), (5, "CT-083-LT-2026"), (4, "CT-084-LT-2026")])
    c.executemany("INSERT INTO protocolos (id, contrato_id, etapa, natureza, numero_oficio, usuario_id, situacao) "
                  "VALUES (?,1,'unico','execucao',?,?,?)",
                  [(1, "CT-084-LT-2026", uid, "enviado"), (2, "CT-090-LT-2026", uid, "rascunho")])
    c.execute("INSERT INTO protocolo_medicoes (protocolo_id, medicao_id) VALUES (1, 4)")
    # uma linha por registro por fora: a medicao e o reajuste foram no mesmo
    assert oficios.usos(c, "CT-083-LT-2026", ignorar=("protocolo", 2)) == ["nota da 4ª Medição, enviada por fora (Obra)"]
    assert oficios.usos(c, "CT-083-LT-2026", ignorar=("medicao", 4)) == []
    # o do protocolo do sistema da mesma medicao ja' aparece por ele, e ele nao acusa a si mesmo
    assert oficios.usos(c, "CT-084-LT-2026") == ["protocolo 1 (Obra)"]
    assert oficios.usos(c, "CT-084-LT-2026", ignorar=("protocolo", 1)) == []
    c.execute("UPDATE medicao_protocolos SET desfeita_em='2026-09-11 10:00:00', motivo_desfazer='x' WHERE numero_oficio='CT-083-LT-2026'")
    assert oficios.usos(c, "CT-083-LT-2026") == []
    c.close()

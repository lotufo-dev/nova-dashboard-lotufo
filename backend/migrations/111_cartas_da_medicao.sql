-- 111: as cartas da medicao montadas pelo sistema e os arquivos que entram nelas (issue #953, parte B). So' acrescenta.
--
-- `medicao_planilha_arquivos`: o PDF que a pessoa exporta do Excel (`planilha_pdf`), a planilha de reajuste quando e'
-- arquivo separado (`reajuste_xlsx`) e o PDF dela (`reajuste_pdf`). `planilha_id` e' a versao da planilha/carta vigente
-- quando o arquivo entrou: depois de uma revisao, o PDF da versao anterior aparece como desatualizado. Trocar e' anexar
-- de novo (o anterior ganha `removido_em`); nada se apaga.
--
-- `medicao_cartas`: cada "Montar PDF" e' uma linha nova (o historico fica); a carta vigente de um papel e' a de maior
-- id. `origem` 'montada' traz o texto conferido (`texto`, JSON), o PDF montado com as ancoras e a `base_sha256` (o
-- que entrou no PDF: versao, PDFs da planilha e documentos), que diz quando o assinado deixou de valer; 'pronta' e' a
-- carta ja' assinada anexada no contrato sem texto cadastrado. O assinado e a conferencia (parte C) entram na linha
-- vigente. Ver app/cartas_medicao.py.
CREATE TABLE IF NOT EXISTS medicao_planilha_arquivos (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('planilha_pdf','reajuste_xlsx','reajuste_pdf')),
    planilha_id INTEGER REFERENCES medicao_planilhas(id),
    nome TEXT NOT NULL,
    arquivo TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    usuario_id INTEGER REFERENCES usuarios(id),
    removido_em TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_medicao_planilha_arquivos_medicao ON medicao_planilha_arquivos (medicao_id, tipo, id);

CREATE TABLE IF NOT EXISTS medicao_cartas (
    id INTEGER PRIMARY KEY,
    medicao_id INTEGER NOT NULL REFERENCES medicoes(id),
    papel TEXT NOT NULL CHECK (papel IN ('medicao','reajuste','medicao_reajuste')),
    origem TEXT NOT NULL CHECK (origem IN ('montada','pronta')),
    planilha_id INTEGER REFERENCES medicao_planilhas(id),
    numero_oficio TEXT,
    data TEXT,
    texto TEXT,
    base_sha256 TEXT,
    montado_arquivo TEXT,
    montado_sha256 TEXT,
    montado_paginas INTEGER,
    assinado_arquivo TEXT,
    assinado_sha256 TEXT,
    assinado_em TEXT,
    assinado_por INTEGER REFERENCES usuarios(id),
    conferencia TEXT,
    usuario_id INTEGER REFERENCES usuarios(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (origem = 'pronta' OR (montado_arquivo IS NOT NULL AND texto IS NOT NULL AND numero_oficio IS NOT NULL)),
    CHECK (origem = 'montada' OR assinado_arquivo IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_medicao_cartas_medicao ON medicao_cartas (medicao_id, papel, id);

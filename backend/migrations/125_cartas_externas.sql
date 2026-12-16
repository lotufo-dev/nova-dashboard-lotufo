-- 125: as outras cartas da obra enviadas por fora do sistema (issue #1082, item 7). So' acrescenta uma tabela; nenhum
-- pleito, medicao ou envio existente muda.
--
-- Em Prazos > Pedidos e cartas so' havia "Solicitar prorrogacao" (e a comunicacao de conclusao no encerramento): o
-- pedido de reequilibrio, o oficio de aditivo, o pedido de termo aditivo e o reforco de garantia que a equipe protocola
-- no orgao nao tinham onde ser registrados. O sistema nao monta nem envia essas cartas (nao ha' modelo delas no
-- cadastro): so' registra a que ja' saiu, como o "Registrar envio externo" do pleito (data, meio, nº do protocolo e o
-- PDF opcional). O registro errado sai com motivo (`removida_*`), sem apagar a linha.
CREATE TABLE IF NOT EXISTS cartas_externas (
    id INTEGER PRIMARY KEY,
    contrato_id INTEGER NOT NULL REFERENCES contratos(id),
    tipo TEXT NOT NULL CHECK (tipo IN ('reequilibrio','aditivo','termo_aditivo','garantia','outro')),
    numero_oficio TEXT,
    assunto TEXT CHECK (assunto IS NULL OR length(assunto) <= 200),
    enviado_em TEXT NOT NULL,
    meio TEXT NOT NULL CHECK (meio IN ('email','protocolo','siga_sei')),
    protocolo TEXT CHECK (protocolo IS NULL OR length(protocolo) <= 80),
    arquivo TEXT,
    sha256 TEXT,
    registrado_por INTEGER NOT NULL REFERENCES usuarios(id),
    registrado_em TEXT NOT NULL DEFAULT (datetime('now')),
    removida_em TEXT,
    removida_por INTEGER REFERENCES usuarios(id),
    removida_motivo TEXT
);
CREATE INDEX IF NOT EXISTS ix_cartas_externas_contrato ON cartas_externas (contrato_id, enviado_em);
CREATE INDEX IF NOT EXISTS ix_cartas_externas_oficio ON cartas_externas (numero_oficio);

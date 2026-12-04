// Painel de exemplo (dados inventados) da tela Documentos: usado so' pelos testes (Documentos.test.tsx, documentosTela.test.ts
// e App.test.tsx). Hoje e' 02/12/2026; ha' protocolo previsto hoje para duas certidoes da Construtora Alfa.
import type { EmpresaDoc, LinhaCertidao, Painel } from "./documentosTela";

const linha = (chave: string, tipo: string, extra: Partial<LinhaCertidao>): LinhaCertidao => ({
  tipo_id: 1, chave, tipo, link_emissao: `https://emissao.exemplo.com.br/${chave}`, exigida: true, situacao: "ok", dias: 120,
  certidao: { id: 1, emissao: "2026-08-01", validade: "2027-04-01", natureza: "negativa" }, ...extra,
});

const base = { regularidade_exigida: false, regularidade: null, consorciadas: [], consorcios: [], obras: [], regularidades_anexadas: [] };

export const EMPRESAS: EmpresaDoc[] = [
  {
    ...base, entidade_id: 1, entidade: "Construtora Alfa Ltda", cnpj: "11222333000100", papel: "lotufo", consorcios: [2],
    regularidade_exigida: true, regularidade: { situacao: "atrasada", competencia: "2026-09", esperada: "2026-10" },
    regularidades_anexadas: [{ id: 91, competencia: "2026-08", anexada_em: "2026-09-08" }, { id: 92, competencia: "2026-09", anexada_em: "2026-10-09" }],
    primeira_regularidade: "2026-08", proximo_protocolo: "2026-12-02",
    obras: [{ contrato_id: 5, obra: "Obra Alfa" }, { contrato_id: 6, obra: "Obra Beta" }],
    certidoes: [
      linha("falencia", "Certidão de Falência", { tipo_id: 6, exigida: false, situacao: "faltando", dias: null, certidao: null }),
      linha("fgts", "CRF/FGTS", { tipo_id: 4, situacao: "vencendo", dias: 4, renovar: true, proximo_protocolo: "2026-12-02",
        certidao: { id: 14, emissao: "2026-11-07", validade: "2026-12-06", natureza: "negativa", leitura: "manual" } }),
      linha("federal", "Federal", { tipo_id: 1, certidao: { id: 11, emissao: "2026-08-01", validade: "2027-04-01", natureza: "negativa" } }),
      linha("estadual", "Estadual", { tipo_id: 2, situacao: "vencendo", dias: 20,
        certidao: { id: 12, emissao: "2026-10-23", validade: "2026-12-22", natureza: "positiva_efeito_negativa" } }),
      linha("municipal", "Municipal", { tipo_id: 3, situacao: "vencida", dias: null, renovar: true, proximo_protocolo: "2026-12-02",
        certidao: { id: 13, emissao: "2026-10-01", validade: "2026-11-30", natureza: "negativa" } }),
      linha("trabalhista", "CNDT", { tipo_id: 5, dias: 90, certidao: { id: 15, emissao: "2026-09-01", validade: "2027-03-02", natureza: "negativa" } }),
    ],
  },
  {
    ...base, entidade_id: 2, entidade: "Consórcio Via Leste", cnpj: "44555666000199", papel: "consorcio", consorciadas: [1, 3],
    proximo_protocolo: "2026-12-10", obras: [{ contrato_id: 7, obra: "Obra Gama" }],
    certidoes: [
      linha("federal", "Federal", { tipo_id: 1, situacao: "faltando", dias: null, renovar: true, proximo_protocolo: "2026-12-10", certidao: null }),
      linha("estadual", "Estadual", { tipo_id: 2, situacao: "nao_se_aplica", dias: null, certidao: null }),
      linha("fgts", "CRF/FGTS", { tipo_id: 4, dias: 60, certidao: { id: 24, emissao: "2026-11-01", validade: "2027-01-31", natureza: "negativa" } }),
    ],
  },
  {
    ...base, entidade_id: 3, entidade: "Beta Construções Ltda", cnpj: "77888999000155", papel: "consorciada", consorcios: [2],
    proximo_protocolo: "2026-12-10",
    certidoes: [
      linha("municipal", "Municipal", { tipo_id: 3, link_emissao: null, situacao: "vencendo", dias: 10, renovar: true,
        proximo_protocolo: "2026-12-10", certidao: { id: 33, emissao: "2026-10-12", validade: "2026-12-12", natureza: "negativa" } }),
      linha("fgts", "CRF/FGTS", { tipo_id: 4, dias: 45, certidao: { id: 34, emissao: "2026-10-17", validade: "2027-01-16", natureza: "negativa" } }),
    ],
  },
  {
    // empresa sem certidao exigida: so' a Falencia que tem PDF aparece, como "Não exigida"
    ...base, entidade_id: 4, entidade: "Gama Pavimentação Ltda", cnpj: "12345678000195", papel: "lotufo",
    certidoes: [linha("falencia", "Certidão de Falência", { tipo_id: 6, exigida: false, dias: 200,
      certidao: { id: 46, emissao: "2026-11-20", validade: "2027-06-20", natureza: "negativa" } })],
  },
];

export const PAINEL: Painel = {
  hoje: "2026-12-02",
  empresas: EMPRESAS,
  renovar_agora: [],
  cobranca: { ultima: "2026-12-02T08:00", certidoes: 4, para: ["faturamento@exemplo.com.br", "engenharia@exemplo.com.br"], nao_enviada_hoje: false },
  contratos: [
    { contrato_id: 5, obra: "Obra Alfa", entidade_id: 1, orgao: "SINFRA", art: "ART-1", cno: "90.000.00001/00", cno_arquivo: true,
      apolice: "AP-0001", apolice_arquivo: true, cobre_execucao: { cobre: true, ate: "2026-12-31" },
      garantia: { apolice: "AP-0001", vigencia_fim: "2026-12-14", dias: 12, origem: "endosso", situacao: "vencendo" } },
    { contrato_id: 6, obra: "Obra Beta", entidade_id: 1, orgao: "SINFRA", art: null, cno: null, garantia: null,
      cobre_execucao: { cobre: null, ate: null } },
    { contrato_id: 8, obra: "Obra Delta", entidade_id: 1, orgao: "MTPAR", art: null, cno: null, apolice: "AP-0003",
      cobre_execucao: { cobre: true, ate: "2027-06-30" },
      garantia: { apolice: "AP-0003", vigencia_fim: "2027-09-28", dias: 300, origem: "contrato", situacao: "ok" } },
    { contrato_id: 7, obra: "Obra Gama", entidade_id: 2, orgao: "Prefeituras", art: null, cno: null, apolice: "AP-0002",
      cobre_execucao: { cobre: false, ate: "2027-03-31" },
      garantia: { apolice: "AP-0002", vigencia_fim: "2027-06-20", dias: 200, origem: "contrato", situacao: "ok" } },
  ],
};

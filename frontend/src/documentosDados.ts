/* O que a janela do anexo e o Emitir usam de Documentos: a leitura do PDF, os tipos de certidao, o CNPJ e a copia.
 * As regras da tela Documentos ficam em documentosTela.ts. */

export type Lida = {
  tipo: string; tipo_nome: string; natureza: string; entidade_id: number; entidade: string;
  emissao: string; validade: string; numero: string | null; validade_calculada: boolean; ocr?: boolean;
  /** as outras certidoes que o mesmo PDF traz, pelo rotulo ("federal", "do FGTS") */
  outras?: string[];
};
/** As certidoes que este PDF ja' guarda. */
export type SalvoComo = { entidade_id: number; tipo: string; nome: string }[];
// `lidos` (gate Sol S6, 10/10/2026): datas lidas fora do prazo normal; a digitacao abre ja' preenchida com elas.
// A folha do DP lida pelo "Anexar PDF" unico (#513): a empresa vem do cabecalho, a competencia tambem.
// `candidatas` (04/12/2026): as empresas do cadastro que o cabecalho da folha cita; a correcao so' escolhe entre elas.
export type LidaRegularidade = { documento: "regularidade"; competencia: string; entidade_id: number; entidade: string; candidatas?: number[] };
// A folha sem empresa reconhecida (janela do anexo, 03/12/2026) volta digitavel com a competencia lida do cabecalho.
export type LidosCertidao = { entidade_id: number; tipo: string; emissao: string; validade: string; natureza: string };
/** `competencia` null: PDF longo sem o cabecalho da folha ("pdf-longo", #1071), a pessoa digita o mes. */
export type LidosRegularidade = { documento: "regularidade"; competencia: string | null; candidatas?: number[] };
export type RespostaLer = { ok: true; leitura: Lida | LidaRegularidade; salvo_como?: SalvoComo } | { ok: false; motivo: string; mensagem: string; digitavel: boolean;
  lidos?: LidosCertidao | LidosRegularidade; salvo_como?: SalvoComo };

export const TIPOS: { chave: string; rotulo: string }[] = [
  { chave: "federal", rotulo: "Federal (RFB/PGFN)" }, { chave: "fgts", rotulo: "FGTS (CRF)" },
  { chave: "trabalhista", rotulo: "Trabalhista (CNDT)" }, { chave: "estadual", rotulo: "Estadual (SEFAZ/PGE-MT)" },
  { chave: "municipal", rotulo: "Municipal (Cuiabá)" },
  { chave: "municipal_vg", rotulo: "Municipal (Várzea Grande)" }, { chave: "falencia", rotulo: "Falência (TJMT)" },
];
export const ROTULO_TIPO: Record<string, string> = Object.fromEntries(TIPOS.map(t => [t.chave, t.rotulo]));
export function cnpjBR(c: string): string {
  return c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c;
}

/** Copia um texto. `navigator.clipboard` so' existe em contexto seguro, e a producao roda em http: sem ele, a copia
 *  antiga (textarea + execCommand), que roda ainda dentro do clique (nada foi esperado antes dela). Serve ao Copiar do
 *  CNPJ e ao Emitir (emitirCertidao.tsx). */
export async function copiarTexto(texto: string): Promise<boolean> {
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(texto); return true; } } catch { /* cai na copia antiga */ }
  const area = document.createElement("textarea");
  area.value = texto; area.setAttribute("readonly", ""); area.className = "k-so-leitor";
  document.body.appendChild(area); area.select();
  let ok = false;
  try { ok = typeof document.execCommand === "function" && document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}

export const NATUREZA: Record<string, string> = { negativa: "negativa", positiva_efeito_negativa: "positiva com efeito de negativa" };


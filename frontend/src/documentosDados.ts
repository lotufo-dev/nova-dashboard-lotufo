import { useCallback, useEffect, useRef, useState } from "react";
import { api, mensagemDeErro } from "./api";
import type { EmpresaDoc, ObraDoc, RenovarDoc } from "./matriz";

/* Dados e ganchos comuns das duas telas de Documentos (#161); as pecas de tela ficam em documentosComum.tsx. */

export type Painel = { hoje: string; empresas: EmpresaDoc[]; contratos?: ObraDoc[]; renovar_agora?: RenovarDoc[] };
export type Lida = {
  tipo: string; tipo_nome: string; natureza: string; entidade_id: number; entidade: string;
  emissao: string; validade: string; numero: string | null; validade_calculada: boolean; ocr?: boolean;
};
// `lidos` (gate Sol S6, 10/10/2026): datas lidas fora do prazo normal; a digitacao abre ja' preenchida com elas.
// A folha do DP lida pelo "Anexar PDF" unico (#513): a empresa vem do cabecalho, a competencia tambem.
// `candidatas` (04/12/2026): as empresas do cadastro que o cabecalho da folha cita; a correcao so' escolhe entre elas.
export type LidaRegularidade = { documento: "regularidade"; competencia: string; entidade_id: number; entidade: string; candidatas?: number[] };
// A folha sem empresa reconhecida (janela do anexo, 03/12/2026) volta digitavel com a competencia lida do cabecalho.
export type LidosCertidao = { entidade_id: number; tipo: string; emissao: string; validade: string; natureza: string };
export type LidosRegularidade = { documento: "regularidade"; competencia: string; candidatas?: number[] };
export type RespostaLer = { ok: true; leitura: Lida | LidaRegularidade } | { ok: false; motivo: string; mensagem: string; digitavel: boolean;
  lidos?: LidosCertidao | LidosRegularidade };

export const TIPOS: { chave: string; rotulo: string }[] = [
  { chave: "federal", rotulo: "Federal (RFB/PGFN)" }, { chave: "fgts", rotulo: "FGTS (CRF)" },
  { chave: "trabalhista", rotulo: "Trabalhista (CNDT)" }, { chave: "estadual", rotulo: "Estadual (SEFAZ/PGE-MT)" },
  { chave: "municipal", rotulo: "Municipal (Cuiabá)" }, { chave: "falencia", rotulo: "Falência (TJMT)" },
];
export const ROTULO_TIPO: Record<string, string> = Object.fromEntries(TIPOS.map(t => [t.chave, t.rotulo]));
/** O papel da empresa, como a linha dela diz (Certidoes e Regularidade). */
export const PAPEL: Record<string, string> = { lotufo: "própria", consorcio: "consórcio", consorciada: "consorciada" };
/** O nome curto das cinco certidoes da matriz (a falencia so' entra onde exigida). */
export const NOME_CHIP: Record<string, string> = { federal: "Federal", fgts: "FGTS", trabalhista: "CNDT", estadual: "Estadual", municipal: "Municipal" };
export function cnpjBR(c: string): string {
  return c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c;
}

// "042026 - LOTUFO ENGENHARIA.pdf" -> "2026-04": o DP nomeia o PDF pela competencia.
export function competenciaDoNome(nome: string): string {
  const m = /^(0[1-9]|1[0-2])(\d{4})\b/.exec(nome.trim());
  return m ? `${m[2]}-${m[1]}` : "";
}

/** O painel de Documentos, carregado uma vez; `carregar` o refaz (depois de gravar). */
export function usePainel() {
  const [painel, setPainel] = useState<Painel | null>(null);
  const [erro, setErro] = useState("");
  const carregar = useCallback(async () => { setPainel(await api<Painel>("/api/documentos")); }, []);
  useEffect(() => { carregar().catch(e => setErro(mensagemDeErro(e))); }, [carregar]);
  return { painel, erro, setErro, carregar };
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

/** O CNPJ com o botao Copiar. O resultado e' anunciado; se nada funcionar, a pessoa seleciona o numero. */
export function useCopiarCnpj(anunciar: (t: string) => void) {
  const [copia, setCopia] = useState<{ entidade_id: number; ok: boolean } | null>(null);
  const ultima = useRef<{ id: number; n: number } | null>(null);   // a mesma empresa copiada de novo muda o texto anunciado
  const copiar = async (id: number, cnpj: string, nome: string) => {
    const ok = await copiarTexto(cnpj);
    // A regiao viva so' fala quando o texto muda: a 2a copia do mesmo CNPJ alterna a frase (N05-09).
    const n = ultima.current?.id === id ? ultima.current.n + 1 : 1;
    ultima.current = { id, n };
    const de = n === 1 ? "" : n % 2 === 0 ? " de novo" : " outra vez";
    anunciar(ok ? `CNPJ de ${nome} copiado${de}.` : `Não deu para copiar o CNPJ de ${nome}${de}: selecione o número.`);
    setCopia({ entidade_id: id, ok });
  };
  return { copiar, copia };
}


export const NATUREZA: Record<string, string> = { negativa: "negativa", positiva_efeito_negativa: "positiva com efeito de negativa" };


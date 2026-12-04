// Os papeis, os rotulos e o pedido da ferramenta "Âncoras para o DocuSign" (#626), usados pela pagina da ferramenta
// (AncorasDocusign.tsx) e pela janela "Preparar PDF para assinatura" da pagina da medicao (MedicaoJanelas.tsx). Nada e'
// gravado: cada pedido leva os PDFs de novo e devolve o resultado.

export const PAPEIS = [
  { chave: "fiscal", rotulo: "Fiscal do órgão" },
  { chave: "supervisor", rotulo: "Supervisor (supervisora)" },
  { chave: "executora", rotulo: "Responsável técnico da executora" },
  { chave: "superior", rotulo: "Superior imediato do fiscal" },
] as const;
export type Papel = (typeof PAPEIS)[number]["chave"];
export const ROTULO_PAPEL: Record<Papel, string> = { fiscal: "Fiscal", supervisor: "Supervisor", executora: "Executora", superior: "Superior" };
export const RODAPE: Papel[] = ["fiscal", "supervisor", "executora"];

export type Motivo = "nome" | "diario" | "rodape";
export type PaginaAncora = { pagina: number; motivo: Motivo | null; papeis: Papel[] };
export const ROTULO_MOTIVO: Record<Motivo, string> = { nome: "Nome impresso", diario: "Diário de Obra (rodapé)", rodape: "Rodapé (marcada por você)" };

export const URL_BASE = "/api/ancoras-docusign";

export function formulario(arquivos: File[], nomes: Record<Papel, string>, marcar: number[], desmarcar: number[], mostrar?: boolean): FormData {
  const f = new FormData();
  for (const a of arquivos) f.append("arquivos", a);
  const preenchidos = Object.fromEntries(Object.entries(nomes).filter(([, n]) => n.trim() !== ""));
  f.append("papeis", JSON.stringify(preenchidos));
  f.append("marcar", JSON.stringify(marcar));
  f.append("desmarcar", JSON.stringify(desmarcar));
  if (mostrar !== undefined) f.append("mostrar", mostrar ? "true" : "false");
  return f;
}

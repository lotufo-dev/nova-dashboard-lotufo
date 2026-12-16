// Os papeis, os rotulos e o pedido da ferramenta "Âncoras para o DocuSign" (#626), usados pela pagina da ferramenta
// (AncorasDocusign.tsx) e pela janela "Preparar PDF para assinatura" da pagina da medicao (MedicaoJanelas.tsx). Nada e'
// gravado: cada pedido leva os PDFs de novo e devolve o resultado.

export const PAPEIS = [
  { chave: "fiscal", rotulo: "Fiscal do órgão" },
  { chave: "supervisor", rotulo: "Supervisor (supervisora)" },
  { chave: "executora", rotulo: "Responsável técnico da executora" },
  // #1024: consorcio com dois responsaveis da executora na linha de assinatura, cada um com a sua ancora
  { chave: "executora2", rotulo: "Segundo responsável da executora" },
  { chave: "superior", rotulo: "Superior imediato do fiscal" },
] as const;
export type Papel = (typeof PAPEIS)[number]["chave"];
export const ROTULO_PAPEL: Record<Papel, string> = {
  fiscal: "Fiscal", supervisor: "Supervisor", executora: "Executora", executora2: "Executora (2º)", superior: "Superior",
};
export const SEM_NOMES: Record<Papel, string> = { fiscal: "", supervisor: "", executora: "", executora2: "", superior: "" };
export const RODAPE: Papel[] = ["fiscal", "supervisor", "executora"];

export type Motivo = "nome" | "diario" | "rodape";
// `sobras`: nomes impressos na linha de assinatura que ninguem informou (ficam sem ancora); `impressos`: papeis cujo nome
// informado aparece impresso na pagina, em qualquer lugar (#1024)
export type PaginaAncora = { pagina: number; motivo: Motivo | null; papeis: Papel[]; sobras?: string[]; impressos?: Papel[] };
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

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** O que a pessoa precisa saber antes de levar o PDF ao DocuSign (#1024): pacote sem ancora nenhuma, nome informado que
 *  nao aparece impresso, nome impresso em muito mais paginas do que as que receberam a ancora dele, e nome na linha de
 *  assinatura que ninguem informou. `paginas` ja' com as marcacoes da pessoa; `informados`: os papeis com nome. */
export function avisosDasAncoras(paginas: PaginaAncora[], informados: Papel[]): string[] {
  if (!paginas.length) return [];
  const avisos: string[] = [];
  if (!paginas.some(p => p.papeis.length)) avisos.push("Nenhuma página recebeu âncora: o PDF sairia sem campo de assinatura no DocuSign.");
  for (const papel of informados) {
    const impressas = paginas.filter(p => p.impressos?.includes(papel));
    const ancoradas = impressas.filter(p => p.papeis.includes(papel)).length;
    const rotulo = PAPEIS.find(p => p.chave === papel)!.rotulo;
    if (!impressas.length && !paginas.some(p => p.papeis.includes(papel) && p.motivo === "nome")) {
      avisos.push(`${rotulo}: o nome informado não aparece impresso no pacote. Confira a grafia como está no documento.`);
    } else if (ancoradas * 2 < impressas.length) {
      avisos.push(`${rotulo}: o nome está impresso em ${plural(impressas.length, "página", "páginas")} e só ${plural(ancoradas, "recebeu", "receberam")} a âncora.`);
    }
  }
  const sobras = new Map<string, number>();
  for (const p of paginas) for (const nome of p.sobras ?? []) sobras.set(nome, (sobras.get(nome) ?? 0) + 1);
  for (const [nome, n] of sobras) {
    avisos.push(`${nome} está na linha de assinatura (${plural(n, "página", "páginas")}) e fica sem âncora: informe o nome no papel de quem assina.`);
  }
  return avisos;
}

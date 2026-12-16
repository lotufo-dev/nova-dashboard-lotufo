import type { Busca as Filtros, Rota } from "./rota";

// O dado da busca unica do topo (#819; moldura do kit, 03/12/2026): o contrato de GET /api/busca?q= e a resposta em secoes
// de opcoes, para a peca (Busca.tsx) so' desenhar. O recorte do perfil e' do servidor: sem SIGA, `processos` nao vem.
// Grupos, na ordem da tela: Obras, Medicoes, Processos, Notas (pelo numero) e Entidades (pelo nome ou CNPJ), decisao do
// dono de 03/12/2026. O resultado nao mostra a situacao nem o tempo sem movimentacao; so' avisa quando a medicao nao anda.

export type ObraAchada = { id: number; nome: string; contratante: string; orgao_sub: string | null };
/** `estado`: so' o da medicao que nao anda ("prevista", "cancelada", "desistida"), que a linha escreve; nulo na viva. */
export type MedicaoAchada = { id: number; contrato_id: number; titulo: string; competencia: string; obra: string; contratante: string;
  estado?: "prevista" | "cancelada" | "desistida" | null };
export type ProcessoAchado = { id: number; numero: string | null; assunto: string };
/** A nota fiscal ligada a uma medicao (a alocacao viva), pelo numero; sem valor em reais. */
export type NotaAchada = { id: number; numero: string; medicao_id: number; contrato_id: number; medicao: string; obra: string;
  emissao: string | null };
/** A empresa ou o consorcio do cadastro de Documentos. `papel`: lotufo, consorcio ou consorciada. */
export type EntidadeAchada = { id: number; nome: string; cnpj: string; papel: string };
type Grupo<T> = { itens: T[]; total: number };
export type RespostaBusca = { obras: Grupo<ObraAchada>; medicoes: Grupo<MedicaoAchada>; processos?: Grupo<ProcessoAchado>;
  notas?: Grupo<NotaAchada>; entidades?: Grupo<EntidadeAchada> };

/** Espera a pessoa parar de digitar antes de perguntar ao servidor. */
export const ESPERA_MS = 250;
/** O mesmo teto do servidor (`busca.MAX_PERGUNTA`). */
export const MAX_PERGUNTA = 100;
/** Quantas linhas cada grupo mostra (o servidor manda ate' 8 e o total). */
export const POR_GRUPO = 8;

/** Uma linha do resultado: `numero` vem antes do `principal`, em cinza (o numero da nota, da obra); `situacao`, depois do
 *  detalhe, no peso 500 (a medicao prevista, cancelada ou desistida). */
export type Opcao = { chave: string; numero?: string; principal: string; detalhe: string; situacao?: string; para: Rota;
  busca?: Filtros; secao?: string };
export type IdSecao = "obras" | "medicoes" | "processos" | "notas" | "entidades" | "ferramentas";
export type Secao = { id: IdSecao; rotulo: string; total: number; opcoes: Opcao[] };

/** Mac (e iPad com teclado): o atalho da busca e' Cmd+K; nos outros sistemas, Ctrl+K. O Ctrl+K do Mac fica com o
 *  campo de texto, onde ele apaga ate' o fim da linha. */
export function ehMac(): boolean {
  const n = typeof navigator === "undefined" ? undefined : navigator;
  const plataforma = (n as (Navigator & { userAgentData?: { platform?: string } }) | undefined)?.userAgentData?.platform
    || n?.platform || n?.userAgent || "";
  return /mac|iphone|ipad/i.test(plataforma);
}

function juntar(...partes: (string | null | undefined)[]): string {
  return partes.filter(Boolean).join(" · ");
}

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
/** "2026-10" -> "competência out/2026" (vocabulario da moldura aprovada). */
export function competenciaCurta(c: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(c ?? "");
  return m ? `competência ${MESES[Number(m[2]) - 1]}/${m[1]}` : "";
}

/** "2026-11-18" -> "18/11/2026". */
function data(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

const PAPEL: Record<string, string> = { lotufo: "própria", consorcio: "consórcio", consorciada: "consorciada" };

/** As ferramentas que a busca acha pelo nome (#1023), sem perguntar ao servidor: paginas fora do menu que a pessoa so'
 *  acharia pelo endereco. `palavras`: o que pode ser digitado; cada palavra da pergunta precisa comecar uma delas. */
type Ferramenta = { chave: string; principal: string; detalhe: string; palavras: string; para: Rota };
const FERRAMENTAS: readonly Ferramenta[] = [
  { chave: "f-ancoras", principal: "Âncoras DocuSign", detalhe: "Preparar PDF para assinatura",
    palavras: "ancoras ancora docusign preparar pdf para assinatura assinar", para: { tela: "ancoras-docusign" } },
];

/** As ferramentas que casam a pergunta. `permitida` diz se o perfil abre a pagina (a diretoria nao tem as ancoras). */
export function ferramentasAchadas(q: string, permitida: (r: Rota) => boolean): Opcao[] {
  const ts = termos(q);
  if (!ts.length) return [];
  return FERRAMENTAS
    .filter(f => permitida(f.para))
    .filter(f => { const ps = termos(f.palavras); return ts.every(t => ps.some(p => p.startsWith(t))); })
    .map(({ chave, principal, detalhe, para }) => ({ chave, principal, detalhe, para }));
}

/** A resposta do servidor em secoes de opcoes, na ordem da tela; secao sem item nao aparece. `ferramentas`: as que
 *  casam a pergunta (ferramentasAchadas), no fim. */
export function secoesDe(r: RespostaBusca, ferramentas: Opcao[] = []): Secao[] {
  const secoes: Secao[] = [
    { id: "obras", rotulo: "Obras", total: r.obras.total,
      opcoes: r.obras.itens.map(o => ({ chave: `o${o.id}`, principal: o.nome, detalhe: juntar(o.contratante, o.orgao_sub),
        para: { tela: "obra", id: o.id, aba: "ficha" } })) },
    { id: "medicoes", rotulo: "Medições", total: r.medicoes.total,
      opcoes: r.medicoes.itens.map(m => ({ chave: `m${m.id}`, principal: juntar(m.titulo, m.obra),
        detalhe: juntar(competenciaCurta(m.competencia), m.contratante), situacao: m.estado ?? undefined,
        para: { tela: "medicao", obra: m.contrato_id, id: m.id } })) },
  ];
  if (r.processos) {
    secoes.push({ id: "processos", rotulo: "Processos", total: r.processos.total,
      opcoes: r.processos.itens.map(p => ({ chave: `p${p.id}`, principal: p.assunto, detalhe: p.numero ?? "",
        para: { tela: "siga-processo", id: p.id } })) });
  }
  if (r.notas) {
    secoes.push({ id: "notas", rotulo: "Notas", total: r.notas.total,
      opcoes: r.notas.itens.map(n => ({ chave: `n${n.id}`, numero: `Nota ${n.numero}`, principal: n.medicao,
        detalhe: juntar(n.obra, n.emissao ? `emitida em ${data(n.emissao)}` : null),
        para: { tela: "medicao", obra: n.contrato_id, id: n.medicao_id }, secao: "notas" })) });
  }
  if (r.entidades) {
    secoes.push({ id: "entidades", rotulo: "Entidades", total: r.entidades.total,
      opcoes: r.entidades.itens.map(e => ({ chave: `e${e.id}`, principal: e.nome, detalhe: juntar(e.cnpj, PAPEL[e.papel] ?? e.papel),
        para: { tela: "documentos" }, busca: { empresa: String(e.id) } })) });
  }
  secoes.push({ id: "ferramentas", rotulo: "Ferramentas", total: ferramentas.length, opcoes: ferramentas });
  return secoes.filter(s => s.opcoes.length > 0);
}

/* ------------------------------------------------------------------ realce das palavras achadas */

const PARADAS = new Set(["a", "o", "e", "da", "de", "do", "das", "dos", "na", "no", "em"]);
const norm1 = (c: string) => c.replace("ª", "a").replace("º", "o").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** As palavras da pergunta, sem acento e sem as palavras vazias ("15ª medição 388" -> ["15a", "medicao", "388"]). */
export function termos(q: string): string[] {
  return [...q].map(norm1).join("").split(/[^a-z0-9]+/).filter(t => t && !PARADAS.has(t));
}

/** Os trechos do texto que comecam uma palavra e casam uma palavra da pergunta, para o <mark>: [inicio, fim) por trecho.
 *  O hifen entre letra e numero e' pulado ("mt388" marca "MT-388"), como a busca do servidor. */
export function trechosAchados(texto: string, q: string): [number, number][] {
  const ts = termos(q);
  const chars = [...texto];
  const n = chars.map(norm1);
  const marca = new Array<boolean>(chars.length).fill(false);
  const alnum = (c: string) => /[a-z0-9]/.test(c);
  for (const t of ts) {
    for (let i = 0; i < n.length; i++) {
      if (i > 0 && alnum(n[i - 1] ?? "")) continue;
      let j = i, k = 0;
      while (j < n.length && k < t.length) {
        if (n[j] === t[k]) { j++; k++; }
        else if (n[j] === "-" && k > 0) j++;
        else break;
      }
      if (k === t.length) for (let x = i; x < j; x++) marca[x] = true;
    }
  }
  const trechos: [number, number][] = [];
  let ini = -1;
  marca.forEach((m, i) => {
    if (m && ini < 0) ini = i;
    if (!m && ini >= 0) { trechos.push([ini, i]); ini = -1; }
  });
  if (ini >= 0) trechos.push([ini, marca.length]);
  return trechos;   // indices em pontos de codigo ([...texto]), nao em unidades da string
}

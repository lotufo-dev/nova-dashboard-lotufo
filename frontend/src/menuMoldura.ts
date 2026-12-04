import { itemDe, type ItemMenu } from "./navegacao";
import { pode } from "./permissoes";
import type { Rota } from "./rota";

// O MENU DA MOLDURA (mapa da nova dashboard aprovado pelo dono em 02/12/2026; moldura aprovada em 03/12/2026, decisoes em
// docs/identidade-ta.md, secao "Moldura"): oito itens sem subitens, em quatro grupos. A Inicio fica no alto, sem rotulo;
// Operacao: Medicoes, Obras, SIGA, Documentos; Gestao: Financeiro, Licitacoes; Sistema: Administracao. As vistas de cada
// item sao abas dentro da pagina. Engenharia ve 6 itens; administracao, 7 ou 8; diretoria, os mesmos 6 da engenharia
// (sem botao de gravar). Minha conta fica no menu do avatar.
//
// Enquanto cada tela nao e' refeita no kit, a area que hoje tem varias paginas (Medicoes, Documentos, Financeiro,
// Licitacoes) mostra uma fileira de ABAS PROVISORIAS no alto da pagina antiga, com os nomes de hoje, para nenhuma
// pagina ficar sem caminho depois que o menu perdeu os subitens. A tela refeita traz as abas dela e a fileira sai.
// Avisos e Ancoras DocuSign ficam fora do menu (o mapa as tira); o endereco continua abrindo.

export type IdItem = "inicio" | "medicoes" | "obras" | "siga" | "documentos" | "financeiro" | "licitacoes" | "administracao";
export type IconeItem = "grade" | "prancheta" | "predio" | "orgao" | "pasta" | "barras" | "folha" | "controles";

export type Aba = { pagina: ItemMenu | "medicoes-quadro"; rotulo: string; para: Rota };

type Item = {
  id: IdItem; rotulo: string; icone: IconeItem;
  /** o endereco do item (a primeira vista) */
  para: Rota;
  /** as paginas de hoje que acendem o item */
  paginas: readonly ItemMenu[];
  /** as abas provisorias (so' nas areas com mais de uma pagina) */
  abas?: readonly Aba[];
};

export const ITENS: Record<IdItem, Item> = {
  inicio: { id: "inicio", rotulo: "Início", icone: "grade", para: { tela: "inicio" }, paginas: ["inicio"] },
  medicoes: {
    id: "medicoes", rotulo: "Medições", icone: "prancheta", para: { tela: "medicoes" }, paginas: ["medicoes", "resumo-medicoes"],
    abas: [
      { pagina: "medicoes", rotulo: "Fila", para: { tela: "medicoes" } },
      { pagina: "medicoes-quadro", rotulo: "Quadro do mês", para: { tela: "medicoes", aba: "quadro" } },
      { pagina: "resumo-medicoes", rotulo: "Resumo das medições", para: { tela: "resumo-medicoes" } },
    ],
  },
  obras: { id: "obras", rotulo: "Obras", icone: "predio", para: { tela: "obras" }, paginas: ["obras"] },
  siga: { id: "siga", rotulo: "SIGA", icone: "orgao", para: { tela: "siga" }, paginas: ["siga"] },
  documentos: {
    id: "documentos", rotulo: "Documentos", icone: "pasta", para: { tela: "documentos" }, paginas: ["certidoes", "regularidade", "garantias"],
    abas: [
      { pagina: "certidoes", rotulo: "Certidões", para: { tela: "documentos" } },
      { pagina: "regularidade", rotulo: "Regularidade mensal", para: { tela: "documentos", pagina: "regularidade" } },
      { pagina: "garantias", rotulo: "Garantias", para: { tela: "documentos", pagina: "garantias" } },
    ],
  },
  financeiro: {
    id: "financeiro", rotulo: "Financeiro", icone: "barras", para: { tela: "a-receber" }, paginas: ["a-receber", "fechamento"],
    abas: [
      { pagina: "a-receber", rotulo: "Em aberto", para: { tela: "a-receber" } },
      { pagina: "fechamento", rotulo: "Fechamento", para: { tela: "fechamento" } },
    ],
  },
  licitacoes: {
    id: "licitacoes", rotulo: "Licitações", icone: "folha", para: { tela: "licitacoes" },
    paginas: ["licitacoes", "licitacoes-favoritas", "licitacoes-todas", "licitacoes-resultados", "licitacoes-fontes"],
    abas: [
      { pagina: "licitacoes", rotulo: "Triagem", para: { tela: "licitacoes" } },
      { pagina: "licitacoes-favoritas", rotulo: "Favoritas", para: { tela: "licitacoes-favoritas" } },
      { pagina: "licitacoes-todas", rotulo: "Todas", para: { tela: "licitacoes-todas" } },
      { pagina: "licitacoes-resultados", rotulo: "Resultados", para: { tela: "licitacoes-resultados" } },
      { pagina: "licitacoes-fontes", rotulo: "Fontes", para: { tela: "licitacoes-fontes" } },
    ],
  },
  administracao: { id: "administracao", rotulo: "Administração", icone: "controles", para: { tela: "admin" }, paginas: ["admin"] },
};

export type Grupo = { rotulo: string | null; itens: IdItem[] };

const GRUPOS: readonly { rotulo: string | null; itens: readonly IdItem[] }[] = [
  { rotulo: null, itens: ["inicio"] },
  { rotulo: "Operação", itens: ["medicoes", "obras", "siga", "documentos"] },
  { rotulo: "Gestão", itens: ["financeiro", "licitacoes"] },
  { rotulo: "Sistema", itens: ["administracao"] },
];

type Quem = { perfil: string; permissoes?: readonly string[] };

/** O perfil ve o item? O SIGA e' de quem tem `ver_siga` e as Licitacoes de quem tem `ver_licitacoes` (o servidor decide,
 *  permissoes.ts); a Administracao, so' do perfil admin. Os outros cinco sao de todos os perfis. */
export function temItem(q: Quem, id: IdItem): boolean {
  const permissoes = q.permissoes ?? [];
  switch (id) {
    case "siga": return pode({ permissoes }, "ver_siga");
    case "licitacoes": return pode({ permissoes }, "ver_licitacoes");
    case "administracao": return q.perfil === "admin";
    default: return true;
  }
}

/** Os grupos do menu do perfil, na ordem; grupo sem item nao aparece. */
export function gruposDe(q: Quem): Grupo[] {
  return GRUPOS.map(g => ({ rotulo: g.rotulo, itens: g.itens.filter(i => temItem(q, i)) })).filter(g => g.itens.length > 0);
}

/** O item aceso: a pagina e o que esta' dentro dela (Obra e contratante acendem Obras; Medicao, Nova medicao e o envio da
 *  nota acendem Medicoes; a pagina da empresa acende Documentos). Avisos, Ancoras DocuSign e Minha conta nao acendem nada. */
export function itemAceso(r: Rota): IdItem | null {
  if (r.tela === "medicao" || r.tela === "nova-medicao" || r.tela === "notas-envio") return "medicoes";
  const pagina = itemDe(r);
  if (pagina === null) return null;
  return (Object.values(ITENS).find(i => i.paginas.includes(pagina))?.id) ?? null;
}

/** A aba provisoria acesa e as abas da area, para a pagina antiga; nulo quando a area tem uma pagina so' ou a rota nao e'
 *  uma das paginas das abas (a obra, a medicao, a empresa). Toda pagina das abas e' de quem ve o item (o recorte de cada
 *  uma em navegacao.ts e' o mesmo do item), entao a fileira e' a mesma para todos os perfis que a veem. */
export function abasDe(r: Rota): { abas: readonly Aba[]; acesa: Aba["pagina"] } | null {
  const id = itemAceso(r);
  const item = id ? ITENS[id] : null;
  if (!item?.abas) return null;
  const acesa: Aba["pagina"] | null = r.tela === "medicoes" ? (r.aba === "quadro" ? "medicoes-quadro" : "medicoes")
    : r.tela === "documentos" ? (r.pagina ?? "certidoes")
    : item.abas.some(a => a.pagina === r.tela) ? (r.tela as ItemMenu) : null;
  return acesa === null ? null : { abas: item.abas, acesa };
}

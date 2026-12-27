import { brl } from "./formato";
import { partesDaObra } from "./listaObras";
import { tituloMedicao } from "./medicao";
import type { Parada } from "./parada";
import type { Busca } from "./rota";

// O Financeiro (docs/adr/0023): o que o servidor manda para as abas Em aberto (`app/a_receber.py`, GET /api/a-receber) e
// Fechamento (`app/fechamento.py`, GET /api/fechamento), e as contas de tela que nao sao dinheiro: o recorte do filtro,
// a escala do grafico, o texto do recorte do CSV. O Em aberto e' a conta de `fechamento.em_aberto`, uma so' em todas as
// telas; a tela nao soma nada que o servidor nao tenha somado, so' escolhe o grupo do contratante escolhido.

export type BaixasRm = { lidas_em: string | null; atrasadas: boolean };
export type Processo = { tipo: "processo" | "oficio"; numero: string } | null;

/** Uma linha do em aberto: (a) a nota protocolada nao paga (`nota`, a paga em parte pelo que falta), (a') o repasse do
 *  consorcio sem baixa (`repasse`, o orgao ja' pagou em `orgao_pagou_em`) ou (b) a medicao protocolada sem nota
 *  vinculada (`sem_nota`). `parada`: os dias uteis desde o primeiro protocolo (sem protocolo, desde a emissao). */
export type LinhaEmAberto = {
  tipo_aberto: "nota" | "repasse" | "sem_nota"; nota_id: number | null; numero: string | null; valor_centavos: number;
  nota_valor_centavos: number | null; paga_em_parte: boolean; sem_atualizacao_desde: string | null;
  contrato_id: number; obra: string; obra_numero: string | null; medicao_id: number; medicao_numero: number; tipo: string;
  competencia: string; protocolo_em: string | null; emitida_em: string | null;
  processo?: Processo; parada?: Parada | null; orgao_pagou_em?: string | null;
};

/** A nota de cobranca sem medicao vinculada, fora do total. */
export type NotaSolta = {
  nota_id: number; numero: string; contrato_id: number; obra: string; obra_numero: string | null; emissao: string | null;
  valor_centavos: number; paga_em_parte: boolean; ligada_a_medicao_nao_enviada?: boolean;
};

/** O par sugerido: a nota sem medicao e a medicao sem nota da mesma obra (so' sugestao, docs/adr/0005). */
export type ParSugerido = {
  nota_id: number; nota_numero: string; contrato_id: number; obra: string; obra_numero: string | null; medicao_id: number;
  medicao_numero: number; tipo: string; competencia: string;
};

export type APartes = {
  notas_sem_medicao: NotaSolta[]; notas_sem_medicao_centavos: number; anteriores: LinhaEmAberto[]; anteriores_centavos: number;
  sem_atualizacao: { desde: string; valor_centavos: number; quantidade: number } | null; pares: ParSugerido[];
};

export type GrupoEmAberto = {
  contratante: string; chave: string | null; quantidade: number; em_aberto_centavos: number; por_ano: Record<string, number>;
  linhas: LinhaEmAberto[]; a_parte: APartes;
};

export type RespostaEmAberto = {
  anos: string[]; hoje: string; baixas_rm: BaixasRm; obra: { contrato_id: number; obra: string; obra_numero: string | null } | null;
  total_a_receber_liberado: boolean; em_aberto_centavos?: number; por_ano?: Record<string, number>; quantidade?: number;
  a_parte?: APartes; contratantes?: GrupoEmAberto[];
};

export type Numeros = {
  medido_centavos: number; aprovado_centavos: number; protocolado_centavos: number; recebido_centavos: number | null;
  em_aberto_centavos: number | null; aprovado_com_pedido_centavos: number; pedido_do_aprovado_centavos: number;
  abaixo_do_pedido_centavos: number;
  // o que falta nas notas que o RM deixou de informar: fora do em aberto (protocolado - recebido = em aberto + este)
  sem_atualizacao_centavos?: number | null;
};
export type Situacao = "sem_valor" | "aprovada_sem_protocolo" | "em_analise" | "no_passo" | "sem_nota" | "aguarda_repasse" | "paga_em_parte" | "em_aberto"
  | "sem_atualizacao" | "recebida";
export type MedicaoDoMes = Numeros & {
  medicao_id: number; contrato_id: number; obra: string; obra_numero: string | null; numero: number; tipo: string;
  competencia: string; notas: { nota_id: number; numero: string; sem_atualizacao_desde?: string | null }[]; acima_do_pedido_centavos: number;
  situacao: Situacao | null;
  /** o passo da vez, em `no_passo` */
  passo?: string | null;
};
export type ObraDoMes = Numeros & { contrato_id: number; obra: string; obra_numero: string | null; medicoes: MedicaoDoMes[]; sem_protocolo: number };
export type MesDoAno = Numeros & { competencia: string; obras: ObraDoMes[]; sem_protocolo: number; aprovadas_sem_protocolo: number };
export type DoContratante = Numeros & { contratante: string; contratante_chave: string | null; participacao_medido_por_mil: number | null };
export type MedicaoCitada = { contrato_id: number; obra: string; obra_numero: string | null; medicao_id: number; medicao_numero: number; tipo: string; competencia: string };
export type Cobertura = { aprovado_centavos: number; com_nota_centavos: number; sem_nota_centavos: number; medicoes_sem_nota: number;
  percentual: number | null; medicoes?: MedicaoCitada[] };
export type NotaDifere = MedicaoCitada & { notas_centavos: number; cota_centavos: number; diferenca_centavos: number };

export type RespostaFechamento = {
  anos: string[]; competencia_atual: string; meses: MesDoAno[]; por_ano: Record<string, Numeros & { meses: number }>;
  acumulado: { ate_mes: string | null } & Record<string, Numeros | string | null>;
  por_contratante: Record<string, DoContratante[]>;
  cobertura: Record<string, Cobertura>; notas_diferem: NotaDifere[]; pares_mistos: MedicaoCitada[];
  diferenca_critica_por_mil: number; total_a_receber_liberado: boolean; baixas_rm?: BaixasRm;
};

export type Vista = "mes" | "comparar" | "contratantes";
export type Metrica = "medido" | "aprovado" | "prot" | "receb";
export const CAMPO_DA_METRICA: Record<Metrica, keyof Numeros> = {
  medido: "medido_centavos", aprovado: "aprovado_centavos", prot: "protocolado_centavos", receb: "recebido_centavos",
};
export const ROTULO_DA_METRICA: Record<Metrica, string> = { medido: "Medido", aprovado: "Aprovado", prot: "Protocolado", receb: "Recebido" };

// ------------------------------------------------------------------------------------------------------- formato

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MES3 = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "AAAA-MM" -> o nome do mes ("outubro"). */
export const nomeDoMes = (comp: string) => MESES[Number(comp.slice(5, 7)) - 1] ?? comp;
/** O nome do mes com a primeira letra grande ("Outubro"), para a linha da tabela. */
export const nomeDoMesGrande = (comp: string) => { const n = nomeDoMes(comp); return n.charAt(0).toUpperCase() + n.slice(1); };
/** "AAAA-MM" -> "out/2026". */
export const mesAno = (comp: string) => `${MES3[Number(comp.slice(5, 7)) - 1] ?? "?"}/${comp.slice(0, 4)}`;
/** "AAAA-MM" -> "out". */
export const mesCurto = (comp: string) => MES3[Number(comp.slice(5, 7)) - 1] ?? comp;
/** Milhoes de reais com duas casas ("R$ 12,34 mi"), para a dica do grafico. */
export const milhoes = (c: number) => `R$ ${(c / 1e8).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mi`;
/** A parte n do todo d em porcentagem, uma casa ("1,2%"); sem todo, "0,0%". */
export const porcento = (n: number, d: number) =>
  `${(d ? (n / d) * 100 : 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
/** A variacao de a para b ("12,3%"), em modulo; quem diz se subiu e' `b >= a`. */
export const variacaoTexto = (a: number, b: number) =>
  `${Math.abs(((b - a) / a) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

/** O titulo da medicao em minusculas, para o meio da frase e a linha da tabela: "4ª medição", "reajuste da 4ª medição". */
export function nomeDaMedicao(m: { numero: number; tipo: string }): string {
  const t = tituloMedicao(m);
  return t.charAt(0).toLowerCase() + t.slice(1).replace("Medição", "medição");
}

/** O numero curto e o nome da obra, separados (o numero vai em cinza, .k-tabela__numero). */
export const obraEmPartes = (o: { obra: string; obra_numero?: string | null }) => partesDaObra(o.obra, o.obra_numero);

/** "Proc. 2026/0412" ou "Ofício 0410/2026", o numero que identifica a cobranca no orgao. */
export const textoDoProcesso = (p: Processo | undefined) => (p ? `${p.tipo === "oficio" ? "Ofício" : "Proc."} ${p.numero}` : null);

/** "2026-12-02T14:10" -> ["02/12", "14:10"]; a hora local que o servidor ja' mandou. */
export function diaEHora(iso: string): [string, string] {
  return [`${iso.slice(8, 10)}/${iso.slice(5, 7)}`, iso.slice(11, 16)];
}

// --------------------------------------------------------------------------------------------- em aberto: recorte

export type OpcaoContratante = { chave: string; nome: string; quantidade: number; conhecido: boolean };

const temAParte = (a: APartes) => a.notas_sem_medicao.length > 0 || a.anteriores.length > 0 || !!a.sem_atualizacao;

/** As opcoes do filtro por contratante: os que tem chave e alguma nota (no total ou a' parte), na ordem do servidor (o
 *  maior em aberto primeiro), e o escolhido mesmo sem nada. O contratante sem orgao no cadastro nao vira opcao: o
 *  grupo dele fica so' em Todos. A chave que nao e' de contratante nenhum ("?contratante=detran-mt") entra como ela
 *  mesma, com zero. */
export function opcoesDeContratante(grupos: GrupoEmAberto[], atual: string | null): OpcaoContratante[] {
  const out: OpcaoContratante[] = grupos
    .filter(g => g.chave !== null && (g.quantidade > 0 || temAParte(g.a_parte) || g.chave === atual))
    .map(g => ({ chave: g.chave as string, nome: g.contratante, quantidade: g.quantidade, conhecido: true }));
  if (atual && !out.some(o => o.chave === atual)) out.push({ chave: atual, nome: atual, quantidade: 0, conhecido: false });
  return out;
}

/** A chave do contratante escolhido como o servidor a escreve: "?contratante=SINFRA" e' a "sinfra" da resposta (o
 *  servidor compara sem diferenciar maiusculas, `contratante.py`). A que nao e' de grupo nenhum fica como veio. */
export function chaveDoRecorte(grupos: GrupoEmAberto[], valor: string | null | undefined): string | null {
  if (!valor) return null;
  const alvo = valor.toLowerCase();
  return grupos.find(g => g.chave !== null && g.chave.toLowerCase() === alvo)?.chave ?? valor;
}

/** O numero do recorte como o servidor o manda: o total e os anos da resposta (todos ou a obra) ou os do grupo
 *  escolhido. A tela nao soma de novo o que o servidor ja' somou. */
export function numeroDoRecorte(r: RespostaEmAberto, atual: string | null): { total: number; porAno: Record<string, number> } {
  if (!atual) return { total: r.em_aberto_centavos ?? 0, porAno: r.por_ano ?? {} };
  const g = r.contratantes?.find(x => x.chave === atual);
  return { total: g?.em_aberto_centavos ?? 0, porAno: g?.por_ano ?? {} };
}

/** Os grupos do recorte: todos, ou so' o do contratante escolhido. */
export const gruposDoRecorte = (grupos: GrupoEmAberto[], atual: string | null) =>
  atual ? grupos.filter(g => g.chave === atual) : grupos;

/** O a' parte do recorte: o do servidor (todos) ou o do grupo escolhido. */
export function aParteDoRecorte(r: RespostaEmAberto, atual: string | null): APartes | null {
  if (!r.a_parte) return null;
  if (!atual) return r.a_parte;
  return r.contratantes?.find(g => g.chave === atual)?.a_parte ?? null;
}

/** O texto do recorte do CSV, na dica do botao e na mensagem de baixado: "SINFRA · 8 notas, mais 2 À parte, marcadas
 *  como fora do total". */
export function recorteDoCsv(nome: string | null, notas: number, aParte: number): string {
  const base = `${nome ?? "todos os contratantes"} · ${notas} ${notas === 1 ? "nota" : "notas"}`;
  return aParte ? `${base}, mais ${aParte} À parte, marcada${aParte > 1 ? "s" : ""} como fora do total` : base;
}

/** O recorte do CSV, para a dica do botao e a mensagem de baixado (o texto, igual ao do prototipo). */
export function recorteDoEmAberto(r: RespostaEmAberto, busca: Busca): string {
  const ct = chaveDoRecorte(r.contratantes ?? [], busca.contratante);
  const grupos = gruposDoRecorte(r.contratantes ?? [], ct);
  const notas = grupos.reduce((a, g) => a + g.quantidade, 0);
  const ap = aParteDoRecorte(r, ct);
  const parte = ap ? ap.notas_sem_medicao.length + ap.anteriores.length + (ap.sem_atualizacao?.quantidade ?? 0) : 0;
  const nome = r.obra ? `obra ${r.obra.obra}` : ct ? (r.contratantes?.find(g => g.chave === ct)?.contratante ?? ct) : null;
  return recorteDoCsv(nome, notas, parte);
}

/** O nome do CSV do Em aberto, o mesmo que o servidor da' (`financeiro_csv.nome_em_aberto`). */
export function nomeDoCsvEmAberto(hoje: string, obra: string | null, chave: string | null): string {
  return `em-aberto-${obra ? `obra-${obra}-` : chave ? `${chave}-` : ""}${hoje}.csv`;
}

// ------------------------------------------------------------------------------------------------ fechamento: grafico

/** A escala do eixo do grafico em centavos: o passo redondo (1, 2, 2,5, 5, 10... milhoes) que deixa ate' 5 faixas, e
 *  o topo, o primeiro multiplo do passo acima do maior valor. */
export function escalaDoGrafico(maior: number): { passo: number; topo: number } {
  const passo = [1, 2, 2.5, 5, 10, 20, 25, 50].map(x => x * 1e8).find(s => maior / s <= 5) ?? 1e10;
  return { passo, topo: Math.max(passo, Math.ceil(maior / passo) * passo) };
}

// --------------------------------------------------------------------------------------------------- endereco

/** O que o endereco pede ao Fechamento: o ano (o mais novo quando falta ou nao e' da pagina), a vista, a metrica e o mes
 *  aberto (?mes=AAAA-MM, que tambem escolhe o ano dele). */
/** Os anos enquanto a resposta nao chega: de 2025 ao ano de hoje, como o servidor (`fechamento.anos`). */
export function anosAteHoje(hoje: Date = new Date()): string[] {
  const out: string[] = [];
  for (let a = 2025; a <= Math.max(2025, hoje.getFullYear()); a++) out.push(String(a));
  return out;
}

export function estadoDoFechamento(busca: Busca, anos: string[]): { ano: string; vista: Vista; metrica: Metrica; mes: string | null } {
  const mes = /^\d{4}-\d{2}$/.test(busca.mes ?? "") && anos.includes(busca.mes.slice(0, 4)) ? busca.mes : null;
  const ano = mes ? mes.slice(0, 4) : anos.includes(busca.ano ?? "") ? busca.ano : anos[anos.length - 1];
  const vista: Vista = busca.vista === "comparar" || busca.vista === "contratantes" ? busca.vista : "mes";
  const metrica: Metrica = busca.metrica === "aprovado" || busca.metrica === "prot" || busca.metrica === "receb" ? busca.metrica : "medido";
  return { ano, vista, metrica, mes };
}

/** A diferenca do aprovado contra o solicitado e se passou do limite (em milesimos do solicitado). */
export function diferencaDoAprovado(x: Numeros, limitePorMil: number): { corte: number; critica: boolean; pct: string } | null {
  const corte = x.abaixo_do_pedido_centavos;
  if (!corte || !x.pedido_do_aprovado_centavos) return null;
  return { corte, critica: (corte / x.pedido_do_aprovado_centavos) * 1000 > limitePorMil, pct: porcento(corte, x.pedido_do_aprovado_centavos) };
}

/** "1,0%": o limite da diferenca em porcentagem. */
export const limiteEmTexto = (porMil: number) => `${(porMil / 10).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

export const brlOuNada = (c: number | null | undefined) => (c ? brl(c) : null);

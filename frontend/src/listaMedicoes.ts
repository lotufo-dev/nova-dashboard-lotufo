import type { ComQuem, ComparadosDaLinha } from "./filaMedicoes";
import type { ObraResumo } from "./resumoMedicoes";
import type { Busca } from "./rota";

// Tela Medicoes na identidade TA (issue #923): os tipos de GET /api/medicoes/lista (`fila_medicoes.lista` no servidor,
// que guarda o contrato da resposta) e o que a tela filtra. A situacao, com quem esta', o passo da vez, a ordem das
// linhas, os numeros dos cartoes e a diferenca entre o aprovado e o protocolado vem prontos; aqui so' ha' filtro.

export type SituacaoDaLista = "pendente" | "enviada" | "aprovada";
export type PassoDaLista = { numero: number; nome: string; situacao: "feito" | "atual" | "futuro" };

/** Uma linha da lista: a medicao (ou a medicao com o reajuste dela) ou a obra ativa sem medicao na competencia (sem
 *  `medicao_id`). `passo.numero`: 0 na nao iniciada, 1 a 5 no passo da vez, 6 com a nota enviada (recebida ou nao: a
 *  lista nao distingue). */
export type LinhaDaLista = ComparadosDaLinha & {
  contrato_id: number; obra: string; contratante: string | null;
  medicao_id: number | null; medicao_ids: number[]; medicao: string | null; competencia: string;
  situacao: SituacaoDaLista; com_quem: ComQuem | null;
  passo: { numero: number; nome: string | null; posicao: number | null; total: number };
  passos: PassoDaLista[]; nota_enviada_em: string | null;
};
export type ListaMedicoes = {
  hoje: string; mes: string; obras: ObraResumo[];
  numeros: { pendentes: number; enviadas: number; aprovadas: number; anteriores: number };
  linhas: LinhaDaLista[]; anteriores: LinhaDaLista[];
};

export const SITUACOES: readonly SituacaoDaLista[] = ["pendente", "enviada", "aprovada"];
export const ROTULO_DA_SITUACAO: Record<SituacaoDaLista, string> = { pendente: "Pendente", enviada: "Enviada", aprovada: "Aprovada" };
export const COM_QUEM: readonly ComQuem[] = ["lotufo", "faturamento", "orgao"];
export const ROTULO_DE_QUEM: Record<ComQuem, string> = { lotufo: "Lotufo", faturamento: "Faturamento", orgao: "Órgão" };

/** O que a pessoa escolheu: a aba da situacao (nula = todas), o texto da busca por obra e os dois filtros. */
export type Filtros = { situacao: SituacaoDaLista | null; busca: string; quem: ComQuem[]; contratantes: string[] };

/** Sem acento e sem caixa: "estacoes" acha "Estações". */
export const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** As linhas que passam nos filtros, na ordem em que vieram (a do servidor). A linha sem `com_quem` (a nao iniciada e a
 *  aprovada) e a sem contratante saem quando o filtro correspondente tem alguma escolha. */
export function filtrar(linhas: LinhaDaLista[], f: Filtros): LinhaDaLista[] {
  const termo = semAcento(f.busca.trim());
  return linhas.filter(l => (f.situacao === null || l.situacao === f.situacao)
    && (termo === "" || semAcento(l.obra).includes(termo))
    && (f.quem.length === 0 || (l.com_quem !== null && f.quem.includes(l.com_quem)))
    && (f.contratantes.length === 0 || (l.contratante !== null && f.contratantes.includes(l.contratante))));
}

/** Os contratantes do filtro: os das linhas da resposta e os que ja' estao escolhidos (o escolhido num mes continua a'
 *  vista no mes em que nao tem linha, para poder ser desmarcado), em ordem alfabetica. */
export function contratantesDe(d: Pick<ListaMedicoes, "linhas" | "anteriores">, escolhidos: string[] = []): string[] {
  const nomes = [...d.linhas, ...d.anteriores].map(l => l.contratante).filter((c): c is string => !!c);
  return [...new Set([...nomes, ...escolhidos])].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

// Os filtros moram na busca do endereco (F5 e o link copiado abrem a mesma lista): `?situacao=enviada`,
// `?quem=lotufo;orgao`, `?contratante=SINFRA;MTPAR`. O texto da busca por obra nao vai para la'.
const SEPARADOR = ";";
const partes = (v: string | undefined) => (v ?? "").split(SEPARADOR).map(s => s.trim()).filter(Boolean);

export function filtrosDaBusca(busca: Busca): Omit<Filtros, "busca"> {
  const situacao = SITUACOES.find(s => s === busca.situacao) ?? null;
  return { situacao, quem: COM_QUEM.filter(q => partes(busca.quem).includes(q)), contratantes: partes(busca.contratante) };
}

/** O valor de um filtro de varias escolhas para a busca do endereco; vazio vira nulo (sai da URL). */
export const paraBusca = (escolhas: string[]) => (escolhas.length ? escolhas.join(SEPARADOR) : null);

/** Marca ou desmarca uma escolha, sem repetir. */
export const alternar = <T extends string>(lista: T[], item: T, marcado: boolean): T[] =>
  marcado ? [...new Set([...lista, item])] : lista.filter(x => x !== item);

import type { Acao, ComQuem, ComparadosDaLinha } from "./filaMedicoes";
import type { ObraResumo } from "./resumoMedicoes";
import type { Busca } from "./rota";

// Tela Medicoes na identidade TA, uma fila sem mes (issue #925, aprovada pelo dono em 01/12/2026): os tipos de
// GET /api/medicoes/lista (`fila_medicoes.lista` no servidor, que guarda o contrato da resposta) e o que a tela filtra.
// Com quem esta', os grupos, a ordem das linhas, os dias parados com o tom, o proximo ato e a diferenca entre o aprovado
// e o pedido vem prontos; aqui so' ha' filtro e rotulo.

export type PassoDaLista = { numero: number; nome: string; situacao: "feito" | "atual" | "futuro" };
export type TomDaParada = "neutro" | "alerta" | "ruim";
/** O ato do botao da linha: o da fila, mais o "Iniciar" da obra sem medicao na competencia em trabalho. */
export type AtoDaLista = Acao | "iniciar_medicao";

/** Uma linha: a medicao aberta (ou a medicao com o reajuste dela), a obra sem medicao na competencia em trabalho (sem
 *  `medicao_id`, passo 0) ou a concluida no mes (passo 6, com a nota enviada, sem `com_quem` nem `parada`). */
export type LinhaDaLista = ComparadosDaLinha & {
  contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null;
  medicao_id: number | null; medicao_ids: number[]; medicao: string | null; competencia: string;
  com_quem: ComQuem | null;
  passo: { numero: number; nome: string | null; posicao: number | null; total: number };
  passos: PassoDaLista[];
  parada: { dias_uteis: number | null; desde: string | null; tom: TomDaParada | null } | null;
  acao: AtoDaLista | null; nota_enviada_em: string | null;
};
export type GrupoDaLista = { com_quem: ComQuem; linhas: LinhaDaLista[] };
export type ListaMedicoes = {
  hoje: string; em_trabalho: string; obras: ObraResumo[];
  limites: { dias_alerta: number; dias_ruim: number };
  numeros: { abertas: number; com: Record<ComQuem, number>; concluidas: number };
  grupos: GrupoDaLista[]; concluidas: LinhaDaLista[];
};

/** O cabecalho de cada grupo: quem age e o que espera dele. */
export const GRUPO_DE_QUEM: Record<ComQuem, { rotulo: string; nota: string }> = {
  lotufo: { rotulo: "Com a Lotufo", nota: "a próxima ação é nossa" },
  faturamento: { rotulo: "Com o faturamento", nota: "emissão das notas" },
  orgao: { rotulo: "Com o órgão", nota: "análise e boletim" },
};
/** O texto do botao da linha da Lotufo: o nome do ato. */
export const ROTULO_DO_ATO: Record<AtoDaLista, string> = {
  iniciar_medicao: "Iniciar medição", enviar_planilha: "Enviar ao órgão", registrar_boletim: "Registrar boletim",
  gerar_espelho: "Conferir espelhos", enviar_espelho: "Conferir espelhos", enviar_nota: "Enviar a nota",
};

/** O que a pessoa escolheu: o texto da busca por obra e os dois filtros. */
export type Filtros = { busca: string; competencias: string[]; contratantes: string[] };

/** Sem acento e sem caixa: "estacoes" acha "Estações". */
export const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** As linhas que passam nos filtros, na ordem em que vieram (a do servidor). A linha sem contratante sai quando o filtro
 *  de contratante tem alguma escolha. */
export function filtrar(linhas: LinhaDaLista[], f: Filtros): LinhaDaLista[] {
  const termo = semAcento(f.busca.trim());
  return linhas.filter(l => (termo === "" || semAcento(l.obra).includes(termo))
    && (f.competencias.length === 0 || f.competencias.includes(l.competencia))
    && (f.contratantes.length === 0 || (l.contratante !== null && f.contratantes.includes(l.contratante))));
}

const todasAsLinhas = (d: Pick<ListaMedicoes, "grupos" | "concluidas">) => [...d.grupos.flatMap(g => g.linhas), ...d.concluidas];

/** As competencias do filtro: as das linhas e as ja' escolhidas (para poder desmarcar), da mais recente para a mais antiga. */
export function competenciasDe(d: Pick<ListaMedicoes, "grupos" | "concluidas">, escolhidas: string[] = []): string[] {
  return [...new Set([...todasAsLinhas(d).map(l => l.competencia), ...escolhidas])].sort((a, b) => b.localeCompare(a));
}

/** Os contratantes do filtro: os das linhas e os ja' escolhidos, em ordem alfabetica. */
export function contratantesDe(d: Pick<ListaMedicoes, "grupos" | "concluidas">, escolhidos: string[] = []): string[] {
  const nomes = todasAsLinhas(d).map(l => l.contratante).filter((c): c is string => !!c);
  return [...new Set([...nomes, ...escolhidos])].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

// Os filtros moram na busca do endereco (F5 e o link copiado abrem a mesma lista): `?competencia=2026-10;2026-09`,
// `?contratante=SINFRA;MTPAR`. O texto da busca por obra nao vai para la'.
const SEPARADOR = ";";
const partes = (v: string | undefined) => (v ?? "").split(SEPARADOR).map(s => s.trim()).filter(Boolean);
const COMPETENCIA = /^\d{4}-(0[1-9]|1[0-2])$/;

export function filtrosDaBusca(busca: Busca): Omit<Filtros, "busca"> {
  return { competencias: partes(busca.competencia).filter(c => COMPETENCIA.test(c)), contratantes: partes(busca.contratante) };
}

/** O valor de um filtro de varias escolhas para a busca do endereco; vazio vira nulo (sai da URL). */
export const paraBusca = (escolhas: string[]) => (escolhas.length ? escolhas.join(SEPARADOR) : null);

/** Marca ou desmarca uma escolha, sem repetir. */
export const alternar = <T extends string>(lista: T[], item: T, marcado: boolean): T[] =>
  marcado ? [...new Set([...lista, item])] : lista.filter(x => x !== item);

/** "6 dias úteis", "1 dia útil". */
export const diasUteis = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia útil" : "dias úteis"}`;

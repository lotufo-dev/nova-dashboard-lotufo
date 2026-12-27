import type { Acao, ComQuem, Comparados, ComparadosDaLinha } from "./filaMedicoes";
import { textoDoTempo } from "./parada";
import type { ObraResumo } from "./resumoMedicoes";
import type { Busca, Rota } from "./rota";
import { fmtMesAno, fmtMesCurto, fmtMesExtenso } from "./tempo";

// Medicoes, tres vistas no kit (issue #925, docs/adr/0024): a Fila (GET /api/medicoes/lista, `fila_medicoes.lista`),
// o Mes (GET /api/medicoes/mes, `medicoes_mes.mes`) e os 12 meses (GET /api/medicoes/12-meses). O servidor guarda o
// contrato de cada resposta: com quem esta', os grupos, a ordem, os dias sem movimentacao com o tom, o ato, o SIGA da
// linha do orgao, as etapas com as datas, as somas da faixa e a diferenca entre o aprovado e o solicitado vem prontos.
// Aqui ha' so' os tipos, o filtro e o rotulo.

export type PassoDaLista = { numero: number; nome: string; situacao: "feito" | "atual" | "futuro" };
export type TomDaParada = "neutro" | "alerta" | "ruim";
/** O ato da linha: o da fila, o "Iniciar medição" da obra sem medicao na competencia em trabalho e o "Anexar PDF da
 *  nota" da linha do faturamento parada ha' 7 dias uteis ou mais. */
export type AtoDaLista = Acao | "iniciar_medicao" | "anexar_nota";

/** O SIGA da linha do orgao: o processo mais parado das medicoes dela, ou nenhum. */
export type SigaDaLinha =
  | { sem_processo: true }
  | { sem_processo: false; processo_id: number; setor: string | null; link: string | null;
      dias_sem_movimentacao: number | null; sobrestado: boolean; lido_em: string | null; situacao_tempo: string | null };

/** Ha' quanto tempo a linha esta' no passo da vez. Zero dias uteis nao quer dizer hoje: `hoje` diz (`parada.ts`). */
export type ParadaDaLista = { dias_uteis: number | null; desde: string | null; hoje: boolean; tom: TomDaParada | null };
/** A prevista que a obra "não iniciada" ja' tem na competencia (`fila_medicoes.previstas_na`). `a_mao`: a obra lanca a
 *  medicao a' mao, e a Nova medicao recusaria a que ja' existe; nas outras, a Nova medicao a continua. */
export type PrevistaDoMes = { id: number; medicao: string; a_mao: boolean };

/** Uma linha da Fila: a medicao aberta (ou com o reajuste dela), a obra sem medicao na competencia em trabalho (sem
 *  `medicao_id`, passo 0) ou a concluida no mes (passo 6, com a nota enviada, sem `com_quem` nem `parada`). */
export type LinhaDaLista = ComparadosDaLinha & {
  contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null;
  medicao_id: number | null; medicao_ids: number[]; medicao: string | null; competencia: string;
  com_quem: ComQuem | null;
  passo: { numero: number; nome: string | null; posicao: number | null; total: number };
  passos: PassoDaLista[];
  parada: ParadaDaLista | null;
  acao: AtoDaLista | null; nota_enviada_em: string | null; siga?: SigaDaLinha | null;
  /** o orgao respondeu por e-mail e ninguem classificou: o instante da resposta mais nova */
  orgao_respondeu_em?: string | null;
  /** So' na nao iniciada: a competencia da ultima medicao da obra (nula: "sem medições"). */
  ultima_competencia?: string | null; prevista?: PrevistaDoMes | null;
};
export type GrupoDaLista = { com_quem: ComQuem; linhas: LinhaDaLista[] };
export type ListaMedicoes = {
  hoje: string; em_trabalho: string; obras: ObraResumo[];
  /** "X de Y obras enviaram" da competencia em trabalho, a conta da faixa do Mes (ausente so' no servidor antigo). */
  planilhas?: Pick<FaixaDoMes, "obras" | "obras_enviaram"> & {
    /** As obras com a medicao registrada e sem planilha a enviar, pelo numero do passo da vez. */
    esperam?: { passo: number; obras: number }[];
  };
  limites: { dias_alerta: number; dias_ruim: number; dias_anexar_nota?: number };
  numeros: { abertas: number; com: Record<ComQuem, number>; concluidas: number };
  grupos: GrupoDaLista[]; concluidas: LinhaDaLista[];
};

// ------------------------------------------------------------------------------------------------------------- mes

export type EtapaMes = "a_enviar" | "em_analise" | "boletim" | "nota" | "protocolado" | "recebido" | "sem_valor";
export type ColunaMes = Exclude<EtapaMes, "a_enviar" | "sem_valor">;
export const ETAPAS_MES: readonly EtapaMes[] = ["a_enviar", "em_analise", "boletim", "nota", "protocolado", "recebido", "sem_valor"];
export const COLUNAS_MES: readonly ColunaMes[] = ["em_analise", "boletim", "nota", "protocolado", "recebido"];

export type SituacaoDaEtapa = "feito" | "sem_registro" | "atual" | "futuro";
export type LinhaDoMes = ComparadosDaLinha & {
  contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null; encerrando: boolean;
  /** O contrato ativo (a obra encerrada com medicao na competencia aparece no Mes, mas nao na janela "Nova medição"). */
  ativa: boolean; inicio: string | null; medicao_id: number | null; medicao_ids: number[]; numero: number | null; medicao: string | null;
  nao_iniciada: boolean; ultima_competencia: string | null; prevista?: PrevistaDoMes | null; etapa: EtapaMes;
  etapas: Partial<Record<ColunaMes, { situacao: SituacaoDaEtapa; data: string | null }>>;
  passo: { numero: number; nome: string } | null; com_quem: ComQuem | null; acao: AtoDaLista | null;
  parada: ParadaDaLista | null;
  boletim_em: string | null; protocolo: { desde: string | null; em_aberto_dias: number | null; revisao: number | null } | null;
  siga: SigaDaLinha | null; valor_centavos: number | null;
};
export type FaixaDoMes = {
  etapas: { etapa: EtapaMes; linhas: number; obras: number; valor_centavos: number | null }[];
  total_centavos: number; obras: number; obras_enviaram: number;
};
export type GrupoDoMes = Comparados & { contratante: string; obras: number; linhas: LinhaDoMes[] };
export type Mes = {
  hoje: string; em_trabalho: string; competencia: string; primeira: string; rm_lido_em: string | null;
  limites: { dias_alerta: number; dias_ruim: number; dias_anexar_nota: number };
  faixas: { todos: FaixaDoMes; por_contratante: Record<string, FaixaDoMes> };
  grupos: GrupoDoMes[];
  encerramento: { contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null }[];
};

export const ROTULO_DA_ETAPA: Record<EtapaMes, string> = {
  sem_valor: "Encerrada sem valor",
  a_enviar: "A enviar", em_analise: "Em análise", boletim: "Boletim", nota: "Nota", protocolado: "Protocolado", recebido: "Recebido",
};
/** O nome curto da etapa na celula dos 12 meses. */
export const ROTULO_CURTO_DA_ETAPA: Record<EtapaMes, string> = {
  sem_valor: "Sem valor",
  a_enviar: "A enviar", em_analise: "Análise", boletim: "Boletim", nota: "Nota", protocolado: "Protoc.", recebido: "Receb.",
};
/** A etapa no endereco do Mes (?etapa=): a palavra da faixa, sem acento. */
export const ETAPA_NA_BUSCA: Record<EtapaMes, string> = {
  sem_valor: "sem-valor",
  a_enviar: "a-enviar", em_analise: "em-analise", boletim: "boletim", nota: "nota", protocolado: "protocolado", recebido: "recebido",
};
export function etapaDaBusca(v: string | undefined): EtapaMes | null {
  const e = ETAPAS_MES.find(x => ETAPA_NA_BUSCA[x] === v || x === v);
  return e ?? null;
}

// ---------------------------------------------------------------------------------------------------- 12 meses

export type SituacaoDaCelula = "recebida" | "sem_valor" | "andamento" | "breve" | "critico";
/** null antes do contrato; `sem_medicao`; `baixada` (so' medicao com baixa na competencia: existe, mas nao aparece). */
export type CelulaDoze = null | { sem_medicao: true } | { baixada: true } | {
  etapa: EtapaMes; situacao: SituacaoDaCelula; medicao_id: number | null; numero: number | null; medicao: string | null;
  nao_iniciada: boolean; passo: string | null; desde: string | null; dias_uteis: number | null;
};
export type ObraDoze = { contrato_id: number; obra: string; obra_numero?: string | null; encerrando: boolean; inicio: string | null; celulas: CelulaDoze[] };
export type DozeMeses = {
  hoje: string; em_trabalho: string; competencias: string[];
  limites: { dias_alerta: number; dias_ruim: number };
  grupos: { contratante: string; obras: ObraDoze[] }[];
};

// ------------------------------------------------------------------------------------------------------- rotulos

/** O cabecalho de cada grupo da Fila: o responsavel e o que se espera dele. */
export const GRUPO_DE_QUEM: Record<ComQuem, { rotulo: string; nota: string }> = {
  lotufo: { rotulo: "Responsável: Lotufo", nota: "" },
  faturamento: { rotulo: "Responsável: faturamento", nota: "emissão das notas" },
  orgao: { rotulo: "Responsável: órgão", nota: "análise e boletim" },
};
/** O texto do botao da linha: o nome do ato. */
export const ROTULO_DO_ATO: Record<AtoDaLista, string> = {
  corrigir_reenviar: "Corrigir e reenviar", iniciar_medicao: "Iniciar medição", enviar_planilha: "Enviar ao órgão", enviar_revisao: "Enviar revisão", registrar_boletim: "Registrar boletim",
  gerar_espelho: "Gerar espelho", enviar_espelho: "Enviar ao faturamento", validar_nota: "Validar a nota", enviar_nota: "Enviar a nota",
  anexar_nota: "Anexar PDF da nota", atender_pedido: "Atender pedido",
};

// --------------------------------------------------------------------------------------------------- competencia

/** "nov/2026". */
export const compCurta = fmtMesAno;
/** O apoio da obra nao iniciada na Fila e no Mes: a que ja' se lancou a' mao ali, "última em set/2026" ou, sem medicao nenhuma,
 *  "sem medições". Nas outras, a Nova medicao continua a primeira prevista, que pode ser a de outro mes: nada diz o nº. */
export const ultimaMedicao = (comp: string | null | undefined, prevista?: PrevistaDoMes | null) =>
  prevista?.a_mao ? `${prevista.medicao} prevista` : comp ? `última em ${fmtMesAno(comp)}` : "sem medições";
/** Onde se inicia a medicao da obra "não iniciada": a Nova medicao, na competencia da linha; a que ja' se lancou a' mao, na
 *  pagina dela. */
export const ondeIniciar = (obra: number, competencia: string, prevista?: PrevistaDoMes | null): { para: Rota; busca?: Busca; ato: string } =>
  prevista?.a_mao ? { para: { tela: "medicao", obra, id: prevista.id }, ato: "Abrir a medição" }
    : { para: { tela: "nova-medicao", obra }, busca: { competencia }, ato: ROTULO_DO_ATO.iniciar_medicao };
/** "nov/26". */
export const compAbrev = fmtMesCurto;
/** "novembro de 2026". */
export function compLonga(c: string): string {
  const ano = c.slice(0, 4);
  return /^\d{4}-\d{2}/.test(c) ? `${fmtMesExtenso(c)} de ${ano}` : c;
}
/** "Novembro de 2026". */
export function compTitulo(c: string): string {
  const s = compLonga(c);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** A competencia `n` meses depois (antes, com n negativo). */
export function compSoma(c: string, n: number): string {
  const t = Number(c.slice(0, 4)) * 12 + Number(c.slice(5, 7)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

// ------------------------------------------------------------------------------------------------------- filtros

/** O que a pessoa escolheu na Fila: a busca, as competencias e o contratante (um so', ou nenhum: "Todos"). */
export type Filtros = { busca: string; competencias: string[]; contratante: string | null };

/** Sem acento e sem caixa: "estacoes" acha "Estações". */
export const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A obra casa com a busca pelo nome ou pelo nº. */
export function casaBusca(l: { obra: string; obra_numero?: string | null }, busca: string): boolean {
  const termo = semAcento(busca.trim());
  return termo === "" || semAcento(l.obra).includes(termo) || semAcento(l.obra_numero ?? "").includes(termo);
}

/** As linhas que passam nos filtros, na ordem em que vieram (a do servidor). `semContratante` ignora o contratante (a
 *  contagem de cada chip). */
export function filtrar(linhas: LinhaDaLista[], f: Filtros, semContratante = false): LinhaDaLista[] {
  return linhas.filter(l => casaBusca(l, f.busca)
    && (f.competencias.length === 0 || f.competencias.includes(l.competencia))
    && (semContratante || f.contratante === null || l.contratante === f.contratante));
}

const todasAsLinhas = (d: Pick<ListaMedicoes, "grupos" | "concluidas">) => [...d.grupos.flatMap(g => g.linhas), ...d.concluidas];

/** As competencias do menu da Fila, com a quantidade de linhas em aberto de cada uma, da mais recente para a mais
 *  antiga; as ja' escolhidas ficam (para poder desmarcar). */
export function competenciasDe(d: Pick<ListaMedicoes, "grupos">, escolhidas: string[] = []): [string, number][] {
  const n = new Map<string, number>();
  for (const l of d.grupos.flatMap(g => g.linhas)) n.set(l.competencia, (n.get(l.competencia) ?? 0) + 1);
  for (const c of escolhidas) if (!n.has(c)) n.set(c, 0);
  return [...n.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

/** Os contratantes que aparecem nas linhas, em ordem alfabetica. */
export function contratantesDe(d: Pick<ListaMedicoes, "grupos" | "concluidas">): string[] {
  const nomes = todasAsLinhas(d).map(l => l.contratante).filter((c): c is string => !!c);
  return [...new Set(nomes)].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/** Quantas linhas cada chip mostraria: "Todos" (chave "") e cada contratante, com a busca e a competencia de agora. */
export function contagemPorContratante<T extends { contratante: string | null }>(linhas: T[]): Map<string, number> {
  const n = new Map<string, number>([["", linhas.length]]);
  for (const l of linhas) if (l.contratante) n.set(l.contratante, (n.get(l.contratante) ?? 0) + 1);
  return n;
}

// Os filtros moram na busca do endereco (F5 e o link copiado abrem a mesma lista): `?competencia=2026-10;2026-09`
// (na Fila, varias; no Mes, uma), `?contratante=SINFRA`, `?busca=rodovia` e, no Mes, `?etapa=boletim`.
const SEPARADOR = ";";
const partes = (v: string | undefined) => (v ?? "").split(SEPARADOR).map(s => s.trim()).filter(Boolean);
export const COMPETENCIA = /^\d{4}-(0[1-9]|1[0-2])$/;

export function filtrosDaBusca(busca: Busca): Filtros {
  return {
    busca: busca.busca ?? "",
    competencias: partes(busca.competencia).filter(c => COMPETENCIA.test(c)),
    contratante: busca.contratante || null,
  };
}

/** O valor de um filtro de varias escolhas para a busca do endereco; vazio vira nulo (sai da URL). */
export const paraBusca = (escolhas: string[]) => (escolhas.length ? escolhas.join(SEPARADOR) : null);

/** "menos de 1 dia útil", "1 dia útil", "6 dias úteis": so' a conta, que nao diz se o evento foi hoje (`textoDoTempo` diz). */
export const diasUteis = (n: number) => textoDoTempo({ dias_uteis: n, hoje: false });

import { porAtraso, type Aviso, type Nivel } from "./Alertas";
import type { ComQuem, Acao } from "./filaMedicoes";
import type { PrevistaDoMes } from "./listaMedicoes";
import type { Parada } from "./parada";
import type { TomSelo } from "./pecasKit";
import type { AndamentoDoServidor } from "./valores";

// Pagina da obra no kit (prototipo aprovado prototipos/obra/final-kit, 03/12/2026): os tipos das respostas que ela le e
// as contas puras de tela (qual aviso vai a' lateral, o texto do documento que falta, a escala do grafico). A regra de
// negocio continua no servidor; aqui so' se escolhe o que mostrar e com que palavra.

export type StatusObra = "ativo" | "suspenso" | "em_encerramento" | "encerrado" | "rescindido";

/** GET /api/contratos/{id}/cabecalho (`contratos.cabecalho` e o contratante): o nome, os prazos e a situacao. */
export type Cabecalho = {
  id: number; obra: string; obra_numero?: string | null; orgao: string; instrumento: string;
  contratante?: string | null; contratante_chave?: string | null; percentual_lotufo_bp: number;
  execucao_inicio?: string | null; vigencia_inicio?: string | null;
  execucao_fim: string | null; dias_execucao: number | null; vigencia_fim: string | null; dias_vigencia: number | null;
  execucao_sem_prazo?: boolean; nivel_execucao?: NivelPrazo; nivel_vigencia?: NivelPrazo;
  status: StatusObra; status_desde?: string | null; paralisada_desde?: string | null; sem_fluxo_medicao?: boolean;
};
export type NivelPrazo = "critico" | "atencao" | "normal";

/** GET /api/contratos/{id}/em-aberto (docs/adr/0027), em leitura propria porque percorre todas as medicoes: o mesmo numero
 *  do Financeiro › Em aberto da obra (soma do `total` de `fechamento.em_aberto`); a resposta e' nula enquanto o total nao
 *  for liberado (`diretoria._liberado`). `a_parte`: o que o Financeiro mostra fora da soma. */
export type EmAbertoDaObra = { valor_centavos: number; linhas: number; a_parte_centavos: number };

/** GET /api/contratos/{id}/ficha: os numeros do alto e o ritmo (`prazos.ritmo_e_prazo`). */
export type Ficha = {
  topo: { vigente_centavos: number; medido_centavos: number; saldo_centavos: number; reajuste_centavos: number };
  contrato: { original_centavos: number; original_igual: boolean; tas: number; data_base: string | null };
  ritmo: { ritmo_centavos: number | null; necessario_centavos: number | null; competencias_restantes: number | null;
    conclusao: string | null; situacao: "no_prazo" | "atrasa" | null; dias_alem: number | null;
    leitura?: AndamentoDoServidor | null };
  ultima_medicao: { id: number; titulo: string; rotulo: string; competencia: string; valor_centavos: number | null;
    recebida_em: string | null; dias_apos_nota: number | null } | null;
  /** a competencia em trabalho, quando a obra esta' "não iniciada" nela (`fila_medicoes.a_iniciar`, a conta da Fila) */
  a_iniciar?: string | null; a_iniciar_prevista?: PrevistaDoMes | null;
};

/** Uma linha de GET /api/medicoes/andamento?contrato_id= (com quem, ha' quantos dias e o ato da vez). */
export type LinhaAndamentoObra = {
  id: number; titulo: string; competencia: string; estado: string; valor_centavos: number | null; tipo: string;
  numero: number; passo: { numero: number; nome: string }; com_quem?: ComQuem; parada?: Parada | null;
  acao?: Acao | null;
};

export const PASSOS_MEDICAO = ["Planilha e carta", "Análise do órgão", "Espelhos", "Notas", "Envio da nota", "Pagamento"];

/** A leitura do tempo parado do servidor no tom do kit (critério unico: ambar a partir de 10, vermelho a partir de 20
 *  dias uteis; a conta e' de `fila_medicoes._parada`). */
export function tomDaParada(p: Parada | null | undefined): "alerta" | "ruim" | undefined {
  return p?.situacao === "critico" ? "ruim" : p?.situacao === "breve" ? "alerta" : undefined;
}

export const RESPONSAVEL: Record<ComQuem, string> = { lotufo: "Lotufo", faturamento: "faturamento", orgao: "órgão" };

// ------------------------------------------------------------------------------------------------------------ avisos

/** Os avisos da lateral sao so' os que nao tem outro lugar na pagina (prototipo, decisao de 03/12/2026): o prazo, o
 *  reajuste, o cadastro e a garantia. O aviso de medicao vira selo em Medicoes em andamento, o de certidao fica em
 *  Documentos para protocolar e o de processo parado, em Processos no SIGA. */
export function avisoDaLateral(a: Aviso): boolean {
  if (a.tipo.startsWith("garantia")) return true;
  const d = a.destino;
  return d?.tela === "contrato" && (d.aba === "prazos" || d.aba === "reajuste" || d.aba === "contrato");
}

export type QuemAge = "lotufo" | "orgao";
export type AvisoDaObra = Aviso & { quem_age?: QuemAge };

/** Os avisos da obra na lateral, do mais grave ao mais atrasado, em "Ações pendentes" (a vez e' da Lotufo) e
 *  "Aguardando o órgão" (`avisos.quem_age`, do servidor). */
/** #1081: a medicao em andamento que so' espera o pagamento, pelo passo (6, Pagamento), o mesmo da tabela da aba
 * Medicoes; o estado sozinho deixava no cartao a `nota_emitida` da obra sem "Envio da nota" e tirava a protocolada. */
export function aguardaPagamento(l: Pick<LinhaAndamentoObra, "estado" | "passo">): boolean {
  return l.passo?.numero === 6 || l.estado === "protocolada" || l.estado === "nf_emitida";
}

export function avisosDaLateral(avisos: AvisoDaObra[], contratoId: number): { nossos: AvisoDaObra[]; doOrgao: AvisoDaObra[] } {
  const daObra = porAtraso(avisos.filter(a => a.contrato_id === contratoId && avisoDaLateral(a))) as AvisoDaObra[];
  return { nossos: daObra.filter(a => a.quem_age !== "orgao"), doOrgao: daObra.filter(a => a.quem_age === "orgao") };
}

export const SELO_DO_NIVEL: Record<Nivel, [TomSelo, string]> = {
  critico: ["ruim", "Crítico"], acao: ["acao", "Ação"], atencao: ["alerta", "Atenção"],
};

const MS_DIA = 86_400_000;
const diaUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
/** Dias de calendario de `de` ate' `ate` (AAAA-MM-DD), negativo quando `ate` e' antes. */
export function diasEntre(de: string, ate: string): number {
  return Math.round((diaUtc(ate) - diaUtc(de)) / MS_DIA);
}
const dias = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "dia" : "dias"}`;

/** "há 63 dias", "em 26 dias", "hoje": a idade do fato do aviso (o prazo que vence ou o dia em que comecou). */
export function idadeDoAviso(a: Pick<Aviso, "data" | "sentido">, hoje: string): string | null {
  if (!a.data) return null;
  const n = diasEntre(hoje, a.data.slice(0, 10));
  if (n === 0) return "hoje";
  return n > 0 ? `em ${dias(n)}` : `há ${dias(-n)}`;
}

// ---------------------------------------------------------------------------------------------------- documentos

export type ItemChecklist = {
  entidade_id: number; entidade: string | null; tipo_id: number | null; tipo: string; chave: string | null;
  situacao: "ok" | "vencendo" | "pendente" | "nao_se_aplica"; validade?: string | null; dias?: number | null;
  nunca_cadastrada?: boolean; esperada?: string | null;
};
export type Checklist = { itens: ItemChecklist[]; pronto: boolean };

export type DocumentoQueFalta = {
  chave: string; documento: string; entidade_id: number; entidade: string; tipo: string | null;
  situacao: string; tom: "ruim" | "alerta"; naturezas: string;
};

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const mesAno = (c: string) => `${MESES[Number(c.slice(5, 7)) - 1] ?? "?"}/${c.slice(0, 4)}`;

/** O que falta para protocolar a medicao e o reajuste, uma linha por empresa e documento (o mesmo documento das duas
 *  naturezas numa linha so'). A vencida e a nunca anexada travam (ruim); a que vence logo nao impede o protocolo. */
export function documentosQueFaltam(medicao: Checklist | null, reajuste: Checklist | null): DocumentoQueFalta[] {
  const linhas = new Map<string, DocumentoQueFalta & { nat: Set<string> }>();
  const juntar = (c: Checklist | null, nat: string) => {
    for (const i of c?.itens ?? []) {
      if (i.situacao !== "pendente" && i.situacao !== "vencendo") continue;
      const chave = `${i.entidade_id}-${i.chave ?? i.tipo_id ?? i.tipo}`;
      const regularidade = i.chave === "regularidade";
      const documento = regularidade && i.esperada ? `Regularidade de ${mesAno(i.esperada)}` : i.tipo;
      const vencida = i.situacao === "pendente" && !i.nunca_cadastrada;
      const situacao = i.situacao === "vencendo"
        ? (i.dias !== null && i.dias !== undefined ? `vence em ${dias(i.dias)}` : "vence em breve")
        : !vencida ? "não anexada"
          : i.dias !== null && i.dias !== undefined && i.dias < 0 ? `vencida há ${dias(-i.dias)}` : "vencida";
      const ja = linhas.get(chave);
      if (ja) { ja.nat.add(nat); if (i.situacao === "pendente") { ja.tom = "ruim"; ja.situacao = situacao; } continue; }
      linhas.set(chave, { chave, documento, entidade_id: i.entidade_id, entidade: i.entidade ?? "Empresa", tipo: i.chave,
        situacao, tom: i.situacao === "pendente" ? "ruim" : "alerta", naturezas: "", nat: new Set([nat]) });
    }
  };
  juntar(medicao, "medição");
  juntar(reajuste, "reajuste");
  return [...linhas.values()]
    .map(({ nat, ...l }) => ({ ...l, naturezas: l.tom === "alerta" ? "não impede o protocolo" : [...nat].join(" e ") }))
    .sort((a, b) => (a.tom === b.tom ? 0 : a.tom === "ruim" ? -1 : 1));
}

/** O veredito de uma natureza no alto do cartao: sem exigencia, pronto, ou quantos documentos travam. */
export function vereditoDaNatureza(c: Checklist | null): { tom: TomSelo; texto: string } | null {
  if (!c) return null;
  if (c.itens.length === 0) return { tom: "neutro", texto: "sem exigência cadastrada" };
  const faltam = c.itens.filter(i => i.situacao === "pendente").length;
  return faltam === 0 ? { tom: "bom", texto: "pronto para protocolar" } : { tom: "ruim", texto: `falta documento · ${faltam}` };
}

// ------------------------------------------------------------------------------------------------------- grafico

/** A escala do eixo Y em centavos: passo de 1, 2, 2,5 ou 5 vezes uma potencia de 10, ate' 6 linhas. */
export function escala(maior: number): { passo: number; topo: number } {
  const alvo = Math.max(maior, 1) / 5;
  const pot = 10 ** Math.floor(Math.log10(alvo));
  const passo = [1, 2, 2.5, 5, 10].map(x => x * pot).find(s => s >= alvo) ?? 10 * pot;
  return { passo, topo: Math.max(passo, Math.ceil(maior / passo) * passo) };
}

/** A competencia anterior a "AAAA-MM-DD" (a competencia em trabalho, como na lista de Medicoes). */
export function competenciaEmTrabalho(hoje: string): string {
  const a = Number(hoje.slice(0, 4)), m = Number(hoje.slice(5, 7));
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
}

/** O "Tentar novamente" de um bloco da pagina: `agora` le de novo so' aquele bloco; `emCurso`, a leitura dele andando. */
export type TentarBloco = { emCurso: boolean; agora: () => void };

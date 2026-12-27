import type { ObraResumo, PassoQuadro, LinhaQuadro } from "./resumoMedicoes";
import type { Parada } from "./parada";
import type { PassoDaBarra } from "./BarraDePassos";

// A fila de trabalho de Medicoes (#805, etapa 3a): os tipos de GET /api/medicoes/fila (`fila_medicoes.fila` no
// servidor) e os rotulos que a tela escreve. Quem le essa resposta hoje e' o quadro do mes (MedicoesPagina.tsx) e a
// aba Medicoes da pagina do contratante; a lista de Medicoes na identidade TA tem a propria (listaMedicoes.ts). Com quem esta', ha' quantos dias uteis, a situacao do tempo parado, a
// diferenca aprovado x pedido e o proximo ato vem prontos do servidor; aqui nao ha' conta.

export type ComQuem = "lotufo" | "faturamento" | "orgao";
/** O ato de quem opera no passo da vez; nulo quando a vez e' do faturamento ou do orgao. */
export type Acao = "corrigir_reenviar" | "enviar_planilha" | "enviar_revisao" | "registrar_boletim" | "gerar_espelho" | "enviar_espelho" | "validar_nota" | "enviar_nota" | "atender_pedido";

/** Pedido e aprovado no valor cheio da medicao, e a diferenca entre eles pela regra do Fechamento: os dois lados so'
 *  das medicoes com os dois valores (nulos quando nenhuma tem), o corte e, so' na linha, o que ficou acima. */
export type Comparados = {
  pedido_centavos: number | null; aprovado_centavos: number | null;
  aprovado_com_pedido_centavos: number | null; pedido_do_aprovado_centavos: number | null;
  abaixo_do_pedido_centavos: number | null;
};
export type ComparadosDaLinha = Comparados & { acima_do_pedido_centavos: number | null };

/** Uma medicao aberta (ou a medicao com o reajuste dela, na mesma situacao). */
export type LinhaFila = ComparadosDaLinha & {
  contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null; orgao_sub: string | null;
  medicao_id: number; medicao_ids: number[]; titulo: string; competencia: string; com_quem: ComQuem;
  passo: { numero: number; nome: string; posicao: number | null; total: number };
  passos: PassoDaBarra[]; parada: Parada; acao: Acao | null;
};
export type GrupoFila = { com_quem: ComQuem; linhas: LinhaFila[] };
export type ContagemFila = { quantidade: number; criticas: number; breves: number };
export type Concluida = { contrato_id: number; obra: string; obra_numero?: string | null; medicao_id: number; titulo: string; recebida_em: string | null };
export type SemMedicao = { contrato_id: number; obra: string; obra_numero?: string | null; contratante: string | null };

export type PassoDoQuadro = PassoQuadro & { parada: Parada | null };
export type LinhaDoQuadro = Omit<LinhaQuadro, "passos" | "pedido_centavos" | "aprovado_centavos"> & ComparadosDaLinha & { passos: PassoDoQuadro[] };
export type GrupoDoQuadro = Comparados & { contratante: string; linhas: LinhaDoQuadro[] };

export type Anteriores = { linhas: LinhaFila[]; esperam_pagamento: number; antes_do_ano_inicial: number; ano_inicial: string };
export type Limites = { dias_atencao: number; dias_critico: number; diferenca_critica_por_mil: number };

export type FilaMedicoes = {
  hoje: string; mes: string; obras: ObraResumo[]; limites: Limites;
  numeros: Comparados & { com: Record<ComQuem, ContagemFila>; concluidas: number; sem_medicao: number };
  grupos: GrupoFila[]; concluidas: Concluida[]; sem_medicao: SemMedicao[];
  quadro: GrupoDoQuadro[]; anteriores: Anteriores;
};

export const ROTULO_COM_QUEM: Record<ComQuem, string> = {
  lotufo: "Com a Lotufo", faturamento: "Com o faturamento", orgao: "Com o órgão",
};
/** O texto do botao do proximo passo, para quem opera. */
export const ROTULO_DA_ACAO: Record<Acao, string> = {
  corrigir_reenviar: "Corrigir e reenviar", enviar_planilha: "Enviar planilha", enviar_revisao: "Enviar revisão", registrar_boletim: "Registrar boletim", gerar_espelho: "Gerar espelho",
  enviar_espelho: "Enviar espelho", validar_nota: "Validar a nota", enviar_nota: "Enviar a nota", atender_pedido: "Atender pedido",
};
/** A ancora da pagina da medicao onde o ato se faz: o passo da vez; o pedido do orgao (#957), as respostas. */
export function secaoDoAto(acao: string | null, passo: number): string {
  return acao === "atender_pedido" ? "respostas" : `passo-${passo}`;
}

/** "SINFRA · SUEF II"; sem sub-orgao, so' a sigla. */
export function contratanteDe(l: { contratante: string | null; orgao_sub: string | null }): string {
  return [l.contratante, l.orgao_sub].filter(Boolean).join(" · ");
}

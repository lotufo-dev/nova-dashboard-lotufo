import { useEffect } from "react";
import { api } from "./api";
import type { EnvioReservadoLido } from "./AvisoEnvioRetido";
import { esquecer } from "./memoria";
import { depoisDaTela, semContar } from "./velocidade";

// Issue #644: a resposta do orgao chega pela conversa do e-mail que a dashboard enviou. Desde a #957 o servidor le
// sozinho, a cada 10 minutos, as conversas de todos (cada uma com a conta de quem enviou); a tela ainda dispara a
// leitura das conversas da propria pessoa ao entrar e a cada 5 minutos, e cada leitura rele o aviso das nao vistas,
// que mostra a resposta de qualquer envio.

export type RespostaOrgao = {
  id: number; medicao_id: number; remetente: string; remetente_nome: string | null; recebida_em: string;
  assunto: string; trecho: string; anexos: string[];
  // #667: o processo do SIGA que esta resposta trouxe (o link de acompanhamento estava no corpo); null = resposta comum
  siga_processo_id?: number | null;
  /** #954: as planilhas .xlsx anexadas, guardadas: a versao que viraram, ou o motivo do leitor e a recusa do botao */
  planilhas?: PlanilhaDaResposta[];
  /** #957: o e-mail do sistema de que veio a resposta ("planilha", "planilha_complemento", "protocolo", "espelho") */
  envio_tipo?: string;
  /** #957 (P13): a classificacao de quem opera (nula: nao classificada); "outros" leva texto e/ou arquivos */
  classificacao?: Classificacao | null; classificacao_texto?: string | null;
  classificada_por?: string | null; classificada_em?: string | null;
  arquivos?: { id: number; nome: string; tamanho: number }[];
  /** o pedido (documento ou revisao) ainda sem envio depois dele: a medicao esta' com a Lotufo */
  pedido_aberto?: boolean;
  /** #1017: como o pedido fechou sem trocar a classificacao (null: aberto, ou nao e' pedido) */
  atendimento?: AtendimentoDoPedido | null;
  /** #1017: o pedido de documento aberto na conversa da nota: "Responder com documento" */
  responde_pelo_sistema?: boolean;
  /** a resposta com documento reservada e nao concluida (presa, ou que saiu sem o registro final) */
  reserva?: EnvioReservadoLido | null;
  /** #996: na resposta do faturamento, cada PDF anexado: a nota que ele virou, ou o motivo de nao ter virado */
  notas?: NotaDaResposta[];
  /** quem escreveu foi o servidor de e-mail: "nao_entregue" (voltou) ou "aviso" (atraso, retransmissao) */
  aviso_automatico?: "nao_entregue" | "aviso" | null;
  /** quem escreveu e' do dominio de quem enviou (um colega): nao e' o orgao */
  da_empresa?: boolean;
  /** a resposta automatica de quem esta' fora */
  ausencia?: boolean;
};

export type AtendimentoDoPedido = {
  como: "sistema" | "outlook" | "fora"; em: string; por: string | null;
  /** "fora": o dia que a pessoa informou */
  dia?: string; tipo?: string;
};

export type NotaDaResposta = {
  id: number; medicao_id: number; nome: string; documento_id: number | null; nota_id: number | null; motivo: string | null;
  numero: number | null; emissao: string | null; valor_centavos: number | null;
};

/** #996: a conversa do e-mail do espelho vai ao faturamento; a resposta dele aparece no passo Notas, nao na Analise. */
export const ENVIO_DO_FATURAMENTO = "espelho";
export const doFaturamento = (r: RespostaOrgao) => r.envio_tipo === ENVIO_DO_FATURAMENTO;

export type Classificacao = "pediu_documento" | "pediu_revisao" | "aprovou" | "informou_protocolo" | "nada_a_fazer" | "outros";
/** As escolhas do clique, na ordem da tela (decisao do dono de 05/12/2026, P13). */
export const CLASSIFICACOES: [Classificacao, string][] = [
  ["pediu_documento", "Pediu documento"], ["pediu_revisao", "Pediu revisão"], ["aprovou", "Aprovou"],
  ["informou_protocolo", "Informou protocolo"], ["nada_a_fazer", "Nada a fazer"], ["outros", "Outros"],
];
export const ROTULO_CLASSIFICACAO = Object.fromEntries(CLASSIFICACOES) as Record<Classificacao, string>;
/** De que e-mail do sistema veio a resposta, quando nao foi o da planilha/carta. */
export const ORIGEM_DA_RESPOSTA: Record<string, string> = {
  protocolo: "E-mail da nota", espelho: "E-mail do espelho", resposta_pedido: "E-mail da nota",
};

export type PlanilhaDaResposta = {
  id: number; nome: string; tamanho: number; versao: number | null; valor_lido_centavos: number | null;
  motivo: string | null; recusa: string | null;
  /** false: grande demais ou recusada pelo e-mail; fica so' com o nome e o motivo */
  baixada: boolean;
  /** a versao vigente, quando ela e' posterior a esta resposta: a planilha so' vira versao pelo botao */
  chegou_antes_da?: number | null;
  /** a versao vigente, quando ela saiu por fora no dia desta resposta: nao se sabe qual veio antes */
  mesmo_dia_da?: number | null;
};

/** Disparado na janela quando ha' resposta nova: a que a leitura desta aba registrou, e a que o servidor ou outra pessoa leu e
 *  o sino soube primeiro. A tela aberta rele a lista dela. */
export const EVENTO_RESPOSTAS_LIDAS = "respostas-orgao-lidas";
/** Issue #654: disparado depois de TODA leitura que o servidor respondeu, com ou sem resposta nova: o aviso flutuante
 *  rele as respostas nao vistas (a que outra sessao da mesma pessoa registrou tambem aparece). */
export const EVENTO_LEITURA_FEITA = "respostas-orgao-leitura-feita";
const INTERVALO_MS = 5 * 60_000;

/** As respostas que a pessoa ja' teve na tela nesta sessao. O sino so' da' por visto o aviso cuja resposta esta' aqui. */
const NA_TELA = new Set<number>();
export const EVENTO_RESPOSTAS_NA_TELA = "respostas-orgao-na-tela";
export function mostradaNaTela(ids: number[]) {
  for (const id of ids) NA_TELA.add(id);
  window.dispatchEvent(new Event(EVENTO_RESPOSTAS_NA_TELA));
}
export const apareceuNaTela = (id: number | undefined) => id !== undefined && NA_TELA.has(id);

/** `ativo`: so' para quem envia e-mail (quem so' consulta nao dispara leitura). Falha nao aparece na tela. */
export function useLeituraDasRespostas(ativo: boolean) {
  useEffect(() => {
    if (!ativo) return;
    const ler = () => semContar(() => api<{ novas?: RespostaOrgao[] }>("/api/correio/respostas/ler", { method: "POST" }))
      .then(r => {
        if (r?.novas?.length) { esquecer(); window.dispatchEvent(new Event(EVENTO_RESPOSTAS_LIDAS)); }
        window.dispatchEvent(new Event(EVENTO_LEITURA_FEITA));
      })
      .catch(() => {});
    const desistir = depoisDaTela(ler);
    const id = window.setInterval(ler, INTERVALO_MS);
    return () => { desistir(); window.clearInterval(id); };
  }, [ativo]);
}

/** #1016: os paragrafos do corpo da resposta (a linha em branco separa), cada um com as suas linhas. */
export function paragrafos(texto: string): string[][] {
  return texto.replace(/\r\n?/g, "\n").split(/\n\s*\n/)
    .map(p => p.split("\n").map(l => l.trim()).filter(Boolean))
    .filter(p => p.length > 0);
}

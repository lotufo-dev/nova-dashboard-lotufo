import { ApiErro, comPontoFinal, mensagemDeErro, semResposta } from "./api";
import type { Mensagem } from "./mensagemFlutuante";
import { fmtHora } from "./tempo";

// O fim dos e-mails ao orgao (a nota, o oficio, a planilha, o complemento e a resposta ao pedido): o que saiu, para quem e
// quando (#1006), e a conexao que cai com o e-mail a caminho.

/** A mensagem do e-mail que saiu; `resto`: o oficio e a conversa em que ele foi. */
export function emailEnviado(titulo: string, para: string[], resto = ""): Mensagem {
  return { titulo, texto: `Para ${para.join(", ")}, às ${fmtHora(new Date().toISOString())}.${resto && ` ${resto}`}`, marco: true };
}

const PODE_TER_SAIDO = "A conexão caiu antes da resposta do servidor: o e-mail pode ter saído. Confira a caixa de Enviados do Outlook "
  + "antes de enviar novamente.";
const NAO_SAIU = "A conexão caiu antes de o pedido chegar ao servidor: o e-mail não saiu. Tente novamente.";

/** Por que o envio nao se confirmou, em palavras da pessoa. A resposta que se perdeu nao diz que nao saiu: o servidor nao para o
 *  envio por isso. */
export const motivoDoEnvio = (e: unknown): string => (semResposta(e) && mensagemDeErro(e) !== NAO_SAIU ? PODE_TER_SAIDO : mensagemDeErro(e));

/** O mesmo motivo para quem ja' saiu da pagina. `oQue`: o e-mail, com o artigo ("o ofício 301/2026", "a nota"); `onde`: de que obra
 *  ou medicao ele e'. */
export function envioNaoConfirmado(e: unknown, oQue?: string, onde?: string): Mensagem {
  const motivo = motivoDoEnvio(e);
  const titulo = !oQue ? "Envio ao órgão não confirmado" : motivo === PODE_TER_SAIDO ? `Envio d${oQue} não confirmado` : `Não foi possível enviar ${oQue}`;
  return { titulo, texto: `${onde ? `${onde}. ` : ""}${comPontoFinal(motivo)}`, tom: "alerta", permanente: true };
}

/** O que o servidor sabe do e-mail: saiu, esta' saindo (a reserva do envio continua de pe') ou nao saiu. */
export type SituacaoDoEmail = "saiu" | "saindo" | "nao";
export const LER_SITUACAO_MS = 1000;
/** Leituras seguidas sem resposta antes de desistir de saber (o servidor continua fora), quantos "nao" valem (o pedido pode ainda
 *  estar chegando) e o mais que se espera um e-mail saindo. */
const FALHAS_DA_QUEDA = 5, NAOS = 3, LEITURAS = 120;

/** Manda o e-mail. A conexao que cai com ele a caminho nao diz se saiu, e o servidor nao para o envio por isso: espera ele acabar e
 *  pergunta. O que saiu assim volta sem os detalhes que so' a resposta traz. */
export async function mandarEmail<T extends object>(pedir: () => Promise<T>, ler: () => Promise<SituacaoDoEmail>): Promise<Partial<T>> {
  try { return await pedir(); } catch (e) {
    if (!semResposta(e)) throw e;
    for (let vez = 0, falhas = 0, naos = 0; vez < LEITURAS && falhas < FALHAS_DA_QUEDA && naos < NAOS; vez += 1) {
      if (vez > 0) await new Promise(r => setTimeout(r, LER_SITUACAO_MS));
      const situacao = await ler().catch(() => null);
      if (situacao === "saiu") return {};
      falhas = situacao ? 0 : falhas + 1;
      naos = situacao === "nao" ? naos + 1 : 0;
      if (naos === NAOS) throw new ApiErro(0, NAO_SAIU);
    }
    throw new ApiErro(0, PODE_TER_SAIDO);
  }
}

/** A mesma pergunta para `usePedidoConferido`, que continua quando a espera acaba: o e-mail ainda saindo nao e' resposta. */
export async function emailSaiu(ler: () => Promise<SituacaoDoEmail>): Promise<object | null> {
  const situacao = await ler();
  if (situacao === "saindo") throw new ApiErro(0, PODE_TER_SAIDO);
  return situacao === "saiu" ? {} : null;
}

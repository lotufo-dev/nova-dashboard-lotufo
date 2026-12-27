import { comPontoFinal, mensagemDeErro, semResposta } from "./api";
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

/** Por que o envio nao se confirmou, em palavras da pessoa. A resposta que se perdeu nao diz que nao saiu: o servidor nao para o
 *  envio por isso. */
export const motivoDoEnvio = (e: unknown): string => (semResposta(e) ? PODE_TER_SAIDO : mensagemDeErro(e));

/** O mesmo motivo para quem ja' saiu da pagina. `oQue`: o e-mail, com o artigo ("o ofício 301/2026", "a nota"); `onde`: de que obra
 *  ou medicao ele e'. */
export function envioNaoConfirmado(e: unknown, oQue?: string, onde?: string): Mensagem {
  const titulo = !oQue ? "Envio ao órgão não confirmado" : semResposta(e) ? `Envio d${oQue} não confirmado` : `Não foi possível enviar ${oQue}`;
  return { titulo, texto: `${onde ? `${onde}. ` : ""}${comPontoFinal(motivoDoEnvio(e))}`, tom: "alerta", permanente: true };
}

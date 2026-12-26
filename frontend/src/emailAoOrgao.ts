import { ApiErro, comPontoFinal, mensagemDeErro } from "./api";
import type { Mensagem } from "./mensagemFlutuante";
import { fmtHora } from "./tempo";

// O fim dos e-mails ao orgao que saem da pagina da medicao (a planilha, o complemento e a resposta ao pedido): o que saiu,
// para quem e quando, como no envio da nota (#1006), e a conexao que cai com o e-mail a caminho.

/** A mensagem do e-mail que saiu; `resto`: o oficio e a conversa em que ele foi. */
export function emailEnviado(titulo: string, para: string[], resto = ""): Mensagem {
  return { titulo, texto: `Para ${para.join(", ")}, às ${fmtHora(new Date().toISOString())}.${resto && ` ${resto}`}`, marco: true };
}

/** A conexao caiu sem resposta: o servidor nao para o envio por isso, e o e-mail pode ter saido. */
export const semResposta = (e: unknown): boolean => e instanceof ApiErro && e.status === 0;

const PODE_TER_SAIDO = "A conexão caiu antes da resposta do servidor: o e-mail pode ter saído. Confira a caixa de Enviados do Outlook "
  + "antes de enviar novamente.";

/** Por que o envio nao se confirmou, em palavras da pessoa. */
export const motivoDoEnvio = (e: unknown): string => (semResposta(e) ? PODE_TER_SAIDO : mensagemDeErro(e));

/** O mesmo motivo para quem ja' saiu da pagina. */
export function envioNaoConfirmado(e: unknown): Mensagem {
  return { titulo: "Envio ao órgão não confirmado", texto: comPontoFinal(motivoDoEnvio(e)), tom: "alerta", permanente: true };
}

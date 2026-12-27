import { useState } from "react";
import { ApiErro, comPontoFinal, mensagemDeErro, semResposta } from "./api";
import type { Mensagem } from "./mensagemFlutuante";
import type { Entrou } from "./pedidoConferido";
import { fmtHora } from "./tempo";

// O fim dos e-mails ao orgao (a nota, o oficio, a planilha, o complemento e a resposta ao pedido): o que saiu, para quem e
// quando (#1006), e a conexao que cai com o e-mail a caminho.

/** O e-mail que saiu sem a resposta chegar: quem disse foi a pergunta ao servidor, que pode vir bem depois. */
const SOUBE_DEPOIS = {};

/** A mensagem do e-mail que saiu. `r`: o que o `conferir` devolveu; o que se soube depois vai sem a hora, que aqui seria a da volta da
 *  internet. `resto`: o oficio e a conversa em que ele foi. */
export function emailEnviado(titulo: string, para: string[], r: object, resto = ""): Mensagem {
  const hora = r === SOUBE_DEPOIS ? "" : `, às ${fmtHora(new Date().toISOString())}`;
  return { titulo, texto: `Para ${para.join(", ")}${hora}.${resto && ` ${resto}`}`, marco: true };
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

/** O que o servidor sabe do e-mail: saiu, esta' saindo (a reserva do envio continua de pe'), ficou retido (o envio parou no meio, ou o
 *  e-mail saiu sem o registro final: esperar nao resolve, e sim a pessoa, no aviso do envio retido) ou nao saiu. */
export type SituacaoDoEmail = "saiu" | "saindo" | "retido" | "nao";
export const LER_SITUACAO_MS = 1000;
/** Leituras seguidas sem resposta antes de desistir de saber (o servidor continua fora), quantas iguais valem um "nao" ou um "retido" (o
 *  pedido pode ainda estar chegando, ou o registro final a caminho) e o mais que se espera um e-mail saindo. */
const FALHAS_DA_QUEDA = 5, SEGUIDAS = 3, LEITURAS = 120;

/** Manda o e-mail. A conexao que cai com ele a caminho nao diz se saiu, e o servidor nao para o envio por isso: espera ele acabar e
 *  pergunta. O que saiu assim volta sem os detalhes que so' a resposta traz. */
export async function mandarEmail<T extends object>(pedir: () => Promise<T>, ler: () => Promise<SituacaoDoEmail>): Promise<Partial<T>> {
  try { return await pedir(); } catch (e) {
    if (!semResposta(e)) throw e;
    let antes: SituacaoDoEmail | null = null;
    for (let vez = 0, falhas = 0, iguais = 0; vez < LEITURAS && falhas < FALHAS_DA_QUEDA; vez += 1) {
      if (vez > 0) await new Promise(r => setTimeout(r, LER_SITUACAO_MS));
      const situacao = await ler().catch(() => null);
      if (situacao === "saiu") return SOUBE_DEPOIS;
      falhas = situacao ? 0 : falhas + 1;
      iguais = situacao === antes ? iguais + 1 : 1;
      antes = situacao;
      if (iguais >= SEGUIDAS && situacao === "nao") throw new ApiErro(0, NAO_SAIU);
      if (iguais >= SEGUIDAS && situacao === "retido") break;
    }
    throw new ApiErro(0, PODE_TER_SAIDO);
  }
}

/** A pergunta que segue atras do e-mail sem resposta, quando a espera acaba. */
export type DuvidaDoEmail = {
  /** O `entrou` do `conferir`: o e-mail saindo ou retido nao e' resposta, e a pergunta continua. `aoReter`: a tela se le de novo, uma vez,
   *  porque e' a leitura que traz o aviso do envio retido, com o que o resolve; o servidor pode so' voltar bem depois do clique. */
  saiu: (ler: () => Promise<SituacaoDoEmail>, aoReter: () => unknown) => Entrou<object>;
  /** Vai no `desistiu` do `conferir`, na hora do clique. */
  sinal: () => AbortSignal;
  /** Quem resolve o envio por outro caminho (libera, conclui, registra por fora) ja' sabe se ele saiu: ninguem pergunta mais. */
  resolvida: () => void;
};
export function useDuvidaDoEmail(): DuvidaDoEmail {
  const [duvida] = useState((): DuvidaDoEmail => {
    let atual = new AbortController();
    return {
      sinal: () => atual.signal,
      resolvida: () => { atual.abort(); atual = new AbortController(); },
      saiu: (ler, aoReter) => {
        let releu = false;
        return async () => {
          const situacao = await ler();
          if (situacao === "saiu") return SOUBE_DEPOIS;
          if (situacao === "nao") return null;
          if (!releu) { releu = true; void aoReter(); }
          throw new ApiErro(0, PODE_TER_SAIDO);
        };
      },
    };
  });
  return duvida;
}

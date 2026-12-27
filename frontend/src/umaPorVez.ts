import { useRef } from "react";

// O X de uma lista (o aviso do sino, o endereco no e-mail) tira a linha na hora, e a de baixo sobe para debaixo do mouse:
// o segundo clique de quem clica duas vezes tirava tambem a seguinte, sem a pessoa ver. O tempo passa do clique duplo mais
// lento que o sistema aceita (meio segundo).
export const ESPERA_ENTRE_REMOCOES = 600;

/** Guarda para o "remover" de uma lista: `umaPorVez(() => tirar(i))` age no primeiro clique e ignora os que vem logo atras.
 *  A espera conta da ultima remocao, e nao do ultimo clique: quem limpa varios em seguida, um clique a cada meio segundo,
 *  nao pode ficar parado no primeiro. Uma guarda por lista, e nao por linha: quem recebe o segundo clique e' outra linha. */
export function useUmaPorVez(espera = ESPERA_ENTRE_REMOCOES): (acao: () => void) => void {
  const ultima = useRef(-Infinity);
  return acao => {
    const agora = performance.now();
    if (agora - ultima.current < espera) return;
    ultima.current = agora;
    acao();
  };
}

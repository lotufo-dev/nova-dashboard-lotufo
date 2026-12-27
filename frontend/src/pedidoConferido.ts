import { useCallback, useRef } from "react";
import { semResposta } from "./api";

/** Le o servidor e devolve o que o pedido gravou, ou nada, se ele nao esta' la'. */
export type Entrou<T> = () => Promise<T | null | undefined>;

/** O pedido que grava e cuja resposta se perde (a rede caiu depois de o servidor gravar): a tela dizia "confira" e continuava
 *  velha, e a segunda tentativa era recusada por ja' estar la', ou gravava outra vez. Aqui quem confere e' `entrou`, e o que ela
 *  acha vale como a resposta. Com o servidor ainda fora, a duvida fica: a tentativa seguinte pergunta antes de gravar. A recusa
 *  que o servidor respondeu na primeira continua recusa. */
export function usePedidoConferido(): <T>(pedido: () => Promise<T>, entrou?: Entrou<T>) => Promise<T> {
  const naDuvida = useRef(false);
  return useCallback(async <T,>(pedido: () => Promise<T>, entrou?: Entrou<T>): Promise<T> => {
    const perguntar = async () => (entrou ? await entrou().catch(() => null) : null);
    const antes = entrou && naDuvida.current ? await perguntar() : null;
    if (antes) { naDuvida.current = false; return antes; }
    try {
      const r = await pedido();
      naDuvida.current = false;
      return r;
    } catch (e) {
      const caiu = semResposta(e);
      const achado = caiu || naDuvida.current ? await perguntar() : null;
      naDuvida.current = caiu && !achado;
      if (achado) return achado;
      throw e;
    }
  }, []);
}

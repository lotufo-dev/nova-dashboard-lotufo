import { useCallback, useRef } from "react";
import { semResposta } from "./api";

/** Le o servidor e devolve o que o pedido gravou, ou nada, se ele nao esta' la'. */
export type Entrou<T> = () => Promise<T | null | undefined>;

/** O pedido que grava e cuja resposta se perde (a rede caiu depois de o servidor gravar): a tela dizia "confira" e continuava
 *  velha, e a segunda tentativa era recusada por ja' estar la'. Aqui quem confere e' `entrou`, e o que ela acha vale como a
 *  resposta, tambem nessa segunda tentativa. A recusa que o servidor respondeu na primeira continua recusa. */
export function usePedidoConferido(): <T>(pedido: () => Promise<T>, entrou?: Entrou<T>) => Promise<T> {
  const naDuvida = useRef(false);
  return useCallback(async <T,>(pedido: () => Promise<T>, entrou?: Entrou<T>): Promise<T> => {
    try {
      const r = await pedido();
      naDuvida.current = false;
      return r;
    } catch (e) {
      const caiu = semResposta(e);
      const achado = entrou && (caiu || naDuvida.current) ? await entrou().catch(() => null) : null;
      naDuvida.current = caiu && !achado;
      if (achado) return achado;
      throw e;
    }
  }, []);
}

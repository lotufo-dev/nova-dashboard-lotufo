import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import type { TentarBloco } from "./obraDados";

// Cada cartao da pagina da obra le o seu bloco do servidor. Quando a rede cai, caem varios juntos, e alguns nao tem onde
// mostrar a falha (o custo, os processos do SIGA): por isso o "Tentar novamente" de qualquer um le de novo tudo o que
// falhou na pagina, e so' o que falhou.

const Contexto = createContext<{ vez: number; tentar: () => void } | null>(null);

/** Muda de `vez` quando a pessoa clica em "Tentar novamente" em qualquer cartao da pagina; o cartao sozinho tem a dele. */
export function useTentativa(): { vez: number; tentar: () => void } {
  const daPagina = useContext(Contexto);
  const [vez, setVez] = useState(0);
  const tentar = useCallback(() => setVez(v => v + 1), []);
  return daPagina ?? { vez, tentar };
}

/** Os cartoes aqui dentro tentam juntos. */
export function TentarJuntos({ children }: { children: ReactNode }) {
  return createElement(Contexto.Provider, { value: useTentativa() }, children);
}

/** Le um bloco da pagina: undefined lendo, null na falha (ou sem `url`). Rele quando a pagina muda (`versao`) e, se falhou,
 *  quando a pessoa tenta de novo; com a pagina ainda por abrir (`abrindo`), o que falhou volta a "lendo", e nao a' falha de
 *  antes do clique. */
export function useBloco<T>(url: string | null, versao = 0, abrindo = false): { dados: T | null | undefined; tentar: TentarBloco } {
  const { vez, tentar } = useTentativa();
  const [dados, setDados] = useState<T | null | undefined>(undefined);
  const [emCurso, setEmCurso] = useState(false);
  const falhou = useRef(false);
  const lida = useRef({ url: "", versao: -1 });
  const pedido = useRef(0);             // so' a resposta do ultimo pedido vale
  useEffect(() => {
    if (lida.current.url === url && lida.current.versao === versao && !falhou.current) return;   // a tentativa e' dos que falharam
    if (lida.current.url && lida.current.url !== url) setDados(undefined);
    lida.current = { url: url ?? "", versao };
    const este = ++pedido.current;
    if (!url) { falhou.current = false; setDados(null); return; }
    if (falhou.current) { falhou.current = false; if (abrindo) setDados(undefined); else setEmCurso(true); }
    const chegou = (d: T | null) => { if (pedido.current === este) { falhou.current = d === null; setDados(d); setEmCurso(false); } };
    api<T>(url).then(chegou, () => chegou(null));
  }, [url, versao, vez]);
  return { dados, tentar: { emCurso, agora: tentar } };
}

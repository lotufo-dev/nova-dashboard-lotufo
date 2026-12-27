import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "./api";
import { EVENTO_RESPOSTAS_LIDAS, mostradaNaTela, type RespostaOrgao } from "./respostasOrgao";

/** A resposta com a medição (a principal ou o reajuste do par) por onde ela se baixa, se classifica e se atende. */
export type RespostaLida = RespostaOrgao & { da: number };

/** As respostas por e-mail das medições da página (as duas metades do par), da mais nova para a mais antiga, relidas quando
 *  uma leitura registra resposta nova. A do e-mail que levou as duas aparece uma vez. A leitura que falha guarda o que já
 *  estava na tela e diz que falhou, para ninguém tomar o vazio por falta de resposta. */
export function useRespostas(ids: number[], quais: (r: RespostaOrgao) => boolean, aoChegar?: () => void) {
  const chave = ids.join(",");
  const [lidas, setLidas] = useState<Record<number, RespostaOrgao[]>>({});
  const [falhou, setFalhou] = useState(false), [leu, setLeu] = useState(false);       // `leu`: a primeira leitura voltou, ou falhou
  const [tentando, setTentando] = useState(false);
  const leitura = useRef(0);        // só a mais nova vale, e a das medições da tela
  const chegou = useRef(aoChegar);
  useEffect(() => { chegou.current = aoChegar; });

  const ler = useCallback(async () => {
    const minha = ++leitura.current;
    const vieram = await Promise.all(chave.split(",").map(async id => {
      try {
        const r = await api<RespostaOrgao[]>(`/api/medicoes/${id}/respostas-orgao`);
        return [id, Array.isArray(r) ? r : []] as const;
      } catch { return [id, null] as const; }
    }));
    if (minha !== leitura.current) return;
    setLidas(antes => ({ ...antes, ...Object.fromEntries(vieram.filter(([, r]) => r !== null)) }));
    setFalhou(vieram.some(([, r]) => r === null)); setLeu(true);
  }, [chave]);
  useEffect(() => {
    const reler = () => { void ler().then(() => chegou.current?.()); };
    void ler();
    window.addEventListener(EVENTO_RESPOSTAS_LIDAS, reler);
    return () => { leitura.current += 1; window.removeEventListener(EVENTO_RESPOSTAS_LIDAS, reler); };
  }, [ler]);

  const respostas = useMemo(() => {
    const todas = new Map<number, RespostaLida>();
    for (const id of chave.split(",").map(Number)) for (const r of lidas[id] ?? []) if (quais(r) && !todas.has(r.id)) todas.set(r.id, { ...r, da: id });
    return [...todas.values()].sort((a, b) => b.recebida_em.localeCompare(a.recebida_em) || b.id - a.id);
  }, [chave, lidas, quais]);
  return { respostas, leu, falhou, tentando, ler, tentar: () => { setTentando(true); void ler().finally(() => setTentando(false)); } };
}

/** Quanto do texto da mensagem tem de estar na janela para ele contar como visto: a primeira linha. */
const UMA_LINHA = 24;

/** Avisa cada resposta cujo texto (`data-resposta`) entrou na janela: é o que tira o aviso dela do sino. O bloco que só mostra
 *  a borda no pé da tela não conta, nem a mensagem que ainda está abaixo. */
export function useMostradas(onde: RefObject<HTMLElement | null>, respostas: RespostaOrgao[]) {
  const ids = respostas.map(r => r.id).join(",");
  useEffect(() => {
    const textos = ids ? [...(onde.current?.querySelectorAll<HTMLElement>("[data-resposta]") ?? [])] : [];
    if (textos.length === 0) return;
    const mostrar = (quais: Element[]) => mostradaNaTela(quais.map(x => Number((x as HTMLElement).dataset.resposta)));
    if (typeof IntersectionObserver === "undefined") { mostrar(textos); return; }
    const observador = new IntersectionObserver(vistas => {
      const agora = vistas.filter(v => v.isIntersecting).map(v => v.target);
      if (agora.length === 0) return;
      agora.forEach(x => observador.unobserve(x));
      mostrar(agora);
    }, { rootMargin: `0px 0px -${UMA_LINHA}px 0px` });
    textos.forEach(x => observador.observe(x));
    return () => observador.disconnect();
  }, [onde, ids]);
}

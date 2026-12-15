import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { IconeKit } from "./iconesKit";

// A tabela que ordena por coluna (#1010, decisao do dono de 15/12/2026: Obras, Em aberto, Licitacoes (todas), SIGA e
// Fechamento por contratante; Fila de Medicoes e Avisos ficam com a ordem fixa, que e' a prioridade de trabalho).
// - CabecaOrdenavel: o th com o botao .k-tabela__ordenar (as duas setas do kit) e o aria-sort. Clicar, Enter ou Espaco
//   ordena pela coluna no sentido que responde a pergunta dela (o maior valor primeiro, o nome de A a Z); de novo, o
//   sentido inverso; de novo, a ordem padrao da tela.
// - A ordem escolhida vai na busca do endereco (`?ordem=-saldo`; "-" e' do maior para o menor): voltar a' tela a traz
//   de volta, e o link copiado abre igual.
// - useDeslize: as linhas deslizam da posicao antiga para a nova (FLIP, 300 ms); com movimento reduzido, a ordem troca
//   sem deslize. A linha que a pessoa tocou por ultimo fica marcada por alguns segundos, para o olho achar onde ela foi.

export type Sentido = "ascending" | "descending";
export type OrdemColuna = { coluna: string; sentido: Sentido };

/** A ordem que o endereco pede (`saldo` crescente, `-saldo` decrescente), se a coluna for uma das ordenaveis. */
export function ordemDaBusca(texto: string | undefined, colunas: readonly string[]): OrdemColuna | null {
  if (!texto) return null;
  const desc = texto.startsWith("-");
  const coluna = desc ? texto.slice(1) : texto;
  return colunas.includes(coluna) ? { coluna, sentido: desc ? "descending" : "ascending" } : null;
}

/** O valor de `ordem` no endereco; null tira a ordem (volta a' padrao). */
export function buscaDaOrdem(o: OrdemColuna | null): string | null {
  return o ? `${o.sentido === "descending" ? "-" : ""}${o.coluna}` : null;
}

/** O clique no cabecalho: a coluna nova entra no sentido dela; a mesma inverte; invertida, volta a' ordem padrao. */
export function proximaOrdem(atual: OrdemColuna | null, coluna: string, inicial: Sentido): OrdemColuna | null {
  if (!atual || atual.coluna !== coluna) return { coluna, sentido: inicial };
  if (atual.sentido === inicial) return { coluna, sentido: inicial === "ascending" ? "descending" : "ascending" };
  return null;
}

export type Chave<T> = (x: T) => number | string | null | undefined;

/** As linhas na ordem pedida, sem mexer na lista recebida. Estavel (o empate fica na ordem do servidor); o vazio vai
 *  sempre para o fim, nos dois sentidos. Sem ordem (ou coluna sem chave), a lista volta como veio. */
export function ordenarPor<T>(linhas: readonly T[], ordem: OrdemColuna | null, chaves: Record<string, Chave<T>>): T[] {
  const chave = ordem ? chaves[ordem.coluna] : undefined;
  if (!ordem || !chave) return [...linhas];
  const sinal = ordem.sentido === "ascending" ? 1 : -1;
  return linhas
    .map((x, i) => ({ x, i, v: chave(x) }))
    .sort((a, b) => {
      const va = a.v ?? null, vb = b.v ?? null;
      if (va === null || vb === null) return va === vb ? a.i - b.i : va === null ? 1 : -1;
      const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "pt-BR");
      return c * sinal || a.i - b.i;
    })
    .map(e => e.x);
}

/** O th de uma coluna ordenavel. `inicial`: o sentido do primeiro clique. `numero`: coluna de valor, com as setas antes
 *  do rotulo (alinhada a' direita). `extra`: o que vem depois do botao no cabecalho (a dica da coluna). */
export function CabecaOrdenavel({ coluna, rotulo, ordem, inicial = "descending", aoOrdenar, numero, className, extra }: {
  coluna: string; rotulo: ReactNode; ordem: OrdemColuna | null; inicial?: Sentido; aoOrdenar: (o: OrdemColuna | null) => void;
  numero?: boolean; className?: string; extra?: ReactNode;
}) {
  const ativa = ordem?.coluna === coluna ? ordem.sentido : undefined;
  const classes = [numero ? "k-tabela__num" : "", className ?? ""].filter(Boolean).join(" ") || undefined;
  const setas = (
    <span className="k-tabela__setas" aria-hidden="true">
      <IconeKit nome="cima" className="k-tabela__seta-sobe" />
      <IconeKit nome="baixo" className="k-tabela__seta-desce" />
    </span>
  );
  return (
    <th scope="col" className={classes} aria-sort={ativa ?? "none"}>
      <button type="button" className="k-tabela__ordenar" onClick={() => aoOrdenar(proximaOrdem(ordem, coluna, inicial))}>
        {numero && setas}{rotulo}{!numero && setas}
      </button>
      {extra}
    </th>
  );
}

const SELETOR_LINHA = "tr[data-deslize]";
const MARCA_MS = 2500;
const DESLIZE_MS = 300;

function semMovimento(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** O deslize das linhas da tabela quando `ordem` muda. Cada linha que se move leva `data-deslize={chave}`. Devolve a
 *  ref da <table>. A linha que a pessoa tocou (clique ou foco) por ultimo ganha `data-acompanhada` depois da troca. */
export function useDeslize(ordem: string | null): RefObject<HTMLTableElement> {
  const ref = useRef<HTMLTableElement>(null);
  const antes = useRef<Map<string, number>>(new Map());
  const ordemAntes = useRef(ordem);
  const tocada = useRef<string | null>(null);

  // a linha tocada: guardada no clique e no foco dentro dela
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    const guardar = (ev: Event) => {
      const tr = (ev.target as Element | null)?.closest?.(SELETOR_LINHA);
      if (tr) tocada.current = tr.getAttribute("data-deslize");
    };
    t.addEventListener("pointerdown", guardar);
    t.addEventListener("focusin", guardar);
    return () => { t.removeEventListener("pointerdown", guardar); t.removeEventListener("focusin", guardar); };
  });

  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    const linhas = [...t.querySelectorAll<HTMLElement>(SELETOR_LINHA)];
    const topo = t.getBoundingClientRect().top;
    const agora = new Map(linhas.map(l => [l.getAttribute("data-deslize") ?? "", l.getBoundingClientRect().top - topo]));
    const trocou = ordemAntes.current !== ordem;
    ordemAntes.current = ordem;
    const velhas = antes.current;
    antes.current = agora;
    if (!trocou) return;

    let marcada: HTMLElement | null = null;
    for (const l of linhas) {
      const chave = l.getAttribute("data-deslize") ?? "";
      if (chave === tocada.current) marcada = l;
      const de = velhas.get(chave);
      const para = agora.get(chave);
      if (de === undefined || para === undefined || de === para || semMovimento() || typeof l.animate !== "function") continue;
      l.animate([{ transform: `translateY(${de - para}px)` }, { transform: "translateY(0)" }], { duration: DESLIZE_MS, easing: "ease-out" });
    }
    if (!marcada) return;
    marcada.setAttribute("data-acompanhada", "");
    const alvo = marcada;
    const tempo = window.setTimeout(() => alvo.removeAttribute("data-acompanhada"), MARCA_MS);
    return () => { window.clearTimeout(tempo); alvo.removeAttribute("data-acompanhada"); };
  }, [ordem]);

  // depois de qualquer render (dado novo, linha que abriu), as posicoes de partida do proximo deslize
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    const topo = t.getBoundingClientRect().top;
    antes.current = new Map([...t.querySelectorAll<HTMLElement>(SELETOR_LINHA)].map(l => [l.getAttribute("data-deslize") ?? "", l.getBoundingClientRect().top - topo]));
  });

  return ref;
}

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Leva o foco a um elemento pelo id, quando ele ja' existe: o botao que abriu um formulario (ao cancelar) ou o
 *  cartao que acabou de nascer (ao criar), para o teclado e o leitor de tela nao cairem no <body>. Secao ganha
 *  `tabindex=-1` para receber o foco; controle que ja' e' focavel fica como esta' (sem sair da ordem do Tab). */
export function focarPorId(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  if (!el.matches("a[href], button, input, select, textarea, summary, [tabindex]")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
  return true;
}

// O foco do teclado nao se perde quando o controle em uso sai da tela (o "Anexar" que vira o arquivo, o "Limpar filtros"
// que some com o vazio): sem isto ele cai no corpo da pagina, o destaque some e o Enter nao faz nada.

/** Se ninguem tem o foco, ele vai para `alvo` (uma linha, um cartao, um titulo), que so' por isso aceita foco. A marca
 *  `data-foco-guardado` desenha nele o contorno do teclado, que a folha tira dos recipientes que recebem foco por codigo. */
function focarSePerdeu(alvo: HTMLElement | null | undefined) {
  if (!alvo?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
  if (!alvo.matches("a[href], button, input, select, textarea, [tabindex]")) {
    alvo.tabIndex = -1;
    alvo.addEventListener("blur", () => alvo.removeAttribute("tabindex"), { once: true });
  }
  alvo.dataset.focoGuardado = "";
  alvo.addEventListener("blur", () => { delete alvo.dataset.focoGuardado; }, { once: true });
  alvo.focus({ preventScroll: true });
}

/** O `controle` clicado vai sair da tela (na hora ou quando a leitura chegar): quando sair, o foco dele fica em `alvo`. */
export function focarQuandoSair(controle: Element, alvo: HTMLElement | null | undefined) {
  const obs = new MutationObserver(() => {
    if (controle.isConnected) return;
    obs.disconnect();
    focarSePerdeu(alvo);
  });
  obs.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => obs.disconnect(), 10_000);
}

/** O clique de um botao como o "Limpar filtros", que sai da tela com os filtros: o foco fica no cartao da lista. */
export const guardandoOFoco = (agir: () => void) => (ev: { currentTarget: HTMLElement }) => {
  focarQuandoSair(ev.currentTarget, ev.currentTarget.closest<HTMLElement>("section, .k-cartao"));
  agir();
};

/** A caixa que troca de conteudo: se o controle com o foco sai dela, o foco fica na caixa, e o proximo Tab entra no que
 *  chegou. Nao vai direto ao botao novo porque ele costuma ser o "Remover" do arquivo que acabou de entrar. */
export function useFocoNaCaixa<T extends HTMLElement>(): RefObject<T> {
  const caixa = useRef<T>(null);
  const ultimo = useRef<Element | null>(null);       // o controle da caixa com o foco
  useEffect(() => {
    const c = caixa.current;
    if (!c) return;
    const entrou = (ev: FocusEvent) => { ultimo.current = ev.target as Element; };
    const saiu = (ev: FocusEvent) => {
      if (ev.relatedTarget) { ultimo.current = null; return; }
      // clicou no vazio (o controle continua ali) ou o controle saiu da tela (quem decide e' o efeito de baixo)
      setTimeout(() => { if (ultimo.current?.isConnected && document.activeElement !== ultimo.current) ultimo.current = null; }, 0);
    };
    c.addEventListener("focusin", entrou);
    c.addEventListener("focusout", saiu);
    return () => { c.removeEventListener("focusin", entrou); c.removeEventListener("focusout", saiu); };
  }, []);
  useLayoutEffect(() => {
    if (!ultimo.current || ultimo.current.isConnected) return;
    ultimo.current = null;
    focarSePerdeu(caixa.current);
  });
  return caixa;
}

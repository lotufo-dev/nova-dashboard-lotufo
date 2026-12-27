// A ABERTURA da pagina: o que acontece entre o index.html chegar e a primeira tela. A janela fica 1 s em branco e mostra o girador do kit
// (regra aprovada com a tela Entrar, docs/adr/0022), desenhado ja' pelo index.html: quando ele esperava o JS e a folha de estilo, a janela
// ficava de 3 a 9 s em branco com a rede ruim.

/** A folha de estilo da entrada ja' vale? Ela baixa sem segurar a pintura (`folhaSemSegurar`, vite.config.ts); chegando ou falhando, segue.
 *  Procura pela marca dela: um complemento do navegador pode por na pagina outra folha de impressao, que nao avisa nada. */
export function estiloPronto(): Promise<void> {
  const folha = document.querySelector<HTMLLinkElement>('link[data-entrada][media="print"]');
  if (!folha) return Promise.resolve();
  return new Promise(ok => {
    folha.addEventListener("load", () => ok(), { once: true });
    folha.addEventListener("error", () => ok(), { once: true });
  });
}

/** Ha' quantos ms o girador do index.html conta (desde a primeira pintura). Zero sem ele: a abertura comeca agora. */
export function tempoDaAbertura(): number {
  return Number(document.querySelector(".abertura svg")?.getAnimations?.()[0]?.currentTime ?? 0);
}

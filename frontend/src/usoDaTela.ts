// A pessoa ja' esta' usando a tela aberta? Quem quer entrar por cima dela sem ter sido chamado (a janela do dia) pergunta antes: abrir uma
// janela no meio de um clique ou de um texto tira o foco de quem ja' comecou.

let mexida: string | null = null;      // o caminho da tela em que ela clicou, digitou ou rolou por ultimo
for (const gesto of ["pointerdown", "keydown", "wheel"]) {
  window.addEventListener(gesto, () => { mexida = window.location.pathname; }, { capture: true, passive: true });
}

/** Ela clicou, digitou ou rolou nesta tela? A tela nova comeca sem uso; o filtro, na busca do endereco, e' a mesma tela. */
export const telaEmUso = () => mexida === window.location.pathname;
/** A conta recomeca: a pessoa voltou a' aba. */
export const esquecerUso = () => { mexida = null; };

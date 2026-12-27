/** O valor colado em formato que o servidor recusa deixa o aviso vermelho no campo, com o valor antigo (`CampoValor`, C3).
 *  O formulario com `noValidate` enviaria assim mesmo, calado: quem grava pergunta aqui antes, e o foco volta ao campo. */
export function coladoRecusado(...ids: string[]): boolean {
  const campo = ids.map(id => document.getElementById(id) as HTMLInputElement | null).find(c => c?.validity?.customError);
  campo?.focus();
  return !!campo;
}

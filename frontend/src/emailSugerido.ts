import type { EmailGuardado, Mensagem } from "./EmailEnvio";
import { limparHtml, textoParaHtml } from "./htmlEmail";

// O e-mail aberto quando o servidor sugere outro (entrou um anexo, um link, a outra nota). O que a pessoa escreveu fica; o
// resto acompanha: a frase "Seguem, em anexo…" passa a citar os anexos de agora, e o link do OneDrive entra no texto.

export const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Os enderecos sugeridos agora, com os que a pessoa pos e sem os que ela tirou. */
function enderecos(antes: string[], dela: string[], agora: string[]): string[] {
  if (igual(antes, agora)) return dela;
  return [...agora.filter(e => dela.includes(e) || !antes.includes(e)), ...dela.filter(e => !antes.includes(e) && !agora.includes(e))];
}

/** O e-mail dela, menos o corpo, com o que mudou na sugestao. */
export function comSugestao(antes: Mensagem, dela: Mensagem, agora: Mensagem): Mensagem {
  return { ...dela, para: enderecos(antes.para, dela.para, agora.para), copia: enderecos(antes.copia, dela.copia, agora.copia),
    cco: enderecos(antes.cco, dela.cco, agora.cco), assunto: dela.assunto === antes.assunto ? agora.assunto : dela.assunto };
}

type Troca = { saem: string[]; entram: string[]; antes?: string; depois?: string; colada: boolean };

/** As linhas que mudaram de um texto para o outro, cada grupo com a linha escrita que vem antes e a que vem depois dele. `colada`: a de
 *  antes vem logo acima, sem linha em branco (o segundo link, na lista dos links). */
function trocas(antes: string, agora: string): Troca[] {
  const a = antes.split("\n"), b = agora.split("\n");
  const comum = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) comum[i][j] = a[i] === b[j] ? comum[i + 1][j + 1] + 1 : Math.max(comum[i + 1][j], comum[i][j + 1]);
  }
  const lista: Troca[] = [];
  let i = 0, j = 0;
  const iguais = () => i < a.length && j < b.length && a[i] === b[j];
  while (i < a.length || j < b.length) {
    if (iguais()) { i += 1; j += 1; continue; }
    const de = i, para = j;
    while ((i < a.length || j < b.length) && !iguais()) {
      if (j >= b.length || (i < a.length && comum[i + 1][j] >= comum[i][j + 1])) i += 1; else j += 1;
    }
    lista.push({ saem: a.slice(de, i), entram: b.slice(para, j), antes: a.slice(0, de).filter(x => x.trim()).at(-1), depois: a.slice(i).find(x => x.trim()),
      colada: de > 0 && !!a[de - 1].trim() });
  }
  return lista;
}

const linhaDe = (no: Node | string) => (typeof no === "string" ? no : no.textContent ?? "").replace(/\u00a0/g, " ").trim();

const emBranco = (no: Node | null | undefined) => !!no && !linhaDe(no);

/** As linhas novas entram perto das vizinhas delas na sugestao: antes da de baixo ou, coladas na de cima, logo depois dela. */
function porNoLugar(editor: HTMLElement, { entram, antes: acima, depois, colada }: Troca): void {
  if (!entram.length) return;
  const nos = [...editor.childNodes], novas = document.createElement("div");
  novas.innerHTML = textoParaHtml(entram.join("\n"));
  const achar = (linha: string | undefined) => (linha === undefined ? undefined : nos.find(n => linhaDe(n) === linha.trim()));
  const abaixo = achar(depois), logoAcima = achar(acima);
  if (abaixo && !(colada && logoAcima)) {
    // a pessoa escreveu na linha em branco que as separaria
    if (!colada && entram[0].trim() && abaixo.previousSibling && !emBranco(abaixo.previousSibling)) novas.insertAdjacentHTML("afterbegin", textoParaHtml(""));
    (colada && emBranco(abaixo.previousSibling) ? abaixo.previousSibling! as ChildNode : abaixo).before(...novas.childNodes);
  } else if (logoAcima) logoAcima.after(...novas.childNodes);
  else editor.append(...novas.childNodes);
}

/** Leva ao texto que a pessoa mudou, no proprio editor (o cursor fica onde esta'), as linhas que mudaram na sugestao. A que sai, sai
 *  sozinha: o que se escreveu ao lado dela fica. Falso quando a pessoa reescreveu uma que mudou: fica a dela, e a tela pede para
 *  conferir. */
export function trocarLinhas(editor: HTMLElement, antes: string, agora: string): boolean {
  let coube = true;
  for (const troca of trocas(antes, agora)) {
    const { saem, entram } = troca, escritas = saem.filter(x => x.trim());
    if (!escritas.length) { porNoLugar(editor, troca); continue; }
    const nos = [...editor.childNodes];
    const inteiro = nos.findIndex((_n, k) => saem.every((l, n) => nos[k + n] && linhaDe(nos[k + n]) === l.trim()));
    const tirar = inteiro >= 0 ? nos.slice(inteiro, inteiro + saem.length)
      : escritas.map(l => nos.find(n => linhaDe(n) === l.trim())).filter(n => n !== undefined);
    const novidade = entram.some(x => x.trim());
    if (novidade && (!tirar.length || (inteiro < 0 && tirar.length < escritas.length))) coube = false;
    if (!tirar.length) continue;
    if (novidade || inteiro >= 0) {
      const novas = document.createElement("div");
      if (entram.length) novas.innerHTML = textoParaHtml(entram.join("\n"));
      tirar[0].before(...novas.childNodes);
    }
    for (const no of tirar) {
      if (inteiro < 0 && emBranco(no.previousSibling) && emBranco(no.nextSibling)) no.nextSibling!.remove();
      no.remove();
    }
  }
  return coube;
}

/** Os enderecos (https) escritos no corpo, em texto ou em HTML. */
const linksDe = (corpo: string) => (corpo.replace(/&amp;/g, "&").match(/https?:\/\/[^\s<>"]+/g) ?? []).map(u => u.replace(/[.,;:)]+$/, ""));
/** Os links que sairam da sugestao: os de `antes` (e os ja' tirados) que a de `agora` nao tem. */
export function linksTirados(ja: string[], antes: string, agora: string): string[] {
  const valem = linksDe(agora);
  return [...new Set([...ja, ...linksDe(antes)])].filter(u => !valem.includes(u));
}
/** Dos tirados, os que continuam no corpo: a pessoa mexeu na linha deles, e o orgao os receberia. */
export const linksQueFicaram = (tirados: string[], corpo: string): string[] => { const nele = linksDe(corpo); return tirados.filter(u => nele.includes(u)); };

/** O corpo do editor em texto, uma linha por bloco. */
function emTexto(corpo: string): string {
  const div = document.createElement("div");
  div.innerHTML = limparHtml(corpo);
  div.querySelectorAll("br").forEach(x => x.replaceWith("\n"));
  div.querySelectorAll("li").forEach(x => x.prepend("• "));
  div.querySelectorAll("div, p, li").forEach(x => x.append("\n"));
  return (div.textContent ?? "").split("\n").map(l => linhaDe(l)).join("\n");
}

/** Dois e-mails viraram um (juntar outra nota), cada um com o que se escreveu: ficam os dois. O assunto e' o de quem o mudou (os dois, o
 *  do primeiro); os enderecos se somam; as linhas do segundo entram no texto do primeiro, no lugar em que estavam. */
export function somarEscritos(um: EmailGuardado, outro: EmailGuardado): EmailGuardado {
  const m = comSugestao(outro.sugerido, um.m, outro.m);
  m.assunto = um.m.assunto === um.sugerido.assunto && outro.m.assunto !== outro.sugerido.assunto ? outro.m.assunto : um.m.assunto;
  if (outro.m.corpo !== outro.sugerido.corpo) {
    const editor = document.createElement("div");
    editor.innerHTML = um.m.corpo === um.sugerido.corpo ? textoParaHtml(um.m.corpo) : limparHtml(um.m.corpo);
    const ja = [...editor.childNodes].map(linhaDe);
    for (const troca of trocas(outro.sugerido.corpo, emTexto(outro.m.corpo))) {
      porNoLugar(editor, { ...troca, entram: troca.entram.filter(l => l.trim() && !ja.includes(l)), colada: true });
    }
    m.corpo = editor.innerHTML;
  }
  // o que se pediu para conferir num deles segue pedido no texto somado
  const mantido: Partial<Mensagem> = {};
  if (um.mantido.assunto === m.assunto || outro.mantido.assunto === m.assunto) mantido.assunto = m.assunto;
  if ([um, outro].some(x => x.mantido.corpo !== undefined && x.mantido.corpo === x.m.corpo)) mantido.corpo = m.corpo;
  const soltos = { ...um.soltos };
  for (const c of ["para", "copia", "cco"] as const) if (!soltos[c].texto && !soltos[c].recusados.length) soltos[c] = outro.soltos[c];
  return { ...um, m, soltos, comCco: um.comCco || outro.comCco, mantido, tirados: [...new Set([...um.tirados, ...outro.tirados])] };
}

import type { Mensagem } from "./EmailEnvio";
import { textoParaHtml } from "./htmlEmail";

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

/** Leva ao texto que a pessoa mudou, no proprio editor (o cursor fica onde esta'), as linhas que mudaram na sugestao. Falso quando uma
 *  delas a pessoa reescreveu: fica a dela, e a tela pede para conferir. */
export function trocarLinhas(editor: HTMLElement, antes: string, agora: string): boolean {
  let coube = true;
  for (const { saem, entram, antes: acima, depois, colada } of trocas(antes, agora)) {
    const nos = [...editor.childNodes], escritas = saem.filter(x => x.trim());
    const novas = document.createElement("div");
    if (entram.length) novas.innerHTML = textoParaHtml(entram.join("\n"));
    const achar = (linhas: string[]) => nos.findIndex((_n, k) => linhas.every((l, n) => nos[k + n] && linhaDe(nos[k + n]) === l.trim()));
    if (escritas.length) {
      const onde = achar(saem);
      if (onde < 0) { coube &&= !entram.length && !nos.some(n => escritas.some(l => linhaDe(n) === l.trim())); continue; }
      nos[onde].before(...novas.childNodes);
      nos.slice(onde, onde + saem.length).forEach(n => n.remove());
      continue;
    }
    const abaixo = depois === undefined ? -1 : achar([depois]), logoAcima = acima === undefined ? -1 : achar([acima]);
    if (abaixo >= 0 && !(colada && logoAcima >= 0)) nos[abaixo].before(...novas.childNodes);
    else if (logoAcima >= 0) nos[logoAcima].after(...novas.childNodes);
    else editor.append(...novas.childNodes);
  }
  return coube;
}

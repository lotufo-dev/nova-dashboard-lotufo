// HTML do corpo do e-mail (issue #191). A lista fechada e' a mesma do servidor (backend/app/html_email.py), que e'
// quem garante o que sai; aqui ela so' faz o que se cola no editor mostrar o que vai sair.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Texto pre-montado -> o HTML que o editor mostra: uma linha por <div>, como o navegador faz ao digitar. */
export function textoParaHtml(texto: string): string {
  return texto.split("\n").map(l => (l ? `<div>${esc(l)}</div>` : "<div><br></div>")).join("");
}

const TAGS: Record<string, string> = {
  b: "b", strong: "strong", i: "i", em: "em", u: "u", s: "s", strike: "s", del: "s", p: "p", ul: "ul", ol: "ol",
  li: "li", br: "br", div: "div", span: "span", font: "span",
};
// tabela, titulo, citacao etc. nao entram, mas cada um vira uma linha (e nao texto grudado): a mesma lista `_LINHAS`
// do servidor (gate Sol S3, PR #195)
for (const t of ["h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "address", "center", "section", "article",
  "header", "footer", "tr", "td", "th", "dt", "dd", "table"]) TAGS[t] = "div";
// somem com o conteudo: a lista `_SEM_CONTEUDO` do servidor, mais as vazias que nao entram (meta, link, img)
const SEM_CONTEUDO = new Set(["script", "style", "head", "title", "iframe", "object", "embed", "noscript", "template",
  "svg", "math", "xml", "textarea", "select", "button", "frameset", "noembed", "noframes", "applet",
  "meta", "link", "img"]);
const COR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\(\s*\d{1,3}%?\s*(,\s*\d{1,3}%?\s*){2}(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i;

function estilo(el: HTMLElement): string {
  const partes: string[] = [];
  const cor = (el.tagName === "FONT" && el.getAttribute("color")) || el.style.color;
  const fundo = el.style.backgroundColor;
  if (cor && COR.test(cor.trim())) partes.push(`color: ${cor.trim()}`);
  if (fundo && COR.test(fundo.trim())) partes.push(`background-color: ${fundo.trim()}`);
  return partes.join("; ");
}

const enxuto = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

/** A linha da tabela numa linha so', com as celulas separadas: tabela nao vai no e-mail, e uma celula por linha virava uma pilha de
 *  numeros. Nulo na linha de uma celula so' e na tabela que so' arruma o texto (outra tabela, lista ou varios paragrafos dentro). */
function linhaDaTabela(tr: Element, doc: Document): string | null {
  const celulas = [...tr.children].filter(c => /^t[dh]$/i.test(c.localName));
  if (celulas.length < 2 || celulas.some(c => c.querySelector("table, ul, ol, br") || c.querySelectorAll("p, div").length > 1)) return null;
  return celulas.map(c => {
    const limpa = doc.createElement("div");
    copiar(c, limpa, doc);                                  // o endereco do link vai escrito, como fora da tabela
    return enxuto(limpa);
  }).join(" | ");
}

/** O endereco do link com nome ("diário de obra"), que sairia sem ele; nulo quando o texto ja' o mostra. */
function enderecoEscondido(a: Element): string | null {
  const href = a.getAttribute("href")?.trim() ?? "", texto = enxuto(a);
  const mostra = /^https?:\/\//i.test(href) ? href : /^mailto:/i.test(href) ? href.slice(7).split("?")[0] : "";
  const curto = (x: string) => x.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase();
  return mostra && texto && !curto(texto).includes(curto(mostra)) ? mostra : null;
}

function copiar(de: Node, para: Node, doc: Document) {
  de.childNodes.forEach(no => {
    if (no.nodeType === Node.TEXT_NODE) { para.appendChild(doc.createTextNode(no.textContent ?? "")); return; }
    if (no.nodeType !== Node.ELEMENT_NODE) return;          // comentario (o Word manda varios), instrucao
    const el = no as HTMLElement;
    const tag = el.localName.toLowerCase();
    if (SEM_CONTEUDO.has(tag)) return;
    const linha = tag === "tr" ? linhaDaTabela(el, doc) : null;
    if (linha !== null) { para.appendChild(doc.createElement("div")).textContent = linha; return; }
    let destino = TAGS[tag];
    let st = "";
    if (destino === "span") { st = estilo(el); if (!st) destino = ""; }
    if (!destino) {                                         // fora da lista: some a tag, fica o texto
      copiar(el, para, doc);
      const fora = tag === "a" ? enderecoEscondido(el) : null;
      if (fora) para.appendChild(doc.createTextNode(`: ${fora} `));
      return;
    }
    const novo = doc.createElement(destino);
    if (st) novo.setAttribute("style", st);
    para.appendChild(novo);
    copiar(el, novo, doc);
  });
}

/** HTML colado (Word, Outlook, pagina) -> so' a formatacao da lista fechada. */
export function limparHtml(html: string): string {
  const origem = new DOMParser().parseFromString(html, "text/html");
  const saida = document.createElement("div");
  copiar(origem.body, saida, document);
  return saida.innerHTML;
}

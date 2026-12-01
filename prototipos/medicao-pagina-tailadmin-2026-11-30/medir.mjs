// Mede uma pagina: arvore compacta com caixa e estilo computado de cada elemento sob um seletor raiz.
// uso: node medir.mjs <url> <seletor-raiz> [largura] ; corta o corpo das tabelas em 2 linhas
import { createRequire } from "node:module";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const [url, raiz, largura = "1440"] = process.argv.slice(2);
const nav = await chromium.launch({ channel: "chrome" });
const p = await (await nav.newContext({ viewport: { width: +largura, height: 900 } })).newPage();
await p.goto(url, { waitUntil: "networkidle", timeout: 60000 });
await p.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
await p.waitForTimeout(1000);
const saida = await p.evaluate((raiz) => {
  const linhas = [];
  const r = n => Math.round(n * 10) / 10;
  const cor = c => c.replace(/\s+/g, "");
  function andar(el, nivel) {
    const cs = getComputedStyle(el);
    if (cs.display === "none") return;
    const b = el.getBoundingClientRect();
    if (el.tagName === "TR" && el.parentElement.tagName === "TBODY" && [...el.parentElement.children].indexOf(el) > 1) return;
    const texto = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(" ").slice(0, 30);
    const p = [];
    p.push(`${r(b.x)},${r(b.y)} ${r(b.width)}x${r(b.height)}`);
    if (texto || el.tagName === "INPUT") p.push(`f:${cs.fontSize}/${cs.lineHeight}/${cs.fontWeight} c:${cor(cs.color)}`);
    if (cs.backgroundColor !== "rgba(0, 0, 0, 0)") p.push(`bg:${cor(cs.backgroundColor)}`);
    for (const lado of ["Top", "Right", "Bottom", "Left"]) {
      const w = cs[`border${lado}Width`];
      if (w !== "0px") p.push(`b${lado[0]}:${w} ${cor(cs[`border${lado}Color`])}`);
    }
    if (cs.borderRadius !== "0px") p.push(`r:${cs.borderRadius}`);
    if (cs.padding !== "0px") p.push(`p:${cs.padding}`);
    if (cs.margin !== "0px") p.push(`m:${cs.margin}`);
    if (cs.display.includes("flex") || cs.display.includes("grid")) p.push(`${cs.display} gap:${cs.gap} ai:${cs.alignItems} jc:${cs.justifyContent}`);
    if (cs.boxShadow !== "none") p.push(`sh:${cs.boxShadow}`);
    if (el.tagName === "svg") p.push(`svg ${el.getAttribute("width")}x${el.getAttribute("height")} c:${cor(cs.color)}`);
    linhas.push(`${"  ".repeat(nivel)}${el.tagName.toLowerCase()}${texto ? ` "${texto}"` : ""} | ${p.join(" | ")}`);
    if (el.tagName === "svg") return;
    for (const f of el.children) andar(f, nivel + 1);
  }
  const base = document.querySelector(raiz);
  if (!base) return "sem raiz: " + raiz;
  andar(base, 0);
  return linhas.join("\n");
}, raiz);
console.log(saida);
await nav.close();

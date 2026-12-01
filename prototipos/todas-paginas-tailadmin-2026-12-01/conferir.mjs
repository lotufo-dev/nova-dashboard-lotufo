// Confere o prototipo montado: cada pagina abre sem erro e sem estourar de lado nas larguras dadas, e todo link
// interno (#id) leva a uma pagina que existe. uso: node conferir.mjs prototipo/index.html
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const arq = process.argv[2];
const url = pathToFileURL(path.resolve(arq)).href;
const nav = await chromium.launch({ channel: "chrome" });
for (const largura of [1440, 1280, 1024, 390]) {
  const p = await (await nav.newContext({ viewport: { width: largura, height: 900 } })).newPage();
  const erros = [];
  p.on("pageerror", e => erros.push(e.message)); p.on("console", m => { if (m.type() === "error") erros.push(m.text()); });
  await p.goto(url, { waitUntil: "networkidle" });
  const ids = await p.$$eval("section.pg", s => s.map(x => x.id.slice(3)));
  if (largura === 1440) {
    const alvos = await p.$$eval('a[href^="#"]', as => [...new Set(as.map(a => a.getAttribute("href").slice(1).split("?")[0]).filter(Boolean))]);
    console.log("paginas:", ids.length, ids.join(" "));
    console.log("links sem pagina:", alvos.filter(a => !ids.includes(a)).join(" ") || "nenhum");
  }
  const largas = [];
  for (const id of ids) {
    await p.evaluate(i => { location.hash = i; }, id);
    await p.waitForTimeout(150);
    const w = await p.evaluate(() => document.documentElement.scrollWidth);
    if (w > largura) largas.push(id + "=" + w);
  }
  console.log(largura, "erros:", erros.length ? erros.join(" | ") : "nenhum", "| estouram:", largas.join(" ") || "nenhuma");
}
await nav.close();

// uso: node capturar.mjs <arquivo.html> <largura> <saida.png> [clique-seletor]
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const [arq, largura, saida, clique] = process.argv.slice(2);
const nav = await chromium.launch({ channel: "chrome" });
const p = await (await nav.newContext({ viewport: { width: +largura, height: 900 }, deviceScaleFactor: 1 })).newPage();
const erros = [];
p.on("pageerror", e => erros.push(e.message)); p.on("console", m => { if (m.type() === "error") erros.push(m.text()); });
await p.goto(pathToFileURL(path.resolve(arq)).href, { waitUntil: "networkidle" });
await p.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
if (clique) await p.click(clique);
await p.waitForTimeout(500);
const larg = await p.evaluate(() => document.documentElement.scrollWidth);
await p.screenshot({ path: saida, fullPage: true });
console.log("erros:", erros.length ? erros : "nenhum", "| largura da pagina:", larg);
await nav.close();

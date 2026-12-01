// uso: node capturar.mjs <arquivo.html[#pagina]> <largura> <saida.png> [clique-seletor]
// Abre o prototipo na pagina do endereco (#id), desliga transicoes, tira a pagina inteira e diz os erros do console e
// a largura do documento (maior que a janela = estourou de lado).
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const [alvo, largura, saida, clique] = process.argv.slice(2);
const [arq, hash] = alvo.split("#");
const nav = await chromium.launch({ channel: "chrome" });
const p = await (await nav.newContext({ viewport: { width: +largura, height: 900 }, deviceScaleFactor: 1 })).newPage();
const erros = [];
p.on("pageerror", e => erros.push(e.message)); p.on("console", m => { if (m.type() === "error") erros.push(m.text()); });
await p.goto(pathToFileURL(path.resolve(arq)).href + (hash ? "#" + hash : ""), { waitUntil: "networkidle" });
await p.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
if (clique) await p.click(clique);
await p.waitForTimeout(500);
const larg = await p.evaluate(() => document.documentElement.scrollWidth);
await p.screenshot({ path: saida, fullPage: true });
console.log("erros:", erros.length ? erros : "nenhum", "| largura da pagina:", larg, "de", largura);
await nav.close();

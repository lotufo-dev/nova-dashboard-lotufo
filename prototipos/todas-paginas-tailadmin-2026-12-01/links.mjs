// Lista as paginas do menu do demo do TailAdmin (react-demo.tailadmin.com).
import { createRequire } from "node:module";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const nav = await chromium.launch({ channel: "chrome" });
const p = await (await nav.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto("https://react-demo.tailadmin.com/", { waitUntil: "networkidle", timeout: 60000 });
for (let i = 0; i < 3; i++) {
  for (const b of await p.$$("aside button")) { try { await b.click({ timeout: 500 }); } catch { /* fechado */ } }
  await p.waitForTimeout(300);
}
const links = await p.$$eval("a[href^=\"/\"]", as => [...new Set(as.map(a => a.textContent.trim().replace(/\s+/g, " ") + " | " + a.getAttribute("href")))]);
console.log(links.join("\n"));
await nav.close();

/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** A folha de estilo da entrada baixa com a mesma pressa (preload), mas so' vale quando chega (media="print" ate' o `load`): assim ela nao
 *  segura a primeira pintura, e o girador do index.html aparece. O main.tsx espera por ela para desenhar a tela. Ela NAO muda de lugar no
 *  <head>: a ordem das folhas decide a aparencia (levada para o fim da pagina, 9 de 33 telas sairam do lugar). */
export const folhaSemSegurar: Plugin = {
  name: "folha-sem-segurar",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: html => {
      const [link, atributos] = /<link rel="stylesheet"([^>]*)>/.exec(html) ?? [];
      if (!link) throw new Error("folha-sem-segurar: o index.html saiu sem a folha de estilo da entrada");
      return html.replace(link, () => `<link rel="preload" as="style"${atributos}>\n    `
        + `<link rel="stylesheet"${atributos} data-entrada media="print" onload="this.media='all'" onerror="this.media='all'">`);
    },
  },
};

/** Escreve no index.html os arquivos (JS e folhas) de cada tela que chega sob demanda, que o app guarda na folga do navegador
 *  (`guardarNaFolga`, src/sobDemanda.ts). O maior primeiro; o que a pagina ja' baixou na entrada fica de fora. */
export const arquivosDasTelas: Plugin = {
  name: "arquivos-das-telas",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (html, { bundle = {} }) => {
      const peso = (f: string) => { const x = bundle[f]; return x?.type === "chunk" ? x.code.length : x?.source.length ?? 0; };
      const telas = Object.values(bundle).flatMap(tela => {
        if (tela.type !== "chunk" || !tela.isDynamicEntry) return [];
        const arquivos = new Set<string>();
        const juntar = (f: string) => {
          const x = bundle[f];
          if (x?.type !== "chunk" || arquivos.has(f) || html.includes(`"/${f}"`)) return;
          for (const a of [f, ...(x.viteMetadata?.importedCss ?? [])]) arquivos.add(a);
          x.imports.forEach(juntar);
        };
        juntar(tela.fileName);
        return [[tela.name, [...arquivos].sort((a, b) => peso(b) - peso(a)).map(f => `/${f}`)] as const];
      });
      return html.replace("</body>", () => `  <script type="application/json" id="arquivos-das-telas">${JSON.stringify(Object.fromEntries(telas))}</script>\n  </body>`);
    },
  },
};

export default defineConfig({
  plugins: [react(), folhaSemSegurar, arquivosDasTelas],
  server: { proxy: { "/api": "http://localhost:8080" } },
  // Testes de frontend (fase 3,5): vitest + jsdom, arquivos `*.test.ts(x)` ao lado do
  // que testam. `npm test` roda uma vez (CI); `npx vitest` fica observando.
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    // a <dialog> modal que o jsdom nao tem (showModal, close, Esc): as pecas passam pelo caminho do navegador
    setupFiles: ["src/testesNavegador.ts"],
  },
});

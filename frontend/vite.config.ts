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
        + `<link rel="stylesheet"${atributos} media="print" onload="this.media='all'" onerror="this.media='all'">`);
    },
  },
};

export default defineConfig({
  plugins: [react(), folhaSemSegurar],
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
